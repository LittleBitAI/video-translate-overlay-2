---
scope: project
severity: preference
triggers: []
domain: ''
title: "Add a lecture summary button to the video with completed subtitles and combine the summary cost with the video cost."
pr: 23
merged: 2026-12-02
branch: "video-summary"
---

# Add a lecture summary button to the video with completed subtitles and combine the summary cost with the video cost.

What. When the summary button is pressed, a single request is made to Gemini. What is sent is the video title, the entire transcribed original (foreign language) subtitles in order, and the glossary created during translation. The glossary is a list of technical terms from the lecture and their Korean notations. Korean subtitles, visuals, and audio are not sent. The answer is received only in a fixed format with six items. The gist, core content, and prior knowledge are written in Korean, while the topic and next topic are kept in the original language of the lecture. The requests and instructions used for translation have not been changed. …

Why. This app transcribes speech from foreign language lecture videos on the device, translates it using Gemini, and displays Korean subtitles. This time, a 'Summary' button was added below the video screen. When pressed, it organizes and displays the lecture into a one-line summary, key points, topics covered, difficulty level, prerequisites, and topics to watch next. With just subtitles, it was difficult to see at a glance what a long lecture covers or what needs to be known beforehand. The model's responses were constrained in both format and value to prevent inconsistent summaries from being saved. All billable calls were included in the cost to ensure the displayed cost is not lower than the actual cost.

Source. PR #23 · `video-summary`
