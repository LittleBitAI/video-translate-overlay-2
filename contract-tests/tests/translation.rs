//! Translation with Gemini: the model used, the cost (metered, never a stop) and the glossary.

use vto_contract_tests::*;
use serde_json::{json, Value};

const TALK: &str = "https://lectures.example.org/talks/42";

#[test]
fn vertex_aq_keys_translate_on_the_vertex_publisher_model_path() {
    let mut app = App::new(Options::default());
    let url = app.media.serve("/talks/aq.wav", "audio/wav", speech_wav(12_000, &regular_spans(4, 500, 3_000, 2_000)));
    app.launch();
    app.set_key(AQ_KEY);
    let seen = app.run_job(TALK, Some(&url), "Transformers in twelve seconds", 12_000);
    let video_key = seen[0]["video_key"].as_str().unwrap().to_string();
    let cues = cues(&app.subtitles(TALK, &video_key));
    assert!(!cues.is_empty());
    for c in &cues {
        assert!(has_hangul(c["text_ko"].as_str().unwrap_or("")), "cue without Korean text: {c}");
    }

    let calls = app.gemini.generate_calls();
    assert!(calls.iter().any(|c| c.task.as_deref() == Some("translate")), "no translate request reached the fixture");
    for c in &calls {
        assert_eq!(c.model.as_deref(), Some(MODEL), "Gemini was asked for another model: {}", c.path);
        assert_eq!(c.path, format!("/v1/publishers/google/models/{MODEL}:generateContent"), "{c:?}");
        assert_eq!(c.api_key.as_deref(), Some(AQ_KEY));
    }
    let probe = app.gemini.calls().into_iter().find(|c| c.path.ends_with(":countTokens")).expect("no countTokens probe");
    assert_eq!(probe.path, format!("/v1/publishers/google/models/{MODEL}:countTokens"));
    assert!(app.gemini.calls().iter().all(|c| !c.path.contains("/v1beta/models")), "an AQ key used the Developer API path");
    assert!(!contains(&app.logs(), AQ_KEY.as_bytes()), "the AQ key reached stdout/stderr");
    assert!(app.data_files_containing(AQ_KEY.as_bytes()).is_empty(), "the AQ key is in the data folder");
}

#[test]
fn test_translation_makes_korean_cues() {
    let mut app = App::new(Options { gemini: GeminiOptions { delay_ms: 300, ..Default::default() }, ..Options::default() });
    let url = app.media.serve("/talks/42.wav", "audio/wav", speech_wav(12_000, &regular_spans(4, 500, 3_000, 2_000)));
    app.launch();
    app.set_key(KEY);
    let seen = app.run_job(TALK, Some(&url), "Transformers in twelve seconds", 12_000);
    let order = stages(&seen);
    let t = order.iter().position(|s| s == "translating");
    let r = order.iter().position(|s| s == "ready");
    assert!(matches!((t, r), (Some(t), Some(r)) if t < r), "not translating then ready: {order:?}");

    let video_key = seen[0]["video_key"].as_str().unwrap().to_string();
    let cues = cues(&app.subtitles(TALK, &video_key));
    assert!(!cues.is_empty());
    for c in &cues {
        let ko = c["text_ko"].as_str().unwrap_or("");
        assert!(has_hangul(ko), "cue without Korean text: {c}");
    }
    let calls = app.gemini.generate_calls();
    assert!(calls.iter().any(|c| c.task.as_deref() == Some("translate")), "no translate request reached Gemini");
    for c in &calls {
        assert_eq!(c.model.as_deref(), Some(MODEL), "Gemini was asked for another model: {}", c.path);
    }
}

