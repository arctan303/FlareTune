export async function readAccountLibraryColumns(db) {
  const result = await db.prepare('PRAGMA table_info(Member_Playlist_Shelf)').all();
  const names = new Set((result.results || []).map(column => column.name));
  return { items: names.has('library_items_json'), revision: names.has('library_revision') };
}
