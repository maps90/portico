import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  type Tool,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { User } from "../../ports/identity.js";
import type { ConnectionsService } from "../../application/connections-service.js";
import type { ProxyService } from "../../application/proxy-service.js";
import type { BuiltinToolsService } from "../../application/builtin-tools-service.js";
import type { ArtifactsService } from "../../application/artifacts-service.js";

export interface PorticoServerDeps {
  connections: ConnectionsService;
  proxy: ProxyService;
  builtin: BuiltinToolsService;
  artifacts: ArtifactsService;
}

const text = (value: unknown): CallToolResult => ({
  content: [
    { type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) },
  ],
});

interface PorticoTool {
  def: Tool;
  handle: (user: User, args: Record<string, unknown>) => Promise<CallToolResult>;
}

/** The `portico__*` management tools, defined as raw MCP tool specs + handlers. */
function porticoTools(deps: PorticoServerDeps): PorticoTool[] {
  const serviceArg: Tool["inputSchema"] = {
    type: "object",
    properties: { service: { type: "string", description: "upstream service id, e.g. 'atlassian'" } },
    required: ["service"],
  };
  return [
    {
      def: {
        name: "portico__list_connections",
        description:
          "List every upstream service, its state (connected / expired / not_connected / unavailable), and a connect link where applicable.",
        inputSchema: { type: "object", properties: {} },
      },
      handle: async (user) => text(await deps.connections.list(user)),
    },
    {
      def: {
        name: "portico__connect",
        description:
          "Return a URL the user should open to authorize a service (e.g. 'atlassian', 'google-drive', 'github'). Share the URL with the user.",
        inputSchema: serviceArg,
      },
      handle: async (user, args) => {
        const service = String(args.service ?? "");
        const list = await deps.connections.list(user);
        const entry = list.find((c) => c.id === service);
        if (!entry) return text(`Unknown service '${service}'. Available: ${list.map((c) => c.id).join(", ")}`);
        if (entry.state === "unavailable") return text(`Service '${service}' is not configured on this Portico instance.`);
        const missing = entry.missingScopes?.length
          ? ` It is missing ${entry.missingScopes.join(", ")}; reconnecting is how you grant them.`
          : "";
        const prefix =
          entry.state === "connected" ? `'${service}' is already connected.${missing} ` : "";
        return text(`${prefix}Open this URL to connect ${entry.displayName}:\n${entry.connectUrl}`);
      },
    },
    {
      def: {
        name: "portico__disconnect",
        description: "Forget the stored authorization for a service, so its tools stop working until reconnected.",
        inputSchema: serviceArg,
      },
      handle: async (user, args) => {
        const service = String(args.service ?? "");
        const ok = await deps.connections.disconnect(user, service);
        return text(ok ? `Disconnected '${service}'.` : `Unknown service '${service}'.`);
      },
    },
    {
      def: {
        name: "portico__publish_html",
        description:
          "Publish an HTML document (report, dashboard, chart, diagram) and get back a " +
          "login-gated URL to share — e.g. post it into a Slack thread. Only authenticated " +
          "Portico users can open it.\n" +
          "JavaScript RUNS, inside a sandboxed frame. Charting libraries are vendored and " +
          "MUST be loaded from these exact same-origin paths:\n" +
          '  <script src="/vendor/echarts-5.6.0.min.js"></script>   (global: echarts)\n' +
          '  <script src="/vendor/mermaid-11.4.1.min.js"></script>  (global: mermaid)\n' +
          "The page cannot reach the network at all. These FAIL SILENTLY — a blank page, no " +
          "error: any CDN or external <script src>, any fetch/XHR/WebSocket, any remote image " +
          "or font. Inline <script> and inline <style> are fine; embed data as a literal in the " +
          "page, and inline images as data: URIs.",
        inputSchema: {
          type: "object",
          properties: {
            html: { type: "string", description: "the full HTML document to host" },
            title: { type: "string", description: "optional title" },
            visibility: {
              type: "string",
              enum: ["authenticated", "private"],
              description: "'authenticated' (any signed-in Portico user, default) or 'private' (only you)",
            },
            expiresInSeconds: { type: "number", description: "optional lifetime; omit for no expiry" },
          },
          required: ["html"],
        },
      },
      handle: async (user, args) => {
        const html = typeof args.html === "string" ? args.html : "";
        if (!html.trim()) return text("Refusing to publish: 'html' is required and must be non-empty.");
        const { url } = await deps.artifacts.publish(user, {
          html,
          ...(typeof args.title === "string" ? { title: args.title } : {}),
          ...(args.visibility === "private" || args.visibility === "authenticated"
            ? { visibility: args.visibility }
            : {}),
          ...(typeof args.expiresInSeconds === "number" ? { expiresInSeconds: args.expiresInSeconds } : {}),
        });
        return text(`Published. Share this login-gated URL:\n${url}`);
      },
    },
    {
      def: {
        name: "portico__list_artifacts",
        description: "List HTML artifacts you have published, with their URLs and status.",
        inputSchema: { type: "object", properties: {} },
      },
      handle: async (user) => {
        const metas = await deps.artifacts.list(user);
        const now = Date.now();
        return text(
          metas.map((m) => ({
            id: m.id,
            title: m.title,
            url: deps.artifacts.url(m.id),
            visibility: m.visibility,
            createdAt: m.createdAt,
            revoked: m.revokedAt !== null,
            expired: m.expiresAt !== null && m.expiresAt.getTime() <= now,
          })),
        );
      },
    },
    {
      def: {
        name: "portico__revoke_artifact",
        description: "Revoke a published artifact by id so its URL stops working.",
        inputSchema: {
          type: "object",
          properties: { id: { type: "string", description: "artifact id" } },
          required: ["id"],
        },
      },
      handle: async (user, args) => {
        const ok = await deps.artifacts.revoke(user, String(args.id ?? ""));
        return text(ok ? "Artifact revoked." : "Unknown artifact id (or not yours).");
      },
    },
  ];
}

