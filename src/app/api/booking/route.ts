import { NextRequest, NextResponse } from "next/server";

import { Prisma } from "@prisma/client";

import { busyIntervals } from "@/lib/booking/busy";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { safeEqual } from "@/lib/recordings/storage";

const LOG_SOURCE = "booking-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_WINDOW_MS = 45 * 24 * 60 * 60 * 1000;
const MAX_DURATION_MS = 4 * 60 * 60 * 1000;
const FEED_NAME = "Démos StayChum";
const ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * Lets StayChum's booking page (staychum.com/demo) offer the free times of this
 * calendar and put the booked demos in it. Its key can do nothing else: it never
 * sees a title, and only removes the events it created.
 *
 *   GET    ?from&to                                       → { busy: [{ start, end }] }
 *   POST   { id, title, start, end, description?, location? } → { id } | 409 { error: "busy" }
 *   DELETE ?id                                            → { ok: true } (also if already gone)
 *
 * Auth: X-Api-Key = BOOKING_API_KEY. The calendar is BOOKING_USER_EMAIL's, or
 * RECORDINGS_USER_EMAIL's, or the only user's.
 */
async function owner(request: NextRequest): Promise<{ userId: string } | { response: NextResponse }> {
  const expected = process.env.BOOKING_API_KEY;
  if (!expected) return { response: NextResponse.json({ error: "Booking not configured" }, { status: 503 }) };
  const provided = request.headers.get("x-api-key") ?? "";
  if (!provided || !safeEqual(provided, expected)) {
    logger.warn("Booking rejected: bad API key", {}, LOG_SOURCE);
    return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  const email = process.env.BOOKING_USER_EMAIL || process.env.RECORDINGS_USER_EMAIL;
  const user = email
    ? await prisma.user.findUnique({ where: { email }, select: { id: true } })
    : await prisma.user.findFirst({ orderBy: { id: "asc" }, select: { id: true } });
  if (!user) return { response: NextResponse.json({ error: "No calendar owner" }, { status: 500 }) };
  return { userId: user.id };
}

async function busyOf(db: Prisma.TransactionClient, userId: string, from: Date, to: Date) {
  const settings = await db.userSettings.findUnique({ where: { userId }, select: { timeZone: true } });
  const events = await db.calendarEvent.findMany({
    where: {
      feed: { userId, enabled: true },
      OR: [
        { isMaster: true, start: { lt: to } },
        // A day of margin: an all-day event saved with end = start still counts.
        { isMaster: false, start: { lt: to }, end: { gt: new Date(from.getTime() - 24 * 60 * 60 * 1000) } },
      ],
    },
    select: { id: true, start: true, end: true, allDay: true, status: true, isMaster: true, masterEventId: true, recurrenceRule: true },
  });
  return busyIntervals(events, from, to, settings?.timeZone || "America/Toronto");
}

const date = (value: unknown) => {
  const d = typeof value === "string" ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function failed(action: string, error: unknown) {
  logger.error(`Booking: ${action} failed`, { error: error instanceof Error ? error.message : String(error) }, LOG_SOURCE);
  return NextResponse.json({ error: "Internal error" }, { status: 500 });
}

export async function GET(request: NextRequest) {
  try {
    const auth = await owner(request);
    if ("response" in auth) return auth.response;
    const from = date(request.nextUrl.searchParams.get("from"));
    const to = date(request.nextUrl.searchParams.get("to"));
    if (!from || !to || to <= from || to.getTime() - from.getTime() > MAX_WINDOW_MS)
      return NextResponse.json({ error: "Bad window" }, { status: 400 });
    return NextResponse.json({ busy: await busyOf(prisma, auth.userId, from, to) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return failed("reading busy times", error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const auth = await owner(request);
    if ("response" in auth) return auth.response;
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const id = text(body?.id, 81);
    const title = text(body?.title, 200);
    const start = date(body?.start);
    const end = date(body?.end);
    if (!ID.test(id) || !title || !start || !end || end <= start || end.getTime() - start.getTime() > MAX_DURATION_MS)
      return NextResponse.json({ error: "Bad event" }, { status: 400 });

    const { userId } = auth;
    const externalEventId = `booking:${id}`;
    const saved = await prisma.$transaction(async (tx) => {
      // One booking at a time: two people can't take the same time.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`booking:${userId}`}))`;
      const known = await tx.calendarEvent.findFirst({ where: { externalEventId, feed: { userId } }, select: { id: true } });
      if (known) return known;
      if ((await busyOf(tx, userId, start, end)).length > 0) return null;
      const feed =
        (await tx.calendarFeed.findFirst({ where: { userId, type: "LOCAL", name: FEED_NAME }, select: { id: true } })) ??
        (await tx.calendarFeed.create({ data: { userId, type: "LOCAL", name: FEED_NAME, color: "#f0705a", enabled: true, station: "work" }, select: { id: true } }));
      return tx.calendarEvent.create({
        data: { feedId: feed.id, externalEventId, title, start, end, description: text(body?.description, 4000) || null, location: text(body?.location, 500) || null },
        select: { id: true },
      });
    });
    return saved ? NextResponse.json(saved) : NextResponse.json({ error: "busy" }, { status: 409 });
  } catch (error) {
    return failed("creating the event", error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const auth = await owner(request);
    if ("response" in auth) return auth.response;
    const id = request.nextUrl.searchParams.get("id") ?? "";
    if (!ID.test(id)) return NextResponse.json({ error: "Bad id" }, { status: 400 });
    await prisma.calendarEvent.deleteMany({ where: { externalEventId: `booking:${id}`, feed: { userId: auth.userId } } });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return failed("deleting the event", error);
  }
}
