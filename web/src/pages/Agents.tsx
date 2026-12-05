import { useEffect, useState, type FormEvent } from "react";
import { Bot, Check, Copy, LoaderCircle, Pencil, Plus, Trash2 } from "lucide-react";
import { api, type Agent } from "../api.js";
import { PageHeader } from "../Layout.js";
import { ConfirmDialog } from "../components/ConfirmDialog.js";
import { TokenReveal } from "../components/TokenReveal.js";
import { useSession } from "../session.js";
import { ago } from "../format.js";

const config = (endpoint: string, token: string): string =>
  JSON.stringify(
    {
      mcpServers: {
        portico: { type: "http", url: endpoint, headers: { Authorization: `Bearer ${token}` } },
      },
    },
    null,
    2,
  );

/** Agents: how to connect one, one named token per agent, and who's been using them. */
export function Agents(): JSX.Element {
  const { newToken, setNewToken, reload } = useSession();
  const [endpoint, setEndpoint] = useState("");
  const [agents, setAgents] = useState<Agent[] | null>(null);
  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<Agent | null>(null);
  const [rotating, setRotating] = useState(false);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api.agents().then(
      (r) => {
        setEndpoint(r.endpoint);
        setAgents(r.agents);
      },
      (err) => setError(String(err?.message ?? err)),
    );

  useEffect(() => {
    void load();
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const { token } = await api.createAgent(name);
      setNewToken(token);
      setName("");
      setAdding(false);
      await Promise.all([load(), reload()]);
    });
  };

  const revoke = (agent: Agent) => {
    setRevoking(null);
    void run(async () => {
      setAgents(await api.revokeAgent(agent.id));
      await reload();
    });
  };

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    const { id, name: next } = editing;
    void run(async () => {
      setAgents(await api.renameAgent(id, next));
      setEditing(null);
    });
  };

  const rotate = () => {
    setRotating(false);
    void run(async () => {
      const { token } = await api.rotateToken();
      setNewToken(token);
      await Promise.all([load(), reload()]);
    });
  };

  const snippet = config(endpoint || "https://portico.okadoc.net/mcp", newToken ?? "YOUR_TOKEN");
  const copyConfig = async () => {
    await navigator.clipboard.writeText(snippet);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <>
      <PageHeader title="Agents">
        Give each agent (Claude Code, Jean, a script) its own token, so you can see what each one does and
        revoke one without breaking the rest.
      </PageHeader>

      <section className="card">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-[15px] font-semibold">Connect an agent</h2>
          {!adding ? (
            <button type="button" className="btn btn-accent btn-sm" onClick={() => setAdding(true)}>
              <Plus size={14} aria-hidden="true" /> Add agent
            </button>
          ) : null}
        </div>

        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-[13px]">
          <dt className="text-fg-muted">Endpoint</dt>
          <dd className="min-w-0 truncate font-mono text-accent">{endpoint || "…"}</dd>
          <dt className="text-fg-muted">Auth</dt>
          <dd>
            <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>
          </dd>
        </dl>

        {adding ? (
          <form onSubmit={add} className="mt-4 flex flex-wrap items-center gap-2">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
              placeholder="Name it, e.g. Claude Code laptop"
              aria-label="Agent name"
              className="min-w-[220px] flex-1 rounded-[10px] border border-line-strong bg-surface px-3 py-2 text-sm"
            />
            <button type="submit" className="btn btn-accent btn-sm" disabled={busy || !name.trim()}>
              {busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : null}
              Create token
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </form>
        ) : null}

        {newToken ? (
          <div className="mt-4">
            <TokenReveal token={newToken} onDismiss={() => setNewToken(null)} />
          </div>
        ) : null}

        <div className="relative mt-4">
          <pre className="overflow-x-auto rounded-[10px] border border-line bg-surface-2 p-4 font-mono text-[12.5px] leading-relaxed">
            {snippet}
          </pre>
          <button
            type="button"
            className="btn btn-outline btn-sm absolute right-2 top-2 bg-surface"
            onClick={() => void copyConfig()}
          >
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            {copied ? "Copied" : "Copy config"}
          </button>
        </div>
        <p className="mt-2 text-[13px] text-fg-muted">
          {newToken
            ? "The config above has your new token in it. Copy it before you leave this page."
            : "Add an agent to get a token, then paste the config into your MCP client."}
        </p>
      </section>

      <section className="card">
        <h2 className="text-[15px] font-semibold">
          Connected agents <span className="font-normal text-fg-subtle">({agents?.length ?? "…"})</span>
        </h2>
        {agents === null ? (
          <div className="skeleton mt-4 h-16" />
        ) : agents.length === 0 ? (
          <p className="mt-2 text-sm text-fg-muted">
            No agents yet. Click <b>Add agent</b> above to get your first token.
          </p>
        ) : (
          <ul className="mt-3 list-none p-0">
            {agents.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line py-3">
                <Bot size={16} className="shrink-0 text-fg-subtle" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  {editing?.id === a.id ? (
                    <form onSubmit={saveName} className="flex items-center gap-2">
                      <input
                        autoFocus
                        value={editing.name}
                        maxLength={60}
                        aria-label="Agent name"
                        onChange={(e) => setEditing({ id: a.id, name: e.target.value })}
                        onKeyDown={(e) => e.key === "Escape" && setEditing(null)}
                        className="min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-2 py-1 text-sm"
                      />
                      <button type="submit" className="btn btn-outline btn-sm" disabled={busy || !editing.name.trim()}>
                        Save
                      </button>
                      <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                    </form>
                  ) : (
                    <div className="truncate font-medium">{a.name}</div>
                  )}
                  <div className="text-[13px] text-fg-muted">
                    {a.clientName ? `${a.clientName}${a.clientVersion ? ` ${a.clientVersion}` : ""}` : "not seen yet"}
                    {" · "}created {ago(a.createdAt)} · last used {ago(a.lastUsedAt)}
                  </div>
                </div>
                {editing?.id !== a.id ? (
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    onClick={() => setEditing({ id: a.id, name: a.name })}
                    disabled={busy}
                  >
                    <Pencil size={14} aria-hidden="true" /> Rename
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn-quiet btn-sm btn-danger-quiet"
                  onClick={() => setRevoking(a)}
                  disabled={busy}
                >
                  <Trash2 size={14} aria-hidden="true" /> Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
        {error ? (
          <p className="mt-3 text-[13px] text-danger" role="alert">
            {error}
          </p>
        ) : null}
      </section>

      <section className="card border-line">
        <h2 className="text-[15px] font-semibold">Revoke all</h2>
        <p className="mt-1 text-[13px] text-fg-muted">
          If a token leaked: revoke every token you hold and get one new one. Every agent stops working until you
          paste the new token in.
        </p>
        <button
          type="button"
          className="btn btn-outline btn-sm btn-danger-quiet mt-3"
          onClick={() => setRotating(true)}
          disabled={busy}
        >
          Revoke all and make a new token
        </button>
      </section>

      <ConfirmDialog
        open={revoking !== null}
        title={`Revoke ${revoking?.name ?? "this agent"}?`}
        body="Its token stops working immediately. Your other agents are not affected."
        confirmLabel="Revoke"
        onConfirm={() => revoking && revoke(revoking)}
        onCancel={() => setRevoking(null)}
      />
      <ConfirmDialog
        open={rotating}
        title="Revoke every token?"
        body="Every agent using Portico, Jean included, stops working until you paste in the new token."
        confirmLabel="Revoke all"
        onConfirm={rotate}
        onCancel={() => setRotating(false)}
      />
    </>
  );
}
