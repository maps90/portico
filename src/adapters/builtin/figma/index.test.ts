import { describe, it, expect } from "vitest";
import { figmaProvider, fileKey } from "./index.js";
import type { RestClient } from "../../../ports/builtin.js";

function http(calls: any[], body: unknown = {}): RestClient {
  const rec = (m: string) => async (url: string, b?: unknown, init?: unknown) => {
    calls.push([m, url, b, init]);
    return { status: 200, ok: true, body };
  };
  return { get: (u, i) => rec("GET")(u, undefined, i), post: rec("POST"), put: rec("PUT"), patch: rec("PATCH"), delete: (u, i) => rec("DELETE")(u, undefined, i) };
}
const tool = (name: string) => figmaProvider.tools.find((t) => t.def.name === name)!;

describe("figmaProvider", () => {
  it("binds to the figma connection; only create_comment writes", () => {
    expect(figmaProvider.id).toBe("figma");
    expect(figmaProvider.tools.map((t) => t.def.name).sort()).toEqual([
      "create_comment", "get_file", "get_images", "get_me", "get_nodes", "list_comments",
    ]);
  });

  it("fileKey parses /file/, /design/, /board/ URLs and bare keys", () => {
    expect(fileKey("https://www.figma.com/file/AbC123/My-file?node-id=1-2")).toBe("AbC123");
    expect(fileKey("https://www.figma.com/design/XyZ789/Name")).toBe("XyZ789");
    expect(fileKey("https://figma.com/board/Brd1/Jam")).toBe("Brd1");
    expect(fileKey("  KeyOnly42 ")).toBe("KeyOnly42");
    expect(fileKey("https://example.com/nope")).toBe("");
  });

  it("get_file calls /files/<key>?depth=2 by default", async () => {
    const calls: any[] = [];
    await tool("get_file").handle({ http: http(calls) }, { file: "https://www.figma.com/design/K1/x" });
    expect(calls[0][0]).toBe("GET");
    expect(calls[0][1]).toBe("https://api.figma.com/v1/files/K1");
    expect(calls[0][3].query).toEqual({ depth: 2 });
  });

  it("get_nodes passes ids comma-joined", async () => {
    const calls: any[] = [];
    await tool("get_nodes").handle({ http: http(calls) }, { file: "K1", ids: ["1:2", "3:4"] });
    expect(calls[0][1]).toBe("https://api.figma.com/v1/files/K1/nodes");
    expect(calls[0][3].query).toEqual({ ids: "1:2,3:4" });
  });

  it("create_comment posts message and node client_meta", async () => {
    const calls: any[] = [];
    await tool("create_comment").handle({ http: http(calls) }, { file: "K1", message: "Looks good", node_id: "1:2" });
    expect(calls[0][0]).toBe("POST");
    expect(calls[0][1]).toBe("https://api.figma.com/v1/files/K1/comments");
    expect(calls[0][2]).toEqual({ message: "Looks good", client_meta: { node_id: "1:2", node_offset: { x: 0, y: 0 } } });
  });

  it("refuses a missing file key without calling Figma", async () => {
    const calls: any[] = [];
    const res = await tool("get_file").handle({ http: http(calls) }, { file: "https://example.com/x" });
    expect(res.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});
