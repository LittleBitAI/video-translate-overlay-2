# 화면 설계 — video-translate-overlay-2

> 첫 화면은 번역하고 싶은 영상 위에 뜬 오버레이에서 영상감지 버튼을 눌러 자막 작업을 시작하는 화면입니다.

## 첫 화면 S1 `/`

주소 칸에 주소를 넣어 영상을 열고, 영상 위 오버레이에서 영상감지 버튼을 눌러 자막 작업을 시작한 뒤 진행 상태와 자막을 보는 화면

![S1 desktop](shots/S1-desktop.png)
![S1 phone](shots/S1-phone.png)

## Navigation between screens

The three screens share one menu, 영상 (`/`), 보관함 (`/library`) and 설정
(`/preferences`), in the same place on each (`src/ui/Nav.svelte`). From a
768 px window width it is a row of tabs at the left of the top bar; the current
tab is semibold with a blue underline on the bar's edge. Below 768 px it is a
bottom tab bar of three 44 px targets that pads itself by the safe-area inset,
with a blue top bar on the current tab. The current tab carries
`aria-current="page"`. The address field sits in the top bar on `/` only. The
library no longer has its own 영상 열기 link and settings no longer has
← 영상으로; on `/`, 영상 열기 still names the button in a ready notice.

### Desktop and phone workbench

Follow [DESIGN.md](../../DESIGN.md) for Settings and Library mockups 7–10
for the catalog. Use C1, `--surface-1` Library cards and rails, rounded controls, shared
`.vto-btn` variants and 44 px targets. Keep the menu at its shared inset.
The video stage retains its 16:9 ratio and fits the height below its actual
position, including errors and notices. Desktop fitting rechecks after resizes.

### Automatic subtitle sizing

The injected site overlay and the local screen overlay size subtitles from the
visible video image, excluding letterboxing and the portion outside the viewport.
The reading size is 3% of that width, limited to 5.5% of its height, with a 14 px
minimum. A 1920×1080 image therefore uses 57.6 px text instead of the former
26 px injected ceiling. Restoring or resizing the player recalculates the size.
Korean words wrap, explicit newlines remain, and the bottom clearance is 10% of
image height with a 48 px minimum to leave player controls accessible. Cue
selection still uses the player's source clock; sizing never edits subtitles or
their timestamps.

### Playlist recommendations (추천)

People open a playlist to find a useful next lecture based on summaries
they already saved. The playlist's recommendation panel begins with the
44 px 추천 button. The button is disabled when the Gemini key or a stored
summary is missing. Key guidance links to Settings. A run shows 추천하는 중
and continues if the person leaves. When they reopen the playlist, the panel
reads the captured account's stored result and polls while that run is
pending. It discards replies for a retired screen or a different playlist.
A failed run shows its message and 다시 시도 above any earlier cards. A successful run shows the
number of summaries used and skipped, an estimated cost based on reported
queries, and however many videos passed, up to ten.

Cards show the title, channel, subscriber count, duration, grade, reason,
related playlist video, evidence quote, and a linked credential note or
강연자 자격 미확인. The cards stack at narrow widths and use two columns
when the pane has room. 재생목록에 추가 saves the link for later
translation and 숨기기 dismisses it on this device.

Settings holds one key, the Gemini key, in a single full-width section of its
first band: a password field with 저장, a masked saved value, and an inline
confirmation for removal. Search discovery and judging use Gemini.
Verification reads YouTube's public InnerTube replies without a key, so
Settings asks for no YouTube key and the panel never prompts for one. The
cost display uses the $14 per 1,000 reported queries rate plus reported
Gemini token usage.

### Lecture summary (요약)

Below the player, a 강의 요약 section (`src/ui/Summary.svelte`,
`data-feature="video-summary"`) appears once the job the overlay follows is
`ready`, and for a failed job whose subtitles the overlay still plays: a failed
re-make leaves the selected saved version, which P8 serves and P19 summarizes
(the overlay reports this through `onplaying`). A running job, a failed first
translation with no subtitles, an untranslated link opened from the library,
and a page with no job do not show it. Wherever the subtitles play, the
overlay shows the video's cost as P7 reports it (the summary's included),
re-read every second: `자막 준비됨 · …원` for a ready job, and under the
failed re-make's reason a `든 비용 …원` line. The section's width is capped at
48 rem; its heading uses the 20 px pane size and the summary's headings 16 px
semibold. The person chose this placement over a right-hand column on wide
windows and a button on the overlay's status chip, after inspecting the
captures in [the evidence](../evidence/video-summary/README.md). At 1280×720
the player fills the window height, so the section is reached by scrolling.

