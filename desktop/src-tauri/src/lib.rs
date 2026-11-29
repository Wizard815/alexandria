//! Alexandria desktop: the web app in a native window pointed at the user's
//! server, plus a separate Assistant window (optionally always on top) that a
//! global shortcut shows and focuses, and a see-through transcript overlay that
//! sits in a corner over other programs and can let clicks through.
//!
//! The web app and the assistant window are remote pages. They are given no
//! access to this app (see capabilities/default.json): the menu, the shortcut
//! and the window handling are all done here in Rust, and sign-in is the web
//! app's own, exactly as in a browser.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
#[cfg(desktop)]
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::webview::{NewWindowResponse, PermissionKind, PermissionResponse};
use tauri::{AppHandle, Manager, Url, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(desktop)]
use tauri::Wry;
#[cfg(desktop)]
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// Shows and focuses the Assistant window from anywhere (Cmd on macOS).
#[cfg(desktop)]
const SHORTCUT: &str = "CommandOrControl+Shift+Space";
/// Turns the transcript overlay's click-through on and off from anywhere.
#[cfg(desktop)]
const OVERLAY_SHORTCUT: &str = "CommandOrControl+Shift+O";

#[derive(Default, Clone, Serialize, Deserialize)]
struct Settings {
    /// Origin of the Alexandria server, e.g. "https://alexandria.example.com".
    server: Option<String>,
    /// Slug of the world last open in the main window, for the Assistant.
    last_world: Option<String>,
    assistant_on_top: bool,
}

struct State {
    settings: Mutex<Settings>,
    path: PathBuf,
}

#[cfg(desktop)]
struct OnTopItem(CheckMenuItem<Wry>);
#[cfg(desktop)]
struct ClickThroughItem(CheckMenuItem<Wry>);

impl State {
    fn load(path: PathBuf) -> Self {
        let settings = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        State { settings: Mutex::new(settings), path }
    }

    fn update(&self, f: impl FnOnce(&mut Settings)) {
        let mut s = self.settings.lock().unwrap();
        f(&mut s);
        if let Some(dir) = self.path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(text) = serde_json::to_string_pretty(&*s) {
            let _ = std::fs::write(&self.path, text);
        }
    }

    fn get(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }
}

/// Where the bundled first-run screen lives, whatever the platform.
#[cfg(desktop)]
fn local_url(path: &str) -> Url {
    let base = if cfg!(any(windows, target_os = "android")) { "http://tauri.localhost/" } else { "tauri://localhost/" };
    Url::parse(base).and_then(|b| b.join(path)).expect("valid local url")
}

fn server_url(app: &AppHandle) -> Option<Url> {
    app.state::<State>().get().server.and_then(|s| Url::parse(&s).ok())
}

/// "/w/<slug>/..." gives the slug.
#[cfg(desktop)]
fn world_of(url: &Url) -> Option<String> {
    let mut seg = url.path_segments()?;
    (seg.next()? == "w").then(|| seg.next().filter(|s| !s.is_empty()).map(str::to_string))?
}

fn open_external(url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
    }
}

/// The main and assistant windows may show the local screen and the user's
/// server. Any other address opens in the system browser instead.
fn allow_navigation(app: &AppHandle, url: &Url) -> bool {
    if matches!(url.scheme(), "tauri" | "about" | "data" | "blob") || url.host_str() == Some("tauri.localhost") {
        return true;
    }
    if server_url(app).is_some_and(|s| s.origin() == url.origin()) {
        return true;
    }
    open_external(url);
    false
}

/// Microphone requests (dictation, recording, voice) are answered yes, but only for a page of the
/// user's own server. Camera, location and everything else from any page is refused, and any
/// other address gets no microphone. (Android also asks the person once, through the system.)
fn permission_for(app: &AppHandle, webview: &Webview, kind: PermissionKind) -> PermissionResponse {
    let ours = webview
        .url()
        .ok()
        .zip(server_url(app))
        .is_some_and(|(page, server)| page.origin() == server.origin());
    match kind {
        PermissionKind::Microphone if ours => PermissionResponse::Allow,
        PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::Geolocation | PermissionKind::DisplayCapture => {
            PermissionResponse::Deny
        }
        _ => PermissionResponse::Default,
    }
}

