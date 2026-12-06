import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { User } from "../ports/identity.js";
import type { Registry } from "../domain/upstream.js";
import { classifyTool, parseTool } from "../domain/tool-names.js";
import type { ConnectionsService, ConnectionState } from "./connections-service.js";
import type { BuiltinToolsService } from "./builtin-tools-service.js";
import type { ProxyService } from "./proxy-service.js";

export interface AppSummary {
  id: string;
  displayName: string;
  /** Tool-name prefix, e.g. "jira" for jira__search. */
  toolPrefix: string;
  description: string;
  category: string;
  kind: "proxied" | "builtin";
  /** "oauth" = you connect it; "portico-jwt" = built in, runs as you; "static" = built in, shared account. */
  auth: "oauth" | "portico-jwt" | "static";
  /** Only allowlisted people may use it (ClickHouse). */
  restricted: boolean;
  state: ConnectionState;
  connectUrl?: string;
  missingScopes?: string[];
  /** Null when the tools can't be known yet (a proxied app that isn't connected). */
  toolCount: number | null;
}

export interface AppTool {
  name: string;
  description: string;
  access: "read" | "write";
}

export interface AppDetail extends AppSummary {
  grantedScopes?: string[];
  tools: AppTool[];
}

export interface AppsDeps {
  registry: Registry;
  connections: ConnectionsService;
  builtin: BuiltinToolsService;
  proxy: ProxyService;
}

/** The Apps page: registry entries + the user's connection state + each app's tools. */
export class AppsService {
  constructor(private readonly deps: AppsDeps) {}

  async list(user: User): Promise<AppSummary[]> {
    const { summaries } = await this.load(user);
    return summaries.map(({ tools, grantedScopes: _g, ...s }) => s);
  }

  async get(user: User, id: string): Promise<AppDetail | null> {
    const { summaries } = await this.load(user);
    const found = summaries.find((s) => s.id === id);
    if (!found) return null;
    const { tools, ...rest } = found;
    return {
      ...rest,
      tools: (tools ?? []).map((t) => ({
        name: t.name,
        description: t.description ?? "",
        access: classifyTool(t.name),
      })),
    };
  }

  private async load(user: User): Promise<{ summaries: (AppSummary & { grantedScopes?: string[]; tools: Tool[] | null })[] }> {
    const connections = await this.deps.connections.list(user);
    // Proxied tools are only knowable through a live connection; ask once for all.
    const needsProxy = connections.some(
      (c) => (c.state === "connected" || c.state === "built_in") && this.deps.registry.get(c.id)?.kind === "proxied",
    );
    const listed = needsProxy ? await this.deps.proxy.listTools(user) : { tools: [], errors: [] };
    const proxied = listed.tools;
    // An app whose server didn't answer has unknown tools, not zero.
    const unreachable = new Set(listed.errors.map((e) => e.upstreamId));

    const summaries = connections.map((c) => {
      const entry = this.deps.registry.get(c.id)!;
      let tools: Tool[] | null;
      if (entry.kind === "builtin") tools = this.deps.builtin.toolsFor(entry.id);
      else if (unreachable.has(entry.id)) tools = null;
      else if (c.state === "connected" || c.state === "built_in")
        tools = proxied.filter((t) => parseTool(t.name)?.prefix === entry.toolPrefix);
      else tools = null;
      return {
        id: c.id,
        displayName: c.displayName,
        toolPrefix: entry.toolPrefix,
        description: entry.description,
        category: entry.category,
        kind: entry.kind,
        auth: entry.auth ?? "oauth",
        restricted: !!entry.requiresAllowlist || (entry.allowedEmails?.length ?? 0) > 0,
        state: c.state,
        ...(c.connectUrl ? { connectUrl: c.connectUrl } : {}),
        ...(c.missingScopes ? { missingScopes: c.missingScopes } : {}),
        ...(c.grantedScopes ? { grantedScopes: c.grantedScopes } : {}),
        toolCount: tools ? tools.length : null,
        tools,
      };
    });
    return { summaries };
  }
}
