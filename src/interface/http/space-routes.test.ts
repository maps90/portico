import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { loadConfig } from "../../config.js";
import { buildApp, type BuiltApp } from "./server.js";
import { SESSION_COOKIE } from "./identity-routes.js";
import type { UpstreamGateway } from "../../ports/upstream.js";

const env: Record<string, string> = {
  PORTICO_BASE_URL: "http://localhost",
  PORTICO_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
  PORTICO_SESSION_SECRET: "test-session-secret-value",
  PORTICO_GOOGLE_CLIENT_ID: "cid",
  PORTICO_GOOGLE_CLIENT_SECRET: "sec",
  PORTICO_ALLOWED_DOMAINS: "okadoc.com",
  PORTICO_UPSTREAM_GITHUB_CLIENT_ID: "gh",
  PORTICO_UPSTREAM_GITHUB_CLIENT_SECRET: "ghs",
};

/** github stands in for any proxied app: it echoes who called and with what. */
class FakeGateway implements UpstreamGateway {
  async listTools(): Promise<Tool[]> {
    return [{ name: "list_issues", description: "d", inputSchema: { type: "object" } }];
  }
  async callTool(_u: string, token: string, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return { content: [{ type: "text", text: JSON.stringify({ name, args, token }) }] };
  }
}

