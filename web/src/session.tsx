import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { CircleAlert } from "lucide-react";
import { api, NotSignedIn, type Me } from "./api.js";
import { SignIn } from "./components/SignIn.js";
import { PortalSkeleton } from "./components/Skeleton.js";

interface Session {
  me: Me;
  /** The one-time token from login, an Add agent, or a rotate. Null once dismissed. */
  newToken: string | null;
  setNewToken: (token: string | null) => void;
  reload: () => Promise<void>;
}

const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error("useSession outside SessionProvider");
  return s;
}

type Status = "loading" | "signed-out" | "ready" | "error";

/**
 * Loads the signed-in user once for every page, and claims the token minted at login
 * exactly once (the server clears it on read). The token lives here, not in a page,
 * so moving between pages can't lose the one chance to copy it.
 */
export function SessionProvider({ children }: { children: ReactNode }): JSX.Element {
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<Me | null>(null);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [claimed, setClaimed] = useState(false);

  const reload = useCallback(async () => {
    try {
      setMe(await api.me());
      setStatus("ready");
    } catch (err) {
      if (err instanceof NotSignedIn) {
        setStatus("signed-out");
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (status !== "ready" || claimed) return;
    setClaimed(true);
    void api
      .pendingToken()
      .then((token) => token && setNewToken(token))
      .catch(() => {
        /* A missing hand-off is not worth interrupting the page for. */
      });
  }, [status, claimed]);

  if (status === "signed-out") return <SignIn />;

  if (status === "error") {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center text-fg-muted">
        <CircleAlert size={24} aria-hidden="true" />
        <div>
          <p>Couldn't reach portico.</p>
          <p className="mt-1 text-[13px]">{error}</p>
        </div>
        <button type="button" className="btn btn-outline" onClick={() => void reload()}>
          Try again
        </button>
      </main>
    );
  }

  if (status === "loading" || !me) {
    return (
      <main className="mx-auto max-w-3xl px-4 pt-12">
        <PortalSkeleton />
      </main>
    );
  }

  return (
    <SessionContext.Provider value={{ me, newToken, setNewToken, reload }}>
      {children}
    </SessionContext.Provider>
  );
}
