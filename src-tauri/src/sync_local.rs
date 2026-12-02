//! Called inside the originating Store transaction, never by incoming projection.
use super::*;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS sync_job_context (job_id TEXT PRIMARY KEY, deletions TEXT NOT NULL)
;CREATE TABLE IF NOT EXISTS sync_cleanup_context (video_key TEXT PRIMARY KEY, deletions TEXT NOT NULL)
;CREATE TABLE IF NOT EXISTS sync_peer (certificate TEXT PRIMARY KEY, expires_at INTEGER NOT NULL)
";

pub(crate) fn owned(db: &Db) -> Result<bool> {
    Ok(db
        .query_one(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='sync_meta'",
            &[],
        )?
        .is_some())
}

pub(crate) fn write(db: &Db, change: Change) -> Result<()> {
    if !owned(db)? {
        return Ok(());
    }
    let seen = change
        .video_key()
        .map(|key| deletion_marks(db, key))
        .transpose()?
        .unwrap_or_default();
    append(db, change, seen, false)?;
    Ok(())
}

pub(crate) fn video(db: &Db, key: &str) -> Result<()> {
    if !owned(db)? {
        return Ok(());
    }
    let row = db
        .query_one(
            "SELECT page_url,title FROM video WHERE video_key=?",
            p![key],
        )?
        .ok_or("missing owned video")?;
    write(
        db,
        Change::Video {
            video: Video {
                key: key.into(),
                page_url: row[0].text(),
                title: row[1].text(),
            },
        },
    )
}

pub(crate) fn summary(db: &Db, key: &str, body: Option<&str>, input: i64, output: i64, cost_krw: f64) -> Result<()> {
    write(db, Change::Summary {
        key: key.into(),
        summary: Summary { body: SummaryBody::parse(body)?, input, output, cost_krw, legacy_entry: None },
    })?;
    if !super::library::project_summary(db, key)? {
        return Err("missing saved translation for summary".into());
    }
    db.execute("DELETE FROM sync_dirty WHERE kind='summary' AND key=?", p![key])?;
    Ok(())
}

fn append(
    db: &Db,
    change: Change,
    seen_deletions: Deletions,
    allow_deleted: bool,
) -> Result<Option<Record>> {
    let meta = db
        .query_one("SELECT replica,clock FROM sync_meta WHERE id=1", &[])?
        .ok_or("missing sync metadata")?;
    let record = Record {
        stamp: Stamp {
            replica: meta[0].text(),
            clock: meta[1].int().checked_add(1).ok_or("sync clock exhausted")?,
        },
        change,
        seen_deletions,
    };
    record.validate()?;
    if suppressed(db, &record)? {
        if allow_deleted {
            return Ok(None);
        }
        return Err("sync item was deleted; fresh confirmation is required".into());
    }
    merge(db, &record)?;
    Ok(Some(record))
}

pub(crate) fn capture_job(db: &Db, id: &str, key: &str) -> Result<()> {
    if !owned(db)? {
        return Ok(());
    }
    let context =
        serde_json::to_string(&deletion_marks(db, key)?).map_err(|_| "invalid deletion context")?;
    db.execute("INSERT INTO sync_job_context VALUES (?,?)", p![id, context])?;
    Ok(())
}

pub(crate) fn deletions_cleaned(db: &Db, key: &str) -> Result<bool> {
    // A queued remote deletion may not yet have projected its local cleanup marker.
    let marks = deletion_marks(db, key)?;
    if marks.is_empty() {
        return Ok(true);
    }
    let saved = db.query_one(
        "SELECT deletions FROM sync_cleanup_context WHERE video_key=?",
        p![key],
    )?;
    let context: Option<Deletions> = saved
        .map(|r| serde_json::from_str(&r[0].text()).map_err(|_| "invalid cleanup context"))
        .transpose()?;
    Ok(context.as_ref() == Some(&marks))
}

