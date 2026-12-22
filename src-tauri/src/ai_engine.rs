use crate::pii_diff::PageTextItemInput;
use once_cell::sync::Lazy;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::time::{Duration, Instant};

static RE_MONEY_FLEX: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r"\$\s*\d{1,3}(?:,\s*\d{3})+(?:\.\d{1,2})?|\$\s*\d+(?:\.\d{1,2})?").unwrap()
});

fn format_money(val: f64) -> String {
    let sign = if val < 0.0 { "-" } else { "" };
    let abs = val.abs();
    let cents = ((abs * 100.0).round() as u64) % 100;
    let whole = (abs * 100.0).round() as u64 / 100;
    let s = whole.to_string();
    let mut grouped = String::new();
    for (count, ch) in s.chars().rev().enumerate() {
        if count > 0 && count % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    let int_part: String = grouped.chars().rev().collect();
    format!("{sign}${int_part}.{cents:02}")
}

#[derive(Clone, Debug)]
struct AmountEntry {
    page: usize,
    concept: String,
    value: f64,
}

fn extract_all_amounts(pages_text: &[String]) -> Vec<AmountEntry> {
    let mut entries = Vec::new();
    for (p_idx, p_txt) in pages_text.iter().enumerate() {
        for line in p_txt.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let upper = trimmed.to_uppercase();
            // Evitar duplicar si la fila ya es una etiqueta de "IMPORTE TOTAL" / "GRAN TOTAL" impresa
            let is_summary_line = (upper.contains("IMPORTE TOTAL")
                || upper.starts_with("TOTAL |")
                || upper.starts_with("SUMA TOTAL"))
                && !upper.contains("01")
                && !upper.contains("02");
            if is_summary_line {
                continue;
            }

            for m in RE_MONEY_FLEX.find_iter(trimmed) {
                let raw_num: String = m
                    .as_str()
                    .chars()
                    .filter(|c| c.is_ascii_digit() || *c == '.')
                    .collect();
                if let Ok(val) = raw_num.parse::<f64>() {
                    if val > 0.0 {
                        let mut label = trimmed.replace(m.as_str(), "").trim().to_string();
                        label = label
                            .trim_matches('|')
                            .split('|')
                            .map(|s| s.trim())
                            .filter(|s| !s.is_empty())
                            .collect::<Vec<_>>()
                            .join(" · ");
                        if label.is_empty() {
                            label = format!("Partida en pág. {}", p_idx + 1);
                        }
                        if label.chars().count() > 54 {
                            label = format!("{}…", label.chars().take(52).collect::<String>());
                        }
                        entries.push(AmountEntry {
                            page: p_idx + 1,
                            concept: label,
                            value: val,
                        });
                    }
                }
            }
        }
    }
    entries
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiConfig {
    pub provider: String, // "local_rust" | "ollama" | "gemini" | "groq" | "openai" | "anthropic" | "claude_cli" | "gemini_cli"
    pub api_key: String,
    pub model: String,
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageAttachment {
    pub media_type: String, // image/png | image/jpeg | image/webp
    pub data: String,       // base64 sin prefijo
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiQueryRequest {
    #[serde(default)]
    pub images: Vec<ImageAttachment>,
    pub config: AiConfig,
    pub task: String, // "chat" | "summarize" | "translate" | "extract_tables" | "rewrite_text"
    pub user_prompt: String,
    pub target_language: Option<String>,
    pub selected_text: Option<String>,
    pub current_page: usize,
    pub pages_text: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiResponse {
    pub answer: String,
    pub cited_pages: Vec<usize>,
    pub provider_used: String,
    pub elapsed_ms: u128,
}

const STOPWORDS: &[&str] = &[
    "de", "la", "que", "el", "en", "y", "a", "los", "del", "se", "las", "por", "un", "para",
    "con", "no", "una", "su", "al", "lo", "como", "más", "mas", "pero", "sus", "le", "ya", "o",
    "este", "sí", "si", "porque", "esta", "entre", "cuando", "muy", "sin", "sobre", "también",
    "me", "hasta", "hay", "donde", "quien", "desde", "todo", "nos", "durante", "todos", "uno",
    "les", "ni", "contra", "otros", "ese", "eso", "ante", "ellos", "e", "esto", "mí", "antes",
    "the", "and", "of", "to", "in", "is", "for", "on", "that", "with", "as", "are", "this", "by",
];

fn tokenize(text: &str) -> Vec<String> {
    let stops: HashSet<&str> = STOPWORDS.iter().copied().collect();
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 2 && !stops.contains(w))
        .map(|w| w.to_string())
        .collect()
}

/// Recuperador BM25 nativo en Rust para encontrar las páginas más relevantes en milisegundos.
pub fn retrieve_top_pages_bm25(query: &str, pages_text: &[String], top_k: usize) -> Vec<usize> {
    if pages_text.is_empty() {
        return Vec::new();
    }
    let q_tokens = tokenize(query);
    if q_tokens.is_empty() {
        return (0..pages_text.len().min(top_k)).map(|i| i + 1).collect();
    }

    let n_docs = pages_text.len() as f64;
    let doc_tokens: Vec<Vec<String>> = pages_text.iter().map(|p| tokenize(p)).collect();
    let avg_dl = (doc_tokens.iter().map(|t| t.len()).sum::<usize>() as f64 / n_docs).max(1.0);

    let mut df: HashMap<&str, usize> = HashMap::new();
    for qt in &q_tokens {
        let count = doc_tokens
            .iter()
            .filter(|dt| dt.iter().any(|w| w == qt))
            .count();
        df.insert(qt.as_str(), count);
    }

    let k1 = 1.5;
    let b = 0.75;
    let mut scores: Vec<(usize, f64)> = doc_tokens
        .iter()
        .enumerate()
        .map(|(idx, dt)| {
            let dl = dt.len() as f64;
            let mut score = 0.0;
            for qt in &q_tokens {
                let tf = dt.iter().filter(|w| *w == qt).count() as f64;
                if tf > 0.0 {
                    let doc_freq = *df.get(qt.as_str()).unwrap_or(&0) as f64;
                    let idf = ((n_docs - doc_freq + 0.5) / (doc_freq + 0.5) + 1.0).ln();
                    let denom = tf + k1 * (1.0 - b + b * (dl / avg_dl));
                    score += idf * ((tf * (k1 + 1.0)) / denom);
                }
            }
            (idx + 1, score)
        })
        .collect();

    scores.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut selected: Vec<usize> = scores
        .into_iter()
        .filter(|(_, s)| *s > 0.0)
        .take(top_k)
        .map(|(p, _)| p)
        .collect();

    if selected.is_empty() {
        selected.extend((1..=pages_text.len().min(top_k)).collect::<Vec<_>>());
    }
    selected
}

/// Motor NLP y Analista Financiero 100 % local en Rust (funciona sin internet, sin Ollama y sin clave API).
fn run_local_rust_nlp(req: &AiQueryRequest, top_pages: &[usize]) -> String {
    let q_lower = req.user_prompt.to_lowercase();
    let asks_money_math = [
        "total", "suma", "sumar", "cuanto", "cuánto", "cantidad", "cantidades", "monto",
        "montos", "gasto", "gastos", "importe", "precio", "promedio", "mayor", "menor", "caro",
    ]
    .iter()
    .any(|kw| q_lower.contains(kw));

    let amounts = extract_all_amounts(&req.pages_text);

    if asks_money_math && !amounts.is_empty() {
        let total: f64 = amounts.iter().map(|a| a.value).sum();
        let count = amounts.len();
        let avg = total / (count as f64);
        let max_item = amounts
            .iter()
            .max_by(|a, b| a.value.partial_cmp(&b.value).unwrap_or(std::cmp::Ordering::Equal))
            .unwrap();
        let min_item = amounts
            .iter()
            .min_by(|a, b| a.value.partial_cmp(&b.value).unwrap_or(std::cmp::Ordering::Equal))
            .unwrap();

        let mut out = format!(
            "### Cálculo Exacto de Cantidades ({count} partidas detectadas)\n\n"
        );
        out.push_str(&format!(
            "- **Suma Total:** **{}**\n",
            format_money(total)
        ));
        out.push_str(&format!(
            "- **Promedio por partida:** `{}`\n",
            format_money(avg)
        ));
        out.push_str(&format!(
            "- **Monto mayor:** `{}` ({})\n",
            format_money(max_item.value),
            max_item.concept
        ));
        out.push_str(&format!(
            "- **Monto menor:** `{}` ({})\n\n",
            format_money(min_item.value),
            min_item.concept
        ));

        out.push_str("| # | Concepto / Fila | Monto |\n");
        out.push_str("|---|---|---|\n");
        for (idx, item) in amounts.iter().take(30).enumerate() {
            out.push_str(&format!(
                "| {:02} | {} | {} |\n",
                idx + 1,
                item.concept,
                format_money(item.value)
            ));
        }
        if amounts.len() > 30 {
            out.push_str(&format!(
                "| … | *({} partidas adicionales incluidas en el total)* | — |\n",
                amounts.len() - 30
            ));
        }
        out.push_str(&format!(
            "| **TOTAL** | **SUMA DE LAS {count} CANTIDADES** | **{}** |\n",
            format_money(total)
        ));
        return out;
    }

    match req.task.as_str() {
        "summarize" => {
            let mut out = format!(
                "### Resumen Ejecutivo ({} pág. analizadas en Rust)\n\n",
                req.pages_text.len()
            );

            if !amounts.is_empty() {
                let total: f64 = amounts.iter().map(|a| a.value).sum();
                out.push_str(&format!(
                    "- **Resumen financiero:** Se detectaron **{} partidas** por un total acumulado de **{}**.\n",
                    amounts.len(),
                    format_money(total)
                ));
            }

            let mut lines_picked: Vec<(usize, String)> = Vec::new();
            for (p_idx, p_txt) in req.pages_text.iter().enumerate() {
                for line in p_txt.lines() {
                    let clean = line.trim();
                    if clean.len() >= 18 && clean.len() <= 140 && !clean.starts_with('“') {
                        lines_picked.push((p_idx + 1, clean.to_string()));
                        if lines_picked.len() >= 8 {
                            break;
                        }
                    }
                }
                if lines_picked.len() >= 8 {
                    break;
                }
            }

            if lines_picked.is_empty() && amounts.is_empty() {
                return "No se detectó texto seleccionable suficiente. Si es un documento escaneado, pulsa **OCR Pág.** en la barra superior.".to_string();
            }

            for (pno, l) in lines_picked {
                out.push_str(&format!("- **Pág. {pno}:** {l}\n"));
            }
            out
        }
        "rewrite_text" => {
            let base = req.selected_text.clone().unwrap_or_else(|| req.user_prompt.clone());
            base.split_whitespace().collect::<Vec<_>>().join(" ")
        }
        _ => {
            let mut out = String::from("### Resultados encontrados en el documento\n\n");
            let q_toks = tokenize(&req.user_prompt);
            let mut matched_rows: Vec<(usize, String)> = Vec::new();

            for &pno in top_pages {
                if let Some(p_txt) = req.pages_text.get(pno.saturating_sub(1)) {
                    for line in p_txt.lines().map(|l| l.trim()).filter(|l| !l.is_empty()) {
                        let lower = line.to_lowercase();
                        if (!q_toks.is_empty() && q_toks.iter().any(|qt| lower.contains(qt)))
                            && line.len() <= 220
                        {
                            matched_rows.push((pno, line.to_string()));
                            if matched_rows.len() >= 10 {
                                break;
                            }
                        }
                    }
                }
            }

            if matched_rows.is_empty() {
                for &pno in top_pages.iter().take(2) {
                    if let Some(p_txt) = req.pages_text.get(pno.saturating_sub(1)) {
                        for line in p_txt
                            .lines()
                            .map(|l| l.trim())
                            .filter(|l| l.len() >= 12 && l.len() <= 180)
                            .take(5)
                        {
                            matched_rows.push((pno, line.to_string()));
                        }
                    }
                }
            }

            if matched_rows.is_empty() {
                out.push_str("No se encontró texto coincidente. Si el PDF es escaneado, pulsa **OCR Pág.** primero.");
            } else {
                for (pno, row) in matched_rows {
                    out.push_str(&format!("- **Pág. {pno}:** {row}\n"));
                }
                if !amounts.is_empty() {
                    let total: f64 = amounts.iter().map(|a| a.value).sum();
                    out.push_str(&format!(
                        "\n> **Dato financiero detectado:** {} partidas suman **{}**.",
                        amounts.len(),
                        format_money(total)
                    ));
                }
            }
            out
        }
    }
}

/// Extractor heurístico de tablas por coordenadas (X, Y) nativo en Rust -> genera CSV compatible con Microsoft Excel.
pub fn extract_tables_csv_rust(items: Vec<PageTextItemInput>, target_page: Option<usize>) -> Result<String, String> {
    let mut filtered: Vec<PageTextItemInput> = items
        .into_iter()
        .filter(|it| !it.text.trim().is_empty() && target_page.map_or(true, |p| it.page == p))
        .collect();

    if filtered.is_empty() {
        return Err("No hay elementos de texto en la selección para extraer tablas. Ejecuta OCR si es un escaneo.".to_string());
    }

    // Ordenar por página, luego coordenada Y ascendente, luego X ascendente
    filtered.sort_by(|a, b| {
        a.page
            .cmp(&b.page)
            .then_with(|| a.y.partial_cmp(&b.y).unwrap_or(std::cmp::Ordering::Equal))
            .then_with(|| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal))
    });

    // Agrupar en filas con tolerancia vertical de ±5.5 puntos
    let mut rows: Vec<(usize, f64, Vec<PageTextItemInput>)> = Vec::new();
    for it in filtered {
        if let Some(last) = rows.last_mut() {
            if last.0 == it.page && (last.1 - it.y).abs() <= 5.5 {
                last.2.push(it);
                continue;
            }
        }
        rows.push((it.page, it.y, vec![it]));
    }

    let mut csv = String::from("\u{FEFF}Pagina,Columna_1,Columna_2,Columna_3,Columna_4,Columna_5,Columna_6\r\n");
    let mut table_row_count = 0usize;

    for (page, _y, mut row_items) in rows {
        row_items.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));

        // Unir tokens muy cercanos en la misma celda y separar columnas cuando hay salto horizontal > 14 pt
        let mut cells: Vec<String> = Vec::new();
        let mut prev_right: Option<f64> = None;

        for item in row_items {
            let clean = item.text.trim().replace('"', "\"\"");
            if let Some(pr) = prev_right {
                if item.x - pr > 14.0 {
                    cells.push(clean);
                } else if let Some(last_cell) = cells.last_mut() {
                    last_cell.push(' ');
                    last_cell.push_str(&clean);
                }
            } else {
                cells.push(clean);
            }
            prev_right = Some(item.x + item.width);
        }

        if cells.len() >= 2 {
            table_row_count += 1;
            let escaped: Vec<String> = cells.into_iter().map(|c| format!("\"{c}\"")).collect();
            csv.push_str(&format!("{page},{}\r\n", escaped.join(",")));
        }
    }

    if table_row_count == 0 {
        return Err("No se detectaron filas multicolumna tipo tabla en esta página.".to_string());
    }
    Ok(csv)
}

