// `npm test` (node --test test/cli.test.mjs) — standalone tests for `cubits-theme` against
// an in-memory stub of `api/v1/site-manage/theme/*`, `preview-token`, and `settings/publish`.
// Tokens go to a temp CUBITS_CONFIG_DIR, never ~/.config/cubits.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { after, afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  MIN_NODE,
  STATE_FILE,
  TOKEN_FILE,
  VERSION,
  WORKER_FILTERS,
  nodeTooOld,
  retryDelayMs,
  run,
  scanLocal,
  syntaxError,
  validateFiles,
} from '../src/cli.mjs';
import { checkSettingsJson } from '../src/settings-check.mjs';

const TOKEN = '7|theme-token';
const temps = [];

function tempDir(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `cubits-theme-${label}-`));
  temps.push(dir);
  return dir;
}

after(() => {
  for (const dir of temps) fs.rmSync(dir, { recursive: true, force: true });
});

/**
 * In-memory stub of the Cubits design API: `design` is the base design's files, `draft` the
 * church's overlay rows. Writing a file equal to `design` drops the church's row.
 */
function stubApi(designSeed, churchSeed = {}) {
  const design = new Map(Object.entries(designSeed));
  const draft = new Map(Object.entries(churchSeed));
  const requests = [];
  const version = () => {
    if (draft.size === 0) return null;
    const sorted = Object.fromEntries([...draft].sort(([a], [b]) => (a < b ? -1 : 1)));
    return createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  };
  const bodyOf = (p) => (draft.has(p) ? draft.get(p) : design.get(p));
  const statusOf = (p) => (!draft.has(p) ? 'design' : design.has(p) ? 'changed' : 'added');
  const listing = () => ({
    version: version(),
    design: 'classic',
    files: [...new Set([...design.keys(), ...draft.keys()])].sort().map((p) => ({
      path: p,
      size: Buffer.byteLength(bodyOf(p)),
      updated_at: draft.has(p) ? '2026-11-30T12:00:00Z' : null,
      status: statusOf(p),
      differs_from_starter: draft.has(p),
      in_starter: design.has(p),
    })),
  });
  const write = (p, b) => {
    if (design.get(p) === b) draft.delete(p);
    else draft.set(p, b);
  };
  const filesPrefix = '/api/v1/site-manage/theme/files';
  let limited = 0;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw === '' ? null : JSON.parse(raw);
      const url = new URL(req.url, 'http://stub');
      requests.push({ method: req.method, path: url.pathname, body });
      const p = url.pathname;
      const send = (status, payload) => {
        if (p === '/api/v1/site-manage/settings/publish' && body?.scope !== 'design' && status === 200) {
          status = 403;
          payload = { message: 'This token cannot publish settings.', code: 'TOKEN_SCOPE', status: 403 };
        }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (limited > 0 && p.startsWith(`${filesPrefix}/`)) {
        limited--;
        res.writeHead(429, { 'Content-Type': 'text/html', 'Retry-After': '0' });
        return res.end('<html><head><title>429 Too Many Requests</title></head></html>');
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(401, { message: 'Unauthenticated.' });

      if (p === filesPrefix && req.method === 'GET') return send(200, { data: listing(), message: 'Success' });
      if (p === filesPrefix && req.method === 'PATCH') {
        if (!('base_version' in body)) {
          return send(422, { message: 'Send base_version.', code: 'VALIDATION_ERROR', status: 422, errors: { base_version: ['Send base_version.'] } });
        }
        if (body.base_version !== version()) {
          return send(409, {
            message: 'The theme draft changed since you last read it. Pull again and retry.',
            code: 'THEME_DRAFT_CHANGED',
            status: 409,
            errors: { version: version() },
          });
        }
        const big = Object.entries(body.files ?? {}).filter(([, b]) => b.includes('TOO_BIG'));
        if (big.length > 0) {
          return send(422, {
            message: 'The given data was invalid.',
            code: 'VALIDATION_ERROR',
            status: 422,
            errors: { [`files.${big[0][0]}`]: ['A theme file is at most 256 KB.'] },
          });
        }
        for (const [f, b] of Object.entries(body.files ?? {})) write(f, b);
        for (const f of body.delete ?? []) draft.delete(f);
        return send(200, { data: listing(), message: 'Code files saved' });
      }
      if (p.startsWith(`${filesPrefix}/`) && req.method === 'GET') {
        const f = p.slice(filesPrefix.length + 1).split('/').map(decodeURIComponent).join('/');
        if (!draft.has(f) && !design.has(f)) return send(404, { message: 'No code file at that path', code: 'NOT_FOUND', status: 404 });
        return send(200, { data: { path: f, body: bodyOf(f), status: statusOf(f) }, message: 'Success' });
      }
      if (p === '/api/v1/site-manage/theme/start') return send(404, { message: 'Not found', code: 'NOT_FOUND', status: 404 });
      if (p === '/api/v1/site-manage/preview-token' && req.method === 'POST') {
        return send(201, {
          data: { token: 'pv-1', expires_at: '2026-11-30T13:00:00Z', query: '?preview=pv-1', site_url: 'https://example-site.cubits.test' },
          message: 'Preview token created',
        });
      }
      if (p === '/api/v1/site-manage/settings/publish' && req.method === 'POST') return send(200, { data: {}, message: 'Settings published' });
      return send(404, { message: 'Not found', code: 'NOT_FOUND', status: 404 });
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        design,
        draft,
        requests,
        version,
        host: `http://127.0.0.1:${server.address().port}`,
        patches: () => requests.filter((r) => r.method === 'PATCH'),
        limit: (n) => {
          limited = n;
        },
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

const SEED = {
  'layout/theme.liquid': '<html><body>{{ content_for_layout }}</body></html>\n',
  'templates/page.liquid': '<h1>{{ page.title }}</h1>\n{% for s in sections %}{{ s.html | raw }}{% endfor %}\n',
  'snippets/card.liquid': '<a href="{{ href | site_url }}">{{ label }}</a>\n',
  'assets/theme.css': 'body { color: #222; }\n',
  'config/settings.json': JSON.stringify({
    tokens: [{ key: 'color-primary', label: 'Primary', type: 'color', default: '#3355aa' }],
  }, null, 2) + '\n',
};

let api;
let config;
let cwd;
let out;
let err;

function cli(args, extra = {}) {
  return run(args, {
    env: { CUBITS_CONFIG_DIR: config },
    cwd,
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    ...extra,
  });
}

async function loggedInPull(dir = 'site') {
  assert.equal(await cli(['login', api.host, `--token=${TOKEN}`]), 0, err.join('\n'));
  assert.equal(await cli(['pull', api.host, dir]), 0, err.join('\n'));
  return path.join(cwd, dir);
}

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
};

beforeEach(async () => {
  api = await stubApi(SEED);
  config = tempDir('config');
  cwd = tempDir('cwd');
  out = [];
  err = [];
});

afterEach(async () => {
  await api.close();
});

test('login stores the token in a 0600 file under CUBITS_CONFIG_DIR and uses customer-facing errors', async () => {
  assert.equal(await cli(['login', api.host, '--token=wrong']), 1);
  assert.match(err.join('\n'), /expired or been revoked/);
  assert.match(err.join('\n'), /Website → Design → Edit code/);
  assert.doesNotMatch(err.join('\n'), /php artisan/);
  assert.equal(fs.existsSync(path.join(config, TOKEN_FILE)), false, 'a refused token is not stored');

  assert.equal(await cli(['login', api.host, `--token=${TOKEN}`]), 0, err.join('\n'));
  const file = path.join(config, TOKEN_FILE);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).tokens, { [api.host]: TOKEN });
});

