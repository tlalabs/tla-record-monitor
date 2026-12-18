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
  the real deck IPs, the TASCAM password, and the deck names, labels and vMix mappings.
- Format must keep its safety checks: typed FORMAT confirmation, a second confirm, skip recording
  or offline devices, a server-side recheck of live deck state, and the `allowFormat` switch.

## Running it

Windows, from a command prompt in this folder (double-clicking `server.js` opens Windows Script Host
and fails; Smart App Control blocks unsigned `.bat` files):

```
node server.js                         real devices, ./config.json
node server.js --demo                  everything simulated, including vMix
node server.js --debug                 print raw TASCAM / vMix traffic
node tools/mock-devices.js             mock HyperDecks, TASCAM and vMix on 127.0.0.1
node server.js tools/mock-config.json  the real drivers against those mocks (port 3009)
```

Pages: `/` monitor, `/control` control. Ctrl+C shuts down cleanly (closes the EDL, logs out of the TASCAM).

## Files

- `server.js`: everything server-side, in one file, in this order:
  - config and `runtime-state.json` loading; timecode math (`tcToFrames` / `framesToTc`, NDF and DF)
  - `Device` base class: state, alarm levels (`snapshot()`), timecode extrapolation (`tcAt()`)
  - `TcpDevice`: reconnect with backoff, watchdog, connect timeout
  - `HyperDeck`: Ethernet protocol on TCP 9993. Every command goes into a FIFO and each reply
    below 500 answers the oldest command that can accept it (5xx are unsolicited). Polls are dropped
    to resync if replies go missing; user commands never are. Media are keyed by device name so a
    USB drive reported as both "slot 3" and an external device is counted once.
  - `Tascam`: DA-6400 TELNET on TCP 23. Login: send Enter → "Enter Password" → password →
    "Login Successful". Commands are `0` + hex code + LF CR, at least 20 ms apart. Telnet IAC
    negotiation is stripped and refused.
  - `Reaper`: REAPER web interface, `GET /_/TRANSPORT`, record `/_/1013`, stop `/_/1016`.
  - `VMix`: vMix TCP API on 8099. `SUBSCRIBE ACTS` for program changes, `XMLTEXT vmix/active` polled
    every 500 ms as a backstop, `XML` every 5 s for input titles.
  - `edl`: the EDL logger. Writes a `.txt` cut list (appended per cut) and a CMX 3600 `.edl`.
  - `Sim` / `SimVMix`: demo-mode simulators.
  - HTTP server: `/events` (server-sent events, full snapshot 4×/s), `/api/*` endpoints.
- `public/index.html`: monitor page. Rebuilt from the snapshot on every update.
- `public/control.html`: control page. The table is built once and updated in place, so typing in
  a field isn't wiped by the 4×/s updates. Keep that property for any new inputs.
- `config.example.json`: config template. The user's real `config.json` is not in git.
- `runtime-state.json` (created at run time): armed, bypass, show name, deck names, source labels,
  vMix mapping, clip prefixes, EDL reference deck and offset.
- `tools/`: mock devices and their config. Mock output goes to `tools/mock-edl/`.

## Conventions

- **No npm dependencies**, except the ATEM library planned in `NEXT_VERSION.md` item 4a. Plain
  Node 18.15+.
- Device names, labels and anything from devices go through `esc()` before going into HTML.
- File-safe names use `safeName()`: anything outside `A–Z a–z 0–9 _ -` becomes `_`.
- Volume name limits: exFAT 11 characters, HFS+ 27. TASCAM file-name user word: 31.
- The user runs Windows. Give command-prompt instructions, not bash.
- After any change: `node --check server.js`, run demo mode, run against the mocks, and look at the
  pages. Use a headless browser for screenshots if one is installed; otherwise ask the user to look.

## Verified vs unverified

Tested only against mocks written from the manufacturers' documentation. Not yet confirmed on real
hardware. Treat these as open questions, and use `--debug` captures from the real kit to settle them:

- TASCAM: the login sequence and whether a second control session is refused.
- HyperDeck: the device names reported for USB drives (`external drive list`), names with spaces,
  the exact `216 format ready` token reply, and whether 11-character exFAT names are kept in full.
- vMix: that ACTS plus polling neither misses nor doubles cuts on fast cutting.

Confirmed on the real kit: the HyperDecks connect and report status; the TASCAM originally
disconnected repeatedly (fixed in v2.1 by the login sequence above, but not yet re-confirmed).

## Known limits being fixed in v3

See `NEXT_VERSION.md`. Most urgent: CMX 3600 event numbers are three digits, so the `.edl` is
invalid past 999 cuts, and shows run 1,000–2,500+.
