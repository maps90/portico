import type { Pool } from "pg";
import type { ApprovalMode, Space, SpaceStore } from "../../ports/spaces.js";

interface Row {
  id: string;
  slug: string;
  title: string;
  description: string;
  owner_user_id: string;
  version: number;
  tools: string[];
  storage_ref: string;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
}

const toSpace = (r: Row): Space => ({
  id: r.id,
  slug: r.slug,
  title: r.title,
  description: r.description,
  ownerUserId: r.owner_user_id,
  version: r.version,
  tools: r.tools,
  storageRef: r.storage_ref,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  deletedAt: r.deleted_at,
});

export class PostgresSpaceStore implements SpaceStore {
  constructor(private readonly pool: Pool) {}

  async save(s: Space): Promise<void> {
    await this.pool.query(
      `INSERT INTO spaces (id, slug, title, description, owner_user_id, version, tools, storage_ref, created_at, updated_at, deleted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (id) DO UPDATE SET title = $3, description = $4, version = $6, tools = $7,
         storage_ref = $8, updated_at = $10, deleted_at = $11`,
      [s.id, s.slug, s.title, s.description, s.ownerUserId, s.version, s.tools, s.storageRef, s.createdAt, s.updatedAt, s.deletedAt],
    );
    await this.pool.query(
      `INSERT INTO space_versions (space_id, version, tools, storage_ref, created_at)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (space_id, version) DO NOTHING`,
      [s.id, s.version, s.tools, s.storageRef, s.updatedAt],
    );
  }
  async getBySlug(slug: string): Promise<Space | null> {
    const { rows } = await this.pool.query<Row>(`SELECT * FROM spaces WHERE slug = $1 AND deleted_at IS NULL`, [slug]);
    return rows[0] ? toSpace(rows[0]) : null;
  }
  async slugTaken(slug: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(`SELECT 1 FROM spaces WHERE slug = $1`, [slug]);
    return (rowCount ?? 0) > 0;
  }
  async list(): Promise<Space[]> {
    const { rows } = await this.pool.query<Row>(`SELECT * FROM spaces WHERE deleted_at IS NULL`);
    return rows.map(toSpace);
  }
  async markDeleted(id: string, at: Date): Promise<void> {
    await this.pool.query(`UPDATE spaces SET deleted_at = $2 WHERE id = $1`, [id, at]);
  }
  async setFavorite(userId: string, spaceId: string, on: boolean): Promise<void> {
    await this.pool.query(
      on
        ? `INSERT INTO space_favorites (user_id, space_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`
        : `DELETE FROM space_favorites WHERE user_id = $1 AND space_id = $2`,
      [userId, spaceId],
    );
  }
  async favoritesOf(userId: string): Promise<Set<string>> {
    const { rows } = await this.pool.query<{ space_id: string }>(
      `SELECT space_id FROM space_favorites WHERE user_id = $1`, [userId]);
    return new Set(rows.map((r) => r.space_id));
  }
  async favoriteCounts(): Promise<Map<string, number>> {
    const { rows } = await this.pool.query<{ space_id: string; n: string }>(
      `SELECT space_id, count(*) AS n FROM space_favorites GROUP BY space_id`);
    return new Map(rows.map((r) => [r.space_id, Number(r.n)]));
  }
  async recordOpen(userId: string, spaceId: string, at: Date): Promise<void> {
    await this.pool.query(
      `INSERT INTO space_opens (user_id, space_id, opened_at) VALUES ($1, $2, $3)
       ON CONFLICT (user_id, space_id) DO UPDATE SET opened_at = $3`,
      [userId, spaceId, at]);
  }
  async opensOf(userId: string): Promise<Map<string, Date>> {
    const { rows } = await this.pool.query<{ space_id: string; opened_at: Date }>(
      `SELECT space_id, opened_at FROM space_opens WHERE user_id = $1`, [userId]);
    return new Map(rows.map((r) => [r.space_id, r.opened_at]));
  }
  async approvals(userId: string, spaceId: string): Promise<Map<string, { mode: ApprovalMode; version: number }>> {
    const { rows } = await this.pool.query<{ tool: string; mode: ApprovalMode; approved_version: number }>(
      `SELECT tool, mode, approved_version FROM space_approvals WHERE user_id = $1 AND space_id = $2`, [userId, spaceId]);
    return new Map(rows.map((r) => [r.tool, { mode: r.mode, version: r.approved_version }]));
  }
  async setApprovals(userId: string, spaceId: string, modes: Record<string, ApprovalMode>, version: number): Promise<void> {
    for (const [tool, mode] of Object.entries(modes)) {
      await this.pool.query(
        `INSERT INTO space_approvals (user_id, space_id, tool, mode, approved_version, approved_at)
         VALUES ($1, $2, $3, $4, $5, now())
         ON CONFLICT (user_id, space_id, tool) DO UPDATE SET mode = $4, approved_version = $5, approved_at = now()`,
        [userId, spaceId, tool, mode, version]);
    }
  }
}
