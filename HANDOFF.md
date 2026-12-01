# FlightWall OSS — Handoff Notes

Status snapshot for the next agent. Fork `chaim354/TheFlightWall_OSS` (`origin`).
Read §0 and §2 before touching anything, and §5 FIRST if you are about to push.
As of 2026-08-25 the current line of work is `main` at `2384e7d`; earlier work is
on `flightwall-mini-parity`.

---

## 0a. STATE AT THE END OF 2026-08-25 — read this before anything else

**BOTH BOARDS ARE DOWN. The server is healthy and doing its job.** Nothing in
the software is known-broken; the open problems are hardware.

| | state |
|---|---|
| DevKit (the wall), `192.168.1.221` | **OFFLINE.** Left USB and WiFi at the same instant, ~23:28Z, and did not return. Unexplained. |
| MatrixPortal S3, `192.168.1.58` | **DEGRADED.** Boots, joins WiFi, but RSSI fell from -55 to -66/-80 the moment the panel was plugged in; fetches fail. |
| Server `flightwall.tinkerex.com` | **HEALTHY**, everything below deployed and verified live. |

**THE SINGLE HIGHEST-VALUE ACTION: flash `9d5c716` (or later) to the DevKit.**
It adds `resetReason` to `/api/status` and the check-in — brownout vs panic vs
watchdog — which is *the* field that separates the two live hypotheses for why
that board dies. It was committed 23:36Z, EIGHT MINUTES AFTER the board went
offline, so it has never run on hardware. The whole evening was spent arguing
from ping statistics because this field did not exist. Do not repeat that.

**Open threads, in the order worth doing:**

1. **DevKit dies on all interfaces at once.** Flash `9d5c716` first, then follow
   §"The board drops off USB AND WiFi together": panel state -> replug USB ->
   measure 5V at the ESP32 VIN *under load*. Do NOT open with ping tests; they
   measure the victim.
2. **MatrixPortal antenna sits on the panel's ground plane.** Try a HUB75 ribbon
   so the board mounts away from the panel — free, and it is simultaneously the
   fix and a controlled A/B on one board. See its row below.
3. **Light sensor on the DevKit is armed and mis-calibrated** (`dark<50`, needs
   `>200` to recover, read 70-102 in daylight). The maintainer chose to leave it;
   it will blank the panel and halt fetching when it trips.
4. **MatrixPortal filesystem/UI**: `uploadfs` now succeeds, but `uiSource` still
   reports `builtin`; it should flip to `server` on its own — confirm it does.

**WHAT IS LIVE AND VERIFIED ON THE SERVER** (all deployed, 623 tests passing):
calendar sync pulling real flights from a published iCloud feed; tracked-flight
fixes for cancelled-leg selection, time-aware leg choice, and ADS-B hex recovery
when AeroDataBox has no aircraft; OTA fixed and *proven* by an update that
completed; the entry cap re-based on airborne concurrency rather than store size.

**A METHOD WARNING, because it cost the whole evening.** Two hardware diagnoses
were asserted from a single before/after ping pair each — "it's the ribbon", then
"it's the power" — and both were contradicted within hours. This fault swings
~32x between identical runs (§1). One pair proves nothing. Either take many
paired runs per condition, or find a measurement that is not a ping at all: the
USB dropout and the LED on the bring-up image were each worth more than every
ping taken that night.

---

## 0. ⚠️ VERIFICATION STATUS — read this first

The device is an **ESP32-S3-DevKitC-1 N16R8**, running on the wall, showing flights.
Most of what earlier handoffs called "never run on hardware" now IS device-verified.

