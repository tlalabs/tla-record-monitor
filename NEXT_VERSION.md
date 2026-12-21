# TLA Record Monitor (WPT Record Monitor until 3.4) — changes for v3

Written for version 2.4. Now 4.0.1: items 1–6 and 8 are done in code (7 is the review fixes, one at a time; 3.4 added review 6.1, 6.2 (first part), 6.4, 8.1 and 8.2: the product is now TLA Record Monitor, and WPT is a theme; 3.5 adds 3.3, the record report, and 3.5, /api/health and the alarm webhook; 3.6 adds 4.3 and 4.4, the record day and bypass notes, 5.4, the wall mode, 5.6 and 5.7, Setup and the transport bar on the Control page, and Part 7, the plan helper; 4.0 adds 4.5, bulk edits in Settings, 5.5, Bypass on touch screens, 5.10, Settings sections, 5.11, the program tile, and 6.6, tools/release.js and CHANGELOG.md; 4.0.1 adds 6.7, the smaller notes), and every check still to do on the
real kit is in `REAL_KIT_CHECKS.md`. Items are in priority order. Each has the problem, the change, and
how to check it's done.

Ground rules for every change:
- Test against real hardware on the show network between shows, with blank media in the decks.
  Nothing on this list should be tested during a show.
- Keep the server dependency-free (plain Node 18+) unless there's a strong reason not to. The one
  planned exception is the ATEM library in item 4.
- Put the project under git before starting, and commit after each item.

---

## 1. EDL must handle 1,000–2,500+ cuts (bug, do first)

**Problem**
- The Control page's recent-cuts list cuts off the event number past 999 (the column is 34 px wide).
- The CMX 3600 `.edl` writer formats event numbers as three digits (`pad(i + 1, 3)` in `writeCmx`).
  Event 1000 breaks the fixed-column layout CMX 3600 depends on, so an NLE may reject or misread the file.
- `writeCmx` rewrites the whole `.edl` on every cut. That's fine at 2,500 events, but it shouldn't keep growing.
- The `.txt` log pads event numbers to 3 digits, so columns misalign after 999.

**Change**
- **Split the CMX output every 999 events:** `SHOW_date_time_part01.edl`, `_part02.edl`, …, each
  numbered 001–999 and each a complete, importable EDL. Record timecode carries on across parts, so the
  parts line up on one timeline in the NLE.
- Add a setting for "single file, 4-digit event numbers" for NLEs known to accept it. Default off.
- Only rewrite the current part file on each cut. Finished parts are written once and left alone.
- `.txt` log and server log: pad event numbers to 4 digits (5 once a show passes 9,999).
- Control page: widen the event-number column to fit 5 digits. Show the cut count in full everywhere:
  the button, the monitor's EDL pill, the file list.
- File list: group a show's `.txt` and all of its `.edl` parts together. Add a "download all" (zip or
  one-click per show).

**Done when:** a simulated 3,000-cut log produces a correct `.txt` and four `.edl` parts that each import
into Resolve and Premiere, and the page shows "3000" without clipping.

> **Decided:** one `.edl` file by default, carrying on past 999 cuts with 4-digit event numbers. The
> 999-event parts are an option, off by default (`edl.splitAt999`). Timecode may pass midnight: record
> timecode follows line timecode and carries on as 24:00:00:00 and up; `edl.recordStart` (for example
> `01:00:00:00`) starts the timeline at a fixed timecode instead, for NLEs that won't take 24-hour-plus
> timecode.
>
> **Done in code.** Still to check on the real kit: a 3,000-cut, past-midnight `.edl` imports into
> Resolve and Premiere (one file, and the parts option), and ISO clips recorded across midnight relink.

---

## 2. Settings page (no more editing config.json)

**Problem:** IP addresses, the TASCAM password, vMix host, frame rate and thresholds can only be changed
by editing `config.json` and restarting.

**Change:** add a third tab, **Monitor | Control | Settings**, with:

- **Devices table:** add, remove, reorder and edit each device's name, type (HyperDeck / TASCAM /
  REAPER), IP address, port, group, and type-specific fields (TASCAM password, REAPER record path,
  channels, sample rate, bit depth).
- **Test button** per device: connects once and reports OK, model and firmware, or the exact error.
- **Switcher / tally source:** type (vMix now, TSL later, see item 4), IP address, port.
- **Show:** title, show name, frame rate, drop frame (auto / on / off), EDL folder.
- **Alarms:** low and critical media minutes, stalled-timecode seconds, start armed.
- **Advanced:** poll intervals, timeout, HTTP port (change takes effect on restart; the page says so),
  allow format on/off.

Behaviour:
- **Save writes `config.json`** after validating it (unique IDs, valid IP and port, known type). Keep the
  previous file as `config.backup.json` before every save.
- **Changes apply live** without restarting the server. Only devices whose settings changed reconnect;
  everything else keeps polling. The EDL keeps logging through a settings save.
- **Refuse unsafe saves while the EDL is logging.** For example, removing a deck that's mapped to a vMix
  input mid-log asks for confirmation.
- Password fields are masked, with a show/hide toggle.
- **Show profiles:** Save As / Load / Export / Import, so each show's config can be kept and swapped
  ("WPT kit", "Other show with Carbonite"). Export and import as a .json download/upload.
- **Optional settings PIN:** anyone on the production network can reach these pages, so the Settings
  page (and Format) can sit behind a PIN set in the config. Off by default.
- Move deck names, source labels, vMix mappings and drive-name settings (item 3) into this page as well,
  so they're all in one place. They currently live in `runtime-state.json` and are only editable from
  the Control page; keep them editable there too.

**Done when:** a fresh install starts with no `config.json`, opens straight to Settings, and every
setting can be entered there with no file editing.

