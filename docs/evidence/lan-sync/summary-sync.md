# Summary sync on Windows and Galaxy

## Native observation before the rollback repair

On 2026-12-02, the Windows app created a summary and the Galaxy opened it with
the same body and recorded cost. Both native apps used revision
`f6d9ca223df49b0be8ddf457cc593da216a41242` on Windows build `10.0.26200.0`
and a Galaxy S21+ (`SM-G996N`, Android 15). The
[execution receipt](summary-sync/receipt.json) records the binary SHA-256
hashes, connection states, costs, and request counts.

## What ran

The person signed into both isolated test profiles with the same dedicated
Google account. The native account APIs reported `signed_in` and
`connected` on each app. The test checked both the Rust and screen build
identities, verified the profile paths through their debug identity hashes,
and checked that the account differed from the one in the regular Windows
app before importing the fixture.

The Windows profile contained a three-second fixture video and a completed
translation with a recorded cost of 12.5 KRW. The run copied that fixture
through the native action behind `기존 보관함 가져오기` and waited for the
Galaxy to show a saved translation. Before the call, a Galaxy P19 read
returned `no_summary`. The run then opened the video from the Windows
library and pressed `요약`.

A loopback Gemini stand-in returned a fixed summary with 16,201 input and
380 output tokens. Both devices used different provider URL paths so the
stand-in could count requests by device. USB forwarding exposed only the
fixture media and stand-in to the Galaxy. The summary travelled through the
apps' signed-in LAN journal exchange.

The Galaxy's P19 response reported `reused: true` and matched the Windows
summary JSON, Markdown, and exact 6.6993625 KRW summary cost. P7 reported
19.1993625 KRW total on both devices. The run opened the video from the Galaxy
library, returned from the video page to the app, and opened the video tab.
The summary section showed the same text, and the two rendered cost labels
matched. The [Windows capture](summary-sync/windows-summary.png) shows the
cost line. The [Galaxy capture](summary-sync/android-summary.png) shows the
summary above the bottom navigation. The cost label comparison used the
rendered text below that part of the Galaxy screen.

| Checkpoint | Windows generation requests | Galaxy generation requests |
| --- | ---: | ---: |
| After Windows created the summary | 1 | 0 |
| After the Galaxy opened the summary | 1 | 0 |

The displayed cost was computed from the fixture reply. The run incurred
no Gemini charge.

## Account isolation and cleanup

The first setup attempt was stopped when the person expected the regular
Windows library in the separate test window. The regular library was
present in its original database and the person confirmed it was visible
again after the installed Windows app reopened. The resumed test used an
explicit Galaxy debug profile and a separate Google account on both devices.
Wrong or incomplete sign-ins were stopped before any fixture import or
provider generation request. One run imported the fixture and stopped at
the pre-summary check because the automation client did not preserve the
native error object. The successful run resumed with that fixture and zero
generation requests. It checked the native error before creating the summary.

After the run, the isolated test sessions signed out. The Galaxy's regular
database and sealed credential file fingerprints matched the baseline
recorded before the isolated app launched. The exact original 0.1.9 APK was
restored, and its installed SHA-256 matched the saved original. The test
profile marker, USB forwards, Windows test process and stand-in were retired.
The receipt omits account addresses, credential fingerprints and phone
identifiers.

## Observation after the rollback repair

The [native receipt](summary-sync/rollback-repair.json) contains the machine
observations, both build identities and the capture hashes for the repaired
source. The [Windows capture](summary-sync/rollback-windows.png) and
[Galaxy capture](summary-sync/rollback-galaxy.png) were produced during the
same run. The observation required the person to sign into both isolated
profiles with the dedicated test account.

`verification.json` registers the receipt. The server's focused round check
validates it with `scripts/verification/summary-sync-evidence.mjs`. The
verifier checks the native and screen identities, producer source hashes,
the exact Windows and Galaxy request counts, cost and capture hashes. On
the review candidate it compares the tested and reviewed Git snapshots and
permits only the three committed output files to differ. The application
producers and tests therefore come from the same sources for both commits.
The server certifies this check of the retained observations. The physical
run itself is an implementation observation witnessed by the test script.