test('login takes the token from CUBITS_THEME_TOKEN, keeping it out of argv', async () => {
  const notTty = Readable.from([]);
  assert.equal(await cli(['login', api.host], { env: { CUBITS_CONFIG_DIR: config, CUBITS_THEME_TOKEN: ` ${TOKEN}\n` }, stdin: notTty }), 0, err.join('\n'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config, TOKEN_FILE), 'utf8')).tokens, { [api.host]: TOKEN });
});

test('login --token-stdin reads the token piped in', async () => {
  assert.equal(await cli(['login', api.host, '--token-stdin'], { stdin: Readable.from([`${TOKEN}\n`]) }), 0, err.join('\n'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(config, TOKEN_FILE), 'utf8')).tokens, { [api.host]: TOKEN });
  const env = { CUBITS_CONFIG_DIR: config, CUBITS_THEME_TOKEN: 'wrong' };
  assert.equal(await cli(['login', api.host, `--token=${TOKEN}`], { env }), 0, err.join('\n'));
});

test('login with no token anywhere (stdin not a terminal) says how to give one', async () => {
  assert.equal(await cli(['login', api.host], { stdin: Readable.from([]) }), 2);
  assert.match(err.join('\n'), /--token-stdin/);
  assert.match(err.join('\n'), /CUBITS_THEME_TOKEN/);
  assert.equal(await cli(['login', api.host, '--token-stdin'], { stdin: Readable.from(['  \n']) }), 2);
  assert.equal(fs.existsSync(path.join(config, TOKEN_FILE)), false);
});