pub(crate) fn finish_job(db: &Db, id: &str) -> Result<()> {
    if !owned(db)? {
        return Ok(());
    }
    let row = db.query_one("SELECT v.video_key,v.page_url,v.title,v.duration_ms,v.source_language,v.terms,j.translation_model,j.cost_krw,c.deletions FROM job j JOIN video v ON v.video_key=j.video_key JOIN sync_job_context c ON c.job_id=j.id WHERE j.id=? AND j.stage='ready'", p![id])?.ok_or("missing owned job context")?;
    let key = row[0].text();
    let cues = db
        .query(
            "SELECT start_ms,end_ms,source_text,text_ko FROM cue WHERE video_key=? ORDER BY seq",
            p![&key],
        )?
        .iter()
        .map(|r| {
            Ok(Cue {
                start_ms: r[0].int(),
                end_ms: r[1].int(),
                source_text: r[2].text(),
                text_ko: r[3].opt_text().ok_or("incomplete translation")?,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let terms = row[5]
        .opt_text()
        .map(|s| serde_json::from_str(&s).map_err(|_| "invalid glossary".to_string()))
        .transpose()?
        .unwrap_or_default();
    let context =
        serde_json::from_str(&row[8].text()).map_err(|_| "invalid job deletion context")?;
    let change = Change::Translation {
        translation: Translation {
            video: Video {
                key: key.clone(),
                page_url: row[1].text(),
                title: row[2].text(),
            },
            duration_ms: row[3].int(),
            source_language: row[4].opt_text(),
            terms,
            model: row[6].text(),
            cost_krw: row[7].real(),
            cues,
        },
    };
    // A deletion received during processing still wins; job completion cannot supply new consent.
    if let Some(record) = append(db, change, context, true)? {
        db.execute("INSERT INTO sync_selected_translation VALUES (?,?) ON CONFLICT(video_key) DO UPDATE SET identity=excluded.identity", p![key,record.identity()])?;
    }
    Ok(())
}

pub(crate) fn delete_video(db: &Db, key: &str) -> Result<()> {
    if !owned(db)? {
        return Ok(());
    }
    if db
        .query_one(
            "SELECT video_key FROM deleted_video WHERE video_key=? AND complete=0",
            p![key],
        )?
        .is_none()
    {
        write(db, Change::DeleteVideo { key: key.into() })?;
    }
    Ok(())
}

pub(crate) fn retained_cost(db: &Db, key: &str) -> Result<f64> {
    if !owned(db)? { return Ok(0.0); }
    let prefix = format!("t/{key}/");
    let mut after = prefix.clone();
    let end = format!("{prefix}~");
    let mut cost: f64 = 0.0;
    // Read one bounded completed response at a time, including versions never projected here.
    while let Some(row) = db.query_one("SELECT identity,body FROM sync_record WHERE identity>? AND identity<? ORDER BY identity LIMIT 1", p![&after,&end])? {
        after = row[0].text();
        let record = super::library::decode(&row[1].text())?;
        match record.change {
            Change::Translation { translation } if translation.video.key == key => cost = cost.max(translation.cost_krw),
            _ => return Err("invalid retained translation".into()),
        }
    }
    Ok(cost)
}

pub(crate) fn select_translation(db: &Db, key: &str, identity: &str) -> Result<()> {
    if !owned(db)? { return Err("saved version unavailable".into()); }
    if db.query_one("SELECT id FROM job WHERE video_key=? AND stage IN ('downloading','writing','translating')", p![key])?.is_some()
        || db.query_one("SELECT video_key FROM deleted_video WHERE video_key=?", p![key])?.is_some()
        || !deletions_cleaned(db, key)? { return Err("saved version unavailable".into()); }
    let body = db.query_one("SELECT body FROM sync_record WHERE video_key=? AND identity=? AND identity LIKE 't/%'", p![key,identity])?
        .ok_or("saved version unavailable")?[0].text();
    let record = super::library::decode(&body)?;
    if !matches!(record.change, Change::Translation { .. }) { return Err("invalid saved version".into()); }
    if db.query_one("SELECT identity FROM sync_selected_translation WHERE video_key=? AND identity=?", p![key,identity])?.is_some() { return Ok(()); }
    append(db, record.change, record.seen_deletions, false)?;
    if !super::library::video(db, key)? { return Err("saved version unavailable".into()); }
    db.execute("DELETE FROM sync_dirty WHERE kind='video' AND key=?", p![key])?;
    Ok(())
}

/// The selected saved version of `key`, as recorded.
pub(crate) fn selected_translation(db: &Db, key: &str) -> Result<Translation> {
    let identity = db.query_one("SELECT identity FROM sync_selected_translation WHERE video_key=?", p![key])?.ok_or("no saved version is selected")?[0].text();
    let body = db.query_one("SELECT body FROM sync_record WHERE video_key=? AND identity=? AND identity LIKE 't/%'", p![key, identity])?
        .ok_or("saved version unavailable")?[0].text();
    let Change::Translation { translation } = super::library::decode(&body)?.change else { return Err("invalid saved version".into()) };
    Ok(translation)
}

pub(crate) fn repair_silent_cue(db: &Db, key: &str, identity: &str, inspected: &crate::store::Cue) -> Result<String> {
    if !owned(db)? { return Err("repair requires a retained saved version".into()); }
    if db.query_one("SELECT id FROM job WHERE video_key=? AND stage IN ('downloading','writing','translating')", p![key])?.is_some()
        || db.query_one("SELECT video_key FROM deleted_video WHERE video_key=?", p![key])?.is_some()
        || !deletions_cleaned(db, key)? { return Err("saved version unavailable".into()); }
    if db.query_one("SELECT identity FROM sync_selected_translation WHERE video_key=? AND identity=?", p![key,identity])?.is_none() {
        return Err("selected version changed; inspect it again before repair".into());
    }
    let body = db.query_one("SELECT body FROM sync_record WHERE video_key=? AND identity=? AND identity LIKE 't/%'", p![key,identity])?
        .ok_or("saved version unavailable")?[0].text();
    let record = super::library::decode(&body)?;
    let Change::Translation { mut translation } = record.change else { return Err("invalid saved version".into()); };
    let seq = usize::try_from(inspected.seq).map_err(|_| "cue unavailable")?;
    if seq >= translation.cues.len() || translation.cues.len() < 2 { return Err("repair must retain valid speech".into()); }
    let cue = &translation.cues[seq];
    if cue.start_ms != inspected.start_ms || cue.end_ms != inspected.end_ms
        || cue.source_text != inspected.source_text || Some(&cue.text_ko) != inspected.text_ko.as_ref() {
        return Err("inspected cue changed; inspect it again before repair".into());
    }
    if db.query_one("SELECT seq FROM cue WHERE video_key=? AND seq=? AND start_ms=? AND end_ms=? AND source_text=? AND text_ko=?",
        p![key,seq as i64,cue.start_ms,cue.end_ms,&cue.source_text,&cue.text_ko])?.is_none() {
        return Err("saved cue changed; inspect it again before repair".into());
    }
    translation.cues.remove(seq);
    let jobs = db.query_one("SELECT COALESCE(MAX(cost_krw),0) FROM job WHERE video_key=?", p![key])?.ok_or("missing cost summary")?[0].real();
    translation.cost_krw = translation.cost_krw.max(jobs).max(retained_cost(db, key)?);
    let replacement = append(db, Change::Translation { translation }, record.seen_deletions, false)?
        .ok_or("repair did not publish a replacement")?;
    if !super::library::video(db, key)? { return Err("repair projection unavailable".into()); }
    db.execute("DELETE FROM sync_dirty WHERE kind='video' AND key=?", p![key])?;
    Ok(replacement.identity())
}

pub(crate) fn cleanup_video(db: &Db, key: &str) -> Result<()> {
    if !owned(db)? {
        return Ok(());
    }
    db.execute(
        "DELETE FROM sync_job_context WHERE job_id IN (SELECT id FROM job WHERE video_key=?)",
        p![key],
    )?;
    db.execute(
        "DELETE FROM sync_selected_translation WHERE video_key=?",
        p![key],
    )?;
    // Cleanup can follow a page that also carries an explicitly restored video.
    for kind in ["video", "playback"] {
        db.execute("INSERT OR IGNORE INTO sync_dirty VALUES (?,?)", p![kind,key])?;
    }
    let context =
        serde_json::to_string(&deletion_marks(db, key)?).map_err(|_| "invalid cleanup context")?;
    db.execute("INSERT INTO sync_cleanup_context VALUES (?,?) ON CONFLICT(video_key) DO UPDATE SET deletions=excluded.deletions", p![key,context])?;
    Ok(())
}
