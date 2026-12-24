# Failure Modes

Read before finalizing any debug report. These are the recurring ways
self-debugging fails.

## Top failure modes

1. **Fix before reproduction.** Proposing a fix without a reliable failing
   case. The bug is then not understood, only guessed at.
2. **"I changed several things and it disappeared."** Attribution is lost;
   the symptom may be masked, not fixed.
3. **Claiming done because the code typechecks or "looks right".** Type
   checking is not behavior verification. There must be an external anchor.
4. **Trusting self-generated tests as ground truth.** Self-generated test
   suites carry a false-positive rate; self-verification lags generation.
   Calibrate the verifier — check that a passing test actually exercises the
   behavior, not a vacuous path.
5. **Continuing to patch after three failed fixes.** Each fix revealing a new
   problem is a structural signal. Escalate via the triage gate instead of
   attempting a fourth local patch.
6. **Anchoring on the existing implementation.** Reading the body before
   writing the spec and oracle makes you inherit its assumptions.
7. **Confirming your own hypothesis.** Generating inputs that support the
   hypothesis instead of inputs that would falsify it. Use adversarial role
   switching (see `lens-cognitive-bias.md`).

## Escalation signals (low-dimensional loop is failing)

- Symptom moves when you patch, instead of disappearing.
- All single-point assertions pass, yet the system behavior is wrong.
- Two candidate causes cannot be distinguished by current observations.
- Consecutive hypotheses are "close but never hit".
- A fix causes a new instability on a delayed loop (retry storm, cache
  stampede, queue buildup).

When any of these fires, run `triage-gate.md` before the next hypothesis.
