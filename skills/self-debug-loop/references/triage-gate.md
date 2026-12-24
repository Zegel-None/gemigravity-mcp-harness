# Triage Gate

Run this before generating the next local hypothesis. The gate does not
produce a fix; it produces a **lens selection**.

## Checklist

1. Over the last three fixes, did the symptom (a) disappear, (b) move, or
   (c) partially improve with residue? If (b) or (c), a higher-dimensional
   lens is likely required.
2. Can the current observations distinguish the top two candidate root causes?
   If not, the next step is **add a sensor** (instrumentation, log, or a
   distinguishing input), not another hypothesis.
3. Does the most recent counterexample point to "single points correct but the
   sequence wrong" or "local steps legal but the whole trajectory illegal"?
   If yes, use the TRACE invariant lens.
4. Are you repeatedly testing what you believe rather than what would
   disprove it? If yes, use the bias-audit lens.

## Lens selection

| Signal | Lens | File |
|---|---|---|
| Single-point assertions pass; symptom is cumulative / ordering / concurrency | TRACE invariant | `lens-trace-invariant.md` |
| Symptom and root-cause locations keep separating; bug "moves" | Causal propagation | `lens-causal-propagation.md` |
| Candidates indistinguishable by current observations; delayed-loop instability | Control loop | `lens-control-loop.md` |
| Hypotheses "close but never hit"; confirmation bias suspected | Cognitive-bias audit | `lens-cognitive-bias.md` |

Record in the report: which signal fired, which lens was chosen, and what the
lens found that the local loop was blind to.
