//! The Tauri side: commands P1-P11, P19 and P23-P26, and the capabilities that decide who may call them.
//!
//! The app's own screen (local origin) may call every command. Site pages in
//! the in-app browser, where the overlay runs, may call only P6-P8 and P27, so a site
//! can never read or replace the key (A1).

use crate::api::{self, ApiError, ApiResult};
use crate::Core;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::Arc;
use tauri::ipc::RuntimeAuthority;
use tauri::utils::acl::{capability::Capability, manifest::Manifest, resolved::Resolved, APP_ACL_KEY};
use tauri::{Runtime, State};

/// Every registered command, P1 to P28 and the companion's settings request.
pub const COMMANDS: [&str; 30] =
    ["stage_bounds", "browser_open", "clear_site_data", "get_settings", "put_api_key", "delete_api_key", "create_job", "get_job", "get_subtitles", "get_browser", "get_library", "library_action", "check_updates", "dismiss_update", "open_update", "get_google_account", "google_sign_in", "google_sign_out", "open_privacy_policy", "video_summary", "playlist_recommendation", "tokenize_subtitle", "video_explanations", "get_explanation", "delete_explanation", "create_explanation_turn", "save_explanation_visual_state", "player_report", "companion_action", "open_preferences"];

/// The commands a site page (the overlay) may call. The last one reports the
/// player so the app can follow it; it cannot spend, read a conversation or
/// reach the key (P27).
pub const OVERLAY_COMMANDS: [&str; 4] = ["create_job", "get_job", "get_subtitles", "player_report"];

pub const MAIN_CAPABILITY: &str = include_str!("../capabilities/main.json");
pub const OVERLAY_CAPABILITY: &str = include_str!("../capabilities/overlay.json");
/// Android uses a separate native site channel with the same command list.
pub const OVERLAY_ANDROID_CAPABILITY: &str = include_str!("../capabilities/overlay-android.json");
pub const OVERLAY_IOS_CAPABILITY: &str = include_str!("../capabilities/overlay-ios.json");
/// The app-owned companion webview over the Windows site window; resolved only on Windows.
pub const COMPANION_CAPABILITY: &str = include_str!("../capabilities/companion.json");

/// The app's ACL: one `allow-<command>` permission per command, and the capability files.
pub fn authority() -> RuntimeAuthority {
    let acl = authority_acl();
    let caps: BTreeMap<String, Capability> = [MAIN_CAPABILITY, OVERLAY_CAPABILITY, OVERLAY_ANDROID_CAPABILITY, OVERLAY_IOS_CAPABILITY, COMPANION_CAPABILITY]
        .iter()
        .map(|s| serde_json::from_str::<Capability>(s).expect("capability file"))
        .map(|c| (c.identifier.clone(), c))
        .collect();
    let resolved = Resolved::resolve(&acl, caps, tauri::utils::platform::Target::current()).expect("resolve capabilities");
    RuntimeAuthority::new(acl, resolved)
}

/// One `allow-<command>` permission per command, as the app's ACL manifest.
fn authority_acl() -> BTreeMap<String, Manifest> {
    let permissions: serde_json::Map<String, Value> = COMMANDS
        .iter()
        .map(|c| {
            let id = format!("allow-{}", c.replace('_', "-"));
            (id.clone(), json!({"identifier": id, "description": format!("Allows {c}"), "commands": {"allow": [c], "deny": []}}))
        })
        .collect();
    let manifest: Manifest = serde_json::from_value(json!({
        "default_permission": null,
        "permissions": permissions,
        "permission_sets": {},
        "global_scope_schema": null
    }))
    .expect("app ACL manifest");
    BTreeMap::from([(APP_ACL_KEY.to_string(), manifest)])
}

#[tauri::command(async)]
pub async fn stage_bounds(core: Shared<'_>, account_generation: u64, page: String, sequence: u64, bounds: Option<[u32; 4]>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || {
        core.svc.browser.stage_bounds(account_generation, &page, sequence, bounds)?;
        Ok(Value::Null)
    }).await
}

/// Android supplies the caller separately from the untrusted request body.
/// Capture this on the channel thread, before dispatching any blocking work.
pub struct SiteRequest {
    caller: String,
    document: u64,
    command: String,
    args: Value,
}

impl SiteRequest {
    pub fn capture(core: &Core, caller: &str, message: &str) -> Result<Self, ApiError> {
        let denied = || api::err(403, "command_not_available", "허용되지 않은 요청입니다.");
        let document = core.svc.browser.document_generation();
        let url = url::Url::parse(caller).map_err(|_| denied())?;
        if !matches!(url.scheme(), "http" | "https") || crate::screens::is_app_url(caller) {
            return Err(denied());
        }
        let body: Value = serde_json::from_str(message).map_err(|_| denied())?;
        let command = body["cmd"].as_str().ok_or_else(denied)?;
        if !OVERLAY_COMMANDS.contains(&command) { return Err(denied()); }
        Ok(Self { caller: url.to_string(), document, command: command.into(), args: body["args"].clone() })
    }

