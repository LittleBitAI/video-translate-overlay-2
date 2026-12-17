# Subtitle explainer — shared feature contract

The subtitle explainer answers a reader's question about a Korean subtitle
selection by sending that selection, its lecture context and the user's prompt
to Gemini 3.8 Flash, and keeps the answer as a local conversation with paid
follow-ups. This document is the contract for all four explanation tasks. The
reader screen (part 2), the selection overlay (part 3) and the visual sandbox
(part 4) integrate through the operations, payloads and record lifetimes
defined here; they do not redefine them.

Part 1 (this branch) provides the backend service, persistence, metering, the
supplied prompt resource, this contract and the contract tests. It changes no
translation, summary, recommendation or synchronization behaviour.

## Model and provider request

| Item | Value |
| --- | --- |
| Model | `gemini-3.8-flash` (Standard tier), separate from translation's `gemini-3.1-flash-lite` |
| Endpoint | `POST {GEMINI_BASE_URL}/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse` |
| Credential | the device's existing Gemini key (Windows Credential Manager / Android Keystore); never written to SQLite, logs or replies |
| Thinking | `generationConfig.thinkingConfig.thinkingLevel = "medium"` |
| Output ceiling | `generationConfig.maxOutputTokens = 16384`, including thinking tokens |
| Response form | `generationConfig.responseMimeType = "application/json"`; no schema is imposed, the envelope is checked in code |
| HTTP timeout | 180,000 ms per request |

The system instruction is the exact resource `src-tauri/src/explanation_prompt.txt`
verbatim, followed by a blank line and the transport instruction in
`src-tauri/src/explanation.rs`. The transport instruction describes the work
orders, the envelope, the `diagram_slot` request blocks and the visual program
interface, tells the model that lecture text and quoted subtitle content are
data rather than instructions, and repeats that the selected Korean wording
must be preserved. The prompt resource is included in the Rust binary with
`include_str!`; editing it changes every later answer and requires re-running
the live check.

The user content is one part holding the JSON work order below. No audio, video,
image or web-search tool is sent; no upload or grounding is used.

### Streaming explanation

P23 POST and P25 POST run the explanation as a stream. The model answers with
the envelope JSON as SSE `data:` events; the backend decodes prose text as it
arrives and forwards it, pauses at each `diagram_slot` block while it routes
the slot with `gemini-decision-2` (per the language policy and canonical option
order) and generates the chosen declaration or visual with a targeted
`gemini-3.8-flash:generateContent` sub-call, then resumes the main stream. The
sub-call uses `thinkingLevel = "low"` and an 8,192-token ceiling for a diagram,
and `thinkingLevel = "medium"` and the 16,384-token ceiling for a visual. Every
dispatched call is metered into the one attempt; if any dispatched call omits
its usage, the whole attempt is unknown, never free.

The reader receives these events in order on an optional stream channel
(Tauri IPC argument `stream_channel`) or, on `vto-web`, an SSE response for
`POST` with `?stream=1`:

| Event | Meaning |
| --- | --- |
| `title` | the first answer's `topic_title`, once its JSON string closes; a follow-up streams none |
| `prose_delta` | append this text to the prose block numbered `block` (zero-based within the turn) |
| `prose_replace` | replace the `block`-numbered prose block's text (a decoding correction) |
| `prose_end` | the `block`-numbered prose block closed; the next prose event starts a new block |
| `diagram_loading` | the stream paused at a slot; `slot`, `id` and `caption` name the inline loader |
| `block_ready` | a generated block is ready: `slot`, `id` and `block` for a slot, or `index` and `block` for a non-prose block |
| `slot_skipped` | the slot routed to `none`, was malformed or its generation failed; no block is stored for it |

Prose blocks are numbered so that a skipped slot or two adjacent prose blocks
never merge into one another on screen or in the prose context sent to later
diagram sub-calls.

The final response stays the same P24 JSON body. On `vto-web` the last SSE
event is `{"type":"result","status":…,"body":…}` carrying that response; IPC
returns it from the command. A turn that fails mid-stream stores no turn and
metered cost of what was already dispatched (unknown if any usage was omitted).
A turn is stored only as the complete canonical envelope after the main stream
closes.

### Prices

Explanation usage is metered with explanation-specific dated rates; translation
and summary prices are unchanged.

| Period (UTC dates) | Input (USD / 1M tokens) | Output (USD / 1M tokens) |
| --- | --- | --- |
| through 2026-12-31 | 0.75 | 3.75 |
| from 2027-01-01 | 1.50 | 7.50 |

The applied input rate, output rate, exchange rate (KRW 1,450 per USD) and
model name are stored on every attempt. A call is never repriced later. The
rates must be checked against the official price page before a paid
acceptance and before the 2027 change takes effect.

`usageMetadata.promptTokenCount` is the input count. Output tokens are
`candidatesTokenCount + thoughtsTokenCount`, with thoughts counted as zero when
the field is absent. If `usageMetadata`, the prompt count or the candidate
count is missing, the usage is unknown: the attempt stores NULL usage and NULL
cost, and P7 reports `explanation_cost_unknown: true`. Missing usage is never
recorded as free. This applies to a request that was dispatched and may have
reached the provider, including a timeout or interruption that returns no
usage. A request refused before dispatch (no device key, unreadable credential,
oversized context, or an account change while it waited) is different: no
provider request was sent, so its attempt stores a known zero usage and zero
charge and does not make the video total unknown.

