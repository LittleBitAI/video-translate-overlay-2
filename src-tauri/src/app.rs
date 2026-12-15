//! The app: its screens ("main": S1 `/` and S2 `/preferences`, built into `dist/`), the in-app browser ("site") with
//! the overlay injected into every page, OS notifications, and whisper.cpp.
//! Built with `--features app`; the contract host is the test-only twin.
//! A library module, because Android loads the app as a shared library;
//! `main.rs` calls [`run`] on the desktop.

use crate as vto;
use crate::{commands, whisper::Whisper, youtube, Browser, CompanionBinding, CompanionMode, CompanionOwner, CompanionPlayback, Config, Core, Notifier, Services};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use tauri::{AppHandle, Manager, Runtime, WebviewUrl, WindowEvent, Wry};
use tauri_plugin_notification::NotificationExt;

/// The companion webview's label inside the main window.
const COMPANION: &str = "companion";

/// Everything the app knows about the app-owned companion over the site child.
/// `webview` is `None` until the first report asks for one; `failed` means it
/// could not be made, and the page keeps drawing its own subtitles.
#[derive(Default)]
struct CompanionSlot {
    // The main window owns one site and one companion. Navigation and
    // placement share this lock so an old measurement cannot reveal a new page.
    stage: Option<[u32; 4]>,
    #[cfg(windows)]
    stage_fullscreen: bool,
    stage_sequence: u64,
    stage_page: Option<String>,
    stage_key: Option<String>,
    /// The companion child above the Windows site child.
    #[cfg(windows)]
    webview: Option<tauri::Webview<Wry>>,
    /// Android: the app-owned companion WebView exists (the native side holds
    /// it; the reader is shown by evaluating into it).
    #[cfg(target_os = "android")]
    surface: bool,
    ready: bool,
    failed: bool,
    panel: bool,
    last: Option<serde_json::Value>,
    /// The site-document generation that last put something in the slot. A
    /// finished load may retire the slot only when another document owns it,
    /// and a report may deliver only while its own document is current.
    owner: Option<u64>,
    /// The account generation the saved report belongs to. An account change
    /// retires the cache and every pending mutation for the old generation.
    account: Option<u64>,
    /// The player that produced the saved report: its id and the page's
    /// navigation generation. A page can replace its video element without a
    /// navigation, and the replacement's reader is not the old player's to
    /// close.
    player: Option<(String, u64)>,
    /// The player the companion's own gesture or open reader belongs to, as
    /// the companion reports it on P28. The companion opens its reader locally
    /// before this claim reaches the slot, so the claim protects the gesture
    /// and the reader from a delayed report of the player the page replaced.
    interaction: Option<(String, u64)>,
    /// The last accepted report of each player, so a claim restores that
    /// player's cue, geometry and ownership rather than only its token: a
    /// delayed report of the replaced player may have become the slot's
    /// current report before the claim landed.
    reports: HashMap<String, SavedReport>,
    /// The companion document generation this slot's mode identity belongs to.
    /// The generation itself is an atomic beside the slot, advanced by the
    /// page-load callback without taking the slot; the next slot entry that
    /// observes a newer generation drops the departed page's identity.
    mode_document: u64,
    main_document: u64,
    main_page: Option<String>,
    main_seq: u64,
    reader_open: bool,
    // A press holds the served cue until its trusted release. A transfer changes
    // the playback owner without issuing a second pause.
    press: Option<serde_json::Value>,
    reading_owner: Option<(bool, String, u64)>,
    reading_clock: u64,
    /// The reading-session generation of each player: it advances when an
    /// accepted report shows an advertisement starting or ending, so a queued
    /// pause/play captured before the transition cannot act after it.
    sessions: HashMap<String, u64>,
    /// The reading session each player's newest companion gesture started, as
    /// the companion page counts them for that player. A press pause may reach
    /// the slot before its claim and starts the session it names; a play only
    /// continues the session the slot already holds, so a Return held across a
    /// later press on the same player is stale.
    readings: HashMap<String, u64>,
    /// The reading session each player's last accepted Return closed. Pause
    /// and Return travel through independent workers, so a held press pause can
    /// arrive after its reading session has already returned; it may not stop
    /// the playback that Return started. The next press numbers its own
    /// session and is not affected.
    returned: HashMap<String, u64>,
    /// The companion page instance and the last sequence number applied. P28
    /// workers run independently; a held press, release or panel update must
    /// not resurrect a released claim, shrink an open reader back to the band
    /// or take focus away from a gesture.
    mode_page: Option<String>,
    mode_seq: u64,
    /// Player sessions that retired. Their reports may still be in flight, so
    /// a mutation from them may not act on the slot. A player that merely lost
    /// the slot to another reporter is not retired: a lecture page's own
    /// overlay and an embedded player's reports can alternate under the same
    /// document, and both stay live.
    closed: HashSet<String>,
    /// The library entry the saved report resolved, with its deletion
    /// generation. A deletion drops the cache and every pending mutation for
    /// the old generation.
    video: Option<(String, u64)>,
    /// The deletion generation of each library entry removed while this app
    /// ran. Reports read it before resolving their text and are discarded if
    /// it moved, so a deletion that lands mid-report is not undone by it.
    videos: HashMap<String, u64>,
}

/// One accepted report kept per player, so a press or reader claim can restore
/// the snapshot of the player it names after a delayed report of the player the
/// page replaced took the slot. The captured ownership travels with it: a
/// claim may only restore a report that is still current for this document,
/// account and library entry.
#[derive(Clone)]
struct SavedReport {
    payload: serde_json::Value,
    document: Option<u64>,
    account: Option<u64>,
    video: Option<(String, u64)>,
    player: (String, u64),
}

impl CompanionSlot {
    fn accept_stage(&mut self, sequence: u64, account: u64, current: Option<u64>) -> bool {
        if sequence <= self.stage_sequence || current != Some(account) { return false; }
        self.stage_sequence = sequence;
        true
    }

    // Reading the saved URL is needed only for a visible page without a matching live child.
    fn allow_stage(&self, page: &str, visible: bool,
        saved: impl FnOnce() -> Result<Option<String>, String>) -> Result<bool, String> {
        Ok(!visible || self.stage_page.as_deref() == Some(page) || saved()?.as_deref() == Some(page))
    }

    fn detach_stage(&mut self) {
        self.clear();
        self.stage = None;
        self.stage_page = None;
        self.stage_key = None;
        // Keep the sequence watermark across child replacement.
    }

    /// Drops a webview whose window has gone (or whose calls fail): the next
    /// report makes a new one if the main window still exists. The
    /// next page's mode updates start over with its own identity and sequence.
    fn drop_webview(&mut self) {
        #[cfg(windows)]
        {
            self.webview = None;
        }
        #[cfg(target_os = "android")]
        {
            self.surface = false;
        }
        self.ready = false;
        self.mode_page = None;
        self.mode_seq = 0;
        // The page that owned any gesture or reader is gone with it.
        self.panel = false;
        self.interaction = None;
    }

    /// Forgets the saved report and the ownership it carried; the webview (if
    /// any) stays for the next report.
    fn clear(&mut self) {
        self.press = None;
        self.reader_open = false;
        self.reading_owner = None;
        self.last = None;
        self.panel = false;
        self.owner = None;
        self.account = None;
        self.player = None;
        self.interaction = None;
        self.reports.clear();
        self.sessions.clear();
        self.readings.clear();
        self.returned.clear();
        self.video = None;
        // The companion page survives a slot clear, so its page identity and
        // sequence stay: a claim queued before the clear must not be accepted
        // as newer than what the page has since sent.
    }

    /// Gives the surface back to the page while keeping each player's playback
    /// authorization: the page sends a Return and then the closed-mode update,
    /// and the two messages run on independent workers. A closed-mode update
    /// that reaches the slot first must not discard the Return it follows; the
    /// session ends at the slot when the Return is gated, or when the account,
    /// document, entry or player it belongs to is replaced (those paths still
    /// clear the whole slot). The companion page survives, so its identity and
    /// sequence stay, as after a clear.
    #[cfg(any(test, target_os = "android"))]
    fn clear_surface(&mut self) {
        self.last = None;
        self.panel = false;
        self.owner = None;
        self.account = None;
        self.player = None;
        self.interaction = None;
        self.video = None;
    }

    fn video_generation(&self, key: &str) -> u64 {
        self.videos.get(key).copied().unwrap_or(0)
    }

    /// Advances the entry's deletion generation and drops the saved report
    /// when it was that entry's. Returns whether a saved report was dropped,
    /// so the caller hides the companion it belonged to.
    fn invalidate_video(&mut self, key: &str) -> bool {
        let next = self.video_generation(key).wrapping_add(1);
        self.videos.insert(key.to_string(), next);
        let saved = self.video.as_ref().is_some_and(|(shown, _)| shown == key);
        if saved {
            self.clear();
        }
        saved
    }

    /// Whether a report's captured entry generation still matches: a deletion
    /// that completed after the report resolved makes its cue, opener or
    /// prepare stale.
    fn video_is_current(&self, video: Option<(&str, u64)>) -> bool {
        video.is_none_or(|(key, generation)| self.video_generation(key) == generation)
    }

    fn saved_player(&self) -> Option<(&str, u64)> {
        self.player.as_ref().map(|(player, navigation)| (player.as_str(), *navigation))
    }

    /// Whether a report's player session has been left behind: its overlay
    /// retired, or a newer player took the slot. A superseded player's delayed
    /// report may still be in flight.
    fn player_is_closed(&self, player: Option<(&str, u64)>) -> bool {
        player.is_some_and(|(player, _)| self.closed.contains(player))
    }

    /// Remembers a player session that retired and will not report again.
    fn close_player(&mut self, player: Option<(&str, u64)>) {
        if let Some((player, _)) = player {
            self.closed.insert(player.to_string());
        }
    }

    /// Records the player an accepted report belongs to. The previous player
    /// is not closed: a lecture page's own overlay and an embedded player can
    /// alternate reports, and only an explicit retirement proves one is gone.
    #[cfg(test)]
    fn set_player(&mut self, player: Option<(String, u64)>) {
        self.player = player;
    }

    /// Records a retirement and decides whether it may clear the slot. The
    /// player is gone either way; only the retirement of the player the slot
    /// shows may close the displayed reader. A claim for the retired player is
    /// dropped with it: it can no longer be the subject of a gesture or reader.
    /// Returns true when the retirement may clear the slot.
    fn take_retirement(&mut self, player: Option<(&str, u64)>) -> bool {
        self.close_player(player);
        if player.is_some_and(|(player, _)| self.interaction.as_ref().is_some_and(|(interaction, _)| interaction == player)) {
            self.interaction = None;
        }
        session_matches(self.saved_player(), player)
    }

    /// Records an accepted report as the slot's current one and keeps the
    /// player's own snapshot for a later claim: the payload and the ownership
    /// it was accepted under. An advertisement starting or ending on that
    /// player advances its reading-session generation, so a pause/play queued
    /// before the transition — even one that ended before delivery — cannot act
    /// after it.
    fn accept(&mut self, owner: CompanionOwner<'_>, report: serde_json::Value) {
        let Some((player, navigation)) = owner.player else { return };
        let ad = report["ad"].as_bool().unwrap_or(false);
        if self.reports.get(player).is_some_and(|saved| saved.payload["ad"].as_bool().unwrap_or(false) != ad) {
            let next = self.session_generation(player).wrapping_add(1);
            self.sessions.insert(player.to_string(), next);
        }
        let video = owner.video.map(|(key, generation)| (key.to_string(), generation));
        self.reports.insert(player.to_string(), SavedReport {
            payload: report.clone(),
            document: owner.document,
            account: owner.account,
            video: video.clone(),
            player: (player.to_string(), navigation),
        });
        self.last = Some(report);
        self.owner = owner.document;
        self.account = owner.account;
        self.player = Some((player.to_string(), navigation));
        self.video = video;
    }

    /// The reading-session generation of a player: 0 until an advertisement
    /// transition has been recorded for it.
    fn session_generation(&self, player: &str) -> u64 {
        self.sessions.get(player).copied().unwrap_or(0)
    }

    /// The reading session of a player: 0 until the companion has pressed a
    /// cue or claimed its reader on that player.
    fn reading_generation(&self, player: &str) -> u64 {
        self.readings.get(player).copied().unwrap_or(0)
    }

    /// The reading session a player's last accepted Return closed: 0 until one
    /// has.
    fn returned_generation(&self, player: &str) -> u64 {
        self.returned.get(player).copied().unwrap_or(0)
    }

    /// The library entry a player's saved report belonged to, with its
    /// deletion generation: the same binding a queued pause/play captures.
    fn saved_player_video(&self, player: &str) -> Option<(&str, u64)> {
        self.reports.get(player)?.video.as_ref().map(|(key, generation)| (key.as_str(), *generation))
    }

    /// The reading session a queued pause/play belongs to: the player's
    /// accepted report, with the navigation it was playing and whether an
    /// advertisement is showing. Another reporter taking the slot does not
    /// remove it — the press claim restores that player and its pause must be
    /// delivered — so this is looked up by the player, not the slot's current
    /// one.
    fn playback_session(&self, player: &str) -> Option<PlaybackSession<'_>> {
        let saved = self.reports.get(player)?;
        Some(PlaybackSession {
            document: saved.document,
            account: saved.account,
            video: self.saved_player_video(player),
            navigation: saved.player.1,
            ad: saved.payload["ad"].as_bool().unwrap_or(false),
            session: self.session_generation(player),
        })
    }

    /// A companion page started loading: the page that loads next owns the
    /// slot's mode identity and sequence, and commands captured from the
    /// previous companion document are stale. The generation itself is atomic
    /// (the page-load callback advances it without the slot); this is called by
    /// the next slot entry, under the slot lock, to drop the departed page's
    /// identity once.
    fn observe_page(&mut self, document: u64) {
        if self.mode_document == document {
            return;
        }
        self.mode_document = document;
        self.mode_page = None;
        self.mode_seq = 0;
        // The gesture and reader lived in the page that is gone; its successor
        // mounts with neither, and the saved report is replayed by its ready.
        // Its reading counter also restarts, so the departed page's sessions
        // may not keep the new page's first press out.
        self.panel = false;
        self.interaction = None;
        self.readings.clear();
        self.returned.clear();
        // The replacement page has not mounted its reader yet: the saved
        // report is replayed by its own ready, not evaluated into a loading
        // document.
        self.ready = false;
    }

    /// Applies a companion mode update. The update must come from the companion
    /// page document the slot is listening to, from the page instance it is
    /// listening to, and be newer than the last one applied: a held release may
    /// not clear a newer press, and a held band update may not shrink the open
    /// reader back to the band. A press or reader claim must name a player
    /// whose saved report is still current for the document, account and
    /// library entry, and that has not retired; the claim then restores that
    /// player's whole snapshot — payload, geometry and ownership — because a
    /// delayed report of the replaced player may have taken them. An obsolete
    /// or unowned update changes neither the layout nor the claim. Returns the
    /// applied panel state.
    fn apply_mode(&mut self, mode: CompanionMode<'_>, document: u64, account: Option<u64>) -> Option<bool> {
        if mode.document != self.mode_document {
            return None;
        }
        match self.mode_page.as_deref() {
            None => self.mode_page = Some(mode.page.to_string()),
            Some(page) if page == mode.page => {}
            Some(_) => return None,
        }
        if mode.seq <= self.mode_seq {
            return None;
        }
        self.mode_seq = mode.seq;
        if mode.panel || mode.pressed {
            let Some((player, _)) = mode.player else { return None; };
            let Some(saved) = self.reports.get(player).cloned() else { return None; };
            let saved_video = saved.video.as_ref().map(|(key, generation)| (key.as_str(), *generation));
            if self.closed.contains(player)
                || !mutation_is_current(saved.document, document)
                || !account_is_current(saved.account, account)
                || !self.video_is_current(saved_video)
            {
                return None;
            }
            self.interaction = Some((player.to_string(), saved.player.1));
            self.last = Some(saved.payload);
            self.owner = saved.document;
            self.account = saved.account;
            self.video = saved.video;
            self.player = Some(saved.player);
            // The claim starts (or repeats) the reading session it names. A
            // held claim from before a newer press cannot lower the newest one.
            if mode.reading > self.reading_generation(player) {
                self.readings.insert(player.to_string(), mode.reading);
            }
        } else {
            self.interaction = None;
        }
        self.panel = mode.panel;
        Some(mode.panel)
    }

    fn saved_video(&self) -> Option<(&str, u64)> {
        self.video.as_ref().map(|(key, generation)| (key.as_str(), *generation))
    }

    /// The saved report's ownership, as the ready replay re-checks it. The
    /// player is not checked: the saved report is the player's own.
    fn saved_owner(&self) -> CompanionOwner<'_> {
        CompanionOwner { document: self.owner, account: self.account, player: None, video: self.saved_video() }
    }
}

/// src/overlay/inject.ts bundled by build.rs.
const OVERLAY_JS: &str = include_str!(concat!(env!("OUT_DIR"), "/overlay/overlay.js"));

type Handle = Arc<OnceLock<AppHandle<Wry>>>;

fn app(h: &Handle) -> Result<&AppHandle<Wry>, String> {
    h.get().ok_or_else(|| "the app is still starting".to_string())
}

/// The native site's label, separate from the local main page.
const SITE: &str = if cfg!(target_os = "ios") { "main" } else { "site" };

/// The person's confirmation for the site webview's current document. The
/// generation advances whenever a new document starts, so a dialog answered
/// after the document that asked has gone records nothing.
#[derive(Default)]
struct Grant {
    document: u64,
    pair: Option<(String, String)>,
}

