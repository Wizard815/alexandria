//! Speech to text with this computer's own processor cores (or graphics card), for the mics this app records.
//!
//! The web app's device speech to text runs in the page (WebAssembly or WebGPU). In the desktop app it can use this
//! instead: whisper.cpp built into the app, on every core, or on the graphics card where the build has a GPU backend
//! (Metal on macOS; Vulkan when built with the `gpu-vulkan` feature). The page decodes each chunk to 16 kHz samples and
//! hands them over; the words come back with their times. Nothing leaves this computer here: the page uploads the
//! text exactly as it does for the in-browser engines.
//!
//! The model file is downloaded from the person's own Alexandria server (its speech-file route, which needs a signed-in
//! ticket and only serves whisper.cpp's quantized English models) into this app's data folder, once.
//!
//! The page reaches three commands, through a capability that is granted to the app's own windows on the user's own
//! server only: `native_stt_info`, `native_stt_load` and `native_stt_run`. They cannot read or write any other file.

use serde::Serialize;
use tauri::{AppHandle, Manager, Url};

/// What the page needs to know before picking this engine.
#[derive(Serialize, Clone, Default)]
pub struct Info {
    /// Built with an engine at all (desktop builds).
    pub available: bool,
    /// "metal", "vulkan" or "" (processor only).
    pub gpu: &'static str,
    /// Processor threads it will use.
    pub threads: usize,
    /// The model file in use, once loaded.
    pub model: Option<String>,
    /// 0..1 while a model downloads.
    pub progress: Option<f32>,
    pub error: Option<String>,
}

/// The model files the app accepts (the same allowlist the server serves).
const FILES: [&str; 4] = ["ggml-tiny.en-q5_1.bin", "ggml-base.en-q5_1.bin", "ggml-small.en-q5_1.bin", "ggml-large-v3-turbo-q5_0.bin"];

pub fn gpu_backend() -> &'static str {
    if cfg!(all(desktop, target_os = "macos")) { "metal" } else if cfg!(feature = "gpu-vulkan") { "vulkan" } else { "" }
}

/// Leave one core for the page and the audio, use the rest (at most 8: whisper.cpp gains little past that).
pub fn threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).saturating_sub(1).clamp(1, 8)
}

/// The model to use on this computer: bigger with a graphics card or many cores. The page may ask for another.
pub fn suggested_model() -> &'static str {
    if !gpu_backend().is_empty() { "ggml-small.en-q5_1.bin" } else if threads() >= 6 { "ggml-base.en-q5_1.bin" } else { "ggml-tiny.en-q5_1.bin" }
}

/// Is `url` the model file `file` on this user's own server's speech route?
pub fn model_url_ok(server: &Url, url: &Url, file: &str) -> bool {
    if !FILES.contains(&file) || url.origin() != server.origin() || url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    let p = url.path();
    let parts: Vec<&str> = p.split('/').collect();
    // /api/stt/<ticket>/models/ggerganov/whisper.cpp/resolve/main/<file>
    parts.len() == 10
        && parts[1] == "api"
        && parts[2] == "stt"
        && !parts[3].is_empty()
        && parts[3].chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        && parts[4..9] == ["models", "ggerganov", "whisper.cpp", "resolve", "main"]
        && parts[9] == file
}

#[derive(Serialize)]
pub struct Word {
    pub word: String,
    pub start: f32,
    pub end: f32,
    pub p: f32,
}

#[derive(Serialize)]
pub struct RunResult {
    pub words: Vec<Word>,
    pub ms: u64,
}

/// Whisper's tokens to words: a token that starts with a space starts a word; special tokens are left out.
pub fn tokens_to_words(tokens: &[(String, f32, f32, f32)]) -> Vec<Word> {
    let mut out: Vec<Word> = Vec::new();
    for (text, t0, t1, p) in tokens {
        if text.starts_with("[_") || text.starts_with("<|") || text.is_empty() {
            continue;
        }
        let starts = text.starts_with(' ') || out.is_empty();
        if starts {
            let w = text.trim_start().to_string();
            if w.is_empty() {
                continue;
            }
            out.push(Word { word: w, start: *t0, end: *t1, p: *p });
        } else if let Some(last) = out.last_mut() {
            last.word.push_str(text);
            last.end = t1.max(last.end);
            last.p = last.p.min(*p);
        }
    }
    // Whisper's word ends can run past the next start; keep them in order.
    for i in 1..out.len() {
        if out[i].start < out[i - 1].start {
            out[i].start = out[i - 1].start;
        }
        if out[i - 1].end > out[i].start {
            out[i - 1].end = out[i].start;
        }
    }
    out
}

#[cfg(desktop)]
pub mod engine {
    use super::*;
    use std::io::{Read, Write};
    use std::sync::Mutex;
    use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

    #[derive(Default)]
    pub struct Engine {
        pub ctx: Mutex<Option<(String, WhisperContext)>>,
        pub info: Mutex<Info>,
    }