test('a real host is https only; plain http is for local hosts', async () => {
  assert.equal(await cli(['login', 'http://example.cubits.org', `--token=${TOKEN}`]), 2);
  assert.match(err.join('\n'), /must be reached over https/);
});

test('pull writes the files and base_version, and supports re-pull without repeating host', async () => {
  const dir = await loggedInPull();
  for (const [p, body] of Object.entries(SEED)) assert.equal(fs.readFileSync(path.join(dir, p), 'utf8'), body);
  const state = JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'));
  assert.equal(state.host, api.host);
  assert.equal(state.base_version, api.version());
  assert.deepEqual(Object.keys(state.files).sort(), Object.keys(SEED).sort());

  // Re-pull inside the folder with no args reuses state.host.
  api.draft.set('assets/theme.css', 'body { color: #111; }\n');
  assert.equal(await cli(['pull'], { cwd: dir }), 0, err.join('\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'assets/theme.css'), 'utf8'), 'body { color: #111; }\n');

  // Re-pull passing only the folder path also reuses state.host.
  api.draft.set('assets/theme.css', 'body { color: #333; }\n');
  assert.equal(await cli(['pull', 'site']), 0, err.join('\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'assets/theme.css'), 'utf8'), 'body { color: #333; }\n');
});

test('pull writes CONTRACT.md, AGENTS.md, CLAUDE.md, and GEMINI.md without affecting sync or overwriting custom agent notes', async () => {
  const dir = await loggedInPull();
  const bundledContract = fs.readFileSync(fileURLToPath(new URL('../CONTRACT.md', import.meta.url)), 'utf8');
  const bundledAgents = fs.readFileSync(fileURLToPath(new URL('../AGENTS.md', import.meta.url)), 'utf8');
  assert.equal(fs.readFileSync(path.join(dir, 'CONTRACT.md'), 'utf8'), bundledContract);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), bundledAgents);
  assert.match(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /AGENTS\.md.*CONTRACT\.md/);
  assert.match(fs.readFileSync(path.join(dir, 'GEMINI.md'), 'utf8'), /AGENTS\.md.*CONTRACT\.md/);

  // Root markdown files do not dirty status, check, or push.
  out.length = 0;
  err.length = 0;
  assert.equal(await cli(['status', 'site']), 0);
  assert.match(out.join('\n'), /Clean: no unpushed local changes/);
  assert.equal(err.length, 0);
  assert.equal(await cli(['check', 'site']), 0);
  assert.equal(await cli(['push', 'site']), 0);
  assert.equal(api.patches().length, 0);

  // Subsequent pull refreshes CONTRACT.md but preserves user edits in AGENTS.md, CLAUDE.md, and GEMINI.md.
  fs.writeFileSync(path.join(dir, 'CONTRACT.md'), 'stale\n');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Our church brand notes\n');
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Custom Claude note\n');
  fs.writeFileSync(path.join(dir, 'GEMINI.md'), '# Custom Gemini note\n');
  assert.equal(await cli(['pull', 'site']), 0, err.join('\n'));
  assert.equal(fs.readFileSync(path.join(dir, 'CONTRACT.md'), 'utf8'), bundledContract);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), '# Our church brand notes\n');
  assert.equal(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), '# Custom Claude note\n');
  assert.equal(fs.readFileSync(path.join(dir, 'GEMINI.md'), 'utf8'), '# Custom Gemini note\n');
});

test('pull writes the design and the church files and records which are the church\'s', async () => {
  await api.close();
  const church = { 'assets/theme.css': 'body { color: purple; }\n', 'snippets/extra.liquid': '<i>{{ x }}</i>\n' };
  api = await stubApi(SEED, church);
  const dir = await loggedInPull();
  assert.equal(fs.readFileSync(path.join(dir, 'assets/theme.css'), 'utf8'), church['assets/theme.css']);
  assert.equal(fs.readFileSync(path.join(dir, 'snippets/extra.liquid'), 'utf8'), church['snippets/extra.liquid']);
  for (const p of ['layout/theme.liquid', 'templates/page.liquid', 'snippets/card.liquid']) {
    assert.equal(fs.readFileSync(path.join(dir, p), 'utf8'), SEED[p]);
  }
  const state = JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'));
  assert.deepEqual(state.church, ['assets/theme.css', 'snippets/extra.liquid']);
  assert.equal(Object.keys(state.files).length, 6);
  assert.equal(state.base_version, api.version());
  assert.match(out.at(-1), /2 are your church's code changes/);
  assert.equal(await cli(['push', 'site']), 0, err.join('\n'));
  assert.equal(api.patches().length, 0);
});

test('pull waits out a 429 rate limit and sends the refused reads again', async () => {
  assert.equal(await cli(['login', api.host, `--token=${TOKEN}`]), 0, err.join('\n'));
  api.limit(6);
  assert.equal(await cli(['pull', api.host, 'site']), 0, err.join('\n'));
  for (const [p, body] of Object.entries(SEED)) assert.equal(fs.readFileSync(path.join(cwd, 'site', p), 'utf8'), body);
});

test('a 429 that outlasts the retries says to wait and run it again', async () => {
  assert.equal(await cli(['login', api.host, `--token=${TOKEN}`]), 0, err.join('\n'));
  api.limit(1000);
  assert.equal(await cli(['pull', api.host, 'site']), 1);
  assert.match(err.join('\n'), /limiting how fast it answers \(429\).*Wait a minute/);
});

test('retryDelayMs follows Retry-After, else doubles from 1 s, never past 30 s', () => {
  assert.equal(retryDelayMs('0', 3), 0);
  assert.equal(retryDelayMs('2', 0), 2000);
  assert.equal(retryDelayMs(null, 0), 1000);
  assert.equal(retryDelayMs(null, 3), 8000);
  assert.equal(retryDelayMs('Wed, 21 Oct 2026 07:28:00 GMT', 1), 2000);
  assert.equal(retryDelayMs('600', 0), 30_000);
});

test('pull refuses to overwrite unpushed edits without --force', async () => {
  const dir = await loggedInPull();
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'body { color: red; }\n');
  assert.equal(await cli(['pull', api.host, 'site']), 1);
  assert.match(err.join('\n'), /assets\/theme\.css/);
  assert.equal(await cli(['pull', api.host, 'site', '--force']), 0);
  assert.equal(fs.readFileSync(path.join(dir, 'assets/theme.css'), 'utf8'), SEED['assets/theme.css']);
});

test('status reports clean state, local modifications, additions, and deleted church overrides', async () => {
  await api.close();
  api = await stubApi(SEED, { 'snippets/extra.liquid': '<i>{{ x }}</i>\n' });
  const dir = await loggedInPull();
  out.length = 0;

  assert.equal(await cli(['status', 'site']), 0, err.join('\n'));
  assert.match(out.join('\n'), /Clean: no unpushed local changes/);
  assert.match(out.join('\n'), /Church overrides: snippets\/extra\.liquid/);

  out.length = 0;
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'body { color: green; }\n');
  fs.writeFileSync(path.join(dir, 'snippets/new.liquid'), '<b>hi</b>\n');
  fs.unlinkSync(path.join(dir, 'snippets/extra.liquid'));
  assert.equal(await cli(['status', 'site']), 0, err.join('\n'));
  const text = out.join('\n');
  assert.match(text, /modified: assets\/theme\.css/);
  assert.match(text, /added:\s+snippets\/new\.liquid/);
  assert.match(text, /deleted:\s+snippets\/extra\.liquid.*--mirror/);
});