| State | What shows |
| --- | --- |
| Opening | P19 `GET` for a stored summary, no Gemini call; the section is `aria-busy`. When the answer is `pending` (요약 or 다시 요약 was pressed on a screen since left), the section shows the loading state, even over a stored summary, and asks again every second until the call ends. It then shows the new summary, or the answer's `failure` as the error with 다시 시도 beside any stored summary. A read that gets no answer (a 5xx, or the app unreachable) says nothing about the summary: the section keeps what it shows (checking, or waiting for the call) and asks again a second later |
| None stored | 요약 (primary, 44 px) and a note that Gemini summarizes the title and source subtitles for a few won, added to the video's cost |
| Loading | 요약하는 중 (disabled) and a status line: leaving the screen does not lose the summary; it shows when the video is opened again |
| Summary | The Markdown from P19 drawn as text: `##` lines as headings, `-` lines as list items, other lines as paragraphs, never as HTML. Then 요약 비용 and 다시 요약 (outlined), which asks with `again` |
| Error | A yellow-bordered alert with the API's message (or the settings wording without a key) and 다시 시도, which repeats the failed request. The section then reads P19 `GET` again, so an earlier summary stays shown with its 요약 비용 including the refused, still billed reply |

The section keeps a request generation: a reply for a section that was left
or that has asked again is dropped without touching its state. The backend
has stored it, so the next opening reads it. Account changes retire the whole
watch view as before.

## 기능을 둔 자리

| 기능 | 주인이 고른 칸 | 놓인 화면 |
| --- | --- | --- |
| 주소 넣어 영상 사이트 열기 (`open-site`) | 늘 쓴다 | S1 |
| 영상감지 버튼 누르기 (`detect-video`) | 늘 쓴다 | S1 |
| 진행 상태와 비용 보기 (`job-progress`) | 늘 쓴다 | S1 |
| 자막 보기 (`watch-subtitles`) | 늘 쓴다 | S1 |
| 강의 요약 (`video-summary`) | 가끔 쓴다 | S1, below the player |
| 개인키 넣기 (`set-api-key`) | 가끔 쓴다 | S2 |
| 개인키 지우기 (`delete-api-key`) | 드물게 쓴다 | S2 |
| 유튜브 로그아웃 (`youtube-logout`) | 드물게 쓴다 | S2 |

## 다른 화면

### S3 `/library` — find saved translations and manually select topic videos

People come here to reopen a translated lecture or to go through a topic
playlist; activating a playlist shows its videos at once. The screen uses the
approved C1 palette and existing type/spacing tokens in `DESIGN.md`.

| Window | Layout |
| --- | --- |
| 768 px and wider | A 272 px rail with the list count, covers, names, active inset bar and library totals. The adjacent toolbar has the list title, icon search, primary 추가 and ghost 편집. |
| Below 768 px | Place the two actions above search. Horizontal playlist buttons switch the catalog below them. Edit mode lists playlists vertically for reordering. |

전체 영상 opens by default. A single result gets a horizontal card up to
980 px wide, stacked on phones. Multiple videos use the pane width with
16 px grid gaps. Each opens through P1 and shows a 16:9 thumbnail, duration
when known, two-line title, host and status pills. Use the first video as the
playlist cover. A failed YouTube image or another site gets a host tile.

Playlist tabs jump to the compact saved strip and recommendations with
thumbnail grade overlays. 편집 pairs ordered entries with a right-hand
playlist inspector. At 1220 px and below the inspector follows the entries.
Each entry shows its address, the saved-version selector when applicable,
and removal and deletion actions. Use drag handles or labeled 위로 / 아래로
buttons on playlists and entries. A drop sends one P11 move. The inspector
holds rename and playlist deletion. 완료 returns to browsing.

추가 opens a panel naming the destination. Pair the saved-video picker,
link, optional title and cost note with the new playlist form. Stack the
forms at 1220 px and below. Creating a playlist selects it.

Loading has a status announcement; failed reads show the error and a retry;
an empty library explains translation and playlist links; empty playlists and
empty searches give distinct guidance. Errors never masquerade as an empty list.
A refresh after a change keeps the shown library and scroll position until it
answers; the loading state appears only before the first answer and after an
account change.
Permanent video deletion uses a focused inline confirmation naming the video,
the data removed, and possible future API costs. Playlist deletion explains that
saved translations remain. Processing videos disable deletion; failed file
cleanup keeps a retryable row and hides subtitles.

Requests use screen generations to drop late results after navigation or refresh.
Native deletion invalidates open views; browser tabs use BroadcastChannel. Saved
playback views also poll availability and clear stale cues on deletion. Source
links open through P1, so selecting an untranslated entry never starts P6.

The native site overlay reads saved playback position once per mounted player
and may seek once after metadata is ready and an advertisement ends. User input
or an earlier seek cancels a delayed resume. It saves actual position through
existing P7 modes and never applies later remote position updates to playback
already controlled on this device. It does not start, pause or change speed.

Videos with multiple retained completed responses count them on the card and
show a native saved-version select control in edit mode. It names the current
response and orders recent selection or completion first. Selection is disabled during processing/deletion; the user
reopens the video to use that response. It does not start a paid translation.

### S2 `/preferences` — 개인키를 넣거나 지우고 유튜브 로그아웃을 하는 설정 화면

