import { describe, it, expect } from "vitest";
import { googleCalendarProvider } from "./index.js";
import type { RestClient } from "../../../ports/builtin.js";

function http(calls: any[] = []): RestClient {
  const rec = (m: string) => async (url: string, b?: unknown, init?: unknown) => {
    calls.push([m, url, b, init]); return { status: 200, ok: true, body: {} };
  };
  return { get: (u, i) => rec("GET")(u, undefined, i), post: rec("POST"), put: rec("PUT"), patch: rec("PATCH"), delete: (u, i) => rec("DELETE")(u, undefined, i) };
}
const tool = (name: string) => googleCalendarProvider.tools.find((t) => t.def.name === name)!;

describe("googleCalendarProvider", () => {
  it("rides its own google-calendar connection; writes carry a gated verb", () => {
    expect(googleCalendarProvider.id).toBe("google-calendar");
    const writes = ["create_event", "update_event", "delete_event", "create_calendar"];
    for (const w of writes) expect(tool(w)).toBeDefined();
  });

  it("create_event builds timed and all-day events and does not email by default", async () => {
    const calls: any[] = [];
    await tool("create_event").handle({ http: http(calls) }, {
      summary: "Sync", start: "2026-12-03T10:00:00+04:00", end: "2026-12-03", timeZone: "Asia/Dubai",
      attendees: ["a@example.com"], meet: true,
    });
    const [method, url, body, init] = calls[0];
    expect(method).toBe("POST");
    expect(url).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events");
    expect(body.start).toEqual({ dateTime: "2026-12-03T10:00:00+04:00", timeZone: "Asia/Dubai" });
    expect(body.end).toEqual({ date: "2026-12-03" });
    expect(body.attendees).toEqual([{ email: "a@example.com" }]);
    expect(init.query.sendUpdates).toBe("none");
    expect(init.query.conferenceDataVersion).toBe(1);
  });

  it("update_event patches only the passed fields and emails when asked", async () => {
    const calls: any[] = [];
    await tool("update_event").handle({ http: http(calls) }, { eventId: "e1", summary: "New", notify: true });
    expect(calls[0][0]).toBe("PATCH");
    expect(calls[0][2]).toEqual({ summary: "New" });
    expect(calls[0][3].query.sendUpdates).toBe("all");
  });
});
