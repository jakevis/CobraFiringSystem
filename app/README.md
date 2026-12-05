# Cobra Bridge app

An iPhone/iPad app (Android later) for the ESP32 bridge attached to a COBRA
18R2 firing remote (see [../firmware/README.md](../firmware/README.md)). It
shows the remote's mode, the module list with continuity, and sends the
bridge's control commands: fire a cue, stop, refresh modules, set a module's
igniter type and voltage, set the remote's channel, and play/pause/resume
scripts stored on the remote.

React Native + Expo (SDK 56, React Native 0.85, React 19, TypeScript strict,
new architecture), with an Expo dev client. Version 1 talks to the bridge's
HTTP API over WiFi; a Bluetooth LE transport carrying the same
newline-delimited JSON can be added behind the same interface
(`src/api/transport.ts`, `BridgeTransport`). No accounts, no analytics, and
no network calls other than to the bridge.

## Safety model

Arming is physical: only a person at the remote (ARM button) and at each
module (key) can arm anything. The app never sends anything that arms.

The app has two unlocked states, and they look nothing alike:

- **TEST** (blue, flask icon, "TEST FIRE" / "Rehearse"): the remote is in
  TEST. Cues and Play are unlocked so a show can be checked end to end:
  commands reach the remote, the remote shows them, nothing fires. Module
  keys do not matter in TEST.
- **LIVE** (red, warning icon): the remote reports ARMED. A cue is unlocked
  only on a channel where a module reports its key in ARM; holding it fires.

Everything is locked, with the reason shown, when there is no fresh status
(older than 3 s), the remote is not open on USB, the bridge firmware does
not offer the firing commands, or the bridge reports no remote. The app
sends a fire (or Play) command only after a deliberate press-and-hold,
re-checks the rule at release, sends it exactly once, and never retries or
resends it, including after a network error or reconnect. Play is off while
a show is already running (stop it first). Pause, Resume and STOP work
whenever a show is running, in TEST or ARMED.

STOP is always available and is a plain tap (in the iPad sidebar, at the
bottom; on a phone, on the Fire and script screens).

## Screens

- **Status**: connection to the bridge (connected / searching / error with
  the reason, and a note when the fallback IP is in use) and the age of the
  last good status, marked STALE after 3 s; the remote's mode as a large
  banner (TEST blue, ARMED red); remote channel, battery (0-9), firmware;
  bridge USB state and IP. A Tools card with "Refresh modules" and
  "Restart bridge" (`POST /api/restart`): tap, then tap again within 4 s to
  confirm; the reply appears as a toast. Pull to refresh.
- **Modules**: each module's type and bank, channel, two battery levels,
  signal (dBm, closer to 0 is stronger), igniter and voltage, key TEST/ARM,
  when it was last heard (dimmed when not heard for 30 s) and an 18-cue
  strip. Tap a module for its cue grid and to set its igniter (eMatch /
  clip-on) and voltage (9, 12, 14.8, 18, 24 V): the reply appears as a toast,
  then the new value once the module reports it.
- **Fire**: a banner that says which state it is in: LOCKED (and why),
  TEST FIRE ("Remote is in TEST: cues are sent but nothing fires.") or LIVE
  ("ARMED: holding a cue fires it."); a channel picker (a key icon marks a
  channel with a key in ARM); the 18 cues as the module lays them out, 3
  rows of 6, square; the modules on the channel and the last command. Hold a
  cue about 0.6 s (the cell fills blue in TEST, red when LIVE), then release,
  to send one fire command. The result appears as a toast.
- **Scripts**: the scripts stored on the remote (`GET /api/scripts`) and
  each one's events (time mm:ss.cc, channel, cues, description). "Hold to
  rehearse" in TEST, "Hold to play" when ARMED; Pause and Resume whenever a
  show is running. STOP always.
  While a script runs, the script shows elapsed time, a progress bar across
  the script length with a tick per event, past events marked and the next
  one highlighted with a countdown, from the bridge's `show` line
  (`{"t":"show","running":true,"script":0,"elapsed_cs":483,"next_event":3,"age_ms":40}`).
  Status is polled every 250 ms while a script runs. Past / next comes from
  the bridge's `next_event`; only the clock is advanced locally between polls
  (at most 1 s past the last report).
- **Settings**: bridge address (`cobra-bridge.local` by default; quick picks
  `192.168.4.1` for the bridge's own WiFi and, in development builds,
  `localhost:8787` for the mock), fallback IP, status polling interval,
  remote channel, bridge firmware version (`/api/version`), and a raw
  recent-frames viewer (`/api/frames`).

