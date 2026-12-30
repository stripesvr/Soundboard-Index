CREATE TABLE sounds (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending', 'approved')),
  url         TEXT,              -- only for the first songs, which are hosted on GitHub; the rest are in R2
  size        INTEGER NOT NULL,  -- bytes
  duration    INTEGER NOT NULL,  -- milliseconds
  peaks       TEXT,              -- 48 hex digits, one per waveform bar
  etag        TEXT NOT NULL,     -- MD5 of the file, used to spot the same sound uploaded twice
  created_at  INTEGER NOT NULL
);

-- Menus save files by name, so two live sounds can't share one.
CREATE UNIQUE INDEX sounds_live_title ON sounds (title COLLATE NOCASE) WHERE status = 'approved';
CREATE INDEX sounds_by_status ON sounds (status, created_at);
CREATE INDEX sounds_by_etag ON sounds (etag);

CREATE TABLE sessions (
  token_hash    TEXT PRIMARY KEY,
  password_tag  TEXT NOT NULL,   -- changes with the password, so a new password signs everyone out
  expires_at    INTEGER NOT NULL
);

CREATE TABLE counters (
  key           TEXT PRIMARY KEY,
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL
);