/**
 * Builds a per-user, per-request MCP gateway server. `tools/list` merges the
 * Portico management tools with the user's namespaced upstream tools; `tools/call`
 * dispatches Portico tools locally and routes everything else to the proxy.
 */
export async function buildPorticoServer(user: User, deps: PorticoServerDeps): Promise<Server> {
  const server = new Server(
    { name: "portico", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Unified gateway. portico__list_connections shows linked services; portico__connect returns a link to authorize a new one. Other tools are namespaced <service>__<tool>.",
    },
  );
  const locals = porticoTools(deps);
  const localByName = new Map(locals.map((t) => [t.def.name, t] as const));

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const builtin = await deps.builtin.listTools(user);
    const proxied = await deps.proxy.listTools(user);
    for (const e of proxied.errors) {
      console.warn(`upstream '${e.upstreamId}' listTools failed: ${e.message}`);
    }
    return { tools: [...locals.map((t) => t.def), ...builtin, ...proxied.tools] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const { name, arguments: args } = req.params;
    const local = localByName.get(name);
    if (local) return local.handle(user, args ?? {});
    const builtinResult = await deps.builtin.callTool(user, name, args ?? {});
    if (builtinResult) return builtinResult;
    return deps.proxy.callTool(user, name, args ?? {});
  });

  return server;
}

/**
 * The server an agent client gets for a Slack user who has not linked yet: ONE tool,
 * which returns the link URL. No upstream tool is listed or callable, so nothing runs
 * as anybody until the person confirms the link. `linkUrl` is null when the bot did
 * not send the Slack user's email, which the link needs.
 */
export function buildLinkOnlyServer(linkUrl: () => Promise<string | null>): Server {
  const server = new Server(
    { name: "portico", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "This Slack user has not linked their Portico account yet, so no services are available. " +
        "Call portico__link_account and post the URL for them.",
    },
  );
  const def: Tool = {
    name: "portico__link_account",
    description:
      "The person you are helping has not linked their Portico account, so Jira, Google, Superset " +
      "and other services are unavailable for them. Returns a URL to give THEM: they sign in with " +
      "Google (the same email as their Slack profile) and confirm. Then ask them to retry.",
    inputSchema: { type: "object", properties: {} },
  };
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [def] }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    if (req.params.name !== def.name) {
      return text(`Not available: link your Portico account first (call ${def.name}).`);
    }
    const url = await linkUrl();
    return text(
      url
        ? `Open this link, sign in with Google using your Slack email, and confirm (valid 30 minutes):\n${url}`
        : "Cannot create a link: the bot did not send your Slack email. Ask an admin to check the bot's users:read.email scope.",
    );
  });
  return server;
}
