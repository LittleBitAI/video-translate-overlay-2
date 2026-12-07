# Gemini reliability: review round 1 evidence

This packet records implementation-session execution, not independent review.
The server owns the repository gate and final verification. No paid Gemini
request or physical-device run belongs to this packet.

Run the focused producer from a committed checkout:

```text
node scripts/verification/gemini-reliability-evidence.mjs artifacts/gemini-reliability/review-1
```

The producer builds both local hosts and the screens. It retains each focused
command, exit code, execution times and raw output, then checks the real backend
commands through the contract host and the built screens in Chromium. It records
the source commit, OS, tool versions, executable hashes and served asset hashes.
The backend and every loaded screen must identify the tested commit. A table of
incorrect build identities and altered assets verifies that binding failures
are rejected.

`api.json` observes real Tauri command dispatch with a temporary secure-store
stand-in outside the data folder and a loopback Google HTTP fixture. It checks
paste cleanup, all Save-time error classes, forbidden site-origin access and
diagnostic redaction. It records expected and observed responses and provider
request counts without recording full keys or header values.

`browser.json` records phone and desktop observations and capture hashes.
Successful key saving uses the real stand-in backend. Error messages and failed
job states use explicitly labelled browser response fixtures; these observations
establish rendering and input preservation, while `api.json` separately checks
backend classification. Every served document, script and stylesheet is compared
with the built files, including the source revision embedded in each document.

`execution.json` inventories all tracked source, tests and producers, excluding
wiki metadata and this evidence folder, using their Git object identities. The
raw logs retain individual regression test names and results. Review regressions
cover concurrent rate-limit waves, a shared eight-reply budget, cached-glossary
sentence workers, permit unwinding, and admission/backoff cancellation after
storage errors or panics.

The evidence-only commit can retain the tested source commit without claiming
that its binaries were built at the later receipt commit. Verify reuse explicitly:

```text
node scripts/verification/gemini-reliability-evidence.mjs docs/evidence/gemini-reliability/review-1 --verify
```

The verifier checks source/test/producer identities against the current commit,
raw-output and receipt hashes, build identities, expected/observed results, and
capture hashes. It reports both the tested commit and the current commit. Any
changed source, test, producer or input inventory refuses reuse. The completion
report separately identifies any fresh runtime observations at the current head
and any reused offline results. The earlier owner report for the initial task
commit is not used as passing evidence for these repairs.