> **Done in code** (drive-name settings added with item 3). Tested on the mocks: a fresh install set up
> entirely from the page; live apply with only the changed device reconnecting; questions and
> refusals while logging, with the EDL logging through saves during 1,200 fast cuts; two screens
> editing at once; Test on every device type; PIN; profiles; a v2.4 `config.json` and
> `runtime-state.json` upgraded on first Save, then run again by v2.4 with names, labels and mapping
> intact; `config.json` unwritable (change stays live, warning, retry); Node 18.15.
> Still to check on the real kit, between shows: Test against each real HyperDeck, the TASCAM (its
> firmware-version reply, and that a Test while the monitor is logged in doesn't disturb it) and vMix;
> a Save that changes one deck's address leaves the others connected; the PIN prompt on the
> production PCs' browsers.

---

## 3. Drive names separate from deck names: `DCKXX_LOADX`

**Problem:** the format dialog builds drive names from the deck's display name, so names like
`DCK01_LOAD2` have to be typed by hand for every deck, every reload.

**How loads work on this show:** a load is a whole set of drives, one per deck. 16 drives go in as
Load 1, and the next 16 as Load 2. The load number belongs to the set, not to each deck, so every deck
in a reload gets the same load number.

**Change**
- Give each device a **drive ID** setting, separate from its display name. It defaults from the device's
  position (`hd01` → `01`), so HD 01 is `01` even after it's renamed "CAM 1 WIDE".
- **One show-wide load number**, not one per deck. It's remembered between restarts and set in the
  format dialog.
- **A drive name template for each filesystem**, set in Settings. The format dialog switches to the
  matching one when the filesystem changes:
  - **exFAT** (11-character limit): default `DCK{drive}_LOAD{load}`, giving `DCK01_LOAD1` (11).
  - **HFS+** (27-character limit): default `Deck{drive}_Load{load}`, giving `Deck01_Load1`.
  - Tokens: `{drive}` `{load}` `{slot}` `{show}` `{date}`.
- **Load is always a single digit, 1–9.** The Load box only accepts 1–9, so every name stays within the
  limit (`DCK16_LOAD9` is 11 characters) and no deck ever needs a shortened name.
- **Filesystem choice:** the dialog keeps both **exFAT** and **HFS+** and remembers the last one
  used, so whichever the show uses is pre-selected next time.
- **Format dialog:**
  - One **Load** box at the top, with +/- buttons, that applies to every selected deck. It's
    pre-filled with the next load: one higher than the last load formatted, wrapping from 9 back to 1.
  - Per-deck names fill in from the template and the Load box, and can still be edited one-off
    (for example, to replace a single failed drive within a load).
  - Show each name's length against the filesystem limit as you type, and warn whenever a name won't
    fit instead of silently cutting it.
  - **Load check:** read the load number from each drive's current volume name when it matches the
    template. If the drives in the selected decks show different loads (say 15 drives read
    `LOAD1` and one reads `LOAD2`), or the Load box is set to a load that's already in the decks, warn
    before formatting. That catches a drive from the wrong set, or formatting the wrong load.
- The clip-name template stays separate (`{show}_{deck}` from v2.4), so drives and files are named
  independently.

> **Decided:** exFAT drives are named `DCKXX_LOADX` (11 characters) with a single-digit load. HFS+ stays
> available, with longer names.
>
> Check on a real HyperDeck: that an 11-character exFAT name is accepted in full, and that HFS+
> formatting works on USB drives as well as card slots.

**Done when:** with Load 1 last formatted, selecting all 16 decks and pressing Format with exFAT
pre-fills `DCK01_LOAD2` … `DCK16_LOAD2` with no typing; switching to HFS+ changes them to
`Deck01_Load2` … `Deck16_Load2`; and one drive left from a different load triggers the warning.

> **Done in code.** Drive IDs (a Drive column on the Settings page, `hd07` → `07` by default, unique)
> and one template per filesystem in a new **Drive names** section, with a live example and the
> longest name at Load 9; Save refuses a template that can't fit. The format dialog has one Load box
> (1–9, − / +, starts one past the last load), the filesystem used last, names filled from the
> template with a counter, hand edits kept and marked (↺ resets), and Format greyed out for a name
> that's too long, empty or duplicated. Names are refused, never cut. The load check runs on the
> server and warns about mixed loads, drives already showing the Load box's load, and drives showing
> the load formatted last; Format needs "I've checked these drives" ticked, and the server refuses
> a format whose warnings weren't acknowledged (or changed since). Each name is read back after
> formatting, and a different name is shown in red. The last load, its time and filesystem are kept
> in `runtime-state.json`. The Control page shows "Drives: LOAD 2 on all 16", amber when mixed.
>
> Tested on 16 mock decks (`node tools/mock-devices.js --decks 16` with `tools/mock-config-16.json`):
> the "done when" above in a browser; a drive swapped after the check; a deck that shortens names
> (read-back in red); card slot and USB in one deck; HFS+ at 27 characters; the older-firmware
> deck's error; demo mode; Node 18.15; a v2.4 config upgraded and run again by v2.4.
>
> Still to check on the real kit, with blank drives: an 11-character exFAT name is kept in full and
> read back the same; HFS+ on a USB drive and on a card slot; the device names the decks report for
> USB drives; how soon after a format the deck reports the new volume name (the monitor waits up to
> 4 seconds before saying a name wasn't read back).

---

## 4. Switcher-independent EDL: vMix, Blackmagic ATEM, Ross Carbonite and other TSL switchers

**Problem:** the EDL only works with vMix.

**Change**
- Turn the vMix code into a general **tally source** with adapters. The EDL logic only consumes
  "source X went to program at time T" plus source names.
  - **vMix:** the existing TCP API on port 8099.
  - **TSL UMD 3.1 and 5.0** over UDP or TCP. The monitor listens and the switcher sends to it. This covers
    Carbonite (all models do 3.1; Ultra and Ultrix Carbonite also do 5.0), Acuity, Ultrix routed tally,
    and other switchers that output TSL.
  - **Blackmagic ATEM** over the network (see 4a below).
- **Mapping:** on the Control page, decks map to a source from whichever switcher is active (a vMix
  input, or a TSL ID). The dropdown shows the names the switcher sends, for example the Carbonite's
  16-character source names.
- **Program tally rules (TSL only):** TSL program tally is on for every source on air, including keys,
  DSKs, boxes and both sources during a dissolve. Settings:
  - **Only mapped sources count as cuts**, so a graphics key isn't logged as a camera change.
  - **Dissolves:** log the cut when the new source comes on (default), or when the old one goes off.
  - **Two or more cameras on air** (box or split): log all of them in the event, so the editor sees it
    was a multi-camera shot.
- **Routed sources through an Ultrix:** support listening to the Ultrix's routed-tally TSL output
  instead of the Carbonite's, so tally follows the camera, not the switcher input, if routes change
  during the show.
- **Debug view:** a live list of incoming tally messages (ID, name, program/preview), so mapping a new
  switcher takes minutes.

**Done when:** recorded TSL packets from a real Carbonite (captured with `--debug`) produce the same
EDL as the operator's actual cuts on a test show, including dissolves and a box effect.

> **Decided:** a box (two or more cameras on air) is one event: the first camera's deck is the reel,
> and a comment names the others with their timecode. When no mapped source is on air, the sources
> that are (graphics, VT, a camera with no ISO deck) are logged as a no-ISO event: reel AX, the
> source name as the clip name, "(no ISO recording)". Several unmapped sources together make one
> event. Keys never make an event.
>
> **Done in code** (TSL and the switcher layer). Settings → Switcher has the type (None, vMix, TSL,
> ATEM), each type's own settings, a read-only Test and a **live tally** list (every source the
> switcher reports, its PGM/PVW lamps, and the last 30 changes), which is the debug view. Each deck
> has one mapping per switcher type (`vmixInput`, `tslSource`, `atemInput`), so changing switcher
> doesn't lose the others. TSL: the monitor listens for 3.1 and 5.0 on UDP and TCP on one port
> (default 40001); 3.1 program tally bit 1–4; 5.0 side and colour; **Only from** (one or more sender
> addresses, e.g. the Ultrix's routed tally instead of the Carbonite's); **Longest dissolve** (default
> 5 s: two cameras together for longer are a box, logged from when the second came on); mix logged
> at start (default) or end; anything on air under 2 frames is ignored. `--debug` saves the switcher's
> tally to `captures\`, and `tools/replay-tally.js` replays it into a monitor with its timing.
>
> Tested on the mock TSL switcher (3.1 over UDP and TCP, 5.0 over UDP and TCP, both mix timings, a
> box forming and ending, no-ISO graphics and two unmapped sources together, keys, the program tally
> bit changed while logging, a sender filter, garbage data, a `--debug` capture replayed to the same
> cuts in the same order), in demo mode, on Node 18.15, and with vMix unchanged against its old tests.
>
> Still to check on the real kit, between shows: which 3.1 tally bit the Carbonite uses for program,
> and that it's on for keys and both sides of a dissolve as the TSL documents suggest (the live tally
> list shows this in a minute); a `--debug` capture of a test show compared with the operator's cut
> list, dissolves and a box included; the Ultrix's routed tally through **Only from**; Windows
> Firewall letting the tally in (the monitor's Test says when nothing arrives).


### 4a. ATEM adapter

**Connection**
- Use the open-source **`atem-connection`** library (npm, from the Sofie TV automation project) instead
  of writing the ATEM protocol from scratch. Blackmagic's control protocol isn't published, and this
  library is widely used and tested across ATEM models. Pin the exact version in `package.json`, and
  ship `node_modules` (or run `npm install` once) so the show PC doesn't need internet access.
- **Network only.** The library doesn't support USB control, so the ATEM needs an IP address on the
  show network.
- **Firmware:** new ATEM firmware sometimes needs a library update. Note the ATEM firmware the kit
  was tested on, and re-test after any ATEM update.
- **Connection count:** ATEMs accept a limited number of simultaneous network control connections.
  The monitor uses one, alongside ATEM Software Control, Companion and any hardware panel. Test on
  each model with everything else connected, and show a clear "ATEM refused connection" error.
- Settings: switcher type **ATEM**, IP address, and which **M/E is program** (default M/E 1).

**What it reads**
- **Program input per M/E directly.** Unlike TSL, the ATEM reports which input is on the program bus,
  just as vMix reports its active input. Keys, DSKs and supersources don't look like cuts, so the
  "only mapped sources count" rule isn't needed for basic cuts.
- **Input names:** the ATEM's long names go in the mapping dropdown and the EDL, and short names where
  space is tight.
- **M/E re-entry:** on bigger ATEMs, if the program M/E has another M/E's output on it, follow it
  through and log that M/E's program input (setting, default on). Otherwise the EDL would just say
  "M/E 2".
- **SuperSource / box effects:** if SuperSource is on program, log the cameras in its boxes as a
  multi-camera event, the same as the TSL "two or more cameras on air" rule.
- **Transitions:** during a mix or wipe, the ATEM only changes the program input when the transition
  finishes. Use the transition-in-progress state to log the cut **when the transition starts** (the
  incoming source is the preview input at that moment), with the same start/end setting as TSL. Default:
  at the start.
- **Keys and DSKs (optional, off by default):** log when an upstream key or DSK goes on or off air as a
  comment line in the `.txt` log, for example "DSK1 on: Lower Third". These are not cuts and never go
  into the `.edl`.

**Mapping:** decks map to ATEM inputs (Camera 1–40, plus media players and others) by name, from the
same Control page dropdown used for vMix and TSL.

**Demo mode:** add a simulated ATEM that cuts, dissolves and uses a key, so the logic can be checked
without a switcher.

**Done when:**
- A test show on a real ATEM produces a `.txt` and `.edl` that match the operator's cuts, including
  cuts, mixes (logged at transition start), a key on and off, and M/E re-entry if the model has a
  second M/E.
- The monitor stays connected for a full show alongside ATEM Software Control and Companion.

> **Done in code.** `atem-connection` 3.11.1 (exact pin, 27 packages with what it needs, MIT
> licensed), loaded only when the switcher is an ATEM; the release zip ships `node_modules`, so the
> show PC needs no internet. Read-only: the monitor never sends the ATEM a command. Settings: IP
> address, port (always 9910), program M/E (1–4), re-entry (on), SuperSource as a box (on), key
> comments (off), mix logged at start (default) or end, and a Test that reports the model, protocol
> version, M/E count and what's on program. A cut is logged when the program input changes; a mix,
> dip, wipe or DVE when it starts (the incoming source is the preview input), or with timing at
> "end" when program changes at its end; a source on program for under 2 frames is ignored. Input
> names are the ATEM's long names; the mapping list shows cameras, black, bars, colours, media
> players and SuperSource (Black can't be mapped). Re-entry follows another M/E's program on the
> program M/E (and on through further M/Es); SuperSource is one event for the sources in its enabled
> boxes, first box as the reel. Key comments put `-- KEY  … KEY 1 on: GFX (ATEM input 9)` lines in
> the .txt only (DSKs only when the program M/E is M/E 1). A lost connection shows on the pages and
> reconnects on its own; an ATEM that never answers says "no answer from <address> (still trying)";
> no library in the folder says so in Settings instead of stopping the server. Demo mode has a
> simulated 2-M/E ATEM with cuts, mixes, a key, a DSK, graphics, replay, SuperSource and re-entry,
> and needs no library.
>
> Tested against a mock ATEM written for this (UDP, the protocol as the library speaks it): cuts;
> T-bar moves at both mix timings (logged when the T-bar starts to move; nothing for a T-bar moved
> and brought back at "end"); a source on program for under 2 frames; keys and DSKs; SuperSource,
> with its boxes changed on air; re-entry and a cut on the re-entered M/E; M/E 2 as program; an input
> renamed; a dropped and restored connection; bad data; an ATEM that doesn't answer; a missing
> library; Ctrl+C shutdown; a `--debug` capture replayed to the same cuts in the same order; and no
> command packet ever sent. Also in demo mode, and on Node 18.15.
>
> Still to check on the real kit, between shows: the library loading on the show PC from the zip;
> a test show on the real ATEM compared with the operator's cuts (cuts, mixes at their start, a key
> on and off, re-entry if it has a second M/E, SuperSource if used); the monitor staying connected
> for a full show alongside ATEM Software Control and Companion; the ATEM model and firmware it was
> tested on (re-test after any ATEM update); Windows Firewall (allow Node.js on the show network
> the first time Windows asks).
---

## 5. Smaller fixes and polish

- **Show the version** in the page header and server startup line.
- **Name-length warnings everywhere they apply:** the TASCAM's 31-character file name limit (show it in
  Name clips before applying), exFAT 11 / HFS+ 27 for drives.
- **Easier start-up on Windows.** Double-clicking `server.js` opens Windows Script Host, and Smart App
  Control blocks unsigned `.bat` launchers. Investigate a signed launcher, a Windows service, or a
  Start-menu shortcut that runs `node server.js` in the right folder.
- **Real-hardware checks still outstanding** from v2:
  - TASCAM DA-6400 login sequence (`--debug` traffic) and whether it allows more than one control session.
  - The exact device names HyperDecks report for USB drives (`external drive list`), including names with
    spaces, and that `format: device:` works with them.
  - That the HyperDeck format token reply matches the parser.
  - vMix ACTS vs XMLTEXT polling: check no cuts are missed or doubled on a fast-cut test.
- **Stop + EDL with nothing selected:** confirm the wording makes clear only the EDL is being closed.

> **Decisions:** version label 3.0; the Windows start-up is a shortcut the monitor makes itself
> (`--shortcut`, `--startup`), plus steps for making one by hand; line TC when its deck isn't reporting
> was added to this item (5f); one between-shows checklist, `REAL_KIT_CHECKS.md`.
>
> **Done in code.**
> - **Version** 3.0 on every page next to the title, in the server window's title bar and first
>   line, at the top of each EDL .txt (`Logged by WPT Record Monitor 3.0`), and in Settings →
>   Advanced with the Node.js and ATEM library versions; `package.json` says 3.0.0.
> - **Name limits:** Name clips shows each device's full name with a counter (TASCAM 31, HyperDeck
>   prefix 64, our own limit); too long is red with the reason, and Apply is greyed out. The server
>   refuses a name that's too long rather than cutting it (the other devices in the same command are
>   still named). Renaming a deck on the Control page shows its EDL reel name, and asks first if it
>   would be the same as another deck's. Drive names were done in item 3.
> - **Start-up on Windows:** `node server.js --shortcut [config]` makes desktop and Start menu
>   shortcuts, and `--startup` one in the Startup folder. Each opens a command prompt running node.exe
>   with the full paths (cmd /k: it stays open after the monitor stops, so messages can be read). The
>   .lnk is written by the monitor itself, on the PC: nothing downloaded for Smart App Control to
>   block, and no PowerShell (which may be locked down where Smart App Control is on). Each shortcut
>   gives Windows two ways to the program: the full path as an ID list (what Windows uses first) and
>   the path from the shortcut's own folder (what it falls back on if the ID list doesn't lead there).
>   Not chosen: a Windows service (needs a third-party wrapper Smart App Control would block, and
>   hides the window and Ctrl+C) or a signed launcher (needs a paid certificate). Closing the server
>   window with its X now shuts down cleanly, like Ctrl+C.
> - **Stop + EDL** says what stops and what keeps recording. With nothing selected: "No devices are
>   selected, so only the EDL log closes: nothing stops recording", and which decks keep recording.
> - **Line TC (5f):** starting to log while the chosen line TC deck isn't reporting waits up to 5 s
>   for it, then stamps the cuts at the moments they happened (so the first cut and the .edl's frame
>   mode come from the deck, not the PC clock). A deck that drops off while logging is counted on from
>   its last reading, the way a timecode reader freewheels, instead of jumping to the PC clock; when
>   it's back, the .txt says whether it matched. Not reporting after 5 s: the PC clock, until it
>   reports. Those cuts are marked in the .txt with a `-- LINE TC` line at each change, the Control
>   page warns and shows their line TC in amber, and the monitor's EDL pill turns amber.
>
> Tested against the mocks, on Node 22 and 18.15: the version everywhere; names of 31/32 (TASCAM) and
> 64/65 (HyperDeck) characters, an empty one, and nothing sent for a refused name; the Name clips and
> rename dialogs and the Stop + EDL questions in a browser; logging started as the server starts
> (waited 4.3 s, first cut at the press with the deck's timecode, NDF .edl); a 5 s dropout of a
> recording deck (counted on, matched within 2 frames when back, `check-edl` passes); a deck gone
> longer than the wait (PC clock, marked, then the deck); the warnings in a browser; the .lnk files
> read back by two independent parsers (LnkParse3 and pylnk3), the relative path included (desktop,
> Start menu, same folder, drive root; none for a desktop on another drive or a network share);
> `--shortcut` refusing on a non-Windows PC without starting anything; a clean finish on SIGHUP.
>
> Still to check on the real kit, between shows: the shortcuts on Windows with Smart App Control (they
> open, aren't blocked, land in the right folders, and the Startup one starts the monitor at sign-in);
> closing the window with its X; a 31-character name on the real TASCAM; a line TC deck unplugged for
> 10 s while recording. All in `REAL_KIT_CHECKS.md`, with the v2 checks above.

---

## 6. ISO decks not reporting or not recording at a cut (added after item 5)

Since v2.4, a deck mapped to the camera on air that wasn't reporting at a cut got its reel in the .edl
with the line timecode (or the timeline position) as its source timecode, and the .txt called it
"NOT RECORDING" even if it was still recording. A connected deck that was stopped got its reel at
whatever timecode it was parked on. Either can link the wrong footage in the edit, or none, with nothing
in the .edl to say so.

The kit: HD 01 is fed timecode from a generator, looped through to each deck in turn, and HD 01 is the
line TC deck. So the decks should all read the same timecode, but only while every link holds.

> **Decisions:** (1) a deck that's connected but stopped is a gap in the .edl (AX) naming it; (2) a deck
> off the network with nothing to count from is a gap too, marked "offline, not checked"; (3) a
> timecode check of every recording deck against the line TC deck, a Settings switch, on by default;
> (4) the version stays 3.0.
>
> **Done in code.**
> - **Each deck on air at a cut is one of:** recording (its timecode, as before); **off the network
>   while recording** (it was recording at its last reading, in this log): its timecode is counted on
>   from that reading, as line TC is (item 5f), marked `HD 07 (OFFLINE: TC counted on)` in the .txt and
>   with an `ISO TC COUNTED ON` comment in the .edl; **connected but stopped**: `HD 07 (NOT RECORDING)`;
>   **off the network with nothing to count from** (stopped when it dropped, or no reading in this
>   log): `HD 07 (OFFLINE)`.
> - **The reel** is the first deck on air that was recording or counted on (a second deck on the same
>   camera now takes over if the first isn't recording). With none, the event is a gap: AX, clip name
>   `CAM 2 - HD 07 NOT RECORDING` (or `OFFLINE`), comment `(no ISO: HD 07 was not recording)` /
>   `(no ISO: HD 07 was off the network, not checked)`. Line TC or the timeline position is never used
>   as a deck's source timecode any more, so a fixed timeline start and midnight no longer matter here.
> - **`-- ISO TC` lines in the .txt:** the first cut to a deck being counted on ("its timecode is counted
>   on from its last reading (11:00:06:26 at 20:38:07)"); when it's back, whether its timecode matched
>   the count ("they match", or how far out), or that it came back stopped (its counted cuts may not
>   have been recorded); at Stop, any deck still gone ("counted on, not checked").
> - **Start of logging:** cuts wait up to 5 s for decks still connecting after the monitor started (as
>   for the line TC deck), so they aren't logged as OFFLINE while connecting. A deck that's really off
>   (refused, timed out) doesn't hold anything up.
> - **Control page:** a counted cut's deck timecode in amber with a `*`; a gap says `HD 07 NOT
>   RECORDING` / `OFFLINE` in amber; an **ISO TC COUNTED ON** box while a deck is being counted on.
>   While logging waits for decks: **WAITING FOR DECKS** (the monitor's EDL pill says the same).
> - **Timecode check:** every second, each recording HyperDeck is compared with the line TC deck (both
>   recording, same frame mode). More than 10 frames apart twice running: its tile turns amber with
>   `TC +5 s 12 fr vs HD 01`, the Control page shows a **TIMECODE CHECK** box with both timecodes, and the
>   .txt gets a `-- TC CHECK` line (when it goes out, if it moves, when it matches again; and at the
>   start and Stop of a log for a deck out or not checked since it was out). "Matches" is written only
>   after a real comparison within the margin: if an out deck stops being comparable (it or the line TC
>   deck stops or drops off, the check is switched off, no line TC deck), the line says why and that it
>   hasn't been checked since, with its last offset, and the tile warning clears (review item 1.1).
>   Settings → Alarms → **Timecode check** (`warnings.tcCheck`,
>   on by default; it changes while logging). The 10 frames is to be confirmed against how much real
>   HyperDecks' reported timecode jitters.
> - `tools/check-edl.js` knows the gap events and the counted cuts, and still reads logs from before.
> - Mocks: `MOCKDROP 8000 STOP` (the deck also stops recording while it's gone) and `MOCKTC <tc>`
>   (jump a deck's timecode).
>
> Tested against the mocks, on Node 22 and 18.15: a deck dropping off while recording and back
> (counted on, matched to the frame), dropping off and stopping (back stopped: the warning line),
> stopped (gap), off while stopped (gap), a box with one camera counted on (the other's reel, the
> counted one in the comment), Stop while a deck is gone, logging started as the server starts (waits
> for the decks, no cut logged OFFLINE); the timecode check (30 s out, back, 6 frames within, switched
> off and on in Settings, the line TC deck stopped; and, while HD 02 is an hour out, HD 02 stopped,
HD 01 stopped, HD 02 off the network, the check switched off and no line TC deck: no "matches" line
until HD 02 is put back on HD 01's timecode); the pages in a browser; `check-edl` on each log;
> the full regression.
>
> Still to check on the real kit, between shows: an ISO deck's network cable unplugged for 10 s while
> it's recording and on air (counted on, "they match" when it's back, and the shot conforms in the
> edit); what a stopped HyperDeck reports as timecode; the timecode check with one deck's timecode
> cable pulled mid-chain, and how far apart real decks' readings drift with the loop intact. All in
> `REAL_KIT_CHECKS.md`.

---

## 7. Fixes from the review of 3.0 (added after item 6, one at a time)

> **1.1 (done):** the timecode check said "matches again" when it had only stopped checking. See item 6.
>
> **2.1 (done): commands only from the monitor's own pages.** Every POST is refused if a browser says
> it came from another web site (`Origin` not this monitor, or `Sec-Fetch-Site` other than
> `same-origin` / `none`: 403), or if it isn't `Content-Type: application/json` (415). Each refusal is
> logged in the server window, once a minute per kind. The three pages send JSON. Control and Settings
> can't be framed by another site (`frame-ancestors 'self'`); the monitor page still can. Every page and
> API answer has `X-Content-Type-Options: nosniff`. Scripts (no Origin) keep working with JSON.
> Tested against the mocks, on Node 18.15: each header case, the review's curl Stop to HD 01 (403, HD 01
> kept recording), and in Chromium a page on another site trying a no-cors fetch, a JSON fetch and a
> plain form (the show stayed disarmed), framing Control (blocked) and the monitor (shown); the full
> regression, whose browser tests press the buttons on all three pages.
> Still to check on the show PC: the pages from another screen on the show network, by the PC's name
> and by its IP address (both must still work), in `REAL_KIT_CHECKS.md`.
>
> **2.5 (done): survive a crash, and say so.** An error nothing caught is written (with its stack) to
> the server window and `monitor-crash.log`, unsaved EDL text is rescued, and the monitor exits with
> code 1, never carrying on in an unknown state. `--keep-running` (now in the shortcuts) starts it
> again 2 s after an unexpected exit, saying so; not after Ctrl+C or the window's X, nor for a
> problem to fix first (exit 2: no config, port in use), and it gives up after 3 quick failures in a
> row. While logging, `runtime-state.json` notes the log; back within 5 minutes, it carries on in
> the same files: a `-- RESTART` line in the .txt with the time nothing was logged, and the shot on air
> when it stopped runs on to the next cut in the .edl, with a comment. Back later, the Control page
> asks: carry on, or close that log (its last cut ends when the monitor stopped). If the files don't
> match the note, it won't carry on. The README says what a dead monitor does and doesn't mean.
> Tested against the mocks, with the monitor on Node 18.15: killed hard mid-log under
> `--keep-running` (back in about 2 s, same files, check-edl passes); an uncaught error (exit 1, the
> log, carried on when started by hand); back after 10 minutes (the Control page's Carry on in a
> browser; Close that log); files not matching; Start logging with one left open; Ctrl+C (exit 0, not
> restarted); port in use (exit 2, not restarted); crashing at start-up (given up after 3).
> Still to check on the show PC: the shortcut's two processes, Ctrl+C and the window's X with them,
> and `taskkill /f` on the monitor's process mid-log (in `REAL_KIT_CHECKS.md`).
>
> **5.1 (done): the monitor page updates in place.** It rebuilt every tile four times a second, so an
> alarm tile never flashed (its 1 s flash restarted before its second half), the Bypass button was
> replaced under the pointer, and nothing could be selected. The tiles are now built once per device
> list and only what changed is written; the banner and the pills the same. Measured as the review did
> (demo mode, a deck stopped while armed, the tile's background every 100 ms for 3 s): before, one
> colour; now two, as for the banner. Also tested in Chromium: the tile, its Bypass button and a REC
> badge stay the same elements; selected text stays selected; Bypass and Restore with the pointer on
> the tile; a rename and Record show on the same tile; a deck removed in Settings rebuilds the tiles;
> the full regression.
>
> **1.7 (done): a new version for every build, and a build id.** The user: never two builds with the
> same version number. This is **3.1** (it carries 1.1, 2.1, 2.5, 5.1 and item 8, and the EDL files
> changed: `-- TC CHECK` wording, `-- RESTART` lines). From now on every release zip gets its own
> number. Each also says which build it is: `build.json`, written into the zip when it's made, holds
> the commit and its date, and the monitor shows `build a6dbe33 2026-12-20` beside the version in the
> server window's first line, at the top of each .txt (`Logged by WPT Record Monitor 3.1 (build …)`),
> in Settings → Advanced, in `monitor-crash.log`, and as the tooltip on each page's version. Run from a
> git checkout it says `dev build` and the commit; from anything else, `build unknown`.
> Tested: the version and build on the pages, Settings, the first line and the .txt header; build.json
> read from an unzipped release on Node 18.15; the commit read from a checkout with loose and packed
> refs; a build.json with nonsense in it ignored.
>
> **3.2** (the second release with review fixes) carries 2.2, 5.2, 5.8, 4.2, 6.5 and 4.4's first half.
>
> **2.2 (done): a log on disk, with who did it.** Everything the server window shows also goes to
> `logs\monitor_<date>.log` next to the config (a new file each day; each line with the date and the
> time to the millisecond). Written in the background and never able to stop the monitor: if the
> file can't be written (disk full, folder read-only) the lines wait in memory and it tries again
> every 3 s, saying so once. Ctrl+C, the window's X and a crash write what's left first. Not in demo
> mode. Each action says where it came from: `(from this PC)` or the other screen's address, for
> commands (and each deck's result), Arm, Bypass and Restore, Start and Stop logging (with the cut
> count), the line TC deck and offset, renames, labels, mapping, the show name, settings saves,
> profiles and the PIN. Alarm changes go in once a second, devices that change together on one line
> (`STATUS HD 02: ALARM, OFFLINE (was OK)`, then `STATUS HD 02: OK (was ALARM, OFFLINE)`); a warning
> has to last two seconds (so the second after Record before the timecode moves isn't a line), and
> nothing for the first 10 s after start. The Control page's new **Activity · all screens** list shows
> the same actions and alarm changes, from every screen, newest first (`GET /api/log?n=100`, or
> `?since=` for the newer ones). The TASCAM password never goes in: `--debug` now shows its login as
> `••••`. The window also says when the monitor shuts down and why.
> Tested against the mocks, on Node 18.15: a session (arm, record, Start logging, HD 02 dropped and
> back, stop, Stop logging, format) and then bypass, rename, label, mapping, show name, offset and a
> TASCAM record from a second address, and a settings save: the file tells it in order with the
> addresses, and both addresses get the same Activity list; the password nowhere with `--debug`; a
> log folder that can't be written (warned once, then caught up with nothing lost); Ctrl+C; demo mode
> (no file). Still to check on the show PC: the file appears next to `config.json`, and an action from
> another screen shows that screen's address (in `REAL_KIT_CHECKS.md`).
>
> **5.2 (done): a tile never cuts the device name.** On a narrow screen a stopped deck's tile showed
> `HD…` beside its STOPPED badge, just when it mattered. Now the badge sits beside the name only when
> the whole name fits there; otherwise it drops under the name, which wraps between words (a single
> word wider than the tile breaks rather than being cut). The switcher tag (V3) follows the last word.
> Tested in Chromium, demo mode, with a stopped `CAM 12 WIDE ANGLE` and `HD03WIDEANGLECAMERALEFT` at
> 360, 700, 1100, 1500 and 1920 pixels wide: no tile's name cut or covered by its badge.
>
> **5.8 (done): the Format dialog shows the warning and hides the noise.** With every device selected
> mid-show it listed a "recording — skipped" row for each rolling deck and pushed the load check's tick
> box below the fold. Now devices that can't be formatted (recording, offline, no media) are counted
> and named in the box at the top ("Left out: 14 recording, 1 offline"), the load check sits above the
> drive rows, and a line beside Format says what it will do ("Erases 2 drives on 2 devices (exFAT,
> Load 1)") or the one thing in its way (tick a drive, fix a name, tick the load check, type FORMAT).
> A long device name wraps in the drive list rather than running over the drive. Nothing changed on
> the server: every check is still there, in the same order.
> Tested in Chromium, demo mode, all selected with two decks stopped: the count, only the two decks
> listed, the check above the rows and in view, each message in turn, Format enabled only at the end;
> everything left out; and the item 3 Format test against 16 mock decks (unchanged, all passed).
>
> **4.2 (done): Loads, the number of drive sets the show carries.** Settings → Drive names → **Loads**
> (1 to 9, default 9, so nothing changes until it's set). With 3, the Format dialog offers Load 2 after
> Load 1, Load 3 after 2, and Load 1 after 3; − and + go round 1 to 3; a higher load is refused by the
> dialog and by the server's load check ("this show carries 3 sets of drives"). The templates are
> checked at the highest load in use, and the Settings preview shows that load. Lowering it after a
> higher load was formatted just starts again at Load 1.
> Tested against the mocks on Node 18.15 (the API: the setting saved and refused out of range, Format
> refused at Load 4) and in Chromium (the dialog's next load, − and + wrapping, the Settings field and
> preview); the full regression.
>
> **6.5 (done): a wrong request is answered as wrong.** A body that isn't a JSON object was read as
> `{}`, so a mangled command ran as a command with no options: now 400 (not valid JSON) or 413 (over
> 2 MB). A command's unknown devices are listed in its results as `no such device` (they were dropped
> without a word); `targets` that isn't a list is a 400. Arm needs `true` or `false` (400 otherwise),
> Bypass a device that exists (404 otherwise, and nothing stored), the show name a `showName`; each
> answers with the new state. The pages send what they always did, so nothing changes for them.
> Tested against the mocks on Node 18.15: each case (a cut-off Record didn't record, 2.1 MB refused
> and the show name kept, an unknown and a null target reported, the monitor still running), and the
> suites that drive these endpoints (2.1's origin checks, 2.2's log, the switchers).
>
> **4.4, first half (done): a bypass can't hide behind an alarm.** The monitor banner showed how many
> devices were bypassed only when everything was fine. Now every state (disarmed, alarm, check, all
> recording) has `1 BYPASSED: HD 02` at its right, with the names up to three (`5 BYPASSED` beyond
> that, all of them in its tooltip). Still to do (later in the list): a note on a bypass ("spare, no
> drive") and asking about bypasses at "New day" (4.3).
> Tested in Chromium against the mocks: each state with one bypassed deck, three by name, none, and a
> phone-width page.
>
> **1.2–1.6 (done): a smarter timecode check.**
> - **1.2, no line TC deck chosen:** the check used to do nothing. Now the decks are checked against
>   each other: more than half within 10 frames of each other are taken as right, and a deck away
>   from them shows `TC +30 s vs others`. With no majority (two decks apart, or three all different),
>   every deck shows **TC DECKS DIFFER**, logged once.
> - **1.3, the line TC deck is the one that's wrong:** with at least 2 other decks agreeing among
>   themselves (more than half) and the line TC deck away from them, the line TC deck is flagged
>   (`TC −30 min vs the other 3`), not all the others, and the Control page says the line TC deck is
>   the one that disagrees. The others are compared with each other meanwhile.
> - **1.4, the TASCAM:** its timecode is checked like a HyperDeck's. REAPER isn't (its position isn't
>   timecode); the Control page says so.
> - **1.5, drop frame:** a HyperDeck reporting drop frame (`;`) while most decks are non-drop (or the
>   other way round) shows `TC DROP FRAME (HD 01 is non-drop)`, logged on change. It was only
>   left unchecked before.
> - **1.6, the spread:** the Devices heading on the Control page reads *TC check: 3 decks agree with
>   HD 01 (line TC) · spread 2 fr (most 4 fr while recording)*, amber when something's out. On a
>   real show this says how close to the 10-frame margin the decks run.
> - Bypassed decks are left out of the check.
> - Mocks: the mock TASCAM reports record-run timecode, `MOCKSYNC` (every deck to one deck's
>   timecode), `MOCKDF 1|0` (drop frame), `MOCKNUDGE <frames>`.
> Tested against the mocks on Node 18.15: a new suite (24 checks: majority, no majority, three decks
> two-against-one, the odd line TC deck, the TASCAM out, drop frame, spread, bypassed deck left out,
> REAPER note), the timecode suites from item 6 (one case now expects TC DECKS DIFFER where it used
> to stay quiet), the EDL, log and Control page suites, and demo mode (17 decks agree).
> Still to check on the show PC: the TASCAM against the decks on one generator, a deck in drop frame,
> the spread on a real show, in `REAL_KIT_CHECKS.md`.
>
> **3.1 (done): video input present, and its format.** Each HyperDeck's `video format` and, on current
> firmware, `input video format` are read from `transport info` (already asked 4 times a second). With
> `input video format: none` the tile shows **NO INPUT** and **NO VIDEO INPUT**: an alarm while it
> records, amber while stopped; logged when it goes and comes back. The format (the input's, else the
> deck's own) is on the tile beside the codec and in a Video column on the Control page; a deck on
> another format from most shows `VIDEO 1080p25 vs 1080i59.94` (`VIDEO FORMATS DIFFER` with no single
> most), like the codec check. Settings → Alarms → **No video input** and **Video format check**, both on.
> The tile's format and codec chips drop under the source label when they don't fit beside it, so a
> camera name is never squeezed. Mock: `MOCKINPUT none` / `MOCKINPUT 1080p25`; the older-firmware mock
> deck doesn't report the input. Demo: HD 10 on 1080p59.94, HD 14 with no input.
> Tested against the mocks on Node 18.15: a new suite (25 checks: read at connect, older firmware,
> unplugged stopped and recording, back, another format, no single most, bypass, Settings off and on,
> a bad value refused, offline and back), the codec suite (the check was made shared), and the full
> regression; the pages in Chromium (demo, desktop and phone).
> Still to check on the show PC: the field names and values a real deck sends with and without an SDI
> input (`--debug` capture), and what it does when the input goes mid-record, in `REAL_KIT_CHECKS.md`.
>
> **3.2 (done): the deck setup check.** `configuration` (already read at connect and on the slow poll)
> now also gives each HyperDeck's video input, audio input, audio input channels, timecode input and
> record prefix. Settings → **House settings** (new section): codec, video input, audio input, audio
> channels and timecode input, each *Same as most decks* (default), *Don't check* (not for the codec,
> which has Alarms → Codec check), or a value. A deck that differs shows `TC IN internal vs external`,
> `VIDEO IN HDMI vs SDI`, `AUDIO IN XLR vs embedded`, `AUDIO CH 8 vs 16` (or `… DIFFERS` with no single
> most) in amber, logged once per change, and in the Control page's Video column. A house codec makes
> the codec check compare with it instead of the majority. A change on a deck's front panel is logged
> (`HD 03: timecode input is now internal (was external)`). Read-only: the only configuration the
> monitor ever writes is the record prefix you ask for (and the codec, from Codec…).
> The Clip name column now shows the record prefix read from the deck (read back straight after
> Name clips), amber when it isn't what the monitor last sent, with a log line.
> Mock: each deck reports those fields; `MOCKCONF timecode input: internal` (any field, the record
> prefix too) changes one as the front panel would. Demo: HD 06 on internal timecode.
> Tested against the mocks on Node 18.15: a new suite (27 checks: read at connect, a deck changed on
> the front panel, a house value, case, Don't check, back to most, no single most with a bypass, the
> house codec, wrong values refused, the prefix read back and changed on the deck, nothing but the
> prefix sent), a Chromium check of the Settings section and the Control page columns, and the full
> regression.
> Still to check on the show PC: the values a real deck reports for these fields (a `--debug` capture
> of `configuration`), in `REAL_KIT_CHECKS.md`.
>
> **3.4 (done): time recorded, and when the media runs out.** Each tile has a small line under Remain:
> `REC 1:23:45` (since Record, as the monitor saw it; `≥` when it was already recording when the
> monitor started, so at least that long; a dropout doesn't reset it) and `RUNS OUT 23:40` (by the show
> PC's clock, with "tomorrow" past midnight), plus a thin bar for the room left as a share of the most
> seen on those drives (it starts again on a fresh drive). With all well, the banner says
> `ALL 16 RECORDING · least room HD 12, 2h 41m (until 23:40)`; the Control page's Remain column adds
> `→ 23:40`.
> Tested against the mocks on Node 18.15: a new suite (12 checks: stopped, already recording at start,
> counted from Record, the run-out time, the least room, a dropout while recording, Stop and Record
> again, nothing recording), the monitor page suites, and the pages in Chromium (demo).
>
> **4.1 (done): the pre-roll check.** A "Ready to roll" strip at the top of the Control page's Devices
> section, worked out by the server (`ready` in the snapshot) so the page and Rec + EDL see the same
> list: offline, already recording, drives from more than one load, room under the low-media alarm,
> clip names not set or not carrying the show name (read from the deck where it reports it), no video
> input, set up differently (codec, video format, inputs, timecode mode), the switcher not connected,
> HyperDecks with no switcher source (the line TC deck aside), no line TC deck, disarmed. Bypassed
> devices are left out. Green when clear, ROLLING once everything records. Rec + EDL with open items
> asks once in an in-page question (the first use of 5.9's `ask()`: the page keeps updating behind it,
> Enter answers *Not yet*); it never blocks.
> Tested against the mocks on Node 18.15: a new suite (14 checks: each kind of item, the line TC deck
> unmapped, a bypassed device, recording and rolling) and a Chromium check (the strip, the question,
> Enter, live updates behind it, ready going straight through).
>
> **5.3 (done): the tile shows what the operator needs.** The bottom line was the deck's IP address and
> drive; now it's the clip name (the record prefix the deck reports) and the load of the drive it
> records to: `WPT_CAM1 · LOAD 2` (*no clip name* in italics when none is set; the drive's name when it
> isn't named for a load). The address, model and drive are in its tooltip and in Settings; offline,
> the line still shows the address and the error. The source label is a size up and brighter.
> Tested in Chromium against the mocks (named clips, the tooltip) and in the demo.
>
> **5.9 (done): no more browser pop-ups.** Every `confirm()` and `alert()` on the three pages (16 of
> them: Stop, Stop + EDL, Disarm, Bypass, the codec change, Format's last check, the EDL buttons, renames,
> and in Settings the PIN, profiles, import, export and Discard) is now an in-page question (`ask()`)
> in the pages' own style. The status behind it keeps updating while it's open, so a Stop is confirmed
> against the live picture; Enter never answers it (the focus starts on Cancel, and a key already down
> when it opened, such as the Enter that saved a name, doesn't count); Esc is Cancel. Format's last
> check sits on top of the Format dialog, red, with Erase held off for a second.
>
> **2.3 (done): Stop is harder to hit by accident.** Stop and Stop + EDL ask in the page, listing what
> stops, whether the EDL closes, and what keeps recording (in green). While the show is armed and a
> selected device is recording, the Stop button in that question is greyed out for a second, so a
> double click or a quick Enter can't stop a show. New in Settings → Advanced: **PIN for Stop** (off by
> default). With it on and a PIN set, stopping a device that is recording needs the PIN, as Format does
> (the Control page asks for it; `/api/cmd` answers `401 { pin: true }` without an unlocked session, and
> the refusal goes in the log). Record never asks, nor does a Stop on a device that isn't recording, nor
> closing the EDL log.
> Tested against the mocks on Node 18.15 in Chromium: a new suite (21 checks: the Stop question, Enter,
> the held button, live updates behind it, disarmed, PIN for Stop through the API and the page, Disarm on
> the monitor page, Discard and a profile question in Settings, no native pop-up anywhere), and the
> suites that answered the old pop-ups (Format, Settings, the monitor page, renames, Stop + EDL wording).
>
> **2.4 (done): a nudge for a PIN.** With Format allowed and no PIN set, the Control page (a thin amber
> line under the header) and the Settings page (a banner at the top) say *No PIN is set: anyone who can
> open these pages can change the settings and format media*, with **Set a PIN** (opens Settings at the
> PIN section, its button ready) and **Dismiss**. Dismissing hides it on every screen and is kept in
> `runtime-state.json` (`pinNudgeOff`), so it stays gone after a restart; setting a PIN or turning Format
> off also hides it.
> Tested in Chromium against the mocks: a new suite (13 checks: both pages, Set a PIN, Dismiss on each
> page and on the other screen, runtime-state.json, Format off, a PIN set and turned off again).
>
> **6.1 (done): tests that run with one command.** `npm test` (Node's own test runner, no dependency) runs
> unit tests for the timecode maths (non-drop, drop frame at 29.97 and 59.94, 25 fps, midnight and past it),
> clip and drive names (limits, templates, reading the load back), addresses, and the settings model
> (defaults, the config.json layout, validate, the three-way merge and its conflicts), then one end-to-end
> test: the mock devices and a monitor on a scratch config in the temp folder (port 3119, 127.0.0.1 only):
> record, a timecode jump flagged and cleared, a deck off the network and back, 3,000 fast cuts all logged,
> Stop, a Format refused until the load-check warning is acknowledged, and `tools/check-edl.js` on the files.
> About three minutes; `npm run test:unit` is the quick part. Passes on Node 18.15 and 22. The timecode
> check's outcomes and the load check are covered end to end there rather than as unit tests (they need
> live decks); the 50-odd scratch suites used during development go on being run before each release.
>
> **6.2 (first part, done): the pure parts in `lib/`.** Moved out of `server.js` without changing them:
> `lib/util.js`, `lib/timecode.js`, `lib/names.js` and `lib/settings.js` (the settings model, validate and
> the merge), about 370 lines. The only edits: the frame rate is handed to `lib/timecode.js` (`setNom()`)
> when the EDL settings change, and `loadOf()` is given the drive templates. Checked line by line (every
> removed line is in `lib/`, those two aside), with a lint for undefined names, `npm test`, and the full set
> of scratch suites. The device drivers, switchers, EDL logger and HTTP side stay in `server.js` for now.
>
> **6.4 (done): shared front-end files.** `public/assets/common.css` (the colours, fonts and the page tabs) and
> `public/assets/common.js` (`$`, `esc()`, `fmtRem()` and the in-page question `ask()`), loaded by all three
> pages before their own styles and script, so a change is made once. They're served by one read-only route,
> `/assets/<file>`: GET and HEAD only, a fixed list of file types, that folder only (a path that tries to
> leave it is a 404). The pages look and behave exactly as before. Each page keeps its own `post()` (the
> Settings page's also answers with the status). Tested: the route in `npm test` (types, HEAD, paths out of
> the folder, POST), and every page suite in Chromium.
>
> **6.3 (skipped for now, at the user's request): test runs on GitHub.**
>
> **6.7 (done, version 4.0.1, but the notify item): the smaller notes.** Record and Stop on a HyperDeck answer with
> what the deck reports after the command (read back up to about a second), not what was asked for. The full
> snapshot is built only while a page is open. Settings says a HyperDeck's drives are read every 8 polls (at least
> 2 s), whatever Slow poll says. The README says plainly that the PIN crosses the network unencrypted. Open: the
> HyperDeck's `notify:` pushes (a pulled drive, a front-panel Stop seen sooner), to look at with a real-kit capture.
>
> **4.5, 5.5, 5.10, 5.11 and 6.6 (done, version 4.0).** Settings: **+ HyperDecks…** (how many, first address, first
> drive ID, a preview, clashes in red) and **Change addresses…** (ticked devices: the same last numbers on a new
> network, or numbered on from a first address); both change the page only, so Save plans and asks as usual.
> Section links under the Settings header; more than 8 devices fold to the first 8 with **Show all** (opened by a
> problem in a folded row). The monitor on a touch screen: Bypass / Restore always in sight and finger-sized, and
> **Note** on a bypassed tile. The program tile: a filled **PGM** chip and a red outline all round; red fill on a
> badge is REC only. `tools/release.js` (set, zip, check) and `CHANGELOG.md`; `npm test` checks the version
> agrees everywhere and has a changelog entry. Tested in Chromium, a tablet emulated for the touch screen.
>
> **Part 7 (done): hooks for a production database.** `POST /api/plan`, from the monitor PC only (127.0.0.1): the
> day's plan from a production's own helper (`source`, `staleAfterSec`, `problem`, `day` {name, show, date, plan,
> load, offload, note}, `holds` [{load, day, status}]), in memory, logged when it changes, out of date after
> `staleAfterSec` with no post. One line on the Control page under the Devices heading. The Format load check
> warns (acknowledged, never blocking) on drives showing a held load, a load other than the planned one, and a plan
> out of date or with a problem; the dialog offers the planned load first. `/api/label` and `/api/show` documented
> as the way in for labels, show name and day; `/api/health`, the webhook and the record report the way out. No
> address or key in the monitor. `tools/post-plan.js` posts a file (an example and a starting point). Tested: a
> new suite (35 checks: refusals, the load check, the page, going out of date, the tool) and in `npm test`.
>
> **5.6 and 5.7 (done): running the show apart from setting it up; the transport buttons.** A **Setup** button
> by the Devices heading: off, each deck's label and switcher source are plain text (no ✎, boxes or lists);
> on, they're edited as before. A new tab starts in Setup while an ISO deck has no switcher source (or no
> switcher is set), otherwise not; each tab keeps its own choice. A mapping change while the EDL logs asks
> first and Cancel puts it back. The example label in an empty Source box shows only while typing in it.
> The bar: **Rec + EDL** and **Stop + EDL** first and bigger; Select (All, groups, None; keys A and N, not
> while typing); then **Selected only**: Record and Stop, smaller and outlined, Name clips, Codec, Format. A
> greyed-out button's tooltip says why. No key starts or stops anything. Tested in Chromium (17 checks), and
> the existing page suites with Setup on where they rename or remap.
>
> **5.4 (done): the monitor's wall mode.** `/?wall`: the tiles fill the screen at any size or shape (each tile
> width that cuts nothing, each number of columns, and the whole area zoomed by the biggest scale that fits),
> and the header has only the title, the clock and the banner: no tabs, Sound, Armed or Bypass. Checked at
> 1280×720, 1920×1080, 1080×1920 portrait and 4K with the mocks, and with the 18-device demo.
>
> **4.3 and the second half of 4.4 (done): the record day, New day, bypass notes.** A Day box next to the show
> name on the Control page (and in Settings); it goes after the show in the EDL file names, the .edl TITLE and
> the .txt's first line (a change to what goes in the EDL files, so a new minor version), and in the record
> report's name, so each day has its own report. Name clips takes `{day}`, `{label}` (the source label) and
> `{load}` (the drive's load); an empty token is left out with its underscore; the template is kept in
> config.json. **New day…**: suggests the next day, lists each deck's name for it and gives them to the decks,
> lists the bypassed devices with their notes (tick to keep, the rest are restored), and the report moves to
> the new day's file; refused while the EDL logs. The pre-roll check says **Clip names not for day D04** when
> the template has `{day}` and a deck's name doesn't. Bypass asks for a short note, shown on the tile and in
> the banner's tooltip. Tested against the mocks (two new suites: 33 checks on the server, 14 on the pages).
>
> **3.5 (done): alarms that reach someone not looking at the page.** `GET /api/health`: a small summary that
> keeps its shape (status ok / warn / alarm, armed, counts, the alarms and warnings, the EDL, the least room
> left, the webhook's state), for Companion, a Stream Deck button or an uptime checker; `?fail=alarm` or
> `?fail=warn` answer 503 for checkers that read only the code. No PIN, read-only. Settings → Alarms → **Alarm
> webhook**: one POST (JSON, with a `text` line for a chat channel) when a device goes into alarm and one when
> it comes out; **Send a test**. On its own timer, 5 s to answer, tried three times unless a newer one is
> waiting, failures logged once a minute, never sent in demo mode. Part 7 says the monitor should never hold a
> token, and a Slack address is one: it's kept only in `config.json` (like the device passwords), hidden on the
> Settings page until Show, never logged or put on the monitor page (only its host), and left out of profiles
> and exports. Pointing it at a helper on the show network keeps the key off the monitor altogether. Tested
> against a receiver on this PC (a new suite, 37 checks: the shape, alarm and clear, two at once, a failing and
> a silent address, Send a test, the key never shown). On the real kit: in `REAL_KIT_CHECKS.md`.
>
> **3.3 (done): the record report.** `reports/<show>_<yyyy-mm-dd>.csv` and `.json` next to the config, listed
> on the Control page under the EDL files. A row per recording (Record to Stop as the monitor saw it): device,
> drive ID, drive and load, clip name, start and stop by clock and timecode, time recorded, the HyperDeck's
> clips made in that recording (`clips get` a moment after Stop, against the list from before Record: count,
> names, first start TC, last end TC, total), the room left at Stop, the alarm and warning changes while it
> recorded (2.2), and from the EDL the cuts with no usable ISO, the cuts counted on, and the timecode check's
> lines (item 6). A deck on air while stopped gets a *not recording (on air)* row. The .json also has every
> clip on each drive. Written a second after each Record and Stop, at shutdown and in a crash; the day's file
> is read back and merged, and a recording still open carries on in its row after a restart. Nothing runs in
> the cut path but counting. The mock HyperDecks now answer `clips get`. Tested against the mocks (a new
> suite, 29 checks: rows, clips told apart on a drive with 150 others, a deck with no clip list, off the
> network and back stopped with the alarm, on air while stopped, a restart while recording, the downloads),
> in `npm test` (unit tests and the end-to-end run) and in demo mode.
> Still to check on the real kit (in `REAL_KIT_CHECKS.md`): `clips get` on the decks in use, with a drive
> holding more than 100 clips.
>
> **8.1 (done): the product is TLA Record Monitor.** The name is one constant, `PRODUCT`, used for the
> server window's title, the shortcut names and descriptions, each .txt header (`Logged by TLA Record Monitor
> 3.4 …`), the start-up line and `monitor-crash.log`. The package is `tla-record-monitor` (the release zip
> unpacks to `tla-record-monitor\`), the PIN cookie `tlapin` (PIN sessions are kept in memory, so a restart
> ends them anyway: nothing to carry over), the `--keep-running` variable `TLA_KEEP_RUNNING` (the old name is
> still read, for a 3.3 watcher left running across an update). A new install starts with no show name, and
> the pre-roll check says *No show name* until one is typed in (clip and EDL file names use SHOW until then);
> an existing config keeps its own. Shortcuts made by 3.3 and before are named *WPT Record Monitor*: delete
> them and run `--shortcut` again.
>
> **8.2 (done): themes.** Settings → Show → **Theme**: Standard (the plain look) or any theme in
> `public/assets/themes`: `<name>.css`, loaded after each page's own styles, an optional `<name>.json` (its
> name in the list, and the mark shown when there's no logo) and an optional `<name>-logo.svg` or `.png`.
> The server puts the theme into each page before sending it (no flash of the standard look), and the
> snapshot carries it, so a change shows on every open screen at once. A theme sets the page colours, fonts
> and the header only; the status colours are left alone. The **WPT** theme: black and gold (the gold only in
> the header, so it can't be taken for an amber warning), the WPT mark, and a condensed display face
> (Oswald, bundled with its licence, SIL OFL) for the title, tabs, headings and buttons only: device names,
> drive names and timecode stay in the plain face, where 1 and I can't be confused. A theme whose file is
> missing keeps the standard look, and Settings says so. The window, files and logs always say TLA Record
> Monitor. Tested in Chromium against the mocks (a new suite): the list, a save switching an open page live
> and back, the theme in the HTML of a page opened after, the files served and the theme's .json and the
> licence not, and in demo mode a missing theme and a logo file.

---

## 8. Recording codec (asked for during the review fixes, after 5.1)

> **Done in code.** The monitor shows which codec each HyperDeck records in, and the Control page
> changes it. Decided: HyperDecks only (not the TASCAM); a change is refused while that deck records,
> asks once to confirm, and isn't behind the PIN; a deck on another codec from most of them gets an
> amber outline (warn level, no flash), with a switch to turn that off for shows that mix codecs on
> purpose.
>
> - The codec names and replies are from Blackmagic's HyperDeck Ethernet Protocol (December 2024):
>   the 14 codecs every model records, and 10 more (H.265, DNxHR) for the Studio 4K Pro and Extreme
>   only, marked so in the list. A change may make the deck restart (`213 deck rebooting`, then it
>   closes the connection): the Control page then says it's restarting, the deck shows offline for a
>   moment, and its codec is read when it's back (logged if it isn't the one asked for). The confirm
>   says a deck may restart.
> - Reading: the driver asks each HyperDeck for `configuration` when it connects and on the slow poll
>   (every 2 s at the default poll), and keeps its `file format` (`s.codec`; `codecLabel()` turns
>   `QuickTimeProResLT` into ProRes LT, and shows a value it doesn't know as the deck sends it). A deck
>   that answers `configuration` with an error isn't asked again, and shows no codec. A change made on
>   the deck's front panel shows within a couple of seconds and is logged.
> - Showing: the tile has the codec on the right of the source-label line; the Control page has a
>   Codec column. Both amber when the codec check flags it.
> - The codec check (`codecCheck`, every second): the codec most of the online HyperDecks record
>   (bypassed decks don't count). A deck on another one: `CODEC ProRes LT vs ProRes HQ`. No single most
>   (one deck on each, or 8 and 8): every deck says `CODECS DIFFER`. Offline decks aren't flagged.
>   Settings → Alarms → **Codec check** (`warnings.codecCheck`, on by default). Each change is logged
>   once in the server window.
> - Changing: **Codec…** on the Control page, for the selected HyperDecks. The dialog shows each deck's
>   codec now → the new one, and skips decks recording or offline; a confirm names the decks and the
>   codec. The server checks the codec is one it knows (or one a deck reports now), asks the deck for
>   its transport state there and then (as Format does) and refuses if it's recording, sends
>   `configuration: file format: …`, reads `configuration` back and reports what the deck has. A deck
>   that refuses (a codec it can't record in its video format) is shown in red with its reply.
> - The banner now names the issue that made a deck a warning or alarm (a stopped deck while disarmed
>   used to show `NOT RECORDING` there, which isn't a warning: now it shows `CODEC …`, `MEDIA LOW` …).
> - Review 3.2 (deck configuration check, not done yet) said the monitor should never write a
>   configuration other than the record prefix. This item writes the codec, because it was asked for.
>   3.2's other fields (audio and timecode input) can read the same `configuration` reply.
>
> Tested against the mocks (which now answer `configuration` and take `configuration: file format:`
> like a Studio HD Plus: `150 invalid state` while recording, `151 invalid codec` for H.265 and the rest,
> and on request `213 deck rebooting` and off the network for 3 s), with the monitor on Node 18.15:
> read at connect; a front-panel change flagged and logged once; set from the monitor and read back,
> the warning clearing at once; already on it; a deck that started recording a moment before refused
> without anything sent to it, while another deck in the same command changed; the deck's own refusal
> shown; anything but a codec name refused before reaching a deck (a line break with `record` in it
> included); a codec a deck reports that isn't on the list shown as is and allowed to be copied; a tie
> (`CODECS DIFFER`); bypass; a deck offline; a deck restarting for the change (offline, then back with
> the new codec); the switch in Settings. In Chromium, in demo mode (HD 09
> records ProRes LT, to show the check): the tile, the column, the dialog, the confirm and the result
> lines. The full regression.
> Still to check on the real kit (in `REAL_KIT_CHECKS.md`): the codec names a real HyperDeck reports
> and takes, what it answers when asked to change codec while recording or to one it can't do, whether
> it restarts to change codec (and how long it's gone), and that the next clip is in the new codec.

---

## Not changing

- Monitor alarms, Armed/Bypass, sound, link-lost overlay.
- Record / Stop / Rec + EDL / Stop + EDL / Name clips behaviour.
- `runtime-state.json` keeps working, so an upgrade doesn't lose names, labels or mappings.
