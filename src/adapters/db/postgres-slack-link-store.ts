import type { Pool } from "pg";
import type { SlackLinkRequest, SlackLinkStore } from "../../ports/identity.js";

interface RequestRow {
  code: string;
  client: string;
  slack_user_id: string;
  slack_email: string;
  created_at: Date;
}

const toRequest = (r: RequestRow): SlackLinkRequest => ({
  code: r.code,
  client: r.client,
  slackUserId: r.slack_user_id,
  slackEmail: r.slack_email,
  createdAt: r.created_at,
});

/** Postgres SlackLinkStore. A re-link replaces the previous mapping. */
export class PostgresSlackLinkStore implements SlackLinkStore {
  constructor(private readonly pool: Pool) {}

  async get(client: string, slackUserId: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ user_id: string }>(
      `SELECT user_id FROM slack_links WHERE client = $1 AND slack_user_id = $2`,
      [client, slackUserId],
    );
    return rows[0]?.user_id ?? null;
  }

  async put(client: string, slackUserId: string, userId: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO slack_links (client, slack_user_id, user_id) VALUES ($1, $2, $3)
       ON CONFLICT (client, slack_user_id)
       DO UPDATE SET user_id = EXCLUDED.user_id, linked_at = now()`,
      [client, slackUserId, userId],
    );
  }

  async putRequest(req: SlackLinkRequest): Promise<void> {
    await this.pool.query(
      `INSERT INTO slack_link_requests (code, client, slack_user_id, slack_email, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [req.code, req.client, req.slackUserId, req.slackEmail, req.createdAt],
    );
  }

  async peekRequest(code: string): Promise<SlackLinkRequest | null> {
    const { rows } = await this.pool.query<RequestRow>(
      `SELECT code, client, slack_user_id, slack_email, created_at
         FROM slack_link_requests WHERE code = $1`,
      [code],
    );
    return rows[0] ? toRequest(rows[0]) : null;
  }

  async takeRequest(code: string): Promise<SlackLinkRequest | null> {
    const { rows } = await this.pool.query<RequestRow>(
      `DELETE FROM slack_link_requests WHERE code = $1
       RETURNING code, client, slack_user_id, slack_email, created_at`,
      [code],
    );
    return rows[0] ? toRequest(rows[0]) : null;
  }
}
