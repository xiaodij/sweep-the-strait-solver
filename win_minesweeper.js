const { chromium } = require("playwright");
const path = require("path");

(async () => {
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    recordVideo: {
      dir: path.resolve(__dirname, "videos"),
      size: { width: 1280, height: 720 },
    },
    viewport: { width: 1280, height: 720 },
  });

  const page = await context.newPage();
  await page.goto("https://sweepthestrait.com/", { waitUntil: "networkidle" });
  await page.waitForSelector("#board .cell");
  await page.waitForTimeout(2000);

  const DIR = [[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
  const ky = (r, c) => r * 100 + c;
  const fromKey = (k) => [Math.floor(k / 100), k % 100];

  // Move speed: ms delay per action (higher = slower, more visible)
  const MOVE_DELAY = 60;
  const GUESS_DELAY = 400;
  const DEATH_DELAY = 2000;
  const WIN_DELAY = 4000;
  const RESTART_DELAY = 1500;

  // Read only VISIBLE board state
  async function readState() {
    return page.evaluate(() => ({
      cells: state.board.map(row => row.map(cell => ({
        r: cell.row, c: cell.col,
        p: cell.playable,
        v: cell.revealed,
        n: cell.revealed ? cell.adjacent : -1,
        f: cell.mark === "flagged",
      }))),
      over: state.gameOver,
      won: state.won,
      mineCount: state.mineCount,
    }));
  }

  function nbrs(r, c, cells) {
    const result = [];
    for (const [dr, dc] of DIR) {
      const nr = r + dr, nc = c + dc;
      if (cells[nr]?.[nc]?.p) result.push(cells[nr][nc]);
    }
    return result;
  }

  // ========== SOLVER ==========

  function solveSimple(cells, safe, mine) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const row of cells) {
        for (const cell of row) {
          if (!cell.p || !cell.v || cell.n <= 0) continue;
          const ns = nbrs(cell.r, cell.c, cells);
          let flagCount = 0;
          const hidden = [];
          for (const n of ns) {
            const nk = ky(n.r, n.c);
            if (!n.v && (n.f || mine.has(nk))) flagCount++;
            else if (!n.v && !n.f && !safe.has(nk) && !mine.has(nk)) hidden.push(n);
          }
          const rem = cell.n - flagCount;
          if (rem === 0 && hidden.length > 0) {
            for (const h of hidden) { safe.add(ky(h.r, h.c)); changed = true; }
          } else if (rem > 0 && rem === hidden.length) {
            for (const h of hidden) { mine.add(ky(h.r, h.c)); changed = true; }
          }
        }
      }
    }
  }

  function isSubset(a, b) {
    for (const x of a) if (!b.has(x)) return false;
    return true;
  }

  function solveSubsets(cells, safe, mine) {
    let changed = true;
    let passes = 0;
    while (changed && passes < 15) {
      changed = false;
      passes++;
      const constraints = [];
      for (const row of cells) {
        for (const cell of row) {
          if (!cell.p || !cell.v || cell.n <= 0) continue;
          const ns = nbrs(cell.r, cell.c, cells);
          let fc = 0;
          const hidden = new Set();
          for (const n of ns) {
            const nk = ky(n.r, n.c);
            if (!n.v && (n.f || mine.has(nk))) fc++;
            else if (!n.v && !n.f && !safe.has(nk) && !mine.has(nk)) hidden.add(nk);
          }
          const rem = cell.n - fc;
          if (hidden.size > 0 && rem >= 0) constraints.push({ hidden, rem });
        }
      }
      for (let i = 0; i < constraints.length; i++) {
        for (let j = i + 1; j < constraints.length; j++) {
          const a = constraints[i], b = constraints[j];
          if (a.hidden.size <= b.hidden.size && isSubset(a.hidden, b.hidden)) {
            const diff = [];
            for (const x of b.hidden) if (!a.hidden.has(x)) diff.push(x);
            const dm = b.rem - a.rem;
            if (dm === 0) { for (const x of diff) { safe.add(x); changed = true; } }
            else if (dm === diff.length) { for (const x of diff) { mine.add(x); changed = true; } }
          }
          if (b.hidden.size <= a.hidden.size && isSubset(b.hidden, a.hidden)) {
            const diff = [];
            for (const x of a.hidden) if (!b.hidden.has(x)) diff.push(x);
            const dm = a.rem - b.rem;
            if (dm === 0) { for (const x of diff) { safe.add(x); changed = true; } }
            else if (dm === diff.length) { for (const x of diff) { mine.add(x); changed = true; } }
          }
        }
      }
      if (changed) solveSimple(cells, safe, mine);
    }
  }

  function solveTank(cells, safe, mine) {
    const borderSet = new Set();
    const relevantNumbers = [];
    for (const row of cells) {
      for (const cell of row) {
        if (!cell.p || !cell.v || cell.n <= 0) continue;
        const ns = nbrs(cell.r, cell.c, cells);
        const hidden = [];
        let fc = 0;
        for (const n of ns) {
          const nk = ky(n.r, n.c);
          if (!n.v && (n.f || mine.has(nk))) fc++;
          else if (!n.v && !n.f && !safe.has(nk) && !mine.has(nk)) {
            hidden.push(nk);
            borderSet.add(nk);
          }
        }
        const rem = cell.n - fc;
        if (hidden.length > 0) relevantNumbers.push({ r: cell.r, c: cell.c, n: cell.n, hidden, fc, rem });
      }
    }
    const borderCells = [...borderSet];
    if (borderCells.length === 0 || borderCells.length > 25) return null;

    const mineCount = new Map();
    let totalSolutions = 0;

    function backtrack(idx, assignment) {
      for (const num of relevantNumbers) {
        let flagged = num.fc;
        let hiddenLeft = 0;
        for (const hk of num.hidden) {
          if (assignment.has(hk)) { if (assignment.get(hk)) flagged++; }
          else hiddenLeft++;
        }
        const rem = num.n - flagged;
        if (rem < 0 || rem > hiddenLeft) return;
      }
      if (idx === borderCells.length) {
        for (const num of relevantNumbers) {
          let flagged = num.fc;
          for (const hk of num.hidden) { if (assignment.get(hk)) flagged++; }
          if (flagged !== num.n) return;
        }
        totalSolutions++;
        for (const [k, v] of assignment) {
          mineCount.set(k, (mineCount.get(k) || 0) + (v ? 1 : 0));
        }
        return;
      }
      const ck = borderCells[idx];
      assignment.set(ck, true);
      backtrack(idx + 1, assignment);
      assignment.set(ck, false);
      backtrack(idx + 1, assignment);
      assignment.delete(ck);
    }

    backtrack(0, new Map());
    if (totalSolutions === 0) return null;

    for (const ck of borderCells) {
      const mc = mineCount.get(ck) || 0;
      if (mc === 0) safe.add(ck);
      else if (mc === totalSolutions) mine.add(ck);
    }

    const probs = new Map();
    for (const ck of borderCells) {
      probs.set(ck, (mineCount.get(ck) || 0) / totalSolutions);
    }
    return probs;
  }

  function findGuess(cells, knownMine, knownSafe, tankProbs) {
    let bestCell = null;
    let bestProb = 1.0;

    if (tankProbs) {
      for (const [ck, prob] of tankProbs) {
        if (!knownMine.has(ck) && !knownSafe.has(ck) && prob < bestProb) {
          bestProb = prob;
          bestCell = { r: fromKey(ck)[0], c: fromKey(ck)[1] };
        }
      }
    }
    if (bestCell) return { cell: bestCell, prob: bestProb };

    for (const row of cells) {
      for (const cell of row) {
        if (!cell.p || cell.v || cell.f || knownMine.has(ky(cell.r, cell.c)) || knownSafe.has(ky(cell.r, cell.c))) continue;
        const ns = nbrs(cell.r, cell.c, cells);
        let maxPressure = 0;
        let isBorder = false;
        for (const n of ns) {
          if (n.v && n.n > 0) {
            isBorder = true;
            const nNbrs = nbrs(n.r, n.c, cells);
            let fc = 0, hc = 0;
            for (const nn of nNbrs) {
              const nk = ky(nn.r, nn.c);
              if (!nn.v && (nn.f || knownMine.has(nk))) fc++;
              else if (!nn.v && !nn.f && !knownMine.has(nk)) hc++;
            }
            const rem = n.n - fc;
            if (hc > 0) maxPressure = Math.max(maxPressure, rem / hc);
          }
        }
        if (isBorder && maxPressure < bestProb) {
          bestProb = maxPressure;
          bestCell = cell;
        }
      }
    }
    if (!bestCell) {
      for (const row of cells) {
        for (const cell of row) {
          if (cell.p && !cell.v && !cell.f && !knownMine.has(ky(cell.r, cell.c))) {
            return { cell, prob: 0.18 };
          }
        }
      }
    }
    return bestCell ? { cell: bestCell, prob: bestProb } : null;
  }

  // Execute ONE flag visibly (with game render + delay)
  async function doFlag(r, c) {
    await page.evaluate(({ r, c }) => {
      const cell = state.board[r]?.[c];
      if (cell && !cell.revealed && cell.mark === "hidden") {
        cycleMark(r, c);
      }
    }, { r, c });
    await page.waitForTimeout(MOVE_DELAY);
  }

  // Execute ONE reveal visibly
  async function doReveal(r, c) {
    await page.evaluate(({ r, c }) => {
      revealCell(r, c);
    }, { r, c });
    await page.waitForTimeout(MOVE_DELAY);
  }

  // ========== MAIN LOOP ==========
  const MAX_GAMES = 20;
  let gameNum = 0;

  while (gameNum < MAX_GAMES) {
    gameNum++;
    console.log(`\n=== Game #${gameNum} ===`);

    if (gameNum > 1) {
      await page.waitForTimeout(RESTART_DELAY);
      await page.click("#reset-button");
      await page.waitForTimeout(800);
    }

    // First click
    await page.click('#board .cell[data-row="20"][data-col="35"]');
    await page.waitForTimeout(500);

    let iterations = 0;
    let guessCount = 0;
    let won = false;
    let lost = false;

    while (iterations < 500 && !won && !lost) {
      iterations++;
      const st = await readState();

      if (st.over) {
        won = st.won;
        lost = !st.won;
        break;
      }

      const safe = new Set();
      const mine = new Set();

      solveSimple(st.cells, safe, mine);
      if (safe.size === 0 && mine.size === 0) solveSubsets(st.cells, safe, mine);

      let tankProbs = null;
      if (safe.size === 0 && mine.size === 0) tankProbs = solveTank(st.cells, safe, mine);

      if (safe.size > 0 || mine.size > 0) {
        console.log(`  Iter ${iterations}: flag ${mine.size}, reveal ${safe.size}`);

        // Flag mines one by one (visible)
        for (const mk of mine) {
          const [mr, mc] = fromKey(mk);
          await doFlag(mr, mc);
        }

        // Reveal safe cells one by one (visible)
        for (const sk of safe) {
          const [sr, sc] = fromKey(sk);
          await doReveal(sr, sc);
        }
      } else {
        // Guess
        const guess = findGuess(st.cells, mine, safe, tankProbs);
        if (!guess) { console.log("  No moves!"); break; }
        guessCount++;
        console.log(`  Iter ${iterations}: GUESS (${guess.cell.r},${guess.cell.c}) risk=${(guess.prob * 100).toFixed(0)}%`);
        await page.waitForTimeout(GUESS_DELAY);
        await page.click(`#board .cell[data-row="${guess.cell.r}"][data-col="${guess.cell.c}"]`);
        await page.waitForTimeout(300);
      }
    }

    const finalState = await readState();
    if (finalState.won) {
      console.log(`\n>>> WON Game #${gameNum}! ${iterations} iters, ${guessCount} guesses <<<`);
      await page.waitForTimeout(WIN_DELAY);
      break;
    } else {
      console.log(`  BOOM! Lost Game #${gameNum} (${guessCount} guesses)`);
      await page.waitForTimeout(DEATH_DELAY);
    }
  }

  // Take final screenshot too
  await page.screenshot({ path: "minesweeper_win.png", fullPage: true });

  // Close context to finalize video
  const videoPath = await page.video().path();
  console.log(`Video saved to: ${videoPath}`);
  await context.close();
  await browser.close();

  // Convert webm to mp4 with ffmpeg
  const { execSync } = require("child_process");
  const mp4Path = path.resolve(__dirname, "minesweeper_solver.mp4");
  try {
    execSync(`ffmpeg -y -i "${videoPath}" -c:v libx264 -preset fast -crf 23 -pix_fmt yuv420p "${mp4Path}"`, { stdio: "pipe" });
    console.log(`MP4 saved to: ${mp4Path}`);
  } catch (e) {
    console.log(`Video is at: ${videoPath} (webm format)`);
  }
})();
