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
implemented locally and covered by the offline checks. Migrations through 34 are
still documented as unapplied to the hosted project, and no live
Deepgram/JSON2Video/Ollama clip or edit run has been claimed. Phases 15–22 and
the optional discovery track remain blocked or not started; see the roadmap for
their exact dependencies.
