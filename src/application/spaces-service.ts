import { randomUUID } from "node:crypto";
import type { ArtifactStore } from "../ports/artifacts.js";
import type { User, UserStore } from "../ports/identity.js";
import type { ApprovalMode, Space, SpaceStore } from "../ports/spaces.js";
import { classifyTool, parseTool } from "../domain/tool-names.js";

export type SpaceErrorCode =
  | "invalid"
  | "not_found"
  | "forbidden"
  | "not_declared"
  | "needs_approval"
  | "needs_confirmation"
  | "space_changed";

/** A refusal with a stable code the API maps to a status. */
export class SpaceError extends Error {
  constructor(public readonly code: SpaceErrorCode, message: string) {
    super(message);
  }
}

export interface SpacesDeps {
  store: SpaceStore;
  blobs: ArtifactStore;
  users: UserStore;
  /** Tool prefixes Portico serves (registry + builtin providers): a Space may only declare these. */
  knownPrefixes: () => Set<string>;
  baseUrl: string;
  now?: () => Date;
}

export interface PublishInput {
  slug?: string;
  title: string;
  description?: string;
  html: string;
  tools: string[];
}

export interface UpdateInput {
  html?: string;
  title?: string;
  description?: string;
  tools?: string[];
}

export interface SpaceCard {
  slug: string;
  title: string;
  description: string;
  ownerEmail: string | null;
  mine: boolean;
  createdAt: Date;
  updatedAt: Date;
  isNew: boolean;
  favorites: number;
  favorited: boolean;
  lastOpenedAt: Date | null;
}

export interface SpaceTool {
  name: string;
  app: string;
  access: "read" | "write";
  /** The viewer's approval for the CURRENT version, or null when they must approve. */
  mode: ApprovalMode | null;
  /** What they chose for an earlier version, to pre-fill the screen; null if never. */
  previousMode: ApprovalMode | null;
}

export interface SpaceDetail extends SpaceCard {
  version: number;
  tools: SpaceTool[];
  /** True when any declared tool has no approval from this viewer yet. */
  needsApproval: boolean;
}

const MAX_TOOLS = 50;
const MAX_HTML = 2 * 1024 * 1024;
const NEW_FOR_MS = 3 * 86_400_000;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/;
const CONTENT_TYPE = "text/html; charset=utf-8";

const slugify = (title: string): string =>
  title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "space";

/**
 * Spaces use-cases. Every rule a Space call must pass lives in `authorize`, and the
 * HTTP layer calls it on every request: the trusted shell checks the same things, but
 * the server never relies on it.
 */
export class SpacesService {
  constructor(private readonly deps: SpacesDeps) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  url(slug: string): string {
    return `${this.deps.baseUrl}/s/${slug}`;
  }

  private validTools(tools: unknown): string[] {
    if (!Array.isArray(tools)) throw new SpaceError("invalid", "tools must be a list of tool names");
    const list = [...new Set(tools.map(String))];
    if (list.length > MAX_TOOLS) throw new SpaceError("invalid", `A Space may declare at most ${MAX_TOOLS} tools`);
    const known = this.deps.knownPrefixes();
    for (const name of list) {
      const parsed = parseTool(name);
      if (!parsed) throw new SpaceError("invalid", `'${name}' is not a namespaced tool name (app__tool)`);
      if (parsed.prefix === "portico") {
        throw new SpaceError("invalid", `Spaces cannot call portico__* management tools ('${name}')`);
      }
      if (!known.has(parsed.prefix)) throw new SpaceError("invalid", `'${name}': unknown app '${parsed.prefix}'`);
    }
    return list;
  }

  private validHtml(html: unknown): string {
    if (typeof html !== "string" || !html.trim()) throw new SpaceError("invalid", "html is required");
    if (Buffer.byteLength(html) > MAX_HTML) throw new SpaceError("invalid", "html is larger than 2 MB");
    return html;
  }

