use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub struct DocState {
    pub file_path: Option<PathBuf>,
    pub base_dir: PathBuf,
    pub launch_dir: PathBuf,
    pub default_name: String,
    pub last_mtime_ms: Option<u64>,
}

impl DocState {
    pub fn new(file_path: Option<PathBuf>) -> io::Result<Self> {
        let launch_dir = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
        let base_dir = match &file_path {
            Some(p) => {
                let abs = make_absolute(p)?;
                abs.parent()
                    .map(|d| d.to_path_buf())
                    .unwrap_or_else(|| launch_dir.clone())
            }
            None => launch_dir.clone(),
        };
        let abs_file = match file_path {
            Some(p) => Some(make_absolute(&p)?),
            None => None,
        };
        let default_name = if abs_file.is_none() {
            let candidate = launch_dir.join("Untitled.md");
            if candidate.exists() {
                next_available_name(&candidate)
            } else {
                "Untitled.md".to_string()
            }
        } else {
            "Untitled.md".to_string()
        };
        let last_mtime_ms = abs_file.as_deref().and_then(file_mtime_ms);
        Ok(Self {
            file_path: abs_file,
            base_dir,
            launch_dir,
            default_name,
            last_mtime_ms,
        })
    }

    pub fn display_name(&self) -> String {
        match &self.file_path {
            Some(p) => p
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| self.default_name.clone()),
            None => self.default_name.clone(),
        }
    }

    pub fn display_path(&self) -> String {
        match &self.file_path {
            Some(p) => p.to_string_lossy().into_owned(),
            None => self.base_dir.join(&self.default_name).to_string_lossy().into_owned(),
        }
    }
}

pub fn next_available_name(target: &Path) -> String {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let stem = target
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "note".to_string());
    let ext = target
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();

    for n in 1..=9999 {
        let candidate_name = format!("{}-{}{}", stem, n, ext);
        if !parent.join(&candidate_name).exists() {
            return candidate_name;
        }
    }
    format!("{}-new{}", stem, ext)
}

pub fn make_absolute(path: &Path) -> io::Result<PathBuf> {
    let joined = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()?.join(path)
    };
    Ok(normalize_path(&joined))
}

/// Lexically normalize `.` and `..` without touching disk or adding Windows `\\?\` prefix.
fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp);
                }
            }
            other => out.push(other),
        }
    }
    out
}

pub fn file_mtime_ms(path: &Path) -> Option<u64> {
    let meta = fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let dur = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(dur.as_millis() as u64)
}

pub fn read_file_content(path: &Option<PathBuf>) -> io::Result<(String, bool, Option<u64>)> {
    match path {
        None => Ok((String::new(), false, None)),
        Some(p) => {
            if !p.exists() {
                return Ok((String::new(), false, None));
            }
            let content = fs::read_to_string(p)?;
            let mtime = file_mtime_ms(p);
            Ok((content, true, mtime))
        }
    }
}

