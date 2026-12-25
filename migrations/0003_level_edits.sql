-- Id of the converted level that a map is an edited version of. Empty for maps with ground of their own.
ALTER TABLE maps ADD COLUMN level TEXT;
