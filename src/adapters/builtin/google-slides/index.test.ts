import { describe, it, expect } from "vitest";
import { googleSlidesProvider } from "./index.js";
import type { RestClient } from "../../../ports/builtin.js";

function http(calls: any[] = []): RestClient {
  const rec = (m: string) => async (url: string, b?: unknown, init?: unknown) => {
    calls.push([m, url, b, init]); return { status: 200, ok: true, body: {} };
  };
  return { get: (u, i) => rec("GET")(u, undefined, i), post: rec("POST"), put: rec("PUT"), patch: rec("PATCH"), delete: (u, i) => rec("DELETE")(u, undefined, i) };
}
const tool = (name: string) => googleSlidesProvider.tools.find((t) => t.def.name === name)!;

describe("googleSlidesProvider", () => {
  it("rides its own google-slides connection; every write tool name carries a mutation verb", () => {
    expect(googleSlidesProvider.id).toBe("google-slides");
    for (const t of googleSlidesProvider.tools.filter((t) => t.def.name !== "read_presentation"))
      expect(t.def.name).toMatch(/create|update|replace|delete/);
  });

  it("create_slide maps title/body placeholders and fills them in one batch", async () => {
    const calls: any[] = [];
    const res = await tool("create_slide").handle({ http: http(calls) }, { presentationId: "p1", title: "Q4", body: "a\nb" });
    expect(res.isError).toBeFalsy();
    const reqs = calls[0][2].requests;
    const create = reqs[0].createSlide;
    expect(create.slideLayoutReference.predefinedLayout).toBe("TITLE_AND_BODY");
    expect(create.placeholderIdMappings.map((m: any) => m.layoutPlaceholder.type)).toEqual(["TITLE", "BODY"]);
    expect(reqs[1].insertText).toEqual({ objectId: create.placeholderIdMappings[0].objectId, text: "Q4" });
    expect(reqs[2].insertText.text).toBe("a\nb");
  });

  it("create_slide refuses body text on a layout without a body", async () => {
    const res = await tool("create_slide").handle({ http: http() }, { presentationId: "p1", layout: "TITLE_ONLY", body: "x" });
    expect(res.isError).toBe(true);
  });
});
