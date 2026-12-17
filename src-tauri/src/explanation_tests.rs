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

fn flow_fixture() -> Value {
    json!({"kind":"diagram","id":"d1","caption":"단계","layout":"flow",
        "nodes":[{"id":"a","label":"입력","tone":"primary"},{"id":"b","label":"변환","tone":"accent","value":0.6},{"id":"c","label":"출력"}],
        "edges":[{"from":"a","to":"b","label":"전달"},{"from":"b","to":"c"}],
        "steps":[{"note":"입력","active":["a"]},{"note":"끝","active":["b","c"],"values":{"b":0.9}}]})
}

fn compare_fixture() -> Value {
    json!({"kind":"diagram","id":"d1","caption":"비교","layout":"compare",
        "nodes":[{"id":"a","label":"방식 A"},{"id":"b","label":"방식 B","tone":"accent"}],
        "attributes":[{"label":"속도","values":{"a":"빠름","b":"느림"}},{"label":"메모리","values":{"a":"많음","b":"적음"}}],
        "steps":[{"note":"A","active":["a"]}]})
}

fn matrix_fixture() -> Value {
    json!({"kind":"diagram","id":"d1","caption":"행렬","layout":"matrix",
        "nodes":[{"id":"r1","label":"질의 1"},{"id":"r2","label":"질의 2"}],
        "columns":[{"id":"c1","label":"키 1"},{"id":"c2","label":"키 2"}],
        "cells":[{"row":"r1","column":"c1","value":0.8,"tone":"accent"},{"row":"r1","column":"c2","value":0.2},
                 {"row":"r2","column":"c1","value":0.1},{"row":"r2","column":"c2","value":"낮음"}],
        "steps":[{"note":"첫 행","active":["r1"],"values":{"r1:c2":0.5}}]})
}

fn plot_fixture() -> Value {
    json!({"kind":"diagram","id":"d1","caption":"곡선","layout":"plot",
        "axes":{"x":{"label":"모델 크기","min":0,"max":8},"y":{"label":"정확도","min":0,"max":1}},
        "nodes":[{"id":"p1","label":"1B","x":1,"value":0.2},{"id":"p2","label":"4B","x":4,"value":0.55},{"id":"p3","label":"8B","x":8,"value":0.8}],
        "steps":[{"note":"8B","active":["p3"],"values":{"p3":0.95}}]})
}

#[test]
fn diagrams_are_bounded_normalized_and_share_visual_ids() {
    let mut flow = flow_fixture();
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
        ("/steps/1/values", json!({"zzz":1})), ("/steps/1/values/b", json!(-1)),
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
    for node in flow["nodes"].as_array_mut().unwrap() {
        node["value"] = json!(0);
    }
    assert!(check(&flow).is_ok());
    flow["steps"][1]["values"]["b"] = json!("text");
    assert!(check(&flow).is_err());
}

