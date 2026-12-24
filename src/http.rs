use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::file_io::{
    atomic_write, atomic_write_bytes, file_mtime_ms, json_get_bool, json_get_string, json_get_u64,
    json_string, make_absolute, mime_type_for, next_available_name, percent_decode,
    read_file_content, resolve_safe_asset, DocState,
};

pub struct StaticAssets {
    pub index_html: &'static str,
    pub tokens_css: &'static str,
    pub app_css: &'static str,
    pub print_css: &'static str,
    pub app_js: &'static str,
    pub editor_js: &'static str,
    pub reader_js: &'static str,
    pub api_js: &'static str,
    pub ui_js: &'static str,
    pub draw_js: &'static str,
    pub codemirror_js: &'static str,
    pub marked_js: &'static str,
}

pub struct ServerContext {
    pub token: String,
    pub config_json: String,
    pub auto_exit: bool,
    pub debug: bool,
    pub pending_exit_ms: AtomicU64,
    pub doc: Mutex<DocState>,
    pub assets: StaticAssets,
}

const MAX_BODY_SIZE: usize = 64 * 1024 * 1024; // 64 MB
const EXIT_GRACE_MS: u64 = 3000;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn serve(listener: TcpListener, ctx: Arc<ServerContext>) {
    if ctx.auto_exit {
        let watch = Arc::clone(&ctx);
        thread::spawn(move || loop {
            thread::sleep(Duration::from_millis(500));
            let due = watch.pending_exit_ms.load(Ordering::Relaxed);
            if due != 0 && now_ms() >= due {
                std::process::exit(0);
            }
        });
    }

    for stream in listener.incoming() {
        match stream {
            Ok(conn) => {
                let ctx = Arc::clone(&ctx);
                thread::spawn(move || {
                    let _ = handle_connection(conn, &ctx);
                });
            }
            Err(_) => continue,
        }
    }
}

