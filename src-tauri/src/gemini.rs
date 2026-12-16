//! The translation module: Gemini's generateContent with numbered segments.

use crate::http::{self, Request};
use serde_json::{json, Value};

pub const MODEL: &str = "gemini-3.1-flash-lite";

// Paid-tier text prices for gemini-3.1-flash-lite (USD per 1M tokens), from
// https://ai.google.dev/gemini-api/docs/pricing; thinking tokens bill as output.
pub const INPUT_USD_PER_MILLION: f64 = 0.25;
pub const OUTPUT_USD_PER_MILLION: f64 = 1.50;
pub const KRW_PER_USD: f64 = 1_450.0;

pub fn cost_krw(input: i64, output: i64) -> f64 {
    (input as f64 * INPUT_USD_PER_MILLION + output as f64 * OUTPUT_USD_PER_MILLION) / 1e6 * KRW_PER_USD
}

/// The most output tokens (thinking included) one reply may bill. A reply that
/// loops stops here and still comes back, with its usage, well inside the
/// 120 s timeout; one that ran past the timeout was billed but never counted.
/// The glossary, the longest reply, is about 1,000 tokens.
pub const MAX_OUTPUT_TOKENS: i64 = 4096;

// One sentence per request: its parts, never the next sentence (A6).
pub const BATCH: usize = 1;

pub(crate) const SYSTEM: &str = "You translate subtitles of technical talks and lectures (deep learning, programming, science) into natural \
Korean. The English comes from speech recognition. Each work order is JSON. For {\"task\":\"glossary\"}, find \
the technical terms, model names and proper nouns in the transcript and give each one fixed Korean rendering; \
keep product, model and code names (such as GPT-4o, PyTorch, ReLU) in their correct spelling. The recognizer \
mishears terms: a term's source is always the term meant, never a misheard spelling, and every spelling in the \
transcript that the recognizer clearly misheard for a term (such as \"realu\" or \"a real U\" for ReLU, \"beef \
float 16\" for bfloat16) goes under mishearings with the term meant; list one only when the title, the rest of \
the transcript or the field's standard vocabulary makes the term certain. For {\"task\":\"translate\"}, segments are the consecutive parts of ONE \
spoken sentence, in order. Translate the sentence as a whole in natural Korean word order, then divide that \
Korean into the same parts with the same ids, in order, cutting at the word boundaries nearest the English \
parts' boundaries: each part keeps about its share of the length and as much of what its English part says as \
natural Korean allows. Never invert the Korean to follow the English order: for the parts \"This is unlike \
many other models\" and \"that you might know.\" write \"이는 여러분이 알 만한\" and \"다른 많은 모델과 다릅니다.\", \
not \"이는 다른 많은 모델과 다릅니다\" and \"여러분이 알 만한.\". Give every id exactly once; never merge, add or drop a part, \
and never leave ko empty (write \"…\" for a part with nothing left to say). Leave out of the Korean fillers, \
false starts, immediate repeats and verbal tics (uh, um, you know, I mean, a tag question like right? or okay?), \
and write a sentence that is only an interjection (Okay. All right.) as \"자,\", never as \"알겠습니다\"; \
translate every other word, and add nothing that was not said: an incomplete sentence stays incomplete. \
context_before is the sentence before, read-only: use it to resolve grammar and reference, but never translate \
or repeat it. Always use the glossary's target for its source term. mishearings are transcript spellings of a \
term the recognizer misheard: translate each as the term meant. Reply with JSON only: \
{\"terms\":[{\"source\":\"…\",\"target\":\"…\"}],\"mishearings\":[{\"heard\":\"…\",\"meant\":\"…\"}]} for a \
glossary, {\"segments\":[{\"id\":1,\"ko\":\"…\"}]} for a translation.";

