import { Hono, type Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { draftEmail } from './ai';
import { endSession, mailboxesOf, requireAdmin, requireUser, startSession, type AppEnv } from './auth';
import { provider } from './providers';
import { purgeMessages, saveMessage } from './store';
import { checkPassword, escapeHtml, fromB64url, hashPassword, isEmail, newId, sameString, sign } from './util';

export const app = new Hono<AppEnv>();

const FOLDERS = ['inbox', 'sent', 'archive', 'spam', 'trash'] as const;
type Folder = (typeof FOLDERS)[number];
const MAX_ATTACH_BYTES = 25 * 1024 * 1024;

app.use('/api/*', async (c, next) => {
  await next();
  c.header('cache-control', 'no-store');
  c.header('x-content-type-options', 'nosniff');
});

app.onError((err, c) => {
  console.error('itsmail:', err);
  return c.json({ error: 'Something went wrong on the server. Try again.' }, 500);
});

app.get('/api/health', (c) => c.json({ ok: true }));

/* ---------------------------------------------------------------- setup -- */

const noUsers = async (c: Context<AppEnv>) => !(await c.env.DB.prepare('SELECT 1 FROM users LIMIT 1').first());

app.get('/api/setup', async (c) => c.json({ needed: await noUsers(c) }));

/** First run: needs the SETUP_TOKEN secret, and works only while there are no users. */
app.post('/api/setup', async (c) => {
  if (!(await noUsers(c))) return c.json({ error: 'ItsMail is already set up.' }, 409);
  const b = await c.req.json<{ token?: string; name?: string; email?: string; password?: string; addresses?: string[] }>();
  if (!c.env.SETUP_TOKEN) return c.json({ error: 'Set the SETUP_TOKEN secret on the Worker first.' }, 400);
  if (!sameString(b.token ?? '', c.env.SETUP_TOKEN)) return c.json({ error: 'That setup token is not right.' }, 403);
  if (!isEmail(b.email) || !b.name?.trim()) return c.json({ error: 'Enter your name and email.' }, 400);
  if ((b.password ?? '').length < 10) return c.json({ error: 'Use a password of at least 10 characters.' }, 400);
  const addresses = (b.addresses ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean);
  const bad = addresses.find((a) => !validAddress(a));
  if (bad) return c.json({ error: `"${bad}" is not an address ItsMail can take mail for.` }, 400);

  const id = newId();
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO users (id, email, name, pass_hash, role, created_at) VALUES (?, ?, ?, ?, 'admin', ?)").bind(
      id,
      b.email.toLowerCase(),
      b.name.trim(),
      await hashPassword(b.password!),
      now,
    ),
    ...addresses.map((a) => c.env.DB.prepare('INSERT OR IGNORE INTO addresses (address, created_at) VALUES (?, ?)').bind(a, now)),
  ]);
  await startSession(c, id);
  return c.json({ ok: true });
});

const DEVICE_COOKIE = 'itsmail_device';

/** A browser that has signed in to this account before. Needs SIGNING_SECRET; without it nothing counts as known. */
async function isKnownDevice(c: Context<AppEnv>, email: string): Promise<boolean> {
  const secret = c.env.SIGNING_SECRET;
  const value = getCookie(c, DEVICE_COOKIE);
  if (!secret || !value) return false;
  const expected = await sign(secret, `device:${email}`);
  return value.split('.').some((v) => sameString(v, expected));
}

async function rememberDevice(c: Context<AppEnv>, email: string) {
  const secret = c.env.SIGNING_SECRET;
  if (!secret) return;
  const mine = await sign(secret, `device:${email}`);
  // One cookie can vouch for a few accounts used in the same browser.
  const others = (getCookie(c, DEVICE_COOKIE) ?? '').split('.').filter((v) => v && v !== mine).slice(-4);
  setCookie(c, DEVICE_COOKIE, [...others, mine].join('.'), {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Strict',
    path: '/api/auth',
    maxAge: 365 * 86400,
  });
}

/** The /64 an IPv6 address belongs to, with "::" and embedded IPv4 expanded first. */
function ipv6Prefix(addr: string): string {
  let a = addr.toLowerCase().split('%')[0]!;
  const mapped = a.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return mapped[1]!;
  const v4 = a.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) a = a.replace(v4[0], `${((+v4[1]! << 8) | +v4[2]!).toString(16)}:${((+v4[3]! << 8) | +v4[4]!).toString(16)}`);
  const [head = '', tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const groups = tail !== undefined ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':') + '::/64';
}

const validAddress = (a: string) => isEmail(a) || /^\*@[^\s@]+\.[^\s@]+$/.test(a);

/* ------------------------------------------------------------- sign in -- */

