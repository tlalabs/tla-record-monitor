# Real-kit checks (between shows)

Everything in v3 was tested against simulated devices written from the manufacturers' documents,
and on Node 18.15 and newer. These are the checks that only the real kit can settle. Do them
**between shows, never during one**, with **blank media** in every deck and the TASCAM, and the
monitor **Disarmed** until you're ready.

Work through it top to bottom: each part builds on the one before. Tick each box, and note anything
odd next to it. Commands are typed in a command prompt in the monitor's folder (open the folder in
File Explorer, click the address bar, type `cmd`, press Enter).

Covers v3 items 1–6 and 8 (`NEXT_VERSION.md`) and the checks still open from v2.

---

## 1. Install and start (item 5)

- [ ] Unzip the release next to (not over) the current monitor folder, and copy `config.json` and
      `runtime-state.json` across. Keep the old folder until the checks are done.
- [ ] `node -v` says v18.15 or newer.
- [ ] `node server.js` starts. The window's title bar and first line say **TLA Record Monitor 3.4**
      (the first line also says which build, e.g. `build a6dbe33 2026-12-20`), and every page has
      **v4.0.1** next to its title.
- [ ] Windows Firewall asks whether Node.js may use the network: allow it on private networks.
- [ ] Settings → Advanced → Version: TLA Record Monitor 3.5 with the same build, the Node.js version, ATEM library
      3.11.1. (If it says the ATEM library is "not installed", the `node_modules` folder didn't come
      across from the zip.)
- [ ] Ctrl+C, then `node server.js --shortcut --startup`. It lists three shortcuts it made: Desktop,
      Start menu and Startup.
- [ ] Smart App Control: Windows Security → App & browser control → Smart App Control. Note whether
      it's On, Evaluation or Off: ________
- [ ] Before opening it for the first time, copy the desktop shortcut to a USB stick (right-click →
      Copy, then paste on the stick). Windows may rewrite a shortcut the first time it opens it; the
      copy shows whether it needed to.
- [ ] Double-click the desktop shortcut. A command prompt titled **TLA Record Monitor 3.4** opens
      and the monitor runs. Nothing is blocked. (If Windows blocks it, note the exact message.)
- [ ] The Start menu has **TLA Record Monitor**, and it starts the same way. Delete the old
      *WPT Record Monitor* shortcuts (Desktop, Start menu, and `shell:startup` if you made one): they still
      start the old folder.
- [ ] Start logging on the Control page, then close the server window with its **X**. Start it
      again: the last log in the Control page's file list has its END line (open the .txt).
- [ ] Ctrl+C in the shortcut's window stops the monitor, and the window stays open with the
      messages readable.
- [ ] Crash restart (review 2.5), with blank media and no show: start the monitor from the desktop
      shortcut. Its window shows a line *Started with --keep-running: if this monitor (process NNNN)
      stops unexpectedly…*; note NNNN: ________. Task Manager → Details shows two `node.exe`.
- [ ] Start logging, let a few cuts in, then in another command prompt `taskkill /f /pid NNNN`.
      Within a few seconds the window says **THE MONITOR STOPPED UNEXPECTEDLY** and it's back; the
      Control page shows logging on, in the same file, and the pages reconnect by themselves.
- [ ] Stop logging. The .txt has a `-- RESTART` line, and `node tools\check-edl.js edl` says **all
      checks passed** and lists the restart.
- [ ] With the shortcut's window, Ctrl+C and (another time) the **X** still close the log with its END
      line, and the monitor isn't started again.
- [ ] Sign out of Windows and back in: the monitor starts on its own (the Startup shortcut). If you
      don't want that on show days, delete it: Windows key + R → `shell:startup` → delete
      *TLA Record Monitor*.

