// Cubits website design CLI (`cubits-theme`).
// A church's website design is a set of Liquid, CSS, JS and config files; the church's own changes
// live in Cubits (`api/v1/site-manage/theme/*`) as an overlay on the design's copies. This tool
// syncs a local folder with the design so you (or a coding agent) can edit, check, preview, and
// publish from the command line.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Liquid } from 'liquidjs';
import { checkSettingsJson } from './settings-check.mjs';

const PKG_DIR = fileURLToPath(new URL('..', import.meta.url));
export const VERSION = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8')).version;

const AGENT_POINTER_MD = `# Cubits Website Design\n\nRead [AGENTS.md](AGENTS.md) and [CONTRACT.md](CONTRACT.md) before editing this design.\n`;

/**
 * Writes local-only reference docs into a pulled design folder so editors and AI agents find them
 * automatically. `CONTRACT.md` stays fresh on every pull; `AGENTS.md`, `CLAUDE.md`, and
 * `GEMINI.md` are created only if missing so church-specific notes are never overwritten. Root
 * files are never uploaded.
 */
function writeWorkspaceDocs(dir) {
  const contractSrc = path.join(PKG_DIR, 'CONTRACT.md');
  if (fs.existsSync(contractSrc)) {
    fs.copyFileSync(contractSrc, path.join(dir, 'CONTRACT.md'));
  }
  const agentsDest = path.join(dir, 'AGENTS.md');
  const agentsSrc = path.join(PKG_DIR, 'AGENTS.md');
  if (!fs.existsSync(agentsDest) && fs.existsSync(agentsSrc)) {
    fs.copyFileSync(agentsSrc, agentsDest);
  }
  for (const name of ['CLAUDE.md', 'GEMINI.md']) {
    const dest = path.join(dir, name);
    if (!fs.existsSync(dest)) fs.writeFileSync(dest, AGENT_POINTER_MD);
  }
}

/** The only paths a design's code may hold. */
export const THEME_PATH =
  /^(?:layout\/theme\.liquid|(?:templates|sections|snippets)\/[a-z0-9][a-z0-9_-]*\.liquid|assets\/[a-z0-9][a-z0-9_-]*\.(?:css|js)|config\/settings\.json)$/;
const THEME_DIRS = ['layout', 'templates', 'sections', 'snippets', 'assets', 'config'];

/** The custom Cubits Liquid filters registered by the site renderer; `raw` is liquidjs's own. */
export const WORKER_FILTERS = ['asset_url', 'site_url', 'date_local', 'handoff_url', 'icon'];
export const PARSE_LIMIT = 1_000_000;
export const MEMORY_LIMIT = 50_000_000;

export const STATE_FILE = '.cubits-theme.json';
export const TOKEN_FILE = 'theme.json';
const DEBOUNCE_MS = 300;
const PULL_CONCURRENCY = 8;

/** A refusal the tool explains itself; `code` is the exit status. */
class CliError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.exitCode = code;
  }
}

/** A non-2xx answer from the API, in the standard error envelope. */
class ApiError extends Error {
  constructor(origin, status, json) {
    super(json?.message ?? `HTTP ${status}`);
    this.origin = origin;
    this.status = status;
    this.code = json?.code ?? null;
    this.errors = json?.errors ?? null;
  }
}

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const short = (version) => (version ? String(version).slice(0, 12) : 'empty');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// ── Hosts and tokens ────────────────────────────────────────────────────────────────────

function isLocalHostname(name) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(name) || name.endsWith('.test') || name.endsWith('.localhost');
}

/** The API origin of an app host: `https://<host>`, or a given http(s) origin for local hosts. */
export function originOf(host) {
  const raw = String(host ?? '').trim();
  if (raw === '') throw new CliError('Name the church app host, e.g. example.cubits.org.', 2);
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    throw new CliError(`"${raw}" is not a host name.`, 2);
  }
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '') {
    throw new CliError(`Give the host alone (like example.cubits.org), not "${raw}".`, 2);
  }
  if (url.protocol === 'http:' && !isLocalHostname(url.hostname)) {
    throw new CliError(`${url.host} must be reached over https; plain http is only for localhost and *.test hosts.`, 2);
  }
  return url.origin;
}

function configDir(env) {
  return env.CUBITS_CONFIG_DIR || path.join(os.homedir(), '.config', 'cubits');
}

function readTokens(env) {
  const file = path.join(configDir(env), TOKEN_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    return json && typeof json.tokens === 'object' && json.tokens !== null ? json.tokens : {};
  } catch {
    throw new CliError(`${file} is not valid JSON; fix it or run login again after moving it aside.`);
  }
}