| Work | Status |
|---|---|
| **Rollback made real** (2026-11-30, `7c6ad22`) | **FIRMWARE `7c6ad22` SIGNED, PUBLISHED (manifest sha256 `719325804c00...`), OTA'D AND RUNNING ON THE WALL.** `updatefw` queued 01:20:17Z 2026-12-01, drained at the 01:20:19Z check-in, manifest 01:20:20Z, `firmware.bin` 200 at 01:20:21Z, and the new image fetched at 01:20:45Z and checked in at 01:20:48Z (`fwVersion` `7c6ad22`, `fwPendingVerify` false, `uptimeS` 8, `resetReason` software restart, fetch ok via the server) -- **the post-OTA restart came back on its own in under 30s this time.** WHAT THAT DOES NOT PROVE: `fwPendingVerify` was already false on the first report because the boot fetch proved the image three seconds before the first check-in, which reads the same as an image that was never on probation; only the serial log (`[boot] new image ... on probation`, `[ota] new image proved by a fetch after Ns`) separates them. The rollback path itself (deadline expiry -> previous slot) has not fired on hardware -- it needs an image that cannot get online. ROLLBACK HAD NEVER WORKED: arduino-esp32 2.0.17's `initArduino()` (`cores/esp32/esp32-hal-misc.c`) marks any PENDING_VERIFY image valid before `setup()` unless the sketch overrides the weak `verifyRollbackLater()`, and this firmware never did -- so every OTA'd image was approved the moment it booted and `markRunningImageValid()` never had anything to mark. Every row below that argues from rollback, the 2026-09-09 silence row included, reasoned from a net that was not there. Now: `verifyRollbackLater()` returns true (`FirmwareUpdater.cpp`, `extern "C"`; the linked ELF confirms `initArduino()` calls it and skips the auto-validate); a successful control check-in proves the image as well as a fetch (it shows the update channel works, and with the panel dark it is the only proof on offer), recorded before queued commands run so a queued restart does not read as failure; an unproven image calls `esp_ota_mark_app_invalid_rollback_and_reboot()` 2 min after boot in setup mode or 15 min after boot on WiFi (`utils/ProvingWindow.h`, host suite `test_provingwindow`; 18 suites pass, all three envs build). The 2-min setup-mode deadline is aimed at the likeliest reading of the 2026-11-30 hang: the new image missed its 30s WiFi window and sat in the setup AP, whose retry waits 10 min. The bootloader is only ever written by cable; the framework's `bootloader_qio_80m.elf` was disassembled and its slot selection does the PENDING_VERIFY->ABORTED and NEW->PENDING_VERIFY writes, so it honours this. **Reading an OTA from afar:** the check-in now reports `fwPendingVerify` -- the new `fwVersion` with `fwPendingVerify: true` at most once, then `false`. A rollback shows as `fwVersion` going BACK to the previous build after `updatefw` (`resetReason` software); re-queue `updatefw` if a missed WiFi join was the cause. Any restart before the image proves itself (a queued or web restart, a watchdog) also reverts it -- that is the mechanism, not a bug. It protects the very OTA that delivers it, since the override is in the new image. It does NOT help if the chip fails to come back from the restart itself (the other 2026-11-30 suspect). |
| **Check-in on a timer, lit or dark** (2026-11-30, `c16291a`) | **FIRMWARE `c16291a` SIGNED, PUBLISHED (manifest sha256 `d5440a76...`), OTA'D AND RUNNING ON THE WALL (`/v1/control`: fwVersion `c16291a`, fetch ok via the server, 30s fetch + check-in rhythm resumed). THE QUIET-TIMER PATH ITSELF HAS NOT FIRED LIVE YET: it only runs when no fetch has checked in, so the first real exercise is the next time the panel goes dark -- check that `statusAgeMs` stays under ~4 min overnight.** The check-in used to ride ONLY behind a successful fetch, so the adsb.lol stall in the row below silenced the remote page while the wall was healthy, and a dark panel (which pauses fetching) silenced it every night. The post-fetch check-in stays; `checkInIfQuiet()` in `loop()` adds one when no attempt has been made for 60s lit / 240s dark (under the remote page's 5-min stale mark in `renderStatus`), backs off on failed check-ins to the fetch's 5-min cap, and is skipped while WiFi is down. At the shipped 30s fetch interval it never fires on a healthy wall. Gaps in `utils/CheckInCadence.h`, host suite `test_checkincadence` (17 host suites, both envs build, Unity suite compiles). **THE OTA REBOOT HUNG AGAIN -- second time after 2026-09-09.** `updatefw` queued 22:27:40Z, drained at the 22:27:45Z check-in, manifest 22:27:46Z, `firmware.bin` 200 at 22:27:47Z, then NOTHING for ~9 min until the person holding the wall replugged it at ~22:37Z; it booted `c16291a` (`resetReason` power-on) -- and the Arduino core, not the fetch, validated it at boot (see the rollback row above). So the image was written and selected, and the restart after it did not come back. A plain software restart two minutes earlier (22:25:41Z) DID come back, and the `60ff083`/`d0ce4b0` OTAs came back on their own -- intermittent, and specific to the post-OTA restart so far. Until understood, plan every OTA with someone able to replug the wall. |
| **Position fetch falls back to adsb.fi when adsb.lol stalls** (2026-11-30, `1441d3f`) | **SERVER DEPLOYED AND LIVE-VERIFIED (container `1441d3f`, `/up` 200); SERVER-ONLY, NOTHING FLASHED.** Symptom: "the wall is on WiFi and its .local page is up, but it isn't talking to the server". It WAS talking to it: from 14:08Z adsb.lol answered the same query in 0.4s or 16s depending on which of its ingresses took it, the position fetch had no timeout, so `/v1/flights` outlived the wall's 10s read budget (`kHttpBudgetMs`) and the proxy log showed 499s at ~9970ms; the server log said `position fetch failed: fetch failed` ~10x/hour, none in the 5 days before. The wall's own fallback is ALSO adsb.lol, so both paths failed together, the fetch backoff climbed to its 300s cap, and because `controlCheckIn()` runs ONLY after a successful fetch (end of `doFetchAndRender` in `main.cpp`) the remote page went stale -- which reads as "offline" but is not. Fix: `fetchAircraft` bounds each provider at `SOURCE_TIMEOUT_MS` = 4s (connect+TLS+body, AbortController so fake timers drive the tests) and on any adsb.lol failure asks `opendata.adsb.fi/api/v2/lat/../lon/../dist/..` -- the same readsb rows under `aircraft` instead of `ac`, rate-limited (a 429 on the third request of a burst), so fallback only. airplanes.live returns 403 to unregistered clients. A double failure now logs both sources with undici's cause code. LIVE: four `/v1/flights` with the wall's query returned 200 in 4.2-4.9s with 12 flights, each logged `adsb.lol: timed out after 4000ms; served by adsb.fi`; the wall (power-cycled by whoever has it ~20:44Z, `resetReason` power-on) resumed 30s fetches at ~4.1-4.7s from 21:05:41Z with a check-in after each, and `/v1/control` reports `activeSource` server, no fallback. OPEN: (1) while adsb.lol stays degraded every request spends 4s on it first -- add a short circuit-breaker if that persists; (2) FIRMWARE: check in on a timer, not only after a good fetch, so an upstream outage cannot silence the remote page; (3) the wall's fallback should not be the server's own upstream. Remote recipe that found this: `kamal proxy logs --grep flightwall.tinkerex.com` (499s at ~10s = the server too slow for the wall), then `docker logs` on the app container. 784 server tests. |
| **Arrived card: 30 min after a tracked flight lands** (2026-11-01, `ddd9a76`..`d333b0e`) | **SERVER DEPLOYED AND LIVE-VERIFIED ON A REAL LANDING (container `d333b0e`, `/up` 200). FIRMWARE `5da8fa0` SIGNED, PUBLISHED (manifest sha256 `84ca9460...`) AND `updatefw` QUEUED -- BUT THE WALL HAS NOT CHECKED IN FOR ~42H (`/v1/control` statusAgeMs 151914412 at 16:24Z, last on `60ff083`, clean software restart, fetch ok), so it installs on its next check-in. Panel rendering not seen on hardware.** A landed entry now stays pinned for `ARRIVED_HOLD_MS` (30 min from when the server learned it was down) as ONE view in a 1px green border, no bar: `Dur:2h48m 1099mi` / `Arr:11:35am -6m` -- time green, delay red when late, white early or on time; rows at x=2 (20 cols) because at x=1 the first glyph fused into the border. Mocked pixel-accurately and approved before building. New wire fields: `arrived`, `dur_text`, `trip_mi`, `arr_at` (destination local), `delay_min`, `delay_text`. Times are ACTUALS: one AeroDataBox by-number call on landing (`actuals` action, same daily ceiling, skipped past it) read for runway times by route + scheduled departure; falls back to the landing observation; with neither, no card, and no actual departure means no duration (never the timetable's). Destination UTC offset read off AeroDataBox's own local timestamps (`arrUtcOffsetMin`). LIVE: AA478 LGA-MIA went arrived at 17:11:41Z with 2h48m / 1099mi / 11:35am / -6m -- runway 16:35Z, the same minute as OpenSky's last fix, EST correct on the day DST ended. TWO landing-detection fixes: (1) on the ground within 15km of the ORIGIN is no observation (a late departure taxiing at scheduled departure used to LAND the entry); (2) MEASURED on AA478: OpenSky's last fix was 0ft/150kt a mile short of MIA, then only empty polls, so the flight landed on the clock 36 min after touchdown -- an empty poll after a fix within 8km of the destination under 200kt (no older than 2 poll intervals) now lands it as of that fix (`d333b0e`, deployed after AA478 had already landed, so not yet seen live). Check the next tracked landing for a card within ~5 min of touchdown. 778 server tests, 16 host suites, both envs build. |
| **ETA without the tilde; departed/arriving in words** (2026-10-26, `4157d62`..`60ff083`) | **SERVER DEPLOYED AND LIVE (container `60ff083`, `/up` 200): live `/v1/flights` ETAs read `1h25`/`32m`/`LANDING` with no tilde, and an airborne pinned DL424 carried `dep_text` "3 hr" / `arr_text` "1.5 hr". FIRMWARE `60ff083` SIGNED, PUBLISHED (manifest sha256 `b60371df...`) AND `updatefw` QUEUED; THE WALL INSTALLED IT WITHIN ~3 MIN (`/v1/control`: fwVersion `60ff083`, clean software restart, no otaError, fetch ok, 9 flights). Panel rendering of the white Times view not seen: nobody was at the wall, and the Mac was off its LAN.** `formatEta` drops the "~" on every card. `formatSpan` replaces `formatElapsed`: "20 min" under an hour, then hours to the nearest half ("1 hr", "3.5 hr"); `dep_text` uses it, and a new pinned-card `arr_text` says the time to arrival the same way ("LANDING" exactly when `eta_text` is). The panel's Times view reads `arr_text` (falling back to `eta_text`) and is white on both rows; only the Normal view's `ETA:` token and the bar stay green. The Mac running these sessions is often NOT on the wall's LAN even with a 192.168.1.x address, so verify through `/v1/control`. 743 server tests, 16 host suites, both envs build. |
| **Tracked-flight overhaul** (2026-10-26, `ba23fd4`..`d0ce4b0`) | **SERVER DEPLOYED AND LIVE. FIRMWARE `d0ce4b0` REACHED THE WALL BY OTA the same evening (`/v1/control`: fwVersion `d0ce4b0`, clean software restart, no otaError, fetch ok). Superseded on both sides by the row above for the Times view's wording and colour.** Nothing pinned was airborne at deploy, so the new wire fields have not been read off the live server yet; the next tracked departure is F93442 ATL-MIA, 08:25 ET 2026-10-27 (hexless, so it reaches the wall once the ADS-B sweep finds it). Check `/api/flights` on the wall for `flownMi`/`depText`/`overPlace`, then the panel. Three changes. (1) LATENCY: the tracked tick is 60s, not 300s; OpenSky spend is unchanged because each entry is polled at most once per `POLL_INTERVAL_MS` (300s, from the new `lastPollAtMs`), and `MAX_AIRBORNE_POLLS` now counts over that window. A `POST /v1/tracked` that creates an entry kicks a pass at once, passes are single-flight and coalesced, and a pass CHAINS resolve -> hex sweep -> first poll, so a flight added while airborne is servable within seconds (measured locally: first resolve attempt within 1.5s of the POST). The tick now RECONCILES its write against the store (`reconcile` in tick.ts) so a POST or DELETE landing mid-tick is no longer clobbered -- a latent race the fast tick would have made common. (2) MARKER: the white border and `TRACKED` label are gone; the progress bar is 1px, full width on the bottom row, with the grey track raised from 42 to 110 (2/63 -> 9/63 after the panel's CIE table). (3) VIEWS: a tracked card holds the wall for 15s (`kTrackedDwellMs`), rotating Normal (miles flown in the flight-number slot) / Times ("Departed 2h10 ago", "Arriving in ~3h05") / Place ("Flying over" / "Springfield, IL"), each 5s; a view with no data is left out and the others share the 15s. New wire fields on pinned cards: `flown_mi`, `dep_text`, `over`, `over_rgn`, `over_near`. The town comes from a bundled GeoNames cities5000 table (`src/places.data.ts`, 64,583 places, CC BY 4.0, `npm run gen:places`), injected as `Env.PLACES` from server.ts only so the Worker bundle never carries it. 741 server tests, 16 host suites, both envs build. |
| **Unified dashboards + airline ignore list** (2026-09-09, merged to `main` as `485c2c2`) | **SERVER DEPLOYED AND LIVE. FIRMWARE `485c2c2` DEVICE-VERIFIED ON A SECOND S3 -- BUT THE WALL WENT SILENT COLLECTING IT; read the row below before anything else.** Both pages now carry every control except WiFi: the remote page gained the Flights-mode list, both airline lists, the server URL (admin), HUB75 presets and a `clearui` action; the LAN page gained the enrichment cache and a "FlightWall server" card that drives watched flights and airline names cross-origin (the server answers CORS on `/v1/tracked*` and `/v1/airlines*` only). `filters.airlineDenyList` hides an operator on every source, is exempt for pinned flights, and travels to `/v1/flights` as `deny_airlines=` (the allow-list now travels too, as `allow_airlines=`) so the server's nearest-N cut respects it. Verified on a second ESP32-S3 N16R8 flashed over USB with the same image the wall downloaded: boots, PSRAM 8.35MB, joins WiFi, fetches, `set {"filters":{"airlineDenyList":["eja"]}}` over serial persists as `["EJA"]` and the very next `/v1/flights` request carried `deny_airlines=EJA,NJE` (proxy logs), `/api/flights` carries `operatorIcao`, `POST /api/updateui` pulled the published page and served it, and that page drove the production server cross-origin from a real device origin. Also: 713 server tests, 15 host suites, both envs build, the Unity suite compiles. Spec: `docs/superpowers/specs/2026-09-09-unified-dashboards-airline-ignore-design.md`. **Ship order matters:** firmware before the web UI (`updatefw`, then `updateui`), or the new page posts two keys the old firmware drops silently. |
| **THE WALL WENT SILENT AFTER COLLECTING `updatefw` (2026-09-09, 16:09Z)** | **UNRESOLVED AT HAND-OFF, and NOT the image's fault by the evidence above.** Proxy logs (`kamal proxy logs`, filter on `flightwall.tinkerex.com` + `ESP32HTTPClient` -- NOT on the user agent alone, which also matches the transit display on the same box) show the wall at `173.56.3.154` fetching and checking in every 30s on `c2f04f9`, then at 16:09:00Z a check-in that drained `updatefw`, 16:09:01Z the manifest, 16:09:02Z `GET /assets/firmware/firmware.bin` 200 (1224048 bytes; Cloudflare buffers, so the 41ms says nothing about how long the device took), and **nothing since** -- no fetch on either image, 35+ minutes at hand-off. With rollback a new image that crashed would have handed the old one back within minutes and it would have checked in, so the silence is the REBOOT not coming back, which on this board has meant power (see "The board drops off USB AND WiFi together"). The maintainer's Mac was on a DIFFERENT network (public IP 74.101.244.108 vs the wall's), so every LAN probe from it was meaningless. **Next: someone at the wall looks at the panel -- dark, frozen, or showing an IP/`FlightWall-Setup` -- then power-cycles it.** `updateui` is queued and harmless on either image; `updatefw` was NOT re-queued (at-most-once is spent, and a second download is the maintainer's call if the first one is what killed it). The control page's status card now says which firmware the server offers versus what the wall runs, so the outcome is readable from there the moment it checks in. |
| S3 migration (PSRAM, pin map, 6-bit depth) | **DEVICE-VERIFIED.** PSRAM 8.35MB live, flights render, web UI loads. |
| Enrichment, logo LRU sizing, TCS3472 read path, buttons, web UI | **DEVICE-VERIFIED.** |
| Route-correctness fixes: hexdb first-leg parsing, leg-keyed enrichment cache, FR24 partial-inline overlay (`8b5075a`..`ccf1d40`) | **COMPILE + HOST-TEST ONLY.** Materially changes the enrichment path the row above verified; none of it has run on the device. Least exercised: the FR24 inline-overlay path (Task 3) — GA/private and route-less FR24 flights now depend on a per-flight enrichment lookup that previously never ran for them at all. |
| Server position source + adsb.lol fallback (`792224c`..`f5c2b5c`) | **DEVICE-VERIFIED end to end, 2026-08-23.** Earlier verification covered adsb.lol direct fetches and the server-failure fallback; the server HAPPY PATH is now confirmed too, against a live deployment at `flightwall.tinkerex.com`: 12 flights/cycle, 11 of 12 with a route, **10 of 12 with an ETA, and the maintainer confirmed flights with ETAs rendering ON THE PANEL** — the one thing every prior handoff had to leave unverified. Cross-board legs (`CHS>BOS ~35m`, `LGA>IND ~1h20`) resolve, which the duplicate-row bug fixed this session used to blank deterministically. The new web UI is flashed and serving. |
| 6-bit colour-depth fix (`4218dc0`) | **Device-verified but on ONE ping sample per condition** — see §3. The fault swings ~32× between identical back-to-back runs, so treat the 75%→0% result as strong-but-not-proven. |
| Clock / timezone / new defaults (`eea030d`) | **COMPILE + HOST-TEST ONLY.** The board dropped off USB before it could be flashed. The ONLY unverified commit from this session. |
| Audit remediation, Tiers 1-6 (branch `claude/audit-priority-list-d3dbf5`, 30 commits) | **DEVICE-VERIFIED, 2026-08-23.** Flashed (firmware + `uploadfs`) and the server deployed. Confirmed on hardware: ETAs render on the panel; `/api/settings` no longer returns any secret in plaintext (`wifiPasswordSet` booleans only); `adc1Min/Max` now advertises `1-3`, not the `1-10` that included seven HUB75 data lines; `seedDefaults()` reads its config constants (`tile cache capacity=15 (maxFlights=12)`); the setup AP no longer absorbs (no reboot loop with no credentials stored). Held pending the `-DCORE_DEBUG_LEVEL=4` measurement run: F-FW09-A (TLS keep-alive branch choice) and F-FW12-A's 13-site FR24 migration. |
| Idle-when-dark + server quiet hours (`14e0647`..`01ae579`), merged as `eec3cb2` | **DEVICE-VERIFIED, 2026-08-24.** Flashed APP-ONLY (`-t upload`, deliberately NOT `uploadfs`) -- settings survived, device rejoined on its own. Gate confirmed on hardware: brightness 0 -> `/api/status` note `panel dark - fetch paused`, held across a full 60s interval with the 12 held flights RETAINED (70s < the 360s stale window), then `fetch ok` within one cycle of restoring brightness. Server deployed (`eec3cb2f09ea`, healthy) with `REFRESH_QUIET_HOURS=0-6` live; its boot log `schedule: 3144 rows from 4/4 boards` IS the cold-start refresh added this session. NOT exercised: the stale-discard path (needs >6min dark) and the quiet window itself (needs 00:00-06:00 ET). **THE "INERT AS CONFIGURED" NOTE BELOW IS NO LONGER TRUE -- corrected 2026-08-25.** The live device reports `schedule.enabled=true`, `nightBrightness=0`, `light.enabled=true`, `dimInstead=false`. Both paths to brightness 0 are now ARMED, so the dark gate can and will halt fetching. It read `lightLevel` 85 at 19:13Z and 70 at 19:28Z against `darkThreshold=50` -- drifting toward the trip point, with `hysteresis=150` meaning recovery needs >200, which a sensor reading 70 in daylight will not reach. The maintainer was shown this on 2026-08-25 and chose to leave it armed; that is a decision, not an oversight. If the wall goes BLANK and stops updating, this is the first thing to check. (Original note, now false: "the device half is INERT as configured -- schedule.enabled=false, nightBrightness=5, light.enabled=false mean nothing reaches brightness 0".) |
| Calendar sync for tracked flights (`5cb0596`..`bdb7362`) | **DEPLOYED 2026-08-25, AND INERT BY DESIGN.** Live on `flightwall.tinkerex.com` (container `bdb73626`, healthy; boot log `schedule: 2640 rows from 4/4 boards`). `TRACKED_ICS_URL` is deliberately UNSET, so the sync never runs and the tracked tick behaves exactly as before -- deploy.yml lists the var commented-out because Kamal fails a deploy on a secret it cannot resolve. Verified live: `/up` 200, the page serves the new calendar/by-hand provenance markers, no calendar lines in the boot log. NOT exercised anywhere but tests: the hourly gate, and every parser regex against a REAL Flighty feed -- the carrier pattern (2-char IATA, case-sensitive) is written against the expected format, not an observed one, and is the thing to check first when a flight fails to appear. 583 host tests pass. |
| Board reliability scare, 2026-08-25 | **NOT A FAULT -- it was physical handling, and the measurements are worth keeping.** Symptom: the wall stopped updating. Traced to the maintainer moving the ESP32 onto the panel's 5V rail and unplugging USB: 32 flawless 60s fetches until 18:44:26Z when handling began, the "reboot" at 18:58:21Z was the power swap itself (uptime arithmetic, not a brownout), 12m silence while work continued, then a locked 60s cadence from 19:11:31Z onward. **Ping, both 100 packets in the same window: device 0.0% loss 5.414/60.134/379.183/62.488ms, router 0.0% loss 1.946/3.070/13.452/1.350ms.** So NOT the §1 radio degradation (that signature is 11-35% loss, ~528ms avg) -- but 60ms avg against the 7.2ms measured after a good reseat is 8x, on the axis that has degraded twice before. **Remote diagnosis recipe, which did not exist before and beats guessing:** `kamal proxy logs` filtered on `req_user_agent=ESP32HTTPClient` gives the true fetch cadence and every gap; `kamal app exec --reuse 'cat /app/data/control.json'` gives `uptimeS`, which is what distinguishes a REBOOT from a device that is up but silent; and the device's own `http://<ip>/api/status` gives `lightLevel`/`lightDark`, which is what distinguishes the dark gate from a link failure. A dark-gated panel is BLANK; a link failure shows the no-flights dots. That distinction is what refuted the first hypothesis here. |
| **OTA was broken, and is now fixed and PROVEN** (`1031a53`, `8fee649`) | **DEVICE-VERIFIED, 2026-08-25 -- an over-the-air update completed where three in a row had failed.** Symptom: `updatefw` did nothing, three times, leaving the wall on its old image. Ruled out by elimination BEFORE touching anything: signing key (unchanged since `a607c6e`, predating the running image), OTA slot size (2x3MB vs a 1.2MB image), and the server (200 with the exact byte count, every attempt). A USB serial line finally gave the whole diagnosis in one string: **`download failed (-11)` = `HTTPC_ERROR_READ_TIMEOUT`**, against the 30s `setTimeout` already in force -- so the connection STALLED for over half a minute mid-stream. **Cause: the panel's I2S DMA starving the radio under SUSTAINED load.** The trap is that a 1-per-second ping read 4% loss in the same window and looked survivable; a ping barely loads the radio, a 1.2MB stream saturates it. **Fix: `g_display.stopOutput()` for the duration of the download**, reusing exactly what AP setup mode already does ("wifi will struggle until it is dark again"). It halts DMA, not brightness, so it does NOT reach `decideIdle()` -- suppressing fetches during an OTA would stop the check-ins that deliver it. Server log, one line per attempt: `20:29:24` fail, `20:34:24` fail, `20:40:24` fail, **`20:49:38` SUCCESS** on the first build carrying the fix. `8fee649` also puts the OTA error in `/api/status` and the check-in, so the next failure is readable from the control page instead of requiring a cable and an afternoon. |
| Ribbon degradation, THIRD occurrence (2026-08-25) | **DIAGNOSED AND RESEATED.** The wall stopped updating after the maintainer moved the ESP32 onto the panel's 5V rail. Measured, paired with a router control in every window (router 0.0% / ~3ms throughout, so never the LAN): healthy earlier that afternoon **0.0% / 38ms**; degraded **13.6% / 806ms**, then **39.0% / 1231ms**, then **45.0% / 754ms** -- the worst this fault has ever measured here. **USB was NOT the variable** (45% with it in, 39% with it out), which is what refuted the power hypothesis and pointed back at mechanical retention. After reseating: **4.0% / 458ms**, RSSI -61 -> -45. Note 4% is BETTER but NOT the 0.0% / 7.2ms a good reseat produced in 2026-08-24 -- and 4% was still enough to make a 1.2MB OTA impossible until the row above was fixed. **Three degradations, all shortly after physical handling.** Treat the connector's retention as the suspect, not the seating technique. |
| **NOT the ribbon -- POWER.** The 2026-08-25 room-move outage | **NOT RESOLVED. The "power" conclusion recorded here was WRONG, and the method that produced it was the real mistake.** It rested on ONE before/after pair (USB out 84.7% loss, USB in 0.0%) -- and later the same evening, with USB never unplugged, the link measured **86.7% loss**, then **30.0%** after a soft reboot, router 0.0% throughout. Every reading at that location: 0.0 / 30 / 39 / 85 / 87 percent. **This fault swings ~32x between identical runs (see section 1), so a single before/after pair establishes NOTHING**, and two causal claims were built on exactly that -- first the ribbon, then the power -- and both were contradicted within hours. What IS established: the board's radio is severely and intermittently degraded, at BOTH locations, across power arrangements, after reseating, and after a reboot, while a router control answers 0.0% every time. A soft reboot improved it (86.7 -> 30) without fixing it, which fits neither a purely physical fault nor a purely software one. **Next step is a CONTROLLED experiment, not another guess:** multiple multi-minute runs per condition with the panel's DMA stopped versus running (g_display.stopOutput() now exists and is exercised by the OTA path), which is the one mechanism section 1 measured as real and which nobody has ever tested properly. Measured at that location minutes apart: **USB out 84.7% loss / 1081ms avg; USB in 0.0% loss / 123ms avg.** Everything else was a wrong turn, and the wrong turns are the useful part: (1) RSSI read -48 to -56 throughout and is WORTHLESS here -- it measures signal strength, not supply sag; (2) the ribbon was reseated and did NOT fix it (86.7% -> 65%), which should have been taken as evidence against the ribbon sooner; (3) a router control ping was run from a 5GHz Mac while the ESP32 is 2.4GHz-only, so it excluded nothing, and a 40MHz-wide neighbour AP on channel 5 looked like a plausible culprit it was not; (4) loss was bursty and irregular, which was read as external interference and is equally consistent with a supply browning out under TX bursts. **THE OLD LOCATION'S FAULT WAS GENUINELY DIFFERENT:** there USB made no measurable difference (45% vs 39%) and reseating the ribbon took 45% -> 4%. Two faults, one symptom -- a starved radio -- and carrying the ribbon diagnosis across a move that changed the power arrangement is what cost the evening. **Diagnostic order for next time: plug in USB FIRST.** If it recovers, it is power; if it does not, then look at the ribbon. It is a ten-second test that separates the two. Durable fix here is a clean dedicated 5V feed for the ESP32 (its own 2A+ supply, or short/thick leads plus 470-1000uF of bulk capacitance at VIN), not the panel rail alone. |
| **The board drops off USB AND WiFi together -- suspect POWER, not RF** (2026-08-25, 23:28Z) | **The most diagnostic event of a long evening, and it arrived last.** During a controlled panel-DMA experiment the board went to 100% packet loss on every run regardless of condition, then stopped enumerating over USB entirely: no `/dev/cu.usbmodem*`, no LAN reply, no server contact, while a router control answered 0.0% throughout. **Nothing about RF can take a device off a USB bus.** That rules out interference, antenna placement, channel width and ribbon seating in one observation -- all the things the evening was spent on. Section 0 records the same symptom once before ("the board dropped off USB before it could be flashed"), so this is not a one-off. A supply browning out under load explains everything that defeated diagnosis: swings between 0% and 100% loss, fixes that appear to work then stop (a ribbon reseat, then USB power -- BOTH were later contradicted), RSSI reading -46 to -56 throughout because the radio reports healthy right up until it is unpowered, and reboots that help briefly. **Diagnostic order for the next occurrence: (1) is the panel lit, dark or frozen -- that separates a dead board from a crashed ESP32 with the panel still powered; (2) does USB re-enumerate on replug -- yes means a crash, no means no power reaching it; (3) measure 5V AT THE ESP32 VIN UNDER LOAD, which is the one joint nobody checked all evening.** Do NOT start with ping tests: they measure the victim, not the cause. |
| **MatrixPortal S3: plugging it into the panel costs ~20dB of RSSI** (2026-08-25) | **MEASURED on the board itself, same firmware, minutes apart: RSSI -55/-56 with `fetch ok` and flights held while the panel was UNPLUGGED; -74 to -80 with `fetch failed`, 0 flights and intermittent HTTP the moment the panel was connected.** The cause is mechanical rather than electrical noise: this board mounts DIRECTLY onto the HUB75 socket, so its PCB antenna ends up flat against the panel's copper ground plane, which detunes and attenuates it. The DevKit is not exposed to this in the same way because it hangs off flying leads with air around it. **Consequences: (1) the onboard-antenna variant (ADA5778) is arguably WORSE than the DevKit for this build, not better; (2) the u.FL variant (ADA6475) is the one worth buying, because the antenna can be moved off the panel entirely; (3) a free mitigation exists and should be tried first -- the board also carries a 2x8 IDC plug for a standard HUB75 RIBBON, so it can be mounted away from the panel instead of onto it.** Note this also means the board is a clean testbed for the coupling question the DevKit could never settle: plugged-in versus ribbon-mounted is a controlled A/B on one piece of hardware. |
| No-JS `/setup` form (`b7ba300`) | **DEVICE-VERIFIED, 2026-08-24.** First-time provisioning had no `<form>` at all: `/` is ~11KB gzipped and posts via `fetch()`, but the browser that opens on joining an open network is a restricted captive-portal WebView -- so with scripting limited there was no way to submit credentials, which is the "could not set WiFi from the AP" failure. `/setup` is 1227 bytes as served, no `<script>`, no `<img>`, one plain form; the AP captive redirect now points there instead of `/`. Confirmed on hardware: renders the stored SSID, an empty-SSID POST re-renders with a banner WITHOUT restarting or altering settings, and a POST of the current SSID with a blank password saves, reboots and rejoins -- which is also what proves blank-password-means-unchanged preserves the credential. NOT exercised: the actual captive-portal sheet on a phone (would require clearing credentials, and the password is not recoverable from `/api/settings` by design). |
| Tracked flights, server side (`claude/tracked-flights` + `claude/tracked-wiring`) | **LIVE-VERIFIED end to end, 2026-08-24, against the real APIs.** `POST /v1/tracked {number,date}` -> the tick resolves it through AeroDataBox within one 120s cycle: observed `pending` -> `resolved` with `icao24=406947`, `reg=G-STBG`, `LHR->JFK`. 417 server tests. TWO measured findings the design had wrong: OpenSky **Basic auth does not authenticate** -- it returns 200 with real data from the anonymous 400/day tier (`x-rate-limit-remaining` 395 vs 3999 on Bearer), now OAuth2 client credentials with a cached token; and a single-`icao24` query costs **4 credits, not 1**, so the budget is ~1000 queries/day and the tick is 120s, not the planned 60s. NOT yet verified: the panel marker on real hardware (built, not flashed), and no tracked flight has yet been followed through an actual airborne window. |
| `WiFi.setSleep(false)` (`d010d8d`) | **A DISPROVEN NO-OP.** Modem sleep was already off (verified in core source). Harmless but the message frames it as a fix; revert or amend when convenient. |