## Operations

All operations are app-local Tauri commands, mirrored by `library_request`.
They are available to the app's own screens only. The overlay capability for
video sites remains P6–P8; a site page calling an explanation operation is
refused before any library read or model call.

| id | Method | Path | Native command | Purpose |
| --- | --- | --- | --- | --- |
| Picker | POST | `/subtitles/tokenize` | `tokenize_subtitle` | Return word buttons with UTF-16 offsets, main screen only, no model call |
| P23 | GET | `/videos/{video_key}/explanations` | `video_explanations` with `explanation_action: "get"` | List the current video entry's conversations, newest first, no model call |
| P23 | POST | `/videos/{video_key}/explanations` | `video_explanations` with `explanation_action: "create"` | Resolve a selection and ask the first explanation |
| P24 | GET | `/explanations/{conversation_id}` | `get_explanation` | Read one conversation; no model call |
| P25 | POST | `/explanations/{conversation_id}/turns` | `create_explanation_turn` | Ask one contextual follow-up |
| P26 | PUT | `/explanations/{conversation_id}/visual-state` | `save_explanation_visual_state` | Store bounded reader/visual interaction state |
| P29 | DELETE | `/explanations/{conversation_id}` | `delete_explanation` | Delete one conversation and its content; keep its paid attempts |

`account_generation` is accepted by every native command like the other
library commands; a changed account generation is refused and a reply that
arrives after the change is still written only to the library that paid.

### Local subtitle picker

The main screen passes `{"text":"블록을 레이어로"}` from the frozen cue.
The response includes `tokens` in reading order. Each entry has `text`,
`start_utf16` and exclusive `end_utf16` in the original cue. The command
accepts up to 65,536 UTF-8 bytes and returns `400 bad_subtitle` for empty
or oversized input. It uses the embedded Lindera ko-dic dictionary locally.
The site and companion have no permission to invoke it.

Each whitespace-delimited term is trimmed independently for its button.
A phrase extends from the first chosen start to the last chosen end, so
spaces and particles inside the phrase survive. P23 always resolves the
range again from the saved subtitle. The picker cannot authorize a model
call or supply the passage.

### P23 GET — conversation list

`GET /videos/{video_key}/explanations`

```json
{"video_key": "<key>", "conversations": [{
  "id": "<32 lowercase hex>",
  "subtitle_version_digest": "<64 lowercase hex>",
  "cue_seq": 3, "start_utf16": 0, "end_utf16": 5,
  "selected_text": "한국어 번",
  "topic_title": "어텐션의 가중합",
  "created_at": "<ISO-8601 UTC>", "updated_at": "<ISO-8601 UTC>",
  "turns": 2, "cost_krw": 6.8675625
}]}
```

Only conversations of the video row's current `entry` are listed; the list is
capped at 200, newest first. Conversations of a replaced video row are removed
on this read. A deleted video answers `410 video_deleted`. A video with no
video row or no entry yet answers an empty list, not an error.
`topic_title` is the first answer's generated heading (see “Answer envelope”),
or `null` for a conversation made without one.

### P23 POST — initial explanation

`POST /videos/{video_key}/explanations`

```json
{"subtitle_version_digest": "<64 lowercase hex>", "cue_seq": 3,
 "start_utf16": 0, "end_utf16": 5, "submission_id": "reader-7f3c-1"}
```

The backend resolves the selection; the page never sends the selected text.

| Status | Error | When |
| --- | --- | --- |
| 200 | — | stored answer, or the existing attempt's stored outcome for a repeated submission id |
| 400 | `bad_range` | cue missing, offsets out of bounds, inverted or empty range, or an offset inside a surrogate pair |
| 400 | `bad_version` | `subtitle_version_digest` is not 64 lowercase hex characters |
| 400 | `bad_submission` | `submission_id` is not 1–128 characters of `[A-Za-z0-9_-]` |
| 404 | `no_video` | no saved video row for the key |
| 409 | `not_ready` | subtitles are still processing, not ready, or the selected cue has no Korean text |
| 409 | `stale_version` | the digest does not match the subtitle version P8 serves now |
| 409 | `submission_conflict` | the submission id already names a different request |
| 409 | `attempt_interrupted` | the attempt was cut off by a restart; use a fresh submission id to retry |
| 409 | `turn_in_progress` | this process is still finishing the same attempt |
| 409 | `context_too_large` | the work order would exceed the context limit |
| 410 | `video_deleted` | the video is marked deleted, or was deleted/remade while the call ran |
| 428 | `no_key` | no device Gemini key |
| 502 | `explanation_invalid` | the reply was not a valid envelope; not stored, its reported usage is metered |
| 503 | `explanation_unavailable` | timeout, transport failure, provider 5xx or rate limit |
| 401 | `key_rejected` | the provider refused the key |

