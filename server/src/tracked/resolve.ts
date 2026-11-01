import type { FlightActuals, LatLon, ResolvedFlight } from './types';
import { fetchIcaoTypeCode } from './aircraftType';

const API_HOST = 'aerodatabox.p.rapidapi.com';
const BASE = `https://${API_HOST}`;

export type ResolveResult =
  | { ok: true; flight: ResolvedFlight }
  | { ok: false; retryable: boolean; reason: string };

/**
 * Which leg of a reused flight number the caller means, IATA, either half
 * optional. See TrackedEntry.wantOrigIata for why this cannot be inferred.
 *
 * Values are expected already normalised to uppercase -- routes.ts's
 * normaliseIata is the one place that decides what a valid code looks like,
 * and re-deciding it here would be a second opinion to keep in step.
 */
export interface RouteWant {
  origIata: string | null;
  destIata: string | null;
}

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 ? v : null;

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** AeroDataBox writes "2026-09-14 18:00Z"; Date.parse wants the T. */
const epoch = (v: unknown): number | null => {
  const s = str(v);
  if (!s) return null;
  const ms = Date.parse(s.replace(' ', 'T'));
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
};

const coord = (airport: unknown): LatLon | null => {
  const loc = (airport as { location?: unknown } | null)?.location as
    | { lat?: unknown; lon?: unknown }
    | undefined;
  const lat = num(loc?.lat);
  const lon = num(loc?.lon);
  return lat === null || lon === null ? null : { lat, lon };
};

/** UTC calendar date, "YYYY-MM-DD", for a whole-seconds epoch. */
const utcDateOf = (epochSeconds: number): string =>
  new Date(epochSeconds * 1000).toISOString().slice(0, 10);

/**
 * The calendar date at the DEPARTURE AIRPORT, from AeroDataBox's own local
 * timestamp -- "2026-08-24 12:30+01:00" -> "2026-08-24".
 *
 * Read straight off the string rather than converted from the UTC epoch,
 * because the offset that matters is the airport's, on that date, and the
 * payload already states it. Deriving it any other way would mean shipping a
 * timezone database to answer a question the response has already answered.
 */
const localDateOf = (localTime: unknown): string | null => {
  const s = str(localTime);
  if (!s) return null;
  const d = s.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
};

/**
 * The UTC offset, in minutes, that AeroDataBox's local timestamp carries --
 * "2026-08-24 15:20-04:00" -> -240, "2026-08-24 12:30+01:00" -> 60. Null when
 * the string has no offset to read.
 *
 * Same reasoning as localDateOf: the payload states the airport's offset on
 * that date, so reading it is both cheaper and more correct than shipping a
 * timezone database to work it out again.
 */
export const utcOffsetMinOf = (localTime: unknown): number | null => {
  const s = str(localTime);
  if (!s) return null;
  const m = /([+-])(\d{2}):?(\d{2})$/.exec(s);
  if (!m) return /Z$/.test(s) ? 0 : null;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === '-' ? -mins : mins;
};

/** One end of a leg's time, by kind -- "scheduledTime", "runwayTime", ... */
const timeOf = (end: Record<string, unknown>, kind: string) =>
  (end[kind] as { utc?: unknown; local?: unknown } | undefined) ?? undefined;

/**
 * AeroDataBox itself spells it "Canceled" (single-l); tolerate "Cancelled"
 * too since that is the more common spelling and a payload variant is cheap
 * to guard against.
 */
const CANCELED_STATUSES = new Set(['canceled', 'cancelled']);

/**
 * PREFIX match, not exact -- the provider qualifies the word.
 *
 * MEASURED 2026-08-25, live: AA3964 returned two legs that day, ORD->HPN as
 * "CanceledUncertain" and HPN->ORD as "Unknown". The exact-match set did not
 * recognise "CanceledUncertain", so the dead leg survived this filter and
 * parseByNumber's "earliest scheduled departure" rule then picked it over the
 * leg that was genuinely in the air. The wall showed nothing, and the entry
 * sat resolved-with-no-hex telling nobody why (see lifecycle.ts, which now
 * makes that state terminal with a reason).
 *
 * Anchored with startsWith rather than includes: a leading "cancel" is the
 * provider qualifying a cancellation, while the word appearing later could be
 * some future status this has no business swallowing. The exact set is kept
 * as the documented base spelling for both variants.
 */
