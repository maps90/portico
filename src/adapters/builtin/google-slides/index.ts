import type { BuiltinProvider } from "../../../ports/builtin.js";
import { SLIDES, enc, fail, objectId, ok, reply, str, t } from "../google-common.js";

/**
 * Google Slides on its own `google-slides` connection (scope `presentations`, since the
 * 5 Dec 2026 split). read_presentation moved here from gdrive (old name aliased until
 * 2027-01-04); pass format "json" for element ids. Write tools carry a mutation verb.
 */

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



/** Which placeholder takes `title` and which takes `body`, per predefined layout. */
const LAYOUTS: Record<string, { title?: string; body?: string }> = {
  TITLE_AND_BODY: { title: "TITLE", body: "BODY" },
  TITLE: { title: "CENTERED_TITLE", body: "SUBTITLE" },
  TITLE_ONLY: { title: "TITLE" },
  SECTION_HEADER: { title: "TITLE" },
  MAIN_POINT: { title: "TITLE" },
  BIG_NUMBER: { title: "TITLE", body: "BODY" },
  BLANK: {},
};

export const googleSlidesProvider: BuiltinProvider = {
  id: "google-slides",
  toolPrefix: "gslides",
  tools: [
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
    t({ name: "create_presentation", description:
        "Create an empty Google Slides deck (it starts with one title slide). Returns presentationId.",
        inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
      async (ctx, a) => reply(await ctx.http.post(SLIDES, { title: str(a.title) },
        { query: { fields: "presentationId,title,slides.objectId" } }))),

    t({ name: "create_slide", description:
        "Add a slide with a title and body text. Layouts: TITLE_AND_BODY (default; body is the " +
        "bulleted area, one line per bullet), TITLE (centered title + subtitle), TITLE_ONLY, " +
        "SECTION_HEADER, MAIN_POINT, BIG_NUMBER, BLANK. Returns the new slide's objectId.",
        inputSchema: { type: "object", properties: {
          presentationId: { type: "string" },
          layout: { type: "string", enum: Object.keys(LAYOUTS) },
          title: { type: "string" },
          body: { type: "string" },
          notes: { type: "string", description: "speaker notes" },
          insertionIndex: { type: "number", description: "0-based position; default end of deck" },
        }, required: ["presentationId"] } },
      async (ctx, a) => {
        const layout = str(a.layout, "TITLE_AND_BODY");
        const slots = LAYOUTS[layout];
        if (!slots) return fail(`unknown layout ${layout}`);
        const slide = objectId("slide");
        const mappings: object[] = [];
        const inserts: object[] = [];
        for (const key of ["title", "body"] as const) {
          const text = str(a[key]);
          if (!text) continue;
          const type = slots[key];
          if (!type) return fail(`layout ${layout} has no ${key} placeholder`);
          const id = objectId(key);
          mappings.push({ layoutPlaceholder: { type, index: 0 }, objectId: id });
          inserts.push({ insertText: { objectId: id, text } });
        }
        const presentation = enc(str(a.presentationId));
        const res = await ctx.http.post(`${SLIDES}/${presentation}:batchUpdate`, {
          requests: [
            { createSlide: {
              objectId: slide,
              slideLayoutReference: { predefinedLayout: layout },
              placeholderIdMappings: mappings,
              ...(typeof a.insertionIndex === "number" ? { insertionIndex: a.insertionIndex } : {}),
            } },
            ...inserts,
          ],
        });
        if (!res.ok) return fail(res.body);
        const notes = str(a.notes);
        if (notes) {
          // The notes shape's id exists only once the slide does, so it takes a read.
          const page = await ctx.http.get(`${SLIDES}/${presentation}/pages/${slide}`);
          const notesId = (page.body as any)?.slideProperties?.notesPage?.notesProperties?.speakerNotesObjectId;
          if (!page.ok || typeof notesId !== "string") return fail({ slideObjectId: slide, error: "slide added, notes not set", detail: page.body });
          const n = await ctx.http.post(`${SLIDES}/${presentation}:batchUpdate`, {
            requests: [{ insertText: { objectId: notesId, text: notes } }],
          });
          if (!n.ok) return fail({ slideObjectId: slide, error: "slide added, notes not set", detail: n.body });
        }
        return ok({ slideObjectId: slide });
      }),

    t({ name: "replace_text", description:
        "Replace every occurrence of some text across the whole deck, e.g. template " +
        "placeholders like {{customer}}.",
        inputSchema: { type: "object", properties: {
          presentationId: { type: "string" }, find: { type: "string" }, replace: { type: "string" },
          matchCase: { type: "boolean", description: "default true" },
        }, required: ["presentationId", "find", "replace"] } },
      async (ctx, a) => reply(await ctx.http.post(`${SLIDES}/${enc(str(a.presentationId))}:batchUpdate`, {
        requests: [{ replaceAllText: {
          containsText: { text: str(a.find), matchCase: a.matchCase !== false },
          replaceText: str(a.replace),
        } }],
      }))),

    t({ name: "delete_slide", description:
        "Delete a slide (or any page element) by objectId, from gdrive__read_presentation format json.",
        inputSchema: { type: "object", properties: {
          presentationId: { type: "string" }, objectId: { type: "string" },
        }, required: ["presentationId", "objectId"] } },
      async (ctx, a) => reply(await ctx.http.post(`${SLIDES}/${enc(str(a.presentationId))}:batchUpdate`, {
        requests: [{ deleteObject: { objectId: str(a.objectId) } }],
      }))),

    t({ name: "update_presentation", description:
        "Run raw Slides API batchUpdate requests for anything else: images (createImage), " +
        "shapes, tables, text styling, moving or duplicating slides. " +
        "See developers.google.com/slides/api/reference/rest/v1/presentations/request.",
        inputSchema: { type: "object", properties: {
          presentationId: { type: "string" },
          requests: { type: "array", items: { type: "object" } },
        }, required: ["presentationId", "requests"] } },
      async (ctx, a) => {
        if (!Array.isArray(a.requests) || a.requests.length === 0) return fail("requests must be a non-empty array");
        return reply(await ctx.http.post(`${SLIDES}/${enc(str(a.presentationId))}:batchUpdate`, { requests: a.requests }));
      }),
  ],
};
