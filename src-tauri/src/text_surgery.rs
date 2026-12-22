use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, ObjectId};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

#[derive(Clone, Debug)]
struct FontMetricsInfo {
    is_two_byte_cid: bool,
    default_width: f64,
    widths: HashMap<u32, f64>,
}

impl Default for FontMetricsInfo {
    fn default() -> Self {
        Self {
            is_two_byte_cid: false,
            default_width: 560.0,
            widths: HashMap::new(),
        }
    }
}

fn obj_as_f64(o: &Object) -> Option<f64> {
    match o {
        Object::Real(r) => Some(*r as f64),
        Object::Integer(i) => Some(*i as f64),
        _ => None,
    }
}

fn resolve_dict<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Dictionary> {
    match obj {
        Object::Dictionary(d) => Some(d),
        Object::Reference(id) => doc.get_object(*id).ok().and_then(|o| o.as_dict().ok()),
        _ => None,
    }
}

fn resolve_array<'a>(doc: &'a Document, obj: &'a Object) -> Option<&'a Vec<Object>> {
    match obj {
        Object::Array(a) => Some(a),
        Object::Reference(id) => doc.get_object(*id).ok().and_then(|o| o.as_array().ok()),
        _ => None,
    }
}

/// Extrae métricas reales (/W para Type0 CIDFont y /Widths para Type1/TrueType) de los recursos de la página.
fn collect_page_font_metrics(doc: &Document, page_id: ObjectId) -> HashMap<Vec<u8>, FontMetricsInfo> {
    let mut map = HashMap::new();
    let page_dict = match doc.get_object(page_id).and_then(|o| o.as_dict()) {
        Ok(d) => d,
        Err(_) => return map,
    };

    let res_dict = page_dict
        .get(b"Resources")
        .ok()
        .and_then(|o| resolve_dict(doc, o));
    let font_dict = res_dict
        .and_then(|r| r.get(b"Font").ok())
        .and_then(|f| resolve_dict(doc, f));

    let Some(fonts) = font_dict else {
        return map;
    };

    for (fname, fobj) in fonts.iter() {
        let mut info = FontMetricsInfo::default();
        if let Some(fd) = resolve_dict(doc, fobj) {
            let subtype = fd
                .get(b"Subtype")
                .ok()
                .and_then(|o| o.as_name().ok())
                .unwrap_or(b"");

            if subtype == b"Type0" {
                let enc_name = fd
                    .get(b"Encoding")
                    .ok()
                    .and_then(|o| o.as_name().ok())
                    .unwrap_or(b"Identity-H");
                info.is_two_byte_cid = enc_name.starts_with(b"Identity") || enc_name.contains(&b'H');

                if let Some(desc_arr) = fd.get(b"DescendantFonts").ok().and_then(|o| resolve_array(doc, o)) {
                    if let Some(first_desc) = desc_arr.first().and_then(|o| resolve_dict(doc, o)) {
                        if let Some(dw) = first_desc.get(b"DW").ok().and_then(obj_as_f64) {
                            info.default_width = dw;
                        }
                        if let Some(w_arr) = first_desc.get(b"W").ok().and_then(|o| resolve_array(doc, o)) {
                            let mut idx = 0usize;
                            while idx + 1 < w_arr.len() {
                                let start_cid = obj_as_f64(&w_arr[idx]).unwrap_or(0.0) as u32;
                                if let Some(sub_arr) = resolve_array(doc, &w_arr[idx + 1]) {
                                    for (offset, w_obj) in sub_arr.iter().enumerate() {
                                        if let Some(w_val) = obj_as_f64(w_obj) {
                                            info.widths.insert(start_cid + offset as u32, w_val);
                                        }
                                    }
                                    idx += 2;
                                } else if idx + 2 < w_arr.len() {
                                    let end_cid = obj_as_f64(&w_arr[idx + 1]).unwrap_or(0.0) as u32;
                                    let w_val = obj_as_f64(&w_arr[idx + 2]).unwrap_or(info.default_width);
                                    for cid in start_cid..=end_cid.min(start_cid + 4096) {
                                        info.widths.insert(cid, w_val);
                                    }
                                    idx += 3;
                                } else {
                                    break;
                                }
                            }
                        }
                    }
                }
            } else {
                let first_char = fd
                    .get(b"FirstChar")
                    .ok()
                    .and_then(obj_as_f64)
                    .unwrap_or(0.0) as u32;
                if let Some(w_arr) = fd.get(b"Widths").ok().and_then(|o| resolve_array(doc, o)) {
                    for (offset, w_obj) in w_arr.iter().enumerate() {
                        if let Some(w_val) = obj_as_f64(w_obj) {
                            info.widths.insert(first_char + offset as u32, w_val);
                        }
                    }
                }
            }
        }
        map.insert(fname.clone(), info);
    }

    map
}

