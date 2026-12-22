import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { RRule } from "rrule";

export interface BusyEvent {
  id: string;
  start: Date;
  end: Date;
  allDay: boolean;
  status: string | null;
  isMaster: boolean;
  masterEventId: string | null;
  recurrenceRule: string | null;
}

export interface Interval {
  start: Date;
  end: Date;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Wall-clock time in `timeZone`, carried in the UTC fields (what rrule works on). */
const toFloating = (d: Date, timeZone: string) =>
  new Date(formatInTimeZone(d, timeZone, "yyyy-MM-dd'T'HH:mm:ss'Z'"));
const fromFloating = (d: Date, timeZone: string) =>
  fromZonedTime(d.toISOString().slice(0, 19), timeZone);

const endOf = (e: BusyEvent) =>
  // An all-day event saved with end = start still takes its whole day.
  e.allDay && e.end.getTime() - e.start.getTime() < DAY_MS
    ? new Date(e.start.getTime() + DAY_MS)
    : e.end;

/**
 * When the calendar is taken between `from` and `to`: only start/end pairs,
 * merged, never a title. Recurring masters are expanded in the user's time zone
 * (same rule as the calendar store), except on days that have their own edited
 * instance. A rule that can't be read counts for its first date only.
 */
export function busyIntervals(
  events: BusyEvent[],
  from: Date,
  to: Date,
  timeZone: string
): Interval[] {
  const day = (d: Date) => formatInTimeZone(d, timeZone, "yyyy-MM-dd");
  const edited = new Set(
    events
      .filter((e) => !e.isMaster && e.masterEventId)
      .map((e) => `${e.masterEventId}|${day(e.start)}`)
  );

  const found: Interval[] = [];
  for (const e of events) {
    if (e.status?.toLowerCase() === "cancelled") continue;
    const duration = endOf(e).getTime() - e.start.getTime();
    let starts = [e.start];
    if (e.isMaster && e.recurrenceRule) {
      try {
        const rule = new RRule({
          ...RRule.parseString(e.recurrenceRule),
          dtstart: toFloating(e.start, timeZone),
        });
        starts = rule
          .between(
            toFloating(new Date(from.getTime() - duration), timeZone),
            toFloating(to, timeZone),
            true
          )
          .map((d) => fromFloating(d, timeZone))
          .filter((d) => !edited.has(`${e.id}|${day(d)}`));
      } catch {
        starts = [e.start];
      }
    }
    for (const start of starts) {
      const end = new Date(start.getTime() + duration);
      if (start < to && end > from) found.push({ start, end });
    }
  }

  found.sort((a, b) => a.start.getTime() - b.start.getTime());
  const merged: Interval[] = [];
  for (const i of found) {
    const last = merged[merged.length - 1];
    if (last && i.start <= last.end) {
      if (i.end > last.end) last.end = i.end;
    } else merged.push({ ...i });
  }
  return merged;
}
