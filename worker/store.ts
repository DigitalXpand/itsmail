import type { Env } from './env';
import { baseSubject, newId, snippetOf } from './util';

export interface Person {
  name: string;
  address: string;
}

export interface NewAttachment {
  filename: string;
  mime: string;
  content: Uint8Array;
  contentId?: string;
  inline?: boolean;
}

export interface NewMessage {
  id?: string;
  mailbox: string;
  recipient: string;
  folder: 'inbox' | 'sent' | 'spam';
  direction: 'in' | 'out';
  messageId?: string;
  inReplyTo?: string;
  references?: string;
  from: Person;
  replyTo?: string;
  to: Person[];
  cc: Person[];
  subject: string;
  text: string;
  html?: string;
  attachments: NewAttachment[];
  size: number;
  rawKey?: string;
  date: number;
  unread: boolean;
  sendStatus?: 'sent' | 'failed';
  tracked?: boolean;
  providerId?: string;
}

const ids = (s?: string) => (s ?? '').match(/<[^<>\s]+>/g) ?? [];

/**
 * Which conversation a message belongs to. By its In-Reply-To and References
 * headers first; failing that, a reply ("Re: …") to the same subject with the
 * same person in the same mailbox in the last 60 days.
 */
async function threadFor(env: Env, m: NewMessage): Promise<string | null> {
  const refs = [...ids(m.inReplyTo), ...ids(m.references)].slice(-20);
  if (refs.length) {
    const row = await env.DB.prepare(
      `SELECT thread_id FROM messages WHERE mailbox = ? AND message_id IN (${refs.map(() => '?').join(',')}) ORDER BY date DESC LIMIT 1`,
    )
      .bind(m.mailbox, ...refs)
      .first<{ thread_id: string }>();
    if (row) return row.thread_id;
  }
  const isReply = /^\s*(re|aw|sv|vs)\s*:/i.test(m.subject);
  const base = baseSubject(m.subject);
  if (!isReply || !base) return null;
  const other = m.direction === 'in' ? m.from.address : m.to[0]?.address;
  if (!other) return null;
  const candidates = await env.DB.prepare(
    `SELECT thread_id, subject FROM messages
      WHERE mailbox = ? AND date > ? AND (from_addr = ? COLLATE NOCASE OR to_json LIKE ?)
      ORDER BY date DESC LIMIT 30`,
  )
    .bind(m.mailbox, m.date - 60 * 86400_000, other, `%${other.replace(/[%_]/g, '')}%`)
    .all<{ thread_id: string; subject: string }>();
  return candidates.results.find((r) => baseSubject(r.subject) === base)?.thread_id ?? null;
}

/** Saves a message, its HTML and attachments, and files it in a thread. Returns its id. */
export async function saveMessage(env: Env, m: NewMessage): Promise<{ id: string; threadId: string }> {
  const id = m.id ?? newId();
  const now = Date.now();

  if (m.html) await env.BLOBS.put(`html/${id}`, m.html, { httpMetadata: { contentType: 'text/html; charset=utf-8' } });
  const atts = [];
  for (const a of m.attachments) {
    const attId = newId();
    const key = `att/${id}/${attId}`;
    await env.BLOBS.put(key, a.content, { httpMetadata: { contentType: a.mime || 'application/octet-stream' } });
    atts.push({ ...a, attId, key });
  }

  let threadId = await threadFor(env, m);
  const stmts: D1PreparedStatement[] = [];
  if (threadId) {
    stmts.push(env.DB.prepare('UPDATE threads SET last_at = MAX(last_at, ?) WHERE id = ?').bind(m.date, threadId));
  } else {
    threadId = newId();
    stmts.push(env.DB.prepare('INSERT INTO threads (id, subject, last_at) VALUES (?, ?, ?)').bind(threadId, m.subject, m.date));
  }
  stmts.push(
    env.DB.prepare(
      `INSERT INTO messages (id, thread_id, mailbox, recipient, folder, direction, message_id, in_reply_to, refs,
         from_addr, from_name, reply_to, to_json, cc_json, subject, snippet, body_text, has_html, attachment_count,
         size, raw_key, unread, starred, send_status, provider_id, date, received_at, tracked)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      threadId,
      m.mailbox,
      m.recipient,
      m.folder,
      m.direction,
      m.messageId ?? null,
      m.inReplyTo ?? null,
      m.references ?? null,
      m.from.address.toLowerCase(),
      m.from.name,
      m.replyTo ?? null,
      JSON.stringify(m.to),
      JSON.stringify(m.cc),
      m.subject,
      snippetOf(m.text),
      m.text.slice(0, 200_000),
      m.html ? 1 : 0,
      atts.filter((a) => !a.inline).length,
      m.size,
      m.rawKey ?? null,
      m.unread ? 1 : 0,
      m.sendStatus ?? null,
      m.providerId ?? null,
      m.date,
      now,
      m.tracked ? 1 : 0,
    ),
  );
  for (const a of atts) {
    stmts.push(
      env.DB.prepare(
        'INSERT INTO attachments (id, message_id, filename, mime, size, content_id, inline, blob_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(a.attId, id, a.filename, a.mime, a.content.byteLength, a.contentId?.replace(/^<|>$/g, '') ?? null, a.inline ? 1 : 0, a.key),
    );
  }
  stmts.push(
    env.DB.prepare('INSERT INTO messages_fts (id, subject, sender, body) VALUES (?, ?, ?, ?)').bind(
      id,
      m.subject,
      `${m.from.name} ${m.from.address} ${m.to.map((p) => `${p.name} ${p.address}`).join(' ')}`,
      m.text.slice(0, 50_000),
    ),
  );
  await env.DB.batch(stmts);
  return { id, threadId };
}

/** Deletes messages for good: rows, search entries and every stored file. */
export async function purgeMessages(env: Env, messageIds: string[]) {
  if (!messageIds.length) return;
  const marks = messageIds.map(() => '?').join(',');
  const rows = await env.DB.prepare(`SELECT id, raw_key, has_html FROM messages WHERE id IN (${marks})`).bind(...messageIds).all<{ id: string; raw_key: string | null; has_html: number }>();
  const atts = await env.DB.prepare(`SELECT blob_key FROM attachments WHERE message_id IN (${marks})`).bind(...messageIds).all<{ blob_key: string }>();
  const keys = [
    ...rows.results.flatMap((r) => [r.raw_key, r.has_html ? `html/${r.id}` : null]),
    ...atts.results.map((a) => a.blob_key),
  ].filter((k): k is string => !!k);
  for (let i = 0; i < keys.length; i += 1000) await env.BLOBS.delete(keys.slice(i, i + 1000));
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM attachments WHERE message_id IN (${marks})`).bind(...messageIds),
    env.DB.prepare(`DELETE FROM messages_fts WHERE id IN (${marks})`).bind(...messageIds),
    env.DB.prepare(`DELETE FROM track_events WHERE message_id IN (${marks})`).bind(...messageIds),
    env.DB.prepare(`DELETE FROM track_links WHERE message_id IN (${marks})`).bind(...messageIds),
    env.DB.prepare(`DELETE FROM messages WHERE id IN (${marks})`).bind(...messageIds),
    env.DB.prepare('DELETE FROM threads WHERE id NOT IN (SELECT DISTINCT thread_id FROM messages)'),
  ]);
}