#[derive(Debug)]
pub enum Error {
    /// The key was refused (401/403): retrying will not help.
    Key(String),
    RateLimit { retry_after_secs: Option<u64>, exhausted: bool, detail: String },
    Rejected(String),
    /// Network trouble or server errors: worth retrying later.
    Transient(String),
    /// A reply that cannot be used, with whatever usage it billed.
    Reply(String, Usage),
}

#[derive(Debug)]
pub struct CheckError {
    pub status: u16,
    pub code: &'static str,
    pub detail: String,
}

const ERROR_BODY_LIMIT: usize = 64 << 10;

fn error_body(response: http::Response, key: &str) -> Vec<u8> {
    use std::io::Read;
    let status = response.status;
    let mut bytes = Vec::new();
    if let Err(e) = response.take(ERROR_BODY_LIMIT as u64).read_to_end(&mut bytes) {
        crate::log(format!("Gemini HTTP {status} error body read: {:?}", transport_error(http::HttpError(e.to_string()), key)));
    }
    bytes
}

fn provider_detail(status: u16, bytes: &[u8], key: &str) -> String {
    let v: Value = serde_json::from_slice(bytes).unwrap_or_default();
    let e = &v["error"];
    let reasons = e["details"].as_array().into_iter().flatten().filter_map(|d| d["reason"].as_str()).collect::<Vec<_>>().join(",");
    let detail = format!("HTTP {status} status={} reason={reasons} message={}", e["status"].as_str().unwrap_or("unknown"), e["message"].as_str().unwrap_or("unreadable error body"));
    crate::redact(&detail.replace(key, "[redacted]"))
}

fn transport_error(e: http::HttpError, key: &str) -> Error {
    let detail = crate::redact(&e.0.replace(key, "[redacted]"));
    crate::log(format!("Gemini transport: {detail}"));
    Error::Transient(detail)
}

fn retry_after(value: Option<&str>) -> Option<u64> {
    let value = value?.trim();
    if let Ok(seconds) = value.parse() { return Some(seconds); }
    let date = time::OffsetDateTime::parse(value, &time::format_description::well_known::Rfc2822).ok()?;
    Some((date - time::OffsetDateTime::now_utc()).whole_seconds().max(0) as u64)
}

fn exhausted_quota(bytes: &[u8]) -> bool {
    let text = String::from_utf8_lossy(bytes).to_ascii_lowercase();
    ["perday", "per_day", "per day", "daily", "limit: 0", "limit:0"].iter().any(|s| text.contains(s))
        || serde_json::from_slice::<Value>(bytes).ok().is_some_and(|v| {
            v["error"]["details"].as_array().into_iter().flatten()
                .flat_map(|d| d["violations"].as_array().into_iter().flatten())
                .any(|v| v["quotaValue"] == 0 || v["quotaValue"] == "0")
        })
}

#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Usage {
    pub input: i64,
    pub output: i64,
}

/// Vertex AI Express Mode's host. Its `AQ.`-prefixed API keys are served on
/// publisher-model paths, not the Gemini Developer API's `v1beta/models`.
pub const VERTEX_BASE_URL: &str = "https://aiplatform.googleapis.com";

/// Whether `key` is a Vertex AI Express Mode API key (`AQ.`-prefixed).
pub fn is_vertex_key(key: &str) -> bool {
    key.starts_with("AQ.")
}

/// The provider URL for `model` and `tail` (such as `:generateContent`) under
/// the API surface the key belongs to: `AQ.` keys go to Vertex AI Express
/// Mode's `/v1/publishers/google/models/{model}{tail}`, everything else stays
/// on the Gemini Developer API's `{base}/v1beta/models/{model}{tail}`. A
/// non-production base URL (a test loopback fixture) keeps its host with the
/// Vertex path, so tests never reach the real provider.
pub fn model_url(base_url: &str, key: &str, model: &str, tail: &str) -> String {
    let base = base_url.trim_end_matches('/');
    if is_vertex_key(key) {
        let host = if base == crate::GEMINI_BASE_URL { VERTEX_BASE_URL } else { base };
        format!("{host}/v1/publishers/google/models/{model}{tail}")
    } else {
        format!("{base}/v1beta/models/{model}{tail}")
    }
}