  private validTitle(title: unknown): string {
    const t = typeof title === "string" ? title.trim() : "";
    if (!t || t.length > 120) throw new SpaceError("invalid", "title is required (at most 120 characters)");
    return t;
  }

  private async freeSlug(base: string): Promise<string> {
    if (!(await this.deps.store.slugTaken(base))) return base;
    for (let n = 2; ; n++) {
      const candidate = `${base.slice(0, 56)}-${n}`;
      if (!(await this.deps.store.slugTaken(candidate))) return candidate;
    }
  }

  private async load(slug: string): Promise<Space> {
    const space = await this.deps.store.getBySlug(slug);
    if (!space) throw new SpaceError("not_found", `No Space '${slug}'`);
    return space;
  }

  private async putHtml(spaceId: string, version: number, html: string): Promise<string> {
    const ref = `spaces/${spaceId}/v${version}.html`;
    await this.deps.blobs.put(ref, Buffer.from(html, "utf8"), CONTENT_TYPE);
    return ref;
  }

  async publish(user: User, input: PublishInput): Promise<{ slug: string; url: string; version: number }> {
    const title = this.validTitle(input.title);
    const html = this.validHtml(input.html);
    const tools = this.validTools(input.tools ?? []);
    if (input.slug !== undefined && !SLUG.test(input.slug)) {
      throw new SpaceError("invalid", "slug must be 3–60 characters of a-z, 0-9 and '-'");
    }
    const slug = await this.freeSlug(input.slug ?? slugify(title));
    const id = randomUUID();
    const now = this.now();
    await this.deps.store.save({
      id, slug, title,
      description: (input.description ?? "").trim().slice(0, 500),
      ownerUserId: user.id,
      version: 1,
      tools,
      storageRef: await this.putHtml(id, 1, html),
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    });
    return { slug, url: this.url(slug), version: 1 };
  }

  async update(user: User, slug: string, input: UpdateInput): Promise<{ version: number; url: string }> {
    const space = await this.load(slug);
    if (space.ownerUserId !== user.id) throw new SpaceError("forbidden", "Only the Space's owner can change it");
    const version = space.version + 1;
    const html = input.html !== undefined ? this.validHtml(input.html) : await this.html(slug);
    await this.deps.store.save({
      ...space,
      title: input.title !== undefined ? this.validTitle(input.title) : space.title,
      description: input.description !== undefined ? input.description.trim().slice(0, 500) : space.description,
      tools: input.tools !== undefined ? this.validTools(input.tools) : space.tools,
      version,
      storageRef: await this.putHtml(space.id, version, html),
      updatedAt: this.now(),
    });
    return { version, url: this.url(slug) };
  }

  async remove(user: User, slug: string): Promise<boolean> {
    const space = await this.deps.store.getBySlug(slug);
    if (!space || space.ownerUserId !== user.id) return false;
    await this.deps.store.markDeleted(space.id, this.now());
    return true;
  }

  async html(slug: string): Promise<string> {
    const space = await this.load(slug);
    const bytes = await this.deps.blobs.get(space.storageRef);
    if (!bytes) throw new SpaceError("not_found", `Space '${slug}' has no content`);
    return bytes.toString("utf8");
  }

  private async cards(user: User, spaces: Space[]): Promise<Map<string, SpaceCard>> {
    const [favs, counts, opens] = await Promise.all([
      this.deps.store.favoritesOf(user.id),
      this.deps.store.favoriteCounts(),
      this.deps.store.opensOf(user.id),
    ]);
    const emails = new Map<string, string | null>();
    for (const id of new Set(spaces.map((s) => s.ownerUserId))) {
      emails.set(id, (await this.deps.users.getById(id))?.email ?? null);
    }
    const now = this.now().getTime();
    return new Map(spaces.map((s) => [s.id, {
      slug: s.slug,
      title: s.title,
      description: s.description,
      ownerEmail: emails.get(s.ownerUserId) ?? null,
      mine: s.ownerUserId === user.id,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      isNew: now - s.createdAt.getTime() < NEW_FOR_MS,
      favorites: counts.get(s.id) ?? 0,
      favorited: favs.has(s.id),
      lastOpenedAt: opens.get(s.id) ?? null,
    }]));
  }

