# Decision routing benchmark — Korean, English and KO→EN, both option orders

This packet records the opt-in live benchmark that set the router's default
language mode. It ran on 2026-12-16 UTC from commit
`97385e115d26938a6cf7dfdaa21ab8467749c408` (`tested_head` in `summary.json`),
with the device's Gemini key already stored in Windows Credential Manager. The
commit that adds this file also sets `DEFAULT_LANGUAGE_MODE` from the result;
the harness reads no default-mode constant, because every condition passes its
language and option order explicitly. No key, credential, full request or
provider body is kept here.

```powershell
cargo test --locked -p video-translate-overlay --lib live_decision_routing_benchmark --jobs 2 -- --ignored --nocapture
```

The run made 196 paid calls (168 routing calls and 28 bridge calls). None
failed and none omitted its usage.

## What was measured

28 technical lecture concepts, four labelled with each of the seven routing
classes: `none`, `flow`, `compare`, `matrix`, `plot`, `bars`, `visual`. The six
named concepts are in the set — Transformer stack (`flow`), Emergent properties
scaling threshold (`plot`), KV cache bottleneck (`bars`), Low-rank projection
(`matrix`), RoPE rotation conflict (`compare`) and Multi-Head Latent Attention
(`flow`). The concept text lives in `src-tauri/src/decision_live_tests.rs`:
each concept carries a Korean slice and an English slice (`title`, `concept`,
`sentence`), filtered like the production slice.

Three language conditions, each under two option orders:

| Condition | The slice sent to `gemini-decision-2` |
| --- | --- |
| `ko` | the Korean slice as it is (`direct_korean`) |
| `en` | the English slice as it is — the reference upper bound |
| `ko_en` | the Korean slice translated once per concept by `gemini-3.1-flash-lite`, then the English slice |

- `canonical`: option keys `opt_a` … `opt_g` carry the classes in the
  documented order (`none`, `flow`, `compare`, `matrix`, `plot`, `bars`,
  `visual`).
- `permuted`: the same keys carry the reversed class list.

Each condition therefore has 56 routing calls (28 concepts × 2 orders); `ko_en`
adds the 28 bridge calls. Accuracy is the share of the 56 routing calls that
chose the concept's labelled class. Option-order consistency is the share of the
28 concepts whose chosen class is the same under both orders. Latency is the
wall-clock time around each call; the `ko_en` routing latency excludes the
bridge, whose own latency is reported separately. Cost is the metered charge
the run settled in the shared ledger from the usage each reply reported
(`src-tauri/src/decision.rs`: `gemini-decision-2` input at 0.10 USD per 1M
tokens, `gemini-3.1-flash-lite` at translation's 0.25 / 1.50 USD per 1M, at
KRW 1,450 per USD).

## Results

From `summary.json`:

| Condition | Routing calls | Accuracy | Canonical | Permuted | Order consistency | Mean routing latency | Mean bridge latency | Cost USD | Cost KRW |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `ko` | 56 | 96.4% (54/56) | 96.4% | 96.4% | 96.4% (27/28) | 325 ms | — | 0.003347 | 4.85 |
| `en` | 56 | 96.4% (54/56) | 96.4% | 96.4% | 100% (28/28) | 323 ms | — | 0.003285 | 4.76 |
| `ko_en` | 56 (+28 bridge) | 94.6% (53/56) | 92.9% | 96.4% | 96.4% (27/28) | 332 ms | 1,116 ms | 0.007283 | 10.56 |

Inside the `ko_en` cost, 0.003990 USD is the 28 bridge calls and 0.003293 USD
is the 56 routing calls.

What the misses were:

- `low-rank-projection` never chose the labelled `matrix`: `none` in English
  and in the bridge condition, and `flow` under the Korean canonical order
  against `none` under the Korean permuted order. The sentence speaks of a
  weight matrix replaced by the product of two thin matrices, which this class
  rubric does not read as a grid of row and column pairs; the label is the
  benchmark's reading of the criterion and this is its boundary case.
- `multi-head-latent-attention` chose `none` under `ko_en` canonical and
  `flow` under `ko_en` permuted; it was `flow` in both orders in Korean and in
  English.

## Language policy decision

The rule (`decision::language_policy`): `translate_to_english` when direct
Korean trails English or KO→EN by 5 percentage points or more on accuracy or
on option-order consistency; otherwise `direct_korean`.

| Measure | Korean | English | KO→EN | Gap to the better alternative |
| --- | ---: | ---: | ---: | ---: |
| Accuracy | 96.4% | 96.4% | 94.6% | 0.0 pp |
| Order consistency | 96.4% | 100% | 96.4% | 3.6 pp |

Both gaps are below 5 percentage points, so the default mode is
`direct_korean`: the router sends the Korean slice directly and makes no
bridge call. The bridge stays in `src-tauri/src/decision.rs` and in the
contract for a future switch; `decision::tests::the_recorded_benchmark_selected_the_default_language_mode`
re-derives the default from this summary and refuses a mismatch.

## Cost and shared ledger

- Before each paid call the run reserved its worst case in
  [live-budget.json](../live-budget.json): 0.0262144 USD for a decision call
  (262,144 input tokens at 0.10 USD per 1M) and 0.26368 USD for a bridge call
  (1,048,576 input tokens at 0.25 USD per 1M plus the 1,024-token ceiling at
  1.50 USD per 1M). Each reservation was settled from the usage its reply
  reported before the next reservation was made; every attempt holds its own
  one-line record in the ledger's `attempts` list.
- The benchmark settled `0.01391545` USD, within its own `0.50` USD cap and
  the user's `1.00` USD combined cap for this task (`task_budgets.decision_routing`
  in the ledger records both caps and the settled amount; the run refuses to
  start against a ledger that already holds a decision-routing attempt).
- After this run the shared 5 USD ledger stands at `0.0419482` USD settled
  (0.02803275 from the earlier explanation checks plus this benchmark) and
  `4.9580518` USD remaining, with no reservation held. Monetary values are the
  f64 results of the metering arithmetic and may carry representation noise at
  the 15th digit.
- A dispatched call with no usage report is never recorded as free: the module
  reports its cost as unknown, and the benchmark would charge the reservation's
  maximum. This run had none (`unknown_usage_calls: 0`).

## Files

- `summary.json` — per-condition accuracy, order consistency, latency and cost,
  the policy gaps, the selected mode and the spend.
- `results.json` — one row per routing call (concept, expected class,
  condition, order, chosen class, confidence, latency, input tokens, cost) and
  the 28 bridge records, including the translated slice text.
- Sources: `src-tauri/src/decision.rs`, `src-tauri/src/decision_live_tests.rs`,
  `src-tauri/src/decision_tests.rs`; the contract is
  `docs/design/subtitle-explainer.md` ("Diagram routing — `gemini-decision-2`").

## Limits

- 28 synthetic concepts, four per class; the labels are this task's reading of
  the class criteria. One of them, `low-rank-projection`, sits on a boundary
  the model reads differently, which is visible in every condition.
- One run on one day; latency depends on the network and is not a product
  latency target.
- The router is not wired into an explanation answer yet (the follow-up task);
  this benchmark drives the module's own request, parsing and metering.
