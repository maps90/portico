/**
 * Old tool names kept working after the 5 Dec 2026 Google split, so Jean prompts and
 * habits don't break. Served, never listed, until the date below; then delete this.
 */
const UNTIL = new Date("2027-01-04T00:00:00Z");

export const TOOL_ALIASES: Record<string, { to: string; until: Date }> = {
  gdrive__list_sheets: { to: "gsheets__list_sheets", until: UNTIL },
  gdrive__read_sheet: { to: "gsheets__read_sheet", until: UNTIL },
  gdrive__read_presentation: { to: "gslides__read_presentation", until: UNTIL },
  gdocs__list_documents: { to: "gdrive__list_documents", until: UNTIL },
};