fn handle_connection(mut stream: TcpStream, ctx: &ServerContext) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = request_line.trim_end().split_whitespace().collect();
    if parts.len() < 2 {
        return write_response(&mut stream, "400 Bad Request", "text/plain; charset=utf-8", b"Bad Request", &[]);
    }
    let method = parts[0];
    let target = parts[1];

    let mut headers = HashMap::new();
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line)?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }

    let content_length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if content_length > MAX_BODY_SIZE {
        return write_response(&mut stream, "413 Payload Too Large", "text/plain; charset=utf-8", b"Payload Too Large", &[]);
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body)?;
    }

    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, q),
        None => (target, ""),
    };

    match (method, path) {
        ("GET", "/") | ("GET", "/index.html") => {
            let html = ctx.assets.index_html.replace("__MD_TOKEN__", &ctx.token);
            write_response(
                &mut stream,
                "200 OK",
                "text/html; charset=utf-8",
                html.as_bytes(),
                &[("Cache-Control", "no-store")],
            )
        }
        ("GET", "/styles/tokens.css") => write_static(&mut stream, "text/css; charset=utf-8", ctx.assets.tokens_css),
        ("GET", "/styles/app.css") => write_static(&mut stream, "text/css; charset=utf-8", ctx.assets.app_css),
        ("GET", "/styles/print.css") => write_static(&mut stream, "text/css; charset=utf-8", ctx.assets.print_css),
        ("GET", "/js/app.js") => write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.app_js),
        ("GET", "/js/editor.js") => write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.editor_js),
        ("GET", "/js/reader.js") => write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.reader_js),
        ("GET", "/js/api.js") => write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.api_js),
        ("GET", "/js/ui.js") => write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.ui_js),
        ("GET", "/js/draw.js") => write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.draw_js),
        ("GET", "/third_party/codemirror.bundle.js") => {
            write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.codemirror_js)
        }
        ("GET", "/third_party/marked.min.js") => {
            write_static(&mut stream, "text/javascript; charset=utf-8", ctx.assets.marked_js)
        }
        ("GET", "/favicon.ico") => write_response(&mut stream, "204 No Content", "image/x-icon", b"", &[]),
        ("GET", "/api/config") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            write_json(&mut stream, "200 OK", &ctx.config_json)
        }
        ("GET", "/api/find") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            handle_find_files(&mut stream, ctx, query)
        }
        ("GET", "/api/fs") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            handle_list_fs(&mut stream, ctx, query)
        }
        ("POST", "/api/new") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            handle_new_doc(&mut stream, ctx)
        }
        ("POST", "/api/open") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            handle_open_doc(&mut stream, ctx, &body)
        }
        ("GET", "/api/doc") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            handle_get_doc(&mut stream, ctx)
        }
        ("PUT", "/api/doc") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            handle_put_doc(&mut stream, ctx, &body)
        }
        ("POST", "/api/ping") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            ctx.pending_exit_ms.store(0, Ordering::Relaxed);
            write_json(&mut stream, "200 OK", r#"{"ok":true}"#)
        }
        ("POST", "/api/bye") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            if ctx.auto_exit {
                ctx.pending_exit_ms
                    .store(now_ms().saturating_add(EXIT_GRACE_MS), Ordering::Relaxed);
            }
            write_json(&mut stream, "200 OK", r#"{"ok":true}"#)
        }
        ("POST", "/api/debug") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            if ctx.debug {
                if let Ok(msg) = std::str::from_utf8(&body) {
                    eprintln!("[dbg] {}", msg.trim());
                }
            }
            write_json(&mut stream, "200 OK", r#"{"ok":true}"#)
        }
        ("POST", "/api/quit") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            let _ = write_json(&mut stream, "200 OK", r#"{"ok":true}"#);
            std::process::exit(0);
        }
        ("POST", "/api/asset") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_json(&mut stream, "403 Forbidden", r#"{"error":"forbidden"}"#);
            }
            handle_upload_asset(&mut stream, ctx, query, &headers, &body)
        }
        ("GET", p) if p.starts_with("/asset/") => {
            if !check_token(&headers, query, &ctx.token) {
                return write_response(&mut stream, "403 Forbidden", "text/plain; charset=utf-8", b"Forbidden", &[]);
            }
            let rel = &p["/asset/".len()..];
            let base_dir = {
                let guard = ctx.doc.lock().unwrap();
                guard.base_dir.clone()
            };
            match resolve_safe_asset(&base_dir, rel) {
                Some(file_path) => match fs::read(&file_path) {
                    Ok(bytes) => {
                        let mime = mime_type_for(&file_path);
                        write_response(
                            &mut stream,
                            "200 OK",
                            mime,
                            &bytes,
                            &[("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")],
                        )
                    }
                    Err(_) => write_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", &[]),
                },
                None => write_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", &[]),
            }
        }
        _ => write_response(&mut stream, "404 Not Found", "text/plain; charset=utf-8", b"Not Found", &[]),
    }
}

fn query_param(query: &str, key: &str) -> Option<String> {
    let prefix = format!("{}=", key);
    for pair in query.split('&') {
        if let Some(val) = pair.strip_prefix(&prefix) {
            return Some(percent_decode(val));
        }
    }
    None
}

fn classify_file(path: &std::path::Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("md") | Some("markdown") | Some("mdx") => "md",
        Some("txt") | Some("log") | Some("csv") | Some("json") | Some("toml") | Some("yaml")
        | Some("yml") | Some("conf") | Some("ini") | Some("rs") | Some("js") | Some("ts")
        | Some("css") | Some("html") | Some("xml") | Some("sh") | Some("py") | Some("go") => "text",
        Some("png") | Some("jpg") | Some("jpeg") | Some("gif") | Some("webp") | Some("svg")
        | Some("bmp") | Some("avif") | Some("ico") => "image",
        _ => "other",
    }
}

fn should_skip_dir(name: &str) -> bool {
    name.starts_with('.') || matches!(name, "target" | "node_modules" | "dist" | "build" | "__pycache__")
}

