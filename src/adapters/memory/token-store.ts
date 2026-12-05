import { randomUUID } from "node:crypto";
import type { TokenStore, TokenSummary, User, UserStore } from "../../ports/identity.js";
import { generateBearerToken, hashToken } from "../crypto/tokens.js";

interface TokenRow {
  id: string;
  userId: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revoked: boolean;
  clientName: string | null;
  clientVersion: string | null;
}

export const clip = (v: string | null, n: number): string | null => (v === null ? null : v.slice(0, n));

/**
 * In-memory TokenStore. Persists only token hashes (like the Postgres adapter),
 * and resolves a presented token back to its user via the injected UserStore.
 */
export class InMemoryTokenStore implements TokenStore {
  private readonly byHash = new Map<string, TokenRow>();

  constructor(private readonly users: UserStore) {}

  async mint(userId: string, name: string): Promise<{ token: string; tokenId: string }> {
    const token = generateBearerToken();
    const id = randomUUID();
    this.byHash.set(hashToken(token), {
      id,
      userId,
      name,
      createdAt: new Date(),
      lastUsedAt: null,
      revoked: false,
      clientName: null,
      clientVersion: null,
    });
    return { token, tokenId: id };
  }

  async resolve(rawToken: string): Promise<User | null> {
    return (await this.resolveToken(rawToken))?.user ?? null;
  }

  async resolveToken(rawToken: string): Promise<{ user: User; tokenId: string } | null> {
    const row = this.byHash.get(hashToken(rawToken));
    if (!row || row.revoked) return null;
    row.lastUsedAt = new Date();
    const user = await this.users.getById(row.userId);
    return user ? { user, tokenId: row.id } : null;
  }

  async recordClient(tokenId: string, name: string, version: string | null): Promise<void> {
    const row = [...this.byHash.values()].find((r) => r.id === tokenId);
    if (!row) return;
    row.clientName = clip(name, 100);
    row.clientVersion = clip(version, 40);
  }

  async revokeById(userId: string, tokenId: string): Promise<boolean> {
    const row = [...this.byHash.values()].find((r) => r.id === tokenId);
    if (!row || row.userId !== userId || row.revoked) return false;
    row.revoked = true;
    return true;
  }

  async rename(userId: string, tokenId: string, name: string): Promise<boolean> {
    const row = [...this.byHash.values()].find((r) => r.id === tokenId);
    if (!row || row.userId !== userId || row.revoked) return false;
    row.name = name;
    return true;
  }

  async revokeUnusedLoginTokens(): Promise<number> {
    let n = 0;
    for (const row of this.byHash.values()) {
      if (!row.revoked && row.name === "login" && row.lastUsedAt === null) {
        row.revoked = true;
        n++;
      }
    }
    return n;
  }

  async revoke(rawToken: string): Promise<void> {
    const row = this.byHash.get(hashToken(rawToken));
    if (row) row.revoked = true;
  }

  async listActive(userId: string): Promise<TokenSummary[]> {
    return [...this.byHash.values()]
      .filter((r) => r.userId === userId && !r.revoked)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((r) => ({
        id: r.id,
        name: r.name,
        createdAt: r.createdAt,
        lastUsedAt: r.lastUsedAt,
        clientName: r.clientName,
        clientVersion: r.clientVersion,
      }));
  }

  async revokeAllForUser(userId: string): Promise<void> {
    for (const row of this.byHash.values()) {
      if (row.userId === userId) row.revoked = true;
    }
  }
}
