import { describe, it, expect, beforeAll } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import { createLocalJWKSet, jwtVerify, decodeProtectedHeader } from "jose";
import { InternalJwtSigner } from "./internal-jwt.js";

const pem = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" }).toString();

describe("InternalJwtSigner", () => {
  let signer: InternalJwtSigner;
  beforeAll(async () => {
    // Accept the literal "\n" form a single-line env var / Vault value often has.
    signer = await InternalJwtSigner.fromPem(pem.replace(/\n/g, "\\n"), "https://portico.okadoc.net");
  });

  it("signs a 5-minute RS256 token for the user's email, verifiable with the JWKS", async () => {
    const token = await signer.sign("Dimas@Okadoc.com", "grafana");
    const { payload } = await jwtVerify(token, createLocalJWKSet(signer.jwks()), {
      issuer: "https://portico.okadoc.net",
      audience: "grafana",
    });
    expect(payload).toMatchObject({ sub: "dimas@okadoc.com", email: "dimas@okadoc.com", username: "dimas@okadoc.com" });
    expect(payload.exp! - payload.iat!).toBe(300);
    expect(decodeProtectedHeader(token)).toMatchObject({ alg: "RS256", kid: signer.jwks().keys[0]!.kid });
  });

  it("a grafana token is rejected by an audience=superset verifier", async () => {
    const token = await signer.sign("a@okadoc.com", "grafana");
    await expect(
      jwtVerify(token, createLocalJWKSet(signer.jwks()), { audience: "superset" }),
    ).rejects.toThrow();
  });

  it("the JWKS holds only public key members", () => {
    const [key] = signer.jwks().keys;
    expect(key).toMatchObject({ kty: "RSA", alg: "RS256", use: "sig" });
    for (const priv of ["d", "p", "q", "dp", "dq", "qi"]) expect(key).not.toHaveProperty(priv);
  });
});
