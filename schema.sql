-- mist-quilt D1 schema
CREATE TABLE IF NOT EXISTS cells (
  sheet_id TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'value',
  value TEXT,
  value_type TEXT,
  t INTEGER NOT NULL DEFAULT 0,
  author TEXT NOT NULL DEFAULT 'game',
  created_at INTEGER,
  updated_at INTEGER,
  metadata TEXT,
  PRIMARY KEY (sheet_id, id)
);

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sheet_id TEXT NOT NULL,
  cell_id TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  t INTEGER NOT NULL,
  author TEXT,
  created_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_history_sheet_t ON history (sheet_id, t);
CREATE INDEX IF NOT EXISTS idx_history_cell ON history (sheet_id, cell_id, t);

CREATE TABLE IF NOT EXISTS sheet_meta (
  sheet_id TEXT PRIMARY KEY,
  t INTEGER,
  tick_count INTEGER,
  updated_at INTEGER
);

-- pincher cache ledger for /chat (same doctrine as mist-voice)
CREATE TABLE IF NOT EXISTS chat_ledger (
  hash TEXT PRIMARY KEY,
  question TEXT,
  answer TEXT,
  model TEXT,
  tokens INTEGER,
  hits INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER
);
