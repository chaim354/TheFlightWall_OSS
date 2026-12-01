#pragma once
// Arduino-free pure helpers (host-testable). No String, no Arduino.h.
#include <cstdint>

// How long a freshly updated image gets to prove itself before it gives up and
// lets the bootloader put the previous image back.
//
// WHY THIS EXISTS. Rollback is the only safety net a wall with no cable in it
// has: an over-the-air image that boots but cannot get online can only be
// replaced by another over-the-air image, which it cannot receive. Until
// 2026-11-30 that net was not there at all. Arduino's initArduino() marks every
// new image valid before setup() runs unless the sketch overrides the weak
// verifyRollbackLater() -- this firmware never did, so
// FirmwareUpdater::markRunningImageValid() never had anything to mark. See
// FirmwareUpdater.cpp, where the override now lives.
//
// The override alone is not enough. The bootloader only reverts an unproven
// image when it REBOOTS, and the failure that most needs reverting is one that
// sits there without rebooting: the new image misses its 30s WiFi window at
// boot and waits in the FlightWall-Setup AP, which for a proven image holds for
// ten minutes before retrying. That is the likeliest reading of the silence
// after the 2026-11-30 update, which ended only when someone replugged the
// wall at about nine minutes. So an unproven image restarts on a deadline, and
// the restart is what hands the bootloader its chance.
//
// The cost is a false rollback: a good image that was merely unlucky with the
// WiFi join goes back to the old one, and the update has to be sent again.
// That is an extra command against a wall that is back online in about two
// minutes; the alternative is a wall that may need someone at it.

/** In setup mode: the new image could not even join WiFi. */
static const unsigned long kProveInSetupModeMs = 2UL * 60UL * 1000UL;

/**
 * On WiFi but unproven: neither a fetch nor a check-in has succeeded. Long
 * enough for several check-in attempts with the panel dark, when the check-in
 * is the only thing that can prove the image (the dark gate pauses fetching).
 */
static const unsigned long kProveOnlineMs = 15UL * 60UL * 1000UL;

/**
 * Should the running image give up and restart into the previous one?
 * `unproven` is true only for an over-the-air image that has not yet reached
 * the server; a cable-flashed image owes the bootloader nothing. `uptimeMs` is
 * millis() -- since boot, which is when the proving started.
 */
inline bool unprovenImageExpired(bool unproven, bool setupMode, uint32_t uptimeMs)
{
    if (!unproven)
        return false;
    return uptimeMs >= (setupMode ? kProveInSetupModeMs : kProveOnlineMs);
}
