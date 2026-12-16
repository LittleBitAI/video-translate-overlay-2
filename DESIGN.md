---
colors:
  primary: '#4f8cff'
  surface: '#111418'
  surface-1: '#161b22'
  surface-2: '#1d242e'
  surface-3: '#252e3b'
  primary-text: '#9ec0ff'
  ink-2: '#c5cdd9'
  ink-3: '#9aa5b5'
  text: '#f2f4f7'
  accent: '#ffd24a'
typography:
  family: Pretendard Variable, Pretendard, Noto Sans KR, Apple SD Gothic Neo, Malgun Gothic, system-ui, sans-serif
  sizes: [12, 13, 14, 15, 16, 17, 18, 19, 20, 22, 24, 28]
spacing: [4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 26, 28, 32]
rounded: [8, 10, 14, 16]
components: [shared-menu, address-bar, playlist-rail, video-card, section-tabs, edit-mode, add-panel, settings-section, confirmation]
---

# Study workbench

People return to Library to reopen a lecture with saved subtitles or choose a
topic playlist. They visit Settings to manage keys, accounts and updates.
Use Library mockups 7–10 from run `161291a6-da97-45eb-8e77-1590a9b6f47b`
with their 1920 and 375 px captures. The Settings layout below supersedes
`2-preferences.html`.
Keep 44 px targets and use wide screens for more than one video per row.

## Shared language

Use the C1 charcoal canvas, `--surface-1` for rails and outlined cards,
`--surface-2` for raised controls and hover, and the canvas for inset
metadata. Use `--border` and `--border-strong` to separate levels. Fields
and shared `.vto-btn` actions use 10 px corners, cards 14 or 16 px. Reserve
solid blue for primary actions. Blue tints mark selection and saved states.
Yellow calls attention to processing, errors and destructive actions.

Use 24 px page headings, 19–20 px card and pane headings, 16–18 px catalog
titles, up to 22 px for a single lecture, 15 px controls and 12–14 px
metadata. Keep phone input text at 16 px. Allow Korean text to wrap and
long addresses to fit without pushing controls off screen.

영상, 보관함 and 설정 share the same navigation with `aria-current="page"`.
The desktop top bar becomes fixed bottom tabs below 768 px. Reserve the
safe area once, with 16 px between content and tabs at the end of the page.
The address field belongs to Watch alone. Keep its left-aligned 16:9 stage
within the width and height available below the menu.

## Library

At 768 px and up, dock a 272 px playlist rail beside the full-width pane.
Keep the rail and its contents inside that track even when the toolbar wraps.
The count or edit badge shares the title row. The optional Google email
truncates on a separate line across the rail, with the full address on hover.
Show a list count beside the title, covers and counts for each list, a blue
inset bar on the current list and video and subtitle totals at the bottom.
Below 768 px use horizontal playlist buttons above the selected catalog.
Keep one list current and show its first video immediately on selection.

Place search with its icon beside primary 추가 and ghost 편집. On phones,
put the actions above search. A single result has a horizontal card up to
980 px wide, stacked on phones. Multiple results fill an adaptive grid with
16 px gaps. Keep 16:9 thumbnails, host and status pills, two-line titles
and known duration. Use the YouTube ID for artwork and a host tile with
a play mark for other sites or failed images. A playlist uses its first cover.

Playlist section tabs lead to compact saved videos and recommendations.
Keep the grade on the thumbnail and use two recommendation columns when
space permits. Edit mode pairs ordered entries with a right-hand playlist
inspector. Drag moves several positions in one request. Labeled 위로 and
아래로 move one position by keyboard or touch. The add panel names the
target and pairs saved-video selection and link entry with playlist creation.
Stack the inspector and add forms below their companion content at narrow widths.

## Settings

Put 설정 and the device-only key note above three full-width bands on the
canvas. Separate them with 1 px `--border` hairlines. Omit the index rail,
card frames and inset boxes around metadata and account status.
At 960 px and up, divide equal columns with a vertical hairline. Put the
Gemini key alone across the first band, then pair the YouTube session and the
Google app account. Keep a live status chip beside the key heading. Finish
with update status, a prominent 업데이트 확인 button and the privacy footer in
one band. Below 960 px stack sections with horizontal hairlines. Below 768 px
stack fields and actions too. At 1280×720 and larger all four resting
sections fit without scrolling, with or without a saved key and a signed-in
account. Allow inline errors and confirmations to expand the page naturally.

