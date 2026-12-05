//! The Android companion's narrow door into the app.
//!
//! The app-owned companion WebView is bundled content outside Tauri's IPC. Its
//! page posts one command at a time through Kotlin; this module answers only
//! the commands the Windows companion capability allows (P28, the account
//! ticket, P8 and P23-P26, and the settings request). A site page has no such
//! channel at all, and none of these commands reads or changes the key, the
//! settings or another page.

use crate::api::{self, ApiResult};
use crate::{CompanionBinding, Core};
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

/// The identities a companion page's command arrived under: the served
/// account, the companion page document and the player's reading-session
/// binding, read together when its message arrives. A command that waits
/// through a sign-out, a companion reload, an advertisement transition or the
/// entry's deletion is refused at the slot instead of adopting the state that
/// replaced its own.
pub struct Ownership {
    pub account: Option<u64>,
    pub document: u64,
    pub binding: CompanionBinding,
}

/// Reads the ownership when the page's message reaches the app, on the thread
/// it arrives on (the UI thread) and before the command's worker starts: the
/// Windows path captures the same identities at its command entry
/// (`commands::companion_action`). The player binding comes from the slot's
/// mirror, so this read never waits for the slot a reporting worker may hold
/// across a window query on that thread.
pub fn capture(core: &Core, args: &Value) -> Ownership {
    Ownership {
        account: core.account.status().ok().map(|status| status.generation),
        document: core.svc.browser.companion_document(),
        binding: core.svc.browser.companion_binding(args["action"]["player"].as_str().unwrap_or_default()),
    }
}

/// One message from the companion page, handled where it arrives. A page start
/// advances the companion document before any command the departed page sent
/// can be captured or run, and it is sent on the UI thread where that atomic
/// change is safe; a command's ownership is read here, when the message
/// arrives, before its worker is started, so a queue delay cannot let it adopt
/// the state that replaced its own. `run` receives the command; the production
/// caller starts the command's worker from it.
pub fn ingest(core: &Core, message: &str, run: impl FnOnce(Value, String, Value, Ownership)) {
    let Ok(parsed) = serde_json::from_str::<Value>(message) else { return; };
    if parsed["cmd"] == "page_started" {
        core.svc.browser.companion_page_started();
        return;
    }
    let id = parsed.get("id").cloned().unwrap_or(Value::Null);
    let cmd = parsed["cmd"].as_str().unwrap_or_default().to_string();
    let args = parsed.get("args").cloned().unwrap_or(Value::Null);
    let ownership = capture(core, &args);
    run(id, cmd, args, ownership);
}

