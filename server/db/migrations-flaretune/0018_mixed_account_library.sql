-- Keep the legacy playlist projection readable and writable by old clients.
ALTER TABLE Member_Playlist_Shelf ADD COLUMN library_items_json TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(library_items_json) AND json_type(library_items_json) = 'array');
ALTER TABLE Member_Playlist_Shelf ADD COLUMN library_revision INTEGER NOT NULL DEFAULT 0
  CHECK (library_revision >= 0);
