import { describe, it, expect, beforeEach } from "vitest";
import { InMemoryUserStore } from "./user-store.js";
import { InMemoryTokenStore } from "./token-store.js";

describe("InMemoryTokenStore", () => {
  let users: InMemoryUserStore;
  let tokens: InMemoryTokenStore;
  let userId: string;

  beforeEach(async () => {
    users = new InMemoryUserStore();
    tokens = new InMemoryTokenStore(users);
    const u = await users.upsertByIdentity({ issuer: "i", subject: "s", email: null });
    userId = u.id;
  });

  it("mints an portico-prefixed token that resolves to the user", async () => {
    const { token } = await tokens.mint(userId, "login");
    expect(token.startsWith("portico_")).toBe(true);
    const resolved = await tokens.resolve(token);
    expect(resolved?.id).toBe(userId);
  });

  it("returns null for an unknown token", async () => {
    expect(await tokens.resolve("portico_nope")).toBeNull();
  });

  it("stops resolving a revoked token", async () => {
    const { token } = await tokens.mint(userId, "login");
    await tokens.revoke(token);
    expect(await tokens.resolve(token)).toBeNull();
  });

  it("resolveToken returns user and token id", async () => {
    const { token } = await tokens.mint(userId, "login");
    const r = await tokens.resolveToken(token);
    expect(r?.user.id).toBe(userId);
    expect(r?.tokenId).toBe((await tokens.listActive(userId))[0]!.id);
  });

  it("recordClient shows on listActive, last writer wins", async () => {
    const { token } = await tokens.mint(userId, "login");
    const { tokenId } = (await tokens.resolveToken(token))!;
    await tokens.recordClient(tokenId, "claude-code", "2.1.0");
    await tokens.recordClient(tokenId, "jean", null);
    const [t] = await tokens.listActive(userId);
    expect(t).toMatchObject({ clientName: "jean", clientVersion: null });
  });

  it("revokeById refuses another user's token", async () => {
    const other = await users.upsertByIdentity({ issuer: "i", subject: "s2", email: null });
    const { token } = await tokens.mint(userId, "login");
    const { tokenId } = (await tokens.resolveToken(token))!;
    expect(await tokens.revokeById(other.id, tokenId)).toBe(false);
    expect(await tokens.resolveToken(token)).not.toBeNull();
  });

  it("revokeById revokes own token", async () => {
    const { token } = await tokens.mint(userId, "login");
    const { tokenId } = (await tokens.resolveToken(token))!;
    expect(await tokens.revokeById(userId, tokenId)).toBe(true);
    expect(await tokens.resolveToken(token)).toBeNull();
    expect(await tokens.revokeById(userId, tokenId)).toBe(false);
  });
});
