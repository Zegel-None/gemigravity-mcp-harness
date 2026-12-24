# Resume Checklist

Follow this checklist when picking up a repository from `HANDOFF.md` in a fresh conversation:

## 1. Pre-Resume Verification
- [ ] Read the entire `HANDOFF.md` before taking any action.
- [ ] Confirm active workspace path and `git branch --show-current`.
- [ ] Run `git status` and `git log --oneline -5` to see if commits landed after the handoff timestamp.

## 2. Context & Blocker Check
- [ ] Read **Important Context** and **Potential Gotchas** carefully.
- [ ] Check whether any listed blockers are now resolved.
- [ ] Confirm all referenced **Critical Files** still exist.

## 3. Baseline Verification
- [ ] Run the handoff's **Quick Verification Commands** before modifying any file.
- [ ] If the baseline already fails or branch diverged significantly, report the discrepancy to the user before editing.

## 4. Execution & Update
- [ ] Start from **Immediate Next Steps #1**.
- [ ] Keep **Work Completed** and **Pending Work** updated when reaching a major milestone or ending a long session.
