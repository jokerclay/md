# md

A self-contained, minimalist, single-binary web Markdown editor.

- **Single binary**: ~1 MB static executable (`md` / `md.exe`), 0 external Rust crates.
- **Offline-first**: CodeMirror 6, `@replit/codemirror-vim`, and `marked` are embedded directly inside the binary.
- **Two clear modes**: split **Edit** mode (source + real-time rendered preview with block-level sync) and centered **Read** mode (with publication-grade print/PDF CSS).
- **Optional Vim mode**: toggle via `Ctrl/Cmd + K` command palette, with hybrid relative line numbers, wrapped-line `j`/`k`, yank flash, `:w`, `:q`, `:wq`, `:read`, `:edit`, `:theme`, `:font`, `:focus`, `:export`, `:print`, `:copy`, `:noh`.
- **Portable config**: optional `md.conf` placed next to `md.exe`.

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
