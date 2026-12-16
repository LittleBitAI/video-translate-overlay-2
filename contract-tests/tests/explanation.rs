//! P23-P26, the subtitle explainer: an exact Korean selection resolved against
//! the served subtitle version, Gemini 3.8 Flash answering the supplied prompt
//! in envelope version 1, durable local conversations and follow-ups, and
//! explanation charges added to the video's displayed cost exactly once.

use serde_json::{json, Value};
use vto_contract_tests::*;

const TALK: &str = "https://lectures.example.org/talks/42";
const TITLE: &str = "Gradient descent in twelve seconds";
const LINES: [&str; 7] = [
    "Attention is a weighted sum.",
    "Each token builds a query and a key.",
    "The model keeps a value vector.",
    "We train the whole network with gradient descent.",
    "The batch holds twelve examples.",
    "A loss function measures the error.",
    "The transformer stacks many layers.",
];

const MODEL_38: &str = "gemini-3.8-flash";

fn new_app(gemini: GeminiOptions) -> App {
    App::new(Options { lines: LINES.iter().map(|s| s.to_string()).collect(), gemini, ..Default::default() })
}

/// A ready video on `app`, its key, and the subtitles P8 serves for it.
fn ready(app: &mut App) -> (String, Value) {
    ready_keyed(app, KEY)
}

/// [`ready`] with the given Gemini key saved as the device key.
fn ready_keyed(app: &mut App, key: &str) -> (String, Value) {
    let url = app.media.serve("/talks/42.wav", "audio/wav", speech_wav(15_000, &regular_spans(7, 500, 2_000, 1_500)));
    app.launch();
    app.set_key(key);
    let seen = app.run_job(TALK, Some(&url), TITLE, 15_000);
    let key = seen[0]["video_key"].as_str().expect("video_key").to_string();
    let subs = app.subtitles(TALK, &key);
    assert_eq!(subs.status, 200, "{subs:?}");
    (key, subs.body)
}

/// The UTF-16 offsets of `text[from_char..to_char]`.
fn range(text: &str, from_char: usize, to_char: usize) -> (i64, i64) {
    let byte = |n: usize| text.char_indices().nth(n).map(|(b, _)| b).unwrap_or(text.len());
    (text[..byte(from_char)].encode_utf16().count() as i64, text[..byte(to_char)].encode_utf16().count() as i64)
}

fn create(app: &mut App, key: &str, digest: &str, cue: i64, start: i64, end: i64, submission: &str) -> Resp {
    app.app_call(
        "POST",
        &format!("/videos/{key}/explanations"),
        json!({"subtitle_version_digest":digest,"cue_seq":cue,"start_utf16":start,"end_utf16":end,"submission_id":submission}),
    )
}

fn followup(app: &mut App, id: &str, message: &str, submission: &str) -> Resp {
    app.app_call("POST", &format!("/explanations/{id}/turns"), json!({"message":message,"submission_id":submission}))
}

fn get(app: &mut App, id: &str) -> Resp {
    app.app_call("GET", &format!("/explanations/{id}"), Value::Null)
}

fn explanation_calls(app: &App) -> Vec<GeminiCall> {
    app.gemini.task_calls().into_iter().filter(|c| matches!(c.task.as_deref(), Some("explain" | "explain_followup"))).collect()
}

fn translation_krw(app: &mut App) -> f64 {
    let (usd_in, usd_out, rate) = app.pricing();
    app.gemini
        .task_calls()
        .into_iter()
        .filter(|c| matches!(c.task.as_deref(), Some("glossary" | "translate")))
        .map(|c| (c.prompt_tokens as f64 * usd_in + c.output_tokens as f64 * usd_out) / 1e6 * rate)
        .sum()
}

fn explanation_krw(app: &mut App, _calls: &[GeminiCall]) -> f64 {
    let (usd_in, usd_out) = app.explanation_pricing();
    let rate = app.pricing().2;
    app.gemini
        .calls()
        .into_iter()
        .filter(|c| {
            c.path.contains(":streamGenerateContent")
                || c.path.contains("/v1beta/decisions")
                || matches!(c.task.as_deref(), Some("make_diagram") | Some("make_visual"))
        })
        .map(|c| {
            if c.path.contains("/v1beta/decisions") {
                c.prompt_tokens as f64 * 0.10 / 1e6 * rate
            } else {
                (c.prompt_tokens as f64 * usd_in + c.output_tokens as f64 * usd_out) / 1e6 * rate
            }
        })
        .sum()
}

const PROMPT: &str = include_str!("../../src-tauri/src/explanation_prompt.txt");

