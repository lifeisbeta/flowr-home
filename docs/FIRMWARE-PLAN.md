# Flowr Firmware Plan: Apple Home Tomorrow

Goal: the Shelly Plug US Gen4 joins Apple Home **by itself** as a Matter air purifier, with the same controls
the Homebridge plugin gives today (power, strength, schedule, bulb left, Away), and still runs Flowr's
heat cycles and talks to the Flowr server. No Homebridge, no Shelly app, no extra gear.

Status: plan only (2026-12-14). Nothing has been flashed. **Never flash the plug that runs a real Wallflower;
every step below happens on a dev board first, then on a spare plug.**

## What We Know

| Fact | Source |
|---|---|
| The plug is an ESP32-C6 module (ESP-Shelly-C68F) with 8 MB flash, Wi-Fi + 802.15.4 (Thread) radio | automatous-io/shelly-gen4-esphome |
| Pins: relay GPIO4, button GPIO7 (active-low), LED ring GPIO6 (12 x WS2812, GRB), BL0942 power meter on UART1 TX GPIO18 / RX GPIO19 at 9600 baud, LTR-329 light sensor on I2C GPIO10/11. Temperature sensor (NTC) pin not yet mapped. | same, docs/GPIO.md, verified on hardware Sept 2026 |
| Custom firmware installs through the **stock web UI** (upload one zip, no adapter) if the image keeps Shelly's stock partition layout | same, docs/INSTALL.md and docs/PARTITIONS.md |
| **Slot rule:** the stock installer writes the inactive slot, and a custom zip only converts a plug **running from slot 1**. Factory plugs run slot 0; each stock update flips it. A zip uploaded on slot 0 is skipped harmlessly. | same, docs/INSTALL.md |
| Web-UI conversion is tested from stock 1.7.5, 2.0.0 and 2.0.1. **Our plug runs 2.0.3, untested.** Shelly could close this path in a later update. | same |
| The web UI can't back up stock firmware. A full-chip backup needs UART (`esptool read-flash 0x0 ALL`) with the plug open and off mains. A restored backup brings back stock, Shelly Cloud and official updates. | automatous-io/shelly-1-gen4-matter-thread, docs/REVERSIBILITY.md |
| Custom firmware voids the Shelly warranty and removes the factory keys for Shelly Cloud and official OTA updates | same |
| Matter added the air purifier device type in 1.2. Apple Home supports Matter air purifiers from iOS 18. Exactly which controls Apple shows (fan speed steps, Auto, filter life) isn't documented by Apple. | vendor pages, Google Home device-type docs |
| Firmware built with Espressif's **test credentials** (no CSA vendor ID) commissions into Apple Home with an "uncertified accessory" warning, like the Homebridge tile shows today | automatous-io Matter-over-Thread project, pictured in Apple Home |

