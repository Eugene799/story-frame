# StoryFrame

Multi-workflow AI video studio.

- [Application README](storyframe/README.md)
- [Release status and gates](ROADMAP.md)
- [Phase 0 environment plan](storyframe/docs/plans/phase-0-integration-plan.md)
- [Phase-completion audit](storyframe/docs/audits/phase-completion-audit.md)
- [Master build contract](Master%20build%20contract)

## Current implementation status

Every phase has a local implementation and offline tests, and the release
verdict is **not ready**: the live and hosted acceptance checks have not been
run on the current build.

- Implemented with offline checks: Phases 1–16, including the immutable footage
  ingest, transcript revisions, clip proposals and captioned clip exports
  (12A–12E), validated edit plans (13), and the provider/R2/credit spend ledger
  (14). Phase 18's long-form slice is local: chapter plan, approval,
  per-chapter generation, continuity notes, a deterministic assembly manifest,
  and backup/import, with a real multi-chapter render still pending.
- Local slices with demo or fake providers: Phases 15, 19, 20, 21 and D1–D5.
  Resend invitation email and outbound signed webhooks are opt-in real
  adapters; the rest stay explicitly demo-labeled.
- Gates rather than features: Phase 17 (launch audit), Phase 22 (measured load
  and isolated restore) and D6 (discovery production audit).
- Deferred: Phase 19 live translation and localized narration.

Migrations are applied through 42 on the hosted project. No live Deepgram,
JSON2Video, Ollama, payment, translation, publishing or long-form run is
claimed for the current build unless the audit records it. See
[ROADMAP.md](ROADMAP.md) for the gates in dependency order and the exact items
only the owner can unblock.
