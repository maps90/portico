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
import type { ToolCallLog } from "../../ports/activity.js";
import { parseTool } from "../../domain/tool-names.js";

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
          "Return a URL the user should open to authorize a service (e.g. 'atlassian', 'google-drive', 'google-calendar', 'google-docs', 'google-sheets', 'google-slides', 'figma', 'github'). Share the URL with the user.",
        inputSchema: serviceArg,
      },
      handle: async (user, args) => {
        const service = String(args.service ?? "");
        const list = await deps.connections.list(user);
        const entry = list.find((c) => c.id === service);
        if (!entry) return text(`Unknown service '${service}'. Available: ${list.map((c) => c.id).join(", ")}`);
        if (entry.state === "unavailable") return text(`Service '${service}' is not configured on this Portico instance.`);
        if (entry.state === "built_in")
          return text(`'${service}' needs no connect: every signed-in member has it. Its tools are already available.`);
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
/** Who is calling and where to log it. Absent = no logging (unit tests). */
export interface CallContext {
  /** "agent:<tokenId>" or (stage 4) "space:<slug>". */
  via: string;
  log: ToolCallLog;
  now?: () => number;
}

/** local portico__* → builtin → proxy, unlogged. */
async function dispatch(
  user: User,
  name: string,
  args: Record<string, unknown>,
  deps: PorticoServerDeps,
): Promise<CallToolResult> {
  const local = porticoTools(deps).find((t) => t.def.name === name);
  if (local) return local.handle(user, args);
  const builtinResult = await deps.builtin.callTool(user, name, args);
  if (builtinResult) return builtinResult;
  return deps.proxy.callTool(user, name, args);
}

/**
 * Runs a tool as `user` and records it in Activity: no arguments, no results, only
 * timing and outcome. A logging failure is warned about and never changes the
 * response; a thrown call is logged, then rethrown so the caller sees what it saw before.
 */
export async function runLoggedTool(
  user: User,
  name: string,
  args: Record<string, unknown>,
  deps: PorticoServerDeps,
  ctx?: CallContext,
): Promise<CallToolResult> {
  if (!ctx) return dispatch(user, name, args, deps);
  const now = ctx.now ?? Date.now;
  const started = now();
  const write = (status: "ok" | "failed", errorCode: "tool_error" | "exception" | null) =>
    ctx.log
      .record({
        userId: user.id,
        via: ctx.via,
        tool: name,
        app: parseTool(name)?.prefix ?? "portico",
        startedAt: new Date(started),
        durationMs: Math.max(0, Math.round(now() - started)),
        status,
        errorCode,
      })
      .catch((err) => console.warn("activity log write failed", err));
  try {
    const result = await dispatch(user, name, args, deps);
    await write(result.isError ? "failed" : "ok", result.isError ? "tool_error" : null);
    return result;
  } catch (err) {
    await write("failed", "exception");
    throw err;
  }
}

export async function buildPorticoServer(
  user: User,
  deps: PorticoServerDeps,
  ctx?: CallContext,
): Promise<Server> {
  const server = new Server(
    { name: "portico", version: "0.1.0" },
    {
      capabilities: { tools: {} },
      instructions:
        "Unified gateway. portico__list_connections shows linked services; portico__connect returns a link to authorize a new one. Other tools are namespaced <service>__<tool>.",
    },
  );
  const locals = porticoTools(deps);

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
    return runLoggedTool(user, name, args ?? {}, deps, ctx);
  });

  return server;
}