app.post('/api/auth/login', async (c) => {
  const b = await c.req.json<{ email?: string; password?: string; app?: boolean }>();
  const email = (b.email ?? '').trim().toLowerCase();
  // IPv6 users get a whole /64, so treat that as one network.
  const rawIp = c.req.header('cf-connecting-ip') ?? 'local';
  const ip = rawIp.includes(':') ? ipv6Prefix(rawIp) : rawIp;
  const since = Date.now() - 15 * 60_000;
  // Three limits: per email on one network (10), per network (50), and per email from
  // anywhere (100, so guessing spread over many networks still stops, while one
  // stranger cannot lock the owner out).
  const fails = await c.env.DB.prepare(
    'SELECT SUM(key = ?) AS pair, SUM(key = ?) AS net, SUM(key = ?) AS acct FROM login_failures WHERE key IN (?, ?, ?) AND at > ?',
  )
    .bind(`p:${ip}:${email}`, `i:${ip}`, `e:${email}`, `p:${ip}:${email}`, `i:${ip}`, `e:${email}`, since)
    .first<{ pair: number | null; net: number | null; acct: number | null }>();
  // The account-wide limit always applies, except to a browser that has signed in to
  // this account before (a signed "known device" cookie), so a stranger guessing
  // cannot lock the owner out of their own devices.
  const known = await isKnownDevice(c, email);
  if ((fails?.pair ?? 0) >= 10 || (fails?.net ?? 0) >= 50 || ((fails?.acct ?? 0) >= 100 && !known)) return c.json({ error: 'Too many tries. Wait 15 minutes and try again.' }, 429);

  const user = await c.env.DB.prepare('SELECT id, pass_hash FROM users WHERE email = ?').bind(email).first<{ id: string; pass_hash: string }>();
  // Hash even when there is no such user, so the answer takes as long either way.
  const ok = user ? await checkPassword(b.password ?? '', user.pass_hash) : (await hashPassword('x'), false);
  if (!user || !ok) {
    const now = Date.now();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO login_failures (key, at) VALUES (?, ?)').bind(`p:${ip}:${email}`, now),
      c.env.DB.prepare('INSERT INTO login_failures (key, at) VALUES (?, ?)').bind(`i:${ip}`, now),
      c.env.DB.prepare('INSERT INTO login_failures (key, at) VALUES (?, ?)').bind(`e:${email}`, now),
    ]);
    return c.json({ error: 'That email and password do not match.' }, 401);
  }
  const token = await startSession(c, user.id);
  await rememberDevice(c, email);
  // Apps keep the token themselves; browsers only get the httpOnly cookie.
  return c.json(b.app ? { ok: true, token } : { ok: true });
});

app.use('/api/*', async (c, next) => {
  const open = ['/api/health', '/api/setup', '/api/auth/login'];
  if (open.includes(c.req.path)) return next();
  return requireUser(c, next);
});

app.post('/api/auth/logout', async (c) => {
  await endSession(c);
  return c.json({ ok: true });
});

/* ------------------------------------------------------------------ me -- */

async function allowedBoxes(c: Context<AppEnv>) {
  return (await mailboxesOf(c.env, c.get('user'))).map((m) => m.address);
}

const inList = (n: number) => Array.from({ length: n }, () => '?').join(',');

app.get('/api/me', async (c) => {
  const user = c.get('user');
  const mailboxes = await mailboxesOf(c.env, user);
  const boxes = mailboxes.map((m) => m.address);
  const counts = boxes.length
    ? (
        await c.env.DB.prepare(
          `SELECT mailbox, folder, SUM(unread) AS unread, COUNT(*) AS total FROM messages
            WHERE mailbox IN (${inList(boxes.length)}) GROUP BY mailbox, folder`,
        )
          .bind(...boxes)
          .all<{ mailbox: string; folder: Folder; unread: number; total: number }>()
      ).results
    : [];
  return c.json({ user, mailboxes, counts, provider: c.env.MAIL_PROVIDER ?? 'resend', ai: !!c.env.ANTHROPIC_API_KEY });
});

app.patch('/api/me', async (c) => {
  const user = c.get('user');
  const b = await c.req.json<{ name?: string; signature?: string; password?: string; currentPassword?: string }>();
  if (b.password !== undefined) {
    if (b.password.length < 10) return c.json({ error: 'Use a password of at least 10 characters.' }, 400);
    const row = await c.env.DB.prepare('SELECT pass_hash FROM users WHERE id = ?').bind(user.id).first<{ pass_hash: string }>();
    if (!row || !(await checkPassword(b.currentPassword ?? '', row.pass_hash))) return c.json({ error: 'Your current password is not right.' }, 403);
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').bind(await hashPassword(b.password), user.id),
      // A new password signs out every other device.
      c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, c.get('sessionId')),
    ]);
  }
  if (b.name !== undefined || b.signature !== undefined) {
    await c.env.DB.prepare('UPDATE users SET name = ?, signature = ? WHERE id = ?')
      .bind((b.name ?? user.name).trim() || user.name, (b.signature ?? user.signature).slice(0, 4000), user.id)
      .run();
  }
  return c.json({ ok: true });
});

/* -------------------------------------------------------------- threads -- */

interface MessageRow {
  id: string;
  thread_id: string;
  mailbox: string;
  recipient: string;
  folder: Folder;
  direction: 'in' | 'out';
  message_id: string | null;
  refs: string | null;
  from_addr: string;
  from_name: string;
  reply_to: string | null;
  to_json: string;
  cc_json: string;
  subject: string;
  snippet: string;
  body_text: string;
  has_html: number;
  attachment_count: number;
  unread: number;
  starred: number;
  send_status: string | null;
  date: number;
}

/**
 * The thread list. folder is inbox | sent | archive | spam | trash | starred;
 * q searches subject, people and text across folders; before pages back in time.
 */