pub struct Client {
    pub base_url: String,
    pub key: String,
    pub model: String,
}

impl Client {
    fn url(&self, tail: &str) -> String {
        model_url(&self.base_url, &self.key, &self.model, tail)
    }

    /// Checks that the key works without spending tokens. A Gemini Developer
    /// API key is probed with a model lookup; Vertex AI Express Mode does not
    /// serve that lookup, so an `AQ.` key is probed with a minimal
    /// `countTokens` request, which proves the key and the model without
    /// generating output tokens.
    pub fn check_key(&self) -> Result<(), CheckError> {
        let unreachable = |e| {
            let detail = format!("{:?}", transport_error(e, &self.key));
            CheckError { status: 503, code: "gemini_unreachable", detail }
        };
        let r = if is_vertex_key(&self.key) {
            let url = self.url(":countTokens");
            let body = json!({"contents": [{"role": "user", "parts": [{"text": "ping"}]}]}).to_string();
            let mut request = Request::post(&url, body.as_bytes())
                .header("x-goog-api-key", &self.key)
                .header("Content-Type", "application/json");
            request.follow_redirects = false;
            http::send(request).map_err(unreachable)?
        } else {
            let url = self.url("");
            let mut request = Request::get(&url).header("x-goog-api-key", &self.key);
            request.follow_redirects = false;
            http::send(request).map_err(unreachable)?
        };
        if (200..300).contains(&r.status) { return Ok(()); }
        let status = r.status;
        let bytes = error_body(r, &self.key);
        let detail = provider_detail(status, &bytes, &self.key);
        crate::log(format!("Gemini key check: {detail}"));
        let restricted = ["SERVICE_DISABLED", "PERMISSION_DENIED", "BLOCKED", "RESTRICTION", "API_KEY_SERVICE", "API_KEY_IP", "API_KEY_HTTP_REFERRER"].iter().any(|s| detail.contains(s));
        let (status, code) = match status {
            403 => (403, "key_restricted"),
            400 if restricted => (403, "key_restricted"),
            401 => (401, "key_rejected"),
            400 if key_refused(&bytes) => (401, "key_rejected"),
            400 => (400, "bad_key"),
            404 => (403, "model_unavailable"),
            429 => (429, "rate_limited"),
            _ => (503, "gemini_unreachable"),
        };
        Err(CheckError { status, code, detail })
    }

    /// Sends one work order and returns the JSON object the model answered.
    pub fn order(&self, order: &Value) -> Result<(Value, Usage), Error> {
        self.order_with(SYSTEM, order, None)
    }

    /// [`Client::order`] under another system prompt, with an optional
    /// response JSON schema that Gemini's structured output holds the reply to.
    pub fn order_with(&self, system: &str, order: &Value, schema: Option<&Value>) -> Result<(Value, Usage), Error> {
        let mut body = json!({
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": order.to_string()}]}],
            "generationConfig": {
                "responseMimeType": "application/json",
                "temperature": 0.2,
                "maxOutputTokens": MAX_OUTPUT_TOKENS,
                // ponytail: minimal thinking keeps output tokens (billed) low; raise it if quality needs it.
                "thinkingConfig": {"thinkingLevel": "minimal"}
            }
        });
        if let Some(schema) = schema {
            body["generationConfig"]["responseJsonSchema"] = schema.clone();
        }
        let (reply, usage) = self.generate(&body)?;
        let text = reply_text(&reply);
        match parse_json_object(&text) {
            Some(obj) => Ok((obj, usage)),
            None => Err(Error::Reply("reply text is not a JSON object".into(), usage)),
        }
    }

