# WPT Record Monitor

Live record-status monitoring and control for 16 Blackmagic HyperDecks, a TASCAM DA-6400
and REAPER, plus an edit decision list built from vMix program tally.

- **Monitor** (`http://<server>:3000`): record state, timecode and media remaining for every
  device, with alarms if anything armed isn't recording. The deck feeding vMix program gets
  a red bar.
- **Control** (`http://<server>:3000/control`): record, stop, name clips, format media,
  map decks to vMix inputs, and run the EDL logger.

No dependencies, just Node.js 18.15 or newer.

## Running it (Windows)

Open the folder in File Explorer, click the address bar, type `cmd`, press Enter, then:

```
node server.js            real devices
node server.js --demo     simulated devices and vMix, to try everything safely
node server.js --debug    real devices, printing raw TASCAM / vMix traffic
```

Keep that window open while you work. Ctrl+C stops it cleanly (it closes any open EDL and
logs out of the TASCAM).

## Updating from the earlier version

Your existing `config.json` keeps working. Add these to it (see `config.example.json`):

```json
"showName": "WPT",
"vmix": { "host": "192.168.10.50", "port": 8099 },
"edl": { "fps": 29.97, "dropFrame": null, "folder": "edl" },
"allowFormat": true,
```

- `vmix.host`: the vMix machine's IP address. The TCP API on port 8099 is always on; nothing to enable.
- `edl.fps`: your show frame rate. `dropFrame`: `true`/`false`, or `null` to detect it from
  the decks' timecode (`;` means drop frame).
- `edl.splitAt999` and `edl.recordStart` are optional; leave them out unless your NLE needs them
  (see *Long shows* and *Past midnight* below).
