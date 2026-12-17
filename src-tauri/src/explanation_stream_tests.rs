//! The streaming explanation path against a local provider stand-in: prose
//! deltas pause at each diagram slot, the router picks a declarative shape,
//! targeted generation produces the block, every dispatched call is summed into
//! the attempt, and a mid-stream failure never stores a partial turn.

use super::*;
use crate::account::tests::signed_in_manager;
use crate::api::{library_request, library_request_stream, video_key};
use crate::decision::DiagramClass;
use crate::pipeline::worker_tests::idle_core;
use crate::store::Store;
use crate::Core;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const PAGE: &str = "https://lectures.example.org/streaming";
const TITLE: &str = "Streaming explanation";

#[derive(Clone, Debug)]
pub(crate) struct Call {
    pub path: String,
    pub body: Value,
    pub order: Option<Value>,
    pub task: Option<String>,
    pub system: String,
    pub model: Option<String>,
    /// The `x-goog-api-key` header the request carried, if any.
    pub api_key: Option<String>,
}

pub(crate) struct Reply {
    pub status: u16,
    pub content_type: String,
    pub body: String,
    pub declared_length: Option<usize>,
}

impl Reply {
    pub(crate) fn json(value: &Value) -> Reply {
        Reply { status: 200, content_type: "application/json".into(), body: value.to_string(), declared_length: None }
    }
    pub(crate) fn status(status: u16, value: &Value) -> Reply {
        Reply { status, content_type: "application/json".into(), body: value.to_string(), declared_length: None }
    }
    pub(crate) fn sse(body: String) -> Reply {
        Reply { status: 200, content_type: "text/event-stream".into(), body, declared_length: None }
    }
}

/// A local HTTP stand-in for the provider endpoints the explanation makes.
pub(crate) fn local_provider(handler: impl Fn(Call) -> Reply + Send + Sync + 'static) -> String {
    use std::io::{BufRead, BufReader, Read, Write};
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let at = server.local_addr().unwrap();
    std::thread::spawn(move || {
        for stream in server.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            if reader.read_line(&mut request_line).unwrap_or(0) == 0 {
                continue;
            }
            let path = request_line.split_whitespace().nth(1).unwrap_or("").to_string();
            let (mut len, mut api_key) = (0usize, None);
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line.trim().is_empty() {
                    break;
                }
                let lower = line.to_ascii_lowercase();
                if let Some(n) = lower.strip_prefix("content-length:") {
                    len = n.trim().parse().unwrap_or(0);
                }
                if lower.starts_with("x-goog-api-key:") {
                    api_key = line.split_once(':').map(|(_, v)| v.trim().to_string());
                }
            }
            let mut raw = vec![0u8; len];
            let _ = reader.read_exact(&mut raw);
            let body: Value = serde_json::from_slice(&raw).unwrap_or(Value::Null);
            let model = path
                .split("/models/")
                .nth(1)
                .map(|rest| rest.split([':', '?']).next().unwrap_or("").to_string())
                .or_else(|| body["model"].as_str().map(str::to_string));
            let system = body["systemInstruction"]["parts"][0]["text"].as_str().unwrap_or("").to_string();
            let text = body["contents"][0]["parts"][0]["text"].as_str().map(str::to_string);
            let order = text.as_deref().and_then(|t| serde_json::from_str::<Value>(t).ok()).or_else(|| {
                body["input"].as_str().and_then(|t| serde_json::from_str::<Value>(t).ok())
            });
            let task = order.as_ref().and_then(|o| o["task"].as_str()).map(str::to_string);
            let call = Call { path: path.clone(), body, order, task, system, model, api_key };
            let reply = handler(call);
            let length = reply.declared_length.unwrap_or(reply.body.len());
            let head = format!(
                "HTTP/1.1 {} Reply\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reply.status, reply.content_type, length
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(reply.body.as_bytes());
            let _ = stream.flush();
        }
    });
    format!("http://{at}")
}

pub(crate) fn sse_frames(frames: &[Value]) -> String {
    frames.iter().map(|frame| format!("data: {frame}\n\n")).collect()
}

pub(crate) fn sse_text_delta(text: &str) -> Value {
    json!({"candidates": [{"content": {"role": "model", "parts": [{"text": text}]}}]})
}

pub(crate) fn sse_usage(prompt: i64, candidates: i64, thoughts: i64) -> Value {
    json!({"usageMetadata": {"promptTokenCount": prompt, "candidatesTokenCount": candidates,
        "thoughtsTokenCount": thoughts, "totalTokenCount": prompt + candidates + thoughts}})
}

pub(crate) fn sse_from_text(text: &str, pieces: usize, usage: Option<(i64, i64, i64)>) -> String {
    let chars: Vec<char> = text.chars().collect();
    let pieces = pieces.max(1);
    let size = chars.len().div_ceil(pieces).max(1);
    let mut out = String::new();
    for (index, chunk) in chars.chunks(size).enumerate() {
        let piece: String = chunk.iter().collect();
        let last = (index + 1) * size >= chars.len();
        let mut event = sse_text_delta(&piece);
        if last {
            if let Some((prompt, candidates, thoughts)) = usage {
                event["usageMetadata"] = sse_usage(prompt, candidates, thoughts)["usageMetadata"].clone();
            }
        }
        out.push_str("data: ");
        out.push_str(&event.to_string());
        out.push_str("\n\n");
    }
    out
}

fn class_for(concept: &str) -> DiagramClass {
    if concept.contains("정의") || concept.contains("없음") {
        DiagramClass::None
    } else if concept.contains("비교") {
        DiagramClass::Compare
    } else if concept.contains("행렬") {
        DiagramClass::Matrix
    } else if concept.contains("곡선") || concept.contains("확장") {
        DiagramClass::Plot
    } else if concept.contains("막대") || concept.contains("크기") {
        DiagramClass::Bars
    } else if concept.contains("조작") || concept.contains("시각") {
        DiagramClass::Visual
    } else {
        DiagramClass::Flow
    }
}

