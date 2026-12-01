import { randomUUID } from "node:crypto";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { BuiltinTool, RestResponse } from "../../ports/builtin.js";

/** Helpers shared by the Google providers (gdrive, gdocs, gsheets, gslides). */

export const ok = (v: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }],
});
export const fail = (v: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }], isError: true,
});
export const reply = (res: RestResponse): CallToolResult => (res.ok ? ok(res.body ?? "done") : fail(res.body));
export const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
export const t = (def: Tool, handle: BuiltinTool["handle"]): BuiltinTool => ({ def, handle });
export const enc = encodeURIComponent;

export const DRIVE = "https://www.googleapis.com/drive/v3/files";
export const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
export const DOCS = "https://docs.googleapis.com/v1/documents";
export const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
export const SLIDES = "https://slides.googleapis.com/v1/presentations";

/** Native Google types a text upload can be converted into. */
export const GOOGLE_TYPES: Record<string, string> = {
  document: "application/vnd.google-apps.document",
  spreadsheet: "application/vnd.google-apps.spreadsheet",
  presentation: "application/vnd.google-apps.presentation",
  folder: "application/vnd.google-apps.folder",
};

/** Slides and Docs object ids: 5-50 chars of [A-Za-z0-9_], unique in the file. */
export const objectId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, "")}`;

/**
 * A multipart/related upload body: JSON metadata, then the content. Bytes are
 * kept as bytes, so a .docx or .pdf survives; a string is sent as UTF-8 text.
 */
export function multipart(meta: Record<string, unknown>, content: string | Uint8Array, mimeType: string) {
  const boundary = `portico_${randomUUID().replace(/-/g, "")}`;
  const isText = typeof content === "string";
  const head =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: ${mimeType}${isText ? "; charset=UTF-8" : ""}\r\n\r\n`;
  const body = Buffer.concat([
    Buffer.from(head, "utf8"),
    isText ? Buffer.from(content, "utf8") : Buffer.from(content),
    Buffer.from(`\r\n--${boundary}--`, "utf8"),
  ]);
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}

/** Decode a base64 argument, or say why not. Whitespace (line-wrapped output of `base64`) is allowed. */
export function decodeBase64(v: unknown): Uint8Array | string {
  if (typeof v !== "string" || !v.trim()) return "contentBase64 must be a non-empty base64 string";
  const clean = v.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return "contentBase64 is not valid base64";
  return Buffer.from(clean, "base64");
}

/** 2-D cell values from tool args; refuses anything that is not an array of arrays. */
export function grid(v: unknown): unknown[][] | undefined {
  if (!Array.isArray(v) || !v.every(Array.isArray)) return undefined;
  return v as unknown[][];
}