Success returns the P24 view with `reused: false`. A repeated delivery of the
same submission id returns the stored result with `reused: true` and makes no
provider request, but only for the same video and the same immutable selection
(cue, originally requested UTF-16 range and subtitle-version digest).
A different selection returns `409 submission_conflict` without a provider
call. This includes resubmitting the shorter resolved range under the same
id as a longer original request.

### P24 GET — stored conversation

`GET /explanations/{conversation_id}`

```json
{
  "conversation": {
    "id": "<32 hex>", "video_key": "<key>", "subtitle_version_digest": "<64 hex>",
    "cue_seq": 3, "start_utf16": 0, "end_utf16": 5, "selected_text": "한국어 번",
    "topic_title": "어텐션의 가중합",
    "title": "<video title>", "source_sentence": "<original sentence>",
    "before": ["<sentence>", "<sentence>"], "after": ["<sentence>", "<sentence>"],
    "terms": [{"source": "gradient descent", "target": "경사 하강법"}],
    "created_at": "<ISO-8601 UTC>", "updated_at": "<ISO-8601 UTC>"
  },
  "turns": [{
    "seq": 0, "question": null,
    "blocks": {"version": 1, "blocks": [ /* below */ ]},
    "attempt_id": "<submission id>", "created_at": "<ISO-8601 UTC>"
  }],
  "attempts": [{
    "id": "<submission id>", "kind": "initial", "subtitle_version_digest": "<64 hex>",
    "state": "succeeded", "error": null, "message": null,
    "input_amount": 2063, "output_amount": 216, "cost_krw": 3.4180125,
    "model": "gemini-3.8-flash",
    "created_at": "<ISO-8601 UTC>", "updated_at": "<ISO-8601 UTC>"
  }],
  "visual_state": null,
  "cost_krw": 3.4180125,
  "reused": false,
  "account_generation": 0
}
```

`turns` are ordered by `seq`. `attempts` are ordered by creation and include
every paid attempt, including failed and invalid ones, so a reader can show
what was charged. A read never calls a model. An unknown conversation id
answers `404 no_conversation`. `topic_title` is the first answer's generated
heading or `null`; `title` stays the saved video's own title.

### P25 POST — contextual follow-up

`POST /explanations/{conversation_id}/turns`

```json
{"message": "왜 그런가요?", "submission_id": "reader-7f3c-2"}
```

`message` is 1–16,384 characters after trimming for the emptiness check;
`submission_id` has the P23 rules. Success and errors are the P23 set, minus
`bad_range`/`bad_version`/`stale_version`, plus:

| Status | Error | When |
| --- | --- | --- |
| 404 | `no_conversation` | unknown conversation, or its video was deleted or remade |
| 400 | `bad_message` | empty or too long question |

The follow-up is sent only after this conversation's earlier paid turn has
finished; a second concurrent turn waits, then sees the first answer in its
history. The conversation is identified by its stored passage and turns, not
by re-reading the current subtitle version, so a later subtitle replacement
does not change an existing conversation's context.

### P26 PUT — visual interaction state

`PUT /explanations/{conversation_id}/visual-state`

```json
{"state": {"diagram": {"step": 2}}}
```

`state` is any JSON value of at most 16 KiB. `{"state": null}` clears it.
Success echoes `{"conversation_id": ..., "visual_state": ...}`. Errors:
`400 bad_visual_state`, `404 no_conversation`, `410 video_deleted`. This is
reader state only: it is not sent to the model unless a later follow-up's
program is asked for, and storing it never calls a model.

### P29 DELETE — delete a conversation

`DELETE /explanations/{conversation_id}`

`{"conversation_id": "<32 hex>", "deleted": true}`. Deleting removes the
conversation row with its turns, visual artifacts and saved visual state in one
transaction, so the conversation disappears from P23 and P24 for good. Its
attempts stay as minimal billing records: `conversation_id` and the follow-up
question are cleared, `error` becomes `explanation_deleted`, status `410`, and
every usage, cost, model and applied rate is kept, so the video's shown cost
(P7) is unchanged. An attempt that was still pending or running becomes
`invalidated`, and a reply that arrives afterwards cannot write content back.
An unknown, already deleted or malformed id answers `404 no_conversation`.
`account_generation` follows the other commands: a changed account is refused
with `409 account_changed` and the conversation stays in the library that owns
it. Only the app's own screen may call it; the site overlay and the companion
capabilities have no `allow-delete-explanation` permission.

## Subtitle version and selection identity

P8 (`GET /videos/{video_key}/subtitles`) now also returns
`subtitle_version_digest`. It identifies exactly the saved version P8 serves,
including while a re-make's draft fills the cue table:

```
digest = SHA-256( UTF-8( serde_json( [1, [[seq, start_ms, end_ms, source_text, text_ko], ...]] ) ) )
```

with cues in served order, `text_ko` the served Korean (the source text when
there is no Korean), and the JSON compact. Any change to a served cue's
number, times, source or Korean changes the digest, so a selection made
against an older version is refused with `409 stale_version` before any model
call.

`start_utf16` and `end_utf16` are UTF-16 code-unit offsets into the selected
cue's `text_ko`, as browser selection APIs report them. The backend:

1. finds the cue by `seq`;
2. requires non-empty Korean text;
3. rejects offsets below 0, past the text length, inverted, or equal
   (zero-length selection);
