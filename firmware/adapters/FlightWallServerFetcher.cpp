#include "adapters/FlightWallServerFetcher.h"
#include "core/ServerConnection.h"
#include "core/Settings.h"
#include "utils/JsonOptional.h"
#include "utils/PinSort.h"
#include "utils/CodeList.h"

// Distance arrives in the unit we requested. We request imperial, so dst is in
// NAUTICAL MILES, while FlightInfo::distance_km is kilometres by name and is
// formatted as such. Converting is not optional: skipping it shows every flight
// at roughly half its true distance -- plausible enough to pass a glance, and it
// silently corrupts the nearest-first ordering the display depends on.
static constexpr double kNmToKm = 1.852;

// ONE constant for the read budget and the log line that reports it. They were
// briefly two -- a setTimeout(10000) beside a printf saying "budget 4000ms" --
// which is precisely the drift that makes a log lie about the code it describes.
static constexpr int kHttpBudgetMs = 10000;

static String optStr(JsonObject o, const char *key)
{
    const char *v = o[key] | "";
    return String(v);
}

// Append `&<key>=A,B,C` for the entries of `list` that are plain operator codes.
// See utils/CodeList.h for why the others are left out. The server normalises
// again on arrival; this only keeps the URL well-formed.
static void appendCodeList(String &url, const char *key, const std::vector<String> &list)
{
    String joined;
    for (const String &c : list)
    {
        if (!isPlainOperatorCode(c.c_str()))
            continue;
        if (joined.length())
            joined += ',';
        joined += c;
    }
    if (joined.length())
        url += String("&") + key + "=" + joined;
}

#if defined(BOARD_HAS_PSRAM)
namespace
{
// Same allocator AdsbLolFetcher and FlightRadar24Fetcher already use, and it is
// needed here for the opposite reason to theirs.
//
// Those two parse BIG bodies, so arduino-esp32 sends their allocations to PSRAM
// on its own: anything larger than CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL (4096
// bytes on this toolchain -- verified in the packaged sdkconfig, see
// platformio.ini) prefers PSRAM. Forcing it there is belt-and-braces for them.
//
// This fetcher is the opposite case. Its reply is ~2KB by design -- the server
// has already joined, filtered, sorted and capped, so there is nothing bulky
// left to send. That puts BOTH the response String and this document UNDER the
// 4096-byte threshold, which means they stay in internal RAM, and they are
// allocated and freed on every single fetch cycle. Small does not mean free:
// that is per-cycle churn in the one pool the TLS handshake needs a large
// CONTIGUOUS block from (see PIXEL_COLOR_DEPTH_BITS in platformio.ini, where
// 6-bit colour was chosen precisely to widen that block from ~40KB to ~56KB).
//
// So the fetcher least likely to need PSRAM on size grounds is the one that has
// to ask for it explicitly, and it is also the only path a server-mode device
// runs every cycle.
struct PsramAllocator : ArduinoJson::Allocator
{
    void *allocate(size_t n) override { return heap_caps_malloc(n, MALLOC_CAP_SPIRAM); }
    void deallocate(void *p) override { heap_caps_free(p); }
    void *reallocate(void *p, size_t n) override { return heap_caps_realloc(p, n, MALLOC_CAP_SPIRAM); }
};
} // namespace
#endif

