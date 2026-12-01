// Validates `config/settings.json` against the Cubits theme token schema (`{"tokens": [...]}`).
// Mirrors the browser editor's check so local validation catches ignored rows before pushing.

const KEY = /^[a-z0-9-]+$/;
const SAFE = /^[^;{}<>]*$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const SIZE = /^\d+(\.\d+)?(px|rem)$/;
const TYPES = ['color', 'font', 'size'];
const MAX_ROWS = 64;

/**
 * Parses and validates `config/settings.json`.
 * Returns `{ parseError, warnings }`:
 * - `parseError`: string if JSON.parse fails (blocks push), else null
 * - `warnings`: array of `{ line, message }` for schema issues the server would ignore
 */
export function checkSettingsJson(source) {
  let decoded;
  try {
    decoded = JSON.parse(source);
  } catch (err) {
    return { parseError: `not valid JSON (${err instanceof Error ? err.message : String(err)})`, warnings: [] };
  }

  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded) || !Array.isArray(decoded.tokens)) {
    return {
      parseError: null,
      warnings: [{ line: 1, message: 'The file must be an object with a "tokens" list. Until it is, the site uses the design\'s settings.' }],
    };
  }

  const warnings = [];
  const seen = new Set();
  let counted = 0;
  decoded.tokens.forEach((raw, i) => {
    const key = raw && typeof raw === 'object' && typeof raw.key === 'string' ? raw.key : null;
    const where = key ? `Token "${key}"` : `Token ${i + 1}`;
    const line = key ? lineOfKey(source, key) : 1;
    const why = rowProblem(raw);
    if (why) {
      warnings.push({ line, message: `${where} is ignored: ${why}` });
      return;
    }
    if (seen.has(key)) {
      warnings.push({ line, message: `${where} is ignored: the first token with this key wins.` });
      return;
    }
    seen.add(key);
    counted++;
    if (counted === MAX_ROWS + 1) {
      warnings.push({ line, message: `Only the first ${MAX_ROWS} tokens count; ${where} and the rest are ignored.` });
    }
  });
  return { parseError: null, warnings };
}

function rowProblem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'a token is an object.';
  const { key, type, default: def, options } = raw;
  if (typeof key !== 'string' || !KEY.test(key)) return 'its key must be lower-case letters, digits and -.';
  if (typeof type !== 'string' || !TYPES.includes(type)) return 'its type must be color, font or size.';
  if ((type === 'font') !== key.startsWith('font-')) {
    return type === 'font' ? "a font token's key starts with font-." : "only a font token's key starts with font-.";
  }
  if (typeof def !== 'string' || !SAFE.test(def)) return 'its default must be text without ; { } < or >.';
  if (type === 'color' && !COLOR.test(def)) return 'its default must be a colour like #3355aa.';
  if (type === 'size' && !SIZE.test(def)) return 'its default must be a length in px or rem, like 8px.';
  if (type === 'font') {
    if (!Array.isArray(options) || options.length === 0) return 'a font token needs a list of options.';
    if (options.some((o) => typeof o !== 'string' || !o.trim() || !SAFE.test(o))) return 'each option must be a font name.';
    if (!options.includes(def)) return 'its default must be one of its options.';
  }
  return null;
}

function lineOfKey(source, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`"key"\\s*:\\s*"${escaped}"`).exec(source);
  return m ? lineAt(source, m.index) : 1;
}

function lineAt(source, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < source.length; i++) if (source.charCodeAt(i) === 10) line++;
  return line;
}
