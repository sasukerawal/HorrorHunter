# Checklist

Tick an item only after it has been tested, not when the code is written. Phases are explained in [PLAN.md](PLAN.md), maps and effects in [MAPS.md](MAPS.md), and security items in [SECURITY.md](SECURITY.md).

Phone items are tested in a simulated phone (Chrome), not on a real one.

## Phase 0: Safety and baseline
- [ ] Complete the "Fix first" items in [SECURITY.md](SECURITY.md)
- [x] Install and run the game locally
- [ ] Run the existing voice test
- [ ] Measure download size, load time and frame rate on PC
- [ ] Measure the same on a real phone

## Phase 1: Fix what we're keeping
- [x] **Safety:** measure the jumpscare flashing and slow it down. It shakes about 8 times a second for 2 s; the accessibility limit is 3 flashes a second
- [x] Exit arrow points the wrong way left and right (`hud.js`, `setExtractionArrow`)
- [x] Loading bar is hidden along with the lobby (`index.html`, `lobby.js`)
- [x] Footsteps play for players who are still or hiding (`audio.js`, `update`)
- [x] Voice fear only works while holding V (`voice.js`, `_updateMicLevel`)
- [x] Net gun recoil never plays (`netgun.viewmodel` is never set)
- [x] Stunned hunter can still shoot (`netgun.js`, `_fire`)
- [ ] Heart rate may never affect fear: the library can give confidence as a list, which the game reads as zero (`biometrics.js`). Test the on-device method with a real face, since its confidence may only be a placeholder
- [x] Fear changes at different speeds depending on frame rate (`fear.js`)
- [x] Gamepad trigger does not fire
- [x] Host button is off-screen on a phone-sized lobby (seen in the simulated phone)
- [x] Connected gamepad overrides keyboard Shift
- [x] No dash button on phones
- [x] Looking around can stop working if a touch is interrupted (`main.js`, look zone has no `touchcancel`)
- [x] Jump button can stick for the same reason
- [x] Touchscreen laptops lose mouse look (`player.js`, `main.js`)
- [x] Hunter's buttons fill the screen height and cover other displays on small phones (`style.css`)
- [x] Portrait view is far too narrow: about 39 degrees wide, against 108 in landscape (`engine.js`)
- [x] Screen notches can cover the timer
- [x] Phones show keyboard prompts such as [E] and [Q]
- [x] Black screen with no recovery if the browser drops the graphics context
- [x] Instructions promise a hunter sprint that does not exist
- [x] Instructions say the flashlight raises fear, but it does not

## Phase 2: New foundation
- [x] Server decides hits and health (currently tracked in two places)
- [x] A net hit affects only the player who was hit
- [x] One prey being caught does not end the match for everyone
- [x] Every opponent is drawn, not just one
- [x] Shared match timer; everyone starts together once loaded
- [x] Same health pickups for every player
- [x] Server decides doors, extraction and the winner
- [x] Smooth movement for other players (interpolation)
- [x] Smaller, less frequent movement messages
- [x] Fallback voice goes only to players who need it, and skips ahead when it falls behind (`voice.js`, `server/index.cjs`)
- [x] Reconnect after a dropped connection or locked phone
- [x] Correct result when the hunter or the last prey leaves
- [x] Play again leads back to the same room, and the hunter role goes round
- [ ] Play again without reloading the page (it reloads now)
- [x] Clean up abandoned lobbies
- [x] Automated tests for match rules
- [x] Load maps from data shared by server and players
- [x] Automatic map check: no overlaps, every room reachable with two exits
- [x] Remove unused files from `public/` (about 32 MB)
- [ ] Move original `textures/` out of the repo (50 MB)

## Phase 3: New Hospital and new rules
- [ ] Balance: hunter wins about half of 1v1 matches, in simulations first and then with real players
- [ ] Hospital built with plain walls and playtested
- [x] Random exit from three; start positions far apart
- [x] Lockers against walls, with the player able to see out
- [x] Every opening is usable by hunter and prey (the prey-only vents were removed)
- [x] Heart monitors: calming two opens the exit early
- [x] Pulse sense for the hunter
- [x] Hunter can pull prey out of lockers
- [x] Fear speed boost cut to about 15%
- [x] Phasing no longer needs 50% fear
- [ ] Measure each player's resting heart rate instead of assuming 75 (`fear.js`)
- [x] Show the real heart rate, without the hidden boost added near the hunter
- [x] Fair play without a camera or microphone: fear also rises from damage and being seen
- [x] Something to do after being caught
- [ ] Playtest both roles