4. rejects an offset that falls inside a surrogate pair, so an emoji or other
   astral character is always selected whole;
5. rejects a selection that is only whitespace;
6. removes trailing whitespace and punctuation, then uses ko-dic tags to
   remove attached particles (`J*`) and copulas with their endings
   (`VCP` with `EF` or `EC`) from the last word only. If the result would
   be empty, it keeps the validated original selection. A standalone emoji
   stays intact.
7. stores the resolved `selected_text`, `start_utf16` and `end_utf16` for
   the passage and P23/P24 replies. For example, selecting [0, 10) of
   “창발적 속성입니다.” returns “창발적 속성” at [0, 6).

The same transaction records the raw request in nullable
`requested_start_utf16` and `requested_end_utf16`. Replay compares against
these fields before any new resolution, even after a restart. On older
rows each NULL falls back to the corresponding stored offset. Neither
requested field appears in the public JSON.

### Passage context

The passage is fixed when the conversation is created and stored with it:

- **source sentence**: the original-language sentence containing the selected
  cue. Sentences are rebuilt from adjacent saved cues by
  `sentences::rebuilt_parts`, the same grouping translation uses; a cue with no
  adjacent next cue, an empty cue, or a sentence end inside the cue starts a
  new sentence.
- **before**: up to two preceding non-empty source sentences, nearest first in
  the stored array (the array is in reading order).
- **after**: up to two following non-empty source sentences, in reading order.
- **title**: the saved video row's title.
- **terms**: stored glossary entries whose source or target occurs
  case-insensitively in the title, the selected wording, the source sentence,
  the before sentences or the after sentences. Entries outside that window are
  omitted, as are unrelated entries. A re-make in progress uses the selected
  saved version's terms and cues, exactly what P8 serves.

### Initial work order

```json
{"task": "explain", "title": "<title>", "passage": {
  "selected_ko": "<resolved selection>",
  "source_sentence": "<sentence>",
  "before": ["<sentence>", "..."],
  "after": ["<sentence>", "..."],
  "terms": [{"source": "...", "target": "..."}]
}}
```

### Follow-up work order

```json
{"task": "explain_followup", "title": "<title>", "passage": { /* unchanged */ },
 "conversation": [
   {"role": "user", "text": "<selected wording>"},
   {"role": "assistant", "blocks": [ /* stored envelope blocks */ ]},
   {"role": "user", "text": "<earlier question>"},
   {"role": "assistant", "blocks": [ /* stored envelope blocks */ ]}
 ],
 "question": "<new question>"}
```

Rules:

- The passage is the stored one; it does not follow a changed subtitle version.
- Every stored turn is included in order: an initial turn contributes its
  answer blocks, each follow-up contributes its question and its answer blocks.
  Older text is never silently dropped or summarized.
- A stored visual block includes its program only when the new question
  contains that visual's `id`; otherwise the block keeps `kind`, `id`,
  `caption` and `fallback` only. This keeps history readable to the model
  without paying to resend every program.
- The serialized work order is limited to 262,144 characters. If it would be
  larger, the request fails with `409 context_too_large` before any model call
  and before any charge. The reader should start a new conversation from the
  subtitle selection instead of retrying blindly.

## Answer envelope, version 1

The reply is JSON: `{"version": 1, "blocks": [...]}` with 1–64 blocks in order.
A first answer also carries `"topic_title"` before `blocks` (see below); stored
v1 envelopes without it stay valid. A reply that breaks a rule is not stored;
its reported usage is still metered.

| kind | Fields |
| --- | --- |
| `prose` | `text` (non-empty) |
| `code` | `language` (non-empty), `text` (non-empty) |
| `equation` | `text` (non-empty) |
| `diagram` | `id`, `caption`, `layout`, `nodes`, flow-only `edges`, compare `attributes`, matrix `columns` and `cells`, plot `axes`, optional `steps` |
| `visual` | `id` (non-empty, unique in the envelope), `caption`, `fallback`, `program`, `initial_state` |

Validation and normalization:

- `version` must be exactly `1`.
- `topic_title` is optional: the first answer's concise Korean heading, at most
  60 characters, counted in Unicode scalar values. It is trimmed; a missing,
  blank, over-long, non-string or control-bearing title is dropped without
  rejecting the answer, and the conversation keeps no title. TRANSPORT asks the
  model to write it before `blocks`, which is what lets the backend stream its
  `title` event before the prose. The column stores it once, from the first
  answer; a follow-up never renames the conversation.
- Unknown block kinds reject the entire reply. Unknown fields on known blocks
  are dropped. Stored blocks retain the model's order.
- At least one `prose` block is required.
- Every `text`, `language`, `caption`, `fallback` and `id` is a string with
  non-blank content where required; per-block text is capped at 100,000
  characters.
- A `visual.program` is a non-empty string of at most 65,536 bytes that defines
  both `function init` and `function update`. `initial_state` is JSON of at
  most 65,536 bytes (it may be any value, including `null`).
- The normalized envelope is capped at 1 MiB.
- Visual artifacts are stored in `explanation_artifact` keyed by conversation,
  turn sequence and block index.

### Declarative diagrams

