//! The app in a browser: the built screens and the API on one port.
//!
//! `PORT` is the port (on 127.0.0.1); `APP_DATA_DIR` holds all the app's data
//! (SQLite, downloads, the model); `VTO_DIST` the built screens (default: the
//! repository's `dist/`, from `npm run build`). `scripts/live.mjs` builds both
//! and starts it.
//!
//! The site a person opens is shown by the first screen itself, so the "browser"
//! here only accepts the address (P1 records it for P9). Notices are the first
//! screen's: it polls P7. The on-device model is in the build with the
//! `whisper` feature; without it a job stops at writing as `download_failed`.
//!
//! `--stand-ins` swaps the device and network pieces for stand-ins, the way the
//! contract host does (see [`stand_in`]), so every state of the screens can be
//! seen without a Gemini key, the model or YouTube. Never use it for real work.

use std::path::PathBuf;
use std::sync::Arc;
#[cfg(not(feature = "whisper"))]
use vto::Segment;
use vto::{youtube, AudioExtractor, Browser, Config, Core, KeyStore, Notifier, Services, Transcriber};

struct Page;

impl Browser for Page {
    fn navigate(&self, _url: &str, _overlay: bool) -> Result<(), String> {
        Ok(())
    }
    /// The browser's cookies are its own: only the YouTube account screen is reset (by P2).
    fn clear_site_data(&self) -> Result<(), String> {
        Ok(())
    }
}

struct Log;

impl Notifier for Log {
    fn ongoing(&self, job_id: &str, state: &str, _title: &str, percent: i64) {
        vto::log(format!("job {job_id}: {state} {percent}%"));
    }
    fn ready(&self, job_id: &str, _text: &str, _url: &str) {
        vto::log(format!("job {job_id}: subtitles ready"));
    }
}

#[cfg(not(feature = "whisper"))]
struct NoModel;

#[cfg(not(feature = "whisper"))]
impl Transcriber for NoModel {
    fn prepare(&self, _: &std::path::Path, _: &mut dyn FnMut(f32)) -> Result<bool, String> {
        Err("this build has no on-device model (build vto-web with --features whisper)".into())
    }
    fn transcribe(&self, _: &[f32], _: &mut dyn FnMut(f32)) -> Result<Vec<Segment>, String> {
        Err("no on-device model".into())
    }
}

fn main() {
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).expect("PORT: the port to serve on");
    let data_dir = PathBuf::from(std::env::var_os("APP_DATA_DIR").expect("APP_DATA_DIR: the app's data folder"));
    std::fs::create_dir_all(&data_dir).expect("create APP_DATA_DIR");
    vto::init_diagnostics(&data_dir).expect("initialize diagnostics");
    let dist = std::env::var_os("VTO_DIST").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist"));
    assert!(dist.join("index.html").is_file(), "no built screens at {} (npm run build)", dist.display());

    let config = |gemini_base_url: String, allow_loopback_media| Config { data_dir: data_dir.clone(), gemini_base_url, allow_loopback_media };
    let services = |keystore: Box<dyn KeyStore>, transcriber: Box<dyn Transcriber>, extractor: Box<dyn AudioExtractor>| Services {
        keystore,
        browser: Box::new(Page),
        notifier: Box::new(Log),
        transcriber,
        extractor,
    };
    let (cfg, svc) = if std::env::args().any(|a| a == "--stand-ins") {
        let base = stand_in::serve();
        vto::log(format!("stand-ins: Gemini, YouTube's audio and the model are fakes at {base}"));
        let lecture = Box::new(stand_in::Lecture(format!("{base}/lecture.wav")));
        (config(base, true), services(Box::new(stand_in::FileKey(data_dir.join("stand-in-key"))), Box::<stand_in::Lines>::default(), lecture))
    } else {
        #[cfg(feature = "whisper")]
        let transcriber: Box<dyn Transcriber> = Box::new(vto::whisper::Whisper::new(&data_dir, std::env::var_os("VTO_WHISPER_MODEL").map(Into::into)));
        #[cfg(not(feature = "whisper"))]
        let transcriber: Box<dyn Transcriber> = Box::new(NoModel);
        let keystore = Box::new(vto::platform::CredentialStore::for_folder(&data_dir));
        (config(vto::GEMINI_BASE_URL.into(), false), services(keystore, transcriber, Box::new(youtube::InnertubeExtractor)))
    };
    let core = Core::start(cfg, svc).expect("start the app core");
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).expect("bind 127.0.0.1:PORT");
    vto::log(format!("serving http://127.0.0.1:{port}/ from {}", dist.display()));
    vto::web::serve(listener, Arc::clone(&core), dist);
}