    pub fn dispatch(self, core: &Core) -> ApiResult {
        let generation = self.args["account_generation"].as_u64();
        if self.document != core.svc.browser.document_generation() {
            return Err(api::err(403, "unknown_caller", "이 페이지가 바뀌었습니다."));
        }
        match self.command.as_str() {
            "player_report" => crate::companion::report(core, generation, Some(&self.caller), Some(self.document), &self.args["report"]),
            "create_job" | "get_job" | "get_subtitles" => api::library_request(core, generation, &self.command, &self.args),
            _ => Err(api::err(403, "command_not_available", "허용되지 않은 요청입니다.")),
        }
    }
}

async fn blocking(f: impl FnOnce() -> ApiResult + Send + 'static) -> ApiResult {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| ApiError::from(e.to_string()))?
}

type Shared<'a> = State<'a, Arc<Core>>;

fn account_error(error: crate::google_auth::AuthError) -> ApiError {
    use crate::google_auth::AuthError;
    let (status, code, message) = match error {
        AuthError::Expired => (401, "auth_expired", "Google 로그인이 만료됐습니다. 다시 로그인해 주세요."),
        AuthError::Unavailable => (503, "auth_unavailable", "Google 로그인을 확인하지 못했습니다. 앱과 네트워크를 확인한 뒤 다시 시도해 주세요."),
        AuthError::AccountMismatch => (403, "account_mismatch", "같은 Google 계정으로 로그인한 기기끼리만 연결할 수 있습니다."),
        AuthError::Registration => (503, "auth_registration", "앱의 Google 로그인 등록 정보를 확인하지 못했습니다. 앱 제공자에게 문의해 주세요."),
        AuthError::Cancelled => (409, "auth_cancelled", "로그인이 취소됐거나 계정 상태가 바뀌었습니다."),
        AuthError::Denied => (403, "auth_denied", "Google 로그인에 동의하지 않았습니다."),
        AuthError::TimedOut => (408, "auth_timeout", "Google 로그인 시간이 지났습니다. 다시 시도해 주세요."),
        _ => (401, "auth_invalid", "Google 로그인을 완료하지 못했습니다. 다시 시도해 주세요."),
    };
    api::err(status, code, message)
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn get_google_account(core: Shared<'_>) -> ApiResult {
    api::get_google_account(&core)
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn google_sign_in(core: Shared<'_>, generation: u64) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || {
        let attempt = core.account.begin_sign_in(generation).map_err(account_error)?;
        let pending = core.account.pending_status(&attempt).map_err(account_error)?;
        if let Err(e) = core.svc.browser.invalidate_account(pending.generation) { crate::log(format!("account view invalidation: {e}")); }
        let worker = core.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let generation = attempt.generation;
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| worker.account.finish_sign_in(attempt))).is_err() {
                worker.account.fail_attempt(generation);
            }
            if let Ok(status) = worker.account.status() {
                if status.generation == generation {
                    let _ = worker.svc.browser.invalidate_account(generation);
                    worker.wake_worker();
                }
            }
        });
        serde_json::to_value(pending).map_err(|_| api::err(500, "internal", "계정 상태를 불러오지 못했습니다."))
    }).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn google_sign_out(core: Shared<'_>, generation: u64) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || {
        let status = core.account.sign_out(generation).map_err(account_error)?;
        if let Err(e) = core.svc.browser.invalidate_account(status.generation) { crate::log(format!("account view invalidation: {e}")); }
        serde_json::to_value(status).map_err(|_| api::err(500, "internal", "계정 상태를 불러오지 못했습니다."))
    }).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn check_updates(core: Shared<'_>, manual: Option<bool>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || core.updates.check(&core.cfg.data_dir, manual.unwrap_or(false))).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn dismiss_update(core: Shared<'_>, version: String) -> ApiResult {
    core.updates.dismiss(&core.cfg.data_dir, &version)
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn open_update(core: Shared<'_>, version: String) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || crate::updates::open(&core, &version)).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn browser_open(core: Shared<'_>, url: String, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "browser_open", &json!({"url":url}))).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn get_browser(core: Shared<'_>, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "get_browser", &json!({}))).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn clear_site_data(core: Shared<'_>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::clear_site_data(&core)).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn get_settings(core: Shared<'_>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::get_settings(&core)).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn put_api_key(core: Shared<'_>, api_key: String) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::put_api_key(&core, &api_key)).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn delete_api_key(core: Shared<'_>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::delete_api_key(&core)).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn create_job<R: Runtime>(core: Shared<'_>, webview: tauri::Webview<R>, page_url: String, media_url: Option<String>, title: Option<String>, duration_ms: Option<i64>, retranslate: Option<bool>, deletion_token: Option<String>, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    // The invoking webview's own address, never a page-supplied one. The
    // document that invoked the command is read here, before the backend work
    // can wait: a reload during the job lookup or the dialog must not receive
    // the answer. The generation travels with the command.
    let caller = webview.url().ok().map(|u| u.to_string());
    let document = caller.as_ref().map(|_| core.svc.browser.document_generation());
    blocking(move || {
        let result = api::library_request(&core, account_generation, "create_job", &json!({"page_url":&page_url,"media_url":media_url,"title":title,"duration_ms":duration_ms,"retranslate":retranslate,"deletion_token":deletion_token}));
        if let (Ok(reply), Some(caller), Some(document)) = (&result, caller, document) {
            if let Some(key) = reply["video_key"].as_str() {
                // A YouTube player inside another page is the one cross-page
                // pair the companion can show, and asking for its job proves
                // nothing: any page can ask the app for any video. The person
                // answers in app-owned UI the page cannot forge, and only then
                // is the pair recorded. Other hosts have no one to ask.
                if crate::companion::embedded_pair(&caller, &page_url) && !core.svc.browser.video_granted(&caller, key) {
                    // The stored title, not the page's label, names the video.
                    let video_title = api::library_request(&core, account_generation, "get_job", &json!({"page_url": &page_url}))
                        .ok()
                        .and_then(|job| job["title"].as_str().map(str::to_string))
                        .unwrap_or_default();
                    crate::log(format!("embedded confirmation asked by create_job for {page_url}"));
                    if core.svc.browser.confirm_embedded(&caller, &page_url, &video_title) {
                        core.svc.browser.grant_video_if_current(&caller, key, document);
                    }
                }
            }
        }
        result
    }).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn get_library(core: Shared<'_>, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "get_library", &json!({}))).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn library_action(core: Shared<'_>, action: Value, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "library_action", &json!({"action":action}))).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn get_job(core: Shared<'_>, page_url: String, account_generation: Option<u64>, playback_action: Option<api::PlaybackAction>, position_ms: Option<i64>, duration_ms: Option<i64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "get_job", &json!({"page_url":page_url,"playback_action":playback_action,"position_ms":position_ms,"duration_ms":duration_ms}))).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn get_subtitles(core: Shared<'_>, video_key: String, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "get_subtitles", &json!({"video_key":video_key}))).await
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn playlist_recommendation(
    core: Shared<'_>, account_generation: Option<u64>, playlist_id: String, recommendation_action: String, video_id: Option<String>,
) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "playlist_recommendation", &json!({
        "playlist_id":playlist_id,"recommendation_action":recommendation_action,"video_id":video_id,
    }))).await
}