app.get('/api/threads', async (c) => {
  const boxes = await allowedBoxes(c);
  const mailbox = c.req.query('mailbox');
  const scope = mailbox ? boxes.filter((b) => b === mailbox.toLowerCase()) : boxes;
  if (!scope.length) return c.json({ threads: [] });

  const folder = c.req.query('folder') ?? 'inbox';
  const q = (c.req.query('q') ?? '').trim();
  const before = Number(c.req.query('before')) || Number.MAX_SAFE_INTEGER;
  const where = [`mailbox IN (${inList(scope.length)})`, 'date < ?'];
  const args: (string | number)[] = [...scope, before];
  if (q) {
    // Each word must match the start of a word; quotes keep FTS syntax out of it.
    const match = q
      .split(/\s+/)
      .map((w) => w.replace(/"/g, ''))
      .filter(Boolean)
      .map((w) => `"${w}"*`)
      .join(' ');
    where.push("id IN (SELECT id FROM messages_fts WHERE messages_fts MATCH ?) AND folder != 'trash'");
    args.push(match);
  } else if (folder === 'starred') {
    where.push("starred = 1 AND folder != 'trash'");
  } else if ((FOLDERS as readonly string[]).includes(folder)) {
    where.push('folder = ?');
    args.push(folder);
  } else {
    return c.json({ error: 'No such folder.' }, 400);
  }

  const { results } = await c.env.DB.prepare(
    `SELECT * FROM (
       SELECT id, thread_id, mailbox, recipient, folder, direction, from_addr, from_name, to_json, subject, snippet, date,
              ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY date DESC) AS rn,
              COUNT(*) OVER (PARTITION BY thread_id) AS count,
              SUM(unread) OVER (PARTITION BY thread_id) AS unread,
              MAX(starred) OVER (PARTITION BY thread_id) AS starred,
              SUM(attachment_count) OVER (PARTITION BY thread_id) AS attachments,
              GROUP_CONCAT(CASE WHEN direction = 'in' THEN COALESCE(NULLIF(from_name, ''), from_addr) END, '|') OVER (PARTITION BY thread_id) AS senders
         FROM messages WHERE ${where.join(' AND ')}
     ) WHERE rn = 1 ORDER BY date DESC LIMIT 50`,
  )
    .bind(...args)
    .all<Record<string, unknown>>();

  return c.json({
    threads: results.map((r) => ({
      id: r.thread_id,
      latestId: r.id,
      mailbox: r.mailbox,
      folder: r.folder,
      subject: r.subject,
      snippet: r.snippet,
      date: r.date,
      count: r.count,
      unread: Number(r.unread) > 0,
      starred: Number(r.starred) > 0,
      attachments: Number(r.attachments) > 0,
      direction: r.direction,
      from: { name: r.from_name, address: r.from_addr },
      to: JSON.parse(String(r.to_json)),
      senders: [...new Set(String(r.senders ?? '').split('|').filter(Boolean))].slice(0, 3),
    })),
  });
});

async function threadRows(c: Context<AppEnv>, threadId: string) {
  const boxes = await allowedBoxes(c);
  if (!boxes.length) return [];
  return (
    await c.env.DB.prepare(`SELECT * FROM messages WHERE thread_id = ? AND mailbox IN (${inList(boxes.length)}) ORDER BY date`)
      .bind(threadId, ...boxes)
      .all<MessageRow>()
  ).results;
}

app.get('/api/threads/:id', async (c) => {
  const rows = await threadRows(c, c.req.param('id')!);
  if (!rows.length) return c.json({ error: 'That conversation is not here.' }, 404);
  const atts = (
    await c.env.DB.prepare(
      `SELECT id, message_id, filename, mime, size, inline FROM attachments WHERE message_id IN (${inList(rows.length)}) AND inline = 0`,
    )
      .bind(...rows.map((r) => r.id))
      .all<{ id: string; message_id: string; filename: string; mime: string; size: number }>()
  ).results;
  const thread = await c.env.DB.prepare('SELECT subject FROM threads WHERE id = ?').bind(rows[0]!.thread_id).first<{ subject: string }>();
  const outIds = rows.filter((r) => r.direction === 'out').map((r) => r.id);
  const tracking = outIds.length
    ? (
        await c.env.DB.prepare(
          `SELECT message_id, SUM(kind = 'open') AS opens, SUM(kind = 'click') AS clicks, MAX(CASE WHEN kind = 'open' THEN at END) AS last_open
             FROM track_events WHERE message_id IN (${inList(outIds.length)}) GROUP BY message_id`,
        )
          .bind(...outIds)
          .all<{ message_id: string; opens: number; clicks: number; last_open: number | null }>()
      ).results
    : [];
  return c.json({
    id: rows[0]!.thread_id,
    subject: thread?.subject ?? rows[0]!.subject,
    messages: rows.map((r) => ({
      id: r.id,
      mailbox: r.mailbox,
      recipient: r.recipient,
      folder: r.folder,
      direction: r.direction,
      from: { name: r.from_name, address: r.from_addr },
      replyTo: r.reply_to,
      to: JSON.parse(r.to_json),
      cc: JSON.parse(r.cc_json),
      subject: r.subject,
      text: r.body_text,
      hasHtml: !!r.has_html,
      unread: !!r.unread,
      starred: !!r.starred,
      sendStatus: r.send_status,
      tracking: (r as MessageRow & { tracked?: number }).tracked
        ? (() => {
            const t = tracking.find((x) => x.message_id === r.id);
            return { opens: t?.opens ?? 0, clicks: t?.clicks ?? 0, lastOpen: t?.last_open ?? null };
          })()
        : null,
      date: r.date,
      attachments: atts.filter((a) => a.message_id === r.id).map(({ message_id: _m, ...a }) => a),
    })),
  });
});

/** Move, mark read or unread, or star many conversations at once. */
app.patch('/api/threads', async (c) => {
  const b = await c.req.json<{ ids?: string[]; folder?: Folder | 'restore'; unread?: boolean; starred?: boolean }>();
  const ids = (b.ids ?? []).slice(0, 500);
  const boxes = await allowedBoxes(c);
  if (!ids.length || !boxes.length) return c.json({ ok: true });
  const scope = `thread_id IN (${inList(ids.length)}) AND mailbox IN (${inList(boxes.length)})`;
  const args = [...ids, ...boxes];
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];

  if (b.folder === 'restore') {
    stmts.push(
      c.env.DB.prepare(`UPDATE messages SET folder = CASE direction WHEN 'out' THEN 'sent' ELSE 'inbox' END, folder_at = ? WHERE ${scope}`).bind(now, ...args),
    );
  } else if (b.folder === 'trash') {
    stmts.push(c.env.DB.prepare(`UPDATE messages SET folder = 'trash', folder_at = ? WHERE ${scope}`).bind(now, ...args));
  } else if (b.folder && ['inbox', 'archive', 'spam'].includes(b.folder)) {
    // Your own sent messages stay in Sent; the conversation's incoming mail moves.
    stmts.push(c.env.DB.prepare(`UPDATE messages SET folder = ?, folder_at = ? WHERE ${scope} AND direction = 'in'`).bind(b.folder, now, ...args));
  } else if (b.folder) {
    return c.json({ error: 'No such folder.' }, 400);
  }
  if (typeof b.unread === 'boolean') {
    // Marking unread flags only the newest message, like most mail apps.
    stmts.push(
      b.unread
        ? c.env.DB.prepare(
            `UPDATE messages SET unread = 1 WHERE id IN (SELECT id FROM messages m WHERE ${scope} AND direction = 'in' AND date = (SELECT MAX(date) FROM messages WHERE thread_id = m.thread_id AND direction = 'in'))`,
          ).bind(...args)
        : c.env.DB.prepare(`UPDATE messages SET unread = 0 WHERE ${scope}`).bind(...args),
    );
  }
  if (typeof b.starred === 'boolean') stmts.push(c.env.DB.prepare(`UPDATE messages SET starred = ? WHERE ${scope}`).bind(b.starred ? 1 : 0, ...args));
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

/** Delete for good: only what is already in Trash or Spam. */
app.delete('/api/threads', async (c) => {
  const b = await c.req.json<{ ids?: string[] }>();
  const ids = (b.ids ?? []).slice(0, 500);
  const boxes = await allowedBoxes(c);
  if (!ids.length || !boxes.length) return c.json({ ok: true });
  const rows = await c.env.DB.prepare(
    `SELECT id FROM messages WHERE thread_id IN (${inList(ids.length)}) AND mailbox IN (${inList(boxes.length)}) AND folder IN ('trash', 'spam')`,
  )
    .bind(...ids, ...boxes)
    .all<{ id: string }>();
  await purgeMessages(c.env, rows.results.map((r) => r.id));
  return c.json({ ok: true, deleted: rows.results.length });
});

/* ------------------------------------------------- message bodies, files -- */

async function messageFor(c: Context<AppEnv>, id: string) {
  const boxes = await allowedBoxes(c);
  if (!boxes.length) return null;
  return c.env.DB.prepare(`SELECT * FROM messages WHERE id = ? AND mailbox IN (${inList(boxes.length)})`)
    .bind(id, ...boxes)
    .first<MessageRow & { raw_key: string | null }>();
}

/** Signs inline-image links. Without SIGNING_SECRET those links are simply not made. */
const signingSecret = (c: Context<AppEnv>) => c.env.SIGNING_SECRET ?? '';

/**
 * The HTML body, with inline images (cid:) pointed at short-lived signed links.
 * The app shows it in a sandboxed frame with no scripts and, until you ask,
 * no remote images.
 */
app.get('/api/messages/:id/html', async (c) => {
  const m = await messageFor(c, c.req.param('id')!);
  if (!m?.has_html) return c.json({ error: 'No HTML for this message.' }, 404);
  const obj = await c.env.BLOBS.get(`html/${m.id}`);
  if (!obj) return c.json({ error: 'The message body is missing.' }, 404);
  let html = await obj.text();
  const inline = (
    await c.env.DB.prepare('SELECT id, content_id FROM attachments WHERE message_id = ? AND content_id IS NOT NULL').bind(m.id).all<{ id: string; content_id: string }>()
  ).results;
  const exp = Date.now() + 6 * 3600_000;
  for (const a of signingSecret(c) ? inline : []) {
    const url = `/a/${a.id}?e=${exp}&s=${await sign(signingSecret(c), `${a.id}.${exp}`)}`;
    html = html.split(`cid:${a.content_id}`).join(url);
  }
  return c.json({ html });
});

const safeName = (name: string) => name.replace(/[\r\n"\\/]/g, '_').slice(0, 200) || 'attachment';
const BLOB_HEADERS = {
  'content-security-policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
  'x-content-type-options': 'nosniff',
};

app.get('/api/attachments/:id', async (c) => {
  const boxes = await allowedBoxes(c);
  if (!boxes.length) return c.json({ error: 'Not found.' }, 404);
  const a = await c.env.DB.prepare(
    `SELECT a.* FROM attachments a JOIN messages m ON m.id = a.message_id WHERE a.id = ? AND m.mailbox IN (${inList(boxes.length)})`,
  )
    .bind(c.req.param('id'), ...boxes)
    .first<{ filename: string; mime: string; blob_key: string }>();
  const obj = a && (await c.env.BLOBS.get(a.blob_key));
  if (!a || !obj) return c.json({ error: 'Not found.' }, 404);
  return new Response(obj.body, {
    headers: {
      ...BLOB_HEADERS,
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${safeName(a.filename)}"; filename*=UTF-8''${encodeURIComponent(a.filename)}`,
      'cache-control': 'private, no-store',
    },
  });
});

app.get('/api/messages/:id/raw', async (c) => {
  const m = await messageFor(c, c.req.param('id')!);
  const obj = m?.raw_key && (await c.env.BLOBS.get(m.raw_key));
  if (!obj) return c.json({ error: 'No original is stored for this message.' }, 404);
  return new Response(obj.body, {
    headers: { ...BLOB_HEADERS, 'content-type': 'message/rfc822', 'content-disposition': `attachment; filename="${m.id}.eml"`, 'cache-control': 'private, no-store' },
  });
});

/** Inline images inside messages, by signed link (the sandboxed frame sends no cookies). */
app.get('/a/:id', async (c) => {
  const id = c.req.param('id')!;
  const exp = Number(c.req.query('e'));
  const sig = c.req.query('s') ?? '';
  if (!signingSecret(c) || !exp || exp < Date.now() || !sameString(sig, await sign(signingSecret(c), `${id}.${exp}`))) return c.text('Link expired.', 403);
  const a = await c.env.DB.prepare('SELECT mime, blob_key FROM attachments WHERE id = ?').bind(id).first<{ mime: string; blob_key: string }>();
  const obj = a && (await c.env.BLOBS.get(a.blob_key));
  // Images only, and never SVG, which can carry script.
  if (!a || !obj || !/^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(a.mime)) return c.text('Not found.', 404);
  return new Response(obj.body, { headers: { ...BLOB_HEADERS, 'content-type': a.mime, 'cache-control': 'private, max-age=3600' } });
});

/* ----------------------------------------------------------------- send -- */

interface SendBody {
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  text?: string;
  /** The message being replied to or forwarded (its ItsMail id). */
  replyTo?: string;
  forwardOf?: string;
  /** Count opens and link clicks for this message. */
  track?: boolean;
  attachments?: { filename: string; contentType: string; data: string }[];
}

/** May this user send as that address? Yes for their own addresses, and for anything at a catch-all domain they hold. */
async function mailboxForSender(c: Context<AppEnv>, boxes: string[], from: string): Promise<string | null> {
  const f = from.toLowerCase();
  if (boxes.includes(f)) return f;
  const wild = `*@${f.split('@')[1]}`;
  if (!boxes.includes(wild)) return null;
  // A catch-all does not cover an address that has its own row: that one has its own people.
  const own = await c.env.DB.prepare('SELECT 1 FROM addresses WHERE address = ?').bind(f).first();
  return own ? null : wild;
}

function textToHtml(text: string): string {
  const body = escapeHtml(text)
    .replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')
    .replace(/\r?\n/g, '<br>');
  return `<!doctype html><html><body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:1.55;color:#111">${body}</body></html>`;
}

app.post('/api/send', async (c) => {
  const user = c.get('user');
  const b = await c.req.json<SendBody>();
  const boxes = await allowedBoxes(c);
  const from = (b.from ?? '').trim().toLowerCase();
  const mailbox = isEmail(from) ? await mailboxForSender(c, boxes, from) : null;
  if (!mailbox) return c.json({ error: 'You cannot send from that address.' }, 403);

  const clean = (list?: string[]) => [...new Set((list ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))];
  const to = clean(b.to);
  const cc = clean(b.cc);
  const bcc = clean(b.bcc);
  const bad = [...to, ...cc, ...bcc].find((a) => !isEmail(a));
  if (bad) return c.json({ error: `"${bad}" is not an email address.` }, 400);
  if (!to.length && !cc.length && !bcc.length) return c.json({ error: 'Add someone to send to.' }, 400);
  if (to.length + cc.length + bcc.length > 50) return c.json({ error: 'Send to 50 people at most.' }, 400);

  const files = (b.attachments ?? []).map((a) => ({ filename: safeName(a.filename), contentType: a.contentType || 'application/octet-stream', content: fromBase64(a.data) }));
  if (files.reduce((n, f) => n + f.content.byteLength, 0) > MAX_ATTACH_BYTES) return c.json({ error: 'Attachments can be 25 MB in all.' }, 400);

  // Forwarding: bring the original's attachments along.
  if (b.forwardOf) {
    const orig = await messageFor(c, b.forwardOf);
    if (orig) {
      const atts = (await c.env.DB.prepare('SELECT filename, mime, blob_key FROM attachments WHERE message_id = ? AND inline = 0').bind(orig.id).all<{ filename: string; mime: string; blob_key: string }>()).results;
      for (const a of atts) {
        const obj = await c.env.BLOBS.get(a.blob_key);
        if (obj) files.push({ filename: a.filename, contentType: a.mime, content: new Uint8Array(await obj.arrayBuffer()) });
      }
    }
  }

  const headers: Record<string, string> = {};
  let inReplyTo: string | undefined;
  let references: string | undefined;
  if (b.replyTo) {
    const orig = await messageFor(c, b.replyTo);
    if (orig?.message_id) {
      inReplyTo = orig.message_id;
      references = [orig.refs, orig.message_id].filter(Boolean).join(' ').split(/\s+/).slice(-20).join(' ');
      headers['In-Reply-To'] = inReplyTo;
      headers['References'] = references;
    }
  }
  const id = newId();
  const messageId = `<${id}@${from.split('@')[1]}>`;
  headers['Message-ID'] = messageId;

  const subject = (b.subject ?? '').slice(0, 900);
  const text = (b.text ?? '').slice(0, 500_000);
  const html = textToHtml(text);
  // Tracked mail goes out with its own link ids and a 1-pixel image; your stored copy stays clean.
  const links: { id: string; url: string }[] = [];
  let outgoing = html;
  if (b.track) {
    const origin = new URL(c.req.url).origin;
    outgoing = html.replace(/href="([^"]+)"/g, (_m, url: string) => {
      const link = { id: newId(), url: url.replace(/&amp;/g, '&') };
      links.push(link);
      return `href="${origin}/c/${link.id}"`;
    });
    outgoing = outgoing.replace('</body>', `<img src="${origin}/t/${id}.gif" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0"></body>`);
  }
  const name = (await mailboxesOf(c.env, user)).find((m) => m.address === from)?.name || user.name;

  let providerId: string;
  try {
    ({ id: providerId } = await provider(c.env).send({ from: { name, address: from }, to, cc, bcc, subject, text, html: outgoing, headers, attachments: files }));
  } catch (err) {
    return c.json({ error: `Not sent: ${(err as Error).message}` }, 502);
  }

  const saved = await saveMessage(c.env, {
    id,
    mailbox,
    recipient: from,
    folder: 'sent',
    direction: 'out',
    messageId,
    inReplyTo,
    references,
    from: { name, address: from },
    to: to.map((address) => ({ name: '', address })),
    cc: cc.map((address) => ({ name: '', address })),
    subject,
    text,
    html,
    attachments: files.map((f) => ({ filename: f.filename, mime: f.contentType, content: f.content })),
    size: text.length + files.reduce((n, f) => n + f.content.byteLength, 0),
    date: Date.now(),
    unread: false,
    sendStatus: 'sent',
    providerId,
    tracked: !!b.track,
  });
  if (links.length) await c.env.DB.batch(links.map((l) => c.env.DB.prepare('INSERT INTO track_links (id, message_id, url) VALUES (?, ?, ?)').bind(l.id, saved.id, l.url)));
  return c.json({ ok: true, id: saved.id, threadId: saved.threadId });
});

function fromBase64(data: string): Uint8Array {
  const clean = data.replace(/^data:[^,]*,/, '');
  return clean.includes('-') || clean.includes('_') ? fromB64url(clean) : Uint8Array.from(atob(clean), (ch) => ch.charCodeAt(0));
}

/* ------------------------------------------------------------------- ai -- */

app.post('/api/ai/draft', async (c) => {
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: 'AI drafting is not set up on this server.' }, 404);
  const b = await c.req.json<{ instruction?: string; current?: string; replyTo?: string; subject?: string }>();
  let thread: { from: string; date: number; text: string }[] = [];
  let subject = b.subject ?? '';
  if (b.replyTo) {
    const m = await messageFor(c, b.replyTo);
    if (m) {
      thread = (await threadRows(c, m.thread_id)).filter((r) => r.date <= m.date).map((r) => ({ from: r.from_name ? `${r.from_name} <${r.from_addr}>` : r.from_addr, date: r.date, text: r.body_text }));
      subject ||= m.subject;
    }
  }
  try {
    const text = await draftEmail(c.env, { user: c.get('user'), instruction: (b.instruction ?? '').slice(0, 2000), current: b.current ?? '', thread, subject });
    return c.json({ text });
  } catch (err) {
    console.error('itsmail: AI draft failed', err);
    return c.json({ error: `AI drafting failed: ${(err as Error).message}` }, 502);
  }
});

