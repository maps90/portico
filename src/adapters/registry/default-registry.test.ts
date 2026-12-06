import { describe, it, expect } from "vitest";
import { buildRegistry } from "./default-registry.js";

describe("atlassian scopes", () => {
  const atlassian = (env: Record<string, string | undefined> = {}) =>
    buildRegistry(env).get("atlassian")!;

  it("asks for read:me, or every tool call fails", () => {
    // The bug this test exists for. Without read:me, Atlassian happily *lists* all
    // 40 tools -- listing needs no permission -- and then refuses to *execute* any
    // of them, including `atlassianUserInfo`, which takes no arguments and maps
    // straight to /me. The refusal arrives as Atlassian's generic
    // "We are having trouble completing this action. Please try again shortly.",
    // which names nothing and sent us hunting through jean and the gateway first.
    expect(atlassian().oauth.scopes).toContain("read:me");
  });

  it("asks for offline_access, so a token can be refreshed", () => {
    expect(atlassian().oauth.scopes).toContain("offline_access");
  });

  it("stays on one Confluence scope dialect -- classic, all of it", () => {
    // Classic, because that is what a classic app is offered: granular scopes
    // (read:page:confluence, ...) do not appear on developer.atlassian.com for
    // this app at all. An app cannot mix the two dialects, so a lone granular
    // entry here would be a scope nobody can grant.
    const { scopes } = atlassian().oauth;
    expect(scopes).toContain("read:confluence-content.all");
    expect(scopes).toContain("write:confluence-content");
    expect(scopes.filter((s) => s.endsWith(":confluence") && s.includes(":page"))).toEqual([]);
  });

  it("can read and write Jira work", () => {
    const { scopes } = atlassian().oauth;
    expect(scopes).toContain("read:jira-work");
    expect(scopes).toContain("write:jira-work");
  });

  it("lets ops override the scope list without a redeploy", () => {
    // Atlassian does not document the scope set its MCP server requires -- neither
    // the support site nor the official repo enumerates it -- so getting it exactly
    // right may take a round or two. Every attempt otherwise costs a code change,
    // a build, and a deploy. Same env-per-upstream convention as MCP_URL and the
    // client credentials.
    const entry = atlassian({
      PORTICO_UPSTREAM_ATLASSIAN_SCOPES: "read:me offline_access read:jira-work",
    });

    expect(entry.oauth.scopes).toEqual(["read:me", "offline_access", "read:jira-work"]);
  });

  it("ignores a blank override rather than asking for no scopes at all", () => {
    // An env var set to "" is an ops accident, not a request for zero scopes --
    // and zero scopes is the failure we are here to fix.
    expect(atlassian({ PORTICO_UPSTREAM_ATLASSIAN_SCOPES: "   " }).oauth.scopes).toContain(
      "read:me",
    );
  });
});

describe("atlassian transport", () => {
  const atlassian = (env: Record<string, string | undefined> = {}) =>
    buildRegistry(env).get("atlassian")!;

  it("is served by builtin REST tools, not the remote MCP server", () => {
    // mcp.atlassian.com authenticates a 3LO token from our own app -- tools/list
    // returns all 40 tools -- and then refuses every tools/call with a canned
    // "We are having trouble completing this action.", naming nothing. Verified
    // against a token holding the full requested grant (read:me and offline_access
    // included) and the streamable-HTTP endpoint: the same token drives Jira Cloud
    // REST fine, so the grant was never the problem. Its own OAuth flow issues a
    // differently-shaped token that this classic 3LO app cannot mint.
    //
    // So Jira is served by jiraProvider over REST, and nothing here is proxied.
    expect(atlassian().kind).toBe("builtin");
    expect(atlassian().mcpUrl).toBe("");
  });

  it("stays builtin even while an MCP URL is still configured", () => {
    // PORTICO_UPSTREAM_ATLASSIAN_MCP_URL is still set in deployed environments.
    // `kind` is the authority on how an upstream is served, not the presence of a
    // URL -- otherwise removing this would need a Vault edit timed to the rollout.
    expect(atlassian({ PORTICO_UPSTREAM_ATLASSIAN_MCP_URL: "https://mcp.atlassian.com/v1/mcp" }).kind).toBe(
      "builtin",
    );
  });
});

