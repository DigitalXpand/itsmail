-- ItsMail schema. Message bodies' HTML, the raw .eml and attachments live in R2;
-- everything you list, search and sort by lives here.

CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name       TEXT NOT NULL,
  pass_hash  TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  signature  TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- id is the SHA-256 of the token the browser (or the mobile app) holds.
CREATE TABLE sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent      TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);

-- Failed sign-ins, to slow down guessing.
CREATE TABLE login_failures (
  key TEXT NOT NULL,
  at  INTEGER NOT NULL
);
CREATE INDEX login_failures_key ON login_failures(key, at);

-- The addresses this server takes mail for: hello@example.com, or *@example.com for everything else.
CREATE TABLE addresses (
  address    TEXT PRIMARY KEY COLLATE NOCASE,
  name       TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- Who reads, and sends as, each address. Admins see every address.
CREATE TABLE address_members (
  address TEXT NOT NULL REFERENCES addresses(address) ON DELETE CASCADE ON UPDATE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (address, user_id)
);

CREATE TABLE threads (
  id      TEXT PRIMARY KEY,
  subject TEXT NOT NULL DEFAULT '',
  last_at INTEGER NOT NULL
);

CREATE TABLE messages (
  id               TEXT PRIMARY KEY,
  thread_id        TEXT NOT NULL REFERENCES threads(id),
  mailbox          TEXT NOT NULL,            -- the address row it belongs to
  recipient        TEXT NOT NULL DEFAULT '', -- the exact address it was sent to
  folder           TEXT NOT NULL DEFAULT 'inbox' CHECK (folder IN ('inbox', 'sent', 'archive', 'spam', 'trash')),
  direction        TEXT NOT NULL DEFAULT 'in' CHECK (direction IN ('in', 'out')),
  message_id       TEXT,
  in_reply_to      TEXT,
  refs             TEXT,
  from_addr        TEXT NOT NULL DEFAULT '',
  from_name        TEXT NOT NULL DEFAULT '',
  reply_to         TEXT,
  to_json          TEXT NOT NULL DEFAULT '[]',
  cc_json          TEXT NOT NULL DEFAULT '[]',
  subject          TEXT NOT NULL DEFAULT '',
  snippet          TEXT NOT NULL DEFAULT '',
  body_text        TEXT NOT NULL DEFAULT '',
  has_html         INTEGER NOT NULL DEFAULT 0,
  attachment_count INTEGER NOT NULL DEFAULT 0,
  size             INTEGER NOT NULL DEFAULT 0,
  raw_key          TEXT,
  unread           INTEGER NOT NULL DEFAULT 1,
  starred          INTEGER NOT NULL DEFAULT 0,
  send_status      TEXT,                     -- outgoing: sent | failed
  provider_id      TEXT,
  date             INTEGER NOT NULL,
  received_at      INTEGER NOT NULL,
  folder_at        INTEGER               -- when it last changed folder; Trash and Spam empty 30 days after
);
CREATE INDEX messages_box ON messages(mailbox, folder, date DESC);
CREATE INDEX messages_folder ON messages(folder, date DESC);
CREATE INDEX messages_thread ON messages(thread_id, date);
CREATE INDEX messages_mid ON messages(message_id);

CREATE TABLE attachments (
  id         TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename   TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  content_id TEXT,
  inline     INTEGER NOT NULL DEFAULT 0,
  blob_key   TEXT NOT NULL
);
CREATE INDEX attachments_message ON attachments(message_id);

-- Full-text search over what people actually look for.
CREATE VIRTUAL TABLE messages_fts USING fts5(id UNINDEXED, subject, sender, body);