/// The site child. Its overlay script runs in every frame of every page it
/// loads and keeps the overlay off Google's sign-in pages itself (it puts only
/// a skip button there), so `overlay` needs no switch here.
///
/// The third field is the page/video association a frame player reports under:
/// the page that made the job through this webview. It is dropped on navigation.
/// The last field is the companion page document generation: the page-load
/// callback advances it without the slot, because that callback runs on the UI
/// thread while a reporting worker may hold the slot and wait for a window query
/// on the same thread; the slot observes it under its own lock.
/// The playback turn is held across a command's gate, record and dispatch, so
/// the site page receives scripts in the order the slot accepted them. The
/// other locks are never taken while it is held by the UI thread; only playback
/// workers take it, and they do not hold the slot across a window query.
/// The last field mirrors each player's accepted binding, written when the slot
/// accepts the player's report and read when the companion page's message
/// arrives, so a command's ownership is fixed on the UI thread without waiting
/// for a slot a reporting worker may hold across a window query. The slot
/// remains the authority: a stale mirror only refuses a command.
struct TauriBrowser(Handle, Mutex<CompanionSlot>, Mutex<Grant>, AtomicU64, Mutex<()>, Mutex<HashMap<String, CompanionBinding>>, AtomicU64);

/// Whether a companion mutation accepted for `document` may still happen: the
/// generation is re-read at the mutation point, after any wait for the
/// companion slot, so a mutation whose document has been replaced is
/// discarded. `None` is the browser host, which has no site document.
fn mutation_is_current(document: Option<u64>, current: u64) -> bool {
    document.is_none_or(|document| document == current)
}

/// Whether a finished site load retires the companion. Only the previous
/// document's companion goes: a reader the finished document opened during its
/// own load belongs to that document, and a worker whose document has since
/// been replaced retires nothing (the newer document's own load decides).
fn load_finished_retires(current: u64, finished: u64, owner: Option<u64>) -> bool {
    current == finished && owner != Some(finished)
}

/// Whether a companion mutation's captured account generation may still act: a
/// report that names an account may be delivered only while the app still
/// serves that generation. A report without one (an accountless host) has only
/// the document check; account transitions also clear the native cache.
fn account_is_current(account: Option<u64>, current: Option<u64>) -> bool {
    account.is_none_or(|account| current == Some(account))
}

/// Whether a destructive companion mutation may act on the player the slot
/// shows. A page can replace its `<video>` (and its overlay) without a
/// navigation, so the old overlay's delayed hide or retire must not close the
/// replacement's reader. The player id names the mounted overlay instance; its
/// navigation counter may move within that instance, and that navigation only
/// invalidates the pending resume, so it does not detach the mutation from its
/// own player. A mutation without a player is the app's own navigation, which
/// acts regardless; an empty slot has nothing to protect.
fn session_matches(slot: Option<(&str, u64)>, mutation: Option<(&str, u64)>) -> bool {
    match (slot, mutation) {
        (Some((slot, _)), Some((player, _))) => slot == player,
        _ => true,
    }
}

/// Whether an ordinary report may take the saved slot's player. While the
/// companion itself is interacting with a player — a right-drag press is in
/// progress or its reader is open — only that player may report: the companion
/// opened the reader locally before the slot saw its mode update, so the claim,
/// not the panel flag, is the boundary for its gesture and reader. Otherwise a
/// different player may take over only while the reader is closed: with the
/// reader open, a report from another player is a delayed one from the player
/// the page replaced, and delivering it would make the companion see a player
/// change and dismiss the reader with its draft and pending Return. A
/// first-time delayed report is indistinguishable from a succession by its
/// fields alone, so the open reader is the boundary; once closed, the next
/// player may take over and the displaced one is remembered as closed.
fn takeover_allowed(
    saved: Option<(&str, u64)>,
    incoming: Option<(&str, u64)>,
    interaction: Option<(&str, u64)>,
    panel: bool,
) -> bool {
    if let (Some((interaction, _)), Some((incoming, _))) = (interaction, incoming) {
        return interaction == incoming;
    }
    match (saved, incoming) {
        (Some((saved, _)), Some((incoming, _))) => saved == incoming || !panel,
        _ => true,
    }
}

fn matches_cue(raw: &serde_json::Value, saved: &serde_json::Value) -> bool {
    ["video_key", "subtitle_version_digest", "cue_seq"].iter().all(|k| !saved[*k].is_null() && raw[*k] == saved[*k])
}

fn valid_range(raw: &serde_json::Value, saved: &serde_json::Value) -> bool {
    let (Some(start), Some(end), Some(text)) = (raw["start_utf16"].as_u64(), raw["end_utf16"].as_u64(), saved["cue_text"].as_str()) else { return false };
    let units: Vec<_> = text.encode_utf16().collect();
    start < end && end <= units.len() as u64 &&
        String::from_utf16(&units[start as usize..end as usize]).is_ok_and(|s| !s.trim().is_empty())
}

/// The subtitle box a report names, in CSS pixels, when it has one. `place`
/// sizes the band from it; a report without one hides the band instead of
/// leaving a transparent webview over the page's controls.
fn reported_rect(report: &serde_json::Value) -> Option<crate::companion::Rect> {
    let rect = report["subtitle_rect"].as_object()?;
    let n = |k: &str| rect.get(k).and_then(|v| v.as_f64());
    Some(crate::companion::Rect { left: n("left")?, top: n("top")?, width: n("width")?, height: n("height")? })
}

/// Which webview a companion mode update focuses: the companion when its reader
/// opens, the site page when it closes, and neither while only the band or a
/// press changes. Announcing a right-press must not take focus away from the
/// gesture: the companion page treats a window blur as a cancelled drag.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ModeFocus {
    None,
    Companion,
    Page,
}

fn mode_focus(was_panel: bool, panel: bool) -> ModeFocus {
    match (was_panel, panel) {
        (false, true) => ModeFocus::Companion,
        (true, false) => ModeFocus::Page,
        _ => ModeFocus::None,
    }
}

/// The reading session a queued pause/play belongs to: the player's accepted
/// report while it is still current, the navigation it was playing, whether an
/// advertisement is showing, and the generation that advertisement transitions
/// advance.
struct PlaybackSession<'a> {
    document: Option<u64>,
    account: Option<u64>,
    video: Option<(&'a str, u64)>,
    navigation: u64,
    ad: bool,
    session: u64,
}

/// Whether a queued pause/play belongs to the newest reading session the
/// companion page has started for its player. A press pause may be the first
/// message of its session — the claim that names it can arrive later — so it
/// starts the session it names. A play only continues the session the slot
/// already holds: a later press on the same player has replaced it, and a
/// session the slot never saw begin cannot resume. A play closes its session:
/// a pause from a session that already returned may not stop the playback its
/// Return started, while the next press numbers the next session. Reading 0 is
/// no session.
fn reading_allows(action: &str, reading: u64, current: u64, returned: u64) -> bool {
    reading != 0
        && reading >= current
        && if action == "pause" { reading > returned } else { reading == current }
}

/// The identities that must still match when a queued pause/play runs: the
/// companion document, the served account, the site document, the library
/// entry the command captured, the player's reading session and its
/// retirement.
struct PlaybackNow<'a> {
    document: u64,
    account: Option<u64>,
    site_document: u64,
    /// The library entry the command captured, with its deletion generation.
    video: Option<(&'a str, u64)>,
    video_current: bool,
    closed: bool,
    /// Whether the captured reading session is still the player's newest.
    reading: bool,
}

/// Whether a queued pause/play may still reach the page's player. The player's
/// own accepted reading session must still be current — its document, account
/// and library entry — and it must be the session the command was captured
/// from: the same navigation, no advertisement showing, the same
/// advertisement-transition generation, the same library entry with its
/// deletion generation still current, the newest reading session for that
/// player, and the player not retired. The slot's current reporter is
/// deliberately not checked: a delayed report of another player can take the
/// slot while a press claim for the captured player is on its way, and the
/// claim restores that player afterwards; the pause belongs to that claim. A
/// Return held behind a sign-out, a reload, a navigation, a replaced player,
/// an advertisement transition, a later press on the same player or the
/// entry's deletion cannot act.
fn playback_is_allowed(session: Option<PlaybackSession<'_>>, playback: CompanionPlayback<'_>, now: PlaybackNow<'_>) -> bool {
    let Some(session) = session else { return false };
    playback.document == now.document
        && account_is_current(playback.account, now.account)
        && mutation_is_current(session.document, now.site_document)
        && account_is_current(session.account, now.account)
        && session.video == now.video
        && now.video_current
        && !now.closed
        && session.navigation == playback.navigation
        && !session.ad
        && session.session == playback.session
        && now.reading
}

/// The window and the page inside it. A window that also holds the companion is
/// no longer a `WebviewWindow` (Tauri requires one webview per window for that),
/// but its page webview keeps the window's label.
fn page_of<R: Runtime, M: Manager<R>>(app: &M, label: &str) -> Option<(tauri::Window<R>, tauri::Webview<R>)> {
    Some((app.get_window(label)?, app.get_webview(label)?))
}

/// Brings a site page back: a close during a job hides the whole window, so the
/// window is shown and focused before its page, which may already be loaded.
#[cfg(not(any(windows, target_os = "android")))]
fn reveal_site<R: Runtime, M: Manager<R>>(app: &M, page: &tauri::Webview<R>) -> Result<(), String> {
    if let Some(window) = app.get_window(SITE) {
        let _ = window.show();
        let _ = window.set_focus();
    }
    #[cfg(desktop)]
    {
        page.show().map_err(|e| e.to_string())?;
        let _ = page.set_focus();
    }
    #[cfg(mobile)]
    let _ = page;
    Ok(())
}

/// Every webview, including the app-owned companion beside a site page. A
/// window that holds more than one webview is no longer a `WebviewWindow`,
/// so this lists webviews rather than windows.
fn eval_all(app: &AppHandle<Wry>, js: &str) -> Result<(), String> {
    #[cfg(target_os = "android")]
    app.state::<crate::android::Mobile>().site("siteEval", serde_json::json!({"js":js}))?;
    for webview in app.webviews().values() {
        webview.eval(js).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(any(windows, target_os = "android"))]
enum StudyDelivery {
    Band(bool, u64),
    Watch(serde_json::Value),
    Playback(serde_json::Value),
    ExitFullscreen,
}

#[cfg(any(windows, target_os = "android"))]
impl CompanionSlot {
    // Commit only after the receiving page accepts dispatch. The caller
    // serializes playback turns and checks live generations at each exit.
    fn apply_study(
        &mut self, main: bool, account: Option<u64>, document: u64,
        binding: &CompanionBinding, raw: &serde_json::Value,
        mut send: impl FnMut(&Self, StudyDelivery) -> Option<()>,
    ) -> Option<()> {
        use serde_json::json;
        use StudyDelivery::*;
        let slot = self;
        let last = slot.last.clone()?;
        let player = last["player"].as_str()?;
        let navigation = last["navigation"].as_u64()?;
        let action = raw["action"].as_str()?;
        let page = raw["page"].as_str().filter(|p| crate::companion::valid_player(p))?;
        let reading = raw["reading"].as_u64().unwrap_or(0);
        let current_doc = if main { slot.main_document } else { slot.mode_document };
        if document != current_doc || !main && raw["band_document"].as_u64() != Some(document)
            || account != last["ownership"]["account"].as_u64()
            || raw["ownership"] != last["ownership"] || last["ownership"]["main"].as_u64() != Some(slot.main_document)
            || raw["player"] != player || raw["navigation"] != navigation
            || binding.session != slot.session_generation(player) || binding.video != slot.video
            || slot.stage_page.as_deref() != last["ownership"]["stage"].as_str() || slot.stage_page.is_none()
            || !main && slot.stage.is_none() && matches!(action, "pause" | "select")
        { return None; }
        let identity = if main { &slot.main_page } else { &slot.mode_page };
        if identity.as_deref().is_some_and(|id| id != page) { return None; }
        let owner = (main, page.to_owned(), document);
        let mut message = json!({"player":player,"navigation":navigation,"action":action,"page":page,"reading":reading});
        if action != "mode" && last["ad"] == true { return None; }
        match action {
            "mode" => {
                let seq = raw["seq"].as_u64()?;
                let previous = if main { slot.main_seq } else { slot.mode_seq };
                if seq <= previous || main && reading < slot.reading_clock { return None; }
                let open = if main { raw["reader_open"].as_bool()? } else { slot.reader_open };
                // A concurrent History open must not cancel an in-flight
                // band pause. Watch retries mode after release or handoff.
                if main && open && slot.press.is_some() { return None; }
                if slot.ready { send(slot, Band(open, slot.reading_clock))?; }
                if main {
                    slot.main_seq = seq;
                    slot.reader_open = open;
                    if open { slot.press = None; }
                } else {
                    slot.mode_seq = seq;
                    if !open && raw["pressed"] == false && reading == slot.reading_clock {
                        slot.press = None;
                    }
                }
                slot.interaction = if open || slot.press.is_some() { slot.player.clone() } else { None };
            }
            "pause" => {
                if reading <= slot.reading_clock || !main && (slot.reader_open || !matches_cue(raw, &last)) { return None; }
                if main {
                    if slot.ready { send(slot, Band(slot.reader_open, reading))?; }
                } else {
                    let mut update = last.clone();
                    update["action"] = serde_json::Value::Null;
                    update["clock"] = reading.into();
                    send(slot, Watch(update))?;
                }
                send(slot, Playback(message))?;
                slot.press = (!main).then(|| last.clone());
                slot.interaction = slot.player.clone();
                slot.reading_clock = reading;
                slot.reading_owner = Some(owner);
                slot.readings.insert(player.to_owned(), reading);
            }
            "select" | "play" => {
                if slot.reading_owner.as_ref() != Some(&owner) || reading != slot.reading_clock ||
                    !reading_allows("play", reading, slot.reading_generation(player), slot.returned_generation(player))
                    || slot.returned_generation(player) >= reading { return None; }
                if action == "select" {
                    let mut frozen = slot.press.clone()?;
                    if slot.reader_open || !matches_cue(raw, &frozen) || !valid_range(raw, &frozen) { return None; }
                    let receiver = slot.main_page.clone()?;
                    frozen["action"] = "select".into();
                    frozen["start_utf16"] = raw["start_utf16"].clone();
                    frozen["end_utf16"] = raw["end_utf16"].clone();
                    frozen["was_playing"] = raw["was_playing"].as_bool()?.into();
                    frozen["reading"] = reading.into();
                    frozen["page"] = page.into();
                    frozen["receiver"] = receiver.clone().into();
                    send(slot, ExitFullscreen)?;
                    send(slot, Watch(frozen))?;
                    slot.reading_owner = Some((true, receiver, slot.main_document));
                    slot.reader_open = true;
                    slot.press = None;
                    // Watch already owns Return. A failed mirror is retried by P27.
                    if slot.ready && send(slot, Band(true, reading)).is_none() {
                        vto::log("band refresh deferred until next report");
                    }
                } else {
                    send(slot, Playback(message))?;
                    slot.returned.insert(player.to_owned(), reading);
                    slot.reading_owner = None;
                }
            }
            "seek" => {
                let ms = raw["position_ms"].as_u64()?;
                if ms > last["duration_ms"].as_u64()? || reading != slot.reading_clock { return None; }
                message["position_ms"] = ms.into();
                send(slot, Playback(message))?;
                slot.reading_owner = None;
            }
            _ => return None,
        }
        let identity = if main { &mut slot.main_page } else { &mut slot.mode_page };
        identity.get_or_insert_with(|| page.to_owned());
        Some(())
    }
}

impl TauriBrowser {
    /// The companion slot, after dropping the identity of a companion page the
    /// app replaced. Every worker that uses the slot comes through here, so a
    /// reload's handoff happens without the page-load callback ever waiting for
    /// a mutex a worker may hold across a window query on the UI thread.
    fn slot(&self) -> MutexGuard<'_, CompanionSlot> {
        let mut slot = self.1.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let band = self.companion_document();
        if slot.mode_document != band {
            slot.press = None;
            let main_reading = slot.reading_owner.as_ref().is_some_and(|owner| owner.0);
            let readings = main_reading.then(|| std::mem::take(&mut slot.readings));
            slot.observe_page(band);
            if let Some(readings) = readings {
                slot.readings = readings;
                if slot.reader_open { slot.interaction = slot.player.clone(); }
            } else { slot.reading_owner = None; }
        }
        if slot.main_document != self.main_document() {
            slot.main_document = self.main_document();
            slot.main_page = None;
            slot.main_seq = 0;
            slot.reader_open = false;
            slot.reading_owner = None;
            slot.interaction = None;
            slot.press = None;
        }
        slot
    }

    /// The companion's page is bundled app content; it may not navigate anywhere else.
    #[cfg(windows)]
    fn make_companion(app: &AppHandle<Wry>) -> tauri::Result<tauri::Webview<Wry>> {
        let window = app.get_window("main").ok_or_else(|| tauri::Error::WindowNotFound)?;
        // Transparent outside the band and the panel, so the lecture stays visible.
        let builder = tauri::webview::WebviewBuilder::new(COMPANION, WebviewUrl::App("companion.html".into())).transparent(true);
        // A 1×1 offscreen page loads the reader; reports size it before it is seen.
        window.add_child(builder, tauri::LogicalPosition::new(0.0, 0.0), tauri::LogicalSize::new(1.0, 1.0))
    }

    /// CSS pixels of the page become the window's logical pixels: the page's
    /// device pixel ratio over the window scale is any browser zoom as well.
    fn bounds(css: crate::companion::Rect, dpr: Option<f64>, scale: f64) -> tauri::LogicalPosition<f64> {
        let k = dpr.unwrap_or(scale) / scale.max(0.01);
        tauri::LogicalPosition::new(css.left * k, css.top * k)
    }

    fn logical_size(css: crate::companion::Rect, dpr: Option<f64>, scale: f64) -> tauri::LogicalSize<f64> {
        let k = dpr.unwrap_or(scale) / scale.max(0.01);
        tauri::LogicalSize::new(css.width * k, css.height * k)
    }

    #[cfg(windows)]
    fn in_stage([x, y, right, bottom]: [u32; 4], scale: f64,
        mut position: tauri::LogicalPosition<f64>, mut size: tauri::LogicalSize<f64>)
        -> Option<(tauri::LogicalPosition<f64>, tauri::LogicalSize<f64>)> {
        size.width = size.width.min((right - x) as f64 / scale - position.x);
        size.height = size.height.min((bottom - y) as f64 / scale - position.y);
        if size.width < 1.0 || size.height < 1.0 || position.x < 0.0 || position.y < 0.0 {
            return None;
        }
        position.x += x as f64 / scale;
        position.y += y as f64 / scale;
        Some((position, size))
    }

    /// Clip the transparent child to the subtitle band even while Watch is reading.
    #[cfg(windows)]
    fn place(&self, app: &AppHandle<Wry>, slot: &mut CompanionSlot) -> Result<(), String> {
        let Some(view) = slot.webview.as_ref() else { return Ok(()) };
        let Some(report) = slot.last.clone() else { return Ok(()) };
        let Some([x, y, right, bottom]) = slot.stage else { return view.hide().map_err(|e| e.to_string()); };
        let window = app.get_window("main").ok_or("no main window")?;
        let scale = window.scale_factor().unwrap_or(1.0);
        let dpr = report["dpr"].as_f64();
        let (position, size) = {
            // Without a served cue (an ad, a pause between cues) the band is
            // gone: a transparent webview left there would swallow page clicks.
            let Some(rect) = reported_rect(&report) else {
                let _ = view.hide();
                return Ok(());
            };
            // A frame player's viewport was shifted into window coordinates with
            // its boxes; clamping against (0, 0) would hide a band still in view.
            let viewport = crate::companion::viewport_of(&report);
            let rect = viewport.map_or(rect, |v| rect.clamp(v));
            if rect.width < 1.0 || rect.height < 1.0 {
                let _ = view.hide();
                return Ok(());
            }
            (Self::bounds(rect, dpr, scale), Self::logical_size(rect, dpr, scale))
        };
        let Some((position, size)) = Self::in_stage([x,y,right,bottom], scale, position, size) else {
            return view.hide().map_err(|e| e.to_string());
        };
        view.set_position(position).map_err(|e| e.to_string())?;
        view.set_size(size).map_err(|e| e.to_string())?;
        view.show().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// The account generation the app currently serves, if it can be read.
    fn current_account(&self) -> Option<u64> {
        let app = app(&self.0).ok()?;
        let core = app.try_state::<Arc<Core>>()?;
        core.account.status().ok().map(|status| status.generation)
    }

    /// Whether a companion mutation may still happen: its document, account
    /// and library-entry generation are re-read at the slot, after any wait, so
    /// a mutation whose owner was replaced or whose entry was deleted is
    /// discarded, and a player session the page has already left behind may
    /// not act again. `None` fields are the browser host's or the report's
    /// absent identities, as on [`CompanionOwner`].
    fn mutation_allowed(&self, slot: &CompanionSlot, owner: CompanionOwner<'_>) -> bool {
        mutation_is_current(owner.document, self.document_generation())
            && account_is_current(owner.account, self.current_account())
            && slot.video_is_current(owner.video)
            && !slot.player_is_closed(owner.player)
    }

    /// Records a player's newly accepted binding for the companion ingress,
    /// which reads it on the UI thread without the slot. Called right after
    /// `accept`, so the two facts are read together under the slot and stored
    /// as one value; the slot stays the authority if a clear leaves it behind.
    #[cfg(any(windows, target_os = "android"))]
    fn remember_binding(&self, slot: &CompanionSlot, player: &str) {
        let binding = CompanionBinding {
            session: slot.session_generation(player),
            video: slot.saved_player_video(player).map(|(key, generation)| (key.to_string(), generation)),
        };
        self.5.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).insert(player.to_string(), binding);
    }

    #[cfg(windows)]
    fn companion_attach(&self, app: &AppHandle<Wry>, slot: &mut CompanionSlot) -> Result<(), String> {
        if slot.webview.is_none() {
            slot.webview = Some(Self::make_companion(app).map_err(|e| e.to_string())?);
            slot.ready = false;
            slot.mode_page = None;
            slot.mode_seq = 0;
        }
        Ok(())
    }

    fn send_watch(&self, report: &serde_json::Value) -> Result<(), String> {
        let main = app(&self.0)?.get_webview("main").ok_or("no main webview")?;
        main.eval(format!("window.dispatchEvent(new CustomEvent('vto-study',{{detail:{report}}}))")).map_err(|e| e.to_string())
    }

    /// Only Windows has a native selection band to position.
    #[cfg(any(windows, target_os = "android"))]
    fn companion_place(&self, app: &AppHandle<Wry>, slot: &mut CompanionSlot) -> Result<(), String> {
        #[cfg(windows)]
        {
            self.place(app, slot)
        }
        #[cfg(target_os = "android")]
        {
            let _ = (app, slot);
            Ok(())
        }
    }

    /// The last accepted report, evaluated into whichever companion exists.
    #[cfg(any(windows, target_os = "android"))]
    fn companion_deliver(&self, slot: &CompanionSlot) -> Result<(), String> {
        self.deliver_band(slot, slot.reader_open, slot.reading_clock)
    }

    #[cfg(any(windows, target_os = "android"))]
    fn deliver_band(&self, slot: &CompanionSlot, open: bool, clock: u64) -> Result<(), String> {
        let Some(mut report) = slot.last.clone() else { return Ok(()) };
        report["reader_open"] = open.into();
        report["clock"] = clock.into();
        report["band_document"] = self.companion_document().into();
        let js = format!("window.vtoReport && window.vtoReport({report})");
        #[cfg(windows)]
        {
            let view = slot.webview.as_ref().ok_or("no companion")?;
            view.eval(js).map_err(|e| e.to_string())
        }
        #[cfg(target_os = "android")]
        {
            let _ = slot;
            self.android()?.companion_eval(&js)
        }
    }

    /// Tells the companion to drop its band and reader, then hides it.
    #[cfg(any(windows, target_os = "android"))]
    fn companion_close_surface(&self, slot: &mut CompanionSlot) {
        let _ = self.send_watch(&serde_json::json!({"active":false,"ownership":slot.last.as_ref().map(|r| &r["ownership"])}));
        let js = "window.vtoReport && window.vtoReport({active:false})";
        #[cfg(windows)]
        if let Some(view) = slot.webview.as_ref() {
            let _ = view.eval(js);
            let _ = view.hide();
        }
        #[cfg(target_os = "android")]
        {
            let _ = slot;
            let _ = self.android().and_then(|mobile| mobile.companion_eval(js).and_then(|_| mobile.companion_hide()));
        }
    }

    /// Evaluates into the Android companion, which `eval_all` cannot reach
    /// because it is not a Tauri webview.
    #[cfg(target_os = "android")]
    fn android_eval(&self, js: &str) {
        if let Err(e) = self.android().and_then(|mobile| mobile.companion_eval(js)) {
            vto::log(format!("companion eval: {e}"));
        }
    }

    #[cfg(target_os = "android")]
    fn android(&self) -> Result<crate::android::Mobile, String> {
        Ok(app(&self.0)?.state::<crate::android::Mobile>().inner().clone())
    }
}

