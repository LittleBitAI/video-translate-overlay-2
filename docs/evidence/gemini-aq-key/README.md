# AQ. keys on the Gemini Developer API — execution evidence

This directory records the focused checks and the live check for accepting
`AQ.`-prefixed Gemini API keys. The settings save path accepts both `AIza…`
and `AQ.…` keys, all Gemini callers use the Gemini Developer API's
`/v1beta/models/...` paths for either key, and diagnostics scrubbing covers
`AQ.` tokens and `key=` query values.

## Tested head and environment

- Source commit: `d7ac3723f7620d98496c9414c39012be1495c1d8`
  (`fix-gemini-aq-vertex-api-keys`).
- Environment: Windows 11 Home 10.0.26200, rustc 1.98.1 (48a229cea
  2026-09-01), cargo 1.98.1 (797e8a9bc 2026-08-05), Node v24.18.0
  (`receipts/environment.txt`, `receipts/head.txt`).
- This README and its receipts are added in a documentation-only commit after
  the tested source commit; no code or test file changed between them.

## Focused Rust unit tests (review finding F1)

```powershell
cargo test --locked -p video-translate-overlay --lib explanation::tests --jobs 2
cargo test --locked -p video-translate-overlay --lib explanation::stream_tests --jobs 2
```

- `explanation::tests`: 18 passed, 0 failed, 0 ignored, 412 filtered out
  (`receipts/explanation-tests.txt`). The added
  `both_key_kinds_stream_generate_and_route_on_the_developer_api_paths` passed.
- `explanation::stream_tests`: 10 passed, 0 failed, 0 ignored, 420 filtered
  out (`receipts/explanation-stream-tests.txt`), covering the modified
  `Call` / `local_provider` fixture that captures `x-goog-api-key`.

Other focused checks on the same source:

| Command | Result |
| --- | --- |
| `cargo test --locked -p video-translate-overlay --lib gemini --jobs 2` | 15 passed, 1 ignored (opt-in live test), 414 filtered out |
| `cargo test --locked -p video-translate-overlay --lib diagnostics --jobs 2` | 3 passed, 427 filtered out |
| `cargo test --locked -p video-translate-overlay --lib decision::tests --jobs 2` | 16 passed, 414 filtered out |
| `cargo test --locked -p vto-contract-tests --test settings --test translation --test explanation --test summary --test recommendations --jobs 2` | 8, 6, 12, 3 and 1 passed |
| `cargo test --locked -p video-translate-overlay --lib live_aq_key --jobs 2 -- --ignored --nocapture` | 1 passed (live check below) |

The contract runs used a `vto-contract-host` built from the same source
commit. They and the live run were observed before the final comment and
assertion cleanup of the same content; the cleanup changed no executed code.

## Live check

`gemini::live_tests::live_aq_key_is_saved_looked_up_generates_and_routes`
ran with a real `AQ.` key that was available to the run in the Git-ignored
`artifacts/aq-live-key.txt`; the key is not kept here and never printed. The
sanitized receipt line was:

```text
LIVE aq-key saved=true translation_model=gemini-3.1-flash-lite explanation_model=gemini-3.8-flash input_tokens=597 output_tokens=20 cost_krw=0.2599 korean_chars=30 decision_model=gemini-decision-2 decision_class=none decision_confidence=0.90 decision_input_tokens=559 decision_cost_krw=0.081055
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 429 filtered out; finished in 3.63s
```

What the run confirmed on the Gemini Developer API:

- saving the real key through the settings command passed its model lookup
  (`GET /v1beta/models/gemini-3.1-flash-lite`);
- lookups for `gemini-3.1-flash-lite` and `gemini-3.8-flash` both passed;
- one translation work order returned Korean text with the reported usage;
- one Decisions API routing call returned a class and its reported usage;
- the key did not appear in `diagnostics.log` or a redacted error line.

`receipts.json` carries the same record in machine-readable form. No key,
credential, full request or provider body is kept here.
