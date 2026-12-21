# TLA Record Monitor

Live record-status monitoring and control for 16 Blackmagic HyperDecks, a TASCAM DA-6400
and REAPER, plus an edit decision list built from the switcher's program tally: vMix, a TSL
switcher (Ross Carbonite, Ultrix, Acuity and others) or a Blackmagic ATEM.

- **Monitor** (`http://<server>:3000`): record state, timecode and media remaining for every
  device, with alarms if anything armed isn't recording. The deck feeding the switcher's program
  gets a red bar.
- **Control** (`http://<server>:3000/control`): record, stop, name clips, format media,
  map decks to switcher sources, and run the EDL logger.
- **Settings** (`http://<server>:3000/settings`): devices, switcher, frame rate, EDL options,
  alarms, show profiles and an optional PIN. Changes apply live, with no restart and no file editing.

Needs Node.js 18.15 or newer, and nothing else. The one exception is the ATEM: its library
(`atem-connection`) comes ready in the release zip's `node_modules` folder, so the show PC needs no
internet. Keep that folder next to `server.js`. Without it, everything but the ATEM still works.

This is version **4.0.1**. The number is next to the title on every page, in the server window's title
bar and first line, at the top of each EDL .txt, and in Settings → Advanced (with the Node.js and
ATEM library versions). Every release has its own number. Each also has a **build** (the code it was
made from, and its date: `build a6dbe33 2026-12-20`), shown in the server window's first line, at the
top of each EDL .txt, in Settings → Advanced, and when you hover the version on any page. So an EDL can
always be traced to the code that wrote it. Run from a copy that isn't a release, it says
`dev build` or `build unknown`.

## Running it (Windows)

Open the folder in File Explorer, click the address bar, type `cmd`, press Enter, then:

```
node server.js            real devices
node server.js --demo     simulated devices and switcher, to try everything safely
node server.js --debug    real devices, printing raw TASCAM / switcher traffic, and saving
                          the switcher's tally to the captures folder
node server.js --keep-running   real devices; started again if it stops unexpectedly (what the
                          shortcuts run: see below)
```

Keep that window open while you work. Ctrl+C stops it cleanly (it closes any open EDL and
logs out of the TASCAM). Closing the window with its X now does the same (Windows allows it about
10 seconds).

**Starting it from a shortcut.** In that command prompt, once:

```
node server.js --shortcut             desktop and Start menu shortcuts (this folder's config.json)
node server.js --shortcut --startup   the same, plus one in the Startup folder: the monitor starts
                                      each time you sign in to Windows
node server.js --shortcut D:\Shows\Final\config.json   shortcuts for another config
```

Each shortcut opens a command prompt running the monitor, exactly as if you'd typed the command
with `--keep-running` (below): Ctrl+C stops it as before, and the window stays open afterwards so any
message can still be read (close it, or type `exit`). Shortcuts made before version 3.0's crash
handling don't have `--keep-running`: run `--shortcut` again to remake them. A config in another folder or with another name gets its own shortcut,
named after it, for example *TLA Record Monitor (Final)*. Run the command again after moving the
monitor's folder or installing a new Node.js. To remove a shortcut, delete it: the Startup one is in
the folder that Windows key + R → `shell:startup` opens.

Why a shortcut: double-clicking `server.js` opens Windows Script Host, and Smart App Control blocks
`.bat` and `.cmd` files, and shortcuts that came from the internet. A shortcut made on the PC isn't
marked as downloaded, and it runs Windows' own `cmd.exe` and the signed `node.exe`, so it's allowed.
That's also why the release zip has no ready-made shortcut in it. A Windows service was ruled out
(it needs an extra tool that Smart App Control would block, and it hides the server window and
Ctrl+C), and so was a signed launcher (it needs a paid code-signing certificate).

By hand, if you prefer: right-click the desktop → New → Shortcut, and type this as the location,
with your own paths (`where node` in a command prompt shows where `node.exe` is):

```
cmd /k ""C:\Program Files\nodejs\node.exe" "C:\Shows\tla-record-monitor\server.js" "C:\Shows\tla-record-monitor\config.json""
```

Name it *TLA Record Monitor*. To start it at sign-in, copy it into the `shell:startup` folder.

**If the monitor stops unexpectedly.** A dead monitor doesn't stop anything recording: the decks,
the TASCAM and REAPER keep going on their own. What stops is the watching: the alarms go quiet, the
pages say they've lost the server, and the EDL isn't logging cuts. The shortcuts (and
`node server.js --keep-running`) start it again 2 seconds later, with a line in the window saying it
stopped and why; Task Manager then shows two `node.exe`, one watching the other. If it stops three
times in a row within 30 seconds of starting, it gives up and says so: read the messages above it.
It isn't started again after Ctrl+C or the window's X, or when there's a problem to fix first (no
config file, the port already in use). An error it can't carry on from is written, with the details
for a developer, to `monitor-crash.log` next to `config.json`.

If logging was on, it carries on by itself in the same .txt and .edl when the monitor is back within
5 minutes. The .txt gets a `-- RESTART` line with the time nothing was logged, and in the .edl the shot
that was on air when it stopped runs on to the first cut after it, with a comment saying so: check that
stretch against the line cut. Back after longer (the PC was off, say), the Control page shows **EDL LEFT
OPEN** and asks: **Carry on in the same files**, or **Close that log** (its last cut then ends when the
monitor stopped). Start logging also closes it and starts new files. Started without
`--keep-running`, start it again by hand: logging carries on in the same way.

**First time, on a new PC:** with no `config.json` in the folder the server still starts, and
every page opens the Settings page. Add the decks, the TASCAM and the switcher there, press **Save**, and
`config.json` is created.

**Demo mode** simulates every device and the switcher set in Settings → Switcher (vMix, TSL or
ATEM: change the type there to try another). Settings changes work while it runs but are never
saved: demo mode doesn't write `config.json`, `runtime-state.json` or profiles. Its EDL logs go to
an `edl-demo` folder, so they never mix with real show logs.

## Updating from v2.4

Copy the new `server.js`, `public`, `tools`, `node_modules`, `package.json` and `package-lock.json`
over the old ones. Keep your `config.json` and `runtime-state.json`: they work as they are.

- Nothing in either file changes until you first press **Save** on the Settings page.
- That first Save rewrites `config.json` in the new layout and keeps the original as
  `config.backup.json`. Every later Save makes a fresh `config.backup.json` first.
- Deck names, source labels, vMix input mapping and the show name move from
  `runtime-state.json` into `config.json`, so they're in the show profile with everything else.
  `runtime-state.json` keeps armed, bypass, clip names, line TC deck and offset, the load formatted
  last, plus a copy of the labels.
- Each HyperDeck gets a drive ID from its device ID (`hd01` → `01`) and the drive name templates
  start as `DCK{drive}_LOAD{load}` (exFAT) and `Deck{drive}_Load{load}` (HFS+). Check them on the
  Settings page before the first format.
- If you need to go back to v2.4, it runs on the new files with names, labels and mapping intact.