Cue colours are the same everywhere (module strip, module grid, Fire grid),
with a legend: green = continuity, red = fired, flashing = firing now. A cue
that is fired and still shows continuity is shown fired. Fired cues come
from the bridge's per-channel `fired` lines.

The look: a dark design system (`src/theme.ts`), grouped rows with
hairlines, coloured chips with icons, a custom icon set for this domain
(`src/components/icons/`, gallery at `/Icons` on the web build), press
states, toasts for command results, and haptics on native (hold complete,
success, error). The header (phone) or sidebar (iPad) has a connection pill;
tap it for details and Retry. Data dims when status is stale. Reduced
motion turns off pulsing and slides.

On an iPad (768 pt and wider) a left sidebar replaces the tabs, with the
mode and connection pills at the top and STOP at the bottom (a narrow rail
between 768 and 1023 pt, e.g. Split View or portrait). Modules and Scripts
show the list beside the selected item, Status is a dashboard of tiles,
Settings uses two columns, and in landscape the Fire grid sits beside the
channels, modules and last command. Phones keep bottom tabs.

Status is polled every second (configurable) while the app is in the
foreground. Polling stops, and the request in flight is cancelled, when the
app goes to the background.

### Fallback IP

`.local` names are sometimes slow or fail to resolve. While the address is a
name and the bridge answers, the app saves the bridge's IP from its `net`
line (shown and editable in Settings, kept per address). If the name then
fails two status polls in a row, the app polls that IP instead (same port)
and says so in the connection banner; it tries the name again every 15 s and
goes back to it once it answers. Only status reads move: a control command,
a Play or a restart is sent once, to whichever address is in use at that
moment, and is never resent on any path.

## Running it

```
cd app
npm install
npm test             # unit checks (parser, status model, can-fire rule, commands)
npm run typecheck
npm run lint
```

### Without hardware: the mock bridge

```
npm run mock-bridge                       # http://localhost:8787
npm run mock-bridge -- --armed --key-arm  # start ARMED, every module key in ARM
npm run mock-bridge -- --old-firmware     # no /api/scripts, `fired` or `show` lines
npm run mock-bridge -- --port 8788        # another port
```

It serves `/api/status`, `/api/scripts`, `/api/frames`, `/api/version` and
`/api/control/send` and `/api/restart` with an 18R2 in TEST, a 36M (banks A and B on channels
0 and 1), an 18M on channel 2 with continuity on cue 1, and a 5-event
script "BridgeTest". As on the real remote, `{"cmd":"mode","mode":"arm"}`
is ignored and a fire in TEST is accepted but fires nothing. Type in its
terminal: `a` toggle ARMED, `k` toggle the 18M's key, `u` unplug / replug
the remote's USB, `d` drop off the network for 10 s, `r` reset. The same
over HTTP:
`curl -X POST localhost:8787/mock/arm -d '{"armed":true}'`,
`curl -X POST localhost:8787/mock/key -d '{"module":2,"key":"ARM"}'`,
`curl -X POST localhost:8787/mock/usb -d '{"open":false}'`. A fire or Play
in TEST is accepted and logged but marks nothing fired; ARMED marks cues
fired (with a module key in ARM). With USB unplugged every control command
is refused with `usb_not_open`.

Play runs the script on the mock: the `show` line advances, and each
event's cues are marked fired when its time comes (if the remote is ARMED
and a module on that channel has its key in ARM, as for fire); pause,
resume and stop act on the run. In TEST the run advances but nothing is
marked fired. `/api/restart` replies, then the mock is
unreachable for 3 s and comes back with uptime from 0 and no fired cues.

### In a browser (web build)

```
npm run web            # dev server: expo start --web --port 8090
npm run build:web      # static build into dist/ (git-ignored)
npm run serve:web      # serves dist/ on port 8090 on all interfaces (--port N for another)
```

Each tab has its own URL: `/Status`, `/Modules`, `/Modules/2`, `/Fire`,
`/Scripts`, `/Scripts/0`, `/Settings`, and the browser tab title follows the
screen. `?bridge=<address>` on any URL sets the bridge address, e.g.
`http://localhost:8090/Fire?bridge=localhost:8787` for the mock.

From a phone browser on the same WiFi as the bridge:

1. On a computer on that network: `npm run build:web && npm run serve:web`.
   It prints the computer's LAN address, e.g. `http://192.168.1.20:8090`.
