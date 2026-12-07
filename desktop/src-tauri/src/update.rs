//! Updates from the person's own Alexandria server (librarian/src/features/appbuilds).
//!
//! The web app asks for a 15-minute download link (a ticket) while signed in and hands it to the
//! app through `/app-link/update#f=<file>&t=<ticket>&s=<sha256>`. Only the saved server is ever
//! contacted, and a file whose SHA-256 differs from what the server listed is thrown away.
//!
//! - Android: the link is written to `update.json` next to `settings.json`; the Kotlin side
//!   (`AppUpdater.kt`) downloads the APK and opens Android's installer, which asks the person.
//! - Windows: the setup .exe runs in passive mode (a progress bar, no questions) as an update
//!   (`/P /UPDATE /R`, what Tauri's own updater passes): the app quits, the installer replaces it,
//!   keeps the shortcuts and "Start with the computer", and starts the new version.
//! - Linux: the .tar.gz is unpacked and its `install.sh` run (to ~/.local), then the new copy
//!   starts once this one has quit, so the single-instance plugin can never hand the new copy to
//!   the old one on its way out. An .AppImage is written beside the running one and renamed over
//!   it (copying onto a running file fails with "Text file busy"). A .deb opens in the system's
//!   installer.
//! - macOS: the .dmg is mounted and the app inside replaces this copy (Applications or wherever it
//!   was), then the new version opens. When that is not allowed (no write access), the .dmg opens
//!   to drag Alexandria into Applications.
//!
//! Downloads go to `<temp>/alexandria-update`, which is emptied before each download and when the
//! app starts, so old installers do not pile up. The person's data (server address, sign-in,
//! offline copy, widget link) lives in the app's own data folders, which no update touches.
//!
//! Progress goes to the page as a `alexandria-update` DOM event: {state, message}.

use tauri::{AppHandle, Manager, Url};

/// Tell the page how the update is going (the This device page and the update banner listen).
pub fn notify(app: &AppHandle, state: &str, message: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let detail = serde_json::json!({ "state": state, "message": message });
        let _ = win.eval(&format!("window.dispatchEvent(new CustomEvent('alexandria-update', {{ detail: {detail} }}))"));
    }
}

#[cfg(target_os = "android")]
pub fn start(app: &AppHandle, src: Url, file: String, sha: String) {
    let Some(dir) = crate::config_dir(app) else { return };
    let _ = std::fs::create_dir_all(&dir);
    let body = serde_json::json!({ "url": src.as_str(), "file": file, "sha256": sha });
    // Written whole, then renamed, so the Kotlin side never reads half a file.
    let tmp = dir.join("update.json.tmp");
    if std::fs::write(&tmp, body.to_string()).is_ok() {
        let moved = std::fs::rename(&tmp, dir.join("update.json"));
        eprintln!("alexandria update: wrote {} ({moved:?})", dir.join("update.json").display());
        notify(app, "downloading", "Downloading the update…");
    }
}

#[cfg(not(target_os = "android"))]
pub fn start(app: &AppHandle, src: Url, file: String, sha: String) {
    use std::sync::atomic::{AtomicBool, Ordering};
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::SeqCst) {
        notify(app, "busy", "An update is already downloading.");
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        notify(&app, "downloading", "Downloading the update…");
        let result = download(&src, &file, &sha).and_then(|path| install(&app, &path));
        if let Err(e) = result {
            notify(&app, "failed", &format!("The update did not install: {e}"));
        }
        RUNNING.store(false, Ordering::SeqCst);
    });
}

#[cfg(not(target_os = "android"))]
fn download_dir() -> std::path::PathBuf {
    std::env::temp_dir().join("alexandria-update")
}

/// At start-up: an update that finished (or failed) left its installer behind; remove it.
/// A Windows installer that still runs keeps its file locked, so it stays until next time.
#[cfg(not(target_os = "android"))]
pub fn cleanup() {
    let _ = std::fs::remove_dir_all(download_dir());
}

#[cfg(target_os = "android")]
pub fn cleanup() {}

/// Start `bin` once this process has quit (see the Linux note at the top).
#[cfg(all(unix, not(target_os = "android")))]
fn relaunch_after_exit(bin: &std::path::Path) -> Result<(), String> {
    std::process::Command::new("sh")
        .arg("-c")
        .arg(r#"i=0; while kill -0 "$1" 2>/dev/null && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done; exec "$2""#)
        .arg("alexandria-relaunch")
        .arg(std::process::id().to_string())
        .arg(bin)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "android"))]
fn download(src: &Url, file: &str, sha: &str) -> Result<std::path::PathBuf, String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    let dir = download_dir();
    // Only the newest download is kept: older installers and unpacked copies go.
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(file);
    let resp = ureq::get(src.as_str()).call().map_err(|e| format!("the server said {e}"))?;
    let mut reader = resp.into_reader();
    let mut out = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&buf[..n]);
        out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
    }
    drop(out);
    let got = format!("{:x}", hash.finalize());
    if got != sha {
        let _ = std::fs::remove_file(&path);
        return Err("the download does not match the server's checksum".into());
    }
    Ok(path)
}

