# Taft Rush interface contract

Read `src/config.js`, `src/state.js`, `src/projection.js`, `src/main.js` first. They are lead-owned: do NOT edit them. Report a needed change instead.

## Rules for all modules
- Import ONLY from `config.js`, `state.js`, `projection.js`. Never import a sibling system. Cross-talk is by events and `state`.
- No DOM, window, canvas, audio or localStorage access at import time. All happens inside `init*`/draw functions, so Node tests can import every file. localStorage always in try/catch.
- Vanilla ES modules, no libraries, no network, no external files or fonts. No TODOs or placeholders.
- No allocation in per-frame paths: pool entities, no closures/array literals/spread/sort-with-new-arrays per frame; cache gradients and strings. No `ctx.shadowBlur` or `ctx.filter` in the frame loop. Budget phone at 60fps.
- Draw in CSS px (canvas is already DPR scaled). Balance ctx.save/restore.
- Subscribers must not throw. Never `emit` from a draw function.

## Exports required by main.js / engine.js
| file | exports |
|---|---|
| engine.js | `initEngine(canvas, systems)`, `start()`, and `step(dt, systems)` (one pure simulation tick, no rendering, for tests) |
| input.js | `initInput(el, onAction)`; onAction gets `'left' 'right' 'up' 'down' 'pause' 'confirm'` |
| world.js | `initWorld()`, `resetWorld()`, `updateWorld(dt)`, `drawBackground(ctx)`, `collect(list)`, `drawForeground(ctx)` |
| spawner.js | `initSpawner()`, `resetSpawner()`, `updateSpawner(dt)`, `collect(list)`, `PATTERNS`, `isPatternSolvable(pattern)` |
| items.js | `initItems()`, `resetItems()`, `updateItems(dt)`, `collect(list)`, `registerNearMiss(obstacle)`, `activatePower(type)` |
| audio.js | `initAudio()`, `setMuted(bool)` |
| ui.js | `initUI()`, `updateUI(dt)`, `drawOverlay(ctx)` |

Renderables: `collect(list)` pushes long-lived pooled objects having `z` (NEAR face), `len`, and `draw(ctx, obj)` function. Engine sorts by z descending into one reusable array, and draws them with the player (z = 0) in between.

## Entity shapes
Obstacle in `state.obstacles`: `{ type, lane, x, z, len, w, y0, y1, vz, hit, passed, cleared, variant, draw }`.
 - `z` = near face, occupies `z .. z+len`. `vz` = own velocity along z (negative = oncoming, positive = same direction, 0 parked). Spawner moves it: `z += (vz - state.speed) * dt`.
 - `passed` false until engine processed its near-miss. `cleared` true: already hit/absorbed, ignore in collision (engine sets it; spawner may draw it knocked over).
Item in `state.items`: `{ kind: 'coin'|'board'|'magnet'|'double', lane, x, y, z, len, taken, draw }`.

## Frame order (engine)
RAF -> dt = min(raw, MAX_DT) -> `state.time += dt` -> `step(dt, systems)` -> `ui.updateUI(dt)` (every mode) -> render: clear, shake/roll transform, `world.drawBackground`, sorted renderables + player, `world.drawForeground`, restore transform, `ui.drawOverlay`.
`step` when PLAYING: runTime, tier, speed, clock/stations, passive score, player physics, camera.x, then `spawner.updateSpawner`, `items.updateItems`, `world.updateWorld`, then collisions. In MENU: set `state.speed` to a gentle 6 and run only updateWorld so the street scrolls behind the title. PAUSED: nothing moves. GAME_OVER: speed 0; player crash pose.
Canvas size: engine reads the canvas's client size on resize/orientationchange/visualViewport resize, clamps DPR with DPR_CAP, calls `setView`. If average FPS is poor for a couple of seconds, set `state.settings.lowFps = true`, reduce DPR to 1 to 1.25, and emit `'fps:low'` once.

## Events (type -> payload)
Input / requests:
- `input` -> action string (from main). engine handles left/right/up/down and 'pause' during PLAYING; while PAUSED, ui handles 'pause' with the 3-2-1 resume countdown. ui handles 'confirm' (Enter/Space on menu = play, paused = resume, game over = restart). Space during PLAYING is 'up'.
- `request:start`, `request:pause`, `request:resume`, `request:restart`, `request:menu` -> none. Emitted by ui, handled ONLY by engine, which changes `state.mode`.
- `setting:mute` -> bool, `setting:vhs` -> bool. Emitted by ui. ui writes state.settings and persists vhs; audio handles and persists mute, and restores it into state.settings.muted in initAudio (which runs before initUI).

