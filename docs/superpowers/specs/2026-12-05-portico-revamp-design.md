# Portico revamp: Spaces, Apps, Agents, more providers

Date: 2026-12-05. Status: draft for Dimas's approval.

## Intent

Portico today is one page (your token plus Connect buttons) and a static visual host.
Dimas wants it to work like Amartha's "workbench" (workbench.amartha.id): a sidebar app where
**Okadoc members build small live apps ("Spaces") for other Okadoc members**, a catalogue of
the services Portico reaches, a page for connecting agents, and more services behind the one
token.

Who builds Spaces: any Okadoc member, usually by asking their agent (Claude Code, Jean).
Who opens them: any Okadoc member signed in to Portico.

## Goals

1. **Spaces**: live HTML apps that call Portico tools **as the person viewing them**, with a
   per-tool approval screen, a shared gallery, favourites, All / Mine / Shared with me.
2. **Portal revamp**: left sidebar with Home, Apps, Agents, Spaces, Activity.
3. **Agents page**: endpoint, copyable MCP config, one named token per agent, list of
   connected agents with last use and client name, revoke one.
4. **Apps page**: a catalogue card per service with status (Connected / Connect / Not
   configured / Built-in), category, tool count, and its tool list.
5. **New services**:
   - Google split into five apps, each with its own card, Connect and scope: Drive,
     Calendar, Docs, Sheets, Slides.
   - Grafana (Prometheus, Loki, dashboards, alerts), **per person**.
   - Superset, **per person**.
   - ClickHouse, shared read-only account narrowed to `mart_*`.
   - Elasticsearch: logs cluster (admin-v2) **and** the app search clusters (prod, nonprod,
     valeo, artfertility), read-only.
   - NSQ: read-only stats for every environment.
   - Figma.
6. **Activity**: a log of tool calls (who, which tool, via which agent or Space, duration,
   status), like the workbench's Activity page.

## Non-goals