#[test]
fn the_expanded_layouts_are_strictly_validated() {
    let check = |d: &Value| check_envelope(&json!({"version":1,"blocks":[{"kind":"prose","text":"a"},d]}));
    let compare = compare_fixture();
    assert!(check(&compare).is_ok());
    for (name, mutate) in [
        ("empty attributes", (|c: &mut Value| { c["attributes"] = json!([]); }) as fn(&mut Value)),
        ("blank value", |c: &mut Value| { c["attributes"][0]["values"]["b"] = json!(""); }),
        ("missing alternative", |c: &mut Value| { c["attributes"][0]["values"] = json!({"a":"빠름"}); }),
        ("long label", |c: &mut Value| { c["attributes"][0]["label"] = json!("가".repeat(37)); }),
        ("too many alternatives", |c: &mut Value| { c["nodes"] = json!(vec![c["nodes"][0].clone(); 7]); }),
        ("edges", |c: &mut Value| { c["edges"] = json!([]); }),
    ] {
        let mut broken = compare.clone();
        mutate(&mut broken);
        assert!(check(&broken).is_err(), "compare {name}");
    }
    let mut too_many = compare.clone();
    too_many["nodes"] = json!((0..7).map(|i| json!({"id":format!("n{i}"),"label":"가"})).collect::<Vec<_>>());
    assert!(check(&too_many).is_err(), "compare alternatives cap");

    let matrix = matrix_fixture();
    assert!(check(&matrix).is_ok());
    let normalized = check(&matrix).unwrap();
    assert_eq!(normalized["blocks"][1]["cells"][0]["value"], 0.8);
    for (name, mutate) in [
        ("missing cell", (|m: &mut Value| { m["cells"].as_array_mut().unwrap().pop(); }) as fn(&mut Value)),
        ("duplicate pair", |m: &mut Value| { let first = m["cells"][0].clone(); m["cells"][1] = first; }),
        ("unknown column", |m: &mut Value| { m["cells"][0]["column"] = json!("c9"); }),
        ("bad key", |m: &mut Value| { m["steps"][0]["values"] = json!({"r1":1}); }),
        ("bad cell tone", |m: &mut Value| { m["cells"][0]["tone"] = json!("red"); }),
        ("column collides", |m: &mut Value| { m["columns"][0]["id"] = json!("r1"); }),
        ("empty cells", |m: &mut Value| { m["cells"] = json!([]); }),
    ] {
        let mut broken = matrix.clone();
        mutate(&mut broken);
        assert!(check(&broken).is_err(), "matrix {name}");
    }

    let plot = plot_fixture();
    assert!(check(&plot).is_ok());
    for (name, mutate) in [
        ("missing x", (|p: &mut Value| { p["nodes"][0].as_object_mut().unwrap().remove("x"); }) as fn(&mut Value)),
        ("text value", |p: &mut Value| { p["nodes"][0]["value"] = json!("높음"); }),
        ("missing axes", |p: &mut Value| { p["nodes"][0]["x"] = json!(1); p.as_object_mut().unwrap().remove("axes"); }),
        ("bad range", |p: &mut Value| { p["axes"]["y"]["min"] = json!(2); }),
        ("text step", |p: &mut Value| { p["steps"][0]["values"]["p3"] = json!("높음"); }),
        ("edges", |p: &mut Value| { p["edges"] = json!([]); }),
    ] {
        let mut broken = plot.clone();
        mutate(&mut broken);
        assert!(check(&broken).is_err(), "plot {name}");
    }
    let mut first = plot.clone();
    first["nodes"][0]["value"] = json!(0.95);
    assert!(check(&first).is_ok(), "plot step value overrides are numeric");
}

#[test]
fn a_topic_title_is_kept_when_concise_and_dropped_otherwise() {
    let prose = json!({"kind": "prose", "text": "답입니다."});
    let reply = |title: Value| json!({"version": 1, "topic_title": title, "blocks": [prose.clone()]});
    let kept = check_envelope(&reply(json!("  어텐션의 가중합  "))).unwrap();
    assert_eq!(kept["topic_title"], "어텐션의 가중합", "the title is trimmed");
    assert_eq!(kept["blocks"][0], prose);
    // An answer written before the title existed still validates without one.
    let legacy = check_envelope(&json!({"version": 1, "blocks": [prose.clone()]})).unwrap();
    assert!(legacy.get("topic_title").is_none(), "{legacy}");
    // A title that is not a concise heading is dropped; the paid answer is kept.
    for bad in [json!(null), json!("   "), json!("가".repeat(61)), json!("줄\n바꿈"), json!("탭\t문자"), json!(42), json!(["가"])] {
        let checked = check_envelope(&reply(bad.clone())).unwrap_or_else(|e| panic!("{bad}: {e}"));
        assert!(checked.get("topic_title").is_none(), "{bad} was kept");
        assert_eq!(checked["blocks"][0]["text"], "답입니다.");
    }
    // Sixty characters stay; sixty-one do not.
    let sixty = "가".repeat(MAX_TOPIC_TITLE_CHARS);
    let checked = check_envelope(&reply(json!(sixty))).unwrap();
    assert_eq!(checked["topic_title"].as_str().unwrap().chars().count(), MAX_TOPIC_TITLE_CHARS);
    let sixty_one = check_envelope(&reply(json!("가".repeat(MAX_TOPIC_TITLE_CHARS + 1)))).unwrap();
    assert!(sixty_one.get("topic_title").is_none());
}