#[test]
fn test_one_hour_lecture_costs_under_budget() {
    let lines: Vec<String> = (0..10)
        .map(|i| {
            format!(
                "Part {i}: in this section we discuss how attention heads in a transformer share work, why layer \
                 normalisation keeps training stable, how the learning rate schedule interacts with batch size, and \
                 what the scaling laws say about compute-optimal model sizes for a fixed budget of tokens."
            )
        })
        .collect();
    let mut app = App::new(Options { lines, ms_per_audio_second: 5, ..Options::default() });
    let hour = 3_600_000;
    let url = app.media.serve("/talks/hour.wav", "audio/wav", speech_wav(hour, &regular_spans(170, 500, 21_000, 1_500)));
    app.launch();
    app.set_key(KEY);
    let before = app.gemini.task_calls().len();
    app.run_job(TALK, Some(&url), "One-hour lecture on scaling laws", hour);

    let calls: Vec<GeminiCall> = app.gemini.task_calls().into_iter().skip(before).collect();
    assert!(!calls.is_empty(), "the job never called Gemini");
    let input: u64 = calls.iter().map(|c| c.prompt_tokens).sum();
    let output: u64 = calls.iter().map(|c| c.output_tokens).sum();
    let (usd_in, usd_out, krw) = app.pricing();
    assert!(usd_in > 0.0 && usd_out > 0.0, "unpriced usage: {usd_in} / {usd_out}");
    assert!((500.0..3_000.0).contains(&krw), "implausible exchange rate {krw}");
    let expected = (input as f64 * usd_in + output as f64 * usd_out) / 1e6 * krw;

    let j = app.job(TALK);
    assert_eq!(j.body["input_amount"].as_u64(), Some(input), "input_amount vs Gemini usage: {j:?}");
    assert_eq!(j.body["output_amount"].as_u64(), Some(output), "output_amount vs Gemini usage (with thoughts): {j:?}");
    let cost = j.body["cost_krw"].as_f64().unwrap_or_else(|| panic!("cost_krw missing: {j:?}"));
    assert!((cost - expected).abs() <= 0.01, "cost_krw {cost} but usage x price x rate is {expected}");
    assert!(cost <= 1_000.0, "one hour cost {cost} KRW");
}

#[test]
fn test_cost_never_stops_translation() {
    // Every call bills tens of thousands of KRW: far past 1,000 KRW per hour, the job still finishes.
    let mut app = App::new(Options { gemini: GeminiOptions { huge_usage: true, ..Default::default() }, ..Options::default() });
    let url = app.media.serve("/talks/42.wav", "audio/wav", speech_wav(36_000, &regular_spans(45, 100, 800, 400)));
    app.launch();
    app.set_key(KEY);
    let before = app.gemini.task_calls().len();
    app.run_job(TALK, Some(&url), "A lecture with a runaway bill", 36_000);

    let calls: Vec<GeminiCall> = app.gemini.task_calls().into_iter().skip(before).collect();
    assert!(calls.len() >= 2, "the glossary and at least one translation: {} calls", calls.len());
    let (usd_in, usd_out, krw) = app.pricing();
    let expected: f64 = calls.iter().map(|c| (c.prompt_tokens as f64 * usd_in + c.output_tokens as f64 * usd_out) / 1e6 * krw).sum();
    let j = app.job(TALK);
    assert_eq!(j.body["stage"], "ready", "{:?}", j.body);
    let cost = j.body["cost_krw"].as_f64().unwrap();
    assert!((cost - expected).abs() <= 0.01 && cost > 1_000.0, "cost_krw {cost}, usage x price x rate {expected}");
}