TRANSPORT asks the model for a `diagram_slot` block wherever a diagram or
visual belongs. The app routes each slot and stores the generated diagram
directly in the turn JSON (or a visual in the artifact table) and includes it
in follow-up history. Only executable visuals have artifact rows. Reader state
stays local.

```json
{"kind":"diagram","id":"d1","caption":"...","layout":"flow","nodes":[{"id":"a","label":"...","tone":"primary"},{"id":"b","label":"...","tone":"accent","value":0.6}],"edges":[{"from":"a","to":"b","label":"..."}],"steps":[{"note":"...","active":["a"]},{"note":"...","active":["b"],"values":{"b":0.9}}]}
```

| Field | Contract |
| --- | --- |
| Block | Up to six diagrams and visuals in all per answer, each diagram at most 16 KiB of normalized UTF-8 JSON. Caption up to 80 characters. |
| IDs | 1–64 ASCII letters, digits, hyphens or underscores. Visual and diagram IDs share one namespace per answer. Node IDs are unique within their diagram; matrix column IDs are unique and do not collide with node IDs. |
| Nodes | 2–12 in order. Each has id, label up to 36 characters, optional tone (neutral by default, primary or accent), and an optional value (number 0–1,000,000 or text up to 24 characters) where the layout uses one. |
| Flow | Requires 1–16 distinct directed edges with from and to IDs pointing from earlier to later nodes and optional label up to 20 characters. Omit edges in every other layout. |
| Sequence | Stages in node order; nodes 2–12. |
| Bars | Each node requires a numeric value from 0 to 1,000,000. |
| Compare | 2–6 nodes (the alternatives) and 1–8 attributes `{"label","values":{node id: text}}`; each attribute gives one nonblank text value up to 48 characters per alternative. |
| Matrix | 2–8 nodes (the rows), 2–6 columns `{"id","label"}`, and one cell `{"row","column","value","tone"}` for every row-column pair: value a number 0–1,000,000 or text up to 24 characters; tone neutral (default), primary or accent. |
| Plot | 2–12 points; each node requires numeric `x` and numeric `value` from -1,000,000 to 1,000,000, plus a required `axes` object `{"x":{"label"},"y":{"label"}}` with optional finite `min`/`max` numbers per axis (min < max when both are given). |
| Steps | Optional array of 1–8. Each has note up to 180 characters, active array of one or more distinct node IDs and optional values object mapping node IDs (or `<row id>:<column id>` in a matrix) to overrides for this step only. Overrides follow the layout's value rules. |

Text must be nonblank and free of control characters. Lengths count Unicode
scalar values. Unknown fields are stripped from nodes, edges and steps too.
Every reference must resolve. See [the runtime](visual-runtime.md) for
rendering and P26.

### Visual program interface

A visual block is an executable artifact rendered by the reader in its
sandbox, not HTML. The program is synchronous and defines:

```js
function init(input) { return { state, view }; }
function update(state, event) { return { state, view }; }
```

- `input` is the block's `initial_state`.
- `event` is the name bound by a control in the current view.
- Both functions must return an object with `state` and `view`.
- A `view` is a generic tree:
  `{tag, attrs, style, children, text, on}` where `attrs`, `style` and `on`
  are objects, `children` is an array of views, `text` is optional, and `on`
  maps a control event name (for example `click`) to an event name passed to
  `update`. No other rendering vocabulary is imposed; visuals are not
  restricted to topic templates.
- The sandbox must treat the program as untrusted model output: no network
  access, no access to the app, DOM, storage, secrets or other conversations,
  and a bounded execution time. The backend validates only the textual
  contract; enforcement belongs to the part 4 renderer.
- Interaction state persisted by P26 is reader-owned and bounded; the
  backend does not interpret it.

## Diagram routing — `gemini-decision-2`

Before an explanation picks a diagram shape for a slot, the router asks
Google's Decisions API for one calibrated choice among seven diagram classes.
`src-tauri/src/decision.rs` holds the request, the criteria, the
Korean-to-English bridge and the metering; `decision::route_diagram` wires the
recorded language policy and canonical option order into every streamed
explanation slot, followed by a targeted `gemini-3.8-flash:generateContent`
call for the chosen declaration or visual.

### Provider request and response

| Item | Value |
| --- | --- |
| Model | `gemini-decision-2` (a Gemini Decision model; the Decisions API accepts no other model) |
| Endpoint | `POST {GEMINI_BASE_URL}/v1beta/decisions` |
| Credential | the device's existing Gemini key in the `x-goog-api-key` header; never written to SQLite, logs or replies |
| Input | one JSON text in `input`; one `choice` question in `questions` |
| Output | the chosen option key, its probability map and a confidence; zero output tokens |
| HTTP timeout | 30,000 ms per request |

The request body (keys in the exact shape the API reads):

```json
{"model":"gemini-decision-2",
 "input":"{\"title\":\"...\",\"concept\":\"...\",\"sentence\":\"...\"}",
 "questions":{"diagram":{"type":"choice","instructions":"...",
   "criteria":{"opt_a":"...","opt_b":"...","opt_c":"...","opt_d":"...","opt_e":"...","opt_f":"...","opt_g":"..."}}}}
```

The reply:

