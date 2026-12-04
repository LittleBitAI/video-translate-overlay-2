//! What the account library holds when the visible account changes while the
//! paid explanation call is out: the fake Gemini holds its reply until the
//! test has signed out, and the reply must land in the account that paid.

use crate::account::tests::signed_in_manager;
use crate::api::{library_request, video_key};
use crate::pipeline::worker_tests::{idle_core, local_gemini};
use crate::store::Store;
use crate::Core;
use serde_json::{json, Value};
use std::sync::mpsc;

const PAGE: &str = "https://lectures.example.org/explanation-flow";

fn key() -> String {
    video_key(&url::Url::parse(PAGE).unwrap())
}

fn reply() -> Value {
    json!({"version": 1, "blocks": [{"kind": "prose", "text": "선택한 표현의 원인과 결과를 설명합니다."}]})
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
    let gemini = local_gemini(move |_| {
        arrived.send(()).unwrap();
        wait.recv().unwrap();
        (200, reply(), 1000)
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
    assert_eq!(view["turns"][0]["blocks"]["blocks"][0]["text"], "선택한 표현의 원인과 결과를 설명합니다.");
    let attempt = &view["attempts"][0];
    assert_eq!((attempt["state"].as_str(), attempt["input_amount"].as_i64()), (Some("succeeded"), Some(1000)), "{attempt}");
    assert!(attempt["cost_krw"].as_f64().unwrap() > 0.0, "{attempt}");
    let job = library_request(&core, Some(back), "get_job", &json!({"page_url":PAGE})).unwrap();
    assert_eq!(job["explanation_cost_krw"], attempt["cost_krw"], "{job}");
    drop(core);
    let _ = std::fs::remove_dir_all(&dir);
}