**Don't edit `config.json` by hand while the server is running.** Use the Settings page, or stop
the server first. If the file was changed by hand while the server ran, the next Save keeps your
edited version as `config.outside-edit.json` and writes the settings that are live.

## Settings page

Third tab: **Monitor | Control | Settings**. The links under the header jump to each section. Nothing
changes until you press **Save**; the bar at
the bottom says **Unsaved changes** until then, **Discard changes** puts the page back, and the
browser warns before you leave with unsaved changes. The live updates never overwrite what you're typing.

- **Devices:** one row per device: order (▲ ▼, which is the order on every page), name, type, IP
  address, port, group, drive ID (HyperDecks: the `01` in `DCK01_LOAD2`, see Drive names below),
  source label, switcher source (vMix input, TSL source or ATEM input, for the switcher set below),
  and live status with model and firmware.
  **More** opens the TASCAM password, or REAPER's login, record path, channels, sample rate and bit depth.
  **+ HyperDeck / + TASCAM / + REAPER** add a row; ✕ removes one. With more than 8 devices the list shows the
  first 8 and **Show all** (it opens by itself when one of the others has a problem).
  **+ HyperDecks…** adds several at once: how many, the first address and the first drive ID, and each next
  deck gets the next address and drive ID (`HD 05 192.168.10.105 drive 05`, …), shown before you add them.
  **Change addresses…** is for a venue with another address range: tick the devices (every HyperDeck, a
  group, or your own pick), then either keep each one's last number on a new network (`192.168.10.105` →
  `10.0.5.105`) or number them on from a first address. An address another device already has, or one past
  .254, is said in red and the button stays greyed out. Both only change the page: Save shows what reconnects
  and asks, as for any change.
- **Show:** title, show name, theme (below), frame rate, drop frame (auto / on / off), EDL folder, 999-cut parts,
  timeline start. A new install starts with no show name: the Control page's *Ready to roll* strip says so
  until you type one in its Show box (clip and EDL file names use SHOW until then).
- **Switcher:** None, vMix, TSL or ATEM, with each one's settings and a live tally list (see
  **Switchers** under Edit decision list).
- **Drive names:** how Format names the drives, one template for exFAT and one for HFS+ (below).
- **Alarms:** low and critical media minutes, timecode-stalled seconds, the timecode check, the codec check, no video input, the video format check, start armed.
- **House settings (HyperDecks):** what every HyperDeck should be set to: codec, video input, audio
  input, audio channels, timecode input. Each is *Same as most decks* (the odd one out is flagged, the
  default), *Don't check*, or a value (every deck not on it is flagged). The monitor only reads these
  from the decks; it never changes them (the codec is changed only from the Control page's **Codec…**).- **Advanced:** poll interval, slow poll, timeout, HTTP port (used from the next start; the page
  says so), allow format.

**Theme** (Show section) changes how the three pages look: the colours, the fonts and a logo in the
header. **Standard** is the plain look; **WPT** is black and gold with the WPT mark. It changes on every
open screen as soon as you save, with no reload. The status colours stay the same in every theme
(recording red, OK green, amber warnings, the flashing alarm), so a tile means the same thing on every
show, and device names, drive names and timecode stay in the plain typeface, where 1 and I can't be
mixed up. The window title, the shortcuts, the EDL files and the logs always say *TLA Record Monitor*,
whichever theme is on.

To show a logo, put it in `public\assets\themes` next to `server.js`, named after the theme:
`wpt-logo.svg` or `wpt-logo.png` (about 3:1 wide; it's shown 30 pixels high). Without one, the header
shows the theme's mark (the word *WPT*). A logo you add isn't in the next release zip, so copy it across
when you update. A new theme is one `.css` file in that folder (copy `wpt.css`), an optional `.json`
with its name in the list, and its logo; fonts go in the folder too, so the pages look the same with no
internet.

**Test** next to a device or the switcher checks it without changing anything: it never records, stops
or formats. It reports OK with the model and firmware, or the exact problem (wrong IP, nothing on
that port, wrong password, the deck refusing a second connection). If the monitor is already
connected to that address, Test answers from that connection rather than opening a second one,
so the TASCAM's single control session is never disturbed.

**Drive names.** Each HyperDeck has a **drive ID** of its own (1 to 4 letters or numbers), separate
from its name, so renaming or reordering a deck never changes its drive names. New decks get the
number from their ID (`hd07` → `07`). Two decks can't share one. The templates build the volume
name from these tokens:

| Token | Becomes |
|---|---|
| `{drive}` | the deck's drive ID, `01` (required, or every deck's drive would get the same name) |
| `{load}` | the load number, 1 to **Loads**, chosen in the Format dialog |
| `{slot}` | the card slot number, or `USB` |
| `{show}` | the show name (file-safe) |
| `{date}` | today as YYMMDD |

The defaults are `DCK{drive}_LOAD{load}` for exFAT (`DCK01_LOAD2`) and `Deck{drive}_Load{load}` for
HFS+ (`Deck01_Load2`). Under each template the page shows the first deck's name and the longest name
any deck gets at the highest load. Save refuses a template whose longest name is over the limit (exFAT 11
characters, HFS+ 27), an unknown token, or one without `{drive}`. A template change takes effect at
the next format; it reconnects nothing and is allowed while logging. A template that puts `{load}`
somewhere is also how the monitor reads a drive's load back from its current name.

**Loads** (1 to 9, default 9) is how many sets of drives the show carries and rotates. With 3, the
Format dialog offers Load 1, 2, 3 and then Load 1 again, its − and + go round 1 to 3, and Format
refuses Load 4 or higher (the server too). The templates only have to fit at the highest load.

**What Save does.** Every field is checked first (valid IP addresses and ports, no two devices on
the same address, critical below low, and so on); mistakes are listed and marked in red, and
nothing is saved. Then the change is applied live:

- names, labels, groups, alarms and the title change without any reconnect;
- a device whose IP address, port or type changed reconnects on its own; nothing else does;
- added devices connect and removed ones disconnect;
- a new poll interval takes effect without dropping connections;
- changing the TASCAM password doesn't drop a working login: the new one is used the next time it logs in;
- moving the switcher to a new address keeps the current program source, so no false cut is logged;
- the EDL keeps logging through a save.

**Save asks first** (a list of what will happen, and an OK) before it removes or reconnects a deck
that's recording, or uses an EDL folder that can't be written. While the EDL is logging it also asks
before removing a deck mapped to the switcher, changing a deck's switcher source, renaming a mapped deck (its reel
name changes from the next cut), removing or reconnecting the line TC deck, changing or moving the
switcher, or changing how its tally is read (TSL port, version, program tally or Only from; ATEM
program M/E, re-entry or SuperSource), since cuts can be missed or logged differently from then on. Frame rate, EDL folder and
the other EDL settings can't change while logging (they're greyed out), and a deck that's formatting
can't be changed until it finishes.

