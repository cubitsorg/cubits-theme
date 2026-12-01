# The Cubits Liquid Theme Contract

Everything a church's website design files can rely on. **New fields are added, never renamed or removed**: a design file written today keeps working across Cubits updates.

> **Template source is public.** Every published file in your design is readable by visitors' browsers and the site API. Never put a key, token, password, or anything private in a theme file.

## Your files are an overlay on the design

Every Cubits website has a base **design** (`classic`, `sidebar`, or `illustrated`), chosen on **Website → Design**. `site.theme_id` names it. Your church's own code files are laid over that design:

- A church with no custom files renders the base design as it ships.
- A file the church changed or added is the church's copy. Every other path uses the design's **current** copy, so Cubits design improvements automatically reach every file you did not change.
- Snippets follow the same rule whichever file renders them: `{% render 'name' %}` reads your `snippets/name.liquid` when you have one, else the design's.
- If a later design update adds a file at a path you already created, your church's file wins.
- Design internals only ever gain things: file paths, snippet `{% render %}` parameters, and token keys in `config/settings.json` are never renamed or removed.

## Allowed files and limits

| Path | Purpose |
|---|---|
| `layout/theme.liquid` | The outer HTML document around every page (`<html>`, `<head>`, chrome, `content_for_layout`). |
| `templates/<name>.liquid` | Page templates: `page`, `sermons`, `sermon`, `news`, `post`, `live`, `404`. |
| `sections/<type>.liquid` | One per page section type (31 types listed below). Includes its own `<section>` wrapper. |
| `snippets/<name>.liquid` | Reusable partials: `{% render 'name', arg: value %}` reads `snippets/name.liquid`. |
| `assets/<name>.css`, `assets/<name>.js` | Stylesheets and scripts linked via `{{ 'name.css' \| asset_url }}`. |
| `config/settings.json` | Design colour, font, and size tokens shown on **Website → Design**. |

- File names must match `[a-z0-9][a-z0-9_-]*` (lowercase letters, digits, hyphens, underscores).
- Limits: **256 KB** per file, **3 MB** and **300 files** total per church design, **UTF-8 text** only.
- Images belong in the Cubits media library (referenced by `https://` URL); fonts load by URL (e.g. Google Fonts).
- Any file outside these paths is ignored.

### `config/settings.json`

```json
{
  "tokens": [
    { "key": "color-primary", "label": "Primary colour", "type": "color", "default": "#3355aa" },
    { "key": "font-heading", "label": "Heading font", "type": "font", "default": "Georgia", "options": ["Georgia", "Lora"] },
    { "key": "radius", "label": "Corner radius", "type": "size", "default": "8px" }
  ]
}
```

Rules:
- Up to **64** tokens. Duplicate keys keep the first row.
- `key`: `[a-z0-9-]+`. Only `type: "font"` keys start with `font-`, and every `type: "font"` key must start with `font-`.
- `type`: `color` (`#rrggbb`), `font` (non-empty `options` array; `default` must be in `options`), or `size` (`^\d+(\.\d+)?(px|rem)$`).
- Values cannot contain `;`, `{`, `}`, `<`, `>`, quotes, backslashes, or `/*`.
- If `config/settings.json` does not parse or yields no valid rows, the site falls back to the base design's `config/settings.json`.

## How a page renders

1. Each of the page's `sections` renders **alone** through `sections/<type>.liquid` with `section` as its variable. Its rendered output becomes `section.html`.
2. `templates/<name>.liquid` renders with the template's view model (`sections` now carry `html`).
3. `layout/theme.liquid` renders with the same variables plus `content_for_layout`.

### Fallback on errors

If a church section, template, or layout throws at render time (a syntax error, unknown filter, or broken snippet), Cubits automatically renders the base design's copy of that file instead.
- Under a **preview link**, a red `.liquid-error` box names the failing file and error.
- On the **live site**, visitors see the fallback cleanly (no error box).
- If both the church's copy and the design's copy of the layout or page template fail, the page returns a `503`.

### Engine rules