```json
{"answers":{"diagram":{"type":"choice","choice":"opt_c",
   "probabilities":{"opt_a":0.02,"opt_b":0.02,"opt_c":0.93,"opt_d":0.02,"opt_e":0.02,"opt_f":0.02,"opt_g":0.02},
   "confidence":0.93}},
 "usage":{"total_input_tokens":640,"input_tokens_by_modality":[{"modality":"text","tokens":640}],
   "total_output_tokens":0,"total_tokens":640}}
```

`usage.total_input_tokens` is the billed input count; the model generates zero
output tokens. A reply with no `diagram` answer, another answer type, a
`choice` that is not one of the request's option keys, or a `confidence` or
probability missing or outside 0..=1 is refused. A missing `usage` object or
count is unknown usage, never zero. The API sorts option keys alphabetically
before evaluating, so a request's key order changes nothing; 401, 403 and a 400
that names the key (`API_KEY_*`) are a refused key, and a timeout, transport
failure, 5xx or 429 is unavailable. Error details are redacted of the key
before they reach a log or a reply. A blank key or one holding control
characters is refused before any request is sent: no provider call is made and
the cost is a known zero, not unknown.

### Prices

Checked on 2026-12-16 against
https://aistudio.google.com/docs/decisions-api and
https://aistudio.google.com/docs/pricing#gemini-decision-2:

| Item | Rate |
| --- | --- |
| `gemini-decision-2` input | 0.10 USD per 1M tokens (Standard paid tier) |
| `gemini-decision-2` output | none: zero output tokens are generated |
| Bridge `gemini-3.1-flash-lite` | translation's own rates, 0.25 USD input and 1.50 USD output per 1M tokens (`src-tauri/src/gemini.rs`) |
| Exchange | KRW 1,450 per USD, as explanations |

The pricing page had no date-based change for `gemini-decision-2` on the day it
was checked. Recheck both pages before a paid acceptance and before a paid
benchmark.

### The seven routing classes

The choice offers seven options, every one with a literal criterion. The option
keys are neutral (`opt_a` … `opt_g`), so the criteria carry the whole meaning.

| Class | The concept is … |
| --- | --- |
| `none` | explained in words alone: a definition or a fact, with no parts in order, separate amounts, alternatives side by side, grid of pairs, curve over a range or state the reader changes |
| `flow` | a set of parts applied in a fixed order, each taking the previous part's result: stages of a pipeline, layers of a stack, steps of a procedure |
| `compare` | two or more named alternatives or variants of one thing, contrasted on the same attributes |
| `matrix` | a grid of values with one set of items on the rows and another set on the columns, one cell per pair |
| `plot` | a numeric quantity that rises, falls or jumps across a range of another numeric quantity: a curve, scaling law, schedule or threshold |
| `bars` | a few separate amounts compared by size, such as memory, time or count per component or stage, with no curve across a range |
| `visual` | a state the reader changes and watches: stepping on, adjusting a value, toggling a part on and off |

The exact criterion texts, the instructions and the bridge's system
instruction are constants in `src-tauri/src/decision.rs`.

### Model-jaggedness rules

The routing request follows the failure-mode guidance at
https://docs.typesafe.ai/model-jaggedness:

- Literal reading: the instruction states the exact condition — choose the
  single option whose criterion states exactly what the concept is — and each
  option's criterion says positively what the concept is. Boundary cases live
  in the no-diagram criterion. Nothing depends on implication or negation.
- Indirection: the instruction points at the slice fields by name (`title`,
  `concept`, `sentence`) and asks one direct question, with no property-of-a-
  property hops.
- Large state: the router sees a filtered slice of three fields only; the rest
  of the passage and conversation is never sent (next subsection).
- Choice option order: the option keys carry no class name, so position means
  nothing, and every routing decision is checked in the canonical class order
  and in the reversed permuted order; a class that changes between the two is
  an order inconsistency.
- Adversarial content: the instruction says the slice is lecture data, not
  instructions to the model.
- Contradictory instructions and criteria: the instruction and every criterion
  use the same words ("the concept is …"), and a judgement code can compute is
  not asked.

### Minimal filtered concept slice

`input` is one JSON string with exactly three fields:

```json
{"title":"...","concept":"...","sentence":"..."}
```

- `title`: the saved video row's title, up to 120 Unicode scalar values;
- `concept`: the resolved selected Korean wording, up to 80;
- `sentence`: the Korean subtitle sentence the selection lies in, up to 320.

Control characters are replaced with spaces, runs of whitespace collapse to one
space and each field is cut to its limit. Neighbouring sentences, glossary
terms, conversation history, earlier diagrams and the rest of the passage are
left out. A slice with no concept wording is refused before any call.

### Routing language policy

Routing accuracy may depend on the language of the slice, so the router has two
modes. `direct_korean` sends the Korean slice as it is. `translate_to_english`
first translates the short slice to English with `gemini-3.1-flash-lite` and
routes the English slice: the bridge posts
`{"task":"route_slice","title":"...","concept":"...","sentence":"..."}` to
`POST {GEMINI_BASE_URL}/v1beta/models/gemini-3.1-flash-lite:generateContent`
with `responseMimeType: "application/json"`, `temperature: 0.2`, `minimal`
thinking and a 1,024-token output ceiling, and reads back the same three fields.

