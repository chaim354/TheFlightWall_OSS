import { describe, it, expect } from 'vitest';
import {
  etaMinutes, formatEta, formatSpan, formatHm, formatDelay, formatClock12,
  TERMINAL_NM, TERMINAL_KT, TERMINAL_MIN,
  LANDING_NM, LANDING_MAX_MIN, NOMINAL_DESCENT_FPM,
} from '../src/eta';

describe('etaMinutes', () => {
  it('uses current groundspeed above the terminal segment', () => {
    // 200nm at 450kt: (200-60)/450*60 = 18.67, + 18 terminal = 36.67
    expect(etaMinutes(200, 450)!).toBeCloseTo(36.67, 1);
  });

  it('adds a roughly constant terminal penalty over naive at cruise', () => {
    for (const [d, gs] of [[800, 470], [200, 450], [120, 400]] as const) {
      const naive = (d / gs) * 60;
      const diff = etaMinutes(d, gs)! - naive;
      expect(diff).toBeGreaterThan(8);
      expect(diff).toBeLessThan(11);
    }
  });

  it('switches to the nominal terminal profile inside the boundary', () => {
    // 25nm: 25/200*60 = 7.5, independent of current groundspeed.
    expect(etaMinutes(25, 220)!).toBeCloseTo(7.5, 3);
    expect(etaMinutes(25, 140)!).toBeCloseTo(7.5, 3);
  });

  it('is continuous at the boundary', () => {
    const inside = etaMinutes(TERMINAL_NM, 300)!;
    const outside = etaMinutes(TERMINAL_NM + 0.001, 300)!;
    expect(inside).toBeCloseTo(TERMINAL_MIN, 6);
    expect(Math.abs(outside - inside)).toBeLessThan(0.01);
  });

  it('converges with naive on short final, where groundspeed is representative', () => {
    expect(Math.abs(etaMinutes(8, 150)! - (8 / 150) * 60)).toBeLessThan(1);
  });

  it('returns null when it cannot estimate', () => {
    expect(etaMinutes(200, 0)).toBeNull();
    expect(etaMinutes(200, -50)).toBeNull();
    expect(etaMinutes(NaN, 450)).toBeNull();
    expect(etaMinutes(200, NaN)).toBeNull();
    expect(etaMinutes(-5, 450)).toBeNull();
  });

  it('does not need groundspeed inside the terminal segment', () => {
    // Below the boundary the nominal profile carries it, so a missing or zero
    // groundspeed is still answerable.
    expect(etaMinutes(25, 0)).toBeCloseTo(7.5, 3);
  });
});

