import type { Express, Request, Response } from "express";
import type { UserStore } from "../../ports/identity.js";
import type { SessionCodec } from "../../adapters/session/cookie.js";
import type { AgentLinkService } from "../../application/agent-link-service.js";
import { DomainError, DomainForbiddenError } from "../../domain/errors.js";
import { escapeHtml, page } from "./html.js";
import { currentUser } from "./session.js";

export interface LinkRouteDeps {
  agentLinks: AgentLinkService;
  sessions: SessionCodec;
  users: UserStore;
  baseUrl: string;
}

/**
 * `/link/slack/:code` -- where a Slack user confirms that a bot may act as them.
 *
 * GET shows who is linking what; POST does it. Linking on GET would let a link
 * unfurler or prefetcher complete it. The POST is protected the usual way: the session
 * cookie is SameSite=Lax (not sent on a cross-site POST) and the Origin must be ours.
 */
export function registerLinkRoutes(app: Express, deps: LinkRouteDeps): void {
  const { agentLinks, sessions, users, baseUrl } = deps;
  const path = (code: string) => `/link/slack/${encodeURIComponent(code)}`;

  const fail = (res: Response, err: unknown) => {
    if (err instanceof DomainForbiddenError) {
      res.status(403).send(page("Cannot link", `<h1>Cannot link</h1><p>${escapeHtml(err.message)}</p>`));
      return;
    }
    if (err instanceof DomainError) {
      res
        .status(410)
        .send(page("Link expired", `<h1>Link expired</h1><p>${escapeHtml(err.message)}. Ask the bot again for a new one.</p>`));
      return;
    }
    console.error("slack link error", err);
    res.status(500).send(page("Error", "<h1>Something went wrong</h1>"));
  };

  app.get("/link/slack/:code", async (req: Request, res: Response) => {
    const code = (req.params as Record<string, string>).code ?? "";
    const user = await currentUser(req, sessions, users);
    if (!user) {
      res.redirect(`/login?next=${encodeURIComponent(path(code))}`);
      return;
    }
    try {
      const pending = await agentLinks.pending(code);
      res
        .status(200)
        .set("Cache-Control", "private, no-store")
        .set("Referrer-Policy", "no-referrer")
        .send(
          page(
            "Link Slack",
            `<h1>Let ${escapeHtml(pending.client)} act as you?</h1>
<p>The Slack bot <b>${escapeHtml(pending.client)}</b> will use your Portico connections
(Jira, Google, Superset, …) when <b>you</b> ask it something in Slack.</p>
<p class="muted">Slack account: ${escapeHtml(pending.slackEmail)} · signed in as
${escapeHtml(user.email ?? "unknown")}</p>
<form method="post" action="${escapeHtml(path(code))}">
  <button type="submit" style="background:#1570ef;color:#fff;border:0;padding:.6rem 1rem;border-radius:8px">Link my account</button>
</form>`,
          ),
        );
    } catch (err) {
      fail(res, err);
    }
  });

  app.post("/link/slack/:code", async (req: Request, res: Response) => {
    const code = (req.params as Record<string, string>).code ?? "";
    if (req.get("origin") !== baseUrl) {
      res.status(403).send(page("Cannot link", "<h1>Cannot link</h1><p>Request did not come from this site.</p>"));
      return;
    }
    const user = await currentUser(req, sessions, users);
    if (!user) {
      res.redirect(`/login?next=${encodeURIComponent(path(code))}`);
      return;
    }
    try {
      const linked = await agentLinks.confirm(code, user);
      res
        .status(200)
        .send(
          page(
            "Linked",
            `<h1>Linked</h1><p>${escapeHtml(linked.client)} now acts as you in Slack. Go back to Slack and ask again.</p>`,
          ),
        );
    } catch (err) {
      fail(res, err);
    }
  });
}
