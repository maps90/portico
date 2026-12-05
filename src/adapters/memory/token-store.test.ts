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

  it("revokeUnusedLoginTokens revokes only never-used 'login' tokens", async () => {
    const unused = await tokens.mint(userId, "login");
    const used = await tokens.mint(userId, "login");
    await tokens.resolveToken(used.token);
    const named = await tokens.mint(userId, "Jean");
    const rotated = await tokens.mint(userId, "portal");
    expect(await tokens.revokeUnusedLoginTokens()).toBe(1);
    expect(await tokens.resolve(unused.token)).toBeNull();
    for (const t of [used, named, rotated]) expect(await tokens.resolve(t.token)).not.toBeNull();
  });

  it("rename changes only the owner's token name", async () => {
    const other = await users.upsertByIdentity({ issuer: "i", subject: "s3", email: null });
    const { tokenId } = await tokens.mint(userId, "login");
    expect(await tokens.rename(other.id, tokenId, "x")).toBe(false);
    expect(await tokens.rename(userId, tokenId, "Claude Code laptop")).toBe(true);
    expect((await tokens.listActive(userId))[0]!.name).toBe("Claude Code laptop");
  });
});
