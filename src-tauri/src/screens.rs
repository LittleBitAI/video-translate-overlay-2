//! The window of the app's screens ("main": S1 `/` and S2 `/preferences`).
//! Outside the `app` feature so the gate's tests reach it on the mock runtime.

use tauri::{Manager, Runtime, WebviewUrl, Webview, WebviewWindowBuilder};
use sha2::{Digest, Sha256};

pub const MAIN: &str = "main";

/// Resolve the window and its local page separately. A window with native
/// children is no longer a Tauri WebviewWindow.
pub fn show_main<R: Runtime, M: Manager<R>>(app: &M, script: Option<&str>) -> tauri::Result<Webview<R>> {
    if let Some(w) = app.get_window(MAIN) {
        #[cfg(desktop)]
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return app.get_webview(MAIN).ok_or(tauri::Error::WindowNotFound);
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
    b.build()?;
    app.get_webview(MAIN).ok_or(tauri::Error::WindowNotFound)
}

/// Whether `url` is the app's own bundled screens rather than a site page.
pub fn is_app_url(url: &str) -> bool {
    match url::Url::parse(url) {
        Ok(url) => url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost"),
        Err(_) => false,
    }
}

/// The reader remains loaded in its own child while Watch hides the stage.
pub fn open_settings<R: Runtime, M: Manager<R>>(app: &M) -> tauri::Result<()> {
    let main = show_main(app, None)?;
    settings_request(&main)?;
    Ok(())
}

fn settings_request<R: Runtime>(main: &Webview<R>) -> tauri::Result<()> {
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
    fn settings_reuses_the_local_page_with_both_children_attached() {
        let app = mock_builder().build(mock_context(noop_assets())).unwrap();
        let main = show_main(&app, None).unwrap();
        let window = app.get_window(MAIN).unwrap();
        for (label, url) in [
            ("site", WebviewUrl::External("https://www.youtube.com/".parse().unwrap())),
            ("companion", WebviewUrl::App("companion.html".into())),
        ] {
            window.add_child(tauri::webview::WebviewBuilder::new(label, url),
                tauri::LogicalPosition::new(0., 0.), tauri::LogicalSize::new(640., 360.)).unwrap();
        }
        assert!(app.get_webview_window(MAIN).is_none());
        open_settings(&app).unwrap();
        assert_eq!(show_main(&app, None).unwrap().label(), main.label());
        assert_eq!(app.windows().len(), 1);
        assert_eq!(window.webviews().len(), 3);
        assert_eq!(app.get_webview("site").unwrap().url().unwrap().host_str(), Some("www.youtube.com"));
    }
}
