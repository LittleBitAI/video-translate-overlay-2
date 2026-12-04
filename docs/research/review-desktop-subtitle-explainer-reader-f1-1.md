# Review research — F1, cycle 1

Draft research before the fix of review round 4 of PR #28, written 2026-12-04. It is not a verified fact or a shared rule: the review reads it with the fix.

## Problem

F1 recurs at a different link each round: the companion must show only the stored video the site window is actually playing, and a page may not substitute another stored video or dismiss the reader. Round 3's grant was meant to bind a non-YouTube caller page to the YouTube video it embeds, but the grant is minted in commands.rs:177-190 from the create_job reply for a page_url the page itself chose. api.rs:309-323 returns a stored ready video's key to any caller (reused) without resolving or probing a player, so any page can mint the pair (caller, video_key) and then player_report that video or retire; companion.rs:163-173 trusts the pair. The account ticket is account-wide and the caller/page equality check does not cover the cross-key YouTube exception.

Trigger: recurrence, rounds 1, 2, 3, 4.

- [P1] [P1] src-tauri/src/commands.rs:186 — Job reuse does not establish an active embedded-player association

## Failed fixes

- Round 1 (c67fbb9): bound the report to the invoking webview URL and added the account ticket. It did not hold because the YouTube exception accepted any YouTube page_url from a non-YouTube caller, and the caller check compared only URLs the page itself supplied.
- Round 2 (24ddf31): moved require_ticket and the generation-bound library check before retire so a ticketless or stale-ticket retire cannot dismiss the reader. It did not hold because the ticket is account-level, not page- or video-level: any page on the account can present it, so the round-3 cross-key exception still let an unrelated caller report and retire.
- Round 3 (8669817): introduced the grant (caller webview URL, video key) recorded by create_job and required it for the cross-key YouTube exception. It did not hold because create_job's target page_url comes from the page and the reuse path returns a stored ready video's key with no player or frame inspection; the grant proves only that the top webview asked for that URL. The test at companion.rs:570-609 calls grant_video manually, so it never exercises the production issuer.
- Round 4 (a490f45): no fix; the reviewer named the issuer (commands.rs:186) as the remaining hole and asked for a production-issuer test with the seeded ready-video fixture.

## Sources

### S1 — WebView2 Win32 reference - ICoreWebView2WebMessageReceivedEventArgs

- URL: https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2webmessagereceivedeventargs
- Retrieved: 2026-12-04
- Locator: get_Source
- Fragment: "The URI of the document that sent this web message." Remark: "The caller must free the returned string with CoTaskMemFree."
- Applicability: The engine can name the sending document, iframe included, which is the attestation the app lacks for the cross-key YouTube exception.
- Counterevidence: The value is available only to a native WebView2 message handler; Tauri does not pass it to commands and the app does not register such a handler today.
- Validation: A Windows handler added via with_webview receives Source = the YouTube frame's URI for the frame's report and refuses a non-YouTube Source; the Windows receipt shows it.

### S2 — WebView2 Win32 reference - ICoreWebView2 add_WebMessageReceived

- URL: https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2?view=webview2-1.0.4129.50
- Retrieved: 2026-12-04
- Locator: add_WebMessageReceived sample and remarks
- Fragment: "Always validate that the origin of the message is what you expect." "Ignore messages from untrusted sources." "If multiple frames call postMessage, there is no guaranteed order."
- Applicability: Confirms frames can post and that the host must validate the sender rather than trust the message contents.
- Counterevidence: The sample validates one expected URI; this app would have to validate YouTube frame URIs and still cope with hidden frames.
- Validation: The native handler validates Source before dispatching to companion::report; messages from other origins are ignored.

### S3 — WebView2Feedback issue #5239 - window.chrome.webview.postMessage stops working on youtube.com

- URL: https://github.com/MicrosoftEdge/WebView2Feedback/issues/5239
- Retrieved: 2026-12-04
- Locator: issue title and body
- Fragment: "window.chrome.webview.postMessage stops working on youtube.com"; other origin trials triggered the failure; workaround: launch with --origin-trial-disabled-features=DocumentPolicyIncludeJSCallStacksInCrashReports; the issue remains open and tracked.
- Applicability: The native frame channel's availability on YouTube is uncertain, so a fix cannot depend on it silently.
- Counterevidence: It is a WebView2 runtime bug, not a guarantee; the app's runtime may not exhibit it and the workaround exists.
- Validation: A Windows run on the app's WebView2 runtime with a real YouTube embed shows the frame report arriving; if not, the person-confirmation fallback is required.

