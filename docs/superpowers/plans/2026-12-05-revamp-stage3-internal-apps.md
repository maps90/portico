# Revamp Stage 3: Grafana, Superset, ClickHouse — Implementation Plan

> Executed inline (superpowers:executing-plans).

**Goal:** Every signed-in member can use Grafana and Superset **as themselves** and ClickHouse through a shared read-only account, with no Connect step.

**Architecture:** A new upstream auth mode. `portico-jwt` entries get a 5-minute RS256 JWT minted per call for the viewer's email (audience = service id, issuer = Portico base URL), verified by the service against `GET /.well-known/jwks.json`. `static` entries use a token from env. `AccessTokenProvider.getFresh` returns a synthetic connection for these, so the builtin and proxy paths need no other change. They show as **Built-in** on Apps. Grafana is a builtin provider over its HTTP API (`X-Portico-JWT` header). Superset and ClickHouse are proxied MCP servers.

**Spec:** design §6 Grafana / Superset / ClickHouse. **Facts:** Portico `devops/portico:8080`; Grafana 13.3.2 `grafana-service.observability:3000`, Google logins; Superset 7.0.0rc3 MCP at `superset-mcp.superset:5008/mcp`, username = lowercased email, built-in `MCP_AUTH_ENABLED`/`MCP_JWKS_URI`/`MCP_JWT_ISSUER`/`MCP_JWT_AUDIENCE` and resolver reading `username`/`email` claims, refuses `MCP_DEV_USERNAME` with auth on; ClickHouse MCP `mcp-clickhouse.clickhouse.svc.cluster.local:8000/mcp`, Bearer token, ClickHouse 24.8 (no wildcard grants before 24.10).

## Global Constraints
- JWT: RS256, `kid` = JWK thumbprint, claims `iss` = `PORTICO_BASE_URL`, `aud` = service id (`grafana` / `superset`), `sub` = `email` = `username` = lowercased email, `iat`, `exp` = iat + 300. Key from env `PORTICO_INTERNAL_JWT_PRIVATE_KEY` (PKCS#8 PEM; literal `\n` accepted). No key → JWT apps are *Not configured* and JWKS is `{"keys":[]}`.
- Env: `PORTICO_UPSTREAM_GRAFANA_URL`, `PORTICO_UPSTREAM_SUPERSET_MCP_URL`, `PORTICO_UPSTREAM_CLICKHOUSE_MCP_URL`, `PORTICO_UPSTREAM_CLICKHOUSE_TOKEN`. No defaults: unset = Not configured.
- Users without an email get no credential (the tool says why).
- All Grafana tools are reads. No write tools on these three apps from Portico's side (Superset's own MCP tools are whatever its RBAC lets that user do).
- New connection state `built_in`; it is never disconnectable and has no connect URL.

## Review Focus
1. A user who has no Grafana account (never logged in with Google) gets a clear error, not a silent empty result. Grafana `auto_sign_up=false` returns 401: the tool surfaces it.
2. The JWKS endpoint must never expose private key material. Test: JWKS keys have no `d`, `p`, `q`.
3. A JWT for `grafana` must not be accepted as `superset` (audience bound). Test: sign for grafana, verify with audience superset fails.
4. ClickHouse/Superset tools list without any vault row (built-in). Test in proxy service.
5. Disconnect on a built-in app must not error or remove anything. Test in connections service.

---
### Task 1: Internal JWT signer + JWKS route
- Create `src/adapters/crypto/internal-jwt.ts`: `class InternalJwtSigner { static fromPem(pem: string, issuer: string): Promise<InternalJwtSigner>; sign(email: string, audience: string): Promise<string>; jwks(): { keys: JWK[] } }`. Settings `internalJwtPrivateKey?: string`. Route `GET /.well-known/jwks.json` (public, `cache-control: public, max-age=300`).
- [ ] Tests: claims/exp/kid; verify with jose `createLocalJWKSet`; wrong audience rejected; JWKS has no private members; route returns `{keys:[]}` without key. FAIL → implement → PASS → commit.

### Task 2: Registry auth modes + built-in state
- `UpstreamEntry.auth: "oauth" | "portico-jwt" | "static"` (default oauth), `apiUrl?`, `staticToken?`, `authHeader?`. Seeds: `grafana` (builtin, portico-jwt, apiUrl env, authHeader `X-Portico-JWT`, category observability), `superset` (proxied, portico-jwt, category data), `clickhouse` (proxied, static, category data). `isConfigured` per mode. `ConnectionState` gains `built_in`; `ConnectionsService.list` maps non-oauth to `built_in`/`unavailable`; `disconnect` is a no-op `false` for them; `portico__connect` says no connect is needed.
- [ ] Tests: registry configured matrix; connections list state; disconnect built-in returns false and vault untouched. FAIL → implement → PASS → commit.

### Task 3: Credentials for built-in apps
- `AccessTokenProvider` deps gain `users: UserStore`, `signer: InternalJwtSigner | null`. For `portico-jwt`: synthetic active connection with a fresh JWT (expiresAt = exp). For `static`: synthetic with the token. `ProxyService.listTools` also walks configured non-oauth proxied entries. `BuiltinToolsService` `makeHttp(token, provider)`; server sends `authHeader` raw when set (`headerRestClient(name, value)` in `rest-client.ts`).
- [ ] Tests: access returns JWT whose email is the user's; null without email; static token; proxy lists clickhouse tools with no vault row. FAIL → implement → PASS → commit.

### Task 4: Grafana provider
- `src/adapters/builtin/grafana/index.ts`: `createGrafanaProvider(baseUrl)` tools `search_dashboards {query?, tag?, limit?=50}`, `get_dashboard {uid}` (summary: title, url, panels with title/type/datasource/targets expr|query), `list_datasources`, `query_prometheus {datasource_uid, expr, range?="1h", step?, instant?=false}`, `query_loki {datasource_uid, expr, range?="1h", limit?=100}`, `list_alert_rules`, `list_firing_alerts`; `compactFrames(body)` → `[{refId, labels, points:[[t,v]] (≤500)}]` / Loki lines.
- [ ] Tests: URLs and bodies; compactFrames; 401 → message naming "sign in to Grafana once with Google". FAIL → implement → PASS → commit.

### Task 5: UI, docs, flux-infra PRs, Portico PR
- StatePill `built_in` = "Built-in"; Apps "Connected" tab and Home counts include built-in; AppDetail shows "Available to every Okadoc member — runs as you" (jwt) / "Shared read-only account" (static).
- README env table + "Built-in apps" section. flux-infra PRs: Grafana `auth.jwt`; Superset `MCP_AUTH_ENABLED` + JWKS + bot token kept via wrapper factory; ClickHouse `mcp_readonly` explicit `GRANT SELECT` on current marts; Portico env (URLs) + Vault key note.
