import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { BuiltinProvider, RestResponse } from "../../../ports/builtin.js";
import { enc, fail, ok, str, t } from "../google-common.js";

/**
 * Grafana's HTTP API as the viewer. Portico sends a per-user token in X-Portico-JWT;
 * Grafana's auth.jwt maps its email to that person's own account (auto sign-up off),
 * so they see exactly the dashboards and datasources their Grafana role allows. Read
 * only: nothing here changes Grafana.
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v !== null && typeof v === "object" ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const MAX_POINTS = 500;

/** Grafana's answer, with a 401 explained: auth.jwt has no auto sign-up. */
function answer(res: RestResponse, shape: (body: unknown) => unknown = (b) => b): CallToolResult {
  if (res.status === 401 || res.status === 403) {
    return fail(
      `Grafana refused (${res.status}). If you have never used Grafana, sign in to Grafana once with ` +
        "Google at https://grafana.okadoc.net so your account exists, then try again. Otherwise your " +
        `Grafana role does not allow this. ${JSON.stringify(res.body)}`,
    );
  }
  return res.ok ? ok(shape(res.body)) : fail(res.body);
}

/** "1h", "30m", "7d" → Grafana's relative "now-1h". Anything else falls back to 1h. */
const since = (range: unknown): string => {
  const r = str(range, "1h").trim();
  return /^\d+[smhdw]$/.test(r) ? `now-${r}` : "now-1h";
};

/**
 * Data frames from /api/ds/query → one series per frame: its labels and [time, value]
 * points (first 500). Loki frames carry log lines; those come back as `lines`.
 */
export function compactFrames(body: unknown): unknown[] {
  const out: unknown[] = [];
  for (const [refId, result] of Object.entries(obj(obj(body).results))) {
    const r = obj(result);
    if (r.error) out.push({ refId, error: r.error });
    for (const frame of arr(r.frames)) {
      const f = obj(frame);
      const fields = arr(obj(f.schema).fields).map(obj);
      const values = arr(obj(f.data).values).map(arr);
      const lineIdx = fields.findIndex((x) => x.name === "Line" || x.name === "line");
      if (lineIdx >= 0) {
        const lines = values[lineIdx] ?? [];
        const tsIdx = fields.findIndex((x) => /^(Time|ts|timestamp)$/i.test(str(x.name)));
        const labelsIdx = fields.findIndex((x) => /^labels$/i.test(str(x.name)));
        out.push({
          refId,
          lines: lines.slice(0, MAX_POINTS).map((line, i) => ({
            ...(tsIdx >= 0 ? { time: values[tsIdx]?.[i] } : {}),
            ...(labelsIdx >= 0 ? { labels: values[labelsIdx]?.[i] } : {}),
            line,
          })),
          ...(lines.length > MAX_POINTS ? { truncated: true } : {}),
        });
        continue;
      }
      const times = values[0] ?? [];
      for (let i = 1; i < fields.length; i++) {
        const vals = values[i] ?? [];
        const n = Math.min(times.length, vals.length);
        out.push({
          refId,
          name: fields[i]!.name,
          labels: fields[i]!.labels ?? {},
          points: Array.from({ length: Math.min(n, MAX_POINTS) }, (_, k) => [times[k], vals[k]]),
          ...(n > MAX_POINTS ? { truncated: true } : {}),
        });
      }
    }
  }
  return out;
}

interface PanelSummary {
  id: unknown;
  title: unknown;
  type: unknown;
  datasource?: unknown;
  targets: Obj[];
}

/** Every non-row panel (rows' nested panels included), with its queries. */
function panels(list: unknown[]): PanelSummary[] {
  const out: PanelSummary[] = [];
  for (const raw of list) {
    const p = obj(raw);
    if (p.type === "row") {
      out.push(...panels(arr(p.panels)));
      continue;
    }
    out.push({
      id: p.id,
      title: p.title,
      type: p.type,
      ...(p.datasource ? { datasource: p.datasource } : {}),
      targets: arr(p.targets).map((x) => {
        const q = obj(x);
        return Object.fromEntries(
          Object.entries({ refId: q.refId, expr: q.expr, query: q.query, rawSql: q.rawSql, datasource: q.datasource })
            .filter(([, v]) => v !== undefined),
        );
      }),
    });
  }
  return out;
}

const DS = { type: "string", description: "datasource uid (from list_datasources)" };
const RANGE = { type: "string", description: "how far back, e.g. 15m, 1h, 24h, 7d (default 1h)" };

