use once_cell::sync::Lazy;
use rayon::prelude::*;
use regex::Regex;
use serde::{Deserialize, Serialize};
use similar::{ChangeTag, TextDiff};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageTextItemInput {
    pub id: String,
    pub page: usize, // 1-based
    pub text: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensitiveFinding {
    pub finding_id: String,
    pub item_id: String,
    pub page: usize,
    pub category: String,
    pub matched_value: String,
    pub masked_preview: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiffChunk {
    pub tag: String, // "equal" | "insert" | "delete"
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageDiffSummary {
    pub page: usize,
    pub similarity_percent: f64,
    pub added_lines: usize,
    pub removed_lines: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfDiffResult {
    pub overall_similarity_percent: f64,
    pub total_added: usize,
    pub total_removed: usize,
    pub total_unchanged: usize,
    pub elapsed_ms: u128,
    pub page_summaries: Vec<PageDiffSummary>,
    pub chunks: Vec<DiffChunk>,
}

static RE_CURP: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\b[A-Z][AEIOUX][A-Z]{2}\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[HM][A-Z]{2}[B-DF-HJ-NP-TV-Z]{3}[A-Z0-9]\d\b").unwrap()
});
static RE_RFC: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\b[A-ZÑ&]{3,4}\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])[A-Z0-9]{3}\b").unwrap()
});
static RE_EMAIL: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b").unwrap()
});
static RE_CLABE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\b\d{18}\b").unwrap()
});
static RE_CARD: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\b(?:\d[ -]*?){15,16}\b").unwrap()
});
static RE_PHONE: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"(?:\+?52[\s-]?)?(?:\(\d{2,3}\)[\s-]?|\b\d{2,3}[\s-])\d{3,4}[\s-]\d{4}\b").unwrap()
});
static RE_AMOUNT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?\b").unwrap()
});

fn passes_luhn(raw: &str) -> bool {
    let digits: Vec<u32> = raw.chars().filter_map(|c| c.to_digit(10)).collect();
    if digits.len() < 15 || digits.len() > 16 {
        return false;
    }
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(idx, &d)| {
            if idx % 2 == 1 {
                let dbl = d * 2;
                if dbl > 9 { dbl - 9 } else { dbl }
            } else {
                d
            }
        })
        .sum();
    sum % 10 == 0
}

fn mask_secret(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= 4 {
        return "••••".to_string();
    }
    let keep_start = 2.min(chars.len() / 3);
    let keep_end = 2.min(chars.len() / 3);
    let start: String = chars[..keep_start].iter().collect();
    let end: String = chars[chars.len() - keep_end..].iter().collect();
    format!("{start}••••••{end}")
}

pub fn scan_sensitive_items_rust(items: Vec<PageTextItemInput>) -> Vec<SensitiveFinding> {
    let per_item: Vec<Vec<SensitiveFinding>> = items
        .par_iter()
        .map(|item| {
            let mut local = Vec::new();
            let txt = item.text.trim();
            if txt.len() < 4 {
                return local;
            }

            let mut push_match = |cat: &str, val: &str, start_byte: usize, end_byte: usize| {
                // Calcular sub-rectángulo proporcional dentro del span de texto para censura quirúrgica
                let total_chars = txt.chars().count().max(1) as f64;
                let prefix_chars = txt[..start_byte].chars().count() as f64;
                let match_chars = txt[start_byte..end_byte].chars().count().max(1) as f64;
                let sub_x = item.x + item.width * (prefix_chars / total_chars);
                let sub_w = (item.width * (match_chars / total_chars)).max(16.0);

                local.push(SensitiveFinding {
                    finding_id: format!("{}_{}_{}", item.id, cat, start_byte),
                    item_id: item.id.clone(),
                    page: item.page,
                    category: cat.to_string(),
                    matched_value: val.to_string(),
                    masked_preview: mask_secret(val),
                    x: sub_x,
                    y: item.y,
                    width: sub_w,
                    height: item.height.max(10.0),
                });
            };

            for m in RE_CURP.find_iter(txt) {
                push_match("CURP", m.as_str(), m.start(), m.end());
            }
            for m in RE_RFC.find_iter(txt) {
                // Evitar duplicar si ya coincidió como prefijo de CURP
                if m.as_str().len() <= 13 {
                    push_match("RFC", m.as_str(), m.start(), m.end());
                }
            }
            for m in RE_EMAIL.find_iter(txt) {
                push_match("Correo", m.as_str(), m.start(), m.end());
            }
            for m in RE_CLABE.find_iter(txt) {
                push_match("CLABE (18 dígitos)", m.as_str(), m.start(), m.end());
            }
            for m in RE_CARD.find_iter(txt) {
                if passes_luhn(m.as_str()) {
                    push_match("Tarjeta Bancaria", m.as_str(), m.start(), m.end());
                }
            }
            for m in RE_PHONE.find_iter(txt) {
                push_match("Teléfono", m.as_str(), m.start(), m.end());
            }
            for m in RE_AMOUNT.find_iter(txt) {
                push_match("Monto ($)", m.as_str(), m.start(), m.end());
            }

            local
        })
        .collect();

    per_item.into_iter().flatten().collect()
}

pub fn compare_pdf_pages_rust(pages_a: Vec<String>, pages_b: Vec<String>) -> PdfDiffResult {
    let t0 = Instant::now();
    let max_pages = pages_a.len().max(pages_b.len());
    let mut page_summaries = Vec::with_capacity(max_pages);

    for idx in 0..max_pages {
        let a = pages_a.get(idx).map(|s| s.as_str()).unwrap_or("");
        let b = pages_b.get(idx).map(|s| s.as_str()).unwrap_or("");
        let p_diff = TextDiff::from_lines(a, b);
        let ratio = (p_diff.ratio() as f64) * 100.0;
        let mut added = 0usize;
        let mut removed = 0usize;
        for change in p_diff.iter_all_changes() {
            match change.tag() {
                ChangeTag::Insert => added += 1,
                ChangeTag::Delete => removed += 1,
                ChangeTag::Equal => {}
            }
        }
        page_summaries.push(PageDiffSummary {
            page: idx + 1,
            similarity_percent: (ratio * 10.0).round() / 10.0,
            added_lines: added,
            removed_lines: removed,
        });
    }

    let full_a = pages_a.join("\n--- Cambio de página ---\n");
    let full_b = pages_b.join("\n--- Cambio de página ---\n");
    let diff = TextDiff::from_lines(&full_a, &full_b);
    let overall_similarity_percent = ((diff.ratio() as f64) * 1000.0).round() / 10.0;

    let mut total_added = 0usize;
    let mut total_removed = 0usize;
    let mut total_unchanged = 0usize;
    let mut chunks: Vec<DiffChunk> = Vec::new();

    for change in diff.iter_all_changes() {
        let line = change.to_string();
        if line.trim().is_empty() {
            continue;
        }
        let tag_str = match change.tag() {
            ChangeTag::Equal => {
                total_unchanged += 1;
                "equal"
            }
            ChangeTag::Insert => {
                total_added += 1;
                "insert"
            }
            ChangeTag::Delete => {
                total_removed += 1;
                "delete"
            }
        };
        if chunks.len() < 450 {
            chunks.push(DiffChunk {
                tag: tag_str.to_string(),
                text: line.trim_end().to_string(),
            });
        }
    }

    PdfDiffResult {
        overall_similarity_percent,
        total_added,
        total_removed,
        total_unchanged,
        elapsed_ms: t0.elapsed().as_millis(),
        page_summaries,
        chunks,
    }
}
