import { describe, it, expect } from 'vitest';
import { trackedCards } from '../../src/tracked/serve';
import type { TrackedEntry } from '../../src/tracked/types';

const DAY = Date.UTC(2026, 8, 14);
const dep = DAY + 18 * 3600_000;
const arr = DAY + 25 * 3600_000;

// Arbitrary wall location (JFK-ish), reused everywhere the test doesn't care
// about the exact centre -- only trackedCards' distance/bearing/LANDING tests
// below need to choose it deliberately.
const CENTER = { lat: 40.6413, lon: -73.7781 };

const airborne = (over: Partial<TrackedEntry> = {}): TrackedEntry => ({
  id: 'e1', number: 'BA181', date: '2026-09-14', wantOrigIata: null, wantDestIata: null,
  state: 'airborne', reason: null,
  attempts: 0, stateAtMs: DAY, reresolved: true, source: 'manual', icao24: '4008f3', callsign: 'BAW181', reg: 'G-STBA',
  aircraftModel: null, aircraftType: 'B77W', origIata: 'JFK', destIata: 'LHR',
  orig: { lat: 40.6413, lon: -73.7781 }, dest: { lat: 51.47, lon: -0.4543 },
  schedDepEpoch: dep / 1000, schedArrEpoch: arr / 1000,
  lastLat: null, lastLon: null, lastPosAtMs: null,
  lastAltFt: null, lastGroundspeedKt: null, lastHeadingDeg: null, lastVerticalRateFpm: null,
  ...over,
});

describe('trackedCards: progress', () => {
  // A 7h block, so each hour is a clean 1/7.
  const at = (ms: number) => trackedCards([airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: ms })], ms, CENTER)[0]!;

  it('is 0 at pushback and 100 at the scheduled arrival', () => {
    expect(at(dep).prog).toBe(0);
    expect(at(arr).prog).toBe(100);
  });

  it('is the elapsed fraction of the scheduled block, rounded', () => {
    expect(at(dep + 3600_000).prog).toBe(14); // 1/7
    expect(at(dep + 3.5 * 3600_000).prog).toBe(50);
  });

  it('clamps rather than going negative or past 100', () => {
    // Both are reachable: an entry goes airborne at SCHEDULED departure, so a
    // delayed flight sits before dep, and one held past its slot sits after
    // arr until the poll reports it down.
    expect(at(dep - 3600_000).prog).toBe(0);
    expect(at(arr + 3600_000).prog).toBe(100);
  });

  it('agrees with eta_min at the far end -- both say "should be down"', () => {
    const c = at(arr + 3600_000);
    expect(c.prog).toBe(100);
    expect(c.eta_min).toBe(0);
  });

  it('is null, not 0, when either scheduled time is missing', () => {
    const now = dep + 3600_000;
    const noArr = trackedCards(
      [airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now, schedArrEpoch: null })], now, CENTER);
    expect(noArr[0]!.prog).toBeNull();

    const noDep = trackedCards(
      [airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now, schedDepEpoch: null })], now, CENTER);
    expect(noDep[0]!.prog).toBeNull();
  });

  it('is null for a nonsensical block where arrival is not after departure', () => {
    const now = dep + 3600_000;
    const backwards = trackedCards(
      [airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now, schedArrEpoch: dep / 1000 })], now, CENTER);
    expect(backwards[0]!.prog).toBeNull();
  });
});

