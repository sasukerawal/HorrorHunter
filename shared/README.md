# Shared map data

Used by both the server and the browser. One file per map in `maps/`.

- Units are metres. The map is centred on 0,0; `x` is east-west, `z` is north-south, floor height is 0.
- `rooms`: `x`,`z` is the room centre, `w` its size along x, `d` its size along z. Neighbouring rooms share a wall line.
- `doors` and `vents`: `a` and `b` are room ids, `x`,`z` is the centre of the opening, `width` its size. `axis` is the direction the wall runs: `"x"` or `"z"`.
- Doors are 2.6 m high. Vents are 1.2 m wide and high, and only prey may use them.
- `exits`: rooms that can hold the exit. One is picked per match.
- Optional lists, each entry with `room`, `x`, `z`: `spawns` (plus `role`), `lockers` (plus `ry`), `monitors`, `pickups`, `landmarks` (plus `type`).
- `ry` is rotation in radians; `ry` 0 faces -z, as in Three.js.
