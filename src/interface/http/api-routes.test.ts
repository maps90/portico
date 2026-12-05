import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { loadConfig } from "../../config.js";
import { buildApp, type BuiltApp } from "./server.js";
import { SESSION_COOKIE, NEW_TOKEN_COOKIE } from "./identity-routes.js";

const env: Record<string, string> = {
  PORTICO_BASE_URL: "http://localhost",
  PORTICO_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
  PORTICO_SESSION_SECRET: "test-session-secret-value",
  PORTICO_GOOGLE_CLIENT_ID: "cid",
  PORTICO_GOOGLE_CLIENT_SECRET: "sec",
  PORTICO_ALLOWED_DOMAINS: "okadoc.com",
  // atlassian configured (linkable); github left unconfigured (unavailable)
  PORTICO_UPSTREAM_ATLASSIAN_CLIENT_ID: "atl-cid",
  PORTICO_UPSTREAM_ATLASSIAN_CLIENT_SECRET: "atl-sec",
  PORTICO_UPSTREAM_ATLASSIAN_MCP_URL: "https://mcp.atlassian.example/",
};

/** The portal's requests: session cookie + the header a cross-site page can't set. */
const portal = (cookie: string) => ({ cookie, "x-portico-portal": "1" });

describe("/api (portal surface, in-memory)", () => {
  let built: BuiltApp;
  let server: Server;
  let origin: string;
  let cookie: string;
  let userId: string;

  beforeAll(async () => {
    Object.assign(process.env, env);
    built = buildApp({ settings: loadConfig(process.env), pool: null });
    const user = await built.stores.users.upsertByIdentity({
      issuer: "https://accounts.google.com",
      subject: "sub-1",
      email: "u@okadoc.com",
    });
    userId = user.id;
    cookie = `${SESSION_COOKIE}=${await built.sessions.sign(user.id)}`;
    await built.stores.tokens.mint(userId, "login");

    server = await new Promise<Server>((resolve) => {
      const s = built.app.listen(0, () => resolve(s));
    });
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const k of Object.keys(env)) delete process.env[k];
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("hands the login-minted token to the portal exactly once, then forgets it", async () => {
    const { token } = await built.stores.tokens.mint(userId, "login");
    const withPending = `${cookie}; ${NEW_TOKEN_COOKIE}=${token}`;

    const first = await fetch(`${origin}/api/token/pending`, { headers: { cookie: withPending } });
    expect(first.status).toBe(200);
    expect((await first.json()).token).toBe(token);
    // The same response must clear the cookie, so a reload cannot surface it again.
    expect(first.headers.get("set-cookie")).toContain(`${NEW_TOKEN_COOKIE}=;`);

    // A load with no pending cookie (the normal, returning-visit case) reveals nothing.
    const second = await fetch(`${origin}/api/token/pending`, { headers: { cookie } });
    expect((await second.json()).token).toBeNull();
  });

  it("will not reveal a pending token to a request with no session", async () => {
    const { token } = await built.stores.tokens.mint(userId, "login");
    const res = await fetch(`${origin}/api/token/pending`, {
      headers: { cookie: `${NEW_TOKEN_COOKIE}=${token}` },
    });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(token);
  });

  it("401s every endpoint without a session", async () => {
    for (const path of ["/api/me", "/api/connections", "/api/token/pending"]) {
      const res = await fetch(`${origin}${path}`);
      expect(res.status).toBe(401);
      expect((await res.json()).loginUrl).toBe("/login");
    }
    const post = await fetch(`${origin}/api/token/rotate`, {
      method: "POST",
      headers: { "x-portico-portal": "1" },
    });
    expect(post.status).toBe(401);
  });

  it("returns the signed-in user and token metadata, never a raw token", async () => {
    const res = await fetch(`${origin}/api/me`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.email).toBe("u@okadoc.com");
    // Counted against the store rather than a literal: other cases in this file mint
    // tokens too, and this assertion is about the payload, not the running total.
    expect(body.tokenCount).toBe((await built.stores.tokens.listActive(userId)).length);
    expect(body.tokenCount).toBeGreaterThan(0);
    expect(JSON.stringify(body)).not.toMatch(/token"\s*:\s*"[a-z0-9_-]{20,}/i);
  });

  it("lists every upstream with its state and a connect URL where linkable", async () => {
    const res = await fetch(`${origin}/api/connections`, { headers: { cookie } });
    const { connections } = await res.json();

    const atlassian = connections.find((c: { id: string }) => c.id === "atlassian");
    expect(atlassian.state).toBe("not_connected");
    expect(atlassian.connectUrl).toContain("/connect/atlassian");

    // No client creds configured → cannot be linked, and no connect URL is offered.
    const github = connections.find((c: { id: string }) => c.id === "github");
    expect(github.state).toBe("unavailable");
    expect(github.connectUrl).toBeUndefined();
  });

  it("disconnects a linked upstream and reports the new state", async () => {
    await built.stores.vault.put({
      userId,
      upstreamId: "atlassian",
      accessToken: "AT",
      refreshToken: null,
      expiresAt: null,
      scopes: [],
      status: "active",
    });

    const res = await fetch(`${origin}/api/connections/atlassian/disconnect`, {
      method: "POST",
      headers: portal(cookie),
    });
    expect(res.status).toBe(200);
    const { connections } = await res.json();
    expect(connections.find((c: { id: string }) => c.id === "atlassian").state).toBe(
      "not_connected",
    );
    expect(await built.stores.vault.get(userId, "atlassian")).toBeNull();
  });

  it("404s a disconnect for an unknown service", async () => {
    const res = await fetch(`${origin}/api/connections/nope/disconnect`, {
      method: "POST",
      headers: portal(cookie),
    });
    expect(res.status).toBe(404);
  });

  it("rotates the bearer token, returning it once and revoking the old one", async () => {
    const { token: old } = await built.stores.tokens.mint(userId, "login");
    expect(await built.stores.tokens.resolve(old)).not.toBeNull();

    const res = await fetch(`${origin}/api/token/rotate`, {
      method: "POST",
      headers: portal(cookie),
    });
    expect(res.status).toBe(200);
    const { token } = await res.json();

    expect((await built.stores.tokens.resolve(token))?.id).toBe(userId);
    expect(await built.stores.tokens.resolve(old)).toBeNull();
    expect(await built.stores.tokens.listActive(userId)).toHaveLength(1);
  });

  it("refuses state-changing requests without the portal header (CSRF)", async () => {
    const res = await fetch(`${origin}/api/token/rotate`, { method: "POST", headers: { cookie } });
    expect(res.status).toBe(403);
  });

  it("refuses state-changing requests from a foreign origin", async () => {
    const res = await fetch(`${origin}/api/token/rotate`, {
      method: "POST",
      headers: { ...portal(cookie), origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });
  describe("agents", () => {
    const post = (path: string, body: unknown, headers: Record<string, string> = portal(cookie)) =>
      fetch(`${origin}${path}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    it("POST /api/agents mints a named token shown once", async () => {
      const res = await post("/api/agents", { name: "  Claude Code laptop " });
      expect(res.status).toBe(200);
      const { token, agent } = await res.json();
      expect(agent.name).toBe("Claude Code laptop");
      expect((await built.stores.tokens.resolve(token))?.id).toBe(userId);
      const list = await (await fetch(`${origin}/api/agents`, { headers: { cookie } })).json();
      expect(list.endpoint).toMatch(/\/mcp$/);
      expect(list.agents.map((a: { id: string }) => a.id)).toContain(agent.id);
      expect(JSON.stringify(list)).not.toContain(token);
      expect(agent.lastUsedAt).toBeNull();
    });

    it("POST /api/agents without portal header → 403", async () => {
      expect((await post("/api/agents", { name: "x" }, { cookie })).status).toBe(403);
    });

    it("POST /api/agents with empty name → 400 invalid_name", async () => {
      const res = await post("/api/agents", { name: "   " });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("invalid_name");
    });

    it("revoke another user's agent → 404, token still resolves", async () => {
      const other = await built.stores.users.upsertByIdentity({ issuer: "https://accounts.google.com", subject: "sub-2", email: "o@okadoc.com" });
      const { token } = await built.stores.tokens.mint(other.id, "theirs");
      const { tokenId } = (await built.stores.tokens.resolveToken(token))!;
      const res = await post(`/api/agents/${tokenId}/revoke`, {});
      expect(res.status).toBe(404);
      expect(await built.stores.tokens.resolve(token)).not.toBeNull();
    });

    it("POST /api/agents/:id/rename renames own agent; another user's → 404; bad name → 400", async () => {
      const { tokenId } = await built.stores.tokens.mint(userId, "login");
      const res = await post(`/api/agents/${tokenId}/rename`, { name: "Jean" });
      expect(res.status).toBe(200);
      expect((await res.json()).agents.find((a: { id: string }) => a.id === tokenId).name).toBe("Jean");
      expect((await post(`/api/agents/${tokenId}/rename`, { name: "" })).status).toBe(400);
      const other = await built.stores.users.upsertByIdentity({ issuer: "https://accounts.google.com", subject: "sub-9", email: "z@okadoc.com" });
      const theirs = await built.stores.tokens.mint(other.id, "theirs");
      expect((await post(`/api/agents/${theirs.tokenId}/rename`, { name: "mine now" })).status).toBe(404);
      expect((await post(`/api/agents/${tokenId}/rename`, { name: "x" }, { cookie })).status).toBe(403);
    });

    it("revokes own agent", async () => {
      const { token } = await built.stores.tokens.mint(userId, "mine");
      const { tokenId } = (await built.stores.tokens.resolveToken(token))!;
      const res = await post(`/api/agents/${tokenId}/revoke`, {});
      expect(res.status).toBe(200);
      expect(await built.stores.tokens.resolve(token)).toBeNull();
    });
  });

  describe("activity", () => {
    it("GET /api/activity returns only own calls, newest first, with via labels", async () => {
      const { token } = await built.stores.tokens.mint(userId, "Jean");
      const { tokenId } = (await built.stores.tokens.resolveToken(token))!;
      const base = { via: `agent:${tokenId}`, app: "jira", durationMs: 3, status: "ok" as const, errorCode: null };
      await built.stores.toolCalls.record({ ...base, userId, tool: "jira__a", startedAt: new Date(Date.now() - 60_000) });
      await built.stores.toolCalls.record({ ...base, userId, tool: "jira__b", startedAt: new Date() });
      await built.stores.toolCalls.record({ ...base, userId: "someone-else", tool: "jira__x", startedAt: new Date() });
      const res = await fetch(`${origin}/api/activity`, { headers: { cookie } });
      const { calls } = await res.json();
      expect(calls.map((c: { tool: string }) => c.tool)).toEqual(["jira__b", "jira__a"]);
      expect(calls[0].viaLabel).toBe("Jean");
    });

    it("GET /api/activity?range=999d&status=foo → 200 with 7d/all", async () => {
      const res = await fetch(`${origin}/api/activity?range=999d&status=foo`, { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(Array.isArray((await res.json()).calls)).toBe(true);
    });
  });

  describe("apps", () => {
    it("GET /api/apps and /api/apps/:id", async () => {
      const { apps } = await (await fetch(`${origin}/api/apps`, { headers: { cookie } })).json();
      expect(apps.find((a: { id: string }) => a.id === "atlassian").category).toBe("productivity");
      const detail = await (await fetch(`${origin}/api/apps/atlassian`, { headers: { cookie } })).json();
      expect(detail.tools.length).toBeGreaterThan(0);
      const missing = await fetch(`${origin}/api/apps/nope`, { headers: { cookie } });
      expect(missing.status).toBe(404);
      expect((await missing.json()).error).toBe("unknown_app");
    });
  });

});

/**
 * The portal is served from a path that may contain a dot-directory (a git worktree
 * under `.claude/`, an install under `~/.local`, …). `res.sendFile` with an absolute
 * path silently 404s in that case, because `send` ignores dot-segments — so the page
 * has to be sent relative to a root instead.
 */
describe("portal serving", () => {
  it("serves index.html at / even from a path containing a dot-directory", async () => {
    Object.assign(process.env, env);
    const built = buildApp({ settings: loadConfig(process.env), pool: null });
    const server = await new Promise<Server>((resolve) => {
      const s = built.app.listen(0, () => resolve(s));
    });
    const base = `http://localhost:${(server.address() as AddressInfo).port}`;

    const res = await fetch(`${base}/`);
    const body = await res.text();

    // 503 = the portal simply isn't built in this checkout, which is not what we're
    // testing. Anything else must be a real page, never a 404.
    if (res.status !== 503) {
      expect(res.status).toBe(200);
      expect(body).toContain("<div id=\"root\">");
    }

    for (const k of Object.keys(env)) delete process.env[k];
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

});