Both envs (`esp32dev`, `esp32s3`) build clean. Host tests all pass:
`cd firmware && ./run_host_tests.sh`

`main` is CURRENT as of 2026-08-25, not stale: the audit remediation AND the
idle-when-dark work are merged into it as `eec3cb2` (48 commits from
`claude/audit-priority-list-d3dbf5`, which branched at `d58ed83`), the calendar
sync as `bdb7362`, and the OTA fix as `8fee649`. That is exactly what is flashed to the device and deployed to
the server. **`origin/main` NOW MATCHES `main`** -- pushed 2026-08-25 at `bdb7362`,
which earlier handoffs said was not the case, so the two are no longer diverged.
`upstream/main` (`AxisNimble`) is untouched and must stay that way. Earlier work
lives on `flightwall-mini-parity`.

The plan those 30 commits execute is `docs/superpowers/audits/2026-08-23-priority-list.md`,
derived from `docs/superpowers/audits/2026-08-23-simplification-audit.md` (which lives on
`claude/codebase-simplification-audit-2f73a3` and should be merged alongside, so the
findings and their remediation land together). Open decisions are tracked in
`docs/superpowers/audits/2026-08-23-decision-memo.md` — Q7 (the KV migration) is the
only one still unanswered, at its documented default: defer.

---

