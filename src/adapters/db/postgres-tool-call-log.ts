import type { Pool } from "pg";
import type {
  ActivityQuery,
  CallErrorCode,
  CallStatus,
  ToolCallEntry,
  ToolCallLog,
} from "../../ports/activity.js";

interface Row {
  id: string;
  user_id: string;
  via: string;
  tool: string;
  app: string;
  started_at: Date;
  duration_ms: number;
  status: string;
  error_code: string | null;
}

export class PostgresToolCallLog implements ToolCallLog {
  constructor(private readonly pool: Pool) {}

  async record(e: Omit<ToolCallEntry, "id">): Promise<void> {
    await this.pool.query(
      `INSERT INTO tool_calls (user_id, via, tool, app, started_at, duration_ms, status, error_code)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [e.userId, e.via, e.tool, e.app, e.startedAt, e.durationMs, e.status, e.errorCode],
    );
  }

  async list(userId: string, q: ActivityQuery): Promise<ToolCallEntry[]> {
    const params: unknown[] = [userId, q.since];
    const where = ["user_id = $1", "started_at >= $2"];
    if (q.status === "errors") where.push("status = 'failed'");
    if (q.app !== undefined) where.push(`app = $${params.push(q.app)}`);
    if (q.via !== undefined) where.push(`via = $${params.push(q.via)}`);
    const limit = `$${params.push(q.limit)}`;
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM tool_calls WHERE ${where.join(" AND ")}
       ORDER BY started_at DESC LIMIT ${limit}`,
      params,
    );
    return rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      via: r.via,
      tool: r.tool,
      app: r.app,
      startedAt: r.started_at,
      durationMs: r.duration_ms,
      status: r.status as CallStatus,
      errorCode: r.error_code as CallErrorCode | null,
    }));
  }

  async prune(before: Date): Promise<number> {
    const res = await this.pool.query(`DELETE FROM tool_calls WHERE started_at < $1`, [before]);
    return res.rowCount ?? 0;
  }
}