### S4 — Tauri security advisory GHSA-57fm-592m-34r7 - iFrames Bypass Origin Checks for Tauri API Access Control

- URL: https://github.com/tauri-apps/tauri/security/advisories/GHSA-57fm-592m-34r7
- Retrieved: 2026-12-04
- Locator: description and fix
- Fragment: "The Tauri invoke functionality is no longer accessible from iFrames", except "on Windows when the origin of the Tauri window and the origin of the iFrame are the same"; the invoke key is "only intended to block IPC access from sub-frames."
- Applicability: The YouTube frame cannot invoke player_report; its requests go through the top, so the backend cannot see the frame's origin through the command path.
- Counterevidence: Same-origin Windows frames can invoke, but a YouTube embed is cross-origin, so this does not help.
- Validation: A cross-origin YouTube frame's attempt to invoke player_report is rejected or never arrives; only the top's forward reaches the command.

### S5 — Tauri PR #9100 - feat(ipc): enhance request URL checks

- URL: https://github.com/tauri-apps/tauri/pull/9100
- Retrieved: 2026-12-04
- Locator: PR changeset
- Fragment: "Enhance the IPC URL check by using the Origin header on the custom protocol IPC" and "the new request URI field on the postMessage IPC" instead of "using Webview::url()", "which only returns the URL of the main frame and is not suitable for iframes"; "iframe URL fetch is still not supported on Android and on Linux when using the postMessage IPC."
- Applicability: Tauri has an engine-attested frame URL internally for access control, but commands do not receive it; the app would need a new seam.
- Counterevidence: Tauri may reject iframe IPC before a command; the value is internal and not part of the stable API.
- Validation: A fix that reads the frame URL must add the seam itself (for example a WebView2 handler); a test of the fixed path proves it.

### S6 — docs.rs - tauri::ipc::InvokeMessage

- URL: https://docs.rs/tauri/latest/tauri/ipc/struct.InvokeMessage.html
- Retrieved: 2026-12-04
- Locator: inherent methods
- Fragment: Methods: command, webview, payload, state, headers - "The request headers."; no URL or origin accessor is listed.
- Applicability: A command can read headers only; on the postMessage IPC path those headers come from the page's invoke options, so they cannot attest the sender.
- Counterevidence: On the custom-protocol path the Origin header is engine-set, but frames cannot invoke and a top page's Origin is its own.
- Validation: If a fix reads request headers, a test must show a page-supplied header cannot change the decision.

### S7 — Tauri issue #11505 - register_uri_scheme_protocol: connection refused for requests from iframe on Windows

- URL: https://github.com/tauri-apps/tauri/issues/11505
- Retrieved: 2026-12-04
- Locator: issue body
- Fragment: On Windows, from an iframe: "only index.html is loaded. style.css and main.js fail to load"; failed requests "connection refused"; "Requests from iframe should be somehow redirected to Tauri core"; the issue is open with status needs triage.
- Applicability: A custom-scheme frame report channel is not reliable on Windows.
- Counterevidence: The report concerns subresources of an iframe served by the scheme, not necessarily a script fetch from a page; the issue is open and not diagnosed by maintainers.
- Validation: A Windows probe of a frame fetch to the scheme either reaches the handler or it does not; if not, this channel is rejected.

### S8 — MDN - Origin request header

- URL: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin
- Retrieved: 2026-12-04
- Locator: description and forbidden header
- Fragment: "The HTTP Origin request header indicates the origin (scheme, hostname, and port) that caused the request." "Forbidden request header: Yes" - the browser sets it; it may be null for sandboxed iframes without allow-same-origin.
- Applicability: Page scripts cannot forge Origin; only the engine can set it. But it is an origin, not a URL, and Tauri's postMessage-path headers are page-supplied.
- Counterevidence: Origin cannot distinguish two videos on the same host, and null origins are possible.
- Validation: A fix relying on Origin must show which IPC path supplies it and that a page cannot set it; otherwise it is not an attestation.

### S9 — src-tauri/src/commands.rs - P6 create_job and the grant

- URL: src-tauri/src/commands.rs
- Retrieved: 2026-12-04
- Locator: lines 177-190
- Fragment: "let caller = webview.url().ok().map(|u| u.to_string());" then "api::library_request(&core, account_generation, \"create_job\", &json!({\"page_url\":page_url,...}))" and "if let (Ok(reply), Some(caller)) = (&result, caller) { if let Some(key) = reply[\"video_key\"].as_str() { core.svc.browser.grant_video(&caller, key); } }"
- Applicability: The production issuer records the pair from the page-supplied page_url and the reply; no frame or player is checked.
- Counterevidence: The caller URL is engine-set; the page_url is not.
- Validation: The production-issuer test with an unrelated caller and a seeded ready video shows no grant after the fix.