/// Write content atomically via a temporary file in the same directory followed by rename.
pub fn atomic_write(path: &Path, content: &str) -> io::Result<Option<u64>> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid target path"))?;
    if !parent.exists() {
        fs::create_dir_all(parent)?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(".md_edit_{}_{}.tmp", std::process::id(), nanos);
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> io::Result<()> {
        let mut f = File::create(&tmp_path)?;
        f.write_all(content.as_bytes())?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    Ok(file_mtime_ms(path))
}

/// Write raw binary bytes (e.g., pasted image) atomically.
pub fn atomic_write_bytes(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid target path"))?;
    if !parent.exists() {
        fs::create_dir_all(parent)?;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp_name = format!(".md_asset_{}_{}.tmp", std::process::id(), nanos);
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> io::Result<()> {
        let mut f = File::create(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    if let Err(e) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    Ok(())
}

/// Resolve a relative asset path strictly inside `base_dir`.
/// Prevents `..`, absolute paths, drive letters, and symlink escapes.
pub fn resolve_safe_asset(base_dir: &Path, rel_raw: &str) -> Option<PathBuf> {
    let decoded = percent_decode(rel_raw);
    if decoded.is_empty() || decoded.contains('\0') {
        return None;
    }

    let normalized = decoded.replace('\\', "/");
    let rel_path = Path::new(&normalized);
    if rel_path.is_absolute() {
        return None;
    }

    for comp in rel_path.components() {
        match comp {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
        }
    }

    let canon_base = fs::canonicalize(base_dir).ok()?;
    let candidate = fs::canonicalize(canon_base.join(rel_path)).ok()?;

    if !candidate.starts_with(&canon_base) || !candidate.is_file() {
        return None;
    }

    Some(candidate)
}

pub fn mime_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("avif") => "image/avif",
        Some("bmp") => "image/bmp",
        Some("pdf") => "application/pdf",
        Some("mp4") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mp3") => "audio/mpeg",
        Some("wav") => "audio/wav",
        Some("ogg") => "audio/ogg",
        Some("css") => "text/css; charset=utf-8",
        Some("js") | Some("mjs") => "text/javascript; charset=utf-8",
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("md") | Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Escape a UTF-8 string as a JSON string literal (including surrounding quotes).
pub fn json_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0C}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Minimal JSON string field extractor (sufficient for flat API payloads).
pub fn json_get_string(json: &str, key: &str) -> Option<String> {
    let pattern = format!("\"{}\"", key);
    let mut idx = 0;
    while let Some(pos) = json[idx..].find(&pattern) {
        let abs = idx + pos + pattern.len();
        let rest = json[abs..].trim_start();
        if let Some(after_colon) = rest.strip_prefix(':') {
            let val = after_colon.trim_start();
            if val.starts_with('"') {
                return parse_json_str(val).map(|(s, _)| s);
            }
            return None;
        }
        idx = abs;
    }
    None
}

pub fn json_get_u64(json: &str, key: &str) -> Option<u64> {
    let pattern = format!("\"{}\"", key);
    let mut idx = 0;
    while let Some(pos) = json[idx..].find(&pattern) {
        let abs = idx + pos + pattern.len();
        let rest = json[abs..].trim_start();
        if let Some(after_colon) = rest.strip_prefix(':') {
            let val = after_colon.trim_start();
            let digits: String = val.chars().take_while(|c| c.is_ascii_digit()).collect();
            if !digits.is_empty() {
                return digits.parse::<u64>().ok();
            }
            return None;
        }
        idx = abs;
    }
    None
}

pub fn json_get_bool(json: &str, key: &str) -> Option<bool> {
    let pattern = format!("\"{}\"", key);
    let mut idx = 0;
    while let Some(pos) = json[idx..].find(&pattern) {
        let abs = idx + pos + pattern.len();
        let rest = json[abs..].trim_start();
        if let Some(after_colon) = rest.strip_prefix(':') {
            let val = after_colon.trim_start();
            if val.starts_with("true") {
                return Some(true);
            }
            if val.starts_with("false") {
                return Some(false);
            }
            return None;
        }
        idx = abs;
    }
    None
}

fn parse_json_str(s: &str) -> Option<(String, usize)> {
    let bytes = s.as_bytes();
    if bytes.first() != Some(&b'"') {
        return None;
    }
    let mut out = String::new();
    let mut i = 1;
    while i < bytes.len() {
        let ch = s[i..].chars().next()?;
        if ch == '"' {
            return Some((out, i + 1));
        }
        if ch == '\\' {
            i += 1;
            let esc = s[i..].chars().next()?;
            match esc {
                '"' => out.push('"'),
                '\\' => out.push('\\'),
                '/' => out.push('/'),
                'b' => out.push('\u{08}'),
                'f' => out.push('\u{0C}'),
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                'u' => {
                    if i + 5 > s.len() {
                        return None;
                    }
                    let hex = &s[i + 1..i + 5];
                    let code = u32::from_str_radix(hex, 16).ok()?;
                    // Handle UTF-16 surrogate pairs (e.g., emojis)
                    if (0xD800..=0xDBFF).contains(&code) && s[i + 5..].starts_with("\\u") && i + 11 <= s.len() {
                        let low_hex = &s[i + 7..i + 11];
                        if let Ok(low) = u32::from_str_radix(low_hex, 16) {
                            if (0xDC00..=0xDFFF).contains(&low) {
                                let combined = 0x10000 + ((code - 0xD800) << 10) + (low - 0xDC00);
                                if let Some(c) = char::from_u32(combined) {
                                    out.push(c);
                                    i += 11;
                                    continue;
                                }
                            }
                        }
                    }
                    if let Some(c) = char::from_u32(code) {
                        out.push(c);
                    }
                    i += 5;
                    continue;
                }
                other => out.push(other),
            }
            i += esc.len_utf8();
        } else {
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    None
}
