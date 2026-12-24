---
name: session-handoff
description: >-
  跨会话真相锚定、上下文压缩恢复与无损轮转交接（HANDOFF）技能。在以下决策节点必须触发：(1) 新会话启动、接手存量代码仓或从上下文压缩（compaction）恢复时，交叉核对 HANDOFF.md、LIVE_STATE.json、git status/log 与在途 Worker 真实状态，拒绝盲信过期摘要；(2) 会话接近 SSOT 轮转水位（180K/240K/340K/400K tokens 或里程碑边界执行 new_session 前），提炼已验证事实、死胡同墓碑（tombstones）、未决阻塞项与下一步精确指令写入交接档案。Use whenever starting/resuming a session from handoff or compaction to verify live repo ground truth, or preparing structured HANDOFF.md state before new_session rotation.
---

# Session Handoff

Creates and validates structured handoff documents so a brand-new conversation or agent can pick up development with zero ambiguity, verified repo state, and zero secret leaks across Gemini Web, AI Studio Build, and local MCP coding agents.

## Mode Selection

- **Creating / updating a handoff** (user says "写个 handoff", "留一个 handoff", "save state", "create handoff", milestone complete, or preparing `new_session` context rotation at 180K/240K/340K/400K watermarks): follow **CREATE Workflow**.
- **Resuming from a handoff or context compaction** (user says "按 HANDOFF.md 继续", "resume from handoff", "接手这个项目", or `# Resuming from a compaction` fires on a repo session): follow **RESUME Workflow**.

## CREATE Workflow

1. **Choose target path**:
   - Repository-level persistent handoff (default for open-source / team repos): `<repo-root>/HANDOFF.md` (or `<repo-root>/supervisor/HANDOFF.md` when configured in `supervisor-mode.json`).
   - Multi-session chained handoffs: `<repo-root>/.agents/handoffs/YYYY-MM-DD-HHMMSS-<slug>.md` (link predecessor via `Continues from`).
2. **Gather ground-truth state first** (never write from memory):
   - Run `git status`, `git branch --show-current`, `git log --oneline -5`.
   - Record exact verified test/lint results vs. unverified items and tombstoned dead ends.
3. **Fill all core sections** (see [references/handoff-template.md](references/handoff-template.md)):
   - **Session Metadata** (timestamp, branch, HEAD commit)
   - **Current State Summary**
   - **Architecture Overview & Critical Files** (exact file paths + line numbers/anchors)
   - **Work Completed & Decisions Made** (include WHY, empirical anchors, and tombstoned rejected guesses)
   - **Pending Work** (Immediate Next Steps, Blockers/Open Questions, Deferred Items)
   - **Context for Resuming Agent** (Important Context, Assumptions, Potential Gotchas)
   - **Environment State & Quick Verification Commands**
4. **Validate before finalizing**:
   ```powershell
   py -3.14 "<repo-or-skill-dir>/scripts/validate_handoff.py" <path-to-handoff.md>
   ```
   - Must have **0 `[TODO]` placeholders**, **0 detected secrets**, and **quality score >= 70** (target >= 85).

## RESUME Workflow

Follow [references/resume-checklist.md](references/resume-checklist.md):

1. Read `HANDOFF.md` (and `.runtime/blackboard/LIVE_STATE.json` if present) before touching any code.
2. Check staleness against live Git and Worker state (`git status`, `git branch --show-current`, `git log --oneline -5`, plus `web_list_workers` when supervising AI Studio Build).
3. Verify referenced critical files still exist and check whether listed blockers or in-flight commits already landed.
4. Run the handoff's Quick Verification Commands to confirm baseline health.
5. Start from **Immediate Next Steps #1**, and update the handoff before rotating or ending a long session.
