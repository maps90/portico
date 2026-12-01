import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { BuiltinCtx, BuiltinProvider, BuiltinTool } from "../../../ports/builtin.js";
import { DRIVE_UPLOAD, GOOGLE_TYPES, decodeBase64, multipart } from "../google-common.js";

const ok = (v: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }],
});
const fail = (v: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }], isError: true,
});
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets";
const SLIDES = "https://slides.googleapis.com/v1/presentations";

const t = (def: Tool, handle: BuiltinTool["handle"]): BuiltinTool => ({ def, handle });

type Node = Record<string, unknown>;
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? (v as Node[]) : []);
const node = (v: unknown): Node => (v !== null && typeof v === "object" ? (v as Node) : {});

/**
 * The readable text of a Slides deck, slide by slide.
 *
 * Same reason get_document stopped returning raw Docs JSON: a presentation carries
 * geometry, transforms and styling for every element, so the raw structure is
 * enormous next to the words on the slides. Groups are walked recursively -- a
 * grouped shape's text is otherwise dropped silently, which reads as an empty
 * slide rather than as a parser that gave up.
 *
 * Speaker notes are included because they routinely carry the argument the slide
 * only gestures at, and a reader asking "what does this deck say" wants them.
 */
const presentationText = (deck: unknown): string => {
  const textOf = (el: unknown): string => {
    const out: string[] = [];
    const walk = (e: unknown): void => {
      const n = node(e);
      for (const te of nodes(node(node(n.shape).text).textElements)) {
        const run = node(node(te).textRun).content;
        if (typeof run === "string") out.push(run);
      }
      for (const row of nodes(node(n.table).tableRows)) {
        for (const cell of nodes(node(row).tableCells)) {
          for (const te of nodes(node(node(cell).text).textElements)) {
            const run = node(node(te).textRun).content;
            if (typeof run === "string") out.push(run);
          }
        }
      }
      for (const child of nodes(node(n.elementGroup).children)) walk(child);
    };
    walk(el);
    return out.join("");
  };

  const d = node(deck);
  const slides = nodes(d.slides);
  const parts: string[] = [];
  slides.forEach((slide, i) => {
    const body = nodes(node(slide).pageElements).map(textOf).join("").trimEnd();
    const notes = nodes(node(node(node(slide).slideProperties).notesPage).pageElements)
      .map(textOf).join("").trim();
    parts.push(
      `# Slide ${i + 1} of ${slides.length}\n\n${body}` +
      (notes ? `\n\n[speaker notes] ${notes}` : ""),
    );
  });
  const text = parts.join("\n\n").replace(/\n{3,}/g, "\n\n").trimEnd();
  return typeof d.title === "string" && d.title ? `${d.title}\n\n${text}` : text;
};

/**
 * Drive (read and write), plus Sheets and Slides reads, on the `google-drive` connection, shared with
 * googleDocsProvider — one Google OAuth client, one consent, one stored token.
 * A provider binds to a connection id, not to an upstream of its own (jiraProvider
 * does the same on `atlassian`), so the split here is only the tool prefix:
 * `gdrive__*` is Drive itself plus Sheets/Slides reads; `gdocs__*`, `gsheets__*` and
 * `gslides__*` edit each file type.
 *
 * Sharing the connection is the point: both providers call Google with the same
 * user's token, and list_documents was already a Drive API call. A second
 * connection would have meant a second consent screen and a second token for the
 * same Google account, to reach the same APIs.
 *
 * Three API surfaces are still needed, because Drive alone cannot read a Sheet
 * properly: `files/{id}/export` renders only the FIRST tab of a spreadsheet, so a
 * workbook whose data lives on tab three exports the wrong content and still
 * returns 200. list_sheets/read_sheet go to the Sheets API, which addresses tabs
 * by name; Slides gets its own call for the same reason.
 */
