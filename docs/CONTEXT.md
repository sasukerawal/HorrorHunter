# Context: what we know about the game

Facts and decisions that stay true between work sessions. For progress, see [STATUS.md](STATUS.md).

## The game

Bio-Horror (repo name: HorrorHunter) is a browser multiplayer horror FPS. One hunter with a flashlight and a net gun chases prey through a hospital. Prey survive 3 minutes, then stand in the extraction zone for 5 seconds.

**Main rule for every change:** it must stay light in a browser and work on both PC and mobile.

## Tech

| Part | Used |
|---|---|
| Client | Three.js 0.163, Vite 5, plain JavaScript |
| Server | Node, Express, Socket.IO 4 (`server/index.cjs`) |
| Hosting | Frontend on Vercel, server on Render (free plan), both from `main`. Render needs `ALLOWED_ORIGINS` (the site's address; a new domain must be added there) and `TRUST_PROXY=1` |
| Heart rate | Worked out by the server from what happens in the match (`server/heart.cjs`). No camera |
| Face expression | MediaPipe FaceLandmarker, every 0.6 s |
| Voice | WebRTC, falling back to audio sent through the Socket.IO server |

Run locally with two terminals: `npm start` (server, port 3001) and `npm run dev` (client, port 5173). Run `npm install` first.

## Where things are

| File | What it does |
|---|---|
| `server/index.cjs` | Lobbies, roles, relaying events |
| `src/main.js` | Connects everything: game loop, socket events, touch controls |
| `src/player.js` | Movement, collision, dash, phase, hiding, opponent model |
| `src/netgun.js` | Shooting and hit detection (on the hunter's client) |
| `src/fear.js` | Combines heart rate, face, voice and distance into fear |
| `src/engine.js` | Rendering, lights, doors, room culling, adaptive resolution |
| `src/map.js` | Rooms, doors, lockers, props, pickups |
| `src/volumetricFlashlight.js` | Flashlight and visible beam |
| `src/voice.js`, `src/audio.js` | Voice chat; synthesised sound effects |
| `src/biometrics.js` | Camera, heart rate, facial expression |
| `src/hud.js`, `src/lobby.js` | In-game display; lobby and device check |
| `tests/voicetest.cjs` | Two-browser voice test (the only test) |

## Key numbers

- **Speed:** hunter 5.0, prey 6.25, up to 1.5x with fear (9.375). Dash is 2.5x for 0.3 s with a 1.5 s cooldown.
- **Net gun:** range 30, one shot per 0.6 s, 3 hits to catch.
- **Phase:** 1.5 s, 10 s cooldown, needs fear above 50%.
- **Jumpscare:** stuns the hunter for 2 s, 18 s cooldown.
- **Current map (to be replaced):** eight 14 x 14 rooms, nine doors. Hunter starts in Reception, prey in Pharmacy, exit in Surgical Prep.
- **Fear source order:** reliable heart rate, face, voice, distance to the hunter.

## Performance facts

- A hunter's scene has 14 point/spot lights: 8 room, 2 ghost, 1 emergency, flashlight, fill and muzzle flash. All are always counted, even at zero brightness. Prey have 13.
- The four monster models total 19.3 MB, of which about 13.8 MB is textures.
- Triangles: mask 63,452; smiling monster 23,820; monster 21,302; doll 4,214.
- About 32 MB in `public/` is unused, mostly `generated_model.glb`. The 50 MB root `textures/` folder is not used by the game.

Frame rate and draw calls have **not been measured**.

- Fallback voice uses about 256 kbit/s per talking player (calculated). The server copies it to everyone in the match, so 8 players all talking could need about 14 Mbit/s.

## Heart-rate facts

- Resting heart rate is assumed to be 75 for everyone, so a calm 60 BPM player gets less fear from the same scare.
- The displayed heart rate has up to 30 BPM added when the hunter is close, so it is not the real reading.
- We found no evidence that webcam heart rate is reliable in a dark room with a moving player. Treat it as a bonus, not something the game depends on.

## Decisions so far

| Date | Decision | Decided by |
|---|---|---|
| 2026-12-21 | Project lives on the Desktop, not in the Unreal folder | User |
| 2026-12-21 | Must stay light and support PC and mobile | User |
| 2026-12-21 | Keep these context files | User |
| 2026-12-21 | New maps, new layouts and more visual effects; follow the concept rather than what is already built | User |
| 2026-12-21 | Plan approved, including the gameplay choices at the end of [PLAN.md](PLAN.md) | User |
| 2026-12-21 | Use Haiku sub-agents for Phases 0 and 1; their work is reviewed before anything is ticked | User |
| 2026-12-21 | Phase 1 follows Phase 0 without a separate go-ahead | User |
| 2026-12-21 | Keep these files updated as work happens | User |
| 2026-12-21 | Phases may overlap when the work does not depend on an earlier phase; more Haiku agents for this | User |
| 2026-12-22 | Continue through all phases without asking before each one, with several agents at once | User |
| 2026-12-22 | Study other games and GitHub projects while building. Learn techniques, but do not copy code or art without a licence that allows it | User; licence rule added by Claude |
| 2026-12-21 | Graphics and mechanics must be top tier while staying browser friendly; anything that breaks the weight limits in [MAPS.md](MAPS.md) gets reworked | User |

Technical choices in the approved plan: the server decides hits, health and wins, and we stay on Socket.IO rather than moving to Colyseus or geckos.io.

## Research

Six research agents, one area each. Their claims are checked against the code before they go into the plan.

| Area | Report | Main sources |
|---|---|---|
| Graphics | In | [glTF-Transform](https://github.com/donmccurdy/glTF-Transform) (MIT), [detect-gpu](https://github.com/pmndrs/detect-gpu) (MIT), [meshoptimizer](https://github.com/zeux/meshoptimizer) (MIT) |
| Mechanics | In; little web evidence, mostly from reading the code | [open-browser-fps](https://github.com/whitwhoa/open-browser-fps) (GPL-3.0: do not copy code) |
| Server | In | [snapshot-interpolation](https://github.com/geckosio/snapshot-interpolation) (BSD-3-Clause), [Colyseus](https://github.com/colyseus/colyseus) (MIT), [Render free tier](https://render.com/docs/free) |
| Security | In; package results checked and extended with `npm audit` | [VitalLens proxy guide](https://docs.rouast.com/js/proxies/), [GitHub advisories](https://github.com/advisories) |
| Mobile and controls | In; no real device tested, and iPhone limits still need checking | [WCAG flash limit](https://www.w3.org/WAI/WCAG21/Understanding/three-flashes-or-below-threshold.html), [touch-action](https://developer.mozilla.org/en-US/docs/Web/CSS/touch-action), [nipplejs](https://github.com/yoannmoinet/nipplejs) (MIT, probably not needed) |
| Audio and biometrics | In; no costs measured | [VitalLens JS](https://github.com/Rouast-Labs/vitallens.js) (MIT), [AudioWorklet guide](https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API/Using_AudioWorklet), [Freesound licences](https://freesound.org/help/faq/) |

Licences are as reported by the agents. Recheck before reusing any code.

Advice we rejected:

- **Service keys in a `VITE_` variable.** Those are built into the public page.
- **Prey winning just by being alive when time runs out.** This conflicts with the extraction rule.

## Findings from the 2026-12-22 research
Graphics ([full guide](../wip/research-graphics.md)); none of these costs has been measured in our game yet:
- Light the rooms mostly with shading stored in the walls and props when the map is built. This is the best way to get rid of most of the 14 always-on lights.
- Flicker rarely, on one light, with a matching sound.
- Skip heavy fog and light shafts on phones: one well-known light shaft effect takes 60 samples per pixel by default.
- Work out in advance which rooms can be seen through each doorway, and prepare shaders while loading to avoid stutter.
- FlooDead and three-doom state no licence: learn from them, never copy.
- Horror games keep dark rooms readable, give large rooms more light than small ones, and pair a disturbing sound with a subtle screen pulse (Frictional Games and Game Developer articles, linked in the guide).
- No free 3D props with a confirmed licence were found, so props are still made in code.

Mechanics ([full guide](../wip/research-mechanics.md)):
- **Prey are faster than the hunter** (6.25 against 5.0 m/s), so the hunter cannot win a chase on foot and depends on the net and ambushes. In Dead by Daylight the hunter is the faster one. Being measured with simulated players before any change.
- The game still gave prey up to 50% speed from fear while the new rules allow 15%. Both must use the same number.
- Show other players about 100 ms in the past, moving smoothly between updates.
- Dead by Daylight ends a chase beyond 18 m or after 8 s out of sight. Ours has no such rule yet.
- iPhones do not support vibration in the browser, so use sound and visuals for the heartbeat.
- The makers of Nevermind found that body signals show arousal, not fear. This supports basing fear on gameplay and treating heart rate as a bonus.

## Decisions and findings, 2026-12-22 (first builds)

- **No opening is for one role only** (user, 2026-12-22): the hunter cannot crouch, so the low prey-only vents are normal doors now. The validator refuses a `vents` list, and `tests/reach.test.mjs` proves with the real colliders that the hunter reaches everything the prey reaches.
- **Match length:** simulated 1v1 matches ended after about 24 s. The target is 150-300 s. Bots are not people, so any change also needs real play.
- **Effects must not ship** until the flashing test is itself proven and shows fewer than 3 flashes per second.
- **Net gun stays as it is today:** each hit costs 1 health and three hits catch a prey. The new rules had dropped this by mistake.
- **Rejected:** 45 s of standing still per monitor. Testing shorter calming (15-25 s) that keeps its progress and makes noise, then a 20-40 s wait while the exit powers up.
- **New match rules must equal the current game** except for the changes approved in PLAN.md. No net slow; hold the exit for 5 s; the jump scare stuns the hunter for 2 s.
- **Balance by playing:** bots only find broken rules. Final numbers come from people. The noisy, progress-keeping monitors stay as options, switched off.
- **New rules still needing the owner's view:** match ends 90 s after the exit opens; being pulled from a locker costs 1 health and stuns the hunter for 1 s.
- **Map lighting:** lamp light is calculated once at load and stored per vertex (`aBake` in `src/world/`), then added as real light. It has colour, direction and prop shadows, and adds no moving lights. The game's own ambient, sky and moon lights must be turned down on the new maps, or they wash this out.
- **Who sees whom:** the server sends a player's position to an opponent only in line of sight or within 15 m walking distance. A prey hidden in a locker is never sent. This prevents wall-hack cheating.
- **The net slow was not the cause of short matches:** with it on or off, results differ by about 3 points. Early exits are: two monitors are calmed within about 21-36 s. Testing an earliest opening time.
- **Free furniture models:** two quick searches on 2026-12-22 found no hospital pack with a clear CC0 licence, only paid packs or unclear licences. Props stay code-made, with simple names in `src/world/props.js` so real models can replace them.
- **Earliest exit: 90 s**, even if two monitors are calmed sooner (`exit.minOpenMs`, one number to change). Changes the approved "two monitors open the exit early" rule slightly; the owner has been told and can change it. With several prey the hunter still loses too often: to be settled by real play.
- **"Within 15 m" is measured in a straight line**, not walking distance: simpler, and sound carries through walls anyway.
- **Lockers and the hunter:** in the current game the hunter is offered "Hide in locker" and can hide too. The new rules allow only prey to hide; when they are connected, the hunter's prompt must become "pull".
- **Prey fear stays visible to the hunter** (flashlight, heartbeat, jump scare), as one rounded value without a name. The real heart rate no longer leaves the prey's device.
- **The server checks aim height and catch direction**, as the current game does on the hunter's side.
- **The switch to the new rules is made in a copy first**, so Phase 1 can be tested unchanged.
- **Traffic:** about 10 KB/s for 1v1. About 139 KB/s from the server for eight players in one room (worst case): reduce before allowing eight players.
- **The prey is drawn as a cat about 0.8 m tall**; the camera is at 1.7 m. Every height check must use the drawn body.
- **Effects are developed inside the real maps**, not in an empty room: there they looked weak and hid shader errors. When several changes patch one material, each must call the one before it.
- **Prey body:** the bright blue toy cat is being replaced by a pale, gaunt lab animal. Same size and equally easy to spot, so the balance does not change.

**Player state that must survive the server switch** (it was in the old game): position, body yaw, height while jumping, head tilt, phasing, hiding, hunter flashlight on/off (a dark hunter is invisible to prey). Net shots must use the jump height too. `TRUST_PROXY=1` must be set on the live server if it runs behind a proxy, otherwise all players share one join limit.

**Release rule:** Phase 1 and Phase 2 go live together, never Phase 1 alone. The Phase 1 client draws a single opponent, so in matches with 2 or more prey the others are invisible to the hunter.

**Flicker rule:** never decide a flicker per frame with Math.random(): at 60 fps even a small chance becomes many flashes a second. Use a timer, stay below 3 a second in total, and keep lights steady when the device asks for reduced motion.
- **No heart monitor in a possible exit room; at most one in a room next to an exit** (22 Dec 2026): in a test the prey calmed the last monitor in the room that became the exit and escaped 5.5 s after it opened.
- The prey is a low cat, about 0.8 m tall: a shot at chest height goes over it. This is intended; the hit area matches the visible body.
- **Two kinds of fear in the effects** (22 Dec 2026): `fear` is the prey's fear and drives the building on every screen (veins, lights); `viewFear` is the player's own and drives tunnel vision and colour loss, always 0 for the hunter. The page already draws a dark border (`hud.js`), so the effects may add only a light one.
- A phasing prey stays about 30% visible for the hunter, as in the old game (`setBodyPhasing` 0.7).
- **One draw call per material** (22 Dec 2026): `src/world/batches.js` draws all static room meshes with `BatchedMesh`. The room meshes stay in the scene on layer 31 and are still switched with `mesh.visible`. Doors, exits and pickups are separate.
- **Body height** (`player.height`) never changes. Never copy it from `position.y`: together with the floor check that lifted the prey 22 m.

- **Flashlight limit is per pixel, not by rays.** `LIGHT_LIMIT` in `src/engine.js` compresses direct light in the shader for every lit material. Do not bring back test rays: room objects are in batched meshes on another layer, so rays miss them.
- **Corner order follows the normal.** `fixWinding` in `src/world/emitter.js` does this for all map geometry; without it the flashlight leaves a surface dark. New geometry built elsewhere must do the same.
- **Pink ring on the hunter's screen** is the loud-prey voice warning (`#voice-panic-pulse`), not a fault. Test browsers trigger it with their fake microphone.
- **Fear must not make the picture black.** At full fear: exposure -15%, light border under the HUD, never `contrast()` on the canvas (the maps are dark, so it turns them black), no animated full-screen filters (phones).
- **Play again reloads the page** and brings the players back into the same room; a reload frees all memory on phones. A reload during a live match goes straight back into the match (within the 20 s for absent players).
- **All lamp flicker goes through `src/lampFlicker.js`** (flashlight and room lamps): at least 0.8 s between any two dips over all lamps, steady with reduced motion. `tests/flicker.test.mjs` checks it. The hunter's flashlight going out for 2 s at the jump scare is intended.
- **Speed check on the server:** the accepted position trails the client's reports; only a trail over 1 m is corrected. Prey tolerance 20%: smooth play on poor connections matters more than catching a slightly faster cheat. Known gap: running back and forth very fast is not corrected, but stays within the allowed distance.
- **Every visible map object needs `userData.rooms`** and a place in `owned.meshes`; otherwise the room culling hides it for good. Look at a picture before calling an object done.
- **First aid boxes have a green cross**, never a red one: the red cross is a protected emblem.
- **Tests read positions from the map JSON**, never fixed numbers, and run on a clean export of the last commit (`git archive`), not on a synced copy.
- **Simulated clients keep packet order** (one queue per player). A real WebSocket never reorders, so out-of-order packets give false pull-backs.
- **Exit doors:** position and keep-clear zone (1.2 m to each side, 2.5 m into the room) come only from `shared/exit-door.js`.
- **The heart** is `src/heartMesh.js`: one mesh from real chambers, no download, beats at 50 a minute, faster with fear.
- **Worn look** of furniture and doors comes from `src/world/grime.js` (one small texture made in code, strength per map in `GRIME`), not from separate objects.
- **2.6 m rule for landmarks** counts only for parts below 2.2 m that are solid or hide an opening; roots on ceilings and flat on walls are allowed.
- **Fair start (decided 2026-12-22, being built):** the match clock starts when every player has reported "ready", at the latest 15 s after START; until then nobody can move, be seen or be hit.
- **Origin check** is in `server/index.cjs` (`allowRequest`), not only in CORS. A connection without an Origin header is allowed: a web page cannot leave it out.
- **Tests must not contain paths of a personal computer** (public repo) and must check their own project folder by default.
- **Dash is off above 80% fear** (`fear.js`, `dashEnabled`), as in the original game.
- **Glass walls** (Lab, heart chamber, only its north and south walls: `"glass": "x"` in the map): seeing goes through, acting does not (net, catch, locker pull, movement). All four sides were glass until the hunter got doors on every side: in simulated duels of good players the hunter then won 95%. With two glass sides and no west door it is 77%, between Hospital (62%) and Overgrown (81%).
- **Voice fallback:** `voiceData` carries the list of players who need it; the server sends only to them. Playback skips when more than 0.3 s behind.
- **Exit distance** (12 m on foot) counts for the prey starts only, otherwise the Hospital chapel is never chosen (decided 2026-12-22, being changed).
- **Portrait view:** vertical limit 90 degrees stays (about 50 across on a phone); the lobby suggests turning the phone.
- **Tests that talk to the server directly must send `ready` after `matchStarted`**, otherwise the match only goes live after 15 s.
- **Growth in the Overgrown** (`src/world/growth.js`): drawn by the wall, ceiling and floor materials, so no geometry, draw calls or colliders. One texture made in code stores when a strand reaches each point; the shared match clock reveals it, room by room from the heart. Fear speeds it up by at most a third. The middle of the floor stays free. A theme switches it on with `growth: { origin }`. Separate meshes were tried twice and looked like loose sticks or could not be seen.

- **Watching after being caught:** a player who is out sees exactly what one living prey sees, never the hunter's view. Living players do not hear players who are out.
- **Sound loudness:** all sound is made in code, one level per sound in `LEVEL` (src/audio.js). The user found the old mix annoying and too loud; it is 11 to 13 dB quieter over a match since 2026-12-22, the hunter has no own heartbeat, and the ambience comes and goes. Peak limit 0.28 at the default volume, scare about 10 dB over the seconds before it. **Do not measure a sound at time 0 of an offline render:** Chrome's compressor lets nothing through there, and the old mix was tuned 15 dB too loud because of it. Guards: `tests/loudness.test.mjs`, `tests/loudness.browser.cjs`.
- **Graphics quality** (`graphicsQuality()` in `src/assets.js`): light on phones, tablets and weak computers, full elsewhere; `?quality=high` or `low` forces it. `?lowspec=1` also lowers the resolution on PCs and is meant for tests. New effects in shared materials need their own uniform names and a run in a real match with all effects on.
- **Sound rules:** the hunter hears the heartbeat of a near prey (under 10 m, faster with fear). Hidden and phasing players are silent. Take the listener's direction from the camera's world direction, never from `camera.rotation.y` (different rotation order, wrong beyond a quarter turn).
- **Jump scare:** own creature modelled in code (`tools/scare-face.html`), three pictures in `public/scare/`. The mouth tears open while it lunges. The old pictures are gone.
- **Hunter's sight (user, 2026-12-22):** the hunter sees properly only inside the flashlight cone; outside it is almost black. Prey see the lit rooms. Same visibility on phone and PC.
- **New features (chosen 2026-12-22, user asked for more, light ones):** decoy (prey throws a noise maker, 2 per match), hold breath in a locker (up to 5 s without heartbeat, then a gasp), blackout (lamps in a room die for 6 s when a prey's fear passes 80%).
- **Fear = game heart (user, 2026-12-22):** no camera, no microphone in it. The server calculates the heart from what happens in the match (hunter distance, being seen, running, darkness, hits, scares; calming by hiding, standing still, monitors) and from the skill "steady your heart" (press on the beat). Why: with the camera a calm player had 18% fear 2 m from the hunter, without it 83%, which was unfair. The microphone is for voice chat only.
- **Ideas from other GitHub projects (not decided, nothing copied):** Tallow (no licence, ideas only): loud and quiet floors, thrown bottles, evacuation plans on the walls, scare director. Liminal (MIT): creature rhythm calm/stalk/hunt/retreat, 20 s of grace, downed partner can be revived. FERAL (MIT): downed players crawl and can be revived. Survive the Night (MIT): the dead play on. Floodead (licence unclear, ideas only): rising water.

## Decisions and findings, 2026-12-22 (minimap, figures, hits)

- Minimap: own position, rooms, doors. It never shows other players. Monitors only for prey. M hides it.
- Shots: the client sends the server time of the picture it saw; the server rewinds up to 350 ms. No random spread.
- Hunter light outside the cone is set per map (`HUNTER_DIM` in src/engine.js), because one value was too bright in the Lab and too dark in Overgrown.
- Figures are generated: `node tools/bake-figures.mjs` writes src/figures.data.js (159 KB). Change shapes in the tool, never in the data file. Prey 3000 triangles, hunter 4800.
- Heart: steadying is an optional bonus, a miss costs nothing, the hunter hears nothing. The ring shows only from 50% fear. Setting: full, quiet, off.
- Flicker near the exit comes from src/effects/veins.js (none with veins off).

## Floors and scares, 2026-12-22

- **Floors** (`shared/floors.json`, read by the page and the server): loud = metal grating, water, broken glass; quiet = carpet, soil; everything else is normal. Each map has both kinds.
- Running on a loud floor puts the prey on the hunter's pulse sense within 12 m, also when calm. Slow steps, standing, phasing and a decoy's sound give nothing away.
- Others hear steps up to 7 m (quiet), 15 m (normal) or 20 m (loud). The minimap names the floor.
- **Scares** (`src/scareDirector.js`): a small scare comes only after 22 to 45 calm seconds. First the background sound fades for 2.5 s, then a noise comes from close behind; every second one also dips the lamps. None in a chase, with high fear, in the first 20 s, or for 25 s after a hit or the big jump scare. It changes no rules.
- The page takes the server time from the least-delayed message. A separate ping clock is wrong for drawing: it runs ahead by the travel time.
- `docs/SECURITY.md` and `wip/` stay on the PC and are not in the public repo.

## Fixes and rules, 2026-12-22 (second part)

- **Voice link:** the player with the lower player id makes the offer. Before, one side compared a socket id with a player id, so half the pairs had no offer. A microphone added later arrives as a track without a stream, and must still be played.
- **Voice through the server** starts at once while there is no direct link, and stops when the link is up. Transport and volume run on their own timer, also during the controls screen.
- **First voice connection:** `voice.prepare()` makes and closes one in the lobby, because the first takes 1.0 to 1.4 s in Chrome and later ones 1 ms.
- **Shots:** the page uses the server's shape for the prey (0.45 m around, 0.855 m high; keep both equal). Walls and closed doors stop the net on both sides. The server does not know the furniture, so the page sends `stop`, the distance where furniture stopped the net. It can only shorten a shot.
- **A prey that turns while a message is late** is drawn beside its real path. The page sends where it drew the prey, and the server accepts that only as far away as the prey walked in the last 250 ms, 1 m at most, and never through a wall.
- **HUD values** come from the server state every frame (`syncServerHud`), and show `--` until they are known.
- **Play again:** after a match a player counts only when back in the room. START never includes someone still on the results screen. Such a player keeps the place for 3 minutes; a closed page for 20 s.
- **Shader programs** must be compiled for the buffer the match draws into and with all lights present (`Engine.compileAll`). Compiling for the screen does not cover the effects buffer.
- **Movement test:** compare each frame with the delay it was drawn with. The old test used the last delay for all frames and reported up to 1.3 m of error that was not there.

## Phase 6, 2026-12-22

- **Models made with Sculta** (idea from a video the user sent): `tools/models/*.sculta` are our own models, `tools/bake-models.mjs` turns them into `src/viewmodel.data.js` and `src/world/models.data.js`. Sculta (npm `sculta-3d`, GPL-3.0) is only the modelling tool; nothing of it is in the game. Build steps are at the top of the bake script.
- **Props stay light:** `Emitter.model()` puts a model into the room's existing `prop` bucket, so it costs no draw call. Parts painted with a name ending in `_x` are left out on low quality. Aim for 1000 triangles or less per prop. The collider is separate and must keep its size, because the server knows it.
- **Settings** (`src/settings.js`) are the only place for player choices; reduced motion follows the device unless the player chooses.
- **Share link:** `#join=CODE`. A waiting room keeps a dropped player's seat for 2 minutes, and its maker gets the host role back.
- **Hunter role:** drawn by lot in the first match of a room, then it goes round (`Match.nextHunter`).
- **Caught or escaped prey:** the server sends no more positions of them. A chased prey that hides is reported to the hunter only as out of sight.
- **Security headers** are in `vercel.json`. The Vercel build stops if `VITE_BACKEND_URL` is not the server named there. A voice relay (TURN) is optional: `TURN_URLS` and `TURN_SECRET` on the server only.
- **An open prey microphone** also sends panic and breathing warnings to a hunter within 22 m, even when V is not held. The game says so before asking; the switch turns it off.
- **More models, same day:** barrel, crate, chair, tipped gurney, shelf rack, bed, wheelchair, drip stand and plant. A model has no collider of its own: `c.solid()` in props.js adds one, and those sizes stay as they were. Curtains are drawn with one face instead of two (the material shows both sides), which pays for most of the new models.
- **Checking weight:** compare total triangles, the busiest view and draw calls with the version before, on all three maps, in both qualities.

## Phasing, doors and jumps (2026-12-22)
- **Phase rule** (user): through a wall only when a room with free standing space is right behind it (`shared/phase.js`, used by page and server). Otherwise refused at no cost, with a message. Nobody ends inside a wall: the crossing is finished or the prey goes to the nearest side. Furniture stays solid. With no wall within 1.2 m it is a short dodge.
- **A door does not close** while someone stands in the doorway (`door.clearM`): it trapped them.
- **Speed in the air:** the air let a jump keep dash speed (2.5x), more than the server allows, and the player was pulled back. Anything faster than walking speed now fades in the air as on the ground.
