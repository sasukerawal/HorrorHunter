# Plan

**Approved 2026-12-21.** Maps and effects are described in [MAPS.md](MAPS.md), tasks in [CHECKLIST.md](CHECKLIST.md).

**Concept:** your fear feeds the building. The concept leads, and anything already built can be replaced if it doesn't fit. The game stays light, works on PC and phones, and stays playable after every phase.

## Phase 0: Safety and baseline
Replace the exposed key, stop bad messages from crashing the server, update vulnerable packages, run the game, and measure download size and frame rate on a PC and a phone.

**Done when:** a bad message cannot stop the server, and we have starting numbers.

## Phase 1: Fix what we're keeping
Controls, phone layout, exit arrow, loading bar, sounds and jumpscare flashing. We skip bugs in the old map because it is being replaced.

**Done when:** a 1v1 match can be played start to finish on PC and phone.

## Phase 2: New foundation
The server runs the match: timer, health, hits, doors and winner. A new map system loads layouts from data shared by server and players. Adds reconnecting, rematches and working 3+ player matches.

**Done when:** a three-player match finishes correctly, and no player can cheat the result from their browser.

## Phase 3: New Hospital and new rules
Build the Hospital with plain walls first and playtest it before adding detail. Add heart monitors, pulse sense, locker pulling, vents, random exits and the new fear balance.

**Done when:** playtests show both sides can win, with and without a camera.

## Phase 4: Look and atmosphere
Give the Hospital its finished look, then the visual effects, better characters and positional sound. Compress models, bake lighting and choose quality automatically.

**Done when:** the Hospital looks finished and meets the weight limits on a real phone. It then sets the standard for the other maps.

## Phase 5: The Lab and the Overgrown Wing
Build one at a time: plain layout, playtest, then detail. Add map choice or voting in the lobby.

**Done when:** all three maps are fun, feel different and stay within the limits.

## Phase 6: Polish and release
Settings, reduced flashing, shared join links, privacy screens, final security check and testing on PC, Android and iPhone.

**Done when:** the release checks in [SECURITY.md](SECURITY.md) pass.

## What approving this includes

1. **Three new maps** replace the current one, starting with the Hospital.
2. **Hiding:** the hunter can pull prey out of lockers.
3. **Fear:** speed boost drops from 50% to about 15%, and high fear makes prey easier to find.
4. **Phasing:** no longer needs 50% fear.
5. **Match size:** 1v1 is balanced first, with the server ready for up to 8.
6. **Heart monitors** become the prey's objective.