**Two screens at once.** If a name, label or setting you changed was also changed on another screen
since you opened the page (the Control page, or Settings in another browser), Save shows both and
asks which to keep. Changes to different settings are simply combined.

**If config.json can't be saved** (read-only folder, disk full) the change is still live, every page
shows **SETTINGS NOT SAVED**, and it keeps retrying. If it still can't be saved at Ctrl+C, the settings
are written to `config_unsaved.json` instead.

**Show profiles** keep a whole setup ("WPT kit", "Other show") as a file in the `profiles` folder next
to `config.json`. **Save page as profile…** saves the page as it is; **Load** and **Import…** only fill
the page, so you can look before pressing Save. **Export settings** downloads the current settings
as a .json. Profiles and exports include device passwords (never the PIN), so look after them like
`config.json`.

**PIN** (off by default). With a PIN set, the Settings page and the Format button ask for it; Record,
Name clips and the monitor never do, and Stop only if you turn on **PIN for Stop** (Settings →
Advanced): then stopping a device that's recording needs the PIN too (a Stop on a device that isn't
recording, and closing the EDL log, never do). An unlock lasts 12 hours on that browser, **Lock** ends it
early, and five wrong tries lock that screen out for a minute. While no PIN is set and Format is allowed,
the Control and Settings pages say so in one amber line, with **Set a PIN** and **Dismiss** (dismissed for
every screen, and remembered after a restart). The pages are plain HTTP (no encryption), so
the PIN crosses the network as typed: anyone able to watch the show network's traffic could read it. On a
closed show network that's acceptable; it keeps the crew out of Settings rather than stopping someone
determined. Don't use a PIN you use anywhere else. **Forgotten PIN:** stop the server,
delete the `"pin"` line from `config.json`, start it again.

**Commands only from the monitor's own pages.** Any web page open in a browser on the show network
could otherwise send the monitor a Record, Stop or Arm without anyone seeing it. So the monitor refuses
a command that a browser says came from another web site (403), and one that isn't sent as JSON (415),
and notes each refusal in the server window (`REFUSED a POST to /api/cmd …`). Another site also can't
show the Control or Settings page inside its own page; the monitor page still can be, for dashboards.
After updating to this version, reload every page that was left open (F5): a page loaded from an
older version doesn't send JSON, so its buttons are refused until it's reloaded.
Scripts (curl, Companion's HTTP actions, a helper on the show PC) keep working as long as they send
`Content-Type: application/json`, for example from a command prompt:

```
curl -X POST -H "Content-Type: application/json" -d "{\"armed\":true}" http://localhost:3000/api/arm
```

A request the monitor can't make sense of is answered as wrong rather than half-done: not valid JSON
(400), over 2 MB (413), `armed` not `true` or `false` (400), Bypass for a device that doesn't exist
(404). Arm, Bypass and the show name answer with the new state (`{"armed":true}`). A command naming a
device that doesn't exist does the rest and lists that one as `no such device` in its results.

## Control page

Switch between pages with the **Monitor / Control / Settings** tabs at the top left of any page.

**Ready to roll.** A strip under the Devices heading does the pre-roll check for you. Green
**READY TO ROLL** when every device (bypassed ones aside) is online and stopped, the drives are all
from one load, each has more room than the low-media alarm, the clip names are set and carry the show
name, every HyperDeck has a picture on its input and is set up like the others (codec, video format,
inputs, timecode), the switcher is connected with every ISO deck mapped (the line TC deck may be
unmapped: it's usually the line cut), a line TC deck is chosen, and the show is armed. Otherwise amber
**BEFORE YOU ROLL** with a short list of what isn't right. Once everything records it says
**ROLLING**. **● Rec + EDL** with anything still on the list asks once (*Roll anyway?*, listing them);
it never stops you rolling. Enter answers *Not yet*, so a stray key press can't roll.

**Setup on and off.** During a show the device table shows each deck's label and switcher source as
plain text, with no ✎, no boxes and no lists, so a stray click can't rename or remap anything.
**Setup** (next to the Devices heading) turns the boxes and lists back on for the setting-up below;
press it again when you're done. A new Control tab starts in Setup whenever a HyperDeck (bypassed
ones and the line TC deck aside) has no switcher source, or no switcher is set; otherwise it starts
with Setup off. Each browser tab remembers its own choice until it's closed. While the EDL is logging,
changing a deck's switcher source asks first (*from the next cut, input 3 is logged as HD 02*), and
Cancel puts it back.

**Renaming a device** (Setup on): click the ✎ next to its name (or double-click the name), type, press
Enter. Esc, or an empty name, cancels. The new name is used everywhere: monitor tiles, logs, and
EDL files (reel names use the first 8 letters and numbers), and it's saved with the settings, so
the Settings page shows it too. While the EDL is logging, renaming a deck mapped to the switcher asks first,
because its reel name changes from the next cut. While you type, the box's tooltip shows the reel
name. A name that would give the same reel name as another device's (for example `CAM 1 WIDE` and
`CAM 1 WIDE B`, both `CAM1WIDE`) asks first, because the editor couldn't tell their clips apart.
Keep names short (about 10 characters) so they fit on the monitor tiles.

**Source labels** (Setup on): type in the Source column to say what a deck is recording, such as
PGM DIRTY, PGM CLEAN or GFX. Enter saves; clearing it removes it. The label shows under the
deck name on the monitor, next to the deck in the EDL text log, and in a deck list at the top
of every log. For a deck mapped to the switcher with no label, the switcher's name for that
source is shown in grey.

The bar above the table has the two buttons a show runs on first and biggest: **● Rec + EDL** and
**■ Stop + EDL**. Then **Select**: All, one button for each group in use (Video, Audio, or your own
groups from the Settings page) and None; on the keyboard, **A** selects all and **N** none (not while
you're typing in a box). Then the smaller **Selected only** buttons, **● Record** and **■ Stop**, which
act on the selected devices and leave the EDL alone, and Name clips, Codec and Format. A greyed-out
button's tooltip says why (*Select devices first*). No key starts or stops anything.

| Action | HyperDeck | TASCAM DA-6400 | REAPER |
|---|---|---|---|
| ● Rec + EDL | starts recording on the selected devices and starts the EDL log in one press (if the EDL is already logging, it just records) | | |
| ■ Stop + EDL | after one confirmation, stops the selected devices and closes the EDL log together. The question names what stops and what keeps recording; with nothing selected it says only the EDL log closes and nothing stops recording | | |
| ● Record / ■ Stop | yes | yes (goes through record-ready) | yes |
| Name clips | sets the record prefix; deck adds clip numbers | sets the file-name user word | no, uses REAPER's own naming |
| Format | each mounted drive (USB and card slots), exFAT or HFS+, named from the drive name template | quick format of the SSD (no name) | no |
| Codec | sets the recording codec (not while recording), then reads it back | no | no |

- **Stop** and **Stop + EDL** always ask first, in the page: what stops, whether the EDL closes, and
  what keeps recording (in green). While the show is armed and a selected device is recording, the
  Stop button in the question is greyed out for a second, so a double click can't stop the show.
- Every question on the pages is shown in the page itself, not as a browser pop-up: the status behind
  it keeps updating while it's open, **Enter never answers it** (it starts on Cancel), and Esc cancels.
- A HyperDeck's result says **recording** (or **stopped**) only once the deck itself reports it, read back
  within about a second. If it still reports otherwise, the result is red: *the deck took Record but still
  reports STOPPED*.
- Clip names apply to the **next** clip recorded, not one already rolling.
- The **Clip name** column shows the record prefix each HyperDeck reports, read from the deck. If it
  isn't what the monitor last sent (changed on the deck's front panel, or a spare deck put on that
  address), it's amber and its tooltip says what was sent.
