import type { Pool } from "pg";

/**
 * Idempotent schema creation, run at boot (mirrors jean's boot-time DDL). Holds
 * the full schema for every milestone so later adapters can assume their tables
 * exist: users, tokens, connections, oauth_state, artifacts.
 */
export async function ensureSchema(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      issuer      TEXT NOT NULL,
      subject     TEXT NOT NULL,
      email       TEXT,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (issuer, subject)
    );

    CREATE TABLE IF NOT EXISTS tokens (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash    TEXT NOT NULL UNIQUE,
      name          TEXT NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_used_at  TIMESTAMPTZ,
      revoked_at    TIMESTAMPTZ
    );

    ALTER TABLE tokens ADD COLUMN IF NOT EXISTS client_name TEXT;
    ALTER TABLE tokens ADD COLUMN IF NOT EXISTS client_version TEXT;

    CREATE TABLE IF NOT EXISTS connections (
      user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      upstream_id        TEXT NOT NULL,
      access_token_enc   TEXT NOT NULL,
      refresh_token_enc  TEXT,
      expires_at         TIMESTAMPTZ,
      scopes             TEXT[] NOT NULL DEFAULT '{}',
      status             TEXT NOT NULL DEFAULT 'active',
      connected_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, upstream_id)
    );

    CREATE TABLE IF NOT EXISTS oauth_state (
      state          TEXT PRIMARY KEY,
      user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      upstream_id    TEXT NOT NULL,
      pkce_verifier  TEXT NOT NULL,
      redirect       TEXT,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE IF NOT EXISTS artifacts (
      id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title          TEXT,
      storage_ref    TEXT NOT NULL,
      content_hash   TEXT NOT NULL,
      visibility     TEXT NOT NULL DEFAULT 'authenticated',
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at     TIMESTAMPTZ,
      revoked_at     TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS tool_calls (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      via          TEXT NOT NULL,
      tool         TEXT NOT NULL,
      app          TEXT NOT NULL,
      started_at   TIMESTAMPTZ NOT NULL,
      duration_ms  INT NOT NULL,
      status       TEXT NOT NULL,
      error_code   TEXT
    );
    CREATE INDEX IF NOT EXISTS tool_calls_user_started ON tool_calls (user_id, started_at DESC);

    CREATE TABLE IF NOT EXISTS spaces (
      id             UUID PRIMARY KEY,
      slug           TEXT NOT NULL UNIQUE,
      title          TEXT NOT NULL,
      description    TEXT NOT NULL DEFAULT '',
      owner_user_id  UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      version        INT NOT NULL,
      tools          TEXT[] NOT NULL DEFAULT '{}',
      storage_ref    TEXT NOT NULL,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      deleted_at     TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS space_versions (
      space_id     UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      version      INT NOT NULL,
      tools        TEXT[] NOT NULL,
      storage_ref  TEXT NOT NULL,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (space_id, version)
    );
    CREATE TABLE IF NOT EXISTS space_favorites (
      user_id   UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      space_id  UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      PRIMARY KEY (user_id, space_id)
    );
    CREATE TABLE IF NOT EXISTS space_opens (
      user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      space_id   UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      opened_at  TIMESTAMPTZ NOT NULL,
      PRIMARY KEY (user_id, space_id)
    );
    CREATE TABLE IF NOT EXISTS space_approvals (
      user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      space_id     UUID NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
      tool         TEXT NOT NULL,
      mode         TEXT NOT NULL CHECK (mode IN ('allow', 'ask')),
      approved_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, space_id, tool)
    );

    CREATE TABLE IF NOT EXISTS portico_migrations (
      name    TEXT PRIMARY KEY,
      ran_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    ALTER TABLE space_approvals ADD COLUMN IF NOT EXISTS approved_version INT NOT NULL DEFAULT 0;
  `);
}
