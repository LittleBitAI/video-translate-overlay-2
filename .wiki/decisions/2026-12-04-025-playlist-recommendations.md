---
scope: project
severity: preference
triggers: []
domain: ''
title: "Recommend YouTube videos to watch next based on lecture summaries in the playlist."
pr: 25
merged: 2026-12-04
branch: "playlist-recommendations"
---

# Recommend YouTube videos to watch next based on lecture summaries in the playlist.

What. Added a recommendation button to the playlist. It sends the summary stored in the Gemini service used for translation to perform a web search to find candidates, and displays the reason for recommendation, subscriber count, and the existing lecture to watch next. - Location: `src/ui/Library.svelte`, `src/ui/Recommendations.svelte`, `src-tauri/src/recommendations. …

Why. Users collect translated lectures in their library into a playlist to watch them again. A feature has been added to find the next YouTube lecture to watch based on the stored lecture summaries. Previously, users had to manually find related videos to continue studying the saved lectures. It reduces the effort of choosing the next lecture by showing the results of verifying the existence of the video, channel conditions, and the evidence for the recommendation.

Source. PR #25 · `playlist-recommendations`