- **Auto-escaping is ON** (`outputEscape: 'escape'`). Do **not** add `| escape` (it would double-escape).
- **Strict filters** (`strictFilters: true`): unknown filters are parse errors.
- **Own properties only** (`ownPropertyOnly: true`).
- **Liquid truthiness**: only `nil` and `false` are falsy. An empty string `""` or `0` is truthy — test `!= ''` or `.size > 0`.
- **Reserved literal `empty`**: never read a bare variable named `empty`; templates expose `empty_state` (`news`, `sermons`), and dotted paths like `section.view.empty` are fine.
- **Section trailing newlines**: end section files with `{%- # no trailing newline in the output -%}` on the final line so `section.html` ends cleanly at `</section>`.
- **`| raw`** disables HTML escaping. Use it **only** on: `head_tags`, `content_for_layout`, `section.html`, API-sanitised HTML fields (`*.html`, `*_html`: `rich_text.html`, `split.html`, `announcement.html`, `faq` answers, `post.body_html`, sermon `notes[].html`), and `site.custom_css` inside `<style>`. Never use `| raw` on plain text or user-entered strings.

## Global variables (visible everywhere)

Visible in `layout/theme.liquid`, every template, every section, and every snippet (a `{% render %}` snippet sees these globals plus any arguments you pass it):

| Variable | Fields |
|---|---|
| `site` | `name`, `logo_url` (or nil), `timezone`, `custom_css` (`''` when none — emit **after** theme CSS inside `<style>{{ site.custom_css \| raw }}</style>`), `app_url`, `podcast_url`, `published_at`, `live_stream` (object or nil), `theme_id` (`classic`, `sidebar`, or `illustrated`), `files_version` (string or nil). |
| `settings` | Resolved tokens with `-` replaced by `_`: `settings.color_primary`, `color_accent`, `color_background`, `color_surface`, `color_text`, `font_heading`, `font_body`, `radius`, plus any custom safe tokens from `config/settings.json`. |
| `request` | `path`, `preview` (token string or nil — `''` still counts), `is_preview`, `host`. |
| `head_tags` | Ready `<head>` markup (output with `\| raw`): charset, viewport, `<title>`, meta description, canonical, robots noindex, Open Graph, Twitter card, Google Fonts link for font tokens, and `:root:root{--site-<key>: …}` CSS variables. |
| `nav` | Navigation model (below). |
| `footer` | Footer model (below). |

Each template's variables also include `meta` (readable by `layout/theme.liquid`).

### `meta`

`title` (nil for home), `document_title`, `description`, `canonical_path`, `canonical_url`, `og_image` (or nil), `noindex`, `body_sec` (`0`–`4` or nil; put on `<body data-sec>`).

### `nav`

`name`, `logo` (or nil), `home`, `giveUrl`, `loginUrl`, `live` (stream or nil), `liveHref`, `live_class` (`u-live` / `u-live is-live`), `live_label` (`Watch live` / `Live now`), `address` (first line or `''`), `active` (index or `-1`), and `tops[]`:
- Each item in `tops[]`: `label`, `href` (or nil), `index`, `group` (`0`–`4`, `data-group`), `id` (panel id for `aria-controls`), `mega`, `has_panel` (button with panel vs plain link), `item_class` (`nav-item` / `nav-item active`), `panel_style` (`--mega-cols:N`), `links[]` (`label`, `href`, `description`), `cols[]` (`title`, `links[]`), `feature` (`quote`, `reference`, `href` or nil; or nil), `drawer_links[]`.
- Every `href` already carries the preview token when previewing.

### `footer`

`name`, `home`, `address`, `phone`, `tel` (digits for `tel:`, or `''`), `email`, `hours`, `columns[]` (`title`, `links[]` of `label`/`href`), `social[]` (`label`, `href`), `newsletter` (or nil), `podcast` (or nil), `hasConnect`, `year`, `grid_style` (`--footer-cols:N`).

## Custom Liquid filters

