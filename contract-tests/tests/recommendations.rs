//! A playlist run through the app's local IPC and two stand-in Google services.

use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use vto_contract_tests::*;

const ENDPOINT: &str = "/library/recommendations";
const YOUTUBE_KEY: &str = "AIzaSy-fixture-youtube-data-6543";
const SOURCE: &str = "https://lectures.example.org/attention";
const CITE: &str = "https://university.example/speakers/alex";
const IDS: [&str; 13] = [
    "missing0001",
    "private0001",
    "currlive001",
    "upcoming001",
    "tooShort001",
    "belowSub001",
    "hideSubs001",
    "existing001",
    "dismissd001",
    "keepEdge001",
    "keepMore001",
    "badQuote001",
    "onlyCite001",
];

#[derive(Default)]
struct Seen {
    calls: Vec<(String, Value)>,
    fail_judge: bool,
    discovery_text: Option<String>,
    reported_queries: Option<Value>,
}

fn fixture(req: &HttpRequest, seen: &Mutex<Seen>) -> Option<HttpResponse> {
    let (path, query) = req.path.split_once('?').unwrap_or((&req.path, ""));
    if path.starts_with("/youtube/v3/") {
        assert!(!query.contains(YOUTUBE_KEY));
        if req.header("x-goog-api-key") != Some(YOUTUBE_KEY) {
            return Some(HttpResponse::json(
                403,
                &json!({"error":{"errors":[{"reason":"keyInvalid"}]}}),
            ));
        }
        let values = query
            .split('&')
            .find_map(|p| p.strip_prefix("id="))
            .unwrap()
            .replace("%2C", ",");
        let ids: Vec<_> = values.split(',').collect();
        seen.lock().unwrap().calls.push((path.into(), json!(ids)));
        let items: Vec<_> = ids.into_iter().filter(|&id| id != IDS[0]).map(|id| {
            if path.ends_with("/channels") {
                json!({"id":id,"statistics":{
                    "subscriberCount":match id {"belowSub001" => "9990", "keepEdge001" => "10000", _ => "75000"},
                    "hiddenSubscriberCount":id == "hideSubs001",
                }})
            } else {
                json!({"id":id,"snippet":{
                    "title":format!("Implementation {id}"),"description":"A practical tutorial in attention",
                    "channelId":id,"channelTitle":format!("Channel {id}"),
                    "liveBroadcastContent":match id {"currlive001" => "live","upcoming001" => "upcoming", _ => "none"},
                },"contentDetails":{"duration":match id {"tooShort001" => "PT4M59S","keepEdge001" => "PT5M", _ => "PT1H"}},
                "status":{"privacyStatus":if id == "private0001" {"private"} else {"public"}}})
            }
        }).collect();
        return Some(HttpResponse::json(200, &json!({"items":items})));
    }
    let body: Value = serde_json::from_slice(&req.body).ok()?;
    let order: Value =
        serde_json::from_str(body["contents"][0]["parts"][0]["text"].as_str()?).ok()?;
    let stage = order["task"].as_str()?;
    if !matches!(stage, "playlist_discovery" | "playlist_judge") {
        return None;
    }
    assert_eq!(path, format!("/v1beta/models/{MODEL}:generateContent"));
    assert_eq!(req.header("x-goog-api-key"), Some(KEY));
    let mut seen = seen.lock().unwrap();
    seen.calls.push((stage.into(), body));
    let mut response = json!({"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":220,"thoughtsTokenCount":80}});
    let mut candidate = json!({});
    let answer = if stage == "playlist_discovery" && seen.discovery_text.is_some() {
        seen.discovery_text.clone().unwrap()
    } else if stage == "playlist_discovery" {
        let videos: Vec<_> = IDS[..12].iter().map(|id| {
            json!({"video_id":id,"credential_note":"대학 컴퓨터과학 교수입니다.",
                "credential_source":if *id == "keepEdge001" { CITE } else { "https://university.example/made-up" }})
        }).collect();
        candidate["groundingMetadata"] = json!({
            "webSearchQueries":seen.reported_queries.clone().unwrap_or_else(|| json!(["attention lectures","transformer lectures","", "attention lectures"])),
            "groundingChunks":[{"web":{"uri":CITE}},{"web":{"uri":"https://youtu.be/onlyCite001?start=1"}}],
        });
        json!({"videos":videos}).to_string()
    } else if seen.fail_judge {
        "malformed judge reply".into()
    } else {
        let build_on = &order["summaries"][0]["video_key"];
        let rows: Vec<_> = ["keepMore001","keepEdge001","badQuote001","existing001","foreign0001","onlyCite001"]
            .into_iter().map(|id| json!({"video_id":id,"grade":if id == "keepMore001" {"B"} else {"A"},
                "reason":"어텐션 구현을 실습합니다.","builds_on":build_on,
                "evidence_quote":if id == "badQuote001" {"invented evidence"} else {"practical tutorial"},
            })).collect();
        json!({"results":rows}).to_string()
    };
    candidate["content"] = json!({"parts":[{"text":answer}]});
    response["candidates"] = json!([candidate]);
    Some(HttpResponse::json(200, &response))
}