// ---------------------------------------------------------------------------
// CLIs oficiales con suscripción (Claude Code / Gemini CLI): sin API key.
// Se ejecuta el binario del propio usuario, que usa su sesión ya iniciada.
// ---------------------------------------------------------------------------
fn which_in_path(name: &str) -> Option<std::path::PathBuf> {
    let paths = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&paths) {
        for ext in ["", ".exe", ".cmd"] {
            let cand = dir.join(format!("{name}{ext}"));
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

pub fn find_cli_binary(kind: &str, custom: &str) -> Option<std::path::PathBuf> {
    let custom = custom.trim();
    if !custom.is_empty() {
        let p = std::path::PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Some(p) = which_in_path(kind) {
        return Some(p);
    }
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(std::path::PathBuf::from)?;
    let mut cands: Vec<std::path::PathBuf> = vec![
        home.join(".local/bin").join(kind),
        home.join(".claude/local").join(kind),
        home.join(".npm-global/bin").join(kind),
        std::path::PathBuf::from("/usr/local/bin").join(kind),
    ];
    if kind == "claude" {
        // Binario incluido en la extensión de Claude Code para VS Code
        for ext_dir in [".vscode/extensions", ".vscode-server/extensions", ".cursor/extensions"] {
            if let Ok(rd) = fs::read_dir(home.join(ext_dir)) {
                let mut found: Vec<_> = rd
                    .flatten()
                    .filter(|e| e.file_name().to_string_lossy().starts_with("anthropic.claude-code-"))
                    .map(|e| e.path().join("resources/native-binary"))
                    .collect();
                found.sort();
                for d in found.into_iter().rev() {
                    cands.push(d.join("claude"));
                    cands.push(d.join("claude.exe"));
                }
            }
        }
    }
    cands.into_iter().find(|p| p.is_file())
}

pub fn detect_cli_tools() -> Vec<String> {
    let mut out = Vec::new();
    if let Some(p) = find_cli_binary("claude", "") {
        out.push(format!("claude={}", p.display()));
    }
    if let Some(p) = find_cli_binary("gemini", "") {
        out.push(format!("gemini={}", p.display()));
    }
    out
}

fn run_cli(bin: &std::path::Path, args: &[String], stdin_text: &str, timeout_s: u64) -> Result<String, String> {
    use std::io::{Read, Write};
    use std::process::{Command, Stdio};

    let workdir = std::env::temp_dir().join("librepdf_ai_cwd");
    let _ = fs::create_dir_all(&workdir);
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .current_dir(&workdir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo ejecutar '{}': {e}", bin.display()))?;

    let mut stdin = child.stdin.take().ok_or("sin stdin")?;
    let input = stdin_text.to_string();
    std::thread::spawn(move || {
        let _ = stdin.write_all(input.as_bytes());
    });
    let mut so = child.stdout.take().ok_or("sin stdout")?;
    let mut se = child.stderr.take().ok_or("sin stderr")?;
    let h_out = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = so.read_to_end(&mut b);
        b
    });
    let h_err = std::thread::spawn(move || {
        let mut b = Vec::new();
        let _ = se.read_to_end(&mut b);
        b
    });

    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() > Duration::from_secs(timeout_s) {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("La IA tardó más de {timeout_s} s y se canceló."));
                }
                std::thread::sleep(Duration::from_millis(60));
            }
            Err(e) => return Err(format!("Error esperando al proceso: {e}")),
        }
    };
    let out = String::from_utf8_lossy(&h_out.join().unwrap_or_default()).to_string();
    let err = String::from_utf8_lossy(&h_err.join().unwrap_or_default()).to_string();
    if !status.success() && out.trim().is_empty() {
        return Err(format!(
            "El comando terminó con error ({}): {}\n¿Iniciaste sesión? Ejecuta '{}' en una terminal una vez para autenticarte.",
            status,
            err.trim(),
            bin.display()
        ));
    }
    Ok(out.trim().to_string())
}