    pub(crate) fn generate(&self, body: &Value) -> Result<(Value, Usage), Error> {
        let body = body.to_string();
        let url = self.url(":generateContent");
        let mut request = Request::post(&url, body.as_bytes()).header("x-goog-api-key", &self.key).header("Content-Type", "application/json");
        request.follow_redirects = false;
        let r = http::send(request)
            .map_err(|e| transport_error(e, &self.key))?;
        let status = r.status;
        let retry_after_secs = retry_after(r.retry_after.as_deref());
        let bytes = if (200..300).contains(&status) {
            r.bytes(16 << 20).map_err(|e| transport_error(e, &self.key))?
        } else { error_body(r, &self.key) };
        if !(200..300).contains(&status) {
            let detail = provider_detail(status, &bytes, &self.key);
            crate::log(format!("Gemini generate: {detail}"));
            return Err(match status {
                401 | 403 => Error::Key(detail),
                400 if key_refused(&bytes) => Error::Key(detail),
                429 => Error::RateLimit { retry_after_secs, exhausted: exhausted_quota(&bytes), detail },
                400 | 404 => Error::Rejected(detail),
                _ => Error::Transient(detail),
            });
        }
        let v: Value = serde_json::from_slice(&bytes).map_err(|e| {
            let detail = format!("HTTP {status} reply is not JSON: {e}");
            crate::log(format!("Gemini generate: {detail}"));
            Error::Transient(detail)
        })?;
        let u = &v["usageMetadata"];
        let n = |k: &str| u[k].as_i64().unwrap_or(0);
        let usage = Usage { input: n("promptTokenCount"), output: n("candidatesTokenCount") + n("thoughtsTokenCount") };
        Ok((v, usage))
    }
}

pub(crate) fn reply_text(reply: &Value) -> String {
    reply["candidates"][0]["content"]["parts"]
        .as_array()
        .map(|parts| parts.iter().filter(|p| p["thought"] != true).filter_map(|p| p["text"].as_str()).collect())
        .unwrap_or_default()
}

/// Whether a 400 answer is Google refusing the key: an invalid or expired key
/// comes back as 400 INVALID_ARGUMENT with an `API_KEY_*` reason in its details.
pub(crate) fn key_refused(body: &[u8]) -> bool {
    let v: Value = serde_json::from_slice(body).unwrap_or_default();
    let details = v["error"]["details"].as_array().cloned().unwrap_or_default();
    details.iter().any(|d| d["reason"].as_str().is_some_and(|r| r.starts_with("API_KEY_")))
        || v["error"]["message"].as_str().is_some_and(|m| m.contains("API key"))
}

/// The JSON object in a reply, tolerating a ```json fence around it.
pub(crate) fn parse_json_object(text: &str) -> Option<Value> {
    let t = text.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).map(|s| s.trim_end().trim_end_matches("```")).unwrap_or(t);
    serde_json::from_str::<Value>(t.trim()).ok().filter(Value::is_object)
}

pub fn glossary_order(title: &str, transcript: &[String]) -> Value {
    json!({"task": "glossary", "title": title, "transcript": transcript})
}

/// The glossary entries of a reply, kept in a stable order so every batch carries the same list.
pub fn parse_terms(reply: &Value) -> Vec<Value> {
    let mut terms: Vec<Value> = reply["terms"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|t| {
            let (s, k) = (t["source"].as_str()?.trim(), t["target"].as_str()?.trim());
            (!s.is_empty() && !k.is_empty()).then(|| json!({"source": s, "target": k}))
        })
        .collect();
    terms.sort_by_key(|t| t["source"].as_str().unwrap_or("").to_lowercase());
    terms.dedup_by_key(|t| t["source"].as_str().unwrap_or("").to_lowercase());
    terms
}