const isCanceled = (row: Record<string, unknown>): boolean => {
  const status = str(row.status);
  if (status === null) return false;
  const s = status.toLowerCase();
  return CANCELED_STATUSES.has(s) || s.startsWith('cancel');
};

/** Map one qualifying row to a ResolvedFlight. */
function toResolvedFlight(row: Record<string, unknown>): ResolvedFlight {
  const aircraft = (row.aircraft ?? {}) as Record<string, unknown>;
  const dep = (row.departure ?? {}) as Record<string, unknown>;
  const arr = (row.arrival ?? {}) as Record<string, unknown>;
  const depAirport = (dep.airport ?? null) as Record<string, unknown> | null;
  const arrAirport = (arr.airport ?? null) as Record<string, unknown> | null;

  const modeS = str(aircraft.modeS);

  return {
    // Lowercase: OpenSky's icao24 is lowercase hex and every comparison
    // downstream assumes it.
    icao24: modeS ? modeS.toLowerCase() : null,
    // Uppercased to match the ADS-B callsigns every other path produces --
    // the device's prefix parse is case-insensitive, but the value also
    // reaches the panel as the flight number in the metric row.
    callsign: (() => { const c = str(row.callSign); return c ? c.toUpperCase() : null; })(),
    reg: str(aircraft.reg),
    aircraftModel: str(aircraft.model),
    // Not in this payload at all -- AeroDataBox carries a model name and no
    // type code. resolveFlight fills it from hexdb once the hex is known, so
    // this parser stays a pure function of the response it was given.
    aircraftType: null,
    origIata: str(depAirport?.iata),
    destIata: str(arrAirport?.iata),
    orig: coord(depAirport),
    dest: coord(arrAirport),
    schedDepEpoch: epoch((dep.scheduledTime as { utc?: unknown } | undefined)?.utc),
    schedArrEpoch: epoch((arr.scheduledTime as { utc?: unknown } | undefined)?.utc),
    arrUtcOffsetMin: utcOffsetMinOf(timeOf(arr, 'scheduledTime')?.local),
  };
}

/**
 * Map a by-number payload to the ONE row it actually means, or null if none
 * qualifies for `date`.
 *
 * The by-number-and-date endpoint does not return a single row: it returns
 * every leg using that flight number that touches the date window, which in
 * practice includes legs that are not the one a caller asking for "this
 * flight, this date" means. A live production fixture
 * (fixtures/aerodatabox-bynumber-multileg.json, DL182 on 2026-08-24) had
 * three: a cancelled leg that arrived that morning (actually yesterday's
 * departure), a same-numbered flight on a completely different aircraft, and
 * the actual en-route leg departing that date. Taking rows[0] blindly picked
 * the cancelled leg and its null departure time, and the whole feature sat
 * inert forever as a result -- see decideTracked's `resolved`-with-no-
 * departure-time handling in lifecycle.ts for the second half of that bug.
 *
 * `date` throughout is the calendar date at the DEPARTURE AIRPORT, not in UTC.
 *
 * Selection, in order:
 *   1. Drop cancelled rows.
 *   2. Require a scheduled departure time.
 *   3. Require that departure to fall on the REQUESTED `date` (UTC) -- this is
 *      what tells "today's departure" apart from "yesterday's departure that
 *      lands today", which is the actual confusion in the fixture above.
 *   4. Require both a departure and an arrival airport IATA -- this drops a
 *      same-numbered flight on a different aircraft that has no arrival on
 *      file yet.
 *   5. Require the route the caller asked for, if they asked for one. This
 *      settles a reused flight number, which nothing below it can: step 6 is a
 *      guess from the clock, and on a date with a morning LHR-JFK and an
 *      evening JFK-LHR the guess is simply wrong for whichever leg the person
 *      is not on. See TrackedEntry.wantOrigIata.
 *   6. Of what is left, take the leg that matters AT `nowMs`: the one in the
 *      air (departed, not yet due to arrive), else the next to depart, else
 *      the last one of the day.
 *
 * Step 6 used to be "take the earliest scheduled departure", which is right
 * only until the earliest leg has flown. A flight number can operate several
 * legs on one date -- EK214 is a BOG->MIA->DXB rotation -- so after the first
 * lands, "earliest" returns a completed flight with nothing to track and no
 * explanation. MEASURED 2026-08-25 on AA3964, whose earlier leg had already
 * landed when it was added, and the wall showed nothing.
 *
 * Returning a row whose `icao24` is null is NOT the same as returning null.
 * The first means "this flight exists, we just have no transponder address";
 * the second means "no qualifying row that day". The caller reports them
 * differently, and the spec flags the missing-modeS case as an explicit risk
 * to keep visible.
 */
