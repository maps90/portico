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
}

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
    // One Google connection serving five builtin providers: gdrive__* (Drive,
    // plus Sheets/Slides reads), gdocs__*, gsheets__*, gslides__* and gcal__*. A provider
    // binds to a connection id, so this needs one OAuth client, one consent and
    // one stored token — not one of each per Google API.
    //
    // The id is the env-key segment and the /connect/<id>/callback path segment,
    // so it must match the OAuth client's registered redirect URI in Google Cloud
    // exactly: PORTICO_UPSTREAM_GOOGLE_DRIVE_CLIENT_ID and
    // /connect/google-drive/callback.
    id: "google-drive",
    category: "google",
    description: "Drive, Docs, Sheets, Slides and Calendar.",
    displayName: "Google Workspace (Drive, Docs, Sheets, Slides, Calendar)",
    kind: "builtin",
    defaultMcpUrl: "",
    toolPrefix: "gdrive",
    authorizationUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    // Full read/write on the four Google services the providers call. Sheets and
    // Slides are separate APIs no Drive scope reaches. `drive` (not drive.file) is
    // what lets an agent edit, move and share files the user already has rather
    // than only ones this app created; it is a *restricted* scope, which is fine
    // for an Internal OAuth consent screen and needs Google verification otherwise.
    //
    // Widening scopes does not upgrade existing grants: each user must click
    // Connect on Google Drive again to re-consent before the write tools work.
    scopes: [
      "https://www.googleapis.com/auth/documents",
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/spreadsheets",
      "https://www.googleapis.com/auth/presentations",
      // gcal__*: read and write events and calendars.
      "https://www.googleapis.com/auth/calendar",
    ],
    authorizeParams: { access_type: "offline", prompt: "consent" },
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
      category: s.category,
      description: s.description,
      mcpUrl: env[envKey(s.id, "MCP_URL")] ?? s.defaultMcpUrl,
      toolPrefix: s.toolPrefix,
      kind: s.kind,
      oauth: {
        authorizationUrl: s.authorizationUrl,
        tokenUrl: s.tokenUrl,
        scopes: scopesFrom(env[envKey(s.id, "SCOPES")], s.scopes),
        clientId: env[envKey(s.id, "CLIENT_ID")] ?? "",
        clientSecret: env[envKey(s.id, "CLIENT_SECRET")] ?? "",
        ...(s.authorizeParams ? { authorizeParams: s.authorizeParams } : {}),
        ...(s.scopeSeparator ? { scopeSeparator: s.scopeSeparator } : {}),
        ...(s.scopeParam ? { scopeParam: s.scopeParam } : {}),
        ...(s.tokenFrom ? { tokenFrom: s.tokenFrom } : {}),
      },
    });
  }
  return new Registry(entries);
}