#[cfg(any(windows, target_os = "android"))]
impl TauriBrowser {
    fn stage_rect(bounds: Option<[u32; 4]>, fullscreen: Option<[u32; 2]>) -> Option<[u32; 4]> {
        let rect = bounds.filter(|[x, y, r, b]| x < r && y < b)?;
        Some(fullscreen.map_or(rect, |[w,h]| [0,0,w,h]))
    }

    fn position_stage(&self, slot: &mut CompanionSlot, bounds: Option<[u32; 4]>) -> Result<(), String> {
        #[cfg(windows)]
        let app = app(&self.0)?;
        #[cfg(target_os = "android")]
        let fullscreen = None;
        #[cfg(windows)]
        let fullscreen = {
            let main = app.get_window("main").ok_or("no main window")?;
            let full = Self::stage_rect(bounds, None).is_some() && main.is_fullscreen().map_err(|e| e.to_string())?;
            if slot.stage_fullscreen != full {
                if let Some(view) = app.get_webview("main") {
                    view.eval(format!("window.dispatchEvent(new CustomEvent('vto-stage-fullscreen',{{detail:{full}}}))"))
                        .map_err(|e| e.to_string())?;
                }
                slot.stage_fullscreen = full;
            }
            if full {
                let size = main.inner_size().map_err(|e| e.to_string())?;
                Some([size.width, size.height])
            } else { None }
        };
        let bounds = Self::stage_rect(bounds, fullscreen);
        // Clipping and minimization change geometry only. detach_stage owns retirement.
        slot.stage = bounds;
        #[cfg(windows)]
        {
            if let Some(site) = app.get_webview(SITE) {
                if let Some([x, y, r, b]) = bounds {
                    site.set_bounds(tauri::Rect {
                        position: tauri::PhysicalPosition::new(x as i32, y as i32).into(),
                        size: tauri::PhysicalSize::new(r - x, b - y).into(),
                    }).map_err(|e| e.to_string())?;
                    site.show().map_err(|e| e.to_string())?;
                } else {
                    if site.window().is_fullscreen().unwrap_or(false) {
                        let _ = site.eval("if(document.fullscreenElement) document.exitFullscreen()");
                    }
                    site.hide().map_err(|e| e.to_string())?;
                }
            }
            self.place(app, slot)?;
        }
        #[cfg(target_os = "android")]
        self.android()?.site("siteBounds", serde_json::json!({"bounds":bounds.unwrap_or_default(),"panel":slot.panel}))?;
        Ok(())
    }

    fn load_stage(&self, slot: &mut CompanionSlot, page: &str) -> Result<(), String> {
        let url: tauri::Url = page.parse().map_err(|e| format!("{e}"))?;
        if !matches!(url.scheme(), "http" | "https") || crate::screens::is_app_url(page) {
            return Err("invalid stage URL".into());
        }
        let video_id = youtube::video_id(&url);
        self.forget_video_grant();
        self.companion_close_surface(slot);
        slot.clear();
        #[cfg(windows)]
        {
            let app = app(&self.0)?;
            let view = if let Some(view) = app.get_webview(SITE) {
                view
            } else {
                let main = app.get_window("main").ok_or("no main window")?;
                let builder = tauri::webview::WebviewBuilder::new(SITE, WebviewUrl::External("about:blank".parse().unwrap()))
                    .on_navigation(|u| u.as_str() == "about:blank" || matches!(u.scheme(), "http" | "https") && !crate::screens::is_app_url(u.as_str()))
                    .initialization_script_for_all_frames(OVERLAY_JS);
                main.add_child(builder, tauri::PhysicalPosition::new(-2, -2), tauri::PhysicalSize::new(1u32, 1u32))
                    .map_err(|e| e.to_string())?
            };
            if let Some(id) = video_id {
                use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
                use windows::core::{HSTRING, w};
                let cookies = view.cookies_for_url("https://www.youtube.com/".parse().unwrap()).map_err(|e| e.to_string())?;
                let signed_in = cookies.iter().any(|c| matches!(c.name(), "SID" | "LOGIN_INFO" | "__Secure-3PSID" | "__Secure-1PSID"));
                let host = if signed_in { "www.youtube.com" } else { "www.youtube-nocookie.com" };
                let target = format!("https://{host}/embed/{id}?enablejsapi=1&playsinline=1&rel=0");
                let (tx, rx) = std::sync::mpsc::channel();
                view.with_webview(move |wv| {
                    // Only wait for dispatch. Navigation completion must never wait on the stage lock.
                    let navigate = || unsafe {
                        let params = serde_json::json!({
                            "url": target, "referrer": "https://dev.vto.overlay/",
                            "referrerPolicy": "strictOriginWhenCrossOrigin"
                        }).to_string();
                        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|result, response| {
                            if let Err(e) = result {
                                vto::log(format!("YouTube navigation failed: {e}"));
                            } else if let Ok(reply) = serde_json::from_str::<serde_json::Value>(&response) {
                                if let Some(error) = reply["errorText"].as_str().filter(|s| !s.is_empty()) {
                                    vto::log(format!("YouTube navigation failed: {error}"));
                                }
                            }
                            Ok(())
                        }));
                        wv.controller().CoreWebView2()?.CallDevToolsProtocolMethod(w!("Page.navigate"), &HSTRING::from(params), &done)
                    };
                    let _ = tx.send(navigate().map_err(|e| e.to_string()));
                }).map_err(|e| e.to_string())?;
                rx.recv().map_err(|e| e.to_string())??;
            } else {
                view.navigate(url.clone()).map_err(|e| e.to_string())?;
            }
        }
        #[cfg(target_os = "android")]
        self.android()?.site("siteOpen", serde_json::json!({"url":page,"js":OVERLAY_JS,"videoId":video_id.unwrap_or_default()}))?;
        slot.stage_key = Some(crate::api::video_key(&url));
        slot.stage_page = Some(page.into());
        Ok(())
    }

    fn retire_stage(&self, slot: &mut CompanionSlot) -> Result<(), String> {
        self.forget_video_grant();
        if slot.stage_page.is_none() { return Ok(()); }
        self.position_stage(slot, None)?;
        self.companion_close_surface(slot);
        slot.detach_stage();
        #[cfg(windows)]
        {
            let app = app(&self.0)?;
            for label in [COMPANION, SITE] {
                if let Some(view) = app.get_webview(label) {
                    view.close().map_err(|e| format!("close {label}: {e}"))?;
                }
            }
        }
        #[cfg(target_os = "android")]
        self.android()?.site("siteClose", serde_json::json!({}))?;
        slot.drop_webview();
        slot.failed = false;
        self.companion_page_started();
        Ok(())
    }
}

impl Browser for TauriBrowser {
    #[cfg(any(windows, target_os = "android"))]
    fn stage_bounds(&self, account: u64, page: &str, sequence: u64, bounds: Option<[u32; 4]>) -> Result<(), String> {
        let mut slot = self.slot();
        if !slot.accept_stage(sequence, account, self.current_account()) { return Ok(()); }
        if !slot.allow_stage(page, bounds.is_some(), || {
            let core = app(&self.0)?.state::<Arc<Core>>();
            let library = core.library(Some(account)).map_err(|e| e.error)?;
            library.run(|store| Ok(store.opened_url()?)).map_err(|e| e.error)
        })? { return Ok(()); }
        if bounds.is_some() && slot.stage_page.as_deref() != Some(page) {
            self.load_stage(&mut slot, page)?;
        }
        self.position_stage(&mut slot, bounds)
    }

