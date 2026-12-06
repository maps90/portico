# portico

A unified **MCP gateway** + **HTML artifact host**. One token, every service.

- **Gateway** — sign in with Google, link Jira and Google Drive from the portal, and
  get **one bearer token**. Point Jean (or any MCP client) at
  portico with that token and it sees the aggregated, namespaced tools of every
  service you've linked. portico holds each user's per-service OAuth tokens
  server-side, AES-256-GCM encrypted, and proxies calls through — linking a new
  service does not change your token.
- **Portal** — a React sidebar app at `/`:
  - **Home**: services that need reconnecting and failed calls from the last 24 h.
  - **Apps** (`/apps`, `/apps/<id>`): every service, its status, and its tools with a
    Reads/Writes badge (a mutation verb in the tool name means Writes).
  - **Agents** (`/agents`): one named token per agent (Claude Code, Jean, a script), a
    copyable MCP config, the client name/version each token last connected with, and
    rename or revoke one, or revoke all. Raw tokens are shown once; only hashes are
    stored. Signing in does **not** create a token (it used to); unused "login" tokens
    left from before are revoked at boot.
  - **Activity** (`/activity`): your own tool calls — tool, agent, duration, status.
    **Arguments and results are never stored.** Kept 30 days, pruned at boot and daily.
- **Visual host** — publish rich HTML (reports, dashboards, charts, diagrams) and get back
  a login-gated URL at `/visual/<id>`. **JavaScript runs**: ECharts and Mermaid are vendored
  same-origin under `/vendor/`. The page is framed with `sandbox="allow-scripts"` on an
  opaque origin and a CSP with `connect-src 'none'` and no external origin, so agent-authored
  script can draw a chart but cannot read your session cookie, see the parent page, or fetch
  from the network — a malicious page could at most leak data it already contains, never
  anything of yours. Bytes live on disk locally, in Azure Blob Storage in production.

- **Spaces** — live HTML apps Okadoc members publish for each other (`/spaces`, `/s/<slug>`).
  An agent publishes one with `portico__publish_space` (HTML + the tools it may call).
  **A Space runs as the person viewing it**: on first open they approve each declared tool
  (*Always allow* or *Ask first*; reads default to allow, writes to ask), and tools added
  later need their own approval. The page runs in the same `sandbox="allow-scripts"`
  opaque-origin frame and no-egress CSP as visuals; its only way out is
  `portico.call(tool, args)` (`/vendor/portico-space-1.0.0.js`), a `postMessage` to Portico's
  trusted shell. The shell asks for *Ask first* tools in its own dialog, then calls
  `POST /api/spaces/<slug>/call`, which re-checks that the tool is declared and approved,
  confirmed when needed, and that the version hasn't changed, before running it through
  the same path as `/mcp` (logged in Activity as `space:<slug>`). Every member can see
  every Space; only the owner can update or delete one.
  **Look:** Spaces use `/vendor/portico-space-1.1.0.css` (Portico's tokens and component classes) and, optionally, `/vendor/portico-tailwind-1.0.0.js` (Tailwind 4.3.4 in the browser with Portico's theme: `bg-surface`, `text-fg-muted`, `rounded-card`, `dark:`). Light/dark follows the viewer's Portico theme, live. A Space opens **full screen** with a slim bar (Spaces › title · Running as you · heart · Copy link · Permissions · Menu). The first open (and every new version) shows one approval card; **Approve stays disabled until every app it needs is connected** (Connect opens a new tab; the card refreshes on return). **Deep links:** `portico.params()` / `portico.setParams({...})` keep the Space's state in the URL hash (≤ 2 KB, strings), so Copy link and reloads come back to the same view.

## Quick start

```bash
make setup     # install deps, write .env with freshly generated secrets
#              then put your Google + Atlassian OAuth credentials in .env
make dev       # Postgres in docker + API on :8080 + portal on :5173
```

Open <http://localhost:5173>, sign in with Google, copy your token, click **Connect**
on Jira. `make` on its own lists every target.

### What you need in `.env`