- [ ] Themes (review 8.2): Settings → Show → Theme → **WPT**, Save. Every open screen (the wall
      monitor too) turns black and gold with the WPT mark within a second or two, with no reload. The
      pages look right with the show PC off the internet (the font is in the zip). Back to **Standard**
      if you prefer it. To use the real logo, copy it into `public\assets\themes` as `wpt-logo.png`
      (or `.svg`).
- [ ] Wall mode (review 5.4): on the wall screen's PC, open `http://<monitor PC>:3000/?wall` in its
      browser (Chrome or Edge; Firefox from version 126): all the tiles fill the screen, readable from the
      back of the room, with no buttons at the top. Note the browser and version: ________
- [ ] Record confirmation (review 6.7): Record and Stop from the Control page on the real decks answer
      **recording** / **stopped**, not *not yet confirmed* or *still reports*. If a deck takes longer than a
      second to report REC, note which model: ________. With `--debug`, capture a front-panel Stop and a pulled
      USB drive, for the `notify:` question.
- [ ] Touch screen (review 5.5), if one shows the monitor: each tile's Bypass button can be pressed with a finger,
      and Note changes a bypass note. Note the tablet and browser: ________
- [ ] Program tile (review 5.11): from across the room, the deck on program (red outline, PGM chip) stands out
      from the recording ones (red REC badges).
- [ ] Plan helper (Part 7), only if the production has one: run it on the monitor PC; the Control page shows the
      plan line, and Format warns on a drive from a held load. Stop the helper: the line says **Plan out of
      date** after its time. If Windows Firewall asks about the helper, it needs no inbound access.
- [ ] Setup (review 5.6): with every deck mapped, a new Control tab opens with the labels and sources as
      plain text; **Setup** gives the boxes and lists back. On the show PC's screen the bar reads well:
      Rec + EDL and Stop + EDL stand out from Record and Stop.
- [ ] Record day (review 4.3): type a day (D01) on the Control page, **New day…** → D02, Start the new day:
      each HyperDeck's front panel (or the Clip name column) shows `<show>_D02_<deck>`, and the next clip is
      named that way. Start and stop an EDL log: its files are `<show>_D02_<date>_<time>`.