/** Stores `token` for `origin`; the file is 0600 and its folder 0700. Returns the file path. */
function writeToken(env, origin, token) {
  const dir = configDir(env);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, TOKEN_FILE);
  const tokens = { ...readTokens(env), [origin]: token };
  fs.writeFileSync(file, `${JSON.stringify({ tokens }, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600); // `mode` applies only when the file is created
  return file;
}

function tokenFor(env, origin, host) {
  const token = readTokens(env)[origin];
  if (typeof token !== 'string' || token === '') {
    throw new CliError(
      `No token for ${origin}. Create one on Website → Design → Edit code in Cubits, ` +
        `then run \`cubits-theme login ${host}\` and paste it.`,
    );
  }
  return token;
}

// ── The API ─────────────────────────────────────────────────────────────────────────────

/** How long one API call may take, answer included. */
export const FETCH_TIMEOUT_MS = 30_000;

/** How many times one call is sent again after a 429, and the longest single wait. */
export const RATE_LIMIT_RETRIES = 5;
const RATE_LIMIT_MAX_WAIT_MS = 30_000;

/** The wait before retry `attempt` (0-based): Retry-After in seconds when sent, else 1 s doubling. */
export function retryDelayMs(retryAfter, attempt) {
  const seconds = Number.parseInt(String(retryAfter ?? ''), 10);
  const ms = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 1000 * 2 ** attempt;
  return Math.min(ms, RATE_LIMIT_MAX_WAIT_MS);
}

/** A request function for one origin: resolves to the envelope's `data`, throws ApiError. */
function connect(origin, token) {
  const base = `${origin}/api/v1/`;
  return async function request(method, route, body) {
    const tooSlow = () =>
      new CliError(`${origin} did not answer ${method} ${route} within ${FETCH_TIMEOUT_MS / 1000} s. Check the host and your connection, then try again.`);
    let res;
    let text;
    // A 429 is a rate limit (pull reads one file per request). The server refuses before running
    // the request, so retrying is safe: wait as Retry-After says, else 1, 2, 4, 8, 16 s.
    for (let attempt = 0; ; attempt++) {
      const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
      const timedOut = (e) => e?.name === 'TimeoutError' || (e?.name === 'AbortError' && signal.aborted);
      try {
        res = await fetch(base + route, {
          method,
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal,
        });
        text = await res.text();
      } catch (e) {
        if (timedOut(e)) throw tooSlow();
        throw new CliError(`Could not reach ${origin}: ${e?.cause?.message ?? e?.message ?? e}`);
      }
      if (res.status !== 429 || attempt >= RATE_LIMIT_RETRIES) break;
      await new Promise((r) => setTimeout(r, retryDelayMs(res.headers.get('retry-after'), attempt)));
    }
    let json = null;
    try {
      json = text === '' ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    if (!res.ok) throw new ApiError(origin, res.status, json);
    return json?.data ?? null;
  };
}

const filesRoute = (p) => `site-manage/theme/files/${p.split('/').map(encodeURIComponent).join('/')}`;

/** What to tell the person about an API refusal. */
export function explain(err) {
  if (!(err instanceof ApiError)) return err?.message ?? String(err);
  const { origin, status, code, errors, message } = err;
  if (status === 401) {
    return (
      `${origin} refused the token: it has expired or been revoked. Create a new one on ` +
      'Website → Design → Edit code in Cubits, then run `cubits-theme login` again.'
    );
  }
  if (status === 403 && code === 'TOKEN_SCOPE') {
    return `This token only reaches the design's code and publishing the design, and this call is outside them (${message}). Restoring an earlier design is done on Website → Design → Design history.`;
  }
  if (status === 403) {
    return (
      'Your account lacks the permission for this: code files need website_theme.manage, and ' +
      `publishing or a preview link need website.manage. (${message})`
    );
  }
  if (status === 409 && code === 'THEME_DRAFT_CHANGED') {
    const now = errors && typeof errors === 'object' && 'version' in errors ? ` (it is now ${short(errors.version)})` : '';
    return (
      `Your church's code changes on ${origin} changed since your last pull${now}, so nothing was saved. ` +
      'Pull again (set your edits aside first: pull --force overwrites local copies), reapply them, and push.'
    );
  }
  if (status === 429) {
    return `${origin} is limiting how fast it answers (429), and still was after ${RATE_LIMIT_RETRIES} waits. Wait a minute, then run the command again.`;
  }
  if (status === 422) {
    const lines = [message || 'The server refused the files.'];
    for (const [key, value] of Object.entries(errors ?? {})) lines.push(`  ${key}: ${[].concat(value).join(' ')}`);
    return lines.join('\n');
  }
  return `${origin} answered ${status}${code ? ` ${code}` : ''}: ${message}`;
}

// ── Local folder ────────────────────────────────────────────────────────────────────────

/**
 * The code files under `dir`: `files` (path ⇒ text, sorted), `skipped` (files under a design
 * folder whose path THEME_PATH does not allow), `symlinks` (symbolic links, to a file or a folder:
 * never read, so a link cannot upload a file from outside the design folder) and `invalid`
 * (not UTF-8). Dotfiles are ignored.
 */
export function scanLocal(dir) {
  const found = [];
  const skipped = [];
  const symlinks = [];
  const invalid = [];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const top of THEME_DIRS) {
    const root = path.join(dir, top);
    if (!fs.existsSync(root)) continue;
    // A design folder that is itself a link: readdir would follow it.
    if (fs.lstatSync(root).isSymbolicLink()) {
      symlinks.push(top);
      continue;
    }
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      // `path` is the older name of `parentPath` (Node 21.0 to 21.3 have only it).
      const abs = path.join(entry.parentPath ?? entry.path, entry.name);
      const rel = path.relative(dir, abs).split(path.sep).join('/');
      if (entry.isSymbolicLink()) {
        symlinks.push(rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!THEME_PATH.test(rel)) {
        skipped.push(rel);
        continue;
      }
      try {
        found.push([rel, decoder.decode(fs.readFileSync(abs))]);
      } catch {
        invalid.push(rel);
      }
    }
  }
  found.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return { files: new Map(found), skipped: skipped.sort(), symlinks: symlinks.sort(), invalid: invalid.sort() };
}