/// `--stand-ins`: what the contract host fakes, faked the same way here, so the
/// seed can fill the app (a saved key, a video with its subtitles ready) with no
/// Gemini key, model or network. The rest (P1-P9, SQLite, the worker, decoding,
/// voice activity, timing, cost) is the app's own code.
mod stand_in {
    use serde_json::{json, Value};
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use vto::{media::Refusal, AudioExtractor, KeyStore, Segment, Transcriber};

    /// What the lecture says, one line per stretch of speech, and its Korean.
    const LINES: [(&str, &str); 3] = [
        ("Attention is all you need.", "어텐션만 있으면 됩니다."),
        ("Each token looks at every other token.", "토큰 하나하나가 다른 모든 토큰을 봅니다."),
        ("That is how the transformer learns context.", "트랜스포머는 그렇게 문맥을 배웁니다."),
    ];
    /// Where the lecture speaks, in seconds.
    const SPEECH: [(f32, f32); 3] = [(0.0, 2.6), (4.4, 7.2), (9.0, 11.8)];
    const LENGTH_S: f32 = 13.0;

    /// The key store: a file in the data folder.
    pub struct FileKey(pub PathBuf);

    impl KeyStore for FileKey {
        fn get(&self) -> Result<Option<String>, String> {
            Ok(std::fs::read_to_string(&self.0).ok().filter(|s| !s.is_empty()))
        }
        fn set(&self, key: &str) -> Result<(), String> {
            std::fs::write(&self.0, key).map_err(|e| e.to_string())
        }
        fn delete(&self) -> Result<(), String> {
            match std::fs::remove_file(&self.0) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            }
        }
    }

    /// The model: each stretch of speech it is handed is the lecture's next line.
    #[derive(Default)]
    pub struct Lines(AtomicUsize);

    impl Transcriber for Lines {
        fn transcribe(&self, pcm: &[f32], progress: &mut dyn FnMut(f32)) -> Result<Vec<Segment>, String> {
            progress(1.0);
            let text = LINES[self.0.fetch_add(1, Ordering::SeqCst) % LINES.len()].0.to_string();
            Ok(vec![Segment { start_ms: 0, end_ms: (pcm.len() as i64) * 1000 / 16_000, text, words: Vec::new() }])
        }
        fn language(&self) -> Option<String> {
            Some("en".into())
        }
    }

    /// YouTube: every video's audio is the lecture.
    pub struct Lecture(pub String);

    impl AudioExtractor for Lecture {
        fn audio_url(&self, _page_url: &str) -> Result<String, Refusal> {
            Ok(self.0.clone())
        }
    }

    /// Serves Gemini (any key of the right shape works; replies translate `LINES`)
    /// and `/lecture.wav` on 127.0.0.1; returns its base URL.
    pub fn serve() -> String {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind the stand-ins");
        let base = format!("http://{}", listener.local_addr().expect("stand-ins address"));
        std::thread::spawn(move || {
            for s in listener.incoming().flatten() {
                std::thread::spawn(move || {
                    let _ = answer(s);
                });
            }
        });
        base
    }

    fn answer(mut s: TcpStream) -> std::io::Result<()> {
        let mut r = BufReader::new(s.try_clone()?);
        let mut line = String::new();
        r.read_line(&mut line)?;
        let mut words = line.split_whitespace();
        let (method, path) = (words.next().unwrap_or("").to_string(), words.next().unwrap_or("").to_string());
        let mut len = 0usize;
        loop {
            let mut h = String::new();
            if r.read_line(&mut h)? == 0 || h.trim().is_empty() {
                break;
            }
            if let Some(v) = h.to_ascii_lowercase().strip_prefix("content-length:") {
                len = v.trim().parse().unwrap_or(0);
            }
        }
        let mut body = vec![0; len.min(1 << 20)];
        r.read_exact(&mut body)?;
        if method == "POST" && path.contains(":streamGenerateContent") {
            // An explanation streams as SSE: each frame reaches the client as it is written.
            write!(s, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n")?;
            let frames = sse_frames(&order(&body));
            for (i, frame) in frames.iter().enumerate() {
                s.write_all(frame.as_bytes())?;
                s.flush()?;
                if i + 1 < frames.len() {
                    std::thread::sleep(STREAM_GAP);
                }
            }
            return s.flush();
        }
        let (status, kind, bytes) = if path == "/lecture.wav" {
            ("200 OK", "audio/wav", wav())
        } else if method == "POST" && path.ends_with(":generateContent") {
            if matches!(order(&body)["task"].as_str(), Some("summary" | "playlist_discovery")) { std::thread::sleep(SUMMARY_TAKES); }
            ("200 OK", "application/json", reply(&body).to_string().into_bytes())
        } else if method == "POST" && path.starts_with("/youtubei/v1/player") {
            let result = youtube_player(&body);
            ("200 OK", "application/json", result.to_string().into_bytes())
        } else if method == "POST" && path.starts_with("/youtubei/v1/next") {
            let result = youtube_next(&body);
            ("200 OK", "application/json", result.to_string().into_bytes())
        } else if method == "GET" && path.starts_with("/v1beta/models/") {
            ("200 OK", "application/json", json!({"name": path.trim_start_matches("/v1beta/")}).to_string().into_bytes())
        } else {
            ("404 Not Found", "text/plain", b"no such stand-in".to_vec())
        };
        write!(s, "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", bytes.len())?;
        if method != "HEAD" {
            s.write_all(&bytes)?;
        }
        s.flush()
    }

    /// How long a summary takes: seconds, as a real call does, so a screen can
    /// be left and opened again while it is out (scripts/verification/video-summary.mjs).
    const SUMMARY_TAKES: std::time::Duration = std::time::Duration::from_secs(3);
    /// The pause between two streamed explanation frames: short enough to finish
    /// quickly, long enough to switch rail tabs while the answer is arriving
    /// (scripts/verification/explanation-zoom-state-title.mjs).
    const STREAM_GAP: std::time::Duration = std::time::Duration::from_millis(150);

    /// One streamed explanation: the version-1 envelope cut into SSE text deltas,
    /// the last frame carrying the usage the attempt is metered from.
    fn sse_frames(order: &Value) -> Vec<String> {
        // The envelope is written in the order TRANSPORT asks for: the topic title before the blocks.
        let text = if order["task"] == "explain_followup" {
            r#"{"version":1,"blocks":[{"kind":"prose","text":"가중치의 합이기 때문입니다. "},{"kind":"prose","text":"각 토큰의 가중치를 모두 더해 새 표현을 만듭니다."}]}"#.to_string()
        } else {
            r#"{"version":1,"topic_title":"어텐션의 가중합","blocks":[{"kind":"prose","text":"선택한 표현은 어텐션의 가중합을 가리킵니다. "},{"kind":"prose","text":"쿼리와 키의 유사도가 각 값에 더해질 가중치를 정합니다."}]}"#.to_string()
        };
        let chars: Vec<char> = text.chars().collect();
        let size = chars.len().div_ceil(16).max(1);
        chars
            .chunks(size)
            .enumerate()
            .map(|(i, piece)| {
                let mut frame = json!({"candidates": [{"content": {"role": "model", "parts": [{"text": piece.iter().collect::<String>()}]}}]});
                if (i + 1) * size >= chars.len() {
                    frame["usageMetadata"] = json!({"promptTokenCount": 1200, "candidatesTokenCount": 200, "thoughtsTokenCount": 20});
                }
                format!("data: {frame}\n\n")
            })
            .chain(std::iter::once("data: [DONE]\n\n".to_string()))
            .collect()
    }

    /// The work order a generateContent request carries.
    fn order(body: &[u8]) -> Value {
        let req: Value = serde_json::from_slice(body).unwrap_or_default();
        serde_json::from_str(req["contents"][0]["parts"][0]["text"].as_str().unwrap_or("")).unwrap_or_default()
    }

    /// The fixture lecture titles and channels, one per candidate ID.
    fn fixture_video(id: &str) -> (&'static str, &'static str) {
        match id {
            "rEC_Fixt001" => ("Inside multi-head attention", "Lecture Series"),
            "rEC_Fixt002" => ("A practical guide to positional encoding", "Open Lectures"),
            "rEC_Fixt003" => ("Attention masks in practice", "Computer Science Seminar"),
            "rEC_Fixt004" => ("Transformers from the ground up", "Systems Lectures"),
            "rEC_Fixt005" => ("Implementing attention in Python", "Programming Lab"),
            "rEC_Fixt006" => ("Four views of an attention matrix", "Mathematics Lectures"),
            "rEC_Fixt007" => ("A visual guide to query and key vectors", "Technical Talks"),
            "rEC_Fixt008" => ("Understanding grouped query attention", "ML Papers Club"),
            "rEC_Fixt009" => ("What rotary embeddings do", "Learning Systems"),
            "rEC_Fixt010" => ("An introduction to relative positions", "University Lectures"),
            _ => ("Sample lecture", "Sample Channel"),
        }
    }

    /// `/youtubei/v1/player` for a fixture video: public, recorded, 15 minutes.
    fn youtube_player(body: &[u8]) -> Value {
        let req: Value = serde_json::from_slice(body).unwrap_or_default();
        let id = req["videoId"].as_str().unwrap_or("");
        if !id.starts_with("rEC_Fixt") {
            return json!({"playabilityStatus":{"status":"ERROR","reason":"This video is unavailable"}});
        }
        let (title, channel) = fixture_video(id);
        json!({
            "playabilityStatus": {"status": "OK"},
            "videoDetails": {
                "videoId": id, "title": title, "lengthSeconds": "900",
                "channelId": channel, "author": channel,
                "shortDescription": "An annotated walk-through of the implementation.",
                "isPrivate": false, "isLiveContent": false
            }
        })
    }

    /// `/youtubei/v1/next` with the channel's disclosed subscriber count.
    fn youtube_next(body: &[u8]) -> Value {
        let req: Value = serde_json::from_slice(body).unwrap_or_default();
        let id = req["videoId"].as_str().unwrap_or("");
        if !id.starts_with("rEC_Fixt") {
            return json!({});
        }
        let (_, channel) = fixture_video(id);
        json!({"contents":{"twoColumnWatchNextResults":{"results":{"results":{"contents":[
            {"videoSecondaryInfoRenderer":{"owner":{"videoOwnerRenderer":{
                "title":{"runs":[{"text":channel}]},
                "navigationEndpoint":{"browseEndpoint":{"browseId":channel}},
                "subscriberCountText":{"simpleText":"10,000 subscribers"}
            }}}}
        ]}}}}})
    }

    /// Gemini's answer to a glossary, translation, summary or recommendation order.
    pub(super) fn reply(body: &[u8]) -> Value {
        let order = order(body);
        let answer = if order["task"] == "playlist_discovery" {
            let mut videos: Vec<_> = (1..=10).map(|i| json!({"video_id":format!("rEC_Fixt{i:03}")})).collect();
            videos[0]["credential_note"] = json!("대학의 컴퓨터과학 강의입니다.");
            videos[0]["credential_source"] = json!("https://example.org/lectures/attention");
            let answer = json!({"videos":videos});
            return json!({
                "candidates":[{"content":{"parts":[{"text":answer.to_string()}]},"groundingMetadata":{
                    "webSearchQueries":["multi-head attention lecture","positional encoding lecture"],
                    "groundingChunks":[{"web":{"uri":"https://example.org/lectures/attention"}}]
                }}],
                "usageMetadata":{"promptTokenCount":700,"candidatesTokenCount":120,"thoughtsTokenCount":20},
            });
        } else if order["task"] == "playlist_judge" {
            let rows: Vec<_> = order["candidates"].as_array().into_iter().flatten().map(|video| json!({
                "video_id":video["video_id"],"grade":if video["video_id"] == "rEC_Fixt001" { "A" } else { "B" },
                "reason":"요약에서 소개한 개념을 실제 구현 예제로 이어서 설명합니다.",
                "builds_on":order["summaries"][0]["video_key"],"evidence_quote":video["title"],
            })).collect();
            json!({"results":rows})
        } else if order["task"] == "glossary" {
            json!({"terms": [{"source": "attention", "target": "어텐션"}, {"source": "token", "target": "토큰"}, {"source": "transformer", "target": "트랜스포머"}]})
        } else if order["task"] == "explain" {
            // The version-1 answer envelope the explanation service validates.
            json!({
                "version": 1,
                "topic_title": "어텐션의 가중합",
                "blocks": [
                    {"kind": "prose", "text": "선택한 표현은 어텐션의 가중합을 가리킵니다."},
                    {"kind": "visual", "id": "v1", "caption": "가중합 단계", "fallback": "그림을 그리지 못했습니다.",
                     "program": "function view(state) { return { tag: 'div', children: [{ tag: 'p', text: '단계 ' + state.step }, { tag: 'button', attrs: { 'aria-label': '다음 단계' }, on: { click: 'next' }, text: '다음' }] }; } function init(input) { var step = input && input.step || 1; return { state: { step: step }, view: view({ step: step }) }; } function update(state, event) { var step = state.step + (event.name === 'next' ? 1 : 0); return { state: { step: step }, view: view({ step: step }) }; }",
                     "initial_state": {"step": 1}},
                ],
            })
        } else if order["task"] == "explain_followup" {
            json!({"version": 1, "blocks": [{"kind": "prose", "text": "가중치의 합이기 때문입니다."}]})
        } else if order["task"] == "summary" {
            // Each summary is numbered, so a screen can tell the one a call stored from an earlier one.
            static SUMMARIES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let n = SUMMARIES.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
            json!({
                "gist": format!("{n}번째 요약: 어텐션이 문장 속 토큰들을 서로 어떻게 이어 주는지 설명하는 짧은 강의입니다."),
                "key_points": ["각 토큰은 쿼리, 키, 값을 만듭니다.", "쿼리와 키의 유사도로 다른 토큰에 줄 가중치를 정합니다.", "가중치로 값을 더해 새 표현을 얻습니다."],
                "topics": ["attention", "transformer", "token"],
                "level": "beginner",
                "prerequisites": ["행렬 곱셈", "신경망의 기초"],
                "next_topics": ["multi-head attention", "positional encoding"],
            })
        } else {
            let segs: Vec<Value> = order["segments"]
                .as_array()
                .cloned()
                .unwrap_or_default()
                .iter()
                .map(|s| {
                    let text = s["text"].as_str().unwrap_or("");
                    let ko = LINES.iter().find(|(en, _)| *en == text).map_or(text, |(_, ko)| ko);
                    json!({"id": s["id"], "ko": ko})
                })
                .collect();
            json!({"segments": segs})
        };
        let text = answer.to_string();
        json!({
            "candidates": [{"content": {"parts": [{"text": text}]}}],
            "usageMetadata": {"promptTokenCount": body.len() / 4, "candidatesTokenCount": text.len() / 4},
        })
    }

    /// The lecture: 16 kHz mono 16-bit, a voice-like hum (220 Hz, swelling four
    /// times a second) where it speaks over a faint noise floor.
    pub(super) fn wav() -> Vec<u8> {
        let n = (LENGTH_S * 16_000.0) as usize;
        let mut seed = 1u32;
        let mut out = Vec::with_capacity(44 + 2 * n);
        let data = (2 * n) as u32;
        // RIFF header: PCM, mono, 16 kHz, 32,000 bytes a second, 2-byte frames of 16 bits.
        let (riff, fmt_len, pcm, mono) = ((36 + data).to_le_bytes(), 16u32.to_le_bytes(), 1u16.to_le_bytes(), 1u16.to_le_bytes());
        let (rate, bytes_per_s, frame, bits) = (16_000u32.to_le_bytes(), 32_000u32.to_le_bytes(), 2u16.to_le_bytes(), 16u16.to_le_bytes());
        for part in [&b"RIFF"[..], &riff, b"WAVEfmt ", &fmt_len, &pcm, &mono, &rate, &bytes_per_s, &frame, &bits, b"data", &data.to_le_bytes()] {
            out.extend_from_slice(part);
        }
        for i in 0..n {
            let t = i as f32 / 16_000.0;
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            let noise = ((seed >> 16) as f32 / 32_768.0 - 1.0) * 0.003;
            let voice = if SPEECH.iter().any(|(a, b)| (*a..*b).contains(&t)) {
                0.3 * (std::f32::consts::TAU * 220.0 * t).sin() * (0.6 + 0.4 * (std::f32::consts::TAU * 4.0 * t).sin())
            } else {
                0.0
            };
            out.extend_from_slice(&(((voice + noise) * 32_767.0) as i16).to_le_bytes());
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::stand_in::{reply, wav};
    use serde_json::{json, Value};
    use vto::gemini;

    #[test]
    fn the_stand_in_lecture_speaks_three_times_and_gemini_translates_it() {
        let wav = wav();
        assert_eq!(&wav[..4], b"RIFF");
        let pcm: Vec<i16> = wav[44..].chunks(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
        let regions: Vec<(i64, i64)> = vto::audio::speech_regions(&pcm).iter().map(|r| (r.start_ms(), r.end_ms())).collect();
        assert_eq!(regions.len(), 3, "{regions:?}");
        assert_eq!(regions[0].0, 0, "the first line starts with the video, where a still shot sees it");

        let ask = |o: Value| {
            let r = reply(json!({"contents": [{"parts": [{"text": o.to_string()}]}]}).to_string().as_bytes());
            serde_json::from_str::<Value>(r["candidates"][0]["content"]["parts"][0]["text"].as_str().unwrap()).unwrap()
        };
        assert!(!gemini::parse_terms(&ask(gemini::glossary_order("t", &[]))).is_empty());
        let asked = vec![(7, "Attention is all you need.".to_string())];
        assert_eq!(gemini::parse_translations(&ask(gemini::translate_order(&[], &[], &asked)), &asked), vec![(7, "어텐션만 있으면 됩니다.".to_string())]);
        // Two summaries differ, so a screen showing the later one is told from one showing the earlier.
        let summary = json!({"task": "summary"});
        assert_ne!(ask(summary.clone())["gist"], ask(summary)["gist"]);
    }
}
