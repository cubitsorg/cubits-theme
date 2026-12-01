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

   `pull` downloads all of your design's files plus local-only docs (`CONTRACT.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`) that are never uploaded.

4. **Use your agent** *(recommended)*: open your AI coding agent (Claude Code, Codex, Cursor, Antigravity, etc.) inside `./site` and paste this starter prompt:

   > Read `AGENTS.md` and `CONTRACT.md` to learn how this Cubits website design works and the rules for editing it. Run `cubits-theme status`, inspect our current layout, CSS, and `config/settings.json`, and run `cubits-theme preview` to give me a clickable link to our current draft site. Summarize what we have today and wait for my instructions before editing or publishing anything.

   Click the preview link your agent gives you, look at your site, and tell it what you want changed. Each time your agent pushes a draft edit, just **refresh that preview tab** (links last 30 minutes; your agent can mint a fresh one anytime). When you love the result, tell your agent to **publish** it live.

5. **Or edit by hand** in your own editor:

   ```bash
   cubits-theme status        # see local edits and church overrides
   cubits-theme check         # validate Liquid syntax and config/settings.json
   cubits-theme push          # upload changed files to your church's draft
   cubits-theme preview       # print a signed 30-minute preview URL for the draft
   ```

   Or run `cubits-theme watch` to print a preview link and automatically push every saved change.

6. **Publish** when the preview looks right:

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
2. Run `cubits-theme pull <your-host> ./site`. `pull` automatically writes `CONTRACT.md`, `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` into `./site` (local-only—never uploaded) so your agent picks up the rules and Liquid contract automatically. `AGENTS.md`, `CLAUDE.md`, and `GEMINI.md` are never overwritten on later pulls, so you can add church-specific brand notes there.
3. Paste the starter prompt from step 4 above (or jump straight in with *"Read `AGENTS.md` and `CONTRACT.md`, edit …, validate with `cubits-theme check`, push to draft, and give me a `cubits-theme preview` link"*).
4. Review the preview tab and only tell the agent to **publish** once it looks right.

## Environment variables

- `CUBITS_THEME_TOKEN` — token used by `login` when no `--token` flag is passed.
- `CUBITS_CONFIG_DIR` — overrides `~/.config/cubits` for storing `theme.json`.

## License

MIT