| Variable | Where it comes from |
|---|---|
| `PORTICO_GOOGLE_CLIENT_ID` / `_SECRET` | Google Cloud Console → Credentials → OAuth client ID (Web application). Redirect URI: `http://localhost:8080/auth/google/callback` |
| `PORTICO_ALLOWED_DOMAINS` | Workspace domains allowed to sign in (e.g. `okadoc.com`). **Empty means any Google account** — fine on localhost, set it in production. |
| `PORTICO_UPSTREAM_ATLASSIAN_CLIENT_ID` / `_SECRET` | developer.atlassian.com → OAuth 2.0 (3LO). Callback: `http://localhost:8080/connect/atlassian/callback`. **Enable on the app's Permissions tab every scope Portico requests** — Atlassian grants only what the app is configured for, and does so silently. |
| `PORTICO_UPSTREAM_ATLASSIAN_SCOPES` | Optional override (space/comma separated). Atlassian documents the scope set its MCP server needs nowhere, so this exists to let you iterate without a redeploy. |
| `PORTICO_UPSTREAM_SLACK_CLIENT_ID` / `_SECRET` | api.slack.com/apps → your app → OAuth & Permissions. Redirect URL: `https://<host>/connect/slack/callback` (Slack requires HTTPS). **Bot** token scopes: `chat:write`, `reactions:write`, `channels:read`, `groups:read`, `im:read`, `mpim:read`. See [Slack guardrails](#slack-guardrails). |
| `PORTICO_SLACK_ALLOWED_REACTIONS` | Optional. Reactions the bot may add, comma-separated. Default `eyes,white_check_mark,pray`. |
| `PORTICO_SLACK_DENY_CHANNELS` | Optional. Channel ids the bot must never write to, comma-separated. |
| `PORTICO_SLACK_ALLOW_TOP_LEVEL_POSTS` | Optional, exactly `true` or `false` (default `false`; any other value, even blank, fails startup). `true` lets `reply` start new top-level posts in internal channels; otherwise channels are thread-only. |
| `PORTICO_SLACK_MAX_POSTS_PER_HOUR` | Optional. Posts per portico user per rolling hour, default `20`. Kept in memory, so it is **per instance**. |
| `PORTICO_UPSTREAM_GOOGLE_DRIVE_CLIENT_ID` / `_SECRET` | Google Cloud Console → Credentials → OAuth client ID (Web application). Redirect URIs: `/connect/<id>/callback` for **each** Google app — `google-drive`, `google-calendar`, `google-docs`, `google-sheets`, `google-slides` (e.g. `http://localhost:8080/connect/google-calendar/callback`). All five apps use this one client. Enable the Drive, **Sheets**, **Slides**, Docs and **Calendar** APIs, and keep the consent screen **Internal** (the `drive` scope is restricted) — Sheets and Slides are separate services, and without them a spreadsheet or deck stays unreadable no matter what Drive grants. |
| `PORTICO_UPSTREAM_FIGMA_CLIENT_ID` / `_SECRET` | figma.com/developers → your apps → create an OAuth app (a Figma org admin). Redirect URL: `https://<host>/connect/figma/callback`. Scopes: `current_user:read`, `file_content:read`, `file_comments:read`, `file_comments:write`. Unset = Figma shows *Not configured*. |
| `PORTICO_INTERNAL_JWT_PRIVATE_KEY` | Optional. PKCS#8 RSA key (`openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048`) that signs 5-minute per-user tokens for Grafana and Superset; public half at `/.well-known/jwks.json`. A single line with literal `\n` works. Can act as any existing Grafana/Superset user: guard it like an admin credential. |
| `PORTICO_UPSTREAM_GRAFANA_URL` / `_SUPERSET_MCP_URL` / `_CLICKHOUSE_MCP_URL` | Optional. In-cluster URLs of the built-in apps. |
| `PORTICO_UPSTREAM_CLICKHOUSE_TOKEN` | Optional. The `mcp-clickhouse` bearer (shared read-only account). |
| `PORTICO_UPSTREAM_<ID>_ALLOWED_EMAILS` | Optional per app: comma-separated emails who may use it; everyone else sees *Not available to you* and gets no tools. **ClickHouse requires it** (fails closed: unset = nobody), because its marts hold patient name, email, phone, DOB, ID number and MRN under one shared account. |

`make setup` generates `PORTICO_ENCRYPTION_KEY` and `PORTICO_SESSION_SECRET` for you.
GitHub follows the same `PORTICO_UPSTREAM_<ID>_*` pattern and simply shows as
*Not configured* in the portal until you fill it in.

## What you actually get

| Prefix | Served by | Tools |
|---|---|---|
| `jira__` | builtin, over Jira Cloud REST | `search`, `get_issue`, `create_issue`, `edit_issue`, `add_comment`, `list_projects`, `list_attachments`, `get_attachment` (base64, ≤5 MB), `create_attachment` (text or base64) |
| `gdrive__` | builtin, over the Drive REST API (`google-drive`, scope `drive`) | reads: `search_files`, `get_file`, `export_file`, `download_file` (text, or `base64: true`), `list_documents`, `list_permissions`; writes: `create_file` (text, or base64 binary up to ~5 MB; optionally converting HTML→Doc / CSV→Sheet / .docx→Doc), `create_upload_url` (resumable upload URL for a local file of any size: `curl -X PUT --upload-file`), `create_folder`, `create_copy`, `update_file` (rename/move), `update_file_content`, `delete_file` (trash), `create_permission` / `delete_permission` (share/unshare) |
| `gdocs__` | builtin, over the Docs REST API (`google-docs`, scope `documents`) | `create_document`, `get_document`, `append_text`, `insert_text`, `replace_text`, `update_document` (raw batchUpdate) |
| `gsheets__` | builtin, over the Sheets REST API (`google-sheets`, scope `spreadsheets`) | reads: `list_sheets`, `read_sheet`; writes: `create_spreadsheet`, `update_values`, `append_values`, `delete_values` (clear), `create_sheet`, `delete_sheet`, `update_spreadsheet` (raw batchUpdate: formatting, charts…) |
| `gslides__` | builtin, over the Slides REST API (`google-slides`, scope `presentations`) | reads: `read_presentation`; writes: `create_presentation`, `create_slide`, `replace_text`, `delete_slide`, `update_presentation` (raw batchUpdate) |
| `gcal__` | builtin, over the Calendar REST API (`google-calendar`, scope `calendar`) | `list_calendars`, `list_events`, `get_event`, `find_free_busy`, `create_event`, `update_event`, `delete_event`, `create_calendar`; invites are emailed only with `notify: true` |
| `figma__` | builtin, over the Figma REST API (`figma`, OAuth) | `get_me`, `get_file` (depth 2 by default), `get_nodes`, `get_images` (render URLs), `list_comments`, `create_comment`. `file` takes a figma.com URL or a key |
| `grafana__` | builtin, over Grafana's HTTP API, **as the viewer** (built-in) | `search_dashboards`, `get_dashboard` (panels + their queries), `list_datasources`, `query_prometheus`, `query_loki`, `list_alert_rules`, `list_firing_alerts` — all reads |
| `superset__` | proxied to `superset-mcp`, **as the viewer** (built-in) | whatever Superset's MCP lets that user do (their own permissions and RLS) |
| `clickhouse__` | proxied to `mcp-clickhouse`, shared read-only account (built-in) | read-only SQL on the reporting marts |
| `slack__` | builtin, over the Slack Web API, **as a bot**, send-only | `reply`, `react` — every write passes the [Slack guardrails](#slack-guardrails) first |
| `github__` | proxied to GitHub's hosted MCP | whatever that server advertises — **unconfigured by default, so no tools appear** |

`jira__*` rides the `atlassian` grant. **Google is five apps since 5 Dec 2026**: Drive,
Calendar, Docs, Sheets and Slides each have their own Connect and ask only for their own
scope, so connecting Calendar never grants Drive. They share one OAuth client. At boot,
an existing all-scopes `google-drive` grant is copied to each app whose scope it holds
(`adapters/db/migrate-google-split.ts`), so nobody loses tools on deploy. The old names
`gdrive__list_sheets`, `gdrive__read_sheet`, `gdrive__read_presentation` and
`gdocs__list_documents` still work, unlisted, until 4 Jan 2027 (`adapters/builtin/aliases.ts`).

**Built-in apps** (Grafana, Superset, ClickHouse) need no Connect: every signed-in member
has them, shown as *Built-in* on Apps. Grafana and Superset run **as the person**: Portico
signs a 5-minute RS256 token for their email (`aud` = the service, `iss` = Portico's base
URL) and the service verifies it against `/.well-known/jwks.json`, so each person sees only
what their own Grafana/Superset account allows. Someone who never signed in to Grafana
gets a message telling them to do so once. ClickHouse has no per-person users, so it is
one shared read-only account limited to the reporting marts.

Two limits worth knowing before you hit them:

- **Confluence is not served.** Its scopes are still requested on the `atlassian`
  connection so that adding a provider later needs no re-consent, but no provider
  claims them today and the hosted Atlassian MCP is not proxied (see the note in
  `adapters/registry/default-registry.ts` for why — it authenticates, lists all 40
  tools, then refuses every call).
- **Google is full read/write** within each app's scope, so an agent can edit, move and
  share anything the connected user can. `delete_file` only trashes (recoverable for 30 days).
  Every write tool's name carries a mutation verb (`create`/`update`/`append`/`insert`/
  `replace`/`delete`), which is what jean's approval gate keys on. `drive` is a restricted
  scope: fine for an **Internal** consent screen, needs Google verification otherwise.
  After a scope change, each user must click **Connect** on Google again to re-consent.

## Slack guardrails

`slack__*` speaks as **the person who clicked Connect**, under their own name with no
app label. It holds a Slack *user* token (`user_scope`, read from `authed_user`), so the
Slack app must list `chat:write, reactions:write, channels:read, groups:read, im:read,
mpim:read` under **User Token Scopes**, and anyone who connected before this change must
reconnect. Every post is in a real person's voice, which is why the rules below are
enforced in code. It only sends: reading Slack stays on the Slack MCP. There is no read, edit, delete,
upload, invite, channel-create or search tool. The rules are code
(`src/domain/slack-policy.ts`), not prompt, and run before any write call; a refusal
returns an error naming the rule and **makes no post**:

- **Threads only (default).** `reply` needs `thread_ts` in any channel that is not a DM (`D…`),
  and the thread's parent must exist (checked with `chat.getPermalink`), so it never
  starts a top-level channel post. Set `PORTICO_SLACK_ALLOW_TOP_LEVEL_POSTS=true` to let
  `reply` without `thread_ts` start a new top-level post in an internal channel; every
  other rule below still applies to those posts (Slack Connect, deny list, mass
  mentions, secrets, private IPs, length, rate limit). A group DM counts as a channel here.
  A blank `thread_ts` is refused rather than turned into a top-level post.
- **No Slack Connect.** A channel `conversations.info` reports as `is_ext_shared`,
  `is_shared` or pending-shared is refused, for replies and reactions. If the info
  cannot be read, the write is refused (fails closed).
- **No secrets or internal network data** in the text: Slack tokens, private key
  blocks, JWTs, AWS access keys, GitHub tokens, `password/secret/token/api_key/psk`
  `=`/`:` a value, connection strings with credentials, and private IPs (10/8,
  172.16/12, 192.168/16, 100.64/10). The match is never echoed back.
- **No mass mentions:** `<!here>`, `<!channel>`, `<!everyone>`, `@here`, `@channel`.
- **Reaction allowlist:** `eyes`, `white_check_mark`, `pray` (`PORTICO_SLACK_ALLOWED_REACTIONS`).
- **Deny list:** `PORTICO_SLACK_DENY_CHANNELS` channel ids are never written to.
- **Rate limit:** `PORTICO_SLACK_MAX_POSTS_PER_HOUR` (default 20) posts per portico user
  per rolling hour — in memory, so per instance.
- **Length:** at most 4000 characters.
- **Audit:** every write attempt, allowed or refused, logs one `slack audit {…}` line
  with user id, tool, channel, `thread_ts`, outcome and rule — never the message text.

Slack app setup: create an app at api.slack.com/apps, add the six bot scopes above and
the redirect URL, then **invite the bot to every channel it should reply in** (`/invite
@<app>`) — a bot can only post where it is a member. Connecting installs the app to the
workspace, which may need a workspace admin's approval.

Paged tools — `jira__search`, `jira__list_projects`, `gdrive__list_documents`,
`gdrive__search_files` — return **one page**. Each says so in its description and
hands back the cursor to continue with; a count taken from a single page is not a
total.

## Commands

```bash
make dev        # hot-reload API + portal
make run        # build, then serve both from :8080 (production-shaped)
make test       # full suite — no database, no cloud, no credentials
make typecheck  # API + portal
make check      # typecheck + test
make down       # stop Postgres (make db-reset wipes it)
```

Requires Node >= 20, Docker (for Postgres), and the OAuth clients above.

## How it fits together

Two separate auth planes, which is the whole trick:

1. **Identity** — Google OIDC decides *who you are*, and mints one opaque bearer
   token (stored hashed) plus a browser session cookie.
2. **Connections** — per user, per service, an OAuth 2.1 auth-code + PKCE flow
   against the vendor. Those tokens are encrypted in the vault and refreshed
   server-side. Your portico token never changes, and MCP clients never see a
   vendor credential.

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for the layering,
[`docs/jean-integration.md`](docs/jean-integration.md) for wiring it into Jean, and
[`deploy/DEPLOY.md`](deploy/DEPLOY.md) for the Azure deployment.

## Status

Feature-complete. The default suite (265 tests) runs entirely on in-memory adapters — no
database, no cloud, no credentials. `make test-e2e` additionally drives a real browser to
verify the visual sandbox holds; it is the only test that needs one.
