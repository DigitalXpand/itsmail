import type { Context, Next } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { Env, User } from './env';
import { b64url, sha256 } from './util';

export const COOKIE = 'itsmail_session';
const MONTH = 30 * 24 * 3600 * 1000;

export type AppEnv = { Bindings: Env; Variables: { user: User; sessionId: string } };

/** Starts a session and returns its token: set as a cookie for the browser, returned for apps. */
export async function startSession(c: Context<AppEnv>, userId: string): Promise<string> {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await c.env.DB.prepare('INSERT INTO sessions (id, user_id, agent, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256(token), userId, (c.req.header('user-agent') ?? '').slice(0, 200), now, now + MONTH)
    .run();
  setCookie(c, COOKIE, token, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === 'https:',
    sameSite: 'Lax',
    path: '/',
    maxAge: MONTH / 1000,
  });
  return token;
}

export async function endSession(c: Context<AppEnv>) {
  await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(c.get('sessionId')).run();
  deleteCookie(c, COOKIE, { path: '/' });
}

/**
 * Who is asking: a browser's cookie, or an app's "Authorization: Bearer" token.
 * Cookie requests that change anything must also send "X-ItsMail: 1": a page on
 * another site cannot add that header, so it cannot act for a signed-in user.
 */
export async function requireUser(c: Context<AppEnv>, next: Next) {
  const bearer = c.req.header('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const token = bearer ?? getCookie(c, COOKIE);
  if (!token) return c.json({ error: 'Sign in first.' }, 401);
  if (!bearer && !['GET', 'HEAD'].includes(c.req.method) && c.req.header('x-itsmail') !== '1') {
    return c.json({ error: 'Missing X-ItsMail header.' }, 403);
  }
  const id = await sha256(token);
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.signature, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  )
    .bind(id)
    .first<User & { expires_at: number }>();
  if (!row || row.expires_at < Date.now()) return c.json({ error: 'Your session has ended. Sign in again.' }, 401);
  c.set('user', { id: row.id, email: row.email, name: row.name, role: row.role, signature: row.signature });
  c.set('sessionId', id);
  await next();
}

export async function requireAdmin(c: Context<AppEnv>, next: Next) {
  if (c.get('user').role !== 'admin') return c.json({ error: 'Only an admin can do that.' }, 403);
  await next();
}

/** The mailboxes (address rows) a user may read and send from. */
export async function mailboxesOf(env: Env, user: User): Promise<{ address: string; name: string }[]> {
  const q =
    user.role === 'admin'
      ? env.DB.prepare('SELECT address, name FROM addresses ORDER BY address')
      : env.DB.prepare(
          'SELECT a.address, a.name FROM addresses a JOIN address_members m ON m.address = a.address WHERE m.user_id = ? ORDER BY a.address',
        ).bind(user.id);
  return (await q.all<{ address: string; name: string }>()).results;
}
