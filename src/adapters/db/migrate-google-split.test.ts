import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { migrateGoogleSplit } from "./migrate-google-split.js";

describe("migrateGoogleSplit", () => {
  it("copies each google-drive grant to every split id whose scope it holds, never overwriting", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    const pool = {
      query: async (sql: string, params: unknown[]) => {
        calls.push({ sql, params });
        if (/FROM portico_migrations/.test(sql)) return { rowCount: 0 }; // not run yet
        return { rowCount: 2 };
      },
    } as unknown as Pool;

    expect(await migrateGoogleSplit(pool)).toBe(8);
    expect(calls.filter((c) => /INSERT INTO connections/.test(c.sql)).map((c) => c.params)).toEqual([
      ["google-calendar", "https://www.googleapis.com/auth/calendar"],
      ["google-docs", "https://www.googleapis.com/auth/documents"],
      ["google-sheets", "https://www.googleapis.com/auth/spreadsheets"],
      ["google-slides", "https://www.googleapis.com/auth/presentations"],
    ]);
    for (const { sql } of calls.filter((c) => /INSERT INTO connections/.test(c.sql))) {
      expect(sql).toMatch(/INSERT INTO connections/);
      expect(sql).toMatch(/FROM connections\s+WHERE upstream_id = 'google-drive'/);
      expect(sql).toMatch(/\$2 = ANY\(scopes\)/);
      expect(sql).toMatch(/ON CONFLICT \(user_id, upstream_id\) DO NOTHING/);
      expect(sql).not.toMatch(/UPDATE|DELETE/);
    }
  });

  it("runs once: with its marker present it copies nothing (a disconnected app stays disconnected)", async () => {
    const sqls: string[] = [];
    const pool = {
      query: async (sql: string) => {
        sqls.push(sql);
        if (/FROM portico_migrations/.test(sql)) return { rowCount: 1 }; // already ran
        return { rowCount: 5 };
      },
    } as unknown as Pool;
    expect(await migrateGoogleSplit(pool)).toBe(0);
    expect(sqls.some((q) => /INSERT INTO connections/.test(q))).toBe(false);
  });
});
