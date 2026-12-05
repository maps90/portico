# Revamp Stage 4: Spaces — Implementation Plan

> Executed inline (superpowers:executing-plans).

**Goal:** Okadoc members publish small live HTML apps ("Spaces") from their agent; any member opens one, approves the tools it declares, and it calls those tools **as the viewer**.

**Architecture:** A Space is versioned HTML (bytes in the existing artifact blob store) plus a declared tool list. `/s/:slug` is a portal (SPA) page, the trusted shell. It frames `/s/:slug/raw` with `sandbox="allow-scripts"` and the existing artifact CSP (`connect-src 'none'`). Space script calls `portico.call(tool, args)` (from `/vendor/portico-space-1.0.0.js`), which `postMessage`s the shell. The shell checks the tool is declared and approved (asking in its own dialog for "Ask first" tools), then `POST /api/spaces/:slug/call` with the session cookie. The server re-checks declaration, approval and version, runs the tool through the same `runLoggedTool` path as MCP (as the viewer, `via = space:<slug>`), and the shell posts the result back.

**Spec:** design §4. Stage 1–3 code: `runLoggedTool` (`interface/mcp/portico-server.ts`), `artifactCsp` (`interface/http/visual-shell.ts`), `ArtifactStore`, `classifyTool`.

## Global Constraints
- Space frame: `sandbox="allow-scripts"` only — **never** `allow-same-origin`. Raw HTML served with `artifactCsp`, `nosniff`, `no-store`; a top-level navigation to `/raw` redirects to the shell.
- Declared tools: 1–50 namespaced names (`prefix__name`), never `portico__*`; must exist when published (listed by any provider/registry prefix) — unknown prefixes refused.
- Approval modes: `allow` | `ask`. Defaults offered in the UI: reads `allow`, writes `ask`. Approvals are per (user, space, tool) and survive versions; a tool added later has no approval and must be approved before it runs.
- Call endpoint: session + portal header + trusted Origin (existing `requirePortal`). Refuses: undeclared tool (403 `not_declared`), no approval (403 `needs_approval`), `ask` without `confirmed: true` (409 `needs_confirmation`), stale version (409 `space_changed`). Args ≤ 256 KB.
- Slug: `[a-z0-9-]{3,60}`; from title when omitted; collision → `-2`, `-3`…
- Only the owner may update or delete. Delete is soft (hidden, URL 404).
- Every Space is visible to every signed-in member. "Shared with me" = owned by someone else.
- "New" badge: created within 3 days.

## Review Focus
1. A Space (any script) must not be able to call a tool the viewer did not approve, even by forging the postMessage shape or calling the endpoint with a guessed version. Server test: unapproved → 403 even with `confirmed: true`.
2. The owner adds a write tool in an update: existing viewers' approvals must not cover it. Test.
3. A message from any window other than the Space's own frame is ignored by the shell. Covered by code review (UI), plus the server gate above.
4. A deleted Space: page, raw and call all 404.
5. A viewer who has not connected the app a tool needs gets the tool's normal "not connected" error, not a crash. Covered by runLoggedTool path (existing).

---
### Task 1: Store + service
- `src/ports/spaces.ts` (`SpaceStore`), `src/adapters/memory/space-store.ts`, `src/adapters/db/postgres-space-store.ts`, tables in `schema.ts` (`spaces`, `space_versions`, `space_favorites`, `space_opens`, `space_approvals`), `src/application/spaces-service.ts`.
- Service: `publish`, `update`, `remove`, `list(user, {filter, q})`, `get(slug)`, `html(slug)`, `recordOpen`, `setFavorite`, `approvalState(user, slug)`, `approve(user, slug, modes)`, `authorize(user, slug, tool, version, confirmed)`.
- [ ] Tests (service, in-memory): validation; slug collisions; owner-only update/delete; version bump; approval carries over but a new tool needs approval; authorize outcomes; list filters/favourites/new. FAIL → implement → PASS → commit.

### Task 2: MCP tools + HTTP routes + client lib
- `portico__publish_space`, `portico__update_space`, `portico__list_spaces`, `portico__delete_space`. Routes: `GET /api/spaces`, `GET /api/spaces/:slug`, `POST /api/spaces/:slug/{approve,favorite,open,call}`, `GET /s/:slug/raw`. SPA routes `/spaces`, `/s/:slug`. `vendor/portico-space.js`.
- [ ] Tests (API integration): call gates (not_declared, needs_approval even with confirmed, needs_confirmation, space_changed, 403 without portal header), allowed call runs as viewer and logs `space:<slug>`; raw serves CSP and redirects top-level; deleted → 404; publish via MCP returns `/s/<slug>`. FAIL → implement → PASS → commit.

### Task 3: Portal UI
- `web/src/pages/Spaces.tsx` (gallery), `web/src/pages/SpaceView.tsx` (shell: header, approval screen, frame, bridge, ask dialog), Home: favourites + recently opened, sidebar "Spaces".
- [ ] Typecheck/build; Orca check with a seeded Space that calls a tool: approval screen, Ask-first dialog, result rendered in the frame. Commit.

### Task 4: Docs, review, PR
- README "Spaces" section + publish_space description; whole-branch review of stages 2–4; PR stacked on #18.
