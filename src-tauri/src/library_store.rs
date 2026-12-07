use super::*;
use serde_json::{json, Value};
use crate::sync::{local, Change};

impl Store {
    pub(crate) fn playback(&self, key: &str) -> R<Option<i64>> {
        Ok(self.db.query_one("SELECT position_ms FROM playback WHERE video_key=?", p![key])?.map(|row| row[0].int()))
    }

    pub(crate) fn save_playback(&self, key: &str, position: i64, duration: i64) -> R<()> {
        if !(1..=crate::sync::MAX_DURATION_MS).contains(&duration) || !(0..=duration).contains(&position) {
            return Err("invalid playback position".into());
        }
        self.library_write(|db| {
            let row = db.query_one("SELECT duration_ms FROM video WHERE video_key=? AND NOT EXISTS(SELECT 1 FROM deleted_video WHERE video_key=?)", p![key,key])?
                .ok_or("playback unavailable")?;
            let saved_duration = row[0].int();
            if saved_duration > 0 && ((saved_duration - duration).abs() > 1000 || position > saved_duration) {
                return Err("playback player mismatch".into());
            }
            if local::owned(db)? && !local::deletions_cleaned(db, key)? { return Err("playback unavailable".into()); }
            if db.query_one("SELECT position_ms FROM playback WHERE video_key=?", p![key])?.is_some_and(|row| row[0].int() == position) { return Ok(()); }
            local::write(db, Change::Playback {key:key.into(),position_ms:position})?;
            db.execute("INSERT INTO playback VALUES (?,?) ON CONFLICT(video_key) DO UPDATE SET position_ms=excluded.position_ms", p![key,position])?;
            Ok(())
        })
    }

    // Mutations use a separate connection so concurrent IPC never joins another transaction.
    fn library_write<T>(&self, f: impl FnOnce(&Db) -> R<T>) -> R<T> {
        let db = Db::open(&self.path)?;
        db.exec("BEGIN IMMEDIATE")?;
        let result = f(&db);
        db.exec(if result.is_ok() { "COMMIT" } else { "ROLLBACK" })?;
        result
    }

    pub fn library(&self) -> R<Value> {
        let db = Db::open(&self.path)?;
        db.exec("BEGIN")?;
        let owned = local::owned(&db)?;
        let videos = db
            .query(
                "SELECT v.video_key,v.page_url,v.title,v.duration_ms,
            EXISTS(SELECT 1 FROM job j WHERE j.video_key=v.video_key AND j.stage='ready'),
            EXISTS(SELECT 1 FROM job j WHERE j.video_key=v.video_key AND j.stage IN ('downloading','writing','translating')),
            EXISTS(SELECT 1 FROM deleted_video d WHERE d.video_key=v.video_key AND d.complete=0)
            FROM video v ORDER BY v.created_at DESC,v.rowid DESC",
                &[],
            )?
            .iter()
            .map(|r| -> R<Value> {
                let versions = if owned && r[6].int()==0 {
                    db.query("SELECT r.identity,COALESCE(r.identity=s.identity,0) FROM sync_record r LEFT JOIN sync_selected_translation s ON s.video_key=r.video_key WHERE r.video_key=? AND r.identity LIKE 't/%' ORDER BY r.clock DESC,r.replica DESC", p![r[0].text()])?
                        .iter().map(|v| json!({"id":v[0].text(),"selected":v[1].int()!=0})).collect::<Vec<_>>()
                } else { Vec::new() };
                Ok(json!({"video_key":r[0].text(),"page_url":r[1].text(),"title":r[2].text(),"duration_ms":r[3].int(),
                "saved":r[4].int()!=0 && r[6].int()==0,"active":r[5].int()!=0,"deleting":r[6].int()!=0,"versions":versions}))
            })
            .collect::<R<Vec<_>>>()?;
        let mut playlists = Vec::new();
        for r in db.query("SELECT id,name FROM playlist ORDER BY position,id", &[])? {
            let entries = db
                .query("SELECT video_key FROM playlist_entry WHERE playlist_id=? ORDER BY position,video_key", p![r[0].text()])?
                .iter()
                .map(|e| e[0].text())
                .collect::<Vec<_>>();
            playlists.push(json!({"id":r[0].text(),"name":r[1].text(),"entries":entries}));
        }
        db.exec("COMMIT")?;
        Ok(json!({"videos":videos,"playlists":playlists}))
    }

