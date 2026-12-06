# Show simulation

A rough moving picture of a scene or show, built from the library: the
right colour, at roughly the right time, roughly the right kind and height
of effect, on a night sky. It is a rehearsal aid for checking order,
spacing and pacing, not a physics simulation and not a promise of what the
real product looks like.

Code: `app/src/sim/` (pure, tested by `app/scripts/verify-sim.ts`), the
component `app/src/components/ShowSimulation(.web).tsx`, and the full-screen
preview `app/src/screens/SimPreview.tsx` (the **Preview** button on the scene
and show editors).

## From an event to an effect

Input: events `{t, channel, cue, note?}` (scene events, or a remote script's
events with `time_cs`, `channel`, `cues`, `desc`; STEP events have no time
and are left out) and the library (inventory per channel/cue, stock items).

1. **What is on the cue.** The inventory entry at (channel, cue) and its
   stock item (`stock_id`). Text read for keywords: inventory name and notes,
   stock name and notes. The event's note (or the remote's description) is
   read only when the cue has no inventory entry, so a note like "strobe
   with the comet" does not turn a strobe into a comet. Label: inventory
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
4. **Colours** from words in the order they appear: red, green, blue,
   gold/golden/brocade, silver/titanium, white, purple/violet, orange,
   pink/magenta, yellow/lemon, aqua/cyan/teal; rainbow/multicolour/assorted/
   mixed/variety = red, green, blue, gold, purple. "Red Green and Blue" =
   three colours. A single shell mixes its colours in one burst; cakes and
   candles cycle them shot by shot. Default when no colour word: white for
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
     across, and bursts near an edge are nudged in.
6. **Duration and shots**: inventory `duration_s`, else stock `duration_s`,
   else "45 sec" / "20 Second" in the name. Shots: stock `shots`, else
   "25-shot", "100 Shot", "10 Ball"; "single shot" = 1.
   - Cakes: `shots` shots spread evenly over the duration (default 25 shots,
     0.45 s apart), first shot at the event time, a little jitter after.
     Fan / zipper / V / W / Z cakes sweep their shots ±10% across. Comet
     cakes ("gold comet cake") rise as comets.
   - Candles: default 8 stars, 0.8 s apart.
   - Fountains and wheels burn for the duration (default 20 s and 10 s).
   - Single shells: the burst lives its style's time (peony 1.6 s, willow
     3.8 s, strobe 2.8 s, ...); a longer cue time lengthens it (up to 7 s),
     never shortens it.

What was guessed rather than read (type, colour, size, duration, shots) is
recorded per effect (`assumed`), so the UI could mark guesses later.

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

Every channel/cue in what is being previewed gets its own spot: sorted by
channel then cue, spread evenly from 6% to 94% across, with an extra half
gap between channels. A whole show is laid out together, so the same cue is
in the same spot in every scene. Different cues never share a spot. (If
the library ever records real positions, they would replace this.)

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
- Exact cake patterns beyond "straight" and "fan"; multi-break shells,
  pistil/core shells, colour changes during a burst, falling leaves,
  fish, hummers, smoke pots (a smoke pot categorised as novelty is drawn as
  a small fountain), set pieces.
- Real positions on the field and angled racks (positions are a stable
  layout by channel/cue, not where things stand).
- Exact heights: compressed to fit the screen; only the order (higher,
  lower) is meant.
- Scene trigger times in a show (scenes are played back to back).
