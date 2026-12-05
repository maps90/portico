import { randomUUID } from "node:crypto";
import type { ActivityQuery, ToolCallEntry, ToolCallLog } from "../../ports/activity.js";

export class InMemoryToolCallLog implements ToolCallLog {
  private entries: ToolCallEntry[] = [];

  async record(e: Omit<ToolCallEntry, "id">): Promise<void> {
    this.entries.push({ ...e, id: randomUUID() });
  }

  async list(userId: string, q: ActivityQuery): Promise<ToolCallEntry[]> {
    return this.entries
      .filter(
        (e) =>
          e.userId === userId &&
          e.startedAt >= q.since &&
          (q.status === "all" || e.status === "failed") &&
          (q.app === undefined || e.app === q.app) &&
          (q.via === undefined || e.via === q.via),
      )
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
      .slice(0, q.limit);
  }

  async prune(before: Date): Promise<number> {
    const n = this.entries.length;
    this.entries = this.entries.filter((e) => e.startedAt >= before);
    return n - this.entries.length;
  }
}