interface Leg {
  row: Record<string, unknown>;
  depEpoch: number;
  arrEpoch: number | null;
  origIata: string;
  destIata: string;
}

/**
 * Steps 1-5: every leg of this number that departs on `date` and matches
 * `want`, soonest first.
 *
 * Shared by parseByNumber and legRoutes so the two cannot disagree about what
 * counts as a leg of that day -- legRoutes exists to explain a parseByNumber
 * miss, and an explanation derived from a different filter would name routes
 * that the selection never actually considered.
 */
function collectLegs(payload: unknown, date: string, want?: RouteWant): Leg[] {
  const rows = Array.isArray(payload) ? payload : [payload];

  // Collected rather than reduced in one pass: step 6 needs to see all the
  // qualifying legs before it can say which one matters now.
  const legs: Leg[] = [];

  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (isCanceled(row)) continue;

    const dep = (row.departure ?? {}) as Record<string, unknown>;
    const arr = (row.arrival ?? {}) as Record<string, unknown>;
    const depAirport = (dep.airport ?? null) as Record<string, unknown> | null;
    const arrAirport = (arr.airport ?? null) as Record<string, unknown> | null;

    const depEpoch = epoch((dep.scheduledTime as { utc?: unknown } | undefined)?.utc);
    if (depEpoch === null) continue;
    // `date` is the date AT THE DEPARTURE AIRPORT -- what a boarding pass says.
    // It used to be compared against the UTC date, which is a different day for
    // any evening departure west of Greenwich (a 20:55 JFK departure is already
    // tomorrow in UTC) and forced the person adding a flight to do that
    // conversion in their head. It also disagreed with the REQUEST: the
    // by-number endpoint reads its date parameter as local, so the filter was
    // rejecting on one definition what the query had asked for on another.
    //
    // Falls back to the UTC date only when a row carries no local timestamp,
    // which keeps a row that is otherwise usable from being dropped outright.
    const depLocalDate =
      localDateOf((dep.scheduledTime as { local?: unknown } | undefined)?.local) ??
      utcDateOf(depEpoch);
    if (depLocalDate !== date) continue;

    const origIata = str(depAirport?.iata);
    const destIata = str(arrAirport?.iata);
    if (!origIata || !destIata) continue;

    // The requested route, each half independently. Uppercased here rather
    // than trusted: `want` comes from routes.ts already normalised, but the
    // airport codes come from the provider, and a case mismatch would silently
    // reject the one leg the person actually wanted -- the exact failure this
    // filter was added to prevent, wearing a different hat.
    if (want?.origIata && origIata.toUpperCase() !== want.origIata) continue;
    if (want?.destIata && destIata.toUpperCase() !== want.destIata) continue;

    legs.push({
      row,
      depEpoch,
      arrEpoch: epoch((arr.scheduledTime as { utc?: unknown } | undefined)?.utc),
      origIata: origIata.toUpperCase(),
      destIata: destIata.toUpperCase(),
    });
  }

  legs.sort((a, b) => a.depEpoch - b.depEpoch);
  return legs;
}