Place 설정 and 개인키는 이 기기에만 보관됩니다. above a flat page without
an index rail or card frames. Use 1 px `--border` hairlines between API 키 관리,
계정 및 동기화 and 앱 정보. At 960 px and wider a vertical hairline divides
the paired key forms and the paired account sections into equal columns.
Keep live key chips beside their headings. Show metadata and status as plain
text. Below 960 px use a single stack with horizontal dividers. Below 768 px
stack fields and actions. Confirm key removal and logout inline.

Keep update status, the prominent 업데이트 확인 action and the privacy footer
in the final full-width band. At 1280×720 and larger, all five resting
sections fit without scrolling in both empty and signed-in states with
saved keys. Keep 44 px targets and allow errors and confirmations to expand.

The development build's Google app account section is separate from Gemini
credentials and YouTube sign-in. It shows account identity and native connection
recovery, confirms sign-out, and preserves local libraries. A 44 px privacy
control in the secondary footer is available before sign-in: native P18 opens only the published policy
in the external browser, while HTTP screens use a normal HTTPS link. Opening it
does not change the selected account or last-opened video. Failures remain
retryable without exposing platform diagnostics.

On Gemini Save, `key_rejected` keeps the wording “쓸 수 없는 개인키입니다”,
and `gemini_unreachable` or status 0 keeps “지금은 확인할 수 없습니다. 잠시 뒤에
다시 눌러 주세요”. `bad_key`, `key_restricted`, `model_unavailable` and
`rate_limited` display the backend's Korean message below the field. Every
failure keeps the entered value for correction or retry. P4 now distinguishes
403 restriction/model-access errors and 429 rate limits alongside 400, 401
and 503.

S1's local and injected overlays distinguish E2 `quota_exceeded` (check the
Gemini quota before retrying) and `translation_rejected` (Google refused the
request; check model access and the request). `translate_failed` keeps the
“번역하지 못했습니다.” prefix without blaming only the network. A failed
remake continues playing the previously saved subtitles.

## 색 배합 (하나를 고른다)

| id | 이름 | primary | surface | text | accent |
| --- | --- | --- | --- | --- | --- |
| C1 (고름) | 먹색 극장 | `#4f8cff` | `#111418` | `#f2f4f7` | `#ffd24a` |
| C2 | 종이와 잉크 | `#1f5fbf` | `#ffffff` | `#1b1f24` | `#c2410c` |
| C3 | 숲속 칠판 | `#2f9e6e` | `#0f1a17` | `#e9f2ee` | `#f2c14e` |

<details><summary>화면마다의 상태, 백엔드 리뷰</summary>

- **S1.states** 비었을 때: 아직 연 영상이 없으면 주소 칸과 "영상 주소를 넣으면 여기에서 열립니다"라는 안내만 보인다. 영상을 열었는데 자막이 없으면 오버레이에 영상감지 버튼만 떠 있다. / 불러오는 중: 영상감지 버튼을 누르면 오버레이에 진행 상태가 뜬다. 내려받는 중, write 중, 번역 중 가운데 지금 단계와 퍼센트, 지금까지 든 비용이 1초마다 새로 보이고 자막은 아직 뜨지 않는다. / 오류: 개인키가 없으면 개인키를 넣으라는 안내와 설정으로 가는 버튼이, 내려받을 수 없는 영상이면 그 까닭이, 다른 영상의 작업이 돌고 있으면 그 작업이 끝난 뒤 다시 누르라는 안내가 오버레이에 뜬다. 작업이 도중에 멈추면 까닭(말소리 없음, 개인키 거절, 번역 실패. 비용 한도는 예전 작업에만 남아 있다)과 영상감지 버튼이 다시 보인다. 열 수 없는 주소는 주소 칸 아래에 알린다. / 찼을 때: 자막이 준비된 영상을 틀면 영상 아래쪽에 한국어 자막이 재생 위치에 맞춰 뜨고, 오버레이 구석에 "자막 준비됨"과 든 비용이 작게 남는다. 광고가 나오는 동안에는 자막이 숨었다가 본편이 이어지면 다시 뜬다.
- **S2.states** 비었을 때: 개인키를 넣지 않았으면 개인키 칸이 비어 있고 "개인키를 넣어야 영상감지 버튼이 작업을 시작합니다"라는 안내가 보인다. 개인키 지우기 버튼은 흐리게 꺼져 있다. / 불러오는 중: 저장을 누르면 Gemini에 개인키를 확인하는 동안 저장 버튼이 "확인하는 중"으로 바뀌고 다시 눌리지 않는다. / 오류: Gemini가 개인키를 받아 주지 않으면 칸 아래에 "쓸 수 없는 개인키입니다"가, 확인할 곳에 닿지 않으면 "지금은 확인할 수 없습니다. 잠시 뒤에 다시 눌러 주세요"가 뜨고 넣은 값은 그대로 남는다. / 찼을 때: 개인키가 끝 네 글자만 남기고 가려져 보이고, 번역 모듈 이름과 개인키 지우기 버튼, 유튜브 로그아웃 버튼이 보인다. 지우기와 로그아웃은 누르면 한 번 더 묻는다.

- 백엔드 리뷰: approve (`68dc268e4d50`), 발견 0개

</details>