/// One command from the companion page. `args` are the same arguments the
/// matching Tauri command takes, so the account ticket and the explanation
/// payloads keep their accepted shapes. `ownership` is what `capture` read
/// when the message arrived; the action's gate verifies it at execution.
pub fn call(core: &Core, cmd: &str, args: &Value, ownership: &Ownership, open_settings: &dyn Fn() -> ApiResult) -> ApiResult {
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
            crate::companion::companion_action(core, ownership.account, ownership.document, &ownership.binding, &args["action"])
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
    use crate::Browser;
    use serde_json::json;
    use std::sync::{Arc, Mutex};

    /// A browser whose companion document, reading-session binding and playback
    /// sink stand in for the slot's stale-command gate: a playback is recorded
    /// only while it still names the document and session it was captured
    /// under.
    #[derive(Default)]
    struct Guarded {
        document: Arc<Mutex<u64>>,
        session: Arc<Mutex<u64>>,
        plays: Arc<Mutex<Vec<u64>>>,
    }

    impl Browser for Guarded {
        fn navigate(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
        fn clear_site_data(&self) -> Result<(), String> { Ok(()) }
        fn companion_page_started(&self) { *self.document.lock().unwrap() += 1; }
        fn companion_document(&self) -> u64 { *self.document.lock().unwrap() }
        fn companion_binding(&self, _: &str) -> CompanionBinding {
            CompanionBinding { session: *self.session.lock().unwrap(), video: Some(("video".into(), 0)) }
        }
        fn companion_playback(&self, playback: crate::CompanionPlayback<'_>) {
            if playback.document == self.companion_document() && playback.session == *self.session.lock().unwrap() {
                self.plays.lock().unwrap().push(playback.session);
            }
        }
    }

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
            let args = json!({});
            let error = call(&core, cmd, &args, &capture(&core, &args), &open).unwrap_err();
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
            let refused = call(&core, cmd, &args, &capture(&core, &args), &open).is_err_and(|e| e.error == "command_not_available");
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
        let subtitles_args = json!({"video_key": KEY});
        let subtitles = call(&core, "get_subtitles", &subtitles_args, &capture(&core, &subtitles_args), &open).unwrap();
        assert_eq!(subtitles["cues"][0]["text_ko"], "어텐션만 있으면 됩니다.");
        let digest = subtitles["subtitle_version_digest"].as_str().unwrap().to_string();
        assert_eq!(digest.len(), 64);
        let list_args = json!({"video_key": KEY, "explanation_action": "get"});
        let list = call(&core, "video_explanations", &list_args, &capture(&core, &list_args), &open).unwrap();
        assert_eq!(list["conversations"], json!([]));
        let create = json!({
            "video_key": KEY, "explanation_action": "create", "subtitle_version_digest": digest,
            "cue_seq": 0, "start_utf16": 0, "end_utf16": 2, "submission_id": "bridge-1",
        });
        let refused = call(&core, "video_explanations", &create, &capture(&core, &create), &open).unwrap_err();
        assert_eq!((refused.status, refused.error.as_str()), (428, "no_key"));
        // The refusal is recorded with a known zero charge: it never sent.
        let (cost, _attempts, unknown) = core.store.explanation_cost(KEY).unwrap();
        assert_eq!((cost, unknown), (0.0, 0));
        let ready = json!({"action": {"action": "ready"}});
        assert_eq!(call(&core, "companion_action", &ready, &capture(&core, &ready), &open).unwrap(), json!({"ready": true}));
        // The settings route is the app's own screen; the bridge does not read it.
        let settings = json!({});
        assert_eq!(call(&core, "open_preferences", &settings, &capture(&core, &settings), &open).unwrap(), json!({"opened": true}));
    }

    /// A command's ownership is what the ingress read when the message
    /// arrived, not what the player's world shows when its worker finally
    /// runs: a command held while the companion page reloads or the player's
    /// advertisement generation advances is discarded as stale instead of
    /// playing under the new generation.
    #[test]
    fn a_command_carries_the_ownership_it_arrived_with() {
        let open = || Ok(json!({"opened": true}));
        for moved in ["companion page", "advertisement generation"] {
            let mut core = seeded(if moved == "companion page" { "ownership-document" } else { "ownership-session" });
            let browser = Guarded::default();
            let (document, session, plays) = (browser.document.clone(), browser.session.clone(), browser.plays.clone());
            core.svc.browser = Box::new(browser);
            let args = json!({"action": {"action": "play", "player": "player-a", "navigation": 0, "reading": 1, "page": "page-a"}});
            // The page sends the command; the ingress reads its ownership.
            let ownership = capture(&core, &args);
            if moved == "companion page" {
                *document.lock().unwrap() = 5;
            } else {
                *session.lock().unwrap() = 2;
            }
            call(&core, "companion_action", &args, &ownership, &open).unwrap();
            assert!(plays.lock().unwrap().is_empty(), "{moved}: the delayed command adopted the state that replaced its own");
            // A command captured after the move names the current world and acts.
            let fresh = capture(&core, &args);
            call(&core, "companion_action", &args, &fresh, &open).unwrap();
            assert_eq!(plays.lock().unwrap().len(), 1, "{moved}: a command captured after the move was refused");
        }
    }

    /// The ingress fixes a command's ownership when its message arrives and
    /// advances the companion document on a page start immediately, even while
    /// a command's worker is held. A command captured before either change
    /// cannot play under the world that replaced it; a command captured after
    /// the change plays. Both forms of the change share that rule, and the
    /// page start itself never waits for the held worker.
    #[test]
    fn the_companion_ingress_invalidates_a_held_command_before_its_worker_runs() {
        use std::sync::mpsc::channel;
        use std::time::Duration;

        let command = json!({
            "id": 1, "cmd": "companion_action",
            "args": {"action": {"action": "play", "player": "player-a", "navigation": 0, "reading": 1, "page": "page-a"}},
        });
        for moved in ["companion page start", "advertisement transition"] {
            let mut core = seeded(if moved == "companion page start" { "ingress-document" } else { "ingress-session" });
            let browser = Guarded::default();
            let (document, session, plays) = (browser.document.clone(), browser.session.clone(), browser.plays.clone());
            core.svc.browser = Box::new(browser);
            let core = Arc::new(core);
            let (held, held_rx) = channel();
            let (release, released) = channel();
            let worker_core = core.clone();
            let worker = std::thread::spawn({
                let command = command.to_string();
                move || {
                    ingest(&worker_core, &command, |_id, cmd, args, ownership| {
                        // The message has arrived and its ownership is fixed;
                        // the worker is held before the command can act.
                        held.send(()).unwrap();
                        released.recv().unwrap();
                        call(&worker_core, &cmd, &args, &ownership, &|| Ok(json!({"opened": true}))).unwrap();
                    });
                }
            });
            held_rx.recv_timeout(Duration::from_secs(2)).expect("the command worker was held");
            if moved == "companion page start" {
                // The page start reaches the ingress while the worker is held
                // and must not wait for it.
                ingest(&core, &json!({"cmd": "page_started"}).to_string(), |_, _, _, _| unreachable!());
                assert_eq!(*document.lock().unwrap(), 1, "the page start did not advance the companion document at the ingress");
            } else {
                *session.lock().unwrap() = 1;
            }
            release.send(()).unwrap();
            worker.join().unwrap();
            assert!(plays.lock().unwrap().is_empty(), "{moved}: the held command played under the state that replaced it");
            // A command captured after the change names the new world and acts.
            ingest(&core, &command.to_string(), |_id, cmd, args, ownership| {
                call(&core, &cmd, &args, &ownership, &|| Ok(json!({"opened": true}))).unwrap();
            });
            assert_eq!(plays.lock().unwrap().len(), 1, "{moved}: a command captured after the change was refused");
        }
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
