---
scope: project
severity: preference
triggers: []
domain: ''
title: "Add common components to safely render images and interactive demonstrations in explanatory answers (no change in behavior)."
pr: 27
merged: 2026-12-04
branch: "sandbox-generated-explanation-visuals"
---

# Add common components to safely render images and interactive demonstrations in explanatory answers (no change in behavior).

What. Added common screen components to render chunks of explanatory answers in order. Text, code, and formulas are displayed only as safe text, and answers without images do not trigger calculations. - Location: `src/ui/visual/Answer.svelte` - The image program provided by the model is executed only in an independent calculator in a separate execution space isolated from the screen, and it only exchanges predefined data—initial state, operation signals, and result state—with the outside. - Location: `src/ui/visual/worker. …

Why. There is a feature that explains Korean expressions selected from lecture subtitles. The answer may include images created by the model or interactive demonstrations, and this change provides a common part to render such images without accessing other permissions of the app. Since the program created by the model could be incorrect or malicious, executing it as is could allow access to subtitles, authentication information, and other conversation content. By executing the image-rendering program in an isolated calculation space that only exchanges predefined data and re-verifying the results, we ensured that the app's permissions do not increase even if the number of images in the answers increases.

Source. PR #27 · `sandbox-generated-explanation-visuals`
