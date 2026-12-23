# Status: where we are now

**Last updated:** 2026-12-22

**Current phase:** Phase 6 (polish and release). Settings, share link, privacy texts, security headers, eight fixes from the multiplayer checks and the new models are in. Left: a real phone, real people, voice between two homes.

## What is in
- Three new maps: Hospital, Lab, Overgrown, with new lighting and effects
- The server decides everything that matters: hits, catches, monitors, exit, fear
- Fear is a game heart worked out by the server. No camera
- New prey, hunter, first-person hands and jump scare, all made for this game
- Minimap, help on the I key, watching after being caught, play again in the same room
- Hunter sees properly only in the flashlight cone; the rest is dim
- Decoy, hold breath, blackout, steady heart, first aid
- Settings, reduced motion, share link, microphone switch, privacy panel
- New net gun, flashlight and 13 props (Sculta): heart monitor, locker body and front, gurney, tipped gurney, bed, wheelchair, drip stand, rack, chair, crate, barrel, plant
- Quieter, softer sound; phasing only into a free room; every door usable by the hunter
- **Loud and quiet floors** and **better-timed scares** (user's choice, 2026-12-22)

## Last test results (2026-12-22, Phase 6 together)
| Check | Result |
|---|---|
| Automatic tests | 43 files, all pass |
| Hidden prey never sent, security suite, game suite | Pass (game suite 19 of 19) |
| Two real browsers on all three maps | Voice both ways, no page errors, no security-header violations |
| Hits | Every aimed shot counts, except while the hunter is stunned by a jump scare |
| Join link, sleeping server, full room, mic off, settings, phone sizes | Pass |
| Phasing | Every wall of the three maps from both sides, 3,600 random plays with delay, 11 crossings in real browsers: never stuck, no pull-backs |
| Doors | The hunter reaches everything the prey reaches on all maps; all seven new doors walked both ways with real keys |
| Balance (simulated duels, good players) | Hunter wins 62% Hospital, 77% Lab, 81% Overgrown (new players: 46, 59, 63%) |
| Weight | Script 0.5 MB compressed. Hospital: 17 (phone) to 20 (PC) draw calls at most, unchanged by the new models; up to 6% more triangles in view |
| Speed on this PC, in a match | About 235 fps; single hitches of 0.11 to 0.16 s for the hunter near the start |

## Known problems
- Until this version, a hit stopped part of the page code: the prey's hearts did not drop on its own screen. Fixed, and tests/calls.test.mjs now finds calls to removed methods
- A hitch of about 0.1 s remains when play starts (was up to 0.27 s on a simulated slow phone; map upload and prey shader now happen while loading)
- The first voice connection holds the page for about 1 s (Chrome itself). It now happens in the lobby, not at the start of a match
- On a very bad connection (300 ms, in bursts) shots can miss unfairly: the server looks back 350 ms at most
- Phase, net and catch cooldowns are not restored after a reload (seen in the code, not measured)
- PLAY AGAIN reloads the page before it returns to the room
- The game suite's fear check proves nothing (fear stays 0 in it)
- `textures/` and `assets-unused/` (81 MB) are still in the repo; the game does not use them
- The new sound mix is measured, nobody has listened to it
- Not tested: a real phone, real people, players on different home networks (voice then needs a TURN server or uses the slower way through the server)

- Render did not deploy by itself after a push (all earlier deploys were manual). Check it after each push

## Next
1. Test on a real phone and play with real people
2. Voice between two homes; decide on a voice relay if it fails

## Waiting on you
- Play it and say what feels wrong
- Yes or no to six free (CC0) textures, about 36 MB to download

## Baseline: original game, before any changes
Median of three runs on a PC with an RTX 5060 Ti. The phone is simulated, so its frame rate says little about a real one.

| | PC | Simulated phone |
|---|---|---|
| Download, not counting camera tools and fonts | 19.2 MB | 19.2 MB |
| Start to playable, with files served locally | 3.4 s | 4.6 s |
| Average fps (capped at 60) | 60 | 60 |
| Slowest 1% of frames | 56 fps | 49 fps |

Looking around every room: typically 18 draw calls and 340 to 430 triangles per frame. The worst view, in the Observation Deck, reaches 127,000 triangles. Models are the heavy part, not the rooms. Frame rates were measured while other agents were working, so repeat them on a quiet PC.

Four character models make up almost all of the download.

## Log
| Date | What happened |
|---|---|
| 2026-12-21 | Cloned, reviewed the code, completed research in six areas, created these files, designed three new maps and rebuilt the plan |
| 2026-12-21 | Plan approved. Phase 0 started: original version saved for comparison, agents launched |
| 2026-12-22 | Checker proved 31 checklist items in the test copy. Open and known: glass walls on the server, something to do after being caught (not built), growth during the match (not built), map voting (only the host chooses) |
| 2026-12-22 | Full match in two browsers passes on all three maps (load, calm two monitors, exit at 90 s, escape). Security 30/30, hidden prey 21/21. Honest players: 0 corrections up to 300 ms delay; speed cheats above about 5% are pushed back. 1v7: 3.3 kB/s per player, server step 0.5 ms (worst 10 ms) |
| 2026-12-22 | Balance, 15 browser matches between bots: prey won 13 (Hospital 4 of 5, Lab 5 of 5, Overgrown 4 of 5), median length about 99 to 115 s. The hunter bot hits only 23%, so no rule was changed; options are being compared in simulation. START while a player reloads: 5 of 5 correct |
| 2026-12-21 | Checker confirmed the server and key work and found the wrong-target bug. Match rules, maps, effects and models started early. All agents stopped and work saved in `wip/` |
| 2026-12-22 | Work resumed. Last Phase 0 fixes and package updates done |
| 2026-12-22 | Phase 1 started with eight Haiku agents |
| 2026-12-22 | An agent stopped every Node process on the PC by name instead of only its own. The others were told to repeat interrupted tests, and the rules now forbid it |
| 2026-12-22 | First versions of controls, match rules, maps and effects finished. Maps and effects sent back because they do not look good enough |
| 2026-12-22 | Found: in matches with three or more players, one net hit costs every prey a health point. Server and gun changed to name the target; the part in `src/main.js` is with the controls agent |
| 2026-12-22 | A source edit reloaded a page in the middle of a layout test, so the test measured the lobby and still said "pass". Rule added: test a frozen copy and check that the match is running |
| 2026-12-22 | Found: the game draws one shared body for all other players, so with two or more prey it jumps between them. Phase 2 gives every player their own body. Until then only 1v1 looks right |
| 2026-12-22 | Finished work in the shared copy was overwritten by a re-copy of the project; it was restored. The copy now has its own private version history |
| 2026-12-22 | Loading could hang: map build and model loading shared one waiting slot. All waiting jobs are now woken in order (`tests/yield.test.mjs`) |
| 2026-12-22 | Reloading the page during a match left the player in the lobby. Now back in the match in under 2 s with the same place, hearts and clock (tried once as prey and once as hunter on Hospital) |
| 2026-12-22 | Overgrown growth redone in the wall materials, no draw calls (92f40af). 224 unit tests pass on a clean export of bcda36b. Cost on phones not measured yet |
| 2026-12-22 | Watching after being caught: browser match with three players passes (agent run: 15 of 15 on PC size, 11 of 11 by touch; f0f79f6). A caught player used to fall out of the watch view, fixed. **Not finished:** the view is almost black because the watched prey's flashlight is missing, and the locker view faces the metal |
| 2026-12-22 | The simulated hunter in `tests/balance.cjs` aimed without height, so the server refused all its shots. Earlier hit counts from that script do not count; the balance options are being run again |
| 2026-12-22 | Agent check: sound, game client and layout sat in long waiting loops (10 minutes of audio per round, a hunter that kept catching the test phone, a 90-minute run on an old commit). Work saved, all three restarted with short tests. Backup of the whole test copy in `wip/backup/` (this PC only, excluded from Git) |
| 2026-12-22 | Sound made in code is built (ac6e4ec: steps by floor type, direction, reverb, ambience by fear and map). Agent tests pass; schedule test rerun, 5 of 5. **Not finished:** the game does not call the new functions yet, and the gap between quiet sounds and the jump scare is too large (in the 40 s sample about -30 dB, then a peak of 0.94). Both sent back |
| 2026-12-22 | **Phones got the full PC graphics:** the light map and effects only switched on with `?lowspec=1`, which every test used. Now chosen by device (f19f8ec), confirmed with a simulated phone. Earlier phone results describe the light version, so they stand for what phones get now |
| 2026-12-22 | GPU cost on a PC card, view full of walls at 3:00: roots about 24 to 28% more, without relief about 11% (used on phones); dirt on furniture 1 to 4%. A real phone is still to be measured |
| 2026-12-22 | Name clash between the root and vein shaders left the Overgrown walls undrawn in a real match. Fixed (a2db561); full Overgrown match passes 9 of 9 steps (agent run) |
| 2026-12-22 | **Watching after being caught is done in the copy** (abce6ae): the view matches the watched prey's own screen within 10% brightness, on PC and by touch (agent run, pictures checked) |
| 2026-12-22 | Found in those pictures, being fixed: a prey in a locker sees only metal and cannot look out; prey have too little light close to walls and at high fear; the prey's screen shows a flashlight box although only the hunter has one |
| 2026-12-22 | Balance simulation with corrected aim, 7 settings, 200 matches per map: hunter wins 65% of 1v1 and 34% of 1v3 with today's rules (bot hits 40%). It contradicts the browser bots (prey won 13 of 15), so **no rule was changed**; matches between people decide |
| 2026-12-22 | Phone as prey, simulated (f19f8ec): stick, look, jump, dash, phase and doors work by touch. Open: the first swipe to look was ignored once; locker, monitor and first aid not confirmed; exit, play again and the hunter's controls not run yet |
| 2026-12-22 | Sound is connected to the game (b404e54), under 1% of the time at 6x slowdown (agent run). Review found four faults, sent back: the hunter no longer hears a near prey's heartbeat, left and right are wrong after a quarter turn, a phasing prey can be heard, own steps are as loud as the scare |
| 2026-12-22 | **New wishes from the user:** new jump scare, hunter sees properly only inside the flashlight cone, camera heartbeat must work, more light features. Scare done (26939f7: own creature, 160 kB, 0.5 flashes a second with normal and reduced motion). In progress: hunter light (maps agent), camera heartbeat without VitalLens (new agent), decoy, hold breath and blackout (match rules agent) |
| 2026-12-22 | Phone: touches in the first 3 s of a match landed on the briefing and were lost. Fixed (67542b4) |
| 2026-12-22 | **User decision: game heart only, no camera.** Camera code goes out of the game (work saved outside), the server calculates the heart, new skill "steady your heart". Being built |
| 2026-12-22 | Decoy, hold breath, blackout built (288cee5), 17 of 17 browser checks. Sound mix, new scare sound, gasp done. First aid boxes never healed: fixed (69b5e72). Phone: all prey and hunter actions pass by touch, second match still open |
| 2026-12-22 | Looked at similar GitHub projects (ideas list in CONTEXT.md, nothing copied) |
| 2026-12-22 | **Hunter sees by the flashlight only** (bf1730d): 25 degree beam, 18 m; outside the cone mean 0 to 6 of 255, inside 24 to 119, three maps, PC and phone quality; seen in a real match on Hospital. Camera code removed (52a49e2), fear is off until the game heart is in. Open: hunter hands are only black shapes, GPU cost of the new light not measured |
| 2026-12-22 | **User requests: minimap, brighter hunter view, new figures, calmer heart, I overlay, hits that count.** All in the working copy, not in the live project yet |
| 2026-12-22 | Hits: the server now judges a shot by the picture the hunter saw. Simulated: 0% to 100% of good shots count at 100 to 250 ms round trip; near misses still miss. Proof with two real browsers still open |
| 2026-12-22 | Minimap for both roles, hunter surroundings brighter (seen in a real match on Hospital; Lab and Overgrown only in test pictures) |
| 2026-12-22 | New prey and hunter (ee4baf7), sculpted and animated. Prey hit volume passes in all six poses; real match without page errors. Open: feet 5 to 8 cm under the floor when sneaking and running, first-person hands still blocky |
| 2026-12-22 | Speed on Overgrown with the new figures: PC 56 to 60 fps, slow phone (simulated) 54 to 57 fps, 28 draw calls at most, build 4.83 MB. Open: hunter hitches up to 0.36 s at match start |
| 2026-12-22 | Bugs found by the checker, being fixed: a caught prey who reloads comes back alive; PLAY AGAIN sometimes stays on the results screen; clock shows 3:00 for up to 1.8 s after a reload |
| 2026-12-22 | User chose ideas 1 and 4: loud and quiet floors, better-timed scares. Both built and tested. Win rate of the simulated hunter: 43% to 47% (new players), 59% to 61% (good players) |
| 2026-12-22 | All agents stopped on the user's request. Their unfinished work was reviewed: hands, feet on the floor, heartbeat setting and shader preparation kept; a stricter hit rule and a second clock removed |
| 2026-12-22 | Everything moved into the project on the branch `new-game` and pushed to GitHub |
| 2026-12-22 | Five problems fixed, each by its own agent, then reviewed: voice link, shots, clock after a reload, play again, and a fault in the movement test itself. The testers were stopped on the user's request and the last problems were fixed without agents |
| 2026-12-22 | New game pushed to `main` on the user's request |
| 2026-12-22 | **The new game is live** on Vercel and Render, with `ALLOWED_ORIGINS` and `TRUST_PROXY` set. Checked on the live site with two browsers: room, match, reload, three hits count, other websites are refused |
| 2026-12-22 | Gun and hands are drawn in front of a door or wall; the door hint has a dark background, shows whenever E reaches the door (2.5 m), and no longer covers the locker hint on phones |
| 2026-12-22 | Phase 6 built by four agents (settings, lobby, security, checks) and merged. New models made with Sculta after a video from the user. Hunter role now goes round. The microphone text no longer counts as read while the loading screen covers it |