    fn refresh_library(&self) -> Result<(), String> {
        eval_all(app(&self.0)?, "window.dispatchEvent(new Event('vto-library-changed'))")
    }
    fn invalidate_account(&self, generation: u64) -> Result<(), String> {
        // Cached companion state and pending mutations belong to the account
        // that was retired: drop the cache before any page hears about the
        // change, so a ready replay cannot restore its cue or reader.
        {
            let mut slot = self.slot();
            #[cfg(any(windows, target_os = "android"))]
            self.retire_stage(&mut slot)?;
            slot.clear();
        }
        #[cfg(target_os = "android")]
        self.android_eval("window.dispatchEvent(new Event('vto-account-changed'))");
        eval_all(app(&self.0)?, &format!("window.dispatchEvent(new CustomEvent('vto-account-changed',{{detail:{generation}}}))"))
    }
    fn open_download(&self, url: &str) -> Result<(), String> {
        #[cfg(target_os = "android")]
        return app(&self.0)?.state::<crate::android::Mobile>().open_download(url);
        #[cfg(windows)]
        return std::process::Command::new("rundll32.exe").args(["url.dll,FileProtocolHandler", url]).spawn().map(|_| ()).map_err(|e| e.to_string());
        #[cfg(target_os = "macos")]
        return std::process::Command::new("/usr/bin/open").arg(url).spawn().map(|_| ()).map_err(|e| e.to_string());
        #[cfg(not(any(windows, target_os = "android", target_os = "macos")))]
        Err("unsupported platform".into())
    }
    #[cfg(target_os = "android")]
    fn open_privacy_policy(&self) -> Result<(), String> {
        app(&self.0)?.state::<crate::android::Mobile>().open_privacy_policy()
    }
    fn invalidate_video(&self, key: &str) -> Result<(), String> {
        // A report resolved before this deletion belongs to the entry that is
        // gone: advance the entry's generation so a pending mutation is
        // discarded, and drop the cached report if it was this video's, so a
        // ready replay cannot restore its cue, reader or pending Return.
        {
            let mut slot = self.slot();
            #[cfg(any(windows, target_os = "android"))]
            if slot.stage_key.as_deref() == Some(key) {
                self.retire_stage(&mut slot)?;
            }
            if slot.invalidate_video(key) {
                #[cfg(any(windows, target_os = "android"))]
                self.companion_close_surface(&mut slot);
            }
        }
        #[cfg(target_os = "android")]
        self.android_eval(&format!("window.dispatchEvent(new CustomEvent('vto-video-deleted',{{detail:{}}}))", serde_json::json!(key)));
        eval_all(app(&self.0)?, &format!("window.dispatchEvent(new CustomEvent('vto-video-deleted',{{detail:{}}}))", serde_json::json!(key)))
    }
    fn video_generation(&self, key: &str) -> u64 {
        self.slot().video_generation(key)
    }
    fn video_granted(&self, caller: &str, video_key: &str) -> bool {
        self.2.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).pair.as_ref().is_some_and(|(page, key)| page == caller && key == video_key)
    }
    fn document_generation(&self) -> u64 {
        self.2.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).document
    }
    fn grant_video_if_current(&self, caller: &str, video_key: &str, document: u64) -> bool {
        let mut grant = self.2.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if grant.document != document {
            vto::log("embedded confirmation discarded: the document that asked was replaced");
            return false;
        }
        grant.pair = Some((caller.to_string(), video_key.to_string()));
        true
    }
    fn forget_video_grant(&self) {
        let mut grant = self.2.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        grant.document = grant.document.wrapping_add(1);
        grant.pair = None;
    }
    fn confirm_embedded(&self, caller: &str, _page_url: &str, title: &str) -> bool {
        #[cfg(windows)]
        {
            let Ok(app) = app(&self.0) else { return false; };
            // Only the external site child asks. The app's own watch
            // screen is the person's own choice already and never needs a grant.
            let Some(site) = app.get_webview(SITE) else { return false; };
            if !site.url().is_ok_and(|u| u.as_str() == caller) {
                vto::log(format!("embedded confirmation skipped: caller is not the site page"));
                return false;
            }
            let answer = embedded_confirmation(&app, caller, title);
            vto::log(format!("embedded confirmation answered {answer}"));
            return answer;
        }
        #[cfg(not(windows))]
        {
            let _ = (caller, title);
            false
        }
    }
    #[cfg(any(windows, target_os = "android"))]
    fn navigate(&self, url: &str, _overlay: bool) -> Result<(), String> {
        let mut slot = self.slot();
        let bounds = slot.stage;
        self.load_stage(&mut slot, url)?;
        self.position_stage(&mut slot, bounds)
    }

    #[cfg(not(any(windows, target_os = "android")))]
    fn navigate(&self, url: &str, _overlay: bool) -> Result<(), String> {
        // An app-driven navigation drops the companion regardless of the
        // generation it is about to replace.
        self.companion_retire(CompanionOwner::default());
        // A grant belongs to the document that earned it. The page-load
        // handler also clears it for navigation the app does not drive; this
        // covers the navigation before its document starts.
        self.forget_video_grant();
        let app = app(&self.0)?;
        let url: tauri::Url = url.parse().map_err(|e| format!("{e}"))?;
        // The site webview keeps its own label even beside the companion.
        if let Some(w) = app.get_webview(SITE) {
            w.navigate(url).map_err(|e| e.to_string())?;
            reveal_site(app, &w)?;
            return Ok(());
        }
        let b = tauri::WebviewWindowBuilder::new(app, "site", WebviewUrl::External(url)).initialization_script_for_all_frames(OVERLAY_JS);
        #[cfg(desktop)]
        let b = b.title("영상").inner_size(1280.0, 800.0);
        b.build().map(|_| ()).map_err(|e| e.to_string())
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_report(&self, owner: CompanionOwner<'_>, report: &serde_json::Value) -> Result<bool, String> {
        let app = app(&self.0)?;
        let mut slot = self.slot();
        if !self.mutation_allowed(&slot, owner) {
            vto::log("companion report discarded: the document, account, video or player session that sent it was replaced");
            return Ok(true);
        }
        if slot.stage_page.is_none() { return Ok(true); }
        let claim = slot.interaction.as_ref().map(|(player, navigation)| (player.as_str(), *navigation));
        if !takeover_allowed(slot.saved_player(), owner.player, claim, slot.panel) {
            vto::log("companion report discarded: another player's report cannot take the companion the person is using");
            return Ok(true);
        }
        let Some((player, navigation)) = owner.player else { return Ok(true) };
        if let Some(saved) = slot.reports.get(player) {
            if saved.document == owner.document && (navigation < saved.player.1 ||
                report["report_seq"].as_u64().zip(saved.payload["report_seq"].as_u64()).is_some_and(|(a,b)| a <= b)) {
                return Ok(!slot.ready);
            }
        }
        #[cfg(windows)]
        if !slot.failed && self.companion_attach(app, &mut slot).is_err() { slot.failed = true; }
        if !self.mutation_allowed(&slot, owner) { return Ok(true); }
        let mut next = report.clone();
        let transition = slot.reports.get(player).is_some_and(|r| r.payload["ad"] != report["ad"]);
        if next["playing"] == true && slot.last.as_ref().is_some_and(|prev| prev["playing"] == false) {
            slot.reading_owner = None;
        }
        next["ownership"] = serde_json::json!({
            "account": self.current_account(), "document":owner.document, "main":self.main_document(),
            "entry":owner.video.map(|(_,generation)| generation), "video":report["video_key"],
            "player":player, "navigation":navigation, "stage":slot.stage_page,
            "session":slot.session_generation(player) + u64::from(transition)
        });
        if slot.last.as_ref().is_some_and(|last| last["ownership"] != next["ownership"]) {
            slot.press = None;
            slot.reading_owner = None;
            slot.interaction = None;
            slot.reader_open = false;
        }
        next["clock"] = slot.reading_clock.into();
        // P27 may open a picker, never submit a range.
        if next["action"] != "open_select" { next["action"] = serde_json::Value::Null; }
        slot.accept(owner, next.clone());
        self.remember_binding(&slot, player);
        if !self.mutation_allowed(&slot, owner) { return Ok(true); }
        if next["action"] == "open_select" && !next["cue_seq"].is_null() {
            self.exit_site_fullscreen();
        }
        self.send_watch(&next)?;
        #[cfg(windows)]
        if slot.ready && !slot.failed {
            self.place(app, &mut slot)?;
            if self.mutation_allowed(&slot, owner) {
                self.companion_deliver(&mut slot)?;
                return Ok(false);
            }
        }
        Ok(true)
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_hide(&self, owner: CompanionOwner<'_>) -> bool {
        let mut slot = self.slot();
        if !self.mutation_allowed(&slot, owner) {
            vto::log("companion hide discarded: the document, account, video or player session that sent it was replaced");
            return false;
        }
        // The page can replace its player without a navigation: the old
        // player's delayed hide must not close the replacement's reader.
        if !session_matches(slot.saved_player(), owner.player) {
            vto::log("companion hide discarded: it belongs to a player the page replaced");
            return false;
        }
        // Nothing playable is left on this page: an open reader is closed too,
        // not left over a video that is gone.
        self.companion_close_surface(&mut slot);
        let ready = slot.ready;
        slot.clear();
        ready
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_ready(&self) {
        let Ok(app) = app(&self.0) else { return };
        let mut slot = self.slot();
        // The companion may have finished loading after the site document that
        // last reported was replaced, after its account retired, or after its
        // video was deleted: the saved report is none of theirs to replay.
        if !self.mutation_allowed(&slot, slot.saved_owner()) {
            vto::log("companion ready: the last report belongs to a replaced document, account or video");
            self.companion_close_surface(&mut slot);
            slot.clear();
        }
        slot.ready = true;
        // A page that finished loading with no report to replay (the opener
        // that raised it was refused, or its owner retired during the wait)
        // gives the video back instead of staying as an empty surface over it.
        if slot.last.is_none() {
            self.companion_close_surface(&mut slot);
            return;
        }
        if let Err(e) = self.companion_place(&app, &mut slot) {
            vto::log(format!("companion ready: {e}"));
            return;
        }
        // Placement can wait on the window: re-read the saved report's owner
        // before the replay, so a replacement during the wait gets no cue or
        // opener from the previous document, account or video.
        if !self.mutation_allowed(&slot, slot.saved_owner()) {
            vto::log("companion ready discarded: the document, account or video that reported was replaced");
            self.companion_close_surface(&mut slot);
            slot.clear();
            return;
        }
        if let Err(e) = self.companion_deliver(&mut slot) {
            vto::log(format!("companion ready: {e}"));
        }
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_mode(&self, mode: CompanionMode<'_>) {
        let Ok(app) = app(&self.0) else { return };
        let mut slot = self.slot();
        let was_panel = slot.panel;
        let document = self.document_generation();
        let account = self.current_account();
        let Some(applied) = slot.apply_mode(mode, document, account) else {
            vto::log("companion mode discarded: an obsolete update or a claim whose report the slot no longer owns");
            return;
        };
        if let Err(e) = self.companion_place(&app, &mut slot) {
            vto::log(format!("companion mode: {e}"));
        }
        #[cfg(target_os = "android")]
        {
            let _ = self.android().and_then(|mobile| mobile.companion_mode(applied && slot.stage.is_some()));
            // Android has no band: a closed reader gives the video back to the
            // page, whose own subtitle returns with the next report. The page
            // sends its Return before this update and both run on their own
            // workers, so the close keeps the playback authorization until the
            // Return is gated; a retirement, account change, navigation or
            // deletion still clears the whole slot.
            if !applied {
                self.companion_close_surface(&mut slot);
                slot.clear_surface();
            }
        }
        // Focus follows the reader into the companion and back to the page. A
        // press or band update leaves focus where it is: moving it would blur
        // the companion mid-drag, which the page treats as a cancelled gesture.
        match mode_focus(was_panel, applied) {
            ModeFocus::Companion => {
                #[cfg(windows)]
                if let Some(view) = slot.webview.as_ref() {
                    let _ = view.set_focus();
                }
            }
            ModeFocus::Page => {
                // The page webview's focus belongs to the desktop window; on
                // Android hiding the companion returns the activity's focus.
                #[cfg(desktop)]
                if let Some(site) = app.get_webview(SITE) {
                    let _ = site.set_focus();
                }
            }
            ModeFocus::None => {}
        }
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_page_started(&self) {
        // The page-load callback runs on the UI thread. A reporting worker may
        // hold the slot and wait for a window query on this same thread, so the
        // callback must not wait for that mutex: it only advances the atomic
        // generation, and the next slot entry observes it and drops the
        // departed page's identity under its own lock.
        self.3.fetch_add(1, Ordering::SeqCst);
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_document(&self) -> u64 {
        self.3.load(Ordering::SeqCst)
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_binding(&self, player: &str) -> CompanionBinding {
        // The binding is read when the companion page's message arrives, on the
        // UI thread, where waiting for the slot could deadlock a reporting
        // worker that holds it and waits for that same thread. The mirror is
        // written after the slot accepts a report, both facts together; a
        // mirror that lags the slot can only refuse a command.
        self.5.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).get(player).cloned().unwrap_or_default()
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_playback(&self, playback: CompanionPlayback<'_>) {
        #[cfg(windows)]
        let Ok(app) = app(&self.0) else { vto::log("companion playback: no app"); return };
        // P28 targets the site child only.
        self.deliver_playback(playback, |script| {
            #[cfg(target_os = "android")]
            return self.android()?.site("siteEval", serde_json::json!({"js":script}));
            #[cfg(windows)]
            let webview = app.get_webview(SITE).ok_or_else(|| "no site".to_string())?;
            // Every frame's overlay hears this; only the captured player acts, and
            // each frame passes it on to its own frames, so a nested player hears it.
            #[cfg(windows)]
            webview.eval(script).map_err(|e| e.to_string())
        });
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_retire(&self, owner: CompanionOwner<'_>) {
        let mut slot = self.slot();
        if !self.mutation_allowed(&slot, owner) {
            vto::log("companion retire discarded: the document, account, video or player session that sent it was replaced");
            return;
        }
        // The retirement is a fact about the player, independent of which
        // reporter owns the slot now: it will not report again, so its in-flight
        // reports and openers may not return even after the current reader
        // closes. Recording it must not clear a slot that another player owns.
        // A page that replaced its player without a navigation keeps the
        // replacement reader.
        if !slot.take_retirement(owner.player) {
            vto::log("companion retire recorded: it belongs to a player the page replaced, so the reader stays");
            return;
        }
        self.companion_close_surface(&mut slot);
        slot.clear();
    }

    #[cfg(any(windows, target_os = "android"))]
    fn companion_load_finished(&self, document: u64) {
        let mut slot = self.slot();
        let current = self.document_generation();
        #[cfg(windows)]
        let shown = slot.webview.is_some() || slot.last.is_some();
        #[cfg(target_os = "android")]
        let shown = slot.surface || slot.last.is_some();
        if !load_finished_retires(current, document, slot.owner) {
            if shown {
                if current == document {
                    vto::log("companion kept: the finished load belongs to the document that owns the reader");
                } else {
                    vto::log("companion kept: a newer document has started");
                }
            }
            return;
        }
        self.companion_close_surface(&mut slot);
        slot.clear();
        if shown {
            vto::log("companion retired: the previous document's companion");
        }
    }

    fn main_page_started(&self) { self.6.fetch_add(1, Ordering::SeqCst); }
    fn main_document(&self) -> u64 { self.6.load(Ordering::SeqCst) }

    #[cfg(any(windows, target_os = "android"))]
    fn study_action(&self, main: bool, account: Option<u64>, document: u64, binding: &CompanionBinding, raw: &serde_json::Value) -> bool {
        if !main && raw["action"] == "ready" {
            if document != self.companion_document() { return false; }
            self.companion_ready();
            return true;
        }
        let _turn = self.4.lock().unwrap_or_else(|p| p.into_inner());
        let mut slot = self.slot();
        let current = |slot: &CompanionSlot| {
            account == self.current_account() && self.main_document() == slot.main_document
                && (main || self.companion_document() == slot.mode_document)
                && self.mutation_allowed(slot, slot.saved_owner())
        };
        if !current(&slot) { return false; }
        slot.apply_study(main, account, document, binding, raw, |slot, delivery| {
            if !current(slot) { return None; }
            match delivery {
                StudyDelivery::Band(open, clock) => self.deliver_band(slot, open, clock).ok(),
                StudyDelivery::Watch(report) => self.send_watch(&report).ok(),
                StudyDelivery::Playback(message) => self.eval_site(&crate::companion::playback_message(message)).ok(),
                StudyDelivery::ExitFullscreen => { self.exit_site_fullscreen(); Some(()) }
            }
        }).is_some()
    }

    fn clear_site_data(&self) -> Result<(), String> {
        let app = app(&self.0)?;
        #[cfg(target_os = "android")]
        app.state::<crate::android::Mobile>().clear_site_data()?;
        // Every window shares the webview profile, so clearing through one clears all.
        let w = app.get_webview(SITE).or_else(|| app.get_webview("main")).ok_or("no webview")?;
        w.clear_all_browsing_data().map_err(|e| e.to_string())
    }
}

struct TauriNotifier(Handle);

impl TauriNotifier {
    fn current_generation(&self, job_id: &str) -> Option<u64> {
        let core = app(&self.0).ok()?.try_state::<Arc<Core>>()?;
        let library = core.library(None).ok()?;
        library.run(|store| Ok(store.job(job_id)?.is_some())).ok()?
            .then(|| library.generation())
    }

    fn show(&self, title: &str, body: &str) {
        if let Ok(app) = app(&self.0) {
            if let Err(e) = app.notification().builder().title(title).body(body).show() {
                vto::log(format!("notification: {e}"));
            }
        }
    }
}

impl TauriBrowser {
    #[cfg(any(windows, target_os = "android"))]
    fn eval_site(&self, script: &str) -> Result<(), String> {
        #[cfg(windows)]
        return app(&self.0)?.get_webview(SITE).ok_or("no site")?.eval(script).map_err(|e| e.to_string());
        #[cfg(target_os = "android")]
        self.android()?.site("siteEval", serde_json::json!({"js":script}))
    }

    #[cfg(any(windows, target_os = "android"))]
    fn exit_site_fullscreen(&self) {
        let _ = self.eval_site("if(document.fullscreenElement) document.exitFullscreen()");
    }

    /// One playback command's gate, record and dispatch as one turn. Two
    /// workers can otherwise pass the gate as a pause and a Return and submit
    /// their scripts in the reverse order, leaving the site page's player
    /// stopped after Return. While the turn is held the site page receives the
    /// accepted scripts in the order the slot accepted them; the slot lock is
    /// released before the dispatch, as a window query may wait on the UI
    /// thread, and the dispatch does not take it again.
    #[cfg(any(windows, target_os = "android"))]
    fn deliver_playback(&self, playback: CompanionPlayback<'_>, eval: impl FnOnce(String) -> Result<(), String>) -> bool {
        let _turn = self.4.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        {
            let mut slot = self.slot();
            let session = slot.playback_session(playback.player);
            let now = PlaybackNow {
                document: self.companion_document(),
                account: self.current_account(),
                site_document: self.document_generation(),
                video: playback.video,
                video_current: slot.video_is_current(playback.video),
                closed: slot.player_is_closed(Some((playback.player, playback.navigation))),
                reading: reading_allows(
                    playback.action,
                    playback.reading,
                    slot.reading_generation(playback.player),
                    slot.returned_generation(playback.player),
                ),
            };
            if !playback_is_allowed(session, playback, now) {
                vto::log("companion playback discarded: its companion page, account, reading session or library entry was replaced");
                return false;
            }
            // The acceptance reads the session its own press named from this
            // line; it carries no cue text and no account detail.
            vto::log(format!("companion playback {}:{}:{} reading {}", playback.action, playback.player, playback.navigation, playback.reading));
            // The pause starts the reading session it names before its claim
            // reaches the slot; recording it here makes the claim and the
            // later Return belong to the same session. The Return closes that
            // session, so a pause held behind it is stale.
            if playback.action == "pause" {
                slot.readings.insert(playback.player.to_string(), playback.reading);
            } else {
                slot.returned.insert(playback.player.to_string(), playback.reading);
            }
        }
        let script = crate::companion::playback_script(playback.action, playback.player, playback.navigation, playback.reading, playback.page);
        if let Err(e) = eval(script) {
            vto::log(format!("companion playback: {e}"));
        }
        true
    }
}

impl Notifier for TauriNotifier {
    #[cfg(target_os = "android")]
    fn register_sync(&self, owner: &str) -> Result<(), String> {
        app(&self.0)?.state::<crate::android::Mobile>().register_sync(owner)
    }
    #[cfg(target_os = "android")]
    fn sync_background(&self, owner: &str, generation: u64, enabled: bool) -> Result<bool, String> {
        app(&self.0)?.state::<crate::android::Mobile>().sync_background(owner, generation, enabled)
    }
    fn ongoing(&self, job_id: &str, state: &str, title: &str, percent: i64) {
        let title = if self.current_generation(job_id).is_some() { title } else { "진행 중인 자막 작업" };
        // Android: the foreground service's ongoing notification carries the progress.
        #[cfg(target_os = "android")]
        if let Ok(app) = app(&self.0) {
            app.state::<crate::android::Mobile>().job(state, title, percent);
            return;
        }
        // ponytail: desktop toasts cannot be updated in place, so progress goes to the
        // window title and one toast says the job runs on.
        if let Ok(app) = app(&self.0) {
            if let Some(w) = app.get_window("main") {
                let t = if state == "hidden" { "영상 번역 오버레이".to_string() } else { format!("자막 만드는 중 {percent}% · {title}") };
                let _ = w.set_title(&t);
            }
        }
        if state == "shown" {
            self.show("자막을 만들고 있습니다", &format!("{title} — 창을 닫아도 계속됩니다."));
        }
    }

    /// Android: the foreground service starts here, while the app is on screen.
    #[cfg(target_os = "android")]
    fn hold(&self, _job_id: &str, title: &str) -> Result<(), String> {
        app(&self.0)?.state::<crate::android::Mobile>().start(title)
    }

    fn ready(&self, job_id: &str, text: &str, url: &str) {
        let generation = self.current_generation(job_id);
        let text = if generation.is_some() { text } else { "이 기기에서 시작한 자막 작업이 완료됐습니다. 작업을 시작한 계정의 보관함에서 확인해 주세요." };
        // The first screen shows it with an open button too.
        if let Ok(app) = app(&self.0) {
            if let (Some(w), Some(generation)) = (app.get_webview("main"), generation) {
                let _ = w.eval(format!("window.vtoReady && window.vtoReady({})", serde_json::json!({ "text": text, "url": url, "account_generation":generation })));
            }
            #[cfg(windows)]
            match ready_toast(app, text, job_id) {
                Ok(()) => return,
                Err(e) => vto::log(format!("ready toast: {e}")),
            }
            #[cfg(target_os = "android")]
            match app.state::<crate::android::Mobile>().ready(job_id, text) {
                Ok(()) => return,
                Err(e) => vto::log(format!("ready notice: {e}")),
            }
        }
        let _ = job_id;
        self.show("자막 준비 완료", text);
    }
}

/// The ready toast's click launches `vto-open:<job id>`.
const SCHEME: &str = "vto-open";

/// Opens the video of a `vto-open:<job id>` argument, if there is one. Only a
/// job that finished here can be named, so a link elsewhere cannot steer the app.
/// False when the arguments name no video to open.
fn open_from_args(h: &Handle, args: &[String]) -> bool {
    let Some(id) = args.iter().find_map(|a| a.strip_prefix(SCHEME)?.strip_prefix(':')) else { return false };
    let id = id.trim_matches('/');
    let Ok(app) = app(h) else { return false };
    let core = app.state::<Arc<Core>>();
    let page = core.library(None).ok().and_then(|library| library.run(|store| {
        let Some(job) = store.job(id)?.filter(|j| j.notified) else { return Ok(None) };
        if store.deleted(&job.video_key)?.is_some() { return Ok(None); }
        let video = store.video(&job.video_key)?;
        if let Some(video) = &video { store.set_opened_url(&video.page_url)?; }
        Ok(video)
    }).ok().flatten());
    match page {
        Some(_) => {
            // A notification can arrive before Watch mounts or while the
            // library owns the screen. P9 now holds the checked video.
            match crate::screens::show_main(app, None).and_then(|main| main.eval(
                "history.replaceState(null,'','/');window.dispatchEvent(new PopStateEvent('popstate'));window.dispatchEvent(new Event('vto-library-changed'))"
            )) {
                Ok(()) => true,
                Err(e) => { vto::log(format!("show ready video: {e}")); false }
            }
        }
        None => {
            vto::log(format!("{SCHEME}: no finished job {id}"));
            false
        }
    }
}

/// A second launch of the app (from its shortcut, or a toast naming no video
/// it can open): the running app's screen comes back, shown and in
/// front, though it was hidden while a job ran (R6), or made again when it
/// was closed while the site window kept the app running.
#[cfg(desktop)]
fn relaunched(h: &Handle, args: &[String]) {
    if open_from_args(h, args) {
        return;
    }
    let Ok(app) = app(h) else { return };
    if let Err(e) = crate::screens::show_main(app, None) {
        vto::log(format!("screens window: {e}"));
    }
}

/// A Windows toast whose click opens the video at any later time, even after
/// the app has quit: it is a protocol launch of this executable, not an event
/// on a live object. A running app gets the launch through single-instance.
#[cfg(windows)]
fn ready_toast(app: &AppHandle<Wry>, text: &str, job_id: &str) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // An unpackaged build has no registered app id of its own; the plugin uses PowerShell's then too.
    let dev = exe.parent().is_some_and(|d| d.ends_with("target/debug") || d.ends_with("target/release"));
    let app_id = if dev { POWERSHELL_APP_ID.to_string() } else { app.config().identifier.clone() };
    // WinRT needs COM on this (the worker's) thread; an earlier init is fine too.
    unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(None, windows::Win32::System::Com::COINIT_MULTITHREADED);
    }
    show_once(&app_id, &toast_xml(text, job_id), job_id).map(|_| ()).map_err(|e| e.to_string())
}

/// Shows the toast tagged with its job, unless that job's toast is still in
/// Action Center: a job resumed after a crash between showing its notice and
/// recording it sends again, and that must not make a second one (E2).
/// True when it was shown.
#[cfg(windows)]
fn show_once(app_id: &str, xml: &str, job_id: &str) -> windows::core::Result<bool> {
    use windows::core::HSTRING;
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    let (app_id, tag) = (HSTRING::from(app_id), HSTRING::from(job_id));
    let earlier = ToastNotificationManager::History()?.GetHistoryWithId(&app_id)?;
    if earlier.into_iter().any(|t| t.Tag().is_ok_and(|g| g == tag) && t.Group().is_ok_and(|g| g == TOAST_GROUP)) {
        return Ok(false);
    }
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    toast.SetTag(&tag)?; // job ids are 36 characters; tags may have 64
    toast.SetGroup(&HSTRING::from(TOAST_GROUP))?;
    ToastNotificationManager::CreateToastNotifierWithId(&app_id)?.Show(&toast)?;
    Ok(true)
}

#[cfg(windows)]
const TOAST_GROUP: &str = "vto-ready";

/// The ready toast; a click launches `vto-open:<job id>`.
#[cfg(windows)]
fn toast_xml(text: &str, job_id: &str) -> String {
    let esc = |s: &str| s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;");
    format!(
        r#"<toast activationType="protocol" launch="{SCHEME}:{}"><visual><binding template="ToastGeneric"><text>자막 준비 완료</text><text>{}</text></binding></visual></toast>"#,
        esc(job_id),
        esc(text)
    )
}

#[cfg(all(test, windows))]
#[path = "app_toast_tests.rs"]
mod toast_tests;

#[cfg(windows)]
const POWERSHELL_APP_ID: &str = r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe";

/// `HKCU\Software\Classes\vto-open`: this user's protocol handler, pointing at this executable.
#[cfg(windows)]
fn register_scheme(exe: &std::path::Path) -> Result<(), String> {
    use windows::core::HSTRING;
    use windows::Win32::System::Registry::{RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ};
    let set = |key: &str, name: Option<&str>, value: &str| {
        let wide: Vec<u16> = value.encode_utf16().chain([0]).collect();
        let bytes = unsafe { std::slice::from_raw_parts(wide.as_ptr().cast::<u8>(), wide.len() * 2) };
        let name = name.map(HSTRING::from);
        let err = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                &HSTRING::from(format!(r"Software\Classes\{SCHEME}{key}")),
                name.as_ref().map_or(windows::core::PCWSTR::null(), |n| windows::core::PCWSTR(n.as_ptr())),
                REG_SZ.0,
                Some(bytes.as_ptr().cast()),
                bytes.len() as u32,
            )
        };
        err.ok().map_err(|e| format!("register {SCHEME}: {e}"))
    };
    set("", None, "URL:영상 번역 오버레이")?;
    set("", Some("URL Protocol"), "")?;
    set(r"\shell\open\command", None, &format!("\"{}\" \"%1\"", exe.display()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let handle: Handle = Arc::new(OnceLock::new());
    let setup_handle = handle.clone();
    let mut ctx = tauri::generate_context!();
    *ctx.runtime_authority_mut() = commands::authority();
    let builder = commands::handlers(tauri::Builder::default());
    #[cfg(desktop)]
    let isolated_profile = cfg!(debug_assertions) && (std::env::var_os("WIKI_NATIVE_PROFILE").is_some() || std::env::var_os("VTO_APP_DATA_DIR").is_some());
    // Registered first: a second launch (a clicked toast) hands its arguments over and exits
    // before it opens the store the running app's worker uses.
    #[cfg(desktop)]
    let builder = {
        let h = handle.clone();
        if isolated_profile { builder } else {
            builder.plugin(tauri_plugin_single_instance::init(move |_, args, _| relaunched(&h, &args)))
        }
    };
    #[cfg(target_os = "android")]
    let builder = builder.plugin(crate::android::plugin());
    builder
        .plugin(tauri_plugin_notification::init())
        .on_page_load(|webview, payload| {
            if webview.label() == "main" && payload.event() == tauri::webview::PageLoadEvent::Started {
                if let Some(core) = webview.app_handle().try_state::<Arc<Core>>() {
                    core.svc.browser.main_page_started();
                }
            }
            if webview.label() == COMPANION {
                // A reloaded companion is a new page document: its first mode
                // update must be adopted and the departed page's delayed ones
                // discarded. Only the slot's counters change here, so this is
                // safe inside the page-load callback.
                if payload.event() == tauri::webview::PageLoadEvent::Started {
                    if let Some(core) = webview.app_handle().try_state::<Arc<Core>>() {
                        core.svc.browser.companion_page_started();
                    }
                }
                return;
            }
            if webview.label() != SITE {
                return;
            }
            let Some(core) = webview.app_handle().try_state::<Arc<Core>>() else { return; };
            let url = payload.url().to_string();
            match payload.event() {
                // The pre-script seam: only the grant is touched, never the
                // webview, so it is safe to run inside the page-load callback.
                tauri::webview::PageLoadEvent::Started => site_page_load(&core, tauri::webview::PageLoadEvent::Started, &url, 0),
                tauri::webview::PageLoadEvent::Finished => {
                    let core = core.inner().clone();
                    // The event's own document, read before the worker can run:
                    // a delayed worker must not clean up for a document that
                    // has since been replaced.
                    let document = core.svc.browser.document_generation();
                    // Retiring the companion takes its slot and calls into the
                    // webview, which can wait on this UI thread (another worker
                    // may hold the slot while waiting for it): hand the work to
                    // a worker instead of blocking the callback's thread.
                    std::thread::spawn(move || site_page_load(&core, tauri::webview::PageLoadEvent::Finished, &url, document));
                }
            }
        })
        .setup(move |app| {
            let _ = setup_handle.set(app.handle().clone());
            let data_dir = app.path().app_local_data_dir()?;
            // Isolated desktop acceptance data never shares a user's installed library.
            #[cfg(all(debug_assertions, desktop))]
            let data_dir = std::env::var_os("WIKI_NATIVE_PROFILE").or_else(|| std::env::var_os("VTO_APP_DATA_DIR"))
                .map(std::path::PathBuf::from).unwrap_or(data_dir);
            #[cfg(all(debug_assertions, target_os = "android"))]
            let data_dir = if data_dir.join("native-verification.enabled").is_file() {
                data_dir.join("native-verification")
            } else {
                data_dir
            };
            crate::init_diagnostics(&data_dir).map_err(std::io::Error::other)?;
            let whisper = Whisper::new(&data_dir, std::env::var_os("VTO_WHISPER_MODEL").map(Into::into));
            #[cfg(target_os = "android")]
            let keystore: Box<dyn vto::KeyStore> = Box::new(app.state::<crate::android::Mobile>().inner().clone());
            #[cfg(not(target_os = "android"))]
            let keystore: Box<dyn vto::KeyStore> = {
                let store = crate::platform::CredentialStore::default();
                #[cfg(all(debug_assertions, desktop))]
                let store = if isolated_profile { crate::platform::CredentialStore::for_folder(&data_dir) } else { store };
                Box::new(store)
            };
            // Debug builds only: device tests name a stand-in Gemini in the app's private data folder.
            #[cfg(debug_assertions)]
            let gemini = std::fs::read_to_string(data_dir.join("gemini_base_url.txt")).ok().map(|s| s.trim().to_string());
            #[cfg(not(debug_assertions))]
            let gemini: Option<String> = None;
            let gemini_base_url = gemini.unwrap_or_else(|| vto::GEMINI_BASE_URL.into());
            let core = Core::start(
                Config { data_dir, gemini_base_url, allow_loopback_media: false },
                Services {
                    keystore,
                    browser: Box::new(TauriBrowser(setup_handle.clone(), Mutex::default(), Mutex::default(), AtomicU64::default(), Mutex::default(), Mutex::default(), AtomicU64::default())),
                    notifier: Box::new(TauriNotifier(setup_handle.clone())),
                    transcriber: Box::new(whisper),
                    extractor: Box::new(youtube::InnertubeExtractor),
                },
            )?;
            #[cfg(windows)]
            core.account.configure(Arc::new(crate::account::WindowsAccount::new(&core.cfg.data_dir)))?;
            #[cfg(target_os = "android")]
            core.account.configure(Arc::new(app.state::<crate::android::Mobile>().inner().clone()))?;
            let restore_core = core.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(error) = restore_core.account.restore() { vto::log(error.to_string()); }
            });
            app.manage(core.clone());
            #[cfg(any(windows, target_os = "android"))]
            match crate::sync_runtime::Runtime::start(&core, cfg!(windows)) {
                Ok(runtime) => { app.manage(runtime); },
                Err(_) => vto::log("native sync controller could not start"),
            }
            crate::screens::show_main(&*app, cfg!(target_os = "ios").then_some(OVERLAY_JS))?;
            #[cfg(target_os = "android")]
            {
                let h = setup_handle.clone();
                let open = move |id: &str| {
                    open_from_args(&h, &[format!("{SCHEME}:{id}")]);
                };
                if let Err(e) = app.state::<crate::android::Mobile>().watch_open(open) {
                    vto::log(e);
                }
                let mobile = app.state::<crate::android::Mobile>().inner().clone();
                let site_core = core.clone();
                let replies = mobile.clone();
                mobile.site_bridge(move |event| {
                    let core = site_core.clone();
                    let caller = event["url"].as_str().unwrap_or_default().to_owned();
                    match event["kind"].as_str() {
                        Some("started") => core.svc.browser.forget_video_grant(),
                        Some("finished") => {
                            let document = core.svc.browser.document_generation();
                            tauri::async_runtime::spawn_blocking(move || {
                                site_page_load(&core, tauri::webview::PageLoadEvent::Finished, &caller, document)
                            });
                        }
                        Some("request") => {
                            let Some(token) = event["token"].as_u64() else { return; };
                            let Some(raw) = event["message"].as_str() else { return; };
                            let request = commands::SiteRequest::capture(&core, &caller, raw);
                            let id = event["id"].clone();
                            let mobile = replies.clone();
                            tauri::async_runtime::spawn_blocking(move || {
                                let result = request.and_then(|request| request.dispatch(&core));
                                let message = crate::bridge::message(&id, result);
                                if let Err(e) = mobile.site("siteReply", serde_json::json!({"token":token,"message":message})) {
                                    vto::log(format!("site reply: {e}"));
                                }
                            });
                        }
                        _ => {}
                    }
                }).map_err(std::io::Error::other)?;
            }
            // On every start, so the handler follows the executable if it moves.
            #[cfg(windows)]
            if !isolated_profile {
                if let Err(e) = std::env::current_exe().map_err(|e| e.to_string()).and_then(|exe| register_scheme(&exe)) {
                    vto::log(e);
                }
            }
            // Started by a clicked toast while the app was not running.
            let _ = open_from_args(&setup_handle, &std::env::args().collect::<Vec<_>>());
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(windows)]
            if let WindowEvent::Resized(size) = event {
                if let Some(main) = window.app_handle().get_webview("main") {
                    let _ = main.set_size(*size);
                    let _ = main.eval("window.dispatchEvent(new Event('vto-stage-resize'))");
                }
            }
            if matches!(event, WindowEvent::Focused(true)) {
                foreground(window.app_handle(), Some(window.label()));
            }
            // Closing the screen while a job runs only hides it: the job goes on (R6).
            if let WindowEvent::CloseRequested { api, .. } = event {
                let core = window.app_handle().state::<Arc<Core>>();
                if core.has_active_job().unwrap_or(true) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(ctx)
        .expect("start the app")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = &event {
                if let Some(core) = app.try_state::<Arc<Core>>() { core.account.shutdown(); }
                if let Some(runtime) = app.try_state::<crate::sync_runtime::Runtime>() {
                    if let Some(worker) = runtime.stop() {
                        api.prevent_exit();
                        let quitting = app.clone(); let code = code.unwrap_or(0);
                        if std::thread::Builder::new().name("sync-shutdown".into()).spawn(move || {
                            if worker.join().is_err() { vto::log("native sync controller panicked during shutdown"); }
                            quitting.exit(code);
                        }).is_err() { app.exit(code); }
                    }
                }
            }
            if matches!(event, tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit) {
                if let Some(core) = app.try_state::<Arc<Core>>() { core.account.shutdown(); }
            }
            if matches!(event, tauri::RunEvent::Resumed) { foreground(app, None); }
        });
}

/// The site webview's document lifecycle for the companion. A new document
/// revokes the person's confirmation before any of its scripts run: WebView2
/// raises ContentLoading (Tauri's `Started`) for a committed new document,
/// reload included, and not for a same-document navigation. A finished load
/// (`document` is the generation the event was raised for) retires the
/// companion an earlier document left — never a reader the finished document
/// opened during its own load — and remembers the YouTube page it landed on.
fn site_page_load(core: &Core, event: tauri::webview::PageLoadEvent, url: &str, document: u64) {
    if crate::screens::is_app_url(url) { return; }
    if event == tauri::webview::PageLoadEvent::Started {
        core.svc.browser.forget_video_grant();
        return;
    }
    core.svc.browser.companion_load_finished(document);
    if let Err(e) = crate::api::youtube_page_loaded(core, url) {
        vto::log(format!("remember YouTube page: {e}"));
    }
}

fn foreground(app: &AppHandle<Wry>, window_label: Option<&str>) {
    let Some(core) = app.try_state::<Arc<Core>>() else { return };
    let core = core.inner().clone();
    let app = app.clone();
    let window_label = window_label.unwrap_or("main").to_string();
    std::thread::spawn(move || {
        let result = core.updates.check(&core.cfg.data_dir, false);
        if let Some(window) = app.get_webview("main") {
            let _ = window.eval("window.dispatchEvent(new Event('vto-foreground'))");
        }
        let Ok(result) = result else { return };
        let Ok(update) = serde_json::from_value::<crate::updates::Update>(result["update"].clone()) else { return };
        // The site window may also hold the companion, so the window and the
        // page in it are resolved separately; the page keeps the window's label.
        let Some((window, page)) = page_of(&app, &window_label) else { return };
        #[cfg(windows)]
        {
            #[link(name = "user32")]
            extern "system" { fn GetForegroundWindow() -> *mut std::ffi::c_void; }
            if !window.hwnd().is_ok_and(|h| h.0 == unsafe { GetForegroundWindow() }) { return; }
        }
        let Ok(url) = page.url() else { return };
        if url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost") { return; }
        // Site pages never receive update IPC permissions or release-note HTML.
        static NOTICE_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        use std::sync::atomic::Ordering;
        if NOTICE_OPEN.swap(true, Ordering::SeqCst) { return; }
        if crate::updates::dismissed(&core.cfg.data_dir, &update.version) {
            NOTICE_OPEN.store(false, Ordering::SeqCst);
            return;
        }
        let action = site_update_notice(&app, &window, &update);
        match action {
            Ok(true) => {
                if crate::updates::open(&core, &update.version).is_ok() { let _ = core.updates.dismiss(&core.cfg.data_dir, &update.version); }
            }
            Ok(false) => { let _ = core.updates.dismiss(&core.cfg.data_dir, &update.version); }
            Err(e) => vto::log(format!("release notice: {e}")),
        }
        NOTICE_OPEN.store(false, Ordering::SeqCst);
    });
}

/// The app-owned answer an embedded player needs: a page cannot click this
/// dialog or answer it, so the pair it confirms is the person's, not the page's.
/// The title matches what the acceptance fixture looks for.
const EMBED_PROMPT_TITLE: &str = "자막 표시 확인";

#[cfg(windows)]
fn embedded_confirmation(app: &AppHandle<Wry>, caller: &str, title: &str) -> bool {
    #[link(name = "user32")]
    extern "system" { fn MessageBoxW(parent: *mut std::ffi::c_void, text: *const u16, title: *const u16, flags: u32) -> i32; }
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let origin = url::Url::parse(caller).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_else(|| caller.to_string());
    let video = if title.trim().is_empty() { "유튜브 영상".to_string() } else { format!("\"{}\"", title.trim()) };
    let caption = wide(EMBED_PROMPT_TITLE);
    let text = wide(&format!(
        "{origin} 페이지의 {video} 자막과 설명을 이 화면에 표시할까요?\n\n예: 이 페이지에서 설명과 기록을 엽니다.\n아니요: 이 페이지의 자막만 표시합니다."
    ));
    let parent = app.get_window("main").and_then(|w| w.hwnd().ok()).map(|h| h.0 as isize).unwrap_or(0);
    let (reply, action) = std::sync::mpsc::channel();
    // The modal belongs to the window's UI thread; only this worker waits.
    // Yes/No with No as the default: an accidental Enter declines.
    let shown = app.run_on_main_thread(move || {
        let result = unsafe { MessageBoxW(parent as *mut _, text.as_ptr(), caption.as_ptr(), 0x4 | 0x20 | 0x100 | 0x10000) }; // MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2 | MB_SETFOREGROUND
        let _ = reply.send(result);
    });
    let answer = action.recv();
    vto::log(format!("embedded confirmation dialog returned {answer:?}"));
    shown.is_ok_and(|_| matches!(answer, Ok(6)))
}

fn site_update_notice(_app: &AppHandle<Wry>, _window: &tauri::Window<Wry>, update: &crate::updates::Update) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    return _app.state::<crate::android::Mobile>().update_notice(update);
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        extern "system" { fn MessageBoxW(parent: *mut std::ffi::c_void, text: *const u16, title: *const u16, flags: u32) -> i32; }
        let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
        let title = wide(&format!("새 버전 {}", update.version));
        let text = wide(&format!("{}\n\n{}\n\n확인: 브라우저에서 내려받기\n취소: 이 버전 알림 닫기", update.summary, update.download_url));
        let parent = _window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let (reply, action) = std::sync::mpsc::channel();
        // The modal belongs to the window's UI thread; only this worker waits for the user's choice.
        _app.run_on_main_thread(move || {
            let result = unsafe { MessageBoxW(parent as *mut _, text.as_ptr(), title.as_ptr(), 0x41) };
            let _ = reply.send(result);
        }).map_err(|e| e.to_string())?;
        let result = action.recv().map_err(|e| e.to_string())?;
        return match result { 1 => Ok(true), 2 => Ok(false), _ => Err("could not show release notice".into()) };
    }
    #[cfg(not(any(windows, target_os = "android")))]
    Err("unsupported platform".into())
}

#[cfg(test)]
mod window_tests {
    use super::*;

    #[cfg(any(windows, target_os = "android"))]
    mod study {
        use super::*;
        use serde_json::{json, Value};

        fn stage() -> CompanionSlot {
            CompanionSlot {
                stage: Some([0, 0, 640, 360]), stage_page: Some("lecture".into()),
                player: Some(("player".into(), 0)), ready: true,
                last: Some(json!({"ownership":{"main":0,"stage":"lecture","account":2},
                    "player":"player","navigation":0,"cue_text":"word","cue_seq":1,
                    "video_key":"video","subtitle_version_digest":"digest","duration_ms":3000})),
                ..Default::default()
            }
        }

        fn request(main: bool, action: &str) -> Value {
            let mut raw = stage().last.unwrap();
            raw["page"] = if main { "main" } else { "band" }.into();
            raw["action"] = action.into();
            raw["band_document"] = 0.into();
            raw["reading"] = 1.into();
            raw["seq"] = 1.into();
            raw["reader_open"] = true.into();
            raw["was_playing"] = true.into();
            raw["start_utf16"] = 0.into();
            raw["end_utf16"] = 4.into();
            raw["position_ms"] = 100.into();
            raw
        }

        fn run(slot: &mut CompanionSlot, main: bool, raw: &Value, fail: usize) -> bool {
            let mut delivered = 0;
            slot.apply_study(main, Some(2), 0, &CompanionBinding::default(), raw, |_, _| {
                delivered += 1;
                (delivered != fail).then_some(())
            }).is_some()
        }

        fn state(slot: &CompanionSlot) -> Value {
            json!([slot.main_page,slot.main_seq,slot.mode_page,slot.mode_seq,slot.reading_clock,
                slot.reader_open,slot.press,slot.reading_owner,slot.interaction,slot.readings,slot.returned])
        }

        #[test]
        fn return_survives_clipping_and_restore_but_not_detachment() {
            for restore in [false, true] {
                let mut slot = stage();
                assert!(run(&mut slot, true, &request(true, "pause"), 0));
                assert!(run(&mut slot, true, &request(true, "mode"), 0));
                let visible = slot.stage.take();
                if restore { slot.stage = visible; }
                assert!(slot.reader_open && slot.interaction == slot.player);
                let mut band = request(false, "pause");
                band["reading"] = 2.into();
                assert!(!run(&mut slot, false, &band, 0));
                assert!(run(&mut slot, true, &request(true, "play"), 0));
                let mut close = request(true, "mode");
                close["seq"] = 2.into();
                close["reader_open"] = false.into();
                assert!(run(&mut slot, true, &close, 0));
                assert!(!slot.reader_open && slot.interaction.is_none());
                slot.detach_stage();
                assert!(!run(&mut slot, true, &request(true, "seek"), 0));
            }
        }

        #[test]
        fn rejected_study_actions_leave_every_counter_and_owner_unchanged() {
            for (main, action, fail) in [(true,"mode",1),(false,"mode",1),(false,"pause",1),
                (false,"pause",2),(true,"pause",1),(true,"pause",2),(false,"select",1),
                (false,"select",2),(false,"play",1),(true,"seek",1)] {
                let mut slot = stage();
                if matches!(action, "select" | "play" | "seek") {
                    slot.main_page = Some("main".into());
                    assert!(run(&mut slot, false, &request(false, "pause"), 0));
                }
                let before = state(&slot);
                let raw = request(main, action);
                assert!(!run(&mut slot, main, &raw, fail), "{action} {fail}");
                assert_eq!(state(&slot), before, "{action} {fail}");
                assert!(run(&mut slot, main, &raw, 0));
                if action == "select" {
                    assert!(!run(&mut slot, false, &request(false,"play"), 0));
                    assert!(run(&mut slot, true, &request(true,"play"), 0));
                }
            }
        }

        #[test]
        fn stale_history_mode_cannot_claim_identity_or_consume_sequence() {
            let mut slot = stage();
            assert!(run(&mut slot, false, &request(false,"pause"), 0));
            let before = state(&slot);
            let mut stale = request(true, "mode");
            stale["reading"] = 0.into();
            stale["page"] = "earlier".into();
            assert!(!run(&mut slot, true, &stale, 0));
            assert_eq!(state(&slot), before);
            assert!(!run(&mut slot, true, &request(true, "mode"), 0));
            assert_eq!(state(&slot), before);
            let mut release = request(false, "mode");
            release["pressed"] = false.into();
            assert!(run(&mut slot, false, &release, 0));
            assert!(run(&mut slot, true, &request(true, "mode"), 0));
            assert!(!run(&mut slot, false, &request(false, "select"), 0));
        }
    }

    #[test]
    fn trusted_selection_rejects_invalid_utf16_and_different_cue_identity() {
        let saved = serde_json::json!({"video_key":"v","subtitle_version_digest":"d","cue_seq":0,"cue_text":"😀 가"});
        for (start,end,ok) in [(0,2,true),(1,2,false),(0,1,false),(2,3,false),(3,4,true),(3,5,false),(3,3,false)] {
            assert_eq!(valid_range(&serde_json::json!({"start_utf16":start,"end_utf16":end}), &saved), ok);
        }
        assert!(matches_cue(&saved,&saved));
        for key in ["video_key","subtitle_version_digest","cue_seq"] {
            let mut stale = saved.clone();
            stale[key] = 1.into();
            assert!(!matches_cue(&stale,&saved));
        }
    }

    #[test]
    fn stage_measurements_require_current_account_and_increasing_sequence() {
        let mut slot = CompanionSlot::default();
        for (seq, current, allowed) in [
            (2, Some(1), true), (2, Some(1), false), (1, Some(1), false),
            (4, None, false), (4, Some(2), false), (3, Some(1), true),
        ] {
            assert_eq!(slot.accept_stage(seq, 1, current), allowed);
        }
    }

    #[test]
    fn stage_restore_requires_the_saved_page_but_hiding_and_live_updates_skip_storage() {
        let mut slot = CompanionSlot::default();
        for (saved, allowed) in [(None, false), (Some("other"), false), (Some("lecture"), true)] {
            assert_eq!(slot.allow_stage("lecture", true, || Ok(saved.map(String::from))), Ok(allowed));
        }
        assert_eq!(slot.allow_stage("lecture", false, || panic!()), Ok(true));
        slot.stage_page = Some("lecture".into());
        assert_eq!(slot.allow_stage("lecture", true, || panic!()), Ok(true));
    }

    #[test]
    fn stage_fullscreen_expands_only_a_visible_stage() {
        let rect = Some([20, 70, 620, 400]);
        let screen = Some([1920, 1080]);
        assert_eq!(TauriBrowser::stage_rect(rect, None), rect);
        assert_eq!(TauriBrowser::stage_rect(rect, screen), Some([0,0,1920,1080]));
        for hidden in [None, Some([20,70,20,400]), Some([20,70,620,69])] {
            assert_eq!(TauriBrowser::stage_rect(hidden, screen), None);
        }
    }

    #[cfg(windows)]
    #[test]
    fn stage_offsets_and_clips_the_companion_in_logical_pixels() {
        let place = |x,y| TauriBrowser::in_stage([40,140,640,540], 2.0,
            tauri::LogicalPosition::new(x,y), tauri::LogicalSize::new(300.0,200.0));
        let (pos, size) = place(10.0,180.0).unwrap();
        assert_eq!((pos.x,pos.y,size.width,size.height), (30.0,250.0,290.0,20.0));
        for (x,y) in [(-1.0,0.0),(300.0,0.0),(0.0,200.0)] {
            assert!(place(x,y).is_none());
        }
    }

    #[test]
    fn stage_retirement_forgets_child_and_reader_state_but_rejects_old_measurements() {
        let mut slot = CompanionSlot {
            stage: Some([20,70,620,400]), stage_sequence: 7, stage_page: Some("lecture".into()),
            stage_key: Some("key".into()), panel: true, ready: true, last: Some(serde_json::json!({})),
            ..Default::default()
        };
        slot.detach_stage();
        slot.drop_webview();
        assert!(slot.stage.is_none() && slot.stage_page.is_none() && slot.stage_key.is_none());
        assert!(!slot.panel && !slot.ready && slot.last.is_none());
        assert!(!slot.accept_stage(6, 1, Some(1)));
    }

    /// The site document's lifetime, over the two page-load events: Started
    /// revokes the person's confirmation before the replacement document's
    /// scripts run (a reload is such a document); Finished hands the load's own
    /// document to the companion cleanup and leaves the answer in place.
    #[test]
    fn the_site_page_load_forgets_the_confirmation_and_keeps_the_companion_lifecycle() {
        use crate::pipeline::worker_tests::idle_core;

        #[derive(Default)]
        struct Document {
            document: Arc<Mutex<u64>>,
            grant: Arc<Mutex<Option<(String, String)>>>,
            calls: Arc<Mutex<Vec<String>>>,
        }
        impl Browser for Document {
            fn navigate(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
            fn clear_site_data(&self) -> Result<(), String> { Ok(()) }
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
            fn companion_retire(&self, _owner: CompanionOwner<'_>) { self.calls.lock().unwrap().push("retire".into()); }
            fn companion_load_finished(&self, document: u64) {
                self.calls.lock().unwrap().push(format!("load-finished:{document}"));
            }
        }

        let dir = std::env::temp_dir().join(format!("vto-page-load-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut core = idle_core(&dir, "");
        let document = Document::default();
        let (generation, grant, calls) = (document.document.clone(), document.grant.clone(), document.calls.clone());
        core.svc.browser = Box::new(document);
        let caller = "https://lectures.example.org/course/attention";
        let key = "kCc8FmEb1nY";
        // Over the two events: Started advances the generation (so a dialog
        // still open cannot answer for the old document) and touches no
        // companion; Finished hands its own document to the companion cleanup
        // and does not advance or touch the answer.
        let observe = |event| {
            *grant.lock().unwrap() = None;
            let before = *generation.lock().unwrap();
            assert!(core.svc.browser.grant_video_if_current(caller, key, before));
            calls.lock().unwrap().clear();
            // The page-load handler reads the event's document; the event is
            // synchronous here, so it is the generation Started left.
            let document = *generation.lock().unwrap();
            site_page_load(&core, event, caller, document);
            let advanced = *generation.lock().unwrap() - before;
            (core.svc.browser.video_granted(caller, key), calls.lock().unwrap().clone(), advanced)
        };
        assert_eq!(observe(tauri::webview::PageLoadEvent::Started), (false, vec![], 1), "a new document inherited the answer or kept its generation");
        assert_eq!(
            observe(tauri::webview::PageLoadEvent::Finished),
            (true, vec![format!("load-finished:{}", *generation.lock().unwrap())], 0),
            "a finished load touched the answer, the generation, or did not carry its document"
        );
    }

    /// A finished load retires only a companion an earlier document left. A
    /// reader the finished document opened during its own load is that
    /// document's, and a worker whose document has since been replaced retires
    /// nothing: the newer document's own load decides.
    #[test]
    fn a_finished_load_retires_only_the_previous_documents_companion() {
        // (current generation, the finished load's document, the slot's owner)
        let cases = [
            (7, 7, Some(7), false, "the reader opened during the finished load"),
            (7, 7, Some(6), true, "the previous document's band"),
            (7, 7, None, true, "a companion nobody has reported for"),
            (8, 7, Some(7), false, "a delayed worker for a replaced document"),
            (8, 7, Some(6), false, "a delayed worker after a newer document started"),
            (8, 7, Some(8), false, "a delayed worker beside the current document's reader"),
        ];
        for (current, finished, owner, retires, what) in cases {
            assert_eq!(load_finished_retires(current, finished, owner), retires, "{what}");
        }
    }

    /// A companion mutation carries the generation of the report that asked;
    /// the slot re-reads it after any wait, so only a still-current document may
    /// act. The browser host (no site document) is unbound as before.
    #[test]
    fn a_companion_mutation_needs_its_document_to_still_be_current() {
        let cases = [(Some(4), 4, true), (Some(4), 5, false), (Some(0), 0, true), (None, 9, true)];
        for (document, current, allowed) in cases {
            assert_eq!(mutation_is_current(document, current), allowed, "{document:?} against {current}");
        }
    }

    /// A cached or delayed report also carries the account generation it was
    /// accepted under; a retirement moves it, so the report is discarded. A
    /// report with no ticket (an accountless host) has only the document rule.
    #[test]
    fn a_companion_mutation_needs_its_account_to_still_be_current() {
        let cases = [
            (Some(4), Some(4), true, "the same account"),
            (Some(4), Some(5), false, "a signed-out or signed-in account"),
            (Some(4), None, false, "an account whose status cannot be read"),
            (None, Some(5), true, "a report that carried no ticket"),
            (None, None, true, "an accountless host"),
        ];
        for (account, current, allowed, what) in cases {
            assert_eq!(account_is_current(account, current), allowed, "{what}");
        }
    }

    /// A page that replaces its video element without a navigation keeps its
    /// document and account, so only the player session tells the old
    /// overlay's delayed hide or retirement from the replacement's reader.
    #[test]
    fn a_destructive_companion_mutation_needs_the_player_the_slot_shows() {
        let cases = [
            (None, Some(("a", 0)), true, "an empty slot"),
            (Some(("a", 0)), Some(("a", 0)), true, "the same player"),
            (Some(("a", 0)), Some(("a", 1)), true, "the same player after a same-document navigation"),
            (Some(("a", 0)), Some(("b", 0)), false, "a replacement player in the same document"),
            (Some(("a", 0)), None, true, "the app's own navigation"),
        ];
        for (slot, mutation, matches, what) in cases {
            assert_eq!(session_matches(slot, mutation), matches, "{what}");
        }
    }

    /// A different player may take the slot only while the reader is closed
    /// and no gesture or reader is claiming it: with the reader open, or while
    /// the companion reports its own press or open reader, its owner stays the
    /// player the reader belongs to, so a delayed report from a player the
    /// page replaced cannot make the companion see a player change and
    /// dismiss it or move the cue under the pointer.
    #[test]
    fn a_new_player_takes_the_slot_only_while_the_reader_is_closed() {
        let cases = [
            (None, Some(("a", 0)), None, true, true, "an empty slot"),
            (None, Some(("a", 0)), None, false, true, "an empty slot with the reader closed"),
            (Some(("a", 0)), Some(("a", 0)), None, true, true, "the same player"),
            (Some(("a", 0)), Some(("a", 2)), None, true, true, "the same player after a navigation"),
            (Some(("a", 0)), Some(("b", 0)), None, false, true, "another player while the reader is closed"),
            (Some(("a", 0)), Some(("b", 0)), None, true, false, "another player while the reader is open"),
            (Some(("a", 0)), None, None, true, true, "a report with no player"),
            (Some(("a", 0)), Some(("b", 0)), Some(("a", 0)), false, false, "another player while a press claims the band"),
            (Some(("a", 0)), Some(("b", 0)), Some(("a", 0)), true, false, "another player while the claimed reader is open"),
            (Some(("a", 0)), Some(("a", 2)), Some(("a", 0)), false, true, "the claim's own player after a navigation"),
            (Some(("b", 0)), Some(("a", 0)), Some(("a", 0)), false, true, "the claiming player after a delayed report took the slot"),
            (Some(("a", 0)), None, Some(("a", 0)), false, true, "a report with no player beside a claim"),
        ];
        for (saved, incoming, interaction, panel, allowed, what) in cases {
            assert_eq!(takeover_allowed(saved, incoming, interaction, panel), allowed, "{what}");
        }
    }

    fn mode(document: u64, seq: u64, panel: bool, pressed: bool, player: Option<(&str, u64)>) -> CompanionMode<'_> {
        CompanionMode { panel, pressed, player, seq, page: "page", document, reading: 0 }
    }

    fn mode_reading(document: u64, seq: u64, panel: bool, pressed: bool, player: Option<(&str, u64)>, reading: u64) -> CompanionMode<'_> {
        CompanionMode { panel, pressed, player, seq, page: "page", document, reading }
    }

    fn mode_on<'a>(document: u64, page: &'a str, seq: u64, panel: bool, pressed: bool, player: Option<(&'a str, u64)>) -> CompanionMode<'a> {
        CompanionMode { panel, pressed, player, seq, page, document, reading: 0 }
    }

    fn accepted(player: &'static str) -> CompanionOwner<'static> {
        CompanionOwner { document: Some(1), account: Some(2), player: Some((player, 0)), video: Some(("video", 0)) }
    }

    /// A claim restores the whole snapshot of the player it names, not only
    /// the token: a delayed report of the replaced player may have taken the
    /// slot's payload, geometry and ownership, and placement and the ready
    /// replay read them. A snapshot that is no longer current restores
    /// nothing.
    #[test]
    fn a_claim_restores_the_snapshot_of_the_player_it_names() {
        let mut slot = CompanionSlot::default();
        slot.accept(accepted("player-b"), serde_json::json!({
            "player": "player-b", "cue_text": "claimed",
            "subtitle_rect": {"left": 40.0, "top": 300.0, "width": 800.0, "height": 64.0},
        }));
        // The delayed report of the replaced player reached the slot first and
        // became its current report; placement would use its geometry.
        slot.accept(accepted("player-a"), serde_json::json!({"player": "player-a", "cue_text": "delayed", "subtitle_rect": null}));
        assert_eq!(slot.last.as_ref().unwrap()["player"], "player-a");
        assert!(reported_rect(slot.last.as_ref().unwrap()).is_none(), "the delayed report would hide the band");
        // The press claim names the player the gesture started on.
        assert_eq!(slot.apply_mode(mode(0, 1, false, true, Some(("player-b", 0))), 1, Some(2)), Some(false));
        let last = slot.last.as_ref().unwrap();
        assert_eq!(last["player"], "player-b", "the claimed payload was not restored");
        assert_eq!(last["cue_text"], "claimed");
        assert_eq!(reported_rect(last).map(|rect| (rect.left, rect.width)), Some((40.0, 800.0)), "placement would not use the claimed band");
        assert_eq!(slot.saved_player(), Some(("player-b", 0)));
        assert_eq!(slot.saved_owner().document, Some(1));
        assert_eq!(slot.saved_owner().account, Some(2));
        assert_eq!(slot.saved_video(), Some(("video", 0)));
        // The same claim against another document restores nothing.
        slot.accept(accepted("player-a"), serde_json::json!({"player": "player-a"}));
        assert_eq!(slot.apply_mode(mode(0, 2, true, false, Some(("player-b", 0))), 2, Some(2)), None);
        assert_eq!(slot.saved_player(), Some(("player-a", 0)), "a stale claim restored its player");
        assert_eq!(slot.last.as_ref().unwrap()["player"], "player-a");
    }

    /// A mode update is applied only when it comes from the current companion
    /// document and page and is newer than the last one applied, and a press or
    /// reader claim must still own its report: a held release cannot clear a
    /// newer press, a held band update cannot shrink the open reader, a claim
    /// cannot resurrect a retired player, and another page's update is ignored.
    /// A reloaded companion page takes over on its own document while the
    /// departed page's delayed updates are stale. A clear leaves nothing a
    /// queued claim could restore.
    #[test]
    fn an_obsolete_or_foreign_mode_update_changes_nothing() {
        let mut slot = CompanionSlot::default();
        for player in ["player-a", "player-b"] {
            slot.accept(accepted(player), serde_json::json!({"player": player}));
        }
        // A missing sequence (0) is never applied.
        assert_eq!(slot.apply_mode(mode(0, 0, false, true, Some(("player-a", 0))), 1, Some(2)), None);
        assert!(slot.interaction.is_none());
        // A press is applied; a duplicate, a held release and an older band
        // update behind it change nothing.
        assert_eq!(slot.apply_mode(mode(0, 2, false, true, Some(("player-a", 0))), 1, Some(2)), Some(false));
        assert_eq!(slot.apply_mode(mode(0, 2, false, false, None), 1, Some(2)), None);
        assert_eq!(slot.apply_mode(mode(0, 1, false, false, None), 1, Some(2)), None);
        assert_eq!(slot.interaction.as_ref().map(|(player, _)| player.as_str()), Some("player-a"));
        // A newer release clears the claim.
        assert_eq!(slot.apply_mode(mode(0, 3, false, false, None), 1, Some(2)), Some(false));
        assert!(slot.interaction.is_none());
        // A claim for a retired player is refused even with a newer sequence.
        slot.take_retirement(Some(("player-a", 0)));
        assert_eq!(slot.apply_mode(mode(0, 4, false, true, Some(("player-a", 0))), 1, Some(2)), None);
        assert!(slot.interaction.is_none());
        // The reader opens; an older band update behind it cannot shrink it.
        assert_eq!(slot.apply_mode(mode(0, 5, true, false, Some(("player-b", 0))), 1, Some(2)), Some(true));
        assert!(slot.panel);
        assert_eq!(slot.apply_mode(mode(0, 4, false, false, None), 1, Some(2)), None);
        assert!(slot.panel, "an obsolete band update shrank the open reader");
        // Another companion page's update in the same document is ignored.
        assert_eq!(slot.apply_mode(mode_on(0, "other", 99, false, false, None), 1, Some(2)), None);
        assert!(slot.interaction.as_ref().is_some_and(|(player, _)| player == "player-b"), "a foreign page released the claim");
        // The companion page reloads: its successor takes over on the next
        // document, and the departed page's claim, panel and delayed updates
        // go with it.
        slot.observe_page(1);
        assert!(!slot.panel && slot.interaction.is_none(), "the departed page kept its claim or panel");
        assert_eq!(slot.apply_mode(mode_on(0, "page", 6, false, false, None), 1, Some(2)), None);
        assert_eq!(slot.apply_mode(mode_on(0, "page", 7, false, true, Some(("player-b", 0))), 1, Some(2)), None);
        assert_eq!(slot.apply_mode(mode_on(1, "next", 1, false, true, Some(("player-b", 0))), 1, Some(2)), Some(false));
        assert_eq!(slot.interaction.as_ref().map(|(player, _)| player.as_str()), Some("player-b"));
        assert_eq!(slot.apply_mode(mode_on(1, "next", 2, false, false, None), 1, Some(2)), Some(false));
        // A clear (account change or navigation) leaves nothing to restore.
        slot.clear();
        assert_eq!(slot.apply_mode(mode_on(1, "next", 3, true, false, Some(("player-b", 0))), 1, Some(2)), None);
        assert!(!slot.panel);
        assert!(slot.interaction.is_none());
    }

    /// A mode update moves focus only when the reader opens or closes; a press
    /// or band update leaves it on the companion, whose window blur would
    /// cancel an active drag.
    #[test]
    fn a_press_or_band_update_does_not_move_focus() {
        let cases = [
            (false, false, ModeFocus::None, "a press or band update"),
            (false, true, ModeFocus::Companion, "the reader opening"),
            (true, true, ModeFocus::None, "a panel update"),
            (true, false, ModeFocus::Page, "the reader closing"),
        ];
        for (was_panel, panel, focus, what) in cases {
            assert_eq!(mode_focus(was_panel, panel), focus, "{what}");
        }
    }

    /// A queued pause/play reaches the page's player only while the reading
    /// session it was captured from is still current: the companion document,
    /// the account, the site document and the library entry match, the session
    /// is on the same navigation, no advertisement is showing, no advertisement
    /// transition happened since capture, the captured entry's deletion
    /// generation is current, the captured reading session is the player's
    /// newest, and the player has not retired. The slot's current reporter is
    /// not part of the rule: another player's delayed report can take the slot
    /// while the press claim is on its way. A Return held behind a sign-out, a
    /// navigation, a reload, an advertisement, a later press on the same player
    /// or a retirement therefore cannot start playback.
    #[test]
    fn a_played_resume_needs_its_reading_session_and_entry() {
        fn play<'a>(player: &'a str, navigation: u64, document: u64, account: Option<u64>, session: u64, reading: u64, video: Option<(&'a str, u64)>) -> CompanionPlayback<'a> {
            CompanionPlayback { action: "play", player, navigation, account, document, session, reading, page: Some("page-a"), video }
        }
        fn session(navigation: u64, ad: bool, document: u64, account: Option<u64>, session: u64, video: Option<(&'static str, u64)>) -> PlaybackSession<'static> {
            PlaybackSession { document: Some(document), account, video, navigation, ad, session }
        }
        fn now<'a>(document: u64, account: Option<u64>, video: Option<(&'a str, u64)>, video_current: bool, closed: bool, reading: bool) -> PlaybackNow<'a> {
            PlaybackNow { document, account, site_document: 4, video, video_current, closed, reading }
        }
        let video = Some(("video", 0));
        let cases = [
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, false, true), true, "the same session"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 3, Some(1), 0, 1, video), now(4, Some(1), video, true, false, true), false, "a command from the previous companion document"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(2), video, true, false, true), false, "a command held through a sign-out"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, None, video, true, false, true), false, "a command held through a sign-out to nobody"),
            (Some(session(0, false, 4, None, 0, video)), play("a", 0, 4, None, 0, 1, video), now(4, Some(1), video, true, false, true), true, "an accountless session"),
            (Some(session(0, false, 3, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, false, true), false, "a session from a replaced site document"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 1, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, false, true), false, "a session the player navigated past"),
            (Some(session(0, true, 4, Some(1), 1, video)), play("a", 0, 4, Some(1), 1, 1, video), now(4, Some(1), video, true, false, true), false, "during an advertisement"),
            (Some(session(0, false, 4, Some(1), 2, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, false, true), false, "an advertisement that started and ended before delivery"),
            (Some(session(0, false, 4, Some(1), 0, Some(("video", 1)))), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, false, true), false, "a re-created entry's fresh report"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, Some(("video", 1))), now(4, Some(1), Some(("video", 1)), true, false, true), false, "a command captured for another library entry"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, false, false, true), false, "a deleted library entry"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, true, true), false, "a retired player"),
            (Some(session(0, false, 4, Some(1), 0, video)), play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, false, false), false, "a later press replaced the reading session"),
            (None, play("a", 0, 4, Some(1), 0, 1, video), now(4, Some(1), video, true, false, true), false, "a cleared slot"),
        ];
        for (session, playback, now, allowed, what) in cases {
            assert_eq!(playback_is_allowed(session, playback, now), allowed, "{what}");
        }
    }

    /// A pause/play belongs to the newest reading session the companion page
    /// has started on its player. The press pause is sent before its claim, so
    /// it may be the first message of its session and starts it; a play only
    /// continues the session the slot holds, and closes it, so a pause held
    /// behind its Return is stale. A later press replaces the session, so an
    /// earlier session's held pause or Return is stale too.
    #[test]
    fn a_playback_belongs_to_the_players_newest_reading_session() {
        let cases = [
            ("pause", 1, 0, 0, true, "a press before the slot saw any session"),
            ("pause", 1, 1, 0, true, "a repeated pause in its own session"),
            ("pause", 2, 1, 0, true, "a press whose claim has not reached the slot"),
            ("pause", 1, 2, 0, false, "a pause held past a later press"),
            ("pause", 1, 1, 1, false, "a pause held past the Return of its own session"),
            ("pause", 2, 1, 1, true, "the next press after a Return"),
            ("play", 1, 1, 0, true, "a Return in the session the slot holds"),
            ("play", 1, 2, 0, false, "a Return held past a later press on the same player"),
            ("play", 2, 1, 0, false, "a Return for a session the slot never saw begin"),
            ("pause", 0, 0, 0, false, "no session"),
            ("play", 0, 0, 0, false, "no session"),
        ];
        for (action, reading, current, returned, allowed, what) in cases {
            assert_eq!(reading_allows(action, reading, current, returned), allowed, "{what}");
        }
    }

    /// The finding's ordering: selection A's Return is held while selection B
    /// starts on the same player, and is released after B's press and pause
    /// reached the slot. A's play names a reading session B replaced, so it is
    /// refused although its player, navigation, account and advertisement
    /// generation still match; B's Return, naming the current session, is
    /// delivered.
    #[test]
    fn a_return_held_across_a_later_selection_on_the_same_player_is_refused() {
        let mut slot = CompanionSlot::default();
        let owner = accepted("player-a");
        slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
        let allows = |slot: &CompanionSlot, action: &str, reading: u64| {
            reading_allows(action, reading, slot.reading_generation("player-a"), slot.returned_generation("player-a"))
        };
        // A presses: the pause starts reading 1; its claim follows.
        assert!(allows(&slot, "pause", 1));
        slot.readings.insert("player-a".into(), 1);
        assert_eq!(slot.apply_mode(mode_reading(0, 1, false, true, Some(("player-a", 0)), 1), 1, Some(2)), Some(false));
        // A's Return is captured now.
        let held = CompanionPlayback {
            action: "play", player: "player-a", navigation: 0, account: Some(2), document: 0,
            session: 0, reading: 1, page: Some("page-a"), video: Some(("video", 0)),
        };
        // B presses on the same player and closes without Return.
        assert!(allows(&slot, "pause", 2));
        slot.readings.insert("player-a".into(), 2);
        assert_eq!(slot.apply_mode(mode_reading(0, 2, false, true, Some(("player-a", 0)), 2), 1, Some(2)), Some(false));
        assert_eq!(slot.apply_mode(mode(0, 3, false, false, None), 1, Some(2)), Some(false));
        let now = PlaybackNow {
            document: 0, account: Some(2), site_document: 1, video: Some(("video", 0)),
            video_current: slot.video_is_current(Some(("video", 0))), closed: false,
            reading: allows(&slot, held.action, held.reading),
        };
        assert!(!playback_is_allowed(slot.playback_session("player-a"), held, now), "A's Return resumed B's paused reading session");
        // B's own Return names the session the slot holds.
        let resume = CompanionPlayback { reading: 2, ..held };
        let now = PlaybackNow {
            document: 0, account: Some(2), site_document: 1, video: Some(("video", 0)),
            video_current: slot.video_is_current(Some(("video", 0))), closed: false,
            reading: allows(&slot, resume.action, resume.reading),
        };
        assert!(playback_is_allowed(slot.playback_session("player-a"), resume, now), "the current session's Return was refused");
    }

    /// The Android reader closes with two messages: the Return, then the
    /// closed-mode update on its own worker. A closed-mode update that reaches
    /// the slot while the Return is held must not discard it: the close gives
    /// the surface back to the page, not the playback authorization. Every
    /// other way a session ends still clears it.
    #[test]
    fn a_reader_close_keeps_the_return_it_precedes() {
        let video = Some(("video", 0));
        let allowed = |slot: &CompanionSlot, account: Option<u64>, site_document: u64| {
            let playback = CompanionPlayback {
                action: "play", player: "player-a", navigation: 0, account: Some(2), document: 0,
                session: 0, reading: 1, page: Some("page-a"), video,
            };
            let now = PlaybackNow {
                document: 0, account, site_document, video,
                video_current: slot.video_is_current(video),
                closed: slot.player_is_closed(Some(("player-a", 0))),
                reading: reading_allows(playback.action, playback.reading, slot.reading_generation("player-a"), slot.returned_generation("player-a")),
            };
            playback_is_allowed(slot.playback_session("player-a"), playback, now)
        };
        let mut slot = CompanionSlot::default();
        slot.accept(accepted("player-a"), serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
        slot.readings.insert("player-a".into(), 1);
        // The closed-mode update runs while the Return worker is held.
        slot.clear_surface();
        assert!(slot.last.is_none() && slot.saved_player().is_none() && slot.interaction.is_none() && slot.saved_video().is_none(), "the closed reader kept its surface");
        assert!(allowed(&slot, Some(2), 1), "the close discarded the Return it preceded");
        // The Return is not a session either after a full clear, a sign-out, a
        // replaced site document, a retirement or a deleted entry.
        let ended = |change: &dyn Fn(&mut CompanionSlot)| {
            let mut slot = CompanionSlot::default();
            slot.accept(accepted("player-a"), serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
            slot.readings.insert("player-a".into(), 1);
            change(&mut slot);
            slot
        };
        let cases = [
            (ended(&|slot| slot.clear()), Some(2), 1, "a full clear"),
            (ended(&|_| {}), Some(3), 1, "a sign-out after the Return was captured"),
            (ended(&|_| {}), Some(2), 2, "a replaced site document"),
            (ended(&|slot| { slot.take_retirement(Some(("player-a", 0))); }), Some(2), 1, "a retired player"),
            (ended(&|slot| { slot.invalidate_video("video"); }), Some(2), 1, "a deleted library entry"),
        ];
        for (slot, account, site_document, what) in cases {
            assert!(!allowed(&slot, account, site_document), "{what} still let the Return play");
        }
    }

    /// The round-18 ordering: selection A's press pause is held while its
    /// Return is captured and delivered. The Return closes reading 1, so the
    /// held pause that names reading 1 is refused and cannot stop the playback
    /// the Return started; the next press numbers reading 2 and is delivered.
    #[test]
    fn a_pause_held_past_its_reading_sessions_return_is_refused() {
        let mut slot = CompanionSlot::default();
        slot.accept(accepted("player-a"), serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
        let allows = |slot: &CompanionSlot, action: &str, reading: u64| {
            reading_allows(action, reading, slot.reading_generation("player-a"), slot.returned_generation("player-a"))
        };
        // The claim establishes reading 1 before the pause worker runs.
        assert_eq!(slot.apply_mode(mode_reading(0, 1, false, true, Some(("player-a", 0)), 1), 1, Some(2)), Some(false));
        assert!(allows(&slot, "pause", 1), "the pause of the reading session just started was refused");
        // The Return for reading 1 is captured and accepted by the gate while
        // the pause is still held; accepting it closes its reading session.
        let resume = CompanionPlayback {
            action: "play", player: "player-a", navigation: 0, account: Some(2), document: 0,
            session: 0, reading: 1, page: Some("page-a"), video: Some(("video", 0)),
        };
        assert!(allows(&slot, resume.action, resume.reading), "the Return of the current reading session was refused");
        slot.returned.insert("player-a".into(), 1);
        assert!(!allows(&slot, "pause", 1), "a pause held past its reading session's Return stopped the resumed player");
        // The next press numbers the next session; its pause is delivered.
        slot.readings.insert("player-a".into(), 2);
        assert!(allows(&slot, "pause", 2), "the pause of the press after a Return was refused");
    }

    /// A pause accepted before its Return cannot reach the site player after
    /// the Return's play: the gate, record and dispatch of one playback
    /// command are one turn. The pause's worker is held inside its dispatch;
    /// the Return's worker may not gate or dispatch until the pause is out, so
    /// the page receives the pause first and the play last, and the player
    /// ends playing. Without the turn the Return records `returned` and
    /// dispatches while the pause is held, and the pause stops the player
    /// after Return closed the reader.
    #[cfg(windows)]
    #[test]
    fn a_pause_accepted_before_its_return_cannot_be_delivered_after_it() {
        use std::sync::atomic::AtomicBool;
        use std::sync::mpsc::channel;
        use std::time::Duration;
        let browser = Arc::new(TauriBrowser(Arc::new(OnceLock::new()), Mutex::default(), Mutex::default(), AtomicU64::default(), Mutex::default(), Mutex::default(), AtomicU64::default()));
        browser.2.lock().unwrap().document = 1;
        {
            let mut slot = browser.1.lock().unwrap();
            let owner = CompanionOwner { document: Some(1), account: None, player: Some(("player-a", 0)), video: Some(("video", 0)) };
            slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
        }
        let playback = |action: &'static str| CompanionPlayback {
            action, player: "player-a", navigation: 0, account: None, document: 0,
            session: 0, reading: 1, page: Some("page-a"), video: Some(("video", 0)),
        };
        let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));
        let playing = Arc::new(AtomicBool::new(true));
        let (held, hold) = channel();
        let (release, released) = channel();
        let pause = std::thread::spawn({
            let browser = browser.clone();
            let order = order.clone();
            let playing = playing.clone();
            move || browser.deliver_playback(playback("pause"), |script| {
                assert!(script.contains("\"page\":\"page-a\""), "{script}");
                // The pause's script applies only when its turn is done; the
                // worker is held here before the page would see it.
                held.send(()).unwrap();
                released.recv().unwrap();
                order.lock().unwrap().push("pause");
                playing.store(false, Ordering::SeqCst);
                Ok::<(), String>(())
            })
        });
        hold.recv_timeout(Duration::from_secs(2)).expect("the pause reached its dispatch");
        let (started, start) = channel();
        let (dispatched, dispatch) = channel();
        let resume = std::thread::spawn({
            let browser = browser.clone();
            let order = order.clone();
            let playing = playing.clone();
            move || {
                started.send(()).unwrap();
                browser.deliver_playback(playback("play"), |_script| {
                    order.lock().unwrap().push("play");
                    playing.store(true, Ordering::SeqCst);
                    dispatched.send(()).unwrap();
                    Ok::<(), String>(())
                })
            }
        });
        assert!(start.recv_timeout(Duration::from_secs(2)).is_ok(), "the Return never started");
        // The held pause owns the turn: the Return's play may not be submitted.
        assert!(dispatch.recv_timeout(Duration::from_millis(200)).is_err(), "the Return's play was submitted before the held pause");
        assert_eq!(browser.1.lock().unwrap().returned_generation("player-a"), 0, "the Return recorded while the accepted pause was undelivered");
        release.send(()).unwrap();
        assert!(pause.join().unwrap());
        assert!(resume.join().unwrap());
        dispatch.recv_timeout(Duration::from_secs(2)).expect("the Return's play was submitted after the pause");
        assert_eq!(*order.lock().unwrap(), ["pause", "play"]);
        assert!(playing.load(Ordering::SeqCst), "the player was stopped after Return");
        assert_eq!(browser.1.lock().unwrap().returned_generation("player-a"), 1);
    }

    /// The companion page-load callback runs on the UI thread while a reporting
    /// worker may hold the slot and wait for a window query on that same thread.
    /// It must advance the document generation without waiting for the slot;
    /// the next slot entry drops the departed page's identity.
    #[cfg(windows)]
    #[test]
    fn a_companion_page_start_never_waits_for_the_slot() {
        let browser = Arc::new(TauriBrowser(Arc::new(OnceLock::new()), Mutex::default(), Mutex::default(), AtomicU64::default(), Mutex::default(), Mutex::default(), AtomicU64::default()));
        let mut guard = browser.1.lock().unwrap();
        guard.mode_document = 0;
        guard.mode_page = Some("page-a".into());
        guard.mode_seq = 4;
        guard.panel = true;
        guard.interaction = Some(("player-a".into(), 0));
        let (done, finished) = std::sync::mpsc::channel();
        let thread = std::thread::spawn({
            let browser = browser.clone();
            move || {
                browser.companion_page_started();
                let _ = done.send(());
            }
        });
        let returned = finished.recv_timeout(std::time::Duration::from_secs(2)).is_ok();
        drop(guard);
        thread.join().unwrap();
        assert!(returned, "the page-start callback waited for the slot a reporting worker may hold across a window query");
        assert_eq!(browser.companion_document(), 1, "the callback did not advance the companion document");
        // The next locked entry drops the departed page's identity once.
        let slot = browser.slot();
        assert_eq!(slot.mode_document, 1);
        assert!(slot.mode_page.is_none() && slot.mode_seq == 0 && !slot.panel && slot.interaction.is_none(), "the departed page kept its identity");
    }

    /// A companion command's binding is read when its message arrives, on the
    /// UI thread, where the slot may be held by a reporting worker waiting for
    /// that same thread. The mirror must answer without the slot and must hold
    /// the binding the player's report was accepted with, so a command that
    /// arrived before an advertisement transition keeps the old session after
    /// the slot has moved on and is refused rather than adopting the
    /// replacement.
    #[cfg(windows)]
    #[test]
    fn a_companion_binding_is_read_without_the_slot_and_stays_at_the_arrival_session() {
        let browser = Arc::new(TauriBrowser(Arc::new(OnceLock::new()), Mutex::default(), Mutex::default(), AtomicU64::default(), Mutex::default(), Mutex::default(), AtomicU64::default()));
        let owner = accepted("player-a");
        {
            let mut slot = browser.slot();
            slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
            browser.remember_binding(&slot, "player-a");
        }
        let arrived = browser.companion_binding("player-a");
        assert_eq!(arrived, CompanionBinding { session: 0, video: Some(("video".to_string(), 0)) });
        {
            let mut slot = browser.slot();
            slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": true}));
            browser.remember_binding(&slot, "player-a");
        }
        assert_eq!(browser.companion_binding("player-a").session, 1, "the mirror did not follow the accepted advertisement transition");
        assert_eq!(arrived.session, 0, "the command's stored binding adopted the replacement session");
        // The ingress thread reads the mirror while a reporting worker holds
        // the slot across its window query; it must not wait for the slot.
        let (done, finished) = std::sync::mpsc::channel();
        let held = browser.1.lock().unwrap();
        let thread = std::thread::spawn({
            let browser = browser.clone();
            move || {
                let _ = done.send(browser.companion_binding("player-a"));
            }
        });
        let read = finished.recv_timeout(std::time::Duration::from_secs(2));
        drop(held);
        thread.join().unwrap();
        assert!(read.is_ok(), "the binding capture waited for a slot a reporting worker may hold across a window query");
    }

    /// An advertisement transition is a reading-session boundary: the
    /// generation advances when it starts and again when it ends, so a pause or
    /// Return captured before it is stale even after the advertisement has
    /// ended. Another reporter taking the slot does not remove the selected
    /// player's session — the press claim's pause must still be delivered.
    #[test]
    fn an_advertisement_transition_advances_the_players_session() {
        let mut slot = CompanionSlot::default();
        let owner = accepted("player-a");
        slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
        assert_eq!(slot.playback_session("player-a").map(|s| (s.navigation, s.ad, s.session)), Some((0, false, 0)));
        // Starting and ending the advertisement each advance the session.
        slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": true}));
        assert_eq!(slot.session_generation("player-a"), 1);
        assert!(slot.playback_session("player-a").is_some_and(|s| s.ad));
        slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
        assert_eq!(slot.session_generation("player-a"), 2);
        assert!(slot.playback_session("player-a").is_some_and(|s| !s.ad && s.session == 2));
        // A report that does not change the advertisement state does not move it.
        slot.accept(owner, serde_json::json!({"player": "player-a", "navigation": 0, "ad": false}));
        assert_eq!(slot.session_generation("player-a"), 2);
        // Another reporter takes the slot; the selected player's session stays.
        slot.accept(accepted("player-b"), serde_json::json!({"player": "player-b", "navigation": 0, "ad": false}));
        assert_eq!(slot.saved_player().map(|(player, _)| player), Some("player-b"));
        assert!(slot.playback_session("player-a").is_some(), "another reporter removed the selected player's session");
    }

    /// A retirement is recorded even when it arrives after another reporter
    /// owns the slot: it may not clear that reader, but the player is gone, so
    /// its held report or opener cannot return once the reader closes. Only
    /// the slot's own player may clear it.
    #[test]
    fn a_retirement_is_recorded_even_when_it_cannot_clear_the_slot() {
        let mut slot = CompanionSlot::default();
        slot.set_player(Some(("player-b".into(), 0)));
        assert!(!slot.take_retirement(Some(("player-a", 0))), "another player's retirement cleared the slot");
        assert!(slot.player_is_closed(Some(("player-a", 0))), "the retirement was forgotten");
        assert_eq!(slot.saved_player(), Some(("player-b", 0)), "the saved owner changed");
        assert!(!slot.player_is_closed(Some(("player-b", 0))));
        assert!(slot.take_retirement(Some(("player-b", 0))), "the slot's own retirement was refused");
        assert!(slot.player_is_closed(Some(("player-b", 0))));
        // The app's own navigation retires with no player and always clears.
        assert!(slot.take_retirement(None));
    }

    /// A deletion advances the entry's generation and drops the saved report
    /// only when it was that entry's: a ready replay then finds nothing to
    /// restore, and a pending report from the old generation is discarded.
    #[test]
    fn a_deleted_video_forgets_its_saved_report_and_nothing_else() {
        let mut slot = CompanionSlot::default();
        slot.last = Some(serde_json::json!({"video_key": "a"}));
        slot.owner = Some(4);
        slot.account = Some(2);
        slot.player = Some(("player-a".into(), 0));
        slot.video = Some(("a".into(), 0));
        // Another entry's deletion leaves this saved report and its owner.
        assert!(!slot.invalidate_video("b"));
        assert!(slot.last.is_some() && slot.saved_owner().document == Some(4));
        assert_eq!(slot.video_generation("b"), 1);
        // This entry's deletion advances its generation and drops the report.
        assert!(slot.invalidate_video("a"));
        assert!(slot.last.is_none(), "the deleted entry's report was kept for the ready replay");
        assert!(slot.saved_owner().document.is_none() && slot.saved_video().is_none());
        assert!(slot.saved_player().is_none());
        assert!(!slot.video_is_current(Some(("a", 0))), "the old generation is still current");
        assert!(slot.video_is_current(Some(("a", 1))), "a report read after the deletion is not current");
    }

    /// The slot records the player an accepted report belongs to. Another
    /// reporter taking the slot does not close the previous one: a lecture
    /// page's own overlay and an embedded player alternate reports under the
    /// same document and both stay live. Only an explicit retirement closes a
    /// session, so its in-flight reports cannot act.
    #[test]
    fn a_player_session_is_closed_only_when_it_retires() {
        let mut slot = CompanionSlot::default();
        slot.set_player(Some(("player-a".into(), 0)));
        assert!(!slot.player_is_closed(Some(("player-a", 0))), "a live player was closed");
        assert_eq!(slot.saved_player(), Some(("player-a", 0)));
        // Another reporter takes the slot; the previous one is still live.
        slot.set_player(Some(("player-b".into(), 0)));
        assert!(!slot.player_is_closed(Some(("player-a", 0))), "a displaced reporter was closed");
        assert_eq!(slot.saved_player(), Some(("player-b", 0)));
        // The same player keeps its session across a navigation.
        slot.set_player(Some(("player-b".into(), 2)));
        assert!(!slot.player_is_closed(Some(("player-b", 2))));
        // A retired player is closed; an absent player is not.
        slot.close_player(Some(("player-b", 0)));
        slot.close_player(None);
        assert!(slot.player_is_closed(Some(("player-b", 0))), "a retired player could act again");
        assert!(!slot.player_is_closed(None));
    }

}