/// P19: a ready video's summary (`summary_action`: `get`, `make` or `again`). Local screens only: it spends the key.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn video_summary(core: Shared<'_>, video_key: String, summary_action: String, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "video_summary", &json!({"video_key":video_key,"summary_action":summary_action}))).await
}

/// Local word buttons only. P23 independently resolves the saved cue.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn tokenize_subtitle(core: Shared<'_>, text: String, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "tokenize_subtitle", &json!({"text":text}))).await
}

/// P23: a video's explanation conversations (`get`), or a new explanation of a
/// selected Korean range (`create`). Local screens only: it spends the key on create.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn video_explanations<R: Runtime>(
    core: Shared<'_>, webview: tauri::Webview<R>, video_key: String, explanation_action: String, account_generation: Option<u64>,
    subtitle_version_digest: Option<String>, cue_seq: Option<i64>, start_utf16: Option<i64>, end_utf16: Option<i64>, submission_id: Option<String>,
    stream_channel: Option<String>,
) -> ApiResult {
    let core = core.inner().clone();
    let sink = stream_sink(&webview, stream_channel.as_deref());
    blocking(move || api::library_request_stream(&core, account_generation, "video_explanations", &json!({
        "video_key": video_key, "explanation_action": explanation_action, "subtitle_version_digest": subtitle_version_digest,
        "cue_seq": cue_seq, "start_utf16": start_utf16, "end_utf16": end_utf16, "submission_id": submission_id,
    }), sink.as_deref())).await
}

/// P24: a stored explanation conversation, with no model call. Local screens only.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn get_explanation(core: Shared<'_>, conversation_id: String, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "get_explanation", &json!({"conversation_id":conversation_id}))).await
}

/// P29: delete one explanation conversation with its turns, artifacts and visual
/// state; its paid attempts remain as minimal billing rows. Local screens only:
/// the overlay and the companion have no permission.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn delete_explanation(core: Shared<'_>, conversation_id: String, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "delete_explanation", &json!({"conversation_id":conversation_id}))).await
}

/// P25: one contextual follow-up (`message`, `submission_id`). Local screens only: it spends the key.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn create_explanation_turn<R: Runtime>(
    core: Shared<'_>, webview: tauri::Webview<R>, conversation_id: String, message: String, submission_id: String,
    account_generation: Option<u64>, stream_channel: Option<String>,
) -> ApiResult {
    let core = core.inner().clone();
    let sink = stream_sink(&webview, stream_channel.as_deref());
    blocking(move || api::library_request_stream(&core, account_generation, "create_explanation_turn", &json!({
        "conversation_id": conversation_id, "message": message, "submission_id": submission_id,
    }), sink.as_deref())).await
}