test('check validates all Liquid files and config/settings.json locally without network', async () => {
  const dir = await loggedInPull();
  const requestsBefore = api.requests.length;
  out.length = 0;
  assert.equal(await cli(['check', 'site']), 0, err.join('\n'));
  assert.match(out.join('\n'), /OK: checked 5 files/);
  assert.equal(api.requests.length, requestsBefore);

  // Two broken Liquid files and a schema warning in settings.json: check reports all of them.
  out.length = 0;
  err.length = 0;
  fs.writeFileSync(path.join(dir, 'templates/page.liquid'), '{% if a %}open\n');
  fs.writeFileSync(path.join(dir, 'snippets/card.liquid'), '{{ x | bad_filter }}\n');
  fs.writeFileSync(path.join(dir, 'config/settings.json'), JSON.stringify({
    tokens: [{ key: 'color-primary', label: 'Primary', type: 'color', default: 'not-a-hex' }],
  }, null, 2));
  assert.equal(await cli(['check', 'site']), 1);
  const stderr = err.join('\n');
  assert.match(stderr, /Error: snippets\/card\.liquid line 1: undefined filter: bad_filter/);
  assert.match(stderr, /Error: templates\/page\.liquid line 1: tag \{% if a %\} not closed/);
  assert.match(stderr, /Warning: config\/settings\.json line \d+: Token "color-primary" is ignored/);
  assert.equal(api.requests.length, requestsBefore);
});

