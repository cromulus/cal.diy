// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GoogleCalendarClient } from "./GoogleCalendarClient";

const event = (date: string, fields: string = ""): string =>
  `BEGIN:VEVENT\r\nUID:${date}_holiday@google.com\r\nDTSTART;VALUE=DATE:${date}\r\nSUMMARY:Holiday\\, with folded\r\n  name\r\n${fields}END:VEVENT\r\n`;
const feed = (...events: string[]): string =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join("")}END:VCALENDAR\r\n`;

describe("Google public holiday feed", () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("GOOGLE_CALENDAR_API_KEY", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("uses the public feed without a key and retains native IDs, UTC dates and escaped/folded names", async () => {
    fetchMock.mockResolvedValue(new Response(feed(event("20261225"), event("20270101"))));
    const holidays = await new GoogleCalendarClient().fetchHolidays("US", 2026);
    expect(holidays).toEqual([
      {
        id: "US_20261225_holiday",
        countryCode: "US",
        eventId: "20261225_holiday",
        name: "Holiday, with folded name",
        date: new Date("2026-12-25T00:00:00Z"),
        year: 2026,
      },
    ]);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(
      "https://calendar.google.com/calendar/ical/en.usa.official%23holiday%40group.v.calendar.google.com/public/basic.ics"
    );
    expect(options?.redirect).toBe("error");
    expect(options?.signal).toBeInstanceOf(AbortSignal);
  });

  it("does not fetch unsupported countries", async () => {
    expect(await new GoogleCalendarClient().fetchHolidays("NOT_A_COUNTRY", 2026)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("skips cancelled events and deduplicates stable IDs", async () => {
    fetchMock.mockResolvedValue(
      new Response(feed(event("20261225"), event("20261225"), event("20260101", "STATUS:CANCELLED\r\n")))
    );
    expect(await new GoogleCalendarClient().fetchHolidays("US", 2026)).toHaveLength(1);
  });

  it.each([
    ["HTTP failure", "unavailable", 503],
    ["HTML response", "<html>error</html>", 200],
    ["empty calendar", feed(), 200],
    ["missing requested year", feed(event("20270101")), 200],
    ["recurrence rule", feed(event("20260101", "RRULE:FREQ=YEARLY\r\n")), 200],
    ["missing ID", feed(event("20260101").replace("UID:20260101_holiday@google.com\r\n", "")), 200],
    [
      "timed event",
      feed(event("20260101").replace("DTSTART;VALUE=DATE:20260101", "DTSTART:20260101T120000Z")),
      200,
    ],
    ["oversized feed", feed(event("20260101"), " ".repeat(5_000_001)), 200],
  ])("rejects %s so cache refresh cannot erase existing blocked holidays", async (_label, body, status) => {
    fetchMock.mockResolvedValue(new Response(body, { status }));
    await expect(new GoogleCalendarClient().fetchHolidays("US", 2026)).rejects.toThrow();
  });
});
