# Causal Propagation Lens

Premise: the step where the failure is exposed is usually not the step that
caused it. A linear hypothesis chain drifts toward wrong candidates when the
propagation path is long.

## Procedure

1. Draw the propagation graph before attaching hypotheses. Nodes are
   components, calls, or decision steps. Edges are "may influence".
2. Attach each hypothesis to a node, not a code line. A candidate that cannot
   explain the propagation path is not the root cause even if it is itself
   defective.
3. Design differential inputs that cut the propagation chain:
   - upstream normal, downstream abnormal
   - upstream abnormal, downstream normal
   This localizes where the corruption enters.
4. Distinguish "insufficient context" failures from "wrong decision" failures;
   they map to different interventions.

## Output

- The propagation graph (text form is fine).
- Which edge(s) the counterexample localizes to.
- The candidate root node and the path from it to the symptom.