    pub fn select_translation(&self, key: &str, identity: &str) -> R<()> {
        self.library_write(|db| local::select_translation(db, key, identity))
    }

    /// Starts making a saved video again from its audio (`audio`, already on
    /// this device), as a new job at writing in this account library. The
    /// selected saved version stays and is returned, to select again if the
    /// job fails; the new version is selected when it is ready. The job starts
    /// with everything the video has spent, so its cost adds to that record.
    pub fn begin_remake(&self, id: &str, key: &str, audio: &str, model: &str) -> R<String> {
        self.library_write(|db| {
            if !local::owned(db)? {
                return Err("a re-make needs an account library with saved versions".into());
            }
            if db.query_one("SELECT id FROM job WHERE stage IN ('downloading','writing','translating')", &[])?.is_some()
                || db.query_one("SELECT video_key FROM deleted_video WHERE video_key=?", p![key])?.is_some()
                || !local::deletions_cleaned(db, key)?
            {
                return Err("another job is running, or the video is being deleted".into());
            }
            let selected = db.query_one("SELECT identity FROM sync_selected_translation WHERE video_key=?", p![key])?.ok_or("no saved version is selected")?[0].text();
            let spent = self.retranslation_cost(key)?;
            db.execute(
                "INSERT INTO job (id, video_key, stage, audio_path, plan, translation_model, cost_krw, created_at, updated_at)
                 VALUES (?,?,'writing',?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'))",
                p![id, key, audio, crate::audio::PLAN, model, spent],
            )?;
            db.execute("DELETE FROM cue WHERE video_key=?", p![key])?;
            db.execute("UPDATE video SET terms=NULL, mishearings=NULL, source_language=NULL WHERE video_key=?", p![key])?;
            local::capture_job(db, id, key)?;
            Ok(selected)
        })
    }

    /// The saved version selected for `key`. Until a re-make is ready this is
    /// the version it started from ([`Self::begin_remake`] leaves the
    /// selection alone), so a stopped re-make needs nothing kept outside the
    /// database to resume, continue or restore.
    pub fn selected_version(&self, key: &str) -> R<String> {
        Ok(self.db.query_one("SELECT identity FROM sync_selected_translation WHERE video_key=?", p![key])?.ok_or("no saved version is selected")?[0].text())
    }

    /// [`Self::begin_remake`] on a copy of `audio` in `dir`, as the writing
    /// stage deletes its audio when done. The copy is named by the job and
    /// claimed atomically (created only if no file has that name), so a re-make
    /// refused here (another job running, as an interrupted re-make is, or a
    /// start with the same id at the same moment) never replaces or deletes
    /// the audio another job resumes from; it deletes only the copy it made.
    pub fn stage_remake(&self, id: &str, key: &str, audio: &std::path::Path, dir: &std::path::Path, model: &str) -> R<String> {
        let ext = audio.extension().and_then(|e| e.to_str()).unwrap_or("m4a");
        let copy = dir.join(format!("{id}.{ext}"));
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let mut out = match std::fs::OpenOptions::new().write(true).create_new(true).open(&copy) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => return Err(format!("{} is another job's audio", copy.display()).into()),
            Err(e) => return Err(e.to_string().into()),
        };
        let copied = std::fs::File::open(audio).and_then(|mut f| std::io::copy(&mut f, &mut out)).and_then(|_| out.sync_all());
        drop(out);
        let begun = copied.map_err(|e| e.to_string().into()).and_then(|_| self.begin_remake(id, key, &copy.to_string_lossy(), model));
        if begun.is_err() {
            let _ = std::fs::remove_file(&copy);
        }
        begun
    }

    /// Sends a failed re-make back to translating: what it wrote and
    /// translated stays, so only the cues without Korean are asked again.
    /// Only a re-make that failed while translating, so its transcript is
    /// whole: translation failures, quota stops and refused keys occur only
    /// there ([`crate::pipeline::failure_reason`]). And only while the cue table
    /// still holds its draft: every write of that table (a projection, a
    /// restore, another job) makes a newer job, so a re-make that is no longer
    /// the video's newest job has lost its draft and is refused rather than
    /// translating the cues that replaced it. And only under its own video:
    /// `key` is matched in the same update, so a job id given with another
    /// video's key moves nothing. While another job runs, the database's
    /// `one_running_job` index refuses the update.
    pub fn continue_remake(&self, key: &str, id: &str) -> R<()> {
        self.library_write(|db| {
            let n = db.execute(
                "UPDATE job SET stage='translating', failure_reason=NULL, created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
                 WHERE id=? AND video_key=? AND id LIKE 'remake-%' AND stage='failed' AND failure_reason IN ('translate_failed','key_rejected','quota_exceeded','translation_rejected')
                   AND NOT EXISTS (SELECT 1 FROM job o WHERE o.video_key=job.video_key AND o.id<>job.id AND o.created_at>=job.created_at)",
                p![id, key],
            )?;
            if n == 0 { Err("no re-make of this video with this id that failed translating with its draft still in place".into()) } else { Ok(()) }
        })
    }

