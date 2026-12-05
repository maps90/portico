import { describe, it, expect } from "vitest";
import { createGrafanaProvider, compactFrames } from "./index.js";
import type { RestClient, RestResponse } from "../../../ports/builtin.js";

const G = "http://grafana-service.observability.svc.cluster.local:3000";
const provider = createGrafanaProvider(G);
const tool = (n: string) => provider.tools.find((t) => t.def.name === n)!;

function http(calls: any[], res: Partial<RestResponse> = {}): RestClient {
  const out: RestResponse = { status: 200, ok: true, body: {}, ...res };
  const rec = (m: string) => async (url: string, b?: unknown, init?: unknown) => {
    calls.push([m, url, b, init]);
    return out;
  };
  return { get: (u, i) => rec("GET")(u, undefined, i), post: rec("POST"), put: rec("PUT"), patch: rec("PATCH"), delete: (u, i) => rec("DELETE")(u, undefined, i) };
}

describe("grafana provider", () => {
  it("binds to the grafana connection and every tool is a read", () => {
    expect(provider.id).toBe("grafana");
    expect(provider.tools.map((t) => t.def.name).sort()).toEqual([
      "get_dashboard", "list_alert_rules", "list_datasources", "list_firing_alerts",
      "query_loki", "query_prometheus", "search_dashboards",
    ]);
  });

  it("search_dashboards searches dashboards only, limit 50 by default", async () => {
    const calls: any[] = [];
    await tool("search_dashboards").handle({ http: http(calls, { body: [] }) }, { query: "ehs" });
    expect(calls[0][1]).toBe(`${G}/api/search`);
    expect(calls[0][3].query).toEqual({ type: "dash-db", query: "ehs", limit: 50 });
  });

  it("get_dashboard returns a panel summary with queries, not the raw JSON", async () => {
    const body = { meta: { url: "/d/abc/x" }, dashboard: { uid: "abc", title: "EHS", panels: [
      { id: 1, title: "CPU", type: "timeseries", datasource: { uid: "prom" }, targets: [{ refId: "A", expr: "rate(x[5m])" }], gridPos: {} },
      { id: 2, type: "row", title: "Logs", panels: [
        { id: 3, title: "Errors", type: "logs", targets: [{ refId: "A", expr: "{app=\"x\"}" }] },
      ] },
    ] } };
    const res = await tool("get_dashboard").handle({ http: http([], { body }) }, { uid: "abc" });
    const out = JSON.parse((res.content as any)[0].text);
    expect(out).toMatchObject({ uid: "abc", title: "EHS", url: "/d/abc/x" });
    expect(out.panels.map((p: any) => p.title)).toEqual(["CPU", "Errors"]);
    expect(out.panels[0].targets).toEqual([{ refId: "A", expr: "rate(x[5m])" }]);
  });

  it("query_prometheus posts a range query to /api/ds/query", async () => {
    const calls: any[] = [];
    await tool("query_prometheus").handle({ http: http(calls, { body: { results: {} } }) },
      { datasource_uid: "prom", expr: "up", range: "6h" });
    expect(calls[0][1]).toBe(`${G}/api/ds/query`);
    expect(calls[0][2]).toMatchObject({ from: "now-6h", to: "now",
      queries: [{ refId: "A", datasource: { uid: "prom" }, expr: "up", range: true, instant: false }] });
  });

  it("compactFrames turns data frames into labelled point series, capped at 500 points", () => {
    const times = Array.from({ length: 600 }, (_, i) => 1000 + i);
    const body = { results: { A: { frames: [{
      schema: { fields: [{ name: "Time" }, { name: "Value", labels: { pod: "a" } }] },
      data: { values: [times, times.map((t) => t * 2)] },
    }] } } };
    const [s] = compactFrames(body) as any[];
    expect(s.refId).toBe("A");
    expect(s.labels).toEqual({ pod: "a" });
    expect(s.points).toHaveLength(500);
    expect(s.truncated).toBe(true);
    expect(s.points[0]).toEqual([1000, 2000]);
  });

  it("a 401 tells the user to sign in to Grafana once", async () => {
    const res = await tool("list_datasources").handle({ http: http([], { status: 401, ok: false, body: { message: "Unauthorized" } }) }, {});
    expect(res.isError).toBe(true);
    expect((res.content as any)[0].text).toMatch(/sign in to Grafana once with Google/);
  });
});
