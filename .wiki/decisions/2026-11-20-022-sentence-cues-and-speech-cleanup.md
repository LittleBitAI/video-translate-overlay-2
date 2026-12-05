---
scope: project
severity: preference
triggers: []
domain: ''
title: "Display subtitles one sentence at a time within two lines, remove filler words, and correct misheard terms."
pr: 22
merged: 2026-11-20
branch: "sentence-cues-and-speech-cleanup"
---

# Display subtitles one sentence at a time within two lines, remove filler words, and correct misheard terms.

What. Re-group subtitle fragments into sentences based on the timestamp recorded for each word. Sentences exceeding 70 English characters (about two lines on screen) are split by choosing in the order of commas, conjunctions, and the longest pause; speech that continues long without punctuation is cut based on pauses and length limits. Subtitles that become two lines are split so the two lines are similar in length. - Location: `src-tauri/src/sentences.rs` of `push`, `src-tauri/src/stitch. …

Why. This app transcribes English audio from a video, translates it into Korean, and displays the subtitles on the video in sync with the time. Until now, subtitle fragments (subtitles displayed on screen at once) were created as the speech recognition model broke them, leading to many subtitles that were cut off in the middle of sentences or overflowed into three or four lines. Among the 4,293 stored subtitles, 44% ended in places other than the end of a sentence, and 15% exceeded two lines, causing complaints about fragmented and dense subtitles. Filler words and misheard terms were also passed on to the translation as they were. The cost limit was removed as the user deemed it unnecessary.

Source. PR #22 · `sentence-cues-and-speech-cleanup`