    /// The selected saved version, while a re-make's draft fills the cue
    /// table instead of it: the re-make is the video's newest job and not
    /// ready. Playback reads this rather than the draft.
    pub fn covered_by_remake(&self, key: &str) -> R<Option<crate::sync::Translation>> {
        let newest = self.db.query_one("SELECT id, stage FROM job WHERE video_key=? ORDER BY created_at DESC, rowid DESC LIMIT 1", p![key])?;
        if !newest.is_some_and(|r| r[0].text().starts_with("remake-") && r[1].text() != "ready") {
            return Ok(None);
        }
        local::selected_translation(&self.db, key).map(Some)
    }

    /// Projects `identity` again after a failed re-make overwrote the cue
    /// table, giving the re-make up: its draft is replaced, and the projection
    /// is a newer job, so [`Self::continue_remake`] refuses it from then on.
    /// [`Self::select_translation`] keeps the table when the identity is
    /// already selected, so the selection is dropped first.
    pub fn restore_translation(&self, key: &str, identity: &str) -> R<()> {
        self.library_write(|db| {
            db.execute("DELETE FROM sync_selected_translation WHERE video_key=?", p![key])?;
            local::select_translation(db, key, identity)
        })
    }

    /// Capture the requested selection and projected cue in one SQLite snapshot before audio inspection.
    pub fn inspect_silent_cue(&self, key: &str, identity: &str, seq: usize) -> R<Cue> {
        let seq = i64::try_from(seq).map_err(|_| "cue unavailable")?;
        let row = self.db.query_one("SELECT c.seq,c.start_ms,c.end_ms,c.source_text,c.text_ko FROM cue c JOIN sync_selected_translation s ON s.video_key=c.video_key WHERE c.video_key=? AND s.identity=? AND c.seq=?", p![key,identity,seq])?
            .ok_or("selected version or cue unavailable; inspect it again before repair")?;
        Ok(Cue { seq:row[0].int(), start_ms:row[1].int(), end_ms:row[2].int(), source_text:row[3].text(), text_ko:row[4].opt_text() })
    }

    /// The caller checks this exact cue's original audio first. Publication rechecks it atomically.
    pub fn repair_silent_cue(&self, key: &str, identity: &str, inspected: &Cue) -> R<String> {
        self.library_write(|db| local::repair_silent_cue(db, key, identity, inspected))
    }

    pub fn deleted(&self, key: &str) -> R<Option<(String, bool)>> {
        Ok(self.db.query_one("SELECT token,complete FROM deleted_video WHERE video_key=?", p![key])?.map(|r| (r[0].text(), r[1].int() != 0)))
    }

    pub fn begin_delete(&self, key: &str, token: &str) -> R<()> {
        self.library_write(|db| {
            if db.query_one("SELECT id FROM job WHERE video_key=? AND stage IN ('downloading','writing','translating')", p![key])?.is_some() {
                return Err("active video".into());
            }
            local::delete_video(db, key)?;
            db.execute(
                "INSERT INTO deleted_video (video_key,token) VALUES (?,?) ON CONFLICT(video_key) DO UPDATE SET token=excluded.token,complete=0",
                p![key, token],
            )?;
            Ok(())
        })
    }

    pub fn video_jobs(&self, key: &str) -> R<Vec<(String, Option<String>)>> {
        Ok(self.db.query("SELECT id,audio_path FROM job WHERE video_key=?", p![key])?.iter().map(|r| (r[0].text(), r[1].opt_text())).collect())
    }

    pub(crate) fn pending_video_deletions(&self, after: &str) -> R<Vec<String>> {
        Ok(self.db.query("SELECT d.video_key FROM deleted_video d WHERE d.complete=0 AND d.video_key>? AND NOT EXISTS(SELECT 1 FROM job j WHERE j.video_key=d.video_key AND j.stage IN ('downloading','writing','translating')) ORDER BY d.video_key LIMIT 16", p![after])?
            .iter().map(|row| row[0].text()).collect())
    }

