# Review research — F1, cycle 2

Draft research before the fix of review round 5 of PR #28, written 2026-12-04. It is not a verified fact or a shared rule: the review reads it with the fix.

## Problem

F1: the companion must show only the stored video the site webview's current document is playing, and only a document the person confirmed may report or retire for the cross-page YouTube pair. Round 4's person-confirmation issuer is sound, but the grant it records has no document-scoped lifetime: it is cleared only by TauriBrowser::navigate. A reload or page-driven navigation replaces the document without calling navigate, so the new document at the same URL matches the stored (caller URL, video key) pair and can report or retire the previously confirmed video without a fresh answer. This breaks the documented per-navigation lifetime: docs/design/subtitle-reader.md:185 says 'The grant is cleared on navigation, so a reloaded or reopened page asks again.'

Trigger: recurrence, rounds 1, 2, 3, 4, 5.

- [P1] [P1] src-tauri/src/app.rs:596 — Site-document reloads retain the previous document’s confirmation grant

## Failed fixes

- Round 1 (c67fbb9): checked the invoking webview URL against the page-supplied page_url and added an account ticket before mutating. It did not hold: the cross-key YouTube exception accepted any YouTube page_url from a non-YouTube caller, the account ticket is account-wide rather than page- or video-scoped, and the test only exercised a foreign non-YouTube page.
- Round 2 (24ddf31): required the current account ticket and the generation-bound library check before retire, closing the ticketless-retire case. It did not hold for the invariant: any page holding the account ticket could still use the cross-key exception to report or retire, because the ticket says nothing about which page or video is playing.
- Round 3 (8669817): minted a (caller, video key) grant in create_job and made the cross-key exception require it, clearing it in navigate. It did not hold: create_job's page_url is page-supplied and the stored-ready reuse path returns any video's key without probing a player, so the grant proved only that the top webview asked. The test called grant_video manually and never exercised the issuer.
- Round 4 (31bde79/2a570af): replaced the page-request issuer with an app-owned person confirmation and tested decline, accept, another caller and another video. It fixed the issuer but left round 3's clearing in navigate, so page-driven document replacement kept the grant. The production test builds a mock site webview and never navigates it; the native receipt claims the navigation lifetime while the run only reopened a direct page after restart.
- Round 5 (ffea3e8): no fix; the reviewer named the page-load handler (app.rs:596) that retires the companion but does not clear the grant, and asked for confirmation followed by reload.

## Sources

### S1 — Navigation events for WebView2 apps - Microsoft Edge Developer documentation

- URL: https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/navigation-events
- Retrieved: 2026-12-04
- Locator: Navigation IDs; Standard sequence of events
- Fragment: The NavigationId value changes every time a successful navigation to a new document is completed. ... Same-document navigation events, such as navigating to a fragment in the same document, don't cause a NavigationStarting event to be fired, and don't cause the Navigation ID to change. ... In error cases, there may or may not be a ContentLoading event, depending on whether the navigation is continued to an error page. ... Navigation events that have different Navigation IDs may overlap.
- Applicability: WebView2 has a document-instance identity distinct from the URL string; the app's grant is keyed to the URL, so it cannot tell the confirmed document from a replacement at the same URL. The overlap and error notes constrain any event-based reset.
- Counterevidence: NavigationId is not exposed to Tauri commands, and overlapping navigations mean an event can belong to a superseded navigation.
- Validation: The reload in collect.mjs must drop the grant; a same-document hash change must not.

### S2 — CoreWebView2.Reload Method - Microsoft Learn

- URL: https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.reload
- Retrieved: 2026-12-04
- Locator: Remarks
- Fragment: This is similar to navigating to the URI of current top level document including all navigation events firing and respecting any entries in the HTTP cache. But, the back or forward history will not be modified.
- Applicability: Reload() - and, by NavigationKind, location.reload() and F5 - goes through the same page-load event path, including ContentLoading/Started, which the app already handles.
- Counterevidence: Stated for the .NET Reload() method; the collector's reload is a CDP Page.reload, and 'similar to navigating' is a comparison, not a per-event guarantee.
- Validation: The native receipt shows the dialog again after site.reload().

### S3 — CoreWebView2.ContentLoading Event - Microsoft Learn

- URL: https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2.contentloading
- Retrieved: 2026-12-04
- Locator: Definition and Remarks
- Fragment: ContentLoading is raised before any content is loaded, including scripts added with AddScriptToExecuteOnDocumentCreatedAsync(String). ContentLoading is not raised if a same page navigation occurs (such as through fragment navigations or history.pushState navigations). ... This operation follows the NavigationStarting and SourceChanged events and precedes the HistoryChanged and NavigationCompleted events.
- Applicability: Tauri's PageLoadEvent::Started maps to ContentLoading (S5). Clearing the grant on Started happens before the new document's overlay or injected initialization script can call create_job or player_report, and is skipped for same-document navigations that keep the confirmed document.
- Counterevidence: The exclusion list names same-page navigation but not reload; that link comes from S2 and S4. A failed navigation may not raise ContentLoading.
- Validation: After the reload the first cross-key report is 403, before any dialog.

### S4 — CoreWebView2NavigationKind Enum - Microsoft Learn

- URL: https://learn.microsoft.com/en-us/dotnet/api/microsoft.web.webview2.core.corewebview2navigationkind
- Retrieved: 2026-12-04
- Locator: Reload field
- Fragment: A navigation caused by Reload(), location.reload(), the end user using F5 or other UX, or other reload mechanisms to reload the current document without modifying the navigation history.
- Applicability: The platform classifies the user or page reload as a navigation, not a same-page event, so the page-load event path is the right lifetime boundary.
- Counterevidence: NavigationKind is read at NavigationStarting, not at ContentLoading; it establishes that reload is a navigation, not by itself that Started fires.
- Validation: Same as S2 and S3.

### S5 — wry 0.55.1 src/webview2/mod.rs (pinned by the repository's Cargo.lock)