## 1. THE BIG FINDING — 8-bit HUB75 DMA was starving the WiFi radio

> **SUPERSEDED IN PART (2026-08-23 and 2026-08-24). Read this before acting on the
> section below.** The DIRECTION is right -- the panel's I2S DMA does degrade the
> radio -- but the stated MECHANISM and the stated next lever are both wrong. Measured
> since with 100- and 120-packet runs, not the single ~10s sample this section warns
> about:
>   - **Colour depth does NOT matter.** 4-bit was no better than 6-bit. This is what
>     refutes "saturated the memory bus": depth is exactly what changes bus load, and
>     changing it changed nothing.
>   - **I2S clock rate DOES.** 16 MHz measured 7.5 / 35.8 / 40% loss across runs.
>   - **RIBBON SEATING DOMINATES EVERYTHING ELSE.** Reseating took 11-35% -> 0-1.7%
>     the first time, and **21.0% -> 0.0% (528ms -> 7.2ms avg RTT)** on 2026-08-24,
>     with RSSI at -46 throughout -- so not a range problem, and the router answered
>     at 0% / 2.9ms in the same runs. It has now degraded TWICE, both times shortly
>     after the device was physically handled, which points at MECHANICAL RETENTION
>     rather than a one-off seating error.
>
> Practical rule: when fetches start failing, **ping the device for 100 packets and
> reseat the ribbon BEFORE touching firmware.** At ~21% per-packet loss a TLS
> handshake needs ~10 packets to survive and each retransmit costs seconds against
> `FlightWallServerFetcher`'s 4s budget, so it essentially cannot complete -- which
> presents as "the server is broken" when the server is fine. Keep 6-bit; it costs
> little. The 4-bit suggestion below has been tried and did not help.

