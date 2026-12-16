//! What the account library holds when the visible account changes while the
//! paid explanation call is out: the fake Gemini holds its reply until the
//! test has signed out, and the reply must land in the account that paid.

use super::stream_tests::{local_provider, standard_reply};
use crate::account::tests::signed_in_manager;
use crate::api::{library_request, video_key};
use crate::pipeline::worker_tests::idle_core;
use crate::store::Store;
use crate::Core;
use serde_json::{json, Value};
use std::sync::{mpsc, Mutex};

const PAGE: &str = "https://lectures.example.org/explanation-flow";

fn key() -> String {
    video_key(&url::Url::parse(PAGE).unwrap())
}

fn temp() -> std::path::PathBuf {
    let mut random = [0u8; 8];
    getrandom::fill(&mut random).unwrap();
    let id: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let dir = std::env::temp_dir().join(format!("vto-explanation-{id}"));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A core signed in to one account, whose Gemini records each request and
/// answers only once the returned sender says so.
fn core(dir: &std::path::Path) -> (Core, mpsc::Receiver<()>, mpsc::Sender<()>) {
    let (arrived, called) = mpsc::channel();
    let (go, wait) = mpsc::channel::<()>();
    let wait = Mutex::new(wait);
    let gemini = local_provider(move |call| {
        if call.path.contains(":streamGenerateContent") {
            arrived.send(()).unwrap();
            let _ = wait.lock().unwrap().recv();
        }
        standard_reply(&call)
    });
    let mut core = idle_core(dir, &gemini);
    core.account = signed_in_manager(dir, "explanation-one");
    (core, called, go)
}

/// A ready one-sentence video in the signed-in account's library.
fn ready(store: &Store, job: &str) {
    let key = key();
    store.create_job_with_consent(job, &key, PAGE, "other", "Attention", 60_000, None, "m", None).unwrap();
    store.save_region(job, &key, 0, &[(0, 900, "Attention is a weighted sum.".into())], None).unwrap();
    store.set_language(&key, "en").unwrap();
    store.set_terms(&key, "[]").unwrap();
    store.set_translations(job, &[(0, "어텐션은 가중합입니다.".into())]).unwrap();
    store.finish(job).unwrap();
}

fn generation(core: &Core) -> u64 {
    core.account.status().unwrap().generation
}

fn in_library<T>(core: &Core, f: impl FnOnce(&Store) -> T) -> T {
    core.library(Some(generation(core))).unwrap().run(|s| Ok(f(s))).unwrap()
}

/// The property: a reply arriving after the visible account changed is stored,
/// with its usage, only in the account library the request was read from; the
/// signed-out library never sees the video or the answer, and signing back in
/// shows both.
#[test]
fn signing_out_during_the_call_keeps_the_answer_in_the_account_that_paid() {
    let dir = temp();
    let (core, called, go) = core(&dir);
    in_library(&core, |s| ready(s, "first"));
    let digest = in_library(&core, |s| crate::explanation::subtitle_version_digest(&s.cues(&key()).unwrap()));
    let at = generation(&core);
    let got = std::thread::scope(|scope| {
        let press = scope.spawn(|| {
            library_request(
                &core,
                Some(at),
                "video_explanations",
                &json!({"video_key":key(),"explanation_action":"create","subtitle_version_digest":digest,
                         "cue_seq":0,"start_utf16":0,"end_utf16":3,"submission_id":"account-sub"}),
            )
        });
        called.recv().unwrap();
        core.account.sign_out(generation(&core)).unwrap();
        go.send(()).unwrap();
        press.join().unwrap().map_err(|e| e.error)
    });
    // The screen that asked belongs to the retired account state.
    assert_eq!(got.unwrap_err(), "account_changed");
    // The signed-out library never saw the attempt or its charge.
    assert!(core.store.explanation_attempt("account-sub").unwrap().is_none());
    // The account that paid still holds the answer, its usage and its charge.
    core.account.sign_in(generation(&core)).unwrap();
    let back = generation(&core);
    let list = library_request(&core, Some(back), "video_explanations", &json!({"video_key":key(),"explanation_action":"get"})).unwrap();
    let conversations = list["conversations"].as_array().unwrap();
    assert_eq!(conversations.len(), 1, "{list}");
    let id = conversations[0]["id"].as_str().unwrap();
    let view = library_request(&core, Some(back), "get_explanation", &json!({"conversation_id":id})).unwrap();
    assert_eq!(view["turns"].as_array().unwrap().len(), 1, "{view}");
    assert_eq!(view["turns"][0]["blocks"]["blocks"][0]["kind"], "prose");
    assert_eq!(view["turns"][0]["blocks"]["blocks"][1]["kind"], "diagram");
    let attempt = &view["attempts"][0];
    // Main 1200/220, decision 500/0, diagram 800/150.
    assert_eq!((attempt["state"].as_str(), attempt["input_amount"].as_i64()), (Some("succeeded"), Some(2500)), "{attempt}");
    assert_eq!(attempt["output_amount"].as_i64(), Some(370), "{attempt}");
    assert!(attempt["cost_krw"].as_f64().unwrap() > 0.0, "{attempt}");
    let job = library_request(&core, Some(back), "get_job", &json!({"page_url":PAGE})).unwrap();
    assert_eq!(job["explanation_cost_krw"], attempt["cost_krw"], "{job}");
    drop(core);
    let _ = std::fs::remove_dir_all(&dir);
}

/// The property: a follow-up that was persisted but had not yet claimed its
/// turn when the account changed is ended in the library that wrote it. It
/// must never stay pending for this process (a later duplicate would wait for
/// an answer nobody will send), and since nothing was dispatched its charge is
/// a known zero, not an unknown one.
#[test]
fn a_queued_turn_cut_off_by_signing_out_is_failed_in_its_own_library() {
    use std::time::{Duration, Instant};
    let dir = temp();
    let (core, called, go) = core(&dir);
    in_library(&core, |s| ready(s, "first"));
    let digest = in_library(&core, |s| crate::explanation::subtitle_version_digest(&s.cues(&key()).unwrap()));
    let at = generation(&core);
    let first = std::thread::scope(|scope| {
        let press = scope.spawn(|| {
            library_request(
                &core,
                Some(at),
                "video_explanations",
                &json!({"video_key":key(),"explanation_action":"create","subtitle_version_digest":digest,
                         "cue_seq":0,"start_utf16":0,"end_utf16":3,"submission_id":"queued-initial"}),
            )
        });
        called.recv().unwrap();
        go.send(()).unwrap();
        press.join().unwrap()
    });
    let first = first.unwrap();
    let id = first["conversation"]["id"].as_str().unwrap().to_string();

    let (released, queued) = std::thread::scope(|scope| {
        let a = scope.spawn(|| {
            library_request(&core, Some(at), "create_explanation_turn", &json!({"conversation_id":id,"message":"첫 질문입니다.","submission_id":"queued-turn-a"}))
        });
        called.recv().unwrap();
        let b = scope.spawn(|| {
            library_request(&core, Some(at), "create_explanation_turn", &json!({"conversation_id":id,"message":"둘째 질문입니다.","submission_id":"queued-turn-b"}))
        });
        // B is persisted by prepare before it waits for the conversation lock.
        let end = Instant::now() + Duration::from_secs(15);
        loop {
            let pending = in_library(&core, |s| s.explanation_attempt("queued-turn-b").unwrap()).is_some_and(|a| a.state == "pending");
            if pending { break; }
            assert!(Instant::now() < end, "the queued attempt was not persisted");
            std::thread::sleep(Duration::from_millis(10));
        }
        core.account.sign_out(generation(&core)).unwrap();
        go.send(()).unwrap();
        // Buffered: only a wrongly dispatched second request could consume it.
        go.send(()).unwrap();
        (a.join().unwrap().map_err(|e| e.error), b.join().unwrap().map_err(|e| e.error))
    });
    assert_eq!(released.unwrap_err(), "account_changed");
    assert_eq!(queued.unwrap_err(), "account_changed");
    // The queued turn never reached the provider.
    assert!(matches!(called.try_recv(), Err(mpsc::TryRecvError::Empty)), "a queued turn was sent after the account changed");

    // The account that owns the library shows the failed, zero-cost attempt.
    core.account.sign_in(generation(&core)).unwrap();
    let back = generation(&core);
    let view = library_request(&core, Some(back), "get_explanation", &json!({"conversation_id":id})).unwrap();
    let attempts = view["attempts"].as_array().unwrap();
    assert_eq!(attempts.len(), 3, "{view}");
    let attempt = attempts.iter().find(|a| a["id"] == "queued-turn-b").unwrap();
    assert_eq!((attempt["state"].as_str(), attempt["error"].as_str()), (Some("failed"), Some("account_changed")), "{attempt}");
    assert_eq!((attempt["input_amount"].as_i64(), attempt["cost_krw"].as_f64()), (Some(0), Some(0.0)), "{attempt}");
    let job = library_request(&core, Some(back), "get_job", &json!({"page_url":PAGE})).unwrap();
    assert_eq!(job["explanation_cost_unknown"], false, "{job}");
    // Repeating the submission returns its stored failure at once instead of
    // waiting up to the attempt timeout for a reply that will never arrive.
    let started = Instant::now();
    let repeat = library_request(&core, Some(back), "create_explanation_turn", &json!({"conversation_id":id,"message":"둘째 질문입니다.","submission_id":"queued-turn-b"})).map_err(|e| e.error);
    assert_eq!(repeat.unwrap_err(), "account_changed");
    assert!(started.elapsed() < Duration::from_secs(5), "a failed undispatched attempt waited for a reply");
    drop(core);
    let _ = std::fs::remove_dir_all(&dir);
}
