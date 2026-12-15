//! P27 `player_report`: the narrow report a video page may make about its own
//! player so the app-owned companion can follow it. It carries geometry, cue
//! identity and playback state, never subtitle text; this module resolves the
//! served text from the library, and the operation cannot spend, read a
//! conversation or reach the key.
//!
//! The companion itself (the app-owned child webview over the Windows site
//! window) is [`crate::Browser::companion_report`]; this module decides what is
//! true about the report before any window is touched.

use crate::api::{self, ApiResult};
use crate::{CompanionBinding, CompanionMode, CompanionOwner, CompanionPlayback, Core};
use serde_json::{json, Value};

/// A rectangle in the page's CSS pixels, relative to its viewport.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn read(value: &Value) -> Option<Self> {
        let n = |k: &str| value[k].as_f64().filter(|v| v.is_finite());
        let (left, top, width, height) = (n("left")?, n("top")?, n("width")?, n("height")?);
        (width > 0.0 && height > 0.0 && width <= 100_000.0 && height <= 100_000.0 && left.abs() <= 100_000.0 && top.abs() <= 100_000.0)
            .then_some(Self { left, top, width, height })
    }

    /// Kept inside a viewport: a part of a band beyond the shown page is not hit by the person.
    pub fn clamp(self, viewport: Rect) -> Self {
        let left = self.left.max(viewport.left);
        let top = self.top.max(viewport.top);
        let right = (self.left + self.width).min(viewport.left + viewport.width);
        let bottom = (self.top + self.height).min(viewport.top + viewport.height);
        Self { left, top, width: (right - left).max(0.0), height: (bottom - top).max(0.0) }
    }
}

/// One report from the page's overlay. Unknown keys are ignored; a value of the
/// wrong type is not a report this app uses.
#[derive(Clone, Debug, Default)]
pub struct PlayerReport {
    pub page_url: String,
    pub navigation: u64,
    pub player: String,
    pub playing: bool,
    pub position_ms: Option<u64>,
    pub duration_ms: Option<u64>,
    pub report_seq: Option<u64>,
    /// What the player was doing before the companion paused it: the page says
    /// so on the report its pause produces, and Return restores exactly that.
    /// It is the acknowledgement of one reading session's pause, so the
    /// playback message's reading number travels with it.
    pub was_playing: Option<bool>,
    /// The reading session whose pause the page acknowledged, echoed from the
    /// playback message; absent when the pause did not name one.
    pub reading: Option<u64>,
    /// The companion page instance whose pause the page acknowledged. Its
    /// reading counter restarts with the page, so the number alone cannot tell
    /// the current page's session from a departed page's report.
    pub page: Option<String>,
    pub ad: bool,
    pub cue_seq: Option<i64>,
    pub digest: Option<String>,
    pub video_rect: Option<Rect>,
    pub subtitle_rect: Option<Rect>,
    pub viewport: Option<Rect>,
    pub dpr: Option<f64>,
    pub font_px: Option<f64>,
    pub action: Option<String>,
}

impl PlayerReport {
    pub fn read(raw: &Value) -> Option<Self> {
        let page_url = raw["page_url"].as_str()?.to_string();
        let url = url::Url::parse(&page_url).ok()?;
        if !matches!(url.scheme(), "http" | "https") {
            return None;
        }
        let rect = |k: &str| raw.get(k).filter(|v| v.is_object()).and_then(Rect::read);
        // The page reports its viewport as a size, not a positioned rect.
        let viewport = raw.get("viewport").filter(|v| v.is_object()).and_then(|v| {
            let n = |k: &str| v.get(k).and_then(Value::as_f64).filter(|x| x.is_finite());
            let (width, height) = (n("width")?, n("height")?);
            (width > 0.0 && height > 0.0 && width <= 100_000.0 && height <= 100_000.0)
                .then_some(Rect { left: n("left").unwrap_or(0.0), top: n("top").unwrap_or(0.0), width, height })
        });
        let finite = |k: &str, low: f64, high: f64| raw[k].as_f64().filter(|v| v.is_finite() && *v >= low && *v <= high);
        let action = match raw["action"].as_str() {
            None | Some("") => None,
            Some(a @ ("open_select" | "open_history" | "retire")) => Some(a.to_string()),
            Some(_) => return None,
        };
        let cue_seq = match raw["cue_seq"].as_i64() {
            Some(seq) if seq >= 0 => Some(seq),
            Some(_) => return None,
            None => None,
        };
        // Every report names the player it is about: the companion's pause/play
        // is addressed to that token, so a report without one is not usable.
        let player = raw["player"].as_str().filter(|p| valid_player(p))?.to_string();
        Some(Self {
            page_url,
            navigation: raw["navigation"].as_u64().unwrap_or(0),
            player,
            playing: raw["playing"] == true,
            position_ms: raw["position_ms"].as_u64().filter(|v| *v <= 2_147_483_647),
            duration_ms: raw["duration_ms"].as_u64().filter(|v| *v <= 2_147_483_647),
            report_seq: raw["report_seq"].as_u64(),
            was_playing: raw["was_playing"].as_bool(),
            reading: raw["reading"].as_u64().filter(|reading| *reading > 0),
            page: raw["page"].as_str().filter(|page| valid_player(page)).map(str::to_string),
            ad: raw["ad"] == true,
            cue_seq,
            digest: raw["subtitle_version_digest"].as_str().filter(|d| d.len() == 64).map(str::to_string),
            video_rect: rect("video_rect"),
            subtitle_rect: rect("subtitle_rect"),
            viewport,
            dpr: finite("dpr", 0.5, 4.0),
            font_px: finite("font_px", 6.0, 240.0),
            action,
        })
    }
}