Nearly every fault chased across this session was ONE root cause: at 8-bit colour
depth the panel's continuous I2S DMA saturated the memory bus and starved WiFi of
timely interrupt service. Dropping to 6-bit (`-D PIXEL_COLOR_DEPTH_BITS=6` on the
`esp32s3` env, which had silently omitted it) took **packet loss 75%→0% and min RTT
829ms→12ms**, measured against a router that answered in 3ms throughout.

This explains, in one stroke: the `-1` TCP connect timeouts, `-80` mid-handshake
resets (`MBEDTLS_ERR_NET_CONN_RESET`), `-29312` EOF, `DNS Failed`, both loopTask
watchdog panics, the truncated/`IncompleteRead` web page, and multi-second settings
POSTs. It was NEVER: memory (139–192KB contiguous throughout), RF strength (RSSI −58),
rate limiting (30-min token cache), or modem sleep (verified off).

**CAVEAT (be honest with the user about this):** the 6-bit result rests on a single
~10-second ping sample per condition, and this fault demonstrably swings 32× between
identical runs (an "external PSU" test read 84% loss then 0% minutes apart, same
hardware — the first was measured mid-reboot). The relationship is probably real but
was never established with a proper multi-minute-per-condition run. If flights still
drop routes, the next lever is **4-bit depth** (halves panel data again; costs
brightness banding — 16 levels/channel vs 64). One flash would test it.