/* ------------------------------------------------------------ analytics -- */

app.get('/api/analytics', async (c) => {
  const all = await allowedBoxes(c);
  const want = c.req.query('mailbox');
  const boxes = want ? all.filter((b) => b === want.toLowerCase()) : all;
  const days = Math.min(Math.max(Number(c.req.query('days')) || 30, 1), 365);
  const tz = Math.max(-840, Math.min(840, Number(c.req.query('tz')) || 0)); // minutes east of UTC
  const since = Date.now() - days * 86400_000;
  if (!boxes.length) return c.json({ days, daily: [], totals: {}, addresses: [], senders: [], tracking: {}, response: {} });
  const scope = `mailbox IN (${inList(boxes.length)})`;
  const db = c.env.DB;

  const [daily, perBox, senders, tracking, pairs] = await db.batch([
    db.prepare(`SELECT date(date / 1000 + ? * 60, 'unixepoch') AS day, direction, COUNT(*) AS n FROM messages WHERE ${scope} AND date >= ? AND folder != 'spam' GROUP BY day, direction ORDER BY day`).bind(tz, ...boxes, since),
    db.prepare(`SELECT mailbox, SUM(direction = 'in') AS received, SUM(direction = 'out') AS sent, SUM(unread AND folder = 'inbox') AS unread FROM messages WHERE ${scope} AND date >= ? GROUP BY mailbox ORDER BY received DESC`).bind(...boxes, since),
    db.prepare(`SELECT from_addr AS address, MAX(from_name) AS name, COUNT(*) AS n FROM messages WHERE ${scope} AND date >= ? AND direction = 'in' AND folder != 'spam' GROUP BY from_addr ORDER BY n DESC LIMIT 8`).bind(...boxes, since),
    db.prepare(
      `SELECT COUNT(*) AS tracked,
              SUM(EXISTS (SELECT 1 FROM track_events e WHERE e.message_id = m.id AND e.kind = 'open')) AS opened,
              SUM(EXISTS (SELECT 1 FROM track_events e WHERE e.message_id = m.id AND e.kind = 'click')) AS clicked
         FROM messages m WHERE ${scope} AND date >= ? AND direction = 'out' AND tracked = 1`,
    ).bind(...boxes, since),
    db.prepare(
      `SELECT i.date AS t_in, (SELECT MIN(o.date) FROM messages o WHERE o.thread_id = i.thread_id AND o.direction = 'out' AND o.date > i.date) AS t_out
         FROM messages i WHERE i.${scope} AND i.date >= ? AND i.direction = 'in' AND i.folder != 'spam' LIMIT 3000`,
    ).bind(...boxes, since),
  ]);

  // How long the team takes to answer: the first reply after each incoming message.
  const waits = (pairs!.results as { t_in: number; t_out: number | null }[]).filter((p) => p.t_out).map((p) => p.t_out! - p.t_in).sort((a, b) => a - b);
  const received = (daily!.results as { direction: string; n: number }[]).filter((d) => d.direction === 'in').reduce((n, d) => n + d.n, 0);
  const sent = (daily!.results as { direction: string; n: number }[]).filter((d) => d.direction === 'out').reduce((n, d) => n + d.n, 0);
  const t = (tracking!.results[0] ?? {}) as { tracked?: number; opened?: number; clicked?: number };

  return c.json({
    days,
    daily: daily!.results,
    totals: { received, sent },
    addresses: perBox!.results,
    senders: senders!.results,
    tracking: { tracked: t.tracked ?? 0, opened: t.opened ?? 0, clicked: t.clicked ?? 0 },
    response: {
      replied: waits.length,
      of: pairs!.results.length,
      median: waits.length ? waits[Math.floor(waits.length / 2)] : null,
    },
  });
});

