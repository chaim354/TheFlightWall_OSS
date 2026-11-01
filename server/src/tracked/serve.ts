import { deadReckonAt } from './deadReckon';
import { haversineKm, bearingDeg, KM_PER_NM } from '../geo';
import { airlineName } from '../airlines';
// One implementation, shared with the area-card path. This file used to carry
// its own, which stripped the TRAILING run of digits to find the prefix -- and
// so returned null for every carrier whose IATA code ends in a digit, Norse
// Atlantic (Z0) and easyJet (U2) among them, leaving their pinned cards with
// no airline name at all while the curated table had one. See carrierCode.ts.
import { carrierIataOf } from '../carrierCode';
import { formatClock12, formatDelay, formatEta, formatHm, formatSpan } from '../eta';
import type { PlaceLookup } from '../places';
import { ARRIVED_HOLD_MS } from './lifecycle';
import type { TrackedEntry } from './types';

/**
 * How long a fix stays servable as "live".
 *
 * MUST EXCEED the per-entry poll interval (`POLL_INTERVAL_MS` in tick.ts,
 * currently 300s) with margin, and the two are coupled even though they live
 * in different files. Not the tick: that runs every 60s now, but an entry is
 * still only asked about once per poll interval. When they were equal, a fix reached this boundary exactly as
 * the next poll was due, so any late tick or single failed poll relabelled a
 * perfectly good position as an estimate and the card oscillated between the
 * two while nothing was actually wrong.
 *
 * 11 minutes is a little over TWO polls: one miss is a timing wobble and the
 * last fix is still the best thing we know, while two consecutive misses are a
 * real loss of ADS-B coverage -- which is precisely when "we are projecting"
 * becomes the honest answer. If you change POLL_INTERVAL_MS, change this too.
 */
export const FIX_FRESH_MS = 11 * 60_000;

/**
 * A pinned card, alongside an ordinary area card (see src/types.ts's Flight,
 * the wire-shape contract that comment describes in full). Deliberately the
 * SAME fields, same units, same semantics, so the device renders a pinned
 * card identically to an area one apart from the pin marker -- it has no
 * separate rendering path for "tracked", only a `pin`/`pos_src` flag it reads
 * in addition to the ordinary fields.
 *
 * This used to carry only cs/flt/reg/from/to/lat/lon/pin/pos_src, which is
 * why a pinned card rendered blank on the wall: callsign and route only, no
 * altitude, speed, distance, ETA, airline or aircraft type. `lat`/`lon` are
 * gone entirely now -- FlightWallServerFetcher.cpp never parsed them (it has
 * no use for a raw coordinate, only distance/bearing from the wall), so they
 * were dead weight on the wire, not a fallback for anything.
 */