## Ownership and recovery

Signed-out library requests select the original device database; Google sign-in
selects a separate account-owned local database. An explicit import confirmation
copies completed device data while preserving the original. Each screen captures
its account and screen generations and ignores a response from an older generation
or retired screen. Mutation authorization is
separate from rendering: a retired screen may finish an authorized backend
mutation, but cannot publish its result into the replacement screen. A mutation
is followed by a fresh read; failed refreshes remain visible errors.

Deletion uses an inline confirmation naming the video and warning about permanent
data removal and future translation costs. Failed cleanup hides subtitles and
keeps a retry action. Playback views recheck saved availability, discard older
subtitle responses, and clear cues after deletion. Untranslated links can be
organized and opened without creating a translation job.

Several completed responses are counted on the card's status line and appear in
one native saved-version selector in edit mode, using the existing input
styling and 44 px target. Selecting a response preserves its
cue times and cost and requires reopening the video. Initial playback may resume
once at the saved position; user input cancels delayed resume and later remote
position changes never move a player already controlled here.

People use the Google account section in `/preferences` to choose the identity
for the local-network connection, separately from YouTube and Gemini.
It uses the same approved palette, section spacing, type hierarchy and 44 px
controls. Show the verified email, progress, cancellation and recovery inline;
confirm sign-out and preserve existing saved data. A signed-in identity alone
must not appear as an established sync connection. Account responses must match
the captured account generation as well as the screen generation.

Keep a 44 px privacy-policy control in the Settings footer, available
before sign-in. Its native action opens only the published policy in the
platform browser and shows a retryable error without changing account state.

Public app-information pages have two reading tasks: understand the app and
Google identity use on the homepage, and read the complete data practices on
the privacy page. They reuse C1 and the 14/16/20/28 px type scale. A 70ch reading
column, wrapping navigation, 44 px navigation targets and normal document flow
serve both phone and desktop. They have no forms, scripts or account dashboard.

## Overview site

`overview.html`, `overview/guide.html` and `overview/install.html` are the
Korean introduction. Its reader has found the repository and wants to decide
whether to install. Success means one of the two download buttons in the first
screen, or the install page.

- Order of the intro page: claim and downloads with the Windows library capture,
  the four steps behind 영상감지, three measured numbers with their source, the
  library (text beside the Android library capture), PC and phone sharing
  (conditions as a check list, then the Windows and Android player captures of
  the same synced subtitle), what does not work yet as plain sentences, and the
  two download buttons again. Each heading states a user outcome, not a
  development story. No build log: version history lives in GitHub Releases.
- Copy must agree with its capture. When a capture shows `자막 없음`, the text
  explains that state instead of claiming saved subtitles. Body text does not
  narrate what the capture already shows, and a caption does not repeat the
  body. A number appears once in the stats and is not restated below.
- Voice is 합니다체, short sentences, app terms exactly as on screen. App
  button and menu names use the `.ui` chip (sans, 600), never `code`, because
  they are screen words, not code.
- Colour stays the app's blue, chosen by the user on 2026-11-17 over a subtitle
  amber and an ink-only option: `#2c66cc` on the light `#f5f4f1` ground (4.9:1)
  and `#4f8cff` on the dark `#14161a` ground (5.6:1). It marks big numbers,
  step numbers and links, so the page reads as the same product as the captures.
- Type levels: serif display h1, serif h2, serif stat number, sans lead,
  sans body, sans item title (17px, 650), sans caption, mono date and label.
  One level carries one meaning.
- Layout: one four-column grid (`--cols`, one `--gap`) for all three pages.
  Every block starts on one of its four lines; no section invents its own
  split. Reading text spans two columns (`--half`), a portrait phone capture
  takes one column (the third beside text), a landscape capture takes two or
  three. The four steps take one column each. Two sections are the exception,
  chosen by the user on 2026-11-17: the three numbers fill the page in three
  equal columns with the measurement source as one line below them, and the
  library section below uses the same three columns, text across the first
  two and the 16rem phone capture starting on the third (the 41분 line). Below
  960px every grid becomes one column; below 600px the download buttons go
  full width. Check in a browser: at 1440 and 1100px every grid child's left
  edge is on a column line of its grid, and nothing overflows at 1440 or 400px.
- Only real captures are used, uncropped and at their own aspect ratio. A
  portrait phone screen is never cut into a landscape strip. Nothing is drawn
  to look like the app.
