//! Device-local subtitle-explanation records: conversations, turns, visual
//! artifacts, bounded interaction state and provider request attempts. Nothing
//! here is published to the LAN journal; the account library file is the
//! account scope, `video_entry` is the video row's entry identity, and a
//! conversation also carries the selected subtitle version's digest and range.

use super::*;
use serde_json::{json, Value};

/// The conversation's fixed passage context and the selected Korean range.
#[derive(Debug, Clone)]
pub(crate) struct Conversation {
    pub id: String,
    pub video_key: String,
    pub video_entry: String,
    pub subtitle_version_digest: String,
    pub cue_seq: i64,
    pub start_utf16: i64,
    pub end_utf16: i64,
    pub requested_start_utf16: i64,
    pub requested_end_utf16: i64,
    pub selected_text: String,
    pub title: String,
    pub source_sentence: String,
    pub before: Vec<String>,
    pub after: Vec<String>,
    pub terms: Vec<Value>,
    /// The first answer's topic title; `None` for conversations made before it existed or without one.
    pub topic_title: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub(crate) struct Turn {
    pub seq: i64,
    pub question: Option<String>,
    pub blocks: Value,
    pub attempt_id: String,
    pub created_at: String,
}

#[derive(Debug, Clone)]
pub(crate) struct Attempt {
    pub id: String,
    pub conversation_id: Option<String>,
    pub video_key: String,
    pub video_entry: String,
    pub kind: String,
    pub subtitle_version_digest: Option<String>,
    pub message: Option<String>,
    pub owner: String,
    pub state: String,
    pub status: Option<i64>,
    pub error: Option<String>,
    pub error_message: Option<String>,
    pub input: Option<i64>,
    pub output: Option<i64>,
    pub cost_krw: Option<f64>,
    pub model: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub(crate) struct ConversationView {
    pub conversation: Conversation,
    pub turns: Vec<Turn>,
    pub state: Option<Value>,
    pub attempts: Vec<Attempt>,
    pub cost_krw: f64,
}

#[derive(Debug, Clone)]
pub(crate) struct ConversationSummary {
    pub id: String,
    pub subtitle_version_digest: String,
    pub cue_seq: i64,
    pub start_utf16: i64,
    pub end_utf16: i64,
    pub selected_text: String,
    pub topic_title: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    pub turns: i64,
    pub cost_krw: f64,
}

pub(crate) struct NewConversation<'a> {
    pub id: &'a str,
    pub video_key: &'a str,
    pub video_entry: &'a str,
    pub subtitle_version_digest: &'a str,
    pub cue_seq: i64,
    pub start_utf16: i64,
    pub end_utf16: i64,
    pub requested_start_utf16: i64,
    pub requested_end_utf16: i64,
    pub selected_text: &'a str,
    pub title: &'a str,
    pub source_sentence: &'a str,
    pub before: &'a [String],
    pub after: &'a [String],
    pub terms: &'a [Value],
}

pub(crate) struct NewAttempt<'a> {
    pub id: &'a str,
    pub conversation_id: &'a str,
    pub video_key: &'a str,
    pub video_entry: &'a str,
    pub kind: &'a str,
    pub subtitle_version_digest: Option<&'a str>,
    pub message: Option<&'a str>,
    pub owner: &'a str,
    pub model: &'a str,
    pub input_usd_per_million: f64,
    pub output_usd_per_million: f64,
    pub krw_per_usd: f64,
}

pub(crate) enum Outcome<'a> {
    Succeeded { blocks: &'a Value },
    Invalid { status: u16, error: &'a str, message: &'a str },
    Failed { status: u16, error: &'a str, message: &'a str },
}

pub(crate) struct Finish<'a> {
    pub id: &'a str,
    pub owner: &'a str,
    pub usage: Option<(i64, i64)>,
    pub cost_krw: Option<f64>,
    pub outcome: Outcome<'a>,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Claim {
    Missing,
    Replay,
    Claimed,
    NotLive,
    Busy,
}

#[derive(Debug, PartialEq)]
pub(crate) enum Finished {
    /// The answer turn or the failed attempt was written.
    Stored,
    /// The attempt was no longer the live one; usage was kept, content was not.
    NotLive(String),
    Missing,
}

