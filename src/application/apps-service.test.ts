import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { loadConfig } from "../config.js";
import { buildApp, type BuiltApp } from "../interface/http/server.js";
import { jiraProvider } from "../adapters/builtin/jira/index.js";
import type { User } from "../ports/identity.js";

const env: Record<string, string> = {
  PORTICO_BASE_URL: "http://localhost",
  PORTICO_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
  PORTICO_SESSION_SECRET: "test-session-secret-value",
  PORTICO_GOOGLE_CLIENT_ID: "cid",
  PORTICO_GOOGLE_CLIENT_SECRET: "sec",
  PORTICO_ALLOWED_DOMAINS: "okadoc.com",
  PORTICO_UPSTREAM_ATLASSIAN_CLIENT_ID: "atl-cid",
  PORTICO_UPSTREAM_ATLASSIAN_CLIENT_SECRET: "atl-sec",
};

describe("AppsService", () => {
  let built: BuiltApp;
  let user: User;

  beforeAll(async () => {
    Object.assign(process.env, env);
    built = buildApp({ settings: loadConfig(process.env), pool: null });
    user = await built.stores.users.upsertByIdentity({ issuer: "i", subject: "s", email: "u@okadoc.com" });
  });

  afterAll(() => {
    for (const k of Object.keys(env)) delete process.env[k];
  });

  it("lists every registry entry with category and toolCount for builtin apps even when not connected", async () => {
    const apps = await built.apps.list(user);
    expect(apps.map((a) => a.id).sort()).toEqual([
      "atlassian", "clickhouse", "figma", "github", "google-calendar", "google-docs", "google-drive",
      "google-sheets", "google-slides", "grafana", "slack", "superset",
    ]);
    const atl = apps.find((a) => a.id === "atlassian")!;
    expect(atl).toMatchObject({ category: "productivity", state: "not_connected", kind: "builtin" });
    expect(atl.toolCount).toBe(jiraProvider.tools.length);
    expect(apps.find((a) => a.id === "github")!.toolCount).toBeNull();
  });

  it("get returns tools with read/write access", async () => {
    const atl = await built.apps.get(user, "atlassian");
    const access = Object.fromEntries(atl!.tools.map((t) => [t.name, t.access]));
    expect(access["jira__create_issue"]).toBe("write");
    expect(access["jira__search"]).toBe("read");
  });

  it("get unknown id → null", async () => {
    expect(await built.apps.get(user, "nope")).toBeNull();
  });

  it("a built-in proxied app whose server can't be reached has toolCount null, not 0", async () => {
    Object.assign(process.env, env, {
      PORTICO_UPSTREAM_CLICKHOUSE_MCP_URL: "http://127.0.0.1:9/mcp",
      PORTICO_UPSTREAM_CLICKHOUSE_TOKEN: "t".repeat(40),
      PORTICO_UPSTREAM_CLICKHOUSE_ALLOWED_EMAILS: "c@okadoc.com",
    });
    const b = buildApp({
      settings: loadConfig(process.env), pool: null,
      overrides: { gateway: { listTools: async () => { throw new Error("down"); }, callTool: async () => ({ content: [] }) } as any },
    });
    delete process.env.PORTICO_UPSTREAM_CLICKHOUSE_MCP_URL;
    delete process.env.PORTICO_UPSTREAM_CLICKHOUSE_TOKEN;
    delete process.env.PORTICO_UPSTREAM_CLICKHOUSE_ALLOWED_EMAILS;
    const u = await b.stores.users.upsertByIdentity({ issuer: "i", subject: "s9", email: "c@okadoc.com" });
    const ch = (await b.apps.list(u)).find((a) => a.id === "clickhouse")!;
    expect(ch.state).toBe("built_in");
    expect(ch.toolCount).toBeNull();
  });

  it("marks an allowlisted app as restricted, others not", async () => {
    Object.assign(process.env, env, { PORTICO_UPSTREAM_CLICKHOUSE_ALLOWED_EMAILS: "c@okadoc.com" });
    const b = buildApp({ settings: loadConfig(process.env), pool: null });
    delete process.env.PORTICO_UPSTREAM_CLICKHOUSE_ALLOWED_EMAILS;
    const u = await b.stores.users.upsertByIdentity({ issuer: "i", subject: "s10", email: "c@okadoc.com" });
    const apps = await b.apps.list(u);
    expect(apps.find((a) => a.id === "clickhouse")!.restricted).toBe(true);
    expect(apps.find((a) => a.id === "grafana")!.restricted).toBe(false);
  });
});