- Workbench's Files and Vault pages.
- Confluence (asked about, not chosen this round).
- Slack read (Portico's Slack stays send-only).
- Changing the existing `/visual/<id>` host. It keeps working as is; Spaces are a separate
  thing.
- Per-Slack-user Jean tokens (already scoped out on 1 Dec).

## Anti-goals (a failure even if it works)

- A Space that can act as its **author** for anyone else. A Space only ever runs as its viewer.
- A Space that can read a Portico token, session cookie, or call a tool the viewer never
  approved.
- A Space quietly doing writes (posting to Slack, editing Jira) without the viewer seeing it.
- Existing users losing Google tools after the split until they notice and reconnect.
- Breaking the current `portico.okadoc.net/mcp` clients (Claude Code, Jean) or their tokens.

## Constraints

- Stack stays: Node/TypeScript, Express, the MCP SDK, Postgres, React + Tailwind portal in
  `web/`, Azure Blob for bytes, deployed on admin-v2 (`flux-infra
  infrastructure/admin-v2/portico/`).
- Sign-in stays Google with `PORTICO_ALLOWED_DOMAINS` (okadoc.com).
- Hardening rule: no shared identities where a per-person one exists. Grafana and Superset
  have per-person identity, so they use it. ClickHouse, Elasticsearch (free license) and NSQ
  have none, so they use read-only shared accounts; Dimas accepted this explicitly for ES,
  including patient-facing app search clusters.
- Secrets come from Vault through VSO, as Portico's existing ones do.

## Approaches considered

**Spaces bridge.**
1. *postMessage bridge through the trusted shell (chosen).* The Space runs in the existing
   `sandbox="allow-scripts"` opaque-origin frame. It asks the parent shell to run a tool; the
   shell (Portico's own page, same origin) checks approval and calls Portico with the viewer's
   session cookie. The Space never holds a credential.
2. *Give the Space a short-lived scoped token.* Simpler client code, but the token is readable
   by Space script and can be sent anywhere if egress ever opens. Rejected.
3. *Server-side Space code (functions).* Much heavier, and still needs a viewer identity.
   Rejected.

**Identity for internal tools** (Dimas picked 1).
1. *Per person (chosen).* Portico signs a short-lived JWT for the viewer's email; Grafana
   (`auth.jwt`) and Superset (MCP auth factory) accept it. ClickHouse stays on
   `mcp_readonly`, narrowed to `mart_*`.
2. *Shared read-only accounts for all.* Faster, but everyone sees everything. Rejected.

**Google split.** One OAuth client, five connection ids, each asking only its own scope.
The alternative, one grant shown as five cards, is not a real split. Chosen: five connections.

**Portal.** Rebuild as a routed SPA with a sidebar on the current React/Tailwind stack. One
sensible way.

## Design

### 1. Portal shell and routes

React Router in `web/`. Server serves `index.html` for `/`, `/apps`, `/apps/:id`, `/agents`,
`/spaces`, `/s/:slug`, `/activity`, `/settings`.

Sidebar: Home, Apps, Agents, Spaces, Activity; Settings and the signed-in email plus theme
toggle at the bottom. Same look and tokens as today's portal (dark/light).

**Home**: favourite and recently opened Spaces, services that need attention (expired,
missing scopes), and the last few failed calls.

### 2. Apps page

Catalogue from the registry plus provider metadata: name, version, category, tool count,
status. Filters: All / Connected / Available, search, category. A card opens `/apps/:id`:
description, Connect / Disconnect, scopes granted vs needed, and the tool list (name,
description, **Reads** or **Writes** badge).

Read vs write: the existing rule (a mutation verb in the tool name, which Jean's approval gate
also uses) decides the badge. Providers may override per tool.

Status values: `connected`, `expired`, `not_connected` (OAuth apps), `built-in` (internal
apps with no per-user grant: Grafana, Superset, ClickHouse, Elasticsearch, NSQ), and
`not_configured`.

### 3. Agents page

- Endpoint `https://portico.okadoc.net/mcp` and a copyable `mcpServers` JSON with an
  `Authorization: Bearer <token>` header.
- **Add agent**: name it (e.g. "Claude Code laptop", "Jean"), get a token shown once.
  Today's "rotate" (revoke all, mint one) stays as "Revoke all".
- **Connected agents**: one row per token: name, client name and version (recorded from the
  MCP `initialize` request's `clientInfo`), created, last used, Revoke.
- Existing tokens keep working and show up named "login" / "portal" as they are today.

Schema: add `client_name`, `client_version` to `tokens`.

### 4. Spaces

**What a Space is.** One HTML document plus metadata: `slug` (unique, URL-safe), `title`,
`description`, owner, `version` (incremented on every update), and `tools`: the list of
Portico tool names it may call. A Space cannot call `portico__*` management tools.

**Publishing (MCP tools).**
- `portico__publish_space { slug?, title, description, html, tools[] }` returns `/s/<slug>`.
- `portico__update_space { slug, html?, title?, description?, tools? }` (owner only) bumps
  `version`.
- `portico__list_spaces`, `portico__delete_space` (owner only).
- The tool description documents the client library and the rules (as `publish_html` does
  today).

**Running.** `/s/:slug` is a Portico page (the trusted shell): header with title, owner,
updated time, heart, and the frame. The frame loads `/s/:slug/raw` with
`sandbox="allow-scripts"` (never `allow-same-origin`) and the existing artifact CSP
(`connect-src 'none'`). Vendored ECharts and Mermaid stay available, plus a new
`/vendor/portico-space.js`:

```js
const rows = await portico.call("grafana__query_prometheus", { expr: "up", range: "1h" });
```

`portico.call` posts `{id, tool, args}` to `window.parent`; the shell answers with
`{id, ok, result | error}`.

**The shell's checks**, in order, for each message:
1. `event.source` is this frame's `contentWindow` (ignore everything else).
2. The tool is in the Space's declared `tools` for the version the viewer approved.
3. The viewer's approval for that tool is `allow`, or it is `ask` and the viewer clicks
   Allow in a dialog the shell shows (Space script cannot draw over it: the dialog is in the
   parent document).
4. `POST /api/spaces/:slug/call { tool, args, version }` with the session cookie.

**The server re-checks** declaration, approval and version (the shell is not trusted to be
the only gate), then runs the tool through the same path an MCP call uses, as the viewer, and
logs it to Activity with `via = space:<slug>`. The call endpoint requires same-origin
(`Origin`/`Sec-Fetch-Site`) to block CSRF.

**Approval screen.** First open of a Space (or first open after its `version` changed in a
way that adds tools): the shell lists every declared tool grouped by app, with Reads/Writes
badges and each app's connection status (Connect link if not connected). Per tool: **Always
allow** or **Ask first**; per app and global "Allow all" toggles. Defaults: reads Always
allow, writes Ask first. Approve saves; Cancel leaves. A version change that only edits HTML
keeps approvals; any added tool re-asks for the new tools only. (Workbench re-asks on any
change; Portico re-asks when the tool list grows, because HTML-only edits can't widen what
the Space can do.)

**Gallery** `/spaces`: search, All / Mine / Shared with me ("shared with me" = everyone
else's, since every Space is visible to every member), Recently opened, hearts with counts,
favourites first, "New" badge for 3 days. Card shows initial tile, title, description, owner,
updated time.

**Tables**: `spaces`, `space_versions` (html blob ref + tools per version, so approvals and
rollback refer to a version), `space_favorites (user, space)`, `space_opens (user, space,
at)`, `space_approvals (user, space, tool, mode, approved_version)`.

### 5. Activity

Table `tool_calls (id, user_id, via, tool, app, started_at, duration_ms, status, error_code)`
where `via` is `agent:<token id>` or `space:<slug>`. **Arguments and results are not stored**
(they can hold patient data). Every MCP call and every Space call is logged. Retention 30
days, pruned at boot and daily.

Page `/activity`: All / Errors, 24 h / 7 d / 30 d, filter by app and by agent or Space; table
of time, app, tool, via, duration, status (error code on failure). A user sees only their
own calls.

### 6. Providers

All new tools are namespaced like today (`<prefix>__<tool>`), served in-process unless noted.

**Google split.** Connection ids `google-drive` (prefix `gdrive`, scope `drive`),
`google-calendar` (`gcal`, `calendar`), `google-docs` (`gdocs`, `documents`),
`google-sheets` (`gsheets`, `spreadsheets`), `google-slides` (`gslides`, `presentations`).
Same `PORTICO_UPSTREAM_GOOGLE_*` client for all five (read once, shared), **without**
`include_granted_scopes`, so each token carries only its own app's scope; each
`/connect/<id>/callback` is added to the Google OAuth client's redirect URIs.
Each app uses only its own API: tools that need the Drive API (e.g.
`gdocs__list_documents`, file conversions) live in `gdrive__` (search with a mimeType
filter). `gdrive__list_sheets`, `read_sheet` move to `gsheets__`;
`gdrive__read_presentation` moves to `gslides__`. *(Builder-check call.)*
**Renamed tools keep their old names as hidden aliases for 30 days** (served, not listed),
so Jean prompts and habits don't break. *(Builder-check call.)*
**Migration:** at boot, for each user with a `google-drive` connection whose scopes include
another app's scope, copy that row to the other id once, so nobody loses access.

**Grafana** (`grafana__`, built-in, per person). Portico signs an RS256 JWT (`sub` and
`email` = the viewer's email, 5 min) and serves its public key at
`/.well-known/jwks.json`. Grafana enables `auth.jwt` (header `X-Portico-JWT`,
`email_claim=email`, `jwk_set_url` to Portico in-cluster, `auto_sign_up=false` so only people
who already log in with Google get in). Calls go to Grafana's HTTP API in-cluster. Tools
(read only): `search_dashboards`, `get_dashboard`, `list_datasources`, `query_prometheus`
(instant and range), `query_loki`, `list_alert_rules`, `list_firing_alerts`. flux-infra
change in `infrastructure/admin-v2/grafana/`.

**Superset** (`superset__`, proxied, per person). Proxies to `superset-mcp` in-cluster with a
per-call Portico JWT; `superset-mcp`'s `MCP_AUTH_FACTORY` changes from the static bot token
to verifying Portico's JWT (JWKS) and acting as the Superset user with that email. A viewer
with no Superset account gets "sign in to Superset once at insight.okadoc.net". The ai-bot
static-token path stays for Anya and Damian until they move. The auth factory and
email-to-user lookup are custom Python in `release.yaml` (it already carries custom
Python); if Superset fights this, the Superset provider ships after the rest.
*(Builder-check call.)* flux-infra change in
`infrastructure/admin-v2/superset/`.

**ClickHouse** (`clickhouse__`, proxied, shared read-only). Proxies to `mcp-clickhouse`
in-cluster with the static bearer from Vault. The `mcp_readonly` user gets table-level grants
on `default.mart_*` only (flux-infra change). This also narrows Anya and Damian, which is
intended.

**Elasticsearch** (`es__`, built-in, shared read-only). One read-only ES user per cluster,
created through eck-custom-resources like `app-reader-user`: admin-v2 logs, prod, nonprod
(staging, sandbox, demo), valeo, artfertility. Every tool takes `cluster`. Tools:
`list_clusters`, `list_indices`, `get_mapping`, `search` (query DSL; `size` capped at 100,
`_source` filtering allowed), `count`, `cluster_health`. Results capped at 1 MB. Network
reachability from admin-v2 to each cluster must be confirmed (see open items).

**NSQ** (`nsq__`, built-in, read-only, no auth exists). Per environment (prod, prod-bupa,
nonprod, sandbox, demo, valeo): `list_environments`, `list_topics`, `topic_stats`,
`channel_stats` (depth, in-flight, deferred, requeue, consumers), `list_nodes`, via
nsqlookupd and nsqd `/stats`. No pause, empty, delete or publish.

**Figma** (`figma__`, OAuth, per person). Figma OAuth app (`PORTICO_UPSTREAM_FIGMA_*`),
scopes `file_content:read`, `file_comments:read`, `file_comments:write`, `current_user:read`.
Tools: `get_me`, `get_file`, `get_nodes`, `get_images` (render URLs), `list_comments`,
`create_comment` (write).

### 7. Security summary

- Space script: opaque origin, no network, no credentials; can only ask the shell.
- Shell and server both check declaration, approval and version.
- Writes default to Ask first, shown in Portico's own dialog.
- Internal JWTs: 5-minute lifetime, audience per service, signing key from Vault, rotated by
  publishing two keys in the JWKS during rotation.
- Shared accounts (ClickHouse, ES, NSQ) are read-only; every call is logged per person in
  Activity.
- **No group gate** on the shared-account apps: every signed-in Okadoc member can query
  them, through agents and Spaces (Dimas, 5 Dec: gating skipped).

## Rollout

**In stages** (Dimas, 5 Dec; changed from "all at once"). Each stage is its own Portico PR
(plus its flux-infra PRs), live after merge, and leaves Portico working for current clients.

1. **Portal shell**: sidebar SPA, Home, Apps (existing services), Agents (named tokens,
   client info), Activity (tool-call log).
2. **Google split + Figma**: five Google connections with the one-time row copy and 30-day
   aliases; Figma provider.
3. **Internal providers**: Grafana and Superset (per-person JWT, JWKS endpoint), ClickHouse,
   Elasticsearch, NSQ, with their flux-infra changes. Each provider can merge on its own if
   one is blocked (Superset auth, ES/NSQ network reach).
4. **Spaces**: publish tools, bridge, approval screen, gallery.

Order is the builder's proposal: the shell comes first because every later page lives in
it, and Spaces last so they launch with all apps available. Before each merge: run it locally
against the real Google client and in-cluster services through port-forwards; existing
tokens must keep working.

## Calls left to the builder

- Exact Grafana/Superset/ES/NSQ tool argument shapes and result trimming.
- Visual details of each page within the current portal look.
- Slug generation and collision handling.
- How the JWT signing key is stored in Vault and mounted.

## Open items to confirm while building

- Network path from admin-v2 (where Portico runs) to ES and nsqd on prod, nonprod, valeo and
  artfertility clusters. If a cluster is not reachable, that environment ships later.
- Figma OAuth app must be created by a Figma org admin.
- Google OAuth client needs four more redirect URIs.
