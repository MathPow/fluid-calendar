import { type BusyEvent, busyIntervals } from "../busy";

const TZ = "America/Toronto";
const event = (o: Partial<BusyEvent>): BusyEvent => ({
  id: "e",
  start: new Date("2027-01-05T15:00:00Z"),
  end: new Date("2027-01-05T16:00:00Z"),
  allDay: false,
  status: null,
  isMaster: false,
  masterEventId: null,
  recurrenceRule: null,
  ...o,
});
const iso = (list: { start: Date; end: Date }[]) =>
  list.map((i) => [i.start.toISOString(), i.end.toISOString()]);

describe("busyIntervals", () => {
  const from = new Date("2027-01-04T00:00:00Z");
  const to = new Date("2027-01-12T00:00:00Z");

  it("merges overlaps, drops cancelled events and events outside the window", () => {
    expect(
      iso(
        busyIntervals(
          [
            event({}),
            event({ start: new Date("2027-01-05T15:30:00Z"), end: new Date("2027-01-05T17:00:00Z") }),
            event({ status: "cancelled", start: new Date("2027-01-06T15:00:00Z"), end: new Date("2027-01-06T16:00:00Z") }),
            event({ start: new Date("2027-02-05T15:00:00Z"), end: new Date("2027-02-05T16:00:00Z") }),
          ],
          from,
          to,
          TZ
        )
      )
    ).toEqual([["2027-01-05T15:00:00.000Z", "2027-01-05T17:00:00.000Z"]]);
  });

  it("an all-day event takes the whole day, even saved with end = start", () => {
    const start = new Date("2027-01-06T05:00:00Z");
    expect(iso(busyIntervals([event({ allDay: true, start, end: start })], from, to, TZ))).toEqual([
      ["2027-01-06T05:00:00.000Z", "2027-01-07T05:00:00.000Z"],
    ]);
  });

  it("expands a recurring master, except the day of its edited instance", () => {
    const master = event({
      id: "m",
      isMaster: true,
      recurrenceRule: "FREQ=WEEKLY;BYDAY=TU,TH",
      start: new Date("2026-12-01T15:00:00Z"),
      end: new Date("2026-12-01T16:00:00Z"),
    });
    const moved = event({ masterEventId: "m", start: new Date("2027-01-07T19:00:00Z"), end: new Date("2027-01-07T20:00:00Z") });
    expect(iso(busyIntervals([master, moved], from, to, TZ))).toEqual([
      ["2027-01-05T15:00:00.000Z", "2027-01-05T16:00:00.000Z"],
      ["2027-01-07T19:00:00.000Z", "2027-01-07T20:00:00.000Z"],
    ]);
  });

  it("keeps the local hour across daylight saving time", () => {
    const master = event({
      isMaster: true,
      recurrenceRule: "FREQ=WEEKLY",
      start: new Date("2027-03-09T15:00:00Z"),
      end: new Date("2027-03-09T16:00:00Z"),
    });
    expect(
      iso(busyIntervals([master], new Date("2027-03-15T00:00:00Z"), new Date("2027-03-18T00:00:00Z"), TZ))
    ).toEqual([["2027-03-16T14:00:00.000Z", "2027-03-16T15:00:00.000Z"]]);
  });
});
