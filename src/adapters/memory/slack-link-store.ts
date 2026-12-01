import type { SlackLinkRequest, SlackLinkStore } from "../../ports/identity.js";

/** In-memory SlackLinkStore for tests and throwaway dev. */
export class InMemorySlackLinkStore implements SlackLinkStore {
  private readonly links = new Map<string, string>();
  private readonly requests = new Map<string, SlackLinkRequest>();

  async get(client: string, slackUserId: string): Promise<string | null> {
    return this.links.get(`${client}\u0000${slackUserId}`) ?? null;
  }

  async put(client: string, slackUserId: string, userId: string): Promise<void> {
    this.links.set(`${client}\u0000${slackUserId}`, userId);
  }

  async putRequest(req: SlackLinkRequest): Promise<void> {
    this.requests.set(req.code, req);
  }

  async peekRequest(code: string): Promise<SlackLinkRequest | null> {
    return this.requests.get(code) ?? null;
  }

  async takeRequest(code: string): Promise<SlackLinkRequest | null> {
    const found = this.requests.get(code) ?? null;
    if (found) this.requests.delete(code);
    return found;
  }
}
