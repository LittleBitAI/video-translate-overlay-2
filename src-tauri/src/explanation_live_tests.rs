//! The opt-in live check of the streamed explanation: real `gemini-3.8-flash`
//! prose over `streamGenerateContent?alt=sse`, real `gemini-decision-2` routing
//! for each diagram slot, targeted diagram/visual generation, and a contextual
//! follow-up that asks for a different diagram. It prints and records sanitized
//! transcripts, routed diagram types, streaming receipts and metered cost; it
//! never records the key or a full provider body. The shared ledger is
//! `docs/evidence/subtitle-explainer/live-budget.json` and the recorded
//! evidence is under `docs/evidence/subtitle-explainer/streaming-diagrams/`.

use super::*;
use crate::KeyStore;
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

const EVIDENCE: &str = "../docs/evidence/subtitle-explainer";
const BUDGET_CAP_USD: f64 = 1.0;

struct Ledger {
    path: PathBuf,
    _lock: fs::File,
    data: Value,
}

impl Ledger {
    fn open() -> Ledger {
        let path = Path::new(EVIDENCE).join("live-budget.json");
        let lock = fs::File::create("../target/explanation-budget.lock").unwrap();
        lock.try_lock().unwrap();
        let data: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(data["authorization_usd"], 5);
        assert_eq!(data["reservations"], json!([]), "another live check holds a reservation");
        Ledger { path, _lock: lock, data }
    }

    fn save(&self) {
        let tmp = self.path.with_extension("tmp");
        fs::write(&tmp, serde_json::to_string_pretty(&self.data).unwrap() + "\n").unwrap();
        fs::rename(tmp, &self.path).unwrap();
    }

    fn combined_settled(&self) -> f64 {
        let routing = self.data["task_budgets"]["decision_routing"]["settled_usd"].as_f64().unwrap_or(0.0);
        let streaming = self.data["task_budgets"]["streaming_diagrams"]["settled_usd"].as_f64().unwrap_or(0.0);
        routing + streaming
    }

    /// Reserves a conservative whole-turn maximum before any provider request,
    /// refusing a reservation that would pass the combined $1 cap or the shared
    /// authorization.
    fn reserve(&mut self, id: &str, max_usd: f64) -> f64 {
        let remaining = self.data["remaining_usd"].as_f64().unwrap();
        let settled = self.data["settled_usd"].as_f64().unwrap();
        assert!(remaining >= max_usd && remaining + settled <= 5.0, "the shared authorization cannot cover {max_usd}");
        assert!(
            self.combined_settled() + max_usd <= BUDGET_CAP_USD,
            "the combined $1 cap cannot cover {max_usd}: settled {}",
            self.combined_settled()
        );
        self.data["reservations"] = json!([{"id": id, "max_usd": max_usd}]);
        self.data["remaining_usd"] = json!(remaining - max_usd);
        self.save();
        remaining
    }

    /// Settles the turn's actual metered charge; a turn with unknown usage is
    /// charged its reservation maximum, never treated as free.
    fn settle(&mut self, id: &str, reserved_remaining: f64, charged_usd: f64) {
        let charged = charged_usd;
        let old_settled = self.data["settled_usd"].as_f64().unwrap();
        self.data["settled_usd"] = json!(old_settled + charged);
        self.data["remaining_usd"] = json!(reserved_remaining - charged);
        self.data["reservations"] = json!([]);
        let routing = self.data["task_budgets"]["decision_routing"]["settled_usd"].as_f64().unwrap_or(0.0);
        let budget = &mut self.data["task_budgets"]["streaming_diagrams"];
        if budget.is_null() {
            *budget = json!({"combined_cap_usd": BUDGET_CAP_USD, "combined_with": "decision_routing", "attempts": 0, "settled_usd": 0.0});
        }
        let streaming = budget["settled_usd"].as_f64().unwrap_or(0.0) + charged;
        budget["attempts"] = json!(budget["attempts"].as_u64().unwrap_or(0) + 1);
        budget["settled_usd"] = json!(streaming);
        budget["combined_settled_usd"] = json!(routing + streaming);
        self.save();
        println!("LIVE {id} charged_usd={charged:.8} combined_settled_usd={:.8}", routing + streaming);
    }
}

