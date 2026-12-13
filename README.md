# MWIS Workbench

A C++ solver for the **Maximum Weight Independent Set** problem, with a local
web interface that shows each step of the solve as it happens.

![MWIS Workbench solving an 80-vertex random graph](docs/images/workbench.png)

Given a graph with weighted vertices, the solver finds a set of vertices, no two
of them adjacent, with the largest possible total weight. The problem is
NP-hard. This engine first shrinks the graph with reduction rules that are
proven safe. It then solves each remaining piece with the strongest method that
fits: exact tree DP, branch and bound, or iterated local search.

The page is not an animation. It runs the real compiled binary and displays the
trace that process emits.

## Quick start

```bash
./start.sh
```

Then open <http://127.0.0.1:8000> and press **Solve**.

You need a C++17 compiler, `make` and Python 3. There is nothing to install with
pip or npm, and no network access is required.

## What you can do in the workbench

- **Generate or paste a graph.** Built-in generators cover 13 families,
  including random, tree, grid, bipartite and clique-heavy graphs.
- **Watch the pipeline.** See reductions, the LP / Nemhauser-Trotter split, the
  kernel, the component solves, the unfolding and the verification, as they run.
- **Switch individual reduction rules on and off** to see what each one
  contributes.
- **Certify optimum.** An independent exact solver proves the answer optimal for
  graphs of up to 64 vertices.
- **Compare solvers.** Run the corrected engine, the original hackathon
  submission and the proven optimum on the same graph.
- **Stop at any time.** Stopping is safe: the engine still unfolds, verifies and
  returns a complete, valid answer.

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

[`tests/fuzz.py`](tests/fuzz.py) runs the solvers on random instances. It
re-checks every answer in Python against the original graph and compares it with
an independent exact solver that shares no code with the engine.

| Run | Trials | Engine invalid | Engine suboptimal | Original submission suboptimal |
|---|---|---|---|---|
| `--trials 3000 --max-n 26` | 3000 | **0** | **0** | not run |
| `--trials 400 --max-n 24 --with-legacy` | 400 | **0** | **0** | 43 |

While building this, the harness found **two unsound reduction rules** in the
original hackathon submission (`solution.cpp`):

- a degree-2 triangle rule that can include the wrong vertex;
- a domination rule with its containment direction reversed.

Both rules always produce valid independent sets, but they can throw away the
optimum. Each has a counterexample small enough to check by hand, in
[`tests/counterexamples/`](tests/counterexamples/). The engine uses corrected
versions, and the full write-up is in [`tests/RESULTS.md`](tests/RESULTS.md).

To reproduce:

```bash
make -C engine
python3 tests/fuzz.py --trials 3000
python3 tests/fuzz.py --trials 400 --with-legacy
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
| `web/` | the workbench UI, in plain JavaScript with no dependencies |
| `tools/graphs.py` | instance generators |
| `tests/` | fuzz harness, results and counterexamples |
| `solution.cpp` | the original hackathon submission, kept unchanged for comparison |
| `docs/` | full workbench reference, research notes, and the [original submission write-up](docs/ORIGINAL_SUBMISSION.md) |

## References

The rules and methods follow Nemhauser and Trotter (1975), Akiba and Iwata
(2016), Andrade et al. (2012), and Lamm et al. (2016, ReduMIS). Full citations
are in [`docs/ORIGINAL_SUBMISSION.md`](docs/ORIGINAL_SUBMISSION.md#references),
and a survey of the field is in [`docs/RESEARCH.md`](docs/RESEARCH.md).
