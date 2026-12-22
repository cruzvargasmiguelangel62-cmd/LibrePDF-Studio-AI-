use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use lopdf::{Document, Object};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfBookmark {
    pub title: String,
    pub page: usize, // 1-based
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfInspection {
    pub version: String,
    pub page_count: usize,
    pub object_count: usize,
    pub encrypted: bool,
    pub file_size_bytes: usize,
    pub sha256: String,
    pub metadata: BTreeMap<String, String>,
    pub bookmarks: Vec<PdfBookmark>,
    pub parse_time_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptimizeResult {
    pub old_size: usize,
    pub new_size: usize,
    pub saved_percent: f64,
    pub base64_pdf: String,
    pub elapsed_ms: u128,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchItemReport {
    pub file_name: String,
    pub input_path: String,
    pub output_path: Option<String>,
    pub status: String,
    pub pages: usize,
    pub objects: usize,
    pub old_bytes: usize,
    pub new_bytes: usize,
    pub saved_percent: f64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BatchSummary {
    pub total_files: usize,
    pub succeeded: usize,
    pub total_old_bytes: usize,
    pub total_new_bytes: usize,
    pub elapsed_ms: u128,
    pub threads_used: usize,
    pub items: Vec<BatchItemReport>,
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{:02x}", b)).collect()
}

fn decode_pdf_string(bytes: &[u8]) -> String {
    // Soporta UTF-16BE con BOM (FE FF) y Latin-1 / UTF-8
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let u16s: Vec<u16> = bytes[2..]
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&u16s)
    } else {
        match std::str::from_utf8(bytes) {
            Ok(s) => s.to_string(),
            Err(_) => bytes.iter().map(|&b| b as char).collect(),
        }
    }
}

fn extract_metadata_from_doc(doc: &Document) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let keys = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer"];
    if let Ok(info_ref) = doc.trailer.get(b"Info") {
        let dict_opt = match info_ref {
            Object::Reference(id) => doc.get_object(*id).ok().and_then(|o| o.as_dict().ok()),
            Object::Dictionary(d) => Some(d),
            _ => None,
        };
        if let Some(dict) = dict_opt {
            for k in keys {
                if let Ok(val) = dict.get(k.as_bytes()) {
                    let text = match val {
                        Object::String(b, _) => decode_pdf_string(b),
                        Object::Name(b) => decode_pdf_string(b),
                        _ => String::new(),
                    };
                    if !text.trim().is_empty() {
                        map.insert(k.to_string(), text.trim().to_string());
                    }
                }
            }
        }
    }
    map
}

fn extract_bookmarks_from_doc(doc: &Document) -> Vec<PdfBookmark> {
    let mut out = Vec::new();
    let pages_map: BTreeMap<lopdf::ObjectId, u32> = doc
        .get_pages()
        .into_iter()
        .map(|(pno, oid)| (oid, pno))
        .collect();

    let catalog = match doc.catalog() {
        Ok(c) => c,
        Err(_) => return out,
    };
    let outlines_id = match catalog.get(b"Outlines").and_then(|o| o.as_reference()) {
        Ok(id) => id,
        Err(_) => return out,
    };
    let outlines_dict = match doc.get_object(outlines_id).and_then(|o| o.as_dict()) {
        Ok(d) => d,
        Err(_) => return out,
    };
    let mut current_opt = outlines_dict.get(b"First").and_then(|o| o.as_reference()).ok();
    let mut safety = 0usize;

    while let Some(curr_id) = current_opt {
        if safety > 300 {
            break;
        }
        safety += 1;
        if let Ok(item_dict) = doc.get_object(curr_id).and_then(|o| o.as_dict()) {
            let title = item_dict
                .get(b"Title")
                .ok()
                .and_then(|o| match o {
                    Object::String(b, _) => Some(decode_pdf_string(b)),
                    _ => None,
                })
                .unwrap_or_else(|| "Marcador".to_string());

            let mut page_num = 1usize;
            if let Ok(dest) = item_dict.get(b"Dest") {
                if let Ok(arr) = dest.as_array() {
                    if let Some(Object::Reference(pid)) = arr.first() {
                        if let Some(&pno) = pages_map.get(pid) {
                            page_num = pno as usize;
                        }
                    }
                }
            }
            out.push(PdfBookmark {
                title,
                page: page_num,
            });
            current_opt = item_dict.get(b"Next").and_then(|o| o.as_reference()).ok();
        } else {
            break;
        }
    }
    out
}

pub fn inspect_pdf_raw(bytes: &[u8]) -> Result<PdfInspection, String> {
    let t0 = Instant::now();
    let sha = compute_sha256_hex(bytes);
    let file_size_bytes = bytes.len();

    match Document::load_mem(bytes) {
        Ok(doc) => {
            let page_count = doc.get_pages().len();
            let object_count = doc.objects.len();
            let encrypted = doc.is_encrypted();
            let version = doc.version.clone();
            let metadata = extract_metadata_from_doc(&doc);
            let bookmarks = extract_bookmarks_from_doc(&doc);
            Ok(PdfInspection {
                version,
                page_count,
                object_count,
                encrypted,
                file_size_bytes,
                sha256: sha,
                metadata,
                bookmarks,
                parse_time_ms: t0.elapsed().as_millis(),
            })
        }
        Err(e) => Ok(PdfInspection {
            version: "PDF".to_string(),
            page_count: 0,
            object_count: 0,
            encrypted: e.to_string().to_lowercase().contains("encrypt"),
            file_size_bytes,
            sha256: sha,
            metadata: BTreeMap::new(),
            bookmarks: Vec::new(),
            parse_time_ms: t0.elapsed().as_millis(),
        }),
    }
}

pub fn optimize_pdf_raw(bytes: &[u8]) -> Result<OptimizeResult, String> {
    let t0 = Instant::now();
    let old_size = bytes.len();
    let mut doc = Document::load_mem(bytes).map_err(|e| format!("No se pudo analizar el PDF en Rust: {e}"))?;

    doc.delete_zero_length_streams();
    doc.prune_objects();
    doc.renumber_objects();
    doc.compress();

    let mut out_buf = Vec::with_capacity(old_size);
    doc.save_to(&mut out_buf)
        .map_err(|e| format!("Error al serializar PDF optimizado: {e}"))?;

    // Si el archivo original ya tenía compresión XRef extrema y el re-empaquetado no redujo bytes, conservar el menor
    let final_bytes = if out_buf.len() < old_size {
        out_buf
    } else {
        bytes.to_vec()
    };
    let new_size = final_bytes.len();
    let saved_percent = if old_size > 0 && new_size < old_size {
        ((old_size - new_size) as f64 / old_size as f64) * 100.0
    } else {
        0.0
    };

    Ok(OptimizeResult {
        old_size,
        new_size,
        saved_percent,
        base64_pdf: B64.encode(&final_bytes),
        elapsed_ms: t0.elapsed().as_millis(),
    })
}

pub fn run_parallel_batch(paths: Vec<String>, mode: &str, output_dir: Option<String>) -> Result<BatchSummary, String> {
    let t0 = Instant::now();
    let threads_used = rayon::current_num_threads();

    if let Some(ref dir) = output_dir {
        fs::create_dir_all(dir).map_err(|e| format!("No se pudo crear carpeta de salida: {e}"))?;
    }

    let items: Vec<BatchItemReport> = paths
        .par_iter()
        .map(|p_str| {
            let path = Path::new(p_str);
            let file_name = path
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| p_str.clone());

            let raw = match fs::read(path) {
                Ok(b) => b,
                Err(e) => {
                    return BatchItemReport {
                        file_name,
                        input_path: p_str.clone(),
                        output_path: None,
                        status: format!("Error lectura: {e}"),
                        pages: 0,
                        objects: 0,
                        old_bytes: 0,
                        new_bytes: 0,
                        saved_percent: 0.0,
                        sha256: String::new(),
                    }
                }
            };

            let old_bytes = raw.len();
            let sha256 = compute_sha256_hex(&raw);

            match Document::load_mem(&raw) {
                Ok(mut doc) => {
                    let pages = doc.get_pages().len();
                    let objects = doc.objects.len();

                    if mode == "compress" {
                        doc.delete_zero_length_streams();
                        doc.prune_objects();
                        doc.renumber_objects();
                        doc.compress();
                        let mut out_buf = Vec::with_capacity(old_bytes);
                        if doc.save_to(&mut out_buf).is_ok() {
                            let final_buf = if out_buf.len() < old_bytes { &out_buf } else { &raw };
                            let new_bytes = final_buf.len();
                            let saved_percent = if old_bytes > 0 && new_bytes < old_bytes {
                                ((old_bytes - new_bytes) as f64 / old_bytes as f64) * 100.0
                            } else {
                                0.0
                            };

                            let out_file: PathBuf = if let Some(ref dir) = output_dir {
                                Path::new(dir).join(&file_name)
                            } else {
                                let stem = path.file_stem().map(|s| s.to_string_lossy()).unwrap_or_default();
                                path.with_file_name(format!("{stem}_optimizado.pdf"))
                            };

                            let status = match fs::write(&out_file, final_buf) {
                                Ok(_) => "Optimizado OK".to_string(),
                                Err(e) => format!("Error escritura: {e}"),
                            };

                            return BatchItemReport {
                                file_name,
                                input_path: p_str.clone(),
                                output_path: Some(out_file.to_string_lossy().to_string()),
                                status,
                                pages,
                                objects,
                                old_bytes,
                                new_bytes,
                                saved_percent,
                                sha256,
                            };
                        }
                    }

                    BatchItemReport {
                        file_name,
                        input_path: p_str.clone(),
                        output_path: None,
                        status: "Auditado OK".to_string(),
                        pages,
                        objects,
                        old_bytes,
                        new_bytes: old_bytes,
                        saved_percent: 0.0,
                        sha256,
                    }
                }
                Err(e) => BatchItemReport {
                    file_name,
                    input_path: p_str.clone(),
                    output_path: None,
                    status: format!("PDF cifrado o no estándar ({e})"),
                    pages: 0,
                    objects: 0,
                    old_bytes,
                    new_bytes: old_bytes,
                    saved_percent: 0.0,
                    sha256,
                },
            }
        })
        .collect();

    let succeeded = items.iter().filter(|i| i.status.contains("OK")).count();
    let total_old_bytes = items.iter().map(|i| i.old_bytes).sum();
    let total_new_bytes = items.iter().map(|i| i.new_bytes).sum();

    Ok(BatchSummary {
        total_files: items.len(),
        succeeded,
        total_old_bytes,
        total_new_bytes,
        elapsed_ms: t0.elapsed().as_millis(),
        threads_used,
        items,
    })
}
