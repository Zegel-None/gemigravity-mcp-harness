# Control-Loop Lens

Premise: the system is a partially observable dynamic system. A bug is an
unstable or under-damped trajectory; debugging is state estimation; tests are
the feedback sensors.

## Rules

1. **Observability before fix.** If current signals cannot distinguish two
   candidate causes, add a sensor (instrumentation, log, distinguishing input).
   Two untested hypotheses are a signal to instrument, not to theorize further.
2. **Recoverable vs irreversible violation.** Some violations can be pulled
   back by blocking the next step, refreshing state, or replanning. Others
   have crossed an irreversible point (email sent, order submitted) and can
   only be halted or escalated. Choose the fix strategy by this split.
3. **Do not crank gain on a delayed loop.** Retry storms, cache stampedes, and
   queue buildup are feedback-structure problems, not a faulty line. The fix
   is damping or restructuring the loop, not another retry.
4. **Fixing a bug vs reducing uncertainty.** A change that makes the current
   symptom disappear without shrinking the space of possibilities is not
   debugging progress. State what uncertainty the change removes.

## Output

- What signal was missing, and what sensor was added.
- Whether the violation is recoverable or irreversible.
- If feedback-related: the loop structure and where damping is needed.