/// A conservative upper bound for one streamed turn: the main call at its
/// output ceiling plus six routed slots, each with a decision call and a
/// targeted visual generation at its ceiling. Input tokens are bounded by the
/// request bytes (a token is never shorter than one byte).
fn max_turn_usd(rates: Rates) -> f64 {
    let main_chars = PROMPT.len() + TRANSPORT.len() + 8_192;
    let main_usd = main_chars as f64 * rates.input_usd_per_million / 1e6
        + MAX_OUTPUT_TOKENS as f64 * rates.output_usd_per_million / 1e6;
    let decision_usd = 8_192.0 * crate::decision::INPUT_USD_PER_MILLION / 1e6;
    let generation_usd = (VISUAL_SYSTEM.len() + 16_384) as f64 * rates.input_usd_per_million / 1e6
        + MAX_OUTPUT_TOKENS as f64 * rates.output_usd_per_million / 1e6;
    main_usd + 6.0 * (decision_usd + generation_usd)
}

fn passage(selected: &str, sentence: &str, before: [&str; 2], after: [&str; 2], terms: Vec<Value>) -> Passage {
    Passage {
        selected_text: selected.to_string(),
        source_sentence: sentence.to_string(),
        before: before.iter().map(|s| s.to_string()).collect(),
        after: after.iter().map(|s| s.to_string()).collect(),
        terms,
    }
}

struct TurnReceipt {
    id: String,
    concept: String,
    events: Vec<Value>,
    envelope: Value,
    usage: Option<Usage>,
    cost_krw: Option<f64>,
    elapsed_ms: u128,
}

fn run_live_turn(ledger: &mut Ledger, id: &str, concept: &str, title: &str, passage: &Passage, order: &Value) -> TurnReceipt {
    let key = crate::platform::CredentialStore::default()
        .get()
        .expect("the device credential store")
        .expect("a Gemini key is stored on this device");
    let rates = rates_now();
    let reserve = max_turn_usd(rates);
    let remaining = ledger.reserve(id, reserve);
    let started = Instant::now();
    let events = Arc::new(Mutex::new(Vec::new()));
    let log = events.clone();
    let sink = move |event: Value| {
        let mut event = event;
        event["ms"] = json!(started.elapsed().as_millis() as u64);
        log.lock().unwrap().push(event);
    };
    let result = run_stream(crate::GEMINI_BASE_URL, &key, order, title, passage, rates, Some(&sink));
    let elapsed_ms = started.elapsed().as_millis();
    let charged_usd = match (result.usage, result.cost) {
        (Some(_), Some(krw)) => krw / KRW_PER_USD,
        _ => reserve,
    };
    ledger.settle(id, remaining, charged_usd);
    let events = events.lock().unwrap().clone();
    let envelope = match result.outcome {
        Ok(envelope) => envelope,
        Err(failure) => {
            save_turn(id, concept, title, &events, &Value::Null, result.usage, result.cost, elapsed_ms);
            panic!("live turn {id} failed: {failure:?}");
        }
    };
    save_turn(id, concept, title, &events, &envelope, result.usage, result.cost, elapsed_ms);
    TurnReceipt { id: id.to_string(), concept: concept.to_string(), events, envelope, usage: result.usage, cost_krw: result.cost, elapsed_ms }
}

#[allow(clippy::too_many_arguments)]
fn save_turn(id: &str, concept: &str, title: &str, events: &[Value], envelope: &Value, usage: Option<Usage>, cost_krw: Option<f64>, elapsed_ms: u128) {
    let dir = Path::new(EVIDENCE).join("streaming-diagrams");
    fs::create_dir_all(&dir).unwrap();
    let sanitized_events: Vec<Value> = events
        .iter()
        .map(|event| match event["type"].as_str() {
            Some("prose_delta") => json!({"type": "prose_delta", "ms": event["ms"], "chars": event["text"].as_str().unwrap_or("").chars().count()}),
            Some("block_ready") => match event.get("slot") {
                Some(slot) => json!({"type": "block_ready", "ms": event["ms"], "slot": slot, "id": event["id"],
                    "kind": event["block"]["kind"], "layout": event["block"]["layout"]}),
                None => json!({"type": "block_ready", "ms": event["ms"], "kind": event["block"]["kind"]}),
            },
            Some("diagram_loading") => json!({"type": "diagram_loading", "ms": event["ms"], "slot": event["slot"], "id": event["id"], "caption": event["caption"]}),
            Some("slot_skipped") => json!({"type": "slot_skipped", "ms": event["ms"], "slot": event["slot"], "id": event["id"]}),
            other => json!({"type": other, "ms": event["ms"]}),
        })
        .collect();
    let record = json!({
        "id": id,
        "concept": concept,
        "title": title,
        "model": MODEL,
        "elapsed_ms": elapsed_ms as u64,
        "events": sanitized_events,
        "envelope": envelope,
        "input_tokens": usage.map(|u| u.input),
        "output_tokens": usage.map(|u| u.output),
        "cost_krw": cost_krw,
    });
    fs::write(dir.join(format!("{id}.json")), serde_json::to_string_pretty(&record).unwrap() + "\n").unwrap();
}