    pub fn finish_delete(&self, key: &str, inspected_url: Option<&str>) -> R<()> {
        self.library_write(|db| {
            local::cleanup_video(db, key)?;
            db.execute("DELETE FROM retranslation_cue WHERE job_id IN (SELECT id FROM job WHERE video_key=?)", p![key])?;
            db.execute("DELETE FROM playlist_entry WHERE video_key=?", p![key])?;
            db.execute("DELETE FROM cue WHERE video_key=?", p![key])?;
            db.execute("DELETE FROM playback WHERE video_key=?", p![key])?;
            db.execute("DELETE FROM summary WHERE video_key=?", p![key])?;
            super::explanation_store::delete_content(db, key)?;
            db.execute("DELETE FROM job WHERE video_key=?", p![key])?;
            db.execute("DELETE FROM video WHERE video_key=?", p![key])?;
            if let Some(url) = inspected_url {
                db.execute("DELETE FROM browser WHERE id=1 AND url=?", p![url])?;
            }
            db.execute("UPDATE deleted_video SET complete=1 WHERE video_key=?", p![key])?;
            Ok(())
        })
    }

    /// The video's summary row: the stored JSON (if one reply passed) and all summary calls' usage and cost.
    /// Only a row made for this video row counts (see `summary.video_entry`).
    pub(crate) fn summary(&self, key: &str) -> R<Option<Summary>> {
        Ok(self.db.query_one(
            "SELECT s.body,s.input_amount,s.output_amount,s.cost_krw,s.failure FROM summary s
             JOIN video v ON v.video_key=s.video_key AND v.entry=s.video_entry WHERE s.video_key=?",
            p![key],
        )?
            .map(|r| Summary { body: r[0].opt_text(), input: r[1].int(), output: r[2].int(), cost_krw: r[3].real(), failure: r[4].opt_text() }))
    }

