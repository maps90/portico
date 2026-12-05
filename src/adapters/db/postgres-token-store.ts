import type { Pool } from "pg";
import type { TokenStore, TokenSummary, User } from "../../ports/identity.js";
import { generateBearerToken, hashToken } from "../crypto/tokens.js";
import { PostgresUserStore } from "./postgres-user-store.js";
import { clip } from "../memory/token-store.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PostgresTokenStore implements TokenStore {
  private readonly users: PostgresUserStore;

  constructor(private readonly pool: Pool) {
    this.users = new PostgresUserStore(pool);
  }

  async mint(userId: string, name: string): Promise<{ token: string; tokenId: string }> {
    const token = generateBearerToken();
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO tokens (user_id, token_hash, name) VALUES ($1, $2, $3) RETURNING id`,
      [userId, hashToken(token), name],
    );
    return { token, tokenId: rows[0]!.id };
  }

  async resolve(rawToken: string): Promise<User | null> {
    return (await this.resolveToken(rawToken))?.user ?? null;
  }

  async resolveToken(rawToken: string): Promise<{ user: User; tokenId: string } | null> {
    const { rows } = await this.pool.query<{ id: string; user_id: string }>(
      `UPDATE tokens SET last_used_at = now()
       WHERE token_hash = $1 AND revoked_at IS NULL
       RETURNING id, user_id`,
      [hashToken(rawToken)],
    );
    const row = rows[0];
    if (!row) return null;
    const user = await this.users.getById(row.user_id);
    return user ? { user, tokenId: row.id } : null;
  }

  async recordClient(tokenId: string, name: string, version: string | null): Promise<void> {
    await this.pool.query(
      `UPDATE tokens SET client_name = $2, client_version = $3 WHERE id = $1`,
      [tokenId, clip(name, 100), clip(version, 40)],
    );
  }

  async revokeById(userId: string, tokenId: string): Promise<boolean> {
    // `id` is a UUID column: comparing it with anything else makes Postgres raise
    // 22P02, which would surface as a 500 instead of "unknown agent".
    if (!UUID.test(tokenId)) return false;
    const res = await this.pool.query(
      `UPDATE tokens SET revoked_at = now()
       WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL`,
      [userId, tokenId],
    );
    return res.rowCount === 1;
  }

  async rename(userId: string, tokenId: string, name: string): Promise<boolean> {
    if (!UUID.test(tokenId)) return false;
    const res = await this.pool.query(
      `UPDATE tokens SET name = $3 WHERE id = $2 AND user_id = $1 AND revoked_at IS NULL`,
      [userId, tokenId, name],
    );
    return res.rowCount === 1;
  }

  async revokeUnusedLoginTokens(): Promise<number> {
    const res = await this.pool.query(
      `UPDATE tokens SET revoked_at = now()
       WHERE name = 'login' AND last_used_at IS NULL AND revoked_at IS NULL`,
    );
    return res.rowCount ?? 0;
  }

  async revoke(rawToken: string): Promise<void> {
    await this.pool.query(
      `UPDATE tokens SET revoked_at = now()
       WHERE token_hash = $1 AND revoked_at IS NULL`,
      [hashToken(rawToken)],
    );
  }

  async listActive(userId: string): Promise<TokenSummary[]> {
    const { rows } = await this.pool.query<{
      id: string;
      name: string;
      created_at: Date;
      last_used_at: Date | null;
      client_name: string | null;
      client_version: string | null;
    }>(
      `SELECT id, name, created_at, last_used_at, client_name, client_version FROM tokens
       WHERE user_id = $1 AND revoked_at IS NULL
       ORDER BY created_at DESC`,
      [userId],
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      createdAt: r.created_at,
      lastUsedAt: r.last_used_at,
      clientName: r.client_name,
      clientVersion: r.client_version,
    }));
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.pool.query(
      `UPDATE tokens SET revoked_at = now()
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
  }
}
