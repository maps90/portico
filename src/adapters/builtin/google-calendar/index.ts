import type { BuiltinProvider } from "../../../ports/builtin.js";
import { enc, fail, ok, reply, str, t } from "../google-common.js";

/**
 * Google Calendar on its own `google-calendar` connection (scope `calendar`, since the 5 Dec 2026 split).
 *
 * Write tools carry a mutation verb (create/update/delete) so jean's approval gate
 * asks first. Invitations are NOT emailed unless the caller passes notify: true --
 * an agent filling in a calendar should not spray invites by default.
 */
const CAL = "https://www.googleapis.com/calendar/v3";

const EVENT_FIELDS =
  "id,status,htmlLink,summary,description,location,start,end,attendees(email,responseStatus,optional)," +
  "organizer(email),recurrence,recurringEventId,hangoutLink,conferenceData(entryPoints(uri,entryPointType))";

const TIME = {
  type: "string",
  description: "RFC3339 with offset, e.g. 2026-12-03T10:00:00+04:00; or a date 2026-12-03 for an all-day event",
};
const isDate = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v);
const when = (v: string, timeZone: string) =>
  isDate(v) ? { date: v } : { dateTime: v, ...(timeZone ? { timeZone } : {}) };

const calendarId = (a: Record<string, unknown>): string => enc(str(a.calendarId, "primary"));
const sendUpdates = (a: Record<string, unknown>) => ({ sendUpdates: a.notify === true ? "all" : "none" });

const attendees = (v: unknown): { email: string; optional?: boolean }[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  return v.flatMap((x) => {
    if (typeof x === "string" && x.includes("@")) return [{ email: x }];
    if (x && typeof x === "object" && typeof (x as any).email === "string") {
      return [{ email: (x as any).email, ...((x as any).optional === true ? { optional: true } : {}) }];
    }
    return [];
  });
};

/** The event body shared by create and update; only fields the caller passed. */
function eventBody(a: Record<string, unknown>): Record<string, unknown> {
  const tz = str(a.timeZone);
  const people = attendees(a.attendees);
  return {
    ...(typeof a.summary === "string" ? { summary: a.summary } : {}),
    ...(typeof a.description === "string" ? { description: a.description } : {}),
    ...(typeof a.location === "string" ? { location: a.location } : {}),
    ...(str(a.start) ? { start: when(str(a.start), tz) } : {}),
    ...(str(a.end) ? { end: when(str(a.end), tz) } : {}),
    ...(people ? { attendees: people } : {}),
    ...(Array.isArray(a.recurrence) ? { recurrence: a.recurrence.map(String) } : {}),
    ...(a.meet === true ? {
      conferenceData: { createRequest: { requestId: `portico-${Date.now()}`, conferenceSolutionKey: { type: "hangoutsMeet" } } },
    } : {}),
  };
}

const EVENT_PROPS = {
  calendarId: { type: "string", description: "default primary" },
  summary: { type: "string", description: "title" },
  description: { type: "string" },
  location: { type: "string" },
  start: TIME,
  end: TIME,
  timeZone: { type: "string", description: "IANA zone for start/end, e.g. Asia/Dubai" },
  attendees: { type: "array", items: { type: "string" }, description: "email addresses" },
  recurrence: { type: "array", items: { type: "string" }, description: "RRULE lines, e.g. RRULE:FREQ=WEEKLY;BYDAY=MO" },
  meet: { type: "boolean", description: "attach a Google Meet link" },
  notify: { type: "boolean", description: "email the attendees; default false" },
};