describe('etaMinutes: descent-time floor', () => {
  // Table verified by hand before implementing, reproduced here as the test
  // suite. floor = altitudeFt / NOMINAL_DESCENT_FPM (1800fpm); result =
  // max(horizontal, floor).
  it('binds when high and close: FL380, 8.6nm out -- the WJA2101 shape', () => {
    const horizontalOnly = etaMinutes(8.6, 320);
    const withFloor = etaMinutes(8.6, 320, 38000);
    expect(horizontalOnly).toBeCloseTo(2.58, 2);   // horizontal alone: under 3 minutes
    expect(withFloor).toBeCloseTo(21.11, 2);       // 38000 / 1800
    expect(withFloor!).toBeGreaterThan(horizontalOnly!);
  });

  it('does not bind: 8,000ft, 25nm out', () => {
    const horizontalOnly = etaMinutes(25, 300);
    const withFloor = etaMinutes(25, 300, 8000);
    expect(horizontalOnly).toBeCloseTo(7.5, 3);
    expect(withFloor).toBe(horizontalOnly); // floor (4.44) is smaller; unchanged
  });

  it('does not bind: FL350, 800nm out', () => {
    const horizontalOnly = etaMinutes(800, 470);
    const withFloor = etaMinutes(800, 470, 35000);
    expect(horizontalOnly).toBeCloseTo(112.47, 1);
    expect(withFloor).toBe(horizontalOnly); // floor (19.4) is smaller; unchanged
  });

  it('does not bind: 2,000ft, 8nm final', () => {
    const horizontalOnly = etaMinutes(8, 150);
    const withFloor = etaMinutes(8, 150, 2000);
    expect(horizontalOnly).toBeCloseTo(2.4, 3);
    expect(withFloor).toBe(horizontalOnly); // floor (1.11) is smaller; unchanged
  });

  it('applies no floor when altitude is null -- unknown must not invent a constraint', () => {
    // Same distance as the WJA2101 case, where a floor -- if applied --
    // would dominate (~21min). With altitude unknown, it must not appear.
    // This is also the REAL on-ground representation in this codebase: per
    // adsblol.ts, a surface aircraft's alt_baro arrives as the literal
    // string "ground", which is parsed to altFt: null (not 0) precisely so
    // callers don't have to treat 0 as a trustworthy altitude reading.
    expect(etaMinutes(8.6, 320, null)).toBe(etaMinutes(8.6, 320));
  });

  it('applies no floor when altitude is omitted -- existing 2-arg callers keep working', () => {
    expect(etaMinutes(8.6, 320, undefined)).toBe(etaMinutes(8.6, 320));
  });

  it('applies no floor for a literal zero or a negative altitude reading', () => {
    // Distinct from the null case above: this is a provider that reports an
    // explicit numeric 0 (or bad data below it) rather than omitting the
    // field. Both must be inert, the same as null -- not a source of NaN
    // (Math.max with a stray NaN operand would poison the whole result) and
    // not a false suppression of a legitimate horizontal ETA.
    const eta = etaMinutes(0.5, 20, 0);
    expect(etaMinutes(8.6, 320, 0)).toBe(etaMinutes(8.6, 320));
    expect(etaMinutes(8.6, 320, -500)).toBe(etaMinutes(8.6, 320));
    expect(eta).toBeCloseTo((0.5 / 200) * 60, 6);
    expect(formatEta(0.5, eta)).toBe('LANDING');
  });

  it('WJA2101 regression: FL380 8.6nm from JFK is not LANDING', () => {
    // Observed in production: WJA2101, ATL->JFK, altFt 38000, ~8.6nm from
    // JFK -- its own destination -- reported eta_text "LANDING". Horizontal
    // distance alone gives 2.6 minutes; the aircraft still owed a full
    // descent from FL380, which at a nominal 1800fpm takes ~21 minutes.
    const eta = etaMinutes(8.6, 320, 38000);
    expect(eta).toBeCloseTo(21.11, 2);
    expect(formatEta(8.6, eta)).not.toBe('LANDING');
    expect(formatEta(8.6, eta)).toBe('20m');
  });
});