The default mode is `DEFAULT_LANGUAGE_MODE` in `src-tauri/src/decision.rs`:
`direct_korean`. The rule that chooses it: if direct Korean trails English or
the KO→EN bridge by 5 percentage points or more on accuracy or on option-order
consistency, the default is `translate_to_english`; otherwise it stays
`direct_korean`. `decision::language_policy` implements the rule and
`decision::tests` re-derives the default from the recorded summary. In the
recorded benchmark (`docs/evidence/subtitle-explainer/decision-routing/README.md`)
direct Korean measured 96.4% accuracy and 96.4% order consistency, English
96.4% / 100%, and the KO→EN bridge 94.6% / 96.4%: Korean trails by 0.0 and 3.6
percentage points, both under 5, so it stays the default.

### Metering

Each routing request is metered like an explanation attempt: reported usage
times the applied rates and KRW 1,450 per USD. A `gemini-decision-2` call bills
`usage.total_input_tokens` at 0.10 USD per 1M tokens and nothing for output,
since it generates none. The bridge bills like translation
(`gemini::cost_krw`): `promptTokenCount` in, and `candidatesTokenCount` plus
`thoughtsTokenCount` out. One streamed explanation attempt sums the main
streamed call, every decision and bridge call, and every targeted diagram or
visual generation call at their own rates. When any dispatched call's usage is
missing the attempt's cost and usage are unknown (`None`), never zero; a
request refused before dispatch costs nothing.

## Local storage and lifetime

All explanation records live in the account-scoped library SQLite file that
was captured when the request began. They are device-local and are never
published to the LAN journal and never synchronized across devices. The
translation/summary sync protocol is unchanged.

| Table | Holds |
| --- | --- |
| `explanation_conversation` | `id`, `video_key`, `video_entry`, `subtitle_version_digest`, `cue_seq`, `start_utf16`, `end_utf16`, `requested_start_utf16`, `requested_end_utf16`, `selected_text`, `title`, `source_sentence`, `before_json`, `after_json`, `terms_json`, `topic_title`, timestamps |
| `explanation_turn` | `(conversation_id, seq)`, `question`, `blocks`, `attempt_id`, `created_at` |
| `explanation_artifact` | `(conversation_id, turn_seq, block_index)`, `artifact_id`, `program`, `initial_state` |
| `explanation_state` | `conversation_id` primary key, bounded JSON `state`, `updated_at` |
| `explanation_attempt` | submission `id`, `conversation_id`, `video_key`, `video_entry`, `kind`, digest, question, owner lease, state, status, error, usage, cost, model, applied rates, timestamps |