  /** Favourites first, then most recently updated. */
  async list(user: User, opts: { filter: "all" | "mine" | "shared"; q?: string }): Promise<SpaceCard[]> {
    const q = (opts.q ?? "").trim().toLowerCase();
    const spaces = (await this.deps.store.list()).filter((s) => {
      if (opts.filter === "mine" && s.ownerUserId !== user.id) return false;
      if (opts.filter === "shared" && s.ownerUserId === user.id) return false;
      return !q || `${s.title} ${s.description}`.toLowerCase().includes(q);
    });
    const cards = await this.cards(user, spaces);
    return [...cards.values()].sort(
      (a, b) => Number(b.favorited) - Number(a.favorited) || b.updatedAt.getTime() - a.updatedAt.getTime(),
    );
  }

  async get(user: User, slug: string): Promise<SpaceDetail> {
    const space = await this.load(slug);
    const card = (await this.cards(user, [space])).get(space.id)!;
    const approvals = await this.deps.store.approvals(user.id, space.id);
    const tools = space.tools.map((name) => {
      const a = approvals.get(name);
      const current = a && a.version === space.version ? a.mode : null;
      return {
        name,
        app: parseTool(name)?.prefix ?? "",
        access: classifyTool(name),
        mode: current,
        previousMode: current ? null : a?.mode ?? null,
      };
    });
    return { ...card, version: space.version, tools, needsApproval: tools.some((t) => t.mode === null) };
  }

  async recordOpen(user: User, slug: string): Promise<void> {
    const space = await this.load(slug);
    await this.deps.store.recordOpen(user.id, space.id, this.now());
  }

  async setFavorite(user: User, slug: string, on: boolean): Promise<void> {
    const space = await this.load(slug);
    await this.deps.store.setFavorite(user.id, space.id, on);
  }

  /** Saves the viewer's choices for tools the Space declares; anything else is ignored. */
  async approve(user: User, slug: string, modes: Record<string, unknown>): Promise<void> {
    const space = await this.load(slug);
    const declared = new Set(space.tools);
    const clean: Record<string, ApprovalMode> = {};
    for (const [tool, mode] of Object.entries(modes)) {
      if (declared.has(tool) && (mode === "allow" || mode === "ask")) clean[tool] = mode;
    }
    await this.deps.store.setApprovals(user.id, space.id, clean, space.version);
  }

  /**
   * May this viewer run `tool` from this Space right now? Throws a SpaceError naming
   * why not. `version` is the one the viewer's page loaded: if the owner changed the
   * Space since, the page must reload and show any new tools first.
   */
  async authorize(user: User, slug: string, tool: string, version: number, confirmed: boolean): Promise<void> {
    const space = await this.load(slug);
    if (version !== space.version) {
      throw new SpaceError("space_changed", "This Space changed since you opened it. Reload to see the new version.");
    }
    if (!space.tools.includes(tool)) throw new SpaceError("not_declared", `This Space does not declare '${tool}'`);
    // Approvals hold for the version they were given for only. A Space whose HTML
    // changed is a different program: it asks again (workbench does the same).
    const a = (await this.deps.store.approvals(user.id, space.id)).get(tool);
    const mode = a && a.version === space.version ? a.mode : null;
    if (!mode) throw new SpaceError("needs_approval", `You have not approved '${tool}' for this version of the Space`);
    if (mode === "ask" && !confirmed) throw new SpaceError("needs_confirmation", `'${tool}' asks first`);
  }

  /** The Space's id, for logging calls as `space:<slug>`. */
  async exists(slug: string): Promise<boolean> {
    return (await this.deps.store.getBySlug(slug)) !== null;
  }
}