### S10 — src-tauri/src/companion.rs - may_report, report and the embedded test

- URL: src-tauri/src/companion.rs
- Retrieved: 2026-12-04
- Locator: lines 163-173, 181-198, 545-609
- Fragment: may_report: "crate::youtube::is_youtube(&page_url) && !crate::youtube::is_youtube(&caller_url) && browser.video_granted(caller, &api::video_key(&page_url))"; report does "api::require_ticket(core, generation)?; let _ = core.library(generation)?;" before "if !may_report(...) { 403 }", and retire after it; the test at 595 calls "core.svc.browser.grant_video(lecture, KEY);"
- Applicability: The exception's only evidence is the in-memory pair; the test supplies it directly rather than through the production issuer.
- Counterevidence: The ticket and caller checks are real and necessary; they are just not an association.
- Validation: After the fix, the manual grant path is replaced or supplemented by the chosen attestation; the production-issuer test must refuse without it.

### S11 — src-tauri/src/api.rs - create_job_in reuse

- URL: src-tauri/src/api.rs
- Retrieved: 2026-12-04
- Locator: lines 284-323
- Fragment: "let key = video_key(&page);" ... "if let Some(last) = store.ready_job(&key)? { return Ok(Some(json!({\"job_id\": last.id, \"video_key\": key, \"stage\": \"ready\", \"reused\": true}))); }"
- Applicability: A page-supplied page_url of a stored video returns its key with no media or player check, so the grant is free and player-free.
- Counterevidence: The key is derived from the page_url, not chosen; but the page_url is.
- Validation: The mock-runtime test seeds the ready job and calls the production issuer with that page_url.

### S12 — src-tauri/src/lib.rs - Browser::grant_video contract

- URL: src-tauri/src/lib.rs
- Retrieved: 2026-12-04
- Locator: lines 123-130
- Fragment: "The page at `caller` made this video's job through its webview: the frame player a lecture page actually granted. Cleared on navigation." "Whether this page made this video's job in this run; P27 accepts a YouTube player for another subject page only with this association."
- Applicability: The contract promises a frame association; the implementation stores only (caller, key).
- Counterevidence: The contract is the intended design, not evidence that the code can establish it.
- Validation: The fix either fulfils the contract with an attested frame or changes the contract and the design.

### S13 — src/overlay/page.ts - frame requests through the top

- URL: src/overlay/page.ts
- Retrieved: 2026-12-04
- Locator: lines 155-188
- Fragment: viaTop posts a frame's request to the top; the top rewrites non-YouTube page_url to location.href and for /player/report applies "intoWindow(body, frameOrigin(from))" before invoking the Tauri request.
- Applicability: The backend always sees the top page as caller; the frame is invisible to it.
- Counterevidence: The top's overlay checks from === granted in-page, but that check is page JS and the app cannot see it.
- Validation: A report naming a YouTube page from a non-YouTube caller cannot be distinguished from a forwarded frame report at the command.

### S14 — docs/design/subtitle-reader.md - Windows companion and the grant

- URL: docs/design/subtitle-reader.md
- Retrieved: 2026-12-04
- Locator: lines 166-184
- Fragment: "the association with an active player is not the stored video but 'this page made this video's job through its webview in this run'. The app records the pair (invoking webview's address, video key) from the page's latest create_job ... and clears it on navigation."
- Applicability: The design's own definition is the page's create_job; the reviewer refuses it as not an active-player association.
- Counterevidence: The design also says the frame reports its own YouTube URL, which the app cannot verify.
- Validation: A fix must update this paragraph to name the new issuer (person or attested frame).

### S15 — docs/evidence/subtitle-explainer-reader/README.md - companion evidence claims

- URL: docs/evidence/subtitle-explainer-reader/README.md
- Retrieved: 2026-12-04
- Locator: lines 97-103
- Fragment: "a lecture page's frame report is accepted only for the video that page made or reused through its own create_job (the grant), and refused with 403 for a stored video the page never made..."
- Applicability: The evidence claims coverage, but the unit test grants manually; the production issuer is not exercised.
- Counterevidence: The evidence is a claim, not a runtime proof of the issuer.
- Validation: The next evidence run must show the production issuer refusing without the attestation and accepting with it.

