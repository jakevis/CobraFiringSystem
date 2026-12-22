# Show simulation

A rough moving picture of a scene or show, built from the library: the
right colour, at roughly the right time, roughly the right kind and height
of effect, on a night sky. It is a rehearsal aid for checking order,
spacing and pacing, not a physics simulation and not a promise of what the
real product looks like.

Code: `app/src/sim/` (pure, tested by `app/scripts/verify-sim.ts`), the
component `app/src/components/ShowSimulation(.web).tsx`, and the full-screen
preview `app/src/screens/SimPreview.tsx` (the **Preview** button on the scene
and show editors), and the live preview beside a running script (below).

## From an event to an effect

Input: events `{t, channel, cue, note?}` (scene events, or a remote script's
events with `time_cs`, `channel`, `cues`, `desc`; STEP events have no time
and are left out) and the library (inventory per channel/cue, stock items).

Cue maps are per show (docs/scene-library.md), so the library is always
seen through one show's cue map: a show's preview uses that show's. A
scene previewed on its own (the scene editor) uses the show it is in; when
it is in several, the one picked in the editor (the show last picked on
the Cues tab first); when it is in none, the only show if there is just
one, else no show: then nothing is known about the fireworks and every cue
is guessed from the event's note, and the preview says so.

1. **What is on the cue.** The inventory entry at (channel, cue) and its
   stock item (`stock_id`). Text read for keywords: inventory name and notes,
   stock name and notes. The event's note (or the remote's description) is
   read only when the cue has no inventory entry, so a note like "strobe
   with the comet" does not turn a strobe into a comet. When the cue
   carries a stock item its own notes are not read for effect words either
   ("Over Gold Crown" says where it fires, not what it is). Label: inventory
   name, else the note, else "Ch N cue M".
2. **Delivery** (how it flies), stock category first:

   | category | delivery |
   |---|---|
   | cake | cake |
   | single shot, shell | shell |
   | comet | comet |
   | mine | mine |
   | fountain, novelty | fountain |
   | rocket | rocket |
   | roman candle | candle |
   | wheel | wheel |
   | other / none / unknown | from words |

   Words, most specific first: fountain/gerb, wheel/spinner/pinwheel,
   mine, (roman) candle, rocket/missile/whistle, cake/barrage/repeater/
   zipper or "N shot" with N > 1, comet/meteor, shell/aerial/mortar/salute/
   report, and "rain" alone (golden rain) = fountain. Nothing matches: a
   shell (marked assumed).
3. **Burst** (what a shell or cake shot looks like when it breaks): the first
   burst word in reading order: crossette, willow/horsetail/kamuro/brocade/
   rain, palm, chrysanthemum, strobe/glitter/twinkle/flash,
   crackle/crackling/dragon eggs, salute/report/bang/thunder (= a report),
   ring/halo, peony/dahlia. Default: peony for shells, cakes and rockets;
   none for comets, candles, mines, fountains and wheels (those only take
   crackle or strobe as a texture; a comet may take crossette).