test('checkSettingsJson catches schema issues matching the browser editor', () => {
  assert.deepEqual(checkSettingsJson('{"tokens":[{"key":"color-a","type":"color","default":"#112233"}]}'), {
    parseError: null,
    warnings: [],
  });
  assert.match(checkSettingsJson('{bad').parseError, /not valid JSON/);
  assert.match(checkSettingsJson('{"other":[]}').warnings[0].message, /"tokens" list/);
  assert.match(
    checkSettingsJson('{"tokens":[{"key":"font-a","type":"color","default":"#112233"}]}').warnings[0].message,
    /only a font token's key starts with font-/,
  );
  assert.match(
    checkSettingsJson('{"tokens":[{"key":"heading","type":"font","default":"Lora","options":["Lora"]}]}').warnings[0].message,
    /a font token's key starts with font-/,
  );
  assert.match(
    checkSettingsJson('{"tokens":[{"key":"font-body","type":"font","default":"Inter","options":["Lora"]}]}').warnings[0].message,
    /default must be one of its options/,
  );
  assert.match(
    checkSettingsJson('{"tokens":[{"key":"r","type":"size","default":"10em"}]}').warnings[0].message,
    /px or rem/,
  );
  const dup = checkSettingsJson('{"tokens":[{"key":"a","type":"size","default":"4px"},{"key":"a","type":"size","default":"8px"}]}');
  assert.match(dup.warnings[0].message, /first token with this key wins/);
});

test('push upserts the changed files with base_version', async () => {
  const dir = await loggedInPull();
  const pulled = api.version();
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'body { color: navy; }\n');
  fs.mkdirSync(path.join(dir, 'sections'));
  fs.writeFileSync(path.join(dir, 'sections/hero.liquid'), '<section>{{ section.view.title }}</section>\n');

  assert.equal(await cli(['push', 'site']), 0, err.join('\n'));
  const [patch] = api.patches();
  assert.equal(api.patches().length, 1);
  assert.equal(patch.body.base_version, pulled);
  assert.deepEqual(patch.body.files, {
    'assets/theme.css': 'body { color: navy; }\n',
    'sections/hero.liquid': '<section>{{ section.view.title }}</section>\n',
  });
  assert.deepEqual(patch.body.delete, []);
  assert.equal(api.draft.get('assets/theme.css'), 'body { color: navy; }\n');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8')).base_version, api.version());

  // Nothing changed since: no request.
  assert.equal(await cli(['push', 'site']), 0);
  assert.equal(api.patches().length, 1);
  assert.match(out.at(-1), /Nothing to push/);
});

