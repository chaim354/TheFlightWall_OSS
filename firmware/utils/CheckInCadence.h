#pragma once
// Arduino-free pure helpers (host-testable). No String, no Arduino.h.
#include <cstdint>
#include "FetchCadence.h" // backoffLadder

// When the wall checks in with the server on its own, rather than behind a fetch.
//
// WHY THIS EXISTS. The check-in used to ride ONLY behind a successful fetch
// (the end of doFetchAndRender). Measured 2026-11-30: adsb.lol stalled, the
// server's /v1/flights outlived the wall's 10s read budget, the wall's direct
// fallback was adsb.lol too, so every fetch failed -- and with it every
// check-in. The wall was on WiFi, its LAN page was up, the server's check-in
// endpoint answered in 2ms, and the remote page still said it had not been
// heard from. The control channel went quiet precisely when it was needed. The
// same coupling silenced it all night whenever the panel was dark, since the
// dark gate suppresses fetching.
//
// So the post-fetch check-in stays -- it reuses the socket the fetch just
// warmed, and on a healthy wall it lands every fetch interval -- and loop()
// adds one whenever NOTHING has checked in for the gap below, whatever the
// fetch is doing. On a healthy wall at the shipped 30s interval the timer
// never fires.

/** Lit: once a minute while the fetch is failing or backed off. */
static const unsigned long kCheckInQuietLitMs = 60000UL;

/**
 * Dark: every four minutes. Under the remote page's five-minute "stale" mark,
 * so the wall reads as alive all night, at a quarter of the lit rate -- the dark
 * gate exists to spare a fragile radio needless TLS handshakes, and each quiet
 * check-in is one (the shared socket is only reused within 5s).
 */
static const unsigned long kCheckInQuietDarkMs = 240000UL;

/** Failed check-ins back off to the same 5-minute cap as the fetch. */
static const unsigned long kCheckInCapMs = 300000UL;

/** How long without a check-in attempt before loop() makes one. */
inline unsigned long checkInGapMs(bool dark, uint8_t failures)
{
    const unsigned long base = dark ? kCheckInQuietDarkMs : kCheckInQuietLitMs;
    return backoffLadder(base, failures, 3, kCheckInCapMs);
}

/**
 * Is a check-in due? `lastAttemptMs` is the millis() of the last attempt by
 * EITHER path. Unsigned subtraction, so the ~49.7-day millis() wrap is harmless.
 */
inline bool checkInDue(uint32_t nowMs, uint32_t lastAttemptMs, bool dark, uint8_t failures)
{
    return (uint32_t)(nowMs - lastAttemptMs) >= checkInGapMs(dark, failures);
}
