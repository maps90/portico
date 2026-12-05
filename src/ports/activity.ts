/** Activity: a per-user log of tool calls. Never stores arguments or results. */

export type CallStatus = "ok" | "failed";
export type CallErrorCode = "tool_error" | "exception";

export interface ToolCallEntry {
  id: string;
  userId: string;
  /** "agent:<tokenId>" (stage 4 adds "space:<slug>"). */
  via: string;
  /** Full namespaced name, e.g. "jira__search". */
  tool: string;
  /** Prefix before "__", or "portico". */
  app: string;
  startedAt: Date;
  durationMs: number;
  status: CallStatus;
  errorCode: CallErrorCode | null;
}

export interface ActivityQuery {
  since: Date;
  status: "all" | "errors";
  app?: string;
  via?: string;
  limit: number;
}

export interface ToolCallLog {
  record(e: Omit<ToolCallEntry, "id">): Promise<void>;
  /** Newest first. */
  list(userId: string, q: ActivityQuery): Promise<ToolCallEntry[]>;
  /** Deletes entries started before `before`; returns how many. */
  prune(before: Date): Promise<number>;
}