4. **Colours** from words in the order they appear: red (and pigeon
   blood, a deep red), green, blue,
   gold/golden/brocade, silver/titanium, white, purple/violet, orange,
   pink/magenta, yellow/lemon, aqua/cyan/teal; rainbow/multicolour/assorted/
   mixed/variety/colour (on its own: "colour strobe", "Color Tail") = red,
   green, blue, gold, purple. Colour words just before "tail" ("Red Green
   Blue Purple Tail", "Blue Tail", "Red Coconut Tail") are the colours of
   the rising tail, not of the burst; "coconut tail" and "crackling tail"
   are not burst words either. "Red Green and Blue" =
   three colours. A single shell mixes its colours in one burst; cakes and
   candles cycle them shot by shot. When a cake alternates bursts and its
   colours include gold and others, its willow-type shots (willow, brocade,
   nishiki, kamuro, time rain) are gold and the other shots cycle the other
   colours; likewise strobes take white when white is listed with others
   ("blue tail to gold willow and blue star": gold willows, blue stars). Default when no colour word: white for
   peony, ring, strobe and report; silver for chrysanthemum; silver and gold
   for fountains; gold for everything else.
5. **Size and height** from calibre: stock `calibre_mm`, else "30mm",
   "50 mm", "1.75 inch", `3"` in the text. Defaults: shell 50 mm, cake
   30 mm, candle 20 mm, comet 30 mm, rocket 40 mm, mine 30 mm.
   - Shells and cake shots break at 1.2 m per mm of calibre (the "100 ft
     per inch" rule of thumb): 30 mm ≈ 36 m, 50 mm ≈ 60 m, 75 mm ≈ 90 m.
   - Comets top out at about 1 m per mm, candle stars 1 m per mm, rockets
     1.1 × a shell, mines throw to 0.5 m per mm.
   - Fountains are drawn about 4 m tall, wheels at 2 m.
   - The sky stands for 120 m, compressed (`0.04 + 0.9·(m/120)^0.8`) so
     a 4 m fountain is still visible and a 90 m shell fits.
   - Burst radius = 0.38 × break height (on screen), smaller for cake shots
     (0.8×) and reports (0.5×). On narrow screens bursts shrink so they fit
     across, and the field is drawn in a little so bursts at the ends fit. Shots go
     straight up unless it is a fan cake or the rack has an angle
     (`lean_deg`, `fan_deg`, or the show's own in `rack_angles`).
6. **Duration and shots**: inventory `duration_s`, else stock `duration_s`,
   else "45 sec" / "20 Second" in the name. Shots: stock `shots`, else
   "25-shot", "100 Shot", "10 Ball"; "single shot" = 1.
   - Cakes: `shots` shots spread evenly over the duration (default 25 shots,
     0.45 s apart), first shot at the event time, a little jitter after.
     Fan / zipper / V / W / Z cakes sweep their shots ±5% across. Comet
     cakes ("gold comet cake") rise as comets.
   - Candles: default 8 stars, 0.8 s apart.
   - Fountains and wheels burn for the duration (default 20 s and 10 s).
   - Single shells: the burst lives its style's time (peony 1.6 s, willow
     3.8 s, strobe 2.8 s, ...); a longer cue time lengthens it (up to 7 s),
     never shortens it.
   - Several pieces on one cue (the inventory entry's `qty`, e.g. four
     shells wired together): shells and rockets fire that many, 0.08 s
     apart (`PIECE_GAP_S`), each straight up from its own tube,
     alternately left and right of the cue's place by 1% of the width each
     (`PIECE_SPREAD`), at most 12 drawn. Other
     kinds (a mirrored pair of cakes) are still drawn once.

**Explicit fields come first.** A stock item's effect fields
(docs/scene-library.md) override the word guessing above, field by field:
`colours`, `burst` (a list alternates shot by shot), `rising`, `pattern`,
`breaks`, `height_m` (replaces the calibre's break height). Whatever is
left out is still guessed from the words. Burst words added for these
fields and the text alike: crown (drawn as a chrysanthemum), nishiki
(willow), lace (strobe), time rain (a willow whose stars turn into
crackle flashes late in their life), coconut (palm).

- **Variants** (shell assortments): the cue's inventory `variant` picks
  one by name; else a variant whose name is in the cue's name or notes
  (longest first); else the variants are dealt out in turn, piece by
  piece in channel/cue order over the cue map (the first such shell is
  variant 1, the next variant 2, ...; a cue with `qty` 3 takes the next
  three), marked assumed (`variant`). The
  variant's fields override the item's, and its name is added to the
  label in brackets.
- **Breaks**: a shell (or each cake shot, or a rocket) with 2 or 3
  `breaks` bursts once per break; each later break climbs from the
  previous break point, 12% higher (`BREAK_RISE`) and 0.45 s later
  (`BREAK_GAP_S`), with its own burst and colours.
- **Segments** (a cake's sections, or a compound's cakes): they fire in order. The duration is
  split between them by shot count (segments without `shots` share what
  is left of the item's `shots`); each section uses its own fields, then
  words in its name, then the item's.
- **Rising**: tail (a brighter, longer trail), crackling tail (flashes
  along the trail), whistle (a wobbling glowing trail), coconut tail (a
  thick dotted trail). No rising effect is guessed from words, but its
  colour is: the colour words before "tail" in the name (a segment that
  names its own tail uses its own), cycled shot by shot; none = gold.
  Every climb is a straight line from the tube to the break.
- **Pattern**: every shot leaves the cake's one spot on the ground and
  flies straight to its break. Straight (I shape, and any unknown
  pattern): straight up, scatter 0.4% of the width at most. Fan: sweeps
  left to right across ±5% of the width at break height (`FAN_HALF`),
  8 shots a sweep. Zipper (W, wave): alternately left and right, widening
  to ±5% and back. V: two fixed angles, ±4% (`V_HALF`).

What was guessed rather than read (type, colour, size, duration, shots,
variant) is recorded per effect (`assumed`), so the UI could mark guesses
later.

## What each kind looks like

| kind | picture |
|---|---|
| shell | a dim spark climbs and slows, then breaks into the burst |
| peony | a sphere of coloured stars with short tails, drooping as it fades |
| chrysanthemum | like a peony with long spark trails |
| willow / brocade | gold stars with long tails that hang and fall slowly |
| palm | 7-8 thick arms with long tails |
| crossette | a few stars that each split into four |
| strobe | stars that blink on and off |
| crackle | stars that turn into flickering white-gold flashes |
| ring | stars on a tilted circle |
| report (salute) | a white flash that lights the sky, a few fast sparks, no colour |
| cake | its shots one after another over the duration, colours cycling |
| comet | one bright star in its colour with a tail and falling crumbs, rising and slowing to the top |
| candle | coloured balls one after another |
| rocket | a bright wobbling trail, then a burst |
| mine | a cone of stars thrown up from the ground |
| fountain | a continuous spray from the ground for the burn time |
| wheel | sparks thrown off a spinning point near the ground |

Bursts in their first half second tint the sky slightly.

## Where on the ground

**With firing positions** (the show's `positions`): each cue fires from its
own `position_id` if it has one, else from its module's. The span of
positions actually used (their `x_m`) is mapped to 8%-92% across; a single
position sits in the middle. Cues at the same position are fanned a little
apart (at most 1.2% each, the whole fan at most 6% of the width
(`MAX_FAN`), less if positions are close), so one position reads as one
point and stays distinguishable cue by cue. Cues with no position go in a group just right of the
span. `depth_m` is stored but not drawn.

**Without positions** (or none used by these cues): one unknown point, so
every cue stands at the middle, fanned like the cues of one position (at
most 1.2% apart, the whole fan at most 6%), sorted by channel then cue. A
whole show is laid out together, so the same cue is in the same spot in
every scene.

## Timing

**The effect starts at the event time: launch at t.** The event time is when
the remote fires the igniter, and that is all the remote knows; a shell's
break comes later by its lift time, `0.4 s + height / 30 m/s` (30 mm ≈
1.6 s, 50 mm ≈ 2.4 s, 75 mm ≈ 3.4 s). Comets and candle stars rise for a
similar time; mines and fountains are instant.

Why not shift the launch so the break lands on t? Because then the
preview would show something the remote will not do: the picture would
look on time while the real show is late by the lift. Seeing the lift in
the preview is the point: if a break should hit a beat, the event has to
move earlier. The constants are in `app/src/sim/effects.ts`
(`LIFT_BASE_S`, `LIFT_SPEED_MPS`, `HEIGHT_M_PER_MM`); changing to
"break at t" would be one offset in `effectFor`.

Show previews play the scenes one after another, each starting 2 s
(`SCENE_GAP_CS`) after everything of the previous one has died away. On the
night each scene starts when its trigger is pressed, so gaps between scenes
are not meaningful.

## Labels

With **Names** on (the default), a firework's name appears at the ground
under its spot when it fires, for about 2.5 s, fading out; names that would
overlap stack in rows. A small tick in the effect's colour marks the spot.

## Rendering and the clock

`drawFrame(ctx, effects, tCs, w, h)` (`app/src/sim/render.ts`) is a pure
function of the show time: every star's position is a closed-form function
of its age (drag and gravity), every random choice comes from a seed
derived from the event, and nothing carries over between frames. Pausing,
rewinding, jumping and scrubbing always draw the right picture.

`<ShowSimulation effects timeCs playing labels? maxAheadCs? />` follows an
external clock (the remote's progress, which may pause, jump and stop, or
the preview's own clock). Reports may come only a few times a second: while
`playing`, the renderer runs on smoothly from the last report, eases out
small differences over 0.25 s, jumps on big ones (seek), and stops 1 s past
the last report if reports stop. Paused, it draws exactly `timeCs`. The
preview's clock reports 10 times a second on purpose, like the remote would.

### Live preview on the script page

The script page (Scripts tab) can show the simulation beside the queue
while the remote runs the script (`app/src/components/LivePreview.tsx`,
`app/src/lib/livePreview.ts`, tested in `app/scripts/verify-show.ts`).

- **Which show**: the library show the remote holds exactly (the Scripts
  list's "Matches <show>"), the scene at the script's place in it; else a
  scene in a show that matches this script on its own (name, events,
  length, trigger; the Cues tab's show first). No match: no preview.
- **Picture**: the whole show's timeline, so cues stand where they do in
  the show's own preview, with the clock offset to the scene's start
  (scene time 0 = script time 0).
- **Clock**: the remote's. On each status read (250 ms while a script
  runs) one report goes to the player: the reported `elapsed_cs` plus the
  line's `age_ms`, playing unless the run is paused or its elapsed stands
  still (`showPause().hold`), the same rule as the page's clock. The
  player runs on smoothly between reports (at most 1 s past the last one),
  eases small differences and jumps on big ones. Paused: it draws exactly
  the reported time. Not running (or another script runs): the sky just
  before the scene's start, "Starts with the show". The component is
  memoised so the page's 50 ms redraws do not reach it: on native the
  WebView gets one small `clock()` call per status read, not one per frame.

### Choice of renderer

Considered:

- **@shopify/react-native-skia**: fast on native, but on the web it needs
  CanvasKit (a ~3 MB+ WebAssembly download and an async loading step in the
  Expo web build), adds several MB to the iOS app, and smooth per-frame
  drawing wants Reanimated too (not in the app).
- **React Native Animated views** (or the react-native-svg already in the
  app): one native view per star; driving hundreds of them from an external
  clock means React work every frame. Fine for a dozen dots, not for bursts
  with trails.
- **Canvas 2D**: a `<canvas>` on the web, and the same code in a
  `react-native-webview` page on iPhone/iPad/Mac (WKWebView's canvas is
  GPU-backed). One renderer for both, typed and unit-tested in Node, the
  native page animates itself between clock reports so the app does not
  re-render per frame, and the cost is one small, Expo-supported native
  module and a 12 KB page.

Chosen: **Canvas 2D**, with `react-native-webview` on native. The renderer
is bundled for the WebView by `npm run build:sim` into
`app/src/sim/rendererBundle.generated.ts`; `npm test` fails if that file is
out of date.

Measured: the web preview held 120 frames a second (no dropped frames
longer than 17 ms) on a Mac in Chrome during the busiest part of the demo
show (a 100-shot crackling barrage, a 49-shot fan cake and hanging
willows, about 1,000 stars with tails). The worst frame in that show is
about 4,400 canvas calls. Not yet measured on an iPad.

## Not modelled (on purpose)

- Real physics: wind, smoke drift, real burst shapes and star counts,
  shell variation, duds, the lift charge's own sound and flash.
- Sound (reports are a flash, not a bang), and the delay between seeing
  and hearing.
- Exact cake patterns beyond straight, fan, zipper and V; more than 3
  breaks, pistil/core shells, colour changes during a burst, falling leaves,
  fish, hummers, smoke pots (a smoke pot categorised as novelty is drawn as
  a small fountain), set pieces.
- Depth on the field and angled racks (positions give only left to
  right).
- Exact heights: compressed to fit the screen; only the order (higher,
  lower) is meant.
- Scene trigger times in a show (scenes are played back to back).
