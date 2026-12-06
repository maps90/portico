import type { ConnectionState } from "../api.js";

/** Colour never carries the meaning alone — every state also says its name. */
const STATE: Record<ConnectionState, { label: string; className: string }> = {
  connected: { label: "Connected", className: "badge badge-connected" },
  expired: { label: "Expired", className: "badge badge-expired" },
  not_connected: { label: "Not connected", className: "badge" },
  unavailable: { label: "Not configured", className: "badge" },
  built_in: { label: "Built-in", className: "badge badge-connected" },
  not_allowed: { label: "Not available to you", className: "badge" },
};

/** The env keys an operator must set to make an unconfigured service linkable. */
export const envHint = (id: string): string => {
  const key = `PORTICO_UPSTREAM_${id.replace(/-/g, "_").toUpperCase()}`;
  return `Set ${key}_CLIENT_ID and ${key}_CLIENT_SECRET to enable this service.`;
};

export function StatePill({ state, id }: { state: ConnectionState; id?: string }): JSX.Element {
  const s = STATE[state];
  return (
    <span className={s.className} {...(state === "unavailable" && id ? { title: envHint(id) } : {})}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      {s.label}
    </span>
  );
}
