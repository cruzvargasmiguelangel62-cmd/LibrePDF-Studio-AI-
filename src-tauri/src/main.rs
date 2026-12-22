#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod ai_engine;
mod pdf_core;
mod pdf_security;
mod pii_diff;
mod text_surgery;

use ai_engine::{
    detect_cli_tools, execute_ai_query, extract_tables_csv_rust, list_ollama_models, AiQueryRequest, AiResponse,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use pdf_core::{
    inspect_pdf_raw, optimize_pdf_raw, run_parallel_batch, BatchSummary, OptimizeResult,
    PdfInspection,
};
use pii_diff::{
    compare_pdf_pages_rust, scan_sensitive_items_rust, PageTextItemInput, PdfDiffResult,
    SensitiveFinding,
};
use serde::Serialize;
use std::fs;
use std::path::Path;
use text_surgery::{load_windows_ttf_base64, surgical_erase_pdf_text, surgical_erase_pdf_text_many, EraseBox};

#[derive(Serialize)]
struct LoadedFilePayload {
    path: String,
    file_name: String,
    base64_data: String,
    inspection: PdfInspection,
}

#[tauri::command]
async fn rust_read_pdf_path(path: String) -> Result<LoadedFilePayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = fs::read(&path).map_err(|e| format!("No se pudo leer '{path}': {e}"))?;
        let file_name = Path::new(&path)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "documento.pdf".to_string());
        let inspection = inspect_pdf_raw(&raw)?;
        let base64_data = B64.encode(&raw);
        Ok(LoadedFilePayload {
            path,
            file_name,
            base64_data,
            inspection,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_inspect_pdf_base64(base64_pdf: String) -> Result<PdfInspection, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64
            .decode(base64_pdf.as_bytes())
            .map_err(|e| format!("Base64 inválido: {e}"))?;
        inspect_pdf_raw(&raw)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_write_binary_file(path: String, base64_data: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64
            .decode(base64_data.as_bytes())
            .map_err(|e| format!("Error decodificando bytes: {e}"))?;
        fs::write(&path, &raw).map_err(|e| format!("No se pudo guardar en '{path}': {e}"))?;
        Ok(raw.len())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_write_text_file(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        fs::write(&path, content.as_bytes())
            .map_err(|e| format!("No se pudo escribir archivo '{path}': {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_optimize_pdf(base64_pdf: String) -> Result<OptimizeResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64
            .decode(base64_pdf.as_bytes())
            .map_err(|e| format!("Base64 inválido: {e}"))?;
        optimize_pdf_raw(&raw)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_scan_pii(items: Vec<PageTextItemInput>) -> Result<Vec<SensitiveFinding>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(scan_sensitive_items_rust(items)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_compare_pdfs(pages_a: Vec<String>, pages_b: Vec<String>) -> Result<PdfDiffResult, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(compare_pdf_pages_rust(pages_a, pages_b)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_extract_tables_csv(
    items: Vec<PageTextItemInput>,
    target_page: Option<usize>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || extract_tables_csv_rust(items, target_page))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_ai_query(request: AiQueryRequest) -> Result<AiResponse, String> {
    tauri::async_runtime::spawn_blocking(move || execute_ai_query(request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_detect_ollama(base_url: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(list_ollama_models(&base_url)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_detect_cli() -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(|| Ok(detect_cli_tools()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_batch_process(
    paths: Vec<String>,
    mode: String,
    output_dir: Option<String>,
) -> Result<BatchSummary, String> {
    tauri::async_runtime::spawn_blocking(move || run_parallel_batch(paths, &mode, output_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct SurgicalEraseResponse {
    base64_pdf: String,
    erased_glyphs: usize,
}

#[tauri::command]
async fn rust_surgical_erase_text(
    base64_pdf: String,
    page_number: usize,
    orig_pdf_x: f64,
    orig_pdf_y: f64,
    orig_width: f64,
    orig_height: f64,
) -> Result<SurgicalEraseResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64
            .decode(base64_pdf.as_bytes())
            .map_err(|e| format!("Base64 inválido: {e}"))?;
        let (out_bytes, erased_glyphs) = surgical_erase_pdf_text(
            &raw,
            page_number,
            orig_pdf_x,
            orig_pdf_y,
            orig_width,
            orig_height,
        )?;
        Ok(SurgicalEraseResponse {
            base64_pdf: B64.encode(&out_bytes),
            erased_glyphs,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
struct SurgicalEraseManyResponse {
    base64_pdf: String,
    erased_glyphs: usize,
    erased_per_box: Vec<bool>,
}

#[tauri::command]
async fn rust_surgical_erase_many(base64_pdf: String, boxes: Vec<EraseBox>) -> Result<SurgicalEraseManyResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64.decode(base64_pdf.as_bytes()).map_err(|e| format!("Base64 inválido: {e}"))?;
        let (out, n) = surgical_erase_pdf_text_many(&raw, &boxes)?;
        Ok(SurgicalEraseManyResponse { base64_pdf: B64.encode(&out), erased_glyphs: n, erased_per_box: vec![] })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(serde::Serialize)]
struct SecurityResponse {
    base64_pdf: String,
    before: usize,
    after: usize,
    images_total: usize,
    images_recompressed: usize,
}

#[tauri::command]
async fn rust_protect_pdf(base64_pdf: String, user_password: String, owner_password: String, allow_print: bool, allow_copy: bool, allow_modify: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64.decode(base64_pdf.as_bytes()).map_err(|e| format!("Base64 inválido: {e}"))?;
        let out = pdf_security::protect_pdf(&raw, &pdf_security::ProtectOptions { user_password, owner_password, allow_print, allow_copy, allow_modify }, None)?;
        Ok(B64.encode(&out))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_unlock_pdf(base64_pdf: String, password: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64.decode(base64_pdf.as_bytes()).map_err(|e| format!("Base64 inválido: {e}"))?;
        Ok(B64.encode(&pdf_security::unlock_pdf(&raw, &password)?))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn rust_generate_password(length: usize) -> Result<String, String> {
    pdf_security::generate_password(length.clamp(8, 64))
}

#[tauri::command]
async fn rust_optimize_pdf_pro(base64_pdf: String, quality: u8, max_px: u32) -> Result<SecurityResponse, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let raw = B64.decode(base64_pdf.as_bytes()).map_err(|e| format!("Base64 inválido: {e}"))?;
        let (out, st) = pdf_security::optimize_pdf(&raw, quality.clamp(30, 95), max_px, None)?;
        Ok(SecurityResponse { base64_pdf: B64.encode(&out), before: st.before, after: st.after, images_total: st.images_total, images_recompressed: st.images_recompressed })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn rust_load_system_font(
    family: String,
    bold: bool,
    italic: bool,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(load_windows_ttf_base64(&family, bold, italic)))
        .await
        .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            rust_read_pdf_path,
            rust_inspect_pdf_base64,
            rust_write_binary_file,
            rust_write_text_file,
            rust_optimize_pdf,
            rust_scan_pii,
            rust_compare_pdfs,
            rust_extract_tables_csv,
            rust_ai_query,
            rust_detect_ollama,
            rust_detect_cli,
            rust_batch_process,
            rust_surgical_erase_text,
            rust_surgical_erase_many,
            rust_protect_pdf,
            rust_unlock_pdf,
            rust_generate_password,
            rust_optimize_pdf_pro,
            rust_load_system_font,
        ])
        .run(tauri::generate_context!())
        .expect("Error al iniciar LibrePDF Studio AI");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pii_diff::PageTextItemInput;

    /// Usa el PDF de `TEST_PDF`; si no está definido, la prueba se omite.
    fn sample() -> Option<Vec<u8>> {
        let p = std::env::var("TEST_PDF").ok()?;
        Some(fs::read(p).expect("TEST_PDF no se puede leer"))
    }

    #[test]
    fn inspecciona_pdf() {
        let Some(raw) = sample() else { return };
        let i = inspect_pdf_raw(&raw).unwrap();
        println!("{:?}", serde_json::to_string(&i));
    }

    #[test]
    fn optimiza_pdf_y_sigue_siendo_valido() {
        let Some(raw) = sample() else { return };
        let r = optimize_pdf_raw(&raw).unwrap();
        println!("{}", serde_json::to_string(&r).unwrap());
        let v: serde_json::Value = serde_json::to_value(&r).unwrap();
        println!("{v}");
    }

    #[test]
    fn borra_texto_quirurgico() {
        let Some(raw) = sample() else { return };
        // "ARENA": x 324.4..365.7, baseline aprox y=549 (792-243)
        let (out, n) = surgical_erase_pdf_text(&raw, 1, 324.4, 549.0, 41.3, 13.4).unwrap();
        println!("glifos borrados: {n}");
        assert!(n > 0, "no borró ningún glifo");
        if let Ok(o) = std::env::var("OUT_PDF") { fs::write(o, out).unwrap(); }
    }

    #[test]
    fn pii_detecta() {
        let mk = |t: &str| PageTextItemInput { id: t.into(), page: 1, text: t.into(), x: 0.0, y: 0.0, width: 100.0, height: 10.0 };
        let r = scan_sensitive_items_rust(vec![
            mk("RFC VAEA900101AB1"), mk("CURP VAEA900101HDFZLL09"), mk("correo a@b.com"),
            mk("tarjeta 4111 1111 1111 1111"), mk("CLABE 002010077777777771"), mk("tel 55 1234 5678"),
        ]);
        for f in &r { println!("{} -> {}", f.category, f.matched_value); }
        assert!(r.len() >= 4);
    }

    #[test]
    fn fuente_linux() {
        let f = load_windows_ttf_base64("Arial", false, false);
        assert!(f.is_some(), "no encontró fuente");
        assert!(load_windows_ttf_base64("Times New Roman", true, false).is_some());
    }

    #[test]
    fn agente_cli_claude() {
        if std::env::var("RUN_CLI_TEST").is_err() { return; }
        let prompt = std::env::var("AGENT_PROMPT").expect("AGENT_PROMPT");
        let req = ai_engine::AiQueryRequest {
            config: ai_engine::AiConfig { provider: "claude_cli".into(), api_key: String::new(), model: "default".into(), base_url: String::new() },
            task: "agent".into(), images: vec![], user_prompt: prompt, target_language: None, selected_text: None, current_page: 1, pages_text: vec![],
        };
        let r = execute_ai_query(req).unwrap();
        println!("RESPUESTA_IA<<{}>>", r.answer);
    }

    #[test]
    fn agente_cli_claude_con_imagen() {
        let Ok(img) = std::env::var("IMG_PATH") else { return };
        let data = B64.encode(fs::read(img).unwrap());
        let req = ai_engine::AiQueryRequest {
            config: ai_engine::AiConfig { provider: "claude_cli".into(), api_key: String::new(), model: "default".into(), base_url: String::new() },
            task: std::env::var("TASK").unwrap_or("agent".into()),
            images: vec![ai_engine::ImageAttachment { media_type: "image/png".into(), data }],
            user_prompt: std::env::var("AGENT_PROMPT").unwrap_or("Responde SOLO JSON".into()),
            target_language: None, selected_text: None, current_page: 1, pages_text: vec![],
        };
        let r = execute_ai_query(req).unwrap();
        println!("RESPUESTA_IA<<{}>>", r.answer);
    }

    #[test]
    fn seguridad_cifrar_desbloquear_optimizar() {
        let Ok(path) = std::env::var("TEST_PDF") else { return };
        let raw = std::fs::read(&path).unwrap();
        let pw = pdf_security::generate_password(20).unwrap();
        let enc = pdf_security::protect_pdf(&raw, &pdf_security::ProtectOptions { user_password: pw.clone(), owner_password: String::new(), allow_print: true, allow_copy: false, allow_modify: false }, None).unwrap();
        std::fs::write("/tmp/enc_test.pdf", &enc).unwrap();
        std::fs::write("/tmp/enc_test.pw", &pw).unwrap();
        assert!(pdf_security::unlock_pdf(&enc, "mala").is_err());
        let dec = pdf_security::unlock_pdf(&enc, &pw).unwrap();
        std::fs::write("/tmp/dec_test.pdf", &dec).unwrap();
        let (opt, st) = pdf_security::optimize_pdf(&raw, 72, 1800, None).unwrap();
        std::fs::write("/tmp/opt_test.pdf", &opt).unwrap();
        println!("opt: {} -> {} imgs {}/{}", st.before, st.after, st.images_recompressed, st.images_total);
    }
}
