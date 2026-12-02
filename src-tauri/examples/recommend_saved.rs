//! Runs the live API path against an isolated, ignored SQLite copy, without a job worker.
//! Supply the keys through the installed credential store or environment variables.

use serde_json::json;
use std::path::Path;
use vto::{Config, Core, KeyStore, Segment, Services};

struct Quiet;
impl vto::Browser for Quiet {
    fn navigate(&self, _: &str, _: bool) -> Result<(), String> {
        Ok(())
    }
    fn clear_site_data(&self) -> Result<(), String> {
        Ok(())
    }
}
impl vto::Notifier for Quiet {
    fn ongoing(&self, _: &str, _: &str, _: &str, _: i64) {}
    fn ready(&self, _: &str, _: &str, _: &str) {}
}
impl vto::Transcriber for Quiet {
    fn transcribe(&self, _: &[f32], _: &mut dyn FnMut(f32)) -> Result<Vec<Segment>, String> {
        Err("no transcription in this tool".into())
    }
}

struct Keys {
    env: &'static str,
    store: Option<Box<dyn KeyStore>>,
}

impl KeyStore for Keys {
    fn get(&self) -> Result<Option<String>, String> {
        if let Ok(key) = std::env::var(self.env) {
            if !key.trim().is_empty() {
                return Ok(Some(key));
            }
        }
        self.store
            .as_ref()
            .map(|s| s.get())
            .transpose()
            .map(Option::flatten)
    }
    fn set(&self, _: &str) -> Result<(), String> {
        Err("read-only credentials".into())
    }
    fn delete(&self) -> Result<(), String> {
        Err("read-only credentials".into())
    }
    fn youtube(&self) -> Option<Box<dyn KeyStore>> {
        Some(Box::new(Keys {
            env: "YOUTUBE_DATA_API_KEY",
            store: self.store.as_ref().and_then(|s| s.youtube()),
        }))
    }
}

fn main() -> Result<(), String> {
    let args: Vec<String> = std::env::args().collect();
    let [_, dir, playlist, rest @ ..] = args.as_slice() else {
        return Err(
            "usage: recommend_saved <artifacts/isolated-folder> <playlist-id> [held-out-video-id]"
                .into(),
        );
    };
    let folder = Path::new(dir)
        .canonicalize()
        .map_err(|_| "missing isolated copy")?;
    let artifacts = Path::new("artifacts")
        .canonicalize()
        .map_err(|_| "missing artifacts folder")?;
    if folder == artifacts
        || !folder.starts_with(&artifacts)
        || !folder.join("app.sqlite3").is_file()
        || rest.len() > 1
    {
        return Err("expected an isolated app.sqlite3 below the ignored artifacts folder".into());
    }
    let core = Core::open(
        Config {
            data_dir: folder,
            gemini_base_url: vto::GEMINI_BASE_URL.into(),
            allow_loopback_media: false,
        },
        Services {
            keystore: Box::new(Keys {
                env: "GEMINI_API_KEY",
                store: Some(Box::new(vto::platform::CredentialStore::default())),
            }),
            browser: Box::new(Quiet),
            notifier: Box::new(Quiet),
            transcriber: Box::new(Quiet),
            extractor: Box::new(vto::youtube::InnertubeExtractor),
        },
    )?;
    let result = match rest {
        [id] => vto::evaluate_recommendation_holdout(&core, playlist, id),
        _ => vto::api::library_request(
            &core,
            None,
            "playlist_recommendation",
            &json!({
                "playlist_id":playlist, "recommendation_action":"run"
            }),
        ),
    }
    .map_err(|e| format!("{} {}: {}", e.status, e.error, e.message))?;
    println!(
        "{}",
        serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?
    );
    if let Some(message) = result["failure"].as_str() {
        return Err(message.to_string());
    }
    Ok(())
}