/**
 * Every route this number actually flies on `date`, as "LHR-JFK", in departure
 * order and without repeats.
 *
 * Only ever used to explain a miss. When someone asks for a route that is not
 * operating, "not operating 2026-08-30" is true but useless -- the flight is
 * operating, just not the way they typed it, and the difference between a
 * cancelled journey and a transposed pair of airport codes is the whole of
 * what they need to know to fix it. Deliberately unfiltered by `want`: the
 * point is to report what WAS there.
 */
export function legRoutes(payload: unknown, date: string): string[] {
  const seen = new Set<string>();
  for (const l of collectLegs(payload, date)) seen.add(`${l.origIata}-${l.destIata}`);
  return [...seen];
}

export function parseByNumber(
  payload: unknown,
  date: string,
  nowMs: number,
  want?: RouteWant,
): ResolvedFlight | null {
  const legs = collectLegs(payload, date, want);
  if (legs.length === 0) return null;

  // In the air now: departed, and not yet due to arrive. A leg with no arrival
  // time counts as still running rather than being skipped -- the alternative
  // is passing over the only leg that might be the live one.
  const nowSec = nowMs / 1000;
  const airborne = legs.find((l) => l.depEpoch <= nowSec && (l.arrEpoch === null || nowSec < l.arrEpoch));
  if (airborne) return toResolvedFlight(airborne.row);

  // Nothing airborne: the next one to leave. This is the ordinary case, since
  // entries are usually added hours ahead of departure.
  const upcoming = legs.find((l) => l.depEpoch > nowSec);
  if (upcoming) return toResolvedFlight(upcoming.row);

  // Every leg is down. The most recent is more useful than the first, and
  // lifecycle.ts decides what a landed flight is worth.
  return toResolvedFlight(legs[legs.length - 1]!.row);
}

/**
 * One AeroDataBox by-number lookup.
 *
 * `retryable` is the important half of the return. A 404 means the flight is
 * not operating that date -- retrying it can only ever waste calls, and on an
 * unauthenticated endpoint a retry loop against a permanent miss is exactly how
 * the quota drains. Transport failures (429, 5xx, thrown) are the opposite:
 * they say nothing about the flight and are worth another attempt.
 */
export async function resolveFlight(
  number: string,
  date: string,
  apiKey: string,
  nowMs: number,
  want?: RouteWant,
): Promise<ResolveResult> {
  const got = await fetchByNumber(number, date, apiKey);
  if (!got.ok) return got;
  const payload = got.payload;

  const flight = parseByNumber(payload, date, nowMs, want);
  if (!flight) {
    // A requested route that matched nothing is a DIFFERENT failure from a
    // flight that is not operating, and saying "not operating" for it sends
    // the person off to check their booking when the fix is on this page.
    // Name what the number does fly that day so a transposed pair of codes is
    // self-evident: "no JFK-LHR leg on 2026-08-30 (found LHR-JFK)".
    //
    // Both are still retryable:false. The route does not exist today and will
    // not start existing on a retry, so spending AeroDataBox calls on it is
    // exactly the quota drain the 404 branch above refuses.
    if (want && (want.origIata || want.destIata)) {
      const wanted = `${want.origIata ?? '*'}-${want.destIata ?? '*'}`;
      const found = legRoutes(payload, date);
      return {
        ok: false,
        retryable: false,
        reason: found.length
          ? `no ${wanted} leg on ${date} (found ${found.join(', ')})`
          : `not operating ${date}`,
      };
    }
    return { ok: false, retryable: false, reason: `not operating ${date}` };
  }

  // One free, keyless hexdb call to turn the hex we just paid for into the same
  // ICAO type code an area card carries. Deliberately AFTER the success above
  // and unable to affect it: fetchIcaoTypeCode never throws and returns null on
  // every failure, leaving aircraftModel as the fallback. A resolve must not
  // become unresolvable because a cosmetic lookup was down.
  const aircraftType = flight.icao24 ? await fetchIcaoTypeCode(flight.icao24) : null;
  return { ok: true, flight: { ...flight, aircraftType } };
}

