# Sweep the Strait — Solver

An automated solver for [sweepthestrait.com](https://sweepthestrait.com/), the Strait of Hormuz themed Minesweeper. Uses Playwright to drive a real browser, applies a three-stage solver, and records the play session as a video.

![Win screenshot](minesweeper_win.png)

## Demo

`straitsolved.mp4` is a sped-up demo of the solver winning a game.

## How it works

The solver runs three stages, in order, each falling back to the next when it has nothing left to deduce:

1. **Simple deduction** — for each revealed number, if its remaining mine count equals the number of hidden neighbors, flag them all; if it equals zero, reveal them all.
2. **Subset deduction** — for any two number constraints `A ⊆ B`, the difference `B \ A` must contain `B.rem - A.rem` mines, which often forces flags or safe cells the simple pass missed.
3. **Tank solver** — when the border is small enough (≤ 25 unknown cells), enumerate every consistent mine assignment by backtracking. Cells that are mines in 100% of solutions get flagged, cells that are mines in 0% get revealed, and the rest get a probability used for guessing.

If none of the three find a forced move, the solver picks the lowest-risk guess (using tank probabilities when available, otherwise local constraint pressure) and clicks it. It plays up to 20 games in a row until it wins one, then saves a screenshot and converts the recorded `.webm` to `.mp4` with ffmpeg.

## Setup

```bash
npm install
npx playwright install chromium
```

You also need `ffmpeg` on your PATH (or in the project directory) for the mp4 conversion step. If ffmpeg isn't found, the raw `.webm` is kept instead.

## Run

```bash
node win_minesweeper.js
```

A Chromium window opens, the solver plays, and on a win it writes:

- `minesweeper_win.png` — final board screenshot
- `videos/<hash>.webm` — raw Playwright recording
- `minesweeper_solver.mp4` — re-encoded video (if ffmpeg is available)

The various `*_DELAY` constants near the top of `win_minesweeper.js` control playback speed — raise them for a more watchable video, lower them to finish faster.

## Notes

- The script reads game state directly from the page's `state` global rather than scraping the DOM, so it depends on sweepthestrait.com's current implementation.
- The first click is hardcoded to `(20, 35)`, which is roughly the center of the board.
- The tank solver caps at 25 border cells to keep the 2^n enumeration tractable.
