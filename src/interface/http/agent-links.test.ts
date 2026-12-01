import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadConfig } from "../../config.js";
import { hashToken } from "../../adapters/crypto/tokens.js";
import { buildApp, type BuiltApp } from "./server.js";

const CLIENT_TOKEN = "portico_agent-client-token-for-tests";

const env: Record<string, string> = {
  PORTICO_BASE_URL: "http://localhost",
  PORTICO_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString("base64"),
  PORTICO_SESSION_SECRET: "test-session-secret-value",
  PORTICO_GOOGLE_CLIENT_ID: "cid",
  PORTICO_GOOGLE_CLIENT_SECRET: "sec",
  PORTICO_ALLOWED_DOMAINS: "okadoc.com",
  PORTICO_ARTIFACT_BLOB_ACCOUNT: "acct",
  PORTICO_AGENT_CLIENTS: `anya:${hashToken(CLIENT_TOKEN)}`,
};

describe("agent clients acting as linked Slack users", () => {
  let built: BuiltApp;
  let server: Server;
  let mcpUrl: string;

  beforeAll(async () => {
    Object.assign(process.env, env);
    built = buildApp({ settings: loadConfig(process.env), pool: null });
    server = await new Promise<Server>((resolve) => {
      const s = built.app.listen(0, () => resolve(s));
    });
    mcpUrl = `http://localhost:${(server.address() as AddressInfo).port}/mcp`;
  });

  afterAll(async () => {
    for (const k of Object.keys(env)) delete process.env[k];
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const toolsAs = async (headers: Record<string, string>) => {
    const client = new Client({ name: "t", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(mcpUrl), {
        requestInit: { headers: { Authorization: `Bearer ${CLIENT_TOKEN}`, ...headers } },
      }),
    );
    try {
      const { tools } = await client.listTools();
      const call = tools.length === 1 ? await client.callTool({ name: tools[0]!.name, arguments: {} }) : null;
      return { names: tools.map((t) => t.name), text: (call?.content as Array<{ text: string }>)?.[0]?.text };
    } finally {
      await client.close();
    }
  };

  it("refuses a client token that names no Slack user", async () => {
    await expect(toolsAs({})).rejects.toThrow();
  });

  it("links only after the right person confirms, then acts as them", async () => {
    const slack = { "X-Portico-Slack-User": "U1", "X-Portico-Slack-Email": "Ana@okadoc.com" };

    // Unlinked: one tool, which hands out the link.
    const before = await toolsAs(slack);
    expect(before.names).toEqual(["portico__link_account"]);
    const code = /\/link\/slack\/([\w-]+)/.exec(before.text ?? "")![1]!;

    // Someone else signing in with the link is refused, and the code is spent.
    const bo = await built.stores.users.upsertByIdentity({ issuer: "g", subject: "bo", email: "bo@okadoc.com" });
    await expect(built.stores.slackLinks.peekRequest(code)).resolves.not.toBeNull();
    const { AgentLinkService } = await import("../../application/agent-link-service.js");
    const svc = new AgentLinkService({ links: built.stores.slackLinks, users: built.stores.users, baseUrl: "x" });
    await expect(svc.confirm(code, bo)).rejects.toThrow(/this link is for ana@okadoc.com/);
    await expect(svc.confirm(code, bo)).rejects.toThrow(/invalid, already used, or expired/);
    expect((await toolsAs(slack)).names).toEqual(["portico__link_account"]);

    // The right person, on a fresh link.
    const again = await toolsAs(slack);
    const code2 = /\/link\/slack\/([\w-]+)/.exec(again.text ?? "")![1]!;
    const ana = await built.stores.users.upsertByIdentity({ issuer: "g", subject: "ana", email: "ana@okadoc.com" });
    await svc.confirm(code2, ana);

    const after = await toolsAs(slack);
    expect(after.names).toContain("portico__list_connections");
    expect(after.names).not.toContain("portico__link_account");
  });
});
