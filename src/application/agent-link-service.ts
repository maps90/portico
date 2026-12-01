import { randomBytes } from "node:crypto";
import type { SlackLinkRequest, SlackLinkStore, User, UserStore } from "../ports/identity.js";
import { DomainError, DomainForbiddenError } from "../domain/errors.js";

/** A link request older than this cannot be confirmed. */
export const LINK_REQUEST_TTL_MS = 30 * 60 * 1000;

export class LinkRequestInvalidError extends DomainError {
  constructor() {
    super("this link is invalid, already used, or expired", "link_request_invalid");
  }
}

export interface AgentLinkDeps {
  links: SlackLinkStore;
  users: UserStore;
  baseUrl: string;
  now?: () => Date;
}

/**
 * Lets an agent client (a Slack bot) act as the Slack user it is serving.
 *
 * The bot authenticates as itself (its client token) and names the Slack user of the
 * current turn. That Slack user maps to a Portico user only after the person has
 * confirmed the link in the portal, signed in with Google, and ONLY if their Google
 * email equals the email on their Slack profile. So a link URL that leaks into a
 * thread is useless to anyone else: they cannot sign in as the right email.
 *
 * What the bot is trusted with: naming the Slack user it is serving. A compromised bot
 * can act as any Slack user who has linked -- the same blast radius as holding every
 * linked user's token, which is what this replaces.
 */
export class AgentLinkService {
  private readonly now: () => Date;

  constructor(private readonly deps: AgentLinkDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  /** The Portico user linked to this Slack user for this client, if any. */
  async resolve(client: string, slackUserId: string): Promise<User | null> {
    const userId = await this.deps.links.get(client, slackUserId);
    return userId ? this.deps.users.getById(userId) : null;
  }

  /** Starts a link; returns the URL the Slack user must open. */
  async requestLink(client: string, slackUserId: string, slackEmail: string): Promise<{ url: string }> {
    const code = randomBytes(24).toString("base64url");
    await this.deps.links.putRequest({
      code,
      client,
      slackUserId,
      slackEmail: slackEmail.trim().toLowerCase(),
      createdAt: this.now(),
    });
    return { url: `${this.deps.baseUrl}/link/slack/${code}` };
  }

  /** The pending request behind a code, for the confirm page. */
  async pending(code: string): Promise<SlackLinkRequest> {
    const req = await this.deps.links.peekRequest(code);
    if (!req || this.expired(req)) throw new LinkRequestInvalidError();
    return req;
  }

  /**
   * Completes a link for the signed-in user. The request is consumed even when the
   * email does not match, so a code cannot be retried by someone else.
   */
  async confirm(code: string, user: User): Promise<SlackLinkRequest> {
    const req = await this.deps.links.takeRequest(code);
    if (!req || this.expired(req)) throw new LinkRequestInvalidError();
    const email = (user.email ?? "").trim().toLowerCase();
    if (!email || email !== req.slackEmail) {
      throw new DomainForbiddenError(
        `this link is for ${req.slackEmail}; you are signed in as ${email || "an account with no email"}`,
      );
    }
    await this.deps.links.put(req.client, req.slackUserId, user.id);
    return req;
  }

  private expired(req: SlackLinkRequest): boolean {
    return this.now().getTime() - req.createdAt.getTime() > LINK_REQUEST_TTL_MS;
  }
}
