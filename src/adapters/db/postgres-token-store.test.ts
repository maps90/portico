import { describe, it, expect } from "vitest";
import type { Pool } from "pg";
import { PostgresTokenStore } from "./postgres-token-store.js";

describe("PostgresTokenStore.revokeById", () => {
  it("returns false for a non-UUID id without querying (Postgres would raise 22P02)", async () => {
    const queries: string[] = [];
    const pool = {
      query: async (sql: string) => {
        queries.push(sql);
        throw Object.assign(new Error("invalid input syntax for type uuid"), { code: "22P02" });
      },
    } as unknown as Pool;
    const store = new PostgresTokenStore(pool);
    expect(await store.revokeById("00000000-0000-0000-0000-000000000001", "foo")).toBe(false);
    expect(queries).toEqual([]);
  });
});