    /// The video row's entry id, given a random one if it has none yet;
    /// `None` without a video. A row made again under the same key, by this
    /// build or an older one, starts without one and so is another entry.
    pub(crate) fn summary_entry(&self, key: &str) -> R<Option<String>> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|e| e.to_string())?;
        let fresh: String = random.iter().map(|b| format!("{b:02x}")).collect();
        self.library_write(|db| {
            db.execute("UPDATE video SET entry=? WHERE video_key=? AND entry IS NULL", p![fresh, key])?;
            Ok(db.query_one("SELECT entry FROM video WHERE video_key=?", p![key])?.and_then(|r| r[0].opt_text()))
        })
    }

    /// Puts `call`, the token of a summary call about to go out, on the
    /// video's summary row (made with no usage when there is none yet), if
    /// the video is still the entry `entry` the press was made on; `false`,
    /// and nothing written, if it is not. A row left from an earlier video
    /// row under the same key is dropped first, so its summary and cost
    /// never join the new video's.
    pub(crate) fn open_summary_call(&self, key: &str, call: &str, entry: &str) -> R<bool> {
        self.library_write(|db| {
            if local::owned(db)? && !local::deletions_cleaned(db, key)? { return Ok(false); }
            db.execute(
                "DELETE FROM summary WHERE video_key=? AND video_entry IS NOT (SELECT entry FROM video WHERE video_key=?)",
                p![key, key],
            )?;
            Ok(db.execute(
                &format!("INSERT INTO summary (video_key,updated_at,call,video_entry) SELECT ?,{NOW},?,entry FROM video WHERE video_key=? AND entry=?
                          AND NOT EXISTS(SELECT 1 FROM deleted_video WHERE video_key=video.video_key)
                          ON CONFLICT(video_key) DO UPDATE SET call=excluded.call, failure=NULL"),
                p![key, call, key, entry],
            )? > 0)
        })
    }

    /// Adds call `call`'s usage and cost, and stores `body` when it passed
    /// the checks (a failed reply keeps the earlier summary). Nothing is
    /// written, `false`, unless the row still holds `call` and the video is
    /// not being deleted: deleting the video during the call dropped the row
    /// and its token, and an entry made again under the same ids (a restore
    /// projects the same job id) has no such token.
    /// `failure` is the message of a reply that broke a value rule; a stored reply clears it.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn record_summary(&self, key: &str, call: &str, input: i64, output: i64, cost: f64, body: Option<&str>, failure: Option<&str>) -> R<bool> {
        if !cost.is_finite() || cost < 0.0 { return Err("invalid usage cost".into()); }
        self.library_write(|db| {
            let live = db.query_one(
                "SELECT 1 FROM summary s JOIN video v ON v.video_key=s.video_key AND v.entry=s.video_entry WHERE s.video_key=? AND s.call=?
                 AND NOT EXISTS(SELECT 1 FROM deleted_video WHERE video_key=s.video_key AND complete=0)",
                p![key, call],
            )?;
            if live.is_none() { return Ok(false); }
            if local::owned(db)? {
                if !local::deletions_cleaned(db, key)? { return Ok(false); }
                local::summary(db, key, body, input, output, cost)?;
                db.execute("UPDATE summary SET call=NULL, failure=? WHERE video_key=?", p![failure, key])?;
                return Ok(true);
            }
            db.execute(
                &format!("UPDATE summary SET body=COALESCE(?,body), input_amount=input_amount+?, output_amount=output_amount+?,
                 cost_krw=cost_krw+?, updated_at={NOW}, call=NULL, failure=? WHERE video_key=?"),
                p![body, input, output, cost, failure, key],
            )?;
            Ok(true)
        })
    }

    /// Ends call `call` with nothing stored and nothing billed: `message` says why.
    pub(crate) fn fail_summary(&self, key: &str, call: &str, message: &str) -> R<()> {
        self.library_write(|db| {
            db.execute(&format!("UPDATE summary SET call=NULL, failure=?, updated_at={NOW} WHERE video_key=? AND call=?"), p![message, key, call])?;
            Ok(())
        })
    }

    pub(crate) fn recommendation_summaries(&self, playlist: &str) -> R<(Vec<Value>, usize)> {
        let rows = self.db.query(
            "SELECT v.video_key, v.title, s.body
             FROM playlist_entry e LEFT JOIN video v ON v.video_key=e.video_key
             LEFT JOIN summary s ON s.video_key=v.video_key AND s.video_entry=v.entry
                AND NOT EXISTS(SELECT 1 FROM deleted_video d WHERE d.video_key=v.video_key)
             WHERE e.playlist_id=?
             ORDER BY e.position, e.video_key",
            p![playlist],
        )?;
        let summaries: Vec<_> = rows.iter().filter_map(|row| {
            let summary = serde_json::from_str::<Value>(&row[2].text()).ok()?;
            summary.is_object().then(|| json!({"video_key":row[0].text(),"title":row[1].text(),"summary":summary}))
        }).collect();
        let left_out = rows.len() - summaries.len();
        Ok((summaries, left_out))
    }

    pub(crate) fn recommendation_exclusions(&self) -> R<std::collections::BTreeSet<String>> {
        Ok(self.db.query("SELECT video_key FROM video UNION SELECT video_id FROM recommendation_dismissal", &[])?
            .iter().map(|row| row[0].text()).collect())
    }

    pub(crate) fn recommendation(&self, id: &str) -> R<Value> {
        let row = self.db.query_one("SELECT body FROM playlist_recommendation WHERE playlist_id=?", p![id])?;
        row.map(|row| serde_json::from_str(&row[0].text()).map_err(|_| "invalid stored recommendation".into()))
            .unwrap_or(Ok(Value::Null))
    }

    pub(crate) fn save_recommendation(&self, id: &str, value: &Value) -> R<()> {
        self.library_write(|db| {
            db.execute("INSERT INTO playlist_recommendation (playlist_id,body)
                SELECT id,? FROM playlist WHERE id=?
                ON CONFLICT(playlist_id) DO UPDATE SET body=excluded.body", p![value.to_string(),id])?;
            Ok(())
        })
    }

    pub(crate) fn dismiss_recommendation(&self, video_id: &str) -> R<()> {
        self.library_write(|db| {
            db.execute("INSERT OR IGNORE INTO recommendation_dismissal (video_id) VALUES (?)", p![video_id])?;
            Ok(())
        })
    }

    pub fn playlist_exists(&self, id: &str) -> R<bool> {
        Ok(self.db.query_one("SELECT id FROM playlist WHERE id=?", p![id])?.is_some())
    }

    pub fn create_playlist(&self, id: &str, name: &str) -> R<()> {
        self.library_write(|db| {
            db.execute("INSERT INTO playlist (id,name,position) SELECT ?,?,COALESCE(MAX(position),-1)+1 FROM playlist", p![id, name])?;
            local::write(db, Change::PlaylistName { id:id.into(), name:name.into() })?;
            let position = db.query_one("SELECT position FROM playlist WHERE id=?", p![id])?.ok_or("missing playlist")?[0].int();
            local::write(db, Change::PlaylistOrder { id:id.into(), position })?;
            Ok(())
        })
    }

    pub fn rename_playlist(&self, id: &str, name: &str) -> R<()> {
        self.library_write(|db| {
            if db.execute("UPDATE playlist SET name=? WHERE id=? AND name!=?", p![name,id,name])? != 0 {
                local::write(db, Change::PlaylistName { id:id.into(),name:name.into() })?;
            }
            Ok(())
        })
    }

    pub fn delete_playlist(&self, id: &str) -> R<()> {
        self.library_write(|db| {
            local::write(db, Change::DeletePlaylist { id:id.into() })?;
            db.execute("DELETE FROM playlist_entry WHERE playlist_id=?", p![id])?;
            db.execute("DELETE FROM playlist_recommendation WHERE playlist_id=?", p![id])?;
            db.execute("DELETE FROM playlist WHERE id=?", p![id])?;
            Ok(())
        })
    }

    pub fn add_entry(&self, id: &str, key: &str, page: &str, site: &str, title: &str) -> R<()> {
        self.library_write(|db| {
            db.execute(&format!("INSERT OR IGNORE INTO video (video_key,page_url,site,title,duration_ms,created_at) VALUES (?,?,?,?,0,{NOW})"), p![key,page,site,title])?;
            db.execute("INSERT OR IGNORE INTO playlist_entry (playlist_id,video_key,position) SELECT ?,?,COALESCE(MAX(position),-1)+1 FROM playlist_entry WHERE playlist_id=?", p![id,key,id])?;
            if local::owned(db)? {
                local::video(db, key)?;
                local::write(db, Change::EntryPresence { id:id.into(), key:key.into(), present:true })?;
                let position = db.query_one("SELECT position FROM playlist_entry WHERE playlist_id=? AND video_key=?", p![id,key])?.ok_or("missing playlist entry")?[0].int();
                local::write(db, Change::EntryOrder { id:id.into(), key:key.into(), position })?;
            }
            Ok(())
        })
    }

    pub fn remove_entry(&self, id: &str, key: &str) -> R<()> {
        self.library_write(|db| {
            db.execute("DELETE FROM playlist_entry WHERE playlist_id=? AND video_key=?", p![id,key])?;
            local::write(db, Change::EntryPresence { id:id.into(),key:key.into(),present:false })?;
            Ok(())
        })
    }

    pub fn move_library_item(&self, id: &str, key: Option<&str>, delta: i64) -> R<()> {
        self.library_write(|db| {
            let rows = if key.is_some() {
                db.query("SELECT video_key FROM playlist_entry WHERE playlist_id=? ORDER BY position,video_key", p![id])?
            } else {
                db.query("SELECT id FROM playlist ORDER BY position,id", &[])?
            };
            let mut ids = rows.iter().map(|r| r[0].text()).collect::<Vec<_>>();
            let from = ids.iter().position(|v| v == key.unwrap_or(id)).ok_or("missing item")?;
            // Any step, clamped at the ends; the items between shift by one place. Saturating, so a
            // delta near the i64 limits lands at an end instead of wrapping or panicking.
            let to = (from as i64).saturating_add(delta).clamp(0, ids.len() as i64 - 1) as usize;
            let moved = ids.remove(from);
            ids.insert(to, moved);
            for (i, value) in ids.iter().enumerate() {
                if key.is_some() {
                    if db.execute("UPDATE playlist_entry SET position=? WHERE playlist_id=? AND video_key=? AND position!=?", p![i as i64,id,value,i as i64])? != 0 {
                        local::write(db, Change::EntryOrder { id:id.into(),key:value.clone(),position:i as i64 })?;
                    }
                } else {
                    if db.execute("UPDATE playlist SET position=? WHERE id=? AND position!=?", p![i as i64,value,i as i64])? != 0 {
                        local::write(db, Change::PlaylistOrder { id:value.clone(),position:i as i64 })?;
                    }
                }
            }
            Ok(())
        })
    }
}