/** What push and watch say about a symbolic link they did not upload. */
const symlinkNote = (p) => `Skipped ${p}: a symbolic link. Copy the file into the design folder to upload it.`;

/** `[major, minor]` of the oldest Node the tool runs on (`engines` in package.json). */
export const MIN_NODE = [20, 12];

/** Null when this Node can run the tool, else the sentence to print. */
export function nodeTooOld(version = process.versions.node) {
  const [major, minor] = String(version).split('.').map((n) => Number.parseInt(n, 10));
  const ok = major > MIN_NODE[0] || (major === MIN_NODE[0] && minor >= MIN_NODE[1]);
  return ok ? null : `The design tool needs Node ${MIN_NODE.join('.')} or newer. This is Node ${version}.`;
}

function readState(dir) {
  const file = path.join(dir, STATE_FILE);
  if (!fs.existsSync(file)) return null;
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof state?.host !== 'string') throw new Error('no host');
    // `files`: path ⇒ hash of the body last pulled or pushed; `church`: the paths that are the
    // church's own code (status changed or added), the rest being the design's copies.
    return {
      host: state.host,
      base_version: state.base_version ?? null,
      files: state.files ?? {},
      church: Array.isArray(state.church) ? state.church : [],
    };
  } catch {
    throw new CliError(`${file} is damaged; pull again with --force.`);
  }
}

function writeState(dir, state) {
  fs.writeFileSync(path.join(dir, STATE_FILE), `${JSON.stringify(state, null, 2)}\n`);
}

function requireState(dir) {
  const state = readState(dir);
  if (state === null) throw new CliError(`${dir} has no ${STATE_FILE}; pull a design into it first.`);
  return state;
}

/** Local code files that differ from the last pull or push (new or edited). */
function unsynced(files, state) {
  return [...files].filter(([p, body]) => state.files[p] !== sha(body)).map(([p]) => p);
}

// ── Liquid & settings validation ────────────────────────────────────────────────────────

/** A parser with the site renderer's options; the Cubits filters exist so strictFilters holds. */
function syntaxChecker() {
  const liquid = new Liquid({
    extname: '.liquid',
    outputEscape: 'escape',
    strictFilters: true,
    ownPropertyOnly: true,
    parseLimit: PARSE_LIMIT,
    memoryLimit: MEMORY_LIMIT,
  });
  for (const name of WORKER_FILTERS) liquid.registerFilter(name, (v) => v);
  return liquid;
}

/**
 * Checks every file in `files` (path order).
 * Returns `{ errors, warnings }`:
 * - `errors`: blocking Liquid syntax errors or invalid JSON in `config/settings.json`
 * - `warnings`: non-blocking `config/settings.json` token schema warnings
 */