type ByNumberResult =
  | { ok: true; payload: unknown }
  | { ok: false; retryable: boolean; reason: string };

/** The by-number call itself, shared by resolveFlight and fetchActuals. */
async function fetchByNumber(number: string, date: string, apiKey: string): Promise<ByNumberResult> {
  const url = `${BASE}/flights/number/${encodeURIComponent(number)}/${encodeURIComponent(date)}`;
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'x-rapidapi-key': apiKey, 'x-rapidapi-host': API_HOST } });
  } catch (e) {
    return { ok: false, retryable: true, reason: e instanceof Error ? e.message : String(e) };
  }

  if (res.status === 404) {
    return { ok: false, retryable: false, reason: `not operating ${date}` };
  }
  if (!res.ok) {
    return { ok: false, retryable: true, reason: `HTTP ${res.status}` };
  }

  try {
    return { ok: true, payload: await res.json() };
  } catch {
    return { ok: false, retryable: false, reason: 'unparseable response' };
  }
}

/**
 * What actually happened on the leg an entry followed, from a by-number
 * payload fetched after it landed -- or null when that leg is not in it.
 *
 * The leg is found by ROUTE and then by scheduled departure, never by clock:
 * parseByNumber's "in the air now, else next to depart" is exactly wrong once
 * the flight is down, and would hand back the next leg of a rotation.
 *
 * RUNWAY times, wheels up to wheels down, because that is what "arrived" means
 * on the wall: the card comes up when an aircraft is seen on the ground, not
 * when it reaches the gate. The arrival has no fallback here -- revisedTime at
 * touchdown is still an ESTIMATE of gate-in, and the caller's own on-ground
 * observation is a better answer than a forecast. The departure does fall back
 * to revisedTime, which after pushback is the actual gate-out: a few minutes
 * of taxi in the duration, rather than no duration at all.
 */
export function parseActuals(
  payload: unknown,
  date: string,
  want: RouteWant,
  schedDepEpoch: number | null,
): FlightActuals | null {
  const legs = collectLegs(payload, date, want);
  if (legs.length === 0) return null;
  const leg = legs.find((l) => l.depEpoch === schedDepEpoch) ?? (legs.length === 1 ? legs[0]! : null);
  if (!leg) return null;

  const dep = (leg.row.departure ?? {}) as Record<string, unknown>;
  const arr = (leg.row.arrival ?? {}) as Record<string, unknown>;
  const arrRunway = timeOf(arr, 'runwayTime');
  return {
    depEpoch: epoch(timeOf(dep, 'runwayTime')?.utc) ?? epoch(timeOf(dep, 'revisedTime')?.utc),
    arrEpoch: epoch(arrRunway?.utc),
    arrUtcOffsetMin:
      utcOffsetMinOf(arrRunway?.local) ?? utcOffsetMinOf(timeOf(arr, 'scheduledTime')?.local),
  };
}

export type ActualsResult = { ok: true; actuals: FlightActuals } | { ok: false; reason: string };

/** One by-number lookup, read for what actually happened. See parseActuals. */
export async function fetchActuals(
  number: string,
  date: string,
  apiKey: string,
  want: RouteWant,
  schedDepEpoch: number | null,
): Promise<ActualsResult> {
  const got = await fetchByNumber(number, date, apiKey);
  if (!got.ok) return { ok: false, reason: got.reason };
  const actuals = parseActuals(got.payload, date, want, schedDepEpoch);
  return actuals ? { ok: true, actuals } : { ok: false, reason: 'leg not in the response' };
}
