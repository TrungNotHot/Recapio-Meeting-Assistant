CREATE TABLE spike_utterances (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT UNIQUE,
    text TEXT,
    created_at TEXT
);