export function validateFiles(files) {
  const liquid = syntaxChecker();
  const errors = [];
  const warnings = [];
  for (const [p, body] of files) {
    if (p.endsWith('.liquid')) {
      try {
        liquid.parse(body, p);
      } catch (e) {
        const pos = typeof e?.token?.getPosition === 'function' ? e.token.getPosition() : null;
        const why = String(e?.message ?? e).replace(/, file:.*$/s, '');
        errors.push(pos ? `${p} line ${pos[0]}: ${why}` : `${p}: ${why}`);
      }
    } else if (p === 'config/settings.json') {
      const result = checkSettingsJson(body);
      if (result.parseError) errors.push(`${p}: ${result.parseError}`);
      for (const w of result.warnings) warnings.push(`${p} line ${w.line}: ${w.message}`);
    }
  }
  return { errors, warnings };
}

/** The first syntax error among `files` (path order) as "path line n: why", or null. */
export function syntaxError(files) {
  return validateFiles(files).errors[0] ?? null;
}

// ── Commands ────────────────────────────────────────────────────────────────────────────

/** All of a stream as text. */
async function readAll(stream) {
  let text = '';
  stream.setEncoding?.('utf8');
  for await (const chunk of stream) text += chunk;
  return text;
}

/** Asks for the token on the terminal without echoing what is pasted. */
function promptToken(stdin, write) {
  return new Promise((resolve, reject) => {
    write('Paste the theme token (it is not shown): ');
    let muted = false;
    const output = new Writable({
      write(chunk, _enc, done) {
        if (!muted) process.stderr.write(chunk);
        done();
      },
    });
    const rl = readline.createInterface({ input: stdin, output, terminal: true });
    muted = true;
    rl.once('line', (line) => {
      rl.close();
      write('\n');
      resolve(line);
    });
    rl.once('SIGINT', () => {
      rl.close();
      reject(new CliError('No token given.', 2));
    });
  });
}

/**
 * The token, from (in order) `--token=`, `CUBITS_THEME_TOKEN`, stdin with `--token-stdin`, or a
 * prompt when stdin is a terminal. The first two forms are kept for scripts; the others keep
 * the token out of shell history and the process list.
 */
async function loginToken(flag, fromStdin, io) {
  if (typeof flag === 'string' && flag.trim() !== '') return flag.trim();
  const env = io.env.CUBITS_THEME_TOKEN;
  if (typeof env === 'string' && env.trim() !== '') return env.trim();
  if (fromStdin) return (await readAll(io.stdin)).trim();
  if (io.stdin?.isTTY) return (await promptToken(io.stdin, (s) => process.stderr.write(s))).trim();
  return '';
}

async function login(host, tokenFlag, fromStdin, io) {
  const origin = originOf(host);
  const token = await loginToken(tokenFlag, fromStdin, io);
  if (!token) {
    throw new CliError(
      'Give the token: pipe it in with `login <host> --token-stdin`, set CUBITS_THEME_TOKEN, or run login in a terminal to paste it.',
      2,
    );
  }
  const listing = await connect(origin, token)('GET', 'site-manage/theme/files');
  const file = writeToken(io.env, origin, token);
  io.out(`Saved the token for ${origin} in ${file}.`);
  io.out(`The design holds ${plural(listing?.files?.length ?? 0, 'file')} (version ${short(listing?.version)}).`);
}

/** Resolves `pull [host] [dir]`: if no host is given, reuses the host in `.cubits-theme.json`. */
function resolvePullTarget(rest, cwd) {
  if (rest.length === 0) {
    const state = readState(cwd);
    if (state !== null) return { host: state.host, dir: cwd };
    throw new CliError('Name the church app host, e.g. `cubits-theme pull example.cubits.org ./site`.', 2);
  }
  if (rest.length === 1) {
    const maybeDir = path.resolve(cwd, rest[0]);
    if (fs.existsSync(path.join(maybeDir, STATE_FILE))) {
      const state = readState(maybeDir);
      if (state !== null) return { host: state.host, dir: maybeDir };
    }
    return { host: rest[0], dir: cwd };
  }
  return { host: rest[0], dir: path.resolve(cwd, rest[1]) };
}

