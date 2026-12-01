import { describe, it, expect } from "vitest";
import { googleSheetsProvider } from "./index.js";
import type { RestClient } from "../../../ports/builtin.js";

function http(calls: any[] = []): RestClient {
  const rec = (m: string) => async (url: string, b?: unknown, init?: unknown) => {
    calls.push([m, url, b, init]); return { status: 200, ok: true, body: {} };
  };
  return { get: (u, i) => rec("GET")(u, undefined, i), post: rec("POST"), put: rec("PUT"), patch: rec("PATCH"), delete: (u, i) => rec("DELETE")(u, undefined, i) };
}
const tool = (name: string) => googleSheetsProvider.tools.find((t) => t.def.name === name)!;

describe("googleSheetsProvider", () => {
  it("rides the google-drive connection and every tool name carries a mutation verb", () => {
    expect(googleSheetsProvider.id).toBe("google-drive");
    // jean's approval gate classifies MCP calls by verb; an unverbed write would run unasked.
    for (const t of googleSheetsProvider.tools) expect(t.def.name).toMatch(/create|update|append|delete/);
  });

  it("update_values PUTs the grid with USER_ENTERED by default", async () => {
    const calls: any[] = [];
    await tool("update_values").handle({ http: http(calls) }, { spreadsheetId: "s1", range: "Tab 1!A1", values: [["a", 1]] });
    expect(calls[0][0]).toBe("PUT");
    expect(calls[0][1]).toBe("https://sheets.googleapis.com/v4/spreadsheets/s1/values/Tab%201!A1");
    expect(calls[0][2]).toEqual({ values: [["a", 1]] });
    expect(calls[0][3].query.valueInputOption).toBe("USER_ENTERED");
  });

  it("refuses values that are not rows", async () => {
    const res = await tool("append_values").handle({ http: http() }, { spreadsheetId: "s1", range: "A:B", values: ["a"] });
    expect(res.isError).toBe(true);
  });
});
