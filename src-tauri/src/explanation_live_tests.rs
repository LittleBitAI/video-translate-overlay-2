//! The opt-in live check: one initial explanation and one contextual follow-up
//! against the real `gemini-3.8-flash` with the device's stored key. It prints
//! usage and cost but never the key or the provider bodies. It is ignored by
//! default because it spends the shared live allowance; the sanitized ledger
//! is `docs/evidence/subtitle-explainer/live-budget.json`.

use super::*;
use crate::KeyStore;

fn call(key: &str, order: &Value) -> (Value, Usage) {
    match call_provider(crate::GEMINI_BASE_URL, key, order) {
        Ok(reply) => {
            let usage = reply.usage.expect("the provider reported no usage");
            let value = reply
                .value
                .unwrap_or_else(|| panic!("the reply is not a JSON object: {:.160}", reply.text));
            (value, usage)
        }
        Err(ProviderError::Key(detail, _)) => panic!("the provider refused the device key: {detail}"),
        Err(ProviderError::Transient(detail, _)) => panic!("the provider is unreachable: {detail}"),
    }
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

    let (first, first_usage) = call(&key, &initial_order(title, &passage));
    let first_envelope = check_envelope(&first).expect("the initial reply is a valid envelope");
    assert_eq!(first_envelope["version"], 1);
    assert_eq!(first_envelope["blocks"][0]["kind"], "prose", "the first answer does not open in prose: {}", kinds(&first_envelope).join(","));
    let first_prose = prose(&first_envelope);
    assert!(hangul(&first_prose), "the answer is not Korean: {first_prose}");
    assert!(first_prose.contains("가중합"), "the supplied selected wording was not preserved: {first_prose}");
    assert!(!first_prose.contains('→') && !first_prose.lines().any(|l| l.trim() == "---"), "decorative Markdown appeared: {first_prose}");

    let turn = Turn { seq: 0, question: None, blocks: first_envelope.clone(), attempt_id: "live-initial".into(), created_at: "live".into() };
    let followup = followup_order(title, &passage, &[turn], "가중합과 softmax의 관계를 이 강의의 용어로 한 문단으로 설명해 주세요.").expect("the follow-up order");
    let (second, second_usage) = call(&key, &followup);
    let second_envelope = check_envelope(&second).expect("the follow-up reply is a valid envelope");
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