fn call_cli_provider(cfg: &AiConfig, system_prompt: &str, user_content: &str, images: &[ImageAttachment]) -> Result<String, String> {
    if cfg.provider == "claude_cli" {
        let bin = find_cli_binary("claude", &cfg.base_url).ok_or(
            "No encontré Claude Code. Instálalo (https://claude.com/claude-code) o indica la ruta del binario en ⚙️ Configuración IA.",
        )?;
        let mut args: Vec<String> = vec![
            "-p".into(),
            "--tools".into(),
            "".into(),
            "--no-session-persistence".into(),
            // Ahorro enorme de tokens y tiempo: no cargar plugins, MCPs, skills ni CLAUDE.md del usuario
            "--setting-sources".into(),
            "".into(),
            "--strict-mcp-config".into(),
            "--disable-slash-commands".into(),
            "--output-format".into(),
            "text".into(),
            "--system-prompt".into(),
            system_prompt.to_string(),
        ];
        let model = cfg.model.trim();
        if !model.is_empty() && model != "default" {
            args.push("--model".into());
            args.push(model.to_string());
        }
        if images.is_empty() {
            return run_cli(&bin, &args, user_content, 240);
        }
        // Con imágenes: entrada stream-json (bloques de imagen base64) y salida stream-json
        let pos = args.iter().position(|a| a == "text").ok_or("args")?;
        args[pos] = "stream-json".into();
        args.push("--input-format".into());
        args.push("stream-json".into());
        args.push("--verbose".into());
        let mut content = vec![json!({ "type": "text", "text": user_content })];
        for im in images {
            content.push(json!({ "type": "image", "source": { "type": "base64", "media_type": im.media_type, "data": im.data } }));
        }
        let line = json!({ "type": "user", "message": { "role": "user", "content": content } }).to_string() + "\n";
        let raw = run_cli(&bin, &args, &line, 300)?;
        let mut result: Option<String> = None;
        for l in raw.lines() {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(l) {
                if v["type"] == "result" {
                    if let Some(r) = v["result"].as_str() {
                        result = Some(r.to_string());
                    }
                }
            }
        }
        result.ok_or_else(|| "Claude Code no devolvió resultado para la imagen.".to_string())
    } else {
        let bin = find_cli_binary("gemini", &cfg.base_url).ok_or(
            "No encontré Gemini CLI. Instálalo (npm i -g @google/gemini-cli) o indica la ruta en ⚙️ Configuración IA.",
        )?;
        let full = format!("{system_prompt}\n\n{user_content}");
        let mut args: Vec<String> = vec!["-p".into(), " ".into()];
        let model = cfg.model.trim();
        if !model.is_empty() && model != "default" {
            args.push("-m".into());
            args.push(model.to_string());
        }
        run_cli(&bin, &args, &full, 240)
    }
}