fn turn_summary(receipt: &TurnReceipt) -> Value {
    let events = &receipt.events;
    let deltas: Vec<&Value> = events.iter().filter(|e| e["type"] == "prose_delta").collect();
    let first = deltas.first().and_then(|e| e["ms"].as_u64()).unwrap_or(0);
    let last = deltas.last().and_then(|e| e["ms"].as_u64()).unwrap_or(0);
    let routed: Vec<Value> = events
        .iter()
        .filter(|e| e["type"] == "block_ready" && e.get("slot").is_some())
        .map(|e| json!({"id": e["id"], "kind": e["block"]["kind"], "layout": e["block"]["layout"]}))
        .collect();
    let pauses: Vec<Value> = events
        .iter()
        .filter(|e| e["type"] == "diagram_loading")
        .map(|loading| {
            let slot = &loading["slot"];
            let ready = events.iter().find(|e| e["type"] == "block_ready" && &e["slot"] == slot).or_else(|| events.iter().find(|e| e["type"] == "slot_skipped" && &e["slot"] == slot));
            json!({"slot": slot, "id": loading["id"], "pause_ms": ready.and_then(|r| r["ms"].as_u64()).map(|ms| ms.saturating_sub(loading["ms"].as_u64().unwrap_or(0)))})
        })
        .collect();
    json!({
        "id": receipt.id,
        "concept": receipt.concept,
        "elapsed_ms": receipt.elapsed_ms as u64,
        "prose_deltas": deltas.len(),
        "first_prose_ms": first,
        "last_prose_ms": last,
        "routed": routed,
        "pauses": pauses,
        "input_tokens": receipt.usage.map(|u| u.input),
        "output_tokens": receipt.usage.map(|u| u.output),
        "cost_krw": receipt.cost_krw,
        "blocks": receipt.envelope["blocks"].as_array().map(|blocks| blocks.iter().map(|b| json!({"kind": b["kind"], "layout": b["layout"], "id": b["id"]})).collect::<Vec<_>>()),
    })
}