/// The short random token the page gives each mounted player. It is
/// interpolated into the page's script, so only these bytes are ever used.
pub(crate) fn valid_player(player: &str) -> bool {
    (1..=64).contains(&player.len()) && player.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// The state one companion shows: everything the page's report and the library
/// say. `cue` is the served cue the report names; without one (an ad, a pause
/// between cues, a replaced version) the companion is told the player's state
/// too, so it can invalidate a pending resume instead of holding a stale one.
pub fn payload(report: &PlayerReport, video_key: &str, digest: &str, cue_seq: Option<i64>, cue: Option<&Value>, title: &str) -> Value {
    json!({
        "active": true,
        "video_key": video_key,
        "title": title,
        "subtitle_version_digest": digest,
        "cue_seq": cue_seq,
        "cue_start_ms": cue.and_then(|c| c["start_ms"].as_i64()).unwrap_or(0),
        "cue_end_ms": cue.and_then(|c| c["end_ms"].as_i64()).unwrap_or(0),
        "cue_text": cue.and_then(|c| c["text_ko"].as_str()).unwrap_or_default(),
        "playing": report.playing,
        "position_ms": report.position_ms,
        "duration_ms": report.duration_ms,
        "report_seq": report.report_seq,
        "was_playing": report.was_playing,
        "reading": report.reading,
        "page": report.page,
        "ad": report.ad,
        "navigation": report.navigation,
        "player": report.player,
        "video_rect": report.video_rect.map(|r| json!({"left": r.left, "top": r.top, "width": r.width, "height": r.height})),
        "subtitle_rect": report.subtitle_rect.map(|r| json!({"left": r.left, "top": r.top, "width": r.width, "height": r.height})),
        "viewport": report.viewport.map(|r| json!({"left": r.left, "top": r.top, "width": r.width, "height": r.height})),
        "dpr": report.dpr,
        "font_px": report.font_px,
        "action": report.action,
    })
}

/// The viewport the companion receives, origin included. An embedded player
/// reports in its frame's coordinates and the top page shifted them into the
/// window's; placement must clamp against that shifted viewport, not (0, 0).
pub fn viewport_of(report: &Value) -> Option<Rect> {
    let v = report.get("viewport")?.as_object()?;
    let n = |k: &str| v.get(k).and_then(Value::as_f64).filter(|x| x.is_finite());
    let (width, height) = (n("width")?, n("height")?);
    (width > 0.0 && height > 0.0 && width <= 100_000.0 && height <= 100_000.0)
        .then_some(Rect { left: n("left").unwrap_or(0.0), top: n("top").unwrap_or(0.0), width, height })
}

/// The only cross-key pair the companion handles: a YouTube player inside a
/// non-YouTube page. Whether the page may show it is the grant's question; the
/// pair itself is what the app can name without trusting the page.
pub(crate) fn embedded_pair(caller: &str, page: &str) -> bool {
    let (Ok(caller_url), Ok(page_url)) = (url::Url::parse(caller), url::Url::parse(page)) else {
        return false;
    };
    crate::youtube::is_youtube(&page_url)
        && !crate::youtube::is_youtube(&caller_url)
        && api::video_key(&caller_url) != api::video_key(&page_url)
}

/// Whether the invoking page may report this video. A page reports its own
/// video. A YouTube player in another page needs the person's confirmation:
/// the app asks in its own window whether this page may show this video's
/// companion, and only that answer records the grant. A page asking the app to
/// make or reuse a job is not the answer, and a YouTube page may not report a
/// different YouTube video.
fn may_report(browser: &dyn crate::Browser, caller: &str, page: &str) -> bool {
    let (Ok(caller_url), Ok(page_url)) = (url::Url::parse(caller), url::Url::parse(page)) else {
        return false;
    };
    if api::video_key(&caller_url) == api::video_key(&page_url) {
        return true;
    }
    embedded_pair(caller, page) && browser.video_granted(caller, &api::video_key(&page_url))
}

/// Asks the person whether the page at `caller` may show the stored video that
/// `page` names, and records the grant on Yes. Only a video the library still
/// holds can be confirmed: its stored title names it in the dialog, never the
/// page's label, and an absent video is refused without a question. The app's
/// own `confirm_embedded` refuses any caller that is not the site webview.
///
/// `document` is the generation the invoking report was accepted for, read at
/// its entry. It is not re-read after the lookup or the dialog: a document
/// replaced while either was running must not receive the answer.
fn confirm_stored_video(core: &Core, generation: Option<u64>, caller: &str, page: &str, document: u64) -> Result<bool, api::ApiError> {
    let job = match api::library_request(core, generation, "get_job", &json!({"page_url": page})) {
        Ok(job) => job,
        Err(e) if e.status == 404 || e.status == 410 => return Ok(false),
        Err(e) => return Err(e),
    };
    if !matches!(job["stage"].as_str(), Some("ready" | "failed")) {
        return Ok(false);
    }
    let title = job["title"].as_str().unwrap_or_default();
    crate::log(format!("embedded confirmation asked by a reader action for {page}"));
    if !core.svc.browser.confirm_embedded(caller, page, title) {
        return Ok(false);
    }
    let Ok(page_url) = url::Url::parse(page) else { return Ok(false) };
    Ok(core.svc.browser.grant_video_if_current(caller, &api::video_key(&page_url), document))
}

/// The refusal a page gets when its report does not belong to the site
/// webview's current document or video.
fn denied() -> api::ApiError {
    api::err(403, "wrong_page", "이 페이지의 영상에 대해서만 자막을 표시할 수 있습니다.")
}

/// The refusal a report gets when the library entry it resolved was deleted
/// while the report was being handled: its cue and opener belong to an entry
/// that is gone, and no state may be restored from it.
fn gone() -> api::ApiError {
    api::err(410, "video_deleted", "삭제된 영상의 자막은 표시하지 않습니다.")
}

/// Whether the site document that sent a report was replaced while the report
/// was being handled. Such a report may not act on the new document's
/// companion: its opener, retire or cue belongs to a document that is gone.
fn replaced(core: &Core, document: Option<u64>) -> bool {
    document.is_some_and(|document| core.svc.browser.document_generation() != document)
}

/// Whether the library entry a report resolved was deleted while the report
/// was being handled. The generation is read at the report's entry, before the
/// library lookups; deleting the entry advances it.
fn entry_is_gone(core: &Core, video: Option<(&str, u64)>) -> bool {
    video.is_some_and(|(key, generation)| core.svc.browser.video_generation(key) != generation)
}

/// P27. The answer says whether the page should keep drawing its own subtitle
/// (`overlay_subtitles`) and whether a companion is there at all.
///
/// `caller` is the address of the webview that invoked the command; a report is
/// only about the page that made it. `document` is the site-document generation
/// that address belonged to when the command was invoked, read before the
/// worker is dispatched. `None` is the browser host (`web.rs`), which has no
/// site page and no companion to steer. A reader or history action
/// from an unconfirmed embedded pair may ask the person first; no other form
/// does.
pub fn report(core: &Core, generation: Option<u64>, caller: Option<&str>, document: Option<u64>, raw: &Value) -> ApiResult {
    let Some(report) = PlayerReport::read(raw) else {
        return Err(api::err(400, "bad_report", "플레이어 상태를 확인하지 못했습니다."));
    };
    // The library entry this report is about and its deletion generation, read
    // at the command's entry: a deletion that completes while the report waits
    // for the library, the dialog or the companion makes the resolved text and
    // opener stale. The page never chooses the key; it is derived from the
    // page's own address exactly as the job's was.
    let page_key = url::Url::parse(&report.page_url).ok().map(|url| api::video_key(&url));
    let entry_generation = page_key.as_ref().map(|key| core.svc.browser.video_generation(key));
    // The account ticket is required before anything changes, retire included:
    // a page without the current account's ticket must not close its reader.
    api::require_ticket(core, generation)?;
    let _ = core.library(generation)?;
    // A report belongs to the document that sent it. The invoking command read
    // that document before dispatching the worker (`commands::player_report`),
    // so a report that waited behind validation, the library or a reload still
    // carries the document that asked, and the same generation travels to the
    // grant, the slot mutation and the delivered payload. A caller-bound report
    // without one cannot be proven current and is refused.
    if let Some(caller) = caller {
        let Some(document) = document else { return Err(denied()) };
        if !may_report(core.svc.browser.as_ref(), caller, &report.page_url) {
            // A reader or history control is the person's own action, so the app
            // may ask in its own window whether this page may show the stored
            // video — the same answer create_job asks for, and the only way a
            // saved embedded video reopens without a new translation. Lifecycle
            // reports and retire never ask; without the answer they stay refused.
            let opener = matches!(report.action.as_deref(), Some("open_select" | "open_history"));
            if !opener
                || !embedded_pair(caller, &report.page_url)
                || !confirm_stored_video(core, generation, caller, &report.page_url, document)?
            {
                return Err(denied());
            }
        }
    }
    // Every mutation carries the player session that sent the report: a page
    // can replace its player without a navigation, and the old player's
    // delayed retirement or hide is not the replacement reader's to close.
    let player = Some((report.player.as_str(), report.navigation));
    let video = page_key.as_deref().zip(entry_generation);
    // A retired page asks for the companion to go.
    if report.action.as_deref() == Some("retire") {
        if replaced(core, document) {
            return Err(denied());
        }
        retire(core, CompanionOwner { document, account: generation, player, video });
        // The mutation can wait for the companion slot: re-read the document
        // in case it was replaced during the wait.
        if replaced(core, document) {
            return Err(denied());
        }
        return Ok(json!({"companion": false, "overlay_subtitles": true}));
    }
    // The active video is resolved from the page the report names, exactly as P7
    // does; the page never chooses a video key or supplies subtitle text.
    let jobs = api::library_request(core, generation, "get_job", &json!({"page_url": report.page_url}));
    // 404: not made yet; 410: its library entry was deleted. Both are absence
    // and must hide the companion, never leave its last cue on screen.
    let job = match jobs {
        Ok(value) => Some(value),
        Err(e) if e.status == 404 || e.status == 410 => None,
        Err(e) => return Err(e),
    };
    let Some(job) = job.filter(|j| matches!(j["stage"].as_str(), Some("ready" | "failed"))) else {
        // No playable subtitle for this page: the companion shows nothing, and
        // the page's own overlay stays exactly as it was.
        if replaced(core, document) {
            return Err(denied());
        }
        let active = core.svc.browser.companion_hide(CompanionOwner { document, account: generation, player, video });
        if replaced(core, document) {
            return Err(denied());
        }
        return Ok(json!({"companion": active, "overlay_subtitles": true, "active": false}));
    };
    let video_key = job["video_key"].as_str().unwrap_or_default().to_string();
    // The job's key is derived from the page's address by the same function
    // that produced the report's, so the entry generation read at the report's
    // entry is this entry's; if the library ever resolved another key, its
    // generation is read here, adjacent to the lookup.
    let video = if page_key.as_deref() == Some(video_key.as_str()) {
        video
    } else {
        Some((video_key.as_str(), core.svc.browser.video_generation(&video_key)))
    };
    let title = job["title"].as_str().unwrap_or_default();
    let subtitles = api::library_request(core, generation, "get_subtitles", &json!({"video_key": &video_key}))?;
    let served_digest = subtitles["subtitle_version_digest"].as_str().map(str::to_string);
    // The text is only shown for the version the page is actually playing; an ad
    // or a gap between cues still reports the player's lifecycle below.
    let cue = match (report.cue_seq, report.digest.as_deref()) {
        (Some(seq), Some(digest)) if Some(digest) == served_digest.as_deref() => subtitles["cues"]
            .as_array()
            .and_then(|cues| cues.iter().find(|c| c["seq"].as_i64() == Some(seq)))
            .filter(|c| c["text_ko"].as_str().is_some_and(|t| !t.is_empty())),
        _ => None,
    };
    let digest = served_digest.unwrap_or_default();
    let mut body = payload(&report, &video_key, &digest, cue.and_then(|_| report.cue_seq), cue, title);
    // Watch may be showing an outer lecture URL with no job of its own.
    // Only forward the fields resolved here, never job data supplied by the site.
    body["job"] = json!({
        "video_key":video_key, "stage":job["stage"], "percent":job["percent"],
        "cost_krw":job["cost_krw"], "failure_reason":job["failure_reason"]
    });
    // The document may have been replaced while this report was resolved (or
    // while its confirmation was open): its cue or opener must not land on the
    // new document's companion. The entry it resolved may also have been
    // deleted in the meantime: its text and opener belong to an entry that is
    // gone and must not be restored.
    if replaced(core, document) {
        return Err(denied());
    }
    if entry_is_gone(core, video) {
        return Err(gone());
    }
    let overlay_subtitles = core.svc.browser.companion_report(CompanionOwner { document, account: generation, player, video }, &body).unwrap_or(true);
    // The companion mutation can wait for its slot: a replacement or deletion
    // during that wait discarded it, and the stale report gets the refusal.
    if replaced(core, document) {
        return Err(denied());
    }
    if entry_is_gone(core, video) {
        return Err(gone());
    }
    Ok(json!({"companion": !overlay_subtitles, "overlay_subtitles": overlay_subtitles, "active": true}))
}

/// The site page went away, or the app has nothing left to show over it.
/// `owner` is the invoking report's document, account, player session and
/// entry generation, so a retire that waited for the companion slot cannot
/// close the next document's, account's or player's reader.
pub fn retire(core: &Core, owner: CompanionOwner<'_>) {
    core.svc.browser.companion_retire(owner);
}

/// The message the site page's overlay hears when the companion pauses or
/// resumes the captured player. Every frame passes it on, so a nested player
/// hears it too; only the player with this id and navigation acts.
pub(crate) fn playback_script(action: &str, player: &str, navigation: u64, reading: u64, page: Option<&str>) -> String {
    playback_message(json!({"action":action,"player":player,"navigation":navigation,"reading":reading,"page":page}))
}

pub(crate) fn playback_message(body: Value) -> String {
    // The page echoes the page token back with its acknowledgement; only the
    // validated token bytes are ever interpolated.
    format!("(function(){{const m={{\"__vtoPlayback\":{body}}};const send=w=>{{try{{w.postMessage(m,'*')}}catch(e){{}}}};send(window);document.querySelectorAll('iframe').forEach(f=>f.contentWindow&&send(f.contentWindow));}})()")
}

/// P28: the companion's own report: it is loaded, its reader covers the video,
/// or it asks the page's player to pause/play. Local content only.
///
/// `account` and `document` are the account generation and companion page
/// document, and `binding` the player's advertisement-transition generation
/// and library entry, read together when the command was invoked, before its
/// worker was dispatched: the slot re-checks them when the worker runs, so a
/// command that waited through a sign-out, a companion reload, an
/// advertisement transition or the entry's deletion cannot change the
/// companion or start playback.
pub fn companion_action(core: &Core, account: Option<u64>, document: u64, binding: &CompanionBinding, raw: &Value) -> ApiResult {
    match raw["action"].as_str().unwrap_or_default() {
        "ready" => {
            core.svc.browser.companion_ready();
            Ok(json!({"ready": true}))
        }
        "mode" => {
            // A mode update names the companion page instance that sent it and
            // its sequence on that page: the app's P28 workers run independently,
            // so an older press, release or panel update must be recognised at
            // the slot instead of overwriting a newer one. Both are required and
            // use the token form P27 hands out.
            let Some(page) = raw["page"].as_str().filter(|p| valid_player(p)) else {
                return Err(api::err(400, "bad_companion_action", "지원하지 않는 동반 화면 요청입니다."));
            };
            let Some(seq) = raw["seq"].as_u64().filter(|seq| *seq > 0) else {
                return Err(api::err(400, "bad_companion_action", "지원하지 않는 동반 화면 요청입니다."));
            };
            let panel = raw["panel"] == true;
            let pressed = raw["pressed"] == true;
            // The companion also names the player its gesture or reader belongs
            // to, so the slot can refuse a delayed report of the player the page
            // replaced and restore the claimed player's own report.
            let player = raw["player"].as_str().filter(|p| valid_player(p));
            let navigation = raw["navigation"].as_u64().unwrap_or(0);
            core.svc.browser.companion_mode(CompanionMode {
                panel,
                pressed,
                player: player.map(|player| (player, navigation)),
                seq,
                page,
                document,
                reading: raw["reading"].as_u64().unwrap_or(0),
            });
            Ok(json!({"mode": if panel { "panel" } else { "band" }}))
        }
        action @ ("pause" | "play") => {
            // The id is interpolated into the page's script: accept only the
            // token P27 hands out, never arbitrary text.
            let player = raw["player"].as_str().unwrap_or_default();
            if !valid_player(player) {
                return Err(api::err(400, "bad_companion_action", "지원하지 않는 동반 화면 요청입니다."));
            }
            let navigation = raw["navigation"].as_u64().unwrap_or(0);
            let video = binding.video.as_ref().map(|(key, generation)| (key.as_str(), *generation));
            core.svc.browser.companion_playback(CompanionPlayback {
                action,
                player,
                navigation,
                account,
                document,
                session: binding.session,
                reading: raw["reading"].as_u64().unwrap_or(0),
                // The page instance that issued the command; its acknowledgement
                // must name the same one, because reading numbers restart with
                // the page.
                page: raw["page"].as_str().filter(|page| valid_player(page)),
                video,
            });
            Ok(json!({"playback": action}))
        }
        _ => Err(api::err(400, "bad_companion_action", "지원하지 않는 동반 화면 요청입니다.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Browser;
    use std::collections::{HashMap, HashSet};
    use std::sync::{Arc, Mutex};
    use crate::pipeline::worker_tests::idle_core;

    const PAGE: &str = "https://www.youtube.com/watch?v=kCc8FmEb1nY";
    const KEY: &str = "kCc8FmEb1nY";

    fn temp_dir(name: &str) -> std::path::PathBuf {
        use std::sync::atomic::{AtomicU32, Ordering};
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("vto-p27-{name}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn seeded(name: &str) -> (crate::Core, String) {
        let core = idle_core(&temp_dir(name), "");
        core.store.create_job("j", KEY, PAGE, "youtube", "Attention", 60_000, None, "gemini").unwrap();
        core.store.save_window("j", KEY, 0, &[crate::sentences::Cue { start_ms: 0, end_ms: 4_000, text: "Attention is all you need.".into() }], None, None).unwrap();
        core.store.set_translations("j", &[(0, "어텐션만 있으면 됩니다.".into())]).unwrap();
        core.store.finish("j").unwrap();
        let digest = crate::explanation::subtitle_version_digest(&core.store.cues(KEY).unwrap());
        (core, digest)
    }

    /// A report as the page sends it: the document is read before the report
    /// is dispatched, exactly as `commands::player_report` does.
    fn sent(core: &crate::Core, generation: Option<u64>, caller: Option<&str>, raw: &Value) -> ApiResult {
        let document = caller.map(|_| core.svc.browser.document_generation());
        report(core, generation, caller, document, raw)
    }

    /// A companion action with the account, document and player binding
    /// `commands::companion_action` reads at its entry.
    fn act(core: &crate::Core, account: Option<u64>, document: u64, action: &Value) -> ApiResult {
        let binding = core.svc.browser.companion_binding(action["player"].as_str().unwrap_or_default());
        companion_action(core, account, document, &binding, action)
    }

    fn raw(digest: &str, overrides: Value) -> Value {
        let mut report = json!({
            "page_url": PAGE, "navigation": 3, "player": "player-1", "playing": true, "ad": false,
            "cue_seq": 0, "subtitle_version_digest": digest,
            "video_rect": {"left": 0, "top": 0, "width": 1600, "height": 900},
            "subtitle_rect": {"left": 400, "top": 760, "width": 800, "height": 64},
            "viewport": {"width": 1600, "height": 900},
            "dpr": 1.25, "font_px": 48,
        });
        if let (Some(base), Some(extra)) = (report.as_object_mut(), overrides.as_object()) {
            for (k, v) in extra {
                base.insert(k.clone(), v.clone());
            }
        }
        report
    }

    #[derive(Default)]
    struct Capture {
        reports: Arc<Mutex<Vec<Value>>>,
        calls: Arc<Mutex<Vec<String>>>,
        subtitle: Arc<Mutex<bool>>,
        hides: Arc<Mutex<u32>>,
        grant: Arc<Mutex<Option<(String, String)>>>,
        document: Arc<Mutex<u64>>,
        allow: Arc<Mutex<bool>>,
        prompts: Arc<Mutex<Vec<(String, String, String)>>>,
        /// Simulates the document being replaced while the dialog is open: the
        /// confirmer invalidates it, then still answers Yes.
        replace_on_confirm: Arc<Mutex<bool>>,
        /// Simulates the document being replaced while the lookup before the
        /// dialog runs: the second generation read sees the replacement.
        replace_on_second_read: Arc<Mutex<bool>>,
        reads: Arc<Mutex<u32>>,
        /// Simulates the document being replaced while the companion slot
        /// mutation waits: the mutation is entered, then the document moves.
        replace_on_mutation: Arc<Mutex<bool>>,
        /// The account the fake companion serves, and the sign-out that lands
        /// while a mutation waits for the slot.
        account: Arc<Mutex<Option<u64>>>,
        retire_account_on_mutation: Arc<Mutex<bool>>,
        /// The deletion generation of each library entry the fake companion
        /// knows, and the two orderings of a deletion against a report: after
        /// its text was resolved but before delivery, and while the mutation
        /// waits for the slot.
        videos: Arc<Mutex<HashMap<String, u64>>>,
        video_reads: Arc<Mutex<u32>>,
        delete_on_second_read: Arc<Mutex<bool>>,
        delete_video_on_mutation: Arc<Mutex<bool>>,
        /// The player the fake companion last saw, the player sessions the page
        /// has left behind, and whether its reader covers the video: a mutation
        /// from another or a superseded player is discarded, and another
        /// player's ordinary report may not take an open reader, as on the
        /// Windows slot.
        player: Arc<Mutex<Option<(String, u64)>>>,
        closed: Arc<Mutex<HashSet<String>>>,
        panel: Arc<Mutex<bool>>,
        /// The player the companion's press or open reader claims, delivered on
        /// its own P28 channel. Another player's ordinary report may not take
        /// the claimed slot, and a claim that arrives after a delayed report
        /// restores the slot's owner and the claimed player's own payload.
        interaction: Arc<Mutex<Option<(String, u64)>>>,
        /// The last accepted payload of each player, for the claim restore, and
        /// the mode ordering: only a newer update from the current companion
        /// document and page may change the fake slot.
        saved: Arc<Mutex<HashMap<String, Value>>>,
        last: Arc<Mutex<Option<Value>>>,
        mode_document: Arc<Mutex<u64>>,
        mode_page: Arc<Mutex<Option<String>>>,
        mode_seq: Arc<Mutex<u64>>,
        /// The reading-session generation of each player: it advances when an
        /// accepted report shows an advertisement starting or ending, as the
        /// Windows slot does, so a pause/play captured before the transition is
        /// stale even after the advertisement ends.
        sessions: Arc<Mutex<HashMap<String, u64>>>,
        /// The reading session each player's newest press or claim started, as
        /// the companion page counts them for that player, and the library
        /// entry its saved report belonged to. A pause may start its session
        /// before its claim arrives; a play only continues the current one;
        /// a command captured from a deleted entry cannot act on a re-created
        /// one.
        readings: Arc<Mutex<HashMap<String, u64>>>,
        /// The reading session each player's last accepted Return closed: a
        /// pause held behind its Return may not stop that playback.
        returned: Arc<Mutex<HashMap<String, u64>>>,
        saved_video: Arc<Mutex<HashMap<String, Option<(String, u64)>>>>,
        /// Simulates the account retiring while a queued pause/play waits: the
        /// playback is then checked against the new account.
        retire_account_on_playback: Arc<Mutex<bool>>,
    }

    impl Capture {
        fn mutate(&self, owner: CompanionOwner<'_>) -> bool {
            if *self.replace_on_mutation.lock().unwrap() && owner.document.is_some() {
                self.forget_video_grant();
            }
            if *self.retire_account_on_mutation.lock().unwrap() && owner.account.is_some() {
                let mut current = self.account.lock().unwrap();
                *current = current.and_then(|generation| generation.checked_add(1)).or(Some(1));
            }
            if *self.delete_video_on_mutation.lock().unwrap() {
                if let Some((key, _)) = owner.video {
                    self.delete(key);
                }
            }
            owner.document.is_none_or(|document| self.document_generation() == document)
                && owner.account.is_none_or(|account| *self.account.lock().unwrap() == Some(account))
                && owner.video.is_none_or(|(key, generation)| self.generation(key) == generation)
                && owner.player.is_none_or(|(player, _)| !self.closed.lock().unwrap().contains(player))
        }

        /// Records the player the accepted report belongs to. Another reporter
        /// taking the slot does not close the previous one: only a retirement
        /// does.
        fn set_player(&self, player: Option<(&str, u64)>) {
            *self.player.lock().unwrap() = player.map(|(player, navigation)| (player.to_string(), navigation));
        }

        /// Whether an ordinary report may take the fake slot: while the
        /// companion claims a player with its press or open reader, only that
        /// player may report; otherwise another player may take over only
        /// while its reader is closed.
        fn may_take_slot(&self, player: Option<(&str, u64)>) -> bool {
            if let Some((interaction, _)) = self.interaction.lock().unwrap().clone() {
                return player.is_some_and(|(player, _)| player == interaction);
            }
            let saved = self.player.lock().unwrap().clone();
            match (saved, player) {
                (Some((saved, _)), Some((player, _))) => saved == player || !*self.panel.lock().unwrap(),
                _ => true,
            }
        }

        fn delete(&self, key: &str) {
            let mut videos = self.videos.lock().unwrap();
            let next = videos.get(key).copied().unwrap_or(0).wrapping_add(1);
            videos.insert(key.to_string(), next);
        }

        fn generation(&self, key: &str) -> u64 {
            self.videos.lock().unwrap().get(key).copied().unwrap_or(0)
        }

        /// A destructive mutation acts only on the player the fake last saw.
        fn session_matches(&self, player: Option<(&str, u64)>) -> bool {
            match (self.player.lock().unwrap().clone(), player) {
                (Some((slot, _)), Some((player, _))) => slot == player,
                _ => true,
            }
        }
    }

    impl crate::Browser for Capture {
        fn navigate(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
        fn clear_site_data(&self) -> Result<(), String> { Ok(()) }
        fn video_granted(&self, caller: &str, video_key: &str) -> bool {
            self.grant.lock().unwrap().as_ref().is_some_and(|(page, key)| page == caller && key == video_key)
        }
        fn document_generation(&self) -> u64 {
            let mut reads = self.reads.lock().unwrap();
            *reads += 1;
            if *reads == 2 && *self.replace_on_second_read.lock().unwrap() {
                *self.document.lock().unwrap() += 1;
            }
            *self.document.lock().unwrap()
        }
        fn grant_video_if_current(&self, caller: &str, video_key: &str, document: u64) -> bool {
            if self.document_generation() != document {
                return false;
            }
            *self.grant.lock().unwrap() = Some((caller.into(), video_key.into()));
            true
        }
        fn forget_video_grant(&self) {
            *self.document.lock().unwrap() += 1;
            *self.grant.lock().unwrap() = None;
        }
        fn confirm_embedded(&self, caller: &str, page: &str, title: &str) -> bool {
            self.prompts.lock().unwrap().push((caller.into(), page.into(), title.into()));
            if *self.replace_on_confirm.lock().unwrap() {
                self.forget_video_grant();
            }
            *self.allow.lock().unwrap()
        }
        fn video_generation(&self, key: &str) -> u64 {
            let mut reads = self.video_reads.lock().unwrap();
            *reads += 1;
            let second = *reads == 2;
            drop(reads);
            if second && *self.delete_on_second_read.lock().unwrap() {
                self.delete(key);
            }
            self.generation(key)
        }
        fn companion_report(&self, owner: CompanionOwner<'_>, report: &Value) -> Result<bool, String> {
            if !self.mutate(owner) || !self.may_take_slot(owner.player) {
                return Ok(true);
            }
            self.set_player(owner.player);
            if let Some((player, _)) = owner.player {
                let ad = report["ad"].as_bool().unwrap_or(false);
                let changed = self.saved.lock().unwrap().get(player).is_some_and(|before| before["ad"].as_bool().unwrap_or(false) != ad);
                if changed {
                    let mut sessions = self.sessions.lock().unwrap();
                    *sessions.entry(player.to_string()).or_default() += 1;
                }
                self.saved.lock().unwrap().insert(player.to_string(), report.clone());
                self.saved_video.lock().unwrap().insert(player.to_string(), owner.video.map(|(key, generation)| (key.to_string(), generation)));
            }
            *self.last.lock().unwrap() = Some(report.clone());
            let action = report["action"].as_str();
            let has_cue = report["cue_text"].as_str().is_some_and(|t| !t.is_empty());
            if action == Some("open_history") || (action == Some("open_select") && has_cue) {
                *self.panel.lock().unwrap() = true;
            }
            self.reports.lock().unwrap().push(report.clone());
            Ok(*self.subtitle.lock().unwrap())
        }
        fn companion_hide(&self, owner: CompanionOwner<'_>) -> bool {
            if !self.mutate(owner) || !self.session_matches(owner.player) {
                return false;
            }
            *self.hides.lock().unwrap() += 1;
            *self.player.lock().unwrap() = None;
            *self.panel.lock().unwrap() = false;
            *self.interaction.lock().unwrap() = None;
            *self.last.lock().unwrap() = None;
            true
        }
        fn companion_ready(&self) { self.calls.lock().unwrap().push("ready".into()); }
        fn companion_page_started(&self) {
            // A companion page reload: the next page's document and sequence
            // take over, and the departed page's claim and panel go with it.
            *self.mode_document.lock().unwrap() += 1;
            *self.mode_page.lock().unwrap() = None;
            *self.mode_seq.lock().unwrap() = 0;
            *self.interaction.lock().unwrap() = None;
            *self.panel.lock().unwrap() = false;
            // The new page counts its reading sessions from the start.
            self.readings.lock().unwrap().clear();
            self.returned.lock().unwrap().clear();
        }
        fn companion_document(&self) -> u64 {
            *self.mode_document.lock().unwrap()
        }
        fn companion_binding(&self, player: &str) -> CompanionBinding {
            CompanionBinding {
                session: self.sessions.lock().unwrap().get(player).copied().unwrap_or(0),
                video: self.saved_video.lock().unwrap().get(player).cloned().flatten(),
            }
        }
        fn companion_mode(&self, mode: CompanionMode<'_>) {
            if mode.document != *self.mode_document.lock().unwrap() {
                return;
            }
            {
                let mut page = self.mode_page.lock().unwrap();
                match page.as_deref() {
                    None => *page = Some(mode.page.to_string()),
                    Some(page) if page == mode.page => {}
                    Some(_) => return,
                }
            }
            {
                let mut seq = self.mode_seq.lock().unwrap();
                if mode.seq <= *seq {
                    return;
                }
                *seq = mode.seq;
            }
            if mode.panel || mode.pressed {
                let Some((player, _)) = mode.player else { return; };
                // A claim for a retired player or one whose report the fake
                // slot no longer holds changes nothing.
                if self.closed.lock().unwrap().contains(player) {
                    return;
                }
                let Some(payload) = self.saved.lock().unwrap().get(player).cloned() else { return; };
                // The claim restores that player's own report, not only its
                // token: a delayed report may have taken the slot's payload.
                *self.interaction.lock().unwrap() = Some((player.to_string(), 0));
                self.set_player(Some((player, 0)));
                *self.last.lock().unwrap() = Some(payload);
                // The claim starts (or repeats) the reading session it names.
                let mut readings = self.readings.lock().unwrap();
                let current = readings.get(player).copied().unwrap_or(0);
                if mode.reading > current {
                    readings.insert(player.to_string(), mode.reading);
                }
            } else {
                *self.interaction.lock().unwrap() = None;
            }
            *self.panel.lock().unwrap() = mode.panel;
            self.calls.lock().unwrap().push(if mode.panel { "panel" } else { "band" }.into());
        }
        fn companion_playback(&self, playback: CompanionPlayback<'_>) {
            // Model the sign-out that lands while the queued Return waits: the
            // captured account is then no longer the served one.
            if *self.retire_account_on_playback.lock().unwrap() && playback.account.is_some() {
                let mut current = self.account.lock().unwrap();
                *current = current.and_then(|generation| generation.checked_add(1)).or(Some(1));
            }
            let current_account = *self.account.lock().unwrap();
            let saved = self.saved.lock().unwrap().get(playback.player).cloned();
            let binding = self.companion_binding(playback.player);
            let closed = self.closed.lock().unwrap().contains(playback.player);
            let reading = self.readings.lock().unwrap().get(playback.player).copied().unwrap_or(0);
            let returned = self.returned.lock().unwrap().get(playback.player).copied().unwrap_or(0);
            // The player's own accepted report is the reading session; another
            // reporter taking the slot does not invalidate it, so the press
            // claim's pause is still delivered before the claim restores it.
            // A Return closes its session; a pause held behind it is stale.
            let allowed = playback.document == *self.mode_document.lock().unwrap()
                && playback.account.is_none_or(|account| current_account == Some(account))
                && saved.is_some_and(|report| {
                    report["navigation"].as_u64().unwrap_or(0) == playback.navigation && !report["ad"].as_bool().unwrap_or(false)
                })
                && !closed
                && playback.session == binding.session
                && playback.video == binding.video.as_ref().map(|(key, generation)| (key.as_str(), *generation))
                && playback.reading != 0
                && playback.reading >= reading
                && (if playback.action == "pause" { playback.reading > returned } else { playback.reading == reading });
            if allowed {
                if playback.action == "pause" {
                    self.readings.lock().unwrap().insert(playback.player.to_string(), playback.reading);
                } else {
                    self.returned.lock().unwrap().insert(playback.player.to_string(), playback.reading);
                }
                self.calls.lock().unwrap().push(format!("{}:{}:{}", playback.action, playback.player, playback.navigation));
            }
        }
        fn companion_retire(&self, owner: CompanionOwner<'_>) {
            if !self.mutate(owner) {
                return;
            }
            // The retirement is recorded even when another reporter owns the
            // slot: it may not clear that reader, but the player is still gone.
            if let Some((player, _)) = owner.player {
                self.closed.lock().unwrap().insert(player.to_string());
                let claimed = self.interaction.lock().unwrap().as_ref().is_some_and(|(interaction, _)| interaction == player);
                if claimed {
                    *self.interaction.lock().unwrap() = None;
                }
            }
            if !self.session_matches(owner.player) {
                return;
            }
            *self.player.lock().unwrap() = None;
            *self.panel.lock().unwrap() = false;
            *self.interaction.lock().unwrap() = None;
            *self.last.lock().unwrap() = None;
            self.calls.lock().unwrap().push("retire".into());
        }
    }

    #[test]
    fn the_report_resolves_the_served_text_and_never_creates_or_reads_a_conversation() {
        let (mut core, digest) = seeded("resolve");
        let reply = sent(&core, None, None, &raw(&digest, json!({}))).unwrap();
        // No companion on this platform: the page keeps its own ordinary subtitle.
        assert_eq!(reply, json!({"companion": false, "overlay_subtitles": true, "active": true}));

        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let reports = capture.reports.clone();
        core.svc.browser = Box::new(capture);
        let reply = sent(&core, None, None, &raw(&digest, json!({"was_playing": true, "reading": 3, "page": "page-a"}))).unwrap();
        assert_eq!(reply, json!({"companion": true, "overlay_subtitles": false, "active": true}));
        let payload = reports.lock().unwrap().pop().unwrap();
        // The page sent no text; the served Korean is resolved from the library.
        assert_eq!(payload["cue_text"], "어텐션만 있으면 됩니다.");
        assert_eq!(payload["subtitle_version_digest"], digest);
        assert_eq!(payload["video_key"], KEY);
        assert_eq!(payload["active"], true);
        // The player's state before the companion's pause travels with the
        // reading session and page that acknowledged it.
        assert_eq!(payload["was_playing"], true);
        assert_eq!((payload["reading"].as_u64(), payload["page"].as_str()), (Some(3), Some("page-a")));
        assert_eq!(payload["viewport"]["width"], 1600.0);
        // No explanation conversation, turn, attempt or charge came from a report.
        assert_eq!(core.store.explanation_cost(KEY).unwrap(), (0.0, 0, 0));
    }

    #[test]
    fn a_cue_gap_still_carries_the_player_lifecycle_to_the_companion() {
        let (mut core, digest) = seeded("gap");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let reports = capture.reports.clone();
        core.svc.browser = Box::new(capture);
        // An ad has no cue, but its transition must reach the reader so Return
        // cannot start the ad later.
        let reply = sent(&core, None, None, &raw(&digest, json!({"cue_seq": null, "ad": true}))).unwrap();
        assert_eq!(reply, json!({"companion": true, "overlay_subtitles": false, "active": true}));
        let payload = reports.lock().unwrap().pop().unwrap();
        assert_eq!(payload["active"], true);
        assert_eq!(payload["ad"], true);
        assert!(payload["cue_seq"].is_null());
        assert_eq!(payload["cue_text"], "");
        // Between cues: the lifecycle still reaches the companion, without a band.
        let reply = sent(&core, None, None, &raw(&digest, json!({"cue_seq": 7}))).unwrap();
        assert_eq!(reply["active"], true);
        assert!(reports.lock().unwrap().pop().unwrap()["cue_seq"].is_null());
        // A selection against a replaced version is no band either, but the
        // companion still hears about the player.
        let reply = sent(&core, None, None, &raw(&"a".repeat(64), json!({}))).unwrap();
        assert_eq!(reply["active"], true);
        assert!(reports.lock().unwrap().pop().unwrap()["cue_seq"].is_null());
        assert_eq!(core.store.explanation_cost(KEY).unwrap(), (0.0, 0, 0));
        // A page URL that is not a web page is refused before any library read.
        assert_eq!(sent(&core, None, None, &raw(&digest, json!({"page_url": "file:///C:/secret"}))).unwrap_err().status, 400);
    }

    #[test]
    fn a_retire_report_drops_the_companion_for_the_calling_account() {
        let (mut core, digest) = seeded("retire");
        let capture = Capture::default();
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        let reply = sent(&core, None, None, &raw(&digest, json!({"action": "retire"}))).unwrap();
        assert_eq!(reply, json!({"companion": false, "overlay_subtitles": true}));
        assert_eq!(*calls.lock().unwrap(), ["retire"]);
    }

    #[test]
    fn a_report_is_bound_to_the_calling_page_and_its_live_account() {
        let (mut core, digest) = seeded("caller");
        let capture = Capture::default();
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        let caller = "https://lectures.example.org/course/one";
        let borrowed = "https://lectures.example.org/course/two";
        // A page reporting another page's video, in any form, changes nothing.
        // (Another page's *YouTube* player is the embedded form, allowed below.)
        for raw in [raw(&digest, json!({"page_url": borrowed})), raw(&digest, json!({"page_url": borrowed, "action": "retire"}))] {
            assert_eq!(sent(&core, None, Some(caller), &raw).unwrap_err().status, 403);
        }
        assert!(calls.lock().unwrap().is_empty(), "a foreign report reached the companion");
        // The page that names itself is accepted.
        assert_eq!(sent(&core, None, Some(PAGE), &raw(&digest, json!({}))).unwrap()["active"], true);
        // A retired account cannot close the current account's companion.
        let stale = sent(&core, Some(u64::MAX), Some(PAGE), &raw(&digest, json!({"action": "retire"}))).unwrap_err();
        assert_eq!(stale.status, 409);
        assert!(!calls.lock().unwrap().iter().any(|c| c == "retire"));
    }

    #[test]
    fn the_companion_actions_are_its_lifecycle_only() {
        let (mut core, _digest) = seeded("actions");
        let capture = Capture::default();
        // A pause is delivered only for the player's own accepted session.
        *capture.player.lock().unwrap() = Some(("p".into(), 2));
        capture.saved.lock().unwrap().insert("p".into(), json!({"player": "p", "navigation": 2, "ad": false}));
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        assert_eq!(act(&core, None, 0, &json!({"action": "ready"})).unwrap(), json!({"ready": true}));
        assert_eq!(
            act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "panel": false})).unwrap(),
            json!({"mode": "band"})
        );
        assert_eq!(act(&core, None, 0, &json!({"action": "pause", "player": "p", "navigation": 2, "reading": 1})).unwrap(), json!({"playback": "pause"}));
        assert_eq!(*calls.lock().unwrap(), ["ready", "band", "pause:p:2"]);
        assert_eq!(act(&core, None, 0, &json!({"action": "spend"})).unwrap_err().status, 400);
        // A mode update without its page identity or sequence, or with a bad
        // one, is refused: it could not be ordered or told apart from an older
        // page's update. So is a player string that is not the token P27 hands out.
        for bad in [
            json!({"action": "mode", "panel": true}),
            json!({"action": "mode", "seq": 1, "panel": true}),
            json!({"action": "mode", "page": "page-a", "panel": true}),
            json!({"action": "mode", "page": "page-a", "seq": 0, "panel": true}),
            json!({"action": "mode", "page": "a\"b", "seq": 1, "panel": true}),
        ] {
            assert_eq!(act(&core, None, 0, &bad).unwrap_err().status, 400, "{bad}");
        }
        for bad in ["", "a\"b", "a;alert(1)", &"x".repeat(65)] {
            assert_eq!(act(&core, None, 0, &json!({"action": "play", "player": bad, "navigation": 0})).unwrap_err().status, 400);
        }
    }

    #[test]
    fn the_playback_script_is_valid_and_names_only_its_player() {
        let js = playback_script("play", "player-1", 4, 9, Some("page-a"));
        assert!(js.starts_with("(function(){"), "{js}");
        assert!(js.ends_with("})()"), "{js}");
        // An unbalanced brace is a script that never runs: the parser stops at the stray one.
        assert_eq!(js.matches('{').count(), js.matches('}').count(), "{js}");
        // The message names the reading session and the companion page that
        // issued it, so the page's acknowledgement can be bound to both; the
        // player token is still the only id acted on. A command without a page
        // acknowledges no identity.
        let body = |script: &str| serde_json::from_str::<Value>(script.split_once("const m=").unwrap().1.split_once(";const send").unwrap().0).unwrap();
        assert_eq!(body(&js)["__vtoPlayback"], json!({"action":"play","player":"player-1","navigation":4,"reading":9,"page":"page-a"}));
        assert_eq!(body(&playback_script("pause", "player-1", 4, 9, None))["__vtoPlayback"]["page"], Value::Null);
    }

    #[test]
    fn a_report_reads_only_its_own_fields_and_rejects_bad_shapes() {
        let base = json!({
            "page_url": "https://www.youtube.com/watch?v=kCc8FmEb1nY",
            "navigation": 3, "player": "player-1", "playing": true, "ad": false,
            "cue_seq": 2, "subtitle_version_digest": "a".repeat(64),
            "video_rect": {"left": 0, "top": 0, "width": 1600, "height": 900},
            "subtitle_rect": {"left": 100, "top": 700, "width": 800, "height": 60},
            "viewport": {"left": 0, "top": 0, "width": 1600, "height": 900},
            "dpr": 1.25, "font_px": 48,
        });
        let report = PlayerReport::read(&base).unwrap();
        assert_eq!((report.navigation, report.cue_seq, report.playing, report.ad), (3, Some(2), true, false));
        assert_eq!((report.was_playing, report.reading, report.page.as_deref()), (None, None, None));
        let mut with_prior = base.clone();
        with_prior["was_playing"] = json!(false);
        with_prior["reading"] = json!(7);
        with_prior["page"] = json!("page-a");
        let prior = PlayerReport::read(&with_prior).unwrap();
        assert_eq!((prior.was_playing, prior.reading, prior.page.as_deref()), (Some(false), Some(7), Some("page-a")));
        // A reading of 0 or another type is no session, not a bad report; a
        // page token of another shape is no identity.
        let mut no_session = base.clone();
        no_session["reading"] = json!(0);
        no_session["page"] = json!("a\"b");
        assert_eq!(PlayerReport::read(&no_session).unwrap().reading, None);
        assert_eq!(PlayerReport::read(&no_session).unwrap().page, None);
        no_session["reading"] = json!("7");
        assert_eq!(PlayerReport::read(&no_session).unwrap().reading, None);
        assert_eq!(report.subtitle_rect.unwrap().width, 800.0);
        assert_eq!(report.viewport.unwrap().width, 1600.0);
        assert_eq!(report.dpr, Some(1.25));
        // A page that names a scheme the app never opens is refused.
        let mut bad = base.clone();
        bad["page_url"] = json!("file:///C:/secret.txt");
        assert!(PlayerReport::read(&bad).is_none());
        // A negative cue or an unknown action is not silently used.
        let mut bad = base.clone();
        bad["cue_seq"] = json!(-1);
        assert!(PlayerReport::read(&bad).is_none());
        // A player token is required, and only the shape P27 hands out.
        for bad_player in [json!(null), json!(""), json!("a\"b"), json!("x".repeat(65))] {
            let mut bad = base.clone();
            bad["player"] = bad_player.clone();
            assert!(PlayerReport::read(&bad).is_none(), "accepted {bad_player}");
        }
        let mut bad = base;
        bad["action"] = json!("spend");
        assert!(PlayerReport::read(&bad).is_none());
    }

    #[test]
    fn a_band_is_kept_inside_the_viewport() {
        let viewport = Rect { left: 0.0, top: 0.0, width: 100.0, height: 100.0 };
        let band = Rect { left: 80.0, top: 90.0, width: 40.0, height: 30.0 }.clamp(viewport);
        assert_eq!((band.left, band.top, band.width, band.height), (80.0, 90.0, 20.0, 10.0));
        let outside = Rect { left: 200.0, top: 200.0, width: 10.0, height: 10.0 }.clamp(viewport);
        assert_eq!((outside.width, outside.height), (0.0, 0.0));
    }

    #[test]
    fn a_frame_viewport_keeps_its_origin_through_the_payload_and_placement() {
        let (mut core, digest) = seeded("frame-origin");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let reports = capture.reports.clone();
        core.svc.browser = Box::new(capture);
        // A player in a frame at (100, 200) reports its band at local top 350;
        // the top page shifted both boxes, so the band's window top is 550.
        let raw = raw(&digest, json!({
            "viewport": {"left": 100, "top": 200, "width": 800, "height": 450},
            "subtitle_rect": {"left": 180, "top": 550, "width": 600, "height": 50},
        }));
        sent(&core, None, None, &raw).unwrap();
        let payload = reports.lock().unwrap().pop().unwrap();
        assert_eq!(payload["viewport"], json!({"left": 100.0, "top": 200.0, "width": 800.0, "height": 450.0}));
        let viewport = viewport_of(&payload).unwrap();
        assert_eq!((viewport.left, viewport.top), (100.0, 200.0));
        let placed = Rect::read(&payload["subtitle_rect"]).unwrap().clamp(viewport);
        assert_eq!((placed.left, placed.top, placed.width, placed.height), (180.0, 550.0, 600.0, 50.0));
        // The viewport without its origin, as placement used to rebuild it,
        // clamps the visible band to nothing.
        let lost = Rect::read(&payload["subtitle_rect"]).unwrap().clamp(Rect { left: 0.0, top: 0.0, width: 800.0, height: 450.0 });
        assert_eq!((lost.width, lost.height), (600.0, 0.0));
    }

    #[test]
    fn a_ticketless_report_cannot_dismiss_a_configured_accounts_reader() {
        let dir = temp_dir("ticket");
        let mut core = idle_core(&dir, "");
        core.account = crate::account::tests::signed_in_manager(&dir, "reader-ticket");
        let generation = core.account.status().unwrap().generation;
        let capture = Capture::default();
        *capture.account.lock().unwrap() = Some(generation);
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        let digest = "a".repeat(64);
        // A page without the account's ticket cannot reach the companion, in
        // either a plain report or a retirement.
        for extra in [json!({"action": "retire"}), json!({})] {
            let denied = sent(&core, None, Some(PAGE), &raw(&digest, extra)).unwrap_err();
            assert_eq!((denied.status, denied.error.as_str()), (409, "account_required"));
            assert_eq!(denied.account_generation, Some(generation));
        }
        assert!(calls.lock().unwrap().is_empty(), "a ticketless report reached the companion");
        // The ticket the refusal names makes the retirement act.
        let reply = sent(&core, Some(generation), Some(PAGE), &raw(&digest, json!({"action": "retire"}))).unwrap();
        assert_eq!(reply, json!({"companion": false, "overlay_subtitles": true}));
        assert_eq!(*calls.lock().unwrap(), ["retire"]);
    }

    #[test]
    fn a_lecture_page_reports_the_youtube_player_only_after_the_confirmation() {
        let (mut core, digest) = seeded("embed");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let reports = capture.reports.clone();
        core.svc.browser = Box::new(capture);
        let lecture = "https://lectures.example.org/course/attention";
        let other_lecture = "https://lectures.example.org/course/another";
        let other_youtube = "https://www.youtube.com/watch?v=zzzzzzzzzzz";
        // Without the person's answer for the video, every form is refused:
        // no prompt answered means no association with the caller.
        for (caller, page, form) in [
            (lecture, PAGE, "another page's stored video"),
            (other_lecture, PAGE, "a stored video from a page that never confirmed it"),
            (other_youtube, PAGE, "a YouTube page naming another video"),
            (lecture, other_youtube, "a video this page never confirmed"),
        ] {
            let denied = sent(&core, None, Some(caller), &raw(&digest, json!({"page_url": page}))).unwrap_err();
            assert_eq!(denied.status, 403, "{form} was accepted without the confirmation");
        }
        assert!(reports.lock().unwrap().is_empty());

        // The person confirmed the pair (the production issuer is covered by
        // commands::tests::create_job_asks_the_person_before_granting_a_foreign_youtube_video);
        // the frame's own URL is then accepted and the served text is resolved.
        let document = core.svc.browser.document_generation();
        assert!(core.svc.browser.grant_video_if_current(lecture, KEY, document));
        let reply = sent(&core, None, Some(lecture), &raw(&digest, json!({}))).unwrap();
        assert_eq!(reply, json!({"companion": true, "overlay_subtitles": false, "active": true}));
        let payload = reports.lock().unwrap().pop().unwrap();
        assert_eq!(payload["video_key"], KEY);
        assert_eq!(payload["cue_text"], "어텐션만 있으면 됩니다.");

        // The grant is one page and one video: neither a different lecture nor
        // a different YouTube video borrows it.
        for (caller, page) in [(other_lecture, PAGE), (lecture, other_youtube)] {
            let denied = sent(&core, None, Some(caller), &raw(&digest, json!({"page_url": page}))).unwrap_err();
            assert_eq!(denied.status, 403, "a grant was borrowed by {caller}");
        }
        assert!(reports.lock().unwrap().is_empty());

        // A replacement document at the same address (a reload, the page-load
        // Started event in app.rs) inherits nothing: the pair is gone and the
        // report is refused until the person answers for the new document.
        core.svc.browser.forget_video_grant();
        let denied = sent(&core, None, Some(lecture), &raw(&digest, json!({}))).unwrap_err();
        assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"));
        assert!(reports.lock().unwrap().is_empty());
    }

    /// The reader and history controls of a page that already has a stored,
    /// translated YouTube video: a click is the person's own action, so the app
    /// asks in its own window instead of demanding a new paid translation.
    #[test]
    fn a_reader_action_reopens_a_stored_embedded_video_without_retranslating() {
        let (mut core, digest) = seeded("reopen");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let (allow, prompts, reports) = (capture.allow.clone(), capture.prompts.clone(), capture.reports.clone());
        core.svc.browser = Box::new(capture);
        let lecture = "https://lectures.example.org/course/attention";

        // Lifecycle forms never ask the person, and never reach the companion:
        // only the reader's own opener actions may ask.
        for overrides in [json!({}), json!({"action": "retire"})] {
            let denied = sent(&core, None, Some(lecture), &raw(&digest, overrides.clone())).unwrap_err();
            assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"), "{overrides}");
        }
        assert!(prompts.lock().unwrap().is_empty(), "a lifecycle form asked the person");

        // A declined opener asks once, with the library's title, and leaves no
        // grant, no companion and no stored conversation behind.
        let select = json!({"action": "open_select"});
        let denied = sent(&core, None, Some(lecture), &raw(&digest, select.clone())).unwrap_err();
        assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"));
        assert_eq!(*prompts.lock().unwrap(), [(lecture.to_string(), PAGE.to_string(), "Attention".to_string())]);
        assert!(!core.svc.browser.video_granted(lecture, KEY));
        assert!(reports.lock().unwrap().is_empty(), "a declined opener showed the companion");

        // Yes records the pair and the same action opens the saved reader; the
        // stored cue and the action travel to the companion, with no new job or
        // translation behind it.
        *allow.lock().unwrap() = true;
        let reply = sent(&core, None, Some(lecture), &raw(&digest, json!({"action": "open_history"}))).unwrap();
        assert_eq!(reply["active"], true);
        assert_eq!(prompts.lock().unwrap().len(), 2);
        assert!(core.svc.browser.video_granted(lecture, KEY));
        let payload = reports.lock().unwrap().pop().unwrap();
        assert_eq!(payload["job"]["video_key"], KEY);
        assert_eq!(payload["job"]["stage"], "ready");
        assert_eq!(payload["action"], "open_history");
        assert_eq!(payload["cue_text"], "어텐션만 있으면 됩니다.");
        // The answer is now the grant: the next opener asks nothing new.
        assert_eq!(sent(&core, None, Some(lecture), &raw(&digest, select)).unwrap()["active"], true);
        assert_eq!(prompts.lock().unwrap().len(), 2);
        // Reopening is free: no explanation, turn or charge came with it.
        assert_eq!(core.store.explanation_cost(KEY).unwrap(), (0.0, 0, 0));

        // Only a stored video is worth asking about, and only the embedded
        // form asks: an unknown video or a YouTube caller is refused silently.
        for (caller, page) in [
            (lecture, "https://www.youtube.com/watch?v=zzzzzzzzzzz"),
            ("https://www.youtube.com/watch?v=zzzzzzzzzzz", PAGE),
        ] {
            let denied = sent(&core, None, Some(caller), &raw(&digest, json!({"page_url": page, "action": "open_select"}))).unwrap_err();
            assert_eq!(denied.status, 403, "{caller} -> {page} was asked about");
        }
        assert_eq!(prompts.lock().unwrap().len(), 2, "an unstored or non-embedded pair was asked about");
    }

    /// A confirmation dialog can stay open across a reload. The answer then
    /// belongs to a document that no longer exists: the pair is not recorded
    /// and the stale opener never reaches the replacement document's companion.
    #[test]
    fn a_confirmation_answered_after_its_document_was_replaced_grants_nothing() {
        let (mut core, digest) = seeded("late-confirmation");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let (allow, prompts, reports, replace) = (capture.allow.clone(), capture.prompts.clone(), capture.reports.clone(), capture.replace_on_confirm.clone());
        core.svc.browser = Box::new(capture);
        let lecture = "https://lectures.example.org/course/attention";
        let opener = json!({"action": "open_history"});

        // Yes is answered, but the document that asked was replaced while the
        // dialog was open: the generation moved, so nothing is granted or shown.
        *allow.lock().unwrap() = true;
        *replace.lock().unwrap() = true;
        let denied = sent(&core, None, Some(lecture), &raw(&digest, opener.clone())).unwrap_err();
        assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"), "a late answer reached the companion");
        assert_eq!(prompts.lock().unwrap().len(), 1, "the person was not asked");
        assert!(!core.svc.browser.video_granted(lecture, KEY), "a late answer recorded the pair");
        assert!(reports.lock().unwrap().is_empty(), "a stale opener reached the companion");

        // The same action from the new document, answered while it is current,
        // records and opens: the refusal was the replacement, not a lockout.
        *replace.lock().unwrap() = false;
        let reply = sent(&core, None, Some(lecture), &raw(&digest, opener)).unwrap();
        assert_eq!(reply["active"], true);
        assert_eq!(prompts.lock().unwrap().len(), 2);
        assert!(core.svc.browser.video_granted(lecture, KEY));
        assert_eq!(reports.lock().unwrap().pop().unwrap()["action"], "open_history");
    }

    /// The document that asked is the one the answer belongs to even after the
    /// lookup before the dialog: it is read once at the report's entry, and a
    /// replacement that lands before the grant is seen by that grant.
    #[test]
    fn an_opener_whose_document_is_replaced_during_the_lookup_grants_nothing() {
        let (mut core, digest) = seeded("lookup-replaced");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let (allow, prompts, reports, replace, reads) = (capture.allow.clone(), capture.prompts.clone(), capture.reports.clone(), capture.replace_on_second_read.clone(), capture.reads.clone());
        core.svc.browser = Box::new(capture);
        let lecture = "https://lectures.example.org/course/attention";
        let opener = json!({"action": "open_history"});

        // The dialog is answered Yes, but the document moved during the
        // lookup: the answer is for the document the report came from.
        *allow.lock().unwrap() = true;
        *replace.lock().unwrap() = true;
        let denied = sent(&core, None, Some(lecture), &raw(&digest, opener.clone())).unwrap_err();
        assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"), "a lookup-time replacement kept the answer");
        assert_eq!(prompts.lock().unwrap().len(), 1, "the person was not asked");
        assert!(*reads.lock().unwrap() >= 2, "the replacement was never reached");
        assert!(!core.svc.browser.video_granted(lecture, KEY), "the replacement document inherited the answer");
        assert!(reports.lock().unwrap().is_empty(), "a stale opener reached the companion");

        // The same opener answered for a current document records and opens.
        *replace.lock().unwrap() = false;
        let reply = sent(&core, None, Some(lecture), &raw(&digest, opener)).unwrap();
        assert_eq!(reply["active"], true);
        assert_eq!(prompts.lock().unwrap().len(), 2);
        assert!(core.svc.browser.video_granted(lecture, KEY));
        assert_eq!(reports.lock().unwrap().pop().unwrap()["action"], "open_history");
    }

    /// A report that was queued before its document was replaced carries the
    /// old document's generation: it may not retire the replacement
    /// document's reader, and the replacement's own report still acts.
    #[test]
    fn a_queued_report_cannot_act_on_the_replacement_documents_companion() {
        let (mut core, digest) = seeded("queued");
        let capture = Capture::default();
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        let old = core.svc.browser.document_generation();
        // The document reloads while the old report waits; the replacement
        // document (same page, same video) opens its own reader.
        core.svc.browser.forget_video_grant();
        let opened = sent(&core, None, Some(PAGE), &raw(&digest, json!({}))).unwrap();
        assert_eq!(opened["active"], true);
        // The queued report still names the old document: its retire is
        // refused before the companion, and the replacement reader stays.
        let denied = report(&core, None, Some(PAGE), Some(old), &raw(&digest, json!({"action": "retire"}))).unwrap_err();
        assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"), "a queued report retired the replacement reader");
        assert!(!calls.lock().unwrap().iter().any(|c| c == "retire"));
        // The replacement document's own retire is current and acts.
        let ok = sent(&core, None, Some(PAGE), &raw(&digest, json!({"action": "retire"}))).unwrap();
        assert_eq!(ok, json!({"companion": false, "overlay_subtitles": true}));
        assert!(calls.lock().unwrap().iter().any(|c| c == "retire"));
    }

    /// A caller-bound report without the document it was sent from cannot be
    /// proven current: every form is refused without touching the companion.
    #[test]
    fn a_caller_report_without_its_document_is_refused_in_every_form() {
        let (mut core, digest) = seeded("no-document");
        let capture = Capture::default();
        let (calls, reports, hides) = (capture.calls.clone(), capture.reports.clone(), capture.hides.clone());
        core.svc.browser = Box::new(capture);
        for overrides in [json!({}), json!({"action": "retire"}), json!({"cue_seq": null})] {
            let denied = report(&core, None, Some(PAGE), None, &raw(&digest, overrides.clone())).unwrap_err();
            assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"), "{overrides}");
        }
        assert!(calls.lock().unwrap().is_empty());
        assert!(reports.lock().unwrap().is_empty());
        assert_eq!(*hides.lock().unwrap(), 0);
    }

    /// The account rule across the same slot mutations: a report whose account
    /// generation was retired while it waited may not deliver, hide or retire.
    #[test]
    fn a_companion_mutation_discarded_when_its_account_retires_is_refused_for_every_form() {
        for form in ["report", "hide", "retire"] {
            let (mut core, digest) = seeded(&format!("account-{form}"));
            let mut capture = Capture::default();
            capture.subtitle = Arc::new(Mutex::new(false));
            let (reports, hides, calls) = (capture.reports.clone(), capture.hides.clone(), capture.calls.clone());
            // The idle account is generation 0; the report is accepted under
            // it, and the sign-out lands while the mutation waits for the slot.
            *capture.account.lock().unwrap() = Some(0);
            *capture.retire_account_on_mutation.lock().unwrap() = true;
            core.svc.browser = Box::new(capture);
            if form == "hide" {
                core.store.begin_delete(KEY, "delete-token").unwrap();
            }
            let report_raw = match form {
                "hide" => raw(&digest, json!({"cue_seq": null})),
                "retire" => raw(&digest, json!({"action": "retire"})),
                _ => raw(&digest, json!({})),
            };
            let reply = sent(&core, Some(0), Some(PAGE), &report_raw).unwrap();
            assert_eq!(reply["companion"], false, "{form}: a retired account was served");
            assert!(reports.lock().unwrap().is_empty(), "{form}: a retired account's payload was delivered");
            assert_eq!(*hides.lock().unwrap(), 0, "{form}: a retired account hid the companion");
            assert!(!calls.lock().unwrap().iter().any(|c| c == "retire"), "{form}: a retired account retired the companion");
        }
    }

    /// A confirmation, a hide and a retire all wait for the companion slot.
    /// When the document is replaced during that wait, none of them may act on
    /// the replacement document's companion, and the stale report is refused.
    #[test]
    fn a_companion_mutation_discarded_at_the_slot_is_refused_for_every_form() {
        for form in ["report", "hide", "retire"] {
            let (mut core, digest) = seeded(&format!("slot-{form}"));
            let mut capture = Capture::default();
            capture.subtitle = Arc::new(Mutex::new(false));
            let (reports, hides, calls) = (capture.reports.clone(), capture.hides.clone(), capture.calls.clone());
            *capture.replace_on_mutation.lock().unwrap() = true;
            core.svc.browser = Box::new(capture);
            if form == "hide" {
                core.store.begin_delete(KEY, "delete-token").unwrap();
            }
            let report_raw = match form {
                "hide" => raw(&digest, json!({"cue_seq": null})),
                "retire" => raw(&digest, json!({"action": "retire"})),
                _ => raw(&digest, json!({})),
            };
            let denied = sent(&core, None, Some(PAGE), &report_raw).unwrap_err();
            assert_eq!((denied.status, denied.error.as_str()), (403, "wrong_page"), "{form}: a replaced document was served");
            assert!(reports.lock().unwrap().is_empty(), "{form}: a stale payload was delivered");
            assert_eq!(*hides.lock().unwrap(), 0, "{form}: a stale hide closed the companion");
            assert!(!calls.lock().unwrap().iter().any(|c| c == "retire"), "{form}: a stale retire closed the companion");
        }
    }

    /// A page can replace its `<video>` without navigating, so the document
    /// and account stay the same while the player session changes. The old
    /// overlay's delayed hide or retirement belongs to the old player and may
    /// not close the replacement's reader; the replacement's own mutation
    /// still acts.
    #[test]
    fn a_delayed_mutation_from_a_replaced_player_cannot_close_the_replacement_reader() {
        for form in ["hide", "retire"] {
            let (mut core, digest) = seeded(&format!("player-{form}"));
            let mut capture = Capture::default();
            capture.subtitle = Arc::new(Mutex::new(false));
            let (calls, hides) = (capture.calls.clone(), capture.hides.clone());
            core.svc.browser = Box::new(capture);
            // The replacement player opens its reader in the same document.
            sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "action": "open_history"}))).unwrap();
            let stale = if form == "hide" {
                // No served job makes an old lifecycle report ask for a hide.
                core.store.begin_delete(KEY, "delete-token").unwrap();
                raw(&digest, json!({"player": "player-1", "cue_seq": null}))
            } else {
                raw(&digest, json!({"player": "player-1", "action": "retire"}))
            };
            sent(&core, None, Some(PAGE), &stale).unwrap();
            assert_eq!(*hides.lock().unwrap(), 0, "{form}: a replaced player hid the replacement reader");
            assert!(!calls.lock().unwrap().iter().any(|c| c == "retire"), "{form}: a replaced player retired the replacement reader");
            // The replacement player's own mutation acts.
            let current = if form == "hide" {
                raw(&digest, json!({"player": "player-2", "cue_seq": null}))
            } else {
                raw(&digest, json!({"player": "player-2", "action": "retire"}))
            };
            sent(&core, None, Some(PAGE), &current).unwrap();
            if form == "hide" {
                assert_eq!(*hides.lock().unwrap(), 1, "{form}: the replacement player's hide did not act");
            } else {
                assert!(calls.lock().unwrap().iter().any(|c| c == "retire"), "{form}: the replacement player's retire did not act");
            }
        }
    }

    /// The slot's owner follows the page's player succession, not the order in
    /// which independently dispatched reports happen to finish. A delayed
    /// ordinary report from a player the page left behind may not take the slot
    /// back: if it did, the companion would see a player change and dismiss the
    /// replacement's reader, and the old player's later retirement would match
    /// the overwritten slot. The superseded player's report, hide and retire
    /// are all denied; the replacement's own forms still act.
    #[test]
    fn a_delayed_mutation_from_a_superseded_player_cannot_reclaim_the_companion() {
        for form in ["report", "hide", "retire"] {
            let (mut core, digest) = seeded(&format!("superseded-{form}"));
            let mut capture = Capture::default();
            capture.subtitle = Arc::new(Mutex::new(false));
            let (reports, hides, calls) = (capture.reports.clone(), capture.hides.clone(), capture.calls.clone());
            core.svc.browser = Box::new(capture);
            // The old player owned the companion.
            sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
            // The page replaced its video without a navigation: the replacement
            // reports and its reader opens under the same document and account.
            sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "action": "open_history"}))).unwrap();
            assert_eq!(reports.lock().unwrap().len(), 2);
            assert_eq!(reports.lock().unwrap()[1]["player"], "player-2");
            if form == "hide" {
                // No served job makes a bare report a hide.
                core.store.begin_delete(KEY, "delete-token").unwrap();
            }
            let stale = match form {
                "hide" => raw(&digest, json!({"player": "player-1", "cue_seq": null})),
                "retire" => raw(&digest, json!({"player": "player-1", "action": "retire"})),
                _ => raw(&digest, json!({"player": "player-1"})),
            };
            sent(&core, None, Some(PAGE), &stale).unwrap();
            // The replacement's delivered report and saved owner are unchanged,
            // so the companion sees no player change to dismiss the reader.
            assert_eq!(reports.lock().unwrap().len(), 2, "{form}: a superseded player's payload was delivered");
            assert_eq!(reports.lock().unwrap()[1]["player"], "player-2", "{form}: the saved owner changed");
            assert_eq!(*hides.lock().unwrap(), 0, "{form}: a superseded player hid the companion");
            assert!(!calls.lock().unwrap().iter().any(|c| c == "retire"), "{form}: a superseded player retired the companion");
            // The replacement's own mutation still acts.
            match form {
                "hide" => {
                    sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "cue_seq": null}))).unwrap();
                    assert_eq!(*hides.lock().unwrap(), 1, "{form}: the replacement player's hide did not act");
                }
                "retire" => {
                    sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "action": "retire"}))).unwrap();
                    assert!(calls.lock().unwrap().iter().any(|c| c == "retire"), "{form}: the replacement player's retire did not act");
                }
                _ => {
                    sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2"}))).unwrap();
                    assert_eq!(reports.lock().unwrap().len(), 3, "{form}: the replacement player's report did not act");
                    assert_eq!(reports.lock().unwrap()[2]["player"], "player-2");
                }
            }
        }
    }

    /// The page's old player can have an ordinary report in flight while the
    /// replacement reports and opens its reader. The saved slot has never seen
    /// the old player, so only the open reader can tell the delayed report from
    /// a succession: while it is open, another player may not take the slot,
    /// deliver a payload or let its retirement match. With the reader closed,
    /// the next player may take over.
    #[test]
    fn a_delayed_report_from_a_replaced_player_cannot_reclaim_the_open_reader() {
        let (mut core, digest) = seeded("held-report");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let (reports, hides, calls, panel) = (capture.reports.clone(), capture.hides.clone(), capture.calls.clone(), capture.panel.clone());
        core.svc.browser = Box::new(capture);
        // The old player's ordinary report is still in flight; the replacement
        // reports and its opener opens the reader under the same document.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "action": "open_history"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 1);
        assert_eq!(reports.lock().unwrap()[0]["player"], "player-2");
        // The delayed report and retirement of the player the page replaced
        // arrive while the reader is open: the replacement's report stays the
        // delivered one, so the companion sees no player change to dismiss it.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1", "action": "retire"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 1, "a delayed report reclaimed the open reader");
        assert_eq!(reports.lock().unwrap()[0]["player"], "player-2", "the saved owner changed");
        assert_eq!(*hides.lock().unwrap(), 0);
        assert!(!calls.lock().unwrap().iter().any(|c| c == "retire"), "the delayed retirement matched the reader");
        // The boundary protects the open reader, not a lockout: once the
        // reader is closed, the next player may take over. But the retirement
        // delivered above was recorded even though it did not clear the
        // reader, so the removed player's held report and opener still may
        // not return after Close.
        *panel.lock().unwrap() = false;
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1", "action": "open_history"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 1, "a retired player's report returned after Close");
        assert_eq!(reports.lock().unwrap()[0]["player"], "player-2", "the saved owner changed");
        assert!(!*panel.lock().unwrap(), "a retired player reopened the reader");
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-3"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 2);
        assert_eq!(reports.lock().unwrap()[1]["player"], "player-3");
    }

    /// A right-drag press claims the slot for the player the gesture started on
    /// before the reader's panel mode lands. A delayed report from the player
    /// the page replaced may not take the claimed band or reopen its reader,
    /// and releasing the claim lets the next player take over.
    #[test]
    fn a_right_drag_claim_refuses_the_replaced_players_report_until_released() {
        let (mut core, digest) = seeded("drag-claim");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let reports = capture.reports.clone();
        core.svc.browser = Box::new(capture);
        // player-2 owns the band; the person presses on its cue.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 1);
        assert_eq!(
            act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "panel": false, "pressed": true, "player": "player-2", "navigation": 0})).unwrap(),
            json!({"mode": "band"})
        );
        // The replaced player's report arrives during the gesture with another
        // cue: the claim holds the band, so the frozen cue cannot change.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1", "cue_seq": 1}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 1, "a delayed report took the claimed band");
        // The release opened the reader locally; its panel mode is still in
        // flight when the replaced player's opener arrives.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1", "action": "open_history"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 1, "a delayed report reopened the claimed reader");
        assert_eq!(reports.lock().unwrap()[0]["player"], "player-2");
        // Closing the reader releases the claim; the slot is not locked.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 2, "panel": false})).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 2, "closing the reader did not release the claim");
        assert_eq!(reports.lock().unwrap()[1]["player"], "player-1");
    }

    /// The replaced player's report may already be in flight when the press is
    /// sent, so it lands before the claim. The companion ignores that payload;
    /// the claim that follows restores the slot's owner and the claimed
    /// player's own report, and the replaced player's later reports are
    /// refused while the owner's are delivered.
    #[test]
    fn a_claim_restores_the_owner_a_delayed_report_took_before_it_landed() {
        let (mut core, digest) = seeded("claim-race");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let (reports, player, last, calls) = (capture.reports.clone(), capture.player.clone(), capture.last.clone(), capture.calls.clone());
        core.svc.browser = Box::new(capture);
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2"}))).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 2);
        assert_eq!(player.lock().unwrap().clone().unwrap().0, "player-1");
        assert_eq!(last.lock().unwrap().as_ref().unwrap()["player"], "player-1");
        // The press pauses its own player before its claim arrives, and the
        // delayed report already took the slot: the pause belongs to the
        // reading session the claim is about to restore, so it must still be
        // delivered while the slot names another player.
        act(&core, None, 0, &json!({"action": "pause", "player": "player-2", "navigation": 3, "reading": 7})).unwrap();
        assert!(calls.lock().unwrap().iter().any(|call| call == "pause:player-2:3"), "the claim's own pause was discarded before it landed");
        assert_eq!(player.lock().unwrap().clone().unwrap().0, "player-1", "the pause moved the slot's owner");
        // The reader opens: its mode names the player the reader belongs to and
        // restores that owner and report even though the delayed report took
        // the slot.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "panel": true, "player": "player-2", "navigation": 0, "reading": 7})).unwrap();
        assert_eq!(player.lock().unwrap().clone().unwrap().0, "player-2", "the claim did not restore the reader's owner");
        assert_eq!(last.lock().unwrap().as_ref().unwrap()["player"], "player-2", "the claim did not restore the claimed report");
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 2, "the restored slot admitted the replaced player");
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 3);
        assert_eq!(reports.lock().unwrap()[2]["player"], "player-2");
        // Retirement still ends the session: a held pause for the retired
        // player is refused even though its report is still cached.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "action": "retire"}))).unwrap();
        let delivered = calls.lock().unwrap().len();
        act(&core, None, 0, &json!({"action": "pause", "player": "player-2", "navigation": 3, "reading": 7})).unwrap();
        assert_eq!(calls.lock().unwrap().len(), delivered, "a retired player's held pause was delivered");
    }

    /// A mode update is ordered and bound to its page instance: a held release
    /// cannot clear a newer press, a held band update cannot shrink the open
    /// reader back to the band, a claim cannot resurrect a retired player, and
    /// an update from another page instance changes nothing. The later
    /// replacement reports are accepted once the reader is closed.
    #[test]
    fn an_obsolete_mode_cannot_resurrect_a_released_claim_or_shrink_the_reader() {
        let (mut core, digest) = seeded("mode-order");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let (reports, panel) = (capture.reports.clone(), capture.panel.clone());
        core.svc.browser = Box::new(capture);
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2"}))).unwrap();
        // Press, release, then retire the player and accept the replacement.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "pressed": true, "player": "player-2"})).unwrap();
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 2, "panel": false})).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "action": "retire"}))).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-3"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 2);
        // The held press claim arrives after the release: it is obsolete.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "pressed": true, "player": "player-2"})).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-4"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 3, "a held claim blocked the replacement player");
        assert_eq!(reports.lock().unwrap()[2]["player"], "player-4");
        // A claim for the retired player, even with a newer sequence, is refused.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 3, "pressed": true, "player": "player-2"})).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-5"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 4, "a retired player's claim blocked the slot");
        // The reader opens for player-5; an older band update behind it cannot
        // shrink the open reader.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 4, "panel": true, "player": "player-5"})).unwrap();
        assert!(*panel.lock().unwrap());
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 3, "panel": false})).unwrap();
        assert!(*panel.lock().unwrap(), "an obsolete band update shrank the open reader");
        // A mode from another companion page instance is ignored.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-b", "seq": 99, "panel": false})).unwrap();
        assert!(*panel.lock().unwrap(), "another page closed this reader");
        // Closing the reader releases the slot for the next player.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 5, "panel": false})).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-6"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 5, "closing the reader did not release the claim");
    }

    /// Reloading the companion webview after it was used is a new page
    /// document. The replacement page's first press, panel and release updates
    /// must be adopted even though its token and sequence are new, while the
    /// departed page's delayed updates change nothing; the departed page's
    /// claim and panel are released with it.
    #[test]
    fn a_reloaded_companion_page_takes_over_while_the_departed_pages_updates_are_stale() {
        let (mut core, digest) = seeded("page-reload");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let (reports, panel) = (capture.reports.clone(), capture.panel.clone());
        core.svc.browser = Box::new(capture);
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2"}))).unwrap();
        // The first page opens its reader and claims player-2.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "panel": true, "player": "player-2"})).unwrap();
        assert!(*panel.lock().unwrap());
        // The page reloads: its document advances, and the claim and panel it
        // owned go with it.
        core.svc.browser.companion_page_started();
        assert!(!*panel.lock().unwrap(), "the reloaded page kept the departed panel");
        // A press on the replacement page is adopted on its own sequence.
        act(&core, None, 1, &json!({"action": "mode", "page": "page-b", "seq": 1, "pressed": true, "player": "player-2"})).unwrap();
        // The departed page's delayed release and claim are stale: the
        // replacement page's claim still refuses another player's report.
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 2, "panel": false})).unwrap();
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 3, "pressed": true, "player": "player-1"})).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 1, "a departed page's update changed the replacement's state");
        // The replacement page's release works, and another player may report.
        act(&core, None, 1, &json!({"action": "mode", "page": "page-b", "seq": 2, "panel": false})).unwrap();
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-1"}))).unwrap();
        assert_eq!(reports.lock().unwrap().len(), 2, "the replacement page could not release its claim");
    }

    /// The Return's pause/play command carries the account and companion
    /// document read before its worker was dispatched. If the account retires
    /// (or the page reloads) while the command waits, the slot discards it
    /// instead of starting playback after the reading session ended.
    #[test]
    fn a_held_resume_cannot_play_after_its_account_retires_or_page_reloads() {
        let (mut core, _digest) = seeded("held-resume");
        let capture = Capture::default();
        *capture.account.lock().unwrap() = Some(3);
        *capture.player.lock().unwrap() = Some(("player-2".into(), 0));
        capture.readings.lock().unwrap().insert("player-2".into(), 1);
        capture.saved.lock().unwrap().insert("player-2".into(), json!({"player": "player-2", "navigation": 0, "ad": false}));
        *capture.retire_account_on_playback.lock().unwrap() = true;
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        // The Return was queued under account 3; the sign-out lands before the
        // worker runs.
        assert_eq!(
            act(&core, Some(3), 0, &json!({"action": "play", "player": "player-2", "navigation": 0, "reading": 1})).unwrap(),
            json!({"playback": "play"})
        );
        assert!(!calls.lock().unwrap().iter().any(|call| call.starts_with("play:")), "a held Return started playback after the account retired");
        // The same command while its account is current is delivered.
        let capture = Capture::default();
        *capture.account.lock().unwrap() = Some(3);
        *capture.player.lock().unwrap() = Some(("player-2".into(), 0));
        capture.readings.lock().unwrap().insert("player-2".into(), 1);
        capture.saved.lock().unwrap().insert("player-2".into(), json!({"player": "player-2", "navigation": 0, "ad": false}));
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        act(&core, Some(3), 0, &json!({"action": "play", "player": "player-2", "navigation": 0, "reading": 1})).unwrap();
        assert!(calls.lock().unwrap().iter().any(|call| call == "play:player-2:0"));
        // A playback dispatched by the departed companion document is refused.
        core.svc.browser.companion_page_started();
        let delivered = calls.lock().unwrap().len();
        act(&core, Some(3), 0, &json!({"action": "pause", "player": "player-2", "navigation": 0, "reading": 1})).unwrap();
        assert_eq!(calls.lock().unwrap().len(), delivered, "a departed page's playback was delivered");
    }

    /// An advertisement transition ends the reading session a queued Return was
    /// captured in: the session generation advances when the advertisement
    /// starts and again when it ends, so a Return held across the transition is
    /// refused even after the advertisement has ended. A Return captured
    /// afterwards is delivered.
    #[test]
    fn a_queued_return_cannot_play_after_an_advertisement_starts_or_ends() {
        let (mut core, digest) = seeded("held-ad");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let calls = capture.calls.clone();
        let readings = capture.readings.clone();
        core.svc.browser = Box::new(capture);
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "navigation": 4, "ad": false}))).unwrap();
        // The page's press started reading session 1 on player-2.
        readings.lock().unwrap().insert("player-2".into(), 1);
        let captured = core.svc.browser.companion_binding("player-2");
        assert_eq!(captured.session, 0);
        // The advertisement starts while the Return's worker waits.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "navigation": 4, "ad": true}))).unwrap();
        assert_eq!(core.svc.browser.companion_binding("player-2").session, 1);
        // It ends before the worker runs; the captured session is still stale.
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "navigation": 4, "ad": false}))).unwrap();
        let current = core.svc.browser.companion_binding("player-2");
        assert_eq!(current.session, 2);
        companion_action(&core, None, 0, &captured, &json!({"action": "play", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        assert!(!calls.lock().unwrap().iter().any(|call| call.starts_with("play:")), "a Return survived an advertisement that started and ended");
        // A Return captured after the transition is delivered.
        companion_action(&core, None, 0, &current, &json!({"action": "play", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        assert!(calls.lock().unwrap().iter().any(|call| call == "play:player-2:4"), "a current session's Return was discarded");
    }

    /// The reading session, not only the player, bounds a Return: selection
    /// A's Return is held while selection B starts and closes on the same
    /// player. A's play names a session the slot no longer holds, so it is
    /// refused although the player, navigation and advertisement state still
    /// match; the current session's Return is delivered.
    #[test]
    fn a_return_held_across_a_later_selection_on_the_same_player_is_refused() {
        let (mut core, digest) = seeded("held-selection");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "navigation": 4}))).unwrap();
        // A presses on player-2: the pause and the claim name reading 1.
        act(&core, None, 0, &json!({"action": "pause", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "panel": true, "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        // A's Return is captured here.
        let held = core.svc.browser.companion_binding("player-2");
        // B presses on the same player and closes without Return.
        act(&core, None, 0, &json!({"action": "pause", "player": "player-2", "navigation": 4, "reading": 2})).unwrap();
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 2, "panel": false, "pressed": true, "player": "player-2", "navigation": 4, "reading": 2})).unwrap();
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 3, "panel": false, "pressed": false})).unwrap();
        // A's held Return names the session B replaced.
        companion_action(&core, None, 0, &held, &json!({"action": "play", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        assert!(!calls.lock().unwrap().iter().any(|call| call.starts_with("play:")), "a held Return resumed the paused session a later selection replaced");
        // The current session's Return is delivered.
        let current = core.svc.browser.companion_binding("player-2");
        companion_action(&core, None, 0, &current, &json!({"action": "play", "player": "player-2", "navigation": 4, "reading": 2})).unwrap();
        assert!(calls.lock().unwrap().iter().any(|call| call == "play:player-2:4"), "the current session's Return was discarded");
    }

    /// The round-18 ordering through the command path: the press pause for
    /// reading 1 is held while the Return for the same reading is delivered.
    /// Delivering the Return closes reading 1, so the held pause may not stop
    /// the playback it started; the next press numbers reading 2 and its pause
    /// is delivered.
    #[test]
    fn a_pause_held_past_its_reading_sessions_return_is_refused() {
        let (mut core, digest) = seeded("held-pause");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let calls = capture.calls.clone();
        core.svc.browser = Box::new(capture);
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "navigation": 4}))).unwrap();
        // The press pause and the claim establish reading 1.
        act(&core, None, 0, &json!({"action": "pause", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "panel": true, "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        // The pause's worker is held here; its binding is captured now.
        let held = core.svc.browser.companion_binding("player-2");
        // The Return for reading 1 is captured and delivered; it closes 1.
        let resume = core.svc.browser.companion_binding("player-2");
        companion_action(&core, None, 0, &resume, &json!({"action": "play", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        assert!(calls.lock().unwrap().iter().any(|call| call == "play:player-2:4"), "the current session's Return was discarded");
        // The held pause names the session that returned.
        let pauses = |calls: &Arc<Mutex<Vec<String>>>| calls.lock().unwrap().iter().filter(|call| *call == "pause:player-2:4").count();
        let delivered = pauses(&calls);
        companion_action(&core, None, 0, &held, &json!({"action": "pause", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        assert_eq!(pauses(&calls), delivered, "a pause held past its reading session's Return was delivered");
        // The next press numbers reading 2; its pause is delivered.
        act(&core, None, 0, &json!({"action": "pause", "player": "player-2", "navigation": 4, "reading": 2})).unwrap();
        assert_eq!(pauses(&calls), delivered + 1, "the next press's pause was refused");
    }

    /// The library entry, not only the player, bounds a Return: the entry is
    /// deleted and re-created, and its fresh report carries the next deletion
    /// generation. A Return captured from the deleted entry is refused against
    /// the re-created entry's report.
    #[test]
    fn a_return_captured_from_a_deleted_entry_cannot_resume_its_replacement() {
        let (mut core, digest) = seeded("held-entry");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let calls = capture.calls.clone();
        let videos = capture.videos.clone();
        core.svc.browser = Box::new(capture);
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "navigation": 4}))).unwrap();
        act(&core, None, 0, &json!({"action": "pause", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        act(&core, None, 0, &json!({"action": "mode", "page": "page-a", "seq": 1, "panel": true, "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        let held = core.svc.browser.companion_binding("player-2");
        // The entry is deleted and re-created; the new entry's report carries
        // the next generation.
        *videos.lock().unwrap().entry(KEY.to_string()).or_default() += 1;
        sent(&core, None, Some(PAGE), &raw(&digest, json!({"player": "player-2", "navigation": 4}))).unwrap();
        companion_action(&core, None, 0, &held, &json!({"action": "play", "player": "player-2", "navigation": 4, "reading": 1})).unwrap();
        assert!(!calls.lock().unwrap().iter().any(|call| call.starts_with("play:")), "a Return captured from the deleted entry resumed the re-created one");
    }

    /// A report resolved before its library entry was deleted may not restore
    /// that entry's cue or opener. The deletion can land while the report is
    /// still resolving its text, or while it waits for the companion slot;
    /// both orderings deliver nothing and answer the deletion.
    #[test]
    fn a_report_resolved_before_its_video_was_deleted_is_refused_after_it() {
        for ordering in ["lookups", "slot"] {
            let (mut core, digest) = seeded(&format!("deleted-{ordering}"));
            let mut capture = Capture::default();
            capture.subtitle = Arc::new(Mutex::new(false));
            let reports = capture.reports.clone();
            if ordering == "lookups" {
                *capture.delete_on_second_read.lock().unwrap() = true;
            } else {
                *capture.delete_video_on_mutation.lock().unwrap() = true;
            }
            core.svc.browser = Box::new(capture);
            let denied = sent(&core, None, Some(PAGE), &raw(&digest, json!({}))).unwrap_err();
            assert_eq!((denied.status, denied.error.as_str()), (410, "video_deleted"), "{ordering}: a report resolved before the deletion was served");
            assert!(reports.lock().unwrap().is_empty(), "{ordering}: the deleted entry's cue or opener was restored");
        }
    }

    #[test]
    fn a_deleted_video_hides_the_companion_instead_of_erroring() {
        let (mut core, digest) = seeded("deleted");
        let mut capture = Capture::default();
        capture.subtitle = Arc::new(Mutex::new(false));
        let hides = capture.hides.clone();
        core.svc.browser = Box::new(capture);
        // The served video has a companion band.
        assert_eq!(sent(&core, None, None, &raw(&digest, json!({}))).unwrap()["active"], true);
        // Its library entry is deleted; the page's next lifecycle report names
        // the same video, and 410 from the job lookup is absence: the companion
        // is hidden (the companion dismisses its reader and drops the resume).
        core.store.begin_delete(KEY, "delete-token").unwrap();
        let gone = sent(&core, None, None, &raw(&digest, json!({"cue_seq": null}))).unwrap();
        assert_eq!(gone, json!({"companion": true, "overlay_subtitles": true, "active": false}));
        assert_eq!(*hides.lock().unwrap(), 1);
    }
}
