//! A playlist run through the app's local IPC, a stand-in Gemini and a
//! stand-in YouTube InnerTube.

use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use vto_contract_tests::*;

const ENDPOINT: &str = "/library/recommendations";
const SOURCE: &str = "https://lectures.example.org/attention";
const CITE: &str = "https://university.example/speakers/alex";
const IDS: [&str; 14] = [
    "missing0001",
    "private0001",
    "currlive001",
    "upcoming001",
    "tooShort001",
    "noTitle0001",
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
    /// Video IDs the player endpoint was asked about.
    players: Vec<String>,
    /// Video IDs whose watch-next response was asked for.
    nexts: Vec<String>,
    /// The Gemini work orders, discovery and judge.
    gemini: Vec<(String, Value)>,
    fail_judge: bool,
    discovery_text: Option<String>,
    reported_queries: Option<Value>,
}

/// The channel a candidate belongs to. `keepEdge001` and `keepMore001` share
/// one, so the watch-next answer is fetched once for both.
fn channel_of(id: &str) -> &'static str {
    match id {
        "keepEdge001" | "keepMore001" => "UCkeepEdge0001",
        "onlyCite001" => "UConlyCite001",
        "badQuote001" => "UCbadQuote001",
        "existing001" => "UCexisting001",
        "dismissd001" => "UCdismissd001",
        "belowSub001" => "UCbelowSub001",
        "hideSubs001" => "UChideSubs001",
        _ => "UCother000001",
    }
}

/// The channel's `subscriberCountText`: `None` when YouTube discloses nothing.
fn subscriber_text(channel: &str) -> Option<&'static str> {
    match channel {
        "UCbelowSub001" => Some("9.99K subscribers"),
        "UChideSubs001" => None,
        "UCkeepEdge0001" => Some("10,000 subscribers"),
        "UConlyCite001" => Some("1.2M subscribers"),
        "UCbadQuote001" => Some("75.2K subscribers"),
        _ => Some("75K subscribers"),
    }
}

fn player_response(id: &str) -> Value {
    let channel = channel_of(id);
    if id == "missing0001" {
        return json!({"playabilityStatus":{"status":"ERROR","reason":"This video is unavailable"}});
    }
    let mut details = json!({
        "videoId": id,
        "title": if id == "noTitle0001" { "   ".to_string() } else { format!("Implementation {id}") },
        "lengthSeconds": match id { "tooShort001" => "299", "keepEdge001" => "300", _ => "3600" },
        "channelId": channel,
        "author": format!("Channel {channel}"),
        "shortDescription": "A practical tutorial in attention",
        "isPrivate": id == "private0001",
        "isLiveContent": false,
    });
    match id {
        "private0001" => details["title"] = json!("Private lecture"),
        "currlive001" => details["isLive"] = json!(true),
        "upcoming001" => details["isUpcoming"] = json!(true),
        _ => {}
    }
    let status = if id == "private0001" { "LOGIN_REQUIRED" } else { "OK" };
    json!({"playabilityStatus":{"status":status}, "videoDetails": details})
}

fn next_response(id: &str) -> Value {
    let channel = channel_of(id);
    let mut owner = json!({"navigationEndpoint":{"browseEndpoint":{"browseId":channel}}});
    if let Some(text) = subscriber_text(channel) {
        owner["subscriberCountText"] = json!({"simpleText": text});
    }
    json!({"contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[
        {"videoSecondaryInfoRenderer":{"owner":{"videoOwnerRenderer":owner}}},
    ]}}}}})
}

fn intube(req: &HttpRequest, seen: &Mutex<Seen>) -> HttpResponse {
    let body: Value = serde_json::from_slice(&req.body).unwrap_or(Value::Null);
    let id = body["videoId"]
        .as_str()
        .expect("the InnerTube request names a video")
        .to_string();
    let client = &body["context"]["client"];
    assert_eq!(client["hl"], "en", "InnerTube text is requested in English");
    assert!(
        req.header("x-goog-api-key").is_none() && !req.path.contains("key="),
        "no API key is sent to YouTube"
    );
    if req.path.starts_with("/youtubei/v1/player") {
        assert_eq!(client["clientName"], "ANDROID");
        assert_eq!(body["contentCheckOk"], true);
        seen.lock().unwrap().players.push(id.clone());
        HttpResponse::json(200, &player_response(&id))
    } else {
        assert_eq!(client["clientName"], "WEB");
        seen.lock().unwrap().nexts.push(id.clone());
        HttpResponse::json(200, &next_response(&id))
    }
}

