CREATE TABLE IF NOT EXISTS table_presence (
  player_id TEXT PRIMARY KEY,
  last_seen INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS table_presence_last_seen ON table_presence(last_seen);