describe('formatEta', () => {
  it('shows LANDING when close AND the ETA itself is genuinely small', () => {
    expect(formatEta(LANDING_NM - 1, 4)).toBe('LANDING');
    expect(formatEta(5, 2)).toBe('LANDING');
    expect(formatEta(LANDING_NM, LANDING_MAX_MIN)).toBe('LANDING'); // boundary, inclusive
  });

  it('does not show LANDING on proximity alone when the ETA is not small -- the WJA2101 bug shape', () => {
    // Close by distance (well inside LANDING_NM) but the ETA itself is
    // large -- exactly what a floored, cruise-altitude ETA looks like.
    // Distance alone used to be sufficient; now it is not.
    expect(formatEta(5, 15)).not.toBe('LANDING');
    expect(formatEta(LANDING_NM, LANDING_MAX_MIN + 0.01)).not.toBe('LANDING');
    expect(formatEta(8.6, 21.11)).not.toBe('LANDING'); // the reported bug, numerically
  });

  it('does not show LANDING for a null ETA -- absence of an estimate is not evidence of arrival', () => {
    // A null etaMin means we could not estimate at all. Previously this fell
    // back to LANDING whenever distance alone was small; that is a confident
    // claim built on missing data, so it now shows nothing instead.
    expect(formatEta(5, null)).toBeNull();
    expect(formatEta(LANDING_NM - 1, null)).toBeNull();
  });

  it('rounds to 5 minutes under an hour', () => {
    expect(formatEta(200, 23)).toBe('25m');
    expect(formatEta(200, 22)).toBe('20m');
    expect(formatEta(200, 37)).toBe('35m');
  });

  it('rounds to 10 minutes at an hour and over, as h:mm', () => {
    expect(formatEta(800, 64)).toBe('1h00m');
    expect(formatEta(800, 66)).toBe('1h10m');
    expect(formatEta(800, 122)).toBe('2h00m');   // 122 -> 120
    expect(formatEta(800, 125)).toBe('2h10m');   // 125 -> 130, not 120
    expect(formatEta(800, 132)).toBe('2h10m');
  });

  it('returns null when there is no estimate and we are not landing', () => {
    expect(formatEta(200, null)).toBeNull();
  });

  it('never renders a bare zero', () => {
    // Rounding 2 minutes to the nearest 5 gives 0; at that range we are landing.
    expect(formatEta(200, 2)).toBe('5m');
  });

  // clockDerived: etaMin counts down to a real arrival TIME (a tracked entry's
  // scheduled arrival, or the schedule table's revised/scheduled one), so every
  // minute that passes takes a minute off it. Rounding that to fives made the
  // card look FROZEN -- unchanged across five refreshes, then a five-minute
  // jump. Only the physics estimate keeps the coarse rounding.
  describe('clock-derived', () => {
    it('steps by one minute under an hour', () => {
      expect(formatEta(200, 47, true)).toBe('47m');
      expect(formatEta(200, 46, true)).toBe('46m');
      expect(formatEta(200, 22.4, true)).toBe('22m');
      // and the same minutes WITHOUT the flag still round, unchanged
      expect(formatEta(200, 47)).toBe('45m');
    });

    it('steps by one minute at an hour and over', () => {
      expect(formatEta(800, 122, true)).toBe('2h02m');
      expect(formatEta(800, 121, true)).toBe('2h01m');
      expect(formatEta(800, 125, true)).toBe('2h05m');
      expect(formatEta(800, 60, true)).toBe('1h00m');
    });

    it('moves on every single minute where the rounded form does not', () => {
      // The actual complaint, as a test: five consecutive minutes must produce
      // five distinct strings, not one repeated string and then a jump.
      const rounded = [64, 63, 62, 61, 60].map((m) => formatEta(800, m));
      const precise = [64, 63, 62, 61, 60].map((m) => formatEta(800, m, true));
      expect(new Set(rounded).size).toBe(1);   // '1h00m' five times over
      expect(new Set(precise).size).toBe(5);
      expect(precise).toEqual(['1h04m', '1h03m', '1h02m', '1h01m', '1h00m']);
    });

    it('still says LANDING, and still never renders a bare zero', () => {
      expect(formatEta(5, 2, true)).toBe('LANDING');
      expect(formatEta(200, 0.2, true)).toBe('1m');
      expect(formatEta(200, null, true)).toBeNull();
    });
  });
});

describe('constants', () => {
  it('derive the terminal penalty from the profile rather than hardcoding it', () => {
    expect(TERMINAL_MIN).toBeCloseTo((TERMINAL_NM / TERMINAL_KT) * 60, 9);
    expect(TERMINAL_MIN).toBeCloseTo(18, 6);
  });

  it('derives the LANDING display threshold from LANDING_NM, not a separate hardcoded number', () => {
    expect(LANDING_MAX_MIN).toBeCloseTo((LANDING_NM / TERMINAL_KT) * 60, 9);
    expect(LANDING_MAX_MIN).toBeCloseTo(9, 6);
  });

  it('picks a descent rate inside the documented 1500-2500fpm range, on the conservative (slower) half', () => {
    // Slower => a larger floor => a longer reported ETA. Overstating time
    // remaining is a much smaller sin than telling someone a cruising
    // aircraft is landing, so this constant should sit at or below the
    // midpoint of the realistic range, never above it.
    expect(NOMINAL_DESCENT_FPM).toBeGreaterThanOrEqual(1500);
    expect(NOMINAL_DESCENT_FPM).toBeLessThanOrEqual(2000);
  });
});