fn opt_int(v: &Val) -> Option<i64> {
    match v {
        Val::Null => None,
        Val::Int(i) => Some(*i),
        Val::Real(r) => Some(*r as i64),
        Val::Text(s) => s.parse().ok(),
    }
}

fn opt_real(v: &Val) -> Option<f64> {
    match v {
        Val::Null => None,
        Val::Int(i) => Some(*i as f64),
        Val::Real(r) => Some(*r),
        Val::Text(s) => s.parse().ok(),
    }
}

fn attempt(r: &Row) -> Attempt {
    Attempt {
        id: r[0].text(),
        conversation_id: r[1].opt_text(),
        video_key: r[2].text(),
        video_entry: r[3].text(),
        kind: r[4].text(),
        subtitle_version_digest: r[5].opt_text(),
        message: r[6].opt_text(),
        owner: r[7].text(),
        state: r[8].text(),
        status: opt_int(&r[9]),
        error: r[10].opt_text(),
        error_message: r[11].opt_text(),
        input: opt_int(&r[12]),
        output: opt_int(&r[13]),
        cost_krw: opt_real(&r[14]),
        model: r[15].text(),
        created_at: r[16].text(),
        updated_at: r[17].text(),
    }
}

const ATTEMPT_COLS: &str = "id,conversation_id,video_key,video_entry,kind,subtitle_version_digest,message,owner,state,status,error,error_message,\
    input_amount,output_amount,cost_krw,model,created_at,updated_at";

fn conversation(r: &Row) -> R<Conversation> {
    let list = |s: String| serde_json::from_str::<Vec<String>>(&s).map_err(|_| "invalid explanation context".to_string());
    let terms = serde_json::from_str::<Vec<Value>>(&r[12].text()).map_err(|_| "invalid explanation terms".to_string());
    Ok(Conversation {
        id: r[0].text(),
        video_key: r[1].text(),
        video_entry: r[2].text(),
        subtitle_version_digest: r[3].text(),
        cue_seq: r[4].int(),
        start_utf16: r[5].int(),
        end_utf16: r[6].int(),
        selected_text: r[7].text(),
        title: r[8].text(),
        source_sentence: r[9].text(),
        before: list(r[10].text())?,
        after: list(r[11].text())?,
        terms: terms?,
        created_at: r[13].text(),
        updated_at: r[14].text(),
        requested_start_utf16: r[15].int(),
        requested_end_utf16: r[16].int(),
        topic_title: r[17].opt_text(),
    })
}

const CONVERSATION_COLS: &str = "id,video_key,video_entry,subtitle_version_digest,cue_seq,start_utf16,end_utf16,selected_text,title,\
    source_sentence,before_json,after_json,terms_json,created_at,updated_at,\
    COALESCE(requested_start_utf16,start_utf16),COALESCE(requested_end_utf16,end_utf16),topic_title";

