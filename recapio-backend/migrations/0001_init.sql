CREATE TABLE IF NOT EXISTS users (
  discord_id TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  avatar_url TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  guild_name TEXT,
  channel_id TEXT NOT NULL,
  channel_name TEXT,
  started_by TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('recording', 'ended')),
  started_at TEXT NOT NULL,
  ended_at TEXT
);

-- No FK to users: voice participants may never log in to the web app.
CREATE TABLE IF NOT EXISTS participants (
  meeting_id TEXT NOT NULL REFERENCES meetings(id),
  discord_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  first_joined_at TEXT NOT NULL,
  last_left_at TEXT,
  PRIMARY KEY (meeting_id, discord_id)
);

CREATE TABLE IF NOT EXISTS utterances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL UNIQUE,
  meeting_id TEXT NOT NULL REFERENCES meetings(id),
  speaker_id TEXT NOT NULL,
  content TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS summaries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id TEXT NOT NULL REFERENCES meetings(id),
  content TEXT NOT NULL,
  model TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_participants_discord_meeting
  ON participants(discord_id, meeting_id);

CREATE INDEX IF NOT EXISTS idx_utterances_meeting_started
  ON utterances(meeting_id, started_at);

CREATE INDEX IF NOT EXISTS idx_summaries_meeting_created
  ON summaries(meeting_id, created_at DESC);