export const googleDriveProvider: BuiltinProvider = {
  id: "google-drive",
  toolPrefix: "gdrive",
  tools: [
    t({ name: "search_files", description:
        "Search Drive files with a Drive v3 query, e.g. \"name contains 'vpn'\" or " +
        "\"mimeType='application/vnd.google-apps.spreadsheet'\". Returns ONE page at " +
        "a time. If the result carries a nextPageToken there are more files — pass it " +
        "back as pageToken and keep going until no token is returned. A count taken " +
        "from a single page is not a total.", inputSchema: {
        type: "object", properties: {
          q: { type: "string", description: "Drive v3 query; omit to list recent files" },
          pageSize: { type: "number", description: "default 25" },
          pageToken: { type: "string", description: "token from a previous result, to fetch the next page" },
        } } },
      async (ctx, a) => {
        const token = str(a.pageToken);
        const res = await ctx.http.get(DRIVE, {
          query: {
            ...(str(a.q) ? { q: str(a.q) } : {}),
            pageSize: typeof a.pageSize === "number" ? a.pageSize : 25,
            // nextPageToken must be named here. `fields` is a response mask, so a mask
            // of files(...) alone drops Drive's own paging token -- leaving nothing to
            // forward and making page one look like the whole set.
            //
            // mimeType is load-bearing for the caller, not decoration: it is the only
            // way to tell a native Sheet (exportable) from an uploaded .xlsx (not
            // exportable, must be downloaded), which decides which tool comes next.
            fields: "nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink,owners(emailAddress))",
            // Shared drives are invisible to a files.list without these two.
            supportsAllDrives: "true",
            includeItemsFromAllDrives: "true",
            // Omitted rather than sent empty: Drive rejects a blank cursor.
            ...(token ? { pageToken: token } : {}),
          },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "get_file", description: "Fetch one Drive file's metadata by id.", inputSchema: {
        type: "object", properties: { fileId: { type: "string" } }, required: ["fileId"] } },
      async (ctx, a) => {
        const res = await ctx.http.get(`${DRIVE}/${encodeURIComponent(str(a.fileId))}`, {
          query: { fields: "id,name,mimeType,modifiedTime,size,webViewLink,parents,owners(emailAddress)", supportsAllDrives: "true" },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "export_file", description:
        "Export a native Google file as text — Docs/Slides as text/plain, Sheets as text/csv " +
        "(first tab only; use read_sheet for a specific tab). Uploaded .xlsx/.pptx cannot be " +
        "exported this way.", inputSchema: {
        type: "object", properties: {
          fileId: { type: "string" },
          mimeType: { type: "string", description: "target type; default text/plain" },
        }, required: ["fileId"] } },
      async (ctx, a) => {
        const res = await ctx.http.get(`${DRIVE}/${encodeURIComponent(str(a.fileId))}/export`, {
          query: { mimeType: str(a.mimeType, "text/plain") },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "list_sheets", description:
        "List a spreadsheet's tabs (title, sheetId/gid, dimensions) so read_sheet can name one.",
        inputSchema: {
        type: "object", properties: { spreadsheetId: { type: "string" } },
        required: ["spreadsheetId"] } },
      async (ctx, a) => {
        const res = await ctx.http.get(`${SHEETS}/${encodeURIComponent(str(a.spreadsheetId))}`, {
          // Without this the API returns the entire workbook including every cell.
          query: { fields: "sheets.properties" },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "read_sheet", description:
        "Read cell values from a spreadsheet range in A1 notation, e.g. 'Config!A1:D50' or " +
        "a bare tab name for the whole tab.", inputSchema: {
        type: "object", properties: {
          spreadsheetId: { type: "string" },
          range: { type: "string", description: "A1 notation; a bare tab name reads that whole tab" },
        }, required: ["spreadsheetId", "range"] } },
      async (ctx, a) => {
        const res = await ctx.http.get(
          `${SHEETS}/${encodeURIComponent(str(a.spreadsheetId))}` +
          `/values/${encodeURIComponent(str(a.range))}`,
        );
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "read_presentation", description:
        "Read a Google Slides deck by id. Returns the deck's text, slide by slide. " +
        "Pass format: \"json\" only when you need the Slides API structure (element " +
        "ids and geometry) -- it is far larger.", inputSchema: {
        type: "object", properties: { presentationId: { type: "string" },
          format: { type: "string", enum: ["text", "json"], description: "default text" } },
        required: ["presentationId"] } },
      async (ctx, a) => {
        const res = await ctx.http.get(`${SLIDES}/${encodeURIComponent(str(a.presentationId))}`);
        if (!res.ok) return fail(res.body);
        return ok(str(a.format) === "json" ? res.body : presentationText(res.body));
      }),
    t({ name: "download_file", description:
        "Download an uploaded (non-Google) file's content. Text files (.csv, .txt, .md, .json) " +
        "come back as text; pass base64: true for binary files (.pdf, .docx, .xlsx, images) and " +
        "decode the result (e.g. base64 -d > file). Native Docs/Sheets/Slides need export_file.",
        inputSchema: { type: "object", properties: {
          fileId: { type: "string" },
          base64: { type: "boolean", description: "return the bytes base64-encoded; default false" },
        }, required: ["fileId"] } },
      async (ctx, a) => {
        const res = await ctx.http.get(`${DRIVE}/${encodeURIComponent(str(a.fileId))}`, {
          query: { alt: "media", supportsAllDrives: "true" }, headers: { Accept: "*/*" },
          ...(a.base64 === true ? { binary: true } : {}),
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "create_upload_url", description:
        "Start an upload for a LOCAL file of any size or type (.docx, .pptx, .pdf, images). " +
        "Returns a one-time upload URL; then run: curl -X PUT --upload-file <path> '<uploadUrl>' " +
        "(no auth header needed; the URL itself is the credential and expires in a week). " +
        "The PUT's response is the new file's metadata. Set convertTo to turn a .docx/.xlsx/" +
        ".pptx into a native Google Doc/Sheet/Slides.",
        inputSchema: { type: "object", properties: {
          name: { type: "string" },
          mimeType: { type: "string", description: "the local file's type, e.g. application/pdf" },
          convertTo: { type: "string", enum: ["document", "spreadsheet", "presentation"] },
          parentId: { type: "string", description: "folder id; default My Drive root" },
        }, required: ["name", "mimeType"] } },
      async (ctx, a) => {
        const convert = str(a.convertTo);
        if (convert && !GOOGLE_TYPES[convert]) return fail("convertTo must be document, spreadsheet or presentation");
        const res = await ctx.http.post(DRIVE_UPLOAD, {
          name: str(a.name),
          ...(convert ? { mimeType: GOOGLE_TYPES[convert] } : {}),
          ...(str(a.parentId) ? { parents: [str(a.parentId)] } : {}),
        }, {
          headers: { "X-Upload-Content-Type": str(a.mimeType) },
          query: { uploadType: "resumable", fields: "id,name,mimeType,webViewLink,parents", supportsAllDrives: "true" },
        });
        const url = res.headers?.location;
        if (!res.ok || !url) return fail(res.body ?? `upload session not created (HTTP ${res.status})`);
        return ok({ uploadUrl: url, next: `curl -sS -X PUT --upload-file <path> '${url}'` });
      }),

    t({ name: "create_folder", description: "Create a Drive folder, optionally inside another folder.",
        inputSchema: { type: "object", properties: {
          name: { type: "string" }, parentId: { type: "string", description: "default My Drive root" },
        }, required: ["name"] } },
      async (ctx, a) => {
        const res = await ctx.http.post(DRIVE, {
          name: str(a.name), mimeType: GOOGLE_TYPES.folder,
          ...(str(a.parentId) ? { parents: [str(a.parentId)] } : {}),
        }, { query: { fields: "id,name,mimeType,webViewLink,parents", supportsAllDrives: "true" } });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "create_file", description:
        "Upload a text file to Drive, optionally converting it to a native Google file. " +
        "This is the way to create a FORMATTED document or a filled sheet in one call: " +
        "text/html + convertTo document gives a Google Doc with headings, lists, tables and " +
        "bold intact; text/csv + convertTo spreadsheet gives a Google Sheet. Without convertTo " +
        "the file is stored as-is. For a small binary file (under ~5 MB) pass contentBase64 " +
        "instead of content; for anything larger use create_upload_url.",
        inputSchema: { type: "object", properties: {
          name: { type: "string" },
          content: { type: "string", description: "text content" },
          contentBase64: { type: "string", description: "binary content, base64 (instead of content)" },
          mimeType: { type: "string", description: "type of content, e.g. text/html, text/csv, application/pdf; default text/plain" },
          convertTo: { type: "string", enum: ["document", "spreadsheet", "presentation"] },
          parentId: { type: "string", description: "folder id; default My Drive root" },
        }, required: ["name"] } },
      async (ctx, a) => {
        const convert = str(a.convertTo);
        if (convert && !GOOGLE_TYPES[convert]) return fail(`convertTo must be document, spreadsheet or presentation`);
        let content: string | Uint8Array = str(a.content);
        if (a.contentBase64 !== undefined) {
          const bytes = decodeBase64(a.contentBase64);
          if (typeof bytes === "string") return fail(bytes);
          content = bytes;
        } else if (typeof a.content !== "string") return fail("pass content (text) or contentBase64 (binary)");
        const mp = multipart({
          name: str(a.name),
          ...(convert ? { mimeType: GOOGLE_TYPES[convert] } : {}),
          ...(str(a.parentId) ? { parents: [str(a.parentId)] } : {}),
        }, content, str(a.mimeType, "text/plain"));
        const res = await ctx.http.post(DRIVE_UPLOAD, mp.body, {
          raw: true, headers: { "Content-Type": mp.contentType },
          query: { uploadType: "multipart", fields: "id,name,mimeType,webViewLink,parents", supportsAllDrives: "true" },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "update_file_content", description:
        "Replace an uploaded text file's content (.md, .txt, .csv, .json). For native Google " +
        "files use the gdocs__/gsheets__/gslides__ tools.",
        inputSchema: { type: "object", properties: {
          fileId: { type: "string" }, content: { type: "string" },
          mimeType: { type: "string", description: "default text/plain" },
        }, required: ["fileId", "content"] } },
      async (ctx, a) => {
        const res = await ctx.http.patch(`${DRIVE_UPLOAD}/${encodeURIComponent(str(a.fileId))}`, str(a.content), {
          raw: true, headers: { "Content-Type": `${str(a.mimeType, "text/plain")}; charset=UTF-8` },
          query: { uploadType: "media", fields: "id,name,mimeType,webViewLink,parents", supportsAllDrives: "true" },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "update_file", description:
        "Rename a file or folder, change its description, or move it between folders " +
        "(addParents + removeParents; get current parents from get_file).",
        inputSchema: { type: "object", properties: {
          fileId: { type: "string" }, name: { type: "string" }, description: { type: "string" },
          addParents: { type: "string", description: "folder id(s), comma-separated" },
          removeParents: { type: "string", description: "folder id(s), comma-separated" },
        }, required: ["fileId"] } },
      async (ctx, a) => {
        const res = await ctx.http.patch(`${DRIVE}/${encodeURIComponent(str(a.fileId))}`, {
          ...(str(a.name) ? { name: str(a.name) } : {}),
          ...(typeof a.description === "string" ? { description: a.description } : {}),
        }, { query: {
          fields: "id,name,mimeType,webViewLink,parents", supportsAllDrives: "true",
          ...(str(a.addParents) ? { addParents: str(a.addParents) } : {}),
          ...(str(a.removeParents) ? { removeParents: str(a.removeParents) } : {}),
        } });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "create_copy", description:
        "Copy a file (e.g. duplicate a template Doc/Sheet/Deck before filling it in).",
        inputSchema: { type: "object", properties: {
          fileId: { type: "string" }, name: { type: "string" }, parentId: { type: "string" },
        }, required: ["fileId"] } },
      async (ctx, a) => {
        const res = await ctx.http.post(`${DRIVE}/${encodeURIComponent(str(a.fileId))}/copy`, {
          ...(str(a.name) ? { name: str(a.name) } : {}),
          ...(str(a.parentId) ? { parents: [str(a.parentId)] } : {}),
        }, { query: { fields: "id,name,mimeType,webViewLink,parents", supportsAllDrives: "true" } });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "delete_file", description:
        "Move a file or folder to the Drive trash (recoverable for 30 days; not a permanent delete).",
        inputSchema: { type: "object", properties: { fileId: { type: "string" } }, required: ["fileId"] } },
      async (ctx, a) => {
        const res = await ctx.http.patch(`${DRIVE}/${encodeURIComponent(str(a.fileId))}`, { trashed: true }, {
          query: { fields: "id,name,trashed", supportsAllDrives: "true" },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "list_permissions", description: "List who a file is shared with.",
        inputSchema: { type: "object", properties: { fileId: { type: "string" } }, required: ["fileId"] } },
      async (ctx, a) => {
        const res = await ctx.http.get(`${DRIVE}/${encodeURIComponent(str(a.fileId))}/permissions`, {
          query: { fields: "permissions(id,type,role,emailAddress,domain)", supportsAllDrives: "true" },
        });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "create_permission", description:
        "Share a file: with a person or group (type user/group + emailAddress), a whole domain " +
        "(type domain + domain, e.g. okadoc.com) or anyone with the link (type anyone).",
        inputSchema: { type: "object", properties: {
          fileId: { type: "string" },
          type: { type: "string", enum: ["user", "group", "domain", "anyone"] },
          role: { type: "string", enum: ["reader", "commenter", "writer"] },
          emailAddress: { type: "string" }, domain: { type: "string" },
          notify: { type: "boolean", description: "email the person; default false" },
        }, required: ["fileId", "type", "role"] } },
      async (ctx, a) => {
        const type = str(a.type);
        if ((type === "user" || type === "group") && !str(a.emailAddress)) return fail("emailAddress is required for user/group");
        if (type === "domain" && !str(a.domain)) return fail("domain is required for type domain");
        const res = await ctx.http.post(`${DRIVE}/${encodeURIComponent(str(a.fileId))}/permissions`, {
          type, role: str(a.role),
          ...(str(a.emailAddress) ? { emailAddress: str(a.emailAddress) } : {}),
          ...(str(a.domain) ? { domain: str(a.domain) } : {}),
        }, { query: {
          supportsAllDrives: "true",
          ...(type === "user" || type === "group" ? { sendNotificationEmail: a.notify === true ? "true" : "false" } : {}),
        } });
        return res.ok ? ok(res.body) : fail(res.body);
      }),

    t({ name: "delete_permission", description: "Unshare: remove a permission id (from list_permissions).",
        inputSchema: { type: "object", properties: {
          fileId: { type: "string" }, permissionId: { type: "string" },
        }, required: ["fileId", "permissionId"] } },
      async (ctx, a) => {
        const res = await ctx.http.delete(
          `${DRIVE}/${encodeURIComponent(str(a.fileId))}/permissions/${encodeURIComponent(str(a.permissionId))}`,
          { query: { supportsAllDrives: "true" } });
        return res.ok ? ok("permission removed") : fail(res.body);
      }),
  ],
};
