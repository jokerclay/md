# md

A self-contained, minimal, locally hosted web-based Markdown editor packaged into a single binary.

## Why a Markdown editor in the era of AI?

Sometimes you just need a quiet place to think—the way a mathematician reaches for pen and paper.

For programmers, `Markdown + Vim mode` is a fast, distraction-free way to capture and shape thoughts. Humans don't think in polished output: our drafts are imperfect, rough, and unfinished, yet those raw notes hold the real **<u>intentions</u>** we want to express. Plain Markdown files become a shared language—easy for humans to write and revise, and easy for LLMs to read and collaborate on.

## How it works

When you run `md`, it starts a lightweight HTTP server on `127.0.0.1`, serves the embedded HTML, CSS, and JavaScript directly from the binary, and opens the Markdown file on your disk in the browser.

- **Single binary**: ~1 MB static executable (`md` / `md.exe`), 0 external Rust crates.
- **Offline-first**: CodeMirror 6, `@replit/codemirror-vim`, and `marked` are embedded directly inside the binary.
- **Two clear modes**: split **Edit** mode (source + real-time rendered preview with block-level sync) and centered **Read** mode.
- **Optional Vim mode**: toggle via `Ctrl/Cmd + K` command palette, with hybrid relative line numbers, wrapped-line `j`/`k`, yank flash, visual-block multi-cursor editing, Read-mode navigation (`j`/`k`, `d`/`u`, `gg`/`G`), and `:` Ex autocomplete (`:w`, `:q`, `:wq`, `:read`, `:edit`, `:theme`, `:font`, `:focus`, `:export`, `:copy`, `:noh`).
- **Portable config**: optional `md.conf` placed next to `md.exe`.

## Why not other apps?

There are great Markdown editors like **Typora**, Obsidian, and others. Most of them ship an embedded Chromium/Electron runtime just to render text.

If you already have a browser installed, why download another Chromium? `md` reuses the browser you already use—keeping the entire tool down to a ~1 MB single binary.

## Assumptions

- **You like to think before you generate.** Tools keep getting smarter, but knowing what you want to build—and why—is still your job.
- **You're comfortable in a terminal** and spend much of your day there.
- **You appreciate Vim motions.** Not required, but if they feel natural to you, you'll feel right at home.

### Probably not for you if…

You believe *"the giant matrix of floating point numbers in a rack of GPUs in some data center will automatically fix everything."*

> LLMs amplify clarity; they don't replace it. Think clearly first—then do the rest with your LLMs.

## Usage

```powershell
md                     # Open blank draft
md note.md             # Open or create note.md
md --init-config       # Generate default md.conf next to md.exe
md --dump-config       # Print effective configuration
md --no-open note.md   # Start server without opening browser
md --port 8080 note.md # Bind specific port on 127.0.0.1
md --debug note.md     # Log editor/Vim debug events to terminal
```

## Build

```powershell
cargo build --release
```

Output: `target/release/md.exe` (or `target/release/md`). No Node.js or `node_modules` required to build.

## Shortcuts

- `Ctrl/Cmd + S` — Save (atomic write)
- `Ctrl/Cmd + K` — Command palette
- `Ctrl/Cmd + E` — Toggle Edit / Read mode
- `Ctrl/Cmd + \` — Toggle focus mode

See [docs/design.md](docs/design.md) for the full design notes.