fn window_opener(#[allow(unused_variables)] app: &AppHandle, url: Url) {
    // The web app's "pop out" button calls window.open(.../assistant-window).
    #[cfg(desktop)]
    {
        let ours = server_url(app).is_some_and(|s| s.origin() == url.origin());
        if ours && url.path().ends_with("/assistant-window") {
            spawn_assistant(app, world_of(&url), false);
            return;
        } else if ours && url.path().ends_with("/transcript-window") {
            spawn_overlay(app, world_of(&url), false);
            return;
        } else if ours && url.path().ends_with("/screen/players") {
            spawn_players_screen(app, world_of(&url));
            return;
        }
    }
    open_external(&url);
}

fn create_main(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let url = match server_url(app) {
        Some(u) => WebviewUrl::External(u),
        None => WebviewUrl::App("index.html".into()),
    };
    let (nav, new, perm) = (app.clone(), app.clone(), app.clone());
    let builder = WebviewWindowBuilder::new(app, "main", url)
        .title("Alexandria")
        .on_navigation(move |u| allow_navigation(&nav, u))
        .on_permission_request(move |wv, kind| permission_for(&perm, &wv, kind))
        .on_new_window(move |u, _features| {
            window_opener(&new, u);
            NewWindowResponse::Deny
        });
    #[cfg(desktop)]
    let builder = builder.inner_size(1280.0, 820.0).min_inner_size(480.0, 360.0);
    builder.build()
}

/// The world open in the main window, remembered for next time.
#[cfg(desktop)]
fn current_world(app: &AppHandle) -> Option<String> {
    let seen = app.get_webview_window("main").and_then(|w| w.url().ok()).and_then(|u| world_of(&u));
    let state = app.state::<State>();
    match seen {
        Some(w) => {
            if state.get().last_world.as_deref() != Some(&w) {
                state.update(|s| s.last_world = Some(w.clone()));
            }
            Some(w)
        }
        None => state.get().last_world,
    }
}

/// Show (or create) the Assistant window. With `toggle`, a focused window hides instead.
#[cfg(desktop)]
fn show_assistant(app: &AppHandle, world: Option<String>, toggle: bool) -> Result<(), String> {
    let mut url = server_url(app).ok_or("No server address is set yet.")?;
    let world = world.or_else(|| current_world(app));
    let known = world.is_some();
    match &world {
        Some(w) => url.set_path(&format!("/w/{w}/assistant-window")),
        None => url.set_path("/"),
    }
    url.set_query(None);
    let on_top = app.state::<State>().get().assistant_on_top;

    if let Some(win) = app.get_webview_window("assistant") {
        if toggle && win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
            return win.hide().map_err(|e| e.to_string());
        }
        if known && win.url().map(|u| u.path() != url.path()).unwrap_or(true) {
            let _ = win.navigate(url);
        }
        let _ = win.show();
        let _ = win.unminimize();
        return win.set_focus().map_err(|e| e.to_string());
    }

    let (nav, perm) = (app.clone(), app.clone());
    WebviewWindowBuilder::new(app, "assistant", WebviewUrl::External(url))
        .on_permission_request(move |wv, kind| permission_for(&perm, &wv, kind))
        .title("Assistant · Alexandria")
        .inner_size(460.0, 800.0)
        .min_inner_size(340.0, 400.0)
        .always_on_top(on_top)
        .on_navigation(move |u| allow_navigation(&nav, u))
        .build()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Windows are created off the event and menu threads, which would otherwise deadlock on Windows.
#[cfg(desktop)]
fn spawn_assistant(app: &AppHandle, world: Option<String>, toggle: bool) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = show_assistant(&app, world, toggle) {
            eprintln!("assistant window: {e}");
        }
    });
}