Cost of 6-bit: 64 brightness levels/channel instead of 256, same trade `esp32dev`
already makes. Watch the panel for banding on gradients.

---

## 2. TRAPS — hard-won, verified. Do not re-learn these.

**Toolchain / Serial**
- `platform = espressif32` resolves to **arduino-esp32 2.0.17 / IDF 4.4.7**. pioarduino is
  the only route to 3.x; the S3 env builds fine on 2.x.
- **The S3 has TWO USB ports and Serial splits across them.** `ARDUINO_USB_CDC_ON_BOOT`
  defaults to 0 → `Serial` binds UART0 → every `Serial.print` goes out the UART port.
  But `CONFIG_ESP_CONSOLE_SECONDARY_USB_SERIAL_JTAG=y` mirrors IDF `log_e()`/panics to the
  NATIVE port. So monitoring the native port shows `[E]` lines and panic dumps while
  SILENTLY dropping `[boot]`/`[heapdiag]`/fetch logs — reads exactly like "firmware stopped
  logging." Fixed: `-DARDUINO_USB_CDC_ON_BOOT=1` (in `platformio.ini`), Serial now on native.

**Heap / PSRAM**
- `heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL)` is the number that matters, NOT
  `getFreeHeap()`. **`ESP.getFreeHeap()` is `MALLOC_CAP_INTERNAL` only — it does NOT include
  PSRAM** (the old comment at `main.cpp` `logHeap` claiming otherwise is WRONG; that's true of
  `MALLOC_CAP_8BIT`, not `getFreeHeap`). This error cost a wrong hypothesis this session.
- PSRAM spill threshold is **4096** (`CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL`), a preference.
- ~2KB logo tiles sit BELOW 4096 → they land in **internal** RAM even on the S3; 8MB PSRAM
  does not rescue them. Logo cache is capped per target (`kMaxLogoTiles`: 16 on S3, 8 on ESP32).
- `board_build.arduino.memory_type = qio_opi` is **load-bearing** on the N16R8. Wrong value →
  0 bytes PSRAM, silently. The `[boot] PSRAM: size=… found=…` line is the go/no-go.

**Watchdog / tasks — coredumps are your friend**
- Loop WDT is at **120s** (`enableLoopWDT`, only if `esp_task_wdt_init` returned OK). `PANIC=y`,
  so a loop() that blocks >120s REBOOTS.
- **The panic BACKTRACE is a red herring** — it shows core 0's watchdog ISR interrupting the
  WiFi task (`pm_rx_beacon_process`), NEVER loopTask. Ignore it.
- **The COREDUMP has every task's real stack.** Enabled to flash (`CONFIG_ESP_COREDUMP_ENABLE_TO_FLASH=y`),
  64KB partition at `0xFF0000`. To read it:
  ```
  # close the serial monitor first
  ~/.platformio/penv/bin/python ~/.platformio/packages/tool-esptoolpy/esptool.py \
    --chip esp32s3 --port <port> --baud 460800 read_flash 0xFF0000 0x10000 /tmp/cd.bin
  .venv/bin/esp-coredump --chip esp32s3 info_corefile --core /tmp/cd.bin --core-format raw \
    --gdb ~/.platformio/packages/toolchain-xtensa-esp32s3/bin/xtensa-esp32s3-elf-gdb \
    --save-core /tmp/core.elf firmware/.pio/build/esp32s3/firmware.elf
  # then: xtensa-esp32s3-elf-gdb -batch -ex "thread apply all bt" firmware.elf /tmp/core.elf
  ```
  (`esp-coredump`'s own `--port` path wants a full ESP-IDF install; the raw `read_flash` +
  `--core` route sidesteps that. Header first bytes `e4 50 …` = a real dump; `ff ff ff ff` = none.)
- **Two coredumps this session both showed loopTask blocked on a NETWORK call** inside
  `doFetchAndRender`: one in `mbedtls_ssl_handshake` (`ssl_client.cpp:277`), one in a TCP
  connect to hexdb (`lwip_select`). That's why the enrichment budget (§below) exists.

**Networking**
- OpenSky spans TWO hosts (`auth.opensky-network.org` for the token, `opensky-network.org` for
  states). `HTTPClient::connect()` reuses a socket WITHOUT comparing hosts, so a shared
  `WiFiClientSecure` sends the states GET down the auth connection. `OpenSkyFetcher::secureClient()`
  calls `stop()` before each handoff. (Fixed in `5591fdc` after being reintroduced by `a43606e`.)
- OpenSky's own client needs `setHandshakeTimeout(15)` — otherwise it inherits the 120000ms
  default == the watchdog, and a stalled handshake is a guaranteed reboot.
- `useHTTP10(true)` disables keep-alive; OpenSky needs it (chunked body), HttpJson must NOT use it.
- `404` from adsbdb/hexdb is "not in this DB," not a failure.
- The CA bundle is compiled in but **unreachable from Arduino on 2.0.17**. `setInsecure()` is
  used everywhere (still an open security item — §4).
- **NTP gates TLS.** `configTzTime` gates on sync; unsynced → cert "not yet valid."
- **`uploadfs` ERASES LittleFS** including `/settings.json`. Back settings up first (see §6).

**Hardware**
- Brownout is already at the most permissive level. **USB power has been more reliable than the
  bench PSU this session** — but also the USB connection has DROPPED MID-FLASH three times under
  sustained write load. Suspect a marginal cable; a torn app-partition write is recoverable
  (ROM bootloader is intact) by reflashing completely.

---

## 3. Open items

**Route data is a schedule lookup, not live tracking (NEW — this is a real user-facing bug).**
adsbdb and hexdb both map a callsign STRING to a statically-scheduled route; neither knows where
the aircraft is. For `AAL1533` this session: adsbdb said LAS→CLT, hexdb said PHL→MIA (2018 data),
and the aircraft was actually flying **CLT→BOS** over New York. All three disagreed. hexdb is only
consulted for what adsbdb MISSED, so it can't correct a confident-but-wrong answer.
- **OpenSky `/flights/aircraft?icao24=…` gives the correct ORIGIN from observed ADS-B** (free,
  same creds already in use) — but `estArrivalAirport` is `None` mid-flight (only known after
  landing). So the honest display is `CLT→?`, not a fake full route.
- Best free idea discussed: use OpenSky's live origin as a **sanity check** on adsbdb's route —
  if origins disagree, adsbdb is stale, suppress it. Not yet built.
- AeroAPI is the only source that knows destination mid-flight, and it's billable.

**Enrichment now has a per-cycle time budget (`36aca5b`).** `kEnrichBudgetMs = 45000`. Past it,
`getEnriched(..., allowNetwork=false)` serves cache-only and opens no connections, so a bad link
degrades (fewer routes) instead of rebooting. This is the fix for the watchdog panics; it does NOT
fix the link. If panics recur on a bad link, lower the budget.

**Light sensor (TCS3472) reads wrong — placement, not code.** Reads ~24 in a lit room (was 1720
lit / 13–90 dark earlier when correctly placed). No threshold works across an 11-count gap. The
sensor is face-down / shadowed / seeing the panel. `id=0x00` means nothing on the I2C bus at all —
reseat 41/42/3V3/GND. Chip-ID check correctly fail-safes to "lit" so the panel stays on. Also tie
the breakout's `LED` pad to GND (onboard illumination LED poisons the reading).