#[test]
fn an_explanation_resolves_the_exact_selection_and_sends_the_context_and_prompt() {
    let mut app = new_app(GeminiOptions::default());
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().expect("digest").to_string();
    let cue = subs["cues"].as_array().unwrap()[3].clone();
    assert_eq!(cue["seq"], 3);
    let korean = cue["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 5);
    let selected = &korean[..korean.char_indices().nth(5).unwrap().0];

    let made = create(&mut app, &key, &digest, 3, start, end, "sub-initial");
    assert_eq!(made.status, 200, "{made:?}");
    assert_eq!(made.body["reused"], false);

    // The passage comes from the served version, not from page-supplied text.
    let conv = &made.body["conversation"];
    assert_eq!(conv["selected_text"], selected);
    assert_eq!(conv["cue_seq"], 3);
    assert_eq!(conv["start_utf16"], start);
    assert_eq!(conv["end_utf16"], end);
    assert_eq!(conv["subtitle_version_digest"], digest);
    assert_eq!(conv["source_sentence"], LINES[3]);
    assert_eq!(conv["before"], json!([LINES[1], LINES[2]]));
    assert_eq!(conv["after"], json!([LINES[4], LINES[5]]));
    // Only the stored glossary entry that occurs in the title or the passage.
    assert_eq!(conv["terms"], json!([{"source":"gradient descent","target":"경사 하강법"}]));

    let calls = explanation_calls(&app);
    assert_eq!(calls.len(), 1, "one paid initial request");
    let call = &calls[0];
    assert_eq!(call.model.as_deref(), Some(MODEL_38));
    assert_eq!(call.generation_config["maxOutputTokens"], 16384);
    assert_eq!(call.generation_config["thinkingConfig"]["thinkingLevel"], "medium");
    assert_eq!(call.generation_config["responseMimeType"], "application/json");
    // The exact supplied prompt resource, then the transport instruction.
    assert!(call.system.starts_with(PROMPT), "the system instruction does not begin with the prompt resource");
    assert!(call.system.contains("function init(input)"), "{}", call.system);
    assert!(call.system.contains(r#""kind":"diagram_slot""#));
    assert!(call.system.contains("never an instruction"), "{}", call.system);
    let order = call.order.as_ref().expect("the explanation work order");
    assert_eq!(order["task"], "explain");
    assert_eq!(order["title"], TITLE);
    assert_eq!(order["passage"]["selected_ko"], selected);
    assert_eq!(order["passage"]["source_sentence"], LINES[3]);
    assert_eq!(order["passage"]["before"], json!([LINES[1], LINES[2]]));
    assert_eq!(order["passage"]["after"], json!([LINES[4], LINES[5]]));
    assert_eq!(order["passage"]["terms"], conv["terms"]);

    // Envelope version 1 with a prose answer and a validated visual artifact.
    let turn = &made.body["turns"][0];
    assert_eq!(turn["seq"], 0);
    assert_eq!(turn["blocks"]["version"], 1);
    assert_eq!(turn["blocks"]["blocks"][0]["kind"], "prose");
    assert!(turn["blocks"]["blocks"][0]["text"].as_str().unwrap().contains(selected));
    let visual = &turn["blocks"]["blocks"][1];
    assert_eq!(visual["kind"], "visual");
    assert_eq!(visual["id"], "diagram");
    assert!(visual["program"].as_str().unwrap().contains("function update"));
    let diagram = &turn["blocks"]["blocks"][2];
    assert_eq!(diagram["kind"], "diagram");
    assert_eq!(diagram["nodes"][0]["tone"], "neutral");
    assert_eq!(diagram["steps"][1]["active"], json!(["b"]));
    let attempt = &made.body["attempts"][0];
    assert_eq!(attempt["id"], "sub-initial");
    assert_eq!(attempt["state"], "succeeded");
    assert_eq!(attempt["model"], MODEL_38);
    assert!(attempt["input_amount"].as_i64().unwrap() > 0);
    assert!(attempt["cost_krw"].as_f64().unwrap() > 0.0);

    // Interaction state is bounded, stored and cleared by null.
    let state = json!({"diagram": {"step": 2}, "0:stages": {"step": 1}});
    let saved = app.app_call("PUT", &format!("/explanations/{}/visual-state", conv["id"].as_str().unwrap()), json!({"state": state.clone()}));
    assert_eq!(saved.status, 200, "{saved:?}");
    assert_eq!(get(&mut app, conv["id"].as_str().unwrap()).body["visual_state"], state);

    // Reading, listing and a restart invoke no model and keep every record.
    let before = explanation_calls(&app).len();
    let read = get(&mut app, conv["id"].as_str().unwrap());
    assert_eq!((read.status, &read.body["turns"]), (200, &made.body["turns"]));
    let list = app.app_call("GET", &format!("/videos/{key}/explanations"), Value::Null);
    assert_eq!(list.status, 200);
    assert_eq!(list.body["conversations"][0]["id"], conv["id"]);
    assert_eq!(list.body["conversations"][0]["turns"], 1);
    app.restart();
    let again = get(&mut app, conv["id"].as_str().unwrap());
    assert_eq!((again.status, &again.body["turns"], &again.body["visual_state"]), (200, &made.body["turns"], &state));
    assert_eq!(explanation_calls(&app).len(), before, "a stored conversation invoked the model");
}

#[test]
fn a_range_that_is_not_exact_utf16_or_a_stale_version_never_reaches_the_model() {
    let mut app = new_app(GeminiOptions::default());
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 5);

    for (name, body) in [
        ("negative start", json!({"subtitle_version_digest":digest,"cue_seq":3,"start_utf16":-1,"end_utf16":end,"submission_id":"bad-0"})),
        ("out of bounds", json!({"subtitle_version_digest":digest,"cue_seq":3,"start_utf16":start,"end_utf16":end + 10_000,"submission_id":"bad-1"})),
        ("inverted", json!({"subtitle_version_digest":digest,"cue_seq":3,"start_utf16":end,"end_utf16":start,"submission_id":"bad-2"})),
        ("empty", json!({"subtitle_version_digest":digest,"cue_seq":3,"start_utf16":start,"end_utf16":start,"submission_id":"bad-3"})),
        ("no such cue", json!({"subtitle_version_digest":digest,"cue_seq":99,"start_utf16":0,"end_utf16":1,"submission_id":"bad-4"})),
        ("malformed digest", json!({"subtitle_version_digest":"nope","cue_seq":3,"start_utf16":start,"end_utf16":end,"submission_id":"bad-5"})),
        ("stale version", json!({"subtitle_version_digest":"0".repeat(64),"cue_seq":3,"start_utf16":start,"end_utf16":end,"submission_id":"bad-6"})),
    ] {
        let r = app.app_call("POST", &format!("/videos/{key}/explanations"), body);
        let expected = match name {
            "malformed digest" => (400, Some("bad_version")),
            "stale version" => (409, Some("stale_version")),
            _ => (400, Some("bad_range")),
        };
        assert_eq!((r.status, r.body["error"].as_str()), expected, "{name}: {r:?}");
    }
    assert_eq!(explanation_calls(&app).len(), 0, "a refused selection or version was sent to the model");

    // A surrogate pair in the saved Korean cannot be split by UTF-16 offsets.
    let mut emoji = App::new(Options { lines: vec!["A face 😀 marks this token.".into()], ..Default::default() });
    let url = emoji.media.serve("/emoji.wav", "audio/wav", speech_wav(5_000, &[(500, 3_000)]));
    emoji.launch();
    emoji.set_key(KEY);
    let seen = emoji.run_job(TALK, Some(&url), TITLE, 5_000);
    let ekey = seen[0]["video_key"].as_str().unwrap().to_string();
    let subs = emoji.subtitles(TALK, &ekey);
    let edigest = subs.body["subtitle_version_digest"].as_str().unwrap().to_string();
    let ekorean = subs.body["cues"][0]["text_ko"].as_str().unwrap();
    let at = ekorean.find('😀').expect("the emoji survives into the saved Korean");
    let split = ekorean[..at].encode_utf16().count() as i64;
    for (start, end) in [(split, split + 1), (split + 1, split + 2), (split - 1, split)] {
        let bad = create(&mut emoji, &ekey, &edigest, 0, start, end, "split");
        assert_eq!((bad.status, bad.body["error"].as_str()), (400, Some("bad_range")), "{bad:?}");
    }
    let whole = create(&mut emoji, &ekey, &edigest, 0, split, split + 2, "whole");
    assert_eq!(whole.status, 200, "{whole:?}");
    assert_eq!(whole.body["conversation"]["selected_text"], "😀");
    assert_eq!(explanation_calls(&emoji).len(), 1);
}

#[test]
fn local_chips_and_saved_explanations_resolve_the_same_utf16_suffix() {
    let mut lines = LINES.map(String::from);
    lines[3] = "😀 softmax(x)를 블록을 창발적 속성입니다.".into();
    let mut app = App::new(Options { lines: lines.to_vec(), ..Default::default() });
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap();
    let cue = subs["cues"][3]["text_ko"].as_str().unwrap();
    let path = "/subtitles/tokenize";
    assert_eq!(app.call(TALK, "POST", path, json!({"text":cue})).status, 403);
    for text in ["".to_string(), "가".repeat(22_000)] {
        let bad = app.app_call("POST", path, json!({"text":text}));
        assert_eq!((bad.status, bad.body["error"].as_str()), (400, Some("bad_subtitle")));
    }
    let chips = app.app_call("POST", path, json!({"text":cue}));
    assert_eq!(chips.status, 200, "{chips:?}");
    let utf16: Vec<_> = cue.encode_utf16().collect();
    let tokens = chips.body["tokens"].as_array().unwrap();
    for chip in tokens {
        let start = chip["start_utf16"].as_u64().unwrap() as usize;
        let end = chip["end_utf16"].as_u64().unwrap() as usize;
        assert_eq!(chip["text"], String::from_utf16(&utf16[start..end]).unwrap());
    }
    let tail = &tokens[tokens.len() - 3..];
    assert_eq!(tail.iter().map(|t| t["text"].as_str().unwrap()).collect::<Vec<_>>(), ["블록", "창발적", "속성"]);
    assert!(explanation_calls(&app).is_empty());

    let function = &tokens[tokens.len() - 4];
    assert_eq!(function["text"], "softmax(x)");
    let left = function["start_utf16"].as_i64().unwrap();
    let right = function["end_utf16"].as_i64().unwrap();
    let answer = create(&mut app, &key, digest, 3, left, right + 1, "function");
    let saved = &answer.body["conversation"];
    assert_eq!(saved["selected_text"], function["text"]);
    assert_eq!(saved["end_utf16"], right);
    assert_eq!(explanation_calls(&app)[0].order.as_ref().unwrap()["passage"]["selected_ko"], function["text"]);

    let start = tail[0]["start_utf16"].as_i64().unwrap();
    let block = create(&mut app, &key, digest, 3, start, start + 3, "particle");
    assert_eq!(block.body["conversation"]["selected_text"], "블록");
    let end = utf16.len() as i64;
    let resolved = tail[2]["end_utf16"].as_i64().unwrap();
    let first = create(&mut app, &key, digest, 3, start, end, "trim");
    assert_eq!(first.status, 200, "{first:?}");
    let conv = &first.body["conversation"];
    assert_eq!(conv["selected_text"], "블록을 창발적 속성");
    assert_eq!(conv["start_utf16"], start);
    assert_eq!(conv["end_utf16"], resolved);
    assert!(conv.get("requested_start_utf16").is_none() && conv.get("requested_end_utf16").is_none());
    assert_eq!(explanation_calls(&app)[2].order.as_ref().unwrap()["passage"]["selected_ko"], conv["selected_text"]);

    app.restart();
    let retry = create(&mut app, &key, digest, 3, start, end, "trim");
    assert_eq!((retry.status, &retry.body["reused"], &retry.body["conversation"]), (200, &json!(true), conv));
    assert_eq!(get(&mut app, conv["id"].as_str().unwrap()).body["conversation"], *conv);
    let list = app.app_call("GET", &format!("/videos/{key}/explanations"), Value::Null);
    let saved = list.body["conversations"].as_array().unwrap().iter().find(|c| c["id"] == conv["id"]).unwrap();
    assert_eq!(saved["end_utf16"], resolved);
    for other in [resolved, end - 1] {
        let conflict = create(&mut app, &key, digest, 3, start, other, "trim");
        assert_eq!((conflict.status, conflict.body["error"].as_str()), (409, Some("submission_conflict")));
    }
    assert_eq!(explanation_calls(&app).len(), 3);
}

#[test]
fn a_duplicate_submission_returns_the_first_answer_without_another_request() {
    let mut app = new_app(GeminiOptions::default());
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);

    let first = create(&mut app, &key, &digest, 3, start, end, "same-id");
    assert_eq!(first.status, 200, "{first:?}");
    let again = create(&mut app, &key, &digest, 3, start, end, "same-id");
    assert_eq!((again.status, &again.body["conversation"]["id"], &again.body["reused"]), (200, &first.body["conversation"]["id"], &json!(true)), "{again:?}");
    assert_eq!(explanation_calls(&app).len(), 1, "a duplicate initial submission was sent twice");

    // The submission id names one passage: the same id with another range,
    // cue or subtitle version is a different request, not a duplicate delivery.
    let other_digest = "f".repeat(64);
    for (label, digest, cue, start, end) in [
        ("another range", digest.as_str(), 3, start + 1, end),
        ("another cue", digest.as_str(), 4, start, end),
        ("another version", other_digest.as_str(), 3, start, end),
    ] {
        let conflicted = create(&mut app, &key, digest, cue, start, end, "same-id");
        assert_eq!((conflicted.status, conflicted.body["error"].as_str()), (409, Some("submission_conflict")), "{label}: {conflicted:?}");
    }
    assert_eq!(explanation_calls(&app).len(), 1, "a conflicting submission id reached the model");

    // The same id cannot name a different question; a fresh id is the explicit retry.
    let id = first.body["conversation"]["id"].as_str().unwrap();
    let conflict = followup(&mut app, id, "다른 질문입니다.", "same-id");
    assert_eq!((conflict.status, conflict.body["error"].as_str()), (409, Some("submission_conflict")), "{conflict:?}");
    let asked = followup(&mut app, id, "왜 그런가요?", "turn-1");
    assert_eq!(asked.status, 200, "{asked:?}");
    let repeated = followup(&mut app, id, "왜 그런가요?", "turn-1");
    assert_eq!((repeated.status, &repeated.body["reused"]), (200, &json!(true)), "{repeated:?}");
    assert_eq!(explanation_calls(&app).len(), 2, "a duplicate turn was sent twice");
    let retried = followup(&mut app, id, "왜 그런가요?", "turn-1-retry");
    assert_eq!(retried.status, 200, "{retried:?}");
    assert_eq!(retried.body["turns"].as_array().unwrap().len(), 3);
    assert_eq!(explanation_calls(&app).len(), 3, "the explicit retry did not make a new attempt");
}

#[test]
fn concurrent_followups_are_serialized_and_each_sees_the_stored_history() {
    let mut app = new_app(GeminiOptions { delay_ms: 300, ..Default::default() });
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);
    let made = create(&mut app, &key, &digest, 3, start, end, "initial");
    assert_eq!(made.status, 200, "{made:?}");
    let id = made.body["conversation"]["id"].as_str().unwrap().to_string();

    app.gemini.reset_peak();
    let a = app.start_app_call("POST", &format!("/explanations/{id}/turns"), json!({"message":"첫 질문입니다.","submission_id":"turn-a"}));
    let b = app.start_app_call("POST", &format!("/explanations/{id}/turns"), json!({"message":"둘째 질문입니다.","submission_id":"turn-b"}));
    let (ra, rb) = (app.await_call(a), app.await_call(b));
    assert_eq!((ra.status, rb.status), (200, 200), "{ra:?} {rb:?}");
    assert_eq!(app.gemini.most_in_flight(), 1, "two paid turns of one conversation ran at once");

    let read = get(&mut app, &id);
    assert_eq!(read.status, 200);
    let turns = read.body["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 3);
    let asked: Vec<&str> = turns[1..].iter().map(|t| t["question"].as_str().unwrap()).collect();
    assert!(asked.contains(&"첫 질문입니다.") && asked.contains(&"둘째 질문입니다."), "{asked:?}");
    assert_eq!(read.body["attempts"].as_array().unwrap().len(), 3);

    // The second provider request carries the first stored question and answer
    // in order, after the fixed passage and the selected wording. Which
    // question was dispatched first depends on the lock order, so the history
    // is compared with the stored order, not with the order the test sent them.
    let calls = explanation_calls(&app);
    assert_eq!(calls.len(), 3);
    let second = calls.last().unwrap();
    let first_question = turns[1]["question"].as_str().unwrap();
    let first_answer = turns[1]["blocks"]["blocks"][0]["text"].as_str().unwrap();
    assert!(second.body.contains(first_question), "the earlier question is missing from the follow-up request");
    assert!(second.body.contains(first_answer), "the earlier answer is missing from the follow-up request");
    let history = second.order.as_ref().unwrap()["conversation"].as_array().unwrap();
    let texts: Vec<&str> = history.iter().filter_map(|m| m["text"].as_str()).collect();
    assert_eq!(texts[0], made.body["conversation"]["selected_text"].as_str().unwrap());
    assert_eq!(texts[1], first_question, "{history:?}");
    assert_eq!(history.len(), 4, "passage question, follow-up question, and two answer turns");
    for block in history.iter().filter_map(|m| m["blocks"].as_array()) {
        for b in block {
            if b["kind"] == "visual" {
                assert!(b.get("program").is_none(), "an unasked visual program was sent: {b}");
            }
        }
    }
}

#[test]
fn a_malformed_reply_keeps_the_earlier_answer_and_is_metred() {
    let mut app = new_app(GeminiOptions { explanation_fault: Some("followup_bad_envelope"), ..Default::default() });
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);
    let made = create(&mut app, &key, &digest, 3, start, end, "initial");
    assert_eq!(made.status, 200, "{made:?}");
    let id = made.body["conversation"]["id"].as_str().unwrap();

    let bad = followup(&mut app, id, "이어서 설명해 주세요.", "bad-turn");
    assert_eq!((bad.status, bad.body["error"].as_str()), (502, Some("explanation_invalid")), "{bad:?}");
    let read = get(&mut app, id);
    assert_eq!(read.body["turns"], made.body["turns"], "a rejected reply replaced the earlier answer");
    let attempts = read.body["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 2);
    assert_eq!(attempts[1]["state"], "invalid");
    assert!(attempts[1]["input_amount"].as_i64().unwrap() > 0, "the billed reply's usage was dropped");
    assert!(attempts[1]["cost_krw"].as_f64().unwrap() > 0.0, "the billed reply was not metered");

    let calls = explanation_calls(&app);
    assert_eq!(calls.len(), 2);
    let billed = explanation_krw(&mut app, &calls);
    let job = app.job(TALK).body;
    assert!((job["explanation_cost_krw"].as_f64().unwrap() - billed).abs() <= 1e-6, "{job}");
    assert!((job["cost_krw"].as_f64().unwrap() - (translation_krw(&mut app) + billed)).abs() <= 0.01, "{job}");

    // A provider that is gone keeps the stored answer too, and its unknown
    // usage is reported rather than treated as free.
    app.gemini.stop();
    let failed = followup(&mut app, id, "계속 설명해 주세요.", "unreachable");
    assert_eq!((failed.status, failed.body["error"].as_str()), (503, Some("explanation_unavailable")), "{failed:?}");
    let read = get(&mut app, id);
    assert_eq!(read.body["turns"], made.body["turns"]);
    let attempt = &read.body["attempts"].as_array().unwrap()[2];
    assert_eq!(attempt["state"], "failed");
    assert!(attempt["input_amount"].is_null() && attempt["cost_krw"].is_null(), "{attempt}");
    let job = app.job(TALK).body;
    assert_eq!(job["explanation_cost_unknown"], true, "{job}");
}

#[test]
fn missing_usage_is_recorded_as_unknown_not_as_zero() {
    // No usageMetadata at all, or only the prompt count: neither is a complete
    // usage record, so neither may become a zero charge.
    for usage in ["missing", "partial"] {
        let mut app = new_app(GeminiOptions { explanation_usage: Some(usage), ..Default::default() });
        let (key, subs) = ready(&mut app);
        let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
        let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
        let (start, end) = range(korean, 0, 2);
        let made = create(&mut app, &key, &digest, 3, start, end, "usage-unknown");
        assert_eq!(made.status, 200, "{usage}: {made:?}");
        let attempt = &made.body["attempts"][0];
        assert_eq!(attempt["state"], "succeeded", "{usage}");
        assert!(attempt["input_amount"].is_null(), "{usage}: {attempt}");
        assert!(attempt["output_amount"].is_null(), "{usage}: {attempt}");
        assert!(attempt["cost_krw"].is_null(), "{usage}: missing usage became a zero charge: {attempt}");
        let job = app.job(TALK).body;
        assert_eq!(job["explanation_cost_krw"], 0.0, "{usage}: {job}");
        assert_eq!(job["explanation_cost_unknown"], true, "{usage}: {job}");
        assert!((job["cost_krw"].as_f64().unwrap() - translation_krw(&mut app)).abs() <= 0.01, "{usage}: {job}");
    }
}

#[test]
fn explanation_cost_is_added_to_the_shown_video_cost_exactly_once() {
    let mut app = new_app(GeminiOptions::default());
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);
    let made = create(&mut app, &key, &digest, 3, start, end, "cost-1");
    assert_eq!(made.status, 200, "{made:?}");
    let id = made.body["conversation"]["id"].as_str().unwrap();
    assert_eq!(followup(&mut app, id, "예시를 들어 주세요.", "cost-2").status, 200);

    let calls = explanation_calls(&app);
    assert_eq!(calls.len(), 2);
    let explained = explanation_krw(&mut app, &calls);
    let translated = translation_krw(&mut app);
    let first = app.job(TALK).body;
    assert!((first["explanation_cost_krw"].as_f64().unwrap() - explained).abs() <= 1e-6, "{first}");
    assert!((first["cost_krw"].as_f64().unwrap() - (translated + explained)).abs() <= 0.01, "{first}");
    assert_eq!(first["explanation_cost_unknown"], false);
    // Reading the job again does not add anything a second time.
    let second = app.job(TALK).body;
    assert_eq!(second["cost_krw"], first["cost_krw"]);
    assert_eq!(second["explanation_cost_krw"], first["explanation_cost_krw"]);
}

