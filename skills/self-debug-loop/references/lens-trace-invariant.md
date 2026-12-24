# TRACE Invariant Lens

Use when every single-point assertion passes but the system behavior is wrong,
and the symptom is cumulative, ordering, resource, concurrency, or temporal.

## Procedure

1. Write trajectory-level assertions. Minimal templates:
   - `G(cond -> X consequent)` : always, if cond holds then next step consequent
   - `(a -> F b)` : after a, b must eventually occur
   - bounded accumulation : running sum / count never exceeds limit
   - no-overlap : intervals in a sequence are disjoint
2. Evaluate them by replaying the execution sequence, not at a single point.
3. For cumulative symptoms (budget, leak, overlap), use this lens before
   searching for an off-by-one inside a function.
4. Convert each TRACE invariant into an executable check and add it to the
   regression set.

## Recording

| TRACE invariant | Temporal pattern | Violating sequence (minimal) | Check added |
|---|---|---|---|

## Notes

- A single-point assertion cannot catch these; do not conclude "no bug" from
  all single-point checks passing.
- The violating sequence should be minimized like any other counterexample.