**RAISED STAKES since 2026-08-24:** this is no longer only a brightness bug. The
idle-when-dark gate suppresses ALL fetching at effective brightness 0, and the
ambient sensor is a default-on path to 0 (`lightSensorEnabled=true` with
`lightSensorDimInstead=false` -> blank, not dim). So a mis-sited sensor reading ~24
against the 500-count threshold would now blank the panel AND stop it fetching in a
lit room. It is currently disabled on the wall device (`light.enabled=false`), so
this is latent -- but DO NOT enable the sensor until it is reseated and reading
sanely. `/api/status` keeps serving through suppression and reports
`lightLevel`/`lightDark` plus the note `panel dark - fetch paused`, so the cause is
visible rather than looking like a hang.

**`showGeneralAviation:false`** hides GA/private tails (N-numbers). The plane visibly overhead near
JFK is often a GA aircraft the two-pass filter drops. Flip it on if the user wants those.

**Security — two of three DONE (2026-08-23), one still open.**
- ~~`GET /api/settings` returns credentials in plaintext~~ **FIXED.** `toJsonPublic()` serves a
  redacted projection (`wifiPasswordSet` booleans); `toJson()` stays full for persistence, since it
  is also the on-flash format. `fromJson` now treats an EMPTY secret as "unchanged, never clear",
  so a cached old page cannot blank the PSK. Verified on the device: no plaintext secret fields.
- ~~Open setup AP never retries STA~~ **FIXED.** `g_apMode` was set and never cleared, gating the
  whole self-heal block — a power cut that beat the router up stranded the device broadcasting an
  open AP permanently. Now reboots to retry after 10 min *when credentials exist*; with none stored
  it stays up (genuine first-time provisioning). Retry window resets on a settings WRITE, not on
  station count — a phone auto-rejoining the remembered open AP would otherwise re-create it.
- **STILL OPEN:** `setInsecure()` on billable-key paths (`APIConfiguration.h:39`
  `AEROAPI_INSECURE_TLS = true`). Also NOT addressed, deliberately: a LAN peer can still restart
  the device and rewrite its settings, including pointing `serverUrl` at a host they control. The
  config UI has no auth, and a token the page itself hands out would be theatre. README says so.

**Stale comments to clean up:** `getFreeHeap`/PSRAM comment (§2).
~~`BaseDisplay::framebuffer()` / `Hub75Display::framebuffer()` dead code~~ **DELETED 2026-08-23**,
along with the `firmware/README.md` line that still advertised the removed `/api/framebuffer`
endpoint to downstream builders.

**`[heapdiag]` instrumentation** still in `main.cpp`/`Hub75Display::initialize`. Strip when done —
deliberately NOT stripped on 2026-08-23, because the pending `-DCORE_DEBUG_LEVEL=4` run is supposed
to produce a heap baseline and the web UI only just started rendering these numbers. Removing the
instrumentation immediately before the measurement it exists for is the wrong order.

**Serial console: NOT broken — the earlier entry here was wrong.** A previous
version of this file claimed the console was dark. It is not, and the claim was
retracted the same day after testing properly. What actually happened: reads used
pyserial's constructor form (`serial.Serial(port, 115200, timeout=1)`), which leaves
DTR at the hardware default, and the windows were shorter than the device's output
interval.

**How to read it reliably** — set DTR/RTS explicitly BEFORE `open()`:

```python
s = serial.Serial(); s.port='/dev/cu.usbmodem1101'; s.baudrate=115200
s.dtr = True; s.rts = False          # dtr=False RESETS the board
s.open()
```

Verified 2026-08-24: writing `help\n` returns the full 15-command list, and a
passive 80s listen captured `[heapdiag] cycle-start`, `[fetch] server: 12 flights`,
`Enriched flights: 12`.

Two traps that made this look dead:
- **The device is nearly silent by design.** In steady state it emits ~3 lines per
  fetch cycle (60s at the shipped interval). Any window under ~70s can legitimately
  return nothing. Send `help` to prove liveness instead of waiting.
- **`dtr=False` resets the board.** If your capture begins with `[boot] PSRAM:`, you
  rebooted the device rather than attaching to it, and you are reading a boot burst,
  not steady state. This also makes a DTR A/B look decisive when it is not.

### ⚠️ The biggest open item is in §5, not here

**131 trademarked logo tiles are committed and public.** Commit `22cb724`
(2026-07-20) added exactly the 131 files §5's policy says must never be
committed, and it is an ancestor of `origin/main` on the public fork -- so they
have been published since July. Undoing it means rewriting already-pushed
history across at least three remote branches, or making the fork private, or
deciding the exposure is acceptable. All three are the maintainer's call and
none should be done by an agent unprompted. Full detail and the corroborating
counts are in §5.

### Tracked flights — open items (2026-08-24)

**`/v1/tracked` IS PUBLICLY WRITABLE.** Deliberate, not an oversight -- the
maintainer chose to ship it unauthenticated for now, and this records that as a
decision. `flightwall.tinkerex.com` is public, so anyone who finds the URL can add
entries (spending metered AeroDataBox and OpenSky quota) and read which flights,
and so which people, are being followed. FOUR guards bound the damage and are
load-bearing rather than defensive polish -- do not relax any of them without
adding auth first:

- at most 20 stored entries
- dates restricted to today-1 .. today+14
- at most 50 AeroDataBox resolutions/day for this feature
- automatic expiry (2h after landing, 24h after an unresolved miss)

Adding a shared-secret header is a one-line middleware over `routes.ts`; the
guards stay useful either way and the seam was left clean on purpose.

**As of 2026-08-24 that surface includes a PAGE, at `GET /`** (`src/tracked/page.ts`,
served by `server.ts`). It is a browser UI for the same three routes -- add, list,
remove -- and it is unauthenticated for the same reason they are. It grants no
capability a `curl` did not already have, but it does mean the root of a public
server now advertises the feature to anyone who loads it, where previously they
had to know the endpoint existed. If auth is ever added, the page needs it in the
same change, not after: an authenticated API behind an open page is the worst of
both, since the page would simply fail in the browser with no way to sign in.

**Two paths are still verified only by unit tests.** Everything up to and
including a live OpenSky fix was confirmed in production against a real
transatlantic flight (DL182, JFK->FCO). NOT confirmed on hardware:

- **Dead-reckoning across an ADS-B coverage gap.** Community ADS-B has large
  oceanic holes, so a transatlantic flight should switch to an estimated
  position mid-crossing. The test flight was deleted while still over land.
  Track a transatlantic departure and leave it running to exercise this.
  **Check it on the server, not on the panel** -- the watched-flights page at
  `GET /` names the state per entry ("estimated position ... last fix N min
  ago"), and `/v1/flights` still carries `pos_src`. The panel no longer shows
  the difference; see the marker entry below.
- **The heading fallback.** Heading shows only on a card with NO ETA; every
  flight overhead during testing resolved a route, so it never triggered. GA and
  N-number traffic typically lack ETAs and should surface it.

**The OpenSky secret is the only plaintext credential in `.kamal/secrets`.** The
other four resolve through 1Password (`$(op ...)`); `OPENSKY_CLIENT_ID` and
`OPENSKY_CLIENT_SECRET` are literals. The file is gitignored and untracked, so
this is not an exposure, but it breaks the convention -- move them into op when
convenient. Note the original `credentials (1).json` may still be in
`~/Downloads`.

**An entry's `date` changed meaning on 2026-08-24: it is now the calendar date
at the DEPARTURE AIRPORT, not in UTC.** Entries written under the old convention
carry a UTC date and nothing rewrites them, so a pre-change entry that has not
yet resolved can match the wrong leg -- for an evening departure west of
Greenwich the two dates are a day apart, and the local reading of a UTC-dated
entry is the NEXT day's flight. Harmless in practice this time: the store was
empty when it deployed, and the only entry since was added under the new rule.
It is recorded because the same hazard returns for anyone restoring an old
tracked.json from a backup -- delete and re-add is the fix, as it is for every
other missing-field case below.

Two smaller shape changes landed with it, both additive: a card's `cs` is now
the ICAO callsign (`DAL1732`) rather than the IATA number typed into the form,
which is what lets the device find an airline logo tile at all; and
`aircraftType` (hexdb.io's ICAO type code, e.g. `B752`) is preferred over
`aircraftModel` for the card's aircraft line, falling back to the model name
when hexdb has nothing.

**No schema migration for stored entries.** A `TrackedEntry` written before a
field existed simply lacks it, and nothing backfills. This bit once already:
entries resolved before `aircraftModel` was added served a card with no aircraft
type until they were deleted and re-added, because that field is only ever set at
resolve time. Harmless while the store holds at most 20 short-lived entries --
delete and re-add is the fix -- but do not assume an old entry has new fields.

**Latent, not currently broken:** `normaliseNumber` in
`src/tracked/routes.ts` uses `^[A-Z0-9]{2,3}\d{1,4}$`, whose `{2,3}` is greedy --
on "BA181" it consumes "BA1" and leaves "81". That is harmless there because the
function never uses the captured split, only whether a letter is present. The
SAME shape in the card builder DID break airline lookup and was fixed by taking
the trailing digit run first. If anyone refactors `normaliseNumber` to use its
groups, this is waiting.

**The tracked marker no longer distinguishes an estimated position, by explicit
maintainer decision (2026-08-24).** It was a 3px amber bar down the left edge,
filled for a live fix and hollow for a dead-reckoned one; it is now a 1px white
border round the whole panel with `TRACKED` in the top-right, drawn the same way
either way. The maintainer was shown the trade-off -- that this is the one thing
the tracked design named as a risk ("dead-reckoned position mistaken for a fix",
see the 2026-08-24 spec) -- and chose it. NOTHING upstream changed: `pos_src` is
still computed, still on the wire, still rendered in words on the server's
watched-flights page. If it should come back on the panel, the cheap version is
a second word (`EST`) rather than a border style, because a 1px border has no
legible hollow variant.

Two things that entry fixes in passing: the marker now lives in
`displayFlightCard`, after the layout call, so it covers `displayTextOnlyCard`
too (the old bar sat in `drawLogoOrBadge`, which that layout never calls); and
the `TRACKED` word is drawn only on the Mini layout, gated on the same
`usesMiniCard()` predicate the dispatcher uses, because that is the only layout
that reserves columns for it -- on a 64x64 Stacked card it would land across the
centred logo. Other shapes get the border alone.

> **SUPERSEDED 2026-10-26.** The border and the `TRACKED` word are gone at the
> maintainer's request; the 1px full-width progress bar and the green ETA are
> the whole marker now, so a pinned card with no `prog` looks like an area card
> apart from its three rotating views. See the tracked-flight overhaul row in §0.

---

## 4. This session's commits (newest first)

**2026-08-24 --- merged to `main` as `eec3cb2` (48 commits), flashed and deployed.**

```
01ae579  docs(schedule): correct quiet-hours invariant + budgets  [see below]
631f6eb  fix(schedule): survive a bad REFRESH_QUIET_TZ, cold start [both were real bugs]
6128c0e  feat(schedule): pause the refresh between 00:00 and 06:00
e99129c  feat(schedule): quiet-hours and refresh-decision predicates
be431d0  feat(fetch): stop fetching while the panel is dark        [DEVICE-VERIFIED]
14e0647  feat(fetch): pure helper for the dark-panel decision
```

Two defects a whole-feature review caught that per-task review had not:
`REFRESH_QUIET_TZ` fed an unguarded `Intl.DateTimeFormat` on a floating promise, so
a one-character typo in `deploy.yml` killed the WHOLE server process (reproduced
against the built bundle: exit 1, `/up` gone); and `shouldRefresh` checked `quiet`
before the cold start, so a server booting inside the window with no table served
routeless flights until 06:00. Both fixed and re-verified.

Earlier session:

```
eea030d  feat(clock): real time zones with DST, 12-hour display   [COMPILE-ONLY, unflashed]
36aca5b  fix(fetch): bound network enrichment per cycle           [proven by coredump]
4218dc0  fix(s3): 6-bit colour depth — DMA starving the radio     [1 sample/condition — see §1]
1f3b1dd  feat(web): restructure into five cards, gzip the page
1facb73  feat(buttons): two physical buttons for brightness/mode
5591fdc  fix(opensky): don't reuse one TLS client across two hosts
a6d82e6  feat(console): add `light` / `light watch`
91d2892  feat(light): add TCS3472, board-guard light-sensor pins
d010d8d  fix(wifi): disable modem sleep on the S3                  [DISPROVEN NO-OP]
f5b5520  fix(display): size the logo tile cache to the working set
17b213c  refactor(web): drop the live preview, surface distance
b001049  fix(build): route Serial to the native USB port on the S3
```

New settings this session: `buttons.enabled` (default on), `light.type=tcs3472` (default on),
`schedule.timezone` (POSIX TZ string — **replaced** `timezoneOffsetMinutes`, breaking change),
board-guarded button pins (S3 18/21, ESP32 18/33), 12-hour clock, defaults brightness=20 /
maxFlights=8 / flightNumberOverVr=on / noFlightsMode=clockfact.

Pins now reported in `/api/status`: `i2cSda/i2cScl/adc1Min/adc1Max/buttonAPin/buttonBPin`
(one index.html serves both boards, so it asks the device rather than hardcoding a map).

---

## 5. Logos — ⚠️ THE POLICY BELOW IS ALREADY VIOLATED. READ BEFORE PUSHING.

> **The trademarked tiles ARE committed, and they ARE on the public fork.** Found
> 2026-08-24 while cleaning duplicate files. Commit **`22cb724`** ("assets(logos):
> add and refresh bundled airline logo tiles", 2026-07-20, Charles Schwartz) added
> **exactly 131 tiles** -- the same count this policy says must never be committed --
> and it is an ancestor of `origin/main`, `origin/flightwall-mini-parity` and
> `origin/readme-fork-framing` on `github.com/chaim354/TheFlightWall_OSS`. So the set
> has been published for roughly a month.
>
> Corroborating counts: **153** `.rgb565` are tracked at HEAD against the ~100
> generated badges this section expects, and **nothing in that directory is locally
> modified any more** -- so the "modified locally, stays uncommitted" arrangement the
> policy describes no longer exists on disk either. (The 72 untracked `NAME 2.rgb565`
> files removed on 2026-08-24 were byte-identical copies of tracked originals; no
> artwork was lost with them.)
>
> **MAINTAINER DECISION NEEDED -- do not let an agent do this unprompted.** Undoing it
> means rewriting already-pushed history across at least three remote branches, or
> making the fork private, or deciding the exposure is acceptable. All three are the
> maintainer's call. Until one is made, treat the rules below as the INTENT, not as a
> description of the repository's actual state.

- **Real airline logo tiles are meant to be LOCAL-ONLY — never commit them.** The
  intent: the user's trademarked FlightAware/radarbox set stays uncommitted. Only ever
  `git add` logo files **by explicit path**; NEVER `git add firmware/data/logos/` or
  `git add -A`. (Generated badges ARE fine to track.) See the box above for why this
  currently does not match reality.
- Tools in `tools/`: `gen_*_logos.py`, `png_to_rgb565.py`, `convert_logo_folder.py`. Pillow in `.venv`.

---

## 6. Build / flash

```bash
cd firmware
pio run -e esp32s3                 # or -e esp32dev
pio run -e esp32s3 -t upload       # close the serial monitor first (port lock)
pio run -e esp32s3 -t uploadfs     # web UI — regenerates index.html.gz, ERASES settings
pio device monitor -e esp32s3      # native USB port
```
`extra_scripts = pre:../tools/gzip_web_assets.py` regenerates `data/index.html.gz` every build
(gitignored); `handleRoot()` serves it with `Content-Encoding: gzip` and falls back to the plain
file. **Do NOT `sendHeader("Content-Encoding")` manually** — `streamFile()` adds it for `.gz`
filenames, and doubling it means the body is decoded as gzipped-twice (renders nothing).

**Back up settings before `uploadfs`** (it wipes `/settings.json`; creds reseed from `Secrets.h`,
nothing else does):
```bash
curl -s http://<device-ip>/api/settings -o ~/flightwall-settings-backup.json
# after uploadfs, POST it back, then re-pick the timezone from the dropdown (now UTC0)
```

Host tests: `cd firmware && ./run_host_tests.sh` -- derives the suite list from
`test/test_*.cpp` and exits non-zero if any fails. (The hand-listed `for` loop this
replaces discarded each iteration's status and always exited 0.)
