---
name: cubits-theme
description: Sync, edit, validate, preview, and publish a Cubits church website design (Liquid templates, CSS, JS, and config/settings.json) using the cubits-theme CLI. Use whenever editing or customizing a Cubits website design from the command line.
---

# Cubits Website Design (`cubits-theme`)

Use this skill when working on a church's Cubits website design locally with the `cubits-theme` CLI.

## Setup

Check if `cubits-theme` is installed (`cubits-theme --version`). If not, install it (requires Node.js >= 20.12):

```bash
npm install -g github:cubitsorg/cubits-theme
```

(Or invoke via `npx github:cubitsorg/cubits-theme <command>`.)

### Authentication

Tokens live in `~/.config/cubits/theme.json` (`0600`), keyed by church host (e.g. `example.cubits.org`).

- If not signed in for the host, ask the user to create a token on **Website → Design → Edit code** in Cubits and run `cubits-theme login <host>` in their own terminal so the secret never enters chat history.

## Workflow

1. **Pull** the design into a working folder:
   ```bash
   cubits-theme pull <host> ./site
   ```
   Inside an existing design folder (containing `.cubits-theme.json`), `cubits-theme pull` reuses the saved host.
2. **Inspect** current state with `cubits-theme status`.
3. **Read the contract** ([CONTRACT.md](CONTRACT.md)) before modifying Liquid variables, filters, sections, snippets, or `config/settings.json`.
4. **Edit** only the files needed for the task. Cubits uses an overlay model: untouched files continue receiving base design updates, and pushing a file that matches the base design automatically drops the church override.
5. **Validate locally** before pushing:
   ```bash
   cubits-theme check
   ```
6. **Push** changes to the church's draft:
   ```bash
   cubits-theme push
   ```
   Use `cubits-theme push --mirror` only when intentionally deleting church-added/overridden files that were removed locally.
7. **Preview** the draft (safe to run during initial orientation too so the user can look at their site right away):
   ```bash
   cubits-theme preview
   ```
   This mints a 30-minute uncached draft URL (`--url-only` for scripts). Under preview, any template render error shows a red `.liquid-error` box naming the file and error. If you have a browser tool, verify desktop and mobile layouts on the preview URL, then tell the user to refresh their preview tab (or mint a fresh link if expired).
8. **Stop before publishing.** `push` only updates the draft; `publish` updates the live site. Ask the user to review the preview and wait for explicit approval to publish before running:
   ```bash
   cubits-theme publish
   ```

## Guardrails

- **Never put secrets in theme files** — published theme files are public.
- **Never run `pull --force` without backing up unpushed edits** — it overwrites local changes.
- **Auto-escaping is ON** — do not use `| escape`. Use `| raw` only on `head_tags`, `content_for_layout`, `section.html`, API-sanitised `*.html` / `*_html` fields, and `site.custom_css`.
- **Always use `asset_url` and `site_url`** for assets and internal links so preview tokens and immutable asset hashes work properly.
- **Valid paths only:** `layout/theme.liquid`, `(templates|sections|snippets)/[a-z0-9][a-z0-9_-]*.liquid`, `assets/[a-z0-9][a-z0-9_-]*.(css|js)`, `config/settings.json` (UTF-8, max 256 KB/file, 3 MB / 300 files total).
