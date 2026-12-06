import type { Connection, ConnectionVault } from "../ports/connections.js";
import type { UpstreamOAuthClient } from "../ports/oauth.js";
import type { Registry } from "../domain/upstream.js";
import type { UserStore } from "../ports/identity.js";
import { InternalJwtSigner } from "../adapters/crypto/internal-jwt.js";

export interface AccessDeps {
  vault: ConnectionVault;
  oauthClient: UpstreamOAuthClient;
  registry: Registry;
  /** Refresh this many ms before expiry. */
  skewMs?: number;
  /** Needed for portico-jwt apps: the viewer's email goes into the token. */
  users?: UserStore;
  signer?: () => Promise<InternalJwtSigner | null>;
}

/**
 * Provides a fresh access token for (user, upstream): returns the active
 * connection, refreshing it first if it is near/after expiry. On refresh failure
 * (or a non-active / non-refreshable connection) it marks the connection expired
 * and returns null, so the caller can prompt a re-connect.
 */
export class AccessTokenProvider {
  private readonly skewMs: number;
  constructor(private readonly deps: AccessDeps) {
    this.skewMs = deps.skewMs ?? 60_000;
  }

  async getFresh(userId: string, upstreamId: string): Promise<Connection | null> {
    const entry = this.deps.registry.get(upstreamId);
    // Allowlisted apps: no credential at all for someone off the list, whatever the app's kind.
    if (entry && (entry.requiresAllowlist || (entry.allowedEmails?.length ?? 0) > 0)) {
      const user = await this.deps.users?.getById(userId);
      if (!this.deps.registry.allows(upstreamId, user?.email)) return null;
    }
    if (entry?.auth === "static" || entry?.auth === "portico-jwt") {
      return this.builtIn(userId, upstreamId);
    }
    const conn = await this.deps.vault.get(userId, upstreamId);
    if (!conn || conn.status !== "active") return null;

    const expiringSoon =
      conn.expiresAt !== null && conn.expiresAt.getTime() - Date.now() <= this.skewMs;
    if (!expiringSoon) return conn;

    if (!entry || !conn.refreshToken) {
      await this.markExpired(conn);
      return null;
    }

    try {
      const tokens = await this.deps.oauthClient.refresh(entry, conn.refreshToken);
      const refreshed: Connection = {
        ...conn,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken ?? conn.refreshToken,
        expiresAt: tokens.expiresAt,
        scopes: tokens.scopes.length ? tokens.scopes : conn.scopes,
        status: "active",
      };
      await this.deps.vault.put(refreshed);
      return refreshed;
    } catch {
      await this.markExpired(conn);
      return null;
    }
  }

  /**
   * Built-in apps have no stored grant: the credential is made per call. A synthetic
   * active connection keeps every caller (builtin tools, proxy) unchanged.
   */
  private async builtIn(userId: string, upstreamId: string): Promise<Connection | null> {
    const entry = this.deps.registry.get(upstreamId)!;
    if (!this.deps.registry.isConfigured(upstreamId)) return null;
    const synthetic = (accessToken: string, expiresAt: Date | null): Connection => ({
      userId, upstreamId, accessToken, refreshToken: null, expiresAt, scopes: [], status: "active",
    });
    if (entry.auth === "static") return synthetic(entry.staticToken!, null);

    const signer = await this.deps.signer?.();
    const user = await this.deps.users?.getById(userId);
    if (!signer || !user?.email) return null;
    const token = await signer.sign(user.email, upstreamId);
    return synthetic(token, new Date(Date.now() + InternalJwtSigner.ttlSeconds * 1000));
  }

  private async markExpired(conn: Connection): Promise<void> {
    await this.deps.vault.put({ ...conn, status: "expired" });
  }
}
