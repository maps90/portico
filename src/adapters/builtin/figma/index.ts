import type { BuiltinProvider } from "../../../ports/builtin.js";
import { enc, fail, reply, str, t } from "../google-common.js";

/**
 * Figma REST API on the `figma` connection (OAuth, granular scopes). Reads files,
 * nodes, rendered images and comments; the one write is create_comment, whose name
 * carries a mutation verb so approval gates ask first.
 */
const API = "https://api.figma.com/v1";

/** A Figma file key from a share URL (/file/, /design/, /board/, /proto/) or a bare key. */
export function fileKey(input: unknown): string {
  const s = str(input).trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) return /^[A-Za-z0-9]+$/.test(s) ? s : "";
  try {
    const url = new URL(s);
    if (!/(^|\.)figma\.com$/i.test(url.hostname)) return "";
    const m = /^\/(?:file|design|board|proto|slides)\/([A-Za-z0-9]+)/.exec(url.pathname);
    return m ? m[1]! : "";
  } catch {
    return "";
  }
}

const FILE = {
  type: "string",
  description: "a Figma file URL (figma.com/design/<key>/...) or the bare file key",
};
const IDS = { type: "array", items: { type: "string" }, description: "node ids, e.g. [\"1:2\"] (the URL's node-id=1-2 is 1:2)" };
const noKey = () => fail("Pass 'file' as a figma.com file URL or a file key.");
const ids = (v: unknown): string => (Array.isArray(v) ? v.map(String).join(",") : str(v));

export const figmaProvider: BuiltinProvider = {
  id: "figma",
  toolPrefix: "figma",
  tools: [
    t({ name: "get_me", description: "The connected Figma user: id, handle, email.",
        inputSchema: { type: "object", properties: {} } },
      async (ctx) => reply(await ctx.http.get(`${API}/me`))),

    t({ name: "get_file", description:
        "A Figma file's document tree, pages and frames. depth limits how deep the tree goes " +
        "(default 2 = pages and their top-level frames); raise it only when you need inner layers, " +
        "because full files are very large.",
        inputSchema: { type: "object", properties: { file: FILE, depth: { type: "number", description: "default 2" } },
          required: ["file"] } },
      async (ctx, a) => {
        const key = fileKey(a.file);
        if (!key) return noKey();
        return reply(await ctx.http.get(`${API}/files/${enc(key)}`, {
          query: { depth: typeof a.depth === "number" ? a.depth : 2 },
        }));
      }),

    t({ name: "get_nodes", description: "Specific nodes (frames, components, layers) of a file, with their full subtrees.",
        inputSchema: { type: "object", properties: { file: FILE, ids: IDS }, required: ["file", "ids"] } },
      async (ctx, a) => {
        const key = fileKey(a.file);
        if (!key) return noKey();
        return reply(await ctx.http.get(`${API}/files/${enc(key)}/nodes`, { query: { ids: ids(a.ids) } }));
      }),

    t({ name: "get_images", description:
        "Render nodes as images. Returns temporary image URLs (expire after ~30 days) per node id.",
        inputSchema: { type: "object", properties: { file: FILE, ids: IDS,
          format: { type: "string", enum: ["png", "jpg", "svg", "pdf"], description: "default png" },
          scale: { type: "number", description: "0.01–4, default 1" } }, required: ["file", "ids"] } },
      async (ctx, a) => {
        const key = fileKey(a.file);
        if (!key) return noKey();
        return reply(await ctx.http.get(`${API}/images/${enc(key)}`, {
          query: { ids: ids(a.ids), format: str(a.format, "png"), scale: typeof a.scale === "number" ? a.scale : 1 },
        }));
      }),

    t({ name: "list_comments", description: "Comments on a file, with author, message, node and resolved state.",
        inputSchema: { type: "object", properties: { file: FILE }, required: ["file"] } },
      async (ctx, a) => {
        const key = fileKey(a.file);
        if (!key) return noKey();
        return reply(await ctx.http.get(`${API}/files/${enc(key)}/comments`));
      }),

    t({ name: "create_comment", description:
        "Post a comment on a file as the connected user, optionally pinned to a node.",
        inputSchema: { type: "object", properties: { file: FILE, message: { type: "string" },
          node_id: { type: "string", description: "optional node id to pin the comment to, e.g. 1:2" } },
          required: ["file", "message"] } },
      async (ctx, a) => {
        const key = fileKey(a.file);
        if (!key) return noKey();
        const message = str(a.message).trim();
        if (!message) return fail("message is required");
        const node = str(a.node_id);
        return reply(await ctx.http.post(`${API}/files/${enc(key)}/comments`, {
          message,
          ...(node ? { client_meta: { node_id: node, node_offset: { x: 0, y: 0 } } } : {}),
        }));
      }),
  ],
};
