//! The opt-in live check: one initial explanation and one contextual follow-up
//! against the real `gemini-3.8-flash` with the device's stored key. It prints
//! usage and cost but never the key or the provider bodies. It is ignored by
//! default because it spends the shared live allowance; the sanitized ledger
//! is `docs/evidence/subtitle-explainer/live-budget.json`.

use super::*;
use crate::KeyStore;

fn call(key: &str, order: &Value, stage: &str) -> (Value, Usage) {
    use std::fs;
    let dir = std::path::Path::new("../docs/evidence/subtitle-explainer");
    let path = dir.join("live-budget.json");
    let lock = fs::File::create("../target/explanation-budget.lock").unwrap();
    lock.try_lock().unwrap();
    let mut ledger: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(ledger["authorization_usd"], 5);
    assert_eq!(ledger["reservations"], json!([]));
    let rates = rates_now();
    let reserve = cost_krw(Usage { input: 1_048_576, output: MAX_OUTPUT_TOKENS }, rates) / KRW_PER_USD;
    let remaining = ledger["remaining_usd"].as_f64().unwrap();
    assert!(remaining >= reserve && remaining + ledger["settled_usd"].as_f64().unwrap() <= 5.0);
    let id = format!("diagram-{stage}-{}", random_hex(4));
    let save = |data: &Value| {
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, serde_json::to_string_pretty(data).unwrap() + "\n").unwrap();
        fs::rename(tmp, &path).unwrap();
    };
    ledger["reservations"] = json!([{"id":id,"max_usd":reserve}]);
    ledger["remaining_usd"] = json!(remaining - reserve);
    save(&ledger);
    let (value, usage, state) = match call_provider(crate::GEMINI_BASE_URL, key, order) {
        Ok(reply) => (reply.value, reply.usage, "invalid"),
        Err(ProviderError::Key(.., usage)) => (None, usage, "key_rejected"),
        Err(ProviderError::Transient(.., usage)) => (None, usage, "failed"),
    };
    let usage = usage.unwrap_or_else(|| panic!("{state}: missing usage, reservation retained"));
    let checked = check_envelope(&value.unwrap_or(Value::Null));
    let krw = cost_krw(usage, rates);
    let usd = krw / KRW_PER_USD;
    let mut attempt = json!({"id":id,"model":MODEL,"input_tokens":usage.input,
        "output_tokens_including_thinking":usage.output,"cost_usd":usd,"cost_krw":krw,"state":state});
    if let Ok(answer) = &checked {
        attempt["state"] = json!("succeeded");
        attempt["block_kinds"] = json!(kinds(answer));
        attempt["envelope_version"] = answer["version"].clone();
    }
    ledger["attempts"].as_array_mut().unwrap().push(attempt);
    ledger["reservations"] = json!([]);
    ledger["remaining_usd"] = json!(remaining - usd);
    ledger["settled_usd"] = json!(ledger["settled_usd"].as_f64().unwrap() + usd);
    save(&ledger);
    let answer = checked.expect(state);
    let diagrams: Vec<_> = answer["blocks"].as_array().unwrap().iter().filter(|b| b["kind"] == "diagram").collect();
    assert!(!diagrams.is_empty());
    fs::write(dir.join(format!("{id}.json")), serde_json::to_string_pretty(&diagrams).unwrap() + "\n").unwrap();
    (answer, usage)
}

fn hangul(text: &str) -> bool {
    text.chars().any(|c| ('\u{ac00}'..='\u{d7a3}').contains(&c))
}

fn prose(envelope: &Value) -> String {
    envelope["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| b["kind"] == "prose")
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn kinds(envelope: &Value) -> Vec<String> {
    envelope["blocks"].as_array().into_iter().flatten().map(|b| b["kind"].as_str().unwrap_or("?").to_string()).collect()
}

#[test]
#[ignore = "live provider call: spends the shared US$5 allowance and needs the device Gemini key"]
fn live_gemini_explains_and_follows_up() {
    assert_eq!(MODEL, "gemini-3.8-flash");
    let key = crate::platform::CredentialStore::default()
        .get()
        .expect("the device credential store")
        .expect("a Gemini key is stored on this device");
    let rates = rates_now();
    let passage = Passage {
        selected_text: "가중합".into(),
        source_sentence: "Attention is a weighted sum of the value vectors, with weights computed from the query and key.".into(),
        before: vec![
            "Each token builds a query, a key and a value vector.".into(),
            "The model keeps those vectors for every position in the sequence.".into(),
        ],
        after: vec![
            "The weights are normalized with a softmax over the sequence.".into(),
            "The resulting vector carries information from the positions the query attends to.".into(),
        ],
        terms: vec![json!({"source": "attention", "target": "어텐션"}), json!({"source": "softmax", "target": "소프트맥스"})],
    };
    let title = "Attention mechanisms in transformers";

    let (first_envelope, first_usage) = call(&key, &initial_order(title, &passage), "initial");
    assert_eq!(first_envelope["version"], 1);
    assert_eq!(first_envelope["blocks"][0]["kind"], "prose", "the first answer does not open in prose: {}", kinds(&first_envelope).join(","));
    let first_prose = prose(&first_envelope);
    assert!(hangul(&first_prose), "the answer is not Korean: {first_prose}");
    assert!(first_prose.contains("가중합"), "the supplied selected wording was not preserved: {first_prose}");
    assert!(!first_prose.contains('→') && !first_prose.lines().any(|l| l.trim() == "---"), "decorative Markdown appeared: {first_prose}");

    let turn = Turn { seq: 0, question: None, blocks: first_envelope.clone(), attempt_id: "live-initial".into(), created_at: "live".into() };
    let followup = followup_order(title, &passage, &[turn], "가중합에서 세 토큰의 softmax 가중치가 균등할 때와 한 토큰에 집중될 때를 단계별 막대그래프로 비교해 주세요.").expect("the follow-up order");
    let (second_envelope, second_usage) = call(&key, &followup, "followup");
    assert_eq!(second_envelope["version"], 1);
    let second_prose = prose(&second_envelope);
    assert!(hangul(&second_prose), "the follow-up answer is not Korean: {second_prose}");
    assert!(second_prose.contains("가중합") || second_prose.to_lowercase().contains("softmax"), "the follow-up ignored its passage: {second_prose}");

    assert!(first_usage.input > 0 && first_usage.output > 0);
    assert!(second_usage.input > first_usage.input, "the follow-up did not include the earlier conversation");
    assert!(second_usage.output > 0);
    println!("LIVE initial blocks={:?} input={} output={} cost_krw={:.6}", kinds(&first_envelope), first_usage.input, first_usage.output, cost_krw(first_usage, rates));
    println!("LIVE follow-up blocks={:?} input={} output={} cost_krw={:.6}", kinds(&second_envelope), second_usage.input, second_usage.output, cost_krw(second_usage, rates));
    println!("LIVE model={MODEL} envelope_version=1 prompt_chars={} transport_chars={}", PROMPT.chars().count(), TRANSPORT.chars().count());
}
