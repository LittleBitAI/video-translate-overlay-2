# 백엔드 설계 — video-translate-overlay-2

> 외국어로 된 영상을 한국어로 실시간 번역 해주는 앱을 만들고 싶어.
(유튜브가 그런곳에 오버레이를 씌우는 형식으로.)

이때, 모바일용으로도 잘 되어야해. 그래서 rust를 기반으로 웹 프레임 워크를 구상해줘야해.(각종 최적화 때문)

번역 모듈은 gemini-3.1-flash-lite를 기본으로 쓰고, 비용절감을 해야해.

그리고 오디오에 입력되는 외국어를 토대로 자체 모델로 write시키고, 그것을 번역하는 구조야.
이때, 밀림 현상이 있어서는 안돼.

굳이 이렇게 하는 이유는, gemini에도 자막을 바로 한국어로 변환하는게 있는데, 너무 비싸.
그래서 1시간에 1000원 내외로 싸면서도 좋은 번역을 하는것이야.

즉, 구조는 다음과 같아.
- 사용자가 번역하고 싶은 오버레이에서 영상감지 버튼을 누름.
- 영상을 자동으로 다운 받고(오디오 형식으로), 그 목소리를 감지하여 write를 함
- 그걸 토대로 자막을 맞춤.
- 사용자한테 알림

이때 영상 감지를 한 이후에는(영상을 다운 받고 난 다음에는) 유저는 바탕화면에 나가거나 백그라운드에서도 너가 만들어야함.

일단 구체적인 용도로는 딥러닝이나 그런 기술 강연/강의를 간편하게 자막으로 보는 기능이야.(유튜브 자막은 너무 비정확해.)

후에 확장으로는, qwen같은 걸로 화자의 목소리를 내가 원하는 목소리(내 최애의 목소리)로 강연을 들어서, 딴짓하면서 강의 듣기 좋게 하는거야.(왜 이런 아이디어가 나왔냐하면, 대부분 강의는 너무 지루해. 그래서 내가 좋아하는 최애의 목소리로 강의를 들으면 더 집중이 잘되지 않을까? 하는 아이디어에서 착안된거야.)

참고로 테스트 핸드폰 기종은 갤럭시 s21 울트라야.

외국어로 된 딥러닝·기술 강연/강의 영상을 한국어 자막으로 보여 주는 실시간 번역 앱을 만듭니다. 유튜브 같은 곳에 씌운 오버레이에서 영상감지 버튼을 누르면 영상을 오디오로 내려받아 자체 모델이 목소리를 write하고, gemini-3.1-flash-lite가 그 글을 번역해 밀림 현상 없이 자막을 맞춘 뒤 알림을 보냅니다. Rust 기반 웹 프레임워크로 짜서 모바일(테스트 기종 갤럭시 S21 울트라)에서도 잘 돌고, 영상감지 뒤에는 바탕화면으로 나가거나 백그라운드에 있어도 작업이 이어지며, 비용은 1시간에 1000원 내외로 맞춥니다.

## 스택

요구 대화에서 고른 것이다. 바꾸려면 새 실행을 시작한다.

| 부분 | 고른 것 | 이유 |
| --- | --- | --- |
| 백엔드 | Rust + Tauri 2 (Cargo) | 주인이 최적화를 이유로 Rust 기반을 요구했고, 같은 Rust 코드로 안드로이드 앱과 윈도우 앱을 함께 만들 수 있습니다. |
| 프런트엔드 | Svelte + Vite | Tauri 앱 화면을 웹 기술로 짜며, 묶음이 작아 휴대폰에서 가볍게 뜹니다. |
| 스타일 | Tailwind CSS | 휴대폰과 PC 화면 크기에 맞춘 배치를 한 벌로 다룹니다. |
| 데이터 저장 | SQLite (기기 안 파일) | 서버가 없으므로 자막과 작업 상태를 앱을 깐 기기에 둡니다. |
| 테스트 | cargo-nextest + Vitest | 둘 다 JUnit XML 보고서를 쓰고, Rust 쪽 계약 테스트와 화면 테스트를 각각 맡습니다. |
| 배포 | GitHub Releases에 안드로이드 APK와 윈도우 설치 파일 | 주인이 서버 배포가 아닌 앱 형식으로 뿌린다고 답했습니다. |

## 에이전트가 정한 가정

- A1 설계에 적은 method와 path는 Tauri 명령의 계약을 적는 표기이고, 실제로는 포트를 열지 않고 앱 안에서만 부른다. 방문한 사이트 페이지에 얹힌 오버레이에는 P6, P7, P8만 열어 준다. 개인키는 SQLite가 아닌 기기의 보안 저장소(윈도우 자격 증명 관리자, 안드로이드 Keystore)에 둔다. — 이유: 포트를 열면 같은 기기의 다른 프로그램이 명령을 부를 수 있다. 오버레이는 남의 사이트 페이지 안에서 도는 스크립트라서, 그 사이트가 개인키를 읽거나 바꿀 길을 막아야 한다. / 버린 안: 기기 안에 HTTP 서버를 띄우는 방법, 개인키를 SQLite 파일에 그대로 적는 방법.
  - Added with the frontend: the app itself still opens no port. `vto-web` (`src-tauri/src/web.rs`) is a separate program that serves the same screens and commands over HTTP on one port, for running them in a browser and for the screen checks. It listens on 127.0.0.1 only, answers only requests whose `Host` names it (no DNS rebinding) and refuses any request a browser sends from another origin, so no site can reach the key. It keeps its data in its own folder and its key in Credential Manager under a name tied to that folder.
