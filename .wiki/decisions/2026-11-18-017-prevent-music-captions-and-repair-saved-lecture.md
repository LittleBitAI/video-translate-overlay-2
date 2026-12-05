---
scope: project
severity: preference
triggers: []
domain: ''
title: "Subtitles were not created for sections containing only music, and saved lectures were also restored."
pr: 17
merged: 2026-11-18
branch: "prevent-music-captions-and-repair-saved-lecture"
---

# Subtitles were not created for sections containing only music, and saved lectures were also restored.

What. When creating new subtitles, the device was changed to first detect speech and transcribe only the parts where speech is present. Short pauses and the original video's timestamps were maintained. - Location: `src-tauri/src/voice.rs`, `src-tauri/src/whisper.rs`, `src-tauri/src/audio.rs`, `src-tauri/src/whisper_tests.rs` - Approximately 0. … required for speech discrimination

Why. The app transcribes the audio of foreign language lectures, translates it into Korean, and displays subtitles synchronized with the playback time. Completed subtitles are saved in the library to be used as they are when opened next time. By selecting sections to transcribe based solely on volume, music was also incorrectly recognized as speech, and that explanation was repeated at length in the original text and Korean subtitles. Since the method of deleting words after recognition could result in losing actual dialogue, it was changed to distinguish speech before transcription.

Source. PR #17 · `prevent-music-captions-and-repair-saved-lecture`
