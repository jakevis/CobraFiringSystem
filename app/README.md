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
resends it, including after a network error or reconnect. Releasing early
sends nothing, and so does a finger that leaves the button's own bounds
during the hold, by any amount: the fill resets and sliding back in does not
re-arm it; a new touch is needed. Play is off while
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
  rows of 6, square. On a phone and in iPad portrait the modules on the
  channel follow right under the grid, each with its key, igniter and
  voltage, both batteries, signal, how many cues have continuity and when it
  was last heard; the last command sits at the bottom of the screen. In iPad
  landscape the channels, modules and last command are in a side panel. Hold
  a cue about 0.6 s (the cell fills blue in TEST, red when LIVE), then
  release on it, to send one fire command. The result appears as a toast.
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

### Signing team (once per Mac)

The app is signed by the company team, not a Personal Team. The team id is
kept out of the repository: put it in `app/.env.local` (git-ignored by
`.env*.local`):

```
APPLE_TEAM_ID=XXXXXXXXXX
```

The 10-character id is shown in the Apple Developer account under
Membership details. `npx expo prebuild --platform ios` (and
`scripts/testflight.sh`, which runs it) loads that file, and
`plugins/withLocalAppleTeam.js` writes the team into the generated
`ios/` project, so Xcode, `xcodebuild` and `npx expo run:ios --device` all
sign with it. Without the variable nothing is set and the team is picked in
Xcode instead (step 3 below). That choice is lost on `prebuild --clean`.

Signing is Xcode automatic signing, either with an App Store Connect API key
(see TestFlight below; no Apple account in Xcode needed) or with the Apple
account signed in to Xcode (Xcode > Settings > Accounts). The first signed
build creates the signing certificate and profile, and registers the bundle
id `io.woofy.cobrabridge` on the team if it is not registered yet.

Two config plugins keep the build working with Xcode 27 and the iOS 27 SDK
(both re-applied by every prebuild):

- `plugins/withExpoModulesFromSource.js` builds the Expo modules from source:
  Expo's precompiled modules are tied to an older Swift compiler and fail
  to build with Xcode 27.1. The first build takes longer.
