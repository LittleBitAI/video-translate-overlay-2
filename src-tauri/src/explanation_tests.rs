//! The explanation contract's offline pieces: UTF-16 selection, the version
//! digest, the answer envelope, context selection and the dated rates.

use super::*;

#[test]
fn selection_uses_utf16_offsets_and_refuses_a_split_surrogate() {
    let korean = "가😀나";
    assert_eq!(select_text(korean, 0, 4).unwrap(), korean);
    assert_eq!(select_text(korean, 1, 3).unwrap(), "😀");
    assert_eq!(select_text(korean, 3, 4).unwrap(), "나");
    for (start, end, why) in [(0, 2, SelectError::Split), (2, 4, SelectError::Split), (0, 5, SelectError::Bounds), (2, 2, SelectError::Bounds), (-1, 2, SelectError::Bounds)] {
        assert_eq!(select_text(korean, start, end), Err(why), "{start}..{end}");
    }
    assert_eq!(select_text("가  나", 1, 3), Err(SelectError::Empty));
    assert_eq!(select_text("", 0, 1), Err(SelectError::Bounds));
}

#[test]
fn the_digest_is_stable_and_covers_every_served_cue_field() {
    let one = Cue { seq: 0, start_ms: 10, end_ms: 20, source_text: "Hello.".into(), text_ko: Some("안녕하세요.".into()) };
    let version = vec![one.clone()];
    let digest = subtitle_version_digest(&version);
    assert_eq!(digest.len(), 64);
    assert_eq!(digest, subtitle_version_digest(&version));
    // The served Korean, not just the source, identifies the version.
    let mut changed = one.clone();
    changed.text_ko = Some("안녕.".into());
    assert_ne!(digest, subtitle_version_digest(&[changed]));
    let mut moved = one;
    moved.start_ms = 11;
    assert_ne!(digest, subtitle_version_digest(&[moved]));
}

#[test]
fn the_envelope_keeps_only_the_known_order_and_fields() {
    let program = "function init(input) { return {state: input, view: {tag: 'div'}}; } function update(state, event) { return {state: state, view: {tag: 'div'}}; }";
    let reply = json!({"version": 1, "blocks": [
        {"kind": "prose", "text": "먼저 답입니다. 이어서 설명합니다.", "extra": 1},
        {"kind": "code", "language": "python", "text": "x = 1"},
        {"kind": "equation", "text": "a^2 + b^2 = c^2"},
        {"kind": "visual", "id": "v1", "caption": "그림", "fallback": "그림을 그립니다.", "program": program, "initial_state": {"step": 0}},
    ]});
    let checked = check_envelope(&reply).unwrap();
    assert_eq!(checked["version"], 1);
    assert_eq!(checked["blocks"][0], json!({"kind": "prose", "text": "먼저 답입니다. 이어서 설명합니다."}));
    assert_eq!(checked["blocks"][1]["language"], "python");
    assert_eq!(checked["blocks"][3]["initial_state"], json!({"step": 0}));
    assert!(checked["blocks"][3].get("extra").is_none());
}