In addition to standard [LiquidJS](https://liquidjs.com/) filters:

| Filter | Example | Output |
|---|---|---|
| `asset_url` | `{{ 'theme.css' \| asset_url }}` | URL for `assets/<name>.(css\|js)`: your church's copy (`/_theme/<version>/assets/...`) if overridden, else the design's copy (`/_design/<design>/<hash>/assets/...`). Always link assets through `asset_url`. |
| `site_url` | `{{ '/sermons' \| site_url }}` | Internal link that preserves `?preview=` during preview. Leaves `https://`, `mailto:`, `tel:`, and `#` links intact; rejects unsafe URLs (`javascript:`, `//host`). View-model hrefs are already processed — use this for hardcoded internal links. |
| `date_local` | `{{ e.starts_at \| date_local: 'long-date' }}` | Formats an instant in the church's timezone. Formats: `datetime` (default, e.g. `Sun, Nov 8, 10:30 AM`), `date`, `time`, `weekday-time`, `long-date`, `month-date`, `month-short`, `day`. Date-only values never shift. |
| `handoff_url` | `{{ 'giving' \| handoff_url }}`, `{{ 'form' \| handoff_url: 'plan-a-visit' }}` | Links to the church's Cubits app logged-out routes: `giving` → `/give`, `login` → `/login`, `form` → `/f/<slug>`. |
| `icon` | `{{ 'clock' \| icon }}`, `{{ 'pin' \| icon: 'ic-lg' }}` | Inline `<svg class="ic …">` icon (unescaped). Unknown name → `''`. See valid icon names below. |
| `raw` | `{{ section.html \| raw }}` | Outputs HTML without escaping (use only on trusted fields listed above). |

### Valid `icon` names

`clock`, `pin`, `search`, `play`, `pause`, `book`, `child`, `users`, `home`, `hand`, `heart`, `globe`, `music`, `cap`, `man`, `woman`, `calendar`, `file`, `bolt`, `check`, `shield`, `mail`, `lock`, `video`, `download`, `rss`, `coffee`, `tool`, `mic`, `meal`, `door`, `pray`, `cross`, `dollar`, `sun`, `moon`, `crown`, `cloud`.

## Shared view shapes

- **TimeView**: `{ iso, text }` — render `<time class="local-time" datetime="{{ t.iso }}">{{ t.text }}</time>` only when `t.text != ''`.
- **ButtonView**: `{ label, href, class, rel, icon }` — `<a class="{{ b.class }}" href="{{ b.href }}"{% if b.rel %} rel="{{ b.rel }}"{% endif %}>{% if b.icon %}{{ b.icon | icon }}{% endif %}<span>{{ b.label }}</span></a>`.
- **HeadingView**: `{ kicker, title, link: {label, href} | nil, has_head, intros[] }` or nil.
- **EmptyView**: `{ icon, message, notes[], buttons[], class }` or nil.
- **CrumbView[]**: `{ label, href | nil, current }`.
- **PaginationView**: `{ label, prev | nil, next | nil, pages[]: { number, url | nil, current, gap } }` or nil.
- **LiveEmbedView**: `{ class, badge, embed_url, title }`.
- **CountdownView**: `{ class, starts, ends, name, live, live_text, next: TimeView }`.
- **GroupCardView**: `{ name, image, type: {name, icon} | nil, style | nil, when, where, body[], leaders[]: {name, role, photo, initials, art}, button | nil }`.
- **EventCardView**: `{ variant, class, style | nil, image, month, day, category, name, start, show_end, end, location, body[], buttons[] }`.
- **PostCardView**: `{ title, url | nil, author, date: TimeView, excerpt, image }`.
- **LeaderCardView**: `{ name, role, photo, initials, art, bio[], first_name }`.
- **ServeCardView**: `{ name, ministry, image, body[], button | nil }`.
- **SermonRowView**: `{ variant (card|row|featured), class, title, url | nil, art: {class, style, image, kicker, title}, label, show_label, has_date, date: TimeView, title_class, meta_class, passage, speaker, show_date, time, series_text, part, filing, duration_inline, duration_side, topics[], documents[]: {label, url, detail, aria_label}, audio: {url, mime} | nil, open_url | nil }`.
- **HandoffView**: `{ kind, class, icon, title, body[], button | nil, notes[] }`.

Paragraph lists (`body[]`, `lede[]`, `notes[]`, `intros[]`) are plain text: render one `<p>` per item.

## Templates

Every template receives its view model below plus `meta` and `sections` (`[]` when a template has none):

- **`page`** (`/`, `/{slug}`, `/give`, or custom `/sermons` & `/news` pages): `page {slug, title, meta_description}`, `show_header`, `crumbs_band`, `crumbs`, `sections`.
- **`404`**: `crumbs`, `home_url`, `sermons_url`.
- **`live`**: `crumbs`, `heading`, `lede` (`''` → none), `live_now`, `player` (LiveEmbedView).
- **`news`**: `sections` (holds `page_hero` at `sections[0].html`), `crumbs`, `search {action, value, hidden[]: {name, value}, clear_url | nil}`, `results_title`, `count_label`, `posts[]` (PostCardView), `empty_state` (EmptyView or nil), `pagination`.
- **`post`**: `crumbs`, `post {title, author, date: TimeView, image | nil, body_html, excerpt}`, `all_url`.
- **`sermon`**: `crumbs`, `wrap_class`, `all_url`, `sermon {title, subtitle, series: {text, href, part} | nil, passage, speaker: {name, title, href} | nil, date: {text, datetime, time} | nil, service_name, filed_under, duration, summary, has_media, video_embed | nil, video_file | nil, audio: {url, mime} | nil, downloads[]: {href, label, detail, download}, notes[]: {id, label, html, open, prose_class}}`, `more {items[]: {title, url, detail}, series_title, series_url | nil} | nil`.
- **`sermons`**: `sections` (`page_hero`), `crumbs`, `form {action, style, series[], studies[], books[] (each {value, label, selected}), search, hidden[], clear_url | nil}`, `archive_class`, `has_side`, `tree {all_url, all_current, nodes[]} | nil` (`node: name, href, current, link_class, item_class, count | nil, children[]`), `teachers[] {label, open, size_label, find_label, tier_url | nil, tier_current, people[]: {name, url, count | nil, current, key}}`, `study {title, description, image, class, series_label, series[]: {url, title, filed, count}} | nil`, `results_title`, `count_label`, `chips[] {kind, value, url}`, `series_feed {url, title} | nil`, `sermons[]` (SermonRowView), `empty_state`, `pagination`.

## Sections

In `sections/<type>.liquid`, the `section` variable provides:

| Key | Meaning |
|---|---|
| `id`, `type` | Section identifier and type slug. |
| `class` | Wrapper class `sec sec-<type> bg-<background>` — emit `<section class="{{ section.class }}" id="{{ section.id }}">…</section>`. |
| `first`, `index` | Whether this is the first rendered section on the page (only the first hero may own `<h1>`), and its 0-based index. |
| `background` | `default` or `tint`. |
| `view` | Type-specific view model below (or nil for an unknown type). |
| `options`, `content` | Raw options and API-resolved content for fields not on `view`. |

### `section.view` by type

| Type | View fields |
|---|---|
| `announcement` | `html` (raw), `link {label, href} \| nil`, `dismissible`, `dismiss_id` |
| `articles` | `heading`, `toc`, `wrap_class`, `toc_label`, `items[] {anchor, label, title, body[], references[]}` |
| `card_grid` | `heading`, `style` (cards\|values\|ruled\|tiles\|books\|quick), `grid_class`, `columns`, `items[] {icon, title, subtitle, body[], image, alt, link_label, url \| nil, has_link, tile_icon, book_style, book_class, spot}` |
| `class_list` | `heading`, `style`, `wrap_class`, `empty`, `groups[]` (GroupCardView) |
| `contact_card` | `title`, `has_card`, `has_facts`, `grid_class`, `name`, `address`, `map`, `map_alt`, `directions` (ButtonView \| nil), `phone`, `tel`, `email`, `hours`, `mailing` |
| `cta_band` | `label`, `title`, `body[]`, `buttons[]` |
| `document_list` | `heading`, `items[] {icon, title, description[], button}` |
| `event_list` | `heading`, `style` (list\|cards), `wrap_class`, `empty`, `events[]` (EventCardView + `calendar {weekday, tab_style, tone, all_day, same_day, start, end, has_foot}`) |
| `faq` | `heading`, `style` (accordion\|catechism), `items[] {question, html (raw), number}` |
| `form_handoff`, `login_handoff` | HandoffView |
| `giving_handoff` | `title`, `body[]`, `funds[] {name, description, url \| nil}`, `enabled`, `button`, `notes[]` |
| `group_finder` | `heading`, `empty`, `finder {show_filters, type_chips[] {slug, name}, day_chips[] {value, label}, count_id, rows[] {type, day, card}} \| nil` |
| `hero` | `heading_tag` (h1\|h2), `kicker`, `title`, `lede[]`, `image`, `alt`, `loading`, `fetchpriority`, `buttons[]`, `grid_class`, `chips[] {label, detail, class}`, `art_uid` |
| `leaders_grid` | `heading`, `empty`, `tabbed`, `leaders[]`, `groups[] {label, tab_id, panel_id, label_id, selected, tabindex, leaders[]}` (LeaderCardView) |
| `live_stream` | `heading`, `empty`, `player` (LiveEmbedView \| nil), `countdown` (CountdownView \| nil), `notes[]` |
| `ministry_list` | Same as `class_list`, plus `spot` on each group |
| `mission_partners` | `heading`, `empty`, `partners[] {name, where, since \| nil, body[], image, initials, art}`, `notes[]` |
| `mission_trips` | `heading`, `empty`, `trips[] {name, dates, team, body[], terms, apply (ButtonView \| nil)}`, `notes[]` |
| `order_of_service` | `heading`, `style` (list\|ticket), `wrap_class`, `empty`, `name_tag` (h2\|h3), `count`, `services[] {name, has_at, date, time, lines[] {what, kind, who}}`, `notes[]` |
| `page_hero` | Same as `hero` without `chips`/`art_uid`, plus `spot` |
| `post_list` | `heading`, `style` (list\|cards), `empty`, `posts[]` (PostCardView) |
| `quote` | `style`, `class`, `blockquote_class`, `body[]`, `cite` |
| `rich_text` | `kicker`, `title`, `html` (raw) |
| `schedule_list` | `heading`, `style` (list\|table\|facts), `class`, `items[] {label, detail}`, `notes[]` |
| `sermon_list` | `heading`, `style` (list\|featured\|detail), `show_filters`, `facets[] {name, links[] {label, href}}`, `search {id, action, hidden[]}`, `empty`, `featured` (SermonRowView \| nil), `rest[]`, `sermons[]` |
| `sermon_series_grid` | `heading`, `empty`, `series[] {title, description, image, url, meta, filed, art_class, art_style}` |
| `serve_list` | `heading`, `empty`, `items[]` (ServeCardView), `apply` (ButtonView \| nil) |
| `service_times` | `heading`, `style` (chips\|table\|plan\|glance), `wrap_class`, `has_data`, `empty`, `chips[] {class, time, what}`, `next` (TimeView \| nil), `rows[] {head, what, time}`, `glance_style`, `stops[] {at, time, what}`, `plan {kicker, one_day, date_tag, terms[] {term, time}} \| nil`, `notes[]`, `buttons[]` |
| `split` | `class`, `kicker`, `title`, `html` (raw), `quote[]`, `cite`, `facts[] {label, detail[]}`, `buttons[]`, `image`, `alt`, `caption` |
| `steps` | `heading`, `style` (steps\|timeline), `items[] {label, title, body[], quote[], cite}` |

**Spots**: `bible`, `books`, `calendar`, `church`, `coffee`, `envelope`, `globe`, `hands`, `house`, `kids`, `map`, `mic`, `music`, `people`.
