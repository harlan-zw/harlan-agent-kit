import type { DatabaseSync } from 'node:sqlite'

/**
 * A 404 for an unlisted pull request is not evidence of closure. Retry once
 * per hour, or immediately when GitHub lists it again. Release discovery can
 * use a different reader, so its misses must not postpone closure checks.
 */
export function createPullRequestReadRetries(database: DatabaseSync, reader: 'poll' | 'release') {
  database.exec(`
    CREATE TABLE IF NOT EXISTS pull_request_read_retries (
      reader TEXT NOT NULL, repository TEXT NOT NULL, number INTEGER NOT NULL, retry_at INTEGER NOT NULL,
      PRIMARY KEY (reader, repository, number)
    )
  `)
  return (repository: string, now: number) => {
    database.prepare('DELETE FROM pull_request_read_retries WHERE reader=? AND repository=? AND retry_at<=?')
      .run(reader, repository, now)
    const rows = database.prepare('SELECT number FROM pull_request_read_retries WHERE reader=? AND repository=?')
      .all(reader, repository) as Array<{ number: number }>
    const pending = new Set(rows.map(row => row.number))
    return {
      pending,
      defer(number: number) {
        database.prepare('INSERT OR REPLACE INTO pull_request_read_retries VALUES (?, ?, ?, ?)')
          .run(reader, repository, number, now + 60 * 60_000)
      },
      clear(number: number) {
        if (pending.has(number)) {
          database.prepare('DELETE FROM pull_request_read_retries WHERE reader=? AND repository=? AND number=?')
            .run(reader, repository, number)
        }
      },
    }
  }
}