describe("slack", () => {
  const slack = (env: Record<string, string | undefined> = {}) => buildRegistry(env).get("slack")!;

  it("is a builtin user-token connection on Slack's v2 OAuth endpoints", () => {
    const s = slack();
    expect(s.kind).toBe("builtin");
    expect(s.toolPrefix).toBe("slack");
    expect(s.oauth.authorizationUrl).toBe("https://slack.com/oauth/v2/authorize");
    expect(s.oauth.tokenUrl).toBe("https://slack.com/api/oauth.v2.access");
    // Slack wants `scope=a,b`; a space-joined list is read as one unknown scope.
    expect(s.oauth.scopeSeparator).toBe(",");
    // User token, so replies post as the person who connected, not as the app:
    // scopes go out as `user_scope` and the token comes from `authed_user`.
    expect(s.oauth.scopeParam).toBe("user_scope");
    expect(s.oauth.tokenFrom).toBe("authed_user");
  });

  it("asks for the send-only minimum: no history, no user lookups", () => {
    // Reading Slack stays on the Slack MCP. The *:read scopes are for the
    // conversations.info Slack Connect check, which fails closed without them.
    expect([...slack().oauth.scopes].sort()).toEqual(
      ["channels:read", "chat:write", "groups:read", "im:read", "mpim:read", "reactions:write"],
    );
  });

  it("reads its client from PORTICO_UPSTREAM_SLACK_*", () => {
    const reg = buildRegistry({ PORTICO_UPSTREAM_SLACK_CLIENT_ID: "id", PORTICO_UPSTREAM_SLACK_CLIENT_SECRET: "sec" });
    expect(reg.isConfigured("slack")).toBe(true);
    expect(buildRegistry({}).isConfigured("slack")).toBe(false);
  });

  it("leaves other upstreams on the default space separator", () => {
    expect(buildRegistry({}).get("google-drive")!.oauth.scopeSeparator).toBeUndefined();
  });
});

describe("Google split", () => {
  const env = {
    PORTICO_UPSTREAM_GOOGLE_DRIVE_CLIENT_ID: "gid",
    PORTICO_UPSTREAM_GOOGLE_DRIVE_CLIENT_SECRET: "gsec",
  };
  const G = "https://www.googleapis.com/auth/";

  it("the five Google apps share the google-drive client and each asks for one scope", () => {
    const reg = buildRegistry(env);
    const want: Record<string, [string, string]> = {
      "google-drive": ["gdrive", "drive"],
      "google-calendar": ["gcal", "calendar"],
      "google-docs": ["gdocs", "documents"],
      "google-sheets": ["gsheets", "spreadsheets"],
      "google-slides": ["gslides", "presentations"],
    };
    for (const [id, [prefix, scope]] of Object.entries(want)) {
      const e = reg.get(id)!;
      expect(e.toolPrefix, id).toBe(prefix);
      expect(e.category, id).toBe("google");
      expect(e.oauth.scopes, id).toEqual([G + scope]);
      expect(e.oauth.clientId, id).toBe("gid");
      expect(e.oauth.clientSecret, id).toBe("gsec");
      expect(e.oauth.authorizeParams?.include_granted_scopes, id).toBeUndefined();
      expect(reg.isConfigured(id), id).toBe(true);
    }
  });
});

describe("figma", () => {
  it("uses Basic client auth, its refresh URL and comma-joined granular scopes", () => {
    const e = buildRegistry({ PORTICO_UPSTREAM_FIGMA_CLIENT_ID: "f", PORTICO_UPSTREAM_FIGMA_CLIENT_SECRET: "s" }).get("figma")!;
    expect(e.oauth.authorizationUrl).toBe("https://www.figma.com/oauth");
    expect(e.oauth.tokenUrl).toBe("https://api.figma.com/v1/oauth/token");
    expect(e.oauth.refreshUrl).toBe("https://api.figma.com/v1/oauth/refresh");
    expect(e.oauth.clientAuth).toBe("basic");
    expect(e.oauth.scopeSeparator).toBe(",");
    expect(e.oauth.scopes).toEqual(["current_user:read", "file_content:read", "file_comments:read", "file_comments:write"]);
    expect(e.category).toBe("design");
  });

  it("is not configured without its env", () => {
    expect(buildRegistry({}).isConfigured("figma")).toBe(false);
  });
});

