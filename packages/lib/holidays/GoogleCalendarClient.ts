/// <reference path="../../types/ical.d.ts"/>

import { ErrorCode } from "@calcom/lib/errorCodes";
import { ErrorWithCode } from "@calcom/lib/errors";
import ICAL from "ical.js";
import { GOOGLE_HOLIDAY_CALENDARS } from "./constants";

let defaultClient: GoogleCalendarClient | null = null;

export interface GoogleCalendarHoliday {
  id: string;
  countryCode: string;
  eventId: string;
  name: string;
  date: Date;
  year: number;
}

export class GoogleCalendarClient {
  async fetchHolidays(countryCode: string, year: number): Promise<GoogleCalendarHoliday[]> {
    const calendarConfig = GOOGLE_HOLIDAY_CALENDARS[countryCode];
    if (!calendarConfig) return [];

    // These calendars are public; their iCal feed avoids requiring a separate Google API key.
    const calendarId = encodeURIComponent(calendarConfig.calendarId);
    const response = await fetch(`https://calendar.google.com/calendar/ical/${calendarId}/public/basic.ics`, {
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (!response.ok) {
      throw new ErrorWithCode(ErrorCode.InternalServerError, `Holiday feed returned HTTP ${response.status}`);
    }

    const text = await response.text();
    if (
      text.length > 5_000_000 ||
      !text.trim().startsWith("BEGIN:VCALENDAR") ||
      !text.trim().endsWith("END:VCALENDAR")
    ) {
      throw new ErrorWithCode(ErrorCode.InternalServerError, "Invalid holiday calendar feed");
    }
    const calendar = new ICAL.Component(ICAL.parse(text));
    const holidays = new Map<string, GoogleCalendarHoliday>();
    for (const component of calendar.getAllSubcomponents("vevent")) {
      if (component.getFirstPropertyValue("status") === "CANCELLED") continue;
      const event = new ICAL.Event(component);
      // Google holiday feeds contain explicit all-day occurrences, not recurrence rules.
      if (!event.startDate?.isDate || component.hasProperty("rrule") || component.hasProperty("rdate")) {
        throw new ErrorWithCode(ErrorCode.InternalServerError, "Unsupported holiday calendar event");
      }
      if (event.startDate.year !== year) continue;
      if (!event.uid?.endsWith("@google.com") || !event.summary) {
        throw new ErrorWithCode(
          ErrorCode.InternalServerError,
          "Holiday event is missing its identifier or name"
        );
      }
      // Google's API event ID equals the public iCal UID without this suffix; keep saved exclusions valid.
      const eventId = event.uid.slice(0, -"@google.com".length);
      holidays.set(eventId, {
        id: `${countryCode}_${eventId}`,
        countryCode,
        eventId,
        name: event.summary,
        date: new Date(Date.UTC(year, event.startDate.month - 1, event.startDate.day)),
        year,
      });
    }
    // An unavailable year must not erase an existing cache of blocked holidays.
    if (holidays.size === 0) {
      throw new ErrorWithCode(
        ErrorCode.InternalServerError,
        `Holiday feed has no entries for ${countryCode}/${year}`
      );
    }
    return Array.from(holidays.values());
  }
}

export function getGoogleCalendarClient(): GoogleCalendarClient {
  if (!defaultClient) defaultClient = new GoogleCalendarClient();
  return defaultClient;
}
