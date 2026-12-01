import type { Express, Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { TokenStore, User } from "../../ports/identity.js";
import type { AgentLinkService } from "../../application/agent-link-service.js";
import { hashToken } from "../../adapters/crypto/tokens.js";
import { buildLinkOnlyServer, buildPorticoServer, type PorticoServerDeps } from "../mcp/portico-server.js";

export interface McpRouteDeps extends PorticoServerDeps {
  tokens: TokenStore;
  baseUrl: string;
  agentLinks: AgentLinkService;
  /** Agent client token hash -> client name (PORTICO_AGENT_CLIENTS). */
  agentClients: Map<string, string>;
}

/** Headers an agent client sends to name the Slack user of the current turn. */
export const SLACK_USER_HEADER = "x-portico-slack-user";
export const SLACK_EMAIL_HEADER = "x-portico-slack-email";

function bearer(req: Request): string | null {
  const h = req.header("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1]!.trim() : null;
}

type Caller =
  | { kind: "user"; user: User }
  | { kind: "unlinked"; client: string; slackUserId: string; slackEmail: string | null };

/**
 * A user token acts as its user. An agent client token acts as the Slack user named
 * in X-Portico-Slack-User, if that person has linked; otherwise the caller gets the
 * link-only server. A client token with no Slack user is refused: a bot is not a user,
 * and must never fall back to acting as anyone.
 */
async function authenticate(req: Request, deps: McpRouteDeps): Promise<Caller | null> {
  const raw = bearer(req);
  if (!raw) return null;
  const client = deps.agentClients.get(hashToken(raw));
  if (client === undefined) {
    const user = await deps.tokens.resolve(raw);
    return user ? { kind: "user", user } : null;
  }
  const slackUserId = req.header(SLACK_USER_HEADER)?.trim();
  if (!slackUserId) return null;
  const user = await deps.agentLinks.resolve(client, slackUserId);
  if (user) return { kind: "user", user };
  const slackEmail = req.header(SLACK_EMAIL_HEADER)?.trim() || null;
  return { kind: "unlinked", client, slackUserId, slackEmail };
}

/**
 * The `/mcp` Streamable HTTP endpoint. Stateless: each request is authenticated
 * by bearer token, a fresh user-scoped MCP server is built and connected to a
 * one-shot transport, and both are torn down when the response ends. GET/DELETE
 * are not supported (no long-lived sessions).
 */
export function registerMcpRoute(app: Express, deps: McpRouteDeps): void {
  const unauthorized = (res: Response) => {
    res
      .status(401)
      .set("WWW-Authenticate", `Bearer realm="portico", resource="${deps.baseUrl}/login"`)
      .json({
        jsonrpc: "2.0",
        error: { code: -32001, message: `Unauthorized. Sign in at ${deps.baseUrl}/login to get a token.` },
        id: null,
      });
  };

  app.post("/mcp", async (req: Request, res: Response) => {
    const caller = await authenticate(req, deps);
    if (!caller) {
      unauthorized(res);
      return;
    }

    const server =
      caller.kind === "user"
        ? await buildPorticoServer(caller.user, deps)
        : buildLinkOnlyServer(async () =>
            caller.slackEmail
              ? (await deps.agentLinks.requestLink(caller.client, caller.slackUserId, caller.slackEmail)).url
              : null,
          );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("mcp request error", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal server error" },
          id: null,
        });
      }
    }
  });

  const methodNotAllowed = (_req: Request, res: Response) =>
    res.status(405).json({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed (stateless server: use POST)." },
      id: null,
    });
  app.get("/mcp", methodNotAllowed);
  app.delete("/mcp", methodNotAllowed);
}
