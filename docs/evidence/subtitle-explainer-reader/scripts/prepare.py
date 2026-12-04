"""Create the isolated Windows acceptance profile from the verification seed.

The seed refuses an existing folder, so the caller gives a fresh output
directory. The saved video keeps its real 3-second media length and two cues.
"""

import sqlite3
import subprocess
import sys
from pathlib import Path

profile = Path(sys.argv[1])
port = sys.argv[2]
profile.mkdir(parents=True, exist_ok=False)
subprocess.run(
    [sys.executable, 'scripts/verification/seed.py', str(profile / 'data'), '127.0.0.1', port],
    check=True,
)
with sqlite3.connect(profile / 'data' / 'app.sqlite3') as db:
    db.execute('UPDATE video SET duration_ms=3000')
    db.execute('UPDATE cue SET start_ms=0, end_ms=1500 WHERE seq=0')
    db.execute('UPDATE cue SET start_ms=1500, end_ms=3000 WHERE seq=1')
    # A stored YouTube video the lecture page does not play: the acceptance
    # asks the app to show it, so the person's confirmation is the only thing
    # that can grant the cross-page report (and the reuse is free).
    key = 'kCc8FmEb1nY'
    db.execute('INSERT INTO video VALUES (?,?,?,?,?,?,?,?)', (
        key, f'https://www.youtube.com/watch?v={key}', 'youtube', 'Attention (embedded)',
        3000, 'en', 'fixture glossary', '2026-11-13'))
    db.execute('INSERT INTO job (id,video_key,stage,translation_model,cost_krw,notified_at,created_at,updated_at) '
               'VALUES (?,?,?,?,?,?,?,?)', ('fixture-embed', key, 'ready', 'gemini-3.1-flash-lite', 0,
                                           '2026-11-13', '2026-11-13', '2026-11-13'))
    db.execute('INSERT INTO cue VALUES (?,?,?,?,?,?)', (
        key, 0, 0, 3000, 'Attention is all you need.', '어텐션만 있으면 됩니다.'))
print(profile)
