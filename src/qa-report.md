# Taft Rush QA report

Final `npm test`: **72 of 72 pass** (Node 26, about 12 to 28 s). Everything below ran in Node with a fake DOM, canvas and AudioContext. No real browser or phone was used for this report.

## Results

| Check | Result |
|---|---|
| Fixed-tier traffic: 5 tiers x 3 seeds x 600 s | 0 unavoidable crashes |
| Full runs with speed ramps and skateboard boosts: 8 x 300 s (in the suite) | 0 unavoidable crashes |
| Same, with boosts at random moments: 200 x 300 s, 16.7 h simulated (one-off, not in the suite) | 0 unavoidable crashes |
| Careful bot, 40 seeds, 60 fps | 40 of 40 untouched to the 300 s cap |
| Careful bot, 10 seeds, 30 fps | 10 of 10 untouched to the 300 s cap |
| Sloppy bot (0 to 120 ms extra lag), 30 seeds | 18 of 30 untouched; earliest hit 107 s; lowest run 141 Taft minutes (CENTRAL is 120) |
| Player who never moves, 20 seeds | all crash within 90 s |

Runs are capped at 300 s (517 Taft minutes), so nothing is known about longer ones. The first two rows and the 200-run sweep use a solver written separately from the spawner's: one move at a time, 0.25 s between inputs, no steering in the air, 0.05 s padding around every obstacle. The bots plan perfectly from what is on the road, so they show that runs are fair, not how hard the game feels.

Also covered by tests:
- Physics, collisions and avoid moves at 30, 60 and 120 fps; no tunnelling at top speed with 50 ms frames or oncoming traffic.
- Event payloads; power timers; multiplier; restart from pause and game over; 300 restarts with no new listeners and a bounded object pool.
- The real `index.html` and `ui.js` through every mode, with a canvas that rejects bad arguments and unbalanced save/restore.
- Keyboard, swipes, button focus, countdown, page hiding, resize and rotation, DPR cap, failing localStorage.
- Every sound's audio parameters and node clean-up, gesture unlock, and recovery from an interruption.

To see whether the tests can fail, bugs were planted in copies of the code. Broken sweep, double-speed power timer, instant resume and squeezed row gaps were all caught. Three were not: a weakened minimum-gap rule (the authored gaps were still enough), and two removals of input-buffer resets (the buffers expire within 0.28 s anyway).

## Fixed in the game

1. **Pause key resumed instantly** into traffic. It now runs the 3-2-1 countdown; pressing it again returns to the pause sheet.
2. **Two modules wrote camera shake.** Removed the copy in `engine.js`; `ui.js` owns it.
3. **A phone held at 30 fps was treated as slow**, which blurred the picture and turned VHS off. A steady 30 fps with under 14 ms of script work per frame is now left alone.
4. **One slow 2.5 s stretch was enough to lower quality for the session.** It now takes two slow 1.5 s windows in a row.
5. **Furthest station went backwards after a loop.** A run that passed Central and lapped showed EDSA on the game over screen. It now stays CENTRAL. Found while recording the README screenshots, after the audit.

## Fixed in the tests

- The `textContent` crash was the fake DOM's fault: it did not know the children in `index.html`. It now parses the real file. `ui.js` was correct.
- The restart test's PAUSED case idled into a crash first. The player is now protected during setup; the assertions are unchanged.
- The session test switched between 30 and 60 fps every few seconds, which triggers low-quality mode. It now switches once.
- Static checks resolve the `'request:' + r` names and allow only `audio.js` to listen to requests besides the engine.

## Read, no bug found

Power timers tick in one place (`items.js`). Multiplier is recomputed every tick. Reset runs on restart and on menu. All four places that show minutes use `formatMinutes`. Safe-area insets are applied top and bottom.

## Not verified

- Any physical phone: real frame rate, heat, battery, touch feel, vibration, notch and home bar.
- iOS Safari audio: unlock, the silent switch, calls and Siri. Only simulated.
- Real Low Power Mode. A phone that is slow only in graphics, yet holds an exact 30 fps, would be mistaken for a capped one and keep full resolution.
- How anything looks or sounds, including text fit, landscape and VHS.
- Per-frame allocation and long-session memory in a browser; screen readers.
- Whether the difficulty is fun for people.