async function pull(rest, force, io) {
  const { host, dir } = resolvePullTarget(rest, io.cwd);
  const origin = originOf(host);
  const api = connect(origin, tokenFor(io.env, origin, host));
  fs.mkdirSync(dir, { recursive: true });
  const state = readState(dir);
  if (!force) {
    if (state !== null && originOf(state.host) !== origin) {
      throw new CliError(`${dir} holds the design of ${state.host}; pull ${host} into another folder, or pass --force.`);
    }
    if (state === null && fs.readdirSync(dir).length > 0) {
      throw new CliError(`${dir} is not empty and is not a design folder; pull into an empty folder, or pass --force.`);
    }
    if (state !== null) {
      const edits = unsynced(scanLocal(dir).files, state);
      if (edits.length > 0) {
        throw new CliError(
          `${plural(edits.length, 'local file')} changed since your last pull or push (${edits.join(', ')}). ` +
            'Push them, or pass --force to overwrite them.',
        );
      }
    }
  }

  // Read the listing, every body (the church's and the design's), then the listing again: a
  // version that moved meanwhile is read again.
  let listing = null;
  let bodies = null;
  for (let attempt = 0; attempt < 3 && bodies === null; attempt++) {
    listing = await api('GET', 'site-manage/theme/files');
    const paths = (listing?.files ?? []).map((f) => f.path);
    for (const p of paths) if (!THEME_PATH.test(p)) throw new CliError(`${origin} listed an unexpected path: ${p}`);
    const got = new Map();
    let missing = false;
    for (let i = 0; i < paths.length; i += PULL_CONCURRENCY) {
      await Promise.all(
        paths.slice(i, i + PULL_CONCURRENCY).map(async (p) => {
          try {
            const file = await api('GET', filesRoute(p));
            got.set(p, typeof file?.body === 'string' ? file.body : '');
          } catch (e) {
            if (e instanceof ApiError && e.status === 404) missing = true;
            else throw e;
          }
        }),
      );
    }
    const again = await api('GET', 'site-manage/theme/files');
    if (!missing && (again?.version ?? null) === (listing?.version ?? null)) bodies = got;
  }
  if (bodies === null) throw new CliError(`The code on ${origin} kept changing while it was read; pull again.`);
  const church = (listing?.files ?? []).filter((f) => f.status === 'changed' || f.status === 'added').map((f) => f.path).sort();

  for (const [p, body] of bodies) {
    const abs = path.join(dir, ...p.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, body);
  }
  // A file the last sync wrote that the design no longer lists goes too; untracked files stay.
  for (const p of Object.keys(state?.files ?? {})) {
    if (!bodies.has(p) && THEME_PATH.test(p)) {
      const abs = path.join(dir, ...p.split('/'));
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    }
  }
  const files = {};
  for (const [p, body] of bodies) files[p] = sha(body);
  writeState(dir, { host, base_version: listing?.version ?? null, files, church });
  writeWorkspaceDocs(dir);
  io.out(
    `Pulled ${plural(bodies.size, 'file')} from ${origin} into ${dir} (version ${short(listing?.version)}): ` +
      `${church.length} ${church.length === 1 ? 'is' : 'are'} your church's code changes, the rest the design's.`,
  );
}

/**
 * Uploads `upserts` and `deletes` in one bulk PATCH and records the new version and which files
 * are the church's. Returns the answer and `dropped`: the uploaded paths the server found equal
 * to the design's copy and so did not keep as the church's.
 */
async function sendChanges(api, dir, state, upserts, deletes) {
  const data = await api('PATCH', 'site-manage/theme/files', {
    files: upserts,
    delete: deletes,
    base_version: state.base_version,
  });
  const listed = data?.files ?? [];
  const files = {};
  for (const { path: p } of listed) {
    const known = p in upserts ? sha(upserts[p]) : state.files[p];
    if (known !== undefined) files[p] = known;
  }
  const church = listed.filter((f) => f.status === 'changed' || f.status === 'added').map((f) => f.path).sort();
  const dropped = Object.keys(upserts).filter((p) => listed.some((f) => f.path === p && f.status === 'design'));
  state.base_version = data?.version ?? null;
  state.files = files;
  state.church = church;
  writeState(dir, state);
  return { data, dropped };
}

/** The sentence for the files the server dropped as equal to the design. */
const droppedNote = (dropped) =>
  `${dropped.join(', ')} ${dropped.length === 1 ? 'equals' : 'equal'} the design's copy, so the server dropped ${dropped.length === 1 ? 'it' : 'them'} from your church's code changes.`;

