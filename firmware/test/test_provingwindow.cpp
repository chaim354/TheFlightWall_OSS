// Host unit tests for ProvingWindow.h — compile with g++, no hardware.
//
// Guarded so a `pio test` build doesn't pull this into the on-device test
// binary; see the comment in platformio.ini.
#ifndef PIO_UNIT_TESTING
#include "../utils/ProvingWindow.h"
#include "../utils/CheckInCadence.h"
#include <cstdio>
#include <cstdint>

static int failures = 0;
#define CHECK(cond) do { if (!(cond)) { printf("FAIL %s:%d  %s\n", __FILE__, __LINE__, #cond); failures++; } } while (0)

// main.cpp's kApRetryAfterMs: how long setup mode holds a PROVEN image before
// rebooting to retry WiFi. The setup-mode window exists to beat it.
static const unsigned long kApRetryAfterMs = 10UL * 60UL * 1000UL;

int main() {
    // ---- a proven image never gives up, nor does a cable-flashed one ----
    // (A cable-flashed image owes the bootloader nothing, so it is never unproven.)
    for (int setup = 0; setup <= 1; ++setup) {
        CHECK(!unprovenImageExpired(false, setup != 0, 0UL));
        CHECK(!unprovenImageExpired(false, setup != 0, 900000UL));
        CHECK(!unprovenImageExpired(false, setup != 0, 0xFFFFFFFFUL));
    }

    // ---- unproven and stuck in setup mode: two minutes from boot ----
    CHECK(!unprovenImageExpired(true, true, 119999UL));
    CHECK(unprovenImageExpired(true, true, 120000UL));
    // Sooner than setup mode's own retry, which is the whole point: the old
    // image is back online before a proven one would even have retried.
    CHECK(kProveInSetupModeMs < kApRetryAfterMs);

    // ---- unproven but on WiFi: fifteen minutes from boot ----
    CHECK(!unprovenImageExpired(true, false, 899999UL));
    CHECK(unprovenImageExpired(true, false, 900000UL));

    // ---- online, the check-in gets several tries before the window shuts ----
    // A check-in that reaches the server proves the image. With the panel dark
    // the fetch is paused, so the quiet-timer check-in is the only way to prove
    // it: the first lands one dark gap after boot, then they back off. Count the
    // attempts inside the window when every one of them fails.
    {
        unsigned long t = 0;
        uint8_t failed = 0;
        int attempts = 0;
        for (;;) {
            t += checkInGapMs(true, failed);
            if (t >= kProveOnlineMs) break;
            attempts++;
            if (failed < 255) failed++;
        }
        CHECK(attempts >= 3);
    }

    if (failures == 0) { printf("test_provingwindow: ALL PASS\n"); return 0; }
    printf("%d FAILURES\n", failures);
    return 1;
}
#endif // PIO_UNIT_TESTING