fn call_llm_provider(cfg: &AiConfig, system_prompt: &str, user_content: &str, images: &[ImageAttachment]) -> Result<String, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(75))
        .build();

    match cfg.provider.as_str() {
        "claude_cli" | "gemini_cli" => call_cli_provider(cfg, system_prompt, user_content, images),
        "ollama" => {
            let base = if cfg.base_url.trim().is_empty() {
                "http://localhost:11434"
            } else {
                cfg.base_url.trim().trim_end_matches('/')
            };
            let model = if cfg.model.trim().is_empty() { "llama3.2" } else { cfg.model.trim() };
            let url = format!("{base}/api/chat");
            let body = json!({
                "model": model,
                "stream": false,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": user_content, "images": images.iter().map(|i| i.data.clone()).collect::<Vec<_>>() }
                ]
            });
            let resp: serde_json::Value = agent
                .post(&url)
                .send_json(body)
                .map_err(|e| format!("No se pudo conectar con Ollama en {base} ({e}). Verifica que Ollama esté abierto o cambia a Motor Local Rust / Gemini / Groq."))?
                .into_json()
                .map_err(|e| format!("Respuesta inválida de Ollama: {e}"))?;

            Ok(resp["message"]["content"]
                .as_str()
                .unwrap_or("Sin respuesta del modelo local.")
                .to_string())
        }
        "gemini" => {
            if cfg.api_key.trim().is_empty() {
                return Err("Ingresa tu clave API de Google Gemini en ⚙️ Configuración IA.".to_string());
            }
            let model = if cfg.model.trim().is_empty() {
                "gemini-2.0-flash"
            } else {
                cfg.model.trim()
            };
            let url = format!(
                "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent?key={}",
                model,
                cfg.api_key.trim()
            );
            let mut parts = vec![json!({ "text": user_content })];
            for im in images {
                parts.push(json!({ "inline_data": { "mime_type": im.media_type, "data": im.data } }));
            }
            let body = json!({
                "system_instruction": {
                    "parts": [{ "text": system_prompt }]
                },
                "contents": [{
                    "parts": parts
                }]
            });
            let resp: serde_json::Value = agent
                .post(&url)
                .send_json(body)
                .map_err(|e| format!("Error llamando a Gemini API: {e}"))?
                .into_json()
                .map_err(|e| format!("JSON inválido de Gemini: {e}"))?;

            Ok(resp["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .unwrap_or("Gemini no devolvió texto.")
                .to_string())
        }
        "anthropic" => {
            if cfg.api_key.trim().is_empty() {
                return Err("Ingresa tu clave API de Anthropic (Claude) en ⚙️ Configuración IA.".to_string());
            }
            let model = if cfg.model.trim().is_empty() { "claude-haiku-5-5" } else { cfg.model.trim() };
            let mut blocks = vec![json!({ "type": "text", "text": user_content })];
            for im in images {
                blocks.push(json!({ "type": "image", "source": { "type": "base64", "media_type": im.media_type, "data": im.data } }));
            }
            let body = json!({
                "model": model,
                "max_tokens": 4096,
                "system": system_prompt,
                "messages": [{ "role": "user", "content": blocks }]
            });
            let resp: serde_json::Value = agent
                .post("https://api.anthropic.com/v1/messages")
                .set("x-api-key", cfg.api_key.trim())
                .set("anthropic-version", "2023-06-01")
                .send_json(body)
                .map_err(|e| format!("Error llamando a Claude (Anthropic): {e}"))?
                .into_json()
                .map_err(|e| format!("Respuesta JSON inválida de Claude: {e}"))?;
            Ok(resp["content"][0]["text"]
                .as_str()
                .unwrap_or("Claude no devolvió texto.")
                .to_string())
        }
        "groq" | "openai" => {
            if cfg.api_key.trim().is_empty() {
                return Err(format!("Ingresa tu clave API de {} en ⚙️ Configuración IA.", cfg.provider.to_uppercase()));
            }
            let default_base = if cfg.provider == "groq" {
                "https://api.groq.com/openai/v1"
            } else {
                "https://api.openai.com/v1"
            };
            let base = if cfg.base_url.trim().is_empty() {
                default_base
            } else {
                cfg.base_url.trim().trim_end_matches('/')
            };
            let default_model = if cfg.provider == "groq" {
                "llama-3.3-70b-versatile"
            } else {
                "gpt-4o-mini"
            };
            let model = if cfg.model.trim().is_empty() { default_model } else { cfg.model.trim() };
            let url = format!("{base}/chat/completions");
            let oa_content = if images.is_empty() {
                json!(user_content)
            } else {
                let mut c = vec![json!({ "type": "text", "text": user_content })];
                for im in images {
                    c.push(json!({ "type": "image_url", "image_url": { "url": format!("data:{};base64,{}", im.media_type, im.data) } }));
                }
                json!(c)
            };
            let body = json!({
                "model": model,
                "temperature": 0.25,
                "messages": [
                    { "role": "system", "content": system_prompt },
                    { "role": "user", "content": oa_content }
                ]
            });
            let resp: serde_json::Value = agent
                .post(&url)
                .set("Authorization", &format!("Bearer {}", cfg.api_key.trim()))
                .send_json(body)
                .map_err(|e| format!("Error llamando a {}: {e}", cfg.provider.to_uppercase()))?
                .into_json()
                .map_err(|e| format!("Respuesta JSON inválida: {e}"))?;

            Ok(resp["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("Sin contenido en la respuesta.")
                .to_string())
        }
        _ => Err("Proveedor local_rust".to_string()),
    }
}

