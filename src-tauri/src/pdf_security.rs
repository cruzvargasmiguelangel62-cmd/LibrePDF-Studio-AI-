//! Seguridad y optimización de PDF: cifrado AES-256 (PDF 2.0, R6), desbloqueo y recompresión de imágenes.
use image::{codecs::jpeg::JpegEncoder, imageops::FilterType, DynamicImage, ExtendedColorType, ImageFormat};
use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::{Dictionary, Document, EncryptionState, EncryptionVersion, Object, Permissions};
use std::collections::BTreeMap;
use std::sync::Arc;

pub struct ProtectOptions {
    pub user_password: String,
    pub owner_password: String,
    pub allow_print: bool,
    pub allow_copy: bool,
    pub allow_modify: bool,
}

fn load(bytes: &[u8], password: Option<&str>) -> Result<Document, String> {
    match password {
        Some(p) => Document::load_mem_with_password(bytes, p).map_err(|e| format!("No se pudo abrir el PDF: {e}")),
        None => Document::load_mem(bytes).map_err(|e| format!("No se pudo abrir el PDF: {e}")),
    }
}

fn save(doc: &mut Document) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| format!("No se pudo guardar el PDF: {e}"))?;
    Ok(out)
}

/// Genera una contraseña aleatoria fuerte (sin caracteres ambiguos), ~ 6 bits por carácter.
pub fn generate_password(len: usize) -> Result<String, String> {
    const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_.!@#$%";
    let mut buf = vec![0u8; len];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    // rechazo para evitar sesgo
    let limit = 256 - (256 % CHARS.len());
    let mut out = String::new();
    let mut extra = vec![0u8; len * 4];
    getrandom::fill(&mut extra).map_err(|e| e.to_string())?;
    let mut it = buf.into_iter().chain(extra.into_iter());
    while out.len() < len {
        let b = it.next().ok_or("sin entropía")? as usize;
        if b < limit {
            out.push(CHARS[b % CHARS.len()] as char);
        }
    }
    Ok(out)
}

pub fn protect_pdf(bytes: &[u8], opt: &ProtectOptions, current_password: Option<&str>) -> Result<Vec<u8>, String> {
    if opt.user_password.chars().count() < 6 {
        return Err("La contraseña debe tener al menos 6 caracteres".into());
    }
    let mut doc = load(bytes, current_password)?;
    if doc.is_encrypted() {
        return Err("El PDF ya está protegido; desbloquéalo primero".into());
    }
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| e.to_string())?;
    let mut perms = Permissions::empty();
    perms.insert(Permissions::ASSEMBLABLE.intersection(if opt.allow_modify { Permissions::all() } else { Permissions::empty() }));
    if opt.allow_print {
        perms.insert(Permissions::PRINTABLE | Permissions::PRINTABLE_IN_HIGH_QUALITY);
    }
    if opt.allow_copy {
        perms.insert(Permissions::COPYABLE | Permissions::COPYABLE_FOR_ACCESSIBILITY);
    } else {
        perms.insert(Permissions::COPYABLE_FOR_ACCESSIBILITY);
    }
    if opt.allow_modify {
        perms.insert(Permissions::MODIFIABLE | Permissions::ANNOTABLE | Permissions::FILLABLE | Permissions::ASSEMBLABLE);
    }
    let owner = if opt.owner_password.is_empty() { opt.user_password.clone() + "·owner" } else { opt.owner_password.clone() };
    let filter: Arc<dyn CryptFilter> = Arc::new(Aes256CryptFilter);
    let state = EncryptionState::try_from(EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), filter)]),
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: &owner,
        user_password: &opt.user_password,
        permissions: perms,
    })
    .map_err(|e| format!("No se pudo preparar el cifrado: {e:?}"))?;
    doc.encrypt(&state).map_err(|e| format!("No se pudo cifrar: {e:?}"))?;
    save(&mut doc)
}

/// Quita la contraseña (necesita conocerla). Devuelve un PDF sin cifrado.
pub fn unlock_pdf(bytes: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_mem_with_password(bytes, password).map_err(|_| "Contraseña incorrecta o PDF no válido".to_string())?;
    if doc.is_encrypted() {
        doc.decrypt(password).map_err(|_| "Contraseña incorrecta".to_string())?;
    }
    save(&mut doc)
}

pub fn is_encrypted(bytes: &[u8]) -> bool {
    match Document::load_mem(bytes) {
        Ok(d) => d.is_encrypted(),
        Err(_) => true, // si no abre sin contraseña, casi seguro requiere una
    }
}

pub struct OptimizeStats {
    pub before: usize,
    pub after: usize,
    pub images_total: usize,
    pub images_recompressed: usize,
}