pub(crate) fn decision_reply(call: &Call) -> Value {
    let input = call.order.clone().unwrap_or(Value::Null);
    let concept = input["concept"].as_str().unwrap_or("");
    let class = class_for(concept);
    let criteria = call.body["questions"]["diagram"]["criteria"].as_object().cloned().unwrap_or_default();
    let key = criteria
        .iter()
        .find(|(_, value)| value.as_str() == Some(class.criterion()))
        .map(|(key, _)| key.clone())
        .unwrap_or_else(|| "opt_a".to_string());
    let mut probabilities = serde_json::Map::new();
    for option in crate::decision::OPTION_KEYS {
        probabilities.insert(option.to_string(), json!(if option == key { 0.9 } else { 0.01 }));
    }
    json!({
        "answers": {"diagram": {"type": "choice", "choice": key, "probabilities": probabilities, "confidence": 0.9}},
        "usage": {"total_input_tokens": 500, "input_tokens_by_modality": [{"modality": "text", "tokens": 500}],
                  "total_output_tokens": 0, "total_tokens": 500}
    })
}

pub(crate) fn diagram_block(order: &Value) -> Value {
    let layout = order["layout"].as_str().unwrap_or("flow");
    let id = order["slot"]["id"].as_str().unwrap_or("d1");
    let caption = order["slot"]["caption"].as_str().unwrap_or("그림");
    match layout {
        "sequence" => json!({"kind":"diagram","id":id,"caption":caption,"layout":"sequence",
            "nodes":[{"id":"a","label":"입력"},{"id":"b","label":"출력"}]}),
        "bars" => json!({"kind":"diagram","id":id,"caption":caption,"layout":"bars",
            "nodes":[{"id":"a","label":"첫째","value":10},{"id":"b","label":"둘째","value":40}]}),
        "compare" => json!({"kind":"diagram","id":id,"caption":caption,"layout":"compare",
            "nodes":[{"id":"a","label":"방식 A"},{"id":"b","label":"방식 B","tone":"accent"}],
            "attributes":[{"label":"속도","values":{"a":"빠름","b":"느림"}}]}),
        "matrix" => json!({"kind":"diagram","id":id,"caption":caption,"layout":"matrix",
            "nodes":[{"id":"r1","label":"행 1"},{"id":"r2","label":"행 2"}],
            "columns":[{"id":"c1","label":"열 1"},{"id":"c2","label":"열 2"}],
            "cells":[{"row":"r1","column":"c1","value":1},{"row":"r1","column":"c2","value":2},
                     {"row":"r2","column":"c1","value":3},{"row":"r2","column":"c2","value":4}]}),
        "plot" => json!({"kind":"diagram","id":id,"caption":caption,"layout":"plot",
            "axes":{"x":{"label":"크기","min":0,"max":10},"y":{"label":"값","min":0,"max":1}},
            "nodes":[{"id":"p1","label":"1","x":1,"value":0.2},{"id":"p2","label":"10","x":10,"value":0.8}]}),
        _ => json!({"kind":"diagram","id":id,"caption":caption,"layout":"flow",
            "nodes":[{"id":"a","label":"입력","tone":"primary"},{"id":"b","label":"처리","tone":"accent"},{"id":"c","label":"출력"}],
            "edges":[{"from":"a","to":"b"},{"from":"b","to":"c"}],
            "steps":[{"note":"입력","active":["a"]},{"note":"처리","active":["b"]},{"note":"출력","active":["c"]}]}),
    }
}

const VISUAL_PROGRAM: &str = "function init(input) { return {state: {step: input.step || 0}, view: {tag: 'div', attrs: {}, style: {}, children: [], text: 'step ' + (input.step || 0)}}; }\
 function update(state, event) { const next = {step: state.step + (event.name === 'next' ? 1 : 0)}; return {state: next, view: {tag: 'div', attrs: {}, style: {}, children: [], text: 'step ' + next.step, on: {click: 'next'}}}; }";

pub(crate) fn visual_block(order: &Value) -> Value {
    let id = order["slot"]["id"].as_str().unwrap_or("v1");
    let caption = order["slot"]["caption"].as_str().unwrap_or("그림");
    json!({"kind":"visual","id":id,"caption":caption,"fallback":"그림을 표시하지 못했습니다.",
        "program": VISUAL_PROGRAM, "initial_state": {"step": 0}})
}

fn generation_reply(block: &Value, prompt: i64, candidates: i64, thoughts: i64) -> Reply {
    Reply::json(&json!({
        "candidates": [{"content": {"role": "model", "parts": [{"text": block.to_string()}]}}],
        "usageMetadata": {"promptTokenCount": prompt, "candidatesTokenCount": candidates, "thoughtsTokenCount": thoughts}
    }))
}

/// The default answer for each provider endpoint.
pub(crate) fn standard_reply(call: &Call) -> Reply {
    if call.path.contains(":streamGenerateContent") {
        let order = call.order.clone().unwrap_or(Value::Null);
        let selected = order["passage"]["selected_ko"].as_str().unwrap_or("");
        let question = order["question"].as_str();
        let text = match question {
            Some(question) => json!({"version":1,"blocks":[
                {"kind":"prose","text":format!("이어지는 질문에 답합니다: {question}")},
                {"kind":"diagram_slot","id":"d2","caption":"비교 그림","concept":"비교","sentence":"두 방식을 비교합니다."},
                {"kind":"prose","text":"비교 뒤의 설명입니다."}
            ]}).to_string(),
            None => json!({"version":1,"topic_title":"어텐션 가중합의 원리","blocks":[
                {"kind":"prose","text":format!("선택한 표현은 {selected}이며, 강의의 문장 안에서 그 원인과 결과를 설명합니다.")},
                {"kind":"diagram_slot","id":"d1","caption":"단계 그림","concept":"단계 흐름","sentence":"입력이 단계를 지나 출력이 됩니다."},
                {"kind":"prose","text":"그림 뒤의 설명입니다."}
            ]}).to_string(),
        };
        return Reply::sse(sse_from_text(&text, 24, Some((1200, 200, 20))));
    }
    if call.path.contains("/v1beta/decisions") {
        return Reply::json(&decision_reply(call));
    }
    match call.task.as_deref() {
        Some("make_diagram") => generation_reply(&diagram_block(call.order.as_ref().unwrap_or(&Value::Null)), 800, 120, 30),
        Some("make_visual") => generation_reply(&visual_block(call.order.as_ref().unwrap_or(&Value::Null)), 700, 150, 20),
        _ => Reply::status(500, &json!({"error": {"message": "unexpected call"}})),
    }
}

