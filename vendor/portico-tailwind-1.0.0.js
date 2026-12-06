/*
 * Tailwind for Spaces, in Portico's colours. Load in a Space (after the stylesheet,
 * which defines the colour variables and the light/dark switch):
 *   <link rel="stylesheet" href="/vendor/portico-space-1.1.0.css">
 *   <script src="/vendor/portico-space-1.1.0.js"></script>
 *   <script src="/vendor/portico-tailwind-1.0.0.js"></script>
 * Then write classes exactly as in the Portico portal:
 *   <div class="rounded-card border border-line bg-surface p-6 text-fg">…</div>
 *   <span class="text-fg-muted dark:text-fg">…</span>
 * Colours: bg, surface, surface-2, fg, fg-muted, fg-subtle, line, line-strong,
 * accent(-fg/-soft/-line), warn(-soft/-line), danger(-soft), ring, chart-1…6.
 * `dark:` follows the viewer's Portico theme. Tailwind 4.3.4 compiles in the browser
 * (no network needed). Served immutable: ship a new version to change it.
 */
(function () {
  "use strict";
  var theme = document.createElement("style");
  theme.setAttribute("type", "text/tailwindcss");
  theme.textContent = [
    "@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));",
    "@theme {",
    "  --font-sans: 'Inter Variable', Inter, system-ui, -apple-system, sans-serif;",
    "  --font-mono: ui-monospace, 'SF Mono', Menlo, monospace;",
    "  --color-bg: var(--bg);",
    "  --color-surface: var(--surface);",
    "  --color-surface-2: var(--surface-2);",
    "  --color-fg: var(--fg);",
    "  --color-fg-muted: var(--fg-muted);",
    "  --color-fg-subtle: var(--fg-subtle);",
    "  --color-line: var(--border);",
    "  --color-line-strong: var(--border-strong);",
    "  --color-accent: var(--accent);",
    "  --color-accent-fg: var(--accent-fg);",
    "  --color-accent-soft: var(--accent-soft);",
    "  --color-accent-line: var(--accent-line);",
    "  --color-warn: var(--warn);",
    "  --color-warn-soft: var(--warn-soft);",
    "  --color-warn-line: var(--warn-line);",
    "  --color-danger: var(--danger);",
    "  --color-danger-soft: var(--danger-soft);",
    "  --color-ring: var(--ring);",
    "  --color-chart-1: var(--chart-1); --color-chart-2: var(--chart-2); --color-chart-3: var(--chart-3);",
    "  --color-chart-4: var(--chart-4); --color-chart-5: var(--chart-5); --color-chart-6: var(--chart-6);",
    "  --radius-card: 14px;",
    "  --shadow-card: var(--shadow-sm);",
    "}",
  ].join("\n");
  (document.head || document.documentElement).appendChild(theme);
  var s = document.createElement("script");
  s.src = "/vendor/tailwindcss-browser-4.3.4.js";
  (document.head || document.documentElement).appendChild(s);
})();
