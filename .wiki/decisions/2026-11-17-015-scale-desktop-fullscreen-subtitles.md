---
scope: project
severity: contract
triggers: ["화면", "vision", "프레임", "스크린", "캡처", "공유"]
domain: vision
title: "In full-screen mode, subtitles automatically enlarge to fit the video size."
pr: 15
merged: 2026-11-17
branch: "scale-desktop-fullscreen-subtitles"
---

# In full-screen mode, subtitles automatically enlarge to fit the video size.

What. Automatically adjust subtitle size to fit the width and height of the video. When exiting full-screen or changing window size, it adjusts to the new size. - Location: `src/overlay/geometry.ts`, `src/overlay/index.ts`, `src/ui/Overlay.svelte`, `src/ui/Stage.svelte` - Subtitles are placed within the area where the actual video is visible, excluding black bars caused by the video aspect ratio and parts that go off-screen. …

Why. The app displays Korean subtitles corresponding to the playback position over foreign language lecture videos. When zooming in or out on the video in both the app's video window and the browser playback screen, the subtitles also follow at a readable size. It solves the problem where subtitles remained small and difficult to read even when the video was enlarged to full-screen. It also reduces issues where text goes off-screen or covers playback controls while enlarging the font.

Source. PR #15 · `scale-desktop-fullscreen-subtitles`
