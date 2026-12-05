use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::Value;
use std::ffi::{c_char, CStr};
use tokio::sync::Semaphore;

const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
static OCR_SLOTS: Semaphore = Semaphore::const_new(2);

extern "C" {
    fn readest_recognize_pdf_image(bytes: *const u8, size: usize) -> *mut c_char;
}

#[tauri::command]
pub async fn recognize_pdf_image(image_base64: String) -> Result<Value, String> {
    if image_base64.is_empty() || image_base64.len() > MAX_IMAGE_BYTES.div_ceil(3) * 4 {
        return Err("PDF page image exceeds OCR limits".into());
    }
    let permit = OCR_SLOTS
        .acquire()
        .await
        .map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let image = STANDARD
            .decode(image_base64)
            .map_err(|error| error.to_string())?;
        if image.len() > MAX_IMAGE_BYTES {
            return Err("PDF page image exceeds OCR limits".into());
        }
        recognize(&image)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn recognize(image: &[u8]) -> Result<Value, String> {
    // The call borrows the image for its duration and returns a malloc-owned
    // NUL-terminated string. Parse it before freeing it.
    unsafe {
        let json = readest_recognize_pdf_image(image.as_ptr(), image.len());
        if json.is_null() {
            return Err("Apple Vision could not recognize the PDF page image".into());
        }
        let result = serde_json::from_slice(CStr::from_ptr(json).to_bytes());
        libc::free(json.cast());
        result.map_err(|error| error.to_string())
    }
}