2. On the phone open that address (plain `http://`, not https), and set the
   bridge address in Settings, or add it to the URL:
   `http://192.168.1.20:8090/?bridge=cobra-bridge.local`. If `.local` does
   not resolve on the phone, use the bridge's IP (shown on Status), and the
   fallback IP takes over once it has been learned.
3. Optionally "Add to Home Screen".

It must be served over plain http from the LAN: browsers block requests
from an https page to the bridge's http API (mixed content). The bridge
sends CORS headers, so the page and the bridge may be on different hosts.
`serve:web` answers any unknown path with `index.html`, so direct links and
reloads work; another static server needs the same "single page" fallback.

### iOS Simulator

```
npx expo prebuild --platform ios     # generates ios/ (git-ignored)
npx expo run:ios                     # builds, installs and starts Metro
```

In the app, Settings -> Bridge address -> `localhost:8787 (mock)`. The
simulator reaches the Mac's localhost directly.

To rebuild only the native app: `xcodebuild -workspace ios/CobraBridge.xcworkspace -scheme CobraBridge -sdk iphonesimulator -configuration Debug -derivedDataPath ios/build`.
After that, `npm start` serves the JavaScript to the dev client.

### Real bridge

On a device on the same WiFi as the bridge, leave the address at
`cobra-bridge.local`. If `.local` names do not resolve, use the IP shown on
the bridge's status page, or join the bridge's own WiFi (`cobra-bridge-XXXX`)
and pick `192.168.4.1`. iOS asks for Local Network permission the first
time. Plain HTTP to the bridge is allowed by `NSAllowsLocalNetworking` and an
exception for `cobra-bridge.local` (`app.json`).

The redesign added native modules (`expo-haptics`, `expo-linear-gradient`,
`react-native-svg`): rebuild the dev client (`npx expo run:ios`) before
using it with this JavaScript.

## Layout

```
App.tsx, index.ts         entry
src/api/                  bridge protocol: types, NDJSON parser, status model,
                          command builders, BridgeTransport + HTTP implementation
src/lib/                  can-fire rule (safety.ts), connection reducer, formatting
src/theme.ts              colours, spacing, radii, type scale, mode colours (TEST / LIVE)
src/hooks/                useBridge (context: settings, polling, fallback IP, send), useScripts,
                          useNow, useLayout (tabs / rail / sidebar breakpoints), useCommand
                          (send once + toast + haptics), useReducedMotion
src/components/           ui.tsx (Tap, Chip, Button, Section, Row, Tile, EmptyState...),
                          BridgeBits (connection pill, mode chip/hero, Fire banner, STOP),
                          Cues, ModuleBits, HoldButton, Toast, Screen
src/components/icons/     custom SVG icons (24 pt grid, rounded strokes, currentColor)
src/lib/haptics.ts        haptics (no-op on web)
src/screens/              Status, Modules, Module detail, Fire, Scripts, Script detail, Settings,
                          IconGallery (/Icons, not in the tabs)
src/navigation/           custom tab bar / sidebar (TabBar.tsx), Modules and Scripts stacks,
                          web URLs (linking.ts)
docs/screenshots/         iPhone and iPad screenshots, icon gallery
src/storage/settings.ts   address and poll interval (AsyncStorage)
scripts/mock-bridge.ts    the mock bridge
scripts/serve-web.ts      serves the web build (dist/) on the LAN
scripts/verify-model.ts   unit checks (npm test)
```

## Notes

- Field names come from `firmware/main/ble_json.c`. Unknown line types are
  ignored and fields of the wrong type read as unknown, so newer firmware
  does not break the app.
- The script lines and the play/pause/resume/step, `scripts` and `fired`
  commands are being added to the firmware. The app follows the work in
  progress (`time_cs`, `desc`, `length_cs`; play takes `script`, `row`,
  `paused`) and also accepts `time`, `description`, `length`; check these
  once that firmware lands. Without `/api/scripts` the Scripts tab says so.
- The `show` line and `POST /api/restart` follow the app brief; the
  firmware does not have them yet. Without a `show` line the script view
  says the firmware does not report progress; without `/api/restart` the
  Restart button reports `not_supported`. The mock's `show` line also
  carries `paused` (optional; the app shows PAUSED when it is true).
- The bridge's control endpoint has no authentication yet (see the firmware
  README's security note); use it only on a trusted network.
- Working name "Cobra Bridge", bundle id `io.woofy.cobrabridge` (both in
  `app.json`).
