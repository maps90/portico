import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";

export interface RestResponse {
  status: number; ok: boolean; body: unknown;
  /** Lower-cased response headers. Drive's resumable upload hands its session URL back in `location`. */
  headers?: Record<string, string>;
}
export interface RestInit {
  query?: Record<string, string | number | undefined>;
  headers?: Record<string, string>;
  /**
   * Send `body` verbatim (a string or bytes) instead of JSON-encoding it. Drive's
   * media and multipart uploads take a non-JSON body; pass its Content-Type in
   * `headers`.
   */
  raw?: boolean;
  /** Return the body base64-encoded instead of parsed: for binary downloads. */
  binary?: boolean;
}
export interface RestClient {
  get(url: string, init?: RestInit): Promise<RestResponse>;
  post(url: string, body: unknown, init?: RestInit): Promise<RestResponse>;
  /** Jira edits an issue with PUT, and answers 204 with an empty body. */
  put(url: string, body: unknown, init?: RestInit): Promise<RestResponse>;
  /** Drive updates metadata, moves and renames with PATCH. */
  patch(url: string, body: unknown, init?: RestInit): Promise<RestResponse>;
  delete(url: string, init?: RestInit): Promise<RestResponse>;
}

/** Everything a builtin tool handler is given to do its work. */
export interface BuiltinCtx {
  http: RestClient;
  /**
   * The portico user making the call. Optional so a read-only tool (and its test)
   * need not invent one; a provider that budgets or audits per user (Slack) must
   * refuse to write without it rather than lump every caller together.
   */
  userId?: string;
}

export interface BuiltinTool {
  /** MCP tool spec; `def.name` is UNPREFIXED (e.g. "search"). */
  def: Tool;
  handle(ctx: BuiltinCtx, args: Record<string, unknown>): Promise<CallToolResult>;
}

export interface BuiltinProvider {
  /** Connection/upstream id whose OAuth token this provider uses (e.g. "atlassian"). */
  id: string;
  /** Tool-name prefix (e.g. "jira" → "jira__search"). */
  toolPrefix: string;
  tools: BuiltinTool[];
}
