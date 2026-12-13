fn main() {
    // whisper.cpp's Metal code asks which macOS it runs on (`@available`), which needs clang's own runtime
    // (__isPlatformVersionAtLeast); Rust does not link it by itself.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        if let Ok(out) = std::process::Command::new("clang").arg("--print-resource-dir").output() {
            let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !dir.is_empty() {
                println!("cargo:rustc-link-search=native={dir}/lib/darwin");
                println!("cargo:rustc-link-lib=static=clang_rt.osx");
            }
        }
    }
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
