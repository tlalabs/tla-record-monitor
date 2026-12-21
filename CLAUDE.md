# TLA Record Monitor

(WPT Record Monitor until 3.4: review 8.1. WPT is now a theme.)

A record-status monitor, deck control panel and EDL logger for a live TV production kit:
16 Blackmagic HyperDecks, a TASCAM DA-6400 multitrack recorder and REAPER, with vMix, a TSL
switcher (Ross Carbonite, Ultrix …) or a Blackmagic ATEM as the switcher. It runs as a small Node.js server on a Windows PC on the show network and serves web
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
- The switcher side is read-only by design: the monitor never sends vMix a function, never sends a
  TSL packet, and never calls the ATEM library's `sendCommand` or any of its command methods (cut,
  auto, change program …). Keep it that way.
- Never edit or overwrite the user's `config.json` or `runtime-state.json` without asking. They hold
  the real deck IPs, the TASCAM password, and the deck names, labels and switcher mappings. Never start
  `node server.js` with no config argument in this folder for testing: that is the real config (and
  a Settings save there rewrites it). Test the fresh-install path from a scratch copy of the app.
- Format must keep its safety checks: typed FORMAT confirmation, a second confirm (the in-page `ask()`, Erase held off 1 s), skip recording
  or offline devices, a server-side recheck of live deck state, the `allowFormat` switch, and the
  server-side load check (warnings must be acknowledged).

## Running it

Windows, from a command prompt in this folder (double-clicking `server.js` opens Windows Script Host
and fails; Smart App Control blocks unsigned `.bat` files):

```
node server.js                         real devices, ./config.json
node server.js --demo                  everything simulated, including the switcher (the one set in
                                       Settings → Switcher: vMix, TSL or ATEM)
node server.js --debug                 print raw TASCAM / switcher traffic, and save the switcher's
                                       tally to captures\ (for tools/replay-tally.js)
node tools/mock-devices.js             mock HyperDecks, TASCAM, vMix, TSL switcher and ATEM on 127.0.0.1
node server.js tools/mock-config.json  the real drivers against those mocks (port 3009)
                                       (a Settings save rewrites tools/mock-config.json: use a copy)
node server.js tools/mock-config-tsl.json   the same decks, following the mock TSL switcher
node server.js tools/mock-config-atem.json  the same decks, following the mock ATEM
node tools/mock-devices.js --tsl 5.0 --tsl-tcp   the mock TSL switcher sends 5.0 over TCP (default 3.1, UDP)
node tools/replay-tally.js captures\tally_….jsonl   replay a --debug capture into a monitor (see its header)
npm ci                                 install the ATEM library from package-lock.json (needs internet;
                                       the release zip already has node_modules)
node tools/mock-devices.js --tc 23:58:00:00   mock deck timecode starts there (midnight tests)
node tools/mock-devices.js --decks 16          16 mock HyperDecks (19901–19916), for drive names
node server.js tools/mock-config-16.json       the 16-deck mock config (use a copy: saves rewrite it)
node tools/check-edl.js tools/mock-edl         check the newest show's .txt and .edl
node server.js --shortcut [config]             Windows: desktop + Start menu shortcuts (cmd /k running
                                               node.exe with full paths, --keep-running); --startup adds
                                               the Startup folder. Exits without starting the server.
node server.js --keep-running [config]         runs the monitor as a second node process and starts it
                                               again after an unexpected exit (not after 0 or 2)
```

In the mock-devices window, `fast 3000` + Enter makes the mock vMix cut 3,000 times, 80 ms
apart, then hold still (`auto` resumes normal cutting). Start logging first. A test script can send
`FASTCUTS 3000 80` to the vMix port instead (`AUTO` resumes).

