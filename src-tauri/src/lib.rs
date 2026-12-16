//! video-translate-overlay backend: Tauri commands P1-P11 (also over HTTP, `web`), the background job
//! pipeline (download → write on device → translate with Gemini → notify),
//! and the device services those need.

pub mod api;
pub mod account;
#[cfg(windows)]
pub mod account_secrets;
#[cfg(all(feature = "app", target_os = "android"))]
pub mod android;
#[cfg(feature = "app")]
pub mod app;
pub mod audio;
pub mod bridge;
pub mod commands;
pub mod companion;
pub mod db;
pub mod decision;
// MPEG-TS everywhere; every other format off Windows.
mod decode;
pub mod explanation;
pub mod gemini;
pub mod google_auth;
pub mod google_desktop;
mod google_registration;
pub mod http;
pub mod media;
mod morphology;
pub mod pipeline;
pub mod sentences;
pub mod summary;
mod recommendations;
#[cfg(feature = "tools")]
pub use recommendations::evaluate as evaluate_recommendation_holdout;
mod youtube_data;
pub mod platform;
pub mod screens;
pub mod stitch;
pub mod store;
mod library_scope;
pub mod sync;
mod sync_tls;
mod sync_channel;
mod sync_discovery;
mod sync_runtime;
pub mod updates;
pub mod web;
#[cfg(feature = "whisper")]
pub mod whisper;
pub mod youtube;

pub const PRIVACY_POLICY_URL: &str = "https://littlebitai.github.io/video-translate-overlay-2/privacy.html";

use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

/// A piece of written speech, timed from the start of the PCM handed to the model.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
    /// The segment's words in order, timed the same way, when the model gives
    /// them; their texts joined are `text`. Empty: the segment is one unit.
    pub words: Vec<Word>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Word {
    pub start_ms: i64,
    pub end_ms: i64,
    /// With the whitespace that comes before it.
    pub text: String,
}

/// The on-device speech model (whisper.cpp in the app).
pub trait Transcriber: Send + Sync {
    /// Makes sure the model file is on this device under `data_dir`, fetching it
    /// if not; returns whether it had to be fetched. `progress` gets 0.0..=1.0.
    fn prepare(&self, _data_dir: &std::path::Path, _progress: &mut dyn FnMut(f32)) -> Result<bool, String> {
        Ok(false)
    }
    /// Whether `prepare` would fetch the model, known before it connects.
    fn needs_fetch(&self) -> bool {
        false
    }
    /// `pcm` is 16 kHz mono; `progress` receives 0.0..=1.0 as the model works.
    /// Loads the model into memory ahead of the first [`Transcriber::transcribe`].
    fn load(&self) -> Result<(), String> {
        Ok(())
    }
    fn transcribe(&self, pcm: &[f32], progress: &mut dyn FnMut(f32)) -> Result<Vec<Segment>, String>;
    /// Text that tells the model what the talk is about (its title), for the
    /// windows transcribed after it; `None` clears it.
    fn set_hint(&self, _hint: Option<&str>) {}
    /// Frees the loaded model (memory, and on a GPU its video memory); the
    /// next [`Transcriber::load`] reads it again.
    fn unload(&self) {}
    /// The language the model heard, when it knows.
    fn language(&self) -> Option<String> {
        None
    }
}

/// The device's secure store for API keys.
pub trait KeyStore: Send + Sync {
    fn get(&self) -> Result<Option<String>, String>;
    fn set(&self, key: &str) -> Result<(), String>;
    fn delete(&self) -> Result<(), String>;
    fn youtube(&self) -> Option<Box<dyn KeyStore>> { None }
}

