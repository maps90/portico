import { SpacesService } from "../../application/spaces-service.js";
import { registerSpaceRoutes } from "./space-routes.js";
import { createGrafanaProvider } from "../../adapters/builtin/grafana/index.js";
import { InternalJwtSigner } from "../../adapters/crypto/internal-jwt.js";
import { figmaProvider } from "../../adapters/builtin/figma/index.js";
import { TOOL_ALIASES } from "../../adapters/builtin/aliases.js";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express, type Request, type Response } from "express";
import type { Pool } from "pg";
import type { Settings } from "../../config.js";
import type { OidcVerifier } from "../../ports/identity.js";
import type { UpstreamOAuthClient } from "../../ports/oauth.js";
import type { UpstreamGateway } from "../../ports/upstream.js";
import { GoogleOidcVerifier } from "../../adapters/oidc/google.js";
import { buildStores, type Stores } from "../../adapters/stores.js";
import { buildRegistry } from "../../adapters/registry/default-registry.js";
import { SessionCodec } from "../../adapters/session/cookie.js";
import { FetchUpstreamOAuthClient } from "../../adapters/upstream/oauth-client.js";
import { McpUpstreamGateway } from "../../adapters/upstream/mcp-gateway.js";
import { jiraProvider } from "../../adapters/builtin/jira/index.js";
import { googleDocsProvider } from "../../adapters/builtin/google-docs/index.js";
import { googleDriveProvider } from "../../adapters/builtin/google-drive/index.js";
import { googleSheetsProvider } from "../../adapters/builtin/google-sheets/index.js";
import { googleSlidesProvider } from "../../adapters/builtin/google-slides/index.js";
import { googleCalendarProvider } from "../../adapters/builtin/google-calendar/index.js";
import { createSlackProvider } from "../../adapters/builtin/slack/index.js";
import { IdentityService } from "../../application/identity-service.js";
import { ConnectionsService } from "../../application/connections-service.js";
import { LinkingService } from "../../application/linking-service.js";
import { AccessTokenProvider } from "../../application/access.js";
import { ProxyService } from "../../application/proxy-service.js";
import { BuiltinToolsService } from "../../application/builtin-tools-service.js";
import { bearerRestClient, headerRestClient } from "../../adapters/http/rest-client.js";
import { ArtifactsService } from "../../application/artifacts-service.js";
import { AppsService } from "../../application/apps-service.js";
import type { ToolCallLog } from "../../ports/activity.js";
import { registerHealth } from "./health.js";
import { registerIdentityRoutes } from "./identity-routes.js";
import { registerConnectRoutes } from "./connect-routes.js";
import { registerArtifactRoutes } from "./artifact-routes.js";
import { registerApiRoutes } from "./api-routes.js";
import { registerMcpRoute } from "./mcp-routes.js";
import { page } from "./html.js";

export interface Dependencies {
  settings: Settings;
  /** Null selects in-memory stores (single-process dev / tests). */
  pool: Pool | null;
  /** Adapter overrides for tests (e.g. a fake upstream OAuth client / OIDC). */
  overrides?: {
    oauthClient?: UpstreamOAuthClient;
    oidc?: OidcVerifier;
    gateway?: UpstreamGateway;
  };
  /** Built portal directory; defaults to `web/dist`. Tests point it at a temp dir. */
  webDist?: string;
}

/** The fully wired application, exposed so integration tests can reuse it. */
export interface BuiltApp {
  app: Express;
  stores: Stores;
  identity: IdentityService;
  connections: ConnectionsService;
  linking: LinkingService;
  proxy: ProxyService;
  artifacts: ArtifactsService;
  apps: AppsService;
  spaces: SpacesService;
  sessions: SessionCodec;
}

/** Built portal assets (`web/dist`), reached the same way from `src/` and `dist/`. */
const WEB_DIST = resolve(dirname(fileURLToPath(import.meta.url)), "../../../web/dist");

/** Vendored browser libs for published visuals. Resolved the same way from `src/` and `dist/`. */
const VENDOR_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../vendor");