#[test]
fn test_terms_stay_consistent_across_batches() {
    let lines: Vec<String> = [
        "Here attention lets GPT-4o weigh every earlier token.",
        "GPT-4o stacks many attention layers.",
        "Attention scores in GPT-4o are normalised with a softmax.",
        "Without attention GPT-4o could not use long context.",
    ]
    .map(String::from)
    .to_vec();
    let mut app = App::new(Options { lines, ms_per_audio_second: 20, ..Options::default() });
    let url = app.media.serve("/talks/42.wav", "audio/wav", speech_wav(150_000, &regular_spans(100, 100, 1_500, 500)));
    app.launch();
    app.set_key(KEY);
    let seen = app.run_job(TALK, Some(&url), "Attention in GPT-4o", 150_000);

    let batches: Vec<GeminiCall> = app.gemini.task_calls().into_iter().filter(|c| c.task.as_deref() == Some("translate")).collect();
    assert!(batches.len() >= 2, "100 cues went out in {} batch(es)", batches.len());
    let glossary = |c: &GeminiCall| {
        let mut g: Vec<(String, String)> = c.order.as_ref().unwrap()["glossary"]
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|e| (e["source"].as_str().unwrap_or("").to_lowercase(), e["target"].as_str().unwrap_or("").to_string()))
            .collect();
        g.sort();
        g
    };
    let first = glossary(&batches[0]);
    assert!(first.iter().any(|(s, _)| s == "attention"), "the glossary lacks `attention`: {first:?}");
    let sources: std::collections::HashMap<i64, String> = batches.iter().map(|b| {
        let s = &b.order.as_ref().unwrap()["segments"][0];
        (s["id"].as_i64().unwrap(), s["text"].as_str().unwrap().to_string())
    }).collect();
    for b in &batches {
        assert_eq!(glossary(b), first, "batches carried different glossaries");
        assert_eq!(b.order.as_ref().unwrap()["segments"].as_array().unwrap().len(), 1,
            "a future cue must never be supplied as another cue's translation source");
        let order = b.order.as_ref().unwrap();
        let id = order["segments"][0]["id"].as_i64().unwrap();
        assert_eq!(order["context_before"].as_str(), sources.get(&(id - 1)).map(String::as_str));
    }

    let video_key = seen[0]["video_key"].as_str().unwrap().to_string();
    let cues = cues(&app.subtitles(TALK, &video_key));
    let texts: Vec<String> = cues.iter().map(|c| c["text_ko"].as_str().unwrap_or("").to_string()).collect();
    let used: Vec<&str> = ["어텐션", "주의", "집중", "주목"].into_iter().filter(|w| texts.iter().any(|t| t.contains(w))).collect();
    assert_eq!(used.len(), 1, "`attention` is rendered as {used:?}");
    for t in &texts {
        assert!(t.contains("GPT-4o"), "the model name was translated: {t}");
    }
}

#[test]
fn retranslation_keeps_saved_source_times_and_the_cost_already_spent() {
    let mut app = App::new(Options::default());
    let url = app.media.serve("/retry.wav", "audio/wav", speech_wav(18_000, &regular_spans(4, 500, 4_000, 2_000)));
    app.launch();
    app.set_key(KEY);
    let first = app.run_job(TALK, Some(&url), "Saved speech", 18_000);
    let key = first[0]["video_key"].as_str().unwrap().to_string();
    let before = app.subtitles(TALK, &key).body;
    let spent = app.job(TALK).body["cost_krw"].as_f64().unwrap();
    app.app_call("DELETE", "/settings/api-key", Value::Null);
    let denied = app.call(TALK, "POST", "/jobs", json!({"page_url":TALK,"retranslate":true}));
    assert_eq!(denied.status, 428);
    assert_eq!(app.subtitles(TALK, &key).body, before, "refusing a retry must preserve the old subtitles");
    app.set_key(KEY);
    let retry = app.call(TALK, "POST", "/jobs", json!({"page_url":TALK,"retranslate":true}));
    assert_eq!(retry.status, 200, "{retry:?}");
    assert_eq!(retry.body["stage"], "translating");
    assert_ne!(retry.body["job_id"], first[0]["job_id"]);
    let states = app.wait_ready(TALK);
    assert!(states.iter().all(|j| j["stage"] != "writing" && j["stage"] != "downloading"));
    assert_eq!(app.subtitles(TALK, &key).body, before, "source timing or text changed during retranslation");
    assert!(app.job(TALK).body["cost_krw"].as_f64().unwrap() > spent);
}