/// A reader's stream channel on the invoking webview. Messages are JSON event
/// objects; a large payload is split into small chunks so the channel stays on
/// its direct delivery path and the reader reassembles the original event.
fn stream_sink<R: Runtime>(webview: &tauri::Webview<R>, raw: Option<&str>) -> Option<Box<dyn Fn(Value) + Send + Sync>> {
    use std::str::FromStr;
    let id = tauri::ipc::JavaScriptChannelId::from_str(raw?).ok()?;
    let channel: tauri::ipc::Channel<Value> = id.channel_on(webview.clone());
    Some(Box::new(move |event: Value| {
        let text = event.to_string();
        if text.len() < 6_000 {
            if let Ok(value) = serde_json::from_str::<Value>(&text) {
                let _ = channel.send(value);
            }
            return;
        }
        let chars: Vec<char> = text.chars().collect();
        let total = chars.len().div_ceil(2_000);
        for (i, part) in chars.chunks(2_000).enumerate() {
            let data: String = part.iter().collect();
            let _ = channel.send(json!({"$chunk": true, "i": i, "of": total, "data": data}));
        }
    }))
}

/// P26: the reader's bounded interaction state for a conversation. Local screens only; no model call.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn save_explanation_visual_state(core: Shared<'_>, conversation_id: String, state: Value, account_generation: Option<u64>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::library_request(&core, account_generation, "save_explanation_visual_state", &json!({"conversation_id":conversation_id,"state":state}))).await
}

/// P27: a video page reports its player's geometry, cue identity and playback
/// state. The active video and its text are resolved here; the page never sends
/// either. Available to site pages, and unable to spend or read a conversation.
#[tauri::command(async, rename_all = "snake_case")]
pub async fn player_report<R: Runtime>(core: Shared<'_>, webview: tauri::Webview<R>, report: Value, account_generation: Option<u64>) -> ApiResult {
    // The invoking page is the only page its report can be about. A page whose
    // address cannot be read is refused, never trusted.
    let caller = webview.url().map_err(|_| api::err(403, "unknown_caller", "이 창의 주소를 확인하지 못했습니다."))?.to_string();
    // The document that sent the report, read before the worker is dispatched:
    // the worker may wait behind validation and the library, and must not
    // adopt a document that replaced this one in the meantime.
    let document = core.svc.browser.document_generation();
    let core = core.inner().clone();
    blocking(move || crate::companion::report(&core, account_generation, Some(&caller), Some(document), &report)).await
}

/// P28 trusts the native label only. In particular, a site report cannot select a range.
fn study_role(label: &str, raw: &Value) -> bool {
    match (label, raw["action"].as_str().unwrap_or_default()) {
        ("companion", "ready" | "select") | ("main", "seek") => true,
        ("companion" | "main", "pause" | "play") => true,
        ("companion", "mode") => raw["panel"] == false,
        ("main", "mode") => raw["pressed"] == false && raw["panel"] == false,
        _ => false,
    }
}

#[tauri::command(async, rename_all = "snake_case")]
pub async fn companion_action<R: Runtime>(core: Shared<'_>, webview: tauri::Webview<R>, action: Value) -> ApiResult {
    if !study_role(webview.label(), &action) {
        return Err(api::err(403, "command_not_available", "이 창에서 쓸 수 없는 명령입니다."));
    }
    let main = webview.label() == "main";
    let account = core.account.status().ok().map(|status| status.generation);
    let document = if main { core.svc.browser.main_document() } else { core.svc.browser.companion_document() };
    let binding = core.svc.browser.companion_binding(action["player"].as_str().unwrap_or_default());
    let core = core.inner().clone();
    blocking(move || {
        if core.svc.browser.study_action(main, account, document, &binding, &action) {
            Ok(json!({"accepted": true}))
        } else {
            Err(api::err(409, "stale_player", "영상이 바뀌었습니다."))
        }
    }).await
}

/// A local app surface (the companion) asks for the settings screen. The
/// screens window opens it; the caller stays on its own document and never
/// reads settings or the key here.
#[tauri::command(async)]
pub async fn open_preferences<R: Runtime>(app: tauri::AppHandle<R>) -> ApiResult {
    crate::screens::open_settings(&app).map_err(|_| api::err(503, "settings_unavailable", "설정 화면을 열지 못했습니다."))?;
    Ok(json!({"opened": true}))
}

/// Registers the commands and their state on a builder.
pub fn register<R: Runtime>(builder: tauri::Builder<R>, core: Arc<Core>) -> tauri::Builder<R> {
    handlers(builder.manage(core))
}

#[tauri::command(async)]
pub async fn open_privacy_policy(core: Shared<'_>) -> ApiResult {
    let core = core.inner().clone();
    blocking(move || api::open_privacy_policy(&core)).await
}

/// Only the handlers; the app manages its `Arc<Core>` in `setup`, once its data folder is known.
pub fn handlers<R: Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder.invoke_handler(tauri::generate_handler![
        get_google_account,
        google_sign_in,
        google_sign_out,
        open_privacy_policy,
        stage_bounds,
        browser_open,
        clear_site_data,
        get_settings,
        put_api_key,
        delete_api_key,
        create_job,
        get_job,
        get_subtitles,
        get_browser,
        get_library,
        library_action,
        check_updates,
        dismiss_update,
        open_update,
        video_summary,
        playlist_recommendation,
        tokenize_subtitle,
        video_explanations,
        get_explanation,
        delete_explanation,
        create_explanation_turn,
        save_explanation_visual_state,
        player_report,
        companion_action,
        open_preferences
    ])
}

