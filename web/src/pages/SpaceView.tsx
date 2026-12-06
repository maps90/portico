import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useNavigate, useParams } from "react-router-dom";
import { Check, CircleAlert, ExternalLink, Heart, Link2, Menu, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import {
  api,
  SpaceCallError,
  type AppSummary,
  type ApprovalMode,
  type SpaceDetail,
  type SpaceTool,
} from "../api.js";
import { Brand } from "../components/Brand.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { ServiceLogo } from "../components/ServiceLogo.js";
import { StatePill } from "../components/StatePill.js";
import { ThemeToggle } from "../components/ThemeToggle.js";
import { ago } from "../format.js";

interface CallMsg {
  type: "portico:call";
  id: number;
  tool: string;
  args: Record<string, unknown>;
}

const currentTheme = (): "light" | "dark" =>
  document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";

/** Deep-link state lives in the URL hash: #k=v&k2=v2 (strings only, capped). */
const MAX_PARAMS_LEN = 2048;
const readParams = (): Record<string, string> =>
  Object.fromEntries(new URLSearchParams(window.location.hash.replace(/^#/, "")).entries());
const writeParams = (params: unknown): void => {
  if (!params || typeof params !== "object" || Array.isArray(params)) return;
  const entries = Object.entries(params as Record<string, unknown>)
    .filter(([k, v]) => typeof k === "string" && k.length <= 64 && typeof v === "string")
    .slice(0, 30) as [string, string][];
  const hash = new URLSearchParams(entries).toString();
  if (hash.length > MAX_PARAMS_LEN) return;
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${hash ? `#${hash}` : ""}`);
};

interface AskRequest {
  tool: SpaceTool;
  args: Record<string, unknown>;
  resolve: (allowed: boolean) => void;
}

const usable = (a: AppSummary | undefined): boolean => !!a && (a.state === "connected" || a.state === "built_in");

const NAV = [
  { to: "/", label: "Home" },
  { to: "/apps", label: "Apps" },
  { to: "/agents", label: "Agents" },
  { to: "/spaces", label: "Spaces" },
  { to: "/activity", label: "Activity" },
];

/**
 * A Space, full screen: a slim top bar and the Space below it.
 *
 * The Space's HTML runs in an iframe with sandbox="allow-scripts" and NO
 * allow-same-origin: an opaque origin with no cookies, no access to this page, and (by
 * CSP) no network. Its only way out is a private MessageChannel this page hands it on
 * the frame's first load. For each call this page checks the tool is declared and
 * approved, asks the viewer in its own dialog for "Ask first" tools, then calls the
 * server, which checks all of it again before running the tool as the viewer. If the
 * frame ever loads a second document (the Space navigated away), the channel is cut.
 */
export function SpaceView(): JSX.Element {
  const { slug = "" } = useParams();
  const navigate = useNavigate();
  const [space, setSpace] = useState<SpaceDetail | null>(null);
  const [apps, setApps] = useState<AppSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [changed, setChanged] = useState(false);
  const [ask, setAsk] = useState<AskRequest | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [navigatedAway, setNavigatedAway] = useState(false);
  const [menu, setMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const loads = useRef(0);
  const askQueue = useRef<AskRequest[]>([]);

  const loadApps = useCallback(() => api.apps().then(setApps).catch(() => undefined), []);
  const load = useCallback(async () => {
    try {
      const [detail] = await Promise.all([api.space(slug), loadApps()]);
      setSpace(detail);
      setChanged(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [slug, loadApps]);

  useEffect(() => {
    setSpace(null);
    setError(null);
    void load();
    void api.openSpace(slug).catch(() => undefined);
  }, [slug, load]);

  // Coming back from a Connect tab: refresh which apps are usable.
  useEffect(() => {
    const refresh = () => document.visibilityState === "visible" && void loadApps();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadApps]);

  // "Ask first" prompts, one at a time, in arrival order.
  const nextAsk = useCallback(() => setAsk(askQueue.current[0] ?? null), []);
  const confirm = useCallback(
    (tool: SpaceTool, args: Record<string, unknown>) =>
      new Promise<boolean>((resolve) => {
        askQueue.current.push({ tool, args, resolve });
        if (askQueue.current.length === 1) nextAsk();
      }),
    [nextAsk],
  );
  // Answers only the request it was shown for: ConfirmDialog also fires onCancel when
  // it closes after Allow, which must not deny the NEXT queued request.
  const answer = (req: AskRequest | null, allowed: boolean) => {
    if (!req || askQueue.current[0] !== req) return;
    askQueue.current.shift();
    req.resolve(allowed);
    nextAsk();
  };

  const handlerRef = useRef<(msg: Partial<CallMsg>) => void>(() => undefined);
  useEffect(() => {
    if (!space || space.needsApproval) return;
    const tools = new Map(space.tools.map((t) => [t.name, t]));
    const reply = (id: number, payload: Record<string, unknown>) =>
      port.current?.postMessage({ type: "portico:result", id, ...payload });

    handlerRef.current = async (msg: Partial<CallMsg>) => {
      if (!msg || msg.type !== "portico:call" || typeof msg.id !== "number" || typeof msg.tool !== "string") return;
      const id = msg.id;
      const args = msg.args && typeof msg.args === "object" && !Array.isArray(msg.args) ? msg.args : {};
      const tool = tools.get(msg.tool);
      if (!tool) return reply(id, { ok: false, error: "not_declared", message: `This Space does not declare '${msg.tool}'.` });
      if (!tool.mode) return reply(id, { ok: false, error: "needs_approval", message: `'${tool.name}' is not approved.` });

      let confirmed = false;
      if (tool.mode === "ask") {
        confirmed = await confirm(tool, args);
        if (!confirmed) return reply(id, { ok: false, error: "denied", message: "You declined this action." });
      }
      try {
        const result = await api.callSpaceTool(slug, { tool: tool.name, args, version: space.version, confirmed });
        reply(id, { ok: true, result });
      } catch (err) {
        if (err instanceof SpaceCallError && err.code === "space_changed") setChanged(true);
        const code = err instanceof SpaceCallError ? err.code : "error";
        reply(id, { ok: false, error: code, message: err instanceof Error ? err.message : String(err) });
      }
    };
  }, [space, slug, confirm]);

  const onFrameLoad = () => {
    loads.current += 1;
    if (loads.current > 1) {
      port.current?.close();
      port.current = null;
      setNavigatedAway(true);
      return;
    }
    const channel = new MessageChannel();
    port.current = channel.port1;
    channel.port1.onmessage = (e) => {
      const msg = e.data as { type?: string; params?: unknown };
      if (msg?.type === "portico:params") return writeParams(msg.params);
      handlerRef.current(e.data as Partial<CallMsg>);
    };
    // "*" because the sandboxed frame's origin is opaque; the port is the secret.
    frame.current?.contentWindow?.postMessage(
      { type: "portico:port", theme: currentTheme(), params: readParams() },
      "*",
      [channel.port2],
    );
  };

  useEffect(() => {
    const observer = new MutationObserver(() =>
      port.current?.postMessage({ type: "portico:theme", theme: currentTheme() }),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    loads.current = 0;
    setNavigatedAway(false);
    return () => {
      port.current?.close();
      port.current = null;
    };
  }, [space?.version, space?.needsApproval]);

  const toggleFavorite = () => {
    if (!space) return;
    const on = !space.favorited;
    setSpace({ ...space, favorited: on, favorites: space.favorites + (on ? 1 : -1) });
    void api.favoriteSpace(slug, on).catch(() => undefined);
  };

  const copyLink = async () => {
    await navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const remove = async () => {
    setDeleting(false);
    await api.deleteSpace(slug);
    navigate("/spaces");
  };

  if (error || !space) {
    return (
      <Centered>
        {error ? (
          <section className="card">
            <p className="text-fg-muted">
              {error === "not_found" ? "This Space doesn't exist, or it was deleted." : error}
            </p>
            <Link to="/spaces" className="btn btn-outline btn-sm mt-4">
              All Spaces
            </Link>
          </section>
        ) : (
          <div className="skeleton h-72 rounded-card" />
        )}
      </Centered>
    );
  }

  if (space.needsApproval || reviewing) {
    return (
      <Centered>
        <ApprovalCard
          space={space}
          apps={apps}
          onCancel={space.needsApproval ? () => navigate("/spaces") : () => setReviewing(false)}
          onApproved={(next) => {
            setSpace(next);
            setReviewing(false);
          }}
        />
      </Centered>
    );
  }

  return (
    <div className="flex h-dvh flex-col bg-bg">
      <header className="relative flex h-11 shrink-0 items-center gap-3 border-b border-line bg-surface px-3 text-[13px]">
        <Link to="/" aria-label="Portico home" className="no-underline">
          <Brand />
        </Link>
        <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2">
          <Link to="/spaces" className="text-fg-muted no-underline hover:text-fg">
            Spaces
          </Link>
          <span className="text-fg-subtle">/</span>
          <span className="truncate font-medium">{space.title}</span>
          <span className="hidden truncate text-fg-subtle md:inline">
            by {space.mine ? "you" : space.ownerEmail} · v{space.version}
          </span>
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <span className="mr-2 hidden items-center gap-1.5 text-accent sm:inline-flex" title="Calls run with your own connections">
            <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" /> Running as you
          </span>
          <button
            type="button"
            className={`btn btn-quiet btn-sm ${space.favorited ? "text-danger" : ""}`}
            aria-pressed={space.favorited}
            aria-label={space.favorited ? "Remove from favourites" : "Add to favourites"}
            onClick={toggleFavorite}
          >
            <Heart size={14} fill={space.favorited ? "currentColor" : "none"} aria-hidden="true" />
            {space.favorites}
          </button>
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => void copyLink()} title="Copy a link to this view">
            {copied ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
            <span className="hidden lg:inline">{copied ? "Copied" : "Copy link"}</span>
          </button>
          {space.tools.length ? (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setReviewing(true)}>
              <ShieldCheck size={14} aria-hidden="true" />
              <span className="hidden lg:inline">Permissions</span>
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-outline btn-sm"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
          >
            <Menu size={14} aria-hidden="true" /> Menu
          </button>
        </div>
        {menu ? (
          <div
            role="menu"
            className="absolute right-3 top-11 z-20 w-56 rounded-card border border-line bg-surface p-2 shadow-float"
          >
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} role="menuitem" className="block rounded-lg px-3 py-2 text-sm text-fg no-underline hover:bg-surface-2">
                {n.label}
              </NavLink>
            ))}
            {space.mine ? (
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-danger hover:bg-danger-soft"
                onClick={() => {
                  setMenu(false);
                  setDeleting(true);
                }}
              >
                <Trash2 size={14} aria-hidden="true" /> Delete this Space
              </button>
            ) : null}
            <div className="mt-1 flex items-center justify-between border-t border-line px-3 pt-2 text-[13px] text-fg-muted">
              Theme <ThemeToggle />
            </div>
          </div>
        ) : null}
      </header>

      {changed ? (
        <div className="flex items-center gap-3 border-b border-warn-line bg-warn-soft px-4 py-2 text-sm text-warn">
          <CircleAlert size={15} aria-hidden="true" />
          <span className="flex-1">The owner changed this Space since you opened it.</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden="true" /> Reload
          </button>
        </div>
      ) : null}

      {navigatedAway ? (
        <div className="p-6">
          <section className="card mx-auto flex max-w-2xl items-start gap-3 border-warn-line bg-warn-soft text-sm text-warn">
            <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-medium">This Space tried to leave its page, so Portico stopped it.</p>
              <p className="mt-1">
                A Space may not navigate to other pages or sites. Its tools are disconnected. Tell the owner (
                {space.mine ? "you" : space.ownerEmail}) if this is unexpected.
              </p>
            </div>
          </section>
        </div>
      ) : (
        <iframe
          ref={frame}
          key={space.version}
          title={space.title}
          src={`/s/${encodeURIComponent(slug)}/raw?v=${space.version}`}
          sandbox="allow-scripts"
          onLoad={onFrameLoad}
          className="w-full flex-1 border-0 bg-bg"
        />
      )}

      <ConfirmDialog
        open={ask !== null}
        title={ask ? `Allow “${space.title}” to run ${ask.tool.name}?` : ""}
        body={ask ? `This ${ask.tool.access === "write" ? "changes something" : "reads data"} in ${ask.tool.app}, as you. Everything it will send:` : ""}
        detail={ask ? JSON.stringify(ask.args, null, 2) : undefined}
        confirmLabel="Allow once"
        onConfirm={() => answer(ask, true)}
        onCancel={() => answer(ask, false)}
      />
      <ConfirmDialog
        open={deleting}
        title={`Delete “${space.title}”?`}
        body="Its link stops working for everyone. This can't be undone from the portal."
        confirmLabel="Delete"
        onConfirm={() => void remove()}
        onCancel={() => setDeleting(false)}
      />
    </div>
  );
}

/** The pre-open screens: logo above one centered card, nothing else. */
function Centered({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <main className="flex min-h-dvh flex-col items-center bg-bg px-4 py-10 md:py-16">
      <Link to="/" aria-label="Portico home" className="mb-6 no-underline">
        <Brand />
      </Link>
      <div className="w-full max-w-2xl">{children}</div>
    </main>
  );
}

/**
 * "This Space runs as you": the tools it wants, grouped by app, each app's status
 * with a Connect link (new tab; this card refreshes on return). Approve stays off
 * until every app it needs is usable, as on workbench.
 */
function ApprovalCard({
  space,
  apps,
  onCancel,
  onApproved,
}: {
  space: SpaceDetail;
  apps: AppSummary[];
  onCancel: () => void;
  onApproved: (next: SpaceDetail) => void;
}): JSX.Element {
  const [modes, setModes] = useState<Record<string, ApprovalMode>>(() =>
    Object.fromEntries(
      space.tools.map((t) => [t.name, t.mode ?? t.previousMode ?? (t.access === "read" ? "allow" : "ask")]),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byApp = useMemo(() => {
    const groups = new Map<string, SpaceTool[]>();
    for (const t of space.tools) groups.set(t.app, [...(groups.get(t.app) ?? []), t]);
    return [...groups.entries()];
  }, [space.tools]);
  const appFor = (prefix: string) => apps.find((a) => a.toolPrefix === prefix);
  const blocked = byApp.map(([prefix]) => prefix).filter((p) => !usable(appFor(p)));
  const allAllowed = space.tools.every((t) => modes[t.name] === "allow");
  const setAll = (names: string[], mode: ApprovalMode) =>
    setModes((m) => ({ ...m, ...Object.fromEntries(names.map((n) => [n, mode])) }));

  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      onApproved(await api.approveSpace(space.slug, modes));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h1 className="text-xl font-semibold tracking-tight">{space.title}</h1>
      <p className="mt-1 text-[13px] text-fg-muted">
        by {space.mine ? "you" : space.ownerEmail} · updated {ago(space.updatedAt)} · v{space.version}
      </p>
      {space.description ? <p className="mt-3 text-[15px]">{space.description}</p> : null}

      {space.tools.length === 0 ? (
        <p className="mt-4 text-sm text-fg-muted">This Space uses no tools.</p>
      ) : (
        <>
          <p className="mt-4 text-sm text-fg-muted">
            This Space runs as you, with your connections. Choose what it may do: <b className="text-fg">Always allow</b>{" "}
            runs without asking; <b className="text-fg">Ask first</b> asks you every time. If the owner changes the Space,
            you are asked again. Its owner wrote this page, so anything you let it read, they could make it show or send
            elsewhere.
          </p>
          <label className="mt-3 flex items-center justify-end gap-2 text-[13px]">
            Allow all
            <input
              type="checkbox"
              checked={allAllowed}
              onChange={(e) => setAll(space.tools.map((t) => t.name), e.target.checked ? "allow" : "ask")}
            />
          </label>

          {byApp.map(([prefix, tools]) => {
            const app = appFor(prefix);
            return (
              <div key={prefix} className="mt-3 overflow-hidden rounded-[10px] border border-line">
                <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-2">
                  {app ? <ServiceLogo id={app.id} /> : null}
                  <span className="font-medium">{app?.displayName ?? prefix}</span>
                  {app ? <StatePill state={app.state} id={app.id} restricted={app.restricted} /> : null}
                  {app && !usable(app) && app.connectUrl && app.state !== "not_allowed" ? (
                    <a className="btn btn-outline btn-sm" href={app.connectUrl} target="_blank" rel="noopener">
                      Connect <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  ) : null}
                  <label className="ml-auto flex items-center gap-2 text-[13px]">
                    Allow all for {app?.displayName ?? prefix}
                    <input
                      type="checkbox"
                      checked={tools.every((t) => modes[t.name] === "allow")}
                      onChange={(e) => setAll(tools.map((t) => t.name), e.target.checked ? "allow" : "ask")}
                    />
                  </label>
                </div>
                <ul className="list-none p-0">
                  {tools.map((t) => (
                    <li key={t.name} className="flex flex-wrap items-center gap-3 border-t border-line px-3 py-2 first:border-t-0">
                      <code className="min-w-0 flex-1 truncate font-mono text-[13px] text-accent">{t.name}</code>
                      <span className={`badge ${t.access === "write" ? "badge-expired" : ""}`}>
                        {t.access === "write" ? "Writes" : "Reads"}
                      </span>
                      {t.mode === null && t.previousMode === null && space.tools.some((x) => x.previousMode !== null) ? (
                        <span className="badge">new</span>
                      ) : null}
                      <div role="radiogroup" aria-label={`${t.name} permission`} className="flex rounded-lg border border-line p-0.5">
                        {(["allow", "ask"] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            role="radio"
                            aria-checked={modes[t.name] === m}
                            onClick={() => setModes((x) => ({ ...x, [t.name]: m }))}
                            className={
                              "rounded-md px-2.5 py-1 text-xs " +
                              (modes[t.name] === m ? "bg-surface-2 font-medium text-fg" : "text-fg-muted hover:text-fg")
                            }
                          >
                            {m === "allow" ? "Always allow" : "Ask first"}
                          </button>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}

          {blocked.length ? (
            <div className="mt-4 rounded-[10px] border border-line bg-surface-2 p-3 text-[13px]">
              {blocked.map((p) => {
                const app = appFor(p);
                const name = app?.displayName ?? p;
                return (
                  <p key={p} className="mb-1 last:mb-0">
                    {app?.state === "not_allowed" ? (
                      <>
                        <b>You don't have access to {name}.</b> Only people on its allowlist can use it; ask a Portico admin.
                      </>
                    ) : !app || app.state === "unavailable" ? (
                      <>
                        <b>{name} isn't set up on this Portico</b>, so this Space can't run yet.
                      </>
                    ) : (
                      <>
                        <b>Connect {name} to continue.</b> This Space acts through your own connections. Connect in the new
                        tab, then come back here: this page updates when you return.
                      </>
                    )}
                  </p>
                );
              })}
            </div>
          ) : null}
        </>
      )}

      {error ? (
        <p className="mt-3 text-[13px] text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-outline btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-accent btn-sm"
          disabled={busy || blocked.length > 0}
          onClick={() => void approve()}
        >
          {space.tools.length ? "Approve" : "Open"}
        </button>
      </div>
    </section>
  );
}