#[cfg(not(target_os = "android"))]
fn install(app: &AppHandle, path: &std::path::Path) -> Result<(), String> {
    use std::process::Command;
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_ascii_lowercase();
    if cfg!(windows) {
        if !(name.ends_with(".exe") || name.ends_with(".msi")) {
            return Err("this is not a Windows installer".into());
        }
        notify(app, "installing", "Installing. Alexandria closes now and opens again when the installer finishes.");
        if name.ends_with(".msi") {
            Command::new("msiexec").arg("/i").arg(path).arg("/passive").spawn().map_err(|e| e.to_string())?;
        } else {
            // As Tauri's own updater: passive, an update (keeps shortcuts and autostart), restart after.
            Command::new(path).args(["/P", "/UPDATE", "/R"]).spawn().map_err(|e| e.to_string())?;
        }
        std::thread::sleep(std::time::Duration::from_millis(800));
        app.exit(0);
        return Ok(());
    }
    if cfg!(target_os = "macos") {
        if !name.ends_with(".dmg") {
            return Err("this is not a macOS disk image".into());
        }
        #[cfg(target_os = "macos")]
        match replace_mac_app(path) {
            Ok(bundle) => {
                notify(app, "restarting", "Installed. Restarting Alexandria…");
                // `open -n` once this copy has quit, so macOS starts the new bundle, not this one.
                Command::new("sh")
                    .arg("-c")
                    .arg(r#"i=0; while kill -0 "$1" 2>/dev/null && [ $i -lt 150 ]; do sleep 0.2; i=$((i+1)); done; exec open -n "$2""#)
                    .arg("alexandria-relaunch")
                    .arg(std::process::id().to_string())
                    .arg(&bundle)
                    .spawn()
                    .map_err(|e| e.to_string())?;
                app.exit(0);
                return Ok(());
            }
            Err(e) => eprintln!("could not replace the app in place ({e}); opening the disk image"),
        }
        Command::new("open").arg(path).spawn().map_err(|e| e.to_string())?;
        notify(app, "ready", "The new version opened in Finder: drag Alexandria into Applications, replace the old one, then reopen it.");
        return Ok(());
    }
    // Linux
    if name.ends_with(".tar.gz") {
        let dir = path.with_extension("").with_extension("");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let ok = Command::new("tar").arg("-xzf").arg(path).arg("-C").arg(&dir).status().map_err(|e| e.to_string())?;
        if !ok.success() {
            return Err("could not unpack the download".into());
        }
        let script = std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok())
            .map(|e| e.path().join("install.sh"))
            .find(|p| p.exists())
            .ok_or("the download has no install.sh")?;
        notify(app, "installing", "Installing…");
        let ok = Command::new("sh").arg(&script).status().map_err(|e| e.to_string())?;
        if !ok.success() {
            return Err("install.sh failed".into());
        }
        let home = std::env::var("HOME").map_err(|_| "no HOME")?;
        let bin = std::path::Path::new(&home).join(".local/bin/alexandria");
        notify(app, "restarting", "Installed. Restarting Alexandria…");
        #[cfg(unix)]
        relaunch_after_exit(&bin)?;
        app.exit(0);
        return Ok(());
    }
    if name.ends_with(".appimage") {
        let current = std::env::var("APPIMAGE").map_err(|_| "this copy was not started from an AppImage")?;
        // Written next to it, then renamed over it: the running file is never half-written.
        let next = format!("{current}.new");
        std::fs::copy(path, &next).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&next, std::fs::Permissions::from_mode(0o755));
        }
        std::fs::rename(&next, &current).map_err(|e| e.to_string())?;
        notify(app, "restarting", "Installed. Restarting Alexandria…");
        #[cfg(unix)]
        relaunch_after_exit(std::path::Path::new(&current))?;
        app.exit(0);
        return Ok(());
    }
    if name.ends_with(".deb") {
        Command::new("xdg-open").arg(path).spawn().map_err(|e| e.to_string())?;
        notify(app, "ready", "The package opened in your system's installer.");
        return Ok(());
    }
    Err("this is not a Linux build".into())
}

/// macOS: mount the .dmg, copy the app in it next to this one, swap them, unmount. Returns the
/// bundle path. This copy keeps running from the old files until it quits.
#[cfg(target_os = "macos")]
fn replace_mac_app(dmg: &std::path::Path) -> Result<std::path::PathBuf, String> {
    use std::process::Command;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // .../Alexandria.app/Contents/MacOS/alexandria-desktop
    let bundle = exe.ancestors().nth(3).filter(|p| p.extension().is_some_and(|x| x == "app")).ok_or("not running from an .app bundle")?.to_path_buf();
    let parent = bundle.parent().ok_or("no folder above the app")?;
    let mount = dmg.with_extension("mount");
    let _ = std::fs::create_dir_all(&mount);
    let ok = Command::new("hdiutil").args(["attach", "-nobrowse", "-readonly", "-mountpoint"]).arg(&mount).arg(dmg).status().map_err(|e| e.to_string())?;
    if !ok.success() {
        return Err("could not open the disk image".into());
    }
    let result = (|| {
        let app = std::fs::read_dir(&mount)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .find(|p| p.extension().is_some_and(|x| x == "app"))
            .ok_or("the disk image has no app")?;
        let staged = parent.join(".Alexandria-update.app");
        let old = parent.join(".Alexandria-old.app");
        let _ = std::fs::remove_dir_all(&staged);
        let _ = std::fs::remove_dir_all(&old);
        if !Command::new("ditto").arg(&app).arg(&staged).status().map_err(|e| e.to_string())?.success() {
            let _ = std::fs::remove_dir_all(&staged);
            return Err("could not copy the new app (no write access to its folder?)".to_string());
        }
        std::fs::rename(&bundle, &old).map_err(|e| e.to_string())?;
        if let Err(e) = std::fs::rename(&staged, &bundle) {
            let _ = std::fs::rename(&old, &bundle);
            return Err(e.to_string());
        }
        let _ = std::fs::remove_dir_all(&old);
        Ok(())
    })();
    let _ = Command::new("hdiutil").args(["detach", "-quiet"]).arg(&mount).status();
    let _ = std::fs::remove_dir(&mount);
    result.map(|_| bundle)
}
