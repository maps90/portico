import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { User } from "../ports/identity.js";
import type { BuiltinProvider, RestClient } from "../ports/builtin.js";
import type { AccessTokenProvider } from "./access.js";
import { namespaceTool, parseTool } from "../domain/tool-names.js";
import type { Registry } from "../domain/upstream.js";

export interface BuiltinDeps {
  providers: BuiltinProvider[];
  access: AccessTokenProvider;
  /** `upstreamId` lets the caller pick the header a service expects. */
  makeHttp: (token: string, upstreamId: string) => RestClient;
  baseUrl: string;
  /** Old names still served (never listed) until a date: see adapters/builtin/aliases.ts. */
  aliases?: Record<string, { to: string; until: Date }>;
  /** To tell built-in / allowlisted apps apart from ones the user simply hasn't connected. */
  registry?: Registry;
  now?: () => Date;
}

const errorResult = (text: string): CallToolResult => ({
  content: [{ type: "text", text }], isError: true,
});

/**
 * Lists and dispatches in-process builtin tools. Mirrors ProxyService, but the
 * tools are implemented locally instead of forwarded to a remote MCP. Gated on the
 * same `getFresh` connection check, so an unlinked/expired provider advertises
 * nothing and calling it prompts a reconnect.
 */
export class BuiltinToolsService {
  constructor(private readonly deps: BuiltinDeps) {}

  private byPrefix(prefix: string): BuiltinProvider | undefined {
    return this.deps.providers.find((p) => p.toolPrefix === prefix);
  }
  private connectUrl(id: string): string {
    return `${this.deps.baseUrl}/connect/${encodeURIComponent(id)}`;
  }

  async listTools(user: User): Promise<Tool[]> {
    const out: Tool[] = [];
    for (const p of this.deps.providers) {
      const fresh = await this.deps.access.getFresh(user.id, p.id);
      if (!fresh) continue;
      for (const t of p.tools) out.push({ ...t.def, name: namespaceTool(p.toolPrefix, t.def.name) });
    }
    return out;
  }

  /** Every tool of every provider bound to `upstreamId`, namespaced, regardless of connection. */
  toolsFor(upstreamId: string): Tool[] {
    return this.deps.providers
      .filter((p) => p.id === upstreamId)
      .flatMap((p) => p.tools.map((t) => ({ ...t.def, name: namespaceTool(p.toolPrefix, t.def.name) })));
  }

  /** Returns null when `name` is not a builtin tool, so the caller falls through to the proxy. */
  async callTool(user: User, requested: string, args: Record<string, unknown>): Promise<CallToolResult | null> {
    const alias = this.deps.aliases?.[requested];
    const now = this.deps.now?.() ?? new Date();
    const name = alias && now < alias.until ? alias.to : requested;
    const parsed = parseTool(name);
    if (!parsed) return null;
    const provider = this.byPrefix(parsed.prefix);
    if (!provider) return null;
    const tool = provider.tools.find((t) => t.def.name === parsed.name);
    if (!tool) return errorResult(`Unknown tool '${name}'.`);
    const fresh = await this.deps.access.getFresh(user.id, provider.id);
    const entry = this.deps.registry?.get(provider.id);
    if (!fresh && entry && (entry.auth === "static" || entry.auth === "portico-jwt" || !this.deps.registry!.allows(entry.id, user.email))) {
      return errorResult(
        `'${entry.displayName}' is not available to you on this Portico: it is not configured, ` +
          "or you are not on its allowlist. Ask a Portico admin.",
      );
    }
    if (!fresh) {
      return errorResult(
        `'${provider.id}' is not connected (or its authorization expired). ` +
          `Ask the user to open ${this.connectUrl(provider.id)} to connect.`,
      );
    }
    return tool.handle({ http: this.deps.makeHttp(fresh.accessToken, provider.id), userId: user.id }, args);
  }
}