bool FlightWallServerFetcher::fetchFlights(const String &baseUrl,
                                           double centerLat,
                                           double centerLon,
                                           double radiusKm,
                                           uint8_t maxFlights,
                                           std::vector<FlightInfo> &outFlights,
                                           bool &outStale)
{
    outStale = false;
    if (baseUrl.length() == 0)
        return false;

    // The server applies the filters, so pass them through rather than
    // re-filtering on device — that is the entire point of this source.
    String url = baseUrl + "/v1/flights?lat=" + String(centerLat, 5) +
                 "&lon=" + String(centerLon, 5) +
                 "&radius_km=" + String(radiusKm, 1) +
                 "&max=" + String((int)maxFlights) +
                 "&exclude_ground=" + (g_settings.filters.excludeOnGround ? "1" : "0");
    if (g_settings.filters.minAltitudeFt > 0)
        url += "&min_alt_ft=" + String(g_settings.filters.minAltitudeFt);
    if (g_settings.filters.maxAltitudeFt > 0)
        url += "&max_alt_ft=" + String(g_settings.filters.maxAltitudeFt);
    // The airline lists too, and for the same reason as the altitude band: the
    // server picks the nearest `max` flights, and a filter applied only after
    // that cut leaves empty slots where the next-nearest airliner should be.
    // applyLocalClassification still runs on what comes back -- that is the
    // check that holds if the server ignores these, and the one that covers
    // the adsb.lol fallback.
    appendCodeList(url, "deny_airlines", g_settings.filters.airlineDenyList);
    appendCodeList(url, "allow_airlines", g_settings.filters.airlineAllowList);

    HTTPClient http;
    // Phase timings. `HTTP -1` on its own does not say WHICH failure it was:
    // a refusal or DNS miss returns in tens of ms, while a handshake dying to
    // packet loss burns the whole 4s budget first. Same code, opposite causes.
    const unsigned long t0 = millis();
    http.begin(ServerConnection::client(), url);
    // 10s, matching ServerConnection's handshake timeout -- see the measurements
    // there for why both moved up from 4s. This one covers the READ side, which
    // the same instrumentation showed was never the problem: the body arrives in
    // 1-2ms once the connection exists. It is raised only to stay consistent with
    // the handshake bound, so one slow phase cannot be cut short by the other.
    http.setTimeout(kHttpBudgetMs);
    http.addHeader("Accept", "application/json");

    int code = http.GET();
    if (code != 200)
    {
        Serial.printf("FlightWallServerFetcher: HTTP %d after %lums (budget %dms) -- %s\n",
                      code, (unsigned long)(millis() - t0), kHttpBudgetMs,
                      (millis() - t0) >= (kHttpBudgetMs - 500)
                          ? "hit the budget: consistent with packet loss"
                          : "under budget: refused/reset/DNS, NOT a timeout");
        http.end();
        // The connection is shared and kept alive now, so a bad exchange would
        // otherwise be inherited by controlCheckIn() one line later in
        // doFetchAndRender(). Hand the next caller a clean slate instead.
        ServerConnection::reset();
        return false;
    }

    const unsigned long tGet = millis();
    String body = http.getString();
    http.end();
    Serial.printf("[fetch] server ok: connect+GET %lums, body %lums, %u bytes\n",
                  (unsigned long)(tGet - t0), (unsigned long)(millis() - tGet),
                  (unsigned)body.length());

    // Small by design -- the server sends ~2KB, not the ~70KB an area feed does.
    // Small, but parsed OUT of internal RAM anyway: see PsramAllocator above for
    // why being under the 4KB auto-threshold is what makes this the one path
    // that still churns the pool the TLS handshake competes for.
#if defined(BOARD_HAS_PSRAM)
    static PsramAllocator psramAllocator;
    JsonDocument doc(&psramAllocator);
#else
    JsonDocument doc;
#endif
    DeserializationError err = deserializeJson(doc, body);
    if (err)
    {
        Serial.printf("FlightWallServerFetcher: JSON parse error: %s\n", err.c_str());
        return false;
    }

    // A server reporting ok:false has already decided its own data is not
    // trustworthy. Propagate that as a failed fetch so the caller keeps the
    // previous list, rather than rendering whatever partial array came with it.
    if (!(doc["ok"] | false))
    {
        Serial.println("FlightWallServerFetcher: server reported ok:false");
        return false;
    }

    JsonArray arr = doc["flights"].as<JsonArray>();
    if (arr.isNull())
        return false; // ok:true with no array is malformed, not an empty sky

    // Assigned only now that every remaining early-return has already happened:
    // an out-parameter set on a failure path outlives that failure and reaches
    // the caller looking exactly like a valid result, misreporting the state of
    // data the caller is about to discard. FlightDataFetcher::fetchServerMode
    // relies on that not happening -- it treats outStale as meaningful only when
    // this call returns true.
    outStale = doc["stale"] | false;

    for (JsonObject f : arr)
    {
        if (outFlights.size() >= maxFlights)
            break;

        FlightInfo info;
        info.ident = optStr(f, "cs");
        if (info.ident.length() == 0)
            continue; // a card with no identity is not worth a slot

        info.airline_display_name_full = optStr(f, "al");
        info.aircraft_code = optStr(f, "ac");
        info.origin.code_iata = optStr(f, "from");
        info.destination.code_iata = optStr(f, "to");

        info.altitude_ft = optNum(f, "alt");
        info.groundspeed_kt = optNum(f, "spd");
        info.heading_deg = optNum(f, "hdg");
        info.vertical_rate_fpm = optNum(f, "vs");

        const double dstNm = optNum(f, "dst");
        info.distance_km = isnan(dstNm) ? NAN : dstNm * kNmToKm;

        info.eta_minutes = optNum(f, "eta_min");
        info.eta_text = optStr(f, "eta_text");

        // Absent on every area card, so NAN there is the normal case, not a
        // gap in the data -- see FlightInfo::progress_pct.
        info.progress_pct = optNum(f, "prog");

        // The tracked card's other two views. Pinned cards only, like prog.
        info.flown_mi = optNum(f, "flown_mi");
        info.dep_text = optStr(f, "dep_text");
        info.arr_text = optStr(f, "arr_text");
        info.over_place = optStr(f, "over");
        info.over_region = optStr(f, "over_rgn");
        info.over_near = f["over_near"] | false;

        // The arrived card's one view. Pinned cards only, and only for the
        // half hour after one lands.
        info.arrived = f["arrived"] | false;
        info.dur_text = optStr(f, "dur_text");
        info.trip_mi = optNum(f, "trip_mi");
        info.arr_at = optStr(f, "arr_at");
        info.delay_min = optNum(f, "delay_min");
        info.delay_text = optStr(f, "delay_text");

        info.pinned = f["pin"] | false;
        // Absent means live: only the tracked path ever sets this, so an
        // ordinary area card must not be labelled an estimate by omission.
        info.position_estimated = (optStr(f, "pos_src") == "estimated");

        outFlights.push_back(info);
    }

    // Server already sends nearest-first; re-sorting here would discard that.
    // stablePinFirst only moves pinned cards to the front of their existing
    // positions (see utils/PinSort.h), so the area ordering survives intact.
    stablePinFirst(outFlights, [](const FlightInfo &f) { return f.pinned; });

    Serial.printf("[fetch] server: %u flights%s\n",
                  (unsigned)outFlights.size(), outStale ? " (stale schedule)" : "");
    return true;
}