test('push warns on config/settings.json schema issues without blocking valid JSON', async () => {
  const dir = await loggedInPull();
  fs.writeFileSync(path.join(dir, 'config/settings.json'), JSON.stringify({
    tokens: [{ key: 'color-primary', label: 'Primary', type: 'color', default: 'blue' }],
  }));
  assert.equal(await cli(['push', 'site']), 0);
  assert.match(err.join('\n'), /Warning: config\/settings\.json/);
  assert.equal(api.patches().length, 1);
});

test('push --mirror removes only the church\'s files the folder lacks; a plain push does not', async () => {
  await api.close();
  api = await stubApi(SEED, { 'snippets/extra.liquid': '<i>{{ x }}</i>\n' });
  const dir = await loggedInPull();
  fs.unlinkSync(path.join(dir, 'snippets/extra.liquid'));
  fs.unlinkSync(path.join(dir, 'snippets/card.liquid'));
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'body {}\n');

  assert.equal(await cli(['push', 'site']), 0, err.join('\n'));
  assert.deepEqual(api.patches()[0].body.delete, []);
  assert.ok(api.draft.has('snippets/extra.liquid'));

  assert.equal(await cli(['push', 'site', '--mirror']), 0, err.join('\n'));
  const mirror = api.patches()[1];
  assert.deepEqual(mirror.body.delete, ['snippets/extra.liquid']);
  assert.deepEqual(mirror.body.files, {});
  assert.equal(api.draft.has('snippets/extra.liquid'), false);
});

test('push reports a file the server dropped because it equals the design', async () => {
  await api.close();
  api = await stubApi(SEED, { 'assets/theme.css': 'body { color: purple; }\n' });
  const dir = await loggedInPull();
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), SEED['assets/theme.css']);
  fs.writeFileSync(path.join(dir, 'snippets/card.liquid'), '<a class="x" href="{{ href | site_url }}">{{ label }}</a>\n');

  assert.equal(await cli(['push', 'site']), 0, err.join('\n'));
  assert.equal(api.patches().length, 1);
  assert.deepEqual(Object.keys(api.patches()[0].body.files).sort(), ['assets/theme.css', 'snippets/card.liquid']);
  assert.ok(out.some((l) => l.startsWith('Pushed to') && l.includes('saved snippets/card.liquid') && !l.includes('assets/theme.css')), out.join('\n'));
  assert.ok(out.includes("assets/theme.css equals the design's copy, so the server dropped it from your church's code changes."), out.join('\n'));
  assert.equal(api.draft.has('assets/theme.css'), false);
  const state = JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'));
  assert.deepEqual(state.church, ['snippets/card.liquid']);
  assert.equal(state.base_version, api.version());
});

test('a 409 THEME_DRAFT_CHANGED is reported as "pull again"', async () => {
  const dir = await loggedInPull();
  api.draft.set('assets/theme.css', 'someone else saved this\n');
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'mine\n');

  assert.equal(await cli(['push', 'site']), 1);
  const message = err.join('\n');
  assert.match(message, /changed since your last pull/);
  assert.match(message, /Pull again/);
  assert.match(message, new RegExp(`now ${api.version().slice(0, 12)}`));
  assert.equal(api.draft.get('assets/theme.css'), 'someone else saved this\n');
});