fn mul_mat(m1: [f64; 6], m2: [f64; 6]) -> [f64; 6] {
    [
        m1[0] * m2[0] + m1[1] * m2[2],
        m1[0] * m2[1] + m1[1] * m2[3],
        m1[2] * m2[0] + m1[3] * m2[2],
        m1[2] * m2[1] + m1[3] * m2[3],
        m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
        m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
    ]
}

#[derive(Clone)]
struct GraphicsState {
    ctm: [f64; 6],
    font_name: Vec<u8>,
    font_size: f64,
    char_space: f64,
    word_space: f64,
    horiz_scale: f64,
    leading: f64,
}

impl Default for GraphicsState {
    fn default() -> Self {
        Self {
            ctm: [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            font_name: Vec::new(),
            font_size: 12.0,
            char_space: 0.0,
            word_space: 0.0,
            horiz_scale: 100.0,
            leading: 14.0,
        }
    }
}

///Procesa un string de glifos (1-byte o 2-byte CID Type0), eliminando únicamente los glifos
/// cuyas coordenadas X caen en la caja objetivo y reemplazándolos por el desplazamiento negativo TJ
/// exacto (-thousandths) para que ninguna columna vecina se mueva ni un milímetro.
fn filter_string_bytes_into_tj_items(
    bytes: &[u8],
    str_fmt: lopdf::StringFormat,
    cur_x: &mut f64,
    baseline_y: f64,
    gs: &GraphicsState,
    finfo: &FontMetricsInfo,
    ctm_x_scale: f64,
    target_x0: f64,
    target_x1: f64,
    target_y0: f64,
    target_y1: f64,
    erased_count: &mut usize,
) -> Vec<Object> {
    let y_matches = baseline_y >= target_y0 && baseline_y <= target_y1;
    let step = if finfo.is_two_byte_cid && bytes.len() % 2 == 0 {
        2
    } else {
        1
    };

    let h_factor = (gs.horiz_scale / 100.0) * ctm_x_scale;
    let mut out_items: Vec<Object> = Vec::new();
    let mut kept_buf: Vec<u8> = Vec::new();
    let mut pending_kern_thousandths: f64 = 0.0;

    let mut i = 0usize;
    while i < bytes.len() {
        let end = (i + step).min(bytes.len());
        let glyph_slice = &bytes[i..end];
        let cid: u32 = if glyph_slice.len() == 2 {
            u16::from_be_bytes([glyph_slice[0], glyph_slice[1]]) as u32
        } else {
            glyph_slice[0] as u32
        };

        let w_thousandths = *finfo.widths.get(&cid).unwrap_or(&finfo.default_width);
        let is_space = cid == 32;
        let extra_space = gs.char_space + if is_space { gs.word_space } else { 0.0 };
        let advance_pt = ((w_thousandths / 1000.0) * gs.font_size + extra_space) * h_factor;

        let gx_mid = *cur_x + advance_pt * 0.5;
        let hit = y_matches && gx_mid >= target_x0 && gx_mid <= target_x1;

        if hit {
            // Vaciar buffer conservado previo antes de insertar compensación de avance
            if !kept_buf.is_empty() {
                out_items.push(Object::String(std::mem::take(&mut kept_buf), str_fmt));
            }
            // En TJ: restar (-avance) mueve el cursor hacia la derecha exactamente igual que el glifo borrado
            let equiv_thousandths = if gs.font_size.abs() > 1e-4 {
                w_thousandths + (extra_space / gs.font_size) * 1000.0
            } else {
                w_thousandths
            };
            pending_kern_thousandths -= equiv_thousandths;
            *erased_count += 1;
        } else {
            if pending_kern_thousandths.abs() > 0.01 {
                out_items.push(Object::Real(pending_kern_thousandths));
                pending_kern_thousandths = 0.0;
            }
            kept_buf.extend_from_slice(glyph_slice);
        }

        *cur_x += advance_pt;
        i = end;
    }

    if !kept_buf.is_empty() {
        out_items.push(Object::String(kept_buf, str_fmt));
    }
    if pending_kern_thousandths.abs() > 0.01 {
        out_items.push(Object::Real(pending_kern_thousandths));
    }

    out_items
}

fn erase_in_operations(
    operations: &mut Vec<Operation>,
    fonts: &HashMap<Vec<u8>, FontMetricsInfo>,
    initial_ctm: [f64; 6],
    target_x0: f64,
    target_x1: f64,
    target_y0: f64,
    target_y1: f64,
) -> usize {
    let mut erased_total = 0usize;
    let mut stack: Vec<GraphicsState> = Vec::new();
    let mut gs = GraphicsState {
        ctm: initial_ctm,
        ..Default::default()
    };
    let mut tm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
    let mut tlm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

    for op in operations.iter_mut() {
        match op.operator.as_str() {
            "q" => stack.push(gs.clone()),
            "Q" => {
                if let Some(prev) = stack.pop() {
                    gs = prev;
                }
            }
            "cm" if op.operands.len() == 6 => {
                let m = [
                    obj_as_f64(&op.operands[0]).unwrap_or(1.0),
                    obj_as_f64(&op.operands[1]).unwrap_or(0.0),
                    obj_as_f64(&op.operands[2]).unwrap_or(0.0),
                    obj_as_f64(&op.operands[3]).unwrap_or(1.0),
                    obj_as_f64(&op.operands[4]).unwrap_or(0.0),
                    obj_as_f64(&op.operands[5]).unwrap_or(0.0),
                ];
                gs.ctm = mul_mat(m, gs.ctm);
            }
            "BT" => {
                tm = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];
                tlm = tm;
            }
            "Tf" if op.operands.len() >= 2 => {
                if let Ok(name) = op.operands[0].as_name() {
                    gs.font_name = name.to_vec();
                }
                if let Some(sz) = obj_as_f64(&op.operands[1]) {
                    gs.font_size = sz;
                }
            }
            "Tc" if !op.operands.is_empty() => {
                gs.char_space = obj_as_f64(&op.operands[0]).unwrap_or(0.0);
            }
            "Tw" if !op.operands.is_empty() => {
                gs.word_space = obj_as_f64(&op.operands[0]).unwrap_or(0.0);
            }
            "Tz" if !op.operands.is_empty() => {
                gs.horiz_scale = obj_as_f64(&op.operands[0]).unwrap_or(100.0);
            }
            "TL" if !op.operands.is_empty() => {
                gs.leading = obj_as_f64(&op.operands[0]).unwrap_or(0.0);
            }
            "Tm" if op.operands.len() == 6 => {
                tm = [
                    obj_as_f64(&op.operands[0]).unwrap_or(1.0),
                    obj_as_f64(&op.operands[1]).unwrap_or(0.0),
                    obj_as_f64(&op.operands[2]).unwrap_or(0.0),
                    obj_as_f64(&op.operands[3]).unwrap_or(1.0),
                    obj_as_f64(&op.operands[4]).unwrap_or(0.0),
                    obj_as_f64(&op.operands[5]).unwrap_or(0.0),
                ];
                tlm = tm;
            }
            "Td" if op.operands.len() >= 2 => {
                let tx = obj_as_f64(&op.operands[0]).unwrap_or(0.0);
                let ty = obj_as_f64(&op.operands[1]).unwrap_or(0.0);
                tlm = mul_mat([1.0, 0.0, 0.0, 1.0, tx, ty], tlm);
                tm = tlm;
            }
            "TD" if op.operands.len() >= 2 => {
                let tx = obj_as_f64(&op.operands[0]).unwrap_or(0.0);
                let ty = obj_as_f64(&op.operands[1]).unwrap_or(0.0);
                gs.leading = -ty;
                tlm = mul_mat([1.0, 0.0, 0.0, 1.0, tx, ty], tlm);
                tm = tlm;
            }
            "T*" => {
                tlm = mul_mat([1.0, 0.0, 0.0, 1.0, 0.0, -gs.leading], tlm);
                tm = tlm;
            }
            "Tj" if !op.operands.is_empty() => {
                let full_m = mul_mat(tm, gs.ctm);
                let mut cur_x = full_m[4];
                let baseline_y = full_m[5];
                let x_scale = full_m[0].hypot(full_m[1]).max(0.01);
                let default_fi = FontMetricsInfo::default();
                let finfo = fonts.get(&gs.font_name).unwrap_or(&default_fi);

                // Si font_size efectivo viene en la matriz Tm (ej. font_size == 1 y Tm escala por 12)
                let mut eff_gs = gs.clone();
                let mut eff_x_scale = x_scale;
                if (eff_gs.font_size - 1.0).abs() < 1e-3 && x_scale > 3.0 {
                    eff_gs.font_size = x_scale;
                    eff_x_scale = 1.0;
                }

                if let Object::String(bytes, fmt) = &op.operands[0] {
                    let mut local_erased = 0usize;
                    let start_x = cur_x;
                    let items = filter_string_bytes_into_tj_items(
                        bytes,
                        *fmt,
                        &mut cur_x,
                        baseline_y,
                        &eff_gs,
                        finfo,
                        eff_x_scale,
                        target_x0,
                        target_x1,
                        target_y0,
                        target_y1,
                        &mut local_erased,
                    );
                    if local_erased > 0 {
                        erased_total += local_erased;
                        op.operator = "TJ".to_string();
                        op.operands = vec![Object::Array(items)];
                    }
                    let adv = (cur_x - start_x) / x_scale;
                    tm = mul_mat([1.0, 0.0, 0.0, 1.0, adv, 0.0], tm);
                }
            }
            "TJ" if !op.operands.is_empty() => {
                let full_m = mul_mat(tm, gs.ctm);
                let mut cur_x = full_m[4];
                let start_x = cur_x;
                let baseline_y = full_m[5];
                let x_scale = full_m[0].hypot(full_m[1]).max(0.01);
                let default_fi = FontMetricsInfo::default();
                let finfo = fonts.get(&gs.font_name).unwrap_or(&default_fi);

                let mut eff_gs = gs.clone();
                let mut eff_x_scale = x_scale;
                if (eff_gs.font_size - 1.0).abs() < 1e-3 && x_scale > 3.0 {
                    eff_gs.font_size = x_scale;
                    eff_x_scale = 1.0;
                }
                let h_factor = (eff_gs.horiz_scale / 100.0) * eff_x_scale;

                if let Object::Array(arr) = &op.operands[0] {
                    let mut new_arr: Vec<Object> = Vec::with_capacity(arr.len());
                    let mut local_erased = 0usize;

                    for elem in arr {
                        match elem {
                            Object::String(bytes, fmt) => {
                                let sub = filter_string_bytes_into_tj_items(
                                    bytes,
                                    *fmt,
                                    &mut cur_x,
                                    baseline_y,
                                    &eff_gs,
                                    finfo,
                                    eff_x_scale,
                                    target_x0,
                                    target_x1,
                                    target_y0,
                                    target_y1,
                                    &mut local_erased,
                                );
                                new_arr.extend(sub);
                            }
                            Object::Integer(n) => {
                                cur_x -= (*n as f64 / 1000.0) * eff_gs.font_size * h_factor;
                                new_arr.push(elem.clone());
                            }
                            Object::Real(r) => {
                                cur_x -= (*r as f64 / 1000.0) * eff_gs.font_size * h_factor;
                                new_arr.push(elem.clone());
                            }
                            _ => new_arr.push(elem.clone()),
                        }
                    }

                    if local_erased > 0 {
                        erased_total += local_erased;
                        op.operands = vec![Object::Array(new_arr)];
                    }
                    let adv = (cur_x - start_x) / x_scale;
                    tm = mul_mat([1.0, 0.0, 0.0, 1.0, adv, 0.0], tm);
                }
            }
            _ => {}
        }
    }

