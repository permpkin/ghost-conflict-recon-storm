-- People who signed in. Only an id from the sign-in service is kept, never an email address.
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- Set this to keep someone out of public matches and map saving.
  banned_at INTEGER,
  UNIQUE (provider, subject)
);

-- Signed-in browsers. The cookie holds the token and this table only its SHA-256.
CREATE TABLE logins (
  token_hash TEXT PRIMARY KEY,
  account TEXT NOT NULL REFERENCES accounts (id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX logins_by_expiry ON logins (expires_at);

-- Public matches running now. Each match refreshes its own row and removes it at the end.
CREATE TABLE rooms (
  room TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  map TEXT NOT NULL,
  players INTEGER NOT NULL,
  max INTEGER NOT NULL,
  round INTEGER NOT NULL,
  score0 INTEGER NOT NULL,
  score1 INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX rooms_by_updated ON rooms (updated_at DESC);

-- Finished matches with at least one signed-in player.
CREATE TABLE matches (
  id TEXT PRIMARY KEY,
  room TEXT NOT NULL,
  mode TEXT NOT NULL,
  map TEXT NOT NULL,
  open INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  seconds INTEGER NOT NULL,
  winner INTEGER,
  score0 INTEGER NOT NULL,
  score1 INTEGER NOT NULL
);

CREATE TABLE match_players (
  match_id TEXT NOT NULL REFERENCES matches (id),
  slot INTEGER NOT NULL,
  -- Empty for guests.
  account TEXT REFERENCES accounts (id),
  name TEXT NOT NULL,
  team INTEGER NOT NULL,
  kills INTEGER NOT NULL,
  downs INTEGER NOT NULL,
  revives INTEGER NOT NULL,
  PRIMARY KEY (match_id, slot)
);
CREATE INDEX match_players_by_account ON match_players (account, match_id);

-- One report per reporter and target.
CREATE TABLE reports (
  kind TEXT NOT NULL CHECK (kind IN ('player', 'map')),
  -- Account or map id.
  target TEXT NOT NULL,
  reporter TEXT NOT NULL REFERENCES accounts (id),
  -- The name others saw, and the room for a player.
  name TEXT NOT NULL,
  room TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (kind, target, reporter)
);

CREATE INDEX maps_by_owner ON maps (owner, updated_at DESC);
