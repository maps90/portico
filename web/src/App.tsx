import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { SessionProvider } from "./session.js";
import { Layout } from "./Layout.js";
import { Home } from "./pages/Home.js";
import { Apps } from "./pages/Apps.js";
import { AppDetailPage } from "./pages/AppDetail.js";
import { Agents } from "./pages/Agents.js";
import { ActivityPage } from "./pages/Activity.js";
import { Spaces } from "./pages/Spaces.js";
import { SpaceView } from "./pages/SpaceView.js";

/** The portal: a sidebar app. Routes here must match PORTAL_ROUTES on the server. */
export function App(): JSX.Element {
  return (
    <BrowserRouter>
      <SessionProvider>
        <Routes>
          {/* A Space is full screen: its own slim bar, no portal sidebar. */}
          <Route path="s/:slug" element={<SpaceView />} />
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="apps" element={<Apps />} />
            <Route path="apps/:id" element={<AppDetailPage />} />
            <Route path="agents" element={<Agents />} />
            <Route path="activity" element={<ActivityPage />} />
            <Route path="spaces" element={<Spaces />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </SessionProvider>
    </BrowserRouter>
  );
}
