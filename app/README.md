# Cobra Bridge app

An iPhone/iPad app (Android later) for the ESP32 bridge attached to a COBRA
18R2 firing remote (see [../firmware/README.md](../firmware/README.md)). It
shows the remote's mode, the module list with continuity, and sends the
bridge's control commands: fire a cue, stop, refresh modules, set a module's
igniter type and voltage, set the remote's channel, and play/pause/resume
scripts stored on the remote. It also builds scenes and shows (the
library), records which firework is wired to each cue, and sends a show to
the remote.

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
bottom; on a phone, on the Fire and script screens, and in the run bar
above the tabs on every other tab while a script runs or the remote is
ARMED). STOP is never dimmed, including when the status is out of date.

## Screens

- **Status**: connection to the bridge (connected / searching / error with
  the reason, and a note when the fallback IP is in use) and the age of the
  last good status, marked STALE after 3 s; the remote's mode as a large
  banner (TEST blue, ARMED red); remote channel, battery (0-9), firmware;
  bridge USB state and IP. A Tools card with "Refresh modules" (one
  tap), "Restart bridge" (`POST /api/restart`) and "Restart remote" (both:
  tap, then tap again within 4 s to confirm); the reply appears as a toast.
  Pull to refresh. While a show load is waiting for the remote, the
  "Load waiting for the remote" card (see Shows, Send to remote) is shown
  under the mode. **Restart remote** resets the remote's cue lights and
  fired record. It uses the drive route only
  (`POST /api/drive/start?reboot_remote=1`): the bridge sends 0x24 and
  restarts into drive mode, the remote reloads the bridge's stored
  `cobra.csv` and is back by itself in about 30 s. Loading a file replaces
  every script on the remote, so the button is offered only when the stored
  CSV (`GET /api/drive/csv`) holds the remote's current scripts: same
  number, and for each the same name and event count (`src/lib/remoteRestart.ts`);
  otherwise it is greyed out with the reason. The app never sends a plain
  0x24: without a drive there the remote can stay off USB until its power
  button is pressed (`docs/protocol/verified.md`). Progress: restarting and
  reloading (seconds), then "Remote back after N s" with the script count,
  or after 90 s a note to use the remote's power button.