describe('etaMinutes: climb-out projection', () => {
  // The model extrapolates current groundspeed across everything past
  // TERMINAL_NM. That is right in cruise and wrong during climb-out, in
  // proportion to distance remaining -- which is why it showed up on a
  // transatlantic and not on a shuttle.

  const JFK_LHR_NM = 3000;

  it('no longer flies the Atlantic at climb-out speed', () => {
    // THE REGRESSION: DAL1 JFK->LHR read ~10h40 against a real ~7h.
    const climbing = etaMinutes(JFK_LHR_NM, 280, 9000, 2200)!;
    const uncorrected = ((JFK_LHR_NM - 60) / 280) * 60 + 18;
    expect(uncorrected).toBeGreaterThan(600); // ~10h30, the old answer
    expect(climbing).toBeLessThan(8 * 60);
    expect(climbing).toBeGreaterThan(6 * 60); // and not overcorrected into fantasy
  });

  it('leaves a cruising aircraft on its own measured groundspeed', () => {
    // At cruise the reading is genuinely accurate and must not be overridden
    // -- including for an aircraft slower than the nominal.
    const cruising = etaMinutes(JFK_LHR_NM, 400, 35000, 0);
    expect(cruising).toBeCloseTo(((JFK_LHR_NM - 60) / 400) * 60 + 18, 6);
  });

  it('does not override a step climb at cruise altitude', () => {
    // Climbing FL350->FL370 is still cruise; the groundspeed is representative.
    const stepping = etaMinutes(JFK_LHR_NM, 460, 35000, 900);
    expect(stepping).toBeCloseTo(((JFK_LHR_NM - 60) / 460) * 60 + 18, 6);
  });

  it('never slows an aircraft already faster than the nominal', () => {
    // Math.max, not substitution: a fast jet keeps its own better number.
    const fast = etaMinutes(JFK_LHR_NM, 520, 20000, 1500);
    expect(fast).toBeCloseTo(((JFK_LHR_NM - 60) / 520) * 60 + 18, 6);
  });

  it('does NOT project a slow piston twin to jet cruise', () => {
    // The gate that stops this fix from causing a worse error than it fixes.
    // A Cessna 402 climbing out for a 250nm leg at 110kt would otherwise be
    // told it arrives in 45 minutes instead of about two hours.
    const puddleJumper = etaMinutes(250, 110, 3000, 800);
    expect(puddleJumper).toBeCloseTo(((250 - 60) / 110) * 60 + 18, 6);
    expect(puddleJumper!).toBeGreaterThan(100);
  });

  it('applies no correction when altitude or vertical rate is unknown', () => {
    // An absent value must not invent a constraint -- the same rule the
    // descent floor follows.
    const plain = ((JFK_LHR_NM - 60) / 280) * 60 + 18;
    expect(etaMinutes(JFK_LHR_NM, 280, null, 2200)).toBeCloseTo(plain, 6);
    expect(etaMinutes(JFK_LHR_NM, 280, 9000, null)).toBeCloseTo(plain, 6);
    expect(etaMinutes(JFK_LHR_NM, 280, 9000)).toBeCloseTo(plain, 6);
  });

  it('applies no correction to a descending aircraft', () => {
    const descending = etaMinutes(JFK_LHR_NM, 280, 9000, -1800);
    expect(descending).toBeCloseTo(((JFK_LHR_NM - 60) / 280) * 60 + 18, 6);
  });

  it('ignores vertical-rate jitter around level flight', () => {
    // ADS-B vertical rates wander a few hundred fpm; that is not a climb.
    const jitter = etaMinutes(JFK_LHR_NM, 300, 20000, 300);
    expect(jitter).toBeCloseTo(((JFK_LHR_NM - 60) / 300) * 60 + 18, 6);
  });

  it('leaves short legs inside TERMINAL_NM untouched', () => {
    // Below TERMINAL_NM groundspeed is not used at all, so there is nothing
    // to project -- a climbing aircraft close to its destination (a
    // go-around) must not be affected.
    expect(etaMinutes(20, 250, 3000, 2000)).toBeCloseTo((20 / 200) * 60, 6);
  });
});

