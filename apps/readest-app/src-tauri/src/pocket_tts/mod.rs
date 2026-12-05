mod engine;

use std::{path::PathBuf, sync::Mutex};

use tauri::{ipc::Response, AppHandle, Manager};
use tokio::sync::Semaphore;

static ENGINE: Mutex<Option<engine::Engine>> = Mutex::new(None);
static SYNTHESIS: Semaphore = Semaphore::const_new(1);

fn assets(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .resource_dir()
        .map(|path| path.join("PocketTTS"))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn pocket_tts_available(app: AppHandle) -> bool {
    assets(&app).is_ok_and(|path| {
        ["model.safetensors", "tokenizer.json", "alba.safetensors"]
            .iter()
            .all(|name| path.join(name).is_file())
    })
}

#[tauri::command]
pub async fn synthesize_pocket_tts(app: AppHandle, text: String) -> Result<Response, String> {
    if text.trim().is_empty() || text.len() > 8192 {
        return Err("Provide a non-empty passage of at most 8192 bytes".into());
    }
    let path = assets(&app)?;
    let permit = SYNTHESIS
        .acquire()
        .await
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let mut engine = ENGINE.lock().map_err(|error| error.to_string())?;
        if engine.is_none() {
            *engine = Some(engine::Engine::load(&path).map_err(|error| error.to_string())?);
        }
        let wav = engine
            .as_mut()
            .expect("Pocket TTS engine was initialized")
            .wav(&text)
            .map_err(|error| error.to_string())?;
        Ok(Response::new(wav))
    })
    .await
    .map_err(|error| error.to_string())?
}
