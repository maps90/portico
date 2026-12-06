import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, CircleAlert, Heart, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import {
  api,
  SpaceCallError,
  type AppSummary,
  type ApprovalMode,
  type SpaceDetail,
  type SpaceTool,
} from "../api.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { ServiceLogo } from "../components/ServiceLogo.js";
import { StatePill } from "../components/StatePill.js";
import { ago } from "../format.js";

interface CallMsg {
  type: "portico:call";
  id: number;
  tool: string;
  args: Record<string, unknown>;
}

const currentTheme = (): "light" | "dark" =>
  document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";

interface AskRequest {
  tool: SpaceTool;
  args: Record<string, unknown>;
  resolve: (allowed: boolean) => void;
}

/**
 * The trusted shell around a Space.
 *
 * The Space's HTML runs in an iframe with sandbox="allow-scripts" and NO
 * allow-same-origin: an opaque origin with no cookies, no access to this page, and (by
 * CSP) no network. Its only way out is postMessage to this page. For each message this
 * page checks: it came from that iframe, the tool is declared, the viewer approved it,
 * and for "Ask first" tools the viewer says yes in a dialog drawn HERE (the Space
 * cannot draw over or click it). Then it calls the server, which checks all of it
 * again before running the tool as the viewer.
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
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const loads = useRef(0);
  const askQueue = useRef<AskRequest[]>([]);

  const load = useCallback(async () => {
    try {
      const [detail, appList] = await Promise.all([api.space(slug), api.apps().catch(() => [])]);
      setSpace(detail);
      setApps(appList);
      setChanged(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [slug]);

  useEffect(() => {
    setSpace(null);
    setError(null);
    void load();
    void api.openSpace(slug).catch(() => undefined);
  }, [slug, load]);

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
  // Answers only the request it was shown for. ConfirmDialog also fires onCancel when
  // it closes after Allow; without this check that would deny the NEXT queued request.
  const answer = (req: AskRequest | null, allowed: boolean) => {
    if (!req || askQueue.current[0] !== req) return;
    askQueue.current.shift();
    req.resolve(allowed);
    nextAsk();
  };

  // The bridge: one private MessageChannel per Space load. Its other end goes to the
  // frame once, on its first load; a page the frame navigates to never gets it.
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
      // The Space navigated its own frame (to another page or site). Whatever loaded
      // now is not the Space the viewer approved: cut the bridge and remove the frame.
      port.current?.close();
      port.current = null;
      setNavigatedAway(true);
      return;
    }
    const channel = new MessageChannel();
    port.current = channel.port1;
    channel.port1.onmessage = (e) => handlerRef.current(e.data as Partial<CallMsg>);
    // "*" because the sandboxed frame's origin is opaque; the port is the secret.
    // The viewer's theme rides along so a Space using portico-space-1.1.0 matches Portico.
    frame.current?.contentWindow?.postMessage({ type: "portico:port", theme: currentTheme() }, "*", [channel.port2]);
  };

  // Keep the Space's theme in step when the viewer flips Portico's theme toggle.
  useEffect(() => {
    const observer = new MutationObserver(() =>
      port.current?.postMessage({ type: "portico:theme", theme: currentTheme() }),
    );
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  // A new version (reload) starts a new frame and a new channel.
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

  const remove = async () => {
    setDeleting(false);
    await api.deleteSpace(slug);
    navigate("/spaces");
  };

  if (error) {
    return (
      <>
        <BackLink />
        <p className="text-fg-muted">{error === "not_found" ? "This Space doesn't exist, or it was deleted." : error}</p>
      </>
    );
  }
  if (!space) {
    return (
      <>
        <BackLink />
        <div className="skeleton h-64 rounded-card" />
      </>
    );
  }

  const showApproval = space.needsApproval || reviewing;

  return (
    <div className="flex min-h-[calc(100dvh-5rem)] flex-col">
      <BackLink />
      <header className="mb-3 flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">{space.title}</h1>
          <p className="text-[13px] text-fg-muted">
            by {space.mine ? "you" : space.ownerEmail} · updated {ago(space.updatedAt)} · v{space.version}
          </p>
          {space.description ? <p className="mt-1 max-w-[80ch] text-sm text-fg-muted">{space.description}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={`btn btn-outline btn-sm ${space.favorited ? "text-danger" : ""}`}
            aria-pressed={space.favorited}
            onClick={toggleFavorite}
          >
            <Heart size={14} fill={space.favorited ? "currentColor" : "none"} aria-hidden="true" />
            {space.favorites}
          </button>
          {space.tools.length && !showApproval ? (
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setReviewing(true)}>
              <ShieldCheck size={14} aria-hidden="true" /> Permissions
            </button>
          ) : null}
          {space.mine ? (
            <button type="button" className="btn btn-quiet btn-sm btn-danger-quiet" onClick={() => setDeleting(true)}>
              <Trash2 size={14} aria-hidden="true" /> Delete
            </button>
          ) : null}
        </div>
      </header>

      {changed ? (
        <div className="mb-3 flex items-center gap-3 rounded-[10px] border border-warn-line bg-warn-soft p-3 text-sm text-warn">
          <CircleAlert size={15} aria-hidden="true" />
          <span className="flex-1">The owner changed this Space since you opened it.</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => void load()}>
            <RefreshCw size={14} aria-hidden="true" /> Reload
          </button>
        </div>
      ) : null}

      {showApproval ? (
        <ApprovalScreen
          space={space}
          apps={apps}
          onCancel={space.needsApproval ? () => navigate("/spaces") : () => setReviewing(false)}
          onApproved={(next) => {
            setSpace(next);
            setReviewing(false);
          }}
        />
      ) : navigatedAway ? (
        <section className="card flex items-start gap-3 border-warn-line bg-warn-soft text-sm text-warn">
          <CircleAlert size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-medium">This Space tried to leave its page, so Portico stopped it.</p>
            <p className="mt-1">
              A Space may not navigate to other pages or sites. Its tools are disconnected. Tell the owner (
              {space.mine ? "you" : space.ownerEmail}) if this is unexpected.
            </p>
          </div>
        </section>
      ) : (
        <iframe
          ref={frame}
          key={space.version}
          title={space.title}
          src={`/s/${encodeURIComponent(slug)}/raw?v=${space.version}`}
          sandbox="allow-scripts"
          onLoad={onFrameLoad}
          className="min-h-[70dvh] w-full flex-1 rounded-card border border-line bg-bg"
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

function BackLink(): JSX.Element {
  return (
    <Link to="/spaces" className="mb-3 inline-flex items-center gap-1.5 text-[13px] text-fg-muted no-underline hover:text-fg">
      <ArrowLeft size={14} aria-hidden="true" /> Spaces
    </Link>
  );
}

/** "This Space wants these tools": per tool Always allow / Ask first, grouped by app. */
function ApprovalScreen({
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

  if (space.tools.length === 0) {
    // Nothing to approve: a pure page. Saving an empty set just clears needsApproval.
    return (
      <section className="card">
        <p className="text-sm">This Space uses no tools.</p>
        <button type="button" className="btn btn-accent btn-sm mt-3" onClick={() => void approve()}>
          Open
        </button>
      </section>
    );
  }

  return (
    <section className="card mx-auto w-full max-w-3xl">
      <h2 className="text-[15px] font-semibold">This Space runs as you</h2>
      <p className="mt-1 text-[13px] text-fg-muted">
        It uses your own connections. Choose what it may do: <b>Always allow</b> runs without asking;{" "}
        <b>Ask first</b> asks you every time. If the owner changes the Space, you are asked again. Its owner
        wrote this page, so anything you let it read, they could make it show or send elsewhere: only allow
        what you would share with them.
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
        const usable = app && (app.state === "connected" || app.state === "built_in");
        return (
          <div key={prefix} className="mt-4 overflow-hidden rounded-[10px] border border-line">
            <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-2">
              {app ? <ServiceLogo id={app.id} /> : null}
              <span className="font-medium">{app?.displayName ?? prefix}</span>
              {app ? <StatePill state={app.state} id={app.id} /> : null}
              {app && !usable && app.connectUrl ? (
                <a className="btn btn-outline btn-sm" href={app.connectUrl}>
                  Connect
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

      {error ? (
        <p className="mt-3 text-[13px] text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-accent btn-sm" disabled={busy} onClick={() => void approve()}>
          Approve
        </button>
      </div>
    </section>
  );
}