export const googleCalendarProvider: BuiltinProvider = {
  id: "google-calendar",
  toolPrefix: "gcal",
  tools: [
    t({ name: "list_calendars", description: "List calendars the user can see, with their ids and access role.",
        inputSchema: { type: "object", properties: {} } },
      async (ctx) => reply(await ctx.http.get(`${CAL}/users/me/calendarList`, {
        query: { fields: "items(id,summary,primary,accessRole,timeZone)" },
      }))),

    t({ name: "list_events", description:
        "List events in a time window (recurring events expanded), oldest first. Returns ONE page; " +
        "pass nextPageToken back as pageToken for more. Use q to search titles/descriptions.",
        inputSchema: { type: "object", properties: {
          calendarId: { type: "string", description: "default primary" },
          timeMin: { type: "string", description: "RFC3339, default now" },
          timeMax: { type: "string", description: "RFC3339" },
          q: { type: "string" },
          maxResults: { type: "number", description: "default 50" },
          pageToken: { type: "string" },
        } } },
      async (ctx, a) => reply(await ctx.http.get(`${CAL}/calendars/${calendarId(a)}/events`, {
        query: {
          singleEvents: "true", orderBy: "startTime",
          timeMin: str(a.timeMin, new Date().toISOString()),
          ...(str(a.timeMax) ? { timeMax: str(a.timeMax) } : {}),
          ...(str(a.q) ? { q: str(a.q) } : {}),
          ...(str(a.pageToken) ? { pageToken: str(a.pageToken) } : {}),
          maxResults: typeof a.maxResults === "number" ? a.maxResults : 50,
          fields: `nextPageToken,timeZone,items(${EVENT_FIELDS})`,
        },
      }))),

    t({ name: "get_event", description: "Get one event by id.",
        inputSchema: { type: "object", properties: {
          calendarId: { type: "string", description: "default primary" }, eventId: { type: "string" },
        }, required: ["eventId"] } },
      async (ctx, a) => reply(await ctx.http.get(`${CAL}/calendars/${calendarId(a)}/events/${enc(str(a.eventId))}`, {
        query: { fields: EVENT_FIELDS },
      }))),

    t({ name: "find_free_busy", description:
        "Busy intervals for people or calendars in a window, to find a slot everyone is free. " +
        "Pass email addresses (people in the same Google Workspace) or calendar ids.",
        inputSchema: { type: "object", properties: {
          calendars: { type: "array", items: { type: "string" }, description: "emails or calendar ids; default primary" },
          timeMin: { type: "string" }, timeMax: { type: "string" },
          timeZone: { type: "string" },
        }, required: ["timeMin", "timeMax"] } },
      async (ctx, a) => {
        const ids = Array.isArray(a.calendars) && a.calendars.length ? a.calendars.map(String) : ["primary"];
        return reply(await ctx.http.post(`${CAL}/freeBusy`, {
          timeMin: str(a.timeMin), timeMax: str(a.timeMax),
          ...(str(a.timeZone) ? { timeZone: str(a.timeZone) } : {}),
          items: ids.map((id) => ({ id })),
        }));
      }),

    t({ name: "create_event", description:
        "Create an event. Attendees are NOT emailed unless notify is true. Returns the event with its htmlLink.",
        inputSchema: { type: "object", properties: EVENT_PROPS, required: ["summary", "start", "end"] } },
      async (ctx, a) => {
        const body = eventBody(a);
        if (!body.start || !body.end) return fail("start and end are required");
        return reply(await ctx.http.post(`${CAL}/calendars/${calendarId(a)}/events`, body, {
          query: { ...sendUpdates(a), ...(a.meet === true ? { conferenceDataVersion: 1 } : {}), fields: EVENT_FIELDS },
        }));
      }),

    t({ name: "update_event", description:
        "Change an event: only the fields you pass are changed (title, time, attendees replace the list, ...). " +
        "Attendees are NOT emailed unless notify is true.",
        inputSchema: { type: "object", properties: { eventId: { type: "string" }, ...EVENT_PROPS }, required: ["eventId"] } },
      async (ctx, a) => {
        const body = eventBody(a);
        if (Object.keys(body).length === 0) return fail("nothing to change");
        return reply(await ctx.http.patch(`${CAL}/calendars/${calendarId(a)}/events/${enc(str(a.eventId))}`, body, {
          query: { ...sendUpdates(a), ...(a.meet === true ? { conferenceDataVersion: 1 } : {}), fields: EVENT_FIELDS },
        }));
      }),

    t({ name: "delete_event", description:
        "Cancel/delete an event. Attendees are NOT emailed unless notify is true.",
        inputSchema: { type: "object", properties: {
          calendarId: { type: "string", description: "default primary" }, eventId: { type: "string" },
          notify: { type: "boolean" },
        }, required: ["eventId"] } },
      async (ctx, a) => {
        const res = await ctx.http.delete(`${CAL}/calendars/${calendarId(a)}/events/${enc(str(a.eventId))}`, {
          query: sendUpdates(a),
        });
        return res.ok ? ok("event deleted") : fail(res.body);
      }),

    t({ name: "create_calendar", description: "Create a new secondary calendar (e.g. a team on-call calendar).",
        inputSchema: { type: "object", properties: {
          summary: { type: "string" }, description: { type: "string" }, timeZone: { type: "string" },
        }, required: ["summary"] } },
      async (ctx, a) => reply(await ctx.http.post(`${CAL}/calendars`, {
        summary: str(a.summary),
        ...(str(a.description) ? { description: str(a.description) } : {}),
        ...(str(a.timeZone) ? { timeZone: str(a.timeZone) } : {}),
      }))),
  ],
};
