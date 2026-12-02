CREATE TABLE hunts (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  anchor_label TEXT NOT NULL,
  anchor_lat REAL NOT NULL,
  anchor_lng REAL NOT NULL,
  duration_minutes INTEGER NOT NULL,
  mode TEXT NOT NULL,
  max_distance_miles REAL NOT NULL,
  vibe TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'lobby',
  started_at TEXT,
  finished_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE players (
  id TEXT PRIMARY KEY,
  hunt_id TEXT NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_host INTEGER NOT NULL DEFAULT 0,
  joined_at TEXT NOT NULL
);

CREATE TABLE stops (
  id TEXT PRIMARY KEY,
  hunt_id TEXT NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  stop_order INTEGER NOT NULL,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  maps_url TEXT NOT NULL,
  blurb TEXT NOT NULL,
  challenge_type TEXT NOT NULL,
  challenge_prompt TEXT NOT NULL,
  challenge_points INTEGER NOT NULL,
  bonus_type TEXT,
  bonus_prompt TEXT,
  bonus_points INTEGER DEFAULT 0,
  challenge_done_by TEXT,
  challenge_done_at TEXT,
  challenge_text_answer TEXT,
  bonus_done_by TEXT,
  bonus_done_at TEXT,
  bonus_text_answer TEXT
);

CREATE TABLE stop_photos (
  id TEXT PRIMARY KEY,
  hunt_id TEXT NOT NULL REFERENCES hunts(id) ON DELETE CASCADE,
  stop_id TEXT NOT NULL REFERENCES stops(id) ON DELETE CASCADE,
  uploaded_by TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  ai_verified INTEGER,
  ai_comment TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_players_hunt ON players(hunt_id);
CREATE INDEX idx_stops_hunt ON stops(hunt_id, stop_order);
CREATE INDEX idx_photos_hunt ON stop_photos(hunt_id, stop_id);