test('a 422 prints the server errors; an invalid path is skipped locally', async () => {
  const dir = await loggedInPull();
  fs.writeFileSync(path.join(dir, 'assets/Logo.png'), 'x');
  assert.equal(await cli(['push', 'site']), 0);
  assert.match(err.join('\n'), /Skipped assets\/Logo\.png: not a valid design code path/);
  assert.equal(api.patches().length, 0);

  fs.writeFileSync(path.join(dir, 'assets/theme.css'), '/* TOO_BIG */\n');
  assert.equal(await cli(['push', 'site']), 1);
  assert.match(err.join('\n'), /The given data was invalid\.\n {2}files\.assets\/theme\.css: A theme file is at most 256 KB\./);
});

test('an older Node is refused in one plain sentence, before any command runs', async () => {
  assert.equal(nodeTooOld('20.11.1'), 'The design tool needs Node 20.12 or newer. This is Node 20.11.1.');
  assert.equal(nodeTooOld('18.20.0'), 'The design tool needs Node 20.12 or newer. This is Node 18.20.0.');
  assert.equal(nodeTooOld('20.12.0'), null);
  assert.equal(nodeTooOld('22.0.0'), null);
  assert.equal(nodeTooOld(), null);
  assert.equal(await cli(['push', 'site'], { nodeVersion: '20.11.1' }), 1);
  assert.deepEqual(err, ['The design tool needs Node 20.12 or newer. This is Node 20.11.1.']);
  assert.equal(api.requests.length, 0);
  const pkg = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../package.json'), 'utf8'));
  assert.equal(pkg.engines.node, `>=${MIN_NODE.join('.')}`);
});

test('a symbolic link is never read: push and watch name it as skipped', async () => {
  const dir = await loggedInPull();
  const outside = path.join(tempDir('outside'), 'secret.css');
  fs.writeFileSync(outside, 'body { color: red; }\n');
  fs.symlinkSync(outside, path.join(dir, 'assets/linked.css'));
  fs.symlinkSync(path.dirname(outside), path.join(dir, 'snippets/linked-folder'));
  assert.deepEqual(scanLocal(dir).symlinks, ['assets/linked.css', 'snippets/linked-folder']);
  assert.equal(scanLocal(dir).files.has('assets/linked.css'), false);

  const linkedTheme = tempDir('linked-theme');
  fs.symlinkSync(path.dirname(outside), path.join(linkedTheme, 'assets'));
  assert.deepEqual(scanLocal(linkedTheme).symlinks, ['assets']);
  assert.equal(scanLocal(linkedTheme).files.size, 0);

  assert.equal(await cli(['push', 'site']), 0, err.join('\n'));
  assert.ok(err.includes('Skipped assets/linked.css: a symbolic link. Copy the file into the design folder to upload it.'));
  assert.ok(err.includes('Skipped snippets/linked-folder: a symbolic link. Copy the file into the design folder to upload it.'));
  assert.equal(api.patches().length, 0);

  err.length = 0;
  const controller = new AbortController();
  const watching = cli(['watch', 'site'], { signal: controller.signal });
  await until(() => out.some((l) => l.startsWith('Watching')));
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'body { color: #333; }\n');
  await until(() => api.patches().length === 1);
  controller.abort();
  assert.equal(await watching, 0);
  assert.equal(err.filter((l) => l.startsWith('Skipped assets/linked.css')).length, 1);
  assert.deepEqual(Object.keys(api.patches()[0].body.files), ['assets/theme.css']);
});

test('a syntax error blocks the push, naming the file and line', async () => {
  const dir = await loggedInPull();
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'body { color: teal; }\n');
  fs.writeFileSync(path.join(dir, 'templates/page.liquid'), '<h1>{{ page.title }}</h1>\n\n{% if page.lead %}\n<p>lead</p>\n');

  assert.equal(await cli(['push', 'site']), 1);
  assert.match(err.join('\n'), /Not pushed: templates\/page\.liquid line 3: tag \{% if page\.lead %\} not closed/);
  assert.equal(api.patches().length, 0, 'nothing is sent, not even the valid CSS');
});

