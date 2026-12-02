# StoryFrame

Multi-workflow AI video studio.

- [Application README](storyframe/README.md)
- [Roadmap and merge gates](ROADMAP.md)
- [Master build contract](Master%20build%20contract)

## Current implementation status

Phases 1–11 are implemented. Phase 12A–12C (immutable footage, transcript
revisions, reviewed clip proposals), Phase 12D–12E (cue-bounded private clip
exports with captions and bounded batches), Phase 13 (validated allowlisted edit
plans with lock/cost previews and one-revision undo), and Phase 14 slices 1–4
(provider/R2 spend plus a separate customer/promotional credit ledger) are
implemented locally and covered by the offline checks. Phase 18's fake long-form
slice (persisted chapter outline, approval, per-chapter generation, continuity
notes, a fake assembly manifest, backup/import, and project-delete cleanup) is also local. Phases 15, 16, 19, 20, 21,
and D1–D5 have local fake slices with no real providers connected. Migrations
through 42 are applied to the hosted project (24–34 and 41–42 on 2026-12-02;
35–40 on 2026-11-30), and no live
Deepgram/JSON2Video/Ollama, payment, translation, publishing, or long-form run
has been claimed. Phase 17 (launch audit), Phase 22 (measured load/disaster
recovery), and D6 (production discovery audit) remain gates that require real
integrations and environments; see the roadmap for their exact dependencies.
