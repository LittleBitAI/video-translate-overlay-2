# Subtitle explainer: live Gemini check

This is the live evidence for part 1 of the subtitle explainer. It was run on
2026-12-04 at head `520ea1c39e64e8f639c0a3ef897cd0a4fe8c75cb` with the device's
Gemini key already stored in Windows Credential Manager. No key, credential,
full request or full provider body is kept here. The later repair commits
change duplicate validation, undispatched-attempt accounting, a queued
account-cancellation path and two playback test assertions; they do not change
the provider request, the prompt resource or the envelope, so this live result
is reused rather than repeated.
The focused offline execution receipts for the repair head are in
[receipts.md](receipts.md).

## Model access and rates

- `GET v1beta/models/gemini-3.8-flash` with the device key answered HTTP 200;
  the documented limits are 1,048,576 input and 65,536 output tokens.
- The Standard prices were checked against the official pricing page: 0.75 USD
  per 1M input and 3.75 USD per 1M output through 2026-12-31, and 1.50 / 7.50
  from 2027-01-01. The explanation service stores the applied dated rates on
  every attempt. Rates must be checked again before a paid acceptance and
  before the 2027 change.
- Thinking is requested explicitly at `medium`; the reply's output count
  includes the thinking tokens the provider reports.

## The check

The opt-in test is
`src-tauri/src/explanation_live_tests.rs::live_gemini_explains_and_follows_up`:

```
cargo test --locked -p video-translate-overlay --lib live_gemini_explains_and_follows_up --jobs 2 -- --ignored --nocapture
```

It uses the same `call_provider`, `initial_order`, `followup_order`,
`check_envelope` and usage parsing as the service. The passage is a generic
attention-mechanism example: selected Korean `가중합`, its original-language
sentence, two sentences on each side, the title and two glossary entries.

Results:

| Call | Blocks | Input tokens | Output tokens (incl. thinking) | Cost KRW | Cost USD |
| --- | --- | --- | --- | --- | --- |
| Initial explanation | prose, equation, prose | 1,892 | 1,288 | 9.06105 | 0.006249 |
| Contextual follow-up | prose | 2,289 | 803 | 6.8556 | 0.004728 |

The initial answer opened with prose, was written in polite Korean, kept the
supplied selected wording `가중합`, and contained no decorative arrow chain or
horizontal rule. The follow-up request included the first answer and the full
conversation; its input count (2,289) is larger than the initial input count
(1,892), and its answer used the passage again. Both replies were envelope
version 1 and passed `check_envelope`. Both reported `usageMetadata`, so both
attempts were metered rather than recorded as unknown.

## Shared budget

The sanitized ledger is [live-budget.json](live-budget.json). Two conservative
reservations of 0.847872 USD each (the full input limit plus the output
ceiling at the 2026 rates) were made before the calls and then settled at the
reported usage:

- settled: 0.010977 USD
- remaining: 4.989023 USD of the shared 5 USD authorization

The ledger is carried into the dependent explanation tasks and is not reset.
The diagram calls and the [decision-routing benchmark](decision-routing/README.md)
also settled in it: after that benchmark the shared ledger stands at
0.0419482 USD settled and 4.9580518 USD remaining, with no reservation held.

## Limits of this evidence

This check exercises the provider path, the prompt resource, the work orders
and envelope validation. Storage, duplicate suppression, deletion, account
switching and cost aggregation are covered offline by
`contract-tests/tests/explanation.rs` and `explanation::flow_tests`; they were
not re-run against the live provider.
