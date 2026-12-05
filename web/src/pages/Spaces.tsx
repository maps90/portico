import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { api, type SpaceCard } from "../api.js";
import { PageHeader } from "../Layout.js";
import { SpaceCardView } from "../components/SpaceCardView.js";

type Filter = "all" | "mine" | "shared";

/** Gallery of Spaces: live apps Okadoc members built for each other. */
export function Spaces(): JSX.Element {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [spaces, setSpaces] = useState<SpaceCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const t = window.setTimeout(() => {
      api.spaces(filter, query.trim()).then(setSpaces, (e) => setError(String(e?.message ?? e)));
    }, query ? 200 : 0);
    return () => window.clearTimeout(t);
  }, [filter, query]);

  const favorite = (slug: string, on: boolean) => {
    setSpaces((list) =>
      (list ?? []).map((s) => (s.slug === slug ? { ...s, favorited: on, favorites: s.favorites + (on ? 1 : -1) } : s)),
    );
    void api.favoriteSpace(slug, on).catch(() => undefined);
  };

  const recent = (spaces ?? [])
    .filter((s) => s.lastOpenedAt)
    .sort((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""))
    .slice(0, 3);

  const grid = (list: SpaceCard[]) => (
    <ul className="grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
      {list.map((s) => (
        <SpaceCardView key={s.slug} space={s} onFavorite={(on) => favorite(s.slug, on)} />
      ))}
    </ul>
  );

  return (
    <>
      <PageHeader title="Spaces">
        Small live apps Okadoc members built for each other. A Space runs as you, with your own connections,
        and only uses the tools you approve.
      </PageHeader>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-[10px] border border-line bg-surface px-3 py-1.5">
          <Search size={14} className="text-fg-subtle" aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search Spaces"
            aria-label="Search Spaces"
            className="w-full bg-transparent text-sm outline-none placeholder:text-fg-subtle"
          />
        </label>
        <div role="tablist" aria-label="Whose Spaces" className="flex rounded-[10px] border border-line bg-surface p-0.5">
          {([
            ["all", "All"],
            ["mine", "Mine"],
            ["shared", "Shared with me"],
          ] as const).map(([v, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={filter === v}
              onClick={() => setFilter(v)}
              className={
                "rounded-lg px-3 py-1.5 text-[13px] " +
                (filter === v ? "bg-surface-2 font-medium text-fg" : "text-fg-muted hover:text-fg")
              }
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error ? <p className="text-danger">{error}</p> : null}

      {spaces === null && !error ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="skeleton h-[112px] rounded-card" />
          ))}
        </div>
      ) : spaces && spaces.length === 0 ? (
        <section className="card text-sm text-fg-muted">
          {query || filter !== "all" ? (
            "No Spaces match."
          ) : (
            <>
              <p className="font-medium text-fg">No Spaces yet.</p>
              <p className="mt-1">
                Ask your agent to build one, for example: “publish a Portico Space that shows open SRE Jira issues
                and firing Grafana alerts”. It uses <code className="font-mono">portico__publish_space</code>.
              </p>
            </>
          )}
        </section>
      ) : spaces ? (
        <>
          {recent.length && !query && filter === "all" ? (
            <section className="mb-8">
              <h2 className="mb-3 text-sm font-semibold">Recently opened</h2>
              {grid(recent)}
            </section>
          ) : null}
          <section>
            <h2 className="mb-1 text-sm font-semibold">{filter === "mine" ? "Your Spaces" : "All Spaces"}</h2>
            <p className="mb-3 text-[13px] text-fg-muted">Use the heart to keep the ones you rely on at the top.</p>
            {grid(spaces)}
          </section>
        </>
      ) : null}
    </>
  );
}