/* ---------------------------------------------------------------- admin -- */

app.use('/api/admin/*', requireAdmin);

app.get('/api/admin/addresses', async (c) => {
  const [addresses, members] = await Promise.all([
    c.env.DB.prepare('SELECT address, name FROM addresses ORDER BY address').all<{ address: string; name: string }>(),
    c.env.DB.prepare('SELECT address, user_id FROM address_members').all<{ address: string; user_id: string }>(),
  ]);
  return c.json({
    addresses: addresses.results.map((a) => ({ ...a, members: members.results.filter((m) => m.address === a.address).map((m) => m.user_id) })),
  });
});

app.post('/api/admin/addresses', async (c) => {
  const b = await c.req.json<{ address?: string; name?: string; members?: string[] }>();
  const address = (b.address ?? '').trim().toLowerCase();
  if (!validAddress(address)) return c.json({ error: 'Use a full address like hello@example.com, or *@example.com for everything else.' }, 400);
  const res = await c.env.DB.prepare('INSERT OR IGNORE INTO addresses (address, name, created_at) VALUES (?, ?, ?)').bind(address, (b.name ?? '').trim(), Date.now()).run();
  if (!res.meta.changes) return c.json({ error: 'That address is already here.' }, 409);
  await setMembers(c, address, b.members ?? []);
  return c.json({ ok: true });
});

