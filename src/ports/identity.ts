/** Identity ports: users, bearer tokens, and OIDC verification. */

/** A logged-in Portico identity, keyed by OIDC (issuer, subject). */
export interface User {
  id: string;
  issuer: string;
  subject: string;
  email: string | null;
  createdAt: Date;
}

/** Verified claims extracted from an OIDC id_token. */
export interface OidcClaims {
  issuer: string;
  subject: string;
  email: string | null;
  /** True when the IdP asserts the email address is verified. */
  emailVerified: boolean;
  /**
   * The organization this identity belongs to, used to enforce the allowed-domain
   * rule. For Google this is the Workspace domain (`hd`), falling back to the
   * email's domain for consumer accounts. Null when unknown.
   */
  workspace: string | null;
}

/** Persists users and resolves them from OIDC identity. */
export interface UserStore {
  upsertByIdentity(input: {
    issuer: string;
    subject: string;
    email: string | null;
  }): Promise<User>;
  getById(id: string): Promise<User | null>;
}

/** Metadata about an issued bearer token. The raw token is never recoverable. */
export interface TokenSummary {
  id: string;
  name: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  /** MCP `clientInfo` from the last `initialize` seen on this token (last writer wins). */
  clientName: string | null;
  clientVersion: string | null;
}

/** Issues and validates the opaque bearer tokens Jean presents on /mcp. */
export interface TokenStore {
  /** Returns the raw token (shown once) and its id, after persisting only its hash. */
  mint(userId: string, name: string): Promise<{ token: string; tokenId: string }>;
  /** Resolves a presented raw token to its user, or null if unknown/revoked. */
  resolve(rawToken: string): Promise<User | null>;
  /** Like `resolve`, but also says which token it was (for per-agent records). */
  resolveToken(rawToken: string): Promise<{ user: User; tokenId: string } | null>;
  /** Stores the MCP client's name/version on the token. */
  recordClient(tokenId: string, name: string, version: string | null): Promise<void>;
  /** Revokes one of the user's own tokens. False when unknown, not theirs, or already revoked. */
  revokeById(userId: string, tokenId: string): Promise<boolean>;
  /** Renames one of the user's own active tokens. False when unknown or not theirs. */
  rename(userId: string, tokenId: string, name: string): Promise<boolean>;
  /**
   * Revokes every token named "login" that was never used. Sign-in used to mint one
   * each time; it no longer does, so these are leftovers no client holds. Safe to
   * run at every boot. Returns how many were revoked.
   */
  revokeUnusedLoginTokens(): Promise<number>;
  revoke(rawToken: string): Promise<void>;
  /** Active tokens for a user — metadata only, since only hashes are stored. */
  listActive(userId: string): Promise<TokenSummary[]>;
  /** Revokes every active token for a user (used when regenerating). */
  revokeAllForUser(userId: string): Promise<void>;
}

/** Verifies an OIDC id_token's signature and core claims (Google adapter). */
export interface OidcVerifier {
  buildAuthorizationUrl(state: string, redirectUri: string): string;
  /** Exchanges an auth code and returns verified id_token claims. */
  exchangeCode(code: string, redirectUri: string): Promise<OidcClaims>;
}
