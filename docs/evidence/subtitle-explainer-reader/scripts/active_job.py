"""Leave one active job in the isolated acceptance database.

Closing the site window only hides it while a job runs (R6); with no active
job the window would be destroyed instead, and the narrow hidden-window
return would not be exercised. The row is inserted after the app started and
the worker is asleep, so nothing downloads and nothing is spent; it names the
seeded 'other' video, not the lecture whose reader is under test.

Usage: python active_job.py <profile>/data/app.sqlite3 <fixture port> [--clear | --close]

`--close` seeds the row and posts the site window's own WM_CLOSE in the same
process, so the close is decided while the row is certainly active. The
worker notices a direct database write only on its own periodic read; two
separate helper processes made that race visible under load.
"""

import ctypes
import hashlib
import sqlite3
import sys

database, port = sys.argv[1], sys.argv[2]
key = hashlib.sha256(f'http://127.0.0.1:{port}/other.mp4'.encode()).hexdigest()
with sqlite3.connect(database, timeout=10) as db:
    if '--clear' in sys.argv[3:]:
        # The close test is over; a restart must not resume this row while the
        # site page is opening (the worker's first read contends with P27).
        db.execute("DELETE FROM job WHERE id='acceptance-active'")
        print('active job cleared')
    else:
        db.execute(
            "INSERT INTO job (id, video_key, stage, translation_model, cost_krw, notified_at, created_at, updated_at) "
            "VALUES (?,?,?,?,?,?,?,?)",
            ('acceptance-active', key, 'downloading', 'gemini-3.1-flash-lite', 0, None, '2026-12-04', '2026-12-04'),
        )
        assert db.execute("SELECT stage FROM job WHERE id='acceptance-active'").fetchone()[0] == 'downloading'
        # Commit before the close: an uncommitted insert is invisible to the
        # app's own connection, and the worker would resolve nothing.
        db.commit()
        print('active job seeded')
        if '--close' in sys.argv[3:]:
            user32 = ctypes.windll.user32
            window = user32.FindWindowW(None, '영상')
            if not window:
                sys.exit('site window 영상 not found to close')
            if not user32.PostMessageW(window, 0x0010, 0, 0):  # WM_CLOSE
                sys.exit('could not post WM_CLOSE to the site window')
            print('site window close posted')