describe("built-in apps (no Connect step)", () => {
  const KEY = { PORTICO_INTERNAL_JWT_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----x" };
  const URLS = {
    PORTICO_UPSTREAM_GRAFANA_URL: "http://grafana-service.observability.svc.cluster.local:3000",
    PORTICO_UPSTREAM_SUPERSET_MCP_URL: "http://superset-mcp.superset.svc.cluster.local:5008/mcp",
    PORTICO_UPSTREAM_CLICKHOUSE_MCP_URL: "http://mcp-clickhouse.clickhouse.svc.cluster.local:8000/mcp",
    PORTICO_UPSTREAM_CLICKHOUSE_TOKEN: "t".repeat(40),
  };

  it("declares grafana (builtin, jwt), superset (proxied, jwt) and clickhouse (proxied, static)", () => {
    const reg = buildRegistry({ ...KEY, ...URLS });
    expect(reg.get("grafana")).toMatchObject({
      kind: "builtin", auth: "portico-jwt", toolPrefix: "grafana", category: "observability",
      apiUrl: URLS.PORTICO_UPSTREAM_GRAFANA_URL, authHeader: "X-Portico-JWT",
    });
    expect(reg.get("superset")).toMatchObject({ kind: "proxied", auth: "portico-jwt", toolPrefix: "superset", category: "data", mcpUrl: URLS.PORTICO_UPSTREAM_SUPERSET_MCP_URL });
    expect(reg.get("clickhouse")).toMatchObject({ kind: "proxied", auth: "static", toolPrefix: "clickhouse", category: "data", staticToken: "t".repeat(40) });
    for (const id of ["grafana", "superset", "clickhouse"]) expect(reg.isConfigured(id), id).toBe(true);
  });

  it("is not configured without its URL, the signing key (jwt) or the token (static)", () => {
    const noKey = buildRegistry(URLS);
    expect(noKey.isConfigured("grafana")).toBe(false);
    expect(noKey.isConfigured("superset")).toBe(false);
    expect(noKey.isConfigured("clickhouse")).toBe(true);
    const noUrls = buildRegistry(KEY);
    for (const id of ["grafana", "superset", "clickhouse"]) expect(noUrls.isConfigured(id), id).toBe(false);
    const { PORTICO_UPSTREAM_CLICKHOUSE_TOKEN: _t, ...noToken } = URLS;
    expect(buildRegistry({ ...KEY, ...noToken }).isConfigured("clickhouse")).toBe(false);
  });

  it("oauth apps keep auth: oauth", () => {
    expect(buildRegistry({}).get("atlassian")!.auth).toBe("oauth");
  });

  describe("allowlist", () => {
    it("clickhouse requires an allowlist (fail closed) and parses it lowercased", () => {
      const reg = buildRegistry({ PORTICO_UPSTREAM_CLICKHOUSE_ALLOWED_EMAILS: " Dimas@Okadoc.com, a@okadoc.com ,," });
      expect(reg.get("clickhouse")!.allowedEmails).toEqual(["dimas@okadoc.com", "a@okadoc.com"]);
      expect(reg.allows("clickhouse", "DIMAS@okadoc.com")).toBe(true);
      expect(reg.allows("clickhouse", "b@okadoc.com")).toBe(false);
      expect(reg.allows("clickhouse", null)).toBe(false);
      expect(buildRegistry({}).allows("clickhouse", "dimas@okadoc.com")).toBe(false);
    });
    it("apps without an allowlist allow everyone", () => {
      expect(buildRegistry({}).allows("grafana", "x@okadoc.com")).toBe(true);
    });
    it("any app can be given an allowlist by env", () => {
      expect(buildRegistry({ PORTICO_UPSTREAM_GRAFANA_ALLOWED_EMAILS: "x@okadoc.com" }).allows("grafana", "y@okadoc.com")).toBe(false);
    });
  });
});
