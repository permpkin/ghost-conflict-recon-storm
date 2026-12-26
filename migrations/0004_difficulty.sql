-- Matches from before there was a choice played like normal.
ALTER TABLE rooms ADD COLUMN difficulty TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE matches ADD COLUMN difficulty TEXT NOT NULL DEFAULT 'normal';