async function push(dir, mirror, io) {
  const state = requireState(dir);
  const origin = originOf(state.host);
  const api = connect(origin, tokenFor(io.env, origin, state.host));
  const { files, skipped, symlinks, invalid } = scanLocal(dir);
  if (invalid.length > 0) throw new CliError(`Not pushed: ${invalid.join(', ')} ${invalid.length === 1 ? 'is' : 'are'} not UTF-8 text.`);
  for (const p of skipped) io.err(`Skipped ${p}: not a valid design code path (see CONTRACT.md).`);
  for (const p of symlinks) io.err(symlinkNote(p));
  const { errors, warnings } = validateFiles(files);
  if (errors.length > 0) throw new CliError(`Not pushed: ${errors[0]}`);
  for (const w of warnings) io.err(`Warning: ${w}`);

  const upserts = {};
  for (const p of unsynced(files, state)) upserts[p] = files.get(p);
  let deletes = [];
  if (mirror) {
    const listing = await api('GET', 'site-manage/theme/files');
    // A path the folder holds as a symbolic link was skipped, not removed: its copy
    // stays (a linked folder keeps everything under it). Only the church's own files can be
    // removed: a design file missing locally is the design's, not a change.
    const linked = (p) => symlinks.some((l) => p === l || p.startsWith(`${l}/`));
    deletes = (listing?.files ?? [])
      .filter((f) => f.status !== 'design')
      .map((f) => f.path)
      .filter((p) => !files.has(p) && !linked(p));
  }
  const changed = Object.keys(upserts);
  if (changed.length === 0 && deletes.length === 0) {
    io.out(`Nothing to push: ${dir} matches the design you last pulled or pushed (version ${short(state.base_version)}).`);
    return;
  }
  const { data, dropped } = await sendChanges(api, dir, state, upserts, deletes);
  const kept = changed.filter((p) => !dropped.includes(p));
  const parts = [];
  if (kept.length > 0) parts.push(`saved ${kept.join(', ')}`);
  if (deletes.length > 0) parts.push(`deleted ${deletes.join(', ')}`);
  if (parts.length > 0) io.out(`Pushed to ${origin}: ${parts.join('; ')}.`);
  if (dropped.length > 0) io.out(droppedNote(dropped));
  io.out(`The design is now at version ${short(data?.version)}. Preview it with \`cubits-theme preview\`, or publish it with \`cubits-theme publish\`.`);
}

function check(dir, io) {
  if (!fs.existsSync(dir)) throw new CliError(`Folder not found: ${dir}.`, 2);
  const { files, skipped, symlinks, invalid } = scanLocal(dir);
  for (const p of skipped) io.err(`Skipped ${p}: not a valid design code path (see CONTRACT.md).`);
  for (const p of symlinks) io.err(symlinkNote(p));
  for (const p of invalid) io.err(`Error: ${p} is not UTF-8 text.`);
  const { errors, warnings } = validateFiles(files);
  for (const e of errors) io.err(`Error: ${e}`);
  for (const w of warnings) io.err(`Warning: ${w}`);

  if (invalid.length > 0 || errors.length > 0 || warnings.length > 0) {
    return 1;
  }
  io.out(`OK: checked ${plural(files.size, 'file')} in ${dir}.`);
  return 0;
}

function status(dir, io) {
  const state = requireState(dir);
  const { files, skipped, symlinks, invalid } = scanLocal(dir);
  const modified = [];
  const added = [];
  for (const [p, body] of files) {
    if (!(p in state.files)) added.push(p);
    else if (state.files[p] !== sha(body)) modified.push(p);
  }
  const missingChurch = state.church.filter((p) => !files.has(p));

  io.out(`Host: ${state.host} (version ${short(state.base_version)})`);
  io.out(`Design folder: ${dir} (${plural(files.size, 'code file')}; ${plural(state.church.length, 'church override')} at last sync)`);

  if (modified.length === 0 && added.length === 0 && missingChurch.length === 0) {
    io.out('Clean: no unpushed local changes.');
  } else {
    for (const p of modified) io.out(`  modified: ${p}`);
    for (const p of added) io.out(`  added:    ${p}`);
    for (const p of missingChurch) io.out(`  deleted:  ${p} (push --mirror to remove on server)`);
  }
  if (state.church.length > 0) {
    io.out(`Church overrides: ${state.church.join(', ')}`);
  }
  for (const p of skipped) io.err(`Skipped ${p}: not a valid design code path (see CONTRACT.md).`);
  for (const p of symlinks) io.err(symlinkNote(p));
  for (const p of invalid) io.err(`Invalid UTF-8: ${p}`);
}