/// The identities a companion mutation belongs to, captured when the invoking
/// report was accepted. The companion re-reads each one at the slot, after any
/// wait, and discards a mutation whose owner has been replaced: another site
/// document, another account, another player session in the same document, or
/// a library entry that was deleted after its text was resolved. `None` fields
/// are not checked: the browser host has no site document, an app-driven
/// retire has no player, and a report without a ticket has no account.
#[derive(Clone, Copy, Debug, Default)]
pub struct CompanionOwner<'a> {
    pub document: Option<u64>,
    pub account: Option<u64>,
    /// The player that sent the report: its id and the page's navigation
    /// generation. A page can replace its video element without a navigation,
    /// so a delayed mutation from the old player may not close or prepare the
    /// replacement player's reader.
    pub player: Option<(&'a str, u64)>,
    /// The library entry the report resolved, with its deletion generation at
    /// the report's entry. Deleting the entry advances it, so a report resolved
    /// before the deletion cannot restore the deleted entry's cue or opener.
    pub video: Option<(&'a str, u64)>,
}

/// One mode update from the app-owned companion (P28): its layout and gesture
/// state, the player that gesture or reader belongs to, the companion page
/// instance that sent it with that page's own sequence number, and the
/// companion document that was current when the command was invoked. P28
/// workers run independently, so an update older than the one already applied —
/// a release held behind a newer press, a band update behind the reader
/// opening — must not change the slot; neither may an update from a page
/// document the app replaced. A reloaded companion page is such a document:
/// its first update is new, and the departed page's delayed updates are stale.
#[derive(Clone, Copy, Debug)]
pub struct CompanionMode<'a> {
    pub panel: bool,
    pub pressed: bool,
    pub player: Option<(&'a str, u64)>,
    pub seq: u64,
    pub page: &'a str,
    pub document: u64,
    /// The reading session the press or reader that sent this update belongs
    /// to, as the companion page counts them for that player. A claim names
    /// the session it opens, so a press pause that reached the slot before its
    /// claim is that session's, and a pause or Return from an earlier session
    /// is stale once a later one has been claimed.
    pub reading: u64,
}

/// A pause/play the companion asks the site's player for (P28), bound to the
/// account, companion page document, reading session and library entry that
/// were current when the command was invoked. A Return that waits behind a
/// sign-out, a navigation, a page reload, a replaced player, an advertisement
/// transition, a later selection on the same player or the entry's deletion is
/// discarded instead of starting playback.
#[derive(Clone, Copy, Debug)]
pub struct CompanionPlayback<'a> {
    pub action: &'a str,
    pub player: &'a str,
    pub navigation: u64,
    pub account: Option<u64>,
    pub document: u64,
    /// The player's advertisement-transition generation at the command's
    /// entry: it advances whenever an accepted report shows an advertisement
    /// starting or ending, so a Return held across that transition — even one
    /// that ended before delivery — is discarded.
    pub session: u64,
    /// The reading session the pause or Return belongs to, as the companion
    /// page counted it when the gesture started. A pause may be the first
    /// message of its session and starts it; a play only continues the session
    /// the slot already holds, so a later press on the same player replaces
    /// the session an earlier Return was captured from.
    pub reading: u64,
    /// The companion page instance that issued the command. Its number restarts
    /// with the page, so the site's acknowledgement carries this identity too: a
    /// report held from the previous document names the previous page, even when
    /// it reuses the reading number the current page just started.
    pub page: Option<&'a str>,
    /// The library entry the player's saved report belonged to at the
    /// command's entry, with its deletion generation. A deletion advances the
    /// generation, so a command captured from the deleted entry cannot act on
    /// a re-created entry's fresh report.
    pub video: Option<(&'a str, u64)>,
}

/// The companion-player facts a P28 command captured when it was invoked,
/// before its worker was dispatched: the player's advertisement-transition
/// generation and the library entry its saved report belonged to. The slot
/// re-checks them when the worker runs, so a command that waited through an
/// advertisement, a deletion or a re-created entry's fresh report cannot act
/// on the wrong one.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CompanionBinding {
    pub session: u64,
    pub video: Option<(String, u64)>,
}

/// The in-app webview that shows video sites.
pub trait Browser: Send + Sync {
    /// Physical client edges, or None when Watch leaves the viewport.
    fn stage_bounds(&self, _account: u64, _page: &str, _sequence: u64, _bounds: Option<[u32; 4]>) -> Result<(), String> { Ok(()) }

