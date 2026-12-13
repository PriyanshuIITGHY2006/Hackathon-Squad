# Correctness results

Produced by `tests/fuzz.py`. Every claimed solution is re-verified in Python
against the original graph, so no solver certifies itself. Ground truth comes
from `bin/mwis_exact`, an independent exact search that shares no code path with
the engine's branch and bound.

## Latest run

| Run | Trials | Graph families | Engine invalid | Engine suboptimal |
|---|---|---|---|---|
| `--trials 3000` (n from 6 to 26) | 3000 | 13 | **0** | **0** |

Every one of the 3000 answers was an independent set, its reported weight
matched the weight recomputed from the original graph, and it equalled the
proven optimum.

The 13 families are random, tree, path, cycle, star, complete, bipartite,
disjoint cliques, matching, grid, geometric, scale-free and hard-dense, so each
reduction rule is exercised on the shapes where it is the only one that fires.

## What the checks mean

- **INVALID**: the set has two adjacent vertices, or the solver misstated its
  weight. This is always a bug.
- **SUBOPTIMAL**: the set is valid but lighter than the proven optimum.

## Reproduce

```bash
make -C engine
python3 tests/fuzz.py --trials 3000
```

Any instance that trips a check is written to `tests/cases/` and can be replayed:

```bash
python3 tests/fuzz.py --case tests/cases/<file>.txt
```