- **Modules**: each module's type and bank, channel, two battery levels,
  signal (dBm, closer to 0 is stronger), igniter and voltage, key TEST/ARM,
  when it was last heard (dimmed when not heard for 30 s) and an 18-cue
  strip. Tap a module for its cue grid and to set its igniter (eMatch /
  clip-on) and voltage (9, 12, 14.8, 18, 24 V): the reply appears as a toast,
  then the new value once the module reports it.
  **Wire up**, the other view at the top of Modules (`/Modules?view=Wire up`),
  is the wiring checklist for the field: a show picker (the same picked show
  as Library Cues), then per channel the cues in order with the firework for
  each (two lines on a phone), and a tick per cue (stored as
  `"wired": true`): the whole row is the tick target. With the module live,
  a continuity dot per cue ("cont."/"open" beside it on an iPad):
  ticked with no continuity is called out in red, "Wired, but no
  continuity", and counted under the total ("12 of 40 wired", then "2 wired
  with no continuity"); unticked with no continuity is a quiet "Not wired";
  "Continuity, but nothing planned here" is flagged; with continuity
  unknown (no bridge, module not live) nothing is said. Runs of empty cues
  fold into one line. Below: cues of this show that none of its scenes use,
  and its scenes' events on an empty cue, as "Ch 0 · cue 12" (tap one to
  open the scene in the Library). With no shows it says to make one in
  Library > Shows, with a button that goes there (the same in Library Cues).
  It works from the library, so it shows with no bridge too; continuity
  needs the module live. A cue with rack tubes also shows them and the
  wire each needs ("Tubes A1-A2  Wire 2 m").
  Two more views sit beside the list (`&wire=Loading map`, `&wire=My racks`).
  **Loading map** draws each rack of the show from above, front at the
  bottom, with the module on its side: every tube has its number, channel
  and cue, a colour and shape per kind of shell, and its e-match: quiet for
  the shortest, a white "2 m" tag for a longer one, an amber "1m+0.4" for a
  splice. Tap a tube to light up its whole cue, tick it wired or change its
  tubes; tap the module to pick its side and gap (with how many longer
  wires each side takes). A module that feeds two racks stands at one of
  them; "Space between racks" then counts, and the other rack shows it dashed
  at the end nearest to it. Shells with no tube are filled from the labels in
  their names or in firing order, never over tubes already set. **Layout** moves
  a whole show: shortest wires, grouped by shell type, or firing order.
  **My racks** records the racks (rows, tubes, spacing, height; numbering
  under More) and the e-match lengths owned. How the wire is worked out:
  docs/scene-library.md, "Racks and wire".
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
  each one's events (time mm:ss.cc, channel, cues, description). Above the
  list, which library show the remote holds: "Matches Show 1" (the same
  comparison as "Check the remote" after a send) or "Differs from every
  show in the library". "Hold to
  rehearse" in TEST, "Hold to play" when ARMED; Pause and Resume whenever a
  show is running. STOP always. "Remove all scripts" erases every script on
  the remote (tap twice; off while a script runs); the library is not touched.
  While a script runs, the script shows elapsed time, a progress bar across
  the script length with a tick per event, past events marked and the next
  one highlighted with a countdown, from the bridge's `show` line
  (`{"t":"show","running":true,"script":0,"elapsed_cs":483,"next_event":3,"age_ms":40}`).
  Status is polled every 250 ms while a script runs. Past / next comes from
  the bridge's `next_event`; only the clock is advanced locally between polls
  (at most 1 s past the last report). If the status goes out of date while a
  script runs, a line says "Connection lost: the remote keeps running the
  script", the wording keeps the last known mode (a rehearsal stays
  REHEARSING and "Just passed", never "fired"), the clock and timeline dim,
  and STOP stays at full colour.
  **Paused** (at the remote or from the app): PAUSED on the script, the
  Scripts list and the run bar, the clock stands, "Next" says "Paused"
  instead of a countdown, nothing flashes, and Resume is the button on
  offer. The bridge sends no `paused`; `src/lib/showPause.ts` works it out
  from the `show` line (elapsed standing still for 0.6 s while progress
  frames keep coming) and the `remote` line (`script` started, not
  running). After the app's Pause or Resume the new state shows at once,
  until a status read agrees (at most 3 s).
  **Preview** (live simulation): when the script matches a library show
  (the whole show the remote holds, else this one scene in a show, by the
  same comparison as "Check the remote"; `src/lib/livePreview.ts`), a
  "Preview" switch on the script shows the show's simulation driven by the
  remote's clock: it moves with the run, stands when it is paused, and
  shows an empty sky ("Starts with the show") when this script is not
  running. It has no controls of its own. Caption: "Simulation. The queue
  shows what the remote has fired." iPad landscape and wide web windows:
  the script list folds away, the simulation on the left, clock, controls
  and the queue on the right. "Scripts" at the top of the script page
  (beside its name) shows the list again, with "Matches ..." and Remove all
  scripts, in place of the simulation; "Show the preview" above the list,
  the Preview switch or picking a script folds it away again. Preview off
  keeps the list beside the script. iPad portrait:
  the simulation on top (about a third of the screen), the rest below.
  Phones: a 16:9 panel (at most 35% of the screen) between the controls and
  the queue. On by default on iPad, off on phones, remembered per device
  class (`previewWide` / `previewPhone` in settings). With no match: "No
  preview: this script does not match a show in the Library."
  The screen stays on while a script runs on the remote (running or
  paused, from the app or the remote; up to 2 minutes with the bridge out
  of reach) and while the show preview plays (`src/hooks/useKeepAwake.tsx`,
  expo-keep-awake; the web build uses the browser's wake lock where there
  is one).