Mock drives are named `DCK01_LOAD1`, `DCK02_LOAD1` … (19903 also has an SD card in slot 1). `name 7
DCK07_LOAD3` + Enter renames deck 7's USB drive (a drive from another load). A test script can send
`MOCKNAME DCK07_LOAD3` or `MOCKNAME slot 1 <name>` to the deck's port, and `MOCKCUT 10` to make that
deck keep only 10 characters of the names it formats (read-back test; `MOCKCUT 0` turns it off).
`deck 1 drop` + Enter takes mock deck 1 off the network (it keeps recording) until `deck 1 up`; a test
script sends `MOCKDROP 8000` to the deck's port instead (back after 8 s). That's the line TC dropout test
(and the ISO one: `MOCKDROP 8000 STOP` also stops it recording while it's gone). `MOCKTC 12:00:00:00` to a
deck's port jumps its timecode there (the timecode check); `MOCKNUDGE 7` shifts it 7 frames (the spread),
`MOCKDF 1` makes it report drop frame (`;`, `MOCKDF 0` back), and `MOCKSYNC` sets every deck and the
TASCAM to that deck's timecode. The mock TASCAM's timecode is record run like a deck's (from rec-ready). Each mock HyperDeck records `QuickTimeProResHQ`
and answers `configuration`; it takes `configuration: file format: …` for the protocol's every-model
codecs (`150 invalid state` while recording, `151 invalid codec` for H.265, DNxHR or anything else).
`MOCKCODEC QuickTimeProResLT` to its port changes it as the front panel would (the codec check), and
`MOCKRESET 3000` makes a codec change answer `213 deck rebooting` and drop off for 3 s (`MOCKRESET 0`).
`clips get` lists the clips on its USB drive (one per Record, named from the record prefix; a format empties
it); `MOCKCLIPS 150` adds 150 clips, `MOCKCLIPS off` makes it answer `100 syntax error` (`MOCKCLIPS on`).
Each mock HyperDeck reports `video format: 1080i5994`, and on current firmware (not 19902)
`input video format`; `MOCKINPUT none` unplugs its input, `MOCKINPUT 1080p25` feeds another format.
Its `configuration` also gives video input, audio input, audio input channels, timecode input and the record
prefix last set; `MOCKCONF timecode input: internal` (any of those fields) changes one as the front panel would.

Besides the decks in `mock-config.json` (HyperDecks 19901 current firmware, 19902 older firmware,
TASCAM 19923, vMix 18099), the mocks run spares for Settings tests: HyperDeck 19903, a second TASCAM
19924 (one session each), and vMix on 18100 as well (same state as 18099, so a vMix address change
can be tested without a false cut). The mocks log each HyperDeck and vMix connect and disconnect, and each TASCAM login, which shows
whether a settings save reconnected a device.

The mock TSL switcher sends tally to the monitor at 127.0.0.1:40001 (3.1 over UDP unless told
otherwise) and takes test commands as lines on TCP 19940; the mock ATEM answers on UDP 9910 and takes
test commands on TCP 19950. Both go through cuts, mixes, keys, a box and graphics on their own; the
header of `tools/mock-devices.js` lists their commands (`tsl cut 2`, `atem mix 3 1000` … in its
window). The mock ATEM logs "sent a command packet" if a client ever sends it one, so a test can
prove the monitor stayed read-only. `tools/mock-config-atem.json` needs the ATEM library
(`node_modules`); nothing else does.

Pages: `/` monitor, `/control` control, `/settings` settings. Ctrl+C shuts down cleanly (closes the
EDL, logs out of the TASCAM, and writes `config_unsaved.json` if `config.json` still can't be saved).
So does closing the server window with its X (SIGHUP on Windows, which allows about 10 s).

## Files

- `lib/` (review 6.2): the pure parts, moved out of `server.js` unchanged so `npm test` can load them. No
  file, device or network access, and nothing in them reads `cfg`: `util.js` (`pad`, `clone`, `isObj`),
  `timecode.js` (`tcToFrames`, `framesToTc`, `framesToTcLong`, `dayFrames`, `secToTc`; the frame rate is set
  with `setNom()` from `applyEdlSettings()`), `names.js` (`safeName`, `clipName`, `NAME_MAX`, `FS_LIMIT`, the
  drive templates `fillDrive` / `tplPattern` / `loadOf(name, drives)`, `nameProblem`, `validHost`) and
  `report.js` (the record report's pure parts: `parseClips`, `newClips`, `clipSummary`, `mergeDay`, `reportCsv`) and
  `settings.js` (`DEFAULTS`, `DECK_SETUP`, `DEVICE_TYPES`, the switcher tables, `normalize`, `serialize`,
  `validate`, the labels `TOP` / `FIELD` / `showVal`, and `flatSettings` / `mergeSettings`). `server.js`
  requires them at the top under the same names (`loadOf(name)` there passes `cfg.drives`).
- `test/` (review 6.1): `npm test` runs Node's own test runner (`node --test`, no dependency). Unit tests for
  `lib/` (`timecode`, `names`, `settings`) and `e2e.test.js`, which starts `tools/mock-devices.js` and the
  monitor on a scratch copy of `tools/mock-config.json` in the temp folder (port 3119) and records, MOCKTC,
  MOCKDROP, 3,000 fast cuts, Stop, a Format through the load check, then `tools/check-edl.js`. The temp folder
  is deleted when it passes, and named when it fails. `npm run test:unit`: the unit tests only. The device
  logic (the timecode check's outcomes, the load check) is covered end to end there.
- `server.js`: everything else server-side, in one file, in this order:
  - `VERSION` (4.0.1; `package.json` and `package-lock.json` say the same: change all three), shown
    as `V_SHORT` (4.0.1) on the pages, in the window title and first line, and in each .txt header.
    **Every release zip gets a new version** (the user: never two builds with the same number): the
    patch for fixes, the minor for new features or a change to what goes in the EDL files (review 1.7).
    `tools/release.js` sets it and builds the zip; each version has a `CHANGELOG.md` entry (review 6.6, `test/version.test.js`).
    `BUILD` / `BUILD_TEXT`: `build.json` next to `server.js` (commit and date, written into the zip when
    it's made, git-ignored), else the commit from `.git` (`dev build`, read from the files, not by
    running git), else `build unknown`. Shown beside the version in the first line, the .txt header,
    Settings → Advanced, `monitor-crash.log`, and as the tooltip on each page's version.
  - `--shortcut` / `--startup`: `shellLink()` writes a .lnk byte by byte (MS-SHLLINK: header, an ID
    list This PC › drive › folders › file with v3 `BEEF0004` long names, LinkInfo with the ANSI and
    Unicode path, then description, relative path, start-in folder, arguments and icon). The relative
    path (from the shortcut's folder to cmd.exe, same drive only) is Windows' second way to the
    program if the ID list doesn't lead to it, so each shortcut is built for its folder.
    `shellFolders()` reads the Desktop / Programs / Startup folders from `reg query` (falls back to
    the usual paths).
    `makeShortcuts()` runs before the config is read and exits. Windows only; not yet tried on Windows.
  - `--keep-running`: `keepRunning()` (before the config is read; a top-level `return` ends the module
    there) spawns the monitor again with `TLA_KEEP_RUNNING` set (how many starts; `KEPT`, which also reads the
    3.3 name `WPT_KEEP_RUNNING`) and restarts it 2 s
    after any exit but 0 (clean: Ctrl+C, the window's X) and 2 (a problem to fix: no config, config
    unreadable, port in use); it gives up after 3 exits in a row within 30 s of starting. Ctrl+C and the
    X reach both processes on Windows; elsewhere it passes the signal on (review 2.5).
  - settings model (in `lib/settings.js` since review 6.2): `DEFAULTS` (with `house`, review 3.2), `DEVICE_TYPES`, `normalize()` (fills defaults, keeps unknown keys;
    `fillDriveIds()` gives each HyperDeck a `driveId`), `serialize()` (writes `configVersion: 3`),
    `validate()` (returns `[{path, msg}]`; drive IDs unique, templates fit at the highest load, `drives.loads`, 1 to 9, default 9: review 4.2; `loadCount()`)
  - drive names (`lib/names.js`): `cfg.drives.exfat` / `.hfs` templates with `{drive} {load} {slot} {show} {date}`,
    `FS_LIMIT`, `fillDrive()`, `tplPattern()` / `loadOf()` (read the load back from a volume name),
    `nameProblem()`
  - config and `runtime-state.json` loading. No `config.json` at the default path = `SETUP` (fresh
    install: the pages redirect to /settings). A v2.4 `runtime-state.json` with names / vmixMap /
    showName overrides `config.json` until the first save folds them in (`pendingFold`).
    `applyGlobals()` / `applyEdlSettings()` turn `cfg` into the live timing and EDL values.
  - timecode math (`lib/timecode.js`: `tcToFrames` / `framesToTc`, NDF and DF; `isDf()` and `todTc()` stay here)
  - `recReport` (review 3.3, just before `Device`): the record report, `reports/<show>_<yyyy-mm-dd>.csv` and
    `.json` next to the config (`reports-demo` in demo mode). A row ("take") per recording: `seen()` from
    `noteRec()` (and from `noteTc()` for a start TC still missing) acts only on a change of recording
    (`_repRec`); `started()` keeps the drive's clip list from before (`lists`, `before`), `stopped()` reads
    the HyperDeck's clip list 1.5 s later (`readClips()` → `HyperDeck.clipList()`, `clips get`, `205`;
    `clipsUnsupported` after a 1xx; `Sim` makes one up). `online()`, `alarm()` (from `alarmLog`, only once
    there's been a warning or alarm), `cut()` (from `edl.onPicture()`: counts only, in try/catch; a deck on
    air while not recording gets an `idle` row) and `tcNote()` (from `tcCheck.note()`) add to the open take.
    `write()` (a 1 s timer, at shutdown and in a crash with `final`) merges with the day's file (`mergeDay`)
    and writes both whole (tmp + rename); `boot()` reads back the open takes and the clip lists of today's
    and yesterday's files, so a restart carries on in the same row. Served at `/reports/<file>` (written
    fresh first) and listed in `/api/edl/files` (`reports`) for the Control page.
  - `health()` and `alarmHook` (review 3.5, after `snapshot`): `GET /api/health` is a small summary whose shape
    stays the same (`status` ok / warn / alarm, counts, `alarms`, `warns`, `edl`, `leastRemainingSec`,
    `webhook`; `?fail=alarm` / `?fail=warn` answer 503). `alarmHook.run()` (its own 1 s timer, not in the first
    10 s) compares the devices in alarm with the last second and `send()`s `alarm` (something started or
    cleared, others still in alarm) or `clear` (none left) to `cfg.alarmWebhook`; `pump()` posts one at a time
    (`postHook()`: 5 s, never throws), a failed one twice more 5 s apart unless a newer one is waiting, failures
    logged once a minute. Not sent in demo mode. The address can hold a key: only `hookShow()` (its start) is
    ever logged or shown in a change line (`showVal`), and `profileText()` / `settingsFromText()` leave it out
    of profiles and exports (loading one keeps the current address). `POST /api/settings/webhook-test` is
    Settings' Send a test.
  - `dayPlan` (review Part 7, after the alarm webhook): the day's plan a production's helper posts (`POST /api/plan`,
    from 127.0.0.1 only; `{clear: true}` takes it off; `GET /api/plan`). Kept in memory, reference only: snapshot
    `plan` (`info()`: `stale` after `staleAfterSec` with no post, logged once by `tick()`), the Control page's
    `planLine()`, and `warnings()` in `formatPlan()` (`hold:`, `planload:`, `planstale:` / `planproblem:`; never
    problems). The monitor holds no address or key for the database. Nothing in device or EDL code reads it.
    `tools/post-plan.js` posts a JSON file (example `tools/plan-example.json`).
  - The record day (review 4.3): `cfg.day` and `cfg.nameTemplate` (in config.json, set by `/api/show` from the
    Control page's Day box and Name clips, or in Settings). `showStem()` (`SHOW` or `SHOW_D03`) names the EDL
    files, the .edl TITLE and the record report; the .txt's first line adds `· Day D03`. `newDay()`
    (`POST /api/newday` {day, names, restore}): refused while the EDL logs (409); sets the day, restores the
    bypasses listed, and runs `prefix` with the names the page worked out from the template (`tplFill()` in
    control.html: `{show} {day} {deck} {label} {load} {date}`; an empty token goes with its `_`). `readyCheck`
    item `day` with `{day}` in the template. A bypass's note (review 4.4) is the string in `runtime.bypass[id]`
    (`true` with none: an older version still reads either as bypassed); snapshot `bypassNote`.
  - `Device` base class: state, alarm levels (`snapshot()`), time recorded and room left (review 3.4: `set()`
    calls `noteRec()` (`_recAt`, `_recMin` when it was already recording when first seen; a reconnect
    doesn't reset it) and `noteRoom()` (`_roomMax`); snapshot `recFor`, `recForMin`, `untilText`
    (`clockAt()`), `roomFrac`; `summary.least` from `leastRoom()`), timecode extrapolation (`tcAt()`),
    and for line TC `tcCountOn()` (counted on from the last reading after a dropout; `_tcRolling` is
    whether it was recording then), `_tcFresh` (a reading has come in since it last came online) and
    `_settled` (it has reported, or failed to connect, since the monitor started)
  - `TcpDevice`: reconnect with backoff, watchdog, connect timeout
  - `HyperDeck`: Ethernet protocol on TCP 9993. Every command goes into a FIFO and each reply
    below 500 answers the oldest command that can accept it (5xx are unsolicited). Polls are dropped
    to resync if replies go missing; user commands never are. Media are keyed by device name so a
    USB drive reported as both "slot 3" and an external device is counted once. Format refuses a
    volume name that doesn't fit (`nameProblem()`; never cut short), then reads each name back
    from the deck and throws with `formatted: true` if the deck reports a different one.
    `ask(line, kind)` queues a poll and waits for its answer (rejects if it never comes): Format and
    Codec use it to read the transport state from the deck there and then, and Record / Stop
    (`confirmTransport()`, review 6.7: up to 4 reads 300 ms apart; throws if the deck still reports otherwise).
    Codec (item 8): `configuration` (a `211` block) is read at connect and on the slow poll; its
    `file format` is `s.codec` (`CODECS` / `codecLabel()`; `configSupported` false after a 1xx, then no
    codec). The `codec` action: `codecAllowed()` (one of `CODECS`, or a value a deck reports now; it goes
    into a protocol line), refused while recording (live check), `configuration: file format: …`, read
    back, throws if the deck reports another. `213 deck rebooting` (the protocol: a codec change may
    restart the deck) is a success for user commands: `codecWanted` is checked when it's back.
  - `Tascam`: DA-6400 TELNET on TCP 23. Login: send Enter → "Enter Password" → password →
    "Login Successful". Commands are `0` + hex code + LF CR, at least 20 ms apart. Telnet IAC
    negotiation is stripped and refused.
  - `Reaper`: REAPER web interface, `GET /_/TRANSPORT`, record `/_/1013`, stop `/_/1016`.
  - switchers: `SW_TYPES`, and per type the device field that maps a deck to a source
    (`SRC_FIELD`: `vmixInput`, `tslSource`, `atemInput`). `SwitcherBase` (a mixin) is what every
    switcher shares: `setPicture()` hands the program picture (`{ids, names}`: one source, or
    several for a box) to `edl.onPicture()`, deduplicated and inside try/catch; `upgradePicture()`
    turns the open event into a box (`edl.upgrade()`); `lamp()` keeps each source's PGM/PVW lamps and
    the last 30 changes for the live tally list; `swInfo()` is what the pages show. `makeSwitcher()`
    builds the one for `cfg.switcher.type`; `swConn()` says when a save needs a new connection
    (otherwise `reconfig()`), and `carry()` keeps the program across a move so no false cut is logged.
  - `VMix`: vMix TCP API on 8099. `SUBSCRIBE ACTS` for program changes, `XMLTEXT vmix/active` polled
    every 500 ms as a backstop, `XML` every 5 s for input titles.
  - `TslSwitcher`: listens for TSL UMD 3.1 and 5.0 on UDP and TCP on one port (`tsl.port`, default
    40001), optionally only from given senders (`tsl.from`). Program tally is on for everything on
    air, so the picture is worked out from it: mapped sources are cameras; a camera coming on is a
    cut (or the one before going off, with `switcher.transitionAt` = `end`); two cameras held together
    longer than `tsl.longestDissolve` are a box; with no camera on air, the unmapped sources on air
    are logged as a no-ISO event; anything shorter than 2 frames is ignored.
  - `AtemSwitcher`: through the `atem-connection` library (`loadAtemLib()` requires it only when
    an ATEM is set, and stops it taking over Ctrl+C). Read-only. `atemPicture()` reads the program
    M/E's background (the preview input while a transition runs, with timing `start`), follows
    re-entry to the M/E that's on it (`atem.reentry`), and turns SuperSource into a box of its
    enabled boxes (`atem.superSource`). `atemLamps()` feeds the live tally list; key and DSK changes
    go to the .txt as `-- KEY` lines with `atem.keyComments`. A 2-frame settle drops a source that
    passes through program for less than that.
  - `capture`: with `--debug`, every tally message the switcher sends, as JSON lines in
    `captures/tally_<date>_<time>.jsonl` next to the config (written in the background; never in the
    cut path). `tools/replay-tally.js` plays one back.
  - `LogFile`: every EDL file write. Append-only; a failed write never throws (it would crash the
    server from inside a switcher's socket handler): the text waits in memory, is retried on the next
    cut and every 3 s, and `edl.rescue()` writes `_recovered` copies at shutdown.
  - `edl`: the EDL logger. Appends to a `.txt` cut list and a CMX 3600 `.edl`; each .edl event is
    written once, when the next cut sets its out point (the last one at Stop). One file by default,
    4-digit event numbers from 1000 (one space after, so the other columns don't move);
    `edl.splitAt999` writes 999-event parts instead. Record TC = line TC, counted on past midnight
    as 24:00:00:00+ (`place()`); `edl.recordStart` starts the timeline at a fixed TC instead.
    `edl.onPicture()` is the cut: the decks come from the active switcher's mapping (`deckFor()`).
    A box is one event with the first camera's deck as the reel and the others in a comment (the
    .txt deck column says `BOX: HD 01 + HD 02`); `edl.upgrade()` makes the open event a box after
    the fact (TSL), with a `-- BOX` line in the .txt. A picture with no mapped source is an AX
    event named after the source, "(no ISO recording)". `edl.note()` writes a `-- KEY` line (.txt only).
    The .txt's source columns are per switcher (`COL`).
    Line TC: `lineSrc()` says where it comes from (`deck`; `count`: the chosen deck dropped off during
    this log, counted on from its last reading; `clock`: it hasn't reported since logging started, PC
    clock; `pc`: no deck chosen). `stamp()` uses it; `lineMark()` is the mark on a cut's .txt line;
    `lineCheck()` (each cut, and every 250 ms) writes a `-- LINE TC` line when the source changes;
    `lineInfo()` is the warning for the pages. `start()` with the chosen deck not reporting holds cuts,
    notes and box upgrades (`hold()`) for up to `LINE_WAIT_MS` (5 s), then `release()` replays them
    stamped at their own moments; `stop()` releases first. The same wait covers mapped decks not yet
    `_settled` (`waitingFor()`).
    ISO decks (item 6): `deckAt()` gives each deck on air a state at the cut (`ISO_TAG`): `rec`, `count`
    (stopped reporting while recording, in this log: `tcCountOn()`), `stopped`, `offline`, `notc`.
    `primeDeck()` is the first `rec` or `count` deck: the reel and source TC. With none the event is a
    gap (AX) naming the decks (`ISO_WHY`); a deck's source TC never comes from line TC. `isoNote()` /
    `isoCheck()` / `isoGone` write the `-- ISO TC` lines (counted on from …, back and matched or not,
    back stopped, still gone at Stop).
  - `codecCheck` (item 8): every second, the codec most online HyperDecks record (bypassed decks don't
    count); a deck on another gets `_codecOff` (tile issue `CODEC ProRes LT vs ProRes HQ`, warn), and
    with no single most every deck gets `CODECS DIFFER`. Offline decks aren't flagged.
    `warnings.codecCheck`, also run straight after a codec command. `vfCheck` (review 3.1) is the same check (`sameCheck()`) for the video format
    (`_vfOff`, `VIDEO 1080p25 vs 1080i59.94` / `VIDEO FORMATS DIFFER`, `warnings.videoCheck`); a deck
    with no input isn't in it. The HyperDeck reads `video format` and `input video format` (current
    firmware) from `transport info` (`s.videoFormat`, `s.inputFormat`, `vfLabel()`, `noteInput()` logs
    changes); `input video format: none` (`NO_INPUT`) is `s.noInput`, tile issue `NO VIDEO INPUT`: alarm
    while recording, warn while stopped (`warnings.noInput`). `s.vf` / `s.vfLabel`: the input's format,
    else the deck's own. Review 3.2: `DECK_SETUP` lists the `configuration` fields checked (video input, audio
    input, audio input channels, timecode input); `noteSetup()` keeps them in `s.setup` (changes logged) and
    the record prefix the deck reports in `s.deckPrefix` (re-read straight after Name clips). `setupChecks`
    are `sameCheck()`s against `cfg.house` (`''` = most decks, `'off'` = not checked, else the value, any
    case); `sameCheck()` takes `house` (the codec check uses `cfg.house.codec`), `eq` and `put`. Snapshot
    `s.setupOff` ({k, label, tag, val, vs, house}), tile issues `TC IN internal vs external` /
    `AUDIO CH DIFFERS`. Read-only: never write a configuration but the prefix asked for and the codec
    from Codec…. A snapshot's `lead` is the issue
    that set its level (the banner shows it, not `issues[0]`).
  - `tcCheck` (item 6, reworked in review 1.2–1.6): every second, each recording HyperDeck and the
    TASCAM (not REAPER, not bypassed decks) against a reference; more than `TC_CHECK_FRAMES` (10) apart
    twice running sets `_tcOff` (tile issue `TC +5 s 12 fr vs HD 01` / `vs others` / `vs the other 3`,
    `tcCheck.info()` for the Control page's `#tcSum` line and `#tcWarn` box, `-- TC CHECK` lines while
    logging). `warnings.tcCheck`. The reference: the line TC deck when chosen and live; with none
    chosen, the majority (`cluster()`: the largest group within 10 frames, more than half of the
    decks), else every deck `differ` (`TC DECKS DIFFER`); a line TC deck that is the odd one out
    against a majority of at least 2 others is flagged itself (`oddref`), the others compared with the
    majority. `stdMode` is the decks' majority frame mode (`;` = drop frame); a deck in the other mode
    gets `_tcMode` (`TC DROP FRAME (HD 01 is non-drop)`). `spread` / `maxSpread` (frames, among the
    decks that agree) for the Control page. Per deck a second: match, out, or unchecked (check off,
    no reference, not recording or reporting, frame modes differ). Only a real match within the margin says
    "matches"; an out deck that can't be compared any more goes through `park()` (tile cleared, a line
    saying why, the last offset kept in `last` with the time it was last compared), and
    `summary(when)` writes the out and not-checked decks at the start and Stop of a log (review 1.1).
    After a crash (review 2.5): `persist()` keeps `runtime.edlRun` in `runtime-state.json` while logging
    (files, cut count, the last 15 events, `aliveAt`), at start, each cut, each box and every 2 s;
    `stop()` clears it. `boot()` at start-up: back within `RESUME_MS` (5 min) and the .txt's cut count
    matches, `resume()` carries on in the same files (`reopen()` reads each file back into its
    `LogFile`; `n0` is the cuts before the restart, so `total()` is the count; `firstAbs` replaces
    `events[0].abs`); the open event gets `restart` (an .edl comment) and runs on to the next cut, and
    a `-- RESTART` line goes in first after the deck wait (`firstNote`). Otherwise `pending`: the
    Control page asks (`info().resumable`; `/api/edl` actions `resume` and `close-old`), and
    `closeOld()` ends the last cut at `aliveAt` with a `-- RESTART` and END line. `start()` closes a
    pending one first.
  - `readyCheck(list)` (review 4.1): the pre-roll check, `snapshot.ready` = { state: ready | open | rolling,
    items [{k, text, who}] }; bypassed devices left out; the line TC deck may be unmapped.
  - `edlShows()` / `zipFiles()`: the EDL file list grouped by show, and its .zip download (deflate
    from Node's own zlib).
  - `Sim` / `SimVMix` / `SimTsl` / `SimAtem`: demo-mode simulators (demo drives are named from the
    exFAT template, Load 1). `SimAtem` feeds `AtemSwitcher` a made-up state, so the demo needs no
    library; `SimTsl` feeds `TslSwitcher` tally as if from a Carbonite.
  - boot: `devices` (one array, changed in place by settings saves), `makeDevice()`, `makeSwitcher()`.
  - saving config: `writeConfig()` / `flushConfig()`: the only writer of `config.json`. Keeps
    `config.backup.json`, writes atomically (tmp + rename), keeps a hand edit made while running as
    `config.outside-edit.json` (detected by hash), and on failure keeps the change live, sets
    `cfgSave.error` (shown on every page) and retries every 5 s. `saveShowData()` is the Control
    page's path (names, labels, mapping, show name).
  - `planChanges()`: what a save will do, what needs the user's OK (keys like `rm-rec:hd03`,
    `rename:hd02`, `vmix` / `tsl` / `atem` / `switcher`, `folder:`), what's refused (EDL settings while logging, a busy deck).
    `reconnectReason()` decides which devices reconnect. `applySettings()` applies live: only
    changed devices reconnect, poll timers `retime()` without reconnecting, a switcher move keeps the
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
  - Test probes (`probeHyperDeck`, `probeTascam`, `probeVmix`, `probeReaper`, `probeTsl`,
    `probeAtem`) and `testTarget()`: read-only, and an address the monitor already holds is answered
    from the live connection. `probeTsl` listens for up to 4 s and lists this PC's addresses;
    `probeAtem` connects for up to 5 s, reads the model and program, and disconnects.
  - profiles (`profiles/` next to the config), PIN (scrypt hash in `cfg.pin`, cookie sessions in
    memory, 12 h, 5 wrong tries = 1 minute lockout per IP).
  - HTTP server: `/events` (server-sent events, full snapshot 4×/s), `/api/*` endpoints (settings
    ones in `settingsRoute()`, behind the PIN when one is set), `/edl/<file>`, `/edl-zip/<show>.zip`.
    Every POST goes through `postRefused()` first: 403 if a browser says it came from another site
    (`Origin` ≠ `Host`, or `Sec-Fetch-Site` not `same-origin` / `none`), 415 if it isn't
    `application/json`; logged once a minute per kind (review 2.1). `readBody()` answers 400 for a body
    that isn't a JSON object and 413 over 2 MB; Arm / Bypass / show name answer the new state, 400 / 404
    for a wrong value or an unknown device; `runCommand()` lists unknown targets as `no such device`
    (review 6.5). `page()` sends `nosniff`, and for
    Control and Settings `frame-ancestors 'self'` (the monitor page stays frameable).
  - crash handling (at the end): `crash()` on `uncaughtException` / `unhandledRejection` logs the
    stack, appends it to `monitor-crash.log` next to the config, notes the log (`edl.persist()`),
    rescues unsaved EDL text, flushes the capture and config, and exits 1 (never carries on).
  - the log on disk (review 2.2): `log()` (near the top) also hands each line to `diskLog`, which
    appends to `logs/monitor_<yyyy-mm-dd>.log` next to the config in the background (never throws; on a
    failed write the lines wait, newest 20,000, and it retries every 3 s; `flushSync()` at shutdown and in
    a crash; nothing in demo mode). No log line may carry a password (the TASCAM login is masked in
    `--debug`). `act(text, from)` is an action: logged with `(from this PC)` or the caller's address
    (`who(req)`) and kept in `activity` (the last 500) with the alarm changes from `alarmLog` (once a
    second, grouped; a warning must last two samples; not in the first 10 s). `GET /api/log?n=` /
    `?since=<seq>` serves it to the Control page's Activity list. Every route that changes something
    passes `from` (runCommand, formatRoute, saveSettings and the POST routes).
- `public/assets/` (review 6.4): what the three pages share, served read-only by `asset()` at `/assets/<file>`
  (GET and HEAD, `.css .js .svg .png .woff2 .ico` only, one folder down at most, never outside the folder,
  `no-cache`). `themes/` (review 8.2): `<name>.css` (+ optional `<name>.json` `{label, mark}` and
  `<name>-logo.svg|png`; fonts bundled there, e.g. `wpt-oswald.woff2`). `cfg.theme` picks one ('' = standard);
  `theme()` (memoised 2 s) is in the snapshot, `listThemes()` in the Settings info; `page()` puts the theme's
  `<link id="themeCss">` and the `#brand` logo or mark into the HTML before sending it, and `applyTheme()`
  (`common.js`) follows a change live. A theme sets only page colours, fonts and the header: never the status
  colours, and its display face only for the title, tabs, headings and buttons (1 vs I in device and drive
  names). `PRODUCT` ('TLA Record Monitor') names the software in the window, shortcuts, .txt header, start-up
  line and crash log; a theme never changes that. `common.css`: the colour and font variables (`:root`) and the page tabs; each page's own
  `<style>` comes after it. `common.js`: `$`, `esc()`, `fmtRem()`, `paras()` and `ask()` (each page sets
  `ask.kind`, `ask.kinds` and `ask.danger` for its own button colours). Change these once, not three times.
  Each page still has its own `post()` (Settings' answers with the status as well).
- `public/index.html`: monitor page. The tiles are built once per device list (`buildTiles()`, keyed by
  the groups and device IDs) and updated in place (`updateTile()`); the banner and pills too. `setText()`
  / `setHtml()` / `setCls()` / `setAttr()` write only what changed, so the alarm flash and REC pulse run
  their full cycle, the Bypass button stays under the pointer and text can be selected (review 5.1).
  Keep it that way: never rebuild on every update. The tile's name is never cut (review 5.2): the top
  row wraps, so the badge drops under a name that doesn't fit beside it; no ellipsis on the name.
  Wall mode (review 5.4): `/?wall` sets `body.wall` (no tabs, Sound, Armed, Bypass or PGM pill); `wallFit()`
  tries each tile width in `WALL_TWS` that cuts nothing and each column count, and zooms `main` (CSS `zoom`)
  by the biggest scale that fits the window; on build, resize and every 2 s.
  Review 5.5: the tile's buttons are in `.tbtns` (Bypass / Restore and, bypassed, `.note-btn` `data-bnote`: the note
  changed in place); `@media (hover: none)` keeps them in sight and finger-sized. Review 5.11: on program,
  `.pgmchip` (filled PGM) by the name and a 3 px outline (`outline`, so nothing moves); red fill on a badge is REC only.
  The bottom line (review 5.3) is the clip name and the load (`s.load`, `s.driveName` from the active
  drive); the address is in its tooltip (on the line only while offline).
- Both pages show the HyperDeck codec: the tile's source-label line (right), the Control page's Codec
  column and **Codec…** dialog (skips recording and offline decks, then a confirm naming decks and codec).
  And the video format (review 3.1): a chip before the codec on the tile (`NO INPUT` in red with no
  picture), the Control page's Video column. The tile's chips wrap under the source label rather than
  squeeze it.
- `public/control.html`: control page. `readyStrip()` shows `S.ready`; `ask()` (`assets/common.js`) is the in-page question
  (`#dAsk`: a promise; focus on Cancel so Enter never confirms; `wait` holds the go button off; `text` plain text, `no: ''` a message with only OK; a key already down when it
  opened can't answer it). The three pages share `ask()` (`assets/common.js`) and each has a `#dAsk`; there's no `confirm()` or
  `alert()` anywhere (review 5.9). Stop and Stop + EDL use it, with Stop held off a second while armed (review
  2.3); with `pinForStop` and a PIN, `/api/cmd` stop on a recording device answers `401 {pin: true}`
  without an unlocked session (`stopNeedsPin()`), and `run()` asks for the PIN. Review 5.6: `setupOn` (`applySetup()`, kept in
  sessionStorage `rm-setup`; `setupDefault()` is on with an unmapped ISO deck or no switcher): class `su` (the ✎,
  `.lbl`, `.map`) shows only in Setup, class `ro` (`.lblt`, `.mapt`) only outside it; `mapChange()` asks while the
  EDL logs. Review 5.7: the bar's order (Rec + EDL / Stop + EDL `big`, Select, Selected only `quiet`), each
  button's tooltip in `data-title` (a greyed-out one says why, in `updateRows()`), keys A / N for the selection
  only (never a transport key). The table is built once and updated in place, so typing in
  a field isn't wiped by the 4×/s updates. Keep that property for any new inputs. The Activity list
  (bottom) polls `/api/log?since=` every 2 s and only adds lines.
- `public/settings.html`: settings page (review 5.10: `#jump` links in the header, sections `id="s…"` with
  `scroll-margin-top` from `--hdr`; more than `DEV_FOLD` (8) devices folds the rest (`tr.fold`, `devAll`, opened
  by `markErrors()` and an add). Review 4.5: `bulkAsk()` (ask() with a form and a live preview; the go button
  greyed out while there's a problem), **+ HyperDecks…** (`#bulkAdd`) and **Change addresses…** (`#bulkAddr`):
  they change `form` only, so Save plans, asks and applies them like any edit; the House settings section is `F.house()`, `type: 'house'` selects:
  Same as most decks, Don't check, the protocol's values and any a deck reports). Edits live only on the page (`form`) until Save; the 4×/s
  updates only touch status cells, and the 10 s refresh skips while anything is unsaved or focused.
- `REAL_KIT_CHECKS.md`: the between-shows checklist for the real kit (items 1–6, 8 and the v2 checks).
  Add to it whenever something can only be confirmed on real hardware.
- `config.example.json`: config template (`configVersion: 3`). The user's real `config.json` is not in git.
  Since v3 it also holds deck names, source labels (`label`), switcher mapping (`vmixInput`,
  `tslSource`, `atemInput`: one each, so a deck keeps its mapping for every switcher) and show name.
- `runtime-state.json` (created at run time): armed, bypass, clip prefixes, EDL reference deck and
  offset, `pinNudgeOff` (the "no PIN set" notice dismissed: review 2.4, `pinNudge()`, `POST /api/pin-nudge`), `edlRun` while logging (what a restart carries on from), the load formatted last (`lastLoad`, `lastLoadAt`, `lastFs`), plus a copy of the labels so
  v2.4 still shows them after a rollback.
- Written next to the config at run time, all git-ignored: `config.backup.json`,
  `config.outside-edit.json`, `config_unsaved.json`, `profiles/`, `edl-demo/`, `monitor-crash.log`,
  `logs/`, `reports/` and `reports-demo/` (review 3.3).
- `tools/`: `release.js` (review 6.6: `set <version>` in the three files, refusing one not above the current;
  `zip` checks a clean tree, the three agree, `CHANGELOG.md` and README have it, no zip for it yet, runs `npm test`,
  writes `release/tla-record-monitor-vX.Y.zip` (git-ignored) with `build.json` and `node_modules`; `check`),
  `post-plan.js` (Part 7, above), mock devices and their configs (`mock-config.json` 3 decks, `mock-config-16.json` 16
  decks, `mock-config-tsl.json` and `mock-config-atem.json` the 3 decks on the mock TSL switcher
  and mock ATEM; mock output goes to `tools/mock-edl/`),
  `check-edl.js`, which checks a show's .txt and .edl against each other (read-only), and
  `replay-tally.js`, which plays a `--debug` tally capture back into a monitor with its timing (it
  acts as vMix or the ATEM, or sends the TSL packets).
- `package.json` / `package-lock.json`: the one dependency, `atem-connection` pinned to 3.11.1 (and
  what it pulls in, 27 packages). `node_modules/` is git-ignored; the release zip ships it (`npm ci`
  rebuilds it from the lock file). Its native part (`@julusian/freetype2`, used only for ATEM
  graphics we never touch) has prebuilt Windows binaries, so no compiler is needed.
- Written next to the config with `--debug`: `captures/` (git-ignored).

## Conventions

- **No npm dependencies**, except the ATEM library (`atem-connection`, exact version in
  `package.json`, item 4a). Plain Node 18.15+. Load it only through `loadAtemLib()`, only when the
  switcher is an ATEM, so everything else runs without `node_modules`. A library update is a change
  to test like any other (mocks, then the real ATEM between shows).
- Device names, labels and anything from devices go through `esc()` before going into HTML.
- Every POST from a page sends `Content-Type: application/json` (the pages' `post()` helpers): the
  server refuses anything else.
- File-safe names use `safeName()`: anything outside `A–Z a–z 0–9 _ -` becomes `_`.
- Name limits: exFAT volume 11 characters, HFS+ 27; TASCAM file-name user word 31; HyperDeck record
  prefix 64 (ours, `NAME_MAX`). A name that doesn't fit is refused (`clipName()`, `nameProblem()`),
  never shortened.
- The user runs Windows. Give command-prompt instructions, not bash.
- After any change: `node --check server.js`, `npm test` (review 6.1: about three minutes; it needs the mock
  ports free, so not while `tools/mock-devices.js` runs), run demo mode, run against the mocks, and look at the
  pages. Use a headless browser for screenshots if one is installed; otherwise ask the user to look.
- Demo mode writes nothing but EDL logs and record reports (`reports-demo`): no `config.json`, `runtime-state.json` or profiles, and its
  logs go to `edl-demo` next to the config. Still run it with a config file in another folder (a copy
  of `config.example.json` in a temp folder) so the real one isn't even read.
- `config.json` is written only through `writeConfig()`. Settings changes go through
  `saveSettings()`, so they're validated, planned and confirmed the same way from every page.
- The Settings Test button stays read-only: never a record, stop or format, and never a second
  connection to an address the monitor already holds (the TASCAM takes one session).
- EDL files are written only through `LogFile`. Nothing that can throw may run in the cut path
  (`setPicture()` → `edl.onPicture()`, for every switcher): an exception there stops the whole
  server mid-show. The TSL and ATEM handlers (UDP and TCP data, the ATEM library's events) run
  inside try/catch (`safe()`), so bad data from those switchers is logged, never fatal.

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
- TSL: written from the TSL UMD 3.1 and 5.0 documents, not from a capture. Open: which 3.1 tally
  bit (or 5.0 side and colour) a real Carbonite uses for program; whether it sends program tally for
  keys and both sides of a dissolve as assumed; its 5.0 screen and index numbering; its refresh rate;
  that the picture rules give the operator's cuts on a real show, dissolves and boxes included (a
  `--debug` capture plus the operator's cut list, replayed with `tools/replay-tally.js`).
- ATEM: the library is real (atem-connection 3.11.1) but has only talked to the mock ATEM here,
  which speaks protocol 2.30 (firmware 8.1.1 era) as the library does. Open: a real ATEM's state for
  transitions (preview input while `inTransition`), re-entry and SuperSource; key and DSK
  `onAir`; the connection count with ATEM Software Control and Companion connected; staying
  connected through a full show; the library loading on the Windows show PC from the zip's
  `node_modules`; Windows Firewall letting the replies in.
- Windows start-up (item 5): the .lnk files from `--shortcut` were checked with two independent
  parsers (LnkParse3, pylnk3), not on Windows. Open: that Windows opens them, Smart App Control lets
  them run, the folders found are right (OneDrive desktops too), the Startup one starts the monitor at
  sign-in, and closing the window with its X finishes the EDL.
- Line TC (item 5): the wait at start and counting on through a dropout were tested with mock decks
  that keep recording while off the network. Open: the same on a real deck (unplug its cable), and
  how a real deck's timecode compares with the count when it's back.
- Codec (item 8): written from Blackmagic's HyperDeck Ethernet Protocol (December 2024). Open: the
  `file format` names a real deck reports and takes, its replies when it refuses one (while recording,
  or a codec its model or video format can't take), and whether and how long it restarts (`213`).
- ISO decks (item 6): the same for an ISO deck on air; what timecode a stopped HyperDeck reports; for
  the timecode check, how far apart real decks on one looped timecode read (the 10-frame margin), and
  that a pulled timecode cable mid-chain shows up.
- Video input (review 3.1): written from the protocol document. Open: that a real deck sends
  `input video format: none` with no input (the exact field and value), the `video format` names, and
  what a deck does when its input goes while recording.
- Deck setup (review 3.2): the `configuration` field names and values a real deck reports (video input,
  audio input, audio input channels, timecode input, record prefix).
- Alarm webhook (review 3.5): tested with a receiver on this PC only. Open: a real chat channel's webhook
  (Slack takes `text`), and how the show network's firewall treats an outgoing post.
- Record report (review 3.3): `clips get` on the decks in use (the reply's layout, names with spaces, which
  drive it lists, how long it takes with 100+ clips), and whether a deck lists the clip it's recording.

Confirmed on the real kit: the HyperDecks connect and report status; the TASCAM originally
disconnected repeatedly (fixed in v2.1 by the login sequence above, but not yet re-confirmed).

## Known limits being fixed in v3

See `NEXT_VERSION.md`. Item 1 (EDL past 999 cuts, and past midnight) is done in code; its
Resolve and Premiere import checks on the real kit are still open. Item 2 (Settings page) is done
in code; its checks on the real kit (Test and live apply against the real decks, TASCAM and vMix,
between shows) are still open. Item 3 (drive names, load check) is done in code; its real-kit checks
(11-character exFAT names kept, HFS+ on USB and card slots, read-back timing) are still open.
Item 4 (EDL from vMix, TSL or ATEM) is done in code; its real-kit checks (a Carbonite capture against
the operator's cut list, and a test show on a real ATEM alongside Software Control and Companion)
are still open. Item 5 (version, name limits, Windows shortcuts, Stop + EDL wording, line TC when
its deck isn't reporting) is done in code. Item 6 (ISO decks not reporting or not recording at a cut,
and the timecode check) is done in code. Item 8 (the HyperDeck recording codec: shown, changed from the
Control page, and the codec check) is done in code. Every check still open on the real kit, for all six items and
from v2, is in `REAL_KIT_CHECKS.md`.
