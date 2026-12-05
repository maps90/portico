import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryToolCallLog } from "./tool-call-log.js";
import type { ToolCallEntry } from "../../ports/activity.js";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
const entry = (over: Partial<Omit<ToolCallEntry, "id">>): Omit<ToolCallEntry, "id"> => ({
  userId: "u1", via: "agent:t1", tool: "jira__search", app: "jira",
  startedAt: at(1), durationMs: 5, status: "ok", errorCode: null, ...over,
});

describe("InMemoryToolCallLog", () => {
  let log: InMemoryToolCallLog;
  beforeEach(() => { log = new InMemoryToolCallLog(); });

  it("list filters by user, since, errors, app and is newest first", async () => {
    await log.record(entry({ tool: "jira__a", startedAt: at(30) }));
    await log.record(entry({ tool: "jira__b", startedAt: at(10), status: "failed", errorCode: "tool_error" }));
    await log.record(entry({ tool: "gdrive__c", app: "gdrive", startedAt: at(5) }));
    await log.record(entry({ tool: "jira__other", userId: "u2", startedAt: at(2) }));
    await log.record(entry({ tool: "jira__old", startedAt: at(60 * 24 * 8) }));

    const since = at(60 * 24 * 7);
    const all = await log.list("u1", { since, status: "all", limit: 50 });
    expect(all.map((e) => e.tool)).toEqual(["gdrive__c", "jira__b", "jira__a"]);
    const errors = await log.list("u1", { since, status: "errors", limit: 50 });
    expect(errors.map((e) => e.tool)).toEqual(["jira__b"]);
    const jira = await log.list("u1", { since, status: "all", app: "jira", limit: 50 });
    expect(jira.map((e) => e.tool)).toEqual(["jira__b", "jira__a"]);
    const via = await log.list("u1", { since, status: "all", via: "agent:nope", limit: 50 });
    expect(via).toEqual([]);
  });

  it("list respects limit", async () => {
    for (let i = 0; i < 5; i++) await log.record(entry({ startedAt: at(i) }));
    expect(await log.list("u1", { since: at(100), status: "all", limit: 2 })).toHaveLength(2);
  });

  it("prune removes entries older than cutoff and returns count", async () => {
    await log.record(entry({ startedAt: at(60 * 24 * 31) }));
    await log.record(entry({ startedAt: at(60 * 24 * 29) }));
    expect(await log.prune(at(60 * 24 * 30))).toBe(1);
    expect(await log.list("u1", { since: at(60 * 24 * 365), status: "all", limit: 10 })).toHaveLength(1);
  });
});