/// Maps the design's `METHOD /path` notation to a command and its arguments.
pub fn route(method: &str, path: &str, body: &Value) -> Option<(&'static str, Value)> {
    let mut args = if body.is_object() { body.clone() } else { json!({}) };
    let cmd = match (method, path) {
        ("GET", "/account") => "get_google_account",
        ("POST", "/account/sign-in") => "google_sign_in",
        ("POST", "/account/sign-out") => "google_sign_out",
        ("POST", "/privacy/open") => "open_privacy_policy",
        ("POST", "/updates/check") => "check_updates",
        ("POST", "/updates/dismiss") => "dismiss_update",
        ("POST", "/updates/open") => "open_update",
        ("POST", "/browser/open") => "browser_open",
        ("GET", "/browser") => "get_browser",
        ("POST", "/player/report") => "player_report",
        ("POST", "/companion/action") => "companion_action",
        ("POST", "/settings/open") => "open_preferences",
        ("GET", "/library/data") => "get_library",
        ("POST", "/library/data") => { args = json!({"action":args}); "library_action" },
        ("DELETE", "/browser/site-data") => "clear_site_data",
        ("GET", "/settings") => "get_settings",
        ("PUT", "/settings/api-key") => "put_api_key",
        ("DELETE", "/settings/api-key") => "delete_api_key",
        ("GET", "/library/recommendations") => {
            args["recommendation_action"] = json!("get");
            "playlist_recommendation"
        }
        ("POST", "/library/recommendations") => "playlist_recommendation",
        ("POST", "/subtitles/tokenize") => "tokenize_subtitle",
        ("POST", "/jobs") => "create_job",
        ("GET", "/jobs") => "get_job",
        ("GET", "/playback") => { args["playback_action"] = json!("get"); "get_job" },
        ("PUT", "/playback") => { args["playback_action"] = json!("set"); "get_job" },
        ("GET", p) if p.starts_with("/explanations/") => {
            let id = p.trim_start_matches("/explanations/");
            if id.is_empty() || id.contains('/') { return None; }
            args["conversation_id"] = json!(id);
            "get_explanation"
        }
        ("POST", p) if p.starts_with("/explanations/") && p.ends_with("/turns") => {
            let id = p.trim_start_matches("/explanations/").trim_end_matches("/turns");
            if id.is_empty() || id.contains('/') { return None; }
            args["conversation_id"] = json!(id);
            "create_explanation_turn"
        }
        ("DELETE", p) if p.starts_with("/explanations/") => {
            let id = p.trim_start_matches("/explanations/");
            if id.is_empty() || id.contains('/') { return None; }
            args["conversation_id"] = json!(id);
            "delete_explanation"
        }
        ("PUT", p) if p.starts_with("/explanations/") && p.ends_with("/visual-state") => {
            let id = p.trim_start_matches("/explanations/").trim_end_matches("/visual-state");
            if id.is_empty() || id.contains('/') { return None; }
            args["conversation_id"] = json!(id);
            "save_explanation_visual_state"
        }
        (m @ ("GET" | "POST"), p) => {
            let (key, tail) = p.strip_prefix("/videos/")?.split_once('/')?;
            if key.is_empty() {
                return None;
            }
            args["video_key"] = json!(key);
            match (m, tail) {
                ("GET", "subtitles") => "get_subtitles",
                ("GET", "summary") => { args["summary_action"] = json!("get"); "video_summary" }
                ("POST", "summary") => { args["summary_action"] = json!(if args["again"] == true { "again" } else { "make" }); "video_summary" }
                ("GET", "explanations") => { args["explanation_action"] = json!("get"); "video_explanations" }
                ("POST", "explanations") => { args["explanation_action"] = json!("create"); "video_explanations" }
                _ => return None,
            }
        }
        _ => return None,
    };
    Some((cmd, args))
}