    fn set_info(app: &AppHandle, f: impl FnOnce(&mut Info)) {
        let st = app.state::<Engine>();
        let mut i = st.info.lock().unwrap();
        f(&mut i);
    }

    fn download(app: &AppHandle, url: &Url, dest: &std::path::Path) -> Result<(), String> {
        let tmp = dest.with_extension("part");
        let resp = ureq::get(url.as_str()).call().map_err(|e| format!("The model did not download: {e}"))?;
        let total: u64 = resp.header("Content-Length").and_then(|v| v.parse().ok()).unwrap_or(0);
        let mut r = resp.into_reader();
        let mut f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        let mut buf = vec![0u8; 1 << 16];
        let mut seen: u64 = 0;
        loop {
            let n = r.read(&mut buf).map_err(|e| format!("The model download stopped: {e}"))?;
            if n == 0 {
                break;
            }
            f.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            seen += n as u64;
            if seen > 800 * 1024 * 1024 {
                return Err("The model file is too large".into());
            }
            if total > 0 {
                set_info(app, |i| i.progress = Some(seen as f32 / total as f32));
            }
        }
        f.flush().map_err(|e| e.to_string())?;
        drop(f);
        // A ggml file starts with its magic number ("lmgg" little end first).
        let mut head = [0u8; 4];
        std::fs::File::open(&tmp).and_then(|mut f| f.read_exact(&mut head)).map_err(|e| e.to_string())?;
        if &head != b"lmgg" {
            let _ = std::fs::remove_file(&tmp);
            return Err("That is not a whisper.cpp model file".into());
        }
        std::fs::rename(&tmp, dest).map_err(|e| e.to_string())
    }

    pub fn load(app: &AppHandle, server: &Url, url: &Url, file: &str) -> Result<Info, String> {
        if !model_url_ok(server, url, file) {
            return Err("That model is not one this app loads".into());
        }
        {
            let st = app.state::<Engine>();
            if st.ctx.lock().unwrap().as_ref().map(|(n, _)| n == file).unwrap_or(false) {
                return Ok(st.info.lock().unwrap().clone());
            }
        }
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("speech-models");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(file);
        set_info(app, |i| { i.error = None; i.progress = Some(0.0); });
        if !path.exists() {
            if let Err(e) = download(app, url, &path) {
                set_info(app, |i| { i.error = Some(e.clone()); i.progress = None; });
                return Err(e);
            }
        }
        let mut params = WhisperContextParameters::default();
        params.use_gpu(!gpu_backend().is_empty());
        let ctx = WhisperContext::new_with_params(path.to_str().ok_or("bad path")?, params).map_err(|e| {
            let _ = std::fs::remove_file(&path);
            format!("The model did not load: {e}")
        })?;
        let st = app.state::<Engine>();
        *st.ctx.lock().unwrap() = Some((file.to_string(), ctx));
        let mut i = st.info.lock().unwrap();
        i.model = Some(file.to_string());
        i.progress = None;
        i.error = None;
        Ok(i.clone())
    }

    pub fn run(app: &AppHandle, audio: &[f32], prompt: Option<&str>) -> Result<RunResult, String> {
        let st = app.state::<Engine>();
        let guard = st.ctx.lock().unwrap();
        let (_, ctx) = guard.as_ref().ok_or("No model loaded")?;
        transcribe(ctx, audio, prompt)
    }

    /// One chunk through the model (also used by examples/stt_bench.rs).
    pub fn transcribe(ctx: &WhisperContext, audio: &[f32], prompt: Option<&str>) -> Result<RunResult, String> {
        let t0 = std::time::Instant::now();
        let mut state = ctx.create_state().map_err(|e| e.to_string())?;
        let mut p = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
        p.set_n_threads(threads() as i32);
        p.set_language(Some("en"));
        p.set_token_timestamps(true);
        p.set_print_progress(false);
        p.set_print_realtime(false);
        p.set_print_special(false);
        p.set_print_timestamps(false);
        p.set_suppress_blank(true);
        p.set_no_context(true);
        if let Some(t) = prompt.filter(|t| !t.is_empty()) {
            p.set_initial_prompt(t);
        }
        let secs = audio.len() as f32 / 16000.0;
        // A short chunk need not pay for all of Whisper's padded 30 s window on a processor. Cutting it to the chunk's
        // own length made Whisper loop and guess (78% word errors on our test lines); half the window (768) kept
        // nearly all the accuracy (25% against 22%) for 40% of the time. A graphics card runs the whole window.
        if secs < 28.0 && gpu_backend().is_empty() {
            p.set_audio_ctx(((secs / 30.0 * 1500.0).ceil() as i32 + 64).clamp(768, 1500));
        }
        // About 6.5 tokens a second of speech, plus a margin: a loop that repeats a line cannot run on.
        p.set_max_tokens((secs * 6.5).ceil() as i32 + 16);
        state.full(p, audio).map_err(|e| e.to_string())?;
        let mut toks: Vec<(String, f32, f32, f32)> = Vec::new();
        for seg in state.as_iter() {
            if seg.no_speech_probability() > 0.8 {
                continue;
            }
            for k in 0..seg.n_tokens() {
                if let Some(tok) = seg.get_token(k) {
                    let d = tok.token_data();
                    let text = tok.to_str_lossy().map(|c| c.into_owned()).unwrap_or_default();
                    toks.push((text, d.t0 as f32 / 100.0, d.t1 as f32 / 100.0, tok.token_probability()));
                }
            }
        }
        Ok(RunResult { words: tokens_to_words(&toks), ms: t0.elapsed().as_millis() as u64 })
    }
}