/**
 * Composition root. Builds concrete adapters, injects them into application
 * services, and mounts the interface layer: health, identity (`/login`,
 * `/auth/google/callback`), upstream linking (`/connect/*`), visuals (`/visual/:id`),
 * the portal's `/api/*` surface, the portal itself, and the `/mcp` Streamable
 * HTTP endpoint.
 */
export function buildApp(deps: Dependencies): BuiltApp {
  const { settings, pool } = deps;

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "8mb" }));

  // --- adapters ---
  const oidc =
    deps.overrides?.oidc ??
    new GoogleOidcVerifier({
      clientId: settings.google.clientId,
      clientSecret: settings.google.clientSecret,
      allowedDomains: settings.allowedDomains,
    });
  const oauthClient = deps.overrides?.oauthClient ?? new FetchUpstreamOAuthClient();
  const gateway = deps.overrides?.gateway ?? new McpUpstreamGateway();
  const stores = buildStores(pool, {
    encryptionKey: settings.encryptionKey,
    artifact: settings.artifact,
  });
  const sessions = new SessionCodec(settings.sessionSecret);
  const registry = buildRegistry(process.env);

  // Signs per-user tokens for built-in apps. Built once; a bad key logs and leaves
  // those apps without credentials rather than crashing the gateway.
  const signer: Promise<InternalJwtSigner | null> = settings.internalJwtPrivateKey
    ? InternalJwtSigner.fromPem(settings.internalJwtPrivateKey, settings.baseUrl).catch((err) => {
        console.error("PORTICO_INTERNAL_JWT_PRIVATE_KEY is unusable; Grafana/Superset stay off", err);
        return null;
      })
    : Promise.resolve(null);

  // --- application services ---
  const identity = new IdentityService({
    oidc,
    users: stores.users,
    tokens: stores.tokens,
    allowedDomains: settings.allowedDomains,
  });
  const connections = new ConnectionsService({
    registry,
    vault: stores.vault,
    baseUrl: settings.baseUrl,
  });
  const linking = new LinkingService({
    registry,
    vault: stores.vault,
    oauthState: stores.oauthState,
    oauthClient,
    baseUrl: settings.baseUrl,
  });
  const access = new AccessTokenProvider({
    vault: stores.vault,
    oauthClient,
    registry,
    users: stores.users,
    signer: () => signer,
  });
  const proxy = new ProxyService({
    registry,
    vault: stores.vault,
    access,
    gateway,
    baseUrl: settings.baseUrl,
  });
  const builtinProviders = [
    jiraProvider, googleDocsProvider, googleDriveProvider, googleSheetsProvider, googleSlidesProvider,
    googleCalendarProvider, createSlackProvider(settings.slack), figmaProvider,
    createGrafanaProvider(registry.get("grafana")?.apiUrl ?? ""),
  ];
  const builtin = new BuiltinToolsService({
    providers: builtinProviders,
    access,
    makeHttp: (token, upstreamId) => {
      const header = registry.get(upstreamId)?.authHeader;
      return header ? headerRestClient(header, token) : bearerRestClient(token);
    },
    baseUrl: settings.baseUrl,
    aliases: TOOL_ALIASES,
    registry,
  });
  const artifacts = new ArtifactsService({
    store: stores.artifactStore,
    meta: stores.artifactMeta,
    baseUrl: settings.baseUrl,
  });

  const apps = new AppsService({ registry, connections, builtin, proxy });
  const knownPrefixes = new Set([
    ...registry.list().map((e) => e.toolPrefix),
    ...builtinProviders.map((p) => p.toolPrefix),
  ]);
  const spaces = new SpacesService({
    store: stores.spaces,
    blobs: stores.artifactStore,
    users: stores.users,
    knownPrefixes: () => knownPrefixes,
    baseUrl: settings.baseUrl,
  });

  // --- interface ---
  registerHealth(app, pool);
  // Public: Grafana and Superset fetch this to verify Portico's per-user tokens.
  app.get("/.well-known/jwks.json", async (_req: Request, res: Response) => {
    const s = await signer;
    res.set("cache-control", "public, max-age=300").json(s ? s.jwks() : { keys: [] });
  });
  registerIdentityRoutes(app, { identity, sessions, settings });
  registerConnectRoutes(app, { linking, sessions, users: stores.users, settings });
  registerArtifactRoutes(app, {
    artifacts,
    sessions,
    users: stores.users,
    baseUrl: settings.baseUrl,
  });
  registerApiRoutes(app, {
    identity,
    connections,
    apps,
    toolCalls: stores.toolCalls,
    sessions,
    users: stores.users,
    tokens: stores.tokens,
    settings,
  });
  registerMcpRoute(app, {
    tokens: stores.tokens,
    toolCalls: stores.toolCalls,
    connections,
    proxy,
    builtin,
    artifacts,
    spaces,
    baseUrl: settings.baseUrl,
  });
  registerSpaceRoutes(app, {
    spaces,
    tools: { connections, proxy, builtin, artifacts, spaces },
    toolCalls: stores.toolCalls,
    sessions,
    users: stores.users,
    settings,
  });
  // Vendored chart libraries for published visuals. Public on purpose: these are
  // open-source bundles holding nothing secret, and gating them would couple asset
  // loading to a session cookie reaching an opaque-origin iframe. Served from their own
  // directory rather than `web/dist` so `make dev` — which never builds the portal —
  // can still render a chart.
  app.use(
    "/vendor",
    express.static(VENDOR_DIR, {
      immutable: true,
      maxAge: "1y",
      index: false,
      fallthrough: false,
    }),
  );
  registerPortal(app, deps.webDist ?? WEB_DIST);

  return { app, stores, identity, connections, linking, proxy, artifacts, apps, spaces, sessions };
}