fn fixture(req: &HttpRequest, seen: &Mutex<Seen>) -> Option<HttpResponse> {
    let (path, _) = req.path.split_once('?').unwrap_or((&req.path, ""));
    if path.starts_with("/youtubei/v1/") {
        return Some(intube(req, seen));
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
    seen.gemini.push((stage.into(), body));
    let mut response = json!({"usageMetadata":{"promptTokenCount":1000,"candidatesTokenCount":220,"thoughtsTokenCount":80}});
    let mut candidate = json!({});
    let answer = if stage == "playlist_discovery" && seen.discovery_text.is_some() {
        seen.discovery_text.clone().unwrap()
    } else if stage == "playlist_discovery" {
        let videos: Vec<_> = IDS[..IDS.len() - 1].iter().map(|id| {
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

fn youtube_calls(seen: &Mutex<Seen>) -> usize {
    let seen = seen.lock().unwrap();
    seen.players.len() + seen.nexts.len() + seen.gemini.len()
}

#[test]
fn recommendation_routes_verify_grade_meter_and_persist_without_starting_jobs() {
    let seen = Arc::new(Mutex::new(Seen::default()));
    let trace = seen.clone();
    let mut app = App::new(Options::default());
    app.gemini = FakeGemini::with_routes(GeminiOptions::default(), move |req| fixture(req, &trace));
    app.launch();
    let initial = app.app_call(
        "POST",
        "/library/data",
        json!({"action":"create_playlist","name":"Attention"}),
    );
    assert_eq!(initial.status, 200);
    let library = app.app_call("GET", "/library/data", Value::Null);
    let id = &library.body["playlists"][0]["id"];
    assert!(id.is_string());

    // A run asks for the Gemini key and nothing else; no YouTube key exists to save.
    let missing = recommendations(&mut app, id, "run", None);
    assert_eq!(missing.status, 428);
    assert_eq!(missing.body["error"], "gemini_key_missing");
    assert_eq!(youtube_calls(&seen), 0, "no service was called without a key");
    for (method, path) in [("PUT", "/settings/youtube-key"), ("DELETE", "/settings/youtube-key")] {
        assert_eq!(
            app.app_call(method, path, json!({"api_key":"AIzaSy-fixture-youtube-data-6543"}))
                .status,
            404,
            "{method} {path} is gone"
        );
    }
    assert_eq!(app.set_key(KEY).status, 200);
    let settings = app.app_call("GET", "/settings", Value::Null);
    assert_eq!(settings.body["key_set"], true);
    assert!(
        settings.body.get("youtube_key_set").is_none()
            && settings.body.get("youtube_key_masked").is_none(),
        "GET /settings only reports the Gemini key: {settings:?}"
    );
    assert!(!settings.body.to_string().contains(KEY));
    assert!(!app.sqlite_contains(KEY.as_bytes()));
    assert_eq!(
        recommendations(&mut app, id, "run", None).body["error"],
        "no_summaries"
    );
    assert_eq!(youtube_calls(&seen), 0);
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
        json!({"found":14,"verified":4,"judged":3,"shown":3,"grounded":true})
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
    assert_eq!(cards[1]["subscribers"], 1_200_000);
    assert_eq!(cards[2]["subscribers"], 10_000);
    assert_eq!(cards[0]["credential"]["url"], CITE);
    assert!(cards[1]["credential"].is_null() && cards[2]["credential"].is_null());

    {
        let trace = seen.lock().unwrap();
        assert_eq!(
            trace.players.len(),
            IDS.len(),
            "every candidate went to the player endpoint: {:?}",
            trace.players
        );
        assert!(
            IDS.iter().all(|id| trace.players.contains(&id.to_string())),
            "the player endpoint saw every candidate"
        );
        assert_eq!(
            trace.nexts,
            ["badQuote001", "belowSub001", "dismissd001", "existing001", "hideSubs001", "keepEdge001", "onlyCite001"],
            "one watch-next request per channel, reused for a channel's later candidate"
        );
        assert_eq!(trace.gemini.len(), 2);
        let discovery = &trace.gemini[0].1;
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
        let judge = &trace.gemini[1].1;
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
    let before_read = youtube_calls(&seen);
    let read = recommendations(&mut app, id, "get", None);
    assert_eq!(read.body["last"]["cards"].as_array().unwrap().len(), 1);
    assert_eq!(read.body["last"]["cards"][0]["video_id"], "onlyCite001");
    assert_eq!(
        youtube_calls(&seen),
        before_read,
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
}