describe('trackedCards', () => {
  it('emits a live card from a recent fix', () => {
    const now = dep + 3600_000;
    const cards = trackedCards([airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now - 30_000 })], now, CENTER);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.pin).toBe(true);
    expect(cards[0]!.pos_src).toBe('live');
    // The ICAO callsign, not the IATA number the user typed. This is what the
    // device's operator parse needs -- it takes the first three letters, so
    // "BA181" yields "BA1" and no logo tile at all.
    expect(cards[0]!.cs).toBe('BAW181');
    expect(cards[0]!.flt).toBe('BA181'); // the marketing number is still carried
    expect(cards[0]!.from).toBe('JFK');
    expect(cards[0]!.to).toBe('LHR');
  });

  // The pinned card rendered with NO AIRLINE LOGO in production, because `cs`
  // carried the IATA number the user typed ("DL1732") while every other card
  // carries the ADS-B callsign ("DAL1732"), and the device derives the operator
  // -- and so the logo tile -- from the first three letters. "DL1" is not an
  // operator. AeroDataBox returns the right value as `callSign` and resolve.ts
  // was discarding it.
  it('identifies a card by its ICAO callsign, so the operator parse can find a logo', () => {
    const now = dep + 3600_000;
    const [card] = trackedCards(
      [airborne({ number: 'DL1732', callsign: 'DAL1732', lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now })],
      now, CENTER,
    );
    expect(card!.cs).toBe('DAL1732');
    expect(card!.cs.slice(0, 3)).toBe('DAL'); // the three letters the tile is keyed on
    expect(card!.flt).toBe('DL1732');
  });

  it('falls back to the number for an entry stored before callsign existed', () => {
    // No schema migration for stored entries (see HANDOFF): an older entry
    // simply lacks the field. That must render the pre-fix card -- logo-less
    // but present -- rather than a card with no identity, which serve.ts would
    // otherwise have to drop.
    const now = dep + 3600_000;
    const [card] = trackedCards(
      [airborne({ number: 'DL1732', callsign: null, lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now })],
      now, CENTER,
    );
    expect(card!.cs).toBe('DL1732');
  });

  it('dead-reckons and labels ESTIMATED when the fix is stale', () => {
    // The whole point: an estimate must never be servable as a measurement.
    // The dead-reckoned position itself (that it bows north of a straight
    // line, per great-circle interpolation) is deadReckon.test.ts's job to
    // verify -- lat/lon are no longer on the wire (see below), so this only
    // checks the label.
    const now = dep + 3.5 * 3600_000;
    const cards = trackedCards([airborne({ lastLat: 45, lastLon: -50, lastPosAtMs: now - 20 * 60_000 })], now, CENTER);
    expect(cards[0]!.pos_src).toBe('estimated');
  });

  it('dead-reckons when there has never been a fix', () => {
    const now = dep + 3.5 * 3600_000;
    const cards = trackedCards([airborne()], now, CENTER);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.pos_src).toBe('estimated');
  });

  it('keeps a fix LIVE across one missed poll', () => {
    // The freshness window must exceed the poll interval in server.ts
    // (TRACKED_TICK_MS, currently 300s) with margin. When the two were equal,
    // any late tick or single failed poll relabelled a perfectly good fix as
    // an estimate -- the card would oscillate live/estimated while nothing was
    // actually wrong. A fix one whole poll old is still the best thing we know.
    const now = dep + 3600_000;
    const oneMissedPoll = 300_000 + 30_000;
    const cards = trackedCards(
      [airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now - oneMissedPoll })], now, CENTER);
    expect(cards[0]!.pos_src).toBe('live');
  });

  it('falls back to estimated once a fix is older than two polls', () => {
    // Two consecutive misses is a real loss of coverage, not a timing wobble,
    // and THAT is when the honest answer becomes "we are projecting".
    const now = dep + 3600_000;
    const cards = trackedCards(
      [airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now - 12 * 60_000 })], now, CENTER);
    expect(cards[0]!.pos_src).toBe('estimated');
  });

  it('emits nothing for states that are not airborne', () => {
    for (const state of ['pending', 'resolved', 'landed', 'unresolved', 'expired'] as const) {
      expect(trackedCards([airborne({ state })], dep + 3600_000, CENTER)).toEqual([]);
    }
  });

  it('emits nothing when the route is unknown and there is no fix', () => {
    // Nothing measured, nothing derivable: no card beats a card at (0,0).
    expect(trackedCards([airborne({ orig: null, dest: null })], dep + 3600_000, CENTER)).toEqual([]);
  });

  // The regression this file exists for: the pinned card used to emit only
  // cs/flt/reg/from/to/lat/lon/pin/pos_src, so it rendered on the wall with a
  // callsign and route and NOTHING else -- no altitude, speed, distance, ETA,
  // airline or aircraft type. See serve.ts's own TrackedCard doc comment.
  it('carries every area-card field on a live fix, not just cs/flt/reg/from/to', () => {
    const now = dep + 3600_000;
    const cards = trackedCards([airborne({
      aircraftModel: 'Boeing 777-300ER Passenger',
      lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now - 30_000,
      lastAltFt: 37000, lastGroundspeedKt: 480, lastHeadingDeg: 270, lastVerticalRateFpm: -800,
    })], now, CENTER);
    expect(cards).toHaveLength(1);
    const c = cards[0]!;
    // The ICAO type code, the same vocabulary an area card uses -- the factory
    // sets aircraftType 'B77W' alongside the model name, and the code wins.
    expect(c.ac).toBe('B77W');
    expect(c.al).toBe('British Airways'); // BA181 -> carrier prefix "BA"
    expect(c.alt).toBe(37000);
    expect(c.spd).toBe(480);
    expect(c.hdg).toBe(270);
    expect(c.vs).toBe(-800);
    expect(Number.isFinite(c.dst)).toBe(true);
    expect(Number.isFinite(c.brg)).toBe(true);
    expect(c.eta_min).not.toBeNull();
    expect(c.eta_src).toBe('scheduled');
    expect(c.eta_text).not.toBeNull();
  });

  it('falls back to the model name when hexdb had no type code', () => {
    // hexdb answers an unknown hex with a body that simply has no ICAOTypeCode,
    // and entries stored before this field existed have none either. Either way
    // the card keeps AeroDataBox's model name -- what shipped before -- rather
    // than rendering the aircraft line blank.
    const now = dep + 3600_000;
    const [card] = trackedCards([airborne({
      aircraftModel: 'Boeing 777-300ER Passenger',
      aircraftType: null,
      lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now,
    })], now, CENTER);
    expect(card!.ac).toBe('Boeing 777-300ER Passenger');
  });

  it('does not carry lat/lon on the wire -- the firmware never parses them', () => {
    const now = dep + 3600_000;
    const cards = trackedCards([airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now - 30_000 })], now, CENTER);
    expect(cards[0]).not.toHaveProperty('lat');
    expect(cards[0]).not.toHaveProperty('lon');
  });

  it('unknown carrier prefix -> al is null, not a crash or a guessed name', () => {
    // "XX" used to be the unknown prefix here and is now a real carrier in the
    // generated table, which is the point of that table -- so this needs a
    // code no table claims. Q0 was checked against all three when written.
    const now = dep + 3600_000;
    const cards = trackedCards([airborne({
      number: 'Q0999',
      lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now - 30_000,
    })], now, CENTER);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.al).toBeNull();
    expect(cards[0]!.flt).toBe('Q0999'); // the rest of the card still renders
  });

  it('a dead-reckoned card still carries schedule-derived fields, with no OpenSky-derived ones', () => {
    // No fix has ever arrived (lastLat/lastLon/lastAltFt/... all null, the
    // airborne() default), so this exercises dead reckoning. eta_min/eta_src
    // come from the SCHEDULE, not from OpenSky, so they must still be there.
    const now = dep + 3.5 * 3600_000;
    const cards = trackedCards([airborne()], now, CENTER);
    expect(cards).toHaveLength(1);
    const c = cards[0]!;
    expect(c.pos_src).toBe('estimated');
    expect(c.eta_src).toBe('scheduled');
    // arr is DAY+25h, now is dep+3.5h = DAY+21.5h -> 3.5h = 210min remaining.
    expect(c.eta_min).toBe(210);
    expect(c.alt).toBeNull();
    expect(c.spd).toBeNull();
    expect(c.hdg).toBeNull();
    expect(c.vs).toBeNull();
  });

  describe('dst / brg: measured from the wall, in NAUTICAL MILES', () => {
    it('reports dst in nautical miles, not km -- a hand-computed separation', () => {
      // Centre at (0,0); live fix exactly 500nm due north (same longitude,
      // so the great circle runs along the meridian and this is EXACT, not
      // an approximation). 8.327706568089223 = toDeg((500 * KM_PER_NM) /
      // R_KM), computed independently from src/geo.ts's own constants, the
      // same way test/enrich.test.ts hand-derives its regression latitudes.
      // A km/NM mix-up (dst off by a factor of KM_PER_NM, 1.852x) would miss
      // this by over 400nm -- nowhere near the tolerance below.
      const center = { lat: 0, lon: 0 };
      const now = dep + 3600_000;
      const cards = trackedCards(
        [airborne({ lastLat: 8.327706568089223, lastLon: 0, lastPosAtMs: now - 30_000 })],
        now, center,
      );
      expect(cards[0]!.dst).toBeCloseTo(500, 1);
      expect(cards[0]!.brg).toBeCloseTo(0, 5); // due north
    });
  });

  describe('eta_text LANDING is measured to the DESTINATION, not the wall', () => {
    // Both cases below give the flight a schedule-derived eta_min of 5
    // (comfortably under eta.ts's LANDING_MAX_MIN, 9) so LANDING turns
    // entirely on the DISTANCE argument formatEta receives -- proving which
    // distance that is.
    it('does not say LANDING for a flight passing near the wall early in its journey', () => {
      // Live fix sits exactly AT the wall's centre (0nm away, well inside
      // LANDING_NM) but its destination is ~1800nm north -- a flight
      // overhead early on a long leg. If the implementation used
      // distance-to-wall for LANDING, this would wrongly say LANDING.
      const center = { lat: 0, lon: 0 };
      const now = dep + 3600_000;
      const cards = trackedCards([airborne({
        dest: { lat: 30, lon: 0 },
        schedArrEpoch: now / 1000 + 300, // 5 minutes from now
        lastLat: 0, lastLon: 0, lastPosAtMs: now - 30_000,
      })], now, center);
      expect(cards[0]!.eta_min).toBe(5);
      expect(cards[0]!.eta_text).not.toBe('LANDING');
      expect(cards[0]!.eta_text).toBe('5m');
    });

    it('says LANDING for a flight near its own destination, however far that is from the wall', () => {
      // Live fix sits 10nm from its destination (inside LANDING_NM) while the
      // wall itself is ~6,600nm away. If the implementation used
      // distance-to-wall for LANDING, this would wrongly withhold it.
      const center = { lat: -80, lon: 0 };
      const now = dep + 3600_000;
      const cards = trackedCards([airborne({
        dest: { lat: 30, lon: 0 },
        schedArrEpoch: now / 1000 + 300, // 5 minutes from now
        // 29.833445868638215 is precisely 10nm due south of (30, 0) --
        // same meridian construction as the dst hand-computation above.
        lastLat: 29.833445868638215, lastLon: 0, lastPosAtMs: now - 30_000,
      })], now, center);
      expect(cards[0]!.eta_min).toBe(5);
      expect(cards[0]!.eta_text).toBe('LANDING');
      // The second view must say "Landing", not "Arriving in 5 min".
      expect(cards[0]!.arr_text).toBe('LANDING');
    });
  });
});

