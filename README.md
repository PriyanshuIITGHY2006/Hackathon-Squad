# MWIS Workbench

A C++ solver for the **Maximum Weight Independent Set** problem, with a web
interface that replays the solve one step at a time, at whatever speed you like.

**Try it in your browser: <https://priyanshudebnath.me/Hackathon-Squad/>**

![The workbench replaying a solve of a 40-vertex random graph](docs/images/workbench.png)

Given a graph with weighted vertices, the solver finds a set of vertices, no two
of them adjacent, with the largest possible total weight. The problem is
NP-hard. This engine first shrinks the graph with reduction rules that are
proven safe. It then solves each remaining piece with the strongest method that
fits: exact tree DP, branch and bound, or iterated local search.

The replay is not a canned animation. The page runs the real engine, records
the trace it emits, and turns each event into a step you can read.

## Two ways to run it

**In the browser (nothing to install).** Open the link above. The same C++
engine and exact solver are compiled to WebAssembly and run inside your browser
tab, in a background worker.

**Locally, with the native engine.**

```bash
./start.sh
```

Then open <http://127.0.0.1:8000> and press **Solve**. You need a C++17
compiler, `make` and Python 3. The native build is faster on large graphs, and
pressing Stop there still returns a complete, verified answer.

## What you can do in the workbench

- **Generate or paste a graph.** Built-in generators cover 13 families,
  including random, tree, grid, bipartite and clique-heavy graphs.
- **See the plan first.** The six stages (shrink, LP split, hard core, solve the
  core, rebuild, verify) are listed before anything moves, with a step count for
  each. Stages the solve did not need are struck through.
- **Replay it slowly.** Play, pause, step forward or back, drag the timeline, or
  pick a speed from 0.5x to 16x. Every step names the vertices it touches,
  highlights them on the graph, and explains in plain words why the move is
  safe or why it helps. Keyboard: Space, the arrow keys, Home and End.
- **Follow the search.** On hard graphs the local search shows its swaps,
  shakes and restarts, and the running weight always matches the engine's own.
- **Switch individual reduction rules on and off** to see what each one
  contributes.
- **Certify optimum.** An independent exact solver proves the answer optimal for
  graphs of up to 64 vertices.
- **Stop at any time.** With the local server, stopping still returns a
  complete, verified answer. In the browser build, set a time limit to get a
  verified answer early, because Stop ends the run immediately.

## How the solver works

1. **Local reductions (R0 to R6).** These cover isolated vertices, degree-1
   folds, neighbourhood removal, simplicial vertices, domination, degree-2
   V-folds and twins. Each rule fires only where it provably keeps an optimal
   solution.
2. **LP / Nemhauser-Trotter (R7).** The LP relaxation is half-integral, so it is
   solved as a min-cut with Dinic max-flow. Vertices with LP value 1 or 0 are
   decided. The vertices left at ½ form the hard kernel.
3. **Component solve.** Forests use exact O(n) tree DP. Small components use
   branch and bound and are **proven optimal**. Larger ones use iterated local
   search (greedy construction, PROBE, (1,2)- and (2,3)-swaps, adaptive
   perturbation).
4. **Unfold and verify.** Folds are replayed in reverse to rebuild the answer.
   Every original edge is then checked, and the weight is recomputed from the
   original weights. If the check fails, the engine exits with an error instead
   of printing a warning.

The full reference (rules with conditions, CLI flags, HTTP API) is in
[`docs/WORKBENCH.md`](docs/WORKBENCH.md).

## Correctness

[`tests/fuzz.py`](tests/fuzz.py) runs the engine on random instances from 13
graph families. It re-checks every answer in Python against the original graph
and compares it with an independent exact solver that shares no code with the
engine.

| Run | Trials | Invalid answers | Suboptimal answers |
|---|---|---|---|
| `--trials 3000` (6 to 26 vertices) | 3000 | **0** | **0** |

Every reduction rule has its correctness proof written next to its code. See
[`tests/RESULTS.md`](tests/RESULTS.md) for details.

To reproduce:

```bash
make -C engine
python3 tests/fuzz.py --trials 3000
```

## Command-line use

```bash
bin/mwis_engine --input graph.txt
```

Input format:

```
N M
w_1 w_2 ... w_N
u v        (M lines, 1-indexed, undirected)
```

The output is the total weight on the first line and the chosen vertices on the
second. Run with `--trace` for the JSONL event stream, `--time-limit SEC` to set
a time budget, or `--disable R4,R5` to switch rules off. See
[`docs/WORKBENCH.md`](docs/WORKBENCH.md#engine-cli) for every option.

## Repository layout

| Path | Contents |
|---|---|
| `engine/mwis_engine.cpp` | the solver: reductions, LP, branch and bound, tree DP, ILS, verification, tracing |
| `engine/mwis_exact.cpp` | independent exact solver used to certify answers |
| `server/server.py` | standard-library HTTP server that builds and runs the engine and streams its trace |
| `web/` | the workbench UI, in plain JavaScript with no dependencies, plus the WebAssembly runtime (`backend.js`, `wasi.js`, `engine-worker.js`) |
| `scripts/build-site.sh` | builds the browser-only site into `_site/` |
| `.github/workflows/pages.yml` | runs the correctness tests, then builds and deploys the site to GitHub Pages on every push to `main` |
| `tools/graphs.py` | instance generators |
| `tests/` | correctness harness and results |
| `docs/` | full workbench reference and research notes |

## References

1. Nemhauser and Trotter (1975), "Vertex packings: structural properties and algorithms". LP relaxation and the half-integrality used by R7.
2. Akiba and Iwata (2016), "Branch-and-reduce exponential/FPT algorithms in practice: A case study of vertex cover". Domination and folding rules.
3. Andrade, Resende and Werneck (2012), "Fast local search for the maximum independent set problem". (1,2)-swaps and the local search framework.
4. Lamm et al. (2016), "Finding near-optimal independent sets at scale" (ReduMIS). Kernelization combined with iterated local search.
5. Dinic (1970), "Algorithm for solution of a problem of maximum flow in a network". The max-flow used for the LP step.

A wider survey of the field is in [`docs/RESEARCH.md`](docs/RESEARCH.md).
