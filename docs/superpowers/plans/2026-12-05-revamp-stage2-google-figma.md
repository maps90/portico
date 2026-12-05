# Revamp Stage 2: Google split + Figma — Implementation Plan

> **For agentic workers:** executed inline (superpowers:executing-plans). Steps use checkbox syntax.

**Goal:** Five separate Google apps (Drive, Calendar, Docs, Sheets, Slides), each with its own Connect and only its own scope, without anyone losing access; plus a Figma app.

**Architecture:** Registry gains four Google seeds that read the existing `PORTICO_UPSTREAM_GOOGLE_DRIVE_*` client. Each builtin provider binds to its own connection id. Tools that used another API move to the provider that owns it, with hidden 30-day aliases for the old names. A boot-time Postgres migration copies each user's `google-drive` row to the other ids whose scope it already holds. The OAuth client learns Basic client auth and a separate refresh URL for Figma.

**Tech Stack:** as stage 1. **Spec:** `docs/superpowers/specs/2026-12-05-portico-revamp-design.md` §6 (Google split, Figma).

## Global Constraints
- Google scopes, one per app: drive `https://www.googleapis.com/auth/drive`, calendar `.../auth/calendar`, docs `.../auth/documents`, sheets `.../auth/spreadsheets`, slides `.../auth/presentations`. No `include_granted_scopes`.
- Ids/prefixes: `google-drive`/`gdrive`, `google-calendar`/`gcal`, `google-docs`/`gdocs`, `google-sheets`/`gsheets`, `google-slides`/`gslides`, `figma`/`figma`. Category `google` for the five, `design` for Figma.
- Aliases (served, not listed) until **2027-01-04T00:00:00Z**: `gdrive__list_sheets`→`gsheets__list_sheets`, `gdrive__read_sheet`→`gsheets__read_sheet`, `gdrive__read_presentation`→`gslides__read_presentation`, `gdocs__list_documents`→`gdrive__list_documents`.
- Figma: authorize `https://www.figma.com/oauth`, token `https://api.figma.com/v1/oauth/token`, refresh `https://api.figma.com/v1/oauth/refresh`, client creds via HTTP Basic, scopes `current_user:read file_content:read file_comments:read file_comments:write` (comma-joined), PKCE kept. Env `PORTICO_UPSTREAM_FIGMA_CLIENT_ID/_SECRET`.
- Migration copies rows only `ON CONFLICT DO NOTHING`; never deletes or edits the `google-drive` row.

## Review Focus
1. Existing user with the old all-scopes Google grant must keep every Google tool working after deploy (migration). Test: migration SQL per id with scope filter.
2. An old tool name used by Jean (`gdrive__read_sheet`) must still work until the alias date and route to the Sheets connection. Test in builtin service.
3. A user who connects only Docs must not get Drive tools listed, and Docs tools must not call the Drive API. Test: no provider other than gdrive references the Drive API.
4. Figma token exchange must send Basic auth and no `client_secret` in the body. Test in oauth client.
5. Figma file references may be a URL (`/file/<key>/...` or `/design/<key>/...`) or a bare key. Test in figma provider.

---

### Task 1: OAuth client — Basic auth and refresh URL
- Files: `src/domain/upstream.ts` (`UpstreamOAuth.clientAuth?: "body" | "basic"`, `refreshUrl?: string`), `src/adapters/upstream/oauth-client.ts`, `src/adapters/registry/default-registry.ts` (Seed passes them through), test `src/adapters/upstream/oauth-client.test.ts`.
- [ ] Tests: `basic client auth sends Authorization: Basic base64(id:secret) and no client_secret in body`; `refresh uses refreshUrl when set`. Run → FAIL. Implement. Run → PASS. Commit.

### Task 2: Registry — five Google apps + Figma
- Files: `default-registry.ts` (Seed `credsFrom?: string` = id whose env keys supply CLIENT_ID/SECRET), test `default-registry.test.ts`.
- [ ] Tests: `the five Google apps share the google-drive client and each asks for one scope`; `figma entry uses basic auth, refresh URL and comma scopes`; `figma not configured without its env`. FAIL → implement → PASS → commit.

### Task 3: Providers re-bound, tools moved, aliases
- Files: the five Google providers (ids; move tools), `src/application/builtin-tools-service.ts` (`aliases?: Record<string, { to: string; until: Date }>`, `now?: () => Date`), `src/interface/http/server.ts` (pass `TOOL_ALIASES` from new `src/adapters/builtin/aliases.ts`), tests in provider tests + `builtin-tools-service.test.ts`.
- [ ] Tests: `each Google provider binds to its own connection id`; `only gdrive calls the Drive API` (scan tool handlers by calling each with a recording http and checking URLs is overkill — assert via source: providers other than gdrive import no DRIVE constant and contain no "drive/v3" string); `alias routes old name to new tool before until`; `alias is unknown after until`; `aliases are not listed`. FAIL → implement → PASS → commit.

### Task 4: Migration of existing Google grants
- Files: create `src/adapters/db/migrate-google-split.ts` (`migrateGoogleSplit(pool: Pool): Promise<number>`), call from `src/main.ts` after `ensureSchema`; test with a recording fake pool.
- [ ] Test: `issues one INSERT…SELECT per new id with its scope, ON CONFLICT DO NOTHING, and sums rowCount`. FAIL → implement → PASS → commit.

### Task 5: Figma provider
- Files: create `src/adapters/builtin/figma/index.ts` + test; register in `server.ts`; logos in `web/src/components/ServiceLogo.tsx` (calendar, docs, sheets, slides, figma).
- Tools (API `https://api.figma.com/v1`): `get_me` (GET /me), `get_file` {file, depth?=2} (GET /files/:key?depth), `get_nodes` {file, ids} (GET /files/:key/nodes?ids=), `get_images` {file, ids, format?=png, scale?=1} (GET /images/:key), `list_comments` {file} (GET /files/:key/comments), `create_comment` {file, message, node_id?} (POST /files/:key/comments, `client_meta: {node_id, node_offset:{x:0,y:0}}` when node_id).
- [ ] Tests: `fileKey parses /file/, /design/, /board/ URLs and bare keys`; `get_file calls /files/<key>?depth=2`; `create_comment posts message and node client_meta`. FAIL → implement → PASS → commit.

### Task 6: Docs, verify, PR
- [ ] README provider table + env table (Figma, Google redirect URIs per app), Apps page browser check, `npm test && npm run typecheck && npm run build`, push, PR against `feat/revamp-spaces`.