### S16 — src-tauri/src/app.rs - grant storage, native dialog, mock runtime

- URL: src-tauri/src/app.rs
- Retrieved: 2026-12-04
- Locator: lines 176-185, 736-758, 763-795
- Fragment: grant_video stores Some((caller, video_key)) and video_granted compares both; site_update_notice shows a Windows MessageBoxW via run_on_main_thread and a worker channel; window_tests use tauri::test::{mock_builder, mock_context, noop_assets} and WebviewWindowBuilder with WebviewUrl::External.
- Applicability: The grant is one in-memory pair; an app-owned native prompt pattern already exists; the mock runtime can host the production-issuer test.
- Counterevidence: The mock webview has no frame tree; an engine-attestation fix needs a seam.
- Validation: The production-issuer test and the Windows receipt use these patterns.

## Claims

- C1 (source; S1, S2): WebView2 attributes a web message to the URI of the document that sent it, and Microsoft's sample requires validating that origin and ignoring untrusted senders.
- C2 (source; S1, S4): Tauri blocks IPC from cross-origin iframes with the invoke key; the YouTube frame cannot reach a command as itself, so the backend cannot see its origin through IPC.
- C3 (source; S5): Tauri uses the request frame URI or Origin for its own IPC access checks because Webview::url() is main-frame only; the frame URL exists internally but is not a command input.
- C4 (source; S6): Commands can read only headers; on the postMessage path the headers come from the page's invoke options, so they are page-supplied.
- C5 (source; S8): Origin is browser-set and a forbidden request header; page scripts cannot set it, but it is an origin, not a URL, and can be null.
- C6 (source; S9, S11): commands::create_job records (webview.url(), reply.video_key) for a page-supplied page_url; create_job_in returns a stored ready video's key without a player or frame.
- C7 (source; S10, S12, S14): may_report trusts the grant as a frame association, but the implementation and the design record only the pair (caller, key) from create_job.
- C8 (source; S13, S14): The frame's report is forwarded by the top page, and the design's exception is keyed on the top's create_job; the backend cannot tell the frame from the top.
- C9 (source; S10, S15): The embedded test grants manually; the evidence claims the embedded form is covered without exercising the production issuer.
- C10 (source; S3): The WebView2 native message channel has a known failure on youtube.com under some origin trials and the issue is open.
- C11 (source; S7): Custom-scheme requests from iframes are not reliably routed on Windows.
- C12 (source; S5): The frame URI is available on Windows, macOS and iOS but falls back to the main frame on Linux and Android and is not supported for iframe fetch on Android or Linux postMessage.
- C13 (interpretation; S9, S10, S11, S12, S13, S14, S16): The app has no trustworthy observation of the frame; every remaining link is page-supplied, so only an engine-attested sender or the person can supply the association; otherwise the exception must go.
- C14 (interpretation; S13, S16): A production-issuer test with the mock runtime can reproduce the hole and verify the fix without calling grant_video manually.

## Core theory

Security decisions must use the browser-attested sender, not sender-supplied content. The Origin header is browser-set and forbidden to page scripts; WebView2's WebMessageReceived.Source is the URI of the document that sent the message, and Microsoft's own sample says to validate it and ignore untrusted senders. Tauri itself uses the request URL (Origin on custom-protocol IPC, the request frame URI on postMessage IPC) to resolve capabilities, precisely because Webview::url() only returns the main frame. The app consumes none of those attestations today; it consumes the page's page_url.

## Applicability

commands.rs:177-190: caller = webview.url() (top) and grant = reply.video_key from the page-supplied page_url. companion.rs:163-173: may_report accepts caller != page only for YouTube with video_granted(caller, key); 181-198: the same check gates retire, and require_ticket is account-level. api.rs:284-323: create_job_in derives the key from page_url and returns a stored ready job's key (reused) without media or player work. lib.rs:123-130: grant_video's contract says 'the frame player a lecture page actually granted', but only a pair of strings is stored. src/overlay/page.ts:155-188: the frame's request and report are forwarded by the top frame, which rewrites non-YouTube page URLs and shifts the frame's rectangles, so the backend sees one top caller. app.rs:176-185: one in-memory pair, cleared on navigation; app.rs:736-758: the existing app-owned native MessageBox pattern (release notice) that a person-attested fix could reuse. app.rs:763-795: the mock-runtime site webview a production-issuer test can use. docs/design/subtitle-reader.md:166-184: the design defines the grant as 'this page made this video's job through its webview in this run', which is exactly the page-supplied claim the reviewer refuses.

