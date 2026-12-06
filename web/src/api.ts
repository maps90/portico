/** Typed client for portico's `/api/*` surface. Authenticated by the session cookie. */

export interface TokenSummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Me {
  id: string;
  email: string | null;
  tokenCount: number;
  tokens: TokenSummary[];
}

export type ConnectionState = "connected" | "expired" | "not_connected" | "unavailable" | "built_in" | "not_allowed";

export interface AppSummary {
  id: string;
  displayName: string;
  toolPrefix: string;
  description: string;
  category: string;
  kind: "proxied" | "builtin";
  auth: "oauth" | "portico-jwt" | "static";
  restricted: boolean;
  state: ConnectionState;
  connectUrl?: string;
  missingScopes?: string[];
  /** Null when tools can't be known until the app is connected. */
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

export interface Agent {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  clientName: string | null;
  clientVersion: string | null;
}

export interface ToolCall {
  id: string;
  via: string;
  viaLabel: string;
  tool: string;
  app: string;
  startedAt: string;
  durationMs: number;
  status: "ok" | "failed";
  errorCode: "tool_error" | "exception" | null;
}

export type ActivityRange = "24h" | "7d" | "30d";

export interface ActivityParams {
  range?: ActivityRange;
  status?: "all" | "errors";
  app?: string;
  via?: string;
}

export type ApprovalMode = "allow" | "ask";

export interface SpaceCard {
  slug: string;
  title: string;
  description: string;
  ownerEmail: string | null;
  mine: boolean;
  createdAt: string;
  updatedAt: string;
  isNew: boolean;
  favorites: number;
  favorited: boolean;
  lastOpenedAt: string | null;
}

export interface SpaceTool {
  name: string;
  app: string;
  access: "read" | "write";
  mode: ApprovalMode | null;
  previousMode: ApprovalMode | null;
}

export interface SpaceDetail extends SpaceCard {
  version: number;
  tools: SpaceTool[];
  needsApproval: boolean;
}

/** A refused Space call: `error` is the server's code (needs_confirmation, space_changed, …). */
export class SpaceCallError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

export interface Connection {
  id: string;
  displayName: string;
  toolPrefix: string;
  state: ConnectionState;
  connectUrl?: string;
}

/** Thrown when the session cookie is missing or expired. */
export class NotSignedIn extends Error {
  constructor() {
    super("not signed in");
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      // Cross-site pages cannot set custom headers, so this is what proves the
      // request came from the portal and not from a forged form.
      "x-portico-portal": "1",
      ...init?.headers,
    },
  });
  if (res.status === 401) throw new NotSignedIn();
  if (!res.ok) {
    const detail = await res.json().catch(() => ({}));
    throw new Error((detail as { error?: string }).error ?? `request failed: ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  me: () => request<Me>("/api/me"),

  connections: () =>
    request<{ connections: Connection[] }>("/api/connections").then((r) => r.connections),

  /**
   * Claims the token minted during login, if this page load followed one. The server
   * returns it once and clears it, so a refresh yields null — call it exactly once,
   * on mount, and hold the result.
   */
  pendingToken: () => request<{ token: string | null }>("/api/token/pending").then((r) => r.token),

  disconnect: (id: string) =>
    request<{ connections: Connection[] }>(`/api/connections/${encodeURIComponent(id)}/disconnect`, {
      method: "POST",
    }).then((r) => r.connections),

  apps: () => request<{ apps: AppSummary[] }>("/api/apps").then((r) => r.apps),

  app: (id: string) => request<AppDetail>(`/api/apps/${encodeURIComponent(id)}`),

  agents: () => request<{ endpoint: string; agents: Agent[] }>("/api/agents"),

  /** Mints a named token for one agent. The raw token is returned once, never again. */
  createAgent: (name: string) =>
    request<{ token: string; agent: Agent }>("/api/agents", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }),

  renameAgent: (id: string, name: string) =>
    request<{ agents: Agent[] }>(`/api/agents/${encodeURIComponent(id)}/rename`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    }).then((r) => r.agents),

  revokeAgent: (id: string) =>
    request<{ agents: Agent[] }>(`/api/agents/${encodeURIComponent(id)}/revoke`, { method: "POST" }).then(
      (r) => r.agents,
    ),

  activity: (params: ActivityParams = {}) => {
    const q = new URLSearchParams(
      Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string" && e[1] !== ""),
    );
    return request<{ calls: ToolCall[] }>(`/api/activity?${q}`).then((r) => r.calls);
  },

  spaces: (filter: "all" | "mine" | "shared" = "all", q = "") =>
    request<{ spaces: SpaceCard[] }>(`/api/spaces?${new URLSearchParams({ filter, ...(q ? { q } : {}) })}`).then(
      (r) => r.spaces,
    ),

  space: (slug: string) => request<SpaceDetail>(`/api/spaces/${encodeURIComponent(slug)}`),

  approveSpace: (slug: string, modes: Record<string, ApprovalMode>) =>
    request<SpaceDetail>(`/api/spaces/${encodeURIComponent(slug)}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modes }),
    }),

  favoriteSpace: (slug: string, on: boolean) =>
    request<{ ok: true }>(`/api/spaces/${encodeURIComponent(slug)}/favorite`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ on }),
    }),

  openSpace: (slug: string) =>
    request<{ ok: true }>(`/api/spaces/${encodeURIComponent(slug)}/open`, { method: "POST" }),

  deleteSpace: (slug: string) =>
    request<{ ok: true }>(`/api/spaces/${encodeURIComponent(slug)}/delete`, { method: "POST" }),

  /** Runs a Space's tool as the viewer. Throws SpaceCallError with the server's refusal code. */
  callSpaceTool: async (slug: string, body: { tool: string; args: unknown; version: number; confirmed: boolean }) => {
    const res = await fetch(`/api/spaces/${encodeURIComponent(slug)}/call`, {
      method: "POST",
      headers: { "x-portico-portal": "1", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 401) throw new NotSignedIn();
    const json = (await res.json().catch(() => ({}))) as { result?: unknown; error?: string; message?: string };
    if (!res.ok) throw new SpaceCallError(json.error ?? `http_${res.status}`, json.message ?? json.error ?? "call failed");
    return json.result;
  },

  /** Mints a new bearer token and revokes the old ones. Returned once, never again. */
  rotateToken: () => request<{ token: string }>("/api/token/rotate", { method: "POST" }),
};