async function setMembers(c: Context<AppEnv>, address: string, members: string[]) {
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM address_members WHERE address = ?').bind(address),
    ...[...new Set(members)].map((u) => c.env.DB.prepare('INSERT OR IGNORE INTO address_members (address, user_id) SELECT ?, id FROM users WHERE id = ?').bind(address, u)),
  ]);
}

app.patch('/api/admin/addresses/:address', async (c) => {
  const address = decodeURIComponent(c.req.param('address')!).toLowerCase();
  const b = await c.req.json<{ name?: string; members?: string[] }>();
  if (b.name !== undefined) await c.env.DB.prepare('UPDATE addresses SET name = ? WHERE address = ?').bind(b.name.trim(), address).run();
  if (b.members) await setMembers(c, address, b.members);
  return c.json({ ok: true });
});

app.delete('/api/admin/addresses/:address', async (c) => {
  const address = decodeURIComponent(c.req.param('address')!).toLowerCase();
  const used = await c.env.DB.prepare('SELECT 1 FROM messages WHERE mailbox = ? LIMIT 1').bind(address).first();
  if (used) return c.json({ error: 'This address has mail. Move or delete its mail first, so nothing is lost.' }, 409);
  await c.env.DB.prepare('DELETE FROM addresses WHERE address = ?').bind(address).run();
  return c.json({ ok: true });
});

