import type { Express, Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { TokenStore, User } from "../../ports/identity.js";
import type { ToolCallLog } from "../../ports/activity.js";
import { buildPorticoServer, type PorticoServerDeps } from "../mcp/portico-server.js";

export interface McpRouteDeps extends PorticoServerDeps {
  tokens: TokenStore;
  toolCalls: ToolCallLog;
  baseUrl: string;
}

function bearer(req: Request): string | null {
  const h = req.header("authorization");
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1]!.trim() : null;
}

async function authenticate(
  req: Request,
  tokens: TokenStore,
): Promise<{ user: User; tokenId: string } | null> {
  const raw = bearer(req);
  return raw ? tokens.resolveToken(raw) : null;
}

/** The MCP client's self-description, when this request is `initialize`. */
function clientInfo(body: unknown): { name: string; version: string | null } | null {
  const b = body as { method?: unknown; params?: { clientInfo?: { name?: unknown; version?: unknown } } };
  if (b?.method !== "initialize") return null;
  const info = b.params?.clientInfo;
  if (typeof info?.name !== "string" || !info.name) return null;
  return { name: info.name, version: typeof info.version === "string" ? info.version : null };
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
    const auth = await authenticate(req, deps.tokens);
    if (!auth) {
      unauthorized(res);
      return;
    }
    const { user, tokenId } = auth;

    const info = clientInfo(req.body);
    if (info) {
      await deps.tokens
        .recordClient(tokenId, info.name, info.version)
        .catch((err) => console.warn("recordClient failed", err));
    }

    const server = await buildPorticoServer(user, deps, { via: `agent:${tokenId}`, log: deps.toolCalls });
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
