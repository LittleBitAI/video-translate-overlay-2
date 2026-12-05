---
scope: project
severity: contract
triggers: ["tts", "qwen", "음성", "목소리", "합성", "재생"]
domain: tts
title: "Once the transcription is finished, the speech recognition model is unloaded from memory."
pr: 18
merged: 2026-11-18
branch: "release-speech-model"
---

# Once the transcription is finished, the speech recognition model is unloaded from memory.

What. Added `Transcriber` to `unload()`. The default behavior is to do nothing, and `Whisper` discards the loaded model. - `run_job` calls `unload()` regardless of success or failure once the transcription step is finished. The model is not held during translation and waiting times. - When transcribing the next video, `load()` reloads the model as before.

Why. Even after creating subtitles in the PC app, the app was consuming a large amount of memory. The structure was such that once the transcription model (large-v3-turbo) was loaded, it would not be unloaded until the app was closed. Measuring the running 0.1.8 app, the CPU was using 0.36 seconds over 5 seconds, effectively idling, while memory usage remained at approximately 1.5GB. In the version that transcribes using the graphics card (#16), the graphics card memory is also held continuously in the same way.

Source. PR #18 · `release-speech-model`