## Phase 4: Look and atmosphere
- [ ] Shared set of walls, doors and props
- [ ] Hospital finished, with a landmark in every room
- [ ] Baked lighting
- [ ] Compress the four monster models (19.3 MB)
- [ ] Reduce the mask from 63,452 triangles
- [ ] Use a few moving room lights instead of eight fixed ones
- [ ] Merge walls and floors by room
- [ ] Merge character model parts
- [x] Choose graphics quality automatically
- [ ] Measure face detection cost on a phone; run it less often if it causes stutter
- [ ] Keep one camera session from lobby to game instead of restarting it
- [ ] Use simpler voice positioning on phones if it measures faster
- [x] Remove unused face-tracking code (`biometrics.js`)
- [x] Better hunter and prey models
- [x] Positional doors, footsteps and heartbeats
- [ ] Ambience that builds with fear, plus light reverb
- [ ] A small set of CC0 sounds, checking each licence
- [ ] Lights and walls pulse with the heartbeat
- [ ] Building wakes up as fear and time increase
- [ ] Breath fog, dust and flashlight haze
- [ ] Tunnel vision and colour draining
- [ ] Phasing, net hit and blood trail effects
- [ ] Wet floors and exit effects
- [ ] Light film grain
- [ ] Every effect has a phone version and, if it flashes, a reduced version
- [ ] Measure again and compare with Phase 0

## Phase 5: The Lab and the Overgrown Wing
- [ ] Lab built with plain walls and playtested
- [x] Glass walls: see through, not shoot through
- [ ] Lab finished within the weight limits
- [ ] Overgrown Wing built with plain walls and playtested
- [ ] Water ripples and splashes show movement
- [x] Growth spreads during the match
- [ ] Overgrown Wing finished within the weight limits
- [x] Models of the old map are not downloaded any more (the three new maps are small data in the script; only the chosen one is built)
- [ ] Map choice or voting in the lobby

## Phase 6: Polish and release
- [x] Credits screen for the four character models (CC BY 4.0 requires it): Lukas Bobor, Bulat.Shakirov, GerardoA400, Bento
- [x] Settings: sensitivity, invert, field of view, volume, graphics quality
- [x] Reduced flashing and camera shake option, on by default when the device asks for reduced motion
- [x] Joystick speed follows how far it is pushed
- [x] Join by shared link; explain why Start is disabled and why permissions are needed
- [x] Readable text size and contrast in the instructions
- [ ] Keep the phone screen awake during a match, where supported
- [x] Privacy screens from [SECURITY.md](SECURITY.md)
- [ ] All remaining security items
- [ ] Final test on PC, Android and iPhone
- [x] Every player has their own visible body (tested with 1v2 and 1v7)
- [x] One net hit costs exactly one prey a heart (tested with three players)

## Added by the user on 2026-12-22
- [x] New jump scare picture
- [x] Hunter sees properly only inside the flashlight cone
- [x] Game heart calculated by the server (replaces the camera heartbeat)
- [x] "Steady your heart" on PC, phone and controller
- [x] Camera completely removed, page never asks for it
- [x] Decoy to throw
- [x] Hold breath in a locker
- [x] Blackout when fear is high
- [ ] New features measured on PC and phone: no overload

## Added 2026-12-22 (user requests)
- [x] Minimap
- [x] Brighter hunter view outside the cone
- [x] New prey, hunter and first-person hands
- [x] Help overlay on the I key, for both roles
- [x] Calmer heart, with full / quiet / off
- [x] Loud and quiet floors
- [x] Better-timed scares
- [x] Hits proven with two real browsers and delay
- [x] Voice link forms every time (two browsers on one PC)
- [x] Clock right after a reload
- [x] Play again leads everyone back to the room
- [ ] Voice between different home networks
- [x] Net gun, flashlight, heart monitor, lockers and gurney modelled with Sculta, no extra draw calls
- [x] Nine more props with Sculta: colliders and draw calls unchanged, busiest view not heavier than about 1.5%
- [x] Sound much quieter and softer (measured; nobody has listened yet)
- [x] Phasing only through walls with a free room behind them, never stuck
- [x] Doors do not close on players
- [x] Dash and jump without being pulled back