Lifecycle (emitted by engine):
- `mode` -> `{ mode, prev }` after every change
- `run:start` -> none, after resetRun() and all systems' reset functions
- `run:over` -> `{ minutes, station, score, coins, crashedInto, isBest }`. `station` is the furthest station's name. Engine owns loading (initEngine) and saving best. Best = highest SCORE (so farming delays never helps); record is `{ minutes, station, score }`.
- `station` -> `{ index, name, lap }` on reaching a new station
- `tier` -> `{ index, name }`

Gameplay (emitted by engine unless noted):
- `lane` -> `{ from, to }`, `jump`, `land`, `roll` -> none
- `stumble` -> `{ type, minutes }` type: 'cone' 'puddle' 'side'
- `crash` -> `{ type, x }`
- `board:save` -> `{ type, x }` board absorbed a crash
- `nearmiss` -> `{ combo, points, text, x }` (emitted by items in registerNearMiss)
- `coin` -> `{ x, y, chain }` (items). `power:start` / `power:end` -> `{ type }` (items)
- `popup` -> `{ text, tone, x, y, z }` (anyone) tone: 'good' 'bad' 'info'. World coords; ui draws it.
- `pattern:spawned` -> `{ z, rows, path }` (spawner; see below)

## Collision rules (engine)
AABB of player hitbox (x, y..y+hitHeight or rollHeight, z ±hitDepth/2) vs obstacle, with obstacle width shrunk about 15% each way. Sweep on z by this frame's movement so nothing tunnels at top speed.
- hit 'stumble': delayMinutes += 3, combo reset, popup `+3 MINS DELAY` (bad), `stumble`, player.stumble = invulnerable time, obstacle.cleared. Puddle only counts when the player's y is about 0. The run continues.
- hit 'crash' while player is mid lane-change and the overlap is clearly from the side (the obstacle's z range already spanned the player before the sideways move): bounce back to `fromLane` + 'side' stumble, not death. A second side stumble inside player.stumble time is a crash.
- hit 'crash' otherwise: if power.board > 0, consume the board (set 0, emit `power:end`), player.invulnerable = 1.5, obstacle.cleared, emit `board:save`; else crash -> GAME_OVER.
- Near miss: when a 'crash' obstacle's far end passes the player (once, `passed = true`), and sideways gap was < NEAR_MISS_GAP because the player left that lane late (within ~0.45s), or it was jumped/rolled within a small margin: call `systems.items.registerNearMiss(obstacle)`. Merely running beside a parked jeepney must not count.

## Patterns and solvability (spawner)
Pattern: `{ id, minTier, rows: [{ gap, cells: [L, C, R] }] }`, cell = obstacle type or null; `gap` = SECONDS of travel after the previous row (converted to units with the current speed, so reaction time never shrinks below a human floor of about 0.55s for one lane/jump/roll and 0.8s when two lane changes are needed). Vehicle lengths must be accounted for (gap is from the far end of the longest obstacle in the previous row to the near face of the next).
- Every row has at least one passable cell: null, a jumpable/rollable or a stumble obstacle does NOT count as the only path; there must be a null, barrier or overhead cell.
- And consecutive rows must be connected: from some reachable cell there is a path through every row, across pattern joins as well. Long vehicles block lane changes along their whole length.
- Moving vehicles (vz != 0) must never invalidate this at the time they reach the player. Reserve their corridor, or make every obstacle in a pattern segment safe under relative motion.
- Emit `pattern:spawned` with `rows: [{ z, cells }]` and `path: [{ z, lane, move }]` move: 'run' 'jump' 'roll', one per row (z = row's near face at emission). items.js lays coin trails/arcs along `path`, scaled by the current jump length, and drops occasional power-ups on it. First obstacles arrive no sooner than 2.5 s into a run.

## Layout of the street (world)
Player runs northbound on Taft's right-hand carriageway, so the median with the LRT-1 viaduct is on the LEFT: carriageway spans x -3.2..3.2, median x -5.4..-3.2 with decorative pillars at x about -4.3, viaduct deck about x -8..-1.8 with its underside at y about 9, opposite carriageway x -12..-5.4, far buildings x < -13. Right sidewalk x 3.2..6.5, buildings from x 6.5. Sky stays visible to the right so the sunset reads. Trains run along the deck. The obstacle `pillar` appears only in lane -1 (a column/station footing jutting into the road).

## Tone
Affectionate Manila commuter humour, Taglish. No slurs, no real brands' logos, no real school names on buildings (generic arches and columns). No long dashes in visible text.
