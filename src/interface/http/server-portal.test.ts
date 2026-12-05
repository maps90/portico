import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { loadConfig } from "../../config.js";
import { buildApp, startActivityPruner } from "./server.js";
import { InMemoryToolCallLog } from "../../adapters/memory/tool-call-log.js";

const env: Record<string, string> = {
  PORTICO_BASE_URL: "http://localhost",
  PORTICO_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
  PORTICO_SESSION_SECRET: "test-session-secret-value",
  PORTICO_GOOGLE_CLIENT_ID: "cid",
  PORTICO_GOOGLE_CLIENT_SECRET: "sec",
  PORTICO_ALLOWED_DOMAINS: "okadoc.com",
};

describe("portal SPA routes", () => {
  let server: Server;
  let origin: string;

  beforeAll(async () => {
    Object.assign(process.env, env);
    const dist = mkdtempSync(join(tmpdir(), "portico-web-"));
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>SPA</title>");
    const built = buildApp({ settings: loadConfig(process.env), pool: null, webDist: dist });
    server = await new Promise<Server>((r) => {
      const s = built.app.listen(0, () => r(s));
    });
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const k of Object.keys(env)) delete process.env[k];
    await new Promise<void>((r) => server.close(() => r()));
  });

  it("GET /agents and /apps/atlassian return index.html", async () => {
    for (const path of ["/", "/agents", "/apps", "/apps/atlassian", "/activity"]) {
      const res = await fetch(`${origin}${path}`);
      expect(res.status, path).toBe(200);
      expect(await res.text(), path).toContain("<title>SPA</title>");
    }
  });

  it("GET /.well-known/jwks.json is public and empty without a signing key", async () => {
    const res = await fetch(`${origin}/.well-known/jwks.json`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ keys: [] });
  });

  it("GET /api/nope is 404 JSON, GET /visual/<random> is not index.html", async () => {
    const api = await fetch(`${origin}/api/nope`);
    expect(api.status).toBe(404);
    expect(await api.text()).not.toContain("<title>SPA</title>");
    const visual = await fetch(`${origin}/visual/00000000-0000-0000-0000-000000000000`, { redirect: "manual" });
    expect(await visual.text()).not.toContain("<title>SPA</title>");
  });
});

describe("startActivityPruner", () => {
  it("prunes entries older than 30 days on start", async () => {
    const log = new InMemoryToolCallLog();
    const base = { userId: "u", via: "agent:t", tool: "a__b", app: "a", durationMs: 1, status: "ok" as const, errorCode: null };
    await log.record({ ...base, startedAt: new Date(Date.now() - 31 * 86_400_000) });
    await log.record({ ...base, startedAt: new Date(Date.now() - 29 * 86_400_000) });
    const stop = startActivityPruner(log);
    await new Promise((r) => setTimeout(r, 10));
    stop();
    expect(await log.list("u", { since: new Date(0), status: "all", limit: 10 })).toHaveLength(1);
  });
});