test('the syntax check accepts Cubits filters and refuses unknown ones (strictFilters)', () => {
  const uses = WORKER_FILTERS.map((f) => `{{ x | ${f} }}`).join('') + '{{ y | raw }}{% render "card" %}';
  assert.equal(syntaxError(new Map([['templates/page.liquid', uses]])), null);
  assert.match(syntaxError(new Map([['snippets/a.liquid', 'ok\n{{ x | nope }}']])), /^snippets\/a\.liquid line 2: undefined filter: nope$/);
  assert.match(syntaxError(new Map([['config/settings.json', '{ "a": ']])), /^config\/settings\.json: not valid JSON/);
  assert.equal(validateFiles(new Map([['templates/page.liquid', uses]])).errors.length, 0);
});

test('preview mints a preview URL, supports --url-only, and warns on unpushed edits', async () => {
  const dir = await loggedInPull();
  out.length = 0;
  assert.equal(await cli(['preview', dir]), 0, err.join('\n'));
  assert.deepEqual(out, ['Preview: https://example-site.cubits.test/?preview=pv-1 (until 2026-11-30T13:00:00Z)']);
  assert.deepEqual(err, []);

  out.length = 0;
  fs.writeFileSync(path.join(dir, 'assets/theme.css'), 'body { color: orange; }\n');
  assert.equal(await cli(['preview', dir, '--url-only']), 0);
  assert.deepEqual(out, ['https://example-site.cubits.test/?preview=pv-1']);
  assert.match(err.join('\n'), /Not pushed yet, so not in this preview: assets\/theme\.css/);
});

test('watch prints the preview link once and pushes exactly the one changed file', async () => {
  const dir = await loggedInPull();
  const controller = new AbortController();
  const watching = cli(['watch', 'site'], { signal: controller.signal });
  await until(() => out.some((l) => l.startsWith('Watching')));
  assert.equal(out.filter((l) => l.startsWith('Preview: ')).length, 1);
  assert.ok(out.includes('Preview: https://example-site.cubits.test/?preview=pv-1 (until 2026-11-30T13:00:00Z)'));

  const base = api.version();
  fs.writeFileSync(path.join(dir, 'snippets/card.liquid'), '<a class="card" href="{{ href | site_url }}">{{ label }}</a>\n');
  await until(() => api.patches().length === 1);
  await new Promise((r) => setTimeout(r, 700));
  controller.abort();
  assert.equal(await watching, 0);

  assert.equal(api.patches().length, 1);
  const [patch] = api.patches();
  assert.equal(patch.body.base_version, base);
  assert.deepEqual(Object.keys(patch.body.files), ['snippets/card.liquid']);
  assert.equal(api.requests.filter((r) => r.path.endsWith('/preview-token')).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8')).base_version, api.version());
});

test('start says where design is changed, exits non-zero and calls nothing', async () => {
  await loggedInPull();
  const before = api.requests.length;
  assert.equal(await cli(['start', 'site', '--starter=classic', '--replace']), 1);
  assert.deepEqual(err, ['Change design on Website → Design']);
  assert.equal(await cli(['start']), 1);
  assert.equal(api.requests.length, before, 'no request was sent');
  assert.equal(api.requests.some((r) => r.path.endsWith('/theme/start')), false);
});

test('help and version are customer-facing and list all commands', async () => {
  assert.equal(await cli(['--version']), 0);
  assert.deepEqual(out, [VERSION]);

  out.length = 0;
  assert.equal(await cli(['--help']), 0);
  const help = out.join('\n');
  assert.match(help, /Usage: cubits-theme <command>/);
  assert.doesNotMatch(help, /php artisan|npm run theme|starter|^\s+start /im);
  assert.match(help, /status \[dir\]/);
  assert.match(help, /check \[dir\]/);
  assert.match(help, /preview \[dir\]/);
  assert.match(help, /publish \[dir\] \[--host=<host>\]\s+publish the design/);
  assert.match(help, /Website → Design/);
});

test('publish sends scope: design', async () => {
  const dir = await loggedInPull();
  assert.equal(await cli(['publish', dir]), 0, err.join('\n'));
  const call = api.requests.find((r) => r.method === 'POST' && r.path === '/api/v1/site-manage/settings/publish');
  assert.deepEqual(call.body, { scope: 'design' });
  assert.match(out.at(-1), /Published the design on/);
});