## Hypothesis

Every round authenticated one more datum the page supplies: the reported page URL, then the account ticket, then the grant pair. The app never observes the fact the invariant needs: which video document is inside the caller's webview. commands::create_job sees only webview.url() (the top document) and the page's page_url; player_report likewise; the frame's report is forwarded by the top page, and Tauri blocks cross-origin iframe IPC and exposes no frame URL to commands. So no further command-side guard on page-supplied data can hold. The next fix must change the trust anchor: either an app-owned confirmation by the person (the page cannot forge native UI or its own answer) records the cross-page association, or, on Windows, the app obtains the frame's engine-attested document URI (WebView2 WebMessageReceived.Source via with_webview) and accepts the exception only when that URI's video key matches the report. If neither is acceptable, the cross-key exception must be removed.

## Counterevidence

- Tauri does not expose the frame URL to commands: InvokeMessage has command, webview, payload and headers only; and on the postMessage IPC path the headers come from the page's invoke options, so an Origin or custom header read there is page-supplied and cannot attest.
- WebView2's chrome.webview.postMessage is known to stop arriving at the native handler on youtube.com under some origin trials (issue #5239, still open; workaround is a launch flag), so the engine-attested frame channel may be unavailable exactly on the YouTube frames the exception exists for.
- Custom URI schemes are not a reliable frame channel on Windows: Tauri issue #11505 reports iframe subresource requests are not routed to the Tauri handler and fail with connection refused.
- An engine-attested embedded frame proves a document is embedded, not that the person sees it; the page can hide or cover the iframe. A person confirmation avoids that but adds a native prompt and is a UI change this project requires the user to inspect before push or merge.
- Removing the exception is a feature regression the round-3 reviewer explicitly asked to avoid; re-keying embedded jobs to the caller page changes the library's video identity (E1 treats the YouTube ID as the key) and needs a spec-update and the user's decision.

## Alternatives