    erased_total
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct EraseBox {
    pub page_number: usize,
    pub orig_pdf_x: f64,
    pub orig_pdf_y: f64,
    pub orig_width: f64,
    pub orig_height: f64,
}

/// Igual que `surgical_erase_pdf_text` pero para muchas cajas en una sola pasada (carga el PDF una vez).
pub fn surgical_erase_pdf_text_many(pdf_bytes: &[u8], boxes: &[EraseBox]) -> Result<(Vec<u8>, usize), String> {
    let mut doc = Document::load_mem(pdf_bytes)
        .map_err(|e| format!("Error abriendo estructura PDF en Rust: {e}"))?;
    let pages = doc.get_pages();
    let mut total = 0usize;
    let mut font_cache: HashMap<u32, HashMap<Vec<u8>, FontMetricsInfo>> = HashMap::new();
    for b in boxes {
        let Some(&page_id) = pages.get(&(b.page_number as u32)) else { continue };
        let fonts = font_cache
            .entry(b.page_number as u32)
            .or_insert_with(|| collect_page_font_metrics(&doc, page_id))
            .clone();
        let raw_content = doc.get_page_content(page_id);
        let Ok(mut content) = Content::decode(&raw_content) else { continue };
        let tol_x = 4.0;
        let tol_y = (b.orig_height * 0.65).max(5.5);
        let erased = erase_in_operations(
            &mut content.operations,
            &fonts,
            [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
            b.orig_pdf_x - tol_x,
            b.orig_pdf_x + b.orig_width + tol_x,
            b.orig_pdf_y - tol_y,
            b.orig_pdf_y + tol_y,
        );
        if erased == 0 {
            continue;
        }
        total += erased;
        let encoded = content.encode().map_err(|e| format!("Error codificando /Contents: {e}"))?;
        doc.change_page_content(page_id, encoded)
            .map_err(|e| format!("Error actualizando flujo de página: {e}"))?;
    }
    let mut out = Vec::with_capacity(pdf_bytes.len());
    doc.save_to(&mut out).map_err(|e| format!("Error serializando PDF: {e}"))?;
    Ok((out, total))
}

/// Elimina quirúrgicamente del flujo /Contents en Rust únicamente los glifos dentro de la caja dada,
/// sin dibujar rectángulos blancos y preservando al 100 % las líneas de tablas, logos y columnas vecinas.
pub fn surgical_erase_pdf_text(
    pdf_bytes: &[u8],
    page_number: usize, // 1-based
    orig_pdf_x: f64,
    orig_pdf_y: f64,
    orig_width: f64,
    orig_height: f64,
) -> Result<(Vec<u8>, usize), String> {
    let mut doc = Document::load_mem(pdf_bytes)
        .map_err(|e| format!("Error abriendo estructura PDF en Rust: {e}"))?;
    let pages = doc.get_pages();
    let &page_id = pages
        .get(&(page_number as u32))
        .ok_or_else(|| format!("Página {page_number} fuera de rango"))?;

    let fonts = collect_page_font_metrics(&doc, page_id);
    let raw_content = doc.get_page_content(page_id);
    let mut content = Content::decode(&raw_content)
        .map_err(|e| format!("Error decodificando operadores PDF: {e}"))?;

    let tol_x = 4.0;
    let tol_y = (orig_height * 0.65).max(5.5);
    let erased = erase_in_operations(
        &mut content.operations,
        &fonts,
        [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
        orig_pdf_x - tol_x,
        orig_pdf_x + orig_width + tol_x,
        orig_pdf_y - tol_y,
        orig_pdf_y + tol_y,
    );

    let encoded = content
        .encode()
        .map_err(|e| format!("Error codificando /Contents actualizado: {e}"))?;
    doc.change_page_content(page_id, encoded)
        .map_err(|e| format!("Error actualizando flujo de página: {e}"))?;

    let mut out = Vec::with_capacity(pdf_bytes.len());
    doc.save_to(&mut out)
        .map_err(|e| format!("Error serializando PDF: {e}"))?;

    Ok((out, erased))
}

/// Carga el archivo .ttf real desde C:\Windows\Fonts según familia, negrita y cursiva
/// para incrustarlo como subconjunto real en el PDF.
pub fn load_windows_ttf_base64(family: &str, bold: bool, italic: bool) -> Option<String> {
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
    let fonts_dir = PathBuf::from(windir).join("Fonts");

    let fam = family.to_lowercase();
    let candidates: &[&str] = if fam.contains("calibri") {
        match (bold, italic) {
            (true, true) => &["calibribi.ttf", "calibriz.ttf", "calibrib.ttf", "calibri.ttf"],
            (true, false) => &["calibrib.ttf", "calibri.ttf"],
            (false, true) => &["calibrii.ttf", "calibri.ttf"],
            (false, false) => &["calibri.ttf"],
        }
    } else if fam.contains("segoe") {
        match (bold, italic) {
            (true, true) => &["segoeuiz.ttf", "segoeuib.ttf", "segoeui.ttf"],
            (true, false) => &["segoeuib.ttf", "segoeui.ttf"],
            (false, true) => &["segoeuii.ttf", "segoeui.ttf"],
            (false, false) => &["segoeui.ttf"],
        }
    } else if fam.contains("times") {
        match (bold, italic) {
            (true, true) => &["timesbi.ttf", "timesbd.ttf", "times.ttf"],
            (true, false) => &["timesbd.ttf", "times.ttf"],
            (false, true) => &["timesi.ttf", "times.ttf"],
            (false, false) => &["times.ttf"],
        }
    } else if fam.contains("georgia") {
        match (bold, italic) {
            (true, true) => &["georgiaz.ttf", "georgiab.ttf", "georgia.ttf"],
            (true, false) => &["georgiab.ttf", "georgia.ttf"],
            (false, true) => &["georgiai.ttf", "georgia.ttf"],
            (false, false) => &["georgia.ttf"],
        }
    } else if fam.contains("cambria") {
        match (bold, italic) {
            (true, true) => &["cambriaz.ttf", "cambriab.ttf"],
            (true, false) => &["cambriab.ttf"],
            (false, true) => &["cambriai.ttf"],
            (false, false) => &["cambriab.ttf", "georgia.ttf"],
        }
    } else if fam.contains("tahoma") {
        if bold { &["tahomabd.ttf", "tahoma.ttf"] } else { &["tahoma.ttf"] }
    } else if fam.contains("verdana") {
        match (bold, italic) {
            (true, true) => &["verdanaz.ttf", "verdanab.ttf", "verdana.ttf"],
            (true, false) => &["verdanab.ttf", "verdana.ttf"],
            (false, true) => &["verdanai.ttf", "verdana.ttf"],
            (false, false) => &["verdana.ttf"],
        }
    } else if fam.contains("consol") {
        match (bold, italic) {
            (true, true) => &["consolaz.ttf", "consolab.ttf", "consola.ttf"],
            (true, false) => &["consolab.ttf", "consola.ttf"],
            (false, true) => &["consolai.ttf", "consola.ttf"],
            (false, false) => &["consola.ttf"],
        }
    } else if fam.contains("courier") {
        match (bold, italic) {
            (true, true) => &["courbi.ttf", "courbd.ttf", "cour.ttf"],
            (true, false) => &["courbd.ttf", "cour.ttf"],
            (false, true) => &["couri.ttf", "cour.ttf"],
            (false, false) => &["cour.ttf"],
        }
    } else {
        // Arial / Helvetica default
        match (bold, italic) {
            (true, true) => &["arialbi.ttf", "arialbd.ttf", "arial.ttf"],
            (true, false) => &["arialbd.ttf", "arial.ttf"],
            (false, true) => &["ariali.ttf", "arial.ttf"],
            (false, false) => &["arial.ttf", "segoeui.ttf"],
        }
    };

    for fname in candidates {
        let p = fonts_dir.join(fname);
        if let Ok(bytes) = fs::read(&p) {
            return Some(B64.encode(&bytes));
        }
    }
    load_linux_ttf_base64(family, bold, italic)
}

/// Linux/macOS: usa fontconfig (`fc-match`) para encontrar un .ttf equivalente.
fn load_linux_ttf_base64(family: &str, bold: bool, italic: bool) -> Option<String> {
    let fam = family.to_lowercase();
    let base = if fam.contains("times") || fam.contains("georgia") || fam.contains("cambria") {
        "Liberation Serif"
    } else if fam.contains("courier") || fam.contains("consol") {
        "Liberation Mono"
    } else {
        "Liberation Sans"
    };
    let style = format!(
        "weight={}:slant={}",
        if bold { "bold" } else { "regular" },
        if italic { "italic" } else { "roman" }
    );
    for pat in [format!("{family}:{style}"), format!("{base}:{style}")] {
        let Ok(out) = std::process::Command::new("fc-match")
            .args(["-f", "%{file}", &pat])
            .output()
        else {
            continue;
        };
        let path = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if path.to_lowercase().ends_with(".ttf") {
            if let Ok(bytes) = fs::read(&path) {
                return Some(B64.encode(&bytes));
            }
        }
    }
    None
}
