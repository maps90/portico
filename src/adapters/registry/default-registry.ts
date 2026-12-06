import { Registry, type UpstreamEntry } from "../../domain/upstream.js";

/**
 * The launch set of upstream MCP servers. Each entry ships sensible default
 * endpoints; MCP URL and OAuth client creds are read from env so ops set exact
 * values per environment. An upstream with missing creds still appears in the
 * registry but `Registry.isConfigured` returns false and linking is refused.
 *
 * Env keys per upstream id `X` (dashes → underscores, upper-cased):
 *   PORTICO_UPSTREAM_X_MCP_URL, PORTICO_UPSTREAM_X_CLIENT_ID, PORTICO_UPSTREAM_X_CLIENT_SECRET
 */

interface Seed {
  id: string;
  displayName: string;
  category: string;
  description: string;
  defaultMcpUrl: string;
  toolPrefix: string;
  kind: "proxied" | "builtin";
  authorizationUrl: string;
  tokenUrl: string;
  scopes: string[];
  authorizeParams?: Record<string, string>;
  scopeSeparator?: string;
  scopeParam?: string;
  tokenFrom?: "authed_user";
  clientAuth?: "basic";
  refreshUrl?: string;
  /** Read CLIENT_ID/SECRET from this other id's env keys (one OAuth client, many apps). */
  credsFrom?: string;
  auth?: "portico-jwt" | "static";
  authHeader?: string;
  requiresAllowlist?: boolean;
}

const GOOGLE_SCOPE = "https://www.googleapis.com/auth/";

