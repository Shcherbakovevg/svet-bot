-- Addresses users can pick after /start. `label` is what the button shows;
-- city/street/house must match the DTEK site exactly and never reach the chat.
CREATE TABLE IF NOT EXISTS addresses (
  id INTEGER PRIMARY KEY,
  label TEXT NOT NULL,
  city TEXT NOT NULL,
  street TEXT NOT NULL,
  house TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE chats ADD COLUMN address_id INTEGER REFERENCES addresses(id) ON DELETE SET NULL;

-- Replaced by `fact` (shared schedule) and `houses` (status per address).
DELETE FROM state WHERE key = 'snapshot';
