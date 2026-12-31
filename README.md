# Herdr AI Command Center — Yuna

Template & setup portabel **AI Command Center** (Dark Neo-Brutalism, Electric Lime `#A3E635`) untuk **Herdr Desktop** dengan hierarki multi-agent *vendor-neutral*:

- **Yuna · Project Coordinator** (global, persistent, `yuna-workspace/`)
- **Project Lead** (per project, Superpowers & `harness-creator`)
- **Workers:** **Developer** (TDD, verification, ponytail), **Reviewer** (OWASP checklist & `ponytail-review`), **Tester** (`verification-before-completion` & debugging)
- **Headless Reconciler:** `orch-engine` (`engine.mjs`, berjalan di `herdr-core`)
- **Tabs:** `BOARD | INBOX | KANBAN | TASKS | ISSUES | FILES | CHANGES | LOG`

## Cara Install di Laptop Baru (Windows)

1. Pastikan sudah terpasang: **Herdr Desktop**, **`herdr-core` (`hc`)**, **Node.js**, dan runtime AI (`agy` / `pi` / `codex` / `claude`).
2. Clone repo ini lalu jalankan:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
   ```
   *(Tambahkan `-StartEngine` untuk langsung menjalankan `orch-engine`, atau `-Force` untuk menimpa `orchestration.json` / `issues.json` yang sudah ada.)*
3. Sesuaikan folder project & `master.folder` di `%USERPROFILE%\.config\herdr-app\orchestration.json` (atau lewat UI **Config → `Browse...`**).
4. *(Opsional)* Isi token read-only GitLab/GitHub di `%USERPROFILE%\.config\herdr-app\issues.json` (atau env var `GITLAB_TOKEN` / `GITHUB_TOKEN`).
5. Buka **Herdr Desktop** → pilih layout **`Yuna Command Center`** (`Ctrl+Shift+L` atau `herdr-app do layout.switch --name yuna-command-center`).

## Export Perubahan Terbaru dari Laptop Ini

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\export.ps1
```

Script otomatis menyalin layout, mods, engine, Core templates, dan `yuna-workspace` (tanpa menyalin token/secret, `data/`, atau `*.lock`).

## Catatan macOS / Linux
Di macOS/Linux, salin `herdr-core/templates/*.md` ke `~/.config/herdr-core/templates/`.