export interface TrackedCard {
  cs: string;
  flt: string;
  al: string | null;
  reg: string | null;
  ac: string | null;
  from: string | null;
  to: string | null;
  alt: number | null;
  spd: number | null;
  hdg: number | null;
  vs: number | null;
  dst: number;
  brg: number;
  eta_min: number | null;
  eta_text: string | null;
  eta_src: 'revised' | 'scheduled' | 'physics' | null;
  /**
   * How far through the flight, 0-100, or null when it cannot be known.
   *
   * PINNED CARDS ONLY, and deliberately so. An area card is an aircraft that
   * happened to pass overhead -- there is no departure time for it, only an
   * arrival estimate, so there is no denominator and no honest fraction to
   * draw. A tracked entry is the one case where both ends of the journey are
   * known before it starts. The device draws it as a bar under the card and
   * greens the ETA to match; see Hub75Display::drawTrackedChrome.
   *
   * SCHEDULED, like eta_min beside it, and it inherits that field's caveat in
   * full: this is elapsed fraction of the PUBLISHED block time, so a flight
   * that pushed back an hour late reads an hour ahead of where it really is.
   * That is not a defect to paper over with the live position -- great-circle
   * distance-remaining says a holding aircraft is "there" when it is still
   * twenty minutes out, which is a worse lie told more confidently. The bar
   * and the ETA agree with each other because they are the same clock, and a
   * viewer who knows one number is scheduled knows both are.
   *
   * Integer: the bar is at most a few hundred pixels wide and the device
   * rounds to a pixel anyway, so decimals would be bytes on the wire that no
   * one can see.
   */
  prog: number | null;
  /**
   * Statute miles from the origin airport to where the aircraft is now, great
   * circle. Shown in place of the flight number on the first of a tracked
   * card's three views.
   *
   * POSITIONAL, unlike `prog` -- it is measured from the same fix (or the same
   * dead-reckoned estimate, per `pos_src`) as `dst`, not from the timetable.
   * So it can disagree with the bar, and on a late departure it will: the bar
   * runs ahead by the delay while this reads where the aircraft actually is.
   * Straight-line from the origin, so a flight that has doubled back round a
   * storm reads short of the distance it has really covered.
   *
   * Null without origin coordinates.
   */
  flown_mi: number | null;
  /**
   * Time since SCHEDULED departure, "25 min" / "3.5 hr" -- see formatSpan. The
   * second view's "Departed 3.5 hr ago". Null without a departure time.
   */
  dep_text: string | null;
  /**
   * Time to the scheduled arrival in the same words, for that view's
   * "Arriving in 20 min": eta_text's clock, said the way dep_text says it.
   * "LANDING" exactly when eta_text is, so the device's own LANDING wording
   * still applies. Null without an arrival time.
   *
   * A field of its own rather than a reformatted eta_text, because the first
   * view keeps showing eta_text at minute resolution beside it.
   */
  arr_text: string | null;
  /**
   * The town under (or near) the aircraft, for the third view -- see
   * src/places.ts. `over` is the name, `over_rgn` the state/province or
   * country, and `over_near` says the town is beyond OVER_KM, so the card
   * says "near" rather than "over".
   *
   * All null when nothing is within NEAR_KM (open ocean, the Arctic) and when
   * the server has no place table (the Worker). The device skips the view.
   */
  over: string | null;
  over_rgn: string | null;
  over_near: boolean;
  /**
   * An ARRIVED card: the flight is down, and for ARRIVED_HOLD_MS after the
   * server learned so it stays on the wall as one view of what happened, in a
   * green border, in place of the three in-flight views. False on every
   * in-flight card, and the five fields below are null there.
   */
  arrived: boolean;
  /** Wheels up to wheels down, "5h48m". Null without an actual departure. */
  dur_text: string | null;
  /** Origin airport to destination airport, statute miles, great circle. */
  trip_mi: number | null;
  /** Touchdown in the DESTINATION's local time, "4:52pm". */
  arr_at: string | null;
  /** Minutes against the scheduled arrival, positive late. The device reads
   * the sign for the colour: red late, white early or on time. */
  delay_min: number | null;
  /** The same, said: "+30m", "-17m", "On time". See formatDelay. */
  delay_text: string | null;
  pin: true;
  pos_src: 'live' | 'estimated';
}

/** The fields of a pinned card that are about WHICH flight, not where it is. */
function identity(e: TrackedEntry) {
  const prefix = carrierIataOf(e.number);
  return {
    // The ICAO callsign when we have one, so this card carries the same KIND
    // of value an area card does and the device's own operator parse (and so
    // the logo tile) works on it unchanged. Falls back to the IATA number for
    // an entry resolved before the field existed -- that is exactly the
    // logo-less card this fixes, not a regression.
    cs: e.callsign ?? e.number,
    flt: e.number,
    al: prefix ? airlineName(prefix) : null,
    reg: e.reg,
    // The ICAO type code when hexdb had one, so a pinned card names the
    // aircraft exactly as an area card does ("B752", not "Boeing 757-200").
    // AeroDataBox's model name is the fallback -- it is what shipped before,
    // and a long one truncating mid-designation is still better than blank.
    ac: e.aircraftType ?? e.aircraftModel,
    from: e.origIata,
    to: e.destIata,
  };
}

/** The arrived-card fields, all null: what every in-flight card carries. */
const NOT_ARRIVED = {
  arrived: false,
  dur_text: null,
  trip_mi: null,
  arr_at: null,
  delay_min: null,
  delay_text: null,
} as const;

/**
 * The card for a flight that is down, or null once its hold is over -- and
 * null when there is no arrival time to put on it.
 *
 * The arrival is the provider's runway time, else the poll that saw the
 * aircraft on the ground (within one poll interval of touchdown). An entry
 * that landed on the CLOCK, with neither, has nothing true to say about when
 * it arrived; it leaves the wall as it always did rather than showing the
 * scheduled time dressed up as an actual one. The same rule leaves out the
 * duration when there is no actual departure: the timetable's would be off by
 * exactly the delay this card exists to show.
 */
