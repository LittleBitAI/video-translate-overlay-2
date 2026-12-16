//! A key Gemini stops taking mid-job (HTTP 400 with an `API_KEY_INVALID`
//! reason, as Google answers an invalid or expired key) is a refused key,
//! which ends the job as `key_rejected`, not a network trouble to retry.

use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::{Arc, Mutex};

/// Answers every request with `status` and `body` until the process ends.
fn serve(status: u16, body: &'static str) -> String {
    serve_with_length(status, body, body.len())
}

fn serve_with_length(status: u16, body: &'static str, length: usize) -> String {
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let at = server.local_addr().unwrap();
    std::thread::spawn(move || {
        for s in server.incoming() {
            let Ok(s) = s else { continue };
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut len = 0usize;
            loop {
                let mut l = String::new();
                if r.read_line(&mut l).unwrap_or(0) == 0 || l.trim().is_empty() {
                    break;
                }
                if let Some(v) = l.to_ascii_lowercase().strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
            }
            let _ = (&mut r).take(len as u64).read_to_end(&mut Vec::new());
            let head = format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nRetry-After: 3\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n");
            let _ = (&s).write_all(head.as_bytes());
            let _ = (&s).write_all(body.as_bytes());
        }
    });
    format!("http://{at}")
}

fn client(base_url: String) -> Client {
    Client { base_url, key: "AIzaSyD-test-key-0123".into(), model: MODEL.into() }
}

/// A Vertex AI Express Mode key shaped like a real one.
const AQ: &str = "AQ.Ab8RN6Lio6fXQ9Vn-7bC2dE4fG6hJ8kL0mN2pQ";

fn aq_client(base_url: String) -> Client {
    Client { base_url, key: AQ.into(), model: MODEL.into() }
}

/// One request the probe fixture saw: its method, path, `x-goog-api-key`
/// header and body.
#[derive(Clone, Debug)]
struct Seen {
    method: String,
    path: String,
    key: Option<String>,
    body: String,
}

/// Answers every request with `reply` under `status`, recording what it saw.
fn serve_seen(status: u16, reply: &'static str) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let at = server.local_addr().unwrap();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = seen.clone();
    std::thread::spawn(move || {
        for s in server.incoming() {
            let Ok(s) = s else { continue };
            let mut r = BufReader::new(s.try_clone().unwrap());
            let mut request_line = String::new();
            if r.read_line(&mut request_line).unwrap_or(0) == 0 {
                continue;
            }
            let mut words = request_line.split_whitespace();
            let method = words.next().unwrap_or("").to_string();
            let path = words.next().unwrap_or("").to_string();
            let (mut len, mut key) = (0usize, None);
            loop {
                let mut header = String::new();
                if r.read_line(&mut header).unwrap_or(0) == 0 || header.trim().is_empty() {
                    break;
                }
                let lower = header.to_ascii_lowercase();
                if let Some(v) = lower.strip_prefix("content-length:") {
                    len = v.trim().parse().unwrap_or(0);
                }
                if lower.starts_with("x-goog-api-key:") {
                    key = header.split_once(':').map(|(_, v)| v.trim().to_string());
                }
            }
            let mut body = vec![0u8; len];
            let _ = r.read_exact(&mut body);
            log.lock().unwrap().push(Seen { method, path, key, body: String::from_utf8_lossy(&body).into_owned() });
            let head = format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", reply.len());
            let mut out = s;
            let _ = out.write_all(head.as_bytes());
            let _ = out.write_all(reply.as_bytes());
            let _ = out.flush();
        }
    });
    (format!("http://{at}"), seen)
}

const INVALID: &str = r#"{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT",
  "details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"API_KEY_INVALID","domain":"googleapis.com"}]}}"#;

#[test]
fn a_400_that_names_the_key_is_a_refused_key() {
    let c = client(serve(400, INVALID));
    assert!(matches!(c.order(&json!({"task": "translate"})), Err(Error::Key(_))));
    assert_eq!(c.check_key().unwrap_err().code, "key_rejected");
}

