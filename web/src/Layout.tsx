import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { Activity, Bot, Home, LayoutGrid, LayoutTemplate, LogOut, Menu, X } from "lucide-react";
import { Brand } from "./components/Brand.js";
import { ThemeToggle } from "./components/ThemeToggle.js";
import { Banner, type BannerKind } from "./components/Banner.js";
import { useSession } from "./session.js";

const NAV = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/apps", label: "Apps", icon: LayoutGrid, end: false },
  { to: "/agents", label: "Agents", icon: Bot, end: false },
  { to: "/spaces", label: "Spaces", icon: LayoutTemplate, end: false },
  { to: "/activity", label: "Activity", icon: Activity, end: false },
];

const CONNECT_ERRORS: Record<string, string> = {
  declined: "You declined the authorization, so nothing was linked.",
  not_configured: "That service has no OAuth client configured on this instance.",
  unknown_service: "That service isn't in this instance's registry.",
  expired_link: "That connect link had already been used. Try connecting again.",
  invalid_callback: "The provider's response was incomplete. Try connecting again.",
  begin_failed: "Couldn't start the connection. Try again.",
  exchange_failed: "The provider rejected the authorization. Try again.",
};

/**
 * Reads the outcome the connect flow redirected back with, then strips it from the
 * URL, so a refresh doesn't replay a stale "Connected" banner.
 */
function takeConnectNotice(): { kind: BannerKind; message: string } | null {
  const params = new URLSearchParams(window.location.search);
  const connected = params.get("connected");
  const failed = params.get("connect_error");
  if (!connected && !failed) return null;
  window.history.replaceState({}, "", window.location.pathname);
  if (connected) return { kind: "success", message: `${connected} is connected. Its tools are live now.` };
  return { kind: "error", message: CONNECT_ERRORS[failed ?? ""] ?? "Couldn't connect that service." };
}

function NavItems({ onPick }: { onPick?: () => void }): JSX.Element {
  return (
    <ul className="flex list-none flex-col gap-0.5 p-0">
      {NAV.map(({ to, label, icon: Icon, end }) => (
        <li key={to}>
          <NavLink
            to={to}
            end={end}
            onClick={onPick}
            className={({ isActive }) =>
              "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm no-underline transition-colors " +
              (isActive
                ? "bg-accent-soft font-medium text-accent"
                : "text-fg-muted hover:bg-surface-2 hover:text-fg")
            }
          >
            <Icon size={16} strokeWidth={1.9} aria-hidden="true" />
            {label}
          </NavLink>
        </li>
      ))}
    </ul>
  );
}

function Footer(): JSX.Element {
  const { me } = useSession();
  return (
    <div className="flex items-center gap-1 border-t border-line pt-3">
      <span className="min-w-0 flex-1 truncate text-[13px] text-fg-muted" title={me.email ?? ""}>
        {me.email}
      </span>
      <ThemeToggle />
      <a className="btn btn-quiet btn-sm btn-icon" href="/logout" aria-label="Sign out" title="Sign out">
        <LogOut size={14} aria-hidden="true" />
      </a>
    </div>
  );
}

/** The app frame: sidebar on wide screens, a top bar with a drawer on phones. */
export function Layout(): JSX.Element {
  const [notice, setNotice] = useState(takeConnectNotice);
  const [drawer, setDrawer] = useState(false);
  const location = useLocation();

  useEffect(() => setDrawer(false), [location.pathname]);

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[232px_1fr]">
      <aside className="sticky top-0 hidden h-dvh flex-col gap-6 border-r border-line bg-surface px-3 py-5 md:flex">
        <div className="px-2">
          <Brand />
        </div>
        <nav aria-label="Main" className="flex-1">
          <NavItems />
        </nav>
        <Footer />
      </aside>

      <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-surface px-4 py-3 md:hidden">
        <Brand />
        <button
          type="button"
          className="btn btn-quiet btn-icon"
          aria-label={drawer ? "Close menu" : "Open menu"}
          aria-expanded={drawer}
          onClick={() => setDrawer((d) => !d)}
        >
          {drawer ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
        </button>
      </header>
      {drawer ? (
        <div className="border-b border-line bg-surface px-3 pb-3 md:hidden">
          <nav aria-label="Main">
            <NavItems onPick={() => setDrawer(false)} />
          </nav>
          <div className="mt-3">
            <Footer />
          </div>
        </div>
      ) : null}

      <main
        className={`mx-auto w-full px-4 pb-16 pt-6 md:px-8 md:pt-10 ${
          // A Space is an app: give it the whole width.
          location.pathname.startsWith("/s/") ? "max-w-none pb-6 md:pt-6" : "max-w-5xl"
        }`}
      >
        {notice ? (
          <Banner kind={notice.kind} message={notice.message} onDismiss={() => setNotice(null)} />
        ) : null}
        <Outlet />
      </main>
    </div>
  );
}

/** Page heading with an optional one-line description, shared by every page. */
export function PageHeader({ title, children }: { title: string; children?: React.ReactNode }): JSX.Element {
  return (
    <header className="mb-6">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {children ? <p className="mt-1 max-w-[70ch] text-fg-muted">{children}</p> : null}
    </header>
  );
}
