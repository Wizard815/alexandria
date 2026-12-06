//! How fast and how well this computer's own engine transcribes a folder of 16 kHz WAV clips.
//! cargo run --release --example stt_bench -- <model.bin> <clips/truth.json>
use alexandria_desktop_lib::stt::engine::transcribe;
use whisper_rs::{WhisperContext, WhisperContextParameters};

fn read_wav(path: &str) -> Vec<f32> {
    let b = std::fs::read(path).expect("wav");
    // 16-bit PCM mono: find the data chunk.
    let mut i = 12;
    while i + 8 < b.len() {
        let id = &b[i..i + 4];
        let len = u32::from_le_bytes([b[i + 4], b[i + 5], b[i + 6], b[i + 7]]) as usize;
        if id == b"data" {
            return b[i + 8..(i + 8 + len).min(b.len())].chunks_exact(2).map(|s| i16::from_le_bytes([s[0], s[1]]) as f32 / 32768.0).collect();
        }
        i += 8 + len;
    }
    vec![]
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let ctx = WhisperContext::new_with_params(&args[1], WhisperContextParameters::default()).expect("model");
    let truth: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&args[2]).unwrap()).unwrap();
    let dir = std::path::Path::new(&args[2]).parent().unwrap().parent().unwrap();
    let (mut ms, mut secs) = (0u64, 0f32);
    let mut out = vec![];
    for t in truth.as_array().unwrap() {
        let audio = read_wav(dir.join(t["file"].as_str().unwrap()).to_str().unwrap());
        let r = transcribe(&ctx, &audio, None).unwrap();
        ms += r.ms;
        secs += audio.len() as f32 / 16000.0;
        let got = r.words.iter().map(|w| w.word.as_str()).collect::<Vec<_>>().join(" ");
        out.push(serde_json::json!({ "text": t["text"], "got": got }));
    }
    let rtf = ms as f32 / 1000.0 / secs;
    println!("{}", serde_json::json!({ "model": format!("native {}", std::path::Path::new(&args[1]).file_name().unwrap().to_string_lossy()), "rtf": (rtf * 1000.0).round() / 1000.0, "threads": alexandria_desktop_lib::stt::threads(), "res": out }));
}