#[test]
fn legacy_explanation_ranges_remain_the_requested_identity() {
    let db = Db::open(Path::new(":memory:")).unwrap();
    db.exec(SCHEMA).unwrap();
    // A file written before the requested range and topic title columns existed.
    db.exec("ALTER TABLE explanation_conversation DROP COLUMN requested_start_utf16;
             ALTER TABLE explanation_conversation DROP COLUMN requested_end_utf16;
             ALTER TABLE explanation_conversation DROP COLUMN topic_title;
             INSERT INTO explanation_conversation VALUES ('old','v','entry','digest',1,3,7,'어텐션만','title','source','[]','[]','[]','then','then')").unwrap();
    add_columns(&db).unwrap();
    let row = db.query_one(&format!("SELECT {CONVERSATION_COLS} FROM explanation_conversation"), &[]).unwrap().unwrap();
    let c = conversation(&row).unwrap();
    assert_eq!((c.requested_start_utf16, c.requested_end_utf16), (3, 7));
    assert_eq!(c.selected_text, "어텐션만");
    assert_eq!(c.title, "title", "the video title stays in its own column");
    assert_eq!(c.topic_title, None, "an older conversation has no topic title");
}

fn live_entry(db: &Db, key: &str, entry: &str) -> R<bool> {
    Ok(db
        .query_one(
            "SELECT 1 FROM video v WHERE v.video_key=? AND v.entry=? AND NOT EXISTS(SELECT 1 FROM deleted_video d WHERE d.video_key=v.video_key)",
            p![key, entry],
        )?
        .is_some())
}

fn turn(r: &Row) -> R<Turn> {
    Ok(Turn {
        seq: r[0].int(),
        question: r[1].opt_text(),
        blocks: serde_json::from_str(&r[2].text()).map_err(|_| "invalid explanation answer".to_string())?,
        attempt_id: r[3].text(),
        created_at: r[4].text(),
    })
}

/// The conversation's artifacts, turns, state and attempts go; an attempt keeps
/// its id, usage, cost, model and applied rates as a minimal billing record.
/// `error` names why the content went: the video was deleted or replaced, or
/// the reader deleted the conversation.
fn purge_conversation(db: &Db, id: &str, error: &str) -> R<()> {
    db.execute("DELETE FROM explanation_artifact WHERE conversation_id=?", p![id])?;
    db.execute("DELETE FROM explanation_turn WHERE conversation_id=?", p![id])?;
    db.execute("DELETE FROM explanation_state WHERE conversation_id=?", p![id])?;
    db.execute("DELETE FROM explanation_conversation WHERE id=?", p![id])?;
    db.execute(
        &format!(
            "UPDATE explanation_attempt SET conversation_id=NULL, message=NULL, status=410, error=?, error_message=NULL,
             state=CASE WHEN state IN ('pending','running') THEN 'invalidated' ELSE state END, updated_at={NOW} WHERE conversation_id=?"
        ),
        p![error, id],
    )?;
    Ok(())
}

impl Store {
    pub(crate) fn explanation_write<T>(&self, f: impl FnOnce(&Db) -> R<T>) -> R<T> {
        let db = Db::open(&self.path)?;
        db.exec("BEGIN IMMEDIATE")?;
        let result = f(&db);
        db.exec(if result.is_ok() { "COMMIT" } else { "ROLLBACK" })?;
        result
    }

    pub(crate) fn explanation_attempt(&self, id: &str) -> R<Option<Attempt>> {
        Ok(self.db.query_one(&format!("SELECT {ATTEMPT_COLS} FROM explanation_attempt WHERE id=?"), p![id])?.as_ref().map(attempt))
    }

    /// The video row's entry identity without assigning one; `None` when the
    /// row has never had a summary or explanation and none after a deletion.
    pub(crate) fn video_entry(&self, key: &str) -> R<Option<String>> {
        Ok(self.db.query_one("SELECT entry FROM video WHERE video_key=?", p![key])?.and_then(|r| r[0].opt_text()))
    }

    /// Marks this attempt's unfinished work of another process as interrupted.
    pub(crate) fn interrupt_explanation_attempt(&self, id: &str) -> R<()> {
        self.explanation_write(|db| {
            if let Some(a) = db.query_one(&format!("SELECT {ATTEMPT_COLS} FROM explanation_attempt WHERE id=?"), p![id])?.as_ref().map(attempt) {
                interrupt(db, a.conversation_id.as_deref(), None)?;
            }
            Ok(())
        })
    }

    /// Inserts the conversation and its pending attempt in one transaction;
    /// `false` when another thread or process wrote the same submission id
    /// first (nothing is inserted then).
    pub(crate) fn create_explanation_initial(&self, c: &NewConversation<'_>, a: &NewAttempt<'_>) -> R<bool> {
        self.explanation_write(|db| {
            if !live_entry(db, a.video_key, a.video_entry)? {
                return Ok(false);
            }
            let made = db.execute(
                &format!(
                    "INSERT INTO explanation_attempt (id,conversation_id,video_key,video_entry,kind,subtitle_version_digest,message,owner,state,
                     model,input_usd_per_million,output_usd_per_million,krw_per_usd,created_at,updated_at)
                     VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?,?,{NOW},{NOW}) ON CONFLICT(id) DO NOTHING"
                ),
                p![a.id, a.conversation_id, a.video_key, a.video_entry, a.kind, a.subtitle_version_digest, a.message, a.owner, a.model,
                   a.input_usd_per_million, a.output_usd_per_million, a.krw_per_usd],
            )?;
            if made == 0 {
                return Ok(false);
            }
            db.execute(
                &format!(
                    "INSERT INTO explanation_conversation (id,video_key,video_entry,subtitle_version_digest,cue_seq,start_utf16,end_utf16,
                     selected_text,title,source_sentence,before_json,after_json,terms_json,requested_start_utf16,requested_end_utf16,created_at,updated_at)
                     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,{NOW},{NOW})"
                ),
                p![c.id, c.video_key, c.video_entry, c.subtitle_version_digest, c.cue_seq, c.start_utf16, c.end_utf16, c.selected_text,
                   c.title, c.source_sentence, json!(c.before).to_string(), json!(c.after).to_string(), json!(c.terms).to_string(), c.requested_start_utf16, c.requested_end_utf16],
            )?;
            Ok(true)
        })
    }

    /// Inserts a pending follow-up attempt while the conversation still belongs
    /// to this video entry; `false` when the submission id already exists.
    pub(crate) fn create_explanation_followup(&self, a: &NewAttempt<'_>) -> R<Option<bool>> {
        self.explanation_write(|db| {
            let Some(row) = db.query_one("SELECT video_key,video_entry,subtitle_version_digest FROM explanation_conversation WHERE id=?", p![a.conversation_id])? else {
                return Ok(None);
            };
            if row[0].text() != a.video_key || row[1].text() != a.video_entry || !live_entry(db, a.video_key, a.video_entry)? {
                return Ok(None);
            }
            let made = db.execute(
                &format!(
                    "INSERT INTO explanation_attempt (id,conversation_id,video_key,video_entry,kind,subtitle_version_digest,message,owner,state,
                     model,input_usd_per_million,output_usd_per_million,krw_per_usd,created_at,updated_at)
                     VALUES (?,?,?,?,?,?,?,?,'pending',?,?,?,?,{NOW},{NOW}) ON CONFLICT(id) DO NOTHING"
                ),
                p![a.id, a.conversation_id, a.video_key, a.video_entry, a.kind, a.subtitle_version_digest, a.message, a.owner, a.model,
                   a.input_usd_per_million, a.output_usd_per_million, a.krw_per_usd],
            )?;
            Ok(Some(made != 0))
        })
    }

    /// Moves this process's pending attempt to `running`. Another process's
    /// unfinished attempts on the conversation become `interrupted` and are
    /// never resent; a running attempt of this process (another thread) is busy.
    pub(crate) fn claim_explanation_attempt(&self, id: &str, owner: &str) -> R<Claim> {
        self.explanation_write(|db| {
            let Some(a) = db.query_one(&format!("SELECT {ATTEMPT_COLS} FROM explanation_attempt WHERE id=?"), p![id])?.as_ref().map(attempt) else {
                return Ok(Claim::Missing);
            };
            if a.state != "pending" {
                return Ok(Claim::Replay);
            }
            if a.owner != owner {
                interrupt(db, a.conversation_id.as_deref(), None)?;
                return Ok(Claim::Replay);
            }
            if !live_entry(db, &a.video_key, &a.video_entry)? {
                db.execute(
                    &format!("UPDATE explanation_attempt SET state='invalidated', status=410, error='video_deleted', error_message=NULL, updated_at={NOW} WHERE id=?"),
                    p![id],
                )?;
                return Ok(Claim::NotLive);
            }
            if let Some(conversation) = a.conversation_id.as_deref() {
                interrupt(db, a.conversation_id.as_deref(), Some(id))?;
                if db.query_one("SELECT 1 FROM explanation_attempt WHERE conversation_id=? AND state='running' AND id<>?", p![conversation, id])?.is_some() {
                    return Ok(Claim::Busy);
                }
            }
            let moved = db.execute(
                &format!("UPDATE explanation_attempt SET state='running', status=NULL, error=NULL, error_message=NULL, updated_at={NOW} WHERE id=? AND state='pending'"),
                p![id],
            )?;
            Ok(if moved == 0 { Claim::Replay } else { Claim::Claimed })
        })
    }

    /// Ends this process's pending attempt when it will never be dispatched
    /// (the account changed while it waited). No provider request was sent, so
    /// the charge is a known zero; `false` when another writer already claimed
    /// or ended the attempt.
    pub(crate) fn abandon_explanation_attempt(&self, id: &str, owner: &str, status: u16, error: &str, message: &str) -> R<bool> {
        let updated = self.explanation_write(|db| {
            Ok(db.execute(
                &format!(
                    "UPDATE explanation_attempt SET state='failed', status=?, error=?, error_message=?, input_amount=0, output_amount=0,
                     cost_krw=0, updated_at={NOW} WHERE id=? AND owner=? AND state='pending'"
                ),
                p![status as i64, error, message, id, owner],
            )?)
        })?;
        Ok(updated > 0)
    }

    /// Writes the answer turn and its visual artifacts, or the failure, in one
    /// transaction, and only while this attempt is still the live one. Usage of
    /// a paid reply that can no longer be attached is kept on the attempt.
    pub(crate) fn finish_explanation_attempt(&self, f: &Finish<'_>) -> R<Finished> {
        if let Some(cost) = f.cost_krw {
            if !cost.is_finite() || cost < 0.0 {
                return Err("invalid usage cost".into());
            }
        }
        if let Some((input, output)) = f.usage {
            if input < 0 || output < 0 {
                return Err("invalid usage".into());
            }
        }
        self.explanation_write(|db| {
            let Some(a) = db.query_one(&format!("SELECT {ATTEMPT_COLS} FROM explanation_attempt WHERE id=?"), p![f.id])?.as_ref().map(attempt) else {
                return Ok(Finished::Missing);
            };
            let live = a.state == "running"
                && a.owner == f.owner
                && live_entry(db, &a.video_key, &a.video_entry)?
                && a.conversation_id.as_deref().is_some_and(|id| db.query_one("SELECT 1 FROM explanation_conversation WHERE id=?", p![id]).ok().flatten().is_some());
            if !live {
                let state = match a.state.as_str() {
                    "pending" | "running" => "invalidated",
                    other => other,
                };
                db.execute(
                    &format!(
                        "UPDATE explanation_attempt SET input_amount=COALESCE(input_amount,?), output_amount=COALESCE(output_amount,?),
                         cost_krw=COALESCE(cost_krw,?), state=?, updated_at={NOW} WHERE id=?"
                    ),
                    p![f.usage.map(|u| u.0), f.usage.map(|u| u.1), f.cost_krw, state, f.id],
                )?;
                return Ok(Finished::NotLive(state.to_string()));
            }
            let conversation = a.conversation_id.clone().ok_or("missing conversation")?;
            let input = f.usage.map(|u| u.0);
            let output = f.usage.map(|u| u.1);
            match &f.outcome {
                Outcome::Succeeded { blocks } => {
                    let seq = db.query_one("SELECT COALESCE(MAX(seq),-1)+1 FROM explanation_turn WHERE conversation_id=?", p![&conversation])?.unwrap()[0].int();
                    db.execute(
                        &format!("INSERT INTO explanation_turn (conversation_id,seq,question,blocks,attempt_id,created_at) VALUES (?,?,?,?,?,{NOW})"),
                        p![&conversation, seq, a.message.as_deref(), blocks.to_string(), f.id],
                    )?;
                    for (index, block) in blocks["blocks"].as_array().into_iter().flatten().enumerate() {
                        if block["kind"] == "visual" {
                            db.execute(
                                "INSERT INTO explanation_artifact (conversation_id,turn_seq,block_index,artifact_id,program,initial_state) VALUES (?,?,?,?,?,?)",
                                p![&conversation, seq, index as i64, block["id"].as_str().unwrap_or_default(), block["program"].as_str().unwrap_or_default(),
                                   block["initial_state"].to_string()],
                            )?;
                        }
                    }
                    // The first answer names the conversation; a follow-up never renames it.
                    if a.message.is_none() {
                        db.execute(
                            &format!("UPDATE explanation_conversation SET updated_at={NOW}, topic_title=COALESCE(topic_title,?) WHERE id=?"),
                            p![blocks.get("topic_title").and_then(Value::as_str), &conversation],
                        )?;
                    } else {
                        db.execute(&format!("UPDATE explanation_conversation SET updated_at={NOW} WHERE id=?"), p![&conversation])?;
                    }
                    db.execute(
                        &format!("UPDATE explanation_attempt SET state='succeeded', status=NULL, error=NULL, error_message=NULL, input_amount=?, output_amount=?, cost_krw=?, updated_at={NOW} WHERE id=?"),
                        p![input, output, f.cost_krw, f.id],
                    )?;
                }
                Outcome::Invalid { status, error, message } | Outcome::Failed { status, error, message } => {
                    let state = if matches!(f.outcome, Outcome::Invalid { .. }) { "invalid" } else { "failed" };
                    db.execute(
                        &format!(
                            "UPDATE explanation_attempt SET state=?, status=?, error=?, error_message=?, input_amount=?, output_amount=?, cost_krw=?,
                             updated_at={NOW} WHERE id=?"
                        ),
                        p![state, *status as i64, *error, *message, input, output, f.cost_krw, f.id],
                    )?;
                }
            }
            Ok(Finished::Stored)
        })
    }

    /// The stored conversation, or `None` after it was deleted or its video row
    /// was replaced. Unfinished attempts of another process (a restart) become
    /// `interrupted` here; no model is called by a read. Stale content of a
    /// replaced video row is removed, keeping only billing attempts.
    pub(crate) fn explanation_view(&self, id: &str, owner: &str) -> R<Option<ConversationView>> {
        self.explanation_write(|db| {
            let Some(row) = db.query_one(&format!("SELECT {CONVERSATION_COLS} FROM explanation_conversation WHERE id=?"), p![id])? else {
                return Ok(None);
            };
            let c = conversation(&row)?;
            if !live_entry(db, &c.video_key, &c.video_entry)? {
                purge_conversation(db, id, "video_deleted")?;
                return Ok(None);
            }
            interrupt(db, Some(id), None)?;
            let turns = db
                .query("SELECT seq,question,blocks,attempt_id,created_at FROM explanation_turn WHERE conversation_id=? ORDER BY seq", p![id])?
                .iter()
                .map(turn)
                .collect::<R<Vec<_>>>()?;
            let attempts = db
                .query(&format!("SELECT {ATTEMPT_COLS} FROM explanation_attempt WHERE conversation_id=? ORDER BY created_at, rowid"), p![id])?
                .iter()
                .map(attempt)
                .collect();
            let state = db.query_one("SELECT state FROM explanation_state WHERE conversation_id=?", p![id])?.and_then(|r| serde_json::from_str(&r[0].text()).ok());
            let cost = db.query_one("SELECT COALESCE(SUM(cost_krw),0) FROM explanation_attempt WHERE conversation_id=? AND cost_krw IS NOT NULL", p![id])?.unwrap()[0].real();
            let _ = owner;
            Ok(Some(ConversationView { conversation: c, turns, state, attempts, cost_krw: cost }))
        })
    }

    /// Conversations of the video's current entry, newest first. Conversations
    /// of an earlier entry (the video was deleted and made again) are removed.
    pub(crate) fn explanation_conversations(&self, key: &str, entry: &str) -> R<Vec<ConversationSummary>> {
        self.explanation_write(|db| {
            for stale in db.query("SELECT id FROM explanation_conversation WHERE video_key=? AND video_entry<>?", p![key, entry])? {
                purge_conversation(db, &stale[0].text(), "video_deleted")?;
            }
            let rows = db.query(
                "SELECT c.id,c.subtitle_version_digest,c.cue_seq,c.start_utf16,c.end_utf16,c.selected_text,c.created_at,c.updated_at,
                  (SELECT COUNT(*) FROM explanation_turn t WHERE t.conversation_id=c.id),
                  (SELECT COALESCE(SUM(a.cost_krw),0) FROM explanation_attempt a WHERE a.conversation_id=c.id AND a.cost_krw IS NOT NULL),
                  c.topic_title
                 FROM explanation_conversation c WHERE c.video_key=? AND c.video_entry=? ORDER BY c.created_at DESC, c.rowid DESC LIMIT 200",
                p![key, entry],
            )?;
            Ok(rows
                .iter()
                .map(|r| ConversationSummary {
                    id: r[0].text(),
                    subtitle_version_digest: r[1].text(),
                    cue_seq: r[2].int(),
                    start_utf16: r[3].int(),
                    end_utf16: r[4].int(),
                    selected_text: r[5].text(),
                    created_at: r[6].text(),
                    updated_at: r[7].text(),
                    turns: r[8].int(),
                    cost_krw: r[9].real(),
                    topic_title: r[10].opt_text(),
                })
                .collect())
        })
    }

    /// The conversation's turns in order, without a model call.
    pub(crate) fn explanation_turns(&self, id: &str) -> R<Vec<Turn>> {
        self.db
            .query("SELECT seq,question,blocks,attempt_id,created_at FROM explanation_turn WHERE conversation_id=? ORDER BY seq", p![id])?
            .iter()
            .map(turn)
            .collect()
    }

    /// Deletes one conversation — its turns, artifacts and visual state with it.
    /// Its attempts stay as minimal billing records without the conversation or
    /// message content. `false` when the conversation does not exist.
    pub(crate) fn delete_explanation(&self, id: &str) -> R<bool> {
        self.explanation_write(|db| {
            if db.query_one("SELECT 1 FROM explanation_conversation WHERE id=?", p![id])?.is_none() {
                return Ok(false);
            }
            purge_conversation(db, id, "explanation_deleted")?;
            Ok(true)
        })
    }

    /// Stores the bounded reader/visual interaction state. `None` clears it.
    pub(crate) fn save_explanation_state(&self, id: &str, state: Option<&Value>) -> R<bool> {
        self.explanation_write(|db| {
            let Some(row) = db.query_one("SELECT video_key,video_entry FROM explanation_conversation WHERE id=?", p![id])? else {
                return Ok(false);
            };
            if !live_entry(db, &row[0].text(), &row[1].text())? {
                return Ok(false);
            }
            match state {
                Some(state) => {
                    db.execute(
                        &format!("INSERT INTO explanation_state (conversation_id,state,updated_at) VALUES (?,?,{NOW})
                         ON CONFLICT(conversation_id) DO UPDATE SET state=excluded.state, updated_at=excluded.updated_at"),
                        p![id, state.to_string()],
                    )?;
                }
                None => {
                    db.execute("DELETE FROM explanation_state WHERE conversation_id=?", p![id])?;
                }
            }
            Ok(true)
        })
    }

    /// Known explanation charges of the video's current entry, how many
    /// attempts there are, and how many have unknown cost. Each attempt counts
    /// once; unknown usage is not zero.
    pub(crate) fn explanation_cost(&self, key: &str) -> R<(f64, i64, i64)> {
        let row = self.db.query_one(
            "SELECT COALESCE(SUM(a.cost_krw),0),COUNT(*),COALESCE(SUM(CASE WHEN a.cost_krw IS NULL THEN 1 ELSE 0 END),0)
             FROM explanation_attempt a JOIN video v ON v.video_key=a.video_key AND v.entry=a.video_entry WHERE a.video_key=?",
            p![key],
        )?;
        Ok(row.map(|r| (r[0].real(), r[1].int(), r[2].int())).unwrap_or((0.0, 0, 0)))
    }
}

