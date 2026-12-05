import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, CircleAlert, CircleCheck, KeyRound } from "lucide-react";
import { api, type AppSummary, type SpaceCard, type ToolCall } from "../api.js";
import { SpaceCardView } from "../components/SpaceCardView.js";
import { PageHeader } from "../Layout.js";
import { ServiceLogo } from "../components/ServiceLogo.js";
import { useSession } from "../session.js";
import { clock } from "../format.js";

/** Home: what needs you now. Token waiting, services to fix, calls that failed. */
export function Home(): JSX.Element {
  const { me, newToken } = useSession();
  const [apps, setApps] = useState<AppSummary[] | null>(null);
  const [failures, setFailures] = useState<ToolCall[] | null>(null);
  const [spaces, setSpaces] = useState<SpaceCard[]>([]);

  useEffect(() => {
    void api.apps().then(setApps).catch(() => setApps([]));
    void api.spaces().then(setSpaces).catch(() => setSpaces([]));
    void api
      .activity({ range: "24h", status: "errors" })
      .then((c) => setFailures(c.slice(0, 5)))
      .catch(() => setFailures([]));
  }, []);

  const attention = (apps ?? []).filter(
    (a) => a.state === "expired" || (a.state === "connected" && a.missingScopes?.length),
  );
  const connected = (apps ?? []).filter((a) => a.state === "connected" || a.state === "built_in").length;

  return (
    <>
      <PageHeader title="Home">
        One token, every service. {connected} of {apps?.length ?? "…"} apps connected, {me.tokenCount}{" "}
        {me.tokenCount === 1 ? "agent" : "agents"}.
      </PageHeader>

      {me.tokenCount === 0 && !newToken ? (
        <section className="card flex items-center gap-3">
          <KeyRound size={18} className="shrink-0 text-fg-subtle" aria-hidden="true" />
          <p className="flex-1 text-sm">Add your first agent to get a token for Claude Code, Jean or any MCP client.</p>
          <Link to="/agents" className="btn btn-accent btn-sm">
            Add agent <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </section>
      ) : null}

      {newToken ? (
        <section className="card flex items-center gap-3 border-accent-line bg-accent-soft">
          <KeyRound size={18} className="shrink-0 text-accent" aria-hidden="true" />
          <p className="flex-1 text-sm">Your new token is ready. Copy it before you leave Portico.</p>
          <Link to="/agents" className="btn btn-accent btn-sm">
            Copy token <ArrowRight size={14} aria-hidden="true" />
          </Link>
        </section>
      ) : null}

      {(() => {
        // Favourites first, then the most recently opened; at most six.
        const mineToShow = [
          ...spaces.filter((s) => s.favorited),
          ...spaces
            .filter((s) => !s.favorited && s.lastOpenedAt)
            .sort((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? "")),
        ].slice(0, 6);
        return mineToShow.length ? (
          <section className="mb-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-[15px] font-semibold">Your Spaces</h2>
              <Link to="/spaces" className="text-[13px] text-fg-muted">
                All Spaces
              </Link>
            </div>
            <ul className="grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-3">
              {mineToShow.map((s) => (
                <SpaceCardView
                  key={s.slug}
                  space={s}
                  onFavorite={(on) => {
                    setSpaces((l) => l.map((x) => (x.slug === s.slug ? { ...x, favorited: on, favorites: x.favorites + (on ? 1 : -1) } : x)));
                    void api.favoriteSpace(s.slug, on).catch(() => undefined);
                  }}
                />
              ))}
            </ul>
          </section>
        ) : null;
      })()}

      <section className="card">
        <h2 className="text-[15px] font-semibold">Needs attention</h2>
        {apps === null ? (
          <div className="skeleton mt-4 h-10" />
        ) : attention.length === 0 ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-fg-muted">
            <CircleCheck size={15} className="text-accent" aria-hidden="true" /> Everything is connected.
          </p>
        ) : (
          <ul className="mt-3 list-none p-0">
            {attention.map((a) => (
              <li key={a.id} className="flex items-center gap-3 border-t border-line py-3">
                <ServiceLogo id={a.id} />
                <div className="min-w-0 flex-1">
                  <Link to={`/apps/${a.id}`} className="font-medium text-fg no-underline hover:underline">
                    {a.displayName}
                  </Link>
                  <p className="text-[13px] text-fg-muted">
                    {a.state === "expired" ? "Authorization expired." : "Missing permissions its tools need."}
                  </p>
                </div>
                {a.connectUrl ? (
                  <a className="btn btn-outline btn-sm" href={a.connectUrl}>
                    Reconnect
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-[15px] font-semibold">Failed calls, last 24 hours</h2>
          <Link to="/activity?status=errors" className="text-[13px] text-fg-muted">
            All activity
          </Link>
        </div>
        {failures === null ? (
          <div className="skeleton mt-4 h-10" />
        ) : failures.length === 0 ? (
          <p className="mt-2 flex items-center gap-2 text-sm text-fg-muted">
            <CircleCheck size={15} className="text-accent" aria-hidden="true" /> No failed calls in the last 24
            hours.
          </p>
        ) : (
          <ul className="mt-3 list-none p-0">
            {failures.map((c) => (
              <li key={c.id} className="flex items-center gap-3 border-t border-line py-2.5 text-sm">
                <CircleAlert size={14} className="shrink-0 text-danger" aria-hidden="true" />
                <span className="w-12 shrink-0 tabular-nums text-fg-muted">{clock(c.startedAt)}</span>
                <code className="min-w-0 flex-1 truncate font-mono text-[13px]">{c.tool}</code>
                <span className="hidden text-fg-muted sm:inline">{c.viaLabel}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