Licensing: ESP-IDF and esp-matter are Apache-2.0, so Flowr firmware can stay Apache-2.0. The automatous-io repos
are Apache-2.0 (their **prebuilt ESPHome images** are GPLv3; we don't use ESPHome). hencou/shelly_gen4_matter_module
has no clear license, so we read it for ideas only and copy nothing.

## Decisions

1. **Matter over Wi-Fi, not Thread.** The plug already lives on Wi-Fi and calls the Flowr server over HTTPS.
   Thread would need a border router path to an IPv4 server (NAT64) and buys nothing for a plug that's always powered.
   Thread can be a later variant.
2. **Write our own firmware on esp-matter (ESP-IDF, C++).** ESPHome can't do Matter, and the existing Matter
   projects are relays/lights over Thread. We reuse their hardware knowledge (pins, partition layout, slot rule),
   not their code.
3. **Keep the server API unchanged where possible.** The firmware speaks the same `GET /api/plug/<token>` and
   `POST /api/plug/<token>/report` as `plug/flowr-plug.js`, so the server, app and Homebridge users keep working.
   One addition is needed (see Phase 3).

## What the Firmware Does

- **Matter endpoint: Air Purifier** (Matter 1.2+)
  - On/Off and Fan Control: power, and Low/Medium/High/Max as fan speed (Auto mode = follow the schedule)
  - HEPA Filter Monitoring: condition = bulb left %, reset = new bulb
  - A second endpoint, an On/Off plug-in unit or switch, for Away (to test: whether Apple groups it like the plugin's)
- **Flowr logic**, ported from `plug/flowr-plug.js`: heat cycles (Low 10/30, Medium 15/15, High 30/10, Max on),
  schedule with time zone (SNTP), settings cached in NVS so a reboot or outage changes nothing, heating time counted
  only while the meter reads at least 1 W, pause when turned off from Home.
- **Server sync:** poll settings every 30 s, report every 60 s, same JSON as today.
- **Safety, which stock firmware gave us and we must keep:** overpower and overcurrent cut-off from the BL0942
  (a Wallflower draws a few watts, so a low ceiling like 50 W is safe), and over-temperature once the NTC pin is
  mapped. Relay off on any crash or watchdog reset.
- **Button and LED ring:** short press = on/off, long press = factory reset / re-pair. Ring shows heating, resting,
  off, and pairing.
- **Updates:** the plug asks the Flowr server for a newer build and updates itself over HTTPS into its other slot,
  falling back to the old one if the new one doesn't come up (ESP-IDF rollback). Apple Home won't push Matter OTA
  to an uncertified accessory, so we don't rely on it.

## Phases

### Phase 0: Bench, no plug at risk (start any time)
- Get an **ESP32-C6 dev board** (about $10) and a **USB-to-UART adapter** for later.
- Set up ESP-IDF + esp-matter on the Mac; build Espressif's sample light to prove the toolchain.
- Exit: a dev board blinks an LED and pairs to Apple Home as a test accessory.

### Phase 1: Air purifier on the dev board
- Build the Matter air purifier endpoint with an LED standing in for the relay.
- Pair it to Apple Home and record exactly what the Home app shows and sends: speed steps, Auto/Manual, filter life,
  reset, rename, Siri.
- Exit: a written mapping table for Matter like the one the plugin has, plus screenshots. **This is the go/no-go:**
  if Apple Home's Matter air purifier can't show filter life or Auto, decide what replaces them before going further.

### Phase 2: Flowr logic on the dev board
- Port the heat cycles, schedule, NVS cache and server poll/report from `flowr-plug.js`.
- Run it against the mock server (`tools/mock-plug.mjs` logic) and then flowr.kithold.com with a test diffuser.
- Exit: same behavior as the script in the mock-plug tests, sped up and in real time.

### Phase 3: Home changes reach the server
- Today Home changes go plug-ward from the server. With native Matter, **Home talks to the plug**, so the plug must
  push those changes up. Add `PATCH /api/plug/<token>` (same fields and validation as the bridge PATCH, bumps
  `settings_version`) with a test, and have the firmware send it.
- Exit: changing strength in Home shows in the Flowr app within seconds, and the reverse.

### Phase 4: The spare plug
- Buy a **second Shelly Plug US Gen4**. Before anything else, open it, find the UART pads, and take the full-chip
  backup. If the case can't be opened without damage, decide whether a one-way web-UI flash on the spare is acceptable.
- Port the hardware layer: relay GPIO4, BL0942 meter, button, LED ring, protections. Map the NTC.
- Package the zip with the stock partition layout; check the slot; install through the stock web UI.
- Exit: the spare runs a real Wallflower for a week alongside the stock plug, heating times match, protections tested
  with a known load.

### Phase 5: Make it installable by anyone
- `tools/install-firmware.sh <plug-ip>`: checks model and slot (installs an official update first if on slot 0),
  uploads the zip, waits for it to come back, shows the Matter pairing code.
- Flowr app: a "New Firmware" path in Setup, and the plug token baked in during install.
- Release builds on GitHub (like the Homebridge plugin), with SHA256 sums.
- Landing page: "Apple Home Tomorrow" becomes available, with honest warnings (warranty, one-way without UART backup).
- Exit: a fresh spare goes from box to Apple Home using only the README.

## Risks

- **Shelly closes the web-UI path** in a future stock update (signature checks). Mitigation: pin the stock version we
  tell people to be on, and keep UART as the fallback.
- **Apple Home's Matter air purifier is thinner than the HomeKit one** the plugin uses. Phase 1 finds out before any
  real work.
- **Bricking a plug.** Dev board first, spare second, backup before flashing, never the Wallflower in use.
- **Mains safety.** Never open or flash a plug while it's plugged in. Keep stock's protections.
- **Upkeep.** We own the firmware for good: ESP-IDF and esp-matter updates, and security fixes.

## Shopping List

| Item | Why | Rough cost |
|---|---|---|
| ESP32-C6 dev board (for example Espressif ESP32-C6-DevKitC-1 or Seeed XIAO ESP32C6) | Phases 0-3 without risking a plug | $10-15 |
| Second Shelly Plug US Gen4 | Phase 4 | about $20-25 |
| USB-to-UART adapter (3.3 V) and fine jumper wires | Full-chip backup and recovery | $10 |

## Sources

- automatous-io/shelly-gen4-esphome: README, docs/INSTALL.md, docs/GPIO.md, docs/PARTITIONS.md
- automatous-io/shelly-1-gen4-matter-thread: README, docs/FLASHING.md, docs/REVERSIBILITY.md, docs/CERTIFICATION.md
- Espressif esp-matter programming guide (ESP32-C6)
- Google Home Air Purifier device type docs (Matter traits)