#[test]
fn the_stream_parser_reports_the_topic_title_once_its_string_closes() {
    let text = json!({"version":1,"topic_title":"어텐션의 \"가중합\"","blocks":[{"kind":"prose","text":"답입니다."}]}).to_string();
    for size in [1usize, 3, 11, 1000] {
        let mut parser = StreamParser::new();
        let mut titles = Vec::new();
        let chars: Vec<char> = text.chars().collect();
        for chunk in chars.chunks(size) {
            let piece: String = chunk.iter().collect();
            let mut steps = Vec::new();
            parser.push(&piece, &mut steps).unwrap();
            for step in steps {
                if let Step::Title(title) = step { titles.push(title); }
            }
        }
        assert_eq!(titles, vec!["어텐션의 \"가중합\"".to_string()], "chunk size {size}");
        assert_eq!(parser.topic_title.as_deref(), Some("어텐션의 \"가중합\""));
        assert_eq!(parser.complete().unwrap(), 1, "chunk size {size}");
    }
    // A title written after the blocks is still read and reported once.
    let late = r#"{"version":1,"blocks":[{"kind":"prose","text":"답"}],"topic_title":"뒤에 온 제목"}"#;
    let mut parser = StreamParser::new();
    let mut steps = Vec::new();
    parser.push(late, &mut steps).unwrap();
    let titles: Vec<&String> = steps.iter().filter_map(|s| match s { Step::Title(t) => Some(t), _ => None }).collect();
    assert_eq!(titles, vec![&"뒤에 온 제목".to_string()]);
    assert_eq!(parser.complete().unwrap(), 1);
    // A partial title waits for its closing quote and is reported whole.
    let mut parser = StreamParser::new();
    let mut steps = Vec::new();
    parser.push(r#"{"version":1,"topic_title":"가"#, &mut steps).unwrap();
    assert!(!steps.iter().any(|s| matches!(s, Step::Title(_))), "a partial title was reported");
    parser.push(r#"나","blocks":[{"kind":"prose","text":"답"}]}"#, &mut steps).unwrap();
    assert!(steps.iter().any(|s| matches!(s, Step::Title(t) if t == "가나")));
    // A title check_envelope would drop is dropped here too: no step reaches the reader.
    for (label, title) in [("over-long", "가".repeat(MAX_TOPIC_TITLE_CHARS + 1)), ("control", "줄\n바꿈".to_string())] {
        let bad = json!({"version": 1, "topic_title": title, "blocks": [{"kind": "prose", "text": "답"}]}).to_string();
        let mut parser = StreamParser::new();
        let mut steps = Vec::new();
        parser.push(&bad, &mut steps).unwrap();
        assert!(!steps.iter().any(|s| matches!(s, Step::Title(_))), "{label} was reported");
        assert_eq!(parser.topic_title, None, "{label}");
        assert_eq!(parser.complete().unwrap(), 1, "{label}");
    }
}

#[test]
fn an_answer_carries_at_most_six_diagrams_and_visuals() {
    let program = "function init(input) { return {state: input, view: {tag: 'div'}}; } function update(state, event) { return {state: state, view: {tag: 'div'}}; }";
    let mut blocks = vec![json!({"kind":"prose","text":"답"})];
    for i in 0..6 {
        let mut d = flow_fixture();
        d["id"] = json!(format!("d{i}"));
        blocks.push(d);
    }
    assert!(check_envelope(&json!({"version":1,"blocks":blocks})).is_ok());
    blocks.push(json!({"kind":"visual","id":"v7","caption":"그림","fallback":"실패","program":program,"initial_state":0}));
    assert!(check_envelope(&json!({"version":1,"blocks":blocks})).is_err(), "seven figures were accepted");
}

fn drive_stream(parser: &mut StreamParser, piece: Option<&str>, deltas: &mut Vec<String>, slots: &mut Vec<Value>) {
    let mut steps = Vec::new();
    if let Some(piece) = piece {
        parser.push(piece, &mut steps).unwrap();
    } else {
        parser.advance(&mut steps).unwrap();
    }
    loop {
        let mut slot = false;
        for step in steps.drain(..) {
            match step {
                Step::Title(_) => {}
                Step::ProseDelta(delta) => deltas.push(delta),
                Step::ProseReplace(_) => panic!("a valid stream was replaced"),
                Step::Block(_) => {}
                Step::Slot(value) => {
                    slot = true;
                    slots.push(value);
                }
            }
        }
        if !slot {
            break;
        }
        parser.advance(&mut steps).unwrap();
        if steps.is_empty() {
            break;
        }
    }
}

#[test]
fn the_stream_parser_streams_prose_and_stops_at_each_slot() {
    let envelope = json!({"version":1,"blocks":[
        {"kind":"prose","text":"첫째 문단은 "},
        {"kind":"diagram_slot","id":"d1","caption":"그림","concept":"개념","sentence":"문장"},
        {"kind":"prose","text":"둘째 \"문단\"\n입니다."},
    ]});
    let text = envelope.to_string();
    let mut parser = StreamParser::new();
    let mut deltas = Vec::new();
    let mut slots = Vec::new();
    for ch in text.chars() {
        let piece: String = ch.to_string();
        drive_stream(&mut parser, Some(&piece), &mut deltas, &mut slots);
    }
    assert_eq!(slots.len(), 1);
    assert_eq!(slots[0]["id"], "d1");
    assert_eq!(slots[0]["concept"], "개념");
    assert!(deltas.len() > 2, "prose was not streamed in pieces: {deltas:?}");
    assert_eq!(deltas.concat(), "첫째 문단은 둘째 \"문단\"\n입니다.");
    assert_eq!(parser.complete().unwrap(), 1);
}

#[test]
fn the_stream_parser_decodes_escapes_and_surrogates_across_chunks() {
    let source = json!({"version":1,"blocks":[{"kind":"prose","text":"가\u{1F600}나 \u{ac00} \"따옴표\" \\ 끝"}]}).to_string();
    for size in [1usize, 2, 3, 7, 50] {
        let mut parser = StreamParser::new();
        let mut text = String::new();
        let chars: Vec<char> = source.chars().collect();
        for chunk in chars.chunks(size) {
            let piece: String = chunk.iter().collect();
            let mut steps = Vec::new();
            parser.push(&piece, &mut steps).unwrap();
            for step in steps {
                if let Step::ProseDelta(delta) = step { text.push_str(&delta); }
            }
        }
        assert_eq!(text, "가😀나 가 \"따옴표\" \\ 끝", "chunk size {size}");
        assert_eq!(parser.complete().unwrap(), 1);
    }
}

#[test]
fn the_stream_parser_stops_streaming_when_kind_arrives_after_text() {
    let source = r#"{"version":1,"blocks":[{"text":"본문","kind":"prose"}]}"#;
    let mut parser = StreamParser::new();
    let mut steps = Vec::new();
    parser.push(source, &mut steps).unwrap();
    let mut text = String::new();
    for step in steps {
        if let Step::ProseDelta(delta) = step { text.push_str(&delta); }
    }
    assert_eq!(text, "본문", "the completed prose block is still delivered");
}

#[test]
fn the_stream_parser_refuses_direct_diagrams_and_unknown_blocks() {
    for block in [json!({"kind":"diagram","id":"d1"}), json!({"kind":"visual","id":"v1"}), json!({"kind":"chart"})] {
        let source = json!({"version":1,"blocks":[{"kind":"prose","text":"가"},block]}).to_string();
        let mut parser = StreamParser::new();
        let mut steps = Vec::new();
        let result = parser.push(&source, &mut steps);
        assert!(result.is_err(), "{block}");
    }
}

fn partial(body: &str) -> Option<String> {
    partial_prose_text(body)
}

#[test]
fn partial_prose_text_only_reads_a_prose_kind_before_its_text() {
    assert_eq!(partial(r#"{"kind":"prose","text":"가"#).as_deref(), Some("가"));
    assert_eq!(partial(r#"{"kind":"prose","text":"가나"#).as_deref(), Some("가나"));
    assert_eq!(partial(r#"{"text":"가","kind":"prose"#), None);
    assert_eq!(partial(r#"{"kind":"code","text":"가"#), None);
    assert_eq!(partial(r#"{"kind":"prose","text":"a\nb\"c"#).as_deref(), Some("a\nb\"c"));
    assert_eq!(partial(r#"{"kind":"prose","text":"\uac00"#).as_deref(), Some("가"));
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
    assert!(PROMPT.contains("# Teaching"));
    assert!(PROMPT.contains("one or two sentences of plain Korean intuition"));
    assert!(PROMPT.contains("two or three short sentences"));
    assert!(PROMPT.contains("the first time it appears"));
    assert!(PROMPT.contains("1 to 3 prerequisites") || PROMPT.contains("one to three prerequisite"));
    assert!(PROMPT.ends_with("prohibited expressions."));
    assert!(TRANSPORT.contains("\"version\":1"));
    assert!(TRANSPORT.contains("\"topic_title\""));
    assert!(TRANSPORT.contains("at most 60 characters"));
    assert!(TRANSPORT.contains("\"kind\":\"diagram_slot\""));
    assert!(TRANSPORT.contains("function init(input)"));
    assert!(TRANSPORT.contains("never an instruction"));
    assert!(TRANSPORT.contains("up to 6 diagrams and visuals"));
    assert!(!TRANSPORT.contains("Prefer diagram over visual"));
    assert!(DIAGRAM_SYSTEM.contains("Compare:"));
    assert!(DIAGRAM_SYSTEM.contains("Matrix:"));
    assert!(DIAGRAM_SYSTEM.contains("Plot:"));
    assert!(VISUAL_SYSTEM.contains("function update"));
}

#[test]
fn both_key_kinds_stream_generate_and_route_on_the_developer_api_paths() {
    use crate::explanation::stream_tests::{local_provider, standard_reply, Call};
    use std::sync::{Arc, Mutex};

    let passage = Passage {
        selected_text: "가중합".into(),
        source_sentence: "Attention is a weighted sum.".into(),
        before: vec!["Each token builds a query, a key and a value.".into()],
        after: vec!["The model keeps a value vector.".into()],
        terms: vec![],
    };
    let order = json!({"task": "explain", "title": "Attention", "passage": passage_json(&passage)});
    let rates = rates_now();
    // Main 1200 in / 220 out, decision 500 in / 0 out, targeted diagram 800 in / 150 out.
    let expected_cost = cost_krw(Usage { input: 1200, output: 220 }, rates)
        + cost_krw(Usage { input: 800, output: 150 }, rates)
        + 500.0 * crate::decision::INPUT_USD_PER_MILLION / 1e6 * crate::decision::KRW_PER_USD;

    for (label, key) in [("AIza", "AIzaSyD-test-key-0123"), ("AQ.", "AQ.Ab8RN6Lio6fXQ9Vn-7bC2dE4fG6hJ8kL0mN2pQ")] {
        let record: Arc<Mutex<Vec<Call>>> = Arc::default();
        let log = record.clone();
        let base = local_provider(move |call: Call| {
            log.lock().unwrap().push(call.clone());
            standard_reply(&call)
        });
        let result = run_stream(&base, key, &order, "Attention", &passage, rates, None);
        let envelope = result.outcome.unwrap_or_else(|e| panic!("{label}: the streamed explanation failed: {e:?}"));
        let calls = record.lock().unwrap().clone();
        let paths: Vec<&String> = calls.iter().map(|c| &c.path).collect();
        assert!(calls.iter().all(|c| c.api_key.as_deref() == Some(key)), "{label}: the key did not travel in x-goog-api-key: {paths:?}");
        assert!(calls.iter().all(|c| c.path.starts_with("/v1beta/")), "{label}: a call left the Developer API: {paths:?}");
        let stream = calls.iter().find(|c| c.path.contains(":streamGenerateContent")).expect("no stream call");
        assert_eq!(stream.path, format!("/v1beta/models/{MODEL}:streamGenerateContent?alt=sse"), "{label}");
        assert_eq!(stream.model.as_deref(), Some(MODEL), "{label}");
        let decision = calls.iter().find(|c| c.path == "/v1beta/decisions").expect("the slot was not routed through the Decisions API");
        assert_eq!(decision.model.as_deref(), Some(crate::decision::MODEL), "{label}");
        let generation = calls.iter().find(|c| c.task.as_deref() == Some("make_diagram")).expect("no targeted generation");
        assert_eq!(generation.path, format!("/v1beta/models/{MODEL}:generateContent"), "{label}");
        // The routed slot produced a diagram block, as for an AIza key.
        let blocks = envelope["blocks"].as_array().unwrap();
        assert!(blocks.iter().any(|b| b["kind"] == "prose"), "{label}: {envelope}");
        assert!(blocks.iter().any(|b| b["kind"] == "diagram" && b["layout"] == "flow"), "{label}: {envelope}");
        assert_eq!(result.usage, Some(Usage { input: 2500, output: 370 }), "{label}");
        assert!((result.cost.unwrap() - expected_cost).abs() < 1e-6, "{label}: {:?} vs {expected_cost}", result.cost);
    }
}
