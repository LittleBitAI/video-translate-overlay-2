---
scope: project
severity: preference
triggers: []
domain: ''
title: "We have implemented an in-app feature that explains Korean expressions selected from subtitles and allows for follow-up questions."
pr: 26
merged: 2026-12-04
branch: "subtitle-concept-explainer"
---

# We have implemented an in-app feature that explains Korean expressions selected from subtitles and allows for follow-up questions.

What. Four new local commands allow you to start an explanation conversation for each video, view them as a list, reopen a saved conversation, ask follow-up questions, and save the state of manipulated images. These commands do not open on video site pages, so others' pages cannot send paid requests. - Location: `src-tauri/src/commands. …

Why. This app displays Korean subtitles over foreign language lecture videos. This change creates an in-app feature that allows viewers to receive explanations for Korean expressions selected from subtitles within the context of the lecture and ask follow-up questions in the same conversation. Currently, even if an unknown expression appears, one must stop the subtitles and look it up elsewhere, and asking the same question again incurs the same cost. This change bundles selections and conversations in one place, preventing double charges or attachment to other videos during duplicate requests, app restarts, or video deletions.

Source. PR #26 · `subtitle-concept-explainer`
