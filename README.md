<div align="center">

# Taft Rush

**An endless runner along Taft Avenue, Manila, where the score that hurts is how long you've been stuck in traffic.**

![JavaScript](https://img.shields.io/badge/JavaScript-no_libraries-FFC61A)
![Canvas](https://img.shields.io/badge/Canvas-2.5D-1F56C4)
![Tests](https://img.shields.io/badge/tests-72_passing-12915A)
![License](https://img.shields.io/badge/license-MIT-D8262F)

[**Play it in your browser**](https://saintkurt05.github.io/Taft-Rush/) · [Run it](#run-it) · [How to play](#how-to-play) · [How it works](#how-it-works) · [Tests](#tests)

<img src="docs/demo.webp" alt="A short run at night: the commuter switches lanes, jumps barriers and collects peso coins between jeepneys under the LRT-1" width="300">

</div>

Most runners count metres. On Taft, distance means nothing, so this one counts **minutes**. You run from Baclaran to Central beside the LRT-1, dodging jeepneys, buses and MMDA barriers, while the sign on top goes from `14 MINS` to `1 HR 12 MINS`. The longer you last, the worse the traffic gets.

| Start | Baclaran, morning | Yuko po! |
| :---: | :---: | :---: |
| <img src="docs/menu.png" alt="Start screen with the Taft Rush logo over a street with food stalls and the LRT-1 viaduct" width="240"> | <img src="docs/day.png" alt="Daytime run between two jeepneys, with a magnet power-up ahead" width="240"> | <img src="docs/roll.png" alt="The commuter rolling toward a low overhead sign that says yuko po" width="240"> |
| **Quirino, sunset** | **Central, night** | |
| <img src="docs/sunset.png" alt="Sunset run past two jeepneys and a Quirino station sign" width="240"> | <img src="docs/night.png" alt="Night run arriving at Central, with an oncoming Baclaran jeepney" width="240"> | |

## Run it

The quickest way is the [live version](https://saintkurt05.github.io/Taft-Rush/), on a phone or a computer.

To run your own copy, there is nothing to install or build. You need Python 3, or any other static file server.

```sh
git clone https://github.com/saintkurt05/taft-rush.git
cd taft-rush
python3 -m http.server 8000
```

Open `http://localhost:8000`. To play on a phone, join the same Wi-Fi and open `http://YOUR-COMPUTER-IP:8000`.

Opening `index.html` by double-clicking won't work, because browsers block JavaScript modules on local files.

## How to play

| Move | Phone | Keyboard |
| --- | --- | --- |
| Change lane | Swipe left or right | ← → or A D |
| Jump over barriers, cones and puddles | Swipe up | ↑, W or Space |
| Roll under signs | Swipe down | ↓ or S |
| Pause | Pause button | P or Esc |

- **Crash** into a jeepney, bus, tricycle, pillar, barrier or sign and the run ends.
- **Clip** a cone, puddle or the side of a vehicle and you only get `+3 MINS DELAY`.
- **Squeeze past** traffic at the last moment for a `SINGIT!` combo, which raises your score multiplier.

| Power-up | What it does |
| --- | --- |
| Skateboard | Speeds you up and survives one crash |
| Magnet | Pulls in nearby coins |
| Exact Fare | Doubles your points |

Your best run is ranked by score, not minutes. Otherwise, hitting every cone would be a winning strategy.

## Features

- **The whole LRT-1 stretch from Baclaran to Central.** Nine stations, then the route loops.
- **Five traffic levels,** from Light Traffic to Payday Friday.
- **A day that passes.** Morning turns to sunset, then to night, as the minutes add up.
- **No image or audio files in the game.** The street is drawn in code, and the music and effects are synthesized with Web Audio.
- **Made for phones first.** Portrait layout, swipe controls, notch-safe spacing, and lower detail when a phone struggles.
- **VHS mode,** with scanlines and a REC timestamp. It's off by default.

## How it works

Each part of the game owns its own files. They never import each other: they share one state object and talk through events.

```mermaid
flowchart LR
    I[input.js<br>swipes and keys] --> E[engine.js<br>physics, crashes, traffic clock]
    S[spawner.js<br>obstacles] --> E
    E --> B{{state.js<br>shared state and events}}
    S --> B
    B --> T[items.js<br>coins and power-ups]
    B --> W[world.js<br>street, sky, stations]
    B --> A[audio.js<br>music and effects]
    B --> U[ui.js<br>HUD, menus, particles]

    classDef gold fill:#FFC61A,stroke:#C98A10,color:#16181D
    classDef blue fill:#1F56C4,stroke:#143A85,color:#fff
    classDef red fill:#D8262F,stroke:#8A1A19,color:#fff
    class B gold
    class E red
    class I,S,T,W,A,U blue
```

**Every obstacle can be avoided.** Obstacles come from handmade patterns, and the spawner checks each one before using it: there must always be a lane to take, a barrier to jump or a sign to roll under, with time to react. That includes long buses, moving jeepneys and the join between two patterns.

Settings such as speed, jump height and swipe sensitivity are in [`src/config.js`](src/config.js). The rules between modules are in [`CONTRACT.md`](CONTRACT.md).

## Tests

```sh
npm test
```

You need a recent version of Node.js, and there are no packages to install. The 72 tests cover physics, scoring, menus and sound, and include bots that play full runs. A separate solver, written independently of the spawner, looks for unavoidable crashes. It found none in 200 five-minute runs.

The tests run on a computer, not on real phones. [`src/qa-report.md`](src/qa-report.md) lists what was checked and what wasn't.

## Credits

Designed by Kurt Encarnacion and built with [Claude Code](https://claude.com/claude-code).

This is a fan-made parody of the daily commute, inspired by *Subway Surfers*. It isn't affiliated with SYBO, the LRT-1 or the MMDA.

## License

[MIT](LICENSE)
