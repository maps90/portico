import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { googleDriveProvider } from "./google-drive/index.js";
import { googleDocsProvider } from "./google-docs/index.js";
import { googleSheetsProvider } from "./google-sheets/index.js";
import { googleSlidesProvider } from "./google-slides/index.js";
import { googleCalendarProvider } from "./google-calendar/index.js";
import { TOOL_ALIASES } from "./aliases.js";

const providers = [googleDriveProvider, googleDocsProvider, googleSheetsProvider, googleSlidesProvider, googleCalendarProvider];

describe("Google split (5 Dec 2026)", () => {
  it("each Google provider binds to its own connection id", () => {
    expect(providers.map((p) => [p.toolPrefix, p.id])).toEqual([
      ["gdrive", "google-drive"], ["gdocs", "google-docs"], ["gsheets", "google-sheets"],
      ["gslides", "google-slides"], ["gcal", "google-calendar"],
    ]);
  });

  it("only gdrive calls the Drive API, so a Docs-only grant never needs the drive scope", () => {
    for (const dir of ["google-docs", "google-sheets", "google-slides", "google-calendar"]) {
      const src = readFileSync(new URL(`./${dir}/index.ts`, import.meta.url), "utf8");
      expect(src, dir).not.toMatch(/drive\/v3|\bDRIVE\b/);
    }
  });

  it("moved tools live in their new provider", () => {
    const names = (p: { tools: { def: { name: string } }[] }) => p.tools.map((t) => t.def.name);
    expect(names(googleSheetsProvider)).toEqual(expect.arrayContaining(["list_sheets", "read_sheet"]));
    expect(names(googleSlidesProvider)).toContain("read_presentation");
    expect(names(googleDriveProvider)).toContain("list_documents");
  });

  it("every alias points at a tool that exists, until 2027-01-04", () => {
    const all = new Set(providers.flatMap((p) => p.tools.map((t) => `${p.toolPrefix}__${t.def.name}`)));
    expect(Object.keys(TOOL_ALIASES).sort()).toEqual([
      "gdocs__list_documents", "gdrive__list_sheets", "gdrive__read_presentation", "gdrive__read_sheet",
    ]);
    for (const [from, a] of Object.entries(TOOL_ALIASES)) {
      expect(all.has(a.to), from).toBe(true);
      expect(a.until.toISOString()).toBe("2027-01-04T00:00:00.000Z");
    }
  });
});