function arrivedCard(e: TrackedEntry, nowMs: number, center: { lat: number; lon: number }): TrackedCard | null {
  if (nowMs - e.stateAtMs >= ARRIVED_HOLD_MS) return null;

  const obsSec = e.landedObsMs != null ? Math.floor(e.landedObsMs / 1000) : null;
  const rawArr = e.actArrEpoch ?? obsSec;
  if (rawArr == null) return null;
  // To the minute, so "4:52pm" and the delay beside it are the same minute.
  const arrSec = Math.floor(rawArr / 60) * 60;

  // Where it is now: where it was seen on the ground, else where it was going.
  const seen = e.landedObsMs != null && e.lastLat !== null && e.lastLon !== null
    ? { lat: e.lastLat, lon: e.lastLon }
    : null;
  const at = seen ?? e.dest;
  if (!at) return null;

  const depSec = e.actDepEpoch != null ? Math.floor(e.actDepEpoch / 60) * 60 : null;
  const delayMin = e.schedArrEpoch !== null ? Math.round((arrSec - e.schedArrEpoch) / 60) : null;
  const offset = e.arrUtcOffsetMin ?? null;

  return {
    ...identity(e),
    alt: null,
    spd: null,
    hdg: null,
    vs: null,
    dst: Math.round((haversineKm(center.lat, center.lon, at.lat, at.lon) / KM_PER_NM) * 10) / 10,
    brg: Math.round(bearingDeg(center.lat, center.lon, at.lat, at.lon)),
    eta_min: null,
    eta_text: null,
    eta_src: null,
    // No bar: the border is the arrived card's marker, and a full bar on the
    // bottom row would be drawn over by it.
    prog: null,
    flown_mi: null,
    dep_text: null,
    arr_text: null,
    over: null,
    over_rgn: null,
    over_near: false,
    arrived: true,
    dur_text: depSec !== null ? formatHm((arrSec - depSec) / 60) : null,
    trip_mi: e.orig !== null && e.dest !== null
      ? Math.round(haversineKm(e.orig.lat, e.orig.lon, e.dest.lat, e.dest.lon) / KM_PER_MI)
      : null,
    arr_at: offset !== null ? formatClock12(arrSec, offset) : null,
    delay_min: delayMin,
    delay_text: formatDelay(delayMin),
    pin: true,
    pos_src: 'live',
  };
}

/** Statute mile, km. The panel's speed is in mph, so its distance is in miles. */
const KM_PER_MI = 1.609344;

/**
 * Elapsed fraction of the scheduled block, 0-100, or null.
 *
 * Null rather than 0 for a missing or nonsensical pair of times -- 0 is a real
 * value meaning "just left", and a card that draws an empty bar for a flight
 * halfway across the Atlantic is the plausible-looking-wrong-value failure
 * this file's `pos_src` comment already refuses to commit. arr <= dep is
 * nonsense, not a zero-length flight: it is a provider that gave the arrival
 * on the wrong day, and dividing by it yields either infinity or a negative.
 *
 * Clamped at both ends. Past the scheduled arrival the honest reading is 100 --
 * "should be down by now" -- which is exactly what eta_min's own Math.max(0,
 * ...) says in minutes, and the two must not disagree.
 */
function progressPct(depEpoch: number | null, arrEpoch: number | null, nowMs: number): number | null {
  if (depEpoch === null || arrEpoch === null) return null;
  const depMs = depEpoch * 1000;
  const arrMs = arrEpoch * 1000;
  if (arrMs <= depMs) return null;
  const frac = (nowMs - depMs) / (arrMs - depMs);
  return Math.round(Math.min(1, Math.max(0, frac)) * 100);
}

/**
 * Cards for the flights currently in the air, pinned -- and, for
 * ARRIVED_HOLD_MS after landing, the arrived card that replaces each one.
 *
 * `pos_src` is the load-bearing field. A dead-reckoned position is a schedule
 * projection, not an observation, and serving it indistinguishably from a fix
 * would be the plausible-looking-wrong-value failure this codebase already
 * guards against in clearStaleFlights and the ok:false propagation. The device
 * renders the two differently.
 *
 * An entry with neither a fresh fix nor a complete route yields NO card, rather
 * than a card at a default position.
 *
 * `center` is the requesting board's own position -- the same "where is the
 * panel" input enrich.ts takes as `opts.center` -- because `dst`/`brg` are
 * measured FROM the wall, exactly like an area card's, not from anywhere else.
 */
