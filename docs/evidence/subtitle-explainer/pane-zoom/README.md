# Explanation pane zoom, tab state, deletion and topic title — execution evidence

This directory records the empirical check of the 설명 pane's `확대`/`축소`, the
rail tabs that keep a conversation and an answer still streaming, the
DB-backed delete with its retained billing rows, and the generated
`topic_title` with its quote chip. It ran at commit
`2200a538c67d6b17226538a8d72da0686a691d72` (review round 2 repairs; the same
script passed at `cdae836c28876914547800e4b181911694fe6c5f` and
`648a26043b64d07e2e9a3a6f6433bc5662a61840` with the same measurements) on two
hosts: Chromium against
`vto-web --stand-ins` (149.0.7827.55) and the packaged Windows app over
WebView2 (159.0.4402.55). No paid call was made: the browser host streams an
answer from vto-web's own stand-in, and the Windows host streams from a local
provider the script starts. Each host used a disposable library seeded with two
conversations — one with a `topic_title` and one older row without one — and a
stored summary.

```powershell
npm run build
cargo build --locked -p video-translate-overlay --bin vto-web --jobs 2
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2 --target-dir C:/vto35
node scripts/verification/explanation-zoom-state-title.mjs artifacts/expl-zst-evidence C:/vto35/debug/video-translate-overlay.exe
```

Both hosts reported `PASS` at the commit. The receipts are
[browser.json](browser.json) and [windows.json](windows.json), with each
host's own log beside them ([browser.log](browser.log), [windows.log](windows.log))
and five captures per host.

## What was measured

| Check | Chromium (vto-web) | Windows WebView2 |
| --- | --- | --- |
| History headings | `저장된 설명의 주제`, `원래 시각을 유지합니다.` | same |
| Chip and quote | chip `0:00 · 원문`; click shows “저장된 어텐션 자막입니다.”; click again hides it | same |
| Stored conversation across 요약 → 설명 | heading, turns and cost kept | same |
| Streamed answer | title heading while the stream is open; still live after a 기록 → 설명 switch; one stored turn | same, with 1 stream call at the provider |
| Streamed conversation in 기록 | `어텐션의 가중합` first, then the two seeded rows | same |
| 확대: rail / reading column | 456 → 1425 px rail; column 455 → 920 px, centered (0 px off) | 610 → 1905 px rail; column 609 → 920 px, centered |
| Video stage | `.stage-pane` has 1 → 0 client rects | 1 → 0 client rects; visible native children 15 → 5 → 15 |
| Orphan desktop controls | no `설명 접기`, `닫기` or `영상으로 돌아가기` in the rail | same |
| 축소 | rail and column back to 456 / 455 px; stage back | 610 / 609 px; the children return to their 15 rects |
| 삭제 | inline confirmation `이 설명을 지울까요?`; DELETE sent once; reader closed; 기록 drops the entry | same |
| Rows after delete | 2 conversations, 0 turns/artifacts/states for it, 3 attempts kept, one with `error = explanation_deleted` and its cost | same |
| Video cost | `explanation_cost_krw` 7.10125 before and after | 7.10125 before and after |
| Console and IPC errors | 0 console errors | 0 console errors; app log 2 lines, 0 error lines |

The stream not being aborted shows in two ways. Both hosts read the live
answer's text before the tab switch and after the return, and the live element
was still on screen with `stillLive: 1`; the Windows provider also recorded
exactly one `:streamGenerateContent` call for the whole gesture.

## Captures

| State | Chromium | Windows |
| --- | --- | --- |
| Conversation heading and quote chip | [browser-title-chip.png](browser-title-chip.png) | [windows-title-chip.png](windows-title-chip.png) |
| Streamed answer with its title | [browser-streamed-title.png](browser-streamed-title.png) | [windows-streamed-title.png](windows-streamed-title.png) |
| 확대 reading column | [browser-zoomed.png](browser-zoomed.png) | [windows-zoomed.png](windows-zoomed.png) |
| 삭제 inline confirmation | [browser-delete-confirm.png](browser-delete-confirm.png) | [windows-delete-confirm.png](windows-delete-confirm.png) |
| After the confirmed delete | [browser-after-delete.png](browser-after-delete.png) | [windows-after-delete.png](windows-after-delete.png) |

## Limits

The Windows host ran a debug build (`video-translate-overlay.exe`,
`429a38c3d46dafcce18c4b00780a1dc52a33215537de77c32d4de5ad1c9ad724`) and the
browser host `vto-web.exe` (`7b57da8ab36abd43abd7f3843e4792d534b9eedf7664d99e9cdca1143fc6d388`),
with the WebView2 child windows enumerated through `watch-stage.ps1`; the
`stage_bounds` value itself is not readable from the page (Tauri's internals
object is not writable), so the hidden and restored native children are the
observation of `stage_bounds: null`. No physical handset was used, and the
mobile drawer behaviour is covered by the Chromium UI tests instead. The
offline suites are the repository gate; the focused checks run for this change
are listed in the task's completion report.
