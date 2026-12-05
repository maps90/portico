/**
 * Tool namespacing. Upstream tools are re-exposed as `<prefix>__<name>` so tools
 * from different services never collide and calls can be routed back. Pure
 * functions — used by the aggregator, the router, and the Portico management tools.
 */

const SEP = "__";

export function namespaceTool(prefix: string, name: string): string {
  return `${prefix}${SEP}${name}`;
}

/** Splits `prefix__name`; returns null if it isn't a namespaced tool. */
export function parseTool(full: string): { prefix: string; name: string } | null {
  const idx = full.indexOf(SEP);
  if (idx <= 0) return null;
  const name = full.slice(idx + SEP.length);
  if (!name) return null;
  return { prefix: full.slice(0, idx), name };
}

/**
 * Verbs that make a tool a write. The same mutation-verb rule jean's approval gate
 * keys on, matched against the unprefixed name's `_`-separated words.
 */
const WRITE_VERBS = new Set([
  "create", "update", "append", "insert", "replace", "delete", "add", "edit", "send",
  "reply", "react", "merge", "push", "fork", "publish", "revoke", "disconnect", "connect",
  "transition", "write", "upload",
]);

/** "write" when any word of the tool's own name is a mutation verb, else "read". */
export function classifyTool(fullName: string): "read" | "write" {
  const name = parseTool(fullName)?.name ?? fullName;
  return name.toLowerCase().split("_").some((w) => WRITE_VERBS.has(w)) ? "write" : "read";
}