- Person confirmation (recommended first): for a cross-page YouTube report with no association, the app shows an app-owned native prompt naming the page origin and the video title (reusing the existing MessageBoxW plus worker pattern at app.rs:736-758), and records the grant only from the person's answer delivered through the companion or local path. The page cannot forge the prompt or answer it; the production-issuer test then shows create_job never grants; unit tests inject the confirmer. Costs a prompt per page and video per navigation and a UI inspection.
- Engine-attested frame (what the reviewer literally asks): add a Windows WebView2 WebMessageReceived handler via with_webview, have the injected overlay in the YouTube frame post its report through chrome.webview.postMessage, read WebMessageReceived.Source, and accept only when Source is a YouTube document whose video key equals the report's page_url; keep the top's forward for the direct-page path only. Windows-only, matches the companion's platform, but Tauri exposes no frame URL to commands, the channel has the YouTube origin-trial bug, and the coordinate shift still comes from the untrusted top page.
- Remove the cross-key exception: refuse any report whose page key differs from the caller's; a non-YouTube page can then report only its own URL's video. Simplest and provably closes F1, but embedded lecture pages lose the companion and reader there (the page's own subtitle overlay remains); needs a design update and conflicts with the round-3 instruction to preserve the flow.
- Re-key the embedded video to the caller page: create_job for a cross-key request stores the job under the caller page's key and page.ts rewrites the frame's report page_url to the top's URL, so no cross-key report exists. Closes the free substitution of stored videos, but the same YouTube video embedded elsewhere or opened directly becomes a separate library entry (duplicate transcription and explanations), contradicts E1, and needs a spec-update and the user's decision.
- Keep tightening the issuer with page-supplied evidence (require a fresh job or a probed media_url): rejected; a page can make a fresh paid job for any URL or supply any media URL, so the hole moves rather than closes (the paid path already exists).
- Gate a frame-invoked command with Tauri's remote-URL ACL: Tauri resolves capabilities by the request URL, but cross-origin iframes cannot invoke at all (invoke key), enabling that means handing the key to frames, and a command still cannot read the frame URL, so a YouTube document could name another YouTube video. Not first.

## Experiment

Add a production-issuer test using the existing mock-runtime pattern (app.rs:763-795): seed a ready YouTube job with the companion.rs seeded fixture; build a site webview at https://lectures.example.org/unrelated; call commands::create_job with page_url https://www.youtube.com/watch?v=kCc8FmEb1nY; then call companion::report for that caller and page. Today this records the grant and accepts the report (the 403 the reviewer expects is absent), reproducing the finding through the production path rather than a manual grant_video. After the fix, create_job must not grant and the report must be refused unless the chosen attestation is present; a positive control supplies the attestation (fake confirmer for the person fix, fake attested frame for the engine fix) and must be accepted, and a confirmation or attestation for another caller or key must not transfer. On Windows, run docs/evidence/subtitle-explainer-reader/scripts/collect.mjs with a real YouTube embed and capture the prompt or the attested frame report. Refutation: if the mock webview's url() cannot reach the issuer, the production-path claim is unproven and the test must be adapted; if the reviewer accepts a page-supplied attestation, the theory is wrong.

## Result

Observed 2026-12-04 on Windows, branch `desktop-subtitle-explainer-reader`.

Reproduction, through the production issuer: the new test
`commands::tests::create_job_asks_the_person_before_granting_a_foreign_youtube_video`
builds a mock-runtime site webview at an unrelated lecture address, seeds the
stored ready YouTube job, calls the real `create_job` for that video's URL,
then calls `companion::report` as that page. With the pre-fix unconditional
grant restored for the check (`grant_video` straight after `create_job`), the
test failed at "the person is asked about the pair" (0 prompts, 1 expected):
the declined pair was granted and the report accepted — the finding through
the production path, not a manual grant. `cargo test --locked
-p video-translate-overlay --features app --lib commands --jobs 2`.

Fix, the page's first recommendation (person confirmation): `create_job` asks
`Browser::confirm_embedded` only for the one cross-page pair
(`companion::embedded_pair`), only from the site webview's own address, and
only while the pair is not already confirmed. `app.rs` answers it with an
app-owned `MessageBoxW` naming the page host and the stored video's title
(Yes/No, No default); Yes records the grant, No records nothing and the page
keeps its own overlay subtitles. With the fix the same test passes: declined →
no grant and `403 wrong_page`; confirmed → the grant, the stored cue resolved;
another caller and another video do not borrow the pair. The engine-attested
`WebMessageReceived.Source` channel was not taken: its availability on
youtube.com is an open WebView2 bug (S3) and cannot be exercised offline,
while the confirmation is app-owned UI the page cannot forge and is testable
with an injected confirmer.

The same refusal had a second consequence, fixed in the same commit
(`F14`): `src/overlay/index.ts` turned reporting off permanently on a 403.
A lecture page's bare report before the confirmation would then silence the
player even after the person confirmed. It no longer stops on 403/404, and
the `tests/overlay/reporter.test.ts` table gained a "403 on the report before
the confirmed grant" form that asserts the later reports still arrive
(`npx vitest run tests/overlay/reporter.test.ts` → 4 passed).

Other places the same rule reaches, counted: (1) the issuer,
`commands::create_job` — fixed; (2) the reporter's 403 consequence above —
fixed; (3) `TauriBrowser::confirm_embedded` in `app.rs` is the only confirmer,
and its caller check keeps the app's own watch screen (a different webview
address) from prompting or granting; (4) `companion::may_report` still trusts
only the stored pair, now documented as the person's answer.

The Windows acceptance was re-run right after this fix (head `2a570af`, the
dialog-polling fix and the confirmation log on top of the fix commit;
`docs/evidence/subtitle-explainer-reader/scripts/collect.mjs`): the loopback
lecture page asks the real app's dialog for the stored YouTube video, No is
answered and the report is refused, Yes is answered and the report is
followed by the companion; the prompt PNG and the receipt are committed under
`docs/evidence/subtitle-explainer-reader/windows/`. The fixture is loopback,
so this exercises the dialog and the production issuer against a stored
YouTube job rather than a live youtube.com embed — that limit remains.

Fix commit: the commit titled "설명 읽기의 임베드 승인을 사람의 확인으로 발급하고 403이 보고를 끄지 않게 한다" that carries this result.

## Unresolved limits

No shell in this session: nothing was built or run; the reproduction is from reading commands.rs, companion.rs, api.rs, lib.rs, app.rs, page.ts and the Tauri source and docs, not from executing the gate. The repo pins tauri = "2" with unstable and custom-protocol; the lockfile was not at the expected path, so the exact frame-URI and Origin behaviour of the pinned version is unverified. Whether the reviewer accepts person consent as the attestation, or requires the engine channel, is unknown. The WebView2 Source channel is documented but not implemented or exercised here, and issue #5239 makes its behaviour on YouTube uncertain. The exception only matters on Windows (other Browser impls no-op the grant), so a Windows-only fix is sufficient.
