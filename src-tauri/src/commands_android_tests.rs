//! Remote site commands must never be granted to the Android main page.

use super::*;
use tauri::utils::acl::ExecutionContext;
use tauri::utils::platform::Target;

#[test]
fn mobile_site_pages_get_only_job_commands_and_player_reports() {
    let android: Capability = serde_json::from_str(OVERLAY_ANDROID_CAPABILITY).unwrap();
    let ios: Capability = serde_json::from_str(OVERLAY_IOS_CAPABILITY).unwrap();
    let desktop: Capability = serde_json::from_str(OVERLAY_CAPABILITY).unwrap();
    assert!(android.windows.is_empty());
    assert_eq!(android.webviews, ["site"]);
    assert_eq!(android.permissions, desktop.permissions);
    assert_eq!(android.remote, desktop.remote);
    assert!(!android.local, "the app's own screen keeps the main capability alone");
    assert_eq!(android.platforms, Some(vec![Target::Android]));
    assert_eq!(ios.platforms, Some(vec![Target::Ios]));
    assert_eq!(ios.permissions, android.permissions);
    assert_eq!(ios.remote, android.remote);
    assert!(!ios.local);

    let acl = authority_acl();
    let caps = |t| {
        let all = [MAIN_CAPABILITY, OVERLAY_CAPABILITY, OVERLAY_ANDROID_CAPABILITY, OVERLAY_IOS_CAPABILITY]
            .iter()
            .map(|s| serde_json::from_str::<Capability>(s).unwrap())
            .map(|c| (c.identifier.clone(), c))
            .collect();
        Resolved::resolve(&acl, all, t).unwrap()
    };
    // Only iOS still navigates the main webview to a site.
    let on = |t| {
        let r = caps(t);
        let remote_main: Vec<&String> = r
            .allowed_commands
            .iter()
            .filter(|(_, cs)| cs.iter().any(|c| (c.windows.iter().any(|w| w.matches("main")) || c.webviews.iter().any(|w| w.matches("main"))) && matches!(c.context, ExecutionContext::Remote { .. })))
            .map(|(k, _)| k)
            .collect();
        // Never settings, the key or the browser for a remote page.
        assert!(remote_main.iter().all(|k| OVERLAY_COMMANDS.iter().any(|c| k.ends_with(c))), "{remote_main:?}");
        !remote_main.is_empty()
    };
    assert!(!on(Target::Windows));
    assert!(!on(Target::MacOS));
    assert!(!on(Target::Android));
    assert!(on(Target::Ios));
}

#[test]
fn android_site_channel_rejects_privileged_commands_and_uses_native_ownership() {
    use std::sync::atomic::{AtomicU64, Ordering};
    #[derive(Default)]
    struct Site(AtomicU64);
    impl crate::Browser for Site {
        fn navigate(&self, _: &str, _: bool) -> Result<(), String> { Ok(()) }
        fn clear_site_data(&self) -> Result<(), String> { Ok(()) }
        fn document_generation(&self) -> u64 { self.0.load(Ordering::SeqCst) }
        fn forget_video_grant(&self) { self.0.fetch_add(1, Ordering::SeqCst); }
    }
    let dir = std::env::temp_dir().join(format!("vto-site-{}-{}", std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut core = crate::pipeline::worker_tests::idle_core(&dir, "");
    core.svc.browser = Box::<Site>::default();
    let caller = "https://lectures.example.org/one";
    for cmd in COMMANDS.into_iter().chain(["page_started", "plugin:vto|siteOpen"]) {
        let raw = json!({"cmd":cmd, "args":{}}).to_string();
        assert_eq!(SiteRequest::capture(&core, caller, &raw).is_ok(), OVERLAY_COMMANDS.contains(&cmd), "{cmd}");
    }
    let raw = json!({"cmd":"get_job", "url":"https://fake.example.org", "document":999,
        "args":{"page_url":caller}}).to_string();
    for bad in ["file:///a", "about:blank", "https://tauri.localhost/", ""] {
        assert!(SiteRequest::capture(&core, bad, &raw).is_err());
    }
    let held = SiteRequest::capture(&core, caller, &raw).unwrap();
    assert_eq!(held.caller, caller);
    assert_eq!(held.document, core.svc.browser.document_generation());
    core.svc.browser.forget_video_grant();
    assert_eq!(held.dispatch(&core).unwrap_err().status, 403);
    assert_eq!(SiteRequest::capture(&core, caller, &raw).unwrap().dispatch(&core).unwrap_err().status, 404);
}