const SEEDS: Seed[] = [
  {
    id: "atlassian",
    category: "productivity",
    description: "Jira issues, projects, comments and attachments.",
    displayName: "Atlassian (Jira)",
    // Not proxied from mcp.atlassian.com. That server authenticates our 3LO token
    // and lists all 40 of its tools, then refuses every tools/call with a canned
    // "We are having trouble completing this action. Please try again shortly."
    // Ruled out, in order, against a live connection: the grant (all nine scopes
    // present, read:me and offline_access included, missingScopes empty), a stale
    // token (re-consented), and the endpoint (already the streamable-HTTP /v1/mcp,
    // matching the transport). The same token then drove Jira Cloud REST fine --
    // a real JQL validation error came back -- while the identical tool succeeded
    // through a token minted by Atlassian's *own* OAuth flow, which grants the
    // granular Confluence dialect a classic 3LO app is never offered.
    //
    // So: Jira is served in-process by jiraProvider over REST (see
    // adapters/builtin/jira), and this entry advertises no proxied tools at all.
    // Confluence has no builtin provider yet, so it is currently unserved -- its
    // scopes stay requested below so adding one needs no re-consent.
    defaultMcpUrl: "",
    toolPrefix: "atlassian",
    kind: "builtin",
    authorizationUrl: "https://auth.atlassian.com/authorize",
    tokenUrl: "https://auth.atlassian.com/oauth/token",
    // Listing tools needs no permission; invoking them does. Get this list wrong
    // and Atlassian advertises all 40 tools, then fails every single call with
    // "We are having trouble completing this action. Please try again shortly." --
    // a message that names neither the scope nor the tool, and sends you looking
    // for a transport bug or a rate limit that isn't there.
    //
    // `read:me` is the one that was missing, and it is why *every* call failed,
    // not just the Jira ones: even `atlassianUserInfo` -- no arguments, no cloudId
    // -- is refused without it. Note it is NOT a Jira or Confluence scope. It lives
    // under a separate "User identity API" that must be added to the app on
    // developer.atlassian.com, which is exactly why it is easy to miss.
    //
    // The Confluence scopes here are Atlassian's *classic* set. Granular ones
    // (read:page:confluence, ...) are not offered on a classic app, and an app
    // cannot mix the two dialects -- so do not "upgrade" one of these in isolation.
    //
    // Atlassian documents the set its MCP server requires nowhere -- not the
    // support site, not the official repo -- so treat this as the best known set
    // and override with PORTICO_UPSTREAM_ATLASSIAN_SCOPES rather than redeploying.
    scopes: [
      "read:me",
      "read:jira-work",
      "read:jira-user",
      "write:jira-work",
      "read:confluence-content.all",
      "read:confluence-space.summary",
      "write:confluence-content",
      "search:confluence",
      "offline_access",
    ],
    authorizeParams: { audience: "api.atlassian.com", prompt: "consent" },
  },
  {
    id: "github",
    category: "dev",
    description: "Repositories, issues and pull requests through GitHub's MCP.",
    displayName: "GitHub",
    defaultMcpUrl: "https://api.githubcopilot.com/mcp/",
    toolPrefix: "github",
    kind: "proxied",
    authorizationUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    // `workflow` is separate from `repo` on purpose: GitHub refuses any write that
    // touches `.github/workflows/` without it, even when the same token can write
    // every other path in the repo. Requesting it up front costs one line on the
    // consent screen and saves a re-consent round the first time someone edits CI.
    scopes: ["repo", "read:org", "workflow"],
  },
  {
    // Google Drive (gdrive__*). Since the 5 Dec 2026 split, Calendar, Docs, Sheets and
    // Slides are their own connections below, sharing this OAuth client.
    //
    // The id is the env-key segment and the /connect/<id>/callback path segment,
    // so it must match the OAuth client's registered redirect URI in Google Cloud
    // exactly: PORTICO_UPSTREAM_GOOGLE_DRIVE_CLIENT_ID and
    // /connect/google-drive/callback.
    id: "google-drive",
    category: "google",
    description: "Search, read, upload, move and share Drive files; export Docs, Sheets and Slides.",
    displayName: "Google Drive",
    kind: "builtin",
    defaultMcpUrl: "",
    toolPrefix: "gdrive",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // One scope per Google app since the 5 Dec 2026 split: connecting Calendar no
    // longer grants Drive. `drive` (not drive.file) lets an agent work on files the
    // user already has; it is a *restricted* scope, fine on an Internal consent screen.
    scopes: [`${GOOGLE_SCOPE}drive`],
    authorizeParams: { access_type: "offline", prompt: "consent" },
  },
  // The other four Google apps: same OAuth client as google-drive (credsFrom), each
  // its own connection, consent and scope. Each needs /connect/<id>/callback added to
  // that client's redirect URIs in Google Cloud.
  ...([
    ["google-calendar", "Google Calendar", "gcal", "calendar", "Events, free/busy and calendars."],
    ["google-docs", "Google Docs", "gdocs", "documents", "Create, read and edit Google Docs."],
    ["google-sheets", "Google Sheets", "gsheets", "spreadsheets", "Read tabs and ranges; write, append and format sheets."],
    ["google-slides", "Google Slides", "gslides", "presentations", "Read decks; create and edit slides."],
  ] as const).map(([id, displayName, toolPrefix, scope, description]): Seed => ({
    id, displayName, toolPrefix, description,
    category: "google",
    kind: "builtin",
    defaultMcpUrl: "",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: [`${GOOGLE_SCOPE}${scope}`],
    authorizeParams: { access_type: "offline", prompt: "consent" },
    credsFrom: "google-drive",
  })),
  {
    // Figma REST API over OAuth (granular scopes; files:read is deprecated). The token
    // endpoint takes client credentials as HTTP Basic only, and refresh has its own
    // URL. Needs an OAuth app made by a Figma org admin, with redirect
    // /connect/figma/callback.
    id: "figma",
    displayName: "Figma",
    category: "design",
    description: "Read files, frames and comments; render nodes as images; comment.",
    kind: "builtin",
    defaultMcpUrl: "",
    toolPrefix: "figma",
    authorizationUrl: "https://www.figma.com/oauth",
    tokenUrl: "https://api.figma.com/v1/oauth/token",
    refreshUrl: "https://api.figma.com/v1/oauth/refresh",
    clientAuth: "basic",
    scopes: ["current_user:read", "file_content:read", "file_comments:read", "file_comments:write"],
    scopeSeparator: ",",
  },
  // Built-in apps: no Connect step, every signed-in member has them. URLs come from
  // env (PORTICO_UPSTREAM_<ID>_URL / _MCP_URL); unset = Not configured.
  {
    // Grafana HTTP API as the viewer: Grafana's auth.jwt verifies Portico's token
    // (header X-Portico-JWT, aud "grafana") and maps its email to the user's own
    // Grafana account, so dashboards, datasources and folders follow their role.
    id: "grafana",
    displayName: "Grafana",
    category: "observability",
    description: "Dashboards, Prometheus and Loki queries, alert rules and firing alerts — as you.",
    kind: "builtin",
    defaultMcpUrl: "",
    toolPrefix: "grafana",
    authorizationUrl: "",
    tokenUrl: "",
    scopes: [],
    auth: "portico-jwt",
    authHeader: "X-Portico-JWT",
  },
  {
    // Superset's own MCP server (superset mcp run) with MCP_AUTH_ENABLED: it verifies
    // Portico's token (aud "superset") and runs as the Superset user with that email.
    id: "superset",
    displayName: "Superset",
    category: "data",
    description: "Charts, dashboards, datasets and SQL in Superset — with your own Superset permissions.",
    kind: "proxied",
    defaultMcpUrl: "",
    toolPrefix: "superset",
    authorizationUrl: "",
    tokenUrl: "",
    scopes: [],
    auth: "portico-jwt",
  },
  {
    // mcp-clickhouse, read-only user mcp_readonly limited to the reporting marts. It has
    // no per-person users, so every member queries as that one shared account.
    id: "clickhouse",
    displayName: "ClickHouse",
    category: "data",
    description: "Read-only SQL on the reporting marts (shared account, mart tables only; allowlisted people only).",
    kind: "proxied",
    defaultMcpUrl: "",
    toolPrefix: "clickhouse",
    authorizationUrl: "",
    tokenUrl: "",
    scopes: [],
    auth: "static",
    // The marts include patient name, email, phone, DOB, ID number and MRN
    // (mart_all_appointments), and this account has no per-person control: only the
    // emails in PORTICO_UPSTREAM_CLICKHOUSE_ALLOWED_EMAILS may use it. Unset = nobody.
    requiresAllowlist: true,
  },
  {
    // A Slack *user* token (xoxp-), served in-process by slackProvider (slack__*).
    // User, not bot, on purpose: a reply posts under the name of whoever clicked
    // Connect, in their voice, with no app label. That is why the scopes go out as
    // `user_scope` (scopeParam) and the token is read from `authed_user` (tokenFrom):
    // the top-level `access_token` oauth.v2.access returns is the bot's. The Slack
    // app must list these under "User Token Scopes". A user token does not expire
    // unless token rotation is on for the app, in which case a refresh token arrives
    // too and the usual refresh path applies.
    //
    // Everything Portico writes to Slack now speaks as a real person, so the
    // guardrails in domain/slack-policy.ts matter more, not less. They live in code,
    // not in these scopes: chat:write cannot be narrowed to "threads only".
    id: "slack",
    category: "comms",
    description: "Reply in threads and react, as you, with guardrails.",
    displayName: "Slack",
    kind: "builtin",
    defaultMcpUrl: "",
    toolPrefix: "slack",
    authorizationUrl: "https://slack.com/oauth/v2/authorize",
    tokenUrl: "https://slack.com/api/oauth.v2.access",
    // The minimum for send-only. No *:history and no users:read: reading Slack
    // stays on the Slack MCP. The four *:read scopes are not for listing. The
    // reply/react guard reads conversations.info to refuse Slack Connect channels,
    // and fails closed without them.
    scopes: [
      "chat:write", "reactions:write",
      "channels:read", "groups:read", "im:read", "mpim:read",
    ],
    // Slack's authorize endpoint wants the scope list comma-separated.
    scopeSeparator: ",",
    scopeParam: "user_scope",
    tokenFrom: "authed_user",
  },
];

