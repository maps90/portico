import type { Express, Request, Response } from "express";
import type { Settings } from "../../config.js";
import type { UserStore } from "../../ports/identity.js";
import type { ToolCallLog } from "../../ports/activity.js";
import type { SessionCodec } from "../../adapters/session/cookie.js";
import { SpaceError, type SpacesService } from "../../application/spaces-service.js";
import { runLoggedTool, type PorticoServerDeps } from "../mcp/portico-server.js";
import { portalGuards } from "./api-routes.js";
import { currentUser } from "./session.js";
import { artifactCsp } from "./visual-shell.js";

export interface SpaceRouteDeps {
  spaces: SpacesService;
  /** Everything runLoggedTool needs to run a tool exactly as /mcp would. */
  tools: PorticoServerDeps;
  toolCalls: ToolCallLog;
  sessions: SessionCodec;
  users: UserStore;
  settings: Settings;
}

const STATUS: Record<SpaceError["code"], number> = {
  invalid: 400,
  not_found: 404,
  forbidden: 403,
  not_declared: 403,
  needs_approval: 403,
  needs_confirmation: 409,
  space_changed: 409,
};

const MAX_ARGS_BYTES = 256 * 1024;

function fail(res: Response, err: unknown): void {
  if (err instanceof SpaceError) {
    res.status(STATUS[err.code]).json({ error: err.code, message: err.message });
    return;
  }
  console.error("space route error", err);
  res.status(500).json({ error: "internal" });
}

const slugOf = (req: Request): string => (req.params as Record<string, string>).slug ?? "";

/**
 * Spaces: `/api/spaces/*` for the portal (session + portal header on writes), and
 * `/s/:slug/raw`, the untrusted Space document. The portal page `/s/:slug` is the
 * trusted shell that frames it (served as part of the SPA).
 *
 * `POST /api/spaces/:slug/call` is the only way a Space reaches a tool. It re-checks
 * everything the shell checked (declared, approved, confirmed, current version) and
 * then runs the tool through runLoggedTool, as the viewer, logged as space:<slug>.
 */
export function registerSpaceRoutes(app: Express, deps: SpaceRouteDeps): void {
  const { spaces } = deps;
  const { requireUser, requirePortal } = portalGuards(deps);

  app.get("/api/spaces", async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    const q = req.query as Record<string, unknown>;
    const filter = q.filter === "mine" || q.filter === "shared" ? q.filter : "all";
    res.json({ spaces: await spaces.list(user, { filter, ...(typeof q.q === "string" ? { q: q.q } : {}) }) });
  });

  app.get("/api/spaces/:slug", async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user) return;
    try {
      res.json(await spaces.get(user, slugOf(req)));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post("/api/spaces/:slug/approve", async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user || !requirePortal(req, res)) return;
    try {
      const modes = (req.body as { modes?: unknown } | undefined)?.modes;
      await spaces.approve(user, slugOf(req), modes && typeof modes === "object" ? (modes as Record<string, unknown>) : {});
      res.json(await spaces.get(user, slugOf(req)));
    } catch (err) {
      fail(res, err);
    }
  });

  app.post("/api/spaces/:slug/favorite", async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user || !requirePortal(req, res)) return;
    try {
      await spaces.setFavorite(user, slugOf(req), (req.body as { on?: unknown } | undefined)?.on === true);
      res.json({ ok: true });
    } catch (err) {
      fail(res, err);
    }
  });

  app.post("/api/spaces/:slug/open", async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user || !requirePortal(req, res)) return;
    try {
      await spaces.recordOpen(user, slugOf(req));
      res.json({ ok: true });
    } catch (err) {
      fail(res, err);
    }
  });

  app.post("/api/spaces/:slug/delete", async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user || !requirePortal(req, res)) return;
    if (!(await spaces.remove(user, slugOf(req)))) {
      res.status(404).json({ error: "not_found" });
      return;
    }
    res.json({ ok: true });
  });

  app.post("/api/spaces/:slug/call", async (req: Request, res: Response) => {
    const user = await requireUser(req, res);
    if (!user || !requirePortal(req, res)) return;
    const body = (req.body ?? {}) as { tool?: unknown; args?: unknown; version?: unknown; confirmed?: unknown };
    const tool = typeof body.tool === "string" ? body.tool : "";
    const args = body.args && typeof body.args === "object" && !Array.isArray(body.args)
      ? (body.args as Record<string, unknown>) : {};
    if (Buffer.byteLength(JSON.stringify(args)) > MAX_ARGS_BYTES) {
      res.status(413).json({ error: "args_too_large" });
      return;
    }
    const slug = slugOf(req);
    try {
      await spaces.authorize(user, slug, tool, Number(body.version), body.confirmed === true);
      const result = await runLoggedTool(user, tool, args, deps.tools, { via: `space:${slug}`, log: deps.toolCalls });
      res.json({ result });
    } catch (err) {
      fail(res, err);
    }
  });

  // The untrusted Space document. Same defences as /visual/:id/raw: session-gated,
  // a top-level visit is bounced to the shell (so its script never runs on Portico's
  // real origin), and the CSP forbids any network egress.
  app.get("/s/:slug/raw", async (req: Request, res: Response) => {
    const slug = slugOf(req);
    if (req.get("sec-fetch-dest") === "document") {
      res.redirect(`/s/${encodeURIComponent(slug)}`);
      return;
    }
    const user = await currentUser(req, deps.sessions, deps.users);
    if (!user) {
      res.redirect(`/login?next=${encodeURIComponent(`/s/${slug}`)}`);
      return;
    }
    try {
      const html = await spaces.html(slug);
      res
        .status(200)
        .set("Content-Type", "text/html; charset=utf-8")
        .set("Content-Security-Policy", artifactCsp(deps.settings.baseUrl))
        .set("X-Content-Type-Options", "nosniff")
        .set("Referrer-Policy", "no-referrer")
        .set("Cache-Control", "private, no-store")
        .send(html);
    } catch (err) {
      if (err instanceof SpaceError && err.code === "not_found") {
        res.status(404).send("Not found");
        return;
      }
      fail(res, err);
    }
  });
}