fn prose_of(envelope: &Value) -> String {
    envelope["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| b["kind"] == "prose")
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn hangul(text: &str) -> bool {
    text.chars().any(|c| ('\u{ac00}'..='\u{d7a3}').contains(&c))
}

#[test]
#[ignore = "live provider call: spends the shared US$5 allowance and needs the device Gemini key"]
fn live_streaming_diagrams_and_followup() {
    let mut ledger = Ledger::open();
    let title_mla = "Multi-Head Latent Attention";
    let mla = passage(
        "멀티 헤드 잠재 어텐션",
        "Multi-head latent attention compresses the keys and values into a low-rank latent vector, so the KV cache stores far fewer numbers than ordinary multi-head attention.",
        [
            "Each attention head projects the input into a query, a key and a value.",
            "The KV cache keeps the key and value of every earlier token for decoding.",
        ],
        [
            "A shared latent vector is projected into several heads at once.",
            "The model trades a little extra computation for a much smaller cache.",
        ],
        vec![json!({"source": "Multi-Head Latent Attention", "target": "멀티 헤드 잠재 어텐션"}), json!({"source": "KV cache", "target": "KV 캐시"})],
    );
    let mla_order = initial_order(title_mla, &mla);
    let first = run_live_turn(&mut ledger, "stream-mla-initial", "멀티 헤드 잠재 어텐션", title_mla, &mla, &mla_order);
    assert_eq!(first.envelope["version"], 1);
    assert!(first.envelope["blocks"].as_array().unwrap().iter().any(|b| b["kind"] == "prose"));
    let first_prose = prose_of(&first.envelope);
    assert!(hangul(&first_prose), "the explanation is not Korean: {first_prose}");
    assert!(first_prose.contains("멀티 헤드 잠재 어텐션") || first_prose.contains("잠재 어텐션"), "the selected wording was not preserved: {first_prose}");
    assert!(first.envelope["blocks"].as_array().unwrap().iter().any(|b| matches!(b["kind"].as_str(), Some("diagram" | "visual"))), "no diagram was generated: {}", first.envelope);

    let title_emergent = "Emergent properties";
    let emergent = passage(
        "창발적 속성",
        "Emergent properties appear suddenly once a language model passes a certain scale: small models lack them and larger models gain them without being trained for them directly.",
        [
            "Model size is usually measured in parameters and training tokens.",
            "Loss falls smoothly as the model and the data grow.",
        ],
        [
            "Some abilities stay near zero and then rise sharply.",
            "The threshold differs for each ability and each evaluation.",
        ],
        vec![json!({"source": "emergent properties", "target": "창발적 속성"}), json!({"source": "scaling law", "target": "확장 법칙"})],
    );
    let emergent_order = initial_order(title_emergent, &emergent);
    let second = run_live_turn(&mut ledger, "stream-emergent-initial", "창발적 속성", title_emergent, &emergent, &emergent_order);
    assert_eq!(second.envelope["version"], 1);
    let second_prose = prose_of(&second.envelope);
    assert!(hangul(&second_prose), "the explanation is not Korean: {second_prose}");
    assert!(second.envelope["blocks"].as_array().unwrap().iter().any(|b| matches!(b["kind"].as_str(), Some("diagram" | "visual"))), "no diagram was generated: {}", second.envelope);

    let stored_turn = Turn { seq: 0, question: None, blocks: first.envelope.clone(), attempt_id: "stream-mla-initial".into(), created_at: "live".into() };
    let question = "같은 개념을 다른 종류의 그림으로 다시 설명해 주세요.";
    let follow_order = followup_order(title_mla, &mla, &[stored_turn], question).expect("the follow-up order");
    let third = run_live_turn(&mut ledger, "stream-mla-followup", "멀티 헤드 잠재 어텐션 다시 그리기", title_mla, &mla, &follow_order);
    assert_eq!(third.envelope["version"], 1);
    let third_prose = prose_of(&third.envelope);
    assert!(hangul(&third_prose), "the follow-up is not Korean: {third_prose}");
    assert!(third.envelope["blocks"].as_array().unwrap().iter().any(|b| matches!(b["kind"].as_str(), Some("diagram" | "visual"))), "no alternative diagram was generated: {}", third.envelope);

    let turns = [&first, &second, &third];
    for turn in turns {
        let events = &turn.events;
        let deltas = events.iter().filter(|e| e["type"] == "prose_delta").count();
        let first_ms = events.iter().find(|e| e["type"] == "prose_delta").and_then(|e| e["ms"].as_u64()).unwrap_or(0);
        let last_ms = events.iter().filter(|e| e["type"] == "prose_delta").filter_map(|e| e["ms"].as_u64()).last().unwrap_or(first_ms);
        println!("LIVE {} deltas={deltas} first_ms={first_ms} last_ms={last_ms} cost_krw={:?}", turn.id, turn.cost_krw);
        assert!(deltas >= 2, "{}: the stream arrived as one piece (no incremental prose)", turn.id);
        assert!(last_ms >= first_ms, "{}: prose timestamps went backwards", turn.id);
    }
    let summary = json!({
        "model": MODEL,
        "router": crate::decision::MODEL,
        "turns": turns.iter().map(|t| turn_summary(t)).collect::<Vec<_>>(),
        "combined_cap_usd": BUDGET_CAP_USD,
        "combined_settled_usd": ledger.combined_settled(),
    });
    let dir = Path::new(EVIDENCE).join("streaming-diagrams");
    fs::write(dir.join("live-run.json"), serde_json::to_string_pretty(&summary).unwrap() + "\n").unwrap();
    println!("LIVE summary {}", serde_json::to_string(&summary).unwrap());

    // The conversation the reader shows: the two concepts and the follow-up.
    let fixture = json!({
        "title": title_mla,
        "conversation": mla_order["passage"].clone(),
        "turns": [
            {"seq": 0, "question": null, "blocks": first.envelope},
            {"seq": 1, "question": question, "blocks": third.envelope},
        ],
        "second": {"title": title_emergent, "passage": emergent_order["passage"].clone(), "blocks": second.envelope},
    });
    fs::write(dir.join("turns.json"), serde_json::to_string_pretty(&fixture).unwrap() + "\n").unwrap();

    // Every turn kept at least one prose block and the routed diagram types are recorded.
    for turn in turns {
        assert!(!turn.envelope["blocks"].as_array().unwrap().iter().all(|b| b["kind"] != "prose"));
    }
}
