use std::fs;
use std::path::{Path, PathBuf};

use crate::file_io::json_string;

#[derive(Debug, Clone)]
pub struct Config {
    pub has_file: bool,
    pub source_path: Option<PathBuf>,
    pub theme: String,
    pub font: String,
    pub mode: String,
    pub vim: bool,
    pub focus: bool,
    pub font_size: u16,
    pub width: u16,
    pub scrolloff: f32,
    pub port: u16,
    pub open_browser: bool,
    pub auto_exit: bool,
    pub slash: bool,
    pub debug: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            has_file: false,
            source_path: None,
            theme: "auto".to_string(),
            font: "sans".to_string(),
            mode: "edit".to_string(),
            vim: false,
            focus: false,
            font_size: 16,
            width: 720,
            scrolloff: 0.30,
            port: 0,
            open_browser: true,
            auto_exit: true,
            slash: true,
            debug: false,
        }
    }
}

impl Config {
    pub fn exe_conf_path() -> Option<PathBuf> {
        std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(|d| d.join("md.conf")))
    }

    pub fn user_conf_path() -> Option<PathBuf> {
        if let Some(xdg) = std::env::var_os("XDG_CONFIG_HOME") {
            if !xdg.is_empty() {
                return Some(PathBuf::from(xdg).join("md").join("md.conf"));
            }
        }
        let home = std::env::var_os("USERPROFILE")
            .or_else(|| std::env::var_os("HOME"))?;
        if home.is_empty() {
            return None;
        }
        Some(PathBuf::from(home).join(".config").join("md").join("md.conf"))
    }

    /// Lookup order: 1) portable md.conf next to executable, 2) ~/.config/md/md.conf
    pub fn load() -> Self {
        if let Some(exe_conf) = Self::exe_conf_path() {
            if exe_conf.is_file() {
                return Self::load_from_path(&exe_conf);
            }
        }
        if let Some(user_conf) = Self::user_conf_path() {
            if user_conf.is_file() {
                return Self::load_from_path(&user_conf);
            }
        }
        Self::default()
    }

    pub fn load_from_path(path: &Path) -> Self {
        let mut cfg = Self::default();
        let content = match fs::read_to_string(path) {
            Ok(c) => c,
            Err(e) => {
                eprintln!("md: warning: failed to read {}: {}", path.display(), e);
                return cfg;
            }
        };
        cfg.has_file = true;
        cfg.source_path = Some(path.to_path_buf());

        for (idx, raw_line) in content.lines().enumerate() {
            let line_no = idx + 1;
            let stripped = strip_comment(raw_line).trim();
            if stripped.is_empty() {
                continue;
            }
            let Some((raw_key, raw_val)) = stripped.split_once('=') else {
                eprintln!("md.conf:{}: ignored invalid line (expected key = value)", line_no);
                continue;
            };
            let key = raw_key.trim().to_ascii_lowercase();
            let val = raw_val.trim();
            if val.is_empty() {
                continue;
            }

            match key.as_str() {
                "theme" => match val.to_ascii_lowercase().as_str() {
                    "auto" | "light" | "dark" => cfg.theme = val.to_ascii_lowercase(),
                    _ => warn(line_no, &key, val, "auto | light | dark"),
                },
                "font" => match val.to_ascii_lowercase().as_str() {
                    "sans" | "serif" => cfg.font = val.to_ascii_lowercase(),
                    _ => warn(line_no, &key, val, "sans | serif"),
                },
                "mode" => match val.to_ascii_lowercase().as_str() {
                    "edit" | "read" => cfg.mode = val.to_ascii_lowercase(),
                    _ => warn(line_no, &key, val, "edit | read"),
                },
                "vim" => match parse_bool(val) {
                    Some(b) => cfg.vim = b,
                    None => warn(line_no, &key, val, "true | false"),
                },
                "focus" => match parse_bool(val) {
                    Some(b) => cfg.focus = b,
                    None => warn(line_no, &key, val, "true | false"),
                },
                "open_browser" => match parse_bool(val) {
                    Some(b) => cfg.open_browser = b,
                    None => warn(line_no, &key, val, "true | false"),
                },
                "auto_exit" => match parse_bool(val) {
                    Some(b) => cfg.auto_exit = b,
                    None => warn(line_no, &key, val, "true | false"),
                },
                "slash" => match parse_bool(val) {
                    Some(b) => cfg.slash = b,
                    None => warn(line_no, &key, val, "true | false"),
                },
                "font_size" => match val.parse::<u16>() {
                    Ok(n) if (12..=28).contains(&n) => cfg.font_size = n,
                    _ => warn(line_no, &key, val, "12..28"),
                },
                "width" => match val.parse::<u16>() {
                    Ok(n) if (480..=1400).contains(&n) => cfg.width = n,
                    _ => warn(line_no, &key, val, "480..1400"),
                },
                "scrolloff" => match val.parse::<f32>() {
                    Ok(f) if (0.05..=0.45).contains(&f) => cfg.scrolloff = f,
                    _ => warn(line_no, &key, val, "0.05..0.45"),
                },
                "port" => match val.parse::<u16>() {
                    Ok(p) => cfg.port = p,
                    Err(_) => warn(line_no, &key, val, "0..65535"),
                },
                _ => {
                    // Ignore unknown keys quietly for forward compatibility
                }
            }
        }

        cfg
    }

    pub fn to_json(&self) -> String {
        format!(
            r#"{{"hasFile":{},"theme":{},"font":{},"mode":{},"vim":{},"focus":{},"fontSize":{},"width":{},"scrolloff":{:.2},"autoExit":{},"slash":{},"debug":{}}}"#,
            self.has_file,
            json_string(&self.theme),
            json_string(&self.font),
            json_string(&self.mode),
            self.vim,
            self.focus,
            self.font_size,
            self.width,
            self.scrolloff,
            self.auto_exit,
            self.slash,
            self.debug
        )
    }

    pub fn to_conf_string(&self) -> String {
        format!(
            "# md.conf — Search order: <exe_dir>/md.conf, then ~/.config/md/md.conf\n\
# Priority: CLI flags (--port / --no-open) > md.conf > built-in defaults\n\n\
theme = {}          # auto | light | dark\n\
font = {}           # sans | serif\n\
mode = {}           # edit | read\n\
vim = {}           # true | false\n\
focus = {}         # true | false\n\
slash = {}          # true | false (Insert-mode / commands: /table /ta, /code /co, /details /de, /todo /td, /h1-/h3, /quote /qt, /hr /div, /link /lk, /img /im, /date /da, /datetime /dt, /draw /dr)\n\
font_size = {}        # 12..28 (px)\n\
width = {}           # 480..1400 (px)\n\
scrolloff = {:.2}      # 0.05..0.45 (Vim vertical cursor cushion ratio)\n\
port = {}              # 0 = random free port on 127.0.0.1\n\
open_browser = {}   # true | false\n\
auto_exit = {}      # true | false (exit when browser tab closes)\n",
            self.theme,
            self.font,
            self.mode,
            self.vim,
            self.focus,
            self.slash,
            self.font_size,
            self.width,
            self.scrolloff,
            self.port,
            self.open_browser,
            self.auto_exit
        )
    }

    pub fn default_template() -> String {
        Self::default().to_conf_string()
    }
}

fn strip_comment(line: &str) -> &str {
    match line.find('#') {
        Some(pos) => &line[..pos],
        None => line,
    }
}

fn parse_bool(val: &str) -> Option<bool> {
    match val.to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => Some(true),
        "false" | "0" | "no" | "off" => Some(false),
        _ => None,
    }
}

fn warn(line_no: usize, key: &str, val: &str, expected: &str) {
    eprintln!(
        "md.conf:{}: invalid {}='{}' (expected {}), using default",
        line_no, key, val, expected
    );
}