#[cfg(test)]
#[path = "commands_android_tests.rs"]
mod android_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overlay_capability_grants_only_p6_to_p8_and_the_narrow_report() {
        let cap: Capability = serde_json::from_str(OVERLAY_CAPABILITY).unwrap();
        let mut granted: Vec<String> = cap.permissions.iter().map(|p| p.identifier().get().replace("allow-", "").replace('-', "_")).collect();
        granted.sort();
        let mut want: Vec<String> = OVERLAY_COMMANDS.iter().map(|s| s.to_string()).collect();
        want.sort();
        assert_eq!(granted, want);
        assert!(cap.windows.is_empty());
        assert_eq!(cap.webviews, ["site"]);
        let main: Capability = serde_json::from_str(MAIN_CAPABILITY).unwrap();
        assert!(main.windows.is_empty());
        assert_eq!(main.webviews, ["main"]);
        assert!(!cap.local, "the overlay capability must not apply to the app's own screen");
        // The one added report must stay unable to touch explanations or settings.
        for forbidden in ["tokenize_subtitle", "video_explanations", "get_explanation", "delete_explanation", "create_explanation_turn", "save_explanation_visual_state", "get_settings", "put_api_key"] {
            assert!(!granted.contains(&forbidden.to_string()), "site pages must not be granted {forbidden}");
        }
        // Deleting a conversation is the app's own screen only.
        let main_granted: Vec<String> = main.permissions.iter().map(|p| p.identifier().get().replace("allow-", "").replace('-', "_")).collect();
        assert!(main_granted.contains(&"delete_explanation".to_string()), "the main screen deletes conversations: {main_granted:?}");
        let _ = authority(); // every capability file resolves
    }

    /// The local band can only send validated actions to the host.
    #[test]
    fn the_band_can_only_use_p28() {
        let cap: Capability = serde_json::from_str(COMPANION_CAPABILITY).unwrap();
        assert!(cap.local, "the companion is bundled app content");
        let mut granted: Vec<String> = cap.permissions.iter().map(|p| p.identifier().get().replace("allow-", "").replace('-', "_")).collect();
        granted.sort();
        assert_eq!(granted, ["companion_action"]);
        let main: Capability = serde_json::from_str(MAIN_CAPABILITY).unwrap();
        assert!(main.permissions.iter().any(|p| p.identifier().get() == "allow-companion-action"));
        assert!(cap.windows.is_empty());
        assert_eq!(cap.webviews, vec!["companion".to_string()]);
    }

    #[test]
    fn study_actions_are_partitioned_by_native_caller() {
        for (action, band, main) in [("ready", true, false), ("select", true, false), ("seek", false, true),
            ("play", true, true), ("pause", true, true), ("mode", true, true), ("spend", false, false)] {
            let raw = json!({"action":action, "panel":false, "pressed":false});
            assert!(!study_role("site", &raw));
            assert_eq!(study_role("main", &raw), main);
            assert_eq!(study_role("companion", &raw), band);
        }
        assert!(!study_role("companion", &json!({"action":"mode","panel":true})));
        assert!(!study_role("main", &json!({"action":"mode","pressed":true,"panel":false})));
    }

    /// The property, over every operation of the design document: its
    /// operationId is unique, and every `{name}` in its path is a declared
    /// required path parameter.
    #[test]
    fn the_api_document_names_each_operation_once_and_declares_its_path_parameters() {
        let doc: serde_json::Value = serde_json::from_str(include_str!("../../docs/design/api.yaml")).unwrap();
        let mut ids = Vec::new();
        for (path, item) in doc["paths"].as_object().unwrap() {
            let template: Vec<&str> = path.split('{').skip(1).map(|s| s.split('}').next().unwrap()).collect();
            for (method, op) in item.as_object().unwrap().iter().filter(|(m, _)| *m != "parameters") {
                ids.push(op["operationId"].as_str().unwrap_or_else(|| panic!("{method} {path} has no operationId")).to_string());
                let declared: Vec<&str> = [&item["parameters"], &op["parameters"]].iter()
                    .flat_map(|p| p.as_array().into_iter().flatten())
                    .filter(|p| p["in"] == "path" && p["required"] == true)
                    .filter_map(|p| p["name"].as_str()).collect();
                for name in &template {
                    assert!(declared.contains(name), "{method} {path} does not declare its path parameter {name}");
                }
            }
        }
        let mut unique = ids.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), ids.len(), "repeated operationId in {ids:?}");
    }

    /// The production issuer, not a manual grant: the page asking for any
    /// stored video's job proves nothing, and create_job records a pair only
    /// from the person's answer in app-owned UI.
    #[test]
    fn create_job_asks_the_person_before_granting_a_foreign_youtube_video() {
        use std::sync::Mutex;
        use tauri::test::{mock_builder, mock_context, noop_assets};
        use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

        const PAGE: &str = "https://www.youtube.com/watch?v=kCc8FmEb1nY";
        const OTHER_VIDEO: &str = "https://www.youtube.com/watch?v=zzzzzzzzzzz";
        const KEY: &str = "kCc8FmEb1nY";
        const LECTURE: &str = "https://lectures.example.org/unrelated";

        #[derive(Default)]
        struct Person {
            allow: std::sync::Arc<Mutex<bool>>,
            prompts: std::sync::Arc<Mutex<Vec<(String, String, String)>>>,
            grant: std::sync::Arc<Mutex<Option<(String, String)>>>,
            reports: std::sync::Arc<Mutex<Vec<Value>>>,
            document: std::sync::Arc<Mutex<u64>>,
            /// Simulates the document being replaced while the dialog is open.
            replace_on_confirm: std::sync::Arc<Mutex<bool>>,
        }
        impl crate::Browser for Person {
            fn navigate(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn clear_site_data(&self) -> Result<(), String> { Ok(()) }
            fn confirm_embedded(&self, caller: &str, page: &str, title: &str) -> bool {
                self.prompts.lock().unwrap().push((caller.into(), page.into(), title.into()));
                if *self.replace_on_confirm.lock().unwrap() {
                    self.forget_video_grant();
                }
                *self.allow.lock().unwrap()
            }
            fn video_granted(&self, caller: &str, key: &str) -> bool {
                self.grant.lock().unwrap().as_ref().is_some_and(|(c, k)| c == caller && k == key)
            }
            fn document_generation(&self) -> u64 { *self.document.lock().unwrap() }
            fn grant_video_if_current(&self, caller: &str, key: &str, document: u64) -> bool {
                if self.document_generation() != document { return false; }
                *self.grant.lock().unwrap() = Some((caller.into(), key.into()));
                true
            }
            fn forget_video_grant(&self) {
                *self.document.lock().unwrap() += 1;
                *self.grant.lock().unwrap() = None;
            }
            fn companion_report(&self, _owner: crate::CompanionOwner<'_>, report: &Value) -> Result<bool, String> { self.reports.lock().unwrap().push(report.clone()); Ok(false) }
            fn companion_hide(&self, _owner: crate::CompanionOwner<'_>) -> bool { true }
        }

        // A stored ready YouTube job: the reuse path answers without a player
        // or media probe, so a page can ask for this key for free.
        let dir = std::env::temp_dir().join(format!("vto-issuer-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut core = crate::pipeline::worker_tests::idle_core(&dir, "");
        core.store.create_job("j", KEY, PAGE, "youtube", "Attention", 60_000, None, "gemini").unwrap();
        core.store.save_window("j", KEY, 0, &[crate::sentences::Cue { start_ms: 0, end_ms: 4_000, text: "Attention is all you need.".into() }], None, None).unwrap();
        core.store.set_translations("j", &[(0, "어텐션만 있으면 됩니다.".into())]).unwrap();
        core.store.finish("j").unwrap();
        let digest = crate::explanation::subtitle_version_digest(&core.store.cues(KEY).unwrap());
        let person = Person::default();
        let (allow, prompts, grant, reports, replace) = (person.allow.clone(), person.prompts.clone(), person.grant.clone(), person.reports.clone(), person.replace_on_confirm.clone());
        core.svc.browser = Box::new(person);
        let core = Arc::new(core);
        let app = mock_builder().manage(Arc::clone(&core)).build(mock_context(noop_assets())).unwrap();
        WebviewWindowBuilder::new(&app, "site", WebviewUrl::External(LECTURE.parse().unwrap())).build().unwrap();
        let webview = app.get_webview("site").unwrap();
        let caller = webview.url().expect("the mock webview's own address").to_string();
        assert_eq!(caller, LECTURE, "the command reads the webview's own address");
        let body = json!({
            "page_url": PAGE, "navigation": 3, "player": "player-1", "playing": true, "ad": false,
            "cue_seq": 0, "subtitle_version_digest": digest,
            "video_rect": {"left": 0, "top": 0, "width": 1600, "height": 900},
            "subtitle_rect": {"left": 400, "top": 760, "width": 800, "height": 64},
            "viewport": {"left": 0, "top": 0, "width": 1600, "height": 900},
            "dpr": 1.25, "font_px": 48,
        });
        let raw = json!({"cmd":"player_report","url":PAGE,"args":{"report":body}}).to_string();
        assert_eq!(SiteRequest::capture(&core, LECTURE, &raw).unwrap().dispatch(&core).unwrap_err().status, 403);
        assert_eq!(SiteRequest::capture(&core, PAGE, &raw).unwrap().dispatch(&core).unwrap()["active"], true);
        let ask = || tauri::async_runtime::block_on(create_job(app.state::<Arc<Core>>(), app.get_webview("site").unwrap(), PAGE.into(), None, None, Some(60_000), None, None, None)).unwrap();
        // A page report as P27 sends it: the document is read before dispatch.
        let report_now = |caller: &str, body: &Value| crate::companion::report(&core, None, Some(caller), Some(core.svc.browser.document_generation()), body);

        // Asking for the job is not the answer: declined, nothing is granted
        // and the report is refused as a foreign page's.
        let reply = ask();
        assert_eq!(reply["reused"], true);
        assert_eq!(prompts.lock().unwrap().len(), 1, "the person is asked about the pair");
        assert!(grant.lock().unwrap().is_none(), "a declined prompt granted the pair");
        let denied = report_now(&caller, &body).unwrap_err();
        assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"));

        // The person's answer is the grant: the same pair now reports and the
        // served cue resolves; the stored title named the video in the prompt.
        *allow.lock().unwrap() = true;
        let _ = ask();
        assert_eq!(*grant.lock().unwrap(), Some((caller.clone(), KEY.to_string())));
        assert_eq!(prompts.lock().unwrap()[1].2, "Attention");
        let ok = report_now(&caller, &body).unwrap();
        assert_eq!(ok["active"], true);
        let payload = reports.lock().unwrap().pop().unwrap();
        assert_eq!((payload["video_key"].as_str(), payload["cue_text"].as_str()), (Some(KEY), Some("어텐션만 있으면 됩니다.")));

        // The pair is one caller and one video: neither another lecture page
        // nor another YouTube video borrows it.
        for (other_caller, page) in [("https://lectures.example.org/another", PAGE), (LECTURE, OTHER_VIDEO)] {
            let borrowed = report_now(other_caller, &json!({ "page_url": page, "navigation": 3, "player": "player-1", "playing": true, "ad": false, "cue_seq": 0, "subtitle_version_digest": digest, "viewport": {"left": 0, "top": 0, "width": 1600, "height": 900} })).unwrap_err();
            assert_eq!(borrowed.status, 403, "{other_caller} borrowed the pair for {page}");
        }

        // An answer that arrives after the asking document was replaced grants
        // nothing: this path answers the same dialog Yes, but the document
        // generation moved while it was open, so create_job records no pair
        // and the replacement document's report stays refused.
        core.svc.browser.forget_video_grant();
        *replace.lock().unwrap() = true;
        let late = ask();
        assert_eq!(late["reused"], true);
        assert_eq!(prompts.lock().unwrap().len(), 3, "the person is asked for the new document");
        assert!(grant.lock().unwrap().is_none(), "a late answer recorded the pair");
        let denied = report_now(&caller, &body).unwrap_err();
        assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"), "a late answer granted the replacement document");
    }

    #[test]
    fn routes_cover_every_command() {
        let mut seen: Vec<&str> = [
            ("GET", "/account"),
            ("POST", "/account/sign-in"),
            ("POST", "/account/sign-out"),
            ("POST", "/privacy/open"),
            ("POST", "/updates/check"),
            ("POST", "/updates/dismiss"),
            ("POST", "/updates/open"),
            ("POST", "/browser/open"),
            ("DELETE", "/browser/site-data"),
            ("GET", "/settings"),
            ("PUT", "/settings/api-key"),
            ("DELETE", "/settings/api-key"),
            ("GET", "/library/recommendations"),
            ("POST", "/jobs"),
            ("GET", "/jobs"),
            ("GET", "/videos/yt-abc/subtitles"),
            ("POST", "/subtitles/tokenize"),
            ("GET", "/videos/yt-abc/summary"),
            ("GET", "/browser"),
            ("POST", "/player/report"),
            ("POST", "/companion/action"),
            ("POST", "/settings/open"),
            ("GET", "/library/data"),
            ("POST", "/library/data"),
            ("POST", "/videos/yt-abc/explanations"),
            ("GET", "/explanations/0123456789abcdef0123456789abcdef"),
            ("DELETE", "/explanations/0123456789abcdef0123456789abcdef"),
            ("POST", "/explanations/0123456789abcdef0123456789abcdef/turns"),
            ("PUT", "/explanations/0123456789abcdef0123456789abcdef/visual-state"),
        ]
        .iter()
        .map(|(m, p)| route(m, p, &Value::Null).unwrap().0)
        .collect();
        seen.sort();
        let mut all = COMMANDS.to_vec();
        all.retain(|name| *name != "stage_bounds"); // Native geometry has no HTTP route.
        all.sort();
        assert_eq!(seen, all);
        assert!(route("GET", "/videos/a/b/subtitles", &Value::Null).is_none());
        assert!(route("POST", "/videos/a/subtitles", &Value::Null).is_none());
        for (method, body, action) in [("GET", json!({}), "get"), ("POST", json!({}), "make"), ("POST", json!({"again":true}), "again")] {
            let (command, args) = route(method, "/videos/yt-abc/summary", &body).unwrap();
            assert_eq!((command, args["video_key"].as_str(), args["summary_action"].as_str()), ("video_summary", Some("yt-abc"), Some(action)));
        }
        for (method, action) in [("GET", "get"), ("POST", "create")] {
            let (command, args) = route(method, "/videos/yt-abc/explanations", &json!({"submission_id":"s1"})).unwrap();
            assert_eq!((command, args["video_key"].as_str(), args["explanation_action"].as_str(), args["submission_id"].as_str()), ("video_explanations", Some("yt-abc"), Some(action), Some("s1")));
        }
        let id = "0123456789abcdef0123456789abcdef";
        for (method, tail, command) in [
            ("GET", "", "get_explanation"),
            ("DELETE", "", "delete_explanation"),
            ("POST", "/turns", "create_explanation_turn"),
            ("PUT", "/visual-state", "save_explanation_visual_state"),
        ] {
            let (got, args) = route(method, &format!("/explanations/{id}{tail}"), &json!({"state":{"a":1}})).unwrap();
            assert_eq!((got, args["conversation_id"].as_str()), (command, Some(id)));
            if method == "PUT" { assert_eq!(args["state"], json!({"a":1})); }
        }
        assert!(route("GET", "/explanations/", &Value::Null).is_none());
        assert!(route("DELETE", "/explanations/", &Value::Null).is_none());
        assert!(route("POST", &format!("/explanations/{id}/turns"), &Value::Null).is_some());
        assert!(route("GET", &format!("/explanations/{id}/turns"), &Value::Null).is_none());
        assert!(route("DELETE", &format!("/explanations/{id}/turns"), &Value::Null).is_none());
        for (method, action) in [("GET", "get"), ("PUT", "set")] {
            let (command, args) = route(method, "/playback", &json!({"position_ms":123})).unwrap();
            assert_eq!(command, "get_job");
            assert_eq!(args["playback_action"], action);
            assert_eq!(args["position_ms"], 123);
        }
    }
}