export function createGrafanaProvider(baseUrl: string): BuiltinProvider {
  const G = baseUrl.replace(/\/$/, "");
  return {
    id: "grafana",
    toolPrefix: "grafana",
    tools: [
      t({ name: "search_dashboards", description: "Find dashboards by title or tag. Returns uid, title, folder and URL.",
          inputSchema: { type: "object", properties: { query: { type: "string" }, tag: { type: "string" },
            limit: { type: "number", description: "default 50" } } } },
        async (ctx, a) => answer(
          await ctx.http.get(`${G}/api/search`, { query: {
            type: "dash-db", ...(str(a.query) ? { query: str(a.query) } : {}), ...(str(a.tag) ? { tag: str(a.tag) } : {}),
            limit: typeof a.limit === "number" ? a.limit : 50,
          } }),
          (b) => arr(b).map((d) => { const x = obj(d); return { uid: x.uid, title: x.title, folder: x.folderTitle, url: x.url, tags: x.tags }; }),
        )),

      t({ name: "get_dashboard", description:
          "A dashboard's panels and the queries behind them (PromQL/LogQL/SQL), by uid. Use the queries " +
          "with query_prometheus / query_loki to get the numbers.",
          inputSchema: { type: "object", properties: { uid: { type: "string" } }, required: ["uid"] } },
        async (ctx, a) => answer(await ctx.http.get(`${G}/api/dashboards/uid/${enc(str(a.uid))}`), (b) => {
          const d = obj(obj(b).dashboard);
          return { uid: d.uid, title: d.title, url: obj(obj(b).meta).url, tags: d.tags, panels: panels(arr(d.panels)) };
        })),

      t({ name: "list_datasources", description: "Datasources you can query: uid, name, type (prometheus, loki, …).",
          inputSchema: { type: "object", properties: {} } },
        async (ctx) => answer(await ctx.http.get(`${G}/api/datasources`),
          (b) => arr(b).map((d) => { const x = obj(d); return { uid: x.uid, name: x.name, type: x.type, isDefault: x.isDefault }; }))),

      t({ name: "query_prometheus", description:
          "Run PromQL against a Prometheus-type datasource. Range query by default (points over `range`); " +
          "instant: true for one value per series. Returns labelled series, at most 500 points each.",
          inputSchema: { type: "object", properties: { datasource_uid: DS, expr: { type: "string" }, range: RANGE,
            step: { type: "string", description: "optional step, e.g. 1m" },
            instant: { type: "boolean", description: "default false" } }, required: ["datasource_uid", "expr"] } },
        async (ctx, a) => {
          const instant = a.instant === true;
          return answer(await ctx.http.post(`${G}/api/ds/query`, {
            from: since(a.range), to: "now",
            queries: [{ refId: "A", datasource: { uid: str(a.datasource_uid) }, expr: str(a.expr),
              instant, range: !instant, ...(str(a.step) ? { interval: str(a.step) } : {}) }],
          }), compactFrames);
        }),

      t({ name: "query_loki", description:
          "Run LogQL against a Loki datasource over `range`. Log queries return lines (newest first, `limit`, " +
          "default 100); metric queries (rate, count_over_time) return series.",
          inputSchema: { type: "object", properties: { datasource_uid: DS, expr: { type: "string" }, range: RANGE,
            limit: { type: "number", description: "max lines, default 100" } }, required: ["datasource_uid", "expr"] } },
        async (ctx, a) => answer(await ctx.http.post(`${G}/api/ds/query`, {
          from: since(a.range), to: "now",
          queries: [{ refId: "A", datasource: { uid: str(a.datasource_uid) }, expr: str(a.expr), queryType: "range",
            maxLines: typeof a.limit === "number" ? a.limit : 100 }],
        }), compactFrames)),

      t({ name: "list_alert_rules", description: "Grafana-managed alert rules with their state (firing, pending, normal) and health.",
          inputSchema: { type: "object", properties: {} } },
        async (ctx) => answer(await ctx.http.get(`${G}/api/prometheus/grafana/api/v1/rules`), (b) =>
          arr(obj(obj(b).data).groups).flatMap((g) => arr(obj(g).rules).map((r) => {
            const x = obj(r);
            return { group: obj(g).name, folder: obj(g).file, name: x.name, state: x.state, health: x.health, labels: x.labels };
          })))),

      t({ name: "list_firing_alerts", description: "Alerts firing right now (not silenced or inhibited): labels, summary, since when.",
          inputSchema: { type: "object", properties: {} } },
        async (ctx) => answer(await ctx.http.get(`${G}/api/alertmanager/grafana/api/v2/alerts`, {
          query: { active: "true", silenced: "false", inhibited: "false" },
        }), (b) => arr(b).map((x) => {
          const al = obj(x);
          return { labels: al.labels, summary: obj(al.annotations).summary, startsAt: al.startsAt };
        }))),
    ],
  };
}
