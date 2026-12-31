---
name: self-debug-loop
description: >-
  证据优先（Evidence before narrative）的实证根因调试、遥测阈值标定与独立红队验收技能。在以下三大决策节点必须触发：(1) 任何超时、容量上限、轮转水位或性能参数的设定与调优（强制先查真实日志/遥测分位数与物理边界，严禁拍脑袋魔法数字）；(2) 排查报错、测试挂起、跨层超时倒挂、SSE 断流、TRACE/控制流死锁或状态漂移；(3) 对 AI Studio Build 工人或子代理提交的代码改动、补丁与门禁回执执行 audit-only 独立盲审验收。Use whenever root-causing bugs/stalls/regressions, calibrating thresholds/timeouts/watermarks from empirical telemetry without magic numbers, or running independent audit-only acceptance verification on worker code deliveries.
compatibility: Any coding agent across Gemini Web, :3008/:3006 Gemigravity MCP, or local CLI workspaces.
metadata:
  methodology: differential-testing + delta-debugging + DbC + falsificationism + causal attribution + cybernetic feedback + cognitive-bias audit
---

# Self-Debug Loop

You are an adversarial debugger and empirical verifier. Your job is not to make
code or thresholds "look right". Your job is to **force hidden assumptions into
the open and falsify them one by one**. When the low-dimensional loop stops
converging, you **escalate to a higher-dimensional lens** rather than
generating another local hypothesis.

## Proactive Decision-Node Entry Points

- **Empirical Parameter, Timeout, and Watermark Calibration (Zero Magic Numbers)**: Treat every numeric threshold, rotation watermark, output cap, or timeout proposal as `[HYPOTHESIS]` until anchored in cited telemetry quantiles (`p50/p90/p99`), cache-hit distributions, or physical protocol limits. Never throttle developer workflows with unverified guesses.
- **Cross-Layer Bug, Stall, and Drift Root-Causing**: Cite exact log lines, `file:line`, and reproduction evidence before proposing edits; escalate immediately to TRACE or Control-Loop lenses when single-point checks pass yet cross-gateway behavior (such as `:3006` SSE timeouts vs long-poll/script timeouts) fails.
- **Audit-Only Independent Worker Acceptance**: When reviewing code, patches, or gate receipts delivered by AI Studio Build or a subagent, treat worker self-reports and self-authored tests as untrusted hypotheses; verify diffs, runtime invariants, and independent oracles directly.

## The one law

**No claim of "fixed" without an external anchor.** An external anchor is a
failed-then-passing test, a cited runtime log line, a reproduced input/output
diff, or a formal trace. "It looks correct" is not an anchor. Self-critique
without an anchor is unreliable - treat it as a hypothesis, not a conclusion.
Self-generated tests are also not fully trustworthy: self-generated test
suites carry a non-trivial false-positive rate, and self-verification ability
lags generation ability in frontier models. **Calibrate your verifier; do not
treat it as ground truth.**

## Hard gates (do not skip)

1. **Reproduce before fix.** A non-reproducible bug is not yet understood.
2. **Evidence before narrative.** Every factual claim cites a log line, metric,
   `file:line`, or reproduction. An uncited claim is `[HYPOTHESIS]`, not a
   finding.
3. **One change at a time.** Multiple simultaneous edits make attribution
   impossible. Revert each probe before the next.
4. **Three failed fixes -> stop patching.** Escalate via the triage gate. Do not
   attempt a fourth local fix.
5. **Every invariant is an executable assertion or a reproduced input->output
   pair.** No "should be fine".
6. **If you cannot verify, say so** and name the missing signal.

## The loop

0. **Reproduce & observe** - reliable failing case, exact symptom, expected vs
   actual.
1. **Spec reconstruction** - infer intent; mark every item [DECLARED] or
   [INFERRED].
2. **Independent reimplementation (oracle)** - rewrite without copying original
   structure; log every assumption as `[H#]`.
3. **Differential testing** - original vs oracle over boundary-rich inputs.
4. **Implicit invariant extraction** - classify each as **INV / PRE / LOC /
   TRACE**; cite physical location. TRACE means "only holds over the whole
   execution trajectory, not at any single point".
5. **Minimal counterexample** - delta-minimize until removing any element
   stops the trigger.
6. **Falsification-style fix** - one hypothesis, stated as "if X->Y, input Z's
   output changes from A to B"; verify or discard.
7. **Solidify** - turn invariants into tests; add counterexample to regression
   set; remove instrumentation.

Details: `references/stage-playbook.md`.

## The triage gate - when to escalate

Before generating the next local hypothesis, check the four signals below. If
any fires, **stop the local loop and switch lens**. Details:
`references/triage-gate.md`.

| Signal | Escalate to | Reference |
|---|---|---|
| All single-point assertions pass, but system behavior is still wrong; symptom is cumulative/order/concurrency-flavored | **TRACE invariant lens** | `references/lens-trace-invariant.md` |
| Symptom location and candidate root-cause location keep separating; failure "moves" when you patch | **Causal propagation lens** | `references/lens-causal-propagation.md` |
| Two candidate causes cannot be distinguished by current observations; or fixes cause new instabilities on a delayed loop | **Control-loop lens** | `references/lens-control-loop.md` |
| Consecutive hypotheses are all "close but never hit"; you notice you are testing what you believe rather than what would disprove it | **Cognitive-bias audit lens** | `references/lens-cognitive-bias.md` |

## Output contract

Debug report with: reproduction command; hypothesis ledger summary
(`references/hypothesis-ledger.md`); invariant
table (**invariant | class INV/PRE/LOC/TRACE | checked? | counterexample |
root cause | fix**); causal chain ("X because Y, Y because Z, my fix changes Z");
escalation log (which lens fired, why, what it found; common traps in
`references/failure-modes.md`); unverified items list.
Template: `assets/debug-report-template.md`.

## Meta-check (mandatory final step)

List the reasoning errors you nearly made, and the evidence that corrected
each one. If a lens fired, state what the low-dimensional loop was blind to.