#[test]
fn a_restart_interrupts_an_unfinished_attempt_and_never_resends_it() {
    let mut app = new_app(GeminiOptions { delay_ms: 1_500, ..Default::default() });
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);
    let _call = app.start_app_call(
        "POST",
        &format!("/videos/{key}/explanations"),
        json!({"subtitle_version_digest":digest,"cue_seq":3,"start_utf16":start,"end_utf16":end,"submission_id":"interrupted"}),
    );
    // Wait until the provider request is out, then kill the process as the OS would.
    let end_wait = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while explanation_calls(&app).is_empty() {
        assert!(std::time::Instant::now() < end_wait, "the provider request never left");
        sleep_ms(10);
    }
    app.restart();

    let list = app.app_call("GET", &format!("/videos/{key}/explanations"), Value::Null);
    assert_eq!(list.status, 200, "{list:?}");
    let id = list.body["conversations"][0]["id"].as_str().expect("the conversation was created before dispatch").to_string();
    let read = get(&mut app, &id);
    assert_eq!(read.status, 200);
    assert_eq!(read.body["attempts"][0]["state"], "interrupted", "{}", read.body);
    assert_eq!(read.body["turns"], json!([]));
    let calls = explanation_calls(&app).len();
    assert_eq!(calls, 1);

    // The duplicate is not resent; a fresh submission id is the explicit retry.
    let again = create(&mut app, &key, &digest, 3, start, end, "interrupted");
    assert_eq!((again.status, again.body["error"].as_str()), (409, Some("attempt_interrupted")), "{again:?}");
    assert_eq!(explanation_calls(&app).len(), calls);
}