app.get('/api/admin/users', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, email, name, role, created_at FROM users ORDER BY name').all();
  return c.json({ users: results });
});

app.post('/api/admin/users', async (c) => {
  const b = await c.req.json<{ email?: string; name?: string; password?: string; role?: string; addresses?: string[] }>();
  if (!isEmail(b.email) || !b.name?.trim()) return c.json({ error: 'Enter a name and email.' }, 400);
  if ((b.password ?? '').length < 10) return c.json({ error: 'Use a password of at least 10 characters.' }, 400);
  const id = newId();
  const res = await c.env.DB.prepare('INSERT OR IGNORE INTO users (id, email, name, pass_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, b.email.toLowerCase(), b.name.trim(), await hashPassword(b.password!), b.role === 'admin' ? 'admin' : 'member', Date.now())
    .run();
  if (!res.meta.changes) return c.json({ error: 'Someone already uses that email.' }, 409);
  if (b.addresses?.length) {
    await c.env.DB.batch(b.addresses.map((a) => c.env.DB.prepare('INSERT OR IGNORE INTO address_members (address, user_id) SELECT address, ? FROM addresses WHERE address = ?').bind(id, a.toLowerCase())));
  }
  return c.json({ ok: true, id });
});

app.patch('/api/admin/users/:id', async (c) => {
  const id = c.req.param('id')!;
  const b = await c.req.json<{ name?: string; role?: string; password?: string }>();
  if (b.role !== undefined && id === c.get('user').id && b.role !== 'admin') return c.json({ error: 'You cannot remove your own admin access.' }, 400);
  const stmts: D1PreparedStatement[] = [];
  if (b.name?.trim()) stmts.push(c.env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(b.name.trim(), id));
  if (b.role) stmts.push(c.env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role === 'admin' ? 'admin' : 'member', id));
  if (b.password !== undefined) {
    if (b.password.length < 10) return c.json({ error: 'Use a password of at least 10 characters.' }, 400);
    stmts.push(c.env.DB.prepare('UPDATE users SET pass_hash = ? WHERE id = ?').bind(await hashPassword(b.password), id));
    stmts.push(c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id));
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

app.delete('/api/admin/users/:id', async (c) => {
  const id = c.req.param('id')!;
  if (id === c.get('user').id) return c.json({ error: 'You cannot remove yourself.' }, 400);
  await c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

/* -------------------------------------------------------------- tracking -- */

const PIXEL = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (ch) => ch.charCodeAt(0));

/** The 1-pixel image in tracked mail: counts an open. Mail apps that load images early (Apple Mail) count too. */
app.get('/t/:file', async (c) => {
  const id = c.req.param('file')!.replace(/\.gif$/, '');
  if (/^[a-z0-9]{10,40}$/.test(id)) {
    c.executionCtx.waitUntil(
      c.env.DB.prepare("INSERT INTO track_events (message_id, kind, at) SELECT id, 'open', ? FROM messages WHERE id = ? AND tracked = 1").bind(Date.now(), id).run(),
    );
  }
  return new Response(PIXEL, { headers: { 'content-type': 'image/gif', 'cache-control': 'no-store, private', 'x-robots-tag': 'noindex' } });
});

/** A tracked link: counts the click, then goes where the message said. Only to stored links, never to a URL from the request. */
app.get('/c/:id', async (c) => {
  const link = await c.env.DB.prepare('SELECT message_id, url FROM track_links WHERE id = ?').bind(c.req.param('id')).first<{ message_id: string; url: string }>();
  if (!link || !/^https?:\/\//i.test(link.url)) return c.text('This link is no longer available.', 404);
  c.executionCtx.waitUntil(
    c.env.DB.prepare("INSERT INTO track_events (message_id, kind, link_id, at) VALUES (?, 'click', ?, ?)").bind(link.message_id, c.req.param('id'), Date.now()).run(),
  );
  return c.redirect(link.url, 302);
});

/** Housekeeping, run daily: empty old Trash and Spam, and forget expired sessions. */
export async function tidy(env: AppEnv['Bindings']) {
  const cutoff = Date.now() - 30 * 86400_000;
  for (;;) {
    const old = await env.DB.prepare("SELECT id FROM messages WHERE folder IN ('trash', 'spam') AND COALESCE(folder_at, received_at) < ? LIMIT 200").bind(cutoff).all<{ id: string }>();
    if (!old.results.length) break;
    await purgeMessages(env, old.results.map((r) => r.id));
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare('DELETE FROM login_failures WHERE at < ?').bind(Date.now() - 86400_000),
  ]);
}