    fn refresh_library(&self) -> Result<(), String> { Ok(()) }
    fn invalidate_account(&self, _generation: u64) -> Result<(), String> { Ok(()) }
    fn open_download(&self, _url: &str) -> Result<(), String> { Err("external downloads are unavailable".into()) }
    fn open_privacy_policy(&self) -> Result<(), String> { self.open_download(PRIVACY_POLICY_URL) }
    /// Drops cached subtitles in open views before permanent cleanup starts.
    fn invalidate_video(&self, _key: &str) -> Result<(), String> { Ok(()) }
    /// The deletion generation of a library entry. `invalidate_video` advances
    /// it when the entry is removed; a report that read it before the removal
    /// carries the old generation and is discarded after it.
    fn video_generation(&self, _key: &str) -> u64 {
        0
    }
    /// Shows `url`; `overlay` attaches the overlay script (never on Google's sign-in pages).
    fn navigate(&self, url: &str, overlay: bool) -> Result<(), String>;
    /// Deletes cookies and site storage.
    fn clear_site_data(&self) -> Result<(), String>;
    /// Whether the person confirmed this page/video pair for the site webview's
    /// current document. P27 accepts a YouTube player for another subject page
    /// only with it.
    fn video_granted(&self, _caller: &str, _video_key: &str) -> bool {
        false
    }
    /// The site webview's current document generation. Every new document —
    /// reload, link, redirect or history navigation — advances it, as does
    /// `navigate`; a same-document navigation (fragment, pushState) keeps it.
    fn document_generation(&self) -> u64 {
        0
    }
    /// Records the person's answer for `document`, the generation that was
    /// current when the dialog opened, and only while that document is still
    /// current: an answer that arrives after the document that asked has gone
    /// grants nothing. True when the pair is now confirmed.
    fn grant_video_if_current(&self, _caller: &str, _video_key: &str, _document: u64) -> bool {
        false
    }
    /// The site webview started loading a new document: the answer belonged to
    /// the document that is going away, so the next one must earn its own, and
    /// a confirmation still waiting in its dialog is no longer answerable for
    /// the document that asked.
    fn forget_video_grant(&self) {}
    /// Asks the person whether this external page may show this YouTube
    /// video's companion; `title` is the stored video's title. False when
    /// declined or when this host has no app-owned UI to ask in. `caller` is
    /// the webview's own address, never a page-supplied one.
    fn confirm_embedded(&self, _caller: &str, _page_url: &str, _title: &str) -> bool {
        false
    }
    /// P27: shows the page's resolved subtitle band and reader in the app-owned
    /// companion over the site window. `owner` carries the document, account,
    /// player session and library entry the report was accepted for; a
    /// mutation whose owner has been replaced by the time it reaches the
    /// companion is discarded, so a late report never lands on the next
    /// document's, account's or player's reader, or restores a deleted entry.
    /// False when the page must keep drawing its own subtitles (no companion
    /// on this platform, or it could not be made).
    fn companion_report(&self, _owner: CompanionOwner<'_>, _report: &serde_json::Value) -> Result<bool, String> {
        Ok(true)
    }
    /// Nothing on this page should stay in the companion (no subtitle, a replaced version).
    /// `owner` as for [`Browser::companion_report`]; a hide from another player
    /// may not close the player the page now shows. True when a companion is up.
    fn companion_hide(&self, _owner: CompanionOwner<'_>) -> bool {
        false
    }
    /// A site load finished. Its document may retire the companion an earlier
    /// document left, but not a reader this document opened during its own
    /// load; a worker whose document has since been replaced retires nothing.
    fn companion_load_finished(&self, _document: u64) {}
    /// The companion's page finished loading and can be given reports.
    fn companion_ready(&self) {}
    /// A companion page started loading: the page that loads next owns the
    /// slot's mode identity, and commands captured from the previous document
    /// are stale. Called from the page-load callback on the UI thread while a
    /// reporting worker may hold the slot and wait for a window query on that
    /// same thread, so this only advances a generation it does not take the
    /// slot to change; the slot drops the departed page's identity when it next
    /// observes the generation.
    fn companion_page_started(&self) {}
    fn main_page_started(&self) {}
    fn main_document(&self) -> u64 { 0 }
    fn study_action(&self, _main: bool, _account: Option<u64>, _document: u64, _binding: &CompanionBinding, _raw: &serde_json::Value) -> bool { false }
    /// The companion document generation current when a P28 command was
    /// invoked; the command carries it back to the slot.
    fn companion_document(&self) -> u64 {
        0
    }
    /// The companion-player facts of `player` at the command's entry: its
    /// advertisement-transition generation and the library entry its saved
    /// report belonged to, read as one pair so a command cannot capture half of
    /// one report and half of its replacement. The app's implementation keeps
    /// the pair beside the slot, written when the slot accepts the report and
    /// read when the command arrives, so the capture never waits for the slot
    /// on the UI thread.
    fn companion_binding(&self, _player: &str) -> CompanionBinding {
        CompanionBinding::default()
    }
    /// The companion's own layout and gesture state: the reader covers the
    /// video (`panel`) or only the band, a right-drag press is in progress
    /// (`pressed`), and `player` is the session that gesture or reader belongs
    /// to. The claim travels on the companion's own channel, so it can arrive
    /// after a report from the player the page replaced: the slot refuses
    /// another player's report while the claim is active and restores the
    /// claimed player's report and ownership if the delayed report took the
    /// slot first. `seq` and `page` order updates from one companion page and
    /// `document` rejects an update from a page the app replaced.
    fn companion_mode(&self, _mode: CompanionMode<'_>) {}
    /// The companion asks the page's own player to pause or play, for the player
    /// identity it captured; the page never gets a general playback command.
    /// The request is discarded unless its companion document, account and
    /// player are still the slot's.
    fn companion_playback(&self, _playback: CompanionPlayback<'_>) {}
    /// Drops the companion when its page or window goes away. `owner` as for
    /// [`Browser::companion_report`]; an owner with no player is an app-driven
    /// navigation, which retires regardless of what replaces it.
    fn companion_retire(&self, _owner: CompanionOwner<'_>) {}
}

/// The notification shade.
pub trait Notifier: Send + Sync {
    fn register_sync(&self, _owner: &str) -> Result<(), String> { Ok(()) }
    fn sync_background(&self, _owner: &str, _generation: u64, _enabled: bool) -> Result<bool, String> { Ok(true) }
    /// The ongoing notice of a running job: `shown`, `updated` or `hidden`.
    fn ongoing(&self, job_id: &str, state: &str, title: &str, percent: i64);
    /// Called when 영상감지 is pressed, before the media check, while the app is
    /// still on screen: Android lets a foreground service start only then (R6). An
    /// error refuses the job. The `ongoing` `shown` that follows a created job
    /// only updates it; `hidden` lets it go when the job is refused instead.
    fn hold(&self, _job_id: &str, _title: &str) -> Result<(), String> {
        Ok(())
    }
    /// The notice that subtitles are ready; tapping it opens `url`.
    fn ready(&self, job_id: &str, text: &str, url: &str);
}

/// Finds the audio stream of a YouTube page.
pub trait AudioExtractor: Send + Sync {
    fn audio_url(&self, page_url: &str) -> Result<String, media::Refusal>;
}

pub struct Services {
    pub keystore: Box<dyn KeyStore>,
    pub browser: Box<dyn Browser>,
    pub notifier: Box<dyn Notifier>,
    pub transcriber: Box<dyn Transcriber>,
    pub extractor: Box<dyn AudioExtractor>,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub data_dir: PathBuf,
    pub gemini_base_url: String,
    /// Lets media come from this device (the contract host's media server only).
    pub allow_loopback_media: bool,
}

pub const GEMINI_BASE_URL: &str = "https://generativelanguage.googleapis.com";

/// Everything the commands and the worker share.
pub struct Core {
    pub(crate) sync: sync_runtime::StatusStore,
    pub account: account::Manager,
    pub updates: updates::Checker,
    pub cfg: Config,
    pub store: store::Store,
    pub svc: Services,
    wake: (Mutex<bool>, Condvar),
    /// Held while P6 checks for existing jobs and creates one.
    pub(crate) create_lock: Mutex<()>,
    pub(crate) running: Running,
}

/// What only this process knows about the job being started or run; a restart forgets it.
#[derive(Default)]
pub(crate) struct Running {
    /// The source P6 just probed for this job, handed to its first download attempt.
    pub(crate) probed: Mutex<Option<(String, media::Source)>>,
    /// The job whose download stage is fetching the speech model right now.
    pub(crate) preparing_model: Mutex<Option<String>>,
    pub(crate) recommendations: Mutex<std::collections::BTreeSet<(PathBuf, String)>>,
}

impl Core {
    /// Opens the data folder with no worker: nothing runs a job until the
    /// caller does. A tool that runs one named job itself
    /// (`examples/remake_saved.rs`) opens this, so no job it did not name,
    /// in the data folder or an account library below it, is run or paid for.
    pub fn open(cfg: Config, svc: Services) -> Result<Arc<Core>, String> {
        std::fs::create_dir_all(cfg.data_dir.join("audio")).map_err(|e| format!("data folder: {e}"))?;
        let store = store::Store::open(&cfg.data_dir.join("app.sqlite3"))?;
        let account = account::Manager::new(cfg.data_dir.clone());
        Ok(Arc::new(Core { cfg, store, svc, account, sync: Default::default(), updates: updates::Checker::default(), wake: (Mutex::new(false), Condvar::new()), create_lock: Mutex::new(()), running: Running::default() }))
    }

    /// Opens the data folder and starts the worker, which first resumes unfinished jobs.
    pub fn start(cfg: Config, svc: Services) -> Result<Arc<Core>, String> {
        let core = Self::open(cfg, svc)?;
        let worker = core.clone();
        std::thread::Builder::new().name("jobs".into()).spawn(move || pipeline::run_worker(worker)).map_err(|e| e.to_string())?;
        Ok(core)
    }

    pub fn wake_worker(&self) {
        *self.wake.0.lock().unwrap() = true;
        self.wake.1.notify_all();
    }

    pub(crate) fn wait_for_work(&self, timeout: Duration) {
        let mut woken = self.wake.0.lock().unwrap();
        if !*woken {
            woken = self.wake.1.wait_timeout(woken, timeout).unwrap().0;
        }
        *woken = false;
    }
}

const DIAGNOSTIC_LIMIT: u64 = 512 << 10;
static DIAGNOSTICS: Mutex<Option<PathBuf>> = Mutex::new(None);

pub fn init_diagnostics(data_dir: &std::path::Path) -> Result<(), String> {
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    std::fs::OpenOptions::new().create(true).append(true).open(data_dir.join("diagnostics.log")).map_err(|e| e.to_string())?;
    *DIAGNOSTICS.lock().unwrap_or_else(|p| p.into_inner()) = Some(data_dir.join("diagnostics.log"));
    log("diagnostics initialized");
    Ok(())
}

pub(crate) fn redact(msg: &str) -> String {
    let mut out = msg.to_string();
    let mut at = 0;
    while let Some(i) = out[at..].find("AIza").map(|i| at + i) {
        let end = i + out[i..].bytes().take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')).count();
        if end - i >= 14 {
            out.replace_range(i..end, "[redacted]");
            at = i + 10;
        } else { at = end; }
    }
    // Vertex AI Express Mode keys start with `AQ.` and carry dots; a token is
    // scrubbed when it is long enough to be a key (14 bytes or more).
    let mut at = 0;
    while let Some(i) = out[at..].find("AQ.").map(|i| at + i) {
        let end = i + out[i..].bytes().take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')).count();
        if end - i >= 14 {
            out.replace_range(i..end, "[redacted]");
            at = i + 10;
        } else { at = end; }
    }
    // A key in a URL query string (`?key=…`) is a secret even when it does not
    // have either key shape.
    let mut at = 0;
    while let Some(i) = out[at..].find("key=").map(|i| at + i) {
        let start = i + 4;
        let end = start + out[start..].bytes().take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'~' | b'%' | b'+')).count();
        if end > start {
            out.replace_range(start..end, "[redacted]");
            at = start + 10;
        } else { at = start; }
    }
    let mut at = 0;
    while let Some(i) = out[at..].to_ascii_lowercase().find("x-goog-api-key").map(|i| at + i) {
        let start = i + "x-goog-api-key".len();
        // Drop the rest of the line too: debug/JSON escaping must not hide a value.
        let end = start + out[start..].find(['\r', '\n']).unwrap_or(out.len() - start);
        out.replace_range(start..end, ": [redacted]");
        at = start + ": [redacted]".len();
    }
    out
}

fn append_diagnostic(path: &std::path::Path, line: &str) -> std::io::Result<()> {
    use std::io::Write;
    if std::fs::metadata(path).map_or(0, |m| m.len()) + line.len() as u64 > DIAGNOSTIC_LIMIT {
        let backup = path.with_extension("log.1");
        match std::fs::remove_file(&backup) {
            Ok(()) => {},
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
            Err(e) => return Err(e),
        }
        if path.is_file() { std::fs::rename(path, backup)?; }
    }
    std::fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(line.as_bytes())
}

pub fn log(msg: impl AsRef<str>) {
    let mut msg = redact(msg.as_ref());
    // Redact before truncation, so cutting a key cannot leave its prefix exposed.
    if msg.len() > 16 << 10 {
        let mut end = 16 << 10;
        while !msg.is_char_boundary(end) { end -= 1; }
        msg.truncate(end);
    }
    let line = format!("[{}] [vto] {}\n", time::OffsetDateTime::now_utc(), msg.replace(['\r', '\n'], " "));
    eprint!("{line}");
    if let Some(path) = DIAGNOSTICS.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
        let _ = append_diagnostic(path, &line);
    }
    // An app's stderr goes nowhere on Android; logcat (tag `vto`) is where its log is read.
    #[cfg(target_os = "android")]
    {
        #[link(name = "log")]
        extern "C" {
            fn __android_log_write(prio: i32, tag: *const std::ffi::c_char, text: *const std::ffi::c_char) -> i32;
        }
        if let Ok(text) = std::ffi::CString::new(msg.replace('\0', " ")) {
            // 4 = ANDROID_LOG_INFO.
            unsafe { __android_log_write(4, c"vto".as_ptr(), text.as_ptr()) };
        }
    }
}

#[cfg(test)]
#[path = "diagnostics_tests.rs"]
mod diagnostics_tests;