/// Show (or create) the players' screen window: the TV facing the table. Autoplay with sound is
/// allowed here without a click (the GM chose to open this window): Windows WebView2 through a
/// browser argument, Linux WebKitGTK through the webview setting. macOS WKWebView only takes
/// that choice when the webview is created and Tauri offers no hook for it, so there the
/// screen's own "Click to start" overlay unlocks sound.
#[cfg(desktop)]
fn show_players_screen(app: &AppHandle, world: Option<String>) -> Result<(), String> {
    let mut url = server_url(app).ok_or("No server address is set yet.")?;
    let world = world.or_else(|| current_world(app)).ok_or("Open a world in the main window first.")?;
    url.set_path(&format!("/w/{world}/screen/players"));
    url.set_query(None);

    if let Some(win) = app.get_webview_window("players-screen") {
        if win.url().map(|u| u.path() != url.path()).unwrap_or(true) {
            let _ = win.navigate(url);
        }
        let _ = win.show();
        let _ = win.unminimize();
        return win.set_focus().map_err(|e| e.to_string());
    }

    let (nav, perm) = (app.clone(), app.clone());
    let builder = WebviewWindowBuilder::new(app, "players-screen", WebviewUrl::External(url))
        .on_permission_request(move |wv, kind| permission_for(&perm, &wv, kind))
        .title("Players' screen · Alexandria")
        .inner_size(1280.0, 720.0)
        .min_inner_size(480.0, 270.0)
        .on_navigation(move |u| allow_navigation(&nav, u));
    #[cfg(windows)]
    let builder = builder.additional_browser_args(
        "--autoplay-policy=no-user-gesture-required",
    );
    let win = builder.build().map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    {
        let _ = win.with_webview(|wv| {
            use webkit2gtk::{SettingsExt, WebViewExt};
            if let Some(settings) = wv.inner().settings() {
                settings.set_media_playback_requires_user_gesture(false);
            }
        });
    }
    #[cfg(not(target_os = "linux"))]
    let _ = win;
    Ok(())
}

#[cfg(desktop)]
fn spawn_players_screen(app: &AppHandle, world: Option<String>) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = show_players_screen(&app, world) {
            eprintln!("players' screen window: {e}");
        }
    });
}

/// Show (or create) the transcript overlay: frameless, see-through and always on top, in the bottom-right corner
/// of the screen. Only its bubbles and cards have a background. Its header moves it (the one window permission the
/// server's page gets, for this window only). With `toggle`, a visible overlay hides instead.
#[cfg(desktop)]
fn show_overlay(app: &AppHandle, world: Option<String>, toggle: bool) -> Result<(), String> {
    let server = server_url(app).ok_or("No server address is set yet.")?;
    let world = world.or_else(|| current_world(app)).ok_or("Open a world in the main window first.")?;
    let mut url = server.clone();
    url.set_path(&format!("/w/{world}/transcript-window"));
    url.set_query(None);

    if let Some(win) = app.get_webview_window("overlay") {
        if toggle && win.is_visible().unwrap_or(false) {
            return win.hide().map_err(|e| e.to_string());
        }
        if win.url().map(|u| u.path() != url.path()).unwrap_or(true) {
            let _ = win.navigate(url);
        }
        return win.show().map_err(|e| e.to_string());
    }

    // Dragging the frameless window by its header: allowed for this window and the user's own server only.
    let origin = server.origin().ascii_serialization();
    let _ = app.add_capability(
        tauri::ipc::CapabilityBuilder::new("overlay-drag")
            .remote(format!("{origin}/*"))
            .window("overlay")
            .permission("core:window:allow-start-dragging"),
    );

    let (w, h) = (380.0, 520.0);
    let nav = app.clone();
    let mut builder = WebviewWindowBuilder::new(app, "overlay", WebviewUrl::External(url))
        .title("Transcript · Alexandria")
        .inner_size(w, h)
        .min_inner_size(240.0, 160.0)
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .on_navigation(move |u| allow_navigation(&nav, u));
    if let Some(m) = app.primary_monitor().ok().flatten() {
        let scale = m.scale_factor();
        let size = m.size().to_logical::<f64>(scale);
        let pos = m.position().to_logical::<f64>(scale);
        builder = builder.position(pos.x + size.width - w - 24.0, pos.y + size.height - h - 72.0);
    }
    let win = builder.build().map_err(|e| e.to_string())?;
    let through = app.state::<ClickThroughItem>().0.is_checked().unwrap_or(false);
    win.set_ignore_cursor_events(through).map_err(|e| e.to_string())
}

#[cfg(desktop)]
fn spawn_overlay(app: &AppHandle, world: Option<String>, toggle: bool) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = show_overlay(&app, world, toggle) {
            eprintln!("transcript overlay: {e}");
        }
    });
}

/// Click-through on or off: the overlay window lets every click reach the program under it (the menu and
/// the shortcut still turn it back). Shown in the menu's check mark.
#[cfg(desktop)]
fn set_click_through(app: &AppHandle, on: bool) {
    let _ = app.state::<ClickThroughItem>().0.set_checked(on);
    if let Some(win) = app.get_webview_window("overlay") {
        let _ = win.set_ignore_cursor_events(on);
    }
}

#[tauri::command]
fn get_server(app: AppHandle) -> Option<String> {
    app.state::<State>().get().server
}

