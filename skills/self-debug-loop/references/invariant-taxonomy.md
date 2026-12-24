# Invariant Taxonomy

Four classes. Every invariant must be classified before it is recorded.

## INV — global invariant
Must hold at all times, for all inputs, regardless of caller. Example: `len(a)
== len(b)` after a zip-like operation. A violated INV is always a bug in the
code under test.

## PRE — precondition
Holds only under a stated precondition supplied by the caller. Example: "the
key is unique" or "the list is sorted". A violated PRE means either the caller
broke the contract or the precondition was never documented and the code
silently assumed it. Record which.

## LOC — local invariant
Holds only inside a specific branch or scope. Example: "at this point in the
loop, `i < len(x)`". A violated LOC is a bug in that branch's reasoning.
Record the branch condition alongside it.

## TRACE — trajectory invariant
Holds only over the whole execution sequence, never at any single point.
Examples: cumulative budget never exceeded; no time overlap across a sequence
of scheduled events; "whenever x=0 at time t, x>=y at time t+1"; "a is always
eventually followed by b". Use for cumulative, ordering, resource-leak,
concurrency, and temporal symptoms. TRACE requires replaying the sequence and
evaluating over the full trajectory, not a single-point assertion.

Common temporal patterns to encode:
- `(a -> F b)` : after a, b must eventually occur
- `G(cond -> X consequent)` : always, if cond then next-step consequent
- bounded accumulation : running sum / count never exceeds limit
- no-overlap : intervals in a sequence are disjoint

## Recording format

| Invariant | Class | Physical location (file:line) | Checked in code? | Counterexample |
|---|---|---|---|---|

"Checked in code?" = does the code explicitly assert or branch on this
invariant, or does it silently rely on it? A silent reliance is the prime
suspect.