const envKey = (id: string, suffix: string): string =>
  `PORTICO_UPSTREAM_${id.replace(/-/g, "_").toUpperCase()}_${suffix}`;

/**
 * `PORTICO_UPSTREAM_X_SCOPES` — space- or comma-separated, overriding the seed.
 *
 * An upstream's required scopes are the provider's business and are not always
 * documented (Atlassian's MCP server enumerates its own nowhere), so finding the
 * right set can take a round or two. Without this, each attempt is a code change,
 * a build and a deploy. A blank value is an ops accident, not a request for zero
 * scopes — fall back to the seed rather than ask for nothing, which is exactly the
 * grant that makes every tool call fail.
 */
const scopesFrom = (raw: string | undefined, fallback: string[]): string[] => {
  const parsed = (raw ?? "").split(/[\s,]+/).filter(Boolean);
  return parsed.length > 0 ? parsed : fallback;
};

export function buildRegistry(env: Record<string, string | undefined>): Registry {
  const entries = new Map<string, UpstreamEntry>();
  for (const s of SEEDS) {
    entries.set(s.id, {
      id: s.id,
      displayName: s.displayName,
      auth: s.auth ?? "oauth",
      ...(s.auth && s.kind === "builtin" ? { apiUrl: env[envKey(s.id, "URL")] ?? "" } : {}),
      ...(s.auth === "static" ? { staticToken: env[envKey(s.id, "TOKEN")] ?? "" } : {}),
      ...(s.authHeader ? { authHeader: s.authHeader } : {}),
      ...(s.requiresAllowlist ? { requiresAllowlist: true } : {}),
      ...(() => {
        const list = (env[envKey(s.id, "ALLOWED_EMAILS")] ?? "")
          .split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
        return list.length || s.requiresAllowlist ? { allowedEmails: list } : {};
      })(),
      category: s.category,
      description: s.description,
      mcpUrl: env[envKey(s.id, "MCP_URL")] ?? s.defaultMcpUrl,
      toolPrefix: s.toolPrefix,
      kind: s.kind,
      oauth: {
        authorizationUrl: s.authorizationUrl,
        tokenUrl: s.tokenUrl,
        scopes: scopesFrom(env[envKey(s.id, "SCOPES")], s.scopes),
        clientId: env[envKey(s.credsFrom ?? s.id, "CLIENT_ID")] ?? "",
        clientSecret: env[envKey(s.credsFrom ?? s.id, "CLIENT_SECRET")] ?? "",
        ...(s.authorizeParams ? { authorizeParams: s.authorizeParams } : {}),
        ...(s.scopeSeparator ? { scopeSeparator: s.scopeSeparator } : {}),
        ...(s.scopeParam ? { scopeParam: s.scopeParam } : {}),
        ...(s.tokenFrom ? { tokenFrom: s.tokenFrom } : {}),
        ...(s.clientAuth ? { clientAuth: s.clientAuth } : {}),
        ...(s.refreshUrl ? { refreshUrl: s.refreshUrl } : {}),
      },
    });
  }
  return new Registry(entries, Boolean(env.PORTICO_INTERNAL_JWT_PRIVATE_KEY));
}