/// Lightweight fzf-style subsequence scorer: returns higher score for tighter / boundary matches.
fn fuzzy_score(query_lower: &[char], candidate: &str, filename: &str) -> Option<i32> {
    if query_lower.is_empty() {
        return Some(0);
    }
    let cand_chars: Vec<char> = candidate.to_ascii_lowercase().chars().collect();
    let file_start = candidate.len().saturating_sub(filename.len());
    let mut qi = 0usize;
    let mut score = 0i32;
    let mut last_match: Option<usize> = None;

    for (ci, &ch) in cand_chars.iter().enumerate() {
        if qi < query_lower.len() && ch == query_lower[qi] {
            score += 10;
            // Consecutive match bonus
            if last_match == Some(ci.saturating_sub(1)) {
                score += 14;
            }
            // Start of path or word boundary bonus
            if ci == 0 {
                score += 16;
            } else {
                let prev = cand_chars[ci - 1];
                if matches!(prev, '/' | '\\' | '_' | '-' | '.' | ' ') {
                    score += 12;
                }
            }
            // Bonus for matching inside the filename itself
            if ci >= file_start {
                score += 6;
            }
            last_match = Some(ci);
            qi += 1;
        }
    }

    if qi == query_lower.len() {
        // Prefer shorter relative paths slightly
        score -= (candidate.len() as i32) / 4;
        Some(score)
    } else {
        None
    }
}

fn handle_find_files(stream: &mut TcpStream, ctx: &ServerContext, query: &str) -> std::io::Result<()> {
    const MAX_DEPTH: usize = 10;
    const MAX_SCANNED: usize = 5000;
    const MAX_RESULTS: usize = 60;

    let q_raw = query_param(query, "q").unwrap_or_default();
    let q_lower: Vec<char> = q_raw.trim().to_ascii_lowercase().chars().collect();
    let include_all = query_param(query, "all").as_deref() == Some("1");

    let root = {
        let guard = ctx.doc.lock().unwrap();
        guard.launch_dir.clone()
    };

    let mut stack: Vec<(PathBuf, usize)> = vec![(root.clone(), 0)];
    let mut scanned = 0usize;
    let mut truncated = false;
    let mut matches: Vec<(i32, String, String, String, &'static str)> = Vec::new();

    'walk: while let Some((dir, depth)) = stack.pop() {
        let Ok(rd) = fs::read_dir(&dir) else {
            continue;
        };
        for item in rd.flatten() {
            let name = item.file_name().to_string_lossy().into_owned();
            let path = item.path();
            if path.is_dir() {
                if depth < MAX_DEPTH && !should_skip_dir(&name) {
                    stack.push((path, depth + 1));
                }
                continue;
            }
            if name.starts_with('.') {
                continue;
            }
            scanned += 1;
            if scanned > MAX_SCANNED {
                truncated = true;
                break 'walk;
            }
            let kind = classify_file(&path);
            if !include_all && kind != "md" && !name.to_ascii_lowercase().ends_with(".txt") {
                continue;
            }
            let rel = path
                .strip_prefix(&root)
                .unwrap_or(&path)
                .to_string_lossy()
                .replace('\\', "/");
            if let Some(score) = fuzzy_score(&q_lower, &rel, &name) {
                matches.push((score, name, rel, path.to_string_lossy().into_owned(), kind));
            }
        }
    }

    matches.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.2.len().cmp(&b.2.len()))
            .then_with(|| a.2.to_ascii_lowercase().cmp(&b.2.to_ascii_lowercase()))
    });
    matches.truncate(MAX_RESULTS);

    let mut items_json = String::with_capacity(matches.len() * 80);
    for (idx, (_score, name, rel, path, kind)) in matches.iter().enumerate() {
        if idx > 0 {
            items_json.push(',');
        }
        items_json.push_str(&format!(
            r#"{{"name":{},"rel":{},"path":{},"kind":{}}}"#,
            json_string(name),
            json_string(rel),
            json_string(path),
            json_string(kind)
        ));
    }

    let json = format!(
        r#"{{"root":{},"truncated":{},"results":[{}]}}"#,
        json_string(&root.to_string_lossy()),
        truncated,
        items_json
    );
    write_json(stream, "200 OK", &json)
}