#[test]
fn deleting_during_the_call_drops_the_answer_and_recreation_starts_empty() {
    let mut app = new_app(GeminiOptions { delay_ms: 1_500, ..Default::default() });
    let (key, subs) = ready(&mut app);
    let digest = subs["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);
    let call = app.start_app_call(
        "POST",
        &format!("/videos/{key}/explanations"),
        json!({"subtitle_version_digest":digest,"cue_seq":3,"start_utf16":start,"end_utf16":end,"submission_id":"late"}),
    );
    let end_wait = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while explanation_calls(&app).is_empty() {
        assert!(std::time::Instant::now() < end_wait, "the provider request never left");
        sleep_ms(10);
    }
    let list = app.app_call("GET", &format!("/videos/{key}/explanations"), Value::Null);
    let id = list.body["conversations"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(app.app_call("POST", "/library/data", json!({"action":"delete_video","video_key":key,"title":TITLE,"confirmed":true})).status, 200);
    let late = app.await_call(call);
    assert_eq!((late.status, late.body["error"].as_str()), (410, Some("video_deleted")), "{late:?}");
    assert_eq!(get(&mut app, &id).status, 404, "a deleted conversation was resurrected");

    // The same key, made again with explicit consent, is another entry with no history.
    let token = app.job(TALK).body["deletion_token"].clone();
    assert!(token.is_string(), "{token}");
    let url = app.media.url("/talks/42.wav");
    let recreated = app.app_call("POST", "/jobs", json!({"page_url":TALK,"duration_ms":15_000,"media_url":url,"title":TITLE,"deletion_token":token}));
    assert_eq!(recreated.status, 200, "{recreated:?}");
    app.wait_ready(TALK);
    let list = app.app_call("GET", &format!("/videos/{key}/explanations"), Value::Null);
    assert_eq!(list.body["conversations"], json!([]), "{list:?}");
    let job = app.job(TALK).body;
    assert!(job.get("explanation_cost_krw").is_none(), "the replacement video inherited an explanation attempt: {job}");
    assert_eq!(get(&mut app, &id).status, 404);
}

#[test]
fn aq_keys_explain_with_decisions_and_generation_on_the_developer_api_paths() {
    let mut app = new_app(GeminiOptions::default());
    let (key, subs) = ready_keyed(&mut app, AQ_KEY);
    let digest = subs["subtitle_version_digest"].as_str().expect("digest").to_string();
    let korean = subs["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);

    let made = create(&mut app, &key, &digest, 3, start, end, "aq-initial");
    assert_eq!(made.status, 200, "{made:?}");
    // The Decisions API routed the slots and the targeted generation drew the
    // blocks, exactly as for an AIza key.
    let blocks = made.body["turns"][0]["blocks"]["blocks"].as_array().unwrap();
    assert!(blocks.iter().any(|b| b["kind"] == "prose"), "{blocks:?}");
    assert!(blocks.iter().any(|b| b["kind"] == "diagram"), "{blocks:?}");
    assert!(blocks.iter().any(|b| b["kind"] == "visual"), "{blocks:?}");
    let attempt = &made.body["attempts"][0];
    assert_eq!(attempt["state"], "succeeded", "{attempt}");
    assert!(attempt["input_amount"].as_i64().unwrap() > 0, "{attempt}");
    assert!(attempt["cost_krw"].as_f64().unwrap() > 0.0, "{attempt}");

    let calls = app.gemini.calls();
    assert!(calls.iter().all(|c| c.api_key.as_deref() == Some(AQ_KEY)), "an explanation call dropped the key header");
    assert!(
        calls.iter().all(|c| c.path.starts_with("/v1beta/")),
        "an AQ key left the Developer API: {:?}",
        calls.iter().map(|c| &c.path).collect::<Vec<_>>()
    );
    let stream = calls.iter().find(|c| c.path.contains(":streamGenerateContent")).expect("no streamed explanation");
    assert_eq!(stream.model.as_deref(), Some(MODEL_38));
    assert_eq!(stream.path, format!("/v1beta/models/{MODEL_38}:streamGenerateContent?alt=sse"));
    let decision = calls.iter().find(|c| c.path == "/v1beta/decisions").expect("the slot was not routed through the Decisions API");
    assert_eq!(decision.model.as_deref(), Some("gemini-decision-2"));
    let diagram = calls.iter().find(|c| c.task.as_deref() == Some("make_diagram")).expect("no targeted diagram call");
    assert_eq!(diagram.path, format!("/v1beta/models/{MODEL_38}:generateContent"));
    let visual = calls.iter().find(|c| c.task.as_deref() == Some("make_visual")).expect("no targeted visual call");
    assert_eq!(visual.path, format!("/v1beta/models/{MODEL_38}:generateContent"));
    assert!(!contains(&app.logs(), AQ_KEY.as_bytes()), "the AQ key reached stdout/stderr");
    assert!(app.data_files_containing(AQ_KEY.as_bytes()).is_empty(), "the AQ key is in the data folder");
}

#[test]
fn explanations_need_a_ready_keyed_video_and_stay_off_the_video_site() {
    let mut app = new_app(GeminiOptions::default());
    let url = app.media.serve("/talks/42.wav", "audio/wav", speech_wav(15_000, &regular_spans(7, 500, 2_000, 1_500)));
    app.launch();
    app.set_key(KEY);
    let made = app.create_job(TALK, Some(&url), TITLE, 15_000);
    assert_eq!(made.status, 200, "{made:?}");
    let key = made.body["video_key"].as_str().unwrap().to_string();
    let early = create(&mut app, &key, &"0".repeat(64), 0, 0, 1, "early");
    assert_eq!((early.status, early.body["error"].as_str()), (409, Some("not_ready")), "{early:?}");
    app.wait_ready(TALK);
    let subs = app.subtitles(TALK, &key);
    let digest = subs.body["subtitle_version_digest"].as_str().unwrap().to_string();
    let korean = subs.body["cues"][3]["text_ko"].as_str().unwrap();
    let (start, end) = range(korean, 0, 2);

    let site = app.call(TALK, "POST", &format!("/videos/{key}/explanations"),
        json!({"subtitle_version_digest":digest,"cue_seq":3,"start_utf16":start,"end_utf16":end,"submission_id":"site"}));
    assert_eq!(site.status, 403, "a video site could spend the key: {site:?}");
    assert!(explanation_calls(&app).is_empty());

    app.app_call("DELETE", "/settings/api-key", Value::Null);
    let no_key = create(&mut app, &key, &digest, 3, start, end, "no-key");
    assert_eq!((no_key.status, no_key.body["error"].as_str()), (428, Some("no_key")), "{no_key:?}");
    assert!(explanation_calls(&app).is_empty());
    // Refused before dispatch: nothing was sent, so the charge is known zero,
    // not an unknown one that would make the video's total look uncertain.
    let job = app.job(TALK).body;
    assert_eq!(job["explanation_cost_krw"], 0.0, "{job}");
    assert_eq!(job["explanation_cost_unknown"], false, "a request refused before dispatch was counted as unknown: {job}");
    let read = get(&mut app, "0123456789abcdef0123456789abcdef");
    assert_eq!(read.status, 404);
}
