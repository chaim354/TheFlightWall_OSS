// Host unit tests for CheckInCadence.h — compile with g++, no hardware.
//
// Guarded so a `pio test` build doesn't pull this into the on-device test
// binary; see the comment in platformio.ini.
#ifndef PIO_UNIT_TESTING
#include "../utils/CheckInCadence.h"
#include <cstdio>
#include <cstdint>

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); failures++; } } while (0)

// The remote page (server/src/tracked/page.ts, renderStatus) flags the wall as
// stale once it has not heard from it for five minutes.
static const unsigned long kPageStaleMs = 5UL * 60UL * 1000UL;

int main() {
    // ---- a healthy wall never uses the timer ----
    // The post-fetch check-in lands every 30s at the shipped fetch interval, so
    // the quiet gap must be longer than that or the timer would add requests to
    // a wall that is already reporting.
    CHECK(checkInGapMs(false, 0) > 30000UL);

    // ---- lit, fetch failing or backed off: check in once a minute ----
    CHECK(checkInGapMs(false, 0) == 60000UL);
    CHECK(!checkInDue(59999UL, 0UL, false, 0));
    CHECK(checkInDue(60000UL, 0UL, false, 0));

    // ---- dark: slower, but still inside the page's stale mark ----
    CHECK(checkInGapMs(true, 0) == 240000UL);
    CHECK(checkInGapMs(true, 0) < kPageStaleMs);
    CHECK(!checkInDue(239999UL, 0UL, true, 0));
    CHECK(checkInDue(240000UL, 0UL, true, 0));

    // ---- failed check-ins back off, capped at 5 min like the fetch ----
    CHECK(checkInGapMs(false, 1) == 120000UL);
    CHECK(checkInGapMs(false, 2) == 240000UL);
    CHECK(checkInGapMs(false, 3) == 300000UL);
    CHECK(checkInGapMs(false, 255) == 300000UL);
    CHECK(checkInGapMs(true, 1) == 300000UL);
    CHECK(checkInGapMs(true, 255) == 300000UL);

    // ---- backoff only ever lengthens the gap ----
    for (int dark = 0; dark <= 1; ++dark)
        for (unsigned f = 0; f <= 255; ++f)
            CHECK(checkInGapMs(dark != 0, (uint8_t)f) >= checkInGapMs(dark != 0, 0));

    // ---- millis() wraps every ~49.7 days; elapsed time must survive it ----
    const uint32_t beforeWrap = 0xFFFFFFFFUL - 999UL;            // 1s before the wrap
    CHECK(!checkInDue(58999UL, beforeWrap, false, 0));           // 59s elapsed
    CHECK(checkInDue(59000UL, beforeWrap, false, 0));            // 60s elapsed

    if (failures == 0) { printf("test_checkincadence: ALL PASS\n"); return 0; }
    printf("%d FAILURES\n", failures);
    return 1;
}
#endif // PIO_UNIT_TESTING
