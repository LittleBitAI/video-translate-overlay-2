# Subtitle explainer: focused execution receipts

These are the machine outputs of the explanation contract and lifecycle checks,
plus the two playback regression checks revised for the served subtitle
version digest. They cover the required offline/API evidence for the backend;
the live provider check is separate and listed under reused evidence.

## Identity

- Branch: `subtitle-concept-explainer`
- Explanation API and lifecycle tested head:
  `15e1ecb2ddd4c90e6dded3dfef3638b45cdc1af3` (`receipts/head.txt`).
- Revised playback regression tested head:
  `0bbb87db90fcf1cae836480005273cae5fba701f`
  (`receipts/regression-pipeline-subtitles.txt`, first line after the
  command). The only changes between the two heads are the two playback test
  files, so the explanation receipts above still describe the same code.
- Contract host: `target/debug/vto-contract-host.exe`, built at the
  explanation head. Every contract test's launch record shows the embedded
  build identity, for example
  `head=15e1ecb2ddd4c90e6dded3dfef3638b45cdc1af3`, in
  `receipts/explanation-contract.txt`.
- Host binary: SHA-256 `1645ff0210578b4ddfde900100c5897cb2aa0ea8c30c59fc4bd2366cb86fadf8`
  (`receipts/host-identity.txt`).
- Environment: Windows 11 `10.0.26200.9974`, MINGW64; rustc 1.98.1
  (`48a229cea`, 2026-09-01), cargo 1.98.1 (`receipts/toolchain.txt`,
  `receipts/environment.txt`).
- The later commit that adds this file changes documentation and evidence
  only; the tested code is the heads above.

## Explanation contract

Command (`receipts/explanation-contract.txt`):

```
VTO_CONTRACT_HOST=target/debug/vto-contract-host.exe cargo test --locked -p vto-contract-tests --test explanation --jobs 2 -- --nocapture --test-threads=1
```

Observed: `test result: ok. 10 passed; 0 failed; 0 ignored` in 51.49 s.

| Test | Expected and observed |
| --- | --- |
| `an_explanation_resolves_the_exact_selection_and_sends_the_context_and_prompt` | Selected UTF-16 range resolves to the stored Korean; sentence, two neighbours each side, title and only the relevant glossary entry are sent; model, prompt prefix, thinking/output settings, envelope and visual artifact are stored; GET/list/restart make no model call; interaction state survives. Passed. |
| `a_range_that_is_not_exact_utf16_or_a_stale_version_never_reaches_the_model` | Out-of-bounds, inverted, empty, missing-cue and stale-version requests are refused before any provider call; a surrogate pair cannot be split; the whole pair is accepted. Passed. |
| `a_duplicate_submission_returns_the_first_answer_without_another_request` | Same id and same selection returns the stored answer with `reused: true` and one provider call. Same id with another range, another cue or another version answers `409 submission_conflict` and still one provider call. Same id for a different question conflicts; a fresh id is a new attempt. Passed. |
| `concurrent_followups_are_serialized_and_each_sees_the_stored_history` | Peak provider concurrency is 1; both follow-ups succeed; the second dispatched request carries the first stored question and answer in order after the passage; unasked visual programs are omitted. Passed. |
| `a_malformed_reply_keeps_the_earlier_answer_and_is_metred` | A 502 envelope leaves the earlier turn intact and stores the billed usage/cost; a stopped provider answers 503, keeps the turn, records unknown usage, and P7 reports the unknown flag. Passed. |
| `missing_usage_is_recorded_as_unknown_not_as_zero` | No usage metadata and prompt-only metadata both store NULL usage/cost, P7 reports `explanation_cost_unknown: true`, and the known sum is not presented as the total. Passed. |
| `explanation_cost_is_added_to_the_shown_video_cost_exactly_once` | P7 explanation cost equals the metered attempts; total equals translation plus explanations; a second read adds nothing. Passed. |
| `a_restart_interrupts_an_unfinished_attempt_and_never_resends_it` | After the host is killed mid-call, the attempt reads `interrupted`, no turn is stored, the provider call count stays 1, and the duplicate answers `attempt_interrupted` instead of resending. Passed. |
| `deleting_during_the_call_drops_the_answer_and_recreation_starts_empty` | The late reply is refused with 410, old conversation content is gone, a recreated video under the same key has no conversations and no inherited explanation cost. Passed. |
| `explanations_need_a_ready_keyed_video_and_stay_off_the_video_site` | Not-ready and site-page requests are refused with no provider call; after the key is removed the request answers 428 and P7 records a known zero cost, not an unknown one. Passed. |

## Explanation unit and lifecycle

Command (`receipts/explanation-lib.txt`):

```
cargo test --locked -p video-translate-overlay --lib explanation --jobs 2
```

Observed: `test result: ok. 11 passed; 0 failed; 1 ignored` in 0.84 s. The
ignored test is the opt-in live provider check.

| Test | Expected and observed |
| --- | --- |
| `signing_out_during_the_call_keeps_the_answer_in_the_account_that_paid` | A reply arriving after sign-out is written with its usage to the account library that paid; the signed-out library never sees it; signing back in shows it and its charge. Passed. |
| `a_queued_turn_cut_off_by_signing_out_is_failed_in_its_own_library` | A second follow-up persisted behind a slow first one never reaches the provider; once the account changes it is stored as `failed` with `account_changed` and zero usage/cost; P7's unknown flag is false; repeating its submission returns the stored failure at once instead of waiting for the attempt timeout. Passed. |
| Selection, digest, envelope, rates, passage, follow-up history, size refusal and prompt-resource tests | The unit rules behind the API contract. Passed. |

## Regressions

| Command | Observed |
| --- | --- |
| `cargo test --locked -p vto-contract-tests --test library deletion --jobs 2` | `3 passed; 0 failed` (`receipts/regression-library-deletion.txt`) |
| `cargo test --locked -p vto-contract-tests --test summary test_summary_request --jobs 2` | `1 passed; 0 failed` (`receipts/regression-summary-cost.txt`) |
| `cargo test --locked -p video-translate-overlay --lib commands --jobs 2` | `5 passed; 0 failed` (`receipts/commands.txt`) |
| `cargo test --locked -p video-translate-overlay --lib a_remake_that_failed_writing_cannot_continue_or_be_retranslated_and_playback_keeps_the_selected_version --jobs 2` | `1 passed; 0 failed` at `0bbb87d` (`receipts/regression-pipeline-subtitles.txt`) |
| `cargo test --locked -p video-translate-overlay --lib a_continued_remake_publishes_its_draft_and_a_restored_one_cannot_continue --jobs 2` | `1 passed; 0 failed` at `0bbb87d` (`receipts/regression-pipeline-subtitles.txt`) |
| `cargo check --locked --workspace --all-targets --jobs 2` | `Finished` (`receipts/workspace-check.txt`) |

The two playback checks assert the same cues and times as before; they now
also require the served version digest to be present and remove it before the
exact version-body comparison. The receipt shows both test names and their
head-bound results.

## Reused evidence and limits

- The live provider check in [README.md](README.md) was made at
  `520ea1c39e64e8f639c0a3ef897cd0a4fe8c75cb` with 1,892/1,288 and
  2,289/803 input/output tokens, settled at 0.010977 USD of the shared 5 USD.
  The later repair commits change duplicate validation, undispatched-attempt
  accounting, a queued account-cancellation path and two playback test
  assertions; they do not change the provider request, prompt resource or
  envelope. The live result is reused, not re-run.
- The server-owned sync/summary round gate is not duplicated here. It is
  reported separately as pending at the repair head.
- These receipts contain no API key, request body or provider body.
