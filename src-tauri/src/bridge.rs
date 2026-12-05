//! The Android companion's narrow door into the app.
//!
//! The app-owned companion WebView is bundled content outside Tauri's IPC. Its
//! page posts one command at a time through Kotlin; this module answers only
//! the commands the Windows companion capability allows (P28, the account
//! ticket, P8 and P23-P26, and the settings request). A site page has no such
//! channel at all, and none of these commands reads or changes the key, the
//! settings or another page.

use crate::api::{self, ApiResult};
use crate::Core;
use serde_json::{json, Value};

/// The commands the companion page may call, exactly the Windows companion
/// capability's set. Anything else is refused before a library read.
pub const COMMANDS: [&str; 8] = [
    "companion_action",
    "get_google_account",
    "get_subtitles",
    "video_explanations",
    "get_explanation",
    "create_explanation_turn",
    "save_explanation_visual_state",
    "open_preferences",
];

/// One command from the companion page. `args` are the same arguments the
/// matching Tauri command takes, so the account ticket and the explanation
/// payloads keep their accepted shapes.
pub fn call(core: &Core, cmd: &str, args: &Value, open_settings: &dyn Fn() -> ApiResult) -> ApiResult {
    if !COMMANDS.contains(&cmd) {
        return Err(api::err(403, "command_not_available", "동반 화면에서 쓸 수 없는 명령입니다."));
    }
    let generation = args["account_generation"].as_u64();
    match cmd {
        "get_google_account" => api::get_google_account(core),
        "get_subtitles" | "video_explanations" | "get_explanation" | "create_explanation_turn" | "save_explanation_visual_state" => {
            api::library_request(core, generation, cmd, args)
        }
        "companion_action" => {
            // The same identities `commands::companion_action` captures at its
            // entry, before the worker runs.
            let action = &args["action"];
            let account = core.account.status().ok().map(|status| status.generation);
            let document = core.svc.browser.companion_document();
            let binding = core.svc.browser.companion_binding(action["player"].as_str().unwrap_or_default());
            crate::companion::companion_action(core, account, document, &binding, action)
        }
        "open_preferences" => open_settings(),
        _ => unreachable!("COMMANDS and the match agree"),
    }
}

/// The page's one-line reply, carrying the request id back to its promise.
pub fn message(id: &Value, result: ApiResult) -> String {
    match result {
        Ok(body) => json!({ "id": id, "ok": true, "body": body }).to_string(),
        Err(error) => json!({ "id": id, "ok": false, "error": error }).to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("vto-bridge-{name}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    const KEY: &str = "kCc8FmEb1nY";
    const PAGE: &str = "https://www.youtube.com/watch?v=kCc8FmEb1nY";

    fn seeded(name: &str) -> crate::Core {
        let core = crate::pipeline::worker_tests::idle_core(&temp_dir(name), "");
        core.store.create_job("j", KEY, PAGE, "youtube", "Attention", 60_000, None, "gemini").unwrap();
        core.store.save_window("j", KEY, 0, &[crate::sentences::Cue { start_ms: 0, end_ms: 4_000, text: "Attention is all you need.".into() }], None, None).unwrap();
        core.store.set_translations("j", &[(0, "어텐션만 있으면 됩니다.".into())]).unwrap();
        core.store.finish("j").unwrap();
        core
    }

    #[test]
    fn only_the_companions_commands_answer_and_the_rest_are_refused_before_any_read() {
        let core = seeded("commands");
        let open = || Ok(json!({"opened": true}));
        for cmd in ["put_api_key", "get_settings", "create_job", "player_report", "browser_open", "library_action", "google_sign_in"] {
            let error = call(&core, cmd, &json!({}), &open).unwrap_err();
            assert_eq!((error.status, error.error.as_str()), (403, "command_not_available"), "{cmd}");
        }
        // Every allowed command reaches the module instead of the refusal.
        for cmd in COMMANDS {
            let args = match cmd {
                "get_subtitles" => json!({"video_key": KEY}),
                "video_explanations" => json!({"video_key": KEY, "explanation_action": "get"}),
                "companion_action" => json!({"action": {"action": "ready"}}),
                _ => json!({}),
            };
            let refused = call(&core, cmd, &args, &open).is_err_and(|e| e.error == "command_not_available");
            assert!(!refused, "{cmd}");
        }
    }

    struct NoKey;
    impl crate::KeyStore for NoKey {
        fn get(&self) -> Result<Option<String>, String> { Ok(None) }
        fn set(&self, _: &str) -> Result<(), String> { Ok(()) }
        fn delete(&self) -> Result<(), String> { Ok(()) }
    }

    #[test]
    fn the_reader_reads_the_served_subtitles_and_lists_stored_conversations_without_a_model_call() {
        let mut core = seeded("reads");
        // A paid explanation without a device key is refused before dispatch,
        // so it charges nothing; the bridge never builds a provider request.
        core.svc.keystore = Box::new(NoKey);
        let open = || Ok(json!({"opened": true}));
        let subtitles = call(&core, "get_subtitles", &json!({"video_key": KEY}), &open).unwrap();
        assert_eq!(subtitles["cues"][0]["text_ko"], "어텐션만 있으면 됩니다.");
        let digest = subtitles["subtitle_version_digest"].as_str().unwrap().to_string();
        assert_eq!(digest.len(), 64);
        let list = call(&core, "video_explanations", &json!({"video_key": KEY, "explanation_action": "get"}), &open).unwrap();
        assert_eq!(list["conversations"], json!([]));
        let refused = call(&core, "video_explanations", &json!({
            "video_key": KEY, "explanation_action": "create", "subtitle_version_digest": digest,
            "cue_seq": 0, "start_utf16": 0, "end_utf16": 2, "submission_id": "bridge-1",
        }), &open).unwrap_err();
        assert_eq!((refused.status, refused.error.as_str()), (428, "no_key"));
        // The refusal is recorded with a known zero charge: it never sent.
        let (cost, _attempts, unknown) = core.store.explanation_cost(KEY).unwrap();
        assert_eq!((cost, unknown), (0.0, 0));
        assert_eq!(call(&core, "companion_action", &json!({"action": {"action": "ready"}}), &open).unwrap(), json!({"ready": true}));
        // The settings route is the app's own screen; the bridge does not read it.
        assert_eq!(call(&core, "open_preferences", &json!({}), &open).unwrap(), json!({"opened": true}));
    }

    #[test]
    fn a_reply_carries_its_request_id_and_the_api_error_body() {
        let ok = message(&json!(7), Ok(json!({"conversations": []})));
        assert_eq!(serde_json::from_str::<Value>(&ok).unwrap(), json!({"id": 7, "ok": true, "body": {"conversations": []}}));
        let refused = message(&json!(9), Err(api::err(428, "no_key", "키가 없습니다.")));
        let refused: Value = serde_json::from_str(&refused).unwrap();
        assert_eq!(refused["id"], 9);
        assert_eq!(refused["ok"], false);
        assert_eq!(refused["error"]["status"], 428);
        assert_eq!(refused["error"]["error"], "no_key");
    }
}
