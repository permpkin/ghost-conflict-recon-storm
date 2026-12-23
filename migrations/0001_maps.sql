-- One row per saved map. The map itself is in R2 at maps/<id>.json.
CREATE TABLE maps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  biome TEXT NOT NULL,
  hour REAL NOT NULL,
  size INTEGER NOT NULL,
  enemies INTEGER NOT NULL,
  -- Account that owns the map. Empty until sign-in exists.
  owner TEXT,
  -- SHA-256 of the key held by the browser that created the map.
  key_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX maps_by_updated ON maps (updated_at DESC);