#[test]
fn another_400_is_not_blamed_on_the_key() {
    let c = client(serve(400, r#"{"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT"}}"#));
    assert!(matches!(c.order(&json!({"task": "translate"})), Err(Error::Rejected(_))));
}

#[test]
fn a_cut_error_body_keeps_the_known_http_failure_class() {
    for (status, code) in [(401, "key_rejected"), (403, "key_restricted"), (404, "model_unavailable"), (429, "rate_limited")] {
        let c = client(serve_with_length(status, "{}", 100));
        assert_eq!(c.check_key().unwrap_err().code, code);
        let e = c.generate(&json!({})).unwrap_err();
        assert!(match status {
            401 | 403 => matches!(e, Error::Key(_)),
            404 => matches!(e, Error::Rejected(_)),
            429 => matches!(e, Error::RateLimit { .. }),
            _ => false,
        });
    }
    let c = client(serve_with_length(400, INVALID, INVALID.len() + 10));
    assert_eq!(c.check_key().unwrap_err().code, "key_rejected");
    assert!(matches!(c.generate(&json!({})), Err(Error::Key(_))));
}

#[test]
fn save_classifies_google_causes_and_redacts_provider_echoes() {
    for (status, body, expected_status, code) in [
        (400, r#"{"error":{"status":"INVALID_ARGUMENT","message":"Request malformed"}}"#, 400, "bad_key"),
        (401, INVALID, 401, "key_rejected"),
        (403, r#"{"error":{"status":"PERMISSION_DENIED","details":[{"reason":"SERVICE_DISABLED"}]}}"#, 403, "key_restricted"),
        (400, r#"{"error":{"details":[{"reason":"API_KEY_HTTP_REFERRER_BLOCKED"}]}}"#, 403, "key_restricted"),
        (404, r#"{"error":{"status":"NOT_FOUND"}}"#, 403, "model_unavailable"),
        (429, r#"{"error":{"status":"RESOURCE_EXHAUSTED"}}"#, 429, "rate_limited"),
        (503, "not JSON", 503, "gemini_unreachable"),
        (302, "", 503, "gemini_unreachable"),
    ] {
        let e = client(serve(status, body)).check_key().unwrap_err();
        assert_eq!((e.status, e.code), (expected_status, code));
        assert!(e.detail.contains(&format!("HTTP {status}")));
    }
    let body = r#"{"error":{"status":"PERMISSION_DENIED","message":"AIzaSyD-test-key-0123 x-goog-api-key: arbitrary-secret","details":[{"reason":"SERVICE_DISABLED"}]}}"#;
    let e = client(serve(403, body)).check_key().unwrap_err();
    assert!(e.detail.contains("SERVICE_DISABLED"));
    assert!(!e.detail.contains("AIzaSyD-test-key-0123"));
    assert!(!e.detail.contains("arbitrary-secret"));
}

#[test]
fn generate_splits_non_retryable_rate_limit_and_transient_errors() {
    for status in [401, 403] {
        assert!(matches!(client(serve(status, INVALID)).generate(&json!({})), Err(Error::Key(_))));
    }
    assert!(matches!(client(serve(404, "missing model")).generate(&json!({})), Err(Error::Rejected(_))));
    for status in [500, 503, 200] {
        assert!(matches!(client(serve(status, "not JSON")).generate(&json!({})), Err(Error::Transient(_))));
    }
    for (body, hard) in [(r#"{"error":{"message":"Too many requests"}}"#, false),
        (r#"{"error":{"message":"Quota exceeded, limit: 0"}}"#, true),
        (r#"{"error":{"details":[{"violations":[{"quotaId":"GenerateRequestsPerDay"}]}]}}"#, true),
        (r#"{"error":{"details":[{"violations":[{"quotaValue":"0"}]}]}}"#, true)] {
        assert!(matches!(client(serve(429, body)).generate(&json!({})), Err(Error::RateLimit { exhausted, retry_after_secs: Some(3), .. }) if exhausted == hard));
    }
    assert_eq!(retry_after(Some("37")), Some(37));
    assert_eq!(retry_after(Some("bad")), None);
    assert_eq!(retry_after(Some("Wed, 21 Oct 2015 07:28:00 GMT")), Some(0));
}

#[test]
fn provider_routing_sends_aq_keys_to_vertex_express_and_keeps_aiza_on_the_developer_api() {
    assert!(is_vertex_key(AQ));
    assert!(!is_vertex_key("AIzaSyD-test-key-0123"));
    assert_eq!(VERTEX_BASE_URL, "https://aiplatform.googleapis.com");
    assert_eq!(
        model_url(crate::GEMINI_BASE_URL, "AIzaSyD-test-key-0123", MODEL, ":generateContent"),
        format!("{}/v1beta/models/{MODEL}:generateContent", crate::GEMINI_BASE_URL)
    );
    assert_eq!(
        model_url(crate::GEMINI_BASE_URL, AQ, MODEL, ":generateContent"),
        "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-flash-lite:generateContent"
    );
    // The production base is replaced by the Vertex host, whether or not it
    // carries a trailing slash; a test loopback base keeps its host with the
    // Vertex publisher path.
    assert_eq!(
        model_url("https://generativelanguage.googleapis.com/", AQ, MODEL, ":streamGenerateContent?alt=sse"),
        "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.1-flash-lite:streamGenerateContent?alt=sse"
    );
    assert_eq!(
        model_url("http://127.0.0.1:4321/", AQ, MODEL, ":countTokens"),
        format!("http://127.0.0.1:4321/v1/publishers/google/models/{MODEL}:countTokens")
    );
    assert_eq!(
        model_url("http://127.0.0.1:4321", "AIzaSyD-test-key-0123", MODEL, ":generateContent"),
        format!("http://127.0.0.1:4321/v1beta/models/{MODEL}:generateContent")
    );
}

#[test]
fn check_key_probes_aiza_with_a_model_lookup_and_aq_with_a_minimal_count_tokens_post() {
    let (base, seen) = serve_seen(200, r#"{"totalTokens": 3}"#);
    client(base).check_key().unwrap();
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "GET");
    assert_eq!(seen[0].path, format!("/v1beta/models/{MODEL}"));
    assert_eq!(seen[0].key.as_deref(), Some("AIzaSyD-test-key-0123"));
    assert!(seen[0].body.is_empty());

    let (base, seen) = serve_seen(200, r#"{"totalTokens": 3}"#);
    aq_client(base).check_key().unwrap();
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "POST");
    assert_eq!(seen[0].path, format!("/v1/publishers/google/models/{MODEL}:countTokens"));
    assert_eq!(seen[0].key.as_deref(), Some(AQ));
    let sent: Value = serde_json::from_str(&seen[0].body).unwrap();
    assert_eq!(sent["contents"][0]["role"], "user");
    assert_eq!(sent["contents"][0]["parts"][0]["text"], "ping");
}

#[test]
fn aq_count_tokens_probe_maps_the_same_provider_causes_as_the_model_lookup() {
    for (status, body, expected_status, code) in [
        (400, r#"{"error":{"status":"INVALID_ARGUMENT","message":"Request malformed"}}"#, 400, "bad_key"),
        (400, INVALID, 401, "key_rejected"),
        (401, INVALID, 401, "key_rejected"),
        (403, r#"{"error":{"status":"PERMISSION_DENIED","details":[{"reason":"SERVICE_DISABLED"}]}}"#, 403, "key_restricted"),
        (400, r#"{"error":{"details":[{"reason":"API_KEY_HTTP_REFERRER_BLOCKED"}]}}"#, 403, "key_restricted"),
        (404, r#"{"error":{"status":"NOT_FOUND"}}"#, 403, "model_unavailable"),
        (429, r#"{"error":{"status":"RESOURCE_EXHAUSTED"}}"#, 429, "rate_limited"),
        (500, r#"{"error":{"status":"INTERNAL"}}"#, 503, "gemini_unreachable"),
        (503, "not JSON", 503, "gemini_unreachable"),
        (302, "", 503, "gemini_unreachable"),
    ] {
        let e = aq_client(serve(status, body)).check_key().unwrap_err();
        assert_eq!((e.status, e.code), (expected_status, code), "HTTP {status}");
        assert!(e.detail.contains(&format!("HTTP {status}")), "{:?}", e.detail);
    }
    // The provider echoing the AQ key or a header value is scrubbed.
    let body = r#"{"error":{"status":"PERMISSION_DENIED","message":"AQ.Ab8RN6Lio6fXQ9Vn-7bC2dE4fG6hJ8kL0mN2pQ x-goog-api-key: arbitrary-secret","details":[{"reason":"SERVICE_DISABLED"}]}}"#;
    let e = aq_client(serve(403, body)).check_key().unwrap_err();
    assert!(e.detail.contains("SERVICE_DISABLED"));
    assert!(!e.detail.contains(AQ), "{:?}", e.detail);
    assert!(!e.detail.contains("arbitrary-secret"));
}

#[test]
fn aq_generate_calls_the_vertex_publisher_endpoint_with_the_key_header() {
    let (base, seen) = serve_seen(400, r#"{"error":{"status":"INVALID_ARGUMENT","message":"Request malformed"}}"#);
    let e = aq_client(base).generate(&json!({"contents": []})).unwrap_err();
    assert!(matches!(e, Error::Rejected(_)), "{e:?}");
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].method, "POST");
    assert_eq!(seen[0].path, format!("/v1/publishers/google/models/{MODEL}:generateContent"));
    assert_eq!(seen[0].key.as_deref(), Some(AQ));
}
