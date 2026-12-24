# Hypothesis Ledger

One active hypothesis at a time. Every hypothesis is written in falsifiable
form and stays in the ledger even after rejection.

## Entry format

```
[H#] <falsifiable statement>
  Test: <the distinguishing observation or input>
  Result: CONFIRMED | REJECTED | INCONCLUSIVE
  Evidence: <command output / log line / file:line / reproduced diff>
  Note: <what this eliminates, or what remains unresolved>
```

## Rules

- Only one hypothesis is ACTIVE at a time. Do not test two at once.
- A hypothesis is falsifiable only if you can name the observation that would
  disprove it. "It might be a race condition" is not a hypothesis until you
  name the interleaving and the expected-vs-actual output.
- REJECTED entries are not deleted. They record eliminated explanations and
  prevent re-testing the same idea.
- When a hypothesis is CONFIRMED, the causal chain must be written out:
  "X because Y, Y because Z, my fix changes Z." A confirmed hypothesis without
  a causal chain is not a root cause.
- If three consecutive hypotheses are REJECTED, stop and run the triage gate
  (`triage-gate.md`) before writing hypothesis N+4.

## Anti-patterns

- Testing what you believe instead of what would disprove it.
- Silently dropping a rejected hypothesis and re-proposing it later.
- Bundling multiple changes into one hypothesis so attribution is lost.