describe('etaMinutes: recognising a jet that is still too slow to look like one', () => {
  it('projects an airliner one minute off the runway, on leg length alone', () => {
    // JBU1371 live: A320, LGA->FLL, passing 1,825ft at 184kt -- below
    // JET_CLIMB_MIN_KT purely because it had barely left the ground. The
    // speed gate alone left this reading 5h02 for a ~2h30 leg.
    const nm = 930;
    const projected = etaMinutes(nm, 184, 1825, 960)!;
    const speedGateOnly = ((nm - 60) / 184) * 60 + 18;
    expect(speedGateOnly).toBeGreaterThan(290); // ~5h, the wrong answer
    expect(projected).toBeLessThan(180); // now a realistic ~2h20
    expect(projected).toBeGreaterThan(120);
  });

  it('does not extend that to a slow aircraft on a short leg', () => {
    // Same speed band, but 250nm is a hop a light twin really does fly, so
    // the distance clause must not fire.
    const slow = etaMinutes(250, 150, 3000, 800);
    expect(slow).toBeCloseTo(((250 - 60) / 150) * 60 + 18, 6);
  });

  it('still requires a climb: a slow aircraft cruising a long leg keeps its speed', () => {
    // The distance clause identifies a jet, it does not on its own license
    // the projection -- a level aircraft's measured speed is real.
    const level = etaMinutes(930, 184, 1825, 0);
    expect(level).toBeCloseTo(((930 - 60) / 184) * 60 + 18, 6);
  });
});

describe('formatSpan', () => {
  it('reads minutes under an hour', () => {
    expect(formatSpan(20)).toBe('20 min');
    expect(formatSpan(59.4)).toBe('59 min');
  });

  it('reads hours to the nearest half above it', () => {
    expect(formatSpan(60)).toBe('1 hr');
    expect(formatSpan(74)).toBe('1 hr');
    expect(formatSpan(75)).toBe('1.5 hr');
    expect(formatSpan(130)).toBe('2 hr');
    expect(formatSpan(207)).toBe('3.5 hr');
    expect(formatSpan(14 * 60 + 5)).toBe('14 hr');
  });

  it('rounds into the hour rather than printing 60 min', () => {
    expect(formatSpan(59.6)).toBe('1 hr');
  });

  it('floors at a minute -- never "0 min ago"', () => {
    expect(formatSpan(0)).toBe('1 min');
    expect(formatSpan(0.2)).toBe('1 min');
  });

  it('is null for a span that has not started or is not a number', () => {
    expect(formatSpan(-1)).toBeNull();
    expect(formatSpan(null)).toBeNull();
    expect(formatSpan(Number.NaN)).toBeNull();
    expect(formatSpan(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('formatHm', () => {
  it('writes minutes under an hour, then hours and two-digit minutes', () => {
    expect(formatHm(48)).toBe('48m');
    expect(formatHm(348)).toBe('5h48m');
    expect(formatHm(1085)).toBe('18h05m');
    expect(formatHm(60)).toBe('1h00m');
  });

  it('is null for a span that is not positive or not a number', () => {
    expect(formatHm(0)).toBeNull();
    expect(formatHm(-12)).toBeNull();
    expect(formatHm(null)).toBeNull();
    expect(formatHm(Number.NaN)).toBeNull();
  });
});

describe('formatDelay', () => {
  it('signs late and early, and says on time to the minute', () => {
    expect(formatDelay(30)).toBe('+30m');
    expect(formatDelay(-17)).toBe('-17m');
    expect(formatDelay(65)).toBe('+1h05m');
    expect(formatDelay(0)).toBe('On time');
    expect(formatDelay(0.4)).toBe('On time');
  });

  it('is null without a delay', () => {
    expect(formatDelay(null)).toBeNull();
  });
});

describe('formatClock12', () => {
  // 20:52Z on a summer day.
  const at = Date.UTC(2026, 6, 4, 20, 52) / 1000;

  it('tells the time at the given offset, 12-hour, lowercase', () => {
    expect(formatClock12(at, -240)).toBe('4:52pm'); // EDT
    expect(formatClock12(at, -420)).toBe('1:52pm'); // PDT
    expect(formatClock12(at, 60)).toBe('9:52pm');
  });

  it('writes midnight and noon as 12, not 0', () => {
    expect(formatClock12(Date.UTC(2026, 6, 4, 0, 5) / 1000, 0)).toBe('12:05am');
    expect(formatClock12(Date.UTC(2026, 6, 4, 12, 0) / 1000, 0)).toBe('12:00pm');
  });

  it('drops the seconds rather than rounding them', () => {
    expect(formatClock12(at + 59, -240)).toBe('4:52pm');
  });
});
