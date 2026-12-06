import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Search } from "lucide-react";
import { api, type AppSummary } from "../api.js";
import { PageHeader } from "../Layout.js";
import { ServiceLogo } from "../components/ServiceLogo.js";
import { StatePill } from "../components/StatePill.js";

type Tab = "all" | "connected" | "available";

/** Connected by you, or built in for everyone: its tools work now. */
const usable = (s: AppSummary["state"]) => s === "connected" || s === "built_in";

/** Apps catalogue: every service Portico reaches, and whether you've connected it. */
export function Apps(): JSX.Element {
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");

  useEffect(() => {
    api.apps().then(setApps, (err) => setError(String(err?.message ?? err)));
  }, []);

  const counts = useMemo(() => {
    const list = apps ?? [];
    return {
      all: list.length,
      connected: list.filter((a) => usable(a.state)).length,
      available: list.filter((a) => !usable(a.state)).length,
    };
  }, [apps]);

  const categories = useMemo(() => [...new Set((apps ?? []).map((a) => a.category))].sort(), [apps]);

  const shown = (apps ?? []).filter((a) => {
    if (tab === "connected" && !usable(a.state)) return false;
    if (tab === "available" && usable(a.state)) return false;
    if (category && a.category !== category) return false;
    const q = query.trim().toLowerCase();
    return !q || `${a.displayName} ${a.description}`.toLowerCase().includes(q);
  });

  return (
    <>
      <PageHeader title="Apps">
        Services Portico reaches. Connect one and its tools appear in every agent that uses your token.
      </PageHeader>

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="Filter apps" className="flex rounded-[10px] border border-line bg-surface p-0.5">
          {(["all", "connected", "available"] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={
                "rounded-lg px-3 py-1.5 text-[13px] capitalize " +
                (tab === t ? "bg-surface-2 font-medium text-fg" : "text-fg-muted hover:text-fg")
              }
            >
              {t} <span className="tabular-nums text-fg-subtle">{counts[t]}</span>
            </button>
          ))}
        </div>
        <label className="flex min-w-[180px] flex-1 items-center gap-2 rounded-[10px] border border-line bg-surface px-3 py-1.5">
          <Search size={14} className="text-fg-subtle" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search apps"
            aria-label="Search apps"
            className="w-full bg-transparent text-sm outline-none placeholder:text-fg-subtle"
          />
        </label>
        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          aria-label="Category"
          className="rounded-[10px] border border-line bg-surface px-3 py-1.5 text-sm"
        >
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      </div>

      {error ? <p className="text-danger">{error}</p> : null}

      {apps === null && !error ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-[120px] rounded-card" />
          ))}
        </div>
      ) : shown.length === 0 && apps ? (
        <p className="text-fg-muted">No apps match.</p>
      ) : (
        <ul className="grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((a) => (
            <li key={a.id}>
              <Link
                to={`/apps/${a.id}`}
                className="flex h-full flex-col gap-3 rounded-card border border-line bg-surface p-4 text-fg no-underline shadow-card transition-colors hover:border-line-strong"
              >
                <div className="flex items-start gap-3">
                  <ServiceLogo id={a.id} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{a.displayName}</div>
                    <div className="text-xs text-fg-subtle">
                      {a.category} · {a.toolCount === null ? (a.state === "connected" || a.state === "built_in" ? "tools unavailable right now" : "connect to see tools") : `${a.toolCount} tools`}
                    </div>
                  </div>
                </div>
                <p className="line-clamp-2 flex-1 text-[13px] text-fg-muted">{a.description}</p>
                <div>
                  <StatePill state={a.state} restricted={a.restricted} />
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