/// The mishearings of a glossary reply: each a transcript spelling and the
/// term meant, both non-empty and different, in a stable order.
pub fn parse_mishearings(reply: &Value) -> Vec<Value> {
    let mut found: Vec<Value> = reply["mishearings"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|m| {
            let (h, t) = (m["heard"].as_str()?.trim(), m["meant"].as_str()?.trim());
            (!h.is_empty() && !t.is_empty() && h != t).then(|| json!({"heard": h, "meant": t}))
        })
        .collect();
    found.sort_by_key(|m| m["heard"].as_str().unwrap_or("").to_lowercase());
    found.dedup_by_key(|m| m["heard"].as_str().unwrap_or("").to_lowercase());
    found
}

/// One sentence's parts, with the glossary and the mishearings found with it.
pub fn translate_order(glossary: &[Value], mishearings: &[Value], segments: &[(i64, String)]) -> Value {
    let segs: Vec<Value> = segments.iter().map(|(id, text)| json!({"id": id, "text": text})).collect();
    json!({"task": "translate", "glossary": glossary, "mishearings": mishearings, "segments": segs})
}

/// The `(id, ko)` pairs of a reply when it answers exactly the ids asked
/// for, each once with Korean; nothing otherwise.
pub fn parse_translations(reply: &Value, asked: &[(i64, String)]) -> Vec<(i64, String)> {
    let Some(segments) = reply["segments"].as_array().filter(|s| s.len() == asked.len()) else { return Vec::new() };
    let parsed: Vec<_> = segments
        .iter()
        .filter_map(|s| {
            let id = s["id"].as_i64().or_else(|| s["id"].as_str()?.parse().ok())?;
            let ko = s["ko"].as_str()?.trim();
            (asked.iter().any(|(a, _)| *a == id) && !ko.is_empty()).then(|| (id, ko.to_string()))
        })
        .collect();
    let ids: std::collections::HashSet<_> = parsed.iter().map(|(id, _)| *id).collect();
    if parsed.len() == asked.len() && ids.len() == asked.len() { parsed } else { Vec::new() }
}

#[cfg(test)]
#[path = "gemini_key_tests.rs"]
mod key_tests;

#[cfg(test)]
#[path = "gemini_live_tests.rs"]
mod live_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cost_is_usage_times_price_and_rate() {
        // 1M input + 1M output tokens: (0.25 + 1.5) USD at 1450 KRW.
        assert!((cost_krw(1_000_000, 1_000_000) - 2_537.5).abs() < 1e-9);
    }

    #[test]
    fn replies_are_matched_by_id_only() {
        let asked = vec![(3, "a".to_string()), (4, "b".to_string())];
        let reply = parse_json_object("```json\n{\"segments\":[{\"id\":4,\"ko\":\"나\"},{\"id\":\"3\",\"ko\":\"가\"}]}\n```").unwrap();
        let mut got = parse_translations(&reply, &asked);
        got.sort();
        assert_eq!(got, vec![(3, "가".to_string()), (4, "나".to_string())]);
    }

    #[test]
    fn missing_duplicate_or_foreign_ids_never_fill_subtitle_slots() {
        let asked = vec![(110, "tokens".into()), (112, "chat".into())];
        for segments in [
            json!([{"id":110,"ko":"합쳐진 번역"}]),
            json!([{"id":110,"ko":"토큰"},{"id":110,"ko":"채팅"}]),
            json!([{"id":110,"ko":"토큰"},{"id":111,"ko":"채팅"}]),
            json!([{"id":110,"ko":"토큰"},{"id":112,"ko":""}]),
        ] {
            assert!(parse_translations(&json!({"segments":segments}), &asked).is_empty());
        }
        assert_eq!(BATCH, 1, "independent requests must not expose a future cue to the translator");
    }

    #[test]
    fn glossary_is_deduplicated_and_sorted() {
        let t = parse_terms(&json!({"terms": [{"source": "Transformer", "target": "트랜스포머"}, {"source": "attention", "target": "어텐션"}, {"source": "transformer", "target": "x"}]}));
        assert_eq!(t, vec![json!({"source": "attention", "target": "어텐션"}), json!({"source": "Transformer", "target": "트랜스포머"})]);
    }
}