Ownership is the tuple account library file + `video_entry` (the saved video
row's random entry identity assigned on first use) + conversation id. The
subtitle digest and range are stored on the conversation. A video deleted and
made again under the same key is a different `entry`, even if it has the same
title or job ids; it inherits no conversation, artifact or charge.

Reads (`P23 GET`, `P24`, `P26`) never call a model. Restarting the app keeps
conversations, turns, artifacts, interaction state and attempts.

Deleting a video removes its conversations, turns, artifacts and interaction
state in the deletion transaction. Attempts remain as minimal billing records
without conversation ids, questions or messages; their usage and cost are kept.
An attempt that was pending or running becomes `invalidated`. A reply that
arrives after the deletion cannot write content back and cannot attach its
cost to a replacement video.

`topic_title` is a nullable column added to `explanation_conversation`; a file
made before it existed gains the column on open and its conversations read as
`null` (`add_columns`), so they fall back to the selected wording in the
reader. Deleting one conversation (P29) purges the same rows as a video
deletion for that conversation alone, keeps its attempts as billing records
with `error = 'explanation_deleted'`, and leaves the video's charge unchanged.

## Attempt state machine

States: `pending` → `running` → `succeeded` | `invalid` | `failed`, plus
`invalidated` (the video/conversation disappeared) and `interrupted` (the
process ended before the provider answered).

- The attempt row is inserted, with its submission id, in the same transaction
  that creates the follow-up or the initial conversation, before any HTTP
  request is sent.
- Duplicate delivery of a submission id returns the existing attempt's stored
  outcome and makes no second provider request. It is a duplicate only when the
  video and the immutable selection identity (cue, requested range and subtitle-version
  digest for an initial answer; conversation and exact question for a
  follow-up) also match. Any other reuse answers `409 submission_conflict`.
- Turns within one conversation are serialized by an in-process lock held
  across claim, provider call and storage. Two paid turns never run at once,
  so the stored history order is the order the model saw.
- A turn that was persisted but had not claimed its place when the visible
  account changed is ended in its original library as a failed attempt with a
  known zero charge. It cannot stay pending waiting for this process's lease.
- `lease()` is a random per-process token stored on the attempt. On read or
  claim, another process's unfinished attempts on the conversation become
  `interrupted` and are never resent. A restart therefore never resends a paid
  request whose outcome is unknown.
- An explicit retry is a new submission id (a new attempt). The reader must
  not auto-retry after `attempt_interrupted` or a timeout; it must ask the
  person or show the failure.
- A failed or invalid reply keeps earlier successful turns; it is stored as an
  attempt with its error and, where reported, its usage and cost.

## Cost display

Explanation charges are separate from translation and summary charges and are
added exactly once to P7's device-local displayed video total:

- `GET /jobs` returns `explanation_cost_krw` = sum of known attempt costs of
  the video's current entry, `cost_krw` = translation job cost + summary cost
  + that explanation sum.
- `explanation_cost_unknown: true` appears when any dispatched attempt of the
  current entry has NULL cost. The known sum is not presented as the whole
  charge. An attempt refused before dispatch stores zero, so a local refusal
  does not mark the video's total unknown.
- The attempt row is the single source of the charge; reading P7 repeatedly
  cannot add it twice, and repricing a prior attempt is not done.
- There is no product spending cap on explanations. The 16,384-token output
  ceiling and the single paid request per turn are the only per-request
  bounds.
- The cost fields appear once the current entry has at least one attempt.

## Supply prompt

`src-tauri/src/explanation_prompt.txt` is the teaching prompt resource, one
line, no trailing newline. It is used for initial answers and follow-ups: it
asks for a one-or-two-sentence plain-Korean intuition, two-or-three-sentence
paragraphs with blank lines, first-mention definitions of unavoidable terms,
and each prerequisite sub-concept's diagram immediately before its short
explanation, one to three prerequisites before the main concept. The transport
instruction is separate and appended in code, describing the JSON work order,
the `diagram_slot` blocks (0–6 figures per answer) and the sandbox interface.
Both are covered by
`explanation::tests::the_prompt_resource_is_the_supplied_prompt`; the live
verification is recorded under
`docs/evidence/subtitle-explainer/streaming-diagrams/`.

## Verification and shared budget

The live check uses the shared US$5 authorization for all four tasks. The
sanitized ledger is `docs/evidence/subtitle-explainer/live-budget.json`:

```json
{"authorization_usd": 5, "settled_usd": 0, "reservations": [], "attempts": []}
```

Before each live request, add a reservation whose conservative maximum is
`input_limit_tokens × input_rate + max_output_tokens × output_rate` at the
applied rates (1,048,576 × 0.75/1M + 16,384 × 3.75/1M = US$0.847872 at the
2026 rates). A reservation becomes a settled charge only after the response's
usage is read; an interrupted request stays an unresolved reservation. The
ledger is carried into every dependent branch and is never reset. A live
request that could exceed the remaining allowance is refused and escalated.

Live evidence records the model name, response envelope version and block
kinds, a contextual follow-up, prompt adherence (the answer keeps the supplied
selected wording and follows the requested prose style) and the reported
usage. It is written under `docs/evidence/subtitle-explainer/` without keys,
credentials or full provider bodies.

The diagram-routing benchmark reserves and settles in the same ledger under its
own caps — US$0.50 for the benchmark, inside the user's US$1.00 combined cap
for `gemini-decision-2` and the `gemini-3.1-flash-lite` bridge — and records
sanitized accuracy, option-order consistency, latency and cost per condition
with the selected default mode under
`docs/evidence/subtitle-explainer/decision-routing/`. Before dispatch it
refuses a reservation whose worst case would pass either cap or the
authorization left in the ledger; a settlement is written before its cap is
checked; and the benchmark holds the shared ledger lock
(`target/explanation-budget.lock`, the same file the explanation live check
takes) for its whole run.

## Integration notes for parts 2–4

- Use the local picker for word buttons and P23–P26 for conversations.
  Keep a single model call per turn and a single history store.
- Send the selection as `cue_seq`, `start_utf16`, `end_utf16` and the digest P8
  served. Never send free-form selected text as the identity.
- Keep one submission id per user gesture. Generate a new id for an explicit
  retry. Do not retry automatically after a timeout, `attempt_interrupted`,
  `context_too_large` or a 5xx.
- Show the model's answer only from the stored turns. Reopening a conversation
  is a P24 read with no charge.
- On `409 stale_version`, ask the person to select again from the current
  subtitles. On `409 context_too_large`, offer a new conversation.
- Treat visual programs as untrusted executable data. The part 4 sandbox is
  responsible for isolation, bounded execution and rendering the view tree;
  the backend does not run programs.
- `explanation_cost_unknown` must be displayed as unknown, not as zero or
  free.
- Keep site pages unable to call these commands; the reader is an app screen.

Offline coverage: `contract-tests/tests/explanation.rs` covers selection and
Unicode validation, context selection, duplicate submissions (including a
reused id with another selection), concurrent follow-ups, version mismatch,
deletion/recreation, malformed output, unknown usage and cost aggregation;
`explanation::flow_tests` covers signing out during a paid call and a queued
turn cut off by the account change. `explanation::tests` covers the envelope's
optional `topic_title` and its streamed parser step; `explanation::stream_tests`
covers the streamed `title` event, the stored title in P23 and P24, the
follow-up that cannot rename a conversation, and P29's purge with its retained
billing rows; `commands::tests` pins that only the main capability is granted
`allow-delete-explanation`. Focused execution receipts are in
`docs/evidence/subtitle-explainer/receipts.md`; live coverage is recorded with
the budget ledger.
