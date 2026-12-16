//! The opt-in live check of a real `AQ.` key on the Gemini Developer API: the
//! app's own `put_api_key` accepts and stores it after the real model lookup,
//! both models the app calls answer that lookup, one translation work order
//! generates a Korean reply, and the Decisions API routes a diagram slot. The
//! key is read from `VTO_LIVE_AQ_KEY` or `artifacts/aq-live-key.txt`
//! (Git-ignored) and is never printed: the receipt names models, token counts
//! and cost only.

use super::*;
use crate::api::put_api_key;
use crate::{AudioExtractor, Browser, Config, Core, KeyStore, Notifier, Services, Transcriber};
use serde_json::json;
use std::sync::Mutex;

struct OneKey(Mutex<Option<String>>);

impl KeyStore for OneKey {
    fn get(&self) -> Result<Option<String>, String> {
        Ok(self.0.lock().unwrap().clone())
    }
    fn set(&self, key: &str) -> Result<(), String> {
        *self.0.lock().unwrap() = Some(key.to_string());
        Ok(())
    }
    fn delete(&self) -> Result<(), String> {
        *self.0.lock().unwrap() = None;
        Ok(())
    }
}

struct Quiet;

impl Browser for Quiet {
    fn navigate(&self, _: &str, _: bool) -> Result<(), String> {
        Ok(())
    }
    fn clear_site_data(&self) -> Result<(), String> {
        Ok(())
    }
}

impl Notifier for Quiet {
    fn ongoing(&self, _: &str, _: &str, _: &str, _: i64) {}
    fn ready(&self, _: &str, _: &str, _: &str) {}
}

impl Transcriber for Quiet {
    fn transcribe(&self, _: &[f32], _: &mut dyn FnMut(f32)) -> Result<Vec<crate::Segment>, String> {
        Ok(Vec::new())
    }
}

impl AudioExtractor for Quiet {
    fn audio_url(&self, _: &str) -> Result<String, crate::media::Refusal> {
        Err(crate::media::refuse("youtube_unavailable", ""))
    }
}

fn live_key() -> String {
    if let Ok(key) = std::env::var("VTO_LIVE_AQ_KEY") {
        let key = key.trim().to_string();
        if !key.is_empty() {
            return key;
        }
    }
    let path = std::path::Path::new("../artifacts/aq-live-key.txt");
    std::fs::read_to_string(path).unwrap_or_else(|e| panic!("no live AQ key: set VTO_LIVE_AQ_KEY or write it to {}: {e}", path.display())).trim().to_string()
}

fn temp_dir(name: &str) -> std::path::PathBuf {
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).unwrap();
    let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let dir = std::env::temp_dir().join(format!("vto-live-{name}-{id}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn hangul(text: &str) -> bool {
    text.chars().any(|c| ('\u{ac00}'..='\u{d7a3}').contains(&c))
}

#[test]
#[ignore = "live provider call: needs a real AQ. key and spends a few tenths of a cent"]
fn live_aq_key_is_saved_looked_up_generates_and_routes() {
    let key = live_key();
    assert!(key.starts_with("AQ."), "the live key is not an AQ. key");

    let dir = temp_dir("aq-key");
    crate::init_diagnostics(&dir).expect("diagnostics in the temporary folder");
    let core = Core::open(
        Config { data_dir: dir.clone(), gemini_base_url: crate::GEMINI_BASE_URL.into(), allow_loopback_media: false },
        Services {
            keystore: Box::new(OneKey(Mutex::new(None))),
            browser: Box::new(Quiet),
            notifier: Box::new(Quiet),
            transcriber: Box::new(Quiet),
            extractor: Box::new(Quiet),
        },
    )
    .expect("a core with a loopback-free config");

    // Save through the app's own P4 path: local shape check, the real model
    // lookup, and storage in the secure store.
    let saved = put_api_key(&core, &key).unwrap_or_else(|e| panic!("put_api_key refused the live AQ key: {e:?}"));
    assert_eq!(saved["key_set"], json!(true), "{saved}");
    assert!(!saved.to_string().contains(&key), "the reply echoed the key: {saved}");
    assert_eq!(core.svc.keystore.get().unwrap().as_deref(), Some(key.as_str()), "the key was not stored");

    // Both models the app calls answer the model lookup on /v1beta/models.
    let translation = Client { base_url: crate::GEMINI_BASE_URL.into(), key: key.clone(), model: MODEL.into() };
    let explanation = Client { base_url: crate::GEMINI_BASE_URL.into(), key: key.clone(), model: crate::explanation::MODEL.into() };
    for client in [&translation, &explanation] {
        client.check_key().unwrap_or_else(|e| panic!("{} lookup failed on the Gemini Developer API: {} {:?}", client.model, e.code, e.detail));
    }

    // One real translation work order: a Korean reply and its reported usage.
    let line = "Attention is a weighted sum of the value vectors.";
    let asked = vec![(1i64, line.to_string())];
    let (reply, usage) = translation.order(&translate_order(&[], &[], &asked)).expect("a live translation generation");
    let translated = parse_translations(&reply, &asked);
    assert_eq!(translated.len(), 1, "the reply did not answer the ordered segment: {reply}");
    let korean = &translated[0].1;
    assert!(hangul(korean), "the translation is not Korean: {korean}");
    assert!(usage.input > 0 && usage.output > 0, "the reply reported no usage: {usage:?}");
    let translation_krw = cost_krw(usage.input, usage.output);

    // One real Decisions API routing call, metered from the reported usage.
    let routed = crate::decision::route_diagram(
        crate::GEMINI_BASE_URL,
        &key,
        "Attention",
        "가중합",
        "Attention is a weighted sum of the value vectors.",
    )
    .unwrap_or_else(|e| panic!("the Decisions API refused the live AQ key: {e:?}"));
    assert!(routed.cost.decision_called(), "the Decisions API routing call was not dispatched");
    let decision_usage = routed.cost.decision_usage().expect("the Decisions API reply reported no usage");
    assert!(decision_usage.input > 0, "the Decisions API reply reported no input tokens: {decision_usage:?}");
    let decision_krw = routed.cost.krw().expect("the Decisions API usage is unknown, never free");
    assert!((0.0..=1.0).contains(&routed.confidence), "confidence out of range: {}", routed.confidence);

    println!(
        "LIVE aq-key saved=true translation_model={MODEL} explanation_model={} input_tokens={} output_tokens={} cost_krw={translation_krw:.4} korean_chars={} decision_model={} decision_class={} decision_confidence={:.2} decision_input_tokens={} decision_cost_krw={decision_krw:.6}",
        crate::explanation::MODEL,
        usage.input,
        usage.output,
        korean.chars().count(),
        crate::decision::MODEL,
        routed.class.key(),
        routed.confidence,
        decision_usage.input
    );

    // The key never appears in diagnostics or a redacted line.
    let diagnostic = std::fs::read_to_string(dir.join("diagnostics.log")).expect("diagnostics.log");
    assert!(diagnostic.contains("[vto] api key stored"), "{diagnostic}");
    assert!(!diagnostic.contains(&key), "the key reached diagnostics.log: {diagnostic}");
    let echoed = crate::redact(&format!("refused {key} at ?key={key}&alt=sse"));
    assert!(!echoed.contains(&key), "{echoed}");
    assert!(echoed.contains("[redacted]"), "{echoed}");
    let _ = std::fs::remove_dir_all(&dir);
}