describe('trackedCards: the three-view fields', () => {
  const now = dep + 2 * 3600_000 + 10 * 60_000;
  // ~1,000 statute miles out of JFK, over the Atlantic east of Nova Scotia.
  const card = (over: Partial<TrackedEntry> = {}, placeAt?: Parameters<typeof trackedCards>[3]) =>
    trackedCards([airborne({ lastLat: 44.5, lastLon: -55.0, lastPosAtMs: now, ...over })], now, CENTER, placeAt)[0]!;

  it('flown_mi is statute miles from the origin to the fix, rounded', () => {
    // haversine(JFK, 44.5N 55.0W) = 1,592km = 989mi.
    expect(card().flown_mi).toBe(989);
  });

  it('flown_mi is null without origin coordinates', () => {
    expect(card({ orig: null }).flown_mi).toBeNull();
  });

  it('dep_text is time since SCHEDULED departure, in formatSpan\'s words', () => {
    // 2h10 since departure, to the nearest half hour.
    expect(card().dep_text).toBe('2 hr');
    expect(card({ schedDepEpoch: (now - 20 * 60_000) / 1000 }).dep_text).toBe('20 min');
    expect(card({ schedDepEpoch: null }).dep_text).toBeNull();
  });

  it('arr_text is time to the SCHEDULED arrival in the same words', () => {
    // 4h50 to go.
    expect(card().arr_text).toBe('5 hr');
    expect(card({ schedArrEpoch: (now + 207 * 60_000) / 1000 }).arr_text).toBe('3.5 hr');
    expect(card({ schedArrEpoch: (now + 20 * 60_000) / 1000 }).arr_text).toBe('20 min');
    expect(card({ schedArrEpoch: null }).arr_text).toBeNull();
  });

  it('carries the place the lookup returns, including the over/near split', () => {
    const c = card({}, () => ({ name: 'Gander', region: 'NL', km: 80, near: true }));
    expect(c.over).toBe('Gander');
    expect(c.over_rgn).toBe('NL');
    expect(c.over_near).toBe(true);
  });

  it('asks the lookup about the CARD\'s position, dead-reckoned or not', () => {
    const asked: Array<[number, number]> = [];
    card({}, (lat, lon) => {
      asked.push([lat, lon]);
      return null;
    });
    expect(asked).toEqual([[44.5, -55.0]]);
  });

  it('has no place, and says "over" by default, when there is no lookup or no town', () => {
    for (const c of [card(), card({}, () => null)]) {
      expect(c.over).toBeNull();
      expect(c.over_rgn).toBeNull();
      expect(c.over_near).toBe(false);
    }
  });
});

