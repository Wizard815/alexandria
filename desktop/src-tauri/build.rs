fn main() {
    // App commands are listed so each needs a permission: the bundled first-run screen gets get/set server
    // (capabilities/default.json), the user's own server only the speech engine's three (granted in src/lib.rs).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
        "get_server",
        "set_server",
        "native_stt_info",
        "native_stt_load",
        "native_stt_run",
    ])))
    .expect("failed to run tauri-build");
}