- [ ] Alarm webhook (review 3.5), if you use one: Settings → Alarms → Alarm webhook, type the address
      (the tally light's, the helper's or the channel's), **Send a test**: it arrives. Save, arm, unplug one
      HyperDeck's network cable: an ALARM message arrives within a couple of seconds; plug it back in: a
      CLEAR message. Open `http://<monitor PC>:3000/api/health` from another machine on the show network.
- [ ] Record report (review 3.3), blank media: record about a minute on two HyperDecks and the TASCAM,
      Stop, then on the Control page open **Record reports → Report .csv** for today. One row each; each
      HyperDeck row has its clip (name, timecode, length about a minute) and the right drive and load.
      Record and stop again: the new rows list only the new clip. Note how long the deck took to answer
      (the server window says `record report: HD 01: 1 clip in this recording`): ________
- [ ] The same on a deck whose drive already holds more than 100 clips (a used drive): its new row lists
      only the new clip, and the .json lists them all.
- [ ] The log file (review 2.2): next to `config.json` there's a `logs` folder with
      `monitor_<today>.log`. Open it in Notepad: the first line is the start line, with the version.
- [ ] From another screen on the show network, open the Control page and press **Bypass** on a deck,
      then **Restore**. On the show PC's Control page, **Activity · all screens** has both lines, with
      that screen's IP address (not "this PC"), and so does the log file. Note the address: ________
- [ ] With `--debug`, the TASCAM login shows as `TASCAM >> •••• (the password)`, and the password isn't
      in the log file (search it in Notepad).

## 2. Devices connect (item 2, and v2)

- [ ] Every HyperDeck shows online with its model and firmware; the TASCAM and REAPER are online.
- [ ] TASCAM login: Ctrl+C, then `node server.js --debug`. The window shows the login: Enter →
      "Enter Password" → password → "Login Successful", and it stays connected for 10 minutes.
- [ ] With the monitor logged in to the TASCAM, its **Test** button in Settings reports the TASCAM
      (firmware version) without disturbing the monitor's own connection.
- [ ] Is a second control session refused? With the monitor connected, try the DA-6400 Control app:
      note what happens, then close the app.
- [ ] **Test** on each HyperDeck and on vMix reports the model / version.
- [ ] Change one deck's IP address in Settings and Save (then put it back): only that deck
      reconnects; the others stay online throughout.
- [ ] If a settings PIN is set: the PIN prompt works in each production PC's browser.
- [ ] Commands only from the monitor's own pages (review 2.1): from another screen on the show
      network, open the Control page by the show PC's name (`http://<pc-name>:3000/control`) and again
      by its IP address. Both times, Arm / Disarm on the monitor page and a Rename on the Control page
      work, and the server window shows no `REFUSED a POST` line. If it does, copy the line here: ________
- [ ] Monitor page on the screens it's shown on (review 5.1): stop one deck while armed (blank media).
      Its tile flashes amber, as the banner does, and **Bypass** on it (hover the tile) works with one
      click; **Restore** brings the alarm back. Then record on it again.
- [ ] If anything else sends the monitor commands (Companion, a script): it still works. If not, it
      needs `Content-Type: application/json` (README, PIN section).

## 3. Record, stop, clip names and codec (items 5 and 8, and v2)

- [ ] Record and Stop each HyperDeck, the TASCAM and REAPER from the Control page.
- [ ] **Name clips** with a 31-character TASCAM name: the counter says 31/31 and the TASCAM's next
      file has the whole name.
- [ ] One more character: it turns red, says it's too long, and Apply stays greyed out.
- [ ] A HyperDeck prefix: the next clip on the deck has it.
- [ ] **Stop + EDL** with nothing selected: the question says only the EDL log closes and nothing
      stops recording (press Cancel).
- [ ] The Codec column on the Control page shows what each HyperDeck's front panel says it records
      (the codec names were written from Blackmagic's protocol document, not read from a real deck).
      If a deck shows a name like `QuickTimeProResHQ` instead of ProRes HQ, note it: ________
- [ ] On one stopped deck, change the codec on its front panel: the column and the tile change within
      a few seconds, and the tile turns amber with `CODEC … vs …`.
- [ ] **Codec…** on that deck back to the show codec: the log says `codec ProRes HQ (was …)` and the
      front panel agrees. Record a short clip: it's in that codec (check the file on the drive).
- [ ] Did the deck restart to change codec (the log says "restarting", the tile goes offline)? Try a
      change between kinds too (ProRes to DNxHD MXF, then to H.264). Note which restart it and for how
      long it was offline: ________
- [ ] **Codec…** to one the deck can't record in its video format (try DNxHD 45 MXF, or H.264 at a
      format it doesn't do): it's refused in red. Note the deck's words: ________
- [ ] With a deck recording, **Codec…** shows it as "recording — skipped" and nothing reaches it (its
      recording carries on). The monitor also asks the deck itself just before sending, so a deck that
      started a moment before is refused too.
- [ ] Video input (review 3.1): every HyperDeck tile shows the show's format (e.g. **1080i59.94**) and
      no **VIDEO … vs …**. Note any deck on older firmware (it shows the format but can't say NO INPUT): ________
- [ ] On a deck that isn't recording (blank media), pull its SDI input. Within a second the tile
      shows **NO INPUT** and **NO VIDEO INPUT** (amber), and the server window logs it. Plug it back:
      it clears and the log says "video on its input again". If the tile doesn't change, run
      `node server.js --debug` and note what `transport info` says for `input video format` with the
      input out: ________
- [ ] With its input pulled, press Record on that deck. Does it record (black?), refuse, or stop?
      ________ If it records, the tile flashes with **NO VIDEO INPUT**. Stop it and plug back in.
- [ ] Feed one deck another format (or set one camera to it): it shows **VIDEO … vs …** in amber.
- [ ] Deck setup (review 3.2): with every deck set up for the show, no tile shows `TC IN`, `VIDEO IN`,
      `AUDIO IN` or `AUDIO CH`. Hover a deck's Video cell on the Control page and note what it lists
      (video input, audio input, channels, timecode input): ________
- [ ] On one deck that isn't recording, set its timecode input to internal on the front panel. Within a
      few seconds its tile shows **TC IN internal vs external** and the server window logs the change.
      Set it back. (If the words differ, note what the deck reports: ________)
- [ ] Settings → House settings → Timecode input: pick the show's value and Save. Nothing is flagged.
- [ ] **Name clips** on one deck: the Clip name column shows the name read back from the deck. Change
      the prefix on that deck in HyperDeck Setup (or its front panel, if it has one): the column turns
      amber with the deck's name and the log says so.

## 4. Drives and Format (item 3, and v2): blank drives only

- [ ] The drive names the decks report for USB drives show on the Control page (Drives summary),
      including a drive whose device name has spaces.
- [ ] Format one deck's USB drive as exFAT: it succeeds (the deck's "format ready" reply matched),
      and the 11-character name (`DCK01_LOAD2`) is kept in full and read back the same.
- [ ] HFS+ on a USB drive, and on a card slot.
- [ ] How soon after a format the deck reports the new name (the monitor waits up to 4 seconds
      before saying it wasn't read back): note it: ________
- [ ] The load check: put one drive from another load in, and Format warns about it.

## 5. EDL with vMix (item 1, and v2)

- [ ] Map each ISO deck to its vMix input, set **Line TC from** to the line cut deck, record, and
      log a 10-minute test with fast cutting. Count the cuts in vMix and in the .txt: none missed or
      doubled.
- [ ] `node tools\check-edl.js edl` says **all checks passed**.
- [ ] The .edl imports into Resolve and into Premiere, and the ISO clips relink.
- [ ] A long, past-midnight test: a 3,000-cut .edl going past midnight imports into Resolve and
      Premiere (one file, and with **Split the .edl into 999-cut parts** on in Settings), and ISO
      clips recorded across midnight relink.

## 6. Line TC when its deck isn't reporting (item 5)

Note the line TC deck's timecode mode (time of day, free run, or record run): ________

- [ ] Ctrl+C, start the monitor, and press **Start logging** straight away. The first cut has the
      line TC deck's timecode (not the PC clock's), and the .txt header says
      `Line TC source: <deck> timecode`.
- [ ] With the line TC deck recording and the switcher cutting, unplug the deck's network cable for
      about 10 seconds. The Control page says **LINE TC: <deck> NOT REPORTING**, the monitor's EDL
      pill turns amber (**CHECK LINE TC**), and those cuts are marked `[line TC counted on …]`.
- [ ] Plug it back in. The warning goes, and the .txt's `-- LINE TC` line says its timecode matched
      the count ("they match").
- [ ] `node tools\check-edl.js edl` says **all checks passed**, and the .edl imports with no gap or
      jump at the dropout.

## 7. An ISO deck that isn't reporting or recording, and the timecode check (item 6)

Use a deck that isn't the line TC deck (HD 02 here). Line TC from HD 01 on the Control page. All
decks recording, the switcher cutting, logging started.

- [ ] Timecode check with the loop intact: no deck tile shows **TC … vs HD 01** for a few minutes of
      recording. If one does now and then, note how far out it says: ________ (the margin is 10 frames).
- [ ] Unplug HD 02's network cable for about 10 seconds while it's recording, and cut to its camera
      while it's out. The Control page shows **ISO TC COUNTED ON: HD 02 NOT REPORTING** and that cut's
      timecode in amber with a `*`.
- [ ] Plug it back in. The box goes, and the .txt has an `-- ISO TC` line saying HD 02's timecode
      matched the count ("they match"). If it says how far out instead, note it: ________
- [ ] Stop HD 02 (Control page, Stop on HD 02 only) and cut to its camera. The cut says
      **HD 02 NOT RECORDING** in amber. Note the timecode HD 02's tile shows while stopped: ________
      (does it freeze, keep running with the generator, or jump back?)
- [ ] Record on HD 02 again. Pull the timecode cable going **into** HD 02 (mid-chain). Within a few
      seconds, HD 02 and every deck after it in the loop that loses timecode show **TC … vs HD 01**,
      the Control page shows **TIMECODE CHECK**, and the .txt gets a `-- TC CHECK` line. (If nothing
      changes, note how the HyperDecks behave without timecode in: ________)
- [ ] Plug it back in: the warnings go, and the .txt says each deck "matches HD 01 (line TC) again".
- [ ] Pull the cable again, then stop HD 02 while it shows **TC … vs HD 01**. The warning goes, and the
      .txt says HD 02 "stopped recording while … ahead of HD 01 (line TC): not checked since", **not**
      "matches". Plug the cable back in and record on HD 02: only now does it say it "matches".
- [ ] Stop logging. `node tools\check-edl.js edl` says **all checks passed**, and lists the gap
      event(s) and the counted cut(s).
- [ ] Import the .edl into the edit: the counted cut relinks to HD 02's clip at the right frame, and
      the NOT RECORDING cut comes in as a gap named `CAM 2 - HD 02 NOT RECORDING` (or however the
      camera is named).

More of the timecode check (review 1.2–1.6), same setup, all decks and the TASCAM recording:

- [ ] The Devices heading on the Control page reads *TC check: N decks agree with HD 01 (line TC)*.
      Note the spread it shows after a few minutes: ________ and the most while recording: ________
      (under 10 frames is fine; close to 10 means the margin is too tight for this kit).
- [ ] The TASCAM's tile shows no **TC … vs HD 01** while it's fed the same generator. If it does,
      note how far out: ________ (the DA-6400 may read a frame or two behind).
- [ ] Set **Line TC from** to none. The heading says *against the majority*, and no tile is flagged.
- [ ] With line TC from HD 01 again, pull the timecode cable into HD 01 only (if your loop lets the
      others still get timecode). HD 01 is flagged (**TC … vs the other N**), not the other decks, and
      the Control page says the line TC deck is the one that disagrees. Plug it back in.
- [ ] If a deck can be set to drop frame between shows: set one, record. Its tile shows
      **TC DROP FRAME**. Set it back.

## 8. TSL switcher: Carbonite, Ultrix (item 4)

- [ ] Settings → Switcher → TSL. Test says tally is arriving (if not: Windows Firewall, and the
      switcher's TSL output address and port).
- [ ] The live tally list on the Control page for a minute: which TSL 3.1 tally bit (or 5.0 side
      and colour) is program, and that it's on for keys and for both sides of a dissolve.
- [ ] `node server.js --debug` and log a test show: compare the .txt with the operator's cut list,
      a dissolve and a box included. Keep the capture from the `captures` folder.
- [ ] Ultrix: the routed tally through **Only from**.

## 9. Blackmagic ATEM (item 4a)

- [ ] Settings → Switcher → ATEM. Test reports the model and what's on program. Note the model and
      firmware: ________ (re-test after any ATEM update)
- [ ] A test show compared with the operator's cuts: cuts, mixes (logged at their start), a key on
      and off, re-entry if it has a second M/E, SuperSource if it's used.
- [ ] The monitor stays connected for a full show alongside ATEM Software Control and Companion.

---

## What to send back

- This file with the boxes ticked and the notes filled in.
- The EDL folder's logs from the tests (`edl` next to `config.json`), and anything in `captures`.
- The desktop shortcut twice: the copy on the USB stick from before it was first opened, and the one
  on the desktop now (copy it to the stick under another name).
- For anything that went wrong, the server window's text (select it with the mouse and press Enter
  to copy it) or a photo of the window.