- **Name clips** shows each selected device's full name with its length against its limit: 31
  characters for the TASCAM (the unit's limit) and 64 for a HyperDeck prefix (ours, to keep clip
  names manageable). A name that's too long is red, says why, and Apply stays greyed out. The server
  refuses a name that's too long rather than cutting it short, so the name recorded is always the
  one you saw. Drive names have their own limits, in Format (below). The template takes
  `{show} {day} {deck} {label} {load} {date}` and is remembered (see the record day, below).
- **Format** erases the media. It needs you to type FORMAT and confirm again, skips any
  device that's recording or offline, and is refused by the server if either check is missing.
  With a settings PIN set, it asks for the PIN first. **Allow format** (Settings → Advanced)
  turns it off entirely. More on naming and the load check below.
- **Codec…** sets the codec the selected HyperDecks record in (ProRes HQ, 422, LT, Proxy, DNxHD MOV or
  MXF, H.264; H.265 and DNxHR are listed for the Studio 4K Pro and Extreme only). The dialog lists each deck with its codec now and what it changes to, and starts on the
  codec most of them record; a deck that's recording or offline is skipped (stop it first). It asks
  once more, naming the decks and the codec, then reads each deck's codec back, so what the page says
  is what the deck has. A deck that can't record the chosen codec (its model or video format) refuses
  it, and its refusal is shown in red. Blackmagic says a deck may restart to change codec: it then shows
  offline for a moment and its codec is read again when it's back, so change codecs before arming. No PIN. The **Codec** column shows each deck's codec, amber when it
  isn't what most of them record. Like a clip name, it applies to the next clip.
- Every command and its result are printed in the server window and on the page.

**Activity · all screens** (at the bottom of the Control page) lists what anyone did, on any screen,
newest first: commands and each deck's result, Arm, Bypass, Start and Stop logging, renames, labels,
mapping, the show name and settings saves, each with **(from this PC)** or the address of the screen it
came from, and alarm changes in amber (green when a device is back to OK), such as
`STATUS HD 02: ALARM, OFFLINE (was OK)`. A warning shows once it has lasted two seconds.

**The log file.** Everything the server window shows is also written to `logs\monitor_<date>.log` in
the folder that holds `config.json` (a new file each day), with the date and the time to the
millisecond on every line. After a show it's the record of who pressed what and when a deck dropped.
If it can't be written (disk full), the monitor carries on, says so in its window, and catches up when
it can. Passwords never go in it. Delete old ones whenever you like; demo mode writes none.

## The record day and New day

Next to the show name at the top of the Control page is a **Day** box: the record day, such as `D03`. It
goes into:

- clip names, with `{day}` in the template (Name clips…), so day 3's clips and day 4's differ by more than
  the deck's own clip counter
- the EDL file names, after the show: `FINAL_TABLE_D03_2026-12-21_190500.txt`, and the .edl's TITLE line
  (`FINAL_TABLE_D03`) and the .txt's first line
- the record report's name: `FINAL_TABLE_D03_2026-12-21.csv`

Leave it empty and nothing changes from before. **Name clips…** now takes `{show} {day} {deck}
{label}` (the source label, CAM 1 WIDE) `{load}` (the load of the drive in the deck) and `{date}`;
a token with nothing in it is left out with its underscore. The template you apply is kept (in
`config.json`), so it's there next time and for New day.

**New day…** (next to the Day box) is the start of a record day:

1. It suggests the next day (D03 → D04); type another if you like.
2. It lists every deck's clip name for that day from the template. Apply gives them to the decks (an
   offline deck is left out; name it with Name clips… when it's back; a recording deck's new name
   is for its next clip).
3. It lists the devices that are bypassed, with their notes: tick the ones to keep bypassed, and
   the others are restored (alarms on again).
4. The record report starts a new file for the day.

It's refused while the EDL is logging (its files are named for the day they started): stop logging
first. If the day changes and the decks still have yesterday's names, the pre-roll check says
**Clip names not for day D04**.

## Record report (what should be on each drive)

At wrap, whoever offloads the drives can see what each device recorded that day without walking the
racks. The Control page lists **Record reports** under the EDL files: one per day, as **Report .csv**
(opens in Excel) and **.json**. They're saved in the `reports` folder next to `config.json`, named after
the show and the day, for example `FINAL_TABLE_2026-12-20.csv`.

There's a row for each recording, from Record to Stop:

- the device, its drive ID, the drive (volume name) and its load, and the clip name it was given
- when it started and stopped (this PC's clock), how long it recorded, and the timecode at both ends
- for a HyperDeck, the clips that recording made on that drive: how many, their names, the first one's
  timecode, where the last one ends, and their total length. The monitor asks the deck for its clip list
  a moment after Stop and compares it with the list from before Record, so clips already on the drive
  aren't counted. The .json also lists every clip on each drive.
- the room left on the drive when it stopped
- every warning and alarm while it recorded, with the time (OFFLINE, MEDIA LOW, TC …)
- from the EDL, while logging: the cuts to it that had no usable ISO recording, the cuts where its
  timecode was counted on because it was off the network, and the timecode check's lines about it

A deck that was on air (in the EDL) while not recording gets a row of its own, *not recording (on air)*,
with those cuts. The **Notes** column says when a row needs reading with care, for example a deck that
went off the network and came back stopped (the stop time is when it was seen), or one that was already
recording when the monitor started (*at least* in front of the time).

The report is written about a second after each Record and Stop, and when the monitor shuts down. If
the monitor is restarted mid-show, a deck still recording carries on in the same row. The TASCAM and
REAPER rows have no clip list (they don't give one over the network). In demo mode the reports go to
`reports-demo` instead.

## Alarms away from the screen: /api/health and the alarm webhook

The monitor page shows an alarm as a colour and a beep, which only helps if someone is looking at it.
Two ways to get the state somewhere else:

**`/api/health`**: open `http://<monitor PC>:3000/api/health` and you get a short summary that will keep
the same layout from version to version:

```
{ "product": "TLA Record Monitor", "version": "3.5", "show": "FINAL_TABLE", "status": "alarm",
  "armed": true, "total": 17, "active": 16, "bypassed": 1, "recording": 16, "offline": 1,
  "alarms": ["HD 03 OFFLINE"], "warns": [], "edl": { "active": true, "cuts": 412, "name": "…" },
  "leastRemainingSec": 5400, "leastRemaining": { "name": "HD 07", "sec": 5400, "until": "23:40" },
  "webhook": "ok", … }
```

`status` is `ok`, `warn` or `alarm`. Companion's generic HTTP module can poll it and light a Stream Deck
button. For an uptime checker that only looks at the answer code, add `?fail=alarm` (answers 503 while
anything is in alarm) or `?fail=warn` (503 on a warning too). It needs no PIN and changes nothing.

**The alarm webhook** (Settings → Alarms): a web address the monitor sends a message to when a device goes
into alarm, and again when it comes out. Point it at a tally light or a small helper on the show network, or
at a chat channel's incoming webhook (Slack's takes the `text`). Each message is JSON:

```
{ "event": "alarm", "text": "[FINAL_TABLE] ALARM HD 03 OFFLINE", "started": [{ "name": "HD 03", "issues": ["OFFLINE"] }],
  "cleared": [], "alarms": ["HD 03 OFFLINE"], "show": "FINAL_TABLE", "at": "2026-12-20T21:14:03.120Z", "health": { … } }
```

`event` is `alarm` (something went into alarm or came out while others are still in alarm) or `clear` (no
alarms left). **Send a test** next to the address sends one now (`event: "test"`), whether saved or not.

- Nothing waits for it: if the address doesn't answer within 5 seconds the monitor gives up, tries twice
  more 5 seconds apart, and carries on. A failure goes in the server window once a minute at most, and
  `/api/health` says `"webhook": "failing"`.
- The address may hold a key (a Slack one does). Treat it like the device passwords: it's shown on the
  Settings page (behind the PIN), but never in the server window, the logs, the monitor page, a settings
  change line (only its host), a saved profile or an export. Loading a profile keeps the address you have.
- It isn't sent in demo mode, so a copied config can't post made-up alarms to the real channel. Send a test
  still works there.
- Warnings (amber) don't send anything: only alarms (red, flashing).

## A production's own database: the plan helper

If your production keeps the schedule, the drive sets and the offload status somewhere else (a spreadsheet,
Airtable, a MAM), the monitor doesn't connect to it. Instead a small helper program, written for that
production, runs **on the monitor PC** and talks to the monitor through a few fixed doors. The monitor holds no
address, login or key for the database: those stay with the helper. With no helper, nothing changes: the
monitor runs a whole show without it, and without the internet.

**In: the day's plan.** The helper sends it as JSON to `POST /api/plan`, for example every 30 seconds:

```
{ "source": "Airtable helper", "staleAfterSec": 300, "problem": "",
  "day": { "name": "D03", "show": "WPT", "date": "2026-12-21", "plan": "Final table", "load": 2,
           "offload": "D02 offloading", "note": "Load 1 goes to the DIT after dinner" },
  "holds": [ { "load": 1, "day": "D02", "status": "not offloaded" } ] }
```

`source` (required) names the helper; `holds` are the loads that still carry a day not offloaded; `problem`
is what the helper says when it couldn't read the database. Everything else may be left out. The monitor
takes it only from the monitor PC itself (127.0.0.1), keeps it in memory (after a restart it waits for the
helper's next post), and logs it when it changes.

- **The Control page** shows it in one line under the Devices heading: **PLAN** D03 · WPT · Load 2 …, the held
  loads in amber, and amber when the Day or Show box doesn't match the plan. With no post for `staleAfterSec`
  (default 5 minutes) it says **Plan out of date**, and the server window says so once.
- **Format** (the load check) adds warnings, acknowledged like the others and never blocking: drives showing a
  load the plan says is still held (*not offloaded*); a load that isn't the one planned for today; and *the plan
  couldn't be checked* when it's out of date or the helper reports a problem. The Format dialog offers the
  planned load first.

**In: labels, show name, day.** A helper can set what the Control page sets, through the same doors:
`POST /api/label` `{"id": "hd03", "label": "PGM CLEAN"}` and `POST /api/show` `{"showName": "WPT", "day":
"D03"}` (any of `showName`, `day`, `nameTemplate`). Both answer with what's set now, and they stay this shape.
From a command prompt on the monitor PC, for example:

```
curl -X POST -H "Content-Type: application/json" -d "{\"day\": \"D03\"}" http://127.0.0.1:3000/api/show
```

**Out: status.** `/api/health` and the alarm webhook (above), and the record report (`reports\`).

**Trying it:** `node tools\post-plan.js tools\plan-example.json` posts the example plan every 30 seconds (edit
the file and it's sent at the next post; Ctrl+C stops, and the plan goes out of date). `--once` posts it once,
`--clear` takes it off, `--port 3009` for another port. It's also a starting point for a production's helper.

## Edit decision list

1. On the Control page, set each **ISO deck's switcher source** (vMix input, TSL source or ATEM
   input; the list shows the names the switcher sends) in the Devices table. Leave line
   cut, graphics, delay and duplicate decks as "none". If two decks record the same camera,
   map both; the first one recording is used as the source and the others are listed in the log.
2. Pick **Line TC from**: the deck recording the line cut is ideal. If it's left on
   *Computer time of day*, the PC's clock is used, which only matches if your decks are on
   time-of-day timecode and the PC's clock is accurate. If the line TC deck isn't reporting:
   - **When you start logging** (the server has only just started, or the deck is reconnecting):
     logging waits up to 5 seconds for it, then stamps the first cut at the moment you pressed the
     button, with the deck's timecode. The Control page says *Waiting for line TC* meanwhile.
   - **If it drops off the network while logging:** line timecode carries on counting from its last
     reading, the way a timecode reader freewheels. When it's back, the .txt says whether its
     timecode matched the count.
   - **If it still isn't reporting after those 5 seconds:** the PC's clock is used until it reports.
     Record timecode then jumps when it comes back.

   Each cut stamped without the deck is marked in the .txt (`[line TC counted on: HD 01 not
   reporting]` or `[line TC from PC clock: HD 01 not reporting]`), with a `-- LINE TC` line at each
   change. Meanwhile the Control page shows a warning and those cuts' line TC in amber with a `*`,
   and the monitor's EDL pill turns amber: **EDL 42 · CHECK LINE TC**.

   Logging started just after the monitor starts also waits (up to the same 5 seconds) for decks
   still connecting, so their first cuts aren't logged as offline: **Waiting for decks**.
3. Press **Start logging** before the show; press **Stop logging** after. Every program change
   on the switcher goes into the .txt immediately, and into the .edl as soon as the next cut gives it an
   out point. If the PC crashes, the .txt has every cut and the .edl has all but the shot on air.

Two files are written to the EDL folder (`edl` next to `config.json` unless you set another on the Settings page). The Control page lists each
show's files together, with its cut count and a **Download all (.zip)** link:

- **`SHOW_date_time.txt`**: a readable cut list: time of day, line timecode, the ISO deck's
  own timecode at the cut, the switcher's source number and name, and which deck(s) hold that camera.
  Cuts to sources with no ISO deck (graphics, replays) say "no ISO". A box shows
  `BOX: HD 01 + HD 02`.
- **`SHOW_date_time.edl`**: CMX 3600 for Resolve / Premiere / Avid. Record timecode = line
  timecode, source timecode = ISO deck timecode, reel = deck name (`HD01`, `HD02`…), and
  sources with no ISO deck come in as AX events named after the source, with "(no ISO recording)"
  in the comment.

### Switchers

Settings → Switcher sets which switcher the EDL follows. Whatever the switcher, the EDL gets the
same thing: the picture on program, as one source or (for a box) several.

- **vMix**: its IP address and port 8099. Each program change is a cut.
- **TSL** (Ross Carbonite, Ultrix, Acuity and other switchers that send TSL UMD 3.1 or 5.0): the
  switcher sends tally to this PC, so the monitor only listens. Set the switcher's TSL output to this
  PC's IP address and the **Listen on port** (40001 unless you change it); UDP and TCP both work.
  TSL program tally is on for everything on air (keys, boxes, both sides of a dissolve), so:
  - only sources mapped to a deck count as cameras, so a graphics key over a camera is never a cut;
  - a camera coming on is a cut (or, with **Log a mix at** set to the end, the camera before it
    going off);
  - two cameras on air together for longer than **Longest dissolve** (5 s) are a box: the cut to
    the second camera becomes one multi-camera event, from when it came on, with a `-- BOX` line in
    the .txt;
  - with no camera on air, what is on air (full-screen graphics, VT) is logged as a no-ISO event
    named after the source; several at once make one event;
  - anything on air for under two frames is ignored.

  **3.1 program tally** picks which of the four 3.1 tally bits is program (usually tally 1);
  **5.0 program tally** picks the side and colour. **Only from** follows one sender (or several,
  separated by commas) and ignores the rest: use it to follow the Ultrix's routed tally instead of the
  Carbonite's, so tally follows the camera if routes change during the show.
- **ATEM**: the ATEM's IP address (port 9910). The monitor reads the switcher like another copy of
  ATEM Software Control, and never changes anything on it. Unlike TSL, the ATEM says which input is
  on the program bus, so keys and DSKs are never cuts.
  - **Program M/E**: the M/E that is the show (M/E 1 on most switchers).
  - A mix, dip, wipe or DVE transition is logged when it starts (the incoming source is preview at
    that moment), or at its end with **Log a mix at** set to the end. At the start, a T-bar moved
    part way and back logs the cut and the cut back; at the end, it logs nothing.
  - **Re-entry** (on): when another M/E's program is on the program M/E, the EDL logs what that M/E
    shows, not "M/E 2".
  - **SuperSource** (on): SuperSource on program is a box of the sources in its boxes, the first box
    as the reel. Off: it's logged as one source with no ISO.
  - **Key comments** (off): a line in the .txt when an upstream key or DSK goes on or off air, for
    example `KEY 1 on: GFX (ATEM input 9)`. Never a cut, and never in the .edl. DSKs are noted only
    when the program M/E is M/E 1, as they're on M/E 1's output.
  - A source on program for under two frames is ignored. If the connection drops, the pages say so
    and the monitor reconnects on its own; a cut made while it was away is logged when it's back.

**A box** (TSL two cameras, ATEM SuperSource) is one event in the .edl: the first camera's deck is
the reel, and the comment names the other cameras with their decks' timecode, so the editor can
rebuild the box from the ISOs.

**Live tally.** Under the switcher settings, the Settings page lists every source the switcher
reports, with its PGM and PVW lamps, and the last 30 changes. Use it to map a new switcher (the
names are the switcher's own) and, for TSL, to check which tally bit is program: PGM must follow the
program bus only. **Test** checks the switcher without changing anything. For vMix it reports the
version and number of inputs; for the ATEM, the model, protocol version, M/Es, inputs and what's on
program. If the monitor is already connected to that address, Test answers from that connection;
otherwise it connects, reads, and disconnects. For TSL it reports what has arrived (listening for up
to 4 seconds if TSL isn't running yet) and lists this PC's IP addresses to put in the switcher.

**Recording the tally for later.** Started with `--debug`, the monitor saves everything the switcher
sends to a file in the `captures` folder next to `config.json`. To log a show again from that file
without the switcher (between shows, never on the show's own monitor):

1. Stop the show's monitor (Ctrl+C), copy `config.json` to another folder, and start the monitor on
   the copy: `node server.js C:\replay\config.json`. The copy connects to the decks and TASCAM as
   usual (it only reads unless you press a button), which is why the show's monitor must be stopped:
   the TASCAM takes one control session. With the EDL folder left as `edl`, the copy's logs go
   next to the copy, apart from the show's.
2. On the copy's Settings → Switcher, point it at the replay: vMix `127.0.0.1` port `18199`, ATEM
   `127.0.0.1` port `19910`, or TSL on port `40001` with **Only from** empty.
3. Press **Start logging** on the copy, then in a second window:

```
node tools\replay-tally.js captures\tally_2026-12-19_200102.jsonl
```

For vMix and the ATEM the replay acts as the switcher and starts when the monitor connects; for TSL
it sends the captured packets to 127.0.0.1:40001. `--speed 4` plays it four times faster.

**Long shows.** The .edl stays one file all show. Events 001–999 are standard CMX 3600; from
cut 1000 the event number has four digits (`1000 HD01 …`) and every other column stays in its
usual place. Strict CMX 3600 stops at 999, so check your NLE takes a long file before show day.
If it doesn't, tick **999-cut parts** on the Settings page: the .edl is then
written as `SHOW_date_time_part01.edl`, `_part02.edl` …, 999 events each, numbered 001–999,
lining up end to end on one timeline. Each event's comment gives its cut number in the .txt
(`CUT 1000:`), and the .txt marks where each part starts.

**Past midnight.** Record timecode follows line timecode, so when line timecode passes midnight
the .edl carries on as 24:00:00:00, 24:00:01:00 … to keep the timeline in order. The .txt marks
the spot with a MIDNIGHT line. If your NLE won't take timecode past 24 hours, set
**Timeline start** on the Settings page to `01:00:00:00`: the timeline then starts at 01:00:00:00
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
the switcher reports the cut, so expect each event to be within a frame or two. The switcher also
takes a moment to report a cut; if you consistently see cuts landing late or early in the edit, set
**Offset (frames)** (negative = earlier).

**Relinking.** HyperDeck files usually don't carry a reel name, so in Resolve set each clip's
reel name to match its deck (`HD01`…), or use the .txt log to find the shot by timecode.
If ISO decks are not jam-synced to the same timecode as the line cut deck, use the ISO TC
column, which is each deck's own timecode.

**An ISO deck that isn't recording or reporting at a cut.** Each deck on the camera on air is one of:

| At the cut | .txt | .edl |
|---|---|---|
| Recording | `HD 07` and its timecode | its reel at its timecode |
| Off the network, but it was recording when it dropped off | `HD 07 (OFFLINE: TC counted on)` and its timecode counted on from its last reading | its reel at that timecode, with a comment `ISO TC COUNTED ON` |
| Connected but stopped | `HD 07 (NOT RECORDING)`, no timecode | a gap: AX, clip name `CAM 2 - HD 07 NOT RECORDING` |
| Off the network, nothing to count from (it was stopped, or hasn't reported in this log) | `HD 07 (OFFLINE)`, no timecode | a gap: AX, `CAM 2 - HD 07 OFFLINE` ("off the network, not checked") |

Counting on works like line TC above: your decks all record the same generator timecode, so the count
lands where the deck really recorded. The .txt has an `-- ISO TC` line the first time a deck is counted
on, and another when it's back: "they match", or how far out it was, or that it came back stopped (so
its counted cuts may not have been recorded: check them in the edit). A deck still gone when logging
stops gets "counted on, not checked". Meanwhile the Control page shows **ISO TC COUNTED ON** and the
counted timecode in amber with a `*`; a gap shows `HD 07 NOT RECORDING` in amber. If the line TC deck
isn't rolling, the log flags that too.

**Timecode check.** The decks are fed one timecode (a generator looped through them), so each
recording HyperDeck, and the TASCAM, should read what the line TC deck reads. If one is more than 10
frames out (a loop cable pulled, a deck on internal timecode), its tile turns amber with
`TC +5 s 12 fr vs HD 01`, the Control page shows **TIMECODE CHECK** with both timecodes, and the .txt
gets a `-- TC CHECK` line. With no line TC deck chosen, the decks are checked against each other: the
ones that agree (more than half) are right, and any deck away from them shows `TC … vs others`; if
there's no majority, every deck shows **TC DECKS DIFFER**. If the line TC deck itself is the odd one
out (it reads 30 minutes off while three others agree), it's the one flagged (`TC −30 min vs the other
3`) and the Control page says the line TC deck is the one that disagrees (check its feed, or choose
another line TC deck). A deck set to drop frame while the
others are non-drop (or the other way round) shows **TC DROP FRAME (HD 01 is non-drop)**: fix it in
the deck's timecode setup. The Devices heading on the Control page shows the check in one line:
*TC check: 3 decks agree with HD 01 (line TC) · spread 2 fr (most 4 fr while recording)*. The spread
is how far apart the agreeing decks read, which tells you how close to the 10-frame margin your real
decks run. REAPER isn't checked (its position isn't timecode), and bypassed decks are left out.
The .txt says a deck "matches" only after it was compared and found within 10 frames. If a deck that
was out can no longer be compared (it or the line TC deck stops or drops off, or the check is switched
off), the warning clears and the line says why and that it hasn't been checked since, with how far out
it was when last compared; the start and Stop of a log list any such deck again.
Its cuts still use its own timecode, so the EDL conforms; what goes wrong is lining its clips up with
the other decks by timecode in the edit. Fix the timecode feed. It can be switched off in Settings →
Alarms → **Timecode check**.

**Codec check.** Each HyperDeck's recording codec is read when it connects and every couple of
seconds after (so a change on the deck's front panel shows), and shown on its tile and in the Control
page's Codec column. A deck on another codec from most of the HyperDecks gets an amber outline (no
flash) with `CODEC ProRes LT vs ProRes HQ`; with no single most (as many on one codec as on another)
each says `CODECS DIFFER`. Bypassed decks don't count towards the most, and an offline deck isn't
flagged. For a show that records different codecs on purpose (a proxy deck), switch it off in
Settings → Alarms → **Codec check**. The codec is changed from the Control page (**Codec…**, above).

**Video input and format.** Each HyperDeck's video format is read four times a second with its
timecode and shown on its tile and in the Control page's Video column. HyperDecks on current firmware
also say what's on their video input: with nothing there, the tile says **NO INPUT** and
**NO VIDEO INPUT**, flashing amber while the deck records (it's recording black, or nothing), amber
outline while it's stopped, and the server window logs when the picture goes and comes back. Older
firmware doesn't report the input, so for those decks only the format is shown and a missing input
can't be seen. A deck on another video format from most of the HyperDecks shows
`VIDEO 1080p25 vs 1080i59.94` (amber outline); with no single most, each says
`VIDEO FORMATS DIFFER`. As with the codec check, bypassed decks don't count and offline decks aren't
flagged. Both can be switched off in Settings → Alarms (**No video input**, **Video format check**).

**Deck setup check.** Each HyperDeck's video input (SDI, HDMI …), audio input (embedded, XLR …), audio
channels and timecode input (external, embedded, internal …) are read with its codec when it connects
and every few seconds after. A deck set differently from the others, or from the house setting in
Settings → **House settings**, shows `TC IN internal vs external` (or `VIDEO IN`, `AUDIO IN`,
`AUDIO CH`) on its tile in amber, and the Control page's Video column adds it in amber with the deck's
whole setup in the tooltip. This catches a deck left on internal timecode before it rolls, which the
timecode check only sees once the decks are recording. Fix it on the deck; the monitor never changes
these settings.
What a real deck does when its input goes mid-record (carries on, stops, or refuses to start) is on
the real-kit checklist.

## What the monitor shows

| Tile | Meaning |
|---|---|
| Red **● REC** badge | Recording, all good |
| Red outline all round, filled **PGM** chip by the name | That deck's source is on program now. The **V3** tag is its source (**V** vMix input, **T** TSL source, **A** ATEM input). A filled red badge means REC and nothing else |
| **Flashing amber** | Not recording, offline, or media critical (while armed); a HyperDeck recording with **NO VIDEO INPUT** |
| Amber outline | Media low, timecode not advancing while in record, the timecode check (**TC +5 s 12 fr vs HD 01**), the codec check (**CODEC ProRes LT vs ProRes HQ**), the video format check (**VIDEO 1080p25 vs 1080i59.94**), the deck setup check (**TC IN internal vs external**), or **NO VIDEO INPUT** on a stopped HyperDeck |
| **1080i59.94  ProRes HQ** (small, right of the source label; on a line of their own when the label is long) | The HyperDeck's video format and recording codec; amber and outlined when it isn't what most decks have. **NO INPUT** in red: nothing on its video input |
| **REC 1:23:45 · RUNS OUT 23:40** (small, under the room bar) | Time recorded since Record, and the clock time (the show PC's) its media runs out if it keeps recording. **≥** before the time: it was already recording when the monitor started watching it, so it has recorded at least that long |
| Bottom line | The clip name (record prefix, as the deck reports it) and the load of the drive it records to: `WPT_CAM1 · LOAD 2` (*no clip name* in italics if none is set). Hover it for the deck's address, model and drive. Offline, it shows the address and the error, for whoever goes to find the deck |
| Thin bar under Remain | Room left, as a share of the most seen on the drives in it (full on a fresh drive); amber and red with the media alarms |
| Grey, faded | Bypassed |

When everything is fine the banner also says which device runs out first, and when:
`ALL 16 RECORDING · least room HD 12, 2h 41m (until 23:40)`. The Control page's Remain column adds
the run-out time too (`2h 41m → 23:40`).

**Wall mode**: for a big screen across the room, open `http://<monitor PC>:3000/?wall`. The tiles grow to
fill the screen, whatever its size or shape, and the top shows only the title, the clock and the banner:
no tabs, Sound, Armed or Bypass, so a stray click on the wall PC can't disarm the show or bypass a deck.
(Sound needs a click on the page to start, so there's none on the wall: use a screen people look at, or
the alarm webhook.)

**Armed / Disarmed**: disarm during setup and breaks. **Bypass**: hover a tile (on a tablet or touch
screen the button is always there, bottom right of each tile). Bypass asks for a short note (optional:
`spare, no drive`), shown on the tile and asked about at New day; **Note** on a bypassed tile changes it
without restoring the device. While anything is
bypassed, the banner says so at its right in every state, alarm included: `2 BYPASSED: HD 03, HD 07`
(the names up to three; hover it for all of them), so a bypass left on from rehearsal is never hidden.
**Drives summary.** Next to the Devices heading, the Control page shows which load the drives in the
decks are from, read from their names: `Drives: LOAD 2 on all 16` when they match, amber when they
don't (`Drives: LOAD 2 on 15 drives · LOAD 1 on HD 07`). A drive whose name doesn't fit a template
is listed as "not from a template".

### Formatting a load

A **load** is one set of drives, one per deck, with the same load number. To format the next set:
select the decks (All), press **Format…**.

- **Filesystem** starts on the one used last; **Load** starts on the next load (last formatted
  Load 1 → Load 2; after the last load (Settings → Drive names → Loads, 9 unless set) it goes back
  to 1). Change it with − / + or type the number. The dialog shows
  when the last load was formatted ("Last formatted: Load 1, today 18:42").
- Every drive gets its name from the template with no typing: `DCK01_LOAD2` … `DCK16_LOAD2`.
  Switching to HFS+ changes them to `Deck01_Load2` … The template itself is changed in Settings.
- A name can still be changed by hand for one drive (only letters, numbers, `_` and `-` can be
  typed). It's marked **edited** and stays as typed when you change Load or filesystem; **↺** puts the
  template name back. Each name has a character counter; one that's too long, empty, or the same as
  another drive's is marked in red and Format stays greyed out. Names are never shortened
  automatically: the server refuses a name that doesn't fit, so you always get the name you saw.
- **Load check.** Before Format is allowed, the drives chosen are checked against what they're
  named now, and the dialog warns about:
  - drives that aren't all from one load (a drive from another set is in);
  - drives that already show the load about to be written (formatting the same load twice usually
    means the wrong set is in);
  - drives that show the load formatted last (they may be the set that was just recorded on and
    not yet offloaded).

  With a warning, Format stays greyed out until you tick **I've checked these drives: format
  anyway**. The server makes the same check, and if a drive is swapped after you ticked, it refuses
  the format and shows the new warning. The check assumes loads are numbered in order, so a set
  that comes back for reuse gets the next load number.
- After formatting, each name is **read back from the deck**. If the deck reports a different name
  (for example it kept fewer characters), the result says so in red. The load formatted and the
  time are kept in `runtime-state.json`, so the next format starts on the next load, even after a restart.
- The TASCAM SSD has no volume name; it's a quick format, as before.
- **Left out.** Selected devices that can't be formatted now (recording, offline, no media) aren't
  listed one by one: the box at the top counts them ("Left out: 14 recording, 1 offline") and names
  them. The load check sits above the drive list, so its tick box is always in view.
- **Beside the Format button**, one line says what pressing it will do ("Erases 3 drives on 3 devices
  (exFAT, Load 2)") or the one thing still in its way: no drive ticked, a name to fix, the load check
  to tick, or FORMAT to type.

**Sound**: click in each browser that should beep.

## Device setup notes

- **HyperDecks**: port 9993, no setup. If a deck refuses the connection because another client
  holds it, the monitor says so and keeps retrying. USB drives on the deck's USB port are found automatically
  and shown as "USB"; the format dialog pre-ticks whichever drive the deck is recording to. Formatting by slot and record prefix need reasonably
  current HyperDeck firmware; older decks will report an error on the Control page.
- **TASCAM DA-6400**: port 23. The password (Settings, **More** on its row) is the unit's network password (default `DA-6400`).
  Close the DA-6400 Control iPad app and any Companion connection to it; the unit may
  allow only one network control session.
- **vMix**: its TCP API is on port 8099 and needs no setup.
- **TSL switcher** (Carbonite): in the switcher's TSL/UMD output (or tally device) setup, send TSL
  3.1 or 5.0 to the monitor PC's IP address on the port set in Settings (40001). The first time,
  Windows Firewall asks whether Node.js may receive on the network: allow it on private networks.
  If Test says nothing arrives, check that prompt was allowed and the switcher sends to the right
  address.
- **ATEM**: give it a fixed IP address on the show network (ATEM Setup); USB control isn't
  supported. The ATEM takes a limited number of network control connections: the monitor uses one,
  alongside ATEM Software Control, Companion and any hardware panel. New ATEM firmware sometimes
  needs a library update, so re-test after updating the ATEM.
- **REAPER**: Preferences → Control/OSC/web → Add → Web browser interface, port 8080.
  The record path (Settings, **More**) lets the monitor calculate time remaining from free disk space.

## Checking the monitor itself (npm test)

After an update, or before taking a new version to a show, you can have the monitor test itself on this PC.
From a command prompt in the monitor's folder, with no mock-devices window open:

```
npm test
```

It runs the checks of the timecode maths, the drive and clip names and the settings, then starts the mock
devices and a second copy of the monitor on port 3119, on this PC only (127.0.0.1), and records, jumps a
deck's timecode, takes a deck off the network, logs 3,000 fast cuts, stops, formats a mock drive through
the load check and checks the EDL files. It takes about three minutes and ends with `# fail 0` when all is
well. It never reads or changes your `config.json` or `runtime-state.json`, and never talks to the real
decks. `npm run test:unit` runs only the quick checks (a second).

## Making a release (tools\release.js)

Each release zip gets a new version number, never one used before, and an entry in `CHANGELOG.md`:

```
node tools\release.js set 4.1.0
```

sets the number in `server.js`, `package.json` and `package-lock.json` (it refuses one that isn't above the
current). Change it in README.md, CLAUDE.md and REAL_KIT_CHECKS.md too, add the CHANGELOG.md entry, and commit.

```
node tools\release.js zip
```

checks that everything is committed, the three files agree, the changelog and README have the version and no
zip was made for it before, runs `npm test`, and writes `release\tla-record-monitor-v4.1.zip` with the build id
(review 1.7) and `node_modules` (run `npm ci` first). `node tools\release.js check` runs the checks alone.

## Before show day

All device control and the switcher/EDL path were tested against simulated devices, not real
hardware. **`REAL_KIT_CHECKS.md`** is the list of checks to do on the real kit, between shows. Bench-test each function on your actual decks, **especially Format**, using
media with nothing on it you need.