- URL: https://raw.githubusercontent.com/tauri-apps/wry/wry-v0.55.1/src/webview2/mod.rs
- Retrieved: 2026-12-04
- Locator: page load handler block: 'if let Some(on_page_load_handler) = attributes.on_page_load_handler.take()'
- Fragment: webview.add_ContentLoading( ... on_page_load_handler_(PageLoadEvent::Started, Self::url_from_webview(&webview)?); ... webview.add_NavigationCompleted( ... on_page_load_handler(PageLoadEvent::Finished, Self::url_from_webview(&webview)?);
- Applicability: In the exact pinned version, Tauri's PageLoadEvent::Started is WebView2 ContentLoading and Finished is NavigationCompleted, so the app's on_page_load handler is the engine's document-load seam.
- Counterevidence: This is dependency implementation read from source, not a documented Tauri contract; a different future version could map differently, but the repository pins 0.55.1.
- Validation: The app's handler receives Started on the native reload, recorded in the receipt or log.

### S6 — OWASP Session Management Cheat Sheet - Renew the Session ID After Any Privilege Level Change

- URL: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- Retrieved: 2026-12-04
- Locator: Renew the Session ID After Any Privilege Level Change; session fixation
- Fragment: The session ID must be renewed or regenerated by the web application after any privilege level change within the associated user session. ... The most common scenario where the session ID regeneration is mandatory is during the authentication process ... though in some cases still not yet the authorized state. ... This is mandatory to prevent session fixation attacks ... attacker sets the session ID on the victim user's web browser. ... any previous session IDs must be ignored ... old or previous session ID must be destroyed.
- Applicability: Analogy: the confirmation is a bearer permission; carrying it into a replacement document is the same shape as a token that survives into a new session context. It motivates tying the grant's life to the document, not to a code path.
- Counterevidence: The rule is about authentication and privilege changes in a user session, not about a new document at the same URL; it is an analogy, not a specification for this app.
- Validation: After the fix a new document requires a new answer, the analogue of regeneration.

### S7 — src-tauri/src/app.rs - grant storage, navigate, and the page-load handler

- URL: src-tauri/src/app.rs
- Retrieved: 2026-12-04
- Locator: lines 176-181, 203-206, 590-601
- Fragment: fn grant_video(&self, caller: &str, video_key: &str) { *self.2.lock()... = Some((caller.to_string(), video_key.to_string())); } ... fn video_granted(...) -> bool { ... is_some_and(|(page, key)| page == caller && key == video_key) } ... fn navigate(...) { self.companion_retire(); // A grant belongs to the page that made it; a new page must earn its own. *self.2.lock()... = None; ... } ... .on_page_load(|webview, payload| { if webview.label() != SITE || payload.event() != tauri::webview::PageLoadEvent::Finished { return; } ... crate::companion::retire(&core); ... })
- Applicability: The grant is a pair of strings; only navigate clears it; the page-load handler ignores Started and does not clear it. A same-URL reload therefore matches video_granted.
- Counterevidence: The handler does run on reload (it retires the companion), so the omission is the grant clear, not a missing hook.
- Validation: Move or add the clear to Started; the native reload then 403s until a new confirmation.

### S8 — docs/design/subtitle-reader.md - P27 and the grant lifetime

- URL: docs/design/subtitle-reader.md
- Retrieved: 2026-12-04
- Locator: lines 180-186
- Fragment: Yes records the pair (webview address, video key); No records nothing and leaves the page's own overlay subtitles in place. ... The grant is cleared on navigation, so a reloaded or reopened page asks again (direct YouTube pages need none).
- Applicability: The documented contract already demands the behavior the reviewer cites; reload is named explicitly.
- Counterevidence: 'Navigation' is not defined as the engine event in the document, but the reload example removes that ambiguity.
- Validation: The collector's reload step demonstrates the sentence is now true.

### S9 — docs/evidence/subtitle-explainer-reader/README.md - companion evidence

- URL: docs/evidence/subtitle-explainer-reader/README.md
- Retrieved: 2026-12-04
- Locator: lines 100-112 and 150-153
- Fragment: The embedded YouTube form is covered without a window by the Rust tests: a lecture page's frame report is accepted only for the video the person confirmed in the app's own dialog ... A confirmation does not survive an app restart or a navigation: an embedded player in a page reopened afterwards shows the app's ordinary subtitles until the person answers the dialog again (a direct YouTube page needs none). The native run's restart step reopened the direct page.
- Applicability: The evidence claims the navigation lifetime but the run only covers restart on a direct page; the reload-after-confirmation case was never executed. This is why the review could refuse the claim.
- Counterevidence: The Rust tests do cover decline, accept and other pairs; they are not wrong, only silent on lifetime.
- Validation: Add the reload step to the run and re-record the receipt.

### S10 — src-tauri/src/commands.rs - create_job issuer and its production test

- URL: src-tauri/src/commands.rs
- Retrieved: 2026-12-04
- Locator: lines 183-200 and 507-595
- Fragment: if crate::companion::embedded_pair(&caller, &page_url) && !core.svc.browser.video_granted(&caller, key) { ... if core.svc.browser.confirm_embedded(&caller, &page_url, &video_title) { core.svc.browser.grant_video(&caller, key); } } ... the test builds WebviewWindowBuilder::new(&app, "site", WebviewUrl::External(LECTURE.parse().unwrap())).build() and calls create_job and report without navigating or reloading.
- Applicability: After a reload the grant makes the !video_granted guard false, so the replacement document's create_job skips the dialog. The production test proves the issuer but not the document lifetime.
- Counterevidence: The test is a genuine production-issuer test and was the right fix for round 4's finding.
- Validation: Extend the collector with reload; the dialog must reappear.

### S11 — src-tauri/src/companion.rs - may_report, report, retire, and the embedded test

- URL: src-tauri/src/companion.rs
- Retrieved: 2026-12-04
- Locator: lines 175-208 and 580-619
- Fragment: embedded_pair(caller, page) && browser.video_granted(caller, &api::video_key(&page_url)) ... api::require_ticket(core, generation)?; let _ = core.library(generation)?; ... if report.action.as_deref() == Some("retire") { retire(core); ... } ... the test calls core.svc.browser.grant_video(lecture, KEY);
- Applicability: The cross-key report and retire are accepted solely on the stored pair; the module cannot distinguish two documents at the same URL. The unit test supplies the grant directly.
- Counterevidence: The ticket and caller checks are correct and necessary; the pair check is correct for its purpose.
- Validation: With the grant cleared on Started, the same report is 403 wrong_page and retire cannot run until a new confirmation.

### S12 — Cargo.lock - pinned Tauri and wry versions

- URL: Cargo.lock
- Retrieved: 2026-12-04
- Locator: entries for tauri, tauri-runtime-wry, wry
- Fragment: name = "tauri" version = "2.11.6" ... name = "tauri-runtime-wry" version = "2.11.4" ... name = "wry" version = "0.55.1"
- Applicability: Fixes the version whose source S5 maps Started/Finished to ContentLoading/NavigationCompleted.
- Counterevidence: None for this finding.
- Validation: The built app's receipt names the head; the mapping is read from that tree.

### S13 — docs/evidence/subtitle-explainer-reader/scripts/collect.mjs - acceptance steps

- URL: docs/evidence/subtitle-explainer-reader/scripts/collect.mjs
- Retrieved: 2026-12-04
- Locator: lines 496-545
- Fragment: const askEmbed = () => site.evaluate(... window.__TAURI_INTERNALS__.invoke('create_job', ...)) ... const embedReport = () => site.evaluate(... invoke('player_report', ...)) ... await askEmbed(); const declined = await answerPrompt(7, ...); ... await askEmbed(); ... const followed = await embedReport(); if (followed?.reply?.active !== true) throw ...
- Applicability: The collector already drives the production create_job, the real app-owned dialog and player_report from the site page; it has no site.reload() after the confirmation. The reload step fits here.
- Counterevidence: The site is a loopback fixture, not a live YouTube iframe; the reload of the site document is still the exact path in the finding.
- Validation: Add site.reload() and the post-reload assertions; rerun the Windows acceptance.

## Claims

- C1 (source; S1): WebView2 assigns a new NavigationId for every successful navigation to a new document, and same-document navigations (fragment, pushState) do not change it.
- C2 (source; S2, S4): Reload (Reload(), location.reload(), F5) is a full navigation that fires all navigation events; the platform classifies it as NavigationKind.Reload.
- C3 (source; S3, S5, S12): Tauri's PageLoadEvent::Started maps to WebView2 ContentLoading, which is raised before any content or initialization script loads in the new document and is not raised for same-document navigation.
- C4 (source; S6): Security practice renews authorization tokens after the context they authorize changes; a token that survives into a new context is the session-fixation failure shape.
- C5 (source; S7, S8): The app stores the grant as one (caller URL, video key) pair, clears it only inside TauriBrowser::navigate, and the page-load handler retires the companion without clearing the grant, while the design promises a reloaded page asks again.
- C6 (source; S9, S10, S11, S13): The production issuer test and the native acceptance run never reload or page-drive the confirmed site document; the unit tests grant manually or build a mock webview without navigating it, so the documented lifetime was claimed but untested.
- C7 (interpretation; S1, S3, S7): A URL string is not a document identity: a reload at the same URL is a new document that matches the stored pair, so the grant transfers to a document the person never answered for.
- C8 (interpretation; S2, S3, S5): The earliest app-visible point at which the replacement document exists and its scripts have not run is page-load Started (ContentLoading); clearing there ties the grant to the document rather than to the app's navigate call.
- C9 (interpretation; S7, S8): Round 4 changed the grant's meaning but not its lifetime; the round-3 clear-on-navigate no longer matches what the grant represents, which is why the finding recurs at the lifetime link.
- C10 (interpretation; S9, S10, S13): The recurrence is sustained by tests that reproduce each finding's exact transition; the invariant needs a transition test: confirm, replace the document, then refuse until a new answer.

## Core theory

WebView2 gives every new document a new NavigationId and does not change it for same-document navigations (fragment, pushState), so document identity is an engine fact distinct from the URL. Reload is a full navigation: 'This is similar to navigating to the URI of current top level document including all navigation events firing.' ContentLoading is raised before any content, including initialization scripts, and is skipped only for same-page navigation. Security tokens must be renewed when the context they authorize changes; a token that survives into a new context is the session-fixation failure shape (OWASP: 'The session ID must be renewed or regenerated ... after any privilege level change'). Applied here: the confirmation is a bearer permission for one document; a replacement document must not carry it.

## Applicability

app.rs:176-181 stores one (caller URL, video key) pair and video_granted compares only those strings. app.rs:203-206 clears the pair inside navigate. app.rs:590-601, the on_page_load handler, returns unless PageLoadEvent::Finished, then retires the companion but leaves the pair. commands.rs:190 skips confirm_embedded when video_granted is already true, so a reloaded document's create_job never asks. companion.rs:182 accepts the cross-key report, and companion.rs:205 lets the same pair retire. So after confirm -> reload, the replacement document at the same URL reports and retires without a fresh answer. The clear belongs in the Started arm of the existing handler, before the replacement document's overlay or injected script can send anything; the Finished arm keeps youtube_page_loaded. The evidence README's untested navigation claim must be replaced by the reload step in collect.mjs.

## Hypothesis

The grant's lifetime is derived from the app's own navigation call, not from the webview's document lifecycle. Round 4 changed what the grant means (a person's answer about a document) without re-deriving when it ends; the round-3 clear-on-navigate stayed. A document is replaced by paths the app does not drive (Reload(), location.reload(), F5, links, redirects, history), and WebView2 reports every such new document through ContentLoading before any of its content or initialization scripts load. Tauri maps ContentLoading to PageLoadEvent::Started, and the app's existing page-load handler ignores Started and handles only Finished. Clearing the grant in that Started arm binds it to the document the person actually answered for; a same-URL reload then no longer matches, and create_job shows the app-owned dialog again. The navigate clear can stay for navigations that never commit a document.

## Counterevidence

- The ContentLoading reference excludes only same-page navigation (fragment/pushState) and does not say 'reload' by name; the reload conclusion relies on CoreWebView2.Reload's 'all navigation events firing' and NavigationKind.Reload. If the pinned WebView2/wry drops ContentLoading on a CDP Page.reload, Started will not fire and the reloaded page still inherits the grant.
- A failed reload may commit an error page without ContentLoading (Microsoft: 'In error cases, there may or may not be a ContentLoading event'); the grant then survives, but the error page is browser content that cannot invoke Tauri, and the next committed document clears it.
- The OWASP rule is about authentication and privilege changes in a user session, not document replacement; it supports the lifetime principle, not a literal requirement.
- Same-document history (pushState) does not fire Started, so a page that changes its URL without a document load keeps the grant; that is consistent with document-scoped consent, but a reviewer who treats a path change as a new page would want origin-level consent made explicit.
- Tauri exposes no NavigationId to commands, so the app infers 'same document' from the absence of a page-load event; this is a proxy for the engine's identity, not the identity itself.
- The Windows acceptance fixture is loopback, not a live youtube.com iframe; it exercises the site webview's reload and the production issuer, not the real frame forwarding.

## Alternatives

- Recommended: clear the grant in the Started arm of the existing on_page_load handler (via a Browser::forget_video_grant default method or a companion helper), keep the navigate clear, and prove it with a reload in collect.mjs. Smallest change at the engine chokepoint.
- Store a document generation with the grant: increment a counter on every page-load Started, have grant_video record it and video_granted compare it. This makes the lifetime explicit and also voids a grant answered after the document changed, but adds state and a new trait signature; only needed if the reviewer wants the dialog race closed too.
- Clear on Tauri on_navigation (NavigationStarting): fires on redirects and cancellable requests and can drop the grant for a navigation that never commits; over-clears compared with ContentLoading, which marks the committed document.
- Clear inside companion::retire: wrong, because retire is also the page's ad/player-replacement action and would force a new confirmation after every ad.
- Remove the cross-key exception: closes F1 by construction but regresses the embedded flow the round-3 reviewer asked to preserve; cycle 1 already rejected it.
- Engine-attested iframe Source: addresses who forwarded the report, not how long a person's answer lasts; not the fix for this finding.

## Experiment

On Windows, extend docs/evidence/subtitle-explainer-reader/scripts/collect.mjs after the confirmed embedded report (around lines 529-545): confirm the pair, call site.reload() (or site.evaluate(() => location.reload())) and wait for the reloaded page, then call the same embedReport() with no dialog. Before the fix it returns active (the finding); after the fix it must return 403 wrong_page. Then call askEmbed(): the app-owned dialog titled '자막 표시 확인' must appear again; answer Yes and embedReport() must be accepted. Record the receipt. In Rust, test the reset path the handler calls (grant -> reset -> video_granted false -> report 403), and, if the handler body is factored out, unit-test that a Started event calls the reset and a Finished event does not. The Tauri mock runtime's navigate only rewrites the URL and emits no page-load event, so the reload wiring itself can only be proven in the native run. Run the full repository gate; the native receipt is the evidence.

## Result

Observed 2026-12-04 on Windows, branch `desktop-subtitle-explainer-reader`.

Reproduction on the pre-fix binary (built from `2a570af`; the focused probe
`artifacts/build-env/embed-probe.mjs 8213 9363 artifacts/embed-probe4` against
the seeded loopback profile) drove the production `create_job` from the site
page: decline → `403 wrong_page`, confirm → report `{"active":true,...}`,
then `site.reload()` and the same bare report returned
`{"active":true,"companion":true,"overlay_subtitles":false}`. The replacement
document at the same URL inherited the previous document's confirmation — the
finding through the production command and a real WebView2 reload. The probe's
first attempts hung because `display.ps1` clicked the dialog with a
synchronous `SendMessage(BM_CLICK)` that deadlocked against the app's modal
loop; the helper now posts BM_CLICK and polls (`clicked: true`, both answers
logged by the app).

Fix, this page's first recommendation: `Browser::forget_video_grant` (default
no-op; the app clears its pair), called from the `Started` arm of the site
webview's page-load handler in `app.rs` — WebView2 ContentLoading, before the
new document's scripts — while the `Finished` arm keeps the companion retire
and `youtube_page_loaded`. `TauriBrowser::navigate` also calls it, for a
navigation whose document never starts. Tests:
`app::window_tests::the_site_page_load_forgets_the_confirmation_and_keeps_the_companion_lifecycle`
asserts the event table — Started clears the pair and touches no companion,
Finished retires the companion and keeps the pair
(`cargo test --locked -p video-translate-overlay --features app --lib
window_tests --jobs 2` → 3 passed) — and the embedded companion test now
confirms, calls `forget_video_grant`, and gets `403 wrong_page` with nothing
reaching the companion (`… --lib companion --jobs 2` → 14 passed).

The same permission check fixes round 5's second finding (F18): an
`open_select`/`open_history` report from an unconfirmed embedded pair asks the
person's confirmation for a stored (ready or failed) video, naming the
library's title, and on Yes records the grant and opens the reader; No, an
absent video or a non-embedded pair is refused without a question, and
lifecycle reports and `retire` never ask. Test:
`companion::tests::a_reader_action_reopens_a_stored_embedded_video_without_retranslating`
(declined opener → one prompt, 403, no companion; Yes → the stored cue and
`open_history` reach the companion; the next opener asks nothing;
`explanation_cost` stays `(0.0, 0, 0)`).

Round 6 carried the lifetime one step further: a dialog left open across a
reload. On the round-5 binary (`303e0f3`) the focused probe
(`artifacts/build-env/embed-late-probe.mjs 8215 9365 artifacts/embed-late1`)
found the dialog, reloaded the site document with no error, answered Yes, and
the replacement document's report returned `{"active":true,...}` — the late
answer re-granted a document the person never answered for. The fix reads the
document generation before the dialog and records the pair only while it is
still current (`Browser::grant_video_if_current`, used by both issuers);
`report` also carries the generation it started under and refuses (`403
wrong_page`) once the document has been replaced, so a stale opener and its
cue never reach the new companion. Tests:
`companion::tests::a_confirmation_answered_after_its_document_was_replaced_grants_nothing`
(late Yes: the person is asked, no pair recorded, no companion report, 403;
the next current answer reopens) and the extended
`commands::tests::create_job_asks_the_person_before_granting_a_foreign_youtube_video`
(the same late answer at the create_job issuer: no pair, report 403);
`… --lib companion --jobs 2` → 15 passed, `… --features app --lib
commands::tests --jobs 2` → 5 passed, `… --features app --lib window_tests
--jobs 2` → 3 passed (Started advances the generation, Finished does not).

The Windows acceptance carries the experiment (head `303e0f3`, built from a
clean tree; `collect.mjs 8214 9364 artifacts/reader-native-final14` → PASS):
`collect.mjs` reloads the confirmed site document, requires the post-reload
bare report to be `403 wrong_page` with no dialog, reopens the reader through
the same `open_history` report the history control sends (the real dialog is
found in the foreground and answered Yes; the companion receives
`action: "open_history"` with the stored cue `어텐션만 있으면 됩니다.`), then
reloads again and requires `create_job` to ask the dialog again before the
report is accepted with the stored job reused. The receipt (`source.head
303e0f3e…`, `dirty: []`) and the three dialog PNGs are committed under
`docs/evidence/subtitle-explainer-reader/windows/` (`embedded_reload`).
Round 6's ordering has its own focused native run,
`docs/evidence/subtitle-explainer-reader/scripts/late-confirmation.mjs`: it
leaves the dialog open across a reload, answers Yes, and requires the
replacement document's report to be `403 wrong_page`, with the app log
recording the discarded answer. At the fixed head (`cabf92d`, clean tree;
`late-confirmation.mjs 8230 9380 artifacts/late-final4` → PASS) the receipt
(`windows/late-confirmation.json`, built head `cabf92d`) records the Yes
answer, `after_answer` `{"status":403,"error":"wrong_page"}`, the app log
line `embedded confirmation discarded: the document that asked was
replaced`, and one re-delivered `create_job` dialog for the replacement
document declined (`extra_dialogs`). The full acceptance was rerun at the
same head (`collect.mjs 8231 9381 artifacts/reader-native-final16` → PASS,
`windows/receipt.json`), repeating the reload experiment including the
re-confirmation.

Round 7 closed two remaining orderings of the same lifetime. First, the
opener still re-read the generation inside `confirm_stored_video` after the
job lookup, so a reload during that lookup gave the dialog an answer bound to
the replacement document; the outer report was refused but the new grant
stayed. The report's entry generation now travels into the confirmation, and
`create_job` reads its generation at the command's entry before any backend
work. The slot mutation has the same rule: every companion mutation
(`companion_report`, `companion_hide`, `companion_retire`) receives the
report's document and re-reads the generation at the slot after any wait
(`mutation_is_current`), discarding a stale payload instead of writing
`slot.last` or sending it; `companion_ready` drops a saved report whose
document was replaced. Tests:
`companion::tests::an_opener_whose_document_is_replaced_during_the_lookup_grants_nothing`
(the second generation read lands after the replacement: the person is asked
once, nothing is granted, no payload is delivered, 403; a current answer still
reopens) and
`companion::tests::a_companion_mutation_discarded_at_the_slot_is_refused_for_every_form`
(the rule across report, hide and retire).

Second, `Finished` retired whichever companion was displayed. The overlay
starts at DOMContentLoaded, so a ready video can open its reader while a slow
image still holds the load; the finish then closed that reader and dropped its
pending Return. The page-load handler now reads the event's generation
synchronously and the worker carries it; the slot records the document that
last reported into it (`owner`), and a finished load retires only an earlier
document's companion (`load_finished_retires`), not the reader the finished
document opened during its own load, and a delayed worker whose document has
been replaced retires nothing. Tests:
`app::window_tests::a_finished_load_retires_only_the_previous_documents_companion`
(the decision table, including a delayed worker) and the updated
`the_site_page_load_forgets_the_confirmation_and_keeps_the_companion_lifecycle`
(Finished carries its document and does not advance the generation).
`cargo test --locked -p video-translate-overlay --lib companion --jobs 2` → 17
passed; `… --lib commands::tests --jobs 2` → 5 passed; `… --features app --lib
window_tests --jobs 2` → 5 passed.

The focused native run for the finished-load ordering is
`docs/evidence/subtitle-explainer-reader/scripts/load-finished.mjs`: the
fixture serves one held image, the reader opens over the band while the page
is still loading, the image is released, and the reader must stay with the
app log naming the kept document. At `89d32d6` (clean tree) it passed
(`load-finished.mjs 8232 9382 artifacts/load-finished1`): `before_reader`
`readyState: interactive` with one pending response, `after_load_finished`
`readyState: complete` with `reader: true`, and the app log
`companion kept: the finished load belongs to the document that owns the
reader` (`windows/load-finished.json`, built head `89d32d6`). The late
confirmation was rerun at the same head (`late-confirmation.mjs 8235 9385
artifacts/late-final6` → PASS): Yes answered, one re-delivered ask declined,
`after_answer` `{"status":403,"error":"wrong_page"}`, app log
`embedded confirmation discarded`. The full acceptance also passed at
`89d32d6` (`collect.mjs 8233 9383 artifacts/reader-native-final17`, receipt
`windows/receipt.json`, app `f4e8d6bf…dd847b0`, 94,838,784 bytes,
`embedded_reload` still 403 then reasked-and-reused), and the browser
screens passed (`browser.mjs 4983 artifacts/reader-browser-final13`,
`vto-web.exe` `6d9fbb7f…c836322d`, 12,760,576 bytes).

Round 8 closed two more boundaries of the same ownership. P27's command read
the invoking URL before dispatch but the document generation only inside
`companion::report`, after the worker dispatch, account validation and the
library open; a report queued through those steps bound to whichever document
was current when it resumed, so an old document's `retire` could close the
replacement document's reader with every slot check accepting it. `player_report`
now reads the generation beside the caller URL, before dispatch, and passes it
into `report`; a caller-bound report without a document is refused, and the
value is never re-read after validation. Tests:
`companion::tests::a_queued_report_cannot_act_on_the_replacement_documents_companion`
(a retire carrying the pre-reload generation is 403 and retires nothing; the
same page's current retire still acts) and
`a_caller_report_without_its_document_is_refused_in_every_form` (plain,
lifecycle and retire forms) — companion 19 passed; commands 5 passed; window 5
passed.

The ready-time replay in `companion_ready` checked the saved report's owner
before placement and then sent without checking again, so a document replaced
during placement still received the previous cue or opener. The owner rule
(`mutation_is_current`, the same one the slot mutations use) is now evaluated
again after `place`, before `send`; a changed owner hides and clears the slot
instead of replaying. The rule now governs the command capture, the
report-without-document refusal, both grants, the report/hide/retire slot
checks, the ready pre/post-placement checks and the finished-load cleanup.

At `28e9ae0` (clean tree) the runs passed: `collect.mjs 8238 9388
artifacts/reader-native-final18` → PASS (`windows/receipt.json`, app
`91f74f1f…125982b3`, 94,839,808 bytes; `embedded_reload` 403 then reasked and
reused; restart still three calls), `late-confirmation.mjs 8237 9387
artifacts/late-final7` → PASS (Yes answered, extra ask declined,
`after_answer` 403), `load-finished.mjs 8236 9386 artifacts/load-finished2` →
PASS (reader kept, `readyState` interactive then complete), and `browser.mjs
4984 artifacts/reader-browser-final14` → PASS (`vto-web.exe`
`9ad2d7b2…36df35db`, 12,760,576 bytes).

Round 9 closed the account dimension of the same ownership. Companion
ownership carried only the site-document generation, which an account change
does not move: `invalidate_account` broadcast a JavaScript event but left
`CompanionSlot.last` intact, so the companion's `ready` replay restored the
retired account's cached cue or opener; a report that passed its ticket check
before sign-out but waited for the slot also delivered after it. The cache now
carries the account generation it was produced under, `invalidate_account`
drops the cache and hides the companion before the broadcast, and every
mutation — report, hide, retire, and the ready replay before and after
placement — re-reads the account (`account_is_current`) as well as the
document, discarding a report whose account retired. A report that carried no
ticket keeps only the document rule; account transitions clear the cache for
it too. Tests:
`a_companion_mutation_discarded_when_its_account_retires_is_refused_for_every_form`
(report/hide/retire table) — companion 20 passed;
`app::window_tests::a_companion_mutation_needs_its_account_to_still_be_current`
(the account decision table, including an unreadable status) — window 6
passed; commands 5 passed. The account step of the Windows acceptance now
signs out and then invokes the companion's `ready` action, requiring the
retired account's band and reader not to return (`account_ready_replay`);
`account-left-paused` still checks the immediate closure. At `5382846`
(clean tree) all four runs passed: `collect.mjs 8239 9389
artifacts/reader-native-final19` → PASS with `account_ready_replay`
`{before:{reader:false,band:false},reply:{ready:true},reader:false,band:false,text:""}`
(`windows/receipt.json`, app `431659a3…f1c73af`, 94,841,856 bytes),
`late-confirmation.mjs 8240 9390` → PASS (after_answer 403),
`load-finished.mjs 8241 9391` → PASS (reader kept), and `browser.mjs 4985
artifacts/reader-browser-final15` → PASS (`vto-web.exe` `65af84e1…faf9f43d`,
12,760,576 bytes).

Round 10 closed the two lifetimes left around the companion slot: the player
session and the resolved library entry. A page can replace its `<video>`
element without a navigation — the overlay is torn down and a new one mounted
at the same URL — so the document and account generations do not move while
the player does. The old overlay's destruction sends an asynchronous
retirement, and a worker that completed after the replacement's report closed
its reader, losing the draft and the pending Return. P27 now carries a
`CompanionOwner` with the player id and its navigation; the slot records the
player of its last accepted report, and a hide or retirement whose player id
differs is discarded. A mutation with no player is the app's own navigation
and still retires; a same-player navigation does not detach the mutation,
because it invalidates the pending resume, not the reader. Second, deletion
only broadcast a JavaScript event: a report that had already resolved the
entry's job and subtitles could land after `begin_delete` and
`invalidate_video` and restore the deleted video's cue or opener. The app now
keeps a deletion generation per library entry; a report reads it at its entry,
`invalidate_video` advances it, drops the cached report when it was that
video's and hides the companion before the broadcast; delivery is refused with
410 `video_deleted` before and after any wait for the slot, and a report read
after the deletion carries the new generation and is served (a re-made video
reports again). Tests:
`a_delayed_mutation_from_a_replaced_player_cannot_close_the_replacement_reader`
(hide/retire table, the replacement reader opened under the same document) and
`a_report_resolved_before_its_video_was_deleted_is_refused_after_it` (the
deletion during the lookups and during the slot wait) — companion 22 passed;
`a_destructive_companion_mutation_needs_the_player_the_slot_shows` and
`a_deleted_video_forgets_its_saved_report_and_nothing_else` — window 8 passed;
commands 5 passed; UI 40 passed. At `a6fb3a0` (clean tree) all four runs
passed: `collect.mjs 8242 9392 artifacts/reader-native-final20` → PASS with
`account_ready_replay`
`{before:{reader:false,band:false},reply:{ready:true},reader:false,band:false,text:""}`
and the same three calls across the restart (`windows/receipt.json`, app
`c4f1d0fd…6e892924`, 94,850,048 bytes), `late-confirmation.mjs 8245 9395
artifacts/late-final10` → PASS (Yes answered, one extra ask declined,
`after_answer` 403), `load-finished.mjs 8246 9396 artifacts/load-finished4` →
PASS (`readyState` interactive with one pending response, then complete with
the reader still open), and `browser.mjs 4986
artifacts/reader-browser-final16` → PASS (`vto-web.exe` `720bf882…a7e9d0e`,
12,763,648 bytes).

Round 11 found the ordinary-report form of the same race. The round-10 rules
covered explicit hide and retire, but an ordinary report from the old player
could still land after the replacement opened its reader when the slot had
never accepted a report for that player: delivery replaced the saved owner,
and the companion's `show` saw the player change and dismissed the replacement
reader with its draft and pending Return. The slot now has a succession
boundary: while the reader is open, only its player's reports may take the
slot (`takeover_allowed`, checked at delivery beside the generation and
closed-session rules), so a delayed first-time report delivers nothing and the
owner stays; with the reader closed (or no saved report) another player may
take over. A retired player is remembered as closed and its later report, hide
or retire is discarded. Closing a player merely because another reporter
displaced it was tried first and rejected by the full acceptance: the lecture
page's own overlay and the embedded player's `embed01` reports alternate
under one document, so closing the displaced reporter locked both out (31
refused reports, and the account step's reader did not open). Tests:
`a_delayed_report_from_a_replaced_player_cannot_reclaim_the_open_reader` (the
replacement's opener with the old player's report held; the held report and
retirement deliver nothing and leave the owner; closing the reader lets the
next player take over) and
`a_delayed_mutation_from_a_superseded_player_cannot_reclaim_the_companion`
(report/hide/retire table after a takeover, the replacement's forms still act)
— companion 24; `a_new_player_takes_the_slot_only_while_the_reader_is_closed`
and `a_player_session_is_closed_only_when_it_retires` — window 10; commands 5;
UI 40. At `5ded96e` (clean tree) all four runs passed: `collect.mjs 8250 9400
artifacts/reader-native-final22` → PASS with `account_ready_replay`
`{before:{reader:false,band:false},reply:{ready:true},reader:false,band:false,text:""}`
and `restart.calls` 3 (`windows/receipt.json`, app `ffdacad5…098bf027`,
94,851,072 bytes), `late-confirmation.mjs 8251 9401 artifacts/late-final11` →
PASS (Yes answered, one extra ask declined, `after_answer` 403),
`load-finished.mjs 8252 9402 artifacts/load-finished5` → PASS (`readyState`
interactive with one pending response, then complete with the reader still
open), and `browser.mjs 4988 artifacts/reader-browser-final17` → PASS
(`vto-web.exe` `e9d40fe1…3546cd3`, 12,763,648 bytes).

Round 12 found that the succession rule had closed the delivery side but not
the retirement side. `companion_retire` returned on a player mismatch before
`close_player`, so a retirement that arrived while another reporter owned the
slot was forgotten; after the replacement reader closed, the removed player's
held report passed the generation checks and the closed-reader takeover
boundary (the panel was closed), replaced the saved owner, restored the
removed player's subtitle surface, and with an `open_history` or `open_select`
opener reopened the reader — after which the live player's reports were
refused by the open-reader guard. Recording a retirement and clearing the
displayed slot are now separate: `CompanionSlot::take_retirement` closes the
player first and returns whether it is the player the slot shows, so a
mismatched retirement is recorded without closing the replacement reader,
while a matching one (or the app's own navigation, reported with no player)
clears it. Displacement still never closes a player, because the lecture
page's overlay and an embedded player alternate under one document. Tests:
`a_delayed_report_from_a_replaced_player_cannot_reclaim_the_open_reader` now
delivers the retired `player-1`'s report and opener again after Close and
asserts no payload, owner or panel change before `player-3` as the positive
control; `a_retirement_is_recorded_even_when_it_cannot_clear_the_slot` covers
the slot rule (mismatched retirement recorded, saved owner unchanged, the
slot's own retirement and the no-player app navigation clear) — companion 24;
window 11; commands 5; UI 40. At `06cad06` (clean tree) all four runs passed:
`collect.mjs 8253 9403 artifacts/reader-native-final23` → PASS with
`account_ready_replay`
`{before:{reader:false,band:false},reply:{ready:true},reader:false,band:false,text:""}`
and `restart.calls` 3 (`windows/receipt.json`, app `39873033…c393c464`,
94,851,072 bytes), `late-confirmation.mjs 8254 9404 artifacts/late-final12` →
PASS (Yes answered, one extra ask declined, `after_answer` 403),
`load-finished.mjs 8255 9405 artifacts/load-finished6` → PASS (`readyState`
interactive with one pending response, then complete with the reader still
open), and `browser.mjs 4989 artifacts/reader-browser-final18` → PASS
(`vto-web.exe` `70349437…46189e16`, 12,763,648 bytes).

Round 13 found the right-drag side of the succession boundary. The takeover
guard was driven by `slot.panel`, which the companion's P28 `mode` updates
asynchronously, while the companion opens its reader locally first
(`Explainer.svelte:100`, `Companion.svelte:116` without awaiting). A delayed
report from the replaced player delivered in that interval took the slot,
reached `window.vtoReport`, and the companion dismissed the just-opened reader
with its draft and pending Return; during the press-to-release interval the
same report cleared the frozen `pressed` cue. P28 `mode` now carries
`{pressed, player, navigation}` and the slot records that claim as
`interaction`: another player's ordinary report is refused while the claim is
active, independently of the panel flag and before it lands. A report already
in flight can still reach the slot first, so the claim restores the claiming
player as the owner, and the companion's `show` ignores another player's
payload while a press is in progress or its reader is open — the frozen cue,
the reader and the pending Return stay with the player the person pressed on.
Releasing the gesture or closing the reader clears the claim; deletion,
account retirement, navigation and retirement clear it with the slot. The
takeover decision is still one function at one delivery point, covering every
ordinary P27 form (band update, no-cue lifecycle, `open_select`,
`open_history`); `hide` and `retire` keep their separate session rules. Tests:
`a_right_drag_claim_refuses_the_replaced_players_report_until_released` and
`a_claim_restores_the_owner_a_delayed_report_took_before_it_landed` —
companion 26; the extended takeover table and
`a_companion_claim_restores_and_releases_the_slot_owner` — window 12; the UI
test `a replaced player’s report during the gesture and the reader opening
keeps the pressed cue and reader` — UI 41; commands 5. At `a075675` (clean
tree) all four runs passed: `collect.mjs 8256 9406
artifacts/reader-native-final24` → PASS with `account_ready_replay`
`{before:{reader:false,band:false},reply:{ready:true},reader:false,band:false,text:""}`
and `restart.calls` 3 (`windows/receipt.json`, app `8d55e676…d739320f`,
94,855,168 bytes), `late-confirmation.mjs 8257 9407 artifacts/late-final13` →
PASS (Yes answered, one extra ask declined, `after_answer` 403),
`load-finished.mjs 8258 9408 artifacts/load-finished7` → PASS (`readyState`
interactive with one pending response, then complete with the reader still
open), and `browser.mjs 4990 artifacts/reader-browser-final19` → PASS
(`vto-web.exe` `28d9a96b…bd79bcdc`, 12,764,160 bytes).

Round 14 found three defects in the round-13 claim. (1) Mode updates had no
ordering or page identity: independent P28 workers applied whichever arrived
last, so a held release could clear a newer press, a held band update could
shrink the open reader back to the band, and a claim queued before an account
change or navigation could be reinstated after the slot was cleared — even for
a retired player, after which every replacement report was refused against the
obsolete claim. The companion now names its page instance and a monotonic per-
page sequence in every `mode`; the slot adopts the first page it hears, ignores
another page's updates, applies only a newer sequence, and accepts a press or
reader claim only for a player with an accepted report that is still current
for the captured document, account and library entry and has not retired. A
retirement now drops the claim it names. (2) The claim restored only the
player token: a delayed report of the replaced player could have become the
slot's current payload, so placement used its rectangle (or hid the band when
it had none) and a ready replay would have sent it. The slot keeps the last
accepted report per player with its ownership; a claim restores that whole
snapshot — payload, cue, geometry, document, account and video — and
placement and replay read it. (3) Announcing a right-press sent
`mode(panel:false)`, and the native handler focused the site webview on every
band update; the companion page treats a window blur as a cancelled drag, so
the gesture died as soon as the claim was processed. Focus now moves only when
the reader opens (to the companion) or closes (to the page); a press or band
update leaves it alone. The native collector now holds the first right-press
for one second while the claim completes (`press_hold_ms`), which the earlier
synchronous press-move-release never exercised. Tests:
`an_obsolete_or_foreign_mode_update_changes_nothing`,
`a_claim_restores_the_snapshot_of_the_player_it_names` and
`a_press_or_band_update_does_not_move_focus` — window 14;
`an_obsolete_mode_cannot_resurrect_a_released_claim_or_shrink_the_reader` and
the updated claim/press tests with page and sequence — companion 27; the UI
test asserting one page identity and increasing sequences — UI 41; commands 5.
At `a9441f5` (clean tree) the runs passed: `collect.mjs 8262 9412
artifacts/reader-native-final26` → PASS with `press_hold_ms` 1000,
`first_call` 1 and `account_ready_replay`
`{before:{reader:false,band:false},reply:{ready:true},reader:false,band:false,text:""}`
(`windows/receipt.json`, app `d4d4a358…f2fddf90`, 94,872,576 bytes);
`late-confirmation.mjs 8263 9413 artifacts/late-final15` → PASS;
`load-finished.mjs 8264 9414 artifacts/load-finished9` → PASS; and
`browser.mjs 4992 artifacts/reader-browser-final21` → PASS (`vto-web.exe`
`614e5d59…63f49fca`, 12,765,696 bytes). The first attempt at this head
(`final25`, ports 8260/9410) failed only the fullscreen composite capture
because Windows Search held the foreground — the helper refuses an image whose
window is not the foreground root — and the run was repeated from the same
clean head; nothing from that attempt is used.

Round 15 closed the two lifetimes left around the companion document and the
delayed Return. First, mode updates carried a page instance and sequence but
no document handoff: `apply_mode` adopted the first page token it heard and the
token reset only with the webview, so after the companion was reloaded once —
after any reader had run — the replacement page's press, panel and release
updates were rejected forever. Its reader stayed confined to the band-sized
webview (or its claim was never released). The companion page-load `Started`
now calls `Browser::companion_page_started`; the slot advances a companion
document generation and drops the departed page's token, sequence, claim and
panel. `CompanionMode` carries the generation read at the command's entry
(`commands::companion_action` captures `companion_document()` before its
worker), and `apply_mode` discards a mismatch, so the replacement page's first
update is adopted on its own token and sequence while the departed page's
delayed `mode` commands are stale; dropping the webview also clears the claim.
Second, P28 `pause`/`play` carried only the player id and navigation, and the
native playback forwarded them without checking the account, companion
document or reading session: a Return whose worker waited through a sign-out
started playback after the session ended. `CompanionPlayback` now carries the
account generation and companion document read at the command's entry, and
`companion_playback` forwards only when the document is still current, the
account is still served (`account_is_current`) and the slot still shows that
player (`playback_is_allowed`) — so a held Return after a sign-out, navigation,
companion reload or player replacement is discarded. Tests: the extended
`an_obsolete_or_foreign_mode_update_changes_nothing` (its reload section:
replacement adopted, departed updates and claim stale) and the new table
`a_played_resume_needs_its_page_account_and_player` — window 15;
`a_reloaded_companion_page_takes_over_while_the_departed_pages_updates_are_stale`
and `a_held_resume_cannot_play_after_its_account_retires_or_page_reloads` —
companion 29; commands 5; UI 41.

The native acceptance moved the companion reload after the first reader
closed, the ordering the review named. The replacement page's band replayed at
478×62 with one full-size `WRY_WEBVIEW` child (`reload_band`); its second
right-drag, held one second (`reload_press_hold_ms` 1000), made model call 4
and its reader covered the whole site window — companion 1280×800 equal to
the page, two full-size `WRY_WEBVIEW` children (`reload_reader`). For the
retirement ordering, a pause for the player the slot last showed was delivered
while the account was current (`account_pause_control`); after the sign-out
the same player's `play` returned `{"playback":"play"}` but no
`__vtoPlayback` message reached the page and the video stayed paused
(`account_held_play`). At `b38857f` (clean tree) all four runs passed:
`collect.mjs 8270 9420 artifacts/reader-native-final30` → PASS (`restart.calls`
4; `windows/receipt.json`, app `aa1608f1…17e84f5e`, 94,875,648 bytes),
`late-confirmation.mjs 8273 9423 artifacts/late-final18` → PASS,
`load-finished.mjs 8274 9424 artifacts/load-finished11` → PASS, and
`browser.mjs 4994 artifacts/reader-browser-final24` → PASS (`vto-web.exe`
`05eb7e63…aeaa9cce`, 12,765,696 bytes). Two collector attempts
(`final27`/`final28`) and one foreground capture attempt (`final29`, a
PowerShell console in front) were repeated from the same head; one
late-confirmation attempt (`late-final17`) hung in the external dialog click
and was repeated; nothing from the failed attempts is used.

Round 16 closed two new lifetime problems and a regression in the round-15
playback gate. (1) The companion page-load `Started` callback ran on the UI
thread and synchronously locked the slot, while reporting workers hold that
same mutex across `place`, which queries native window geometry on the UI
thread: a reload during a report could deadlock the application. The callback
now only advances an atomic companion document generation; every worker entry
observes it under the slot lock (`TauriBrowser::slot` calls
`CompanionSlot::observe_page`) and drops the departed page's identity there.
Test: `a_companion_page_start_never_waits_for_the_slot` holds the slot, runs
the callback on another thread with a receive timeout, asserts it returned
while the slot was held and the generation advanced, then asserts the next
locked entry dropped the page identity — window 17 passed. (2) An
advertisement transition changed none of the playback identities the round-15
gate compared (account, companion document, current player), and the page's
own overlay checks only player and navigation, so a queued Return executed
after the transition. The slot now keeps a per-player reading-session
generation, advanced by `accept` when an accepted report's advertisement state
changes; `commands::companion_action` captures it at the command's entry,
`CompanionPlayback` carries it, and `playback_is_allowed` requires the same
generation, no advertisement showing and the same navigation, so a Return held
across an advertisement that started — even one that ended before delivery — is
refused. Tests: `an_advertisement_transition_advances_the_players_session`
(start and end each advance; another reporter does not remove the session),
the table `a_played_resume_needs_its_reading_session`, and
`a_queued_return_cannot_play_after_an_advertisement_starts_or_ends` (reports
land between capture and execution; the captured generation is refused and a
fresh one is delivered) — companion 30 passed. (3) The gate's current-player
check discarded the press pause: `Explainer.press` sends the pause before
`Companion.press` sends its mode claim, so a delayed report of another player
could take the slot and make the pause stale; the claim then restored the
player but nothing retried the pause. The gate now looks up the player's own
cached reading session instead of the slot's current reporter, so the pause is
delivered while another player reports and the claim restores the player
afterwards; retirement and the account/document checks remain.
`a_claim_restores_the_owner_a_delayed_report_took_before_it_landed` now sends
the pause between the delayed report and the claim and requires the captured
player to receive it, and still refuses a retired player's held pause.

Native at `78b68f3` (clean tree) all four runs passed first try:
`collect.mjs 8275 9425 artifacts/reader-native-final31` → PASS with the reload
handoff unchanged (`reload_band` 478×62, one full-size `WRY_WEBVIEW` child;
`reload_reader` 1280×800, two full-size children), `press_hold_ms` 1000,
`first_call` 1, `account_pause_control` delivered, `account_held_play`
`{reply:{playback:"play"},seen:[],paused:true}` and `restart.calls` 4
(`windows/receipt.json`, app `aa440c5d…e8a29449`, 94,877,184 bytes);
`late-confirmation.mjs 8276 9426 artifacts/late-final19` → PASS;
`load-finished.mjs 8277 9427 artifacts/load-finished12` → PASS; and
`browser.mjs 4995 artifacts/reader-browser-final25` → PASS (`vto-web.exe`
`50b8538a…2d908600`, 12,766,208 bytes).

Fix commits: the commit titled "설명 읽기의 확인을 문서 수명에 묶고 저장된 임베드
영상을 무료로 다시 연다" that carries the round-6 result, the round-7 commit
"설명 읽기의 동반 화면 변경을 요청한 문서에 묶고 화면 적재 완료가 새 읽기를
닫지 않게 한다", the round-8 commit "설명 읽기의 P27 보고서가 파견 전에 읽은
문서 세대를 끝까지 들고 가게 한다", the round-9 commit "설명 읽기의 동반 화면
보고가 은퇴한 계정의 상태를 되살리지 못하게 한다", the round-10 commit
"설명 읽기의 파괴적 변경을 플레이어 세션에, 보고를 영상 삭제 세대에 묶는다",
the round-11 commit "설명 읽기의 열린 읽기를 플레이어 계승 경계로 지킨다", the
round-12 commit "설명 읽기의 은퇴 기록과 슬롯 비우기를 분리한다", the
round-13 commit "설명 읽기의 드래그와 열린 읽기를 플레이어 소유 주장으로 지킨다",
the round-14 commit "설명 읽기의 모드 갱신을 페이지 순서와 온전한 보고서
복원에 묶는다", the round-15 commit "설명 읽기의 동반 화면 문서 교체와 대기
재생 소유를 지킨다", and its two collector follow-ups "설명 읽기의 재로드
판정을 실제 웹뷰 자식 크기로 확인한다" and "설명 읽기의 재생 확인이 새
문서에서도 재생 메시지를 듣게 한다", and the round-16 commit "설명 읽기의
재로드 잠금과 광고 세대, 주장 전 일시정지를 지킨다".

## Round 17

The review's F22: the playback session advanced only on advertisement
transitions, so selection A's held Return still matched after selection B
started and closed on the same player, and `clear()` reset the counter so a
deleted entry's held command could match a re-created entry's fresh report.
The fix gives every press on a player a reading-session number that the press
pause, its claim and its Return all carry; a pause may start its session
before its claim lands, while a play only continues the session the slot
already holds. The command's entry binding now also captures the library
entry (key and deletion generation) in the same slot entry as the
advertisement generation, and both the player's saved report and the capture
must name that entry at execution. The claim records the session, a companion
page reload drops the departed page's sessions, and `clear()` starts over at
0 so a held command cannot match a fresh report. Tests:
`a_playback_belongs_to_the_players_newest_reading_session` (table),
`a_played_resume_needs_its_reading_session_and_entry` (table, including the
re-created entry and another entry),
`a_return_held_across_a_later_selection_on_the_same_player_is_refused` (the
slot scenario and the `companion_action` command path), and
`a_return_captured_from_a_deleted_entry_cannot_resume_its_replacement`; the
companion UI suite asserts the pause, its claim and its Return share one
number and a later selection starts the next.

The review's F13: the four receipts named `78b68f3` while the branch had
advanced. The round-17 build was made from an isolated checkout of the
committed reader source (`179e512`) plus the acceptance-script and diagnostic
commits up to `c514005`, and all four runs were repeated at `c514005` with a
clean tree. The README's Source binding section records the observed head and
tree, the reader path set whose diff to a later reviewed head must stay empty,
and which merged Apple commits touched (only cfg-gated or non-reader paths).
The probe and collector changes driven by the environment are on the observed
head: the per-monitor scale probe also reads the OS's own `scale_rel` because
PowerShell 7.7's manifest fixes the helper window's DPI awareness, and the
collector seeds the active job immediately before Close and repeats the
reader's own session in the account controls.

Native at `c514005` (clean tree) the four runs passed:
`collect.mjs 8285 9435 artifacts/reader-native-final42` → PASS with
`account_pause_session` reading 3, `account_pause_control` delivered,
`account_held_play` `{reply:{playback:"play"},seen:[],paused:true}`,
`dpi_probe_after.scale_rel` 1, `dpi_window.dpi` 120,
`dpi_companion.dpr` 1.25 and `restart.calls` 4 (receipt app
`7a5580e8…e92f328c`, 94,884,864 bytes); `late-confirmation.mjs 8286 9436
artifacts/late-final20` → PASS; `load-finished.mjs 8287 9437
artifacts/load-finished13` → PASS; and `browser.mjs 4995
artifacts/reader-browser-final26` → PASS (`vto-web.exe` `740503d3…ea53df80`,
12,767,232 bytes). The failed attempts at that source
(`final32`/`final34`/`final40`/`final41` close-step worker race, `final33`
scale probe, `final35`–`final39` account-step reading session) are listed in
the README; nothing is reused from them.

## Round 18

The review's F3: the companion accepted a P27 pause acknowledgement (the
page's `was_playing` for the pause it just applied) for the player id alone.
A report held from reading session 1 could arrive after session 2 started on
an already-paused player, set session 2's prior state to playing, and make
Return resume a player it should have left paused. The pause command already
named a reading session; the site overlay now echoes that number with its
next report, and the companion applies the acknowledgement only when it
equals its active session's number. The delayed ordering is
`a pause acknowledgement held from an earlier reading session cannot make
Return resume a paused player`; the matching-number path is
`a pause acknowledgement from the reader’s own reading session updates the
Return state`; the overlay's echo is
`a playback acknowledgement echoes the reading session its pause named`.

The review's F25: in the app's slot, a pause and a Return for one reading
session travel through independent workers. The rule `reading >= current`
let a pause held behind its own session's accepted Return stop the playback
the Return started. An accepted play now records the session it closed; a
pause must be newer than that record, while the next press numbers a new
session and is delivered. The rule is
`a_playback_belongs_to_the_players_newest_reading_session` (table, with the
returned column), the slot scenario is
`a_pause_held_past_its_reading_sessions_return_is_refused`, and the same
ordering through `companion_action` is the fake gate's test of that name.

The native acceptance is repeated at the new observed head; the README
records its source binding, run table and binary hashes.

## Round 19

The review's F3: a reloaded companion page restarts its reading counter
while the site player and its reports survive. The round-18 acknowledgement
compared only the reading number, so a departed document's held report with
the reused number could set the replacement page's prior playback state and
make Return resume a player it should have left paused. The pause now names
the companion page instance as well; the site overlay echoes both the number
and the page, and the companion applies the acknowledgement only when both
match its session. The cross-document ordering is
`a reloaded companion’s reused reading number cannot accept the previous
document’s acknowledgement`; the page echo is
`a playback acknowledgement echoes the reading session and companion page
its pause named`; the single-document orderings remain
`a pause acknowledgement held from an earlier reading session cannot make
Return resume a paused player` and
`a pause acknowledgement from the reader’s own reading session updates the
Return state`.

The review's F25: the gate and its acceptance record ran under the slot
lock, but delivery was a separate step after the lock, so a pause accepted
before its Return could be descheduled and its script submitted after the
Return's play. A per-playback turn now spans the gate, the record and the
site dispatch, so the site page receives scripts in the order the slot
accepted them; the slot lock is still released before the dispatch. The
held-worker regression is
`a_pause_accepted_before_its_return_cannot_be_delivered_after_it`
(window tests): the pause's worker is held inside its dispatch, the Return's
worker may not gate or submit, and the test fails without the turn. The gate
ordering itself remains `a_pause_held_past_its_reading_sessions_return_is_refused`
and the shared table.

## Unresolved limits

The ContentLoading-on-reload conclusion is from Microsoft's documentation and
the pinned wry 0.55.1 source; the native runs exercise the real page-load
events (`embedded_reload`, `late-confirmation`, `load-finished`). The mock
runtime cannot emit page-load events, so the Rust tests prove the event table
and the ownership decision tables, not the WebView2 wiring. Tauri exposes no
NavigationId, so Started remains the document-change proxy and Finished reads
the generation synchronously. In the native companion slot, a generation check
cannot be atomic with the webview call itself (holding the grant lock across
window operations would recreate the UI-thread deadlock): the slot re-reads
the document, account and deletion generation on entry after its wait, at the
write, and before the send, compares the player session before a hide or
retirement, and refuses another player's ordinary report while the reader is
open; the interval after that last check is the residual window, and the
acceptance covers the orderings the review named. The companion document
generation is advanced in the page-load callback (wry maps Started to
WebView2 ContentLoading, before the replacement page's scripts), so the
companion reload handoff rests on the same engine event as the site document;
the mock runtime cannot emit it and only the native reload exercises it. A
playback's account and document are read at the command's entry and re-checked
when the worker runs; the interval between those reads is what the
held-worker test models, and the native run can only show the post-retirement
refusal. The companion document is now an atomic advanced by the UI-thread
page-load callback and observed by the workers; the mock runtime cannot
exercise the UI-thread cycle, so the focused test proves the callback returns
while the slot is held rather than reproducing WebView2's window-query wait.
The advertisement-transition and claim-before-pause orderings are Rust-proven
(the fake's report lands between capture and execution); the native run cannot
suspend a worker. The reading-session and entry binding — successive
selections on one player, the re-created entry, the pause before its claim —
is likewise Rust-proven at the slot and through `companion_action`; the
native run refreshes every reader interaction at the observed head and shows
the companion's own press pause and its session echoed by the account
control, but it cannot hold a command across a later selection. The pause
acknowledgement's reading number, its companion-page identity and a pause
held behind its session's Return are proven in Rust and in the browser
suites; the native run cannot reorder a held acknowledgement, so it shows
the page echoing the session and page it was given rather than the stale
report itself. The playback turn that keeps delivery in acceptance order is
proven by the held-worker test in the window suite, which also fails when
the turn is removed; the fake command path proves the gate and record
without the native dispatch. The
per-monitor scale probe no longer relies on a helper window's DPI (the
process manifest fixes its awareness): it records the OS's `scale_rel` as
the precondition and the app window and pages as the acceptance, so the
125% observation is from the OS scale API rather than the helper's
virtualized DPI. The evidence commit after the observed head adds only this
page, the README and the copied receipts; the Source binding's reader-path
diff stays empty. The external dialog driver can still occasionally miss its
posted click; such a run is repeated from the same clean head.
