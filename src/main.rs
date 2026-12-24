mod config;
mod file_io;
mod http;

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use config::Config;
use file_io::DocState;
use http::{serve, ServerContext, StaticAssets};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() {
    let mut cfg = Config::load();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let no_args = args.is_empty();
    let mut port_override: Option<u16> = None;
    let mut no_open_override = false;
    let mut init_config = false;
    let mut dump_config = false;
    let mut debug_flag = false;
    let mut file_arg: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                print_help();
                return;
            }
            "-v" | "--version" => {
                println!("md {}", VERSION);
                return;
            }
            "--init-config" => {
                init_config = true;
            }
            "--dump-config" => {
                dump_config = true;
            }
            "--debug" => {
                debug_flag = true;
            }
            "--no-open" => {
                no_open_override = true;
            }
            "--port" => {
                if i + 1 >= args.len() {
                    eprintln!("md: --port requires a number");
                    std::process::exit(1);
                }
                i += 1;
                port_override = match args[i].parse::<u16>() {
                    Ok(p) => Some(p),
                    Err(_) => {
                        eprintln!("md: invalid port '{}'", args[i]);
                        std::process::exit(1);
                    }
                };
            }
            s if s.starts_with("--port=") => {
                let val = &s["--port=".len()..];
                port_override = match val.parse::<u16>() {
                    Ok(p) => Some(p),
                    Err(_) => {
                        eprintln!("md: invalid port '{}'", val);
                        std::process::exit(1);
                    }
                };
            }
            s if s.starts_with('-') && s != "-" => {
                eprintln!("md: unknown option '{}'\nRun `md --help` for usage.", s);
                std::process::exit(1);
            }
            other => {
                if file_arg.is_none() {
                    file_arg = Some(PathBuf::from(other));
                } else {
                    eprintln!("md: only one file argument is supported");
                    std::process::exit(1);
                }
            }
        }
        i += 1;
    }

    if let Some(p) = port_override {
        cfg.port = p;
    }
    if no_open_override {
        cfg.open_browser = false;
    }
    if debug_flag {
        cfg.debug = true;
    }

    if init_config {
        if let Some(exe_conf) = Config::exe_conf_path() {
            if exe_conf.exists() {
                eprintln!("md: config already exists at {}", exe_conf.display());
                std::process::exit(1);
            }
        }
        let Some(conf_path) = Config::user_conf_path().or_else(Config::exe_conf_path) else {
            eprintln!("md: failed to determine config directory");
            std::process::exit(1);
        };
        if conf_path.exists() {
            eprintln!("md: config already exists at {}", conf_path.display());
            std::process::exit(1);
        }
        if let Some(parent) = conf_path.parent() {
            if let Err(e) = std::fs::create_dir_all(parent) {
                eprintln!("md: failed to create {}: {}", parent.display(), e);
                std::process::exit(1);
            }
        }
        if let Err(e) = std::fs::write(&conf_path, Config::default_template()) {
            eprintln!("md: failed to write {}: {}", conf_path.display(), e);
            std::process::exit(1);
        }
        println!("Created default config: {}", conf_path.display());
        return;
    }

    if dump_config {
        let source = cfg
            .source_path
            .as_ref()
            .map(|p| p.display().to_string())
            .unwrap_or_else(|| "built-in defaults".to_string());
        println!("# source: {}", source);
        print!("{}", cfg.to_conf_string());
        return;
    }

    let port = cfg.port;
    let no_open = !cfg.open_browser;
    let config_json = cfg.to_json();

    let doc_state = match DocState::new(file_arg) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("md: failed to resolve path: {}", e);
            std::process::exit(1);
        }
    };

    let listener = match TcpListener::bind(("127.0.0.1", port)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("md: failed to bind 127.0.0.1:{}: {}", port, e);
            std::process::exit(1);
        }
    };

    let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    let url = format!("http://127.0.0.1:{}/", actual_port);
    let label = doc_state.display_path();

    println!("md  {}  ({})", url, label);
    if no_args {
        println!("tip: run `md -h` or `md --help` for usage");
    }

    let ctx = Arc::new(ServerContext {
        token: generate_token(),
        config_json,
        auto_exit: cfg.auto_exit,
        debug: cfg.debug,
        pending_exit_ms: AtomicU64::new(0),
        doc: Mutex::new(doc_state),
        assets: StaticAssets {
            index_html: include_str!("../web/index.html"),
            tokens_css: include_str!("../web/styles/tokens.css"),
            app_css: include_str!("../web/styles/app.css"),
            print_css: include_str!("../web/styles/print.css"),
            app_js: include_str!("../web/js/app.js"),
            editor_js: include_str!("../web/js/editor.js"),
            reader_js: include_str!("../web/js/reader.js"),
            api_js: include_str!("../web/js/api.js"),
            ui_js: include_str!("../web/js/ui.js"),
            draw_js: include_str!("../web/js/draw.js"),
            codemirror_js: include_str!("../third_party/codemirror.bundle.js"),
            marked_js: include_str!("../third_party/marked.min.js"),
        },
    });

    if !no_open {
        open_browser(&url);
    }

    serve(listener, ctx);
}

fn generate_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u64;

    let mut h1 = RandomState::new().build_hasher();
    h1.write_u64(pid);
    h1.write_u128(nanos);
    let a = h1.finish();

    let mut h2 = RandomState::new().build_hasher();
    h2.write_u64(a.rotate_left(17));
    h2.write_u128(nanos.wrapping_mul(31));
    let b = h2.finish();

    format!("{:016x}{:016x}", a, b)
}

fn open_browser(url: &str) {
    #[cfg(target_os = "windows")]
    {
        let _ = Command::new("cmd")
            .args(["/C", "start", "", url])
            .spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = Command::new("open").arg(url).spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

fn print_help() {
    println!(
        "md {} — Self-contained minimalist Markdown editor

USAGE:
    md [OPTIONS] [FILE]

OPTIONS:
    --port <PORT>    Port to bind on 127.0.0.1 (default: random)
    --no-open        Do not automatically open the browser
    --init-config    Generate default ~/.config/md/md.conf
    --dump-config    Print effective current configuration
    --debug          Log editor/Vim debug events to terminal
    -v, --version    Print version information
    -h, --help       Print this help message",
        VERSION
    );
}
