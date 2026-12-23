# Maps and visual effects

**Draft design, waiting for approval.** The concept leads here, not the current build: the existing eight-room map gets replaced.

## The concept

**Your fear feeds the building.** One facility, three places: a hospital, the secret lab beneath it, and the wing where the experiment got out. The more scared the prey are, the more the building wakes up and gives them away. Staying calm is a skill.

## The three maps

![Floor plans](map-layouts.svg)

| Map | Feel | Layout | What makes it different |
|---|---|---|---|
| **The Hospital** | Abandoned, cold, failing lights | 14 rooms, split main corridor | Learnable first map; long corridor views favour the hunter, side rooms favour prey |
| **The Lab** | Sterile, humming, too clean | 13 rooms, a ring around the Heart Chamber | Glass walls on two sides of the Heart Chamber: you can see each other but not shoot through |
| **The Overgrown Wing** | Flesh and roots over old wards | 11 rooms, tight and winding | Water ripples and splashes show movement; growth spreads during the match |

Checked by script: no overlapping rooms, every door fits, every room can be reached and has at least two exits, and no single blocked room cuts off another. Distances and balance still need playtesting. Room data is in [map-layouts.json](map-layouts.json).

### Rules for every map
- One of three exits is picked at random each match.
- Start positions are far apart and never beside the exit.
- Every opening is a full-height door that both roles can use.
- Each room has a landmark, so players can tell where they are without a minimap.
- Lockers stand against walls, never on start points, and leave the player able to see out.
- The server and players use the same map data. Only the chosen map is downloaded.

## Gameplay tied to the concept

- **Heart monitors:** three per match. Prey hold still at one to calm it. High fear makes it slower and louder. Calming two opens the exit early; otherwise it opens at 3:00.
- **Pulse sense:** the hunter sees faint ripples from very scared prey nearby, even through walls.
- **Lockers:** the hunter can pull prey out. A frightened prey's locker rattles.
- **Without a camera:** fear comes from damage, darkness, noise and being seen, so nobody needs a webcam.

## Visual effects

| Effect | When it happens | Phone version |
|---|---|---|
| Lights and walls pulse with the heartbeat | Always subtle, stronger with fear | Lights only |
| Building wakes up: veins, growth, flickering | As fear and time increase | Fewer pieces |
| Breath fog | Cold rooms such as the Morgue and Cryo Room | Same, fewer particles |
| Dust and haze in the flashlight | Hunter's flashlight is on | Simpler beam |
| Tunnel vision and colour draining away | Prey fear is high | Same |
| Body breaks into particles | Phasing | Fade with a glow |
| Net wraps, sparks and leaves a glow | Shot lands | Fewer sparks |
| Blood trail that fades | Prey is hurt | Same |
| Wet floors with fake reflections | Selected rooms | Plain shine |
| Water ripples | Moving in the Flooded Baths | Simpler ripples |
| Emergency lighting and steam at the exit | Exit opens | Lights only |
| Film grain and lens darkening | Always light | Off on weak phones |

Every effect needs a phone version, and flashing effects need a reduced-flashing version. Effects show other players only a rough fear level, never the exact heart rate.

## Weight limits

Proposed targets, to confirm once we have measured the current game:

- First match download: 10 MB or less, not counting optional camera tools
- Each extra map: 3 MB or less, by sharing one set of walls, doors and props
- 60 fps on a normal PC, 30 fps or more on a mid-range phone
- About 100 draw calls and four moving lights at most
- Most lighting baked in advance

If an effect breaks these limits, it gets simplified or cut.