fn handle_list_fs(stream: &mut TcpStream, ctx: &ServerContext, query: &str) -> std::io::Result<()> {
    let requested = query_param(query, "dir").filter(|s| !s.trim().is_empty());
    let dir = match requested {
        Some(raw) => match make_absolute(std::path::Path::new(&raw)) {
            Ok(p) => p,
            Err(e) => {
                let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
                return write_json(stream, "400 Bad Request", &json);
            }
        },
        None => {
            let guard = ctx.doc.lock().unwrap();
            guard.base_dir.clone()
        }
    };

    if !dir.is_dir() {
        return write_json(stream, "404 Not Found", r#"{"error":"directory not found"}"#);
    }

    let read_dir = match fs::read_dir(&dir) {
        Ok(rd) => rd,
        Err(e) => {
            let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
            return write_json(stream, "500 Internal Server Error", &json);
        }
    };

    let mut entries: Vec<(bool, String, String, &'static str)> = Vec::new();
    for item in read_dir.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = item.path();
        let is_dir = path.is_dir();
        let kind = if is_dir { "dir" } else { classify_file(&path) };
        entries.push((is_dir, name, path.to_string_lossy().into_owned(), kind));
    }

    entries.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.to_ascii_lowercase().cmp(&b.1.to_ascii_lowercase()))
    });

    let parent_json = match dir.parent() {
        Some(p) => json_string(&p.to_string_lossy()),
        None => "null".to_string(),
    };
    let mut items_json = String::with_capacity(entries.len() * 64);
    for (idx, (is_dir, name, path, kind)) in entries.iter().enumerate() {
        if idx > 0 {
            items_json.push(',');
        }
        items_json.push_str(&format!(
            r#"{{"name":{},"path":{},"isDir":{},"kind":{}}}"#,
            json_string(name),
            json_string(path),
            is_dir,
            json_string(kind)
        ));
    }

    let json = format!(
        r#"{{"dir":{},"parent":{},"entries":[{}]}}"#,
        json_string(&dir.to_string_lossy()),
        parent_json,
        items_json
    );
    write_json(stream, "200 OK", &json)
}

fn handle_new_doc(stream: &mut TcpStream, ctx: &ServerContext) -> std::io::Result<()> {
    let mut state = ctx.doc.lock().unwrap();
    let base = state.launch_dir.clone();
    state.base_dir = base.clone();
    state.file_path = None;
    state.last_mtime_ms = None;
    let candidate = base.join("Untitled.md");
    state.default_name = if candidate.exists() {
        next_available_name(&candidate)
    } else {
        "Untitled.md".to_string()
    };
    let json = format!(
        r#"{{"ok":true,"name":{},"path":{},"hasPath":false,"mtimeMs":null}}"#,
        json_string(&state.display_name()),
        json_string(&state.display_path())
    );
    write_json(stream, "200 OK", &json)
}

