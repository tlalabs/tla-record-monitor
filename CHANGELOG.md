# Changes

Every release zip has its own version number (never two builds with the same one): the last number for
fixes, the middle one for new features or a change to what goes in the EDL files. `tools/release.js`
refuses a version without an entry here. What still has to be checked on the real kit is in
`REAL_KIT_CHECKS.md`.

## 4.0.1

- Record and Stop on a HyperDeck answer with what the deck reports afterwards (read back within about a
  second), not what was asked for (review 6.7).
- The monitor builds its page updates only while a page is open; Settings says how often a HyperDeck's
  drives are read; the README says the PIN crosses the network unencrypted (review 6.7).

## 4.0.0

- Settings: **+ HyperDecks…** adds several decks at once, numbered on from a first address and drive ID;
  **Change addresses…** gives a set of devices new addresses (the same last numbers on a new network, or
  numbered on from a first address). Both change the page only: Save checks, asks and applies as usual (review 4.5).
- Settings: links to each section under the header, and a device list longer than 8 folded to its first 8
  rows with **Show all** (review 5.10).
- Monitor: on a touch screen (a tablet) the tile's Bypass / Restore button stays in sight and is big enough
  for a finger; a bypassed tile has **Note** to change its note without restoring it (review 5.5).
- Monitor: the tile on the switcher's program has a filled **PGM** chip by its name and a full red outline;
  a red badge means REC and nothing else (review 5.11).
- `tools/release.js` and this file (review 6.6).

## 3.6.0

- The record day: a **Day** box on the Control page (D03) that goes into the EDL file names, the .edl
  title, the .txt header and the record report's name; **New day…** names every deck's clips for the new
  day and asks about each bypassed device (review 4.3).
- A short note with each Bypass, shown on the tile (review 4.4).
- Monitor wall mode, `/?wall`: the tiles fill any screen, no buttons (review 5.4).
- Control page: **Setup** keeps renames, labels and switcher sources out of reach during a show; Rec + EDL
  and Stop + EDL first and bigger, Record and Stop under *Selected only*; keys A and N select (reviews 5.6, 5.7).
- A production's own database: `POST /api/plan` from a helper on the monitor PC, a plan line on the
  Control page, and the Format load check warns on a load that isn't offloaded yet (Part 7).

## 3.5.0

- The record report: what each device recorded, a file per day, with the HyperDecks' clips (review 3.3).
- `/api/health` and the alarm webhook, for alarms that reach someone not looking at the page (review 3.5).

## 3.4.0

- TLA Record Monitor: the product's name no longer carries the show's; WPT is now a theme (reviews 8.1, 8.2).
- `npm test`, and the pure parts of the server moved to `lib/` (reviews 6.1, 6.2); shared page files in
  `public/assets` (review 6.4).

## 3.3.0

- Timecode check reworked: the majority, an odd line TC deck, the TASCAM, drop frame, the spread (reviews 1.2–1.6).
- Video input and format, and the deck setup check against house settings (reviews 3.1, 3.2).
- Time recorded and when the media runs out (review 3.4); the pre-roll check, Ready to roll (review 4.1).
- Tiles show the clip name and load (review 5.3); in-page questions instead of pop-ups, a harder Stop, PIN
  for Stop (reviews 5.9, 2.3); a nudge to set a PIN (review 2.4).

## 3.2

- The Format dialog counts what's left out and says what's in the way (review 5.8); Loads, the number of
  drive sets (review 4.2); a wrong request answered as wrong (review 6.5); the bypassed count in every
  banner state (review 4.4, first half). Tile names never cut (review 5.2). The log on disk and the
  Activity list (review 2.2).

## 3.1

- A build id with every version (review 1.7). The HyperDeck recording codec, shown and changed from the
  Control page (item 8). Tiles updated in place, so alarm tiles flash (review 5.1). Carry on after a crash in
  the same EDL files (review 2.5). Commands from other web pages refused (review 2.1). The timecode check
  says "matches" only after a real comparison (review 1.1).

## 3.0

- The EDL: one file past 999 cuts and past midnight (item 1); the Settings page (item 2); drive names and
  the load check before Format (item 3); the EDL from vMix, a TSL switcher or an ATEM (item 4); the version
  on every page, name limits, Windows shortcuts, line TC when its deck isn't reporting (item 5); ISO decks
  not reporting or not recording at a cut, and the timecode check (item 6).

## 2.4

- The baseline this work started from.
