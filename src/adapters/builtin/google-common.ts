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

/** A Drive multipart/related upload body: JSON metadata, then the text content. */
export function multipart(meta: Record<string, unknown>, content: string, mimeType: string) {
  const boundary = `portico_${randomUUID().replace(/-/g, "")}`;
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: ${mimeType}; charset=UTF-8\r\n\r\n${content}\r\n` +
    `--${boundary}--`;
  return { body, contentType: `multipart/related; boundary=${boundary}` };
}

/** 2-D cell values from tool args; refuses anything that is not an array of arrays. */
export function grid(v: unknown): unknown[][] | undefined {
  if (!Array.isArray(v) || !v.every(Array.isArray)) return undefined;
  return v as unknown[][];
}
