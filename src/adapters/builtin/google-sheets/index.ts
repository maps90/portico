import type { BuiltinProvider } from "../../../ports/builtin.js";
import { SHEETS, enc, fail, grid, ok, reply, str, t } from "../google-common.js";

/**
 * Google Sheets writes on the `google-drive` connection. Reading stays on
 * gdrive__list_sheets / gdrive__read_sheet, so these tools only create and change.
 *
 * Every tool name carries a mutation verb (create/update/append/delete), so jean's
 * approval gate, which classifies MCP calls by verb, asks before each one.
 */
const INPUT_OPTION = {
  type: "string", enum: ["USER_ENTERED", "RAW"],
  description: "USER_ENTERED (default) parses formulas, numbers and dates as if typed; RAW stores strings as-is",
};
const VALUES = {
  type: "array", items: { type: "array", items: {} },
  description: "rows of cells, e.g. [[\"Name\",\"Qty\"],[\"apples\",3],[\"total\",\"=SUM(B2:B2)\"]]",
};

export const googleSheetsProvider: BuiltinProvider = {
  id: "google-drive",
  toolPrefix: "gsheets",
  tools: [
    t({ name: "create_spreadsheet", description:
        "Create a Google Sheet. Optionally name its tabs. Returns spreadsheetId and URL.",
        inputSchema: { type: "object", properties: {
          title: { type: "string" },
          sheets: { type: "array", items: { type: "string" }, description: "tab names; default one tab" },
        }, required: ["title"] } },
      async (ctx, a) => {
        const tabs = Array.isArray(a.sheets) ? a.sheets.filter((s) => typeof s === "string") : [];
        const res = await ctx.http.post(SHEETS, {
          properties: { title: str(a.title) },
          ...(tabs.length ? { sheets: tabs.map((title) => ({ properties: { title } })) } : {}),
        }, { query: { fields: "spreadsheetId,spreadsheetUrl,sheets.properties" } });
        return reply(res);
      }),

    t({ name: "update_values", description:
        "Write cell values into a range in A1 notation (e.g. 'Sheet1!A1'), overwriting what is there. " +
        "The range's top-left cell anchors the grid.",
        inputSchema: { type: "object", properties: {
          spreadsheetId: { type: "string" }, range: { type: "string" }, values: VALUES,
          valueInputOption: INPUT_OPTION,
        }, required: ["spreadsheetId", "range", "values"] } },
      async (ctx, a) => {
        const values = grid(a.values);
        if (!values) return fail("values must be an array of rows (arrays)");
        const res = await ctx.http.put(
          `${SHEETS}/${enc(str(a.spreadsheetId))}/values/${enc(str(a.range))}`,
          { values },
          { query: { valueInputOption: str(a.valueInputOption, "USER_ENTERED") } },
        );
        return reply(res);
      }),

    t({ name: "append_values", description:
        "Append rows after the last row of data in a table, e.g. range 'Log!A:D'.",
        inputSchema: { type: "object", properties: {
          spreadsheetId: { type: "string" }, range: { type: "string" }, values: VALUES,
          valueInputOption: INPUT_OPTION,
        }, required: ["spreadsheetId", "range", "values"] } },
      async (ctx, a) => {
        const values = grid(a.values);
        if (!values) return fail("values must be an array of rows (arrays)");
        const res = await ctx.http.post(
          `${SHEETS}/${enc(str(a.spreadsheetId))}/values/${enc(str(a.range))}:append`,
          { values },
          { query: { valueInputOption: str(a.valueInputOption, "USER_ENTERED"), insertDataOption: "INSERT_ROWS" } },
        );
        return reply(res);
      }),

    t({ name: "delete_values", description: "Clear the values (not formatting) in a range in A1 notation.",
        inputSchema: { type: "object", properties: {
          spreadsheetId: { type: "string" }, range: { type: "string" },
        }, required: ["spreadsheetId", "range"] } },
      async (ctx, a) => reply(await ctx.http.post(
        `${SHEETS}/${enc(str(a.spreadsheetId))}/values/${enc(str(a.range))}:clear`, {}))),

    t({ name: "create_sheet", description: "Add a tab to an existing spreadsheet.",
        inputSchema: { type: "object", properties: {
          spreadsheetId: { type: "string" }, title: { type: "string" },
        }, required: ["spreadsheetId", "title"] } },
      async (ctx, a) => reply(await ctx.http.post(`${SHEETS}/${enc(str(a.spreadsheetId))}:batchUpdate`, {
        requests: [{ addSheet: { properties: { title: str(a.title) } } }],
      }))),

    t({ name: "delete_sheet", description:
        "Delete a tab by its numeric sheetId (from gdrive__list_sheets). Its data is lost.",
        inputSchema: { type: "object", properties: {
          spreadsheetId: { type: "string" }, sheetId: { type: "number" },
        }, required: ["spreadsheetId", "sheetId"] } },
      async (ctx, a) => {
        if (typeof a.sheetId !== "number") return fail("sheetId must be a number");
        return reply(await ctx.http.post(`${SHEETS}/${enc(str(a.spreadsheetId))}:batchUpdate`, {
          requests: [{ deleteSheet: { sheetId: a.sheetId } }],
        }));
      }),

    t({ name: "update_spreadsheet", description:
        "Run raw Sheets API batchUpdate requests, for anything the other tools do not cover: " +
        "formatting (repeatCell, updateBorders), merges, freezing rows, resizing columns, " +
        "conditional formats, charts (addChart), sorting, renaming tabs. " +
        "See developers.google.com/sheets/api/reference/rest/v4/spreadsheets/request.",
        inputSchema: { type: "object", properties: {
          spreadsheetId: { type: "string" },
          requests: { type: "array", items: { type: "object" } },
        }, required: ["spreadsheetId", "requests"] } },
      async (ctx, a) => {
        if (!Array.isArray(a.requests) || a.requests.length === 0) return fail("requests must be a non-empty array");
        const res = await ctx.http.post(`${SHEETS}/${enc(str(a.spreadsheetId))}:batchUpdate`, { requests: a.requests });
        return res.ok ? ok(res.body) : fail(res.body);
      }),
  ],
};