/// Marks unfinished attempts of the conversation that this process does not
/// own as interrupted; they are never resent.
fn interrupt(db: &Db, conversation: Option<&str>, except: Option<&str>) -> R<()> {
    let Some(conversation) = conversation else { return Ok(()) };
    db.execute(
        &format!(
            "UPDATE explanation_attempt SET state='interrupted', status=409, error='attempt_interrupted', error_message=NULL, updated_at={NOW}
             WHERE conversation_id=? AND state IN ('pending','running') AND owner<>? AND id IS NOT ?"
        ),
        p![conversation, crate::explanation::lease(), except],
    )?;
    Ok(())
}

/// One video's explanation content is removed inside the deletion transaction;
/// attempts stay as minimal billing records without their content.
pub(crate) fn delete_content(db: &Db, key: &str) -> R<()> {
    db.execute(
        "DELETE FROM explanation_artifact WHERE conversation_id IN (SELECT id FROM explanation_conversation WHERE video_key=?)",
        p![key],
    )?;
    db.execute(
        "DELETE FROM explanation_turn WHERE conversation_id IN (SELECT id FROM explanation_conversation WHERE video_key=?)",
        p![key],
    )?;
    db.execute(
        "DELETE FROM explanation_state WHERE conversation_id IN (SELECT id FROM explanation_conversation WHERE video_key=?)",
        p![key],
    )?;
    db.execute("DELETE FROM explanation_conversation WHERE video_key=?", p![key])?;
    db.execute(
        &format!(
            "UPDATE explanation_attempt SET conversation_id=NULL, message=NULL, status=410, error='video_deleted', error_message=NULL,
             state=CASE WHEN state IN ('pending','running') THEN 'invalidated' ELSE state END, updated_at={NOW} WHERE video_key=?"
        ),
        p![key],
    )?;
    Ok(())
}