- **Library**: stock, shows, each show's cue map and scenes. Stock
  and scenes are shared; each show has its own planned modules (the
  library's list until they are changed in the show) and its own cue map
  (which firework is on which cue, the firing positions, where each module
  stands). The Cues part (and Wire up under Modules) works on one show,
  picked at its top (remembered on this device; with one show it is that
  show). These live on the bridge (`/api/library`, one JSON document) and
  on this device, **not on the remote**: the Scripts tab shows what the
  remote holds now. Four parts, picked at the top in the order the work is
  done (Stock, Shows, Cues, Scenes; Stock when none is given), and **Paste
  import**, **Import file** and **Export library** beside the saved-state
  line on every part. The note at the bottom says how much of the bridge's
  store the library takes ("On the bridge: 28 KB of 124 KB used"; the limit
  from `GET /api/library/info`), with a hint to export and delete shows once
  it is over 80%:
  - *Stock*: the fireworks owned before they are on a cue (`stock`
    section), grouped by category, each with how many are owned and how
    many each show's cue map uses ("used by Bench: 3, Evening: 2 · you own
    10": the pieces on the cues whose `stock_id` is its id, each cue
    counting its `qty`, so a cue with four shells counts four). Every show
    fires for real and uses up what is on its cues, so "left" is owned
    minus what is already fired minus the pieces on cues in all shows that
    are not archived: "none left", "N left" or "over by N", and an item the
    shows together need more of than owned is flagged at the top ("49s Gold
    Crown is over by 2: Christmas 3 + New Years 1, you own 2, 1 fired").
    An archived show is named ("archived (not counted): Christmas 28") but
    claims nothing. Each row: "you own 96 (4 × 24)" and, when some are
    fired, "fired 36"; the count line at the top adds "· 102 fired". Add,
    edit (name, category with suggestions, how many, **Fired (pieces)**,
    seconds, shots, calibre, supplier, product code, notes) and delete (tap
    twice); deleting an item that cues use keeps the firework name on those
    cues and removes only their `stock_id`. The Fired field is where a
    mistaken "Archive as fired" can be corrected by hand.
  - *Shows*: a named, ordered set of scenes, each with its own cue map.
    The show page is the show's hub: with a bridge there, whether the
    remote holds it ("On the remote", "Remote has a different version (N
    scenes differ)", "Not on the remote", from the remote's script list,
    read when the page opens; `src/library/remoteCheck.ts`); "Cue map: N
    cues" (opens Library Cues with this show picked), "Wire up: X of N
    wired" (opens Modules Wire up with this show picked), "Packing list"
    and "New scene in this show" (creates one, adds it at the end, opens
    it). Delete show is at the bottom.
    **Archive and export** (`src/components/ShowArchive.tsx`): **Archive
    show** asks "Did you fire it?" with **Archive** and **Archive as fired**.
    An archived show keeps its scenes, cue map and packing list (and can
    still be changed and sent; Send warns "Archived: its fireworks are not
    reserved in Stock") but claims no stock; its page starts with
    "Archived" (or "Archived · fired 21 Dec 2026") and **Unarchive**.
    Archive as fired adds the show's pieces to each stock item's `fired`
    and stamps the show (`fired`, `fired_pieces`). Unarchiving a fired show
    asks "Put its fireworks back in stock?": **Yes, put them back** (a
    mistake: `fired` goes down again, never below 0) or **No, they were
    fired** (they stay fired, the date is kept as "Last fired"; the show
    claims its fireworks again, so Stock shows what to buy to fire it
    again). The Shows list puts archived shows in their own "Archived"
    group below, folded. **Export show** saves one file with the show, its
    scenes, the stock items it uses and the modules it needs
    (`cobra-show-<name>-<date>.json`; iPhone/iPad: written to the cache
    folder and handed to the share sheet with React Native's Share, so Save
    to Files, AirDrop or Mail; web: a download). After exporting an
    archived show, **Delete from the bridge** (tap twice) removes it and
    the scenes only it uses, saying how much room that frees and that the
    file is the only way back.
    **Packing list** (`/Library/show/<id>/packing`): what to pull from
    stock for the show, from its cue map (`src/library/packing.ts`). One
    row per stock item, grouped by category (cakes, shells, then the rest),
    with the pieces (sum of `qty`) and, for packs, "pull 9 packs of 6 (2
    spare)"; product code and supplier small; "only N owned" when short.
    Cues with no stock item are listed by name under "Not in stock list".
    "Also": cues per planned module and igniters (one per piece). Each row
    has a tick box for "pulled", kept on the device only
    (`src/storage/packing.ts`, per show; "Clear ticks"), never written to
    the bridge. Share (iOS share sheet) or Copy (web) gives the list as
    plain text.
    **New show**, when there are shows already, asks whether to start with
    an empty cue map or a copy of another show's (optionally its scenes too). Sending is blocked when two
    scenes share a trigger channel and button, the show is empty, it has
    over 100 scenes or a scene is not valid; other findings are warnings.
    "Show the file" shows the CSV. **Send to remote** warns that it replaces
    every script on the remote, uploads the file (`POST /api/drive/csv`) and
    checks the bridge stored all of it (the `bytes` in the reply). Which way
    it then loads is decided from the status (`sendRoute` in
    `src/lib/remoteRestart.ts`) and said on the sheet before the press:
    - *Remote ARMED, or a script running*: not sent ("The remote is ARMED.
      Set it to TEST first, then send.").
    - *Remote answering and cabled straight to the bridge* (its `usbdev`
      line has `parent` 0 and no hub, class 9, is on the bus): one press,
      "Send and restart the remote". The app asks whether the firmware can
      restart the remote (`POST /api/drive/start?reboot_remote=1`
      `{"restart":false}`, which such firmware refuses with 400 and older
      firmware takes as a plain arm), then sends
      `POST /api/drive/start?reboot_remote=1`: the bridge restarts the remote
      into drive mode, the remote reads the file and is back in about 30 s
      (the same route and progress tracking as Restart remote). Steps on
      screen: "File stored on the bridge", "Remote restarting and reading
      the file", "Waiting for the remote to come back", "Checking what the
      remote holds"; then "Check the remote" runs by itself and the result
      shows. After 90 s without the remote: "The remote is not back after
      90 s. If the bridge is back but the remote is not, switch the remote
      off and on at its power button, then press Check the remote." Never
      behind a hub: there the remote can stay off USB until its power
      button is pressed.
    - *Otherwise* (on the hub, not answering, no `usbdev` lines, or older
      firmware): the way below, with one line saying why, e.g. "The remote
      is on the hub, so the bridge cannot restart it."

    The manual way arms drive mode for the next power-up (`POST /api/drive/start`
    `{"restart":false}`), then lists the steps at the remote: remote off,
    bridge cable from the hub straight to the remote, remote on (lights
    circle while loading; all 18 green = loaded, all red = failed), then
    remote off, cable back on the hub, remote on. "Check the remote" reads
    `GET /api/drive` (did the remote read the whole file) and re-reads the
    remote's script list and compares it with the show, scene by scene:
    name, event count, length, trigger (when the bridge reports it) and,
    when the bridge sends the events, each event; it lists what differs, so
    an older script with the same name is not taken as loaded. "Cancel the
    load" clears the arm (`POST /api/drive/stop`). Closing the sheet leaves
    the load waiting: while `GET /api/drive` says `armed` (read when the
    show page or Status comes to the front, then every 15 s while it stays
    there; the last answer is kept while the bridge is out of reach), a
    "Load waiting for the remote" card on the show page (above Send) and on
    Status names the show last uploaded from this device and has the steps,
    "Check the remote" and "Cancel the load" (`src/components/DriveLoad.tsx`).
  - *Cues*: planned modules, one `modules` entry per physical module: an
    18M covers its channel; `{"channel":N,"type":"36M"}` covers N (bank A)
    and N+1 (bank B), and every channel list names them "36M <name> bank
    A/B". A module that would overlap a planned one is refused. "Add the N
    modules the bridge sees now" turns the two live records of a 36M (same
    parent id) into one entry. An older document with a 36M as two entries
    on N and N+1 is read as one. Then per channel the 18 cues with the
    firework on each (name, optional duration in seconds, notes). The
    firework can be picked from stock (search; each shows how many are
    left after every show's cues, and the picked one what is left after
    this cue and which other shows use it): that sets `stock_id` and copies the name and the duration; a
    free name still works, and "Not from stock" removes the link. With a
    stock item picked, "How many on this cue" (default 1) sets the cue's
    `qty` (several pieces fired together, e.g. four shells; left out when
    1). A cue row then reads "4 × name" (also in Wire up and the cue
    picker), unless the name already starts with the count. The preview
    fires that many shells, a little apart.
  - *Scenes*: a scene is one script for the remote: name, trigger button
    (1-18, STEP, AUTO-FIRE), optional trigger and return channel, and timed
    events (time, channel, cue, optional note). New, duplicate (gets the next
    free trigger button), delete (at the bottom; tap twice; also takes it
    out of its shows). The list says which show(s) each scene is in. A scene
    in no show has "Add to <show>" under the show pick in its editor (with
    several shows, pick the show first).
    An event is picked from the channels of the planned modules, merged with
    the modules the bridge sees now (with their continuity), and shows the
    firework on each cue from the cue map of the scene's show (in several
    shows: a pick at the top of its events; in none: the only show, else
    none). The editor shows the length and flags a cue used twice, a cue
    with nothing in that cue map and events
    out of time order (with "Sort by time"). Names and notes cannot hold
    commas, quote marks or line breaks (the remote's file is CSV).
    **Preview** (on a scene, and on a show) plays it full screen as a rough
    fireworks picture from the library, with play/pause, scrub and names on
    or off ([../docs/simulation.md](../docs/simulation.md)).
  - **Import** (`/Library/import`; **Import file** opens the file picker at
    once): **Choose a file** (iPhone/iPad: the document picker,
    expo-document-picker, read with expo-file-system; web: a file chooser,
    or drop a file anywhere on the page) or paste. An export file (a show
    or the whole library, as a file or pasted) is recognised by its
    `"cobra_export"` header and previewed item by item
    (`src/components/ExportImport.tsx`, rules in `src/library/exportDoc.ts`,
    docs/scene-library.md "Export files"): New (added), Already here
    (skipped), or different from the one here: a show or scene is added as
    a copy ("Christmas (imported)"), a stock item or module keeps yours,
    each with a **Replace** button. A library file onto a non-empty
    library also offers **Replace the whole library**, behind its own
    confirm ("Replace everything"). The result is validated (warnings
    shown, errors block) and checked against the bridge's size limit
    before anything is written; then one library edit.
    **Paste import**: paste an AI assistant's answer
    (prose and a ```` ```json ```` fence are fine; on the web a "Paste from
    clipboard" button too). The app takes the first JSON object with
    `"v":1` (docs/scene-library.md, "Import"), then offers **Add items**
    (match by id, modules by channel; pasted fields replace, others kept; a
    pasted cue entry takes its channel and cue, a pasted module replaces the
    ones it overlaps) or **Replace with** (each pasted section replaces that
    section). A cue map in the paste (inventory, positions, module
    positions) goes into one show: the paste's `"show"`, the only show, or
    the one picked on the screen. The preview lists per section what is added, updated and
    removed or replaced (tap a count for the names), new warnings, and the
    validation errors, which block Apply. Apply is one library edit, saved
    through the sync engine like any edit. Code: `src/library/importDoc.ts`,
    `src/library/validate.ts` (the same checks as `tools/scenes.py
    validate`), `src/screens/ImportScreen.tsx`.
- **Settings**: bridge address (`cobra-bridge.local` by default; quick picks
  `192.168.4.1` for the bridge's own WiFi and, in development builds,
  `localhost:8787` for the mock), fallback IP, status polling interval,
  remote channel, bridge firmware version (`/api/version`), and a raw
  recent-frames viewer (`/api/frames`).

Cue colours are the same everywhere (module strip, module grid, Fire grid)
and mirror the remote's own ARM-view lights, with a legend: green =
continuity, red = fired, red with a white ring and pulsing = the last cue
fired (a static ring with reduced motion), flashing = firing now, and on
the module and Fire screens a dark cell with a red ring = a cue a script
on the remote uses but with no igniter (the remote's TEST view shows those
red). A fired cue overrides continuity. Below the grid a line lists the
fired cues with source and age ("Fired: 10, from the app, 2 min ago";
"not yet confirmed by the remote" until a read lists it), with the note
that it shows what the remote reports as fired and clears when the remote
restarts; with no module listed the Fire screen still shows it, per
channel. Fired cues come from the bridge's fired-this-session record
(`fired_session` / `fired_cues` lines, `firmware/README.md`), or the
per-channel `fired` lines on older firmware.

**What the remote records as fired** (verified on 6.1.9): every fire
command through the bridge, in TEST or ARM, and script fires; a cue pressed
on the remote itself only while the remote is armed. In TEST the app adds
"Cues pressed on the remote are recorded only while the remote is armed
(module keys can stay on TEST)." **Rehearsal:** arm the remote by hand and
leave the module keys on TEST: cues pressed on the remote are recorded and
shown, and nothing fires. The app has no arming control (the remote ignores
the USB arm command).

The look: a dark design system (`src/theme.ts`), grouped rows with
hairlines, coloured chips with icons, a custom icon set for this domain
(`src/components/icons/`, gallery at `/Icons` on the web build), press
states, toasts for command results, and haptics on native (hold complete,
success, error). The header (phone) or sidebar (iPad) has a connection pill;
tap it for details and Retry. Data dims when status is stale (never STOP).
On a phone, while a script runs or the remote is ARMED, a slim run bar sits
above the tabs on every tab: the mode, the running script and its time,
and STOP (the same stop as everywhere). Tap the bar to open the running
script. It is not shown on Fire or on a script's page, which pin their own
STOP and mode. Reduced
motion turns off pulsing and slides.

On an iPad (768 pt and wider) a left sidebar replaces the tabs, with the
mode and connection pills at the top and STOP at the bottom (a narrow rail
between 768 and 1023 pt, e.g. Split View or portrait). Modules and Scripts
(and Library scenes and shows, when the content is 900 pt or wider) show the
list beside the selected item, Status is a dashboard of tiles,
Settings uses two columns, and in landscape the Fire grid sits beside the
channels, modules and last command. Phones keep bottom tabs.

Status is polled every second (configurable) while the app is in the
foreground. Polling stops, and the request in flight is cancelled, when the
app goes to the background.

### The library and the bridge

The library is one JSON document on the bridge (`GET /api/library` with
`ETag: "<rev>"`; `PUT` with `If-Match: "<rev>"`, 409 when someone saved
first; `GET /api/library/info` for the rev). The AI assistant on the Mac
writes to the same document, so the app expects it to change underneath it.
Fields the app does not know are kept when it saves.

- Every edit goes to the device's copy at once (AsyncStorage, with the rev
  it was based on and which items changed) and is
  sent to the bridge about 0.7 s later. With the bridge off or out of reach
  editing carries on, and a quiet line under the tabs says "On this device
  only: not saved to the bridge yet"; it is sent when the bridge answers
  again. Tap the line to sync now.
- With nothing to send, the app checks the bridge's rev every 5 s and loads
  a newer document.
- The copy is kept per bridge: under the bridge's fixed device id (the
  `device` field in `GET /api/library/info`, also in `hello` and
  `/api/version`) once seen, since the bridge moves between networks and
  its address changes; the address -> device map is remembered, so an
  offline start at a known address finds the copy. A copy kept under the
  address (before the id was seen, or older firmware without `device`,
  which stays address-keyed) moves to the device key the first time the id
  is seen; unsaved edits move with it (merged onto a copy already there
  from another address).
- If the bridge's rev is lower than the rev the copy was based on, its
  store was wiped or replaced. Nothing is overwritten: a banner gives the
  counts on each side and offers "Put this device's copy on the bridge" or
  "Use the bridge's". (With nothing on this side, the app simply follows
  the bridge.)
- On 409 the app fetches the bridge's document and puts back only the items
  changed here. If none of those was changed on the bridge too, it saves
  again at once. If one was, a banner names it (with the bridge's name for
  it) and offers "Keep mine" or "Use the newer one".
- Code: `src/library/` (model, CSV, checks, rebase in `sync.ts`, the engine
  in `engine.ts`), `src/api/library.ts`, `src/hooks/useLibrary.tsx`,
  `src/storage/library.ts`.

The CSV for a show (`src/library/csv.ts`): per scene in show order a header
row `trigger_channel,trigger_button,,return_channel,,name`, then its events
sorted by time as `hh:mm:ss.ss,channel,cue,description` (the event's note,
else the name in that show's cue map, else empty), then `end`, CRLF line endings. A unit
test checks it against `../examples/cobra.csv` byte for byte.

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
npm test             # unit checks (parser, status model, can-fire rule, commands; library, CSV, sync; stock, import; send route)
npm run typecheck
npm run lint
```

### Without hardware: the mock bridge

```
npm run mock-bridge                       # http://localhost:8787
npm run mock-bridge -- --armed --key-arm  # start ARMED, every module key in ARM
npm run mock-bridge -- --old-firmware     # no /api/scripts, `fired` or `show` lines
npm run mock-bridge -- --port 8788        # another port
npm run mock-bridge -- --cable direct     # remote straight on the bridge (default: behind a hub)
npm run mock-bridge -- --cable direct --never-back  # a send/restart never brings the remote back
npm run mock-bridge -- --cable direct --no-reboot-remote  # firmware without ?reboot_remote=1
npm run mock-bridge -- --report-paused    # old mock: `paused` in the show line (the real bridge has none)
```

It reports the device id `0123456789ab` (`MOCK_DEVICE=...` to change it) in
`hello`, `/api/version` and `/api/library/info`, and serves `/api/status`,
`/api/scripts`, `/api/frames`, `/api/version`,
`/api/control/send`, `/api/restart`, the library (`/api/library`, in memory,
with rev, `ETag`, `If-Match` and 409) and enough of drive mode for the send
flow (`/api/drive/csv`, `/api/drive/start` with `"restart": false` or
`?reboot_remote=1`, `/api/drive/stop`, `/api/drive`), with an 18R2 in TEST, a 36M (banks A and B on channels
0 and 1), an 18M on channel 2 with continuity on cue 1, and a 5-event
script "BridgeTest". As on the real remote, `{"cmd":"mode","mode":"arm"}`
is ignored and a fire in TEST is accepted but fires nothing. Type in its
terminal: `a` toggle ARMED, `k` toggle the 18M's key, `u` unplug / replug
the remote's USB, `d` drop off the network for 10 s, `r` reset, `p` start
the first script from the remote's own button, `z` / `x` pause / resume
at the remote (`POST /mock/remote-pause`, `/mock/remote-resume`). A pause
is reported as the real bridge does: no `paused`, elapsed frozen, `count`
rising, `remote.script` running false, `mode_raw` 18. The same
over HTTP:
`curl -X POST localhost:8787/mock/arm -d '{"armed":true}'`,
`curl -X POST localhost:8787/mock/key -d '{"module":2,"key":"ARM"}'`,
`curl -X POST localhost:8787/mock/usb -d '{"open":false}'`.
The `usbdev` lines follow the cabling: `c` (or `POST /mock/cable
{"cable":"direct"}` / `{"cable":"hub"}`) switches between the remote behind
a hub and straight on the bridge; with the remote unplugged its line is
gone. `?reboot_remote=1` plays the bridge's restart (down 8 s, drive mode,
down 4 s, remote back at about 27 s holding the uploaded file's scripts)
when the remote is direct; behind a hub, or after `POST /mock/never-back
{"on":true}`, the remote stays off USB (as on the bench) until
`/mock/usb {"open":true}`.
`POST /mock/load` (or `l`) acts as the remote powering up with the bridge
as its drive: the uploaded CSV becomes the script list. `POST
/mock/library-touch` changes the library as another writer would (renames
the first scene), for trying a conflict; `POST /mock/library-wipe` (or
`w`) empties the store and sets its rev back to 0, as an erased bridge;
or PUT a document with curl:
`curl -X PUT localhost:8787/api/library -H 'If-Match: "3"' --data-binary @lib.json`.
A fire is recorded
as fired in any mode, as on the real remote (`fired`, `fired_session` and
`fired_cues` lines, source `app`); Play in TEST marks nothing fired.
`POST /api/drive/start?reboot_remote=1` (with a CSV stored) plays the
Restart remote sequence: down 8 s, up in drive mode with the remote off
USB, the remote reloads the CSV, down 4 s, the remote open again at about
27 s with the fired record empty. `GET /api/drive/csv` returns the stored
file. With USB unplugged every control command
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
`/Scripts`, `/Scripts/0`, `/Modules?view=Wire up` (`&wire=Loading map`, `My racks`), `/Library` (`?tab=Shows`, `Cues`, `Scenes`; Stock by default),
`/Library/scene/<id>`, `/Library/show/<id>`, `/Library/show/<id>/packing`, `/Library/import`, `/Settings`, and the browser tab title follows the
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

### On this Mac (Designed for iPad)

```
npm run mac                  # prebuild, Release build for this Mac, then open it
scripts/mac.sh --no-open     # build only
scripts/mac.sh --open        # open the last build
```

Builds the iOS app as "Designed for iPad" for an Apple silicon Mac, Release
configuration with the JavaScript compiled in, so it needs no Metro. It is
signed with the team's Apple Development certificate (signing team below);
the first build registers the Mac as a development device. The build is
`ios/build/mac/Build/Products/Release-iphoneos/CobraBridge.app`, the log
`ios/build/mac/build.log`. macOS will not `open` that iOS bundle directly
("incorrect executable format"), so the script copies it into the wrapper
layout macOS uses for iOS apps (`ios/build/mac/Wrapped/CobraBridge.app`,
with `Wrapper/` and a `WrappedBundle` link) and opens that; it can be
dragged to Applications. The first time codesign uses the signing key,
macOS may ask for the login keychain password ("codesign wants to access
key"); Always Allow stops it asking again. To use the mock bridge, type
`localhost:8787` in Settings -> Bridge address (the Release build has no
mock shortcut).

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
                          command builders, BridgeTransport + HTTP implementation,
                          library.ts (library store and drive mode over HTTP)
src/library/              scenes, shows, inventory, stock: model, CSV, checks, channels,
                          rebase and migration (sync.ts), the sync engine (engine.ts),
                          full validation (validate.ts), paste import (importDoc.ts),
                          export files and their merge (exportDoc.ts), racks, tubes and
                          e-match lengths (racks.ts)
src/lib/                  can-fire rule (safety.ts), connection reducer, formatting,
                          saving / opening a file (files.ts: share sheet, document picker, web download)
src/theme.ts              colours, spacing, radii, type scale, mode colours (TEST / LIVE)
src/hooks/                useBridge (context: settings, polling, fallback IP, send), useScripts,
                          useNow, useLayout (tabs / rail / sidebar breakpoints), useCommand
                          (send once + toast + haptics), useReducedMotion
src/components/           ui.tsx (Tap, Chip, Button, Section, Row, Tile, EmptyState...),
                          BridgeBits (connection pill, mode chip/hero, Fire banner, STOP),
                          Cues, ModuleBits, HoldButton, Toast, Screen
src/components/icons/     custom SVG icons (24 pt grid, rounded strokes, currentColor)
src/lib/haptics.ts        haptics (no-op on web)
src/screens/              Status, Modules (Modules / Wire up: WireUpPanel, LoadingMap, RacksPanel), Module detail, Fire, Scripts, Script detail, Settings,
                          Library (Stock / Shows / Cues / Scenes), Scene editor, Show editor, Packing list,
                          Import (file or paste; ExportImport.tsx for export files), ShowArchive.tsx
                          (archive / unarchive / export / delete from the bridge),
                          IconGallery (/Icons, not in the tabs)
src/navigation/           custom tab bar / sidebar (TabBar.tsx), Modules, Scripts and Library stacks,
                          web URLs (linking.ts)
docs/screenshots/         iPhone and iPad screenshots, icon gallery
src/storage/settings.ts   address and poll interval (AsyncStorage)
src/storage/library.ts    the device's copy of the library, per bridge device id (or address)
src/storage/packing.ts    packing-list ticks, per show, this device only
scripts/mock-bridge.ts    the mock bridge
scripts/serve-web.ts      serves the web build (dist/) on the LAN
scripts/verify-model.ts   unit checks (npm test)
scripts/verify-library.ts library checks: CSV vs examples/cobra.csv, checks, rebase, engine,
                          device-id migration, wiped store
scripts/verify-import.ts  stock, validation, paste import (and the examples/import fixtures)
scripts/verify-export.ts  archived and fired shows (stock left, the archive story), export files: contents,
                          merge rules, round trips, whole-library replace, size limit
scripts/verify-send.ts    Send to remote: restart or manual (cabling, ARMED, old firmware), usbdev parsing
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
- The firmware's `show` line has no `paused` field (the mock's has one only
  with `--report-paused`); the app works a pause out itself (Scripts,
  above). A pause at the remote was seen on 6.1.9; the app's pause, resume
  and step have not yet been tried on a real remote (see
  `../docs/protocol/verified.md`, "Not yet tested").
- The bridge's control endpoint has no authentication yet (see the firmware
  README's security note); use it only on a trusted network.
- Working name "Cobra Bridge", bundle id `io.woofy.cobrabridge` (both in
  `app.json`).
- Native modules: expo-document-picker (Import file) was added in December
  2026; expo-file-system was already in the build (a dependency of expo)
  and is now listed directly. A native build after pulling this needs the
  pods installed: `scripts/testflight.sh` does it (`expo prebuild` runs
  `pod install`); for an Xcode or dev-client build run
  `cd ios && pod install` first.
