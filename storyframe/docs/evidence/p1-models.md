# P1 — Current-build live model evidence

**Status:** PASS
**Environment:** hosted
**Application release:** `ed1f65c0203e355714e77c50ce06d486025c745e`
**Live `/api/version`:** `1e326f0e7e01caed1b40f15c82f899ab2813a64e`, built `2026-12-07T18:54:22.987Z`
**Date:** 2026-12-07
**Owner:** Eugene
**Origin:** `https://storyframe-nse9.onrender.com`

## Method

`GET /api/ai/status` reported the five enabled families available and Nemotron
unavailable. A disposable hosted Supabase user was created through the auth
admin API, signed in, and used for five sequential `POST /api/ai/test` requests,
one per family, in the checklist order. Each request used the prompt
`Write one short welcome sentence for StoryFrame.` (45 characters), a new
8–128 character `Idempotency-Key`, and the endpoint's default 120 output-token
and 30-second provider bounds. No request was retried and no sixth call was
made. The disposable user was then deleted.

No credential, session token, or signed URL is recorded here.

## Results

| Family | Configured model | Returned model | HTTP | Provider latency | Prompt tokens | Output tokens | Reply |
| --- | --- | --- | --- | --- | --- | --- | --- |
| gemma | `gemma4:31b` | `gemma4:31b` | 200 | 464 ms | 22 | 13 | Welcome to StoryFrame, where your imagination finds its focus. |
| deepseek | `deepseek-v4.1-flash` | `deepseek-v4.1-flash` | 200 | 452 ms | 13 | 14 | Welcome to StoryFrame — where every story finds its perfect frame. |
| glm | `glm-5.3-flash` | `glm-5.3-flash` | 200 | 660 ms | 21 | 15 | Welcome to StoryFrame, where every story finds its perfect frame! |
| gpt-oss | `gpt-oss:20b` | `gpt-oss:20b` | 200 | 728 ms | 76 | 47 | Welcome to StoryFrame—where your tales come to life! |
| minimax | `minimax-m3.1-flash` | `minimax-m3.1-flash` | 200 | 433 ms | 201 | 15 | Welcome to StoryFrame — where every idea becomes a story worth telling. |

All five responses had `ok: true`; the returned model matched the configured
model in every case. End-to-end client time was 1.26–1.51 s per request.

## Nemotron

`/api/ai/status` reports Nemotron unavailable. It was not called, per the
checklist; the disabled state is recorded rather than substituted.

## Cleanup

The disposable account was deleted at the end of the run. The deletion
succeeded, an admin probe returned 404, and `ai_usage` had zero rows left for
that user.

## Result

P1 passes on the current build: five enabled families answered through the
hosted, authenticated endpoint with the expected configured and returned
models, within the request bounds. Nemotron remains explicitly unavailable.