fn temp() -> PathBuf {
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).unwrap();
    let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let dir = std::env::temp_dir().join(format!("vto-explanation-stream-{id}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn key() -> String {
    video_key(&url::Url::parse(PAGE).unwrap())
}

fn ready(store: &Store, job: &str) {
    let key = key();
    store.create_job_with_consent(job, &key, PAGE, "other", TITLE, 60_000, None, "m", None).unwrap();
    store.save_region(job, &key, 0, &[(0, 900, "Attention is a weighted sum.".into())], None).unwrap();
    store.set_language(&key, "en").unwrap();
    store.set_terms(&key, "[]").unwrap();
    store.set_translations(job, &[(0, "어텐션은 가중합입니다.".into())]).unwrap();
    store.finish(job).unwrap();
}

struct Harness {
    core: Core,
    dir: PathBuf,
    record: Arc<Mutex<Vec<Call>>>,
}

impl Harness {
    fn start(handler: impl Fn(Call) -> Reply + Send + Sync + 'static) -> Harness {
        let record = Arc::new(Mutex::new(Vec::new()));
        let log = record.clone();
        let endpoint = local_provider(move |call| {
            log.lock().unwrap().push(call.clone());
            handler(call)
        });
        let dir = temp();
        let mut core = idle_core(&dir, &endpoint);
        core.account = signed_in_manager(&dir, "stream-account");
        Harness { core, dir, record }
    }

    fn standard() -> Harness {
        Harness::start(|call| standard_reply(&call))
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn generation(core: &Core) -> u64 {
    core.account.status().unwrap().generation
}

fn in_library<T>(core: &Core, f: impl FnOnce(&Store) -> T) -> T {
    core.library(Some(generation(core))).unwrap().run(|s| Ok(f(s))).unwrap()
}

fn digest_of(core: &Core) -> String {
    in_library(core, |s| crate::explanation::subtitle_version_digest(&s.cues(&key()).unwrap()))
}

fn create_body(digest: &str, submission: &str) -> Value {
    json!({"video_key":key(),"explanation_action":"create","subtitle_version_digest":digest,
        "cue_seq":0,"start_utf16":0,"end_utf16":3,"submission_id":submission})
}

fn stream_events(core: &Core, command: &str, args: &Value) -> (ApiResult, Vec<Value>) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let log = events.clone();
    let sink = move |event: Value| log.lock().unwrap().push(event);
    let result = library_request_stream(core, Some(generation(core)), command, args, Some(&sink));
    let events = events.lock().unwrap().clone();
    (result, events)
}

fn kinds(events: &[Value]) -> Vec<&str> {
    events.iter().filter_map(|event| event["type"].as_str()).collect()
}

#[test]
fn a_streamed_explanation_pauses_at_each_slot_and_sums_the_usage_of_every_call() {
    let harness = Harness::standard();
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let (result, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-initial"));
    let view = result.unwrap_or_else(|e| panic!("streamed explanation failed: {e:?}"));
    let names = kinds(&events);
    let delta = names.iter().position(|k| *k == "prose_delta").expect("prose_delta");
    let loading = names.iter().position(|k| *k == "diagram_loading").expect("diagram_loading");
    let ready_at = names.iter().position(|k| *k == "block_ready").expect("block_ready");
    let after = names.iter().skip(ready_at + 1).position(|k| *k == "prose_delta").expect("prose_delta after block_ready") + ready_at + 1;
    assert!(delta < loading && loading < ready_at && ready_at < after, "order was {names:?}");
    let block = &events[ready_at]["block"];
    assert_eq!(block["kind"], "diagram");
    assert_eq!(block["id"], "d1");
    assert_eq!(block["layout"], "flow");
    assert_eq!(block["caption"], "단계 그림");

    let blocks = &view["turns"][0]["blocks"]["blocks"];
    assert_eq!(blocks.as_array().unwrap().len(), 3, "{view}");
    assert_eq!(blocks[0]["kind"], "prose");
    assert_eq!(blocks[1]["kind"], "diagram");
    assert_eq!(blocks[2]["kind"], "prose");
    assert!(blocks[0]["text"].as_str().unwrap().contains("선택한 표현은"));

    let calls = harness.record.lock().unwrap().clone();
    let main = calls.iter().find(|c| c.path.contains(":streamGenerateContent")).expect("no streaming call");
    assert_eq!(main.model.as_deref(), Some(MODEL));
    assert!(main.system.starts_with(PROMPT));
    assert!(main.system.contains("diagram_slot"));
    assert_eq!(main.body["generationConfig"]["responseMimeType"], "application/json");
    let decision = calls.iter().find(|c| c.path.contains("/v1beta/decisions")).expect("the slot was not routed");
    assert_eq!(decision.model.as_deref(), Some(crate::decision::MODEL));
    assert_eq!(decision.body["model"], crate::decision::MODEL);
    let diagram = calls.iter().find(|c| c.task.as_deref() == Some("make_diagram")).expect("no targeted diagram call");
    assert_eq!(diagram.system, DIAGRAM_SYSTEM);
    assert_eq!(diagram.order.as_ref().unwrap()["layout"], "flow");

    let attempt = &view["attempts"][0];
    let rates = rates_now();
    // Main 1200 in / 220 out, decision 500 in / 0 out, diagram 800 in / 150 out.
    let expected = cost_krw(Usage { input: 1200, output: 220 }, rates)
        + cost_krw(Usage { input: 800, output: 150 }, rates)
        + 500.0 * crate::decision::INPUT_USD_PER_MILLION / 1e6 * crate::decision::KRW_PER_USD;
    assert_eq!(attempt["state"], "succeeded");
    assert_eq!(attempt["input_amount"], 2500);
    assert_eq!(attempt["output_amount"], 370);
    assert!((attempt["cost_krw"].as_f64().unwrap() - expected).abs() < 1e-6, "{attempt} vs {expected}");
}

#[test]
fn a_none_routed_slot_is_skipped_without_a_block() {
    let harness = Harness::start(|call| {
        if call.path.contains(":streamGenerateContent") {
            let text = json!({"version":1,"blocks":[
                {"kind":"prose","text":"먼저 설명합니다."},
                {"kind":"diagram_slot","id":"n1","caption":"정의 그림","concept":"정의만 있는 개념","sentence":"정의는 한 문장입니다."},
                {"kind":"prose","text":"뒤 문장입니다."}
            ]}).to_string();
            return Reply::sse(sse_from_text(&text, 12, Some((1200, 200, 20))));
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let (result, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-none"));
    let view = result.expect("none-routed slot failed the answer");
    let names = kinds(&events);
    assert!(names.contains(&"diagram_loading"), "{names:?}");
    assert!(names.contains(&"slot_skipped"), "{names:?}");
    assert!(!names.contains(&"block_ready"), "{names:?}");
    let blocks = view["turns"][0]["blocks"]["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 2, "{view}");
    assert!(blocks.iter().all(|b| b["kind"] == "prose"));
    assert!(!harness.record.lock().unwrap().iter().any(|c| c.task.as_deref() == Some("make_diagram")));
    let attempt = &view["attempts"][0];
    assert_eq!(attempt["input_amount"], 1700);
    assert_eq!(attempt["output_amount"], 220);
}

#[test]
fn a_follow_up_routes_a_different_diagram_and_keeps_the_earlier_one() {
    let harness = Harness::standard();
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let first = library_request(&harness.core, Some(generation(&harness.core)), "video_explanations", &create_body(&digest, "stream-initial"))
        .expect("initial explanation");
    let id = first["conversation"]["id"].as_str().unwrap().to_string();
    assert_eq!(first["turns"][0]["blocks"]["blocks"][1]["layout"], "flow");
    let (result, events) = stream_events(
        &harness.core,
        "create_explanation_turn",
        &json!({"conversation_id":id,"message":"다른 그림으로 비교해 주세요.","submission_id":"stream-follow"}),
    );
    let view = result.expect("follow-up failed");
    let names = kinds(&events);
    assert!(names.contains(&"diagram_loading") && names.contains(&"block_ready"), "{names:?}");
    let turns = view["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2, "{view}");
    let second = turns[1]["blocks"]["blocks"].as_array().unwrap();
    assert_eq!(second.len(), 3);
    assert_eq!(second[1]["kind"], "diagram");
    assert_eq!(second[1]["layout"], "compare");
    assert_eq!(second[1]["id"], "d2");
    assert_eq!(turns[0]["blocks"]["blocks"][1]["layout"], "flow", "the earlier diagram changed");
    let decision = harness
        .record
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c.path.contains("/v1beta/decisions"))
        .filter_map(|c| c.order.as_ref()?.get("concept")?.as_str().map(str::to_string))
        .collect::<Vec<_>>();
    assert_eq!(decision, vec!["단계 흐름".to_string(), "비교".to_string()]);
    let followup_main = harness
        .record
        .lock()
        .unwrap()
        .iter()
        .filter(|c| c.path.contains(":streamGenerateContent"))
        .find(|c| c.order.as_ref().is_some_and(|o| o["question"].as_str() == Some("다른 그림으로 비교해 주세요.")))
        .cloned()
        .expect("no follow-up stream");
    let history = followup_main.order.as_ref().unwrap()["conversation"].as_array().unwrap();
    assert!(history.iter().any(|m| m["blocks"].as_array().is_some_and(|b| b.iter().any(|x| x["layout"] == "flow"))));
}

#[test]
fn a_visual_slot_generates_a_sandboxed_program_block() {
    let harness = Harness::start(|call| {
        if call.path.contains(":streamGenerateContent") {
            let text = json!({"version":1,"blocks":[
                {"kind":"prose","text":"온도를 바꾸면 분포가 달라집니다."},
                {"kind":"diagram_slot","id":"v1","caption":"온도 조절 그림","concept":"조작 시각","sentence":"슬라이더로 온도를 바꿉니다."},
                {"kind":"prose","text":"슬라이더를 움직여 보세요."}
            ]}).to_string();
            return Reply::sse(sse_from_text(&text, 12, Some((1200, 200, 20))));
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let (result, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-visual"));
    let view = result.expect("visual slot failed");
    let ready_at = kinds(&events).iter().position(|k| *k == "block_ready").expect("block_ready");
    assert_eq!(events[ready_at]["block"]["kind"], "visual");
    assert_eq!(events[ready_at]["block"]["id"], "v1");
    assert!(events[ready_at]["block"]["program"].as_str().unwrap().contains("function update"));
    let blocks = view["turns"][0]["blocks"]["blocks"].as_array().unwrap();
    assert_eq!(blocks[1]["kind"], "visual");
    assert_eq!(blocks[1]["initial_state"], json!({"step": 0}));
    let call = harness.record.lock().unwrap().iter().find(|c| c.task.as_deref() == Some("make_visual")).cloned().expect("no visual call");
    assert_eq!(call.system, VISUAL_SYSTEM);
    // Main 1200/220, decision 500/0, visual 700/170.
    let attempt = &view["attempts"][0];
    assert_eq!(attempt["input_amount"], 2400);
    assert_eq!(attempt["output_amount"], 390);
}

#[test]
fn a_mid_stream_failure_keeps_the_spent_cost_and_stores_no_turn() {
    let build = |with_usage: bool| {
        Harness::start(move |call| {
            if call.path.contains(":streamGenerateContent") {
                let mut frames = vec![sse_text_delta(r#"{"version":1,"blocks":[{"kind":"prose","text":"앞부분의 설명입니다. "}"#)];
                if with_usage {
                    frames.push(sse_usage(1200, 50, 0));
                }
                frames.push(sse_text_delta(r#",{"kind":"diagram_slot","id":"d1","caption":"그림","concept":"단계 흐름","sentence":"입력이 단계를 지나 출력이 됩니다."}"#));
                frames.push(json!({"error": {"message": "connection cut"}}));
                return Reply::sse(sse_frames(&frames));
            }
            standard_reply(&call)
        })
    };
    let harness = build(false);
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let (result, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-fail"));
    assert_eq!(result.unwrap_err().error, "explanation_unavailable");
    assert!(kinds(&events).contains(&"block_ready"), "the diagram was generated before the failure");
    let read = library_request(&harness.core, Some(generation(&harness.core)), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    let id = read["conversations"][0]["id"].as_str().unwrap();
    let view = library_request(&harness.core, Some(generation(&harness.core)), "get_explanation", &json!({"conversation_id":id})).unwrap();
    assert_eq!(view["turns"], json!([]), "a partial turn was stored: {view}");
    let attempt = &view["attempts"][0];
    assert_eq!((attempt["state"].as_str(), attempt["error"].as_str()), (Some("failed"), Some("explanation_unavailable")), "{attempt}");
    assert!(attempt["input_amount"].is_null() && attempt["cost_krw"].is_null(), "missing main usage became a charge: {attempt}");
    let job = library_request(&harness.core, Some(generation(&harness.core)), "get_job", &json!({"page_url": PAGE})).unwrap();
    assert_eq!(job["explanation_cost_unknown"], true, "{job}");

    let harness = build(true);
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let (result, _) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-fail-known"));
    assert_eq!(result.unwrap_err().error, "explanation_unavailable");
    let read = library_request(&harness.core, Some(generation(&harness.core)), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    let id = read["conversations"][0]["id"].as_str().unwrap();
    let view = library_request(&harness.core, Some(generation(&harness.core)), "get_explanation", &json!({"conversation_id":id})).unwrap();
    assert_eq!(view["turns"], json!([]));
    let attempt = &view["attempts"][0];
    // Main 1200 in / 50 out, decision 500 in, diagram 800 in / 150 out.
    assert_eq!(attempt["input_amount"], 2500, "{attempt}");
    assert_eq!(attempt["output_amount"], 200, "{attempt}");
    let rates = rates_now();
    let expected = cost_krw(Usage { input: 1200, output: 50 }, rates)
        + cost_krw(Usage { input: 800, output: 150 }, rates)
        + 500.0 * crate::decision::INPUT_USD_PER_MILLION / 1e6 * crate::decision::KRW_PER_USD;
    assert!((attempt["cost_krw"].as_f64().unwrap() - expected).abs() < 1e-6, "{attempt} vs {expected}");
}

#[test]
fn a_refused_key_during_generation_aborts_without_storing_the_turn() {
    let harness = Harness::start(|call| {
        if call.path.contains(":streamGenerateContent") {
            let text = json!({"version":1,"blocks":[
                {"kind":"prose","text":"키가 도중에 거부되는 경우입니다."},
                {"kind":"diagram_slot","id":"d1","caption":"그림","concept":"단계 흐름","sentence":"입력이 단계를 지나 출력이 됩니다."},
                {"kind":"prose","text":"뒤 문장입니다."}
            ]}).to_string();
            return Reply::sse(sse_from_text(&text, 12, Some((1200, 200, 20))));
        }
        if call.path.contains("/v1beta/decisions") {
            return Reply::json(&decision_reply(&call));
        }
        if call.task.as_deref() == Some("make_diagram") {
            return Reply::status(401, &json!({"error": {"status": "UNAUTHENTICATED", "message": "API key refused"}}));
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let (result, _) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-key"));
    let error = result.unwrap_err();
    assert_eq!((error.status, error.error.as_str()), (401, "key_rejected"), "{error:?}");
    let read = library_request(&harness.core, Some(generation(&harness.core)), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    let id = read["conversations"][0]["id"].as_str().unwrap();
    let view = library_request(&harness.core, Some(generation(&harness.core)), "get_explanation", &json!({"conversation_id":id})).unwrap();
    assert_eq!(view["turns"], json!([]));
    let attempt = &view["attempts"][0];
    assert_eq!((attempt["state"].as_str(), attempt["error"].as_str()), (Some("failed"), Some("key_rejected")), "{attempt}");
    // The refused diagram call reported no usage, so the whole attempt is unknown.
    assert!(attempt["input_amount"].is_null() && attempt["cost_krw"].is_null(), "{attempt}");
}

#[test]
fn prose_blocks_around_a_skipped_slot_keep_their_boundaries() {
    let harness = Harness::start(|call| {
        if call.path.contains(":streamGenerateContent") {
            let text = json!({"version":1,"blocks":[
                {"kind":"prose","text":"첫 문단입니다."},
                {"kind":"diagram_slot","id":"d1","caption":"정의 그림","concept":"정의만 있는 개념","sentence":"정의는 한 문장입니다."},
                {"kind":"prose","text":"둘째 문단입니다."},
                {"kind":"diagram_slot","id":"d2","caption":"단계 그림","concept":"단계 흐름","sentence":"입력이 단계를 지나 출력이 됩니다."},
                {"kind":"prose","text":"셋째 문단입니다."}
            ]}).to_string();
            return Reply::sse(sse_from_text(&text, 24, Some((1200, 200, 20))));
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let (result, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-boundaries"));
    let view = result.expect("the answer with separate prose blocks failed");
    let pos = |predicate: &dyn Fn(&Value) -> bool| events.iter().position(predicate).expect("missing event");
    let first = pos(&|e| e["type"] == "prose_delta" && e["block"] == 0);
    let end0 = pos(&|e| e["type"] == "prose_end" && e["block"] == 0);
    let loading0 = pos(&|e| e["type"] == "diagram_loading" && e["slot"] == 0);
    let skipped0 = pos(&|e| e["type"] == "slot_skipped" && e["slot"] == 0);
    let second = pos(&|e| e["type"] == "prose_delta" && e["block"] == 1);
    let end1 = pos(&|e| e["type"] == "prose_end" && e["block"] == 1);
    let ready1 = pos(&|e| e["type"] == "block_ready" && e["slot"] == 1);
    let third = pos(&|e| e["type"] == "prose_delta" && e["block"] == 2);
    let end2 = pos(&|e| e["type"] == "prose_end" && e["block"] == 2);
    assert!(
        first < end0 && end0 < loading0 && loading0 < skipped0 && skipped0 < second && second < end1 && end1 < ready1 && ready1 < third && third < end2,
        "event order: {:?}",
        kinds(&events)
    );
    let second_delta = events.iter().find(|e| e["type"] == "prose_delta" && e["block"] == 1).unwrap();
    assert_eq!(second_delta["text"], "둘째 문단입니다.", "a new prose block continued the previous one");
    let blocks = view["turns"][0]["blocks"]["blocks"].as_array().unwrap();
    assert_eq!(blocks.iter().map(|b| b["kind"].as_str().unwrap()).collect::<Vec<_>>(), vec!["prose", "prose", "diagram", "prose"]);
    assert_eq!(blocks[0]["text"], "첫 문단입니다.");
    assert_eq!(blocks[1]["text"], "둘째 문단입니다.");
    assert_eq!(blocks[3]["text"], "셋째 문단입니다.");
    let diagram_call = harness.record.lock().unwrap().iter().find(|c| c.task.as_deref() == Some("make_diagram")).cloned().expect("no diagram call");
    let prose = diagram_call.order.as_ref().unwrap()["answer_so_far"].as_str().unwrap();
    assert!(prose.contains("첫 문단입니다.\n\n둘째 문단입니다."), "the diagram sub-call lost earlier prose: {prose}");
}

#[test]
fn streamed_prose_is_delivered_before_the_provider_response_ends() {
    use std::io::{BufRead, BufReader, Read, Write};
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let at = server.local_addr().unwrap();
    std::thread::spawn(move || {
        for stream in server.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut line = String::new();
            let _ = reader.read_line(&mut line);
            let path = line.split_whitespace().nth(1).unwrap_or("").to_string();
            let mut len = 0usize;
            loop {
                let mut header = String::new();
                if reader.read_line(&mut header).unwrap_or(0) == 0 || header.trim().is_empty() {
                    break;
                }
                if let Some(n) = header.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = n.trim().parse().unwrap_or(0);
                }
            }
            let mut body = vec![0u8; len];
            let _ = reader.read_exact(&mut body);
            if !path.contains(":streamGenerateContent") {
                continue;
            }
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
            stream.write_all(head.as_bytes()).unwrap();
            stream.flush().unwrap();
            let text = json!({"version":1,"blocks":[
                {"kind":"prose","text":"첫째 문장입니다."},
                {"kind":"prose","text":"둘째 문장입니다."}
            ]}).to_string();
            let chars: Vec<char> = text.chars().collect();
            let size = chars.len().div_ceil(8).max(1);
            for (index, chunk) in chars.chunks(size).enumerate() {
                let piece: String = chunk.iter().collect();
                let mut event = sse_text_delta(&piece);
                if (index + 1) * size >= chars.len() {
                    let usage = sse_usage(600, 80, 10);
                    event["usageMetadata"] = usage["usageMetadata"].clone();
                }
                let frame = format!("data: {event}\n\n");
                write!(stream, "{:x}\r\n", frame.len()).unwrap();
                stream.write_all(frame.as_bytes()).unwrap();
                stream.write_all(b"\r\n").unwrap();
                stream.flush().unwrap();
                std::thread::sleep(Duration::from_millis(120));
            }
            stream.write_all(b"0\r\n\r\n").unwrap();
            let _ = stream.flush();
        }
    });
    let dir = temp();
    let mut core = idle_core(&dir, &format!("http://{at}"));
    core.account = signed_in_manager(&dir, "stream-account");
    let harness = Harness { core, dir, record: Arc::new(Mutex::new(Vec::new())) };
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let events = Arc::new(Mutex::new(Vec::new()));
    let log = events.clone();
    let started = std::time::Instant::now();
    let sink = move |event: Value| log.lock().unwrap().push((event["type"].as_str().unwrap_or("").to_string(), started.elapsed().as_millis() as u64));
    let result = library_request_stream(&harness.core, Some(generation(&harness.core)), "video_explanations", &create_body(&digest, "stream-incremental"), Some(&sink));
    let total = started.elapsed().as_millis() as u64;
    result.expect("the chunked stream failed");
    let events = events.lock().unwrap().clone();
    let deltas: Vec<(String, u64)> = events.iter().filter(|(kind, _)| kind == "prose_delta").cloned().collect();
    assert!(deltas.len() >= 2, "prose was not split into deltas: {events:?}");
    let first = deltas.first().unwrap().1;
    let last = deltas.last().unwrap().1;
    assert!(first + 150 < total, "the first prose delta waited for the stream to end: first={first} total={total} events={events:?}");
    assert!(last > first, "all prose deltas arrived at once: {events:?}");
}

#[test]
fn a_prose_replace_keeps_earlier_blocks_and_corrects_only_its_own() {
    let events = Arc::new(Mutex::new(Vec::new()));
    let log = events.clone();
    let sink = move |event: Value| log.lock().unwrap().push(event);
    let passage = Passage { selected_text: "선택".into(), source_sentence: "문장".into(), before: vec![], after: vec![], terms: vec![] };
    let rates = rates_now();
    let mut state = StreamState::new("http://127.0.0.1:9", "key", "제목", &passage, rates, Some(&sink), true);
    let prose = |text: &str| json!({"kind": "prose", "text": text});
    state
        .apply(vec![
            Step::ProseDelta("첫 문단".into()),
            Step::Block(prose("첫 문단")),
            Step::ProseDelta("가짜".into()),
            Step::ProseReplace("진짜 문장".into()),
            Step::Block(prose("진짜 문장")),
        ])
        .unwrap();
    let events = events.lock().unwrap().clone();
    let replace = events.iter().find(|e| e["type"] == "prose_replace").expect("no replace event");
    assert_eq!(replace["block"], 1);
    assert_eq!(replace["text"], "진짜 문장");
    let ends: Vec<_> = events.iter().filter(|e| e["type"] == "prose_end").map(|e| e["block"].as_u64().unwrap()).collect();
    assert_eq!(ends, vec![0, 1]);
    assert_eq!(state.prose, "첫 문단\n\n진짜 문장");
    assert_eq!(state.blocks.len(), 2);
    assert_eq!(state.blocks[0]["text"], "첫 문단");
    assert_eq!(state.blocks[1]["text"], "진짜 문장");
}

#[test]
fn an_account_change_mid_stream_stores_the_answer_only_in_the_library_that_paid() {
    use std::sync::mpsc;
    let (arrived, called) = mpsc::channel();
    let (go, wait) = mpsc::channel::<()>();
    let wait = Mutex::new(wait);
    let harness = Harness::start(move |call| {
        if call.path.contains(":streamGenerateContent") {
            arrived.send(()).unwrap();
            let _ = wait.lock().unwrap().recv();
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let at = generation(&harness.core);
    let body = create_body(&digest, "stream-account-change");
    let result = std::thread::scope(|scope| {
        let press = scope.spawn(|| {
            let events = Arc::new(Mutex::new(Vec::new()));
            let log = events.clone();
            let sink = move |event: Value| log.lock().unwrap().push(event);
            let result = library_request_stream(&harness.core, Some(at), "video_explanations", &body, Some(&sink));
            let seen = events.lock().unwrap().clone();
            (result, seen)
        });
        called.recv().unwrap();
        harness.core.account.sign_out(generation(&harness.core)).unwrap();
        go.send(()).unwrap();
        press.join().unwrap()
    });
    assert_eq!(result.0.unwrap_err().error, "account_changed");
    assert!(result.1.iter().any(|event| event["type"] == "prose_delta"), "no stream events arrived");
    assert!(harness.core.store.explanation_attempt("stream-account-change").unwrap().is_none());
    harness.core.account.sign_in(generation(&harness.core)).unwrap();
    let back = generation(&harness.core);
    let list = library_request(&harness.core, Some(back), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    let conversations = list["conversations"].as_array().unwrap();
    assert_eq!(conversations.len(), 1, "{list}");
    let view = library_request(&harness.core, Some(back), "get_explanation", &json!({"conversation_id":conversations[0]["id"]})).unwrap();
    assert_eq!(view["turns"].as_array().unwrap().len(), 1, "{view}");
    assert_eq!(view["attempts"][0]["state"], "succeeded");
}

#[test]
fn a_streamed_answer_reports_its_topic_title_and_stores_it_for_list_and_detail() {
    // The envelope is written in the order TRANSPORT asks for: title first, then blocks.
    let harness = Harness::start(|call| {
        if call.path.contains(":streamGenerateContent") {
            let order = call.order.clone().unwrap_or(Value::Null);
            let text = if order["question"].is_string() {
                r#"{"version":1,"blocks":[{"kind":"prose","text":"이어지는 질문에 답합니다."}]}"#.to_string()
            } else {
                r#"{"version":1,"topic_title":"어텐션 가중합의 원리","blocks":[{"kind":"prose","text":"선택한 표현은 어텐션입니다."},{"kind":"diagram_slot","id":"d1","caption":"단계 그림","concept":"단계 흐름","sentence":"입력이 단계를 지나 출력이 됩니다."},{"kind":"prose","text":"그림 뒤의 설명입니다."}]}"#.to_string()
            };
            return Reply::sse(sse_from_text(&text, 24, Some((1200, 200, 20))));
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let at = generation(&harness.core);
    let (result, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "stream-title"));
    let view = result.expect("the streamed explanation failed");
    let names = kinds(&events);
    let title_at = names.iter().position(|k| *k == "title").expect("title event");
    let delta_at = names.iter().position(|k| *k == "prose_delta").expect("prose_delta");
    assert!(title_at < delta_at, "the title streams before the prose: {names:?}");
    assert_eq!(events[title_at]["title"], "어텐션 가중합의 원리");
    assert_eq!(view["conversation"]["topic_title"], "어텐션 가중합의 원리");
    assert_eq!(view["conversation"]["title"], TITLE, "the video title stays in its own field");
    let id = view["conversation"]["id"].as_str().unwrap().to_string();

    let list = library_request(&harness.core, Some(at), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    assert_eq!(list["conversations"][0]["topic_title"], "어텐션 가중합의 원리", "{list}");
    assert_eq!(list["conversations"][0]["selected_text"], view["conversation"]["selected_text"]);

    // A follow-up keeps the conversation's title and stores an envelope without one.
    let (follow, events) = stream_events(&harness.core, "create_explanation_turn", &json!({"conversation_id":id,"message":"더 설명해 주세요.","submission_id":"stream-title-follow"}));
    let follow = follow.expect("the follow-up failed");
    assert!(!kinds(&events).contains(&"title"), "a follow-up streams no title: {:?}", kinds(&events));
    assert_eq!(follow["conversation"]["topic_title"], "어텐션 가중합의 원리");
    assert!(follow["turns"][1]["blocks"].get("topic_title").is_none(), "{}", follow["turns"][1]);
    let read = library_request(&harness.core, Some(at), "get_explanation", &json!({"conversation_id":id})).unwrap();
    assert_eq!(read["conversation"]["topic_title"], "어텐션 가중합의 원리");
}

#[test]
fn a_follow_up_that_names_a_title_neither_streams_nor_stores_or_renames_it() {
    let harness = Harness::start(|call| {
        if call.path.contains(":streamGenerateContent") {
            let order = call.order.clone().unwrap_or(Value::Null);
            let text = if order["question"].is_string() {
                r#"{"version":1,"topic_title":"나중 제목","blocks":[{"kind":"prose","text":"이어서 답합니다."}]}"#.to_string()
            } else {
                r#"{"version":1,"topic_title":"처음 제목","blocks":[{"kind":"prose","text":"처음 답합니다."}]}"#.to_string()
            };
            return Reply::sse(sse_from_text(&text, 8, Some((1200, 200, 20))));
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let at = generation(&harness.core);
    let (first, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "title-initial"));
    let first = first.expect("the first answer failed");
    assert_eq!(kinds(&events).iter().filter(|k| **k == "title").count(), 1, "{:?}", kinds(&events));
    assert_eq!(first["conversation"]["topic_title"], "처음 제목");
    let id = first["conversation"]["id"].as_str().unwrap().to_string();
    let (follow, events) = stream_events(
        &harness.core,
        "create_explanation_turn",
        &json!({"conversation_id":id,"message":"이어서.","submission_id":"title-follow"}),
    );
    let follow = follow.expect("the follow-up failed");
    assert!(!kinds(&events).contains(&"title"), "a follow-up streamed a title: {:?}", kinds(&events));
    assert_eq!(follow["conversation"]["topic_title"], "처음 제목", "a follow-up renamed the conversation");
    assert!(follow["turns"][1]["blocks"].get("topic_title").is_none(), "a follow-up stored a title: {}", follow["turns"][1]);
    let read = library_request(&harness.core, Some(at), "get_explanation", &json!({"conversation_id":id})).unwrap();
    assert_eq!(read["conversation"]["topic_title"], "처음 제목");
    assert!(read["turns"][1]["blocks"].get("topic_title").is_none(), "{}", read["turns"][1]);
    let list = library_request(&harness.core, Some(at), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    assert_eq!(list["conversations"][0]["topic_title"], "처음 제목");
}

#[test]
fn an_answer_whose_title_is_unusable_streams_no_title_and_keeps_none() {
    for (label, title) in [("over-long", "가".repeat(MAX_TOPIC_TITLE_CHARS + 20)), ("control", "제\t목".to_string())] {
        let harness = Harness::start(move |call| {
            if call.path.contains(":streamGenerateContent") {
                let text = json!({"version":1,"topic_title":title,"blocks":[{"kind":"prose","text":"제목 없이 답합니다."}]}).to_string();
                return Reply::sse(sse_from_text(&text, 8, Some((1200, 200, 20))));
            }
            standard_reply(&call)
        });
        in_library(&harness.core, |s| ready(s, "first"));
        let digest = digest_of(&harness.core);
        let at = generation(&harness.core);
        let (view, events) = stream_events(&harness.core, "video_explanations", &create_body(&digest, "title-unusable"));
        let view = view.unwrap_or_else(|e| panic!("{label}: {e:?}"));
        assert!(!kinds(&events).contains(&"title"), "{label} streamed a title: {:?}", kinds(&events));
        assert!(view["conversation"]["topic_title"].is_null(), "{label}: {view}");
        assert!(view["turns"][0]["blocks"].get("topic_title").is_none(), "{label}: {}", view["turns"][0]);
        let list = library_request(&harness.core, Some(at), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
        assert!(list["conversations"][0]["topic_title"].is_null(), "{label}: {list}");
    }
}

#[test]
fn deleting_a_conversation_removes_its_content_and_keeps_the_billing_attempts() {
    let harness = Harness::start(|call| {
        if call.path.contains(":streamGenerateContent") {
            let text = json!({"version":1,"topic_title":"조작 그림","blocks":[
                {"kind":"prose","text":"온도를 바꾸면 분포가 달라집니다."},
                {"kind":"diagram_slot","id":"v1","caption":"온도 조절 그림","concept":"조작 시각","sentence":"슬라이더로 온도를 바꿉니다."},
                {"kind":"prose","text":"슬라이더를 움직여 보세요."}
            ]}).to_string();
            return Reply::sse(sse_from_text(&text, 12, Some((1200, 200, 20))));
        }
        standard_reply(&call)
    });
    in_library(&harness.core, |s| ready(s, "first"));
    let digest = digest_of(&harness.core);
    let at = generation(&harness.core);
    let view = library_request(&harness.core, Some(at), "video_explanations", &create_body(&digest, "delete-me")).unwrap();
    let id = view["conversation"]["id"].as_str().unwrap().to_string();
    let cost = view["cost_krw"].as_f64().unwrap();
    assert!(cost > 0.0);
    let saved = library_request(&harness.core, Some(at), "save_explanation_visual_state", &json!({"conversation_id":id,"state":{"0:v1":{"step":2}}})).unwrap();
    assert_eq!(saved["visual_state"]["0:v1"]["step"], 2);

    // Another account's ticket may not delete it, and the conversation stays.
    let stranger = library_request(&harness.core, Some(at + 1), "delete_explanation", &json!({"conversation_id":id})).map_err(|e| e.error);
    assert_eq!(stranger.unwrap_err(), "account_changed");
    assert!(library_request(&harness.core, Some(at), "get_explanation", &json!({"conversation_id":id})).is_ok());

    // An unknown or malformed id answers no_conversation.
    for bad in ["ffffffffffffffffffffffffffffffff".to_string(), "not-an-id".to_string()] {
        let missing = library_request(&harness.core, Some(at), "delete_explanation", &json!({"conversation_id":bad})).map_err(|e| e.error);
        assert_eq!(missing.unwrap_err(), "no_conversation", "{bad}");
    }

    let deleted = library_request(&harness.core, Some(at), "delete_explanation", &json!({"conversation_id":id})).unwrap();
    assert_eq!(deleted["conversation_id"], id);
    assert_eq!(deleted["deleted"], true);
    assert_eq!(deleted["account_generation"], at);
    assert_eq!(
        library_request(&harness.core, Some(at), "get_explanation", &json!({"conversation_id":id})).map_err(|e| e.error).unwrap_err(),
        "no_conversation",
    );
    let list = library_request(&harness.core, Some(at), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    assert_eq!(list["conversations"], json!([]));
    let again = library_request(&harness.core, Some(at), "delete_explanation", &json!({"conversation_id":id})).map_err(|e| e.error);
    assert_eq!(again.unwrap_err(), "no_conversation");

    // No conversation, turn, artifact or state row is left; the paid attempt stays as a billing row.
    let counts = in_library(&harness.core, |s| {
        s.explanation_write(|db| {
            let count = |table: &str| -> Result<i64, String> {
                Ok(db.query_one(&format!("SELECT COUNT(*) FROM {table}"), &[])?.unwrap()[0].int())
            };
            Ok((count("explanation_conversation")?, count("explanation_turn")?, count("explanation_artifact")?, count("explanation_state")?, count("explanation_attempt")?))
        })
    })
    .unwrap();
    assert_eq!(counts, (0, 0, 0, 0, 1), "content rows must be gone and the attempt kept");
    let attempt = in_library(&harness.core, |s| s.explanation_attempt("delete-me").unwrap()).expect("the attempt row was dropped");
    assert_eq!(attempt.conversation_id, None);
    assert_eq!(attempt.message, None);
    assert_eq!(attempt.error.as_deref(), Some("explanation_deleted"));
    assert_eq!(attempt.state, "succeeded");
    assert_eq!(attempt.cost_krw, Some(cost));
    assert!(attempt.input.is_some() && attempt.output.is_some(), "usage stays on the billing row");
    let job = library_request(&harness.core, Some(at), "get_job", &json!({"page_url": PAGE})).unwrap();
    assert_eq!(job["explanation_cost_krw"], cost, "the video's billed cost keeps the deleted conversation's attempts");
    assert_eq!(job["explanation_cost_unknown"], false);
}
