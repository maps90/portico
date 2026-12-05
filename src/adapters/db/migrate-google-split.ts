import type { Pool } from "pg";

const G = "https://www.googleapis.com/auth/";

/** The apps split out of `google-drive` on 5 Dec 2026, and the scope each needs. */
const SPLIT: [id: string, scope: string][] = [
  ["google-calendar", `${G}calendar`],
  ["google-docs", `${G}documents`],
  ["google-sheets", `${G}spreadsheets`],
  ["google-slides", `${G}presentations`],
];

/**
 * Before the split, one `google-drive` grant carried every Google scope. Copy each
 * such grant to every new app whose scope it already holds, so nobody loses Calendar,
 * Docs, Sheets or Slides tools on deploy. Rows are copied as-is (same encrypted
 * tokens; Google refresh tokens are reusable), never overwrite an existing row, and
 * the `google-drive` row is untouched. Runs once (marker in portico_migrations).
 * Returns how many rows were copied.
 */
const MARKER = "google-split-2026-12";

export async function migrateGoogleSplit(pool: Pool): Promise<number> {
  // Once only. Re-running at every boot would copy the old wide google-drive grant
  // back into an app the user has since disconnected.
  const done = await pool.query(`SELECT 1 FROM portico_migrations WHERE name = $1`, [MARKER]);
  if ((done.rowCount ?? 0) > 0) return 0;
  let copied = 0;
  for (const [id, scope] of SPLIT) {
    const res = await pool.query(
      `INSERT INTO connections
         (user_id, upstream_id, access_token_enc, refresh_token_enc, expires_at, scopes, status, connected_at, updated_at)
       SELECT user_id, $1, access_token_enc, refresh_token_enc, expires_at, scopes, status, connected_at, now()
       FROM connections
       WHERE upstream_id = 'google-drive' AND $2 = ANY(scopes)
       ON CONFLICT (user_id, upstream_id) DO NOTHING`,
      [id, scope],
    );
    copied += res.rowCount ?? 0;
  }
  await pool.query(`INSERT INTO portico_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [MARKER]);
  return copied;
}