/** Client-side routes of the portal SPA; each serves index.html. */
export const PORTAL_ROUTES = ["/", "/apps", "/apps/:id", "/agents", "/activity", "/spaces", "/s/:slug"];

/**
 * Serves the built portal SPA: `index.html` for every route in PORTAL_ROUTES, and
 * the rest of the build as static assets. Only those routes fall back to the SPA, so
 * `/api/*`, `/visual/*` and `/mcp` keep their own 404s. Under `make dev` the Vite
 * server hosts the portal and proxies the API back here, so an unbuilt dist only
 * affects `make run` — and then it says so instead of 404ing.
 */
function registerPortal(app: Express, webDist: string): void {
  const built = existsSync(resolve(webDist, "index.html"));
  if (built) app.use(express.static(webDist, { index: false }));

  app.get(PORTAL_ROUTES, (_req: Request, res: Response) => {
    if (!built) {
      res
        .status(503)
        .send(
          page(
            "Portal not built",
            "<h1>Portal not built</h1><p>Run <code>make build</code>, or <code>make dev</code> for hot reload.</p>",
          ),
        );
      return;
    }
    // Sent relative to a root, not as an absolute path: `send` refuses any path with
    // a dot-segment in it, so an absolute send breaks whenever the app is deployed
    // under a directory like `.claude/` or `/home/user/.local/…`. Only "index.html"
    // is checked against that rule this way.
    res.sendFile("index.html", { root: webDist });
  });
}

/**
 * Deletes Activity older than `days`, once now and then every 24 h. The timer is
 * unref'd so it never keeps the process alive. Returns a stop function.
 */
export function startActivityPruner(log: ToolCallLog, days = 30): () => void {
  const run = () => {
    log
      .prune(new Date(Date.now() - days * 86_400_000))
      .catch((err) => console.warn("activity prune failed", err));
  };
  run();
  const timer = setInterval(run, 86_400_000);
  timer.unref();
  return () => clearInterval(timer);
}

/** Convenience for the process entry point, which only needs the Express app. */
export function createApp(deps: Dependencies): Express {
  return buildApp(deps).app;
}
