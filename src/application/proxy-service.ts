import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ConnectionVault } from "../ports/connections.js";
import type { User } from "../ports/identity.js";
import type { UpstreamGateway } from "../ports/upstream.js";
import type { Registry } from "../domain/upstream.js";
import { namespaceTool, parseTool } from "../domain/tool-names.js";
import type { AccessTokenProvider } from "./access.js";

export interface ProxyDeps {
  registry: Registry;
  vault: ConnectionVault;
  access: AccessTokenProvider;
  gateway: UpstreamGateway;
  baseUrl: string;
}

export interface AggregatedTools {
  tools: Tool[];
  /** Upstreams that were connected but failed to list (skipped, not fatal). */
  errors: Array<{ upstreamId: string; message: string }>;
}

const errorResult = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

/**
 * Aggregates and routes upstream MCP tools for one user. `listTools` fans out to
 * every connected *proxied* upstream, namespaces tool names, and skips (records)
 * any that are unreachable; builtin upstreams have no MCP endpoint and belong to
 * BuiltinToolsService. `callTool` parses the prefix, refreshes the token, and
 * forwards to the owning upstream — returning an actionable connect prompt when
 * the service is not linked or has expired.
 */
export class ProxyService {
  constructor(private readonly deps: ProxyDeps) {}

  private connectUrl(upstreamId: string): string {
    return `${this.deps.baseUrl}/connect/${encodeURIComponent(upstreamId)}`;
  }

  async listTools(user: User): Promise<AggregatedTools> {
    // Built-in proxied apps (Superset, ClickHouse) have no vault row: add them.
    const builtInIds = this.deps.registry
      .list()
      .filter((e) => (e.auth === "static" || e.auth === "portico-jwt") && e.kind === "proxied")
      .map((e) => ({ upstreamId: e.id }));
    const conns = [...(await this.deps.vault.list(user.id)), ...builtInIds];
    const out: Tool[] = [];
    const errors: AggregatedTools["errors"] = [];

    for (const conn of conns) {
      const entry = this.deps.registry.get(conn.upstreamId);
      if (!entry) continue;
      if (entry.kind !== "proxied") continue; // served in-process by BuiltinToolsService
      const fresh = await this.deps.access.getFresh(user.id, conn.upstreamId);
      if (!fresh) continue; // not active / expired → omit; user reconnects
      try {
        const tools = await this.deps.gateway.listTools(entry.mcpUrl, fresh.accessToken);
        for (const t of tools) {
          out.push({ ...t, name: namespaceTool(entry.toolPrefix, t.name) });
        }
      } catch (err) {
        errors.push({ upstreamId: conn.upstreamId, message: String(err) });
      }
    }
    return { tools: out, errors };
  }

  async callTool(
    user: User,
    namespacedName: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const parsed = parseTool(namespacedName);
    if (!parsed) return errorResult(`Unknown tool '${namespacedName}'.`);

    // A builtin prefix that reaches the proxy means no builtin provider claimed it,
    // so it is not one of ours either — say so instead of dialling an empty mcpUrl.
    const entry = this.deps.registry.byPrefix(parsed.prefix);
    if (!entry || entry.kind !== "proxied") {
      return errorResult(`No upstream for tool prefix '${parsed.prefix}'.`);
    }

    const fresh = await this.deps.access.getFresh(user.id, entry.id);
    if (!fresh && (entry.auth === "static" || entry.auth === "portico-jwt" || !this.deps.registry.allows(entry.id, user.email))) {
      return errorResult(
        `'${entry.displayName}' is not available to you on this Portico: it is not configured, ` +
          "or you are not on its allowlist. Ask a Portico admin.",
      );
    }
    if (!fresh) {
      return errorResult(
        `'${entry.displayName}' is not connected (or its authorization expired). ` +
          `Ask the user to open ${this.connectUrl(entry.id)} to reconnect.`,
      );
    }

    try {
      return await this.deps.gateway.callTool(entry.mcpUrl, fresh.accessToken, parsed.name, args);
    } catch (err) {
      return errorResult(`Upstream '${entry.displayName}' failed: ${String(err)}`);
    }
  }
}