- `plugins/withSceneLifecycle.js` adopts the UIScene lifecycle (a
  `SceneDelegate` plus an Info.plist scene manifest). Without it an app
  built with the iOS 27 SDK is stopped at launch on iOS 27 ("UIScene life
  cycle is required for apps built with this SDK"). Expo does this itself
  from SDK 57; the plugin can go when the app moves to it.

### TestFlight (no cable needed)

A Release build has the JavaScript compiled in (Hermes bytecode in
`main.jsbundle`) and runs without Metro; the dev-client launcher is not
part of a Release build.

```
scripts/testflight.sh                    # prebuild, archive, export an App Store Connect IPA
scripts/testflight.sh --build-number 7   # choose the build number (default: UTC yyyymmddHHMM)
scripts/testflight.sh --upload           # the same, then upload to App Store Connect
scripts/testflight.sh --upload-only      # upload the last archive again
```

Output is in `ios/build/testflight/` (archive, `export/CobraBridge.ipa`,
the generated ExportOptions plists, and the xcodebuild logs `archive.log`,
`export.log`, `upload.log`). The logs contain the team and key ids; on a
failure the script shows only their last lines, with the ids masked. The
version comes from `app.json` (`version`); the script sets the build number
in the generated Info.plist, and every upload of the same version needs a
higher one. Upload goes through Xcode (`destination` `upload` in the export
options).

Credentials: if `asc.env` exists in `ASC_CREDS_DIR` (default
`~/.wooftracks/ios-credentials`, outside the repository), the script signs
and uploads with that App Store Connect API key. The file sets
`ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_PATH` (the `AuthKey_<id>.p8`
file; a relative path is relative to that folder). The key needs the Admin
role. Without the file the Apple account signed in to Xcode is used.

Headless runs (SSH or a background session) often cannot see the login
keychain, so the development key that normally signs the archive is out of
reach. With an API key and no signing identity in sight, the script then
builds the archive unsigned and the export signs the app with a
cloud-managed Apple Distribution certificate. That needs no key on the Mac.
It refuses to do this once the app has entitlements, because an unsigned
archive carries none. Setting `KEYCHAIN_PASSWORD` in the environment instead
unlocks the login keychain for codesign; it is optional.
`ITSAppUsesNonExemptEncryption` is false in `app.json`: the app only talks
plain HTTP on the local network, so App Store Connect does not ask the
encryption question for each build.

Once, in App Store Connect (needs the Account Holder, Admin or App Manager
role; the Account Holder must have accepted the latest agreement under
Business):

1. Apps > + > New App: platform iOS, name "Cobra Bridge" (any name not
   already used), primary language, bundle ID `io.woofy.cobrabridge` (it
   appears in the list once the first signed build has registered it), a
   SKU of your choice, User Access. Create.
2. The app > TestFlight > + next to Internal Testing: name a group,
   optionally tick Enable automatic distribution, Create.
3. In that group: Invite Testers, tick yourself, Add. Internal testers must
   be App Store Connect users on the team.
4. After `scripts/testflight.sh --upload` and processing: in the group, Add
   Builds (skip if automatic distribution is on). The invitation arrives by
   email; accept it in the TestFlight app on the iPhone and the iPad, then
   install.

### Running on a real iPhone or iPad (dev client, by cable)

For development against Metro on this Mac. Debug builds have no
JavaScript inside; they load it from `npm start`.

Once per device and Mac:

1. Set the signing team (above), then `npx expo prebuild --platform ios`.
2. Connect the iPhone or iPad by cable, unlock it and tap Trust on it. If
   iOS asks for Developer Mode the first time Xcode uses the device, turn
   it on (Settings > Privacy & Security > Developer Mode; the device
   restarts) and confirm.
3. Open `ios/CobraBridge.xcworkspace` (the workspace, not the
   `.xcodeproj`). In the project navigator select the CobraBridge project,
   then under TARGETS the CobraBridge target, then the Signing &
   Capabilities tab. "Automatically manage signing" on; Team: the company
   team (not "Personal Team"); Bundle Identifier `io.woofy.cobrabridge`.
   Xcode registers the device and makes the profile; wait until no error
   is shown under Signing Certificate.
4. Pick the device as the run destination for the CobraBridge scheme and
   Product > Run, or from the terminal: `npx expo run:ios --device` (lists
   the connected devices; it passes `-allowProvisioningUpdates` itself).

Each session:

1. The Mac and the device on the same WiFi. On the Mac: `npm start`.
2. Open Cobra Bridge on the device. The dev-client launcher lists the Mac
   under Development servers (found over Bonjour); tap it. Or scan the QR
   code `npm start` prints with the Camera app (it opens an
   `exp+cobra-bridge://expo-development-client/?url=...` link), or type
   `http://<Mac's LAN IP>:8081` in the launcher.
3. Allow Local Network when iOS asks. If it was denied: Settings > Cobra
   Bridge > Local Network. Without it neither Metro nor the bridge can be
   reached.
4. If the device cannot reach Metro, the macOS firewall may be blocking
   incoming connections to `node`.

On-device test checklist (issue 5):

- [ ] Hold-to-fire sends exactly one fire after a full hold (fill complete,
      heavy haptic, then release).
- [ ] A short tap sends nothing.
- [ ] Pressing, then dragging off the cue before release, sends nothing.
- [ ] Haptics: heavy tap when the hold completes; success or error
      notification when the bridge replies; a light tick on tab changes.
- [ ] STOP is a plain tap (iPad sidebar; Fire and script screens on the
      phone).
- [ ] iPad: rotate both ways, Split View; the sidebar / rail switch over.
- [ ] Local Network prompt appears once; the bridge is found at
      `cobra-bridge.local` and, after switching, at its IP.

### Real bridge

On a device on the same WiFi as the bridge, leave the address at
`cobra-bridge.local`. If `.local` names do not resolve, use the IP shown on
the bridge's status page, or join the bridge's own WiFi (`cobra-bridge-XXXX`)
and pick `192.168.4.1`. iOS asks for Local Network permission the first
time. Plain HTTP to the bridge is allowed by `NSAllowsLocalNetworking` (which
covers `.local` names and IP addresses; iOS 17 and later otherwise refuse
plain HTTP to an IP) and an exception for `cobra-bridge.local` (`app.json`).
The app resolves `cobra-bridge.local` through the system resolver (a plain
`fetch`), not by browsing Bonjour services, so it needs no
`NSBonjourServices` entry; the `_expo._tcp` entry in Debug builds is the dev
launcher's and is removed from Release builds.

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
- The bridge firmware has the script lines (`time_cs`, `desc`,
  `length_cs`), the play (`script`, `row`, `paused`), pause, resume, step,
  `scripts` and `fired` commands, the `show` line and `POST /api/restart`.
  The app also accepts `time`, `description` and `length`, and copes with
  older firmware: without `/api/scripts` the Scripts tab says so, without a
  `show` line the script view says the firmware does not report progress,
  and without `/api/restart` the Restart button reports `not_supported`.
- The firmware's `show` line has no `paused` field; the mock's does, and the
  app shows PAUSED only when it is present and true. Pause, resume and step
  have not yet been tried on a real remote (see
  `../docs/protocol/verified.md`, "Not yet tested").
- The bridge's control endpoint has no authentication yet (see the firmware
  README's security note); use it only on a trusted network.
- Working name "Cobra Bridge", bundle id `io.woofy.cobrabridge` (both in
  `app.json`).