#[cfg(desktop)]
pub use engine::Engine;

fn server_of(app: &AppHandle) -> Option<Url> {
    crate::server_origin(app)
}

#[tauri::command]
pub fn native_stt_info(app: AppHandle) -> Info {
    #[cfg(desktop)]
    {
        let mut i = app.state::<Engine>().info.lock().unwrap().clone();
        i.available = true;
        i.gpu = gpu_backend();
        i.threads = threads();
        i
    }
    #[cfg(not(desktop))]
    {
        let _ = app;
        Info::default()
    }
}

/// Download (once) and load a model. `file` empty: the one suggested for this computer.
#[tauri::command]
pub async fn native_stt_load(app: AppHandle, models: String, file: String) -> Result<Info, String> {
    let server = server_of(&app).ok_or("No server is set")?;
    let file = if file.is_empty() { suggested_model().to_string() } else { file };
    let url = server.join(&format!("{}ggerganov/whisper.cpp/resolve/main/{}", models, file)).map_err(|e| e.to_string())?;
    #[cfg(desktop)]
    {
        let a = app.clone();
        return tauri::async_runtime::spawn_blocking(move || engine::load(&a, &server, &url, &file)).await.map_err(|e| e.to_string())?;
    }
    #[cfg(not(desktop))]
    {
        let _ = (url, file);
        Err("This app cannot transcribe on its own".into())
    }
}

/// Transcribe 16 kHz mono samples: the request body is the samples as little-endian 32-bit floats; header `x-prompt`
/// is an optional short vocabulary hint (names the players can read).
#[tauri::command]
pub async fn native_stt_run(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<RunResult, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("Send the samples as raw bytes".into()) };
    if bytes.len() % 4 != 0 || bytes.len() > 16000 * 4 * 60 {
        return Err("Up to 60 s of 16 kHz samples at a time".into());
    }
    let audio: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let prompt = request.headers().get("x-prompt").and_then(|v| v.to_str().ok()).map(|s| s.chars().take(300).collect::<String>());
    #[cfg(desktop)]
    {
        let a = app.clone();
        return tauri::async_runtime::spawn_blocking(move || engine::run(&a, &audio, prompt.as_deref())).await.map_err(|e| e.to_string())?;
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, audio, prompt);
        Err("This app cannot transcribe on its own".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_url_only_from_own_server() {
        let s = Url::parse("https://table.example:8080").unwrap();
        let ok = Url::parse("https://table.example:8080/api/stt/abc.DEF-1/models/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin").unwrap();
        assert!(model_url_ok(&s, &ok, "ggml-base.en-q5_1.bin"));
        assert!(!model_url_ok(&s, &ok, "ggml-tiny.en-q5_1.bin"));
        let other = Url::parse("https://evil.example/api/stt/abc/models/ggerganov/whisper.cpp/resolve/main/ggml-base.en-q5_1.bin").unwrap();
        assert!(!model_url_ok(&s, &other, "ggml-base.en-q5_1.bin"));
        let up = Url::parse("https://table.example:8080/api/stt/abc/models/ggerganov/whisper.cpp/resolve/main/../x/ggml-base.en-q5_1.bin").unwrap();
        assert!(!model_url_ok(&s, &up, "ggml-base.en-q5_1.bin"));
        let bad = Url::parse("https://table.example:8080/api/stt/abc/models/ggerganov/whisper.cpp/resolve/main/evil.bin").unwrap();
        assert!(!model_url_ok(&s, &bad, "evil.bin"));
    }

    #[test]
    fn tokens_make_words() {
        let t = |s: &str, a: f32, b: f32| (s.to_string(), a, b, 0.9);
        let w = tokens_to_words(&[t("[_BEG_]", 0.0, 0.0), t(" An", 0.1, 0.3), t("selm", 0.3, 0.5), t(" draws", 0.6, 0.9), t("<|endoftext|>", 1.0, 1.0)]);
        assert_eq!(w.iter().map(|w| w.word.as_str()).collect::<Vec<_>>(), vec!["Anselm", "draws"]);
        assert_eq!(w[0].end, 0.5);
    }
}