- `allowFormat`: set to `false` to disable formatting from this tool entirely (for example,
  on a laptop at the client's desk).

You can map decks to vMix inputs on the Control page, or add `"vmixInput": 3` to a device in
the config.

## Control page

Switch between pages with the **Monitor / Control** tabs at the top left of either page.

**Renaming a device:** click the ✎ next to its name (or double-click the name), type, press
Enter. Esc cancels; clearing the name goes back to the name in config.json. The new name is
used everywhere: monitor tiles, logs, and EDL files (reel names use the first 8 letters and
numbers). Names are saved in runtime-state.json, not config.json. Keep them short (about
10 characters) so they fit on the monitor tiles.

**Source labels:** type in the Source column to say what a deck is recording, such as
PGM DIRTY, PGM CLEAN or GFX. Enter saves; clearing it removes it. The label shows under the
deck name on the monitor, next to the deck in the EDL text log, and in a deck list at the top
of every log. For a deck mapped to vMix with no label, the vMix input title is shown in grey.

Select devices with the checkboxes (or All / Video / Audio), then:

| Action | HyperDeck | TASCAM DA-6400 | REAPER |
|---|---|---|---|
| ● Rec + EDL | starts recording on the selected devices and starts the EDL log in one press (if the EDL is already logging, it just records) | | |
| ■ Stop + EDL | after one confirmation, stops the selected devices and closes the EDL log together | | |
| ● Record / ■ Stop | yes | yes (goes through record-ready) | yes |
| Name clips | sets the record prefix; deck adds clip numbers | sets the file-name user word | no, uses REAPER's own naming |
| Format | each mounted drive (USB and card slots), exFAT or HFS+, with a volume name | quick format of the SSD | no |

- **Stop** always asks for confirmation.
- Clip names apply to the **next** clip recorded, not one already rolling.
- **Format** erases the media. It needs you to type FORMAT and confirm again, skips any
  device that's recording or offline, and is refused by the server if either check is missing.
  Drives are named as part of formatting (exFAT volume names max 11 characters).
- Every command and its result are printed in the server window and on the page.

## Edit decision list

1. On the Control page, set each **ISO deck's vMix input** in the Devices table. Leave line
   cut, graphics, delay and duplicate decks as "none". If two decks record the same camera,
   map both; the first is used as the source and the others are listed in the log.
2. Pick **Line TC from**: the deck recording the line cut is ideal. If it's left on
   *Computer time of day*, the PC's clock is used, which only matches if your decks are on
   time-of-day timecode and the PC's clock is accurate.
3. Press **Start logging** before the show; press **Stop logging** after. Every program change
   in vMix goes into the .txt immediately, and into the .edl as soon as the next cut gives it an
   out point. If the PC crashes, the .txt has every cut and the .edl has all but the shot on air.

Two files are written to the `edl` folder next to `config.json`. The Control page lists each
show's files together, with its cut count and a **Download all (.zip)** link:

- **`SHOW_date_time.txt`**: a readable cut list: time of day, line timecode, the ISO deck's
  own timecode at the cut, vMix input number and title, and which deck(s) hold that camera.
  Cuts to inputs with no ISO deck (graphics, replays) say "no ISO".
- **`SHOW_date_time.edl`**: CMX 3600 for Resolve / Premiere / Avid. Record timecode = line
  timecode, source timecode = ISO deck timecode, reel = deck name (`HD01`, `HD02`…), and
  unmapped inputs come in as AX events with a comment.

**Long shows.** The .edl stays one file all show. Events 001–999 are standard CMX 3600; from
cut 1000 the event number has four digits (`1000 HD01 …`) and every other column stays in its
usual place. Strict CMX 3600 stops at 999, so check your NLE takes a long file before show day.
If it doesn't, add `"splitAt999": true` to the `edl` section of config.json: the .edl is then
written as `SHOW_date_time_part01.edl`, `_part02.edl` …, 999 events each, numbered 001–999,
lining up end to end on one timeline. Each event's comment gives its cut number in the .txt
(`CUT 1000:`), and the .txt marks where each part starts.

**Past midnight.** Record timecode follows line timecode, so when line timecode passes midnight
the .edl carries on as 24:00:00:00, 24:00:01:00 … to keep the timeline in order. The .txt marks
the spot with a MIDNIGHT line. If your NLE won't take timecode past 24 hours, add
`"recordStart": "01:00:00:00"` to the `edl` section: the timeline then starts at 01:00:00:00
at the first cut and runs on from there, and line timecode stays in the .txt. ISO clips that
were themselves recorded across midnight on time-of-day timecode may not relink in Resolve
whatever the EDL says; test that on the kit.

**If a log can't be saved** (open in Excel, network folder gone, disk full), logging carries on.
Every cut is kept in memory and saved as soon as the file can be written; meanwhile the Control
page shows **EDL NOT SAVING** with the reason, and the monitor's EDL pill turns amber. If it
still can't be saved when the monitor is closed with Ctrl+C, a full copy is written next to it
as `…_recovered.txt` / `…_recovered.edl`. Excel can lock a file it has open, so during the show
open a downloaded copy, or use Notepad.

**Checking a log.** `node tools/check-edl.js edl` checks the newest show in the `edl` folder:
the .txt numbering, the .edl layout, that every event starts where the last one ends, and that
the .edl's timecodes match the .txt. It only reads the files.

**Accuracy.** Deck timecode is read four times a second and projected forward to the moment
vMix reports the cut, so expect each event to be within a frame or two. vMix also takes a
moment to report a cut; if you consistently see cuts landing late or early in the edit, set
**Offset (frames)** (negative = earlier).

**Relinking.** HyperDeck files usually don't carry a reel name, so in Resolve set each clip's
reel name to match its deck (`HD01`…), or use the .txt log to find the shot by timecode.
If ISO decks are not jam-synced to the same timecode as the line cut deck, use the ISO TC
column, which is each deck's own timecode.

If a deck mapped to the program camera isn't recording at the moment of a cut, the log
marks it "(NOT RECORDING)". If the line TC deck isn't rolling, the log flags that too.

## What the monitor shows

| Tile | Meaning |
|---|---|
| Red **● REC** badge | Recording, all good |
| Red bar across the top, red **V3** tag | That deck's vMix input is on program |
| **Flashing amber** | Not recording, offline, or media critical (while armed) |
| Amber outline | Media low, or timecode not advancing while in record |
| Grey, faded | Bypassed |

**Armed / Disarmed**: disarm during setup and breaks. **Bypass**: hover a tile.
**Sound**: click in each browser that should beep.

## Device setup notes

- **HyperDecks**: port 9993, no setup. USB drives on the deck's USB port are found automatically
  and shown as "USB"; the format dialog pre-ticks whichever drive the deck is recording to. Formatting by slot and record prefix need reasonably
  current HyperDeck firmware; older decks will report an error on the Control page.
- **TASCAM DA-6400**: port 23, `password` is the unit's network password (default `DA-6400`).
  Close the DA-6400 Control iPad app and any Companion connection to it; the unit may
  allow only one network control session.
- **REAPER**: Preferences → Control/OSC/web → Add → Web browser interface, port 8080.
  `recordPath` lets the monitor calculate time remaining from free disk space.

## Before show day

All device control and the vMix/EDL path were tested against simulated devices, not real
hardware. Bench-test each function on your actual decks, **especially Format**, using
media with nothing on it you need.