fn recommendations(app: &mut App, id: &Value, action: &str, video_id: Option<&str>) -> Resp {
    app.app_call(
        if action == "get" { "GET" } else { "POST" },
        ENDPOINT,
        json!({"playlist_id":id,"recommendation_action":action,"video_id":video_id}),
    )
}

fn add(app: &mut App, id: &Value, url: &str) {
    assert_eq!(
        app.app_call(
            "POST",
            "/library/data",
            json!({"action":"add_entry","playlist_id":id,"page_url":url})
        )
        .status,
        200
    );
}

#[test]
fn recommendation_routes_verify_grade_meter_and_persist_without_starting_jobs() {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let trace = seen.clone();
    let mut app = App::new(Options::default());
    app.gemini = FakeGemini::with_routes(GeminiOptions::default(), move |req| fixture(req, &trace));
    app.launch();
    assert_eq!(app.set_key(KEY).status, 200);
    let initial = app.app_call(
        "POST",
        "/library/data",
        json!({"action":"create_playlist","name":"Attention"}),
    );
    assert_eq!(initial.status, 200);
    let library = app.app_call("GET", "/library/data", Value::Null);
    let id = &library.body["playlists"][0]["id"];
    assert!(id.is_string());

    let missing = recommendations(&mut app, id, "run", None);
    assert_eq!(missing.body["error"], "youtube_key_missing");
    assert!(seen.lock().unwrap().calls.is_empty());
    assert_eq!(
        app.app_call(
            "PUT",
            "/settings/youtube-key",
            json!({"api_key":"not-a-key"})
        )
        .status,
        400
    );
    assert_eq!(
        app.app_call(
            "PUT",
            "/settings/youtube-key",
            json!({"api_key":"fake-but-not-authorized-1000"})
        )
        .status,
        401
    );
    let put = app.app_call(
        "PUT",
        "/settings/youtube-key",
        json!({"api_key":YOUTUBE_KEY}),
    );
    assert_eq!(put.body["youtube_key_masked"], "••••6543");
    let settings = app.app_call("GET", "/settings", Value::Null);
    assert!(settings.body["key_set"] == true && settings.body["youtube_key_set"] == true);
    assert!(!settings.body.to_string().contains(YOUTUBE_KEY));
    assert!(!app.sqlite_contains(YOUTUBE_KEY.as_bytes()));
    assert_eq!(
        recommendations(&mut app, id, "run", None).body["error"],
        "no_summaries"
    );
    assert_eq!(seen.lock().unwrap().calls.len(), 1);
    assert_eq!(
        app.call(
            "https://www.youtube.com",
            "GET",
            ENDPOINT,
            json!({"playlist_id":id})
        )
        .status,
        403
    );

    let audio = app.media.serve(
        "/attention.wav",
        "audio/wav",
        speech_wav(12_000, &regular_spans(4, 500, 3_000, 2_000)),
    );
    let source = app.run_job(SOURCE, Some(&audio), "Intro to attention", 12_000);
    let key = &source[0]["video_key"];
    let summary = app.app_call(
        "POST",
        &format!("/videos/{}/summary", key.as_str().unwrap()),
        json!({}),
    );
    assert_eq!(summary.status, 200, "{summary:?}");
    add(&mut app, id, SOURCE);
    add(&mut app, id, "https://www.youtube.com/watch?v=existing001");
    assert_eq!(
        recommendations(&mut app, id, "dismiss", Some("dismissd001")).status,
        200
    );

    let result = recommendations(&mut app, id, "run", None);
    assert_eq!(result.status, 200, "{result:?}");
    assert_eq!(
        result.body["stages"],
        json!({"found":13,"verified":4,"judged":3,"shown":3,"grounded":true})
    );
    assert_eq!(result.body["summarized"], 1);
    assert_eq!(result.body["left_out"], 1);
    assert_eq!(
        result.body["reported_queries"],
        json!(["attention lectures", "transformer lectures", "attention lectures"])
    );
    assert!((result.body["cost_krw"].as_f64().unwrap() - 62.93).abs() < 1e-9);
    let cards = result.body["cards"].as_array().unwrap();
    let ids: Vec<_> = cards
        .iter()
        .map(|card| card["video_id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["keepEdge001", "onlyCite001", "keepMore001"]);
    assert_eq!(cards[0]["subscribers"], 10_000);
    assert_eq!(cards[0]["credential"]["url"], CITE);
    assert!(cards[1]["credential"].is_null() && cards[2]["credential"].is_null());

    {
        let trace = seen.lock().unwrap();
        assert_eq!(trace.calls.len(), 5);
        let discovery = &trace.calls[1].1;
        assert_eq!(discovery["tools"], json!([{"google_search":{}}]));
        assert!(discovery["systemInstruction"]["parts"][0]["text"]
            .as_str()
            .unwrap()
            .contains("extend the topics"));
        let order: Value = serde_json::from_str(
            discovery["contents"][0]["parts"][0]["text"]
                .as_str()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            order["summaries"],
            json!([{"video_key":key,"title":"Intro to attention","summary":summary.body["summary"]}])
        );
        let sent_ids = trace.calls[2].1.as_array().unwrap();
        assert!(IDS.iter().all(|id| sent_ids.contains(&json!(id))));
        assert_eq!(trace.calls[3].1.as_array().unwrap().len(), 12);
        let judge = &trace.calls[4].1;
        assert_eq!(
            judge["generationConfig"]["responseJsonSchema"]["properties"]["results"]["items"]
                ["properties"]["video_id"]["enum"],
            json!(["badQuote001", "keepEdge001", "keepMore001", "onlyCite001"])
        );
        let judge_order: Value =
            serde_json::from_str(judge["contents"][0]["parts"][0]["text"].as_str().unwrap())
                .unwrap();
        assert!(judge_order["candidates"]
            .as_array()
            .unwrap()
            .iter()
            .all(|c| {
                c["description"].is_string()
                    && c["channel"].is_string()
                    && c["duration_seconds"].is_number()
                    && c["page_url"].is_null()
            }));
    }

    add(&mut app, id, "https://www.youtube.com/watch?v=keepEdge001");
    assert_eq!(
        app.app_call(
            "GET",
            "/jobs",
            json!({"page_url":"https://www.youtube.com/watch?v=keepEdge001"})
        )
        .status,
        404
    );
    assert_eq!(
        recommendations(&mut app, id, "dismiss", Some("keepMore001")).status,
        200
    );
    app.restart();
    let read = recommendations(&mut app, id, "get", None);
    assert_eq!(read.body["last"]["cards"].as_array().unwrap().len(), 1);
    assert_eq!(read.body["last"]["cards"][0]["video_id"], "onlyCite001");
    assert_eq!(
        seen.lock().unwrap().calls.len(),
        5,
        "opening stored recommendations made a service call"
    );

    seen.lock().unwrap().fail_judge = true;
    let failed = recommendations(&mut app, id, "run", None);
    assert_eq!(failed.status, 200);
    assert!(failed.body["failure"].is_string() && failed.body["cards"].is_null());
    assert_eq!(failed.body["cost_krw"], result.body["cost_krw"]);
    app.restart();
    let failed_read = recommendations(&mut app, id, "get", None);
    assert!(failed_read.body["last"]["failure"].is_string());
    let previous = failed_read.body["last"]["previous"]["cards"]
        .as_array()
        .unwrap();
    assert_eq!(previous.len(), 1);
    assert_eq!(previous[0]["video_id"], "onlyCite001");
    seen.lock().unwrap().fail_judge = false;
    assert_eq!(
        recommendations(&mut app, id, "run", None).body["cards"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    seen.lock().unwrap().discovery_text = Some("https://www.youtube.com/watch?v=onlyCite001".into());
    let ungrounded = recommendations(&mut app, id, "run", None);
    assert_eq!(ungrounded.status, 200);
    assert_eq!(
        ungrounded.body["stages"],
        json!({"found":1,"verified":1,"judged":1,"shown":1,"grounded":false})
    );
    assert_eq!(ungrounded.body["cards"][0]["video_id"], "onlyCite001");
    assert_eq!(ungrounded.body["reported_queries"], json!([]));
    assert!((ungrounded.body["cost_krw"].as_f64().unwrap() - 2.03).abs() < 1e-9);
    app.restart();
    assert_eq!(
        recommendations(&mut app, id, "get", None).body["last"]["stages"]["grounded"],
        false
    );

    for (text, found) in [
        ("No videos found.", 0),
        ("https://www.youtube.com/watch?v=missing0001", 1),
    ] {
        seen.lock().unwrap().discovery_text = Some(text.into());
        let empty = recommendations(&mut app, id, "run", None);
        assert_eq!(empty.status, 200);
        assert_eq!(
            empty.body["stages"],
            json!({"found":found,"verified":0,"judged":0,"shown":0,"grounded":false})
        );
        assert_eq!(empty.body["cards"], json!([]));
        assert!(empty.body["failure"].is_null());
    }
    seen.lock().unwrap().discovery_text = Some(" \n\t".into());
    let blank = recommendations(&mut app, id, "run", None);
    assert_eq!(blank.status, 200);
    assert!(blank.body["failure"].is_string());
    // Each nonempty reported occurrence contributes one search charge, including repeats.
    for (reported, expected, cost) in [
        (json!([]), json!([]), 2.03),
        (json!(["topic", "topic"]), json!(["topic", "topic"]), 42.63),
        (json!(["topic", "other", "topic"]), json!(["topic", "other", "topic"]), 62.93),
        (json!(["", " ", null, 7, " topic "]), json!(["topic"]), 22.33),
    ] {
        {
            let mut fixture = seen.lock().unwrap();
            fixture.discovery_text = None;
            fixture.reported_queries = Some(reported);
        }
        let metered = recommendations(&mut app, id, "run", None);
        assert_eq!(metered.status, 200);
        assert_eq!(metered.body["reported_queries"], expected);
        assert!((metered.body["cost_krw"].as_f64().unwrap() - cost).abs() < 1e-9);
    }
    assert_eq!(
        app.app_call("DELETE", "/settings/youtube-key", Value::Null)
            .status,
        200
    );
    let settings = app.app_call("GET", "/settings", Value::Null);
    assert_eq!(settings.body["key_set"], true);
    assert_eq!(settings.body["youtube_key_set"], false);
}