- A2 최애의 목소리(R10)는 이번에 만들지 않는다. 설정 조회가 이 기능이 꺼져 있다고 알려 주는 데까지만 두고, 목소리를 고르거나 만드는 명령은 넣지 않는다. — 이유: R10은 후에 확장으로 미뤄 둔 항목인데 시나리오로 잡혀 있어, 맡을 엔드포인트와 테스트가 있어야 설계가 통과한다. 꺼져 있다는 사실을 확인하는 데서 그치면 범위 밖 기능을 들이지 않는다. / 버린 안: 목소리 합성 명령을 미리 만들어 두는 방법. 이번 범위에 없는 기능이 들어온다.
- A3 유튜브는 앱 브라우저 세션으로 플레이어 API를 요청해 받은 서명된 오디오 주소를 Rust 코어에 넘긴다. 주소가 없으면 Rust 추출기를 사용한다. Rust는 주소·리디렉션·DRM·실제 오디오를 검사한 뒤 내려받는다. 그 밖의 사이트는 오버레이가 페이지에서 잡아낸 미디어 주소가 직접 파일이거나 HLS 목록일 때만 받는다. DASH나 DRM이 걸린 영상, 라이브 방송은 내려받을 수 없는 영상으로 보고 R20의 안내를 띄운다. 받은 오디오는 write가 끝나면 지운다. — 이유: 익명 네이티브 플레이어 요청이 봇 확인에 막히므로 실제 재생 화면의 세션을 사용한다. 다운로드부터 처리는 Rust와 Android 서비스가 맡아 페이지가 닫혀도 이어간다. 안드로이드 APK에 Python이나 ffmpeg 실행 파일을 추가하지 않는다. 유튜브가 방식을 바꾸거나 요청을 차단하면 R20으로 안내한다. / 버린 안: yt-dlp 실행 파일을 함께 넣는 방법, 내려받기만 맡는 서버를 따로 두는 방법.
  - Revised with [playlist recommendations](#playlist-recommendations-p22): recommendation candidates are checked on the device with unauthenticated InnerTube requests and no API key; no separate metadata server is added either.
- A4 자체 모델은 whisper.cpp로 돌린다. Android 0.1.4는 다국어 `base q5_1` 약 60MB, PC는 `large-v3-turbo q5_0` 약 574MB를 사용한다. APK에 넣지 않고 첫 작업 때 내려받아 SHA-256을 확인한다. Android는 greedy 후보 1개·온도 재시도 없음·최대 4개 스레드를 사용하고, 구간 사이 계산 버퍼를 재사용한다. 언어는 작업 첫 구간에서 감지하며 이전 작업의 텍스트는 사용하지 않는다. 목소리 감지 구간과 저장된 구간 번호를 유지해 기존 작업도 이어간다. 기기에서는 한 번에 한 작업만 돌린다. — 이유: 정확도를 우선해 큰 모델을 골랐으나 사용자가 갤럭시 S21에서 15분 영상의 받아쓰기에 30분이 지나도 42%라고 보고해 모바일 최적화를 요청했다. 같은 기술 음성으로 base·small·large와 Flash Attention을 비교한 뒤 모바일 연산량을 줄였다. 작은 모델의 인식 정확도 하락 가능성은 남는다. S21 실기기 속도·발열은 측정하지 않았다. / 버린 안: 모바일에서도 큰 모델·beam 5개를 기본 사용, 검증하지 않은 GPU·NPU나 고급 ARM 명령어 강제 활성화, 모델을 APK에 묶는 방법, 작업을 줄 세우는 방법.
  - Revised with [transcription speed](transcription-speed.md): the Android engine is now built for ARMv8.2 dot product and half precision (`armv8.2-a+dotprod+fp16`). The S21+ measurements showed it 29 % faster on the big cores and 15 % faster on the little cores, with no loss of accuracy against the large reference. A phone without these instructions stops the job before the model loads, with `unsupported_cpu`. The model, greedy decoding and four threads are unchanged. New jobs pack speech into windows of up to 30 s, which overlap only where a cut must cross speech (plan 2). Jobs created before keep plan 1. Flash attention measured slower on every core type and stays off; GPU and NPU backends stay unused. A window whose text loops (a unit repeated more than 8 times in a row) is decoded once more with whisper's temperature fallback; a loop that remains is cut to 8 repeats.
- A5 작업은 화면과 떨어진 백그라운드 작업으로 돈다. 안드로이드에서는 진행 중 알림을 띄운 포그라운드 서비스로 돌리고, 윈도우에서는 창을 내려도 그대로 돈다. 단계와 write한 조각을 그때그때 SQLite에 적어, 프로세스가 꺼져도 다음에 켤 때 적어 둔 곳부터 이어 한다. — 이유: 안드로이드는 화면에서 벗어난 앱의 긴 작업을 곧 멈춘다. 휴대폰에서는 한 시간짜리 강의에 수십 분이 넘게 걸리므로, 중간에 끊겨도 처음부터 다시 하지 않아야 한다. / 버린 안: 앱 안 화면의 스크립트에서 작업을 돌리는 방법, 끊기면 처음부터 다시 하는 방법.
- A6 번역은 조각 하나씩 번호와 함께 보내고 같은 번호로 한국어를 돌려받는다. 시각은 Gemini에 보내지 않는다. 첫머리에 글 전체에서 용어표를 한 번 뽑아 모든 요청에 싣는다. 응답 번호가 빠지거나 중복·추가되면 저장하지 않는다. 비용은 Gemini가 응답에 적어 준 사용량에 앱에 적어 둔 단가와 환율을 곱해 셈하고, 영상 길이 1시간당 1000원을 넘으면 번역을 멈춘다. 다시 번역해도 앞서 쓴 비용을 유지한다. — 이유: 40개 묶음에서는 실제 Gemini가 문장을 합치거나 인접 조각 내용을 옮겼고, 시각을 바꾸지 않아도 번역 내용이 먼저 표시됐다. 요청마다 원문을 분리해 다른 조각 내용을 섞을 수 없게 한다. 같은 용어표로 일관성을 유지한다. / 버린 안: 40개 묶음과 지시문만으로 경계를 지키는 방법, 사용자가 매번 자막 시간을 수동 보정하는 방법.
  - Revised with [transcription speed](transcription-speed.md): still one cue per request, with the glossary and the cue before it as context, but up to eight requests wait for replies at once (within the job's cost limit until that was removed, below). A reply stops at 4,096 output tokens, so it always comes back with the usage that is billed.
  - Revised with [sentence cues](../evidence/sentence-cues/README.md): a cue is now one sentence, or one part of a sentence longer than two subtitle lines (cut at a comma, before a conjunction, or at the longest pause). The cues are rebuilt from the word times written by the speech model. One request now carries one whole sentence: all of its parts, numbered, never a part of the next sentence. The Korean comes back in the same parts under the same numbers. Content can move only between the parts of one sentence, never across sentences. A sentence with a comma, `;` or `:`, or its own end mark, goes whole, all its parts in one request, up to 2,000 English characters, where it is ended (decided by the person on 2026-11-19; a reply holds at most 4,096 output tokens, and the eight videos' Korean took about 0.74 output tokens per English character, so a 2,000-character request is about 1,500 tokens). Only a bare stretch, one that reaches a 3-second pause or the end of the speech with no such punctuation and no end mark, is ended at about three cue lengths (210 English characters). No request holds more than 2,000 characters, also where the grouping is rebuilt from saved cues. A question or exclamation mark ends a sentence unless it closes a quotation that carries on in lower case; a period ends one even before lower case, except after an abbreviation; after an ellipsis, `etc.` or an initialism (`U.S.`, `a.m.`) a lower-case word always carries the sentence on (decided by the person on 2026-11-19), so a new sentence that follows one in lower case without its own capital, as in "built in the U.S. the software was written in Canada", stays in the sentence before: an accepted limit. A word that ends no later than the word before it stays in that word's sentence, so a sentence end it made is still in the saved cues; only at the end of the audio is such a word dropped. A reply with a part missing, extra or repeated is not saved, and the sentence is asked again whole; it is never sent one part at a time. If three passes in a row save nothing, the job stops with `translate_failed`, and a re-translation asks again for what is left. Which cues make one sentence is a function of the saved cues alone: every translation (the first, a re-translation, a version selected again or received, which carries no grouping) rebuilds it by running the cues' words through the same sentence ends, each word at its cue's time, so all of them ask the same sentences. A cue holding a sentence end before its last word closes its sentence. The writer's own grouping is not kept, as it can differ from the rebuilt one where words had their own times (review round 4); on the eight saved versions the rebuild asks some long comma sentences in one request of up to 22 parts, 967 characters and 64 s. The sentence before goes along as read-only context. The glossary request also returns suspected mishearings (`realu` → ReLU). They are stored with the glossary, marked with a digest of the transcript they were found in, and carried in every request. They are used only while the cues hold that transcript. A saved version does not carry its mishearings either. When a version is selected or received, here or by a build that does not know them, its next translation finds its own with one glossary request, keeping the version's terms. Fillers, false starts and immediate repeats are left out of the Korean only; the saved English keeps them as heard. On PC, the video title is given to the speech model as a hint. The phone does not get it.
  - Revised at the person's request (2026-11-19): cost no longer stops translation. Every call is still metered from Gemini's reported usage at the price and rate in `gemini.rs`, added to the job's `cost_krw`, and a re-translation still starts from what the video spent before; but no job fails with `cost_limit`, and a re-translation is never refused for cost. `cost_limit` remains a valid `failure_reason` only on jobs from before this change. The eight re-made lectures cost 290–410 KRW per hour of video.
- A7 광고인지는 오버레이가 가려낸다. 지금 재생되는 영상의 길이가 저장해 둔 본편 길이와 다르거나 유튜브 재생 화면에 광고 표시가 붙어 있으면 광고로 보고 자막을 숨긴다. 서버는 본편 시각으로 적은 자막과 본편 길이만 준다. — 이유: 광고는 재생할 때마다 달라서 서버가 미리 알 수 없다. 자막 시각을 본편에만 묶어 두면 광고가 몇 번 끼어들어도 어긋나지 않는다. / 버린 안: 광고를 건너뛰거나 막는 방법(R18이 하지 않는다고 정했다), 광고 길이만큼 자막 시각을 미는 방법.

## 나중에 되돌리기 어려운 것

- 저장 키: `Video.video_key`, `Job.id`, `Cue.video_key`, `Cue.seq`, `Setting.id` (저장소: SQLite (기기 안 파일))
- App identity: Google OpenID Connect for the LAN account; YouTube login remains a separate browser session.
- 공개 저장소다: 코드와 설계 문서가 모두에게 보인다

## 데이터와 API

### Gemini key checks, translation failures and diagnostics

P4 strips surrounding whitespace and quotes, and removes U+FEFF,
U+200B–U+200D, U+2060 and U+00AD before validating the key shape. It still
checks the default model with Google before storing the key. Bounded error
bodies supply Google's `error.status`, `error.message` and
`error.details[].reason`. Errors are `400 bad_key`, `401 key_rejected`,
`403 key_restricted` (API, referrer, IP or project restrictions, including
SERVICE_DISABLED/PERMISSION_DENIED), `403 model_unavailable` (model lookup
returned 404), `429 rate_limited` and `503 gemini_unreachable`. Responses use
Korean messages without echoing credentials.

E2 `failure_reason` additionally allows `quota_exceeded` for a zero or daily
quota, or eight consecutive 429 replies across all sentence workers, and `translation_rejected` for
non-key 400/404 replies. These failures stop the job without discarding saved
subtitles; remake continuation can resume their untranslated sentences.
Key refusal stays `key_rejected`; transport, 5xx, glossary and stalled-pass
failures stay `translate_failed`. P7's response keys do not change. Detailed
provider errors belong in diagnostics, not additional response fields.

Successful translation runs keep eight requests in flight. Retryable 429s
reduce a shared gate from 8 to 4 to 2 to 1 and delay all new calls by
Retry-After or shared exponential backoff, clamped to 1–60 seconds. Replies
from one dispatch wave cause one step-down and backoff increase. A successful
reply resets the consecutive-429 count; success after the cooldown also resets
the exponential backoff. Outstanding requests reserve the remaining shared
eight-reply budget so late responses cannot cause extra retries. Request permits release their slots on every exit;
panics and storage errors stop and wake both admission and retry waiters. Windows
requests reuse one process-wide thread-safe WinHTTP session. Sentence grouping,
cue times, model selection and cost metering remain unchanged.

All three hosts initialize timestamped `vto::log` output in
`data_dir/diagnostics.log`, rotating at 512 KiB to one `diagnostics.log.1`
backup. Redaction precedes both file and stderr output, removing
`AIza[A-Za-z0-9_-]{10,}` and `x-goog-api-key` values. Gemini key checks,
generation and the worker record sanitized HTTP status, Google status/reason
and transport/WinHTTP codes. Error bodies are bounded to 64 KiB and individual
log messages to 16 KiB.

### Local library and playlists

The Google-account LAN extension changes A1's earlier no-listener assumption:
the signed-in native Windows app now owns a restricted private-interface mutual
TLS listener and anonymous DNS-SD discovery. Android discovers it automatically
on the same reachable network. No cloud sync service or internet-facing listener
is introduced. Account libraries, sealed thirty-day device enrollment, bounded
transfer operations, lifecycle ownership and observed physical-device acceptance
are specified in [local-network synchronization](local-network-sync.md).

Signed-out requests select the original database; signed-in and expired sessions
retain their own local account library. Copying the unowned library requires
explicit confirmation. Existing P7 now also accepts bounded playback get/set
modes, with a captured account generation. It never changes subtitles or costs;
P11 playlist, import, saved-version and deletion actions remain local-screen only.
Opening a saved native player may seek once to its saved position; user control
cancels a delayed resume. Later remote position updates never seek that player.

P10 (`get_library`, `GET /library/data`) reads existing video/job/cue rows without
backfill or retranscription. P11 (`library_action`, `POST /library/data`) handles
playlist CRUD, reorder by any number of places in one transaction, membership changes, and confirmed video deletion.
Both are restricted to the app's own screens. Site overlays retain only P6–P8.
`docs/design/api.yaml` defines the action bodies and errors.

Additive SQLite tables are `playlist(id,name,position)`,
`playlist_entry(playlist_id,video_key,position)` with one membership per pair,
and `deleted_video(video_key,token,complete)`. Playlist entries may reference a
video with duration zero and no job: it is a link awaiting explicit translation.
Existing completed rows are listed in place, keeping every cue and cost intact.
Each library mutation owns a separate SQLite connection and transaction.

Deletion shares the create-job lock, rejects an active job for that video, and
requires its exact title and `confirmed=true`. A durable deletion marker first
hides saved data and blocks stale job/retranslation requests. All files prefixed
by that video's job IDs in the managed `audio/` folder, including HLS section
indexes, are removed before one transaction removes pending translation drafts,
memberships, cues, jobs, glossary/video row, and that video's last-opened pointer.
Cleanup failures keep the marker and metadata for an explicit retry; unrelated
data and playlists stay. A complete marker keeps only the video key and a random
token, so old notification job IDs can no longer resolve a video.

P6, P7, and P8 return `410 video_deleted` while marked. Only a completed marker's
response contains `deletion_token`. A fresh explicit translation confirmation
passes it to P6; a stale request without that token is refused. Normal media,
API-key, duration, and cost safeguards still apply. Opening a link does not clear
the marker or start translation. Native invalidation and screen generations drop
late subtitle responses; visible saved overlays also recheck availability every
second. No original videos or shared models belong to playlist storage.

```mermaid
erDiagram
    Video {
        TEXT video_key PK
        TEXT page_url
        TEXT site
        TEXT title
        INTEGER duration_ms
        TEXT_NULL source_language
        TEXT terms
        TEXT created_at
    }
    Job {
        TEXT id PK
        TEXT video_key
        TEXT stage
        INTEGER percent
        TEXT_NULL failure_reason
        TEXT_NULL audio_path
        TEXT translation_model
        INTEGER input_amount
        INTEGER output_amount
        REAL cost_krw
        TEXT_NULL notified_at
        TEXT created_at
        TEXT updated_at
    }
    Cue {
        TEXT video_key PK
        INTEGER seq PK
        INTEGER start_ms
        INTEGER end_ms
        TEXT source_text
        TEXT_NULL text_ko
    }
    Setting {
        INTEGER id PK
        INTEGER youtube_gate_seen
    }
    Job }o--|| Video : ""
    Cue }o--|| Video : ""
```

| id | 메서드 | 경로 | 하는 일 |
| --- | --- | --- | --- |
| P1 | POST | `/browser/open` | 주소 칸에 넣은 주소나 알림에 실린 주소를 앱 안 화면에 열고 영상 위에 오버레이를 얹는다. 유튜브를 처음 여는 때에는 구글의 계정 화면을 먼저 열고, 거기서 건너뛰거나 막히면 그대로 유튜브를 연다. |
| P2 | DELETE | `/browser/site-data` | 앱 안 화면에 쌓인 쿠키와 사이트 자료를 지워 유튜브 계정 연결을 끊는다. 다음에 유튜브를 열면 구글의 계정 화면이 다시 먼저 뜬다. |
| P3 | GET | `/settings` | 설정 화면에 보일 값을 준다. 개인키는 끝 네 글자만 남기고 가려서 주고, 최애의 목소리는 이번에 만들지 않으므로 늘 꺼짐으로 알린다. |
| P4 | PUT | `/settings/api-key` | 개인키를 Gemini에 한 번 확인한 다음 기기의 보안 저장소에 넣는다. 응답과 기록에는 끝 네 글자만 남는다. |
| P5 | DELETE | `/settings/api-key` | 개인키를 기기에서 지운다. 지운 뒤에 영상감지 버튼을 누르면 개인키를 넣으라는 안내가 뜬다. |
| P6 | POST | `/jobs` | 영상감지 버튼이 부른다. 이미 자막이 있는 영상이면 다시 처리하지 않고 끝난 작업을 돌려준다. 아니면 개인키가 있는지, 오디오를 내려받을 수 있는지 확인한 뒤 작업을 만들고, 내려받기와 write, 번역, 알림을 화면과 상관없이 차례로 돌린다. 주소는 http나 https여야 하고 media_url은 기기 자신이나 사설망을 가리키면 받지 않는다. |
| P7 | GET | `/jobs` | 주소로 찾은 영상의 가장 최근 작업이 어디까지 왔는지 진행 상태를 준다. 어느 단계인지, 그 단계가 몇 퍼센트 됐는지, 실패했다면 그 까닭, 번역 모듈에 쓴 양으로 셈한 비용이 들어 있다. 앱을 껐다 켠 뒤에도 같은 주소로 물으면 이어진 작업이 나온다. |
| P8 | GET | `/videos/{video_key}/subtitles` | 작업이 끝난 영상의 자막을 통째로 준다. 조각마다 본편 처음부터 잰 시작 시각과 끝 시각이 붙어 있어 오버레이가 재생 위치에 맞는 조각을 고른다. 광고를 가려낼 때 쓸 본편 길이도 함께 준다. 작업이 끝나기 전에는 자막을 주지 않는다. |
| P9 | GET | `/browser` | P1이 마지막으로 연 주소와 해당 영상의 작업. Google 로그인에서 원래 영상으로 돌아오면 영상 주소로 갱신한다. 늦은 로그인 결과는 새로 연 주소를 덮지 않는다. 작업이 없으면 null. |
| P22 | GET, POST | `/library/recommendations` | Read a playlist's recommendation state, run recommendations or dismiss a candidate. Local screens only. |
| P19 | GET, POST | `/videos/{video_key}/summary` | The 요약 button: the stored summary (GET), or a summary of a video whose subtitles are ready (POST; `again` asks Gemini even when one is stored). Local app screens only. See [Video summary](#video-summary-p19). |
| P23 | GET, POST | `/videos/{video_key}/explanations` | List the video's explanation conversations (GET), or explain an exact Korean subtitle selection with gemini-3.8-flash (POST). Local app screens only. See [Subtitle explainer](#subtitle-explainer-p23p26). |
| P24 | GET | `/explanations/{conversation_id}` | Read one stored explanation conversation, its turns, artifacts, visual state and metered attempts. No model call. Local app screens only. |
| P25 | POST | `/explanations/{conversation_id}/turns` | Ask one contextual follow-up with the stored passage and ordered conversation. Local app screens only: it spends the key. |
| P26 | PUT | `/explanations/{conversation_id}/visual-state` | Store the reader's bounded interaction state. No model call. Local app screens only. |

### Playlist recommendations (P22)

P22 reads the selected account's playlist and the summary rows for its
current videos. A run requires the stored Gemini key and at least one stored
summary. The key remains on the device outside the library and sync journal.
Recommendation requests never log it.

The first `gemini-3.1-flash-lite` request sends the stored summary
objects, titles and library video keys with the recommendation prompt and
the `google_search` tool. Titles, descriptions, channel names and durations
for verified candidates go to a separate Gemini judge request with the same
summaries. The app follows Google Search grounding redirects from the reply
text or citations without forwarding the key. IDs from reply text, citations
and resolved redirects all go to YouTube verification whether Gemini returned
grounding metadata. Credential notes require a cited source. The run records
`stages.grounded` when the reply has grounding metadata, a reported query or
a resolved grounding redirect. This diagnostic never changes candidate
eligibility. A nonempty reply yielding no IDs or no verified candidates
completes with zero cards. Empty reply text without citations produces an
error and a retry.

Verification uses YouTube's unauthenticated InnerTube endpoints on the
device, with no API key. One `/youtubei/v1/player` request per candidate
reports playability, privacy, live and upcoming state, duration, title,
description, channel ID and author. A candidate passes only when it is
playable without signing in (public or unlisted), is not live or upcoming,
lasts at least five minutes, and has a non-empty title; its title and
description are the ones evidence quotes are checked against. One
`/youtubei/v1/next` request per channel, asking for English text (`hl=en`),
supplies the disclosed `subscriberCountText`, parsed from a formatted count
such as `10K`, `75.2K`, `1.2M` or `10,000`; the count must reach 10,000, and
the answer is cached per channel for the run's later candidates. Requests
have bounded timeouts and follow no redirect. Existing library videos and
dismissals are excluded. The judge uses a `video_id` enum of eligible
candidates. The backend keeps grades A and B only, requires a Korean reason
and a reference to an input summary, and checks that the quoted evidence
occurs in the YouTube title or description. A credential note carries the
named citation link when discovery returned that link in its citations.
Result order follows grade, then the judge's order within the grade, capped
at two videos per channel and ten overall.

One run per playlist and local library may be in flight. It saves its result
or failure in the library it started in, even if the view has closed. The
SQLite recommendation and dismissal tables are device-local and have no sync
records. Adding a card uses P11 to save an ordinary untranslated link. It
creates no job.

The run's estimate is separate from translation and summary cost. It
combines both Gemini calls' reported prompt, output and thinking tokens at
the existing prices and exchange rate with $14 per 1,000 nonempty query
occurrences reported in `groundingMetadata.webSearchQueries`, including repeated
query text. Google may bill
queries that it omits from those results.

HTTP account-generation query values are converted to unsigned integers before
dispatch. Invalid or duplicated values are refused. Recommendation, summary
and playback reads therefore preserve the screen's captured account generation
and reject stale screens before returning library data.

### Video summary (P19)

A ready video can be summarized on request; nothing summarizes on its own when
a translation finishes. The call is `src-tauri/src/summary.rs`.

- Input. One `gemini-3.1-flash-lite` `generateContent` request under its own
  system prompt (`summary::SYSTEM`; the translation prompts are unchanged). The
  work order is `{"task":"summary","title","terms","transcript"}`: the video's
  title, the job's glossary (`video.terms`, or the selected saved version's
  terms while a re-make's draft fills the cue table), and every cue's source
  text in cue order. The language the reply is checked against comes from
  the same version: a re-make that has not finished rewrote the video row's
  `source_language`, so the selected saved version's own language is used
  with its cues, as P8 serves it. No Korean cue text, no times, no audio. The glossary is an
  addition to title and transcript: the transcript comes from speech
  recognition and misspells names, and the list already exists.
- Output form. `generationConfig.responseJsonSchema` fixes six fields:
  `gist` (one Korean sentence), `key_points` (Korean), `topics` (the lecture's
  language), `level` (`beginner` / `intermediate` / `advanced`),
  `prerequisites` (Korean) and `next_topics` (the lecture's language, as search
  phrases for the later recommendation step). Structured output guarantees the
  syntax only; Gemini's documentation says length and uniqueness keywords are
  not enforced. So `summary::check` validates values in code: a non-empty gist,
  and a gist, key points and prerequisites that each contain Hangul; topics
  and next topics written in the talk's scripts: every letter Latin (names),
  Greek (notation such as β) or in one of the talk's own scripts. Those are
  every script that makes up a tenth or more of the letters of the
  transcript, whatever language code speech recognition gave (or none, or
  one no table names, such as `ar`); the title and the glossary's Korean
  targets do not count, as they can be in another language than the talk.
  Also Han for `ko`, kana and
  Han for `ja`, Han for `zh` and Cyrillic for `ru` and its neighbours.
  Scripts without a name in `summary::script` are told apart by 128-code-point
  block. Every topic must also share a word with the title, the glossary's
  source terms or the transcript (not the glossary's Korean targets): a word
  of three or more letters (digits are not letters, so `2024` shares no
  word), or a Korean word of two or
  more syllables that begins a word there (`신경망` in `신경망을`). The
  transcript, title, glossary and reply are compared in Unicode's composed
  form (NFC, `summary::nfc`), and the reply's values are stored in it, so
  `é` written as one character and as `e` with a combining accent is one
  word, as is a Hangul syllable and its letters. A word
  ends at a sign or space, and where Han, kana, Thai, Lao, Myanmar or Khmer
  meets another script, so `Transformerの仕組み` holds the word
  `transformer`. A dot between letters or digits of scripts written with
  spaces does not end one: `example.com` is one word, so the topic
  `COM interop` shares no word with `The example.com site loads.`, while a
  dot that ends a sentence joins nothing. A dotted name keeps every letter
  (no plural `s` is dropped), so `Lib.j` is not `Lib.js`, and a Korean
  topic word counts as the start of a word there only when that word is
  not a dotted name. A topic word in one of those scripts (Han except Hanja in
  a talk written in Hangul) has no word end to compare by. In a talk
  written with spaces (most of the transcript's letters in other scripts)
  it must be said as written: an English talk quoting `ベイズ推定` has
  `ベイズ` and not `カタカナ`. In a talk written without spaces (most of
  its letters in those scripts) it passes: the spec holds only talks
  written with spaces to the talk's words, and without a dictionary a
  Chinese topic may join words the talk says apart. Every other word must
  be found, so an English talk that quotes a Japanese term still has its
  Latin topics checked, and a Japanese talk has its Latin ones checked too.
  A same-script translation (French words for an English talk) and a Korean
  topic the Korean talk never says are refused. A term too short to be a
  word still counts if it names something (`summary::term`): letters and
  digits (`x86`, `3D`, `2.5D`), but not a measurement (`summary::measure`:
  a number as it is written, with a sign before it (`-0.5`, `−2`, `±2`)
  and a dot, comma, apostrophe, thin space or underscore between its
  digits (`1,000`), then a unit written on it with no capital, digit or
  space (`2nd`, `100ms`, `0.5sec`), or white space and units from the closed
  list `summary::UNITS` joined by `/` (`0.5 sec`, `5 km/h`; the white space
  may be a no-break space, or the line break `judge` puts between two cues,
  so a measurement split across cues is still one; the title and each
  glossary term are parted by `;`, so none runs into the next, and the names
  and the transcript are each read on their own, so a title or term ending on
  a number never takes a unit that begins the transcript), marks that are
  not letters or digits at either end left off), or two or more capitals (`AI`). A
  lowercase word one space after a number that is not on that list is a
  word of its own: `12 layers` says `layers`, so `layer count` shares its
  word; a spaced unit missing from the list reads as a word too. The title,
  glossary and transcript, and each topic, are read with every measurement
  that spans more than one run written over in zeros (`summary::unmeasured`)
  before any route looks at them: a spaced one, and one whose units are
  joined to it by `/` (`5km/hour`, `5/hour`). Only a listed unit follows a
  `/` in a measurement, so a path after a number is words of the talk
  (`10.0.0.1/login` says `login`, as `2024/report` says `report`). A
  separator written twice or more in a number stands only between groups of
  three digits (`1.000.000`), so an address such as `192.0.2.1` is no number
  and takes no unit (`192.0.2.1/month` says `month`). And a measurement
  begins its token: between the last space and its number stand only
  opening marks, quotes and opening brackets by Unicode's line-break classes
  QU and OP (`summary::opening`: `"`, `«`, `‹`, `„`, `(`, `「`, `¿`), then
  signs, so a number anywhere inside a link, path or word takes no unit
  (`example.com/5/days`, `archive-5/days`, `archive/'25/days` and the
  root-relative `/5/days` say `days`, as `/2024/months` says `months`;
  `-5/hour`, `(±2 weeks)`, `"4 months"`,
  `«4 months»` and `「5 days」` are measurements, and so is `‹4ms›`).
  So `sec` is not said in
  `0.5 sec`, `100 bytes` offers no word `byte`, and `hour` is neither said
  in `5km/hour` nor offered by it. A unit written on its number (`0.5sec`) stays one run,
  which no route counts, and a term such as `1e-9s` is left whole and
  counts where it is said. A measurement thus counts by no route: not as a
  shared word, a term, a name with signs, or the whole topic (`0.5ms,`
  included), while a zero, not a space, keeps `C++` unsaid in `C++17`.
  Said whole in the title,
  glossary or transcript, it makes the topic the talk's alone or beside
  words the talk never says (`x86 assembly` in a talk saying `x86`). A
  number (`2024`) or a short lowercase word (`we`) never counts. A name
  written with signs (`summary::signed`: a piece of the topic holding a
  sign other than an apostrophe, a letter, and a capital or digit, such as
  `C++`, `C#`, `Wi-Fi` or `U.S`) counts when a piece of the title, glossary
  or transcript is that same name, so `C++ metaprogramming` passes in a
  talk saying `C++`, and `U.S. policy` fails in a talk saying only `U.S.B.`;
  `it's` and `e.g` are ordinary words and do not count. A piece
  (`summary::pieces`) is what lies between spaces and letters of the
  scripts written without spaces, its sentence punctuation at either end
  left off, so `C++のテンプレート` holds `C++`. A whole topic with a letter (`Go`, `C++`), in
  any talk, counts too when said whole. Said whole means as written, case
  and all, and not inside a longer word. A neighbour continues the word
  only if both it and the term's edge are letters or digits of scripts
  written with spaces and they share a script or one is a digit, or if the
  neighbour is `+` or `#`, which continue a name, or if the term ends or
  begins with a sign and the neighbour is a letter or digit of a script
  written with spaces (`AI` in `AIの`, not in `MAIN` or `AI2`; `x8` not in
  `x86`; `C` and `C+` not in `C++`; `U.S.` not in `U.S.B.`). A neighbouring
  dot with such a letter or digit beyond it joins a dotted name, so `U.S`
  and `AI` are not said in `U.S.B.` or `AI.X`; an apostrophe or hyphen
  does not join, so `AI` is said in `AI's` and `AI-based`. In Han,
  kana, Thai, Lao, Myanmar or Khmer nothing marks a
  word end without a dictionary, so `模型` is said in `语言模型训练`, and a
  short topic inside a longer compound of those scripts is accepted too: an
  accepted limit. `summary::unspaced` names those scripts once, for this,
  for where a word ends and for the topic words the word check skips. A topic with no
  letter is refused. A short topic the talk happens to say in
  another sense (the verb "go" written `Go` at a sentence start) is not told
  apart: an accepted limit. Next topics, which come
  after the talk, are held only to the scripts, so a same-alphabet
  translation (`descente de gradient` for an English talk) is accepted; the
  prompt and schema ask for the talk's language, and the code guarantees
  only its scripts. Requiring the talk's words would refuse real follow-on
  subjects the talk never names. A language detector was measured and not
  adopted: `docs/research/review-video-summary-f3-1.md`. At least one topic and
  one key point; a known level. Text is put on one line and blank or repeated list items are
  dropped. A reply that fails is not stored, the earlier summary (if any)
  stays, and the API answers `502 summary_invalid`.
- Rendering. `summary::markdown` renders the stored JSON by a fixed
  template (six `##` sections, `-` lists, `없음` for an empty list, model text
  Markdown-escaped). It takes only the JSON: the same JSON always gives the same
  Markdown and no model is called. A second model call to polish the JSON into
  Markdown was rejected.
- Storage. Table `summary (video_key PRIMARY KEY, body, input_amount,
  output_amount, cost_krw, updated_at, call, failure, video_entry)` in
  the account library. `video_entry` is the `entry` of the video row the
  summary was made for: a random id the row gets the first time a summary is
  pressed for it, kept by in-place updates. A row made again under the same
  key, by this build or by an older one that knows no `entry`, starts without
  one, so it is another entry whatever its key, job id or creation time. The
  summary row counts (P19, P7's cost, a new call) only while the entries
  match. A build without summaries deletes a video but not its summary row,
  so an old summary and its cost are never served for the video made again,
  and a new call drops such a row first instead of reviving its body. A
  press reads the entry before it waits behind another video's call, and
  its token opens only on that entry: if the video was deleted and made
  again meanwhile, nothing is sent to Gemini and P19 answers
  `410 video_replaced`. `body`
  is the checked JSON, NULL until one reply passed. Usage and cost accumulate
  over every call. A video marked for deletion is refused with `410` before
  any Gemini call. Before the call, its random token is put in `call`. The
  result is written only if the row still holds that token and the video is
  not being deleted. Deleting the video drops the row and the token with it,
  so a call whose video was deleted records nothing and answers `410`, even
  if the entry came back under the same ids meanwhile (a synced restore
  projects the same `sync-<hash>` job id). While a press is out, from before
  it waits its turn behind another video's call until its result is written,
  P19 `GET` adds `pending: true` for that library and video, also beside a
  stored summary during 다시 요약. A read looks for a press before and after
  it reads the row; if one was out at either look, or one started or ended
  between them, it answers pending, so a read overlapping any part of a call
  is never taken as final. A call that stores nothing (a reply breaking a
  value rule, a refused key, an unreachable Gemini) leaves its message in
  `failure` until the next call starts or a summary is stored. `GET` reports it,
  so a screen opened while the call was out shows the error and 다시 시도.
  The result is written
  into the library the request started in, even if the account changed
  during the call, so the account that paid keeps the summary and its usage;
  the retired screen then gets `409 account_changed`. Confirmed video deletion
  removes the row.
  The account journal exchanges the saved summary and recorded usage and
  cost. The device keeps pending call tokens and failure messages local.
  See [summary records](local-network-sync.md#summary-records).
- Cost. Reported usage (`promptTokenCount`; candidates plus thoughts)
  times the translation's unit prices and exchange rate in `gemini.rs`, for a
  valid reply or not, since both are billed. P7 adds the summary's usage and
  cost to the video's `input_amount`, `output_amount` and `cost_krw`, so the
  overlay's 든 비용 includes it, and reports `summary_cost_krw` separately,
  only once a summary call was made, so a first job's fields while it runs
  stay those of `test_subtitles_refused_until_ready`. The
  job's own `cost_krw` (T9, T10, retranslation's starting cost) is unchanged.
  One summary of the hour-long reference lecture cost 6.7 KRW (16,201 input and
  380 output tokens; [evidence](../evidence/video-summary/README.md)).
- When. `make` answers a stored summary without a call; `again` always
  calls. Only a video with a ready job and no running job may be summarized
  (`409 not_ready` otherwise). One summary call runs at a time per process.
  The request runs to the end in the backend whether or not the screen that
  asked is still open, so a reply after the screen was left is stored.
- Who. `video_summary` is granted to the app's own screen
  (`capabilities/main.json`) only. Site pages keep P6-P8, so a page cannot spend
  the key.

### Subtitle explainer (P23–P26)

A reader selects Korean subtitle text and asks what it means. The full shared
contract, including the work orders and the answer envelope, is
[subtitle-explainer.md](subtitle-explainer.md). The translation model is
unchanged; explanations are a separate `gemini-3.8-flash` service in
`src-tauri/src/explanation.rs` and `explanation_store.rs`.

- Input. The browser sends `cue_seq`, `start_utf16`, `end_utf16` and the
  `subtitle_version_digest` P8 returned, never the selected text. The backend
  finds the cue in the served saved version, rejects stale digests or UTF-16
  offsets that are out of bounds, inverted, empty or split a surrogate pair,
  and resolves the exact Korean wording. The work order carries that wording,
  its original-language sentence, two preceding and two following source
  sentences, the title, and stored glossary entries that occur in those texts.
  Context is fixed when the conversation is created, so a later subtitle
  re-make does not change it.
- Model. Standard `gemini-3.8-flash` with `thinkingLevel: "medium"`, a 16,384
  output-token ceiling that includes thinking, JSON response mode and a
  180-second HTTP timeout, under the supplied prompt resource
  `src-tauri/src/explanation_prompt.txt` plus a separate transport
  instruction. Lecture content is sent as data. Explanation prices are dated
  (0.75/3.75 USD per 1M through 2026-12-31, 1.50/7.50 from 2027-01-01) and
  the applied rates, model, usage and exchange rate are stored on each
  attempt; a dispatched request with missing usage is unknown, never zero,
  while a request refused before dispatch stores a known zero.
- Output. Envelope version 1 with ordered prose, code, equation and visual
  blocks. A visual carries a sandbox program (`init(input)`, `update(state,
  event)`, each returning `{state, view}`), an initial state, and a caption
  and fallback. The backend normalizes known fields and validates the shape;
  the reader renders programs in its own sandbox. A bad envelope is not stored
  and answers `502`, but its reported usage is still metered.
- Follow-ups. A follow-up reuses the stored passage and sends every stored
  turn in order, so no older text is silently dropped. Visual programs are
  resent only when the question names that visual. A work order that would
  exceed 262,144 characters is refused with `409 context_too_large` before any
  model call rather than truncated or summarized.
- Storage and ownership. Conversations, turns, artifacts, bounded visual
  state and attempts live in device-local tables of the captured account
  library. They are not published to the LAN journal; the summary sync
  protocol is unchanged. Ownership is the account library plus the video row's
  `entry`, and the conversation also carries the subtitle digest and selected
  range. A deleted and re-made video under the same key is another entry;
  deletion removes explanation content in its transaction while minimal
  attempt rows keep usage and cost. A late reply cannot attach content or cost
  to a replacement video or another account.
- Attempts. The submission id is stored with the attempt before dispatch.
  Duplicate delivery returns the stored outcome without a second provider
  request only when the video and selection identity (cue, range, digest for a
  first answer; conversation and exact question for a follow-up) also match;
  any other reuse answers `409 submission_conflict`. One paid turn runs per
  conversation at a time; a fresh submission id is the explicit retry. A turn
  left waiting when the account changed is ended in its original library as a
  failed, known-zero attempt rather than staying pending. Unfinished attempts
  of a process that ended are marked `interrupted` and never resent
  automatically. Failed and invalid replies keep earlier successful turns.
- Cost. P7 adds the current entry's explanation attempt costs to `cost_krw`
  exactly once and reports `explanation_cost_krw`, plus
  `explanation_cost_unknown` when a dispatched attempt reported no usage. A
  request refused before dispatch stores zero. There is no product spending
  cap for explanations; the output ceiling and one paid request per turn bound
  each call.
- Who. P23–P26 are granted to the app's own screen only. Site pages keep
  P6-P8.

## 시나리오와 확인할 테스트

- R1 번역하고 싶은 영상의 오버레이에서 영상감지 버튼을 누르면 그 영상이 오디오 형식으로 자동으로 내려받아진다. → `test_detect_button_starts_downloading_job`
- R2 오디오를 다 내려받으면 자체 모델이 목소리를 감지해 외국어를 글로 write한다. → `test_silent_span_has_no_cue`
- R3 write가 끝나면 번역 모듈이 gemini-3.1-flash-lite를 기본으로 써서 그 글을 한국어로 번역한다. → `test_translation_makes_korean_cues`
- R4 자막이 준비된 영상을 재생하면 한국어 자막이 말과 같은 때에 오버레이에 뜨고 밀림 현상이 없다. → `test_cue_times_match_source_after_silence_trim`, `test_overlay_follows_seek_and_pause`
- R5 자막을 다 맞추면 사용자에게 알림이 간다. → `test_ready_notification_names_video_and_opens_it`
- R6 영상감지 뒤에 바탕화면으로 나가거나 앱을 백그라운드로 보내도 작업이 이어진다. → `test_job_advances_in_background_and_resumes`
- R7 1시간짜리 영상을 처리하면 든 비용이 1000원 내외로 나온다. → `test_one_hour_lecture_costs_under_budget`
- R8 갤럭시 S21 울트라 같은 휴대폰에서 열어도 영상감지부터 자막 보기까지 그대로 된다. → `test_overlay_fits_phone_and_desktop_screens`
- R9 딥러닝 같은 기술 강연·강의 영상을 번역하면 전문 용어가 뜻에 맞게 옮겨진다. → `test_terms_stay_consistent_across_batches`
- R10 최애의 목소리를 고르면 강연이 그 목소리로 들린다. → `test_favorite_voice_is_not_offered`
- R11 자막은 영상 전체 처리가 끝나고 알림이 온 뒤에 볼 수 있고, 처리하는 동안에는 진행 상태만 보인다. → `test_subtitles_refused_until_ready`
- R12 앱 안에서 유튜브 같은 영상 사이트를 열면 영상 위에 오버레이가 뜬다. → `test_open_url_shows_site_with_overlay`
- R13 앱을 받은 사람이 자기 개인키를 넣으면 그 키로 번역이 돌고 비용은 그 사람이 낸다. → `test_detect_button_starts_downloading_job`, `test_job_without_key_asks_for_key`
- R15 자체 모델은 앱을 깐 그 기기에서 돈다. → `test_write_finishes_offline_on_device`
- R16 1000원 내외에는 write에 드는 비용과 번역 모듈에 드는 비용을 모두 넣는다. → `test_one_hour_lecture_costs_under_budget`, `test_cost_never_stops_translation`
- R17 유튜브가 아닌 사이트의 영상에서 영상감지 버튼을 누르면 유튜브와 같은 흐름으로 자막이 만들어진다. → `test_other_site_media_follows_same_stages`
- R18 재생 중에 광고가 끼어들면 자막이 숨고, 광고가 끝나면 본편의 재생 위치에 맞춰 다시 뜬다. → `test_subtitles_hide_during_ad_and_return`
- R19 개인키를 넣으면 그 기기에만 저장되고 화면이나 기록에 그대로 드러나지 않는다. → `test_key_is_masked_and_deletable`, `test_site_page_cannot_call_key_commands`
- R20 오디오를 내려받을 수 없는 영상에서 영상감지 버튼을 누르면 작업이 시작되지 않고 그 까닭이 오버레이에 뜬다. → `test_undownloadable_video_shows_reason`
- R21 앱에서 유튜브를 처음 열면 유튜브 로그인 화면이 먼저 뜨고, 로그인하면 그 계정으로 영상이 열린다. → `test_first_youtube_open_shows_account_screen_once`
- R22 유튜브 로그인을 건너뛰거나 로그인이 막혀도 영상감지부터 자막 보기까지 그대로 된다. → `test_skipping_youtube_login_still_makes_subtitles`
- R23 유튜브 로그인은 구글의 로그인 화면에서 하고, 앱은 비밀번호를 받거나 저장하지 않는다. → `test_clearing_site_data_ends_youtube_login`
- R24 긴 영상을 처리하는 동안 진행 상태에 작업이 얼마나 나아갔는지 보이고, 자체 모델은 빠르기보다 정확도를 먼저 보고 고른다. → `test_write_percent_and_ongoing_notice`
- R25 이미 자막을 만든 영상에서 영상감지 버튼을 누르면 다시 처리하지 않고 저장해 둔 자막이 바로 뜬다. → `test_repeat_detect_reuses_saved_subtitles`
- R26 A video whose subtitles are ready can be summarized with 요약: a schema-constrained JSON summary from its title, source transcript and glossary, stored, shown as Markdown rendered by code, its cost added to the video's. → `test_summary_request_carries_title_source_transcript_terms_and_schema`, `test_a_reply_that_breaks_a_value_rule_is_not_stored_but_is_metered`, `test_only_a_ready_video_on_the_app_screen_can_be_summarized`
- R14 라이브 방송을 번역하는 기능은 이번에 만들지 않는다. (지켜야 할 조건, 시나리오 아님)

<details><summary>흐름, 요청·응답, 용어집</summary>

### F1 개인키 넣기와 지우기

```mermaid
sequenceDiagram
    사용자->>화면: 설정 화면에 개인키를 붙여 넣는다.
    화면->>서버: 개인키를 저장해 달라고 보낸다.
    서버->>Gemini: 이 개인키가 쓸 수 있는 키인지 확인한다.
    서버->>화면: 보안 저장소에 넣었다고 알리고 끝 네 글자만 돌려준다.
    화면->>서버: 설정 화면을 다시 열 때 가려진 개인키를 읽는다.
    사용자->>화면: 개인키 지우기를 누른다.
    화면->>서버: 개인키를 기기에서 지워 달라고 보낸다.
```

### F2 영상 사이트 열기와 유튜브 로그인

```mermaid
sequenceDiagram
    사용자->>화면: 주소 칸에 유튜브 주소를 넣는다.
    화면->>서버: 이 주소를 앱 안에서 열어 달라고 보낸다.
    서버->>화면: 유튜브를 처음 여는 때라 구글의 계정 화면을 먼저 띄운다.
    사용자->>화면: 구글의 화면에서 로그인하거나 건너뛰기를 누른다.
    화면->>서버: 유튜브 주소를 다시 열어 달라고 보낸다.
    서버->>화면: 유튜브를 열고 영상 위에 영상감지 버튼이 있는 오버레이를 얹는다.
    사용자->>화면: 설정에서 유튜브 로그아웃을 누른다.
    화면->>서버: 쿠키와 사이트 자료를 지워 달라고 보낸다.
```

### F3 영상감지부터 알림까지

```mermaid
sequenceDiagram
    사용자->>오버레이: 영상감지 버튼을 누른다.
    오버레이->>서버: 지금 보는 영상의 주소와 제목, 길이를 보내 작업을 만든다.
    서버->>오버레이: 작업이 시작됐다고 알린다. 진행 상태는 내려받는 중이다.
    서버->>영상_사이트: 영상의 오디오만 내려받는다.
    오버레이->>서버: 보이는 동안 1초마다 진행 상태를 묻는다.
    서버->>자체_모델: 말 있는 구간을 골라 기기 안에서 write하고 몇 퍼센트 됐는지 적는다.
    사용자->>화면: 바탕화면으로 나가거나 다른 앱을 쓴다. 작업은 그대로 돈다.
    서버->>Gemini: 용어표를 먼저 뽑고, 조각을 묶음으로 보내 한국어로 번역한다.
    서버->>사용자: 영상 제목을 적은 알림을 보낸다.
```

### F4 알림을 눌러 자막 보기

```mermaid
sequenceDiagram
    사용자->>화면: 알림을 누른다.
    화면->>서버: 알림에 실린 영상 주소를 앱 안에서 연다.
    오버레이->>서버: 이 영상의 작업이 끝났는지 묻는다.
    오버레이->>서버: 자막을 통째로 받는다.
    오버레이->>사용자: 재생 위치에 맞는 조각을 띄운다. 위치를 옮기거나 멈췄다 틀어도 그 위치의 조각이 뜬다.
    오버레이->>사용자: 광고가 끼어들면 자막을 숨기고, 광고가 끝나면 본편의 재생 위치에 맞춰 다시 띄운다.
```

### F5 작업이 시작되지 않는 경우

```mermaid
sequenceDiagram
    사용자->>오버레이: 영상감지 버튼을 누른다.
    오버레이->>서버: 작업을 만들어 달라고 보낸다.
    서버->>오버레이: 개인키가 없으면 428을 돌려주고, 오버레이는 개인키를 넣으라고 안내한다.
    서버->>오버레이: 오디오를 내려받을 수 없으면 422와 까닭을 돌려주고, 오버레이는 그 까닭을 보여 준다.
    서버->>오버레이: 다른 영상의 작업이 돌고 있으면 409를 돌려주고, 오버레이는 먼저 도는 작업이 끝나길 기다리라고 안내한다.
```

### F6 이미 자막을 만든 영상 다시 보기

```mermaid
sequenceDiagram
    사용자->>오버레이: 자막을 만든 적이 있는 영상에서 영상감지 버튼을 누른다.
    오버레이->>서버: 작업을 만들어 달라고 보낸다.
    서버->>오버레이: 다시 처리하지 않고 끝난 작업을 돌려준다.
    오버레이->>서버: 저장해 둔 자막을 받는다.
    오버레이->>사용자: 기다리지 않고 자막을 띄운다.
```

- P1 `POST /browser/open` 요청 `url`: string / 응답 `opened_url`: string, `site`: string, `account_gate`: boolean / 오류 400
- P2 `DELETE /browser/site-data` 요청 없음 / 응답 `cleared`: boolean / 오류 없음
- P3 `GET /settings` 요청 없음 / 응답 `key_set`: boolean, `key_masked`: string | null, `translation_model`: string, `favorite_voice_available`: boolean / 오류 없음
- P4 `PUT /settings/api-key`: request `api_key`: string / response `key_set`: boolean, `key_masked`: string / errors 400, 401, 403, 429, 503 (see Gemini key checks above).
- P5 `DELETE /settings/api-key` 요청 없음 / 응답 `key_set`: boolean / 오류 없음
- P6 `POST /jobs` 요청 `page_url`: string, `media_url`: string | null, `title`: string, `duration_ms`: integer / 응답 `job_id`: string, `video_key`: string, `stage`: string, `reused`: boolean / 오류 400, 409, 422, 428
- P7 `GET /jobs` 요청 `page_url`: string / 응답 `job_id`: string, `video_key`: string, `title`: string, `stage`: string, `percent`: integer, `failure_reason`: string | null, `input_amount`: integer, `output_amount`: integer, `cost_krw`: number, `notified`: boolean / 오류 400, 404
- P8 `GET /videos/{video_key}/subtitles` 요청 없음 / 응답 `video_key`: string, `duration_ms`: integer, `source_language`: string, `cues`: [{seq: integer, start_ms: integer, end_ms: integer, text_ko: string}] / 오류 404, 409

- T1 `test_detect_button_starts_downloading_job`: 개인키가 들어 있고 오디오를 내려받을 수 있는 유튜브 영상 주소가 있다. / 그 주소로 POST /jobs를 부른다. / 파일을 고르는 단계 없이 job_id가 돌아오고, GET /jobs가 알려 주는 stage가 downloading이다.
- T2 `test_job_without_key_asks_for_key`: 개인키를 넣지 않았다. / 영상 주소로 POST /jobs를 부른다. / 428이 돌아오고 작업이 만들어지지 않는다.
- T3 `test_silent_span_has_no_cue`: 앞 10초에는 말이 있고 뒤 20초는 무음인 오디오로 작업을 만들었다. / 작업이 write 단계를 지나 끝난다. / GET /jobs의 stage가 writing을 거쳤고, 자막에는 10초 뒤에 시작하는 조각이 없다.
- T4 `test_translation_makes_korean_cues`: write가 끝난 작업과 가짜 Gemini가 있다. / 번역 단계가 돈다. / stage가 translating을 거쳐 ready가 되고, 모든 조각의 text_ko가 채워져 있으며, 가짜 Gemini가 받은 모델 이름이 gemini-3.1-flash-lite다.
- T5 `test_cue_times_match_source_after_silence_trim`: 긴 무음이 여러 번 끼어 있고 끝부분에 말한 시각을 아는 문장이 있는 오디오로 작업을 끝냈다. / GET /videos/{video_key}/subtitles를 부른다. / 끝부분 조각의 start_ms가 실제로 말한 시각과 300ms 안쪽으로 맞고, 조각이 start_ms 순서로 겹치지 않게 놓여 있다.
- T6 `test_overlay_follows_seek_and_pause`: 오버레이가 P8에서 자막을 받아 두었다. / 재생 위치를 뒤쪽으로 옮기고, 멈췄다가 다시 튼다. / 오버레이에 옮긴 위치의 조각이 뜨고, 다시 튼 뒤에도 그 위치의 조각이 뜬다.
- T7 `test_ready_notification_names_video_and_opens_it`: 제목이 있는 영상의 작업이 번역까지 끝났다. / 알림이 나가고, 알림에 실린 주소로 POST /browser/open을 부른다. / 알림 글에 그 영상의 제목이 있고, 영상이 앱 안에서 열리며, GET /jobs의 stage가 ready이고 notified가 true다.
- T8 `test_job_advances_in_background_and_resumes`: 작업이 write 단계를 돌고 있다. / 화면에서 아무 명령도 부르지 않은 채 시간이 흐르고, 그 뒤 프로세스를 껐다가 다시 켠다. / GET /jobs의 percent가 전보다 커져 있고, 다시 켠 뒤에는 적어 둔 곳부터 이어 해서 끝나면 알림이 나간다.
- T9 `test_one_hour_lecture_costs_under_budget`: 1시간짜리 강의 분량의 write 결과와, 요청마다 사용량을 돌려주는 가짜 Gemini가 있다. / 번역 단계가 끝난다. / GET /jobs의 cost_krw가 사용량에 단가와 환율을 곱한 값과 같고 1000원을 넘지 않는다.
- T10 `test_cost_never_stops_translation`: the fake Gemini reports absurdly large usage. / Translation runs far past 1,000 KRW per hour of video. / The job still ends ready, and GET /jobs's cost_krw equals every call's usage times price and rate. (Until 2026-11-19 this was `test_cost_limit_stops_translation`, which required the job to stop with `cost_limit`.)
- T11 `test_overlay_fits_phone_and_desktop_screens`: 화면 크기를 갤럭시 S21 울트라의 384×854와 PC의 1280×720으로 차례로 맞춘다. / 오버레이에서 영상감지 버튼을 눌러 작업을 만들고, 끝난 뒤 자막을 받아 띄운다. / 두 크기 모두에서 영상감지 버튼과 자막이 화면 밖으로 잘리지 않고 같은 순서로 진행된다.
- T12 `test_terms_stay_consistent_across_batches`: 같은 기술 용어와 모델 이름이 여러 묶음에 걸쳐 나오는 write 결과가 있다. / 번역 단계가 끝나고 자막을 받는다. / 가짜 Gemini가 받은 모든 묶음에 같은 용어표가 실려 있고, 자막에서 그 용어는 한 가지 말로만 나오며 모델 이름은 그대로 남아 있다.
- T13 `test_favorite_voice_is_not_offered`: 앱을 막 깔았거나 개인키를 넣은 상태다. / GET /settings를 부른다. / favorite_voice_available이 false이고, 앱에 등록된 명령 가운데 목소리를 고르거나 만드는 명령이 없다.
- T14 `test_subtitles_refused_until_ready`: 작업이 write 단계를 돌고 있다. / GET /videos/{video_key}/subtitles를 부른다. / 409가 돌아오고, GET /jobs는 단계와 percent만 알려 준다.
- T15 `test_open_url_shows_site_with_overlay`: 주소 칸에 영상 사이트의 https 주소를 넣었다. / POST /browser/open을 부른다. / 앱 안 화면이 그 주소로 가고 오버레이 스크립트가 붙는다. file이나 javascript로 시작하는 주소는 400으로 거절한다.
- T16 `test_write_finishes_offline_on_device`: 오디오와 자체 모델 파일이 기기에 있고 바깥으로 나가는 네트워크를 모두 막았다. / 작업이 write 단계를 돈다. / write가 끝나 조각이 SQLite에 쌓이고, GET /jobs의 stage가 translating으로 넘어간다.
- T17 `test_other_site_media_follows_same_stages`: 유튜브가 아닌 사이트의 강의 주소와 오버레이가 잡아낸 HLS 주소가 있다. / 두 주소로 POST /jobs를 부르고 작업이 끝날 때까지 GET /jobs를 부른다. / stage가 downloading, writing, translating, ready 순서로 바뀌고 알림이 나간다.
- T18 `test_subtitles_hide_during_ad_and_return`: 오버레이가 P8에서 자막과 본편 길이를 받아 두었다. / 본편과 길이가 다른 광고가 재생되다가 끝나고 본편이 이어진다. / 광고가 나오는 동안에는 자막이 뜨지 않고, 광고가 끝나면 본편 재생 위치의 조각이 다시 뜬다. 오버레이는 광고를 건너뛰는 동작을 하지 않는다.
- T19 `test_key_is_masked_and_deletable`: PUT /settings/api-key로 개인키를 넣었다. / GET /settings를 부르고, DELETE /settings/api-key를 부른 뒤 다시 GET /settings를 부른다. / 처음에는 key_masked에 끝 네 글자만 보이고 SQLite 파일과 기록 어디에도 개인키 전체가 없다. 지운 뒤에는 key_set이 false이고 보안 저장소에도 남아 있지 않다.
- T20 `test_site_page_cannot_call_key_commands`: 앱 안 화면에 바깥 사이트의 페이지가 열려 있다. / 그 페이지의 스크립트가 PUT /settings/api-key, DELETE /settings/api-key, GET /settings에 해당하는 명령을 부른다. / 세 명령 모두 거절되고 개인키는 바뀌지 않는다.
- T21 `test_undownloadable_video_shows_reason`: 개인키가 들어 있고, DRM이 걸려 오디오를 내려받을 수 없는 영상 주소가 있다. / 그 주소로 POST /jobs를 부른 뒤 GET /jobs를 부른다. / POST /jobs가 422와 내려받을 수 없는 까닭을 돌려주고, GET /jobs는 404라서 downloading에 머문 작업이 없다.
- T22 `test_first_youtube_open_shows_account_screen_once`: 앱을 막 깔아 유튜브를 연 적이 없다. / 유튜브 주소로 POST /browser/open을 두 번 부르고, 앱을 껐다 켠 뒤 한 번 더 부른다. / 첫 번째만 account_gate가 true이고 구글의 계정 화면이 열린다. 그 뒤로는 곧바로 유튜브가 열리고, 앱 자료 폴더의 쿠키가 남아 있어 유튜브 로그인이 풀리지 않는다.
- T23 `test_skipping_youtube_login_still_makes_subtitles`: 유튜브 로그인을 건너뛰어 쿠키가 없는 상태다. / 유튜브 영상을 열고 POST /jobs로 작업을 만들어 끝난 뒤 자막을 받는다. / 작업이 ready까지 가고 자막이 돌아온다.
- T24 `test_clearing_site_data_ends_youtube_login`: 유튜브 로그인이 된 상태다. / DELETE /browser/site-data를 부른 뒤 유튜브 주소로 POST /browser/open을 부르고 GET /settings를 부른다. / 쿠키가 지워져 account_gate가 다시 true로 돌아온다. 설정 응답과 SQLite 어디에도 유튜브 비밀번호를 담는 칸이 없다.
- T25 `test_write_percent_and_ongoing_notice`: 긴 오디오로 만든 작업이 write 단계를 돌고 있고, 알림 창을 흉내 낸 가짜가 있다. / write가 도는 동안 GET /jobs를 여러 번 부른다. / percent가 0에서 100 사이에서 줄지 않고 커진다. 진행 중 표시가 작업이 시작될 때 알림 창에 뜨고 끝나면 내려간다.
- T26 `test_repeat_detect_reuses_saved_subtitles`: 자막을 다 만든 영상이 있고, 개인키는 지운 상태다. / 같은 영상 주소로 POST /jobs를 다시 부르고 자막을 받는다. / reused가 true, stage가 ready로 곧바로 돌아오고 자막이 나온다. Gemini를 부른 횟수와 cost_krw는 늘지 않는다.

- 오버레이: 영상 위에 겹쳐 띄우는 층. 영상감지 버튼과 한국어 자막이 여기에 뜬다.
- 영상감지 버튼: 오버레이에서 눌러 지금 보는 영상의 자막 작업을 시작하는 버튼.
- write: 오디오에 담긴 외국어 목소리를 말한 시각과 함께 글로 옮기는 일.
- 자체 모델: write를 맡는, Gemini가 아닌 직접 돌리는 모델. 앱을 깐 기기에서 돈다.
- 번역 모듈: write한 글을 한국어로 옮기는 부분. 기본으로 gemini-3.1-flash-lite를 쓴다.
- 밀림 현상: 자막이 말보다 늦거나 빠르게 어긋나는 일.
- 자막: 번역 모듈이 만든 한국어 글을 말한 시각에 맞춰 오버레이에 띄운 것.
- 알림: 자막을 다 맞췄을 때 사용자에게 보내는 소식.
- 최애의 목소리: 사용자가 강연을 듣고 싶어 하는, 직접 고른 목소리. 후에 확장으로 언급됐고 이번에는 만들지 않는다.
- 개인키: 앱을 쓰는 사람이 자기 이름으로 발급받아 앱에 넣는 API 키. 쓴 만큼 그 사람에게 비용이 청구된다.
- 본편: 광고를 뺀 영상 자체. 자막은 본편의 재생 위치를 따라간다.
- 유튜브 로그인: 앱 안에서 연 유튜브에 자기 구글 계정으로 들어가는 일. 앱 자체의 로그인이 아니다.
- 진행 상태: 작업이 내려받는 중, write 중, 번역 중 가운데 어디까지 왔는지 보여 주는 표시.

</details>
