import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, CircleAlert, LoaderCircle, Unplug } from "lucide-react";
import { api, type AppDetail } from "../api.js";
import { ServiceLogo } from "../components/ServiceLogo.js";
import { StatePill, envHint } from "../components/StatePill.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";

/** One app: connect state, scopes, and every tool it gives your agents. */
export function AppDetailPage(): JSX.Element {
  const { id = "" } = useParams();
  const [app, setApp] = useState<AppDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = () => api.app(id).then(setApp, (err) => setError(String(err?.message ?? err)));
  useEffect(() => {
    setApp(null);
    setError(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const disconnect = async () => {
    setConfirming(false);
    setBusy(true);
    try {
      await api.disconnect(id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <Link to="/apps" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-fg-muted no-underline hover:text-fg">
      <ArrowLeft size={14} aria-hidden="true" /> Apps
    </Link>
  );

  if (error === "unknown_app") {
    return (
      <>
        {back}
        <p className="text-fg-muted">There's no app called “{id}”.</p>
      </>
    );
  }
  if (!app) {
    return (
      <>
        {back}
        {error ? <p className="text-danger">{error}</p> : <div className="skeleton h-40 rounded-card" />}
      </>
    );
  }

  const reads = app.tools.filter((t) => t.access === "read").length;
  const missing = app.missingScopes ?? [];

  return (
    <>
      {back}
      <section className="card">
        <div className="flex flex-wrap items-start gap-4">
          <ServiceLogo id={app.id} />
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold tracking-tight">{app.displayName}</h1>
            <p className="mt-0.5 text-fg-muted">{app.description}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
              <StatePill state={app.state} id={app.id} restricted={app.restricted} />
              <span>{app.category}</span>
              <span>·</span>
              <span>{app.kind === "builtin" ? "served by Portico" : "proxied MCP"}</span>
            </div>
          </div>
          <div className="flex gap-2">
            {app.state === "connected" ? (
              <>
                {missing.length && app.connectUrl ? (
                  <a className="btn btn-accent btn-sm" href={app.connectUrl}>
                    Reconnect
                  </a>
                ) : null}
                <button
                  type="button"
                  className="btn btn-outline btn-sm btn-danger-quiet"
                  disabled={busy}
                  onClick={() => setConfirming(true)}
                >
                  {busy ? (
                    <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Unplug size={14} aria-hidden="true" />
                  )}
                  Disconnect
                </button>
              </>
            ) : app.connectUrl ? (
              <a className="btn btn-accent btn-sm" href={app.connectUrl}>
                {app.state === "expired" ? "Reconnect" : "Connect"}
              </a>
            ) : null}
          </div>
        </div>

        {app.state === "unavailable" && app.auth === "oauth" ? (
          <p className="mt-4 text-[13px] text-fg-muted">{envHint(app.id)}</p>
        ) : null}
        {app.state === "not_allowed" ? (
          <p className="mt-4 text-[13px] text-fg-muted">
            Only people on this app's allowlist can use it. Ask a Portico admin if you need access.
          </p>
        ) : app.auth !== "oauth" ? (
          <p className="mt-4 text-[13px] text-fg-muted">
            {app.state === "unavailable"
              ? "Built in, but not configured on this Portico yet."
              : app.restricted
                ? `No Connect needed, but only people on this app's allowlist can use it (you are on it). It uses one shared read-only account, so treat what it returns as sensitive.`
                : app.auth === "portico-jwt"
                  ? `Every Okadoc member has this, no Connect needed. It runs as you: ${app.displayName} sees your own account and permissions.`
                  : `Every Okadoc member has this, no Connect needed. It uses one shared read-only account.`}
          </p>
        ) : null}
        {missing.length ? (
          <p className="mt-4 flex items-start gap-2 rounded-[10px] border border-warn-line bg-warn-soft p-3 text-[13px] text-warn">
            <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              Missing permissions: <code className="font-mono">{missing.join(", ")}</code>. Reconnect to grant
              them; until then some tools fail.
            </span>
          </p>
        ) : null}
      </section>

      <section className="card">
        <h2 className="text-[15px] font-semibold">
          Tools <span className="font-normal text-fg-subtle">({app.tools.length})</span>
        </h2>
        {app.tools.length === 0 ? (
          <p className="mt-2 text-sm text-fg-muted">
            {app.kind === "proxied" && app.state !== "connected" && app.state !== "built_in"
              ? "This app's tools come from its own server. Connect it to see them."
              : "No tools."}
          </p>
        ) : (
          <>
            <p className="mt-1 text-[13px] text-fg-muted">
              {reads} read, {app.tools.length - reads} write. Writes change something in {app.displayName}.
            </p>
            <ul className="mt-3 list-none p-0">
              {app.tools.map((t) => (
                <li key={t.name} className="grid grid-cols-[1fr_auto] gap-x-4 border-t border-line py-3">
                  <code className="font-mono text-[13px] text-accent">{t.name}</code>
                  <span className={`badge row-span-2 self-start ${t.access === "write" ? "badge-expired" : ""}`}>
                    {t.access === "write" ? "Writes" : "Reads"}
                  </span>
                  <p className="mt-1 line-clamp-3 text-[13px] text-fg-muted">{t.description}</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <ConfirmDialog
        open={confirming}
        title={`Disconnect ${app.displayName}?`}
        body="Portico forgets your authorization, and its tools stop working in every agent until you connect again."
        confirmLabel="Disconnect"
        onConfirm={() => void disconnect()}
        onCancel={() => setConfirming(false)}
      />
    </>
  );
}
