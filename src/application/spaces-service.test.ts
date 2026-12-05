import { describe, it, expect, beforeEach } from "vitest";
import { SpacesService, SpaceError } from "./spaces-service.js";
import { InMemorySpaceStore } from "../adapters/memory/space-store.js";
import { InMemoryArtifactStore } from "../adapters/memory/artifact-store.js";
import { InMemoryUserStore } from "../adapters/memory/user-store.js";
import type { User } from "../ports/identity.js";

const HTML = "<!doctype html><title>x</title><p>hi</p>";

describe("SpacesService", () => {
  let users: InMemoryUserStore;
  let svc: SpacesService;
  let now: Date;
  let ana: User;
  let ben: User;

  beforeEach(async () => {
    users = new InMemoryUserStore();
    now = new Date("2026-12-05T10:00:00Z");
    svc = new SpacesService({
      store: new InMemorySpaceStore(),
      blobs: new InMemoryArtifactStore(),
      users,
      knownPrefixes: () => new Set(["jira", "grafana", "slack"]),
      baseUrl: "https://portico.test",
      now: () => now,
    });
    ana = await users.upsertByIdentity({ issuer: "i", subject: "a", email: "ana@okadoc.com" });
    ben = await users.upsertByIdentity({ issuer: "i", subject: "b", email: "ben@okadoc.com" });
  });

  const publish = (over: Record<string, unknown> = {}) =>
    svc.publish(ana, { title: "On-call Cockpit", description: "d", html: HTML, tools: ["jira__search"], ...over });

  describe("publish", () => {
    it("derives a slug from the title and returns its URL and version 1", async () => {
      expect(await publish()).toEqual({ slug: "on-call-cockpit", url: "https://portico.test/s/on-call-cockpit", version: 1 });
    });

    it("suffixes a colliding slug", async () => {
      await publish();
      expect((await publish()).slug).toBe("on-call-cockpit-2");
      expect((await publish({ slug: "on-call-cockpit" })).slug).toBe("on-call-cockpit-3");
    });

    it.each([
      [{ tools: ["portico__publish_html"] }, /portico__/],
      [{ tools: ["search"] }, /namespaced/],
      [{ tools: ["nope__x"] }, /unknown app/],
      [{ tools: Array.from({ length: 51 }, (_, i) => `jira__t${i}`) }, /at most 50/],
      [{ html: "  " }, /html/],
      [{ title: "" }, /title/],
      [{ slug: "Bad Slug!" }, /slug/],
    ])("refuses %j", async (over, msg) => {
      await expect(publish(over)).rejects.toThrow(msg as RegExp);
    });

    it("allows a Space with no tools (a pure page)", async () => {
      expect((await publish({ tools: [] })).version).toBe(1);
    });
  });

  describe("update and delete", () => {
    it("only the owner may update; each update bumps the version", async () => {
      const { slug } = await publish();
      await expect(svc.update(ben, slug, { html: HTML })).rejects.toMatchObject({ code: "forbidden" });
      expect((await svc.update(ana, slug, { html: HTML + "<p>2</p>" })).version).toBe(2);
      expect(await svc.html(slug)).toContain("<p>2</p>");
    });

    it("only the owner may delete; a deleted Space is gone", async () => {
      const { slug } = await publish();
      expect(await svc.remove(ben, slug)).toBe(false);
      expect(await svc.remove(ana, slug)).toBe(true);
      await expect(svc.get(ana, slug)).rejects.toMatchObject({ code: "not_found" });
      await expect(svc.html(slug)).rejects.toMatchObject({ code: "not_found" });
    });
  });

  describe("approvals and authorize", () => {
    it("a viewer must approve before any call; allow runs, ask needs confirmation", async () => {
      const { slug } = await publish({ tools: ["jira__search", "slack__reply"] });
      await expect(svc.authorize(ben, slug, "jira__search", 1, true)).rejects.toMatchObject({ code: "needs_approval" });

      await svc.approve(ben, slug, { jira__search: "allow", slack__reply: "ask" });
      await expect(svc.authorize(ben, slug, "jira__search", 1, false)).resolves.toBeUndefined();
      await expect(svc.authorize(ben, slug, "slack__reply", 1, false)).rejects.toMatchObject({ code: "needs_confirmation" });
      await expect(svc.authorize(ben, slug, "slack__reply", 1, true)).resolves.toBeUndefined();
    });

    it("refuses undeclared tools and stale versions", async () => {
      const { slug } = await publish();
      await svc.approve(ben, slug, { jira__search: "allow" });
      await expect(svc.authorize(ben, slug, "grafana__list_datasources", 1, true)).rejects.toMatchObject({ code: "not_declared" });
      await svc.update(ana, slug, { html: HTML });
      await expect(svc.authorize(ben, slug, "jira__search", 1, false)).rejects.toMatchObject({ code: "space_changed" });
    });

    it("any update asks again (previous choices pre-filled); a tool added later is new", async () => {
      const { slug } = await publish();
      await svc.approve(ben, slug, { jira__search: "allow" });
      await svc.update(ana, slug, { html: HTML + "<p>changed</p>", tools: ["jira__search", "slack__reply"] });
      const state = await svc.get(ben, slug);
      expect(state.needsApproval).toBe(true);
      expect(state.tools).toEqual([
        { name: "jira__search", app: "jira", access: "read", mode: null, previousMode: "allow" },
        { name: "slack__reply", app: "slack", access: "write", mode: null, previousMode: null },
      ]);
      await expect(svc.authorize(ben, slug, "jira__search", 2, false)).rejects.toMatchObject({ code: "needs_approval" });
      await svc.approve(ben, slug, { jira__search: "allow", slack__reply: "ask" });
      await expect(svc.authorize(ben, slug, "jira__search", 2, false)).resolves.toBeUndefined();
    });

    it("an HTML-only update also asks again", async () => {
      const { slug } = await publish();
      await svc.approve(ben, slug, { jira__search: "allow" });
      await svc.update(ana, slug, { html: HTML + "<script>evil()</script>" });
      await expect(svc.authorize(ben, slug, "jira__search", 2, false)).rejects.toMatchObject({ code: "needs_approval" });
    });

    it("approve ignores tools the Space does not declare", async () => {
      const { slug } = await publish();
      await svc.approve(ben, slug, { jira__search: "allow", grafana__list_datasources: "allow" });
      await expect(svc.authorize(ben, slug, "grafana__list_datasources", 1, true)).rejects.toMatchObject({ code: "not_declared" });
    });
  });

  describe("list", () => {
    it("filters mine/shared, searches, counts favourites and marks new", async () => {
      await publish({ title: "Ana Board" });
      const old = await svc.publish(ben, { title: "Ben Old", html: HTML, tools: [] });
      now = new Date("2026-12-09T10:00:00Z");
      await svc.publish(ben, { title: "Ben New", html: HTML, tools: [] });
      await svc.setFavorite(ana, old.slug, true);
      await svc.setFavorite(ben, old.slug, true);

      const all = await svc.list(ana, { filter: "all" });
      expect(all[0]!.slug).toBe(old.slug); // favourites first
      expect(all.find((s) => s.slug === old.slug)).toMatchObject({ favorites: 2, favorited: true, isNew: false, ownerEmail: "ben@okadoc.com" });
      expect(all.find((s) => s.title === "Ben New")!.isNew).toBe(true);
      expect((await svc.list(ana, { filter: "mine" })).map((s) => s.title)).toEqual(["Ana Board"]);
      expect((await svc.list(ana, { filter: "shared" })).map((s) => s.title).sort()).toEqual(["Ben New", "Ben Old"]);
      expect((await svc.list(ana, { filter: "all", q: "board" })).map((s) => s.title)).toEqual(["Ana Board"]);
    });

    it("records when a viewer last opened a Space", async () => {
      const { slug } = await publish();
      await svc.recordOpen(ben, slug);
      expect((await svc.list(ben, { filter: "all" }))[0]!.lastOpenedAt?.toISOString()).toBe(now.toISOString());
    });
  });

  it("SpaceError carries a code", () => {
    expect(new SpaceError("not_found", "x").code).toBe("not_found");
  });
});
