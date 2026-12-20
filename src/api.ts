/** The ItsMail API, as the web app uses it. A mobile app calls the same routes with a Bearer token. */

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'x-itsmail': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(data.error ?? `The server answered ${res.status}.`, res.status);
  return data as T;
}

export type Folder = 'inbox' | 'starred' | 'sent' | 'archive' | 'spam' | 'trash';
export interface Person {
  name: string;
  address: string;
}
export interface User {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'member';
  signature: string;
}
export interface Me {
  user: User;
  mailboxes: { address: string; name: string }[];
  counts: { mailbox: string; folder: string; unread: number; total: number }[];
  provider: string;
  ai: boolean;
}
export interface ThreadSummary {
  id: string;
  latestId: string;
  mailbox: string;
  folder: string;
  subject: string;
  snippet: string;
  date: number;
  count: number;
  unread: boolean;
  starred: boolean;
  attachments: boolean;
  direction: 'in' | 'out';
  from: Person;
  to: Person[];
  senders: string[];
}
export interface Attachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
}
export interface Message {
  id: string;
  mailbox: string;
  recipient: string;
  folder: string;
  direction: 'in' | 'out';
  from: Person;
  replyTo: string | null;
  to: Person[];
  cc: Person[];
  subject: string;
  text: string;
  hasHtml: boolean;
  unread: boolean;
  starred: boolean;
  sendStatus: string | null;
  tracking: { opens: number; clicks: number; lastOpen: number | null } | null;
  date: number;
  attachments: Attachment[];
}
export interface Thread {
  id: string;
  subject: string;
  messages: Message[];
}
export interface Analytics {
  days: number;
  daily: { day: string; direction: 'in' | 'out'; n: number }[];
  totals: { received: number; sent: number };
  addresses: { mailbox: string; received: number; sent: number; unread: number }[];
  senders: { address: string; name: string; n: number }[];
  tracking: { tracked: number; opened: number; clicked: number };
  response: { replied: number; of: number; median: number | null };
}
export interface OutgoingAttachment {
  filename: string;
  contentType: string;
  data: string;
}

export const api = {
  setupNeeded: () => call<{ needed: boolean }>('GET', '/setup'),
  setup: (b: { token: string; name: string; email: string; password: string; addresses: string[] }) => call('POST', '/setup', b),
  login: (email: string, password: string) => call('POST', '/auth/login', { email, password }),
  logout: () => call('POST', '/auth/logout'),
  me: () => call<Me>('GET', '/me'),
  updateMe: (b: { name?: string; signature?: string; password?: string; currentPassword?: string }) => call('PATCH', '/me', b),
  threads: (p: { folder: Folder; mailbox?: string | null; q?: string; before?: number }) => {
    const qs = new URLSearchParams({ folder: p.folder });
    if (p.mailbox) qs.set('mailbox', p.mailbox);
    if (p.q) qs.set('q', p.q);
    if (p.before) qs.set('before', String(p.before));
    return call<{ threads: ThreadSummary[] }>('GET', `/threads?${qs}`);
  },
  thread: (id: string) => call<Thread>('GET', `/threads/${encodeURIComponent(id)}`),
  update: (ids: string[], change: { folder?: string; unread?: boolean; starred?: boolean }) => call('PATCH', '/threads', { ids, ...change }),
  destroy: (ids: string[]) => call('DELETE', '/threads', { ids }),
  html: (id: string) => call<{ html: string }>('GET', `/messages/${id}/html`),
  send: (b: { from: string; to: string[]; cc: string[]; bcc: string[]; subject: string; text: string; replyTo?: string; forwardOf?: string; track: boolean; attachments: OutgoingAttachment[] }) =>
    call<{ id: string; threadId: string }>('POST', '/send', b),
  aiDraft: (b: { instruction: string; current: string; replyTo?: string; subject?: string }) => call<{ text: string }>('POST', '/ai/draft', b),
  analytics: (days: number, mailbox?: string | null) => {
    const qs = new URLSearchParams({ days: String(days), tz: String(-new Date().getTimezoneOffset()) });
    if (mailbox) qs.set('mailbox', mailbox);
    return call<Analytics>('GET', `/analytics?${qs}`);
  },
  addresses: () => call<{ addresses: { address: string; name: string; members: string[] }[] }>('GET', '/admin/addresses'),
  addAddress: (b: { address: string; name: string; members: string[] }) => call('POST', '/admin/addresses', b),
  updateAddress: (address: string, b: { name?: string; members?: string[] }) => call('PATCH', `/admin/addresses/${encodeURIComponent(address)}`, b),
  removeAddress: (address: string) => call('DELETE', `/admin/addresses/${encodeURIComponent(address)}`),
  users: () => call<{ users: { id: string; email: string; name: string; role: string }[] }>('GET', '/admin/users'),
  addUser: (b: { email: string; name: string; password: string; role: string; addresses: string[] }) => call('POST', '/admin/users', b),
  updateUser: (id: string, b: { name?: string; role?: string; password?: string }) => call('PATCH', `/admin/users/${id}`, b),
  removeUser: (id: string) => call('DELETE', `/admin/users/${id}`),
};