fn handle_open_doc(
    stream: &mut TcpStream,
    ctx: &ServerContext,
    body: &[u8],
) -> std::io::Result<()> {
    let body_str = match std::str::from_utf8(body) {
        Ok(s) => s,
        Err(_) => return write_json(stream, "400 Bad Request", r#"{"error":"invalid utf-8"}"#),
    };
    let raw_path = match json_get_string(body_str, "path") {
        Some(p) if !p.trim().is_empty() => p,
        _ => return write_json(stream, "400 Bad Request", r#"{"error":"missing path"}"#),
    };
    let create = json_get_bool(body_str, "create").unwrap_or(false);

    let target = match make_absolute(std::path::Path::new(raw_path.trim())) {
        Ok(p) => p,
        Err(e) => {
            let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
            return write_json(stream, "400 Bad Request", &json);
        }
    };

    if target.is_dir() {
        return write_json(stream, "400 Bad Request", r#"{"error":"path is a directory"}"#);
    }

    let (content, exists, mtime) = if target.exists() {
        match fs::read_to_string(&target) {
            Ok(c) => (c, true, file_mtime_ms(&target)),
            Err(e) => {
                let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
                return write_json(stream, "400 Bad Request", &json);
            }
        }
    } else if create {
        (String::new(), false, None)
    } else {
        return write_json(stream, "404 Not Found", r#"{"error":"file not found"}"#);
    };

    let mut state = ctx.doc.lock().unwrap();
    if let Some(parent) = target.parent() {
        state.base_dir = parent.to_path_buf();
    }
    state.file_path = Some(target);
    state.last_mtime_ms = mtime;

    let mtime_json = match mtime {
        Some(m) => m.to_string(),
        None => "null".to_string(),
    };
    let json = format!(
        r#"{{"ok":true,"content":{},"name":{},"path":{},"exists":{},"hasPath":true,"mtimeMs":{}}}"#,
        json_string(&content),
        json_string(&state.display_name()),
        json_string(&state.display_path()),
        exists,
        mtime_json
    );
    write_json(stream, "200 OK", &json)
}

fn handle_get_doc(stream: &mut TcpStream, ctx: &ServerContext) -> std::io::Result<()> {
    let mut state = ctx.doc.lock().unwrap();
    match read_file_content(&state.file_path) {
        Ok((content, exists, mtime)) => {
            state.last_mtime_ms = mtime;
            let mtime_json = match mtime {
                Some(m) => m.to_string(),
                None => "null".to_string(),
            };
            let json = format!(
                r#"{{"content":{},"name":{},"path":{},"exists":{},"hasPath":{},"mtimeMs":{}}}"#,
                json_string(&content),
                json_string(&state.display_name()),
                json_string(&state.display_path()),
                exists,
                state.file_path.is_some(),
                mtime_json
            );
            write_json(stream, "200 OK", &json)
        }
        Err(e) => {
            let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
            write_json(stream, "500 Internal Server Error", &json)
        }
    }
}

fn handle_put_doc(stream: &mut TcpStream, ctx: &ServerContext, body: &[u8]) -> std::io::Result<()> {
    let body_str = match std::str::from_utf8(body) {
        Ok(s) => s,
        Err(_) => return write_json(stream, "400 Bad Request", r#"{"error":"invalid utf-8"}"#),
    };
    let content = match json_get_string(body_str, "content") {
        Some(c) => c,
        None => return write_json(stream, "400 Bad Request", r#"{"error":"missing content"}"#),
    };
    let expected_mtime = json_get_u64(body_str, "expectedMtimeMs");
    let force = json_get_bool(body_str, "force").unwrap_or(false);
    let save_as = json_get_string(body_str, "saveAs");

    let mut state = ctx.doc.lock().unwrap();
    if state.file_path.is_none() {
        if let Some(name) = save_as.filter(|n| !n.trim().is_empty()) {
            let clean = name.trim();
            let candidate = PathBuf::from(clean);
            let target = if candidate.is_absolute() {
                candidate
            } else {
                state.base_dir.join(candidate)
            };
            if target.exists() && !force {
                let suggested = next_available_name(&target);
                let json = format!(r#"{{"exists":true,"suggested":{}}}"#, json_string(&suggested));
                return write_json(stream, "409 Conflict", &json);
            }
            state.base_dir = target
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| state.base_dir.clone());
            state.file_path = Some(target);
        } else {
            return write_json(stream, "409 Conflict", r#"{"needsPath":true}"#);
        }
    }

    let target_path = state.file_path.clone().unwrap();
    if !force {
        if let (Some(expected), Some(disk)) = (expected_mtime, file_mtime_ms(&target_path)) {
            if expected != disk {
                let json = format!(r#"{{"conflict":true,"diskMtimeMs":{}}}"#, disk);
                return write_json(stream, "409 Conflict", &json);
            }
        }
    }

    match atomic_write(&target_path, &content) {
        Ok(new_mtime) => {
            state.last_mtime_ms = new_mtime;
            let mtime_json = match new_mtime {
                Some(m) => m.to_string(),
                None => "null".to_string(),
            };
            let json = format!(
                r#"{{"ok":true,"name":{},"path":{},"hasPath":true,"mtimeMs":{}}}"#,
                json_string(&state.display_name()),
                json_string(&state.display_path()),
                mtime_json
            );
            write_json(stream, "200 OK", &json)
        }
        Err(e) => {
            let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
            write_json(stream, "500 Internal Server Error", &json)
        }
    }
}

fn handle_upload_asset(
    stream: &mut TcpStream,
    ctx: &ServerContext,
    query: &str,
    headers: &HashMap<String, String>,
    body: &[u8],
) -> std::io::Result<()> {
    const MAX_IMAGE_BYTES: usize = 20 * 1024 * 1024; // 20 MB
    if body.is_empty() {
        return write_json(stream, "400 Bad Request", r#"{"error":"empty image"}"#);
    }
    if body.len() > MAX_IMAGE_BYTES {
        return write_json(stream, "413 Payload Too Large", r#"{"error":"image too large (>20MB)"}"#);
    }

    let ctype = headers
        .get("content-type")
        .map(|s| s.split(';').next().unwrap_or("").trim().to_ascii_lowercase())
        .unwrap_or_default();
    let ext = match ctype.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        "image/avif" => "avif",
        _ => return write_json(stream, "400 Bad Request", r#"{"error":"unsupported image type"}"#),
    };

    let base_dir = {
        let guard = ctx.doc.lock().unwrap();
        guard.base_dir.clone()
    };

    // Optional in-place overwrite for re-editing an existing SVG sketch
    if let Some(existing_rel) = query_param(query, "path").filter(|s| !s.trim().is_empty()) {
        let cleaned = existing_rel.trim().trim_start_matches("./");
        if let Some(safe_target) = resolve_safe_asset(&base_dir, cleaned) {
            if safe_target
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.eq_ignore_ascii_case("svg"))
                .unwrap_or(false)
                && ext == "svg"
            {
                return match atomic_write_bytes(&safe_target, body) {
                    Ok(()) => {
                        let rel = format!("./{}", cleaned.replace('\\', "/"));
                        let json = format!(r#"{{"ok":true,"path":{}}}"#, json_string(&rel));
                        write_json(stream, "200 OK", &json)
                    }
                    Err(e) => {
                        let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
                        write_json(stream, "500 Internal Server Error", &json)
                    }
                };
            }
        }
        return write_json(stream, "400 Bad Request", r#"{"error":"invalid target asset path"}"#);
    }
    let assets_dir = base_dir.join("assets");
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let secs = now / 1000;
    let ms = now % 1000;
    let mut filename = format!("img-{}-{:03}.{}", secs, ms, ext);
    let mut target = assets_dir.join(&filename);
    let mut suffix = 1u32;
    while target.exists() {
        filename = format!("img-{}-{:03}-{}.{}", secs, ms, suffix, ext);
        target = assets_dir.join(&filename);
        suffix += 1;
    }

    match atomic_write_bytes(&target, body) {
        Ok(()) => {
            let rel = format!("./assets/{}", filename);
            let json = format!(r#"{{"ok":true,"path":{}}}"#, json_string(&rel));
            write_json(stream, "200 OK", &json)
        }
        Err(e) => {
            let json = format!(r#"{{"error":{}}}"#, json_string(&e.to_string()));
            write_json(stream, "500 Internal Server Error", &json)
        }
    }
}

fn check_token(headers: &HashMap<String, String>, query: &str, expected: &str) -> bool {
    if let Some(h) = headers.get("x-md-token") {
        if constant_time_eq(h.as_bytes(), expected.as_bytes()) {
            return true;
        }
    }
    for pair in query.split('&') {
        if let Some(val) = pair.strip_prefix("t=") {
            if constant_time_eq(val.as_bytes(), expected.as_bytes()) {
                return true;
            }
        }
    }
    false
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn write_static(stream: &mut TcpStream, mime: &str, body: &str) -> std::io::Result<()> {
    write_response(
        stream,
        "200 OK",
        mime,
        body.as_bytes(),
        &[("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")],
    )
}

fn write_json(stream: &mut TcpStream, status: &str, json: &str) -> std::io::Result<()> {
    write_response(
        stream,
        status,
        "application/json; charset=utf-8",
        json.as_bytes(),
        &[("Cache-Control", "no-store"), ("X-Content-Type-Options", "nosniff")],
    )
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    body: &[u8],
    extra_headers: &[(&str, &str)],
) -> std::io::Result<()> {
    let mut header = format!(
        "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
        status,
        content_type,
        body.len()
    );
    for (k, v) in extra_headers {
        header.push_str(&format!("{}: {}\r\n", k, v));
    }
    header.push_str("\r\n");
    stream.write_all(header.as_bytes())?;
    if !body.is_empty() {
        stream.write_all(body)?;
    }
    stream.flush()
}
