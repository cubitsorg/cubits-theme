# Working on a Cubits Website Design (Agent Guide)

Read [CONTRACT.md](CONTRACT.md) before editing Liquid templates, CSS, JS, or `config/settings.json`.

## Rules for agents

1. **Never ask the user to paste a token into chat** if they can sign in locally instead. Ask them to run `cubits-theme login <host>` in their own terminal once — that saves the token in `~/.config/cubits/theme.json` (`0600`) so you can run `pull`, `push`, and `preview` without ever seeing the secret.
2. **Never commit or write secrets into theme files.** Published theme files are public.
3. **Edit minimally (overlay model).** Touch only the files needed for the requested change. Leaving untouched files identical to the base design ensures future Cubits design updates reach the site automatically.
4. **Always validate before pushing:** run `cubits-theme check` after edits. Fix every Liquid error and `config/settings.json` warning before pushing.
5. **Give the user a clickable preview link early and often.** `cubits-theme preview` is read-only and mints a 30-minute uncached draft URL on the live renderer—run it during orientation so the user can view their site immediately, and after each `cubits-theme push`, remind them to refresh that preview tab (or mint a fresh URL if it is close to expiring). If you have a browser/screenshot tool, visually verify desktop and mobile layouts on the preview URL yourself before reporting back.
6. **Never run `cubits-theme publish` without explicit human approval.** `push` only updates the draft; `publish` updates the live public site. Always tell the user to refresh their preview tab and say when they are ready to **publish** live.
7. **Handle conflicts safely.** If `push` returns a `409 THEME_DRAFT_CHANGED` error, do **not** run `pull --force` without backing up local edits first — `pull --force` overwrites local files.

## Standard loop

```bash
cubits-theme pull <host> ./site      # first time (or `cubits-theme pull` inside ./site)
cubits-theme status                  # inspect modified files & current church overrides
# ... edit files under layout/, templates/, sections/, snippets/, assets/, config/ ...
cubits-theme check                   # validate Liquid syntax & config/settings.json
cubits-theme push                    # upload changed files to the draft (use --mirror to delete removed overrides)
cubits-theme preview                 # mint & print a signed preview URL
# Wait for user approval, then:
cubits-theme publish                 # publish the design live
```

## Liquid quick reminders

- Output is HTML-escaped by default — never add `| escape`.
- Use `| raw` **only** on `head_tags`, `content_for_layout`, `section.html`, API-sanitised `*.html` / `*_html` fields, and `site.custom_css` inside `<style>`.
- Link assets with `{{ 'theme.css' | asset_url }}` and internal routes with `{{ '/sermons' | site_url }}`.
- End section files with `{%- # no trailing newline in the output -%}`.
- Only paths matching `layout/theme.liquid`, `(templates|sections|snippets)/[a-z0-9][a-z0-9_-]*.liquid`, `assets/[a-z0-9][a-z0-9_-]*.(css|js)`, and `config/settings.json` are uploaded.