/// Called by the first-run screen: remember the address and open the web app.
#[tauri::command]
async fn set_server(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = Url::parse(url.trim()).map_err(|_| "That is not a valid address.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host_str().is_none() {
        return Err("The address must start with http:// or https://".into());
    }
    let origin = parsed.origin().ascii_serialization();
    app.state::<State>().update(|s| {
        if s.server.as_deref() != Some(&origin) {
            s.last_world = None;
        }
        s.server = Some(origin.clone());
    });
    let target = Url::parse(&origin).map_err(|e| e.to_string())?;
    let main = app.get_webview_window("main").ok_or("The main window is gone.")?;
    main.navigate(target).map_err(|e| e.to_string())
}

#[cfg(desktop)]
fn build_menu(app: &AppHandle, on_top: bool) -> tauri::Result<(Menu<Wry>, CheckMenuItem<Wry>, CheckMenuItem<Wry>)> {
    let show = MenuItem::with_id(app, "show_assistant", format!("Show Assistant ({SHORTCUT})"), true, None::<&str>)?;
    let top = CheckMenuItem::with_id(app, "assistant_on_top", "Assistant always on top", true, on_top, None::<&str>)?;
    let screen = MenuItem::with_id(app, "open_players_screen", "Open players' screen", true, None::<&str>)?;
    let overlay = MenuItem::with_id(app, "show_overlay", "Show or hide the transcript overlay", true, None::<&str>)?;
    let through = CheckMenuItem::with_id(app, "overlay_click_through", format!("Transcript overlay lets clicks through ({OVERLAY_SHORTCUT})"), true, false, None::<&str>)?;
    let reload = MenuItem::with_id(app, "reload", "Reload", true, None::<&str>)?;
    let change = MenuItem::with_id(app, "change_server", "Change server…", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = PredefinedMenuItem::quit(app, None)?;
    let main_menu = Submenu::with_items(app, "Alexandria", true, &[&show, &screen, &top, &overlay, &through, &sep1, &reload, &change, &sep2, &quit])?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    Ok((Menu::with_items(app, &[&main_menu, &edit])?, top, through))
}

#[cfg(desktop)]
fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "show_assistant" => spawn_assistant(app, None, false),
        "open_players_screen" => spawn_players_screen(app, None),
        "show_overlay" => spawn_overlay(app, None, true),
        // The menu already flipped the check mark.
        "overlay_click_through" => {
            let on = app.state::<ClickThroughItem>().0.is_checked().unwrap_or(false);
            set_click_through(app, on);
        }
        "assistant_on_top" => {
            let on = app.state::<OnTopItem>().0.is_checked().unwrap_or(false);
            app.state::<State>().update(|s| s.assistant_on_top = on);
            if let Some(win) = app.get_webview_window("assistant") {
                let _ = win.set_always_on_top(on);
            }
        }
        "reload" => {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.eval("location.reload()");
            }
        }
        "change_server" => {
            let app = app.clone();
            std::thread::spawn(move || {
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.navigate(local_url("index.html"));
                    let _ = win.show();
                    let _ = win.set_focus();
                }
            });
        }
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
    builder
        .invoke_handler(tauri::generate_handler![get_server, set_server])
        .setup(|app| {
            let handle = app.handle().clone();
            let state = State::load(app.path().app_config_dir()?.join("settings.json"));
            #[cfg(desktop)]
            let on_top = state.get().assistant_on_top;
            app.manage(state);

            #[cfg(desktop)]
            {
                let (menu, top, through) = build_menu(&handle, on_top)?;
                app.manage(OnTopItem(top));
                app.manage(ClickThroughItem(through));
                handle.set_menu(menu)?;
            }

            create_main(&handle)?;

            #[cfg(desktop)]
            {
                let for_shortcut = handle.clone();
                if let Err(e) = app.global_shortcut().on_shortcut(SHORTCUT, move |_app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        spawn_assistant(&for_shortcut, None, true);
                    }
                }) {
                    // Another program may already own the shortcut; the menu still works.
                    eprintln!("could not register {SHORTCUT}: {e}");
                }
                let for_overlay = handle.clone();
                if let Err(e) = app.global_shortcut().on_shortcut(OVERLAY_SHORTCUT, move |_app, _shortcut, event| {
                    if event.state == ShortcutState::Pressed {
                        let on = for_overlay.state::<ClickThroughItem>().0.is_checked().unwrap_or(false);
                        set_click_through(&for_overlay, !on);
                    }
                }) {
                    eprintln!("could not register {OVERLAY_SHORTCUT}: {e}");
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Alexandria");
}