fn name_of(d: &Dictionary, k: &[u8]) -> Option<Vec<u8>> {
    match d.get(k).ok()? {
        Object::Name(n) => Some(n.clone()),
        Object::Array(a) if a.len() == 1 => match &a[0] {
            Object::Name(n) => Some(n.clone()),
            _ => None,
        },
        _ => None,
    }
}
fn int_of(d: &Dictionary, k: &[u8]) -> Option<i64> {
    d.get(k).ok().and_then(|o| o.as_i64().ok())
}

fn encode_jpeg(img: &DynamicImage, quality: u8) -> Option<(Vec<u8>, bool)> {
    let mut out = Vec::new();
    let mut enc = JpegEncoder::new_with_quality(&mut out, quality);
    if img.color().has_color() {
        let rgb = img.to_rgb8();
        enc.encode(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8).ok()?;
        Some((out, true))
    } else {
        let g = img.to_luma8();
        enc.encode(g.as_raw(), g.width(), g.height(), ExtendedColorType::L8).ok()?;
        Some((out, false))
    }
}

/// quality: 1..100, max_px: lado máximo (0 = no reducir resolución)
pub fn optimize_pdf(bytes: &[u8], quality: u8, max_px: u32, password: Option<&str>) -> Result<(Vec<u8>, OptimizeStats), String> {
    let mut doc = load(bytes, password)?;
    if doc.is_encrypted() {
        return Err("El PDF está protegido; desbloquéalo primero".into());
    }
    let mut stats = OptimizeStats { before: bytes.len(), after: 0, images_total: 0, images_recompressed: 0 };
    let ids: Vec<_> = doc.objects.keys().cloned().collect();
    for id in ids {
        let Some(Object::Stream(st)) = doc.objects.get(&id) else { continue };
        if name_of(&st.dict, b"Subtype").as_deref() != Some(b"Image") {
            continue;
        }
        stats.images_total += 1;
        let w = int_of(&st.dict, b"Width").unwrap_or(0) as u32;
        let h = int_of(&st.dict, b"Height").unwrap_or(0) as u32;
        if w < 32 || h < 32 || st.dict.has(b"ImageMask") || st.dict.has(b"Decode") {
            continue;
        }
        let filter = name_of(&st.dict, b"Filter");
        let cs = name_of(&st.dict, b"ColorSpace");
        let orig_len = st.content.len();
        let decoded: Option<DynamicImage> = match filter.as_deref() {
            Some(b"DCTDecode") => image::load_from_memory_with_format(&st.content, ImageFormat::Jpeg).ok(),
            Some(b"FlateDecode") => {
                if int_of(&st.dict, b"BitsPerComponent") != Some(8) || st.dict.has(b"DecodeParms") {
                    None
                } else {
                    let raw = st.decompressed_content().ok();
                    raw.and_then(|r| match cs.as_deref() {
                        Some(b"DeviceRGB") if r.len() == (w * h * 3) as usize => image::RgbImage::from_raw(w, h, r).map(DynamicImage::ImageRgb8),
                        Some(b"DeviceGray") if r.len() == (w * h) as usize => image::GrayImage::from_raw(w, h, r).map(DynamicImage::ImageLuma8),
                        _ => None,
                    })
                }
            }
            _ => None,
        };
        let Some(mut img) = decoded else { continue };
        if max_px > 0 && (img.width() > max_px || img.height() > max_px) {
            img = img.resize(max_px, max_px, FilterType::Lanczos3);
        }
        let Some((jpeg, color)) = encode_jpeg(&img, quality) else { continue };
        // solo se reemplaza si realmente ahorra (≥ 8%)
        if (jpeg.len() as f64) > orig_len as f64 * 0.92 {
            continue;
        }
        if let Some(Object::Stream(st)) = doc.objects.get_mut(&id) {
            st.dict.set("Width", Object::Integer(img.width() as i64));
            st.dict.set("Height", Object::Integer(img.height() as i64));
            st.dict.set("Filter", Object::Name(b"DCTDecode".to_vec()));
            st.dict.set("ColorSpace", Object::Name(if color { b"DeviceRGB".to_vec() } else { b"DeviceGray".to_vec() }));
            st.dict.set("BitsPerComponent", Object::Integer(8));
            st.dict.remove(b"DecodeParms");
            st.dict.set("Length", Object::Integer(jpeg.len() as i64));
            st.content = jpeg;
            stats.images_recompressed += 1;
        }
    }
    doc.prune_objects();
    doc.delete_zero_length_streams();
    doc.compress();
    let out = save(&mut doc)?;
    // Garantía: nunca devolver algo más grande que el original
    if out.len() >= bytes.len() {
        stats.after = bytes.len();
        return Ok((bytes.to_vec(), stats));
    }
    stats.after = out.len();
    Ok((out, stats))
}
