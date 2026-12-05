# Revamp Stage 1: Portal Shell, Apps, Agents, Activity — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the one-page portal into a sidebar app (Home, Apps, Agents, Activity) with named per-agent tokens, an apps catalogue with tool lists, and a per-user tool-call log.

**Architecture:** Server side adds two things to the existing ports/adapters layout: token metadata (client name/version, revoke by id) and a `ToolCallLog` port written from the single MCP `tools/call` handler. New session-authenticated `/api/*` routes feed a React Router SPA in `web/`; Express serves `index.html` for every portal route. Existing `/mcp`, `/connect`, `/visual` behaviour and existing tokens are unchanged.

**Tech Stack:** Node 22, TypeScript, Express 5, `@modelcontextprotocol/sdk`, Postgres (`pg`), vitest; React 18, Tailwind 3, `react-router-dom@6`, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-05-portico-revamp-design.md` (sections 1, 2, 3, 5; rollout stage 1).

## Global Constraints

- Every state-changing `/api/*` route calls `requirePortal` (header `x-portico-portal: 1` + trusted Origin) and `requireUser`.
- `/api/*` is session-cookie only; bearer tokens never authenticate `/api/*`.
- Raw tokens are returned exactly once, at mint; only hashes are stored.
- Activity stores **no arguments and no results**. Columns: user, via, tool, app, started_at, duration_ms, status, error_code.
- Activity retention: 30 days, pruned at boot and every 24 h (timer `unref()`'d).
- A user only ever sees their own tokens and their own activity.
- Schema changes are idempotent DDL in `ensureSchema` (`ADD COLUMN IF NOT EXISTS`, `CREATE TABLE IF NOT EXISTS`).
- Existing tokens named `login` / `portal` keep working and appear on the Agents page under those names.
- Read/write rule: a tool is `write` if its unprefixed name starts with or contains as a `_`-separated word one of `create, update, append, insert, replace, delete, add, edit, send, reply, react, merge, push, fork, publish, revoke, disconnect, connect, transition, write, upload`; otherwise `read`.
- Portal look: keep the existing Tailwind tokens, `btn` classes, dark/light toggle, Inter font.
- Settings page and Spaces are out of scope for this stage (Spaces: stage 4).

## Review Focus

1. **A token used by two clients** (e.g. same token in Claude Code and Jean) — `client_name` is last-writer-wins; the page must not error. Test in Task 1.
2. **Revoking a token by an id belonging to another user** must return 404 and revoke nothing. Test in Task 4.
3. **A tool call that throws** (upstream down) must still be logged as `failed` with `error_code: "exception"`, and the MCP response must be unchanged. Test in Task 3.
4. **Deep link reload** (`/agents`, `/apps/atlassian`) on the built server must return the SPA, not 404; `/api/unknown` and `/visual/x` must not be swallowed by the SPA fallback. Test in Task 5.
5. **Activity with zero rows / unknown filters** (`range=999d`, `status=foo`) returns 200 with defaults (`7d`, `all`), never 500. Test in Task 4.

---

### Task 1: Token metadata — client info and revoke by id

**Files:**
- Modify: `src/ports/identity.ts`, `src/adapters/memory/token-store.ts`, `src/adapters/db/postgres-token-store.ts`, `src/adapters/db/schema.ts`
- Test: `src/adapters/memory/token-store.test.ts`

**Interfaces:**
- Produces:
  - `TokenSummary` gains `clientName: string | null; clientVersion: string | null`.
  - `TokenStore.resolveToken(raw: string): Promise<{ user: User; tokenId: string } | null>` (updates `last_used_at` like `resolve`; `resolve` stays and delegates).
  - `TokenStore.recordClient(tokenId: string, name: string, version: string | null): Promise<void>` (truncate name to 100, version to 40 chars).
  - `TokenStore.revokeById(userId: string, tokenId: string): Promise<boolean>` (false when not found, not owned, or already revoked).
  - Schema: `ALTER TABLE tokens ADD COLUMN IF NOT EXISTS client_name TEXT, ADD COLUMN IF NOT EXISTS client_version TEXT;`

- [ ] **Step 1: Write failing tests** in `token-store.test.ts`:
  - `resolveToken returns user and token id`: mint → `resolveToken(raw)` → `tokenId` equals `listActive(user)[0].id`, `user.id` matches.
  - `recordClient shows on listActive, last writer wins`: `recordClient(id,"claude-code","2.1.0")` then `recordClient(id,"jean",null)` → summary `{clientName:"jean", clientVersion:null}`.
  - `revokeById refuses another user's token`: mint for A; `revokeById(B.id, tokenIdOfA)` → `false`; A's token still resolves.
  - `revokeById revokes own token`: → `true`; `resolveToken(raw)` → `null`; second call → `false`.
- [ ] **Step 2: Run** `npx vitest run src/adapters/memory/token-store.test.ts` — Expected: FAIL (methods missing).
- [ ] **Step 3: Implement** the three methods and the two fields in the port, the in-memory store, and the Postgres store (`UPDATE ... RETURNING id, user_id`; `revokeById` = `UPDATE tokens SET revoked_at=now() WHERE id=$2 AND user_id=$1 AND revoked_at IS NULL`, return `rowCount === 1`). Add the `ALTER TABLE` to `ensureSchema`.
- [ ] **Step 4: Run** `npx vitest run src/adapters/memory/token-store.test.ts && npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(tokens): client info and revoke by id`.

### Task 2: Tool-call log and read/write classification

**Files:**
- Create: `src/ports/activity.ts`, `src/adapters/memory/tool-call-log.ts`, `src/adapters/db/postgres-tool-call-log.ts`
- Modify: `src/domain/tool-names.ts`, `src/adapters/db/schema.ts`, `src/adapters/stores.ts`
- Test: `src/adapters/memory/tool-call-log.test.ts`, `src/domain/tool-names.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // src/ports/activity.ts
  export type CallStatus = "ok" | "failed";
  export type CallErrorCode = "tool_error" | "exception";
  export interface ToolCallEntry {
    id: string; userId: string;
    via: string;            // "agent:<tokenId>" (stage 4 adds "space:<slug>")
    tool: string;           // full namespaced name, e.g. "jira__search"
    app: string;            // prefix before "__", or "portico"
    startedAt: Date; durationMs: number;
    status: CallStatus; errorCode: CallErrorCode | null;
  }
  export interface ActivityQuery { since: Date; status: "all" | "errors"; app?: string; via?: string; limit: number }
  export interface ToolCallLog {
    record(e: Omit<ToolCallEntry, "id">): Promise<void>;
    list(userId: string, q: ActivityQuery): Promise<ToolCallEntry[]>; // newest first
    prune(before: Date): Promise<number>;
  }
  ```
  - `Stores.toolCalls: ToolCallLog`.
  - `classifyTool(fullName: string): "read" | "write"` in `tool-names.ts`, using the verb list in Global Constraints against the unprefixed name split on `_`.
  - Schema: table `tool_calls (id UUID PK default gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, via TEXT NOT NULL, tool TEXT NOT NULL, app TEXT NOT NULL, started_at TIMESTAMPTZ NOT NULL, duration_ms INT NOT NULL, status TEXT NOT NULL, error_code TEXT)` + index `(user_id, started_at DESC)`.

- [ ] **Step 1: Write failing tests:**
  - `classifyTool`: `jira__search`→read, `jira__create_issue`→write, `slack__reply`→write, `gdrive__export_file`→read, `github__list_pull_requests`→read, `github__merge_pull_request`→write, `portico__publish_html`→write.
  - Log: `list filters by user, since, errors, app and is newest first` (record 4 entries over 2 users/2 apps/1 failed; assert exact ids order); `list respects limit`; `prune removes entries older than cutoff and returns count`.
- [ ] **Step 2: Run** `npx vitest run src/domain/tool-names.test.ts src/adapters/memory/tool-call-log.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** `classifyTool`, the in-memory log, the Postgres log (parameterised SQL, `LIMIT $n`), the table DDL, and wire both into `buildStores`.
- [ ] **Step 4: Run** the same tests and `npm run typecheck` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(activity): tool-call log port and adapters`.

### Task 3: MCP route records client info and logs every call

**Files:**
- Modify: `src/interface/http/mcp-routes.ts`, `src/interface/mcp/portico-server.ts`, `src/interface/http/server.ts`
- Test: `src/interface/http/mcp-routes.test.ts`

**Interfaces:**
- Consumes: `TokenStore.resolveToken`, `TokenStore.recordClient` (Task 1); `ToolCallLog.record` (Task 2).
- Produces: `buildPorticoServer(user: User, deps: PorticoServerDeps, ctx: { via: string; log: ToolCallLog; now?: () => number }): Promise<Server>`. Stage 4 reuses `ctx.via = "space:<slug>"`.
  - Also exported: `runLoggedTool(user, name, args, deps, ctx): Promise<CallToolResult>` — the dispatch + logging used by the `CallTool` handler (stage 4's Space call endpoint calls it directly).

- [ ] **Step 1: Write failing tests** (in the existing integration suite, using the MCP SDK `Client` with `clientInfo {name:"test-client", version:"9.9"}`):
  - `initialize records client name and version on the token` → `/api/me` (or `tokens.listActive`) shows `clientName:"test-client"`, `clientVersion:"9.9"`.
  - `a successful call is logged as ok with via agent:<tokenId>` → `stores.toolCalls.list` has one entry, `tool:"github__create_issue"`, `app:"github"`, `status:"ok"`, `errorCode:null`, `durationMs >= 0`.
  - `a call whose upstream throws is logged as failed/exception and the client still gets the same error response as before` (FakeGateway variant that throws).
  - `an isError result is logged as failed/tool_error`.
- [ ] **Step 2: Run** `npx vitest run src/interface/http/mcp-routes.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement.** In `/mcp`, authenticate with `resolveToken`; when `req.body?.method === "initialize"` and `params.clientInfo.name` is a string, `await recordClient(...)` before handing to the transport (failures logged, never fatal). `runLoggedTool` wraps the existing local → builtin → proxy dispatch with `Date.now()` timing; on throw, record `failed/exception` then rethrow; logging failures are caught and `console.warn`ed, never change the response. Add `toolCalls` to the deps passed from `server.ts`.
- [ ] **Step 4: Run** `npx vitest run src/interface/http/mcp-routes.test.ts && npm test` — Expected: PASS (whole suite).
- [ ] **Step 5: Commit** `feat(mcp): record client info and log tool calls`.

### Task 4: Portal API — agents, activity, apps

**Files:**
- Create: `src/application/apps-service.ts`
- Modify: `src/interface/http/api-routes.ts`, `src/adapters/registry/default-registry.ts`, `src/domain/upstream.ts`, `src/interface/http/server.ts`
- Test: `src/interface/http/api-routes.test.ts`, `src/application/apps-service.test.ts`

**Interfaces:**
- Consumes: Task 1 store methods, Task 2 `ToolCallLog.list` and `classifyTool`, `ConnectionsService.list`, `BuiltinToolsService`, `ProxyService.listTools`.
- Produces (JSON shapes the web app types against):
  - `UpstreamEntry` gains `category: string; description: string` (seed values: atlassian `productivity` "Jira issues, projects, comments and attachments."; github `dev` "Repositories, issues and pull requests through GitHub's MCP."; google-drive `google` "Drive, Docs, Sheets, Slides and Calendar."; slack `comms` "Reply in threads and react, as you, with guardrails.").
  - `BuiltinToolsService.toolsFor(upstreamId: string): Tool[]` — static namespaced defs of every provider bound to that id (no connection check).
  - `AppsService.list(user): Promise<AppSummary[]>`, `AppsService.get(user, id): Promise<AppDetail | null>`:
    ```ts
    interface AppSummary { id; displayName; description; category; kind: "proxied"|"builtin";
      state: ConnectionState; connectUrl?: string; missingScopes?: string[]; toolCount: number | null }
    interface AppDetail extends AppSummary { grantedScopes?: string[];
      tools: { name: string; description: string; access: "read"|"write" }[] }
    ```
    `toolCount`/`tools` for proxied apps come from the user's live `proxy.listTools` filtered by prefix; `null`/`[]` when not connected.
  - Routes (all `requireUser`; POSTs also `requirePortal`):
    - `GET /api/apps` → `{ apps: AppSummary[] }`; `GET /api/apps/:id` → `AppDetail` or 404 `{error:"unknown_app"}`.
    - `GET /api/agents` → `{ endpoint: "<baseUrl>/mcp", agents: TokenSummary[] }` (ISO dates).
    - `POST /api/agents` body `{ name }` (1–60 chars, trimmed; else 400 `{error:"invalid_name"}`) → `{ token, agent: TokenSummary }`.
    - `POST /api/agents/:id/revoke` → 200 `{ agents }` or 404 `{error:"unknown_agent"}`.
    - `POST /api/token/rotate` unchanged (UI label "Revoke all and make a new token").
    - `GET /api/activity?range=24h|7d|30d&status=all|errors&app=&via=` → `{ calls: (ToolCallEntry & { viaLabel: string })[] }`, `limit 500`; invalid values fall back to `7d`/`all`; `viaLabel` = the token's name (or `"revoked agent"` if the token is gone).

- [ ] **Step 1: Write failing tests:**
  - `apps-service.test.ts`: `lists every registry entry with category and toolCount for builtin apps even when not connected` (atlassian `toolCount` equals jira provider tool count); `get returns tools with read/write access` (`jira__create_issue` → write, `jira__search` → read); `get unknown id → null`.
  - `api-routes.test.ts`: `POST /api/agents mints a named token shown once` (name "Claude Code laptop"; token resolves; `GET /api/agents` lists it without the raw token); `POST /api/agents without portal header → 403`; `POST /api/agents with empty name → 400 invalid_name`; `revoke another user's agent → 404, token still resolves`; `GET /api/activity returns only own calls, newest first`; `GET /api/activity?range=999d&status=foo → 200 with 7d/all`.
- [ ] **Step 2: Run** `npx vitest run src/application/apps-service.test.ts src/interface/http/api-routes.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the seed fields, `toolsFor`, `AppsService`, and the routes; construct `AppsService` in `server.ts` and pass it plus `toolCalls` into `registerApiRoutes`.
- [ ] **Step 4: Run** the same tests and `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(api): agents, apps and activity endpoints`.

### Task 5: SPA fallback and activity pruning on the server

**Files:**
- Modify: `src/interface/http/server.ts`, `src/main.ts`
- Test: `src/interface/http/server-portal.test.ts` (create)

**Interfaces:**
- Produces: `PORTAL_ROUTES = ["/", "/apps", "/apps/:id", "/agents", "/activity"]` served with `index.html`; `startActivityPruner(log: ToolCallLog, days = 30): () => void` (runs once immediately, then every 24 h, `unref()`, returns a stop fn).

- [ ] **Step 1: Write failing tests** (build `web/dist` is not available in tests: create a temp dir with an `index.html` and point the portal at it via an injectable `webDist` option on `buildApp`, default `WEB_DIST`):
  - `GET /agents and /apps/atlassian return index.html`.
  - `GET /api/nope is 404 JSON, GET /visual/<random> is not index.html`.
  - `startActivityPruner prunes entries older than 30 days on start` (in-memory log, fake entry 31 days old gone, 29 days old kept).
- [ ] **Step 2: Run** `npx vitest run src/interface/http/server-portal.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the route list in `registerPortal` (same 503 page when unbuilt), the `webDist` option, and `startActivityPruner`, started from `main.ts` after the app is built.
- [ ] **Step 4: Run** the test and `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(server): SPA routes and activity retention`.

### Task 6: Portal shell — router, sidebar, Home

**Files:**
- Create: `web/src/Layout.tsx`, `web/src/pages/Home.tsx`, `web/src/session.tsx`
- Modify: `web/src/App.tsx`, `web/src/main.tsx`, `web/src/api.ts`, `web/package.json` (add `react-router-dom@^6.28.0`)
- Test: `npm run typecheck`, `npm run build`, browser check

**Interfaces:**
- Consumes: Task 4 JSON shapes.
- Produces:
  - `api.ts` additions: `apps()`, `app(id)`, `agents()`, `createAgent(name)`, `revokeAgent(id)`, `activity(params)` with types `AppSummary`, `AppDetail`, `Agent` (= `TokenSummary` + `clientName`, `clientVersion`), `ToolCall`.
  - `SessionProvider` / `useSession(): { me: Me; newToken: string | null; setNewToken(t: string | null): void; reload(): Promise<void> }` — loads `/api/me`, claims `/api/token/pending` once (logic moved out of today's `App.tsx`), renders `SignIn` when 401, the existing error screen on failure.
  - Routes: `/` Home, `/apps` Apps, `/apps/:id` AppDetail, `/agents` Agents, `/activity` Activity, `*` → redirect to `/`.

- [ ] **Step 1: Implement `SessionProvider`, `Layout` and routing.** Layout: fixed left sidebar (≥ md; a top bar with a menu button below md) with `Brand`, nav links Home / Apps / Agents / Activity (lucide `Home`, `LayoutGrid`, `Bot`, `Activity`), active link highlighted; footer with email, `ThemeToggle`, Sign out. Connect-flow banner (`takeConnectNotice`) moves into Layout so it shows on any page.
- [ ] **Step 2: Implement Home:** a "new token" banner linking to `/agents` when `newToken` is set; "Needs attention" list = apps with `state` `expired` or non-empty `missingScopes`, each with its Connect link; "Recent failures" = last 5 `activity({range:"24h",status:"errors"})` rows. Empty states in plain words ("Everything is connected.", "No failed calls in the last 24 hours.").
- [ ] **Step 3: Run** `npm run typecheck && npm run build` — Expected: both succeed.
- [ ] **Step 4: Commit** `feat(web): router, sidebar layout and home`.

### Task 7: Apps, Agents and Activity pages

**Files:**
- Create: `web/src/pages/Apps.tsx`, `web/src/pages/AppDetail.tsx`, `web/src/pages/Agents.tsx`, `web/src/pages/Activity.tsx`
- Modify/remove: `web/src/components/TokenCard.tsx` (reused for the one-time reveal), `web/src/components/ConnectionList.tsx` (replaced by Apps; delete if unused)
- Test: `npm run typecheck`, `npm run build`, browser check

**Interfaces:**
- Consumes: Task 6 `api` and `useSession`.

- [ ] **Step 1: Apps page.** Header "Apps"; tabs All / Connected / Available with counts; search box (name/description); category select from the distinct categories. Card grid: `ServiceLogo`, name, `"<n> tools"` (or "connect to see tools"), status pill (`Connected`, `Expired`, `Connect` link, `Not configured`). Card links to `/apps/:id`.
- [ ] **Step 2: App detail page.** Name, description, category, status; Connect / Reconnect (when `missingScopes`) / Disconnect (reuse `ConfirmDialog`); granted vs missing scopes; tool table: name (mono), description (clamped 3 lines), `Reads`/`Writes` badge.
- [ ] **Step 3: Agents page.** "Connect an agent" card: endpoint, the copyable JSON below with the newly minted token substituted when one is showing, else `YOUR_TOKEN`; "Add agent" (name input → `createAgent` → reveal with `TokenCard`, copy once warning). "Connected agents (n)" table: name, client (`clientName clientVersion` or "not seen yet"), created, last used (relative), Revoke (ConfirmDialog). "Revoke all and make a new token" (existing rotate) at the bottom as a danger action.
  ```json
  { "mcpServers": { "portico": { "type": "http", "url": "<endpoint>",
      "headers": { "Authorization": "Bearer <token>" } } } }
  ```
- [ ] **Step 4: Activity page.** Filters: All / Errors; 24 h / 7 d / 30 d; app select; agent select. Table grouped by day ("Today", "Yesterday", then `YYYY-MM-DD`): time (local `HH:mm`), app, tool (mono), via label, duration (`ms`), status (`✓ OK` / `✕ Failed` + error code). Empty state "No tool calls in this range."
- [ ] **Step 5: Run** `npm run typecheck && npm run build && npm test` — Expected: all succeed.
- [ ] **Step 6: Browser check** with `make dev` (or `make run`), signed in locally: screenshot Home, Apps, App detail (atlassian), Agents (after adding one agent and calling a tool with its token via `curl` MCP `initialize` + `tools/call`), Activity, in dark and light and at 390 px width, using the Orca browser (`orca screenshot`). Compare against the workbench pages seen on 5 Dec (sidebar layout, Agents card, Activity table). Fix anything broken.
- [ ] **Step 7: Commit** `feat(web): apps, agents and activity pages`.

### Task 8: Docs and PR

**Files:**
- Modify: `README.md` (portal section: pages, named agent tokens, activity retention, no args stored), `docs/jean-integration.md` (give Jean its own named agent token from the Agents page)

- [ ] **Step 1: Update docs** as listed.
- [ ] **Step 2: Run** `npm run typecheck && npm test && npm run build` — Expected: all pass.
- [ ] **Step 3: Commit** `docs: portal pages, agent tokens, activity`, push `git push -u origin HEAD`, open PR "Revamp stage 1: sidebar portal, Apps, Agents, Activity" against `main` with the screenshots.