export function trackedCards(
  entries: TrackedEntry[],
  nowMs: number,
  center: { lat: number; lon: number },
  // Injected rather than imported: see src/places.ts on why the Worker must
  // not bundle the table. Absent, every card simply has no place.
  placeAt?: PlaceLookup,
): TrackedCard[] {
  const cards: TrackedCard[] = [];

  for (const e of entries) {
    if (e.state === 'landed') {
      const card = arrivedCard(e, nowMs, center);
      if (card) cards.push(card);
      continue;
    }
    if (e.state !== 'airborne') continue;

    const fresh =
      e.lastLat !== null && e.lastLon !== null && e.lastPosAtMs !== null &&
      nowMs - e.lastPosAtMs <= FIX_FRESH_MS;

    let lat: number | null = null;
    let lon: number | null = null;
    let src: 'live' | 'estimated' = 'live';

    if (fresh) {
      lat = e.lastLat;
      lon = e.lastLon;
    } else {
      const p = deadReckonAt(
        {
          orig: e.orig,
          dest: e.dest,
          depMs: e.schedDepEpoch === null ? null : e.schedDepEpoch * 1000,
          arrMs: e.schedArrEpoch === null ? null : e.schedArrEpoch * 1000,
        },
        nowMs,
      );
      if (!p) continue;
      lat = p.lat;
      lon = p.lon;
      src = 'estimated';
    }

    if (lat === null || lon === null) continue;

    // Distance/bearing FROM THE WALL, same formula and units as enrich.ts:
    // `dst` is NAUTICAL MILES (one decimal), not km. The firmware
    // (FlightWallServerFetcher.cpp) multiplies `dst` by 1.852 to get km it can
    // display, with its own comment warning that skipping the conversion
    // shows every flight at roughly half its true distance -- serving km here
    // would silently trigger exactly that.
    const dstNm = haversineKm(center.lat, center.lon, lat, lon) / KM_PER_NM;
    const brg = bearingDeg(center.lat, center.lon, lat, lon);

    // ETA, from the SCHEDULE only. A tracked entry never carries a revised
    // (delay-aware) arrival -- ResolvedFlight only has AeroDataBox's
    // scheduled time -- so 'physics' and 'revised' can never apply here, only
    // 'scheduled', an existing value in Flight['eta_src']'s vocabulary
    // (src/types.ts). Floored at 0 rather than going negative once the
    // scheduled arrival is in the past (a delayed/overdue flight whose
    // OpenSky poll hasn't yet reported landed).
    let etaMinRaw: number | null = null;
    let etaSrc: TrackedCard['eta_src'] = null;
    if (e.schedArrEpoch !== null) {
      etaMinRaw = Math.max(0, (e.schedArrEpoch * 1000 - nowMs) / 60000);
      etaSrc = 'scheduled';
    }

    // formatEta's first argument decides LANDING by proximity, and it MUST be
    // distance to this flight's own DESTINATION, not distance to the wall
    // (dstNm above) -- a tracked flight is pinned worldwide and routinely
    // passes near the wall early in its journey, long before landing. Only
    // computable with destination coordinates; NaN (like enrich.ts's own `nm`
    // when a schedule row has no destination) falls through to formatEta's
    // ordinary rounding rather than claiming LANDING on nothing.
    const nmToDest = e.dest !== null
      ? haversineKm(lat, lon, e.dest.lat, e.dest.lon) / KM_PER_NM
      : Number.NaN;
    // Always clock-derived here: etaMinRaw above is a countdown to
    // schedArrEpoch, never a physics estimate (a tracked entry carries no
    // groundspeed-based ETA at all), so it takes minute resolution rather than
    // sitting on one five-minute value across several refreshes.
    const etaText = formatEta(nmToDest, etaMinRaw, true);

    const flownMi = e.orig !== null
      ? Math.round(haversineKm(e.orig.lat, e.orig.lon, lat, lon) / KM_PER_MI)
      : null;
    const depText = e.schedDepEpoch !== null
      ? formatSpan((nowMs - e.schedDepEpoch * 1000) / 60000)
      : null;
    const arrText = etaText === 'LANDING' ? etaText : formatSpan(etaMinRaw);
    const place = placeAt ? placeAt(lat, lon) : null;

    cards.push({
      ...identity(e),
      alt: e.lastAltFt,
      spd: e.lastGroundspeedKt,
      hdg: e.lastHeadingDeg,
      vs: e.lastVerticalRateFpm,
      // One decimal, same as enrich.ts: the panel shows "12.4", never "12.437".
      dst: Math.round(dstNm * 10) / 10,
      brg: Math.round(brg),
      eta_min: etaMinRaw === null ? null : Math.round(etaMinRaw),
      eta_text: etaText,
      eta_src: etaSrc,
      prog: progressPct(e.schedDepEpoch, e.schedArrEpoch, nowMs),
      flown_mi: flownMi,
      dep_text: depText,
      arr_text: arrText,
      over: place ? place.name : null,
      over_rgn: place ? place.region : null,
      over_near: place ? place.near : false,
      ...NOT_ARRIVED,
      pin: true,
      pos_src: src,
    });
  }

  return cards;
}
