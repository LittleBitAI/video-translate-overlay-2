//! The window of the app's screens ("main": S1 `/` and S2 `/preferences`).
//! Outside the `app` feature so the gate's tests reach it on the mock runtime.

use tauri::{Manager, Runtime, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use sha2::{Digest, Sha256};

pub const MAIN: &str = "main";

/// The screens window, shown and in front. Closing it while no job runs
/// destroys it, yet the site window keeps the app running, so it is made
/// again when it is gone; the address bar and the settings are never out of reach.
/// `script`: Android's one window is also the site window and needs the overlay.
pub fn show_main<R: Runtime, M: Manager<R>>(app: &M, script: Option<&str>) -> tauri::Result<WebviewWindow<R>> {
    if let Some(w) = app.get_webview_window(MAIN) {
        #[cfg(desktop)]
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return Ok(w);
    }
    let profile: String = app.try_state::<std::sync::Arc<crate::Core>>()
        .map(|core| Sha256::digest(core.cfg.data_dir.to_string_lossy().as_bytes()).iter().map(|b| format!("{b:02x}")).collect())
        .unwrap_or_default();
    let b = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .initialization_script(format!("Object.defineProperties(window,{{__WIKI_NATIVE_BUILD_HEAD__:{{value:'{}'}},__WIKI_NATIVE_PROFILE__:{{value:'{}'}}}})", env!("VTO_BUILD_HEAD"), profile));
    #[cfg(desktop)]
    let b = b.title("영상 번역 오버레이").inner_size(1024.0, 760.0);
    let b = match script {
        Some(s) => b.initialization_script_for_all_frames(s),
        None => b,
    };
    b.build()
}

/// Whether `url` is the app's own bundled screens rather than a site page.
/// On Android the one window is both, so a load of this address is not a new
/// site document and must not retire the companion over it.
pub fn is_app_url(url: &str) -> bool {
    match url::Url::parse(url) {
        Ok(url) => url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"),
        Err(_) => false,
    }
}

/// The screens' address on Android, captured before a site page replaces it.
#[cfg(target_os = "android")]
static APP_ORIGIN: std::sync::OnceLock<String> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
pub fn remember_app_origin(url: &str) {
    if is_app_url(url) {
        let _ = APP_ORIGIN.set(url.to_string());
    }
}

/// Brings the screens window forward on its settings screen. The window may be
/// gone while only the site window runs, so a freshly loaded app is asked again
/// until its listener marks that the request arrived; nothing else is read here.
pub fn open_settings<R: Runtime, M: Manager<R>>(app: &M) -> tauri::Result<()> {
    let main = show_main(app, None)?;
    settings_request(&main)?;
    Ok(())
}

fn settings_request<R: Runtime>(main: &WebviewWindow<R>) -> tauri::Result<()> {
    // Android has one window: when it shows a site page, the screens are not
    // loaded, and their listener cannot hear the request. The app's own
    // address is navigated to first; the companion is a separate app-owned
    // WebView and stays loaded over it.
    #[cfg(target_os = "android")]
    if !main.url().map(|url| is_app_url(url.as_str())).unwrap_or(false) {
        if let Some(origin) = APP_ORIGIN.get() {
            if let Ok(url) = origin.parse::<tauri::Url>() {
                main.navigate(url)?;
                let started = std::time::Instant::now();
                while started.elapsed() < std::time::Duration::from_secs(5) {
                    if main.url().map(|url| is_app_url(url.as_str())).unwrap_or(false) {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(50));
                }
                // The listener mounts with the app's first render.
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
    }
    main.eval(
        r#"(function(){let left=100;const go=()=>{window.dispatchEvent(new Event('vto-open-settings'));if(!document.body||document.body.dataset.vtoSettings!=='1'){if(left-->0)setTimeout(go,50);}};go();})()"#,
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::test::{mock_builder, mock_context, noop_assets};

    #[test]
    fn the_screens_window_is_made_again_when_only_the_site_window_is_left() {
        // What a close while no job runs leaves: the site window, no screens window.
        // (The mock runtime never reports a window destroyed to the app, so the
        // test starts from that state rather than closing one.)
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        WebviewWindowBuilder::new(&app, "site", WebviewUrl::External("https://www.youtube.com/".parse().unwrap())).build().unwrap();
        assert!(app.get_webview_window(MAIN).is_none());

        // The app is launched again: the screens are back, and the site window is untouched.
        let again = show_main(&app, None).expect("the screens window is made again");
        assert_eq!(again.label(), MAIN);
        assert!(app.get_webview_window(MAIN).is_some());
        assert!(app.get_webview_window("site").is_some());
        // While it is open, it is the same window brought forward, not a second one.
        show_main(&app, None).expect("an open screens window is reused");
        assert_eq!(app.webview_windows().len(), 2);
    }

    #[test]
    fn settings_recovery_asks_the_screens_window_not_the_caller() {
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        WebviewWindowBuilder::new(&app, "site", WebviewUrl::External("https://www.youtube.com/".parse().unwrap())).build().unwrap();
        assert!(app.get_webview_window(MAIN).is_none());
        open_settings(&app).expect("the settings screen is asked for in the screens window");
        // The request creates the screens window; the site page is not navigated.
        assert!(app.get_webview_window(MAIN).is_some());
        assert!(app.get_webview_window("site").is_some());
    }
}