describe("Spaces over HTTP and MCP", () => {
  let built: BuiltApp;
  let server: Server;
  let origin: string;
  let anaCookie: string;
  let benCookie: string;
  let anaToken: string;
  let benId: string;
  const HTML = "<!doctype html><title>t</title><script>1</script>";

  beforeAll(async () => {
    Object.assign(process.env, env);
    built = buildApp({ settings: loadConfig(process.env), pool: null, overrides: { gateway: new FakeGateway() } });
    const ana = await built.stores.users.upsertByIdentity({ issuer: "https://accounts.google.com", subject: "a", email: "ana@okadoc.com" });
    const ben = await built.stores.users.upsertByIdentity({ issuer: "https://accounts.google.com", subject: "b", email: "ben@okadoc.com" });
    benId = ben.id;
    anaCookie = `${SESSION_COOKIE}=${await built.sessions.sign(ana.id)}`;
    benCookie = `${SESSION_COOKIE}=${await built.sessions.sign(ben.id)}`;
    anaToken = (await built.stores.tokens.mint(ana.id, "Claude Code")).token;
    // Ben has GitHub connected with HIS token; Spaces must run as him.
    await built.stores.vault.put({ userId: ben.id, upstreamId: "github", accessToken: "BEN_GH", refreshToken: null, expiresAt: null, scopes: [], status: "active" });
    server = await new Promise<Server>((r) => { const s = built.app.listen(0, () => r(s)); });
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const k of Object.keys(env)) delete process.env[k];
    await new Promise<void>((r) => server.close(() => r()));
  });

  const portal = (cookie: string) => ({ cookie, "x-portico-portal": "1", "content-type": "application/json" });
  const post = (path: string, cookie: string, body: unknown, headers = portal(cookie)) =>
    fetch(`${origin}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

  const publishViaMcp = async (args: Record<string, unknown>) => {
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${anaToken}` } },
    }));
    try {
      return await client.callTool({ name: "portico__publish_space", arguments: args });
    } finally {
      await client.close();
    }
  };

  let slug: string;

  it("portico__publish_space returns the Space URL", async () => {
    const res = await publishViaMcp({ title: "Issue Board", html: HTML, tools: ["github__list_issues", "github__create_issue"] });
    const text = (res.content as Array<{ text: string }>)[0]!.text;
    expect(text).toContain("http://localhost/s/issue-board");
    slug = "issue-board";
  });

  it("GET /api/spaces lists it for another member as shared", async () => {
    const res = await fetch(`${origin}/api/spaces?filter=shared`, { headers: { cookie: benCookie } });
    const { spaces } = await res.json();
    expect(spaces.map((s: { slug: string }) => s.slug)).toContain(slug);
  });

  it("refuses an unapproved call even with confirmed: true", async () => {
    const res = await post(`/api/spaces/${slug}/call`, benCookie, { tool: "github__list_issues", args: {}, version: 1, confirmed: true });
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe("needs_approval");
  });

  it("refuses without the portal header", async () => {
    const res = await post(`/api/spaces/${slug}/call`, benCookie, { tool: "github__list_issues", args: {}, version: 1 }, { cookie: benCookie, "content-type": "application/json" } as any);
    expect(res.status).toBe(403);
  });

  it("after approval, runs an allowed tool as the viewer and logs it as space:<slug>", async () => {
    const ap = await post(`/api/spaces/${slug}/approve`, benCookie, { modes: { github__list_issues: "allow", github__create_issue: "ask" } });
    expect(ap.status).toBe(200);
    const res = await post(`/api/spaces/${slug}/call`, benCookie, { tool: "github__list_issues", args: { repo: "x" }, version: 1 });
    expect(res.status).toBe(200);
    const { result } = await res.json();
    expect(JSON.parse(result.content[0].text)).toEqual({ name: "list_issues", args: { repo: "x" }, token: "BEN_GH" });
    const [logged] = await built.stores.toolCalls.list(benId, { since: new Date(0), status: "all", limit: 5 });
    expect(logged).toMatchObject({ via: `space:${slug}`, tool: "github__list_issues", status: "ok" });
    const act = await (await fetch(`${origin}/api/activity`, { headers: { cookie: benCookie } })).json();
    expect(act.calls[0].viaLabel).toBe(`Space: ${slug}`);
  });

  it("an ask-first tool needs confirmed: true", async () => {
    const res = await post(`/api/spaces/${slug}/call`, benCookie, { tool: "github__create_issue", args: {}, version: 1 });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("needs_confirmation");
    const ok = await post(`/api/spaces/${slug}/call`, benCookie, { tool: "github__create_issue", args: {}, version: 1, confirmed: true });
    expect(ok.status).toBe(200);
  });

  it("refuses undeclared tools and stale versions", async () => {
    const nd = await post(`/api/spaces/${slug}/call`, benCookie, { tool: "jira__search", args: {}, version: 1, confirmed: true });
    expect(nd.status).toBe(403);
    expect((await nd.json()).error).toBe("not_declared");
    const st = await post(`/api/spaces/${slug}/call`, benCookie, { tool: "github__list_issues", args: {}, version: 7 });
    expect(st.status).toBe(409);
    expect((await st.json()).error).toBe("space_changed");
  });

  it("GET /api/spaces/:slug shows the viewer's approvals", async () => {
    const res = await fetch(`${origin}/api/spaces/${slug}`, { headers: { cookie: benCookie } });
    const d = await res.json();
    expect(d).toMatchObject({ slug, version: 1, needsApproval: false, ownerEmail: "ana@okadoc.com", mine: false });
    expect(d.tools.find((t: { name: string }) => t.name === "github__create_issue")).toMatchObject({ access: "write", mode: "ask" });
  });

  it("serves the raw HTML with the sandbox CSP, and bounces a top-level visit to the shell", async () => {
    const raw = await fetch(`${origin}/s/${slug}/raw`, { headers: { cookie: benCookie, "sec-fetch-dest": "iframe" } });
    expect(raw.status).toBe(200);
    expect(raw.headers.get("content-security-policy")).toContain("connect-src 'none'");
    // Sandboxed by its own CSP too, so a browser without Sec-Fetch-Dest still can't run it on our origin.
    expect(raw.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
    // Our own font (Spaces stylesheet) loads; still no other origin.
    expect(raw.headers.get("content-security-policy")).toMatch(/font-src data: 'self' http:\/\/localhost/);
    expect(await raw.text()).toBe(HTML);
    const top = await fetch(`${origin}/s/${slug}/raw`, { headers: { cookie: benCookie, "sec-fetch-dest": "document" }, redirect: "manual" });
    expect(top.status).toBe(302);
    expect(top.headers.get("location")).toBe(`/s/${slug}`);
  });

  it("only the owner can delete; then page data, raw and calls are 404", async () => {
    expect((await post(`/api/spaces/${slug}/delete`, benCookie, {})).status).toBe(404);
    expect((await post(`/api/spaces/${slug}/delete`, anaCookie, {})).status).toBe(200);
    expect((await fetch(`${origin}/api/spaces/${slug}`, { headers: { cookie: benCookie } })).status).toBe(404);
    expect((await fetch(`${origin}/s/${slug}/raw`, { headers: { cookie: benCookie, "sec-fetch-dest": "iframe" } })).status).toBe(404);
    expect((await post(`/api/spaces/${slug}/call`, benCookie, { tool: "github__list_issues", args: {}, version: 1 })).status).toBe(404);
  });
});
