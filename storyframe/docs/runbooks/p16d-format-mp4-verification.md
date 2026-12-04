# P16D — square and horizontal MP4 verification

**Gate status: open.** P16D is PARTIAL until a real JSON2Video square render and
a real horizontal render have been downloaded and inspected. Local fake-export,
canvas-label, and ffprobe-free tests are not evidence for this check.

This procedure is the live companion to the P16D format-plan tests. It does not
change provider configuration, application code, or deployment state.

## 1. Preconditions

- [ ] The owner has approved two paid JSON2Video renders and confirmed enough
      credits for the test duration. Billing is one credit per second of output.
- [ ] The candidate commit and deployed origin are recorded. Do not audit a
      moving target and do not deploy as part of this check.
- [ ] `GET /api/version` reports the candidate commit.
- [ ] The deployed environment has the current schema, including the
      `render_snapshots.variant_index` and `provider_jobs.variant_index`
      migration. An export refuses before spending if either is missing.
- [ ] A disposable signed-in project has at least one approved scene with a
      duration long enough to inspect framing (5–10 seconds is sufficient).
- [ ] The project has no unapproved scenes; the Preview export action stays
      disabled until every scene is approved.
- [ ] Use a private workstation and a local artifact directory. Do not paste
      tokens, provider keys, signed URLs, or account data into this repository,
      a report, or a chat transcript.

## 2. Square render

1. Open the disposable project, choose **Project tools**, and save a **square**
   plan. It becomes the newest saved plan.
2. Confirm **Project tools** marks `square` as **NEXT EXPORT** and shows
   `Next export canvas: square · 1:1`.
3. Open **Preview** and confirm the Video export hint shows:
   `Next export canvas: square · 1:1. The newest saved plan controls it.`
4. Record the plan id, project id, candidate commit, and expected provider
   canvas (`squared`).
5. Click **Export video** once. Do not retry a submitted render; a started render
   cannot be cancelled and is charged.
6. Wait for the export to reach **ready**. Record the export id, credits
   consumed, provider job id, and the job's `resolution` value. Expect
   `squared`.
7. Download the MP4 to `artifacts/live/p16d/p16d-square.mp4` (or another local
   path outside the repository's tracked files).
8. Run:

   ```bash
   ffprobe -v error -select_streams v:0 \
     -show_entries stream=width,height,display_aspect_ratio,duration \
     -of default=noprint_wrappers=1 \
     artifacts/live/p16d/p16d-square.mp4
   shasum -a 256 artifacts/live/p16d/p16d-square.mp4
   ```

   Expect width `1080`, height `1080`, display aspect ratio `1:1`, and a duration
   consistent with the project. A different canvas is a P16D failure even if the
   file plays.

## 3. Horizontal render

1. Return to **Project tools** and save a **horizontal** plan. It becomes the
   newest saved plan and the square badge must move to it.
2. Confirm **Project tools** marks `horizontal` as **NEXT EXPORT** and shows
   `Next export canvas: horizontal · 16:9`.
3. Open **Preview** and confirm the Video export hint shows:
   `Next export canvas: horizontal · 16:9. The newest saved plan controls it.`
4. Record the plan id and expected provider canvas (`full-hd`).
5. Click **Export video** once and wait for **ready**. Record the export id,
   credits consumed, provider job id, and the job's `resolution` value. Expect
   `full-hd`.
6. Download the MP4 to `artifacts/live/p16d/p16d-horizontal.mp4` and run:

   ```bash
   ffprobe -v error -select_streams v:0 \
     -show_entries stream=width,height,display_aspect_ratio,duration \
     -of default=noprint_wrappers=1 \
     artifacts/live/p16d/p16d-horizontal.mp4
   shasum -a 256 artifacts/live/p16d/p16d-horizontal.mp4
   ```

   Expect width `1920`, height `1080`, display aspect ratio `16:9`, and a
   duration consistent with the project.

## 4. Visual inspection

Inspect both files at 100% in a local player and record what was actually seen.
Do not infer a pass from metadata alone.

- [ ] The frame fills the expected canvas with no letterbox or pillarbox bars.
- [ ] The subject and product remain visible; no unintended crop or zoom pushes
      them outside the frame.
- [ ] On-screen text is fully inside the safe area, unclipped, and readable at
      100%; no line runs off the frame.
- [ ] Scene order, transitions, and duration match the approved project.
- [ ] Audio is present, audible, and in sync (or the project intentionally has
      no audio).
- [ ] There are no black frames, decoder errors, or truncation at the end.
- [ ] The square file is visibly 1:1 and the horizontal file visibly 16:9; do not
      rely on filename or player window size.

Record a representative still for each failure or ambiguous frame. Keep the
stills and MP4s out of Git unless the owner explicitly approves storing them.

## 5. Failure handling

- Keep P16D **PARTIAL** on any missing render, wrong `resolution`, wrong
  dimensions, clipped text/product, bars, broken audio, or unplayable file.
- Do not fix a failed render by changing JSON2Video plan settings, provider
  credentials, or deployment configuration during the check. Record the failure
  and open a code or provider-plan remediation.
- A retry is allowed only after confirming the prior submit did not create a
  provider job or charge. A started render cannot be cancelled.
- If a plan label is correct but the provider canvas is wrong, record both the
  UI state and the job request; that is a code defect, not a visual preference.
- If the label and badge disagree, stop before exporting and record the stale
  state. The Preview pre-submit refresh should refuse once when the plan changed.

## Evidence

| Check | Plan/export | Artifact | Expected | Result | Owner/date |
| --- | --- | --- | --- | --- | --- |
| Square plan is newest and badge/hint agree |  | Project tools + Preview screenshots | `square · 1:1`; `squared` |  |  |
| Square MP4 metadata |  | `ffprobe`; SHA-256 | 1080×1080; 1:1 |  |  |
| Square visual inspection |  | MP4 path; stills | No bars/crop; text and product visible |  |  |
| Horizontal plan is newest and badge/hint agree |  | Project tools + Preview screenshots | `horizontal · 16:9`; `full-hd` |  |  |
| Horizontal MP4 metadata |  | `ffprobe`; SHA-256 | 1920×1080; 16:9 |  |  |
| Horizontal visual inspection |  | MP4 path; stills | No bars/crop; text and product visible |  |  |
| Spend and provider result |  | Export ids; job ids | Two ready jobs; credits recorded |  |  |

**Exit criteria:** both real MP4s exist, play, match the expected canvas, pass the
visual checks, and have an owner/date and artifact path. Only then may P16D move
from PARTIAL to complete. Until then the audit remains PARTIAL and no deployment
or provider change is implied.
