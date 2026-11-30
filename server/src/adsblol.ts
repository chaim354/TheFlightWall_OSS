import type { Aircraft } from './types';

/**
 * Two providers of the same readsb `/v2/lat/{lat}/lon/{lon}/dist/{nm}` query,
 * tried in order. adsb.lol is primary; adsb.fi's open-data API is the fallback
 * and is only asked when adsb.lol fails, because it rate-limits (a 429 came
 * back on the third request in a burst from the OVH box).
 *
 * Why a second provider at all: on 2026-11-30 from 14:08Z adsb.lol answered the
 * same request in 0.4s or 16s depending on which ingress took it. The wall
 * gives /v1/flights 10s, so most calls ended as 499s -- and the wall's own
 * fallback is adsb.lol too, so both of its paths failed together and it stopped
 * checking in. adsb.fi answered the same query in 0.1-0.3s throughout.
 * (airplanes.live, the obvious third, returns 403 to unregistered clients.)
 */
const SOURCES = [
  { name: 'adsb.lol', base: 'https://api.adsb.lol' },
  { name: 'adsb.fi', base: 'https://opendata.adsb.fi/api' },
] as const;

/**
 * Per-provider budget, covering connect, TLS, and reading the body. Two of
 * them back to back (8s) still fit inside the wall's 10s read budget
 * (kHttpBudgetMs in firmware/adapters/FlightWallServerFetcher.cpp), with room
 * for the join that follows. A healthy adsb.lol answers in well under 1s.
 */
export const SOURCE_TIMEOUT_MS = 4000;

/** adsb.lol's raw row shape. Every field is optional in practice. */
interface RawAircraft {
  hex?: string;
  flight?: string;
  r?: string;
  t?: string;
  lat?: number;
  lon?: number;
  alt_baro?: number | string;   // "ground" for surface aircraft
  alt_geom?: number;
  gs?: number;
  track?: number;
  baro_rate?: number;
  geom_rate?: number;
  category?: string;
  dst?: number;                 // nm from the query point, precomputed
  dir?: number;                 // bearing from the query point, precomputed
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Parse an adsb.lol /v2 response.
 *
 * Rows carry registration (`r`), ICAO type (`t`), and precomputed distance and
 * bearing (`dst`/`dir`) inline — which is why this source removes the per-flight
 * aircraft lookup entirely rather than just replacing the position feed.
 *
 * Never throws, at the payload level or the row level. A row with a
 * wrong-typed field (`t` arriving as a number, say) degrades just that field
 * to empty/null rather than losing the row or the request. That distinction
 * matters downstream: a thrown error fails the whole fetch, which the device
 * treats as "keep showing the last flights" — survivable. An empty list looks
 * like a successful fetch of an empty sky, which blanks the display instead.
 * One malformed row must not manufacture either outcome for every aircraft
 * riding along in the same response.
 */
export function parseAdsbLol(body: unknown): Aircraft[] {
  // adsb.lol names the row array `ac`; adsb.fi names the same rows `aircraft`.
  const b = body as { ac?: unknown; aircraft?: unknown } | null | undefined;
  const rows = b?.ac ?? b?.aircraft;
  if (!Array.isArray(rows)) return [];

  const out: Aircraft[] = [];
  for (const r of rows as RawAircraft[]) {
    const lat = num(r?.lat);
    const lon = num(r?.lon);
    if (lat === null || lon === null) continue;

    // alt_baro is the string "ground" for surface aircraft, not a number.
    //
    // The sentinel governs BOTH derived quantities, not just altitude. It used
    // to gate only altFt while verticalRateFpm read its identical fallback
    // chain ungated -- so a surface aircraft could carry a climb rate. Not
    // hypothetical: of the 74 "alt_baro":"ground" rows in the captured fixture,
    // 2 carry a rate, both adsr_icao rebroadcast rows (a recurring class, not a
    // one-off), and one of those has geom_rate surviving from the very GNSS
    // source whose alt_geom the ground gate had just discarded.
    //
    // ETA-neutral by construction: eta.ts returns early when altitudeFt is
    // null, which is always true here. Only the `vs` wire field changes.
    // firmware/adapters/AdsbLolFetcher.cpp carries an independent copy of this
    // parse and is gated the same way, so a device on the server path and one
    // on the direct path agree.
    const onGround = r.alt_baro === 'ground';
    const altFt = onGround ? null : num(r.alt_baro) ?? num(r.alt_geom);
    const verticalRateFpm = onGround ? null : num(r.baro_rate) ?? num(r.geom_rate);

    out.push({
      hex: str(r.hex).toLowerCase(),
      callsign: str(r.flight),
      registration: str(r.r) || null,
      typeIcao: str(r.t) || null,
      lat,
      lon,
      altFt,
      groundspeedKt: num(r.gs),
      trackDeg: num(r.track),
      verticalRateFpm,
      onGround,
      category: str(r.category) || null,
      distanceNm: num(r.dst),
      bearingDeg: num(r.dir),
    });
  }
  return out;
}

/** One provider, bounded by SOURCE_TIMEOUT_MS end to end. Throws on any failure. */
async function fetchFrom(base: string, path: string): Promise<Aircraft[]> {
  // AbortController + setTimeout rather than AbortSignal.timeout(): the same
  // thing in Node and Workers, and the test suite's fake timers can drive it.
  const ctrl = new AbortController();
  const timer = setTimeout(
    () => ctrl.abort(new Error(`timed out after ${SOURCE_TIMEOUT_MS}ms`)),
    SOURCE_TIMEOUT_MS,
  );
  try {
    const res = await fetch(`${base}${path}`, {
      headers: { 'User-Agent': 'flightwall-server/1.0 (+https://github.com/)' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // Inside the timer on purpose: a stalled body is as fatal as a stalled handshake.
    return parseAdsbLol(await res.json());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * "fetch failed" alone is what undici says for every transport fault, which is
 * all the old log line ever showed. The cause's code (ECONNRESET,
 * UND_ERR_CONNECT_TIMEOUT, ...) is the part worth reading.
 */
function describeFailure(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? `${err.message} (${code})` : err.message;
}

/**
 * Fetch live aircraft within `radiusNm` of a point: adsb.lol, then adsb.fi.
 * Throws only when every provider failed, naming each one's failure.
 */
export async function fetchAircraft(lat: number, lon: number, radiusNm: number): Promise<Aircraft[]> {
  const path = `/v2/lat/${lat.toFixed(4)}/lon/${lon.toFixed(4)}/dist/${Math.round(radiusNm)}`;
  const failures: string[] = [];
  for (const { name, base } of SOURCES) {
    try {
      const aircraft = await fetchFrom(base, path);
      if (failures.length) console.warn(`position: ${failures.join('; ')}; served by ${name}`);
      return aircraft;
    } catch (err) {
      failures.push(`${name}: ${describeFailure(err)}`);
    }
  }
  throw new Error(failures.join('; '));
}