describe('trackedCards: arrived', () => {
  // BA181 JFK-LHR, scheduled 18:00Z-01:00Z. Landed 25 min late; LHR is UTC+1
  // in September, so touchdown at 01:25Z reads 2:25am.
  const landedAt = arr + 25 * 60_000;
  const landed = (over: Partial<TrackedEntry> = {}) => airborne({
    state: 'landed', stateAtMs: landedAt + 3 * 60_000,
    landedObsMs: landedAt + 3 * 60_000, lastLat: 51.47, lastLon: -0.45, lastPosAtMs: landedAt + 3 * 60_000,
    actDepEpoch: dep / 1000 + 20 * 60, actArrEpoch: landedAt / 1000, arrUtcOffsetMin: 60,
    ...over,
  });
  const card = (e: TrackedEntry, now = landedAt + 5 * 60_000) => trackedCards([e], now, CENTER)[0];

  it('says when it landed, how long it took, how far, and against the timetable', () => {
    const c = card(landed())!;
    expect(c.arrived).toBe(true);
    expect(c.arr_at).toBe('2:25am');
    expect(c.dur_text).toBe('7h05m'); // 18:20Z wheels up to 01:25Z down
    expect(c.trip_mi).toBe(3442); // great circle between this file's JFK and LHR
    expect(c.delay_min).toBe(25);
    expect(c.delay_text).toBe('+25m');
    expect(c.flt).toBe('BA181');
    expect(c.from).toBe('JFK');
    expect(c.to).toBe('LHR');
    expect(c.pin).toBe(true);
  });

  it('carries nothing of the in-flight views, and no bar', () => {
    const c = card(landed())!;
    expect(c.prog).toBeNull();
    expect(c.eta_text).toBeNull();
    expect(c.alt).toBeNull();
    expect(c.flown_mi).toBeNull();
    expect(c.dep_text).toBeNull();
    expect(c.over).toBeNull();
  });

  it('is negative and early when it beat the timetable', () => {
    const c = card(landed({ actArrEpoch: arr / 1000 - 17 * 60 }))!;
    expect(c.delay_min).toBe(-17);
    expect(c.delay_text).toBe('-17m');
  });

  it('falls back to the poll that saw it on the ground', () => {
    const c = card(landed({ actArrEpoch: null, actDepEpoch: null }))!;
    expect(c.arr_at).toBe('2:28am');
    expect(c.delay_min).toBe(28);
  });

  it('leaves the duration out without an actual departure, rather than using the timetable', () => {
    const c = card(landed({ actDepEpoch: null }))!;
    expect(c.dur_text).toBeNull();
    expect(c.arr_at).toBe('2:25am');
  });

  it('shows no card for a flight that landed on the clock with no arrival time at all', () => {
    expect(card(landed({ actArrEpoch: null, landedObsMs: null }))).toBeUndefined();
  });

  it('stays up for 30 minutes from when the server learned it had landed, then goes', () => {
    const e = landed();
    expect(card(e, e.stateAtMs + 30 * 60_000 - 1)).toBeDefined();
    expect(card(e, e.stateAtMs + 30 * 60_000)).toBeUndefined();
  });

  it('is measured from where it was seen on the ground', () => {
    // CENTER is JFK; the aircraft is at LHR.
    expect(card(landed())!.dst).toBeGreaterThan(2900);
  });

  it('an in-flight card says it has not arrived', () => {
    const now = dep + 3600_000;
    const c = trackedCards([airborne({ lastLat: 52.1, lastLon: -30.5, lastPosAtMs: now })], now, CENTER)[0]!;
    expect(c.arrived).toBe(false);
    expect(c.arr_at).toBeNull();
    expect(c.delay_text).toBeNull();
  });
});
