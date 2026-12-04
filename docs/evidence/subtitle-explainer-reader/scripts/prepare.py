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
print(profile)
