# Stage Playbook

Operational detail for each stage of the loop. Stages are ordered; do not skip
ahead.

## Stage 0 · Reproduce & observe

- Produce a single command or minimal script that reliably reproduces the
  symptom. Record it verbatim.
- Write the expected-vs-actual pair explicitly. If you cannot state what you
  expected, you have not understood the spec — go to Stage 1 first, then
  return.
- Capture: exact error text, exit code, relevant log lines with file:line,
  and the input that triggers it.
- If reproduction is flaky, record the flake rate and the conditions; a flaky
  repro is itself a finding about a nondeterminism source.
- Gate: do not read the implementation in detail before you have a repro.
  Reading first anchors you on the existing structure.

## Stage 1 · Spec reconstruction

- Infer intended behavior from: function signature, type annotations, callers,
  docs, tests, error messages. Do NOT infer from the implementation body yet.
- Output 3–5 input→output examples you believe are correct.
- Tag every statement [DECLARED] (documented or enforced by a caller) or
  [INFERRED] (your guess). [INFERRED] items are your primary attack surface.
- List the input domain, including illegal inputs, and the side-effect surface.

## Stage 2 · Independent reimplementation (oracle)

- Rewrite the behavior using a different structure, control flow, or data
  structure than the original. Do not copy the original's logic skeleton.
- Handle boundary inputs explicitly.
- While writing, log every assumption as `[H#]` in the hypothesis ledger:
  "I assumed the list is non-empty because …". These assumptions are the
  candidates for implicit invariants.
- The oracle is a probe, not ground truth. When oracle and original disagree,
  decide who is correct by returning to the Stage 1 spec, not by assuming the
  oracle wins.

## Stage 3 · Differential testing

- Build an input set that must cover: empty, singleton, extremes (min/max,
  zero, negative), duplicates, unsorted, very long, wrong types, null/None,
  and (if relevant) concurrent/reentrant use.
- Run original and oracle on every input. Report every divergence as:
  `input | original output | oracle output | who is right | reason`.
- Do not report "looks consistent" without the input set listed.
- For divergence triage, include inputs designed to cut a propagation chain:
  pairs where upstream is normal but downstream is abnormal, and vice versa.

## Stage 4 · Implicit invariant extraction

- Source invariants from three places: divergences, the `[H#]` assumption
  log, and unchecked dependency sites in the code (a line that relies on a
  condition it never checks).
- Write each as an executable assertion. Classify as INV / PRE / LOC / TRACE
  (see `invariant-taxonomy.md`).
- Cite the physical location: file:line where the code depends on this
  invariant without checking it.
- TRACE invariants cannot be checked at a single point; they require replaying
  the execution sequence and evaluating over the whole trajectory.

## Stage 5 · Minimal counterexample

- Apply delta-debugging: repeatedly remove elements / shrink values / shorten
  sequences while the violation persists.
- Stop when removing any single element stops the trigger.
- Record the minimal input, the violation, and a one-line explanation of why
  it violates the invariant.

## Stage 6 · Falsification-style fix

- State exactly one hypothesis, in falsifiable form:
  "If X is changed to Y, then input Z's output changes from A to B."
- Verify it (run it, hand-trace it, or symbolic-execute it). If you cannot run
  it, say which simulation you used and mark the result as simulated.
- If verification fails, record the rejected hypothesis in the ledger and
  return to Stage 5. Rejected hypotheses stay in the ledger; they are
  eliminated explanations.
- One change at a time. Revert before the next probe.

## Stage 7 · Solidify

- Convert each invariant into a test or assertion and add it to the suite.
- Add the minimal counterexample to the regression set.
- Remove all temporary instrumentation and logging added during debugging.
- Re-run the full reproduction command and confirm the original symptom is
  gone for the recorded reason (not by accident).
