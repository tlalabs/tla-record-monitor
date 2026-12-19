# WPT Record Monitor

A record-status monitor, deck control panel and EDL logger for a live TV production kit:
16 Blackmagic HyperDecks, a TASCAM DA-6400 multitrack recorder and REAPER, with vMix as the
switcher. It runs as a small Node.js server on a Windows PC on the show network and serves web
pages to any screen on that network.

The user is a broadcast engineer (not a software developer) who runs this on live shows. Explain
changes in production terms, keep the UI operable under pressure, and never surprise them on show day.

**The work plan is `NEXT_VERSION.md`.** Work through it in priority order, one item at a time.

## Safety rules (read first)

- **This machine may be on a live show network.** Record, Stop and Format commands reach real decks,
  and Format erases media. Never send any command to a real device (anything not on 127.0.0.1)
  without asking the user first and naming the device and the command.
- Develop and test against the mock devices (`tools/mock-devices.js`) and demo mode (`--demo`).
  Real-hardware testing is done with the user, between shows, with blank media.
- Read-only checks against real devices (connecting, polling status, `--debug` captures) are fine
  once the user has said the kit isn't recording a show.
- Never edit or overwrite the user's `config.json` or `runtime-state.json` without asking. They hold
  the real deck IPs, the TASCAM password, and the deck names, labels and vMix mappings. Never start
  `node server.js` with no config argument in this folder for testing: that is the real config (and
  a Settings save there rewrites it). Test the fresh-install path from a scratch copy of the app.
- Format must keep its safety checks: typed FORMAT confirmation, a second confirm, skip recording
  or offline devices, a server-side recheck of live deck state, the `allowFormat` switch, and the
  server-side load check (warnings must be acknowledged).

## Running it

Windows, from a command prompt in this folder (double-clicking `server.js` opens Windows Script Host
and fails; Smart App Control blocks unsigned `.bat` files):

```
node server.js                         real devices, ./config.json
node server.js --demo                  everything simulated, including vMix
node server.js --debug                 print raw TASCAM / vMix traffic
node tools/mock-devices.js             mock HyperDecks, TASCAM and vMix on 127.0.0.1
node server.js tools/mock-config.json  the real drivers against those mocks (port 3009)
                                       (a Settings save rewrites tools/mock-config.json: use a copy)
node tools/mock-devices.js --tc 23:58:00:00   mock deck timecode starts there (midnight tests)
node tools/mock-devices.js --decks 16          16 mock HyperDecks (19901–19916), for drive names
node server.js tools/mock-config-16.json       the 16-deck mock config (use a copy: saves rewrite it)
node tools/check-edl.js tools/mock-edl         check the newest show's .txt and .edl
```

In the mock-devices window, `fast 3000` + Enter makes the mock vMix cut 3,000 times, 80 ms
apart, then hold still (`auto` resumes normal cutting). Start logging first. A test script can send
`FASTCUTS 3000 80` to the vMix port instead (`AUTO` resumes).

Mock drives are named `DCK01_LOAD1`, `DCK02_LOAD1` … (19903 also has an SD card in slot 1). `name 7
DCK07_LOAD3` + Enter renames deck 7's USB drive (a drive from another load). A test script can send
`MOCKNAME DCK07_LOAD3` or `MOCKNAME slot 1 <name>` to the deck's port, and `MOCKCUT 10` to make that
deck keep only 10 characters of the names it formats (read-back test; `MOCKCUT 0` turns it off).

Besides the decks in `mock-config.json` (HyperDecks 19901 current firmware, 19902 older firmware,
TASCAM 19923, vMix 18099), the mocks run spares for Settings tests: HyperDeck 19903, a second TASCAM
19924 (one session each), and vMix on 18100 as well (same state as 18099, so a vMix address change
can be tested without a false cut). The mocks log each HyperDeck and vMix connect and disconnect, and each TASCAM login, which shows
whether a settings save reconnected a device.