pub fn list_ollama_models(base_url: &str) -> Vec<String> {
    let base = if base_url.trim().is_empty() {
        "http://localhost:11434"
    } else {
        base_url.trim().trim_end_matches('/')
    };
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_millis(1200))
        .timeout_read(Duration::from_millis(2000))
        .build();
    if let Ok(resp) = agent.get(&format!("{base}/api/tags")).call() {
        if let Ok(val) = resp.into_json::<serde_json::Value>() {
            if let Some(arr) = val["models"].as_array() {
                return arr
                    .iter()
                    .filter_map(|m| m["name"].as_str().map(|s| s.to_string()))
                    .collect();
            }
        }
    }
    Vec::new()
}

pub fn execute_ai_query(req: AiQueryRequest) -> Result<AiResponse, String> {
    let t0 = Instant::now();

    let query_for_rag = if !req.user_prompt.trim().is_empty() {
        req.user_prompt.clone()
    } else {
        req.pages_text
            .get(req.current_page.saturating_sub(1))
            .cloned()
            .unwrap_or_default()
    };

    let cited_pages = match req.task.as_str() {
        "translate" => vec![req.current_page.max(1)],
        "rewrite_text" => vec![req.current_page.max(1)],
        _ => retrieve_top_pages_bm25(&query_for_rag, &req.pages_text, 5),
    };

    if req.task == "agent" || req.task == "ocr" {
        if req.config.provider == "local_rust" {
            return Err("Esta función necesita un proveedor de IA (Claude Code, Gemini, Ollama...). Cámbialo en ⚙️ Configuración IA.".to_string());
        }
        let sys = if req.task == "ocr" {
            "Eres un motor OCR de máxima precisión. Transcribe fielmente TODO el texto visible en la(s) imagen(es), en su idioma original, conservando el orden de lectura, los saltos de línea, los acentos y la ortografía exacta. Las tablas se transcriben fila por fila con columnas separadas por ' | '. No resumas, no traduzcas, no corrijas ni inventes. Si algo es ilegible escribe [ilegible]. Devuelve SOLO la transcripción, sin comentarios ni bloques de código."
        } else {
            "Eres el agente de LibrePDF Studio y controlas el editor PDF. Responde SIEMPRE y SOLO con un objeto JSON válido, sin texto fuera del JSON ni bloques de código."
        };
        let answer = call_llm_provider(&req.config, sys, &req.user_prompt, &req.images)?;
        return Ok(AiResponse {
            answer,
            cited_pages: vec![],
            provider_used: format!("{} ({})", req.config.provider, req.config.model),
            elapsed_ms: t0.elapsed().as_millis(),
        });
    }

    if req.config.provider == "local_rust" {
        let answer = run_local_rust_nlp(&req, &cited_pages);
        return Ok(AiResponse {
            answer,
            cited_pages,
            provider_used: "Motor Nativo Rust (Offline)".to_string(),
            elapsed_ms: t0.elapsed().as_millis(),
        });
    }

    // Construir contexto RAG preciso con las páginas recuperadas por BM25
    let mut context = String::new();
    for &pno in &cited_pages {
        if let Some(txt) = req.pages_text.get(pno.saturating_sub(1)) {
            let clipped: String = txt.chars().take(3600).collect();
            context.push_str(&format!("\n--- [PÁGINA {pno}] ---\n{clipped}\n"));
        }
    }

    let system_prompt = match req.task.as_str() {
        "rewrite_text" => "Eres un editor profesional de documentos PDF. Devuelve ÚNICAMENTE el texto final reescrito o traducido, sin comillas ni explicaciones adicionales, listo para insertarse directamente en el PDF.",
        "translate" => "Eres un traductor técnico y legal experto. Traduce fielmente conservando estructura, cifras y formato claro.",
        "extract_tables" => "Extrae todas las tablas presentes en el texto en formato CSV limpio (separado por comas) y muestra también un resumen legible.",
        _ => "Eres el Copiloto IA de LibrePDF Studio. Responde en español claro, preciso y estructurado, citando siempre el número de página entre corchetes como [Pág. 1] cuando uses datos del documento.",
    };

    let user_content = match req.task.as_str() {
        "rewrite_text" => format!(
            "Instrucción: {}\n\nTexto original del PDF:\n{}",
            req.user_prompt,
            req.selected_text.unwrap_or_default()
        ),
        "translate" => format!(
            "Traduce el contenido de la página {} al idioma {}:\n{}",
            req.current_page,
            req.target_language.unwrap_or_else(|| "Inglés".to_string()),
            context
        ),
        "summarize" => format!(
            "Elabora un resumen ejecutivo completo con puntos clave, fechas/montos relevantes y citas [Pág. X] del siguiente documento PDF:\n{}",
            context
        ),
        _ => format!(
            "Contexto recuperado del PDF por motor BM25 Rust:\n{}\n\nSolicitud del usuario: {}",
            context, req.user_prompt
        ),
    };

    let answer = call_llm_provider(&req.config, system_prompt, &user_content, &req.images)?;
    Ok(AiResponse {
        answer,
        cited_pages,
        provider_used: format!("{} ({})", req.config.provider.to_uppercase(), req.config.model),
        elapsed_ms: t0.elapsed().as_millis(),
    })
}
