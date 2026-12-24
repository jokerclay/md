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
    atomic_write, file_mtime_ms, json_get_bool, json_get_string, json_get_u64, json_string,
    mime_type_for, read_file_content, resolve_safe_asset, DocState,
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

fn next_available_name(target: &std::path::Path) -> String {
    let parent = target.parent().unwrap_or_else(|| std::path::Path::new("."));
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