async function preview(dir, hostOpt, urlOnly, io) {
  const { host, origin, state } = targetOf(dir, hostOpt);
  if (state !== null) {
    const edits = unsynced(scanLocal(dir).files, state);
    if (edits.length > 0) io.err(`Not pushed yet, so not in this preview: ${edits.join(', ')}.`);
  }
  const data = await connect(origin, tokenFor(io.env, origin, host))('POST', 'site-manage/preview-token');
  const site = String(data?.site_url ?? '').replace(/\/+$/, '');
  const url = `${site}/${data?.query ?? ''}`;
  if (urlOnly) {
    io.out(url);
  } else {
    io.out(`Preview: ${url}${data?.expires_at ? ` (until ${data.expires_at})` : ''}`);
  }
}

async function watch(dir, io) {
  const state = requireState(dir);
  const origin = originOf(state.host);
  const api = connect(origin, tokenFor(io.env, origin, state.host));

  try {
    const data = await api('POST', 'site-manage/preview-token');
    const site = String(data?.site_url ?? '').replace(/\/+$/, '');
    io.out(`Preview: ${site}/${data?.query ?? ''}${data?.expires_at ? ` (until ${data.expires_at})` : ''}`);
  } catch (e) {
    if (!(e instanceof ApiError) || e.status === 401) throw e;
    io.err(`No preview link: ${explain(e)}`);
  }

  return new Promise((resolve) => {
    let timer = null;
    let busy = false;
    let again = false;
    let closed = false;
    const signal = io.signal ?? sigint();

    const close = (code) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      watcher.close();
      signal.removeEventListener('abort', onAbort);
      resolve(code);
    };
    const onAbort = () => close(0);
    // Each symbolic link is named once per watch, not on every save.
    const noted = new Set();
    const noteSymlinks = (links) => {
      for (const p of links) {
        if (noted.has(p)) continue;
        noted.add(p);
        io.err(symlinkNote(p));
      }
    };

    const sync = async () => {
      if (busy) {
        again = true;
        return;
      }
      busy = true;
      try {
        const { files, symlinks, invalid } = scanLocal(dir);
        for (const p of invalid) io.err(`Not pushed: ${p} is not UTF-8 text.`);
        noteSymlinks(symlinks);
        const changed = new Map(unsynced(files, state).map((p) => [p, files.get(p)]));
        if (changed.size === 0) return;
        const { errors, warnings } = validateFiles(changed);
        if (errors.length > 0) {
          io.err(`Not pushed: ${errors[0]}`);
          return;
        }
        for (const w of warnings) io.err(`Warning: ${w}`);
        const { data, dropped } = await sendChanges(api, dir, state, Object.fromEntries(changed), []);
        const kept = [...changed.keys()].filter((p) => !dropped.includes(p));
        if (kept.length > 0) io.out(`Pushed ${kept.join(', ')} (version ${short(data?.version)}).`);
        if (dropped.length > 0) io.out(droppedNote(dropped));
      } catch (e) {
        io.err(explain(e));
        // A refused token or a stale draft fails every later push too: stop. Anything else
        // (a 422, an unreachable host) is reported, and the next save tries again.
        if (e instanceof ApiError && [401, 403, 409].includes(e.status)) close(1);
      } finally {
        busy = false;
        if (again && !closed) {
          again = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(sync, DEBOUNCE_MS);
    };

    const watcher = fs.watch(dir, { recursive: true }, (_event, name) => {
      if (!closed && name !== STATE_FILE) schedule();
    });
    signal.addEventListener('abort', onAbort);
    if (signal.aborted) return close(0);

    const first = scanLocal(dir);
    noteSymlinks(first.symlinks);
    const pending = unsynced(first.files, state);
    if (pending.length > 0) io.out(`${plural(pending.length, 'local change')} not yet pushed; they go up with the next save.`);
    io.out(`Watching ${dir} for changes to ${origin}. Ctrl-C stops.`);
  });
}

/** An AbortSignal for Ctrl-C (the CLI's watch). */
function sigint() {
  const controller = new AbortController();
  process.once('SIGINT', () => controller.abort());
  return controller.signal;
}

function targetOf(dir, hostOpt) {
  const state = readState(dir);
  const host = hostOpt ?? state?.host;
  if (!host) throw new CliError(`Name the host with --host=<host>, or run in a design folder (${dir} has no ${STATE_FILE}).`, 2);
  const origin = originOf(host);
  const sameSite = state !== null && originOf(state.host) === origin;
  return { host, origin, state: sameSite ? state : null };
}

/** Changing design is done on Website → Design, not via the CLI. */
export const START_MOVED = 'Change design on Website → Design';

async function publish(dir, hostOpt, io) {
  const { host, origin, state } = targetOf(dir, hostOpt);
  if (state !== null) {
    const edits = unsynced(scanLocal(dir).files, state);
    if (edits.length > 0) io.err(`Not pushed yet, so not in this publish: ${edits.join(', ')}.`);
  }
  await connect(origin, tokenFor(io.env, origin, host))('POST', 'site-manage/settings/publish', { scope: 'design' });
  io.out(`Published the design on ${origin}.`);
}

const USAGE = `Usage: cubits-theme <command> …
  login <host>                     store a design token (from Website → Design → Edit code):
                                   pasted at the prompt, piped with --token-stdin, or CUBITS_THEME_TOKEN
  pull [<host>] [dir] [--force]    write the whole design into dir: your church's code files and
                                   the design's copies; host may be omitted in an existing design folder
  status [dir]                     show unpushed local edits and church overrides
  check [dir]                      validate Liquid syntax and config/settings.json locally
  push [dir] [--mirror]            upload changed code files (the server drops any that equal the
                                   design); --mirror also removes your code files dir lacks
  preview [dir] [--host=<host>]    mint and print a signed draft preview URL (--url-only for scripts)
  watch [dir]                      push each saved change and print a preview link
  publish [dir] [--host=<host>]    publish the design
Changing design or restoring an earlier version is done on Website → Design.
<host> is the church's app host, e.g. example.cubits.org.`;

/**
 * Runs one command. `io`: `env`, `cwd` (relative dirs resolve against it), `out`/`err` line
 * writers and, for watch, an AbortSignal `signal` that stops it. Resolves to the exit status.
 */
export async function run(argv, io = {}) {
  const ctx = {
    env: io.env ?? process.env,
    cwd: io.cwd ?? process.env.INIT_CWD ?? process.cwd(),
    out: io.out ?? ((line) => process.stdout.write(`${line}\n`)),
    err: io.err ?? ((line) => process.stderr.write(`${line}\n`)),
    signal: io.signal,
    stdin: io.stdin ?? process.stdin,
  };
  const tooOld = nodeTooOld(io.nodeVersion);
  if (tooOld !== null) {
    ctx.err(tooOld);
    return 1;
  }
  try {
    if (argv[0] === 'start') throw new CliError(START_MOVED);
    let parsed;
    try {
      parsed = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
          token: { type: 'string' },
          'token-stdin': { type: 'boolean', default: false },
          host: { type: 'string' },
          mirror: { type: 'boolean', default: false },
          force: { type: 'boolean', default: false },
          'url-only': { type: 'boolean', default: false },
          version: { type: 'boolean', short: 'v', default: false },
          help: { type: 'boolean', short: 'h', default: false },
        },
      });
    } catch (e) {
      throw new CliError(`${e.message}\n${USAGE}`, 2);
    }
    const { values: o, positionals } = parsed;
    if (o.version) {
      ctx.out(VERSION);
      return 0;
    }
    const [command, ...rest] = positionals;
    const dirAt = (i) => path.resolve(ctx.cwd, rest[i] ?? '.');

    switch (o.help ? 'help' : command) {
      case 'login':
        await login(rest[0], o.token, o['token-stdin'], ctx);
        return 0;
      case 'pull':
        await pull(rest, o.force, ctx);
        return 0;
      case 'status':
        status(dirAt(0), ctx);
        return 0;
      case 'check':
        return check(dirAt(0), ctx);
      case 'push':
        await push(dirAt(0), o.mirror, ctx);
        return 0;
      case 'preview':
        await preview(dirAt(0), o.host, o['url-only'], ctx);
        return 0;
      case 'watch':
        return await watch(dirAt(0), ctx);
      case 'start':
        throw new CliError(START_MOVED);
      case 'publish':
        await publish(dirAt(0), o.host, ctx);
        return 0;
      case 'help':
      case undefined:
        ctx.out(USAGE);
        return command === undefined && !o.help ? 2 : 0;
      default:
        throw new CliError(`Unknown command "${command}".\n${USAGE}`, 2);
    }
  } catch (e) {
    if (e instanceof CliError) {
      ctx.err(e.message);
      return e.exitCode;
    }
    if (e instanceof ApiError) {
      ctx.err(explain(e));
      return 1;
    }
    ctx.err(e?.stack ?? String(e));
    return 1;
  }
}