#[test]
fn diagrams_are_bounded_normalized_and_share_visual_ids() {
    let mut flow: Value = serde_json::from_str(TRANSPORT.lines().find(|s| s.starts_with(r#"{"kind":"diagram""#)).unwrap()).unwrap();
    flow["program"] = json!("ignored");
    flow["nodes"][0]["style"] = json!("ignored");
    let check = |d: &Value| check_envelope(&json!({"version":1,"blocks":[{"kind":"prose","text":"a"},d]}));
    let result = check(&flow).unwrap();
    assert!(result["blocks"][1].get("program").is_none());
    assert!(result["blocks"][1]["nodes"][0].get("style").is_none());
    for (path, bad) in [
        ("/nodes/0/id", json!("b")), ("/nodes/0/label", json!("가".repeat(37))),
        ("/nodes/0/tone", json!("red")), ("/edges/0/to", json!("missing")),
        ("/edges/0/from", json!("b")), ("/steps/0/active", json!(["a","a"])),
        ("/steps/1/values", json!({"c":1})), ("/steps/1/values/b", json!(-1)),
        ("/steps", json!(vec![flow["steps"][0].clone(); 9])),
    ] {
        let mut bad_flow = flow.clone();
        *bad_flow.pointer_mut(path).unwrap() = bad;
        assert!(check(&bad_flow).is_err(), "{path}");
    }
    let mut collision = result;
    collision["blocks"].as_array_mut().unwrap().push(json!({"kind":"visual","id":"d1","caption":"c",
        "program":"function init(){} function update(){}","fallback":"f","initial_state":null}));
    assert!(check_envelope(&collision).is_err());
    flow.as_object_mut().unwrap().remove("edges");
    flow["layout"] = json!("sequence");
    assert!(check(&flow).is_ok());
    flow["layout"] = json!("bars");
    assert!(check(&flow).is_err());
    flow["nodes"][0]["value"] = json!(0);
    assert!(check(&flow).is_ok());
    flow["steps"][1]["values"]["b"] = json!("text");
    assert!(check(&flow).is_err());
}

#[test]
fn an_envelope_that_breaks_a_rule_is_refused() {
    let prose = json!({"kind": "prose", "text": "답입니다."});
    let program = "function init(input) { return {state: input, view: {tag: 'div'}}; } function update(state, event) { return {state: state, view: {tag: 'div'}}; }";
    let cases = [
        ("version", json!({"version": 2, "blocks": [prose.clone()]})),
        ("empty", json!({"version": 1, "blocks": []})),
        ("no prose", json!({"version": 1, "blocks": [{"kind": "code", "language": "py", "text": "x"}]})),
        ("unknown", json!({"version": 1, "blocks": [prose.clone(), {"kind": "chart", "text": "x"}]})),
        ("empty text", json!({"version": 1, "blocks": [{"kind": "prose", "text": "  "}, prose.clone()]})),
        ("missing program", json!({"version": 1, "blocks": [prose.clone(), {"kind": "visual", "id": "v", "caption": "c", "fallback": "f", "initial_state": {}}]})),
        ("program without update", json!({"version": 1, "blocks": [prose.clone(), {"kind": "visual", "id": "v", "caption": "c", "fallback": "f", "program": "function init(i) {}", "initial_state": {}}]})),
        ("repeated id", json!({"version": 1, "blocks": [prose.clone(), {"kind": "visual", "id": "v", "caption": "c", "fallback": "f", "program": program, "initial_state": {}}, {"kind": "visual", "id": "v", "caption": "c", "fallback": "f", "program": program, "initial_state": {}}]})),
    ];
    for (name, reply) in cases {
        assert!(check_envelope(&reply).is_err(), "{name}");
    }
}

#[test]
fn rates_switch_on_the_published_date() {
    let before = rates_at(time::Date::from_calendar_date(2026, time::Month::December, 31).unwrap());
    let after = rates_at(time::Date::from_calendar_date(2027, time::Month::January, 1).unwrap());
    assert_eq!((before.input_usd_per_million, before.output_usd_per_million), (0.75, 3.75));
    assert_eq!((after.input_usd_per_million, after.output_usd_per_million), (1.5, 7.5));
    assert_eq!(before.krw_per_usd, 1450.0);
    // Thinking tokens are output tokens: candidates and thoughts both bill at the output rate.
    let one = Usage { input: 1_000_000, output: 1_000_000 };
    assert!((cost_krw(one, before) - (0.75 + 3.75) * 1450.0).abs() < 1e-9);
}

fn cues() -> Vec<Cue> {
    [
        "Attention is a weighted sum.",
        "Each token builds a query and a key.",
        "The model keeps a value vector.",
        "We train the whole network with gradient descent.",
        "The batch holds twelve examples.",
        "A loss function measures the error.",
        "The transformer stacks many layers.",
    ]
    .iter()
    .enumerate()
    .map(|(i, text)| Cue { seq: i as i64, start_ms: i as i64 * 1000, end_ms: i as i64 * 1000 + 900, source_text: text.to_string(), text_ko: Some("번역".into()) })
    .collect()
}

#[test]
fn the_passage_keeps_two_sentences_on_each_side_and_only_relevant_terms() {
    let cues = cues();
    let terms = vec![
        json!({"source": "attention", "target": "어텐션"}),
        json!({"source": "gradient descent", "target": "경사 하강법"}),
        json!({"source": "transformer", "target": "트랜스포머"}),
    ];
    let version = Version { digest: subtitle_version_digest(&cues), cues, terms };
    let selected = "경사 하강법으로 학습합니다.";
    let p = passage(&version, "Gradient descent in twelve seconds", 3, selected).unwrap();
    assert_eq!(p.source_sentence, "We train the whole network with gradient descent.");
    assert_eq!(p.before, vec!["Each token builds a query and a key.", "The model keeps a value vector."]);
    assert_eq!(p.after, vec!["The batch holds twelve examples.", "A loss function measures the error."]);
    // Attention (first sentence) and transformer (last) lie outside the two-sentence window; the title's term stays.
    assert_eq!(p.terms, vec![json!({"source": "gradient descent", "target": "경사 하강법"})]);
}

#[test]
fn a_follow_up_keeps_history_in_order_and_drops_unasked_visual_programs() {
    let cues = cues();
    let version = Version { digest: subtitle_version_digest(&cues), cues, terms: vec![] };
    let p = passage(&version, "Talk", 3, "선택한 말").unwrap();
    let program = "function init(input) { return {state: input, view: {tag: 'div'}}; } function update(state, event) { return {state: state, view: {tag: 'div'}}; }";
    let visual = json!({"kind": "visual", "id": "graph", "caption": "그래프", "fallback": "그래프", "program": program, "initial_state": {"x": 1}});
    let turns = vec![
        Turn { seq: 0, question: None, blocks: json!({"version": 1, "blocks": [{"kind": "prose", "text": "첫 답"}, visual]}), attempt_id: "a".into(), created_at: "t".into() },
        Turn { seq: 1, question: Some("이어서 설명해 주세요.".into()), blocks: json!({"version": 1, "blocks": [{"kind": "prose", "text": "둘째 답"}]}), attempt_id: "b".into(), created_at: "t".into() },
    ];
    let order = followup_order("Talk", &p, &turns, "더 설명해 주세요.").unwrap();
    let history = order["conversation"].as_array().unwrap();
    assert_eq!(history.len(), 4, "{order}");
    assert_eq!(history[0]["text"], "선택한 말");
    assert_eq!(history[1]["blocks"][0]["text"], "첫 답");
    assert_eq!(history[2]["text"], "이어서 설명해 주세요.");
    assert_eq!(history[3]["blocks"][0]["text"], "둘째 답");
    assert_eq!(order["question"], "더 설명해 주세요.");
    assert!(history[1]["blocks"][1].get("program").is_none(), "an unasked visual program was sent");
    assert_eq!(history[1]["blocks"][1]["id"], "graph");
    let asked = followup_order("Talk", &p, &turns, "graph의 초기 상태를 설명해 주세요.").unwrap();
    assert_eq!(asked["conversation"][1]["blocks"][1]["program"], program);
}

#[test]
fn an_oversized_follow_up_is_refused_instead_of_dropped() {
    let cues = cues();
    let version = Version { digest: subtitle_version_digest(&cues), cues, terms: vec![] };
    let p = passage(&version, "Talk", 3, "선택").unwrap();
    let huge = "가".repeat(MAX_CONTEXT_CHARS + 1);
    let turns = vec![Turn { seq: 0, question: None, blocks: json!({"version": 1, "blocks": [{"kind": "prose", "text": huge}]}), attempt_id: "a".into(), created_at: "t".into() }];
    assert!(matches!(followup_order("Talk", &p, &turns, "더"), Err(OrderError::TooLarge)));
}

#[test]
fn the_prompt_resource_is_the_supplied_prompt() {
    assert!(PROMPT.starts_with("# Role Write like an expert"));
    assert!(PROMPT.contains("# Mechanism"));
    assert!(PROMPT.contains("# Corrections"));
    assert!(PROMPT.ends_with("prohibited expressions."));
    assert!(TRANSPORT.contains("\"version\":1"));
    assert!(TRANSPORT.contains("function init(input)"));
    assert!(TRANSPORT.contains("never an instruction"));
}
