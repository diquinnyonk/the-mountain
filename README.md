# The Mountain

Climb Mount Everest by the South Col route, from Base Camp (5,364 m) to the summit (8,849 m), in three.js. The terrain is real elevation data and the weather is the real weather of the day you choose.

- **Real terrain.** Elevation tiles of the Khumbu, Western Cwm, Lhotse Face and summit ridge at about 8 m resolution, plus a 70 km wide backdrop of the Himalaya. The route (Icefall → Camp 1 → Western Cwm → Camp 2 → Lhotse Face → Camp 3 → Yellow Band & Geneva Spur → South Col → Balcony → South Summit → Hillary Step → summit) is a least-effort path computed over the DEM, with camps placed at their surveyed altitudes.
- **Real weather.** Pick any date. Past dates replay what the weather did (Open-Meteo archived forecasts with pressure-level data from 2022 on, ERA5 reanalysis before that, back to 1940); dates in the next two weeks use the live forecast. Temperature, wind, cloud and snowfall are interpolated to your altitude from the 600 to 250 hPa levels. Beyond the data, seeded seasonal climatology fills in. Seeded "bad luck" squalls and whiteouts come on top.
- **Your body.** Barometric pressure → inspired O₂ → SpO₂ (alveolar gas equation, Severinghaus curve, acclimatisation-driven hyperventilation). Acclimatisation follows the altitudes you spend time at. AMS, HAPE, HACE, hypothermia, frostbite, snow blindness, dehydration, exhaustion, Khumbu cough and hypoxia each develop, show symptoms, and change how you move: you slow down, stumble, your controls lag or swap, your vision blurs and greys, you hallucinate. Bottled oxygen, dexamethasone and nifedipine help. Descent is the cure.
- **Ways to die.** Oedema, hypothermia, exhaustion in the death zone, slips you fail to self-arrest, falling off ladders unclipped, hidden crevasses off the trail, serac collapses in the Icefall (worse in the afternoon), and avalanches on slopes loaded by real snowfall. Restart with the same date (same luck) or a new one.
- **Calling it off.** From the menu, at any time. Your Sherpa leads you down.
- **Map.** A minimap follows you; **M** (or Map in the touch Pack) opens a shaded-relief map of the massif built from the same elevation data, with the route, camps, fixed ropes, your Sherpa and other climbers, peak names, and an altitude profile showing where you are.
- **Light.** The sun and moon are shadowed by the mountains themselves: every lit pixel marches toward the sun through the elevation data on the GPU, so Nuptse keeps the Western Cwm in shade until mid-morning and the valleys fall dark while the summit still glows. On desktop the frame is rendered in HDR with 4x MSAA, ground-truth ambient occlusion, bloom on the truly bright, ACES tone mapping and a light film grade. If frames stay slow the high setting steps itself down: first the render resolution, in small steps that are hard to see, and only then ambient occlusion and the post chain. It steps back up after a long run of fast frames, more reluctantly each time a step up fails, and remembers where it settled. `?gfx=low` or `?gfx=high` overrides the automatic choice (phones and tablets get low).
- **Sky and cloud.** High on the mountain the sea of cloud below is a ray-marched volume: cumulus shaped by tiling 3D noise, lit through its own depth by the sun (bright and forward-scattered toward a low sun, shaded on its flanks), drifting with the real wind, and cut by the actual terrain so neighbouring peaks stand out of it. The sky overhead deepens to a dark blue as the air thins. At night there is a full star field (thousands of stars with realistic brightness and colour, crowded toward the Milky Way, its dust lanes and the bright bulge toward Sagittarius), turning about the celestial pole with real sidereal time for Everest's latitude. The cloud is marched at half resolution with a fresh jitter every frame and blended into a reprojected history, so it is smooth and cheap. Distant haze is lit by the sun: ridges toward a low sun glow warm through it and those away from it recede cool and blue.
- **Wear.** Gear has been on the mountain a while: tents are sun-faded and grimy, poles, ladders and anchors are scratched, oxygen bottles are chipped to bare metal, and fixed ropes are faded and dirtier at the anchors. All of it is generated (one small triplanar texture, no UVs needed).
- **Falls.** A slip is played out with real sliding physics, shared by you and every climber you shove: gravity down the fall line against snow friction, so you speed up on a steep face and slow to a stop on easier ground; over a lip or a cliff you leave the snow and fly, and hard landings injure. Hold Space to roll onto the ice axe and dig in: early it stops you, but above about 47 km/h the axe is torn away. You see it happen: sliding on your back feet first and clawing at the snow, face down on the axe while braking, tumbling end over end when it gets away from you, with powder sprayed up around you, the camera chasing from above, a hiss that rises with speed and a thud on every impact. A fatal fall ends only once the body has come to rest.
- **Ground.** Snow, rock and ice carry generated relief textures (fractured, bedded rock; wind-carved snow) projected from three sides at scales from a few metres to two kilometres, so faces hold detail from under your boots to the skyline without shimmering. Snow settles on ledges and in hollows of that relief. Beyond the massif the valleys below the snow line are dry and brown.
- **Night and storm.** Moonlight, a headlamp that lights the ropes and other climbers, and about half the tents glowing from inside. In a storm the sky closes in to the colour of the fog, and snow streaks along the wind.
- **Rock and ice.** Boulders and blocks are broken rock: a lump cut along random joint planes into cleaved faces and sharp edges, in several shapes, with grain, bedding, dark veins, contact shadow and snow lying in patches on the flattest tops. The Icefall's seracs are solid blue glacier ice with uneven annual layers, deep blue fractures, drifted snow on their ledges, and a glow where a low sun shines through thin walls. Crevasses have depth: each pixel follows your view down the slot to the wall it meets, so the ice runs from bright under the overhanging snow lip, through deep blue with layers, fractures and icicles, to black far below. Prayer flags are block-printed cloth in their proper order (blue, white, red, green, yellow), with frayed edges and worn holes, bleached by the sun. Strings slung across Base Camp and between the summit poles ripple in the wind; on the top itself years of strings lie tangled in heaps, the old ones faded and drifted over, the newest bright on top. Climbers wear two-tone down suits like real 8,000 m suits: charcoal panels over the shoulders, down the sides, under the arms, over the knees and shins and inside the ankles, a front zip, a duller cloth on the dark panels, and mirrored goggles with a coated lens inside an open hood.
- **Close-up detail.** Wind-carved snow, glinting ice crystals and layered rock in the terrain shader, boulders on the moraine and rock bands, and the summit plume streaming off the top when the jet stream is blowing.
- **Start anywhere.** Begin at Base Camp, Camp 1, Camp 2, Camp 3, the South Col, or the summit itself (08:00 after a night's climb, tired, on your last cylinder and a half: the game is getting down alive). Starting at a camp assumes you climbed there over the previous weeks: you arrive acclimatised for that camp, dressed for it, with the sections below already done (so you can fast-travel down them).
- **Race mode.** On the planning screen pick **Race up** or **Race down**, to the next camp or all the way (summit or Base Camp), against 3, 5 or 8 rivals. Everyone lines up at your start camp for a countdown, then it's flat out: no camps, no rest days, first across the line wins. Rivals have their own pace and temperament, go on oxygen up high, kick for the line, and barge whoever blocks them, you included. Press **F** to shove someone out of your way. On the fixed line the rope holds them; on steep, open ground they can go over and slide, and if they can't get an axe in they fall to their death. A race panel shows your place, the clock, distance to the line and the gaps either side; the results screen ranks the field.
- **NPCs with behaviour trees.** Your Sherpa (leads, waits, rescues you with oxygen and dex, short-ropes you down), climbers from other teams (follow plans timed to the forecast window, queue at the Lhotse Face and Hillary Step, turn back when sick, shelter from storms, call for help), the expedition leader on the radio (forecasts, turnaround time, closing the mountain in high winds, ordering descents), the Base Camp doctor (consultations, clearance to climb), and the rope-fixing team pushing the fixed lines higher as the season goes on. Press **B** in game to see each NPC's active behaviour-tree branch.

## Playing

```bash
npm install
npm run dev        # http://localhost:5173
```

WASD to walk, drag the mouse to look, scroll to zoom. **Shift** pushes harder. **F** shoves the climber in front of you. **E** clips into fixed ropes and ladder handlines, talks to the doctor, helps collapsed climbers. **Space**, held, self-arrests when you slip (on touch, hold ARREST). **R** rests. **C** opens the camp menu at a camp (sleep, melt snow, eat, oxygen stash, down suit, wait out weather, fast travel, acclimatisation rotation). **[ ]** set oxygen flow. **1** drink, **2** eat, **3** dexamethasone, **4** nifedipine. **G** goggles, **L** headlamp, **T** route guide, **M** map. **Esc** menu (call off the expedition, or retire from a race). **`** debug panel.

In `npm run dev` and `npm run build:dev` builds a **Dev speed** control (1× / 2× / 5× / 10×, or press **V**) speeds up the whole simulation; production builds and the artifact leave it out entirely.

Time is compressed while you walk (game time follows how long the real climb would take), so a full expedition is an hour or three of play.

## Development

```bash
npm test           # unit tests: behaviour trees, physiology, weather, terrain/route
npm run build      # production build to dist/ (no dev tools)
npm run build:dev  # local build with dev tools (game speed 1x / 2x / 5x / 10x)
npm run smoke      # browser smoke test (needs `npm run dev` running; mocks Open-Meteo)
npm run bake       # re-download elevation tiles and rebuild public/terrain/
npm run build:wasm # recompile wasm/terrain.c (needs clang with the wasm32 target)
```

Layout:

| Path | What |
| --- | --- |
| `tools/bake-terrain.ts` | Downloads Terrarium elevation tiles, fills voids, calibrates to surveyed heights, computes the route, writes `public/terrain/` |
| `wasm/terrain.c`, `src/wasm/` | The terrain mesher's inner loop in WebAssembly (C, no libc): DEM sampling, detail, normals, colour, relief shading. The compiled module is embedded in `src/wasm/terrainKernel.wasm.ts` and runs in a pool of Web Workers (`meshWorker.ts`, `meshPool.ts`) so new terrain never stalls a frame; `tests/wasm.test.ts` holds it to the TypeScript mesher |
| `src/render/` | Mountain-scale sun shadows (heightfield ray march) and the post-processing chain |
| `src/world/` | Heightmap sampling, chunked LOD terrain, route and sections, camps/ropes/ladders/seracs, sky and sun, snow, hazards, climber model |
| `src/weather/` | Open-Meteo client with fallbacks, multi-level timeline, climatology, storms and bad luck |
| `src/sim/` | Physiology and its effects on movement and vision |
| `src/player/` | Controller (walking, ropes, ladders, slips), camera, gear, input |
| `src/ai/` | Behaviour tree library, NPCs and their trees, the director that runs them |
| `src/expedition.ts` | One attempt: simulation loop, camps, time skips, fast travel, endings, save/load |
| `src/game.ts` | Renderer, frame loop, menus |

Credits: elevation from [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (SRTM and other public DEMs, via Mapzen); weather from [Open-Meteo](https://open-meteo.com/) (CC BY 4.0).
