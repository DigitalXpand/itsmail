-- Open and click tracking for mail you send, when you choose it.
ALTER TABLE messages ADD COLUMN tracked INTEGER NOT NULL DEFAULT 0;

-- Each link in a tracked message gets its own id, so /c/:id can only lead where the message did.
CREATE TABLE track_links (
  id         TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  url        TEXT NOT NULL
);
CREATE INDEX track_links_message ON track_links(message_id);

CREATE TABLE track_events (
  message_id TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('open', 'click')),
  link_id    TEXT,
  at         INTEGER NOT NULL
);
CREATE INDEX track_events_message ON track_events(message_id, kind);
CREATE INDEX track_events_at ON track_events(at);
