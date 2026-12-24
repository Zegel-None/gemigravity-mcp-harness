# Handoff Template

Use this structure when writing `HANDOFF.md` or `.agents/handoffs/YYYY-MM-DD-<slug>.md`. Focus on concrete file paths, verifiable commands, decisions with rationale, and real gotchas — never include secrets or tokens.

```markdown
# Handoff: <Project / Task Title>

## Session Metadata
- Created: YYYY-MM-DD HH:MM
- Branch: <branch>
- Commit: <short-sha>
- Scope: <one-line scope>

## Current State Summary
<1 concise paragraph: what exists now, what is verified live, and where work paused.>

## Codebase Understanding

### Architecture Overview
<High-level component map and data flow.>

### Critical Files
| File | Purpose | Key Anchors / Notes |
|---|---|---|
| path/to/file | Role | Important functions / invariants |

### Key Patterns Discovered
- <Convention or invariant the next agent must preserve>

## Work Completed

### Tasks Finished
- [x] <Verified completed milestone>

### Decisions Made
| Decision | Options Considered | Rationale |
|---|---|---|
| <Choice> | <Alternatives> | <Why> |

## Pending Work

### Immediate Next Steps
1. <Exact first action for the next conversation>
2. <Second priority>

### Blockers / Open Questions
- [ ] <Blocker or decision needed>

### Deferred Items
- <Intentionally postponed item + reason>

## Context for Resuming Agent

### Important Context
<Must-know operational details, verified vs. unverified boundaries.>

### Assumptions Made
- <Explicit assumption>

### Potential Gotchas
- <Non-obvious trap, selector fragility, timeout limit, or platform quirk>

## Environment State
- Services / Ports: <names + ports, never secret values>
- Key Env Vars (names only): <VAR_A, VAR_B>
- Quick Verification Commands:
  ```powershell
  # exact runnable verification commands
  ```
```
