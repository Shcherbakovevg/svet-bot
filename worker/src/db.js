export async function getState(db, key) {
  const row = await db
    .prepare("SELECT value, version FROM state WHERE key = ?1")
    .bind(key)
    .first()
  return row
    ? { value: JSON.parse(row.value), version: row.version }
    : { value: null, version: 0 }
}

export async function putState(db, key, value) {
  await db
    .prepare(
      `INSERT INTO state (key, value) VALUES (?1, ?2)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         version = state.version + 1,
         updated_at = datetime('now')`,
    )
    .bind(key, JSON.stringify(value))
    .run()
}

// Saves only if nobody changed the row since we read `version`. Cron and
// ingest can run at the same time, and this keeps them from both sending
// the same notification.
export async function putStateIfVersion(db, key, value, version) {
  const { meta } = await db
    .prepare(
      `INSERT INTO state (key, value) VALUES (?1, ?2)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         version = state.version + 1,
         updated_at = datetime('now')
       WHERE state.version = ?3`,
    )
    .bind(key, JSON.stringify(value), version)
    .run()
  return meta.changes > 0
}

export async function addChat(db, chatId) {
  await db
    .prepare("INSERT OR IGNORE INTO chats (chat_id) VALUES (?1)")
    .bind(chatId)
    .run()
}

export async function removeChat(db, chatId) {
  await db.prepare("DELETE FROM chats WHERE chat_id = ?1").bind(chatId).run()
}

export async function getChats(db) {
  const { results } = await db.prepare("SELECT chat_id FROM chats").all()
  return results.map(({ chat_id }) => chat_id)
}
