import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api, type ActivityRange, type Agent, type ToolCall } from "../api.js";
import { PageHeader } from "../Layout.js";
import { clock, dayLabel } from "../format.js";

const RANGES: { value: ActivityRange; label: string }[] = [
  { value: "24h", label: "24 h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
];

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}): JSX.Element {
  return (
    <div role="group" aria-label={label} className="flex rounded-[10px] border border-line bg-surface p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={
            "rounded-lg px-3 py-1.5 text-[13px] " +
            (value === o.value ? "bg-surface-2 font-medium text-fg" : "text-fg-muted hover:text-fg")
          }
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Activity: your tool calls. What ran, through which agent, how long, and whether it worked. */
export function ActivityPage(): JSX.Element {
  const [params, setParams] = useSearchParams();
  const status = params.get("status") === "errors" ? "errors" : "all";
  const range = (["24h", "7d", "30d"].includes(params.get("range") ?? "") ? params.get("range") : "7d") as ActivityRange;
  const app = params.get("app") ?? "";
  const via = params.get("via") ?? "";

  const [calls, setCalls] = useState<ToolCall[] | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [error, setError] = useState<string | null>(null);

  const set = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
  };

  useEffect(() => {
    void api.agents().then((r) => setAgents(r.agents), () => undefined);
  }, []);

  useEffect(() => {
    setCalls(null);
    api.activity({ range, status, app, via }).then(setCalls, (err) => setError(String(err?.message ?? err)));
  }, [range, status, app, via]);

  // Apps seen in this range, plus the current filter so it stays selectable.
  const apps = useMemo(() => [...new Set([...(calls ?? []).map((c) => c.app), ...(app ? [app] : [])])].sort(), [calls, app]);

  const groups = useMemo(() => {
    const out: { day: string; rows: ToolCall[] }[] = [];
    for (const c of calls ?? []) {
      const day = dayLabel(c.startedAt);
      const last = out[out.length - 1];
      if (last && last.day === day) last.rows.push(c);
      else out.push({ day, rows: [c] });
    }
    return out;
  }, [calls]);

  const select = "rounded-[10px] border border-line bg-surface px-3 py-1.5 text-sm";

  return (
    <>
      <PageHeader title="Activity">
        Every tool call your agents made through Portico. Only the tool, timing and outcome are kept, never
        what was sent or returned, and only for 30 days.
      </PageHeader>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented
          label="Status"
          value={status}
          options={[
            { value: "all", label: "All" },
            { value: "errors", label: "Errors" },
          ]}
          onChange={(v) => set("status", v === "all" ? "" : v)}
        />
        <Segmented label="Range" value={range} options={RANGES} onChange={(v) => set("range", v === "7d" ? "" : v)} />
        <select className={select} value={app} onChange={(e) => set("app", e.target.value)} aria-label="App">
          <option value="">All apps</option>
          {apps.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </select>
        <select className={select} value={via} onChange={(e) => set("via", e.target.value)} aria-label="Agent">
          <option value="">All agents</option>
          {agents.map((a) => (
            <option key={a.id} value={`agent:${a.id}`}>
              {a.name}
            </option>
          ))}
        </select>
      </div>

      {error ? <p className="text-danger">{error}</p> : null}

      <section className="card overflow-x-auto p-0">
        {calls === null ? (
          <div className="p-6">
            <div className="skeleton h-24" />
          </div>
        ) : calls.length === 0 ? (
          <p className="p-6 text-sm text-fg-muted">No tool calls in this range.</p>
        ) : (
          <table className="w-full min-w-[640px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs uppercase tracking-wide text-fg-subtle">
                <th className="px-4 py-2.5 font-medium">Time</th>
                <th className="px-4 py-2.5 font-medium">App</th>
                <th className="px-4 py-2.5 font-medium">Tool</th>
                <th className="px-4 py-2.5 font-medium">Agent</th>
                <th className="px-4 py-2.5 text-right font-medium">Duration</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.day}>
                <tr>
                  <th colSpan={6} className="bg-surface-2 px-4 py-1.5 text-left text-xs font-medium text-fg-muted">
                    {g.day}
                  </th>
                </tr>
                {g.rows.map((c) => (
                  <tr key={c.id} className="border-t border-line">
                    <td className="px-4 py-2.5 tabular-nums text-fg-muted">{clock(c.startedAt)}</td>
                    <td className="px-4 py-2.5">{c.app}</td>
                    <td className="px-4 py-2.5">
                      <code className="font-mono text-[13px]">{c.tool}</code>
                    </td>
                    <td className="px-4 py-2.5 text-fg-muted">{c.viaLabel}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums text-fg-muted">{c.durationMs} ms</td>
                    <td className="px-4 py-2.5">
                      {c.status === "ok" ? (
                        <span className="text-accent">✓ OK</span>
                      ) : (
                        <span className="text-danger">
                          ✕ Failed{" "}
                          <span className="text-xs text-fg-subtle">
                            {c.errorCode === "exception" ? "(error)" : "(tool error)"}
                          </span>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        )}
      </section>
    </>
  );
}
