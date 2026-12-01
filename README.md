# cubits-theme

Command-line tool to pull, validate, push, preview, and publish a church website design on [Cubits](https://cubits.org).

Works in your own editor or alongside an AI coding agent (Claude Code, Codex, Cursor, etc.).

## Requirements

- **Node.js 20.12 or newer** (`node -v` to check)
- A **design token** created in Cubits under **Website → Design → Edit code** (requires the `website_theme.manage` permission; `preview` and `publish` also require `website.manage`).

## Install

Install globally from GitHub:

```bash
npm install -g github:cubitsorg/cubits-theme
```

Or run without installing globally:

```bash
npx github:cubitsorg/cubits-theme --help
```

## Quick start

1. **Create a token** in Cubits: open your church's app (e.g. `https://example.cubits.org`), go to **Website → Design → Edit code**, scroll to **Command-line access**, and click **Create token**.
2. **Sign in** from your terminal (paste the token when prompted — it is not echoed):

   ```bash
   cubits-theme login example.cubits.org
   ```

   Tokens are saved in `~/.config/cubits/theme.json` (`0600`), keyed by host. You can also pipe a token with `--token-stdin` or pass it via the `CUBITS_THEME_TOKEN` environment variable.

3. **Pull your site's design** into a local folder:

   ```bash
   cubits-theme pull example.cubits.org ./site
   cd ./site
   ```

4. **Edit, validate, and push** your changes:

   ```bash
   cubits-theme status        # see local edits and church overrides
   cubits-theme check         # validate Liquid syntax and config/settings.json
   cubits-theme push          # upload changed files to your church's draft
   cubits-theme preview       # print a signed preview URL for the draft
   ```

   Or run `cubits-theme watch` to print a preview link and automatically push every saved change.

5. **Publish** when the preview looks right:

   ```bash
   cubits-theme publish
   ```

## Commands

| Command | What it does |
|---|---|
| `cubits-theme login <host>` | Verify and store a design token for `<host>` (e.g. `example.cubits.org`). |
| `cubits-theme pull [<host>] [dir] [--force]` | Download the entire design (your church's overrides + the design's base files) and write `.cubits-theme.json`. `<host>` may be omitted inside an existing design folder. |
| `cubits-theme status [dir]` | Show unpushed local edits, deleted overrides, and current church overrides. |
| `cubits-theme check [dir]` | Validate every `.liquid` file (strict filters) and `config/settings.json` locally without uploading. |
| `cubits-theme push [dir] [--mirror]` | Validate and upload changed files. The server drops any file identical to the design's copy. `--mirror` also deletes your church's overrides that are no longer in `dir`. |
| `cubits-theme preview [dir] [--host=<host>] [--url-only]` | Mint and print a signed draft preview URL. Use `--url-only` in scripts. |
| `cubits-theme watch [dir]` | Print a preview link and push each saved change (300 ms debounce). |
| `cubits-theme publish [dir] [--host=<host>]` | Publish the draft design (`scope: design`; menus, footer, and site settings are published separately in Cubits). |

Changing which base design your site uses, or rolling back to an earlier published version, is done in Cubits under **Website → Design**.

## How overlays work

Your church's files are an **overlay** on its chosen design (`classic`, `sidebar`, or `illustrated`):

- `pull` downloads every file so you have full context locally.
- `push` uploads only what you changed. If you revert a file back to match the design's copy, the server drops your override automatically so future design updates reach that file again.
- Every push sends `base_version`. If someone edited the code in Cubits (or from another laptop) since your last pull, `push` stops with a conflict instead of overwriting their work.

See [CONTRACT.md](CONTRACT.md) for the complete Liquid template contract, view models, filters, icons, and `config/settings.json` rules.

## Using with an AI coding agent

1. Run `cubits-theme login <your-host>` **yourself in your own terminal** so your token stays in `~/.config/cubits/theme.json` and never enters an AI chat prompt.
2. Run `cubits-theme pull <your-host> ./site`. `pull` automatically writes `CONTRACT.md`, `AGENTS.md`, and `CLAUDE.md` into `./site` (local-only—never uploaded) so Claude Code, Codex, Cursor, or Antigravity pick up the rules and Liquid contract automatically. `AGENTS.md` and `CLAUDE.md` are never overwritten on later pulls, so you can add church-specific brand notes there.
3. Have the agent edit locally, run `cubits-theme check` → `cubits-theme push` → `cubits-theme preview`, and share the preview URL with you before running `cubits-theme publish`.

## Environment variables

- `CUBITS_THEME_TOKEN` — token used by `login` when no `--token` flag is passed.
- `CUBITS_CONFIG_DIR` — overrides `~/.config/cubits` for storing `theme.json`.

## License

MIT
