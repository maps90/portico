import { createPrivateKey, createPublicKey, type KeyObject } from "node:crypto";
import { SignJWT, exportJWK, calculateJwkThumbprint, type JWK } from "jose";

const TTL_SECONDS = 300;

/**
 * Signs short-lived identity tokens Portico hands to internal services (Grafana
 * `auth.jwt`, Superset's MCP JWT auth) so each call runs as the viewer, not as a
 * shared account. RS256; the services fetch the public key from
 * `GET /.well-known/jwks.json`. `aud` binds a token to one service, so a Grafana
 * token is useless at Superset.
 */
export class InternalJwtSigner {
  private constructor(
    private readonly key: KeyObject,
    private readonly issuer: string,
    private readonly publicJwk: JWK,
  ) {}

  /** `pem` is PKCS#8; a single-line value with literal "\n" (env, Vault) is accepted. */
  static async fromPem(pem: string, issuer: string): Promise<InternalJwtSigner> {
    const key = createPrivateKey(pem.includes("\\n") ? pem.replace(/\\n/g, "\n") : pem);
    const pub = await exportJWK(createPublicKey(key));
    const jwk: JWK = { kty: pub.kty, n: pub.n, e: pub.e, alg: "RS256", use: "sig" };
    jwk.kid = await calculateJwkThumbprint(jwk);
    return new InternalJwtSigner(key, issuer, jwk);
  }

  async sign(email: string, audience: string): Promise<string> {
    const who = email.trim().toLowerCase();
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ email: who, username: who })
      .setProtectedHeader({ alg: "RS256", kid: this.publicJwk.kid! })
      .setSubject(who)
      .setIssuer(this.issuer)
      .setAudience(audience)
      .setIssuedAt(now)
      .setExpirationTime(now + TTL_SECONDS)
      .sign(this.key);
  }

  /** Public key set. Never includes private members (only kty/n/e/alg/use/kid are copied). */
  jwks(): { keys: JWK[] } {
    return { keys: [{ ...this.publicJwk }] };
  }

  /** Lifetime of every token, for callers that cache a credential's expiry. */
  static readonly ttlSeconds = TTL_SECONDS;
}
