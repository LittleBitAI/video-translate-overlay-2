"""Leave one active job in the isolated acceptance database.

Closing the site window only hides it while a job runs (R6); with no active
job the window would be destroyed instead, and the narrow hidden-window
return would not be exercised. The row is inserted after the app started and
the worker is asleep, so nothing downloads and nothing is spent; it names the
seeded 'other' video, not the lecture whose reader is under test.

Usage: python active_job.py <profile>/data/app.sqlite3 <fixture port>
"""

import hashlib
import sqlite3
import sys

database, port = sys.argv[1], sys.argv[2]
key = hashlib.sha256(f'http://127.0.0.1:{port}/other.mp4'.encode()).hexdigest()
with sqlite3.connect(database, timeout=10) as db:
    db.execute(
        "INSERT INTO job (id, video_key, stage, translation_model, cost_krw, notified_at, created_at, updated_at) "
        "VALUES (?,?,?,?,?,?,?,?)",
        ('acceptance-active', key, 'downloading', 'gemini-3.1-flash-lite', 0, None, '2026-12-04', '2026-12-04'),
    )
    assert db.execute("SELECT stage FROM job WHERE id='acceptance-active'").fetchone()[0] == 'downloading'
print('active job seeded')
