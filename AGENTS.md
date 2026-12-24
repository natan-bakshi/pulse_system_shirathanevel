# Shirat HaNevel Pulse: agent instructions

Live system of the business. Repository natan-bakshi/pulse_system_shirathanevel, Base44 app 687d1de6659eff83e9c034f7. Never write here when working on the multi-company Pulse (natan-bakshi/pulse, 6a33dd29fd912621a5d8443a); both apps are named Pulse, so verify the ID and remote before writing. This repository is public: never commit secrets or personal data.

## Plans (under docs/)
- Stability, assignments, UI, reminders, payments: pulse-stability-recovery-plan-2026-10-14.md
- WhatsApp queue, providers, delivery: whatsapp-performance-and-reliability-plan-2026-10-15.md
- Base44 credits: base44-integration-credit-budget.md
Follow the procedure section of the plan you work under, and update status only there.

## Project documents are the source of truth

Every change, by any agent, is recorded in the EXISTING plan or queue document it belongs to: what was done, what comes next, and what is stuck and why. Update it in the same session. `docs/agent-log.md` is only a short index pointing there.

## Shared work by agents (Claude, Codex, others)

Any one agent can do all the work alone; no task waits for another agent or for its review. When another agent is available, agents build on, review and improve each other's work.

- Start: update from the remote, confirm a clean tree, read the latest entries in `docs/agent-log.md` and the relevant plan.
- One agent writes to a branch at a time. If someone else's unfinished or uncommitted work is present, do not overwrite it; report it.
- Review first, without blocking: if the latest log entry says `review: pending` and another agent wrote it, review that change (code, security, tests, UX) before new work. Record findings with evidence, then mark it `reviewed`.
- Fix clear defects in that unit with a test. A design disagreement goes to the owner with both views; do not silently revert the other agent.
- End of each unit: append to `docs/agent-log.md`: date, agent, task ID, commit, files, checks run and results, open items, next step, `review: pending`.
- Decisions live in the repository documents, not in chat.

## Owner working rules

- Answer the owner in Hebrew, briefly. Be token- and credit-frugal without lowering quality or security.
- Before handling a topic, read all relevant material you have not read yet, and say what was and was not read.
- Continue the existing plan and method. No parallel roadmap, no restart.
- Do not change what works or was not requested. Record new findings and ideas in the plan; build only what is approved or immediately necessary (with a written reason).
- Reuse existing components and business rules. Preserve IDs and history; no delete-and-recreate; migrations are non-destructive with rollback.
- No global scans, duplicate polling or needless calls. Prefer direct code edits to the Base44 builder chat.
- Security is a release gate: authorization on the server for every read and write; fail closed; never continue a privileged action when the user identity cannot be loaded; private files stay private; secrets only on the server.
- Owner approval is required for real messages, money, permissions, live data changes, deletion and publishing. Never blindly retry an unknown delivery.
- UI: Hebrew RTL, mobile and accessibility, calm and fast, one primary action, fixed status colors, no emojis, loading/empty/error states, plain action wording.
- Report separately: code written, fixture-tested, verified live, published.

Small local fixes the owner asks for are allowed outside the large plan; list them in docs/pulse-shirat-hanevel-bugfix-queue.md with status and evidence.