Pages: `/` monitor, `/control` control, `/settings` settings. Ctrl+C shuts down cleanly (closes the
EDL, logs out of the TASCAM, and writes `config_unsaved.json` if `config.json` still can't be saved).

## Files

- `server.js`: everything server-side, in one file, in this order:
  - settings model: `DEFAULTS`, `DEVICE_TYPES`, `normalize()` (fills defaults, keeps unknown keys;
    `fillDriveIds()` gives each HyperDeck a `driveId`), `serialize()` (writes `configVersion: 3`),
    `validate()` (returns `[{path, msg}]`; drive IDs unique, templates fit at Load 9)
  - drive names: `cfg.drives.exfat` / `.hfs` templates with `{drive} {load} {slot} {show} {date}`,
    `FS_LIMIT`, `fillDrive()`, `tplPattern()` / `loadOf()` (read the load back from a volume name),
    `nameProblem()`
  - config and `runtime-state.json` loading. No `config.json` at the default path = `SETUP` (fresh
    install: the pages redirect to /settings). A v2.4 `runtime-state.json` with names / vmixMap /
    showName overrides `config.json` until the first save folds them in (`pendingFold`).
    `applyGlobals()` / `applyEdlSettings()` turn `cfg` into the live timing and EDL values.
  - timecode math (`tcToFrames` / `framesToTc`, NDF and DF)
  - `Device` base class: state, alarm levels (`snapshot()`), timecode extrapolation (`tcAt()`)
  - `TcpDevice`: reconnect with backoff, watchdog, connect timeout
  - `HyperDeck`: Ethernet protocol on TCP 9993. Every command goes into a FIFO and each reply
    below 500 answers the oldest command that can accept it (5xx are unsolicited). Polls are dropped
    to resync if replies go missing; user commands never are. Media are keyed by device name so a
    USB drive reported as both "slot 3" and an external device is counted once. Format refuses a
    volume name that doesn't fit (`nameProblem()`; never cut short), then reads each name back
    from the deck and throws with `formatted: true` if the deck reports a different one.
  - `Tascam`: DA-6400 TELNET on TCP 23. Login: send Enter → "Enter Password" → password →
    "Login Successful". Commands are `0` + hex code + LF CR, at least 20 ms apart. Telnet IAC
    negotiation is stripped and refused.
  - `Reaper`: REAPER web interface, `GET /_/TRANSPORT`, record `/_/1013`, stop `/_/1016`.
  - `VMix`: vMix TCP API on 8099. `SUBSCRIBE ACTS` for program changes, `XMLTEXT vmix/active` polled
    every 500 ms as a backstop, `XML` every 5 s for input titles.
  - `LogFile`: every EDL file write. Append-only; a failed write never throws (it would crash the
    server from inside the vMix socket handler): the text waits in memory, is retried on the next
    cut and every 3 s, and `edl.rescue()` writes `_recovered` copies at shutdown.
  - `edl`: the EDL logger. Appends to a `.txt` cut list and a CMX 3600 `.edl`; each .edl event is
    written once, when the next cut sets its out point (the last one at Stop). One file by default,
    4-digit event numbers from 1000 (one space after, so the other columns don't move);
    `edl.splitAt999` writes 999-event parts instead. Record TC = line TC, counted on past midnight
    as 24:00:00:00+ (`place()`); `edl.recordStart` starts the timeline at a fixed TC instead.
  - `edlShows()` / `zipFiles()`: the EDL file list grouped by show, and its .zip download (deflate
    from Node's own zlib).
  - `Sim` / `SimVMix`: demo-mode simulators (demo drives are named from the exFAT template, Load 1).
  - boot: `devices` (one array, changed in place by settings saves), `makeDevice()`, `makeVmix()`.
  - saving config: `writeConfig()` / `flushConfig()`: the only writer of `config.json`. Keeps
    `config.backup.json`, writes atomically (tmp + rename), keeps a hand edit made while running as
    `config.outside-edit.json` (detected by hash), and on failure keeps the change live, sets
    `cfgSave.error` (shown on every page) and retries every 5 s. `saveShowData()` is the Control
    page's path (names, labels, mapping, show name).
  - `planChanges()`: what a save will do, what needs the user's OK (keys like `rm-rec:hd03`,
    `rename:hd02`, `vmix`, `folder:`), what's refused (EDL settings while logging, a busy deck).
    `reconnectReason()` decides which devices reconnect. `applySettings()` applies live: only
    changed devices reconnect, poll timers `retime()` without reconnecting, a vMix move keeps the
    program so no false cut is logged.
  - merge: `flatSettings()` / `mergeSettings()`. A save sends `base` (the page as loaded) and `next`;
    only fields the page changed are applied, and a field changed elsewhere since is a 409 conflict
    (resolve `mine` / `theirs`). Devices are keyed by ID, order by `['devices','@order']`.
  - `saveSettings()`: merge → validate → plan → ask (`needConfirm`) → apply → write.
  - Format: `formatPlan()` is the load check (name problems, duplicates, Load 1–9, and warnings for
    mixed loads, the same load, and the load formatted last, each with a key that includes the drives'
    current names). `formatRoute()`: PIN → typed FORMAT → problems (400) → warnings not acknowledged
    with those exact keys (409 with the new check) → `runCommand()` → `runtime.lastLoad` /
    `lastLoadAt` / `lastFs`. `POST /api/format/check` returns the plan for the dialog, so the dialog
    and the server always see the same check. `loadSummary()` is the Control page's "Drives: LOAD 2
    on all 16".
  - Test probes (`probeHyperDeck`, `probeTascam`, `probeVmix`, `probeReaper`) and `testTarget()`:
    read-only, and an address the monitor already holds is answered from the live connection.
  - profiles (`profiles/` next to the config), PIN (scrypt hash in `cfg.pin`, cookie sessions in
    memory, 12 h, 5 wrong tries = 1 minute lockout per IP).
  - HTTP server: `/events` (server-sent events, full snapshot 4×/s), `/api/*` endpoints (settings
    ones in `settingsRoute()`, behind the PIN when one is set), `/edl/<file>`, `/edl-zip/<show>.zip`.
- `public/index.html`: monitor page. Rebuilt from the snapshot on every update.
- `public/control.html`: control page. The table is built once and updated in place, so typing in
  a field isn't wiped by the 4×/s updates. Keep that property for any new inputs.
- `public/settings.html`: settings page. Edits live only on the page (`form`) until Save; the 4×/s
  updates only touch status cells, and the 10 s refresh skips while anything is unsaved or focused.
- `config.example.json`: config template (`configVersion: 3`). The user's real `config.json` is not in git.
  Since v3 it also holds deck names, source labels (`label`), vMix mapping (`vmixInput`) and show name.
- `runtime-state.json` (created at run time): armed, bypass, clip prefixes, EDL reference deck and
  offset, the load formatted last (`lastLoad`, `lastLoadAt`, `lastFs`), plus a copy of the labels so
  v2.4 still shows them after a rollback.
- Written next to the config at run time, all git-ignored: `config.backup.json`,
  `config.outside-edit.json`, `config_unsaved.json`, `profiles/`, `edl-demo/`.
- `tools/`: mock devices and their configs (`mock-config.json` 3 decks, `mock-config-16.json` 16
  decks; mock output goes to `tools/mock-edl/`), and
  `check-edl.js`, which checks a show's .txt and .edl against each other (read-only).

## Conventions

- **No npm dependencies**, except the ATEM library planned in `NEXT_VERSION.md` item 4a. Plain
  Node 18.15+.
- Device names, labels and anything from devices go through `esc()` before going into HTML.
- File-safe names use `safeName()`: anything outside `A–Z a–z 0–9 _ -` becomes `_`.
- Volume name limits: exFAT 11 characters, HFS+ 27. TASCAM file-name user word: 31. A volume name
  that doesn't fit is refused, never shortened.
- The user runs Windows. Give command-prompt instructions, not bash.
- After any change: `node --check server.js`, run demo mode, run against the mocks, and look at the
  pages. Use a headless browser for screenshots if one is installed; otherwise ask the user to look.
- Demo mode writes nothing but EDL logs: no `config.json`, `runtime-state.json` or profiles, and its
  logs go to `edl-demo` next to the config. Still run it with a config file in another folder (a copy
  of `config.example.json` in a temp folder) so the real one isn't even read.
- `config.json` is written only through `writeConfig()`. Settings changes go through
  `saveSettings()`, so they're validated, planned and confirmed the same way from every page.
- The Settings Test button stays read-only: never a record, stop or format, and never a second
  connection to an address the monitor already holds (the TASCAM takes one session).
- EDL files are written only through `LogFile`. Nothing that can throw may run in the cut path
  (`VMix.setProgram` → `edl.onCut`): an exception there stops the whole server mid-show.

## Verified vs unverified

Tested only against mocks written from the manufacturers' documentation. Not yet confirmed on real
hardware. Treat these as open questions, and use `--debug` captures from the real kit to settle them:

- TASCAM: the login sequence and whether a second control session is refused.
- HyperDeck: the device names reported for USB drives (`external drive list`), names with spaces,
  the exact `216 format ready` token reply, and whether 11-character exFAT names are kept in full.
- vMix: that ACTS plus polling neither misses nor doubles cuts on fast cutting; the `<version>` and
  `<edition>` fields in the XML (shown by Test).
- Settings Test: the TASCAM `0F` version request / `8F` reply and the `exit` logout; HyperDeck
  `software version` in `device info`, and its `120 connection rejected` when another client holds it.

Confirmed on the real kit: the HyperDecks connect and report status; the TASCAM originally
disconnected repeatedly (fixed in v2.1 by the login sequence above, but not yet re-confirmed).

## Known limits being fixed in v3

See `NEXT_VERSION.md`. Item 1 (EDL past 999 cuts, and past midnight) is done in code; its
Resolve and Premiere import checks on the real kit are still open. Item 2 (Settings page) is done
in code; its checks on the real kit (Test and live apply against the real decks, TASCAM and vMix,
between shows) are still open. Item 3 (drive names, load check) is done in code; its real-kit checks
(11-character exFAT names kept, HFS+ on USB and card slots, read-back timing) are still open.
