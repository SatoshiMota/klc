const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const stream = require('stream');
const tls = require('tls');
const { pathToFileURL } = require('url');
const zlib = require('zlib');

const places = (() => {
  const home = os.homedir();
  const env = process.env;
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const roam = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    return { data: path.join(roam, 'KLC'), cache: path.join(local, 'KLC', 'cache'), run: path.join(local, 'KLC', 'run') };
  }
  if (process.platform === 'darwin') {
    return { data: path.join(home, 'Library', 'Application Support', 'KLC'), cache: path.join(home, 'Library', 'Caches', 'KLC'), run: path.join(env.TMPDIR || os.tmpdir(), 'klc') };
  }
  const old = path.join(home, '.local', 'share', 'klc');
  return {
    data: env.XDG_DATA_HOME && !fs.existsSync(old) ? path.join(env.XDG_DATA_HOME, 'klc') : old,
    cache: path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'klc'),
    run: env.XDG_RUNTIME_DIR ? path.join(env.XDG_RUNTIME_DIR, 'klc') : path.join(os.tmpdir(), `klc-${process.getuid()}`),
  };
})();

function dataPack(file) {
  const FORMATS = { 'KLC-DATA 2\n': ['\n## конец оглавления\n', 'версия: ', 'размер: '], 'KLC-DATA 3\n': ['\n## end of contents\n', 'version: ', 'size: '] };
  const short = path.basename(file);
  let pack;

  function readAt(fd, pos, len) {
    const buf = Buffer.allocUnsafe(len);
    let got = 0;
    while (got < len) {
      const n = fs.readSync(fd, buf, got, len - got, pos + got);
      if (n <= 0) break;
      got += n;
    }
    return buf.subarray(0, got);
  }

  function rescan(p) {
    p.rescanned = true;
    const all = fs.readFileSync(file);
    const [END, VER, SIZE] = p.marks;
    const found = [];
    let pos = all.indexOf(END);
    while (pos >= 0 && (pos = all.indexOf('\n### ', pos)) >= 0) {
      const nl = all.indexOf(10, pos + 5);
      if (nl < 0) break;
      found.push({ name: all.toString('utf8', pos + 5, nl), mark: pos, at: nl + 1 });
      pos = nl;
    }
    found.forEach((f, k) => {
      const e = p.files.get(f.name);
      if (!e) return;
      const stop = k + 1 < found.length ? found[k + 1].mark : all.length - (all[all.length - 1] === 10 ? 1 : 0);
      e.at = f.at;
      e.len = stop - f.at;
    });
    const st = fs.statSync(file);
    p.id = crypto.createHash('sha1').update(`${p.base}:${st.size}:${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 16);
    const head = all.toString('utf8', 0, all.indexOf(END));
    const fixed = head.split('\n').map(line => {
      const m = /^@ (\S+) (\d+) (\d+) (text|base64)$/.exec(line);
      const e = m && p.files.get(m[1]);
      if (e) return `@ ${m[1]} ${String(e.at).padStart(m[2].length, '0')} ${String(e.len).padStart(m[3].length, '0')} ${m[4]}`;
      if (line.startsWith(SIZE)) return `${SIZE}${String(all.length).padStart(line.length - SIZE.length, '0')}`;
      if (line.startsWith(VER) && line.length === VER.length + 16) return `${VER}${p.id}`;
      return line;
    }).join('\n');
    const buf = Buffer.from(fixed, 'utf8');
    if (buf.length !== Buffer.byteLength(head, 'utf8')) return;
    try {
      const fd = fs.openSync(file, 'r+');
      fs.writeSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
    } catch {}
  }

  function open() {
    if (pack !== undefined) return pack;
    pack = null;
    let fd;
    try {
      fd = fs.openSync(file, 'r');
    } catch {
      return pack;
    }
    let size = 1 << 16;
    let head = readAt(fd, 0, size);
    const marks = FORMATS[head.toString('latin1', 0, 11)];
    const END = marks ? marks[0] : '\n';
    let end = marks ? head.indexOf(END) : -1;
    while (marks && end < 0 && head.length === size && size < 1 << 24) {
      size *= 4;
      head = readAt(fd, 0, size);
      end = head.indexOf(END);
    }
    if (end < 0) {
      fs.closeSync(fd);
      return pack;
    }
    const files = new Map();
    let base = '';
    let total = -1;
    for (const line of head.toString('utf8', 0, end).split('\n')) {
      const m = /^@ (\S+) (\d+) (\d+) (text|base64)$/.exec(line);
      if (m) files.set(m[1], { at: Number(m[2]), len: Number(m[3]), b64: m[4] === 'base64' });
      else if (line.startsWith(marks[1])) base = line.slice(marks[1].length).trim();
      else if (line.startsWith(marks[2])) total = Number(line.slice(marks[2].length));
    }
    pack = { fd, base, id: base, files, marks, rescanned: false };
    if (fs.fstatSync(fd).size !== total) rescan(pack);
    return pack;
  }

  function buffer(name) {
    const p = open();
    const e = p && p.files.get(name);
    if (!e) throw new Error(p ? `${short} has no ${name}` : `no file ${file}`);
    const mark = Buffer.from(`### ${name}\n`, 'utf8');
    const raw = readAt(p.fd, e.at - mark.length, mark.length + e.len + 5);
    const tail = raw.toString('latin1', mark.length + e.len);
    if (raw.length < mark.length + e.len || !raw.subarray(0, mark.length).equals(mark) || (tail !== '\n### ' && tail !== '\n')) {
      if (p.rescanned) throw new Error(`${short} is damaged: ${name}`);
      rescan(p);
      return buffer(name);
    }
    const body = raw.subarray(mark.length, mark.length + e.len);
    return e.b64 ? Buffer.from(body.toString('latin1'), 'base64') : body;
  }

  function list(dir) {
    const p = open();
    return p ? [...p.files.keys()].filter(n => n.startsWith(`${dir}/`)).sort() : [];
  }

  function has(name) {
    const p = open();
    return Boolean(p && p.files.has(name));
  }

  function sign(names) {
    const p = open();
    return p ? `${p.id}:${names.join(';')}` : '';
  }

  const ok = () => open() !== null;
  const version = () => (open() ? pack.base : '');

  function close() {
    if (pack && pack.fd !== undefined) {
      try {
        fs.closeSync(pack.fd);
      } catch {}
    }
    pack = undefined;
  }

  return { buffer, list, has, sign, ok, file, close, version };
}

function bothPacks(en, nat) {
  const pick = name => (nat.has(name) ? nat : en);
  const buffer = name => pick(name).buffer(name);
  const list = dir => [...new Set(nat.list(dir).concat(en.list(dir)))].sort();
  const has = name => nat.has(name) || en.has(name);
  const sign = names => [nat, en].map(p => p.sign(names.filter(n => pick(n) === p))).join('|');
  const ok = () => en.ok() && nat.ok();
  return { buffer, list, has, sign, ok, file: nat.ok() ? en.file : nat.file };
}

const locale = (() => {
  let sys = null;
  const clean = tag => String(tag || '').replace(/[.@].*$/, '').replace('_', '-').trim();
  function system() {
    if (sys !== null) return sys;
    const env = process.env;
    let found = env.KLC_UI_LANG || '';
    try {
      if (!found && process.platform === 'win32') {
        const out = spawnSync('reg', ['query', 'HKCU\\Control Panel\\Desktop', '/v', 'PreferredUILanguages'], { encoding: 'utf8', windowsHide: true, timeout: 3000 }).stdout || '';
        const m = /REG_MULTI_SZ\s+([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)/.exec(out);
        if (m) found = m[1];
      }
      if (!found && process.platform === 'darwin') {
        const out = spawnSync('defaults', ['read', '-g', 'AppleLanguages'], { encoding: 'utf8', timeout: 3000 }).stdout || '';
        const m = /"?([A-Za-z]{2,3}(?:-[A-Za-z0-9]+)*)"?/.exec(out.replace(/^\(\s*/, ''));
        if (m) found = m[1];
      }
    } catch {}
    if (!found && process.platform !== 'win32') {
      const first = (env.LANGUAGE || '').split(':').find(x => x && x !== 'C' && x !== 'POSIX');
      found = first || [env.LC_ALL, env.LC_MESSAGES, env.LANG].find(x => x && !/^(C|POSIX)(\.|$)/.test(x)) || '';
    }
    if (!found) {
      try {
        found = Intl.DateTimeFormat().resolvedOptions().locale;
      } catch {}
    }
    sys = clean(found) || 'en';
    return sys;
  }
  return { system, clean };
})();

function dirPack(dir) {
  const buffer = name => fs.readFileSync(path.join(dir, name));
  const list = sub => {
    try {
      return fs.readdirSync(path.join(dir, sub)).sort().map(f => `${sub}/${f}`);
    } catch {
      return [];
    }
  };
  const has = name => fs.existsSync(path.join(dir, name));
  const sign = names => names.map(n => {
    const st = fs.statSync(path.join(dir, n));
    return `${n}:${st.size}:${Math.round(st.mtimeMs)}`;
  }).join(';');
  return { buffer, list, has, sign, ok: () => fs.existsSync(dir), file: dir };
}

function uiDir(dir) {
  const real = name => path.join(dir, name.startsWith('fonts/') ? name : name.slice(3));
  const buffer = name => fs.readFileSync(real(name));
  const list = sub => {
    try {
      const base = sub === 'fonts' ? path.join(dir, 'fonts') : dir;
      return fs.readdirSync(base, { withFileTypes: true }).filter(e => e.isFile()).map(e => `${sub}/${e.name}`).sort();
    } catch {
      return [];
    }
  };
  const has = name => fs.existsSync(real(name));
  const sign = names => names.map(n => {
    const st = fs.statSync(real(n));
    return `${n}:${st.size}:${Math.round(st.mtimeMs)}`;
  }).join(';');
  return { buffer, list, has, sign, ok: () => fs.existsSync(path.join(dir, 'Main.qml')), file: dir };
}

const VERSION = '1.0.6';
const REPO = 'SatoshiMota/klc';
const LANGS_DIR = path.join(__dirname, 'langs');
const HOME_LANGS = process.platform === 'win32' ? path.join(path.dirname(places.cache), 'langs') : path.join(places.data, 'langs');
const EN_PACK = path.join(LANGS_DIR, 'en.txt');

const i18n = (() => {
  const DIR = path.join(__dirname, 'ui', 'i18n');
  const RTL = ['ar', 'fa', 'he', 'ur', 'ps', 'ckb', 'ug'];
  const FALLBACK = { ba: 'ru', cv: 'ru', tt: 'ru', sah: 'ru', os: 'ru', ce: 'ru', ky: 'ru', tg: 'ru', mn: 'ru', ps: 'fa', 'sr-latn': 'hr', bs: 'hr', no: 'nb' };
  const tables = {};
  let lang = null;

  function available() {
    try {
      return fs.readdirSync(DIR).filter(f => /^[a-z]{2,3}\.json$/.test(f)).map(f => f.slice(0, -5)).sort();
    } catch {
      return ['en'];
    }
  }

  function table(code) {
    if (!tables[code]) {
      try {
        tables[code] = JSON.parse(fs.readFileSync(path.join(DIR, `${code}.json`), 'utf8'));
      } catch {
        tables[code] = {};
      }
    }
    return tables[code];
  }

  function match(tag) {
    const have = available();
    const t = String(tag || '').toLowerCase();
    const base = t.split('-')[0];
    const latin = base === 'sr' && /latn|-(me|ba)$/.test(t) ? 'sr-latn' : '';
    for (const c of [latin, t, base, FALLBACK[latin], FALLBACK[t], FALLBACK[base]]) if (c && have.includes(c)) return c;
    return 'en';
  }

  function chosen() {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(places.data, 'ui.json'), 'utf8'));
      return typeof data.uiLang === 'string' ? data.uiLang : '';
    } catch {
      return '';
    }
  }

  function current() {
    if (!lang) lang = process.env.KLC_UI_LANG ? match(process.env.KLC_UI_LANG) : chosen() ? match(chosen()) : match(locale.system());
    return lang;
  }

  function fill(text, vars) {
    return String(text).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] !== undefined ? String(vars[k]) : m));
  }

  function raw(key) {
    const own = table(current())[key];
    return own !== undefined ? own : table('en')[key];
  }

  function t(key, vars) {
    const s = raw(key);
    if (s === undefined) return key;
    if (s && typeof s === 'object') {
      const n = vars && typeof vars.n === 'number' ? vars.n : 0;
      let cat = 'other';
      try {
        cat = new Intl.PluralRules(current()).select(n);
      } catch {}
      return fill(s[cat] !== undefined ? s[cat] : s.other, { ...vars, n: num(n) });
    }
    return fill(s, vars);
  }

  function num(n) {
    try {
      return n.toLocaleString(current());
    } catch {
      return String(n);
    }
  }

  function list(items) {
    try {
      return new Intl.ListFormat(current(), { type: 'conjunction' }).format(items);
    } catch {
      return items.join(', ');
    }
  }

  function why(text) {
    if (!text || current() === 'ru') return text;
    for (const code of [current(), 'en']) {
      const map = table(code).why || {};
      if (map[text] !== undefined) return map[text];
      for (const [k, v] of Object.entries(map)) {
        if (!k.includes('{0}')) continue;
        const re = new RegExp(`^${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{0\\}', '(.+?)')}$`);
        const m = re.exec(text);
        if (m) return v.replace('{0}', m[1]);
      }
    }
    return text;
  }

  function name(code, inLang) {
    try {
      return new Intl.DisplayNames([inLang || current()], { type: 'language', fallback: 'code' }).of(code);
    } catch {
      return code;
    }
  }

  function forWindow() {
    const code = current();
    const strings = { ...table('en'), ...table(code) };
    delete strings.why;
    let rules = null;
    try {
      rules = new Intl.PluralRules(code);
    } catch {}
    const plural = [];
    for (let n = 0; n < 200; n++) plural.push(rules ? rules.select(n) : n === 1 ? 'one' : 'other');
    return {
      lang: code,
      rtl: RTL.includes(code),
      strings,
      plural,
      langs: available().map(c => ({ code: c, name: String(name(c, c)).replace(/^./, ch => ch.toLocaleUpperCase(c)) })).sort((x, y) => x.name.localeCompare(y.name, code)),
      system: match(locale.system()),
      chosen: chosen(),
    };
  }

  function every(key) {
    const out = {};
    for (const code of available()) {
      const v = table(code)[key];
      if (typeof v === 'string') out[code] = v;
    }
    return out;
  }

  return { t, list, why, name, num, current, forWindow, match, available, every };
})();
const T = i18n.t;

const pairs = (() => {
  let chosen = null;
  let index = null;

  function bundled() {
    if (index) return index;
    try {
      index = JSON.parse(fs.readFileSync(path.join(LANGS_DIR, 'index.json'), 'utf8')).packs || {};
    } catch {
      index = {};
    }
    return index;
  }

  function codes() {
    const out = new Set(Object.keys(bundled()).filter(c => /^[a-z]{2,3}$/.test(c) && c !== 'en'));
    try {
      for (const f of fs.readdirSync(LANGS_DIR)) if (/^[a-z]{2,3}\.txt$/.test(f) && f !== 'en.txt') out.add(f.slice(0, -4));
    } catch {}
    return [...out].sort();
  }

  function versionOf(file) {
    const pack = dataPack(file);
    try {
      return pack.version();
    } catch {
      return '';
    } finally {
      pack.close();
    }
  }

  function unpack(code) {
    const plain = path.join(LANGS_DIR, `${code}.txt`);
    if (fs.existsSync(plain)) return plain;
    const target = path.join(HOME_LANGS, `${code}.txt`);
    const want = (bundled()[code] || {}).version || '';
    const have = fs.existsSync(target) ? versionOf(target) : '';
    if (have && have === want) return target;
    const src = path.join(LANGS_DIR, `${code}.txt.br`);
    if (!fs.existsSync(src)) return have ? target : '';
    const part = `${target}.${process.pid}.part`;
    try {
      fs.mkdirSync(HOME_LANGS, { recursive: true });
      fs.writeFileSync(part, zlib.brotliDecompressSync(fs.readFileSync(src)));
      fs.renameSync(part, target);
      log(`language unpacked: ${code}`);
    } catch (err) {
      fs.rmSync(part, { force: true });
      log(`language ${code}: ${err.message}`);
      return have ? target : '';
    }
    try {
      for (const f of fs.readdirSync(HOME_LANGS)) {
        if (f === `${code}.txt` || !/^[a-z]{2,3}\.txt$/.test(f)) continue;
        try {
          fs.rmSync(path.join(HOME_LANGS, f), { force: true });
        } catch {}
      }
    } catch {}
    return target;
  }

  const files = () => codes().map(c => `${c}-en`);
  const file = id => (id ? unpack(String(id).split('-')[0]) : '');

  function settings() {
    try {
      return JSON.parse(fs.readFileSync(path.join(places.data, 'ui.json'), 'utf8')) || {};
    } catch {
      return {};
    }
  }

  function wanted() {
    const want = process.env.KLC_LANGS || settings().langs;
    return typeof want === 'string' && files().includes(want) ? want : '';
  }

  function system() {
    const ui = settings().uiLang;
    const pairOf = tag => `${String(tag || '').toLowerCase().split('-')[0]}-en`;
    for (const tag of [process.env.KLC_UI_LANG || (typeof ui === 'string' && ui), locale.system()]) {
      if (tag && files().includes(pairOf(tag))) return pairOf(tag);
    }
    return '';
  }

  function id() {
    if (chosen === null) chosen = wanted() || system();
    return chosen;
  }

  return { id, files, file, codes, wanted, system, settings };
})();

const store = (() => {
  const DIR = process.env.KLC_DATA ? path.resolve(process.env.KLC_DATA) : '';
  const UI = path.join(__dirname, 'ui');
  const dev = Boolean(DIR);
  const ui = dev ? dirPack(DIR) : uiDir(UI);
  let words = null;

  const lang = () => {
    if (!words) words = dev ? dirPack(DIR) : bothPacks(dataPack(EN_PACK), dataPack(pairs.file(pairs.id())));
    return words;
  };
  const route = name => (/^(ui|fonts)\//.test(name) ? ui : lang());

  const buffer = name => route(name).buffer(name);
  const text = name => buffer(name).toString('utf8');
  const list = dir => route(`${dir}/`).list(dir);
  const has = name => route(name).has(name);
  const sign = names => {
    const groups = new Map();
    for (const n of names) {
      const p = route(n);
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push(n);
    }
    return [...groups].map(([p, ns]) => p.sign(ns)).join('|');
  };
  const ok = () => ui.ok() && (dev || fs.existsSync(EN_PACK)) && (dev || !pairs.id() || lang().ok());
  const missing = () => (!ui.ok() ? ui.file : !dev && !fs.existsSync(EN_PACK) ? EN_PACK : !lang().ok() ? lang().file : '');
  const ready = () => dev || Boolean(pairs.id());

  return { buffer, text, list, has, sign, ok, missing, ready, dev, uiDir: dev ? '' : UI };
})();

const pair = (() => {
  let data = null;
  let letters = null;
  const classes = {};
  const parts = {};
  let nativeRe = null;
  const get = () => data || (data = JSON.parse(store.text('pair.json')));
  const escape = chars => chars.map(ch => ch.replace(/[\\\]\[^-]/g, '\\$&')).join('');
  const hasLetters = text => {
    if (!letters) {
      const all = [...new Set(Object.values(get().alphabets).join('').split('').flatMap(ch => [ch, ch.toUpperCase()]))];
      letters = new RegExp(`[${escape(all)}]`);
    }
    return letters.test(text);
  };
  const native = () => get().langs.find(code => code !== 'en') || 'ru';
  const short = code => ((get().short || {})[code] || code).toUpperCase();
  const cls = code => {
    if (code === 'ru') return 'А-Яа-яЁё';
    if (code === 'en') return 'A-Za-z';
    if (!classes[code]) {
      const lower = [...(get().alphabets[code] || '')].concat([...((get().marks || {})[code] || '')]);
      classes[code] = escape([...new Set(lower.concat(lower.map(ch => ch.toUpperCase())))]);
    }
    return classes[code];
  };
  const SCRIPTS = ['Cyrillic', 'Greek', 'Hebrew', 'Arabic', 'Thai', 'Armenian', 'Georgian', 'Devanagari', 'Khmer', 'Myanmar', 'Lao', 'Latin'];
  const script = code => {
    const first = (get().alphabets[code] || 'а')[0];
    return SCRIPTS.find(name => new RegExp(`\\p{Script=${name}}`, 'u').test(first)) || 'Cyrillic';
  };
  const joiners = code => {
    const j = get().joiners;
    return j && typeof j[code] === 'string' ? j[code] : "'\u2019\u02bc";
  };
  const partRe = code => {
    if (!parts[code]) {
      if (code === 'ru') parts[code] = /[А-Яа-яЁё]+/g;
      else if (code === 'en') parts[code] = /[A-Za-z]+(?:'[A-Za-z]+)*/g;
      else if (!joiners(code)) parts[code] = new RegExp(`[${cls(code)}]+`, 'g');
      else parts[code] = new RegExp(`[${cls(code)}]+(?:[${escape([...joiners(code)])}]${code === 'uk' ? '' : '+'}[${cls(code)}]+)*`, 'g');
    }
    return parts[code];
  };
  const latinOnly = () => script(native()) === 'Latin';
  let specialRe = null;
  const codeOf = word => {
    const code = native();
    if (latinOnly()) {
      if (!specialRe) {
        const own = [...(get().alphabets[code] || '')].filter(ch => !/[a-z]/.test(ch));
        specialRe = own.length ? new RegExp(`[${escape(own.concat(own.map(ch => ch.toUpperCase())))}]`) : /(?!)/;
      }
      if (specialRe.test(word)) return code;
      return lang.zipf('en', word) > lang.zipf(code, word) ? 'en' : code;
    }
    if (!nativeRe) {
      if (code === 'ru') nativeRe = /[а-яё]/i;
      else if (script(code) === 'Cyrillic') nativeRe = new RegExp(`[${cls(code)}\u0400-\u04ff]`);
      else nativeRe = new RegExp(`[${cls(code)}\\p{Script=${script(code)}}]`, 'u');
    }
    return nativeRe.test(word) ? code : 'en';
  };
  let normRe = null;
  let normMap = null;
  const norm = (code, word) => {
    if (code === 'en' || code === 'ru') return word;
    if (!normRe) {
      normMap = { '\u2019': "'", '\u02bc': "'", ...(get().normalize || {}) };
      for (const ch of (get().marks || {})[native()] || '') normMap[ch] = '';
      normRe = new RegExp(`[${escape(Object.keys(normMap))}]`, 'g');
    }
    const out = word.replace(normRe, ch => normMap[ch]).replace(/i\u0307/g, 'i');
    return code === 'el' && out.length > 1 && out.endsWith('σ') ? `${out.slice(0, -1)}ς` : out;
  };
  const LOOK = {
    Cyrillic: { a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', y: 'у', A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х' },
    Greek: { A: 'Α', B: 'Β', E: 'Ε', H: 'Η', I: 'Ι', K: 'Κ', M: 'Μ', N: 'Ν', O: 'Ο', P: 'Ρ', T: 'Τ', X: 'Χ', Y: 'Υ', Z: 'Ζ', o: 'ο' },
  };
  let look = null;
  const lookalikes = () => look || (look = { ...(LOOK[script(native())] || {}), ...(get().lookalike || {}) });
  const spell = () => get().spell !== false;
  const cased = () => !['Hebrew', 'Arabic', 'Thai', 'Georgian', 'Khmer', 'Myanmar', 'Lao', 'Devanagari'].includes(script(native()));
  return { get, hasLetters, native, short, cls, partRe, codeOf, script, norm, lookalikes, spell, latinOnly, cased };
})();

const layouts = (() => {
  let tables = null;
  let names = null;
  const split = keys => (Array.isArray(keys) ? keys : [...keys]);

  function build() {
    const p = pair.get();
    tables = {};
    names = [''].concat(Object.keys(p.variants || {}));
    for (const name of names) {
      const keys = name ? p.variants[name] : p.keys;
      for (const from of p.langs) {
        for (const to of p.langs) {
          if (from === to) continue;
          const src = split(keys[from]);
          const dst = split(keys[to]);
          const map = new Map();
          let longest = 1;
          src.forEach((ch, i) => {
            if (!map.has(ch) || (/\p{L}/u.test(dst[i]) && !/\p{L}/u.test(map.get(ch)))) map.set(ch, dst[i]);
            longest = Math.max(longest, [...ch].length);
          });
          tables[`${from}>${to}${name ? `#${name}` : ''}`] = { map, longest };
        }
      }
    }
    return tables;
  }

  function convert(text, from, to, variant) {
    const all = tables || build();
    const table = all[`${from}>${to}${variant ? `#${variant}` : ''}`] || all[`${from}>${to}`];
    if (!table) throw new Error(`no table ${from}>${to}`);
    const { map, longest } = table;
    if (longest === 1) {
      let out = '';
      for (const ch of text) out += map.has(ch) ? map.get(ch) : ch;
      return out;
    }
    const chars = [...text];
    let out = '';
    for (let i = 0; i < chars.length;) {
      let hit = false;
      for (let n = Math.min(longest, chars.length - i); n > 0; n--) {
        const piece = n === 1 ? chars[i] : chars.slice(i, i + n).join('');
        if (map.has(piece)) {
          out += map.get(piece);
          i += n;
          hit = true;
          break;
        }
      }
      if (!hit) out += chars[i++];
    }
    return out;
  }

  const variants = () => (names || (build(), names));

  return { convert, variants };
})();

const lang = (() => {
  const LN10 = Math.log(10);

  const PARAMS = {
    single: -12,
    singleDict: -8,
    slope: 0.55,
    capsOov: -1.5,
    extraZipf: 3.3,
    ru: { oov: -3.5 },
    en: { oov: -4.5 },
  };

  function loadChunk(code, first, map) {
    let text;
    try {
      text = store.text(`${code}/${first.codePointAt(0).toString(16).padStart(4, '0')}.txt`);
    } catch {
      return;
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      const parts = line.split(' ');
      const z = Number(parts[0]) / 10;
      for (let i = 1; i < parts.length; i++) map.set(parts[i], z);
    }
  }

  function loadTri(code) {
    let raw;
    try {
      raw = JSON.parse(store.text(`tri_${code}.json`));
    } catch {
      raw = {};
    }
    const c3 = new Map();
    const ctx2 = new Map();
    const c2 = new Map();
    const ctx1 = new Map();
    const c1 = new Map();
    let total = 0;
    for (const key in raw) {
      const n = raw[key];
      c3.set(key, n);
      const xy = key.slice(0, 2);
      const yz = key.slice(1);
      const y = key[1];
      const z = key[2];
      ctx2.set(xy, (ctx2.get(xy) || 0) + n);
      c2.set(yz, (c2.get(yz) || 0) + n);
      ctx1.set(y, (ctx1.get(y) || 0) + n);
      c1.set(z, (c1.get(z) || 0) + n);
      total += n;
    }
    return { c3, ctx2, c2, ctx1, c1, total: total || 1 };
  }

  const cache = {};

  function model(code) {
    if (!cache[code]) cache[code] = { words: new Map(), loaded: new Set(), tri: loadTri(code), memo: new Map() };
    return cache[code];
  }

  function hash48(s) {
    let a = 0x811c9dc5;
    let b = 0x9747b28c;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      a = Math.imul(a ^ c, 16777619);
      b = Math.imul(b ^ c, 0x5bd1e995);
      b ^= b >>> 15;
    }
    b = Math.imul(b ^ (b >>> 13), 0x5bd1e995);
    b ^= b >>> 15;
    return (b >>> 16) * 4294967296 + (a >>> 0);
  }

  function cacheFile(code) {
    return path.join(places.cache, `words-${pairs.id()}-${code}.bin`);
  }

  function sourceSign(names) {
    return hash48(store.sign(names));
  }

  function readIndex(file, sign) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch {
      return null;
    }
    if (buf.length < 16 || buf.toString('latin1', 0, 4) !== 'KLV1') return null;
    const n = buf.readUInt32LE(4);
    if (buf.readDoubleLE(8) !== sign || buf.length !== 16 + n * 9) return null;
    if (buf.byteOffset % 8 !== 0) buf = Buffer.from(new Uint8Array(buf).buffer);
    return { keys: new Float64Array(buf.buffer, buf.byteOffset + 16, n), z: new Uint8Array(buf.buffer, buf.byteOffset + 16 + n * 8, n) };
  }

  function buildIndex(names) {
    const keys = [];
    const zs = [];
    for (const name of names) {
      if (!name.endsWith('.txt')) continue;
      for (const line of store.text(name).split('\n')) {
        if (!line) continue;
        const parts = line.split(' ');
        const z = Number(parts[0]);
        for (let i = 1; i < parts.length; i++) {
          keys.push(hash48(parts[i]));
          zs.push(z);
        }
      }
    }
    const order = new Uint32Array(keys.length);
    for (let i = 0; i < order.length; i++) order[i] = i;
    order.sort((x, y) => keys[x] - keys[y] || zs[y] - zs[x]);
    const outKeys = [];
    const outZ = [];
    for (const i of order) {
      if (outKeys.length > 0 && outKeys[outKeys.length - 1] === keys[i]) continue;
      outKeys.push(keys[i]);
      outZ.push(zs[i]);
    }
    return { keys: Float64Array.from(outKeys), z: Uint8Array.from(outZ) };
  }

  function writeIndex(file, sign, ix) {
    const n = ix.keys.length;
    const buf = Buffer.alloc(16 + n * 9);
    buf.write('KLV1', 0, 'latin1');
    buf.writeUInt32LE(n, 4);
    buf.writeDoubleLE(sign, 8);
    Buffer.from(ix.keys.buffer, ix.keys.byteOffset, n * 8).copy(buf, 16);
    Buffer.from(ix.z.buffer, ix.z.byteOffset, n).copy(buf, 16 + n * 8);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file);
    } catch {}
  }

  function wordIndex(m, code) {
    if (m.index !== undefined) return m.index;
    m.index = null;
    try {
      const names = store.list(code);
      const sign = sourceSign(names);
      const file = cacheFile(code);
      m.index = readIndex(file, sign);
      if (!m.index) {
        m.index = buildIndex(names);
        writeIndex(file, sign, m.index);
        for (const old of [`words-${code}.bin`, `grams-${code}.bin`]) fs.rmSync(path.join(places.cache, old), { force: true });
      }
    } catch {
      m.index = null;
    }
    return m.index;
  }

  function wordZ(m, code, word) {
    const ix = wordIndex(m, code);
    if (ix) {
      const h = hash48(word);
      const keys = ix.keys;
      let lo = 0;
      let hi = keys.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const k = keys[mid];
        if (k === h) return ix.z[mid] / 10;
        if (k < h) lo = mid + 1;
        else hi = mid - 1;
      }
      return undefined;
    }
    const first = word[0];
    if (!m.loaded.has(first)) {
      m.loaded.add(first);
      loadChunk(code, first, m.words);
    }
    return m.words.get(word);
  }

  function triLogProb(m, word) {
    const s = '^^' + word + '$';
    const { c3, ctx2, c2, ctx1, c1, total } = m.tri;
    let sum = 0;
    for (let i = 2; i < s.length; i++) {
      const xy = s.slice(i - 2, i);
      const y = s[i - 1];
      const z = s[i];
      const a = ctx2.get(xy) || 0;
      const b = ctx1.get(y) || 0;
      let p = 0;
      let wsum = 0;
      if (a > 0) { p += 0.7 * (c3.get(xy + z) || 0) / a; wsum += 0.7; }
      if (b > 0) { p += 0.25 * (c2.get(y + z) || 0) / b; wsum += 0.25; }
      p += 0.05 * (c1.get(z) || 0) / total;
      wsum += 0.05;
      p /= wsum;
      sum += Math.log(p > 1e-7 ? p : 1e-7);
    }
    return sum;
  }

  const EN_SUFFIXES = ["'s", "'t", "'re", "'ll", "'ve", "'d", "'m"];

  const extra = {};

  function extraZ(code, word) {
    if (!extra[code]) {
      extra[code] = new Set();
      try {
        for (const w of store.text(`extra_${code}.txt`).split('\n')) if (w) extra[code].add(w);
      } catch {}
    }
    return extra[code].has(word) ? PARAMS.extraZipf : undefined;
  }

  function lookup(code, word) {
    if (code !== 'en' && code !== 'ru') word = pair.norm(code, word);
    const m = model(code);
    let z = wordZ(m, code, word);
    if (z === undefined || z < PARAMS.extraZipf) z = extraZ(code, word) || z;
    if (z !== undefined) return { z, penalty: 0 };
    if (code === 'ru' && word.indexOf('ё') >= 0) {
      z = wordZ(m, code, word.replace(/ё/g, 'е'));
      if (z === undefined) z = extraZ(code, word.replace(/ё/g, 'е'));
      if (z !== undefined) return { z, penalty: 0 };
    }
    if (code === 'en' && word.indexOf("'") > 0) {
      for (const suf of EN_SUFFIXES) {
        if (word.endsWith(suf)) {
          z = wordZ(m, code, word.slice(0, -suf.length));
          if (z !== undefined) return { z, penalty: 0.7 };
        }
      }
    }
    return null;
  }

  function isWord(code, word) {
    return lookup(code, word.toLowerCase()) !== null;
  }

  function zipf(code, word) {
    const r = lookup(code, word.toLowerCase());
    return r ? r.z : 0;
  }

  function isAllCaps(word) {
    return word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase();
  }

  function logProb(code, word) {
    const m = model(code);
    const w = code !== 'en' && code !== 'ru' ? pair.norm(code, word.toLowerCase()) : word.toLowerCase();
    const caps = isAllCaps(word);
    const key = caps ? w.toUpperCase() : w;
    const hit = m.memo.get(key);
    if (hit !== undefined) return hit;
    const r = lookup(code, w);
    let lp;
    if (r && w.length === 1) lp = PARAMS.singleDict;
    else if (r) lp = LN10 * (PARAMS.slope * (r.z - 6) - 3) - r.penalty;
    else if (w.length === 1) lp = PARAMS.single;
    else lp = (PARAMS[code] || PARAMS.ru).oov + triLogProb(m, w.replace(/'/g, '')) + (caps ? PARAMS.capsOov : 0);
    if (m.memo.size > 200000) m.memo.clear();
    m.memo.set(key, lp);
    return lp;
  }

  function reset() {
    for (const code in cache) cache[code].memo.clear();
  }

  const validFiles = new Map();

  function validWord(code, word) {
    if (code === 'en') return false;
    const folded = code === 'ru' ? word.toLowerCase().replace(/ё/g, 'е') : pair.norm(code, word.toLowerCase());
    const first = folded[0];
    if (first === undefined) return false;
    let buf = validFiles.get(code + first);
    if (buf === undefined) {
      try {
        buf = store.buffer(`valid_${code}/${first.codePointAt(0).toString(16).padStart(4, '0')}.txt`);
      } catch {
        buf = null;
      }
      validFiles.set(code + first, buf);
    }
    return buf ? sortedHas(buf, folded) : false;
  }

  function spaceIn(buf, from, end) {
    for (let i = from; i < end; i++) if (buf[i] === 32) return i;
    return -1;
  }

  function lineHead(buf, start, end) {
    const sp = spaceIn(buf, start, end);
    if (sp < 0) return buf.subarray(start, end);
    let stop = spaceIn(buf, sp + 1, end);
    if (stop < 0) stop = end;
    if (stop === sp + 2 && buf[sp + 1] === 46) return buf.subarray(start, sp);
    return Buffer.concat([buf.subarray(start, sp), buf.subarray(sp + 1, stop)]);
  }

  function lineHas(buf, start, end, target) {
    const sp = spaceIn(buf, start, end);
    if (sp < 0) return Buffer.compare(buf.subarray(start, end), target) === 0;
    const stem = sp - start;
    if (target.length < stem || Buffer.compare(buf.subarray(start, sp), target.subarray(0, stem)) !== 0) return false;
    const rest = target.length === stem ? '.' : target.subarray(stem).toString('utf8');
    return buf.toString('utf8', sp + 1, end).split(' ').includes(rest);
  }

  function sortedHas(buf, word) {
    const target = Buffer.from(word, 'utf8');
    let lo = 0;
    let hi = buf.length;
    let best = -1;
    let bestEnd = -1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const start = mid === 0 ? 0 : buf.lastIndexOf(10, mid - 1) + 1;
      let end = buf.indexOf(10, mid);
      if (end < 0) end = buf.length;
      const cmp = Buffer.compare(lineHead(buf, start, end), target);
      if (cmp === 0) return true;
      if (cmp < 0) {
        best = start;
        bestEnd = end;
        lo = end + 1;
      } else hi = start;
    }
    return best >= 0 && lineHas(buf, best, bestEnd, target);
  }

  let grams = null;

  function cachedGrams(file, sign) {
    let buf;
    try {
      buf = fs.readFileSync(file);
    } catch {
      return null;
    }
    if (buf.length < 24 || buf.toString('latin1', 0, 4) !== 'KLG1') return null;
    const n = buf.readUInt32LE(4);
    if (buf.readDoubleLE(8) !== sign || buf.length !== 24 + n * 5) return null;
    if (buf.byteOffset % 8 !== 0) buf = Buffer.from(new Uint8Array(buf).buffer);
    return { keys: new Uint32Array(buf.buffer, buf.byteOffset + 24, n), counts: new Uint8Array(buf.buffer, buf.byteOffset + 24 + n * 4, n), total: buf.readDoubleLE(16) };
  }

  function saveGrams(file, sign, g) {
    const n = g.keys.length;
    const buf = Buffer.alloc(24 + n * 5);
    buf.write('KLG1', 0, 'latin1');
    buf.writeUInt32LE(n, 4);
    buf.writeDoubleLE(sign, 8);
    buf.writeDoubleLE(g.total, 16);
    Buffer.from(g.keys.buffer, g.keys.byteOffset, n * 4).copy(buf, 24);
    Buffer.from(g.counts.buffer, g.counts.byteOffset, n).copy(buf, 24 + n * 4);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, file);
    } catch {}
  }

  function loadGrams() {
    if (grams !== null) return grams;
    grams = false;
    let sign;
    try {
      sign = sourceSign([`bigrams_${pair.native()}.bin`]);
    } catch {
      return grams;
    }
    const cached = path.join(places.cache, `grams-${pairs.id()}-${pair.native()}.bin`);
    const hit = cachedGrams(cached, sign);
    if (hit) {
      grams = hit;
      return grams;
    }
    let buf;
    try {
      buf = store.buffer(`bigrams_${pair.native()}.bin`);
    } catch {
      return grams;
    }
    if (buf.length < 20 || buf.toString('latin1', 0, 4) !== 'KLB1') return grams;
    const n = buf.readUInt32LE(4);
    const len = buf.readUInt32LE(8);
    const total = buf.readDoubleLE(12);
    if (buf.length < 20 + len + n) return grams;
    const keys = new Uint32Array(n);
    let pos = 20;
    let last = 0;
    for (let i = 0; i < n; i++) {
      let v = 0;
      let mul = 1;
      let b;
      do {
        b = buf[pos++];
        v += (b & 0x7f) * mul;
        mul *= 128;
      } while (b & 0x80);
      last += v;
      keys[i] = last;
    }
    grams = { keys, counts: Uint8Array.from(buf.subarray(20 + len, 20 + len + n)), total };
    saveGrams(cached, sign, grams);
    return grams;
  }

  function fnv(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function gramCount(key) {
    const g = loadGrams();
    if (!g) return 0;
    const h = fnv(key);
    let lo = 0;
    let hi = g.keys.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const k = g.keys[mid];
      if (k === h) return Math.round(2 ** (g.counts[mid] / 8));
      if (k < h) lo = mid + 1;
      else hi = mid - 1;
    }
    return 0;
  }

  function corpus() {
    const g = loadGrams();
    return g ? { total: g.total, count: gramCount } : null;
  }

  return { logProb, isWord, zipf, validWord, sortedHas, reset, corpus, PARAMS };
})();

const translit = (() => {
  const SHARED = [
    ['shch', 'щ'], ['sch', 'щ'], ['sh', 'ш'], ['ch', 'ч'], ['zh', 'ж'], ['kh', 'х'], ['ts', 'ц'], ['yu', 'ю'], ['ju', 'ю'], ['iu', 'ю'],
    ['ya', 'я'], ['ja', 'я'], ['ia', 'я'], ['a', 'а'], ['b', 'б'], ['v', 'в'], ['d', 'д'], ['e', 'е'], ['z', 'з'], ['k', 'к'], ['l', 'л'],
    ['m', 'м'], ['n', 'н'], ['o', 'о'], ['p', 'п'], ['r', 'р'], ['s', 'с'], ['t', 'т'], ['u', 'у'], ['f', 'ф'], ['c', 'ц'], ['c', 'к'],
    ['j', 'й'], ['w', 'в'], ['x', 'кс'], ['q', 'к'], ["'", 'ь'], ["'", ''],
  ];
  const RULES = {
    ru: SHARED.concat([['yo', 'ё'], ['jo', 'ё'], ['ye', 'е'], ['je', 'е'], ["''", 'ъ'], ['g', 'г'], ['e', 'э'], ['i', 'и'], ['i', 'й'], ['h', 'х'], ['y', 'ы'], ['y', 'й'], ['j', 'ж'], ['w', 'ш'], ['x', 'х']]),
    uz: [
      ["o'", 'ў'], ["g'", 'ғ'], ['sh', 'ш'], ['ch', 'ч'], ['yo', 'ё'], ['yu', 'ю'], ['ya', 'я'], ['ye', 'е'], ['ts', 'ц'], ['a', 'а'], ['b', 'б'],
      ['v', 'в'], ['g', 'г'], ['d', 'д'], ['e', 'е'], ['e', 'э'], ['j', 'ж'], ['z', 'з'], ['i', 'и'], ['y', 'й'], ['k', 'к'], ['l', 'л'], ['m', 'м'],
      ['n', 'н'], ['o', 'о'], ['p', 'п'], ['r', 'р'], ['s', 'с'], ['t', 'т'], ['u', 'у'], ['f', 'ф'], ['x', 'х'], ['h', 'ҳ'], ['q', 'қ'], ["'", 'ъ'],
      ['c', 'ц'], ['w', 'в'],
    ],
    bg: SHARED.concat([['sht', 'щ'], ['yo', 'йо'], ['jo', 'йо'], ['g', 'г'], ['h', 'х'], ['i', 'и'], ['i', 'й'], ['y', 'ъ'], ['y', 'й'], ['a', 'ъ'], ['u', 'ъ'], ['j', 'ж'], ['w', 'ш']]),
    uk: SHARED.concat([['ye', 'є'], ['je', 'є'], ['ie', 'є'], ['yi', 'ї'], ['ji', 'ї'], ['g', 'г'], ['g', 'ґ'], ['h', 'г'], ['h', 'х'], ['e', 'є'], ['i', 'і'], ['i', 'и'], ['i', 'ї'], ['i', 'й'], ['y', 'и'], ['y', 'й'], ["'", "'"]]),
    el: [
      ['th', 'θ'], ['ps', 'ψ'], ['ks', 'ξ'], ['ch', 'χ'], ['kh', 'χ'], ['ph', 'φ'], ['ou', 'ου'], ['ai', 'αι'], ['ei', 'ει'], ['oi', 'οι'],
      ['av', 'αυ'], ['af', 'αυ'], ['ev', 'ευ'], ['ef', 'ευ'], ['au', 'αυ'], ['eu', 'ευ'], ['mp', 'μπ'], ['nt', 'ντ'], ['gk', 'γκ'],
      ['a', 'α'], ['b', 'β'], ['b', 'μπ'], ['g', 'γ'], ['d', 'δ'], ['d', 'ντ'], ['e', 'ε'], ['e', 'αι'], ['z', 'ζ'], ['h', 'η'], ['h', 'χ'],
      ['i', 'ι'], ['i', 'η'], ['i', 'υ'], ['i', 'ει'], ['i', 'οι'], ['k', 'κ'], ['l', 'λ'], ['m', 'μ'], ['n', 'ν'], ['x', 'χ'], ['x', 'ξ'],
      ['o', 'ο'], ['o', 'ω'], ['p', 'π'], ['r', 'ρ'], ['s', 'σ'], ['t', 'τ'], ['y', 'υ'], ['f', 'φ'], ['v', 'β'], ['w', 'ω'], ['u', 'ου'],
      ['u', 'υ'], ['c', 'κ'], ['q', 'κ'], ['j', 'ξ'], ['8', 'θ'], ['3', 'ξ'],
    ],
  };
  const SOFT = /[бвгґдзклмнпрстфхцчшщ]$/;
  const SPLIT = { ru: ['ь', 'ъ'], uk: ['ь', "'"] };
  const memo = new Map();
  let last = { text: null, code: null, list: [] };

  function best(word, code = pair.native(), valid = false) {
    const rules = RULES[code];
    const w = word.toLowerCase().replace(/[ʻʼ‘’]/g, "'");
    const key = `${code}:${valid ? '+' : ''}${w}`;
    if (memo.has(key)) return memo.get(key);
    let top = { word: '', z: 0 };
    let left = valid ? 96 : 800;
    const walk = (at, acc, added) => {
      if (left <= 0) return;
      if (at === w.length) {
        left--;
        const end = code === 'el' ? acc.replace(/σ$/, 'ς') : acc;
        let z = (code === 'el' ? Math.max(lang.zipf(code, end), latin.accentZipf(end)) : lang.zipf(code, end)) - added / 2;
        if (valid && z <= 0 && !added && lang.validWord(code, end)) z = 0.5;
        if (z > top.z) top = { word: end, z };
        return;
      }
      for (const [lat, cyr] of rules) {
        if (!w.startsWith(lat, at)) continue;
        const next = at + lat.length;
        walk(next, acc + cyr, added);
        if (SPLIT[code] && cyr && SOFT.test(cyr) && w[next] !== "'" && (next === w.length || !/[aeiouy]/.test(w[next]))) walk(next, `${acc}${cyr}ь`, added + 1);
        if (SOFT.test(acc) && w[at - 1] !== "'" && ((lat.length === 2 && /^[яюеёєї]$/.test(cyr)) || (code === 'uk' && cyr === 'о'))) for (const mark of SPLIT[code] || []) walk(next, acc + mark + cyr, added + 1);
      }
    };
    if (rules && w.length <= 40 && (code === 'el' ? /^[a-z83]*[a-z][a-z83]*$/ : /^[a-z]+(?:'+[a-z]+)*'?$/).test(w)) walk(0, '', 0);
    if (memo.size > 20000) memo.clear();
    memo.set(key, top);
    return top;
  }

  function sentences(text) {
    const code = pair.native();
    if (!RULES[code] || !/[A-Za-z]/.test(text)) return [];
    if (last.text === text && last.code === code) return last.list;
    const list = [];
    for (const m of text.matchAll(/[\s\S]+?(?:[.!?…]+(?=\s+["'«(\[]*[A-ZА-ЯЁ]|\s*$)|\n|$)/g)) {
      if (!m[0]) break;
      let nat = 0;
      let en = 0;
      let total = 0;
      let typed = 0;
      let only = 0;
      let alt = 0;
      for (const raw of m[0].split(/\s+/)) {
        const token = raw.length > 60 ? raw : raw.replace(/(?<=[A-Za-z])[ʻʼ‘’](?=[A-Za-z]|$)/g, "'");
        if ((token.match(/[A-Za-z]/g) || []).length < 2) continue;
        if (token.length > 60) {
          total++;
          continue;
        }
        total++;
        if (sign(token)) typed++;
        const word = token.replace(code === 'el' ? /^[^A-Za-z83]+/ : /^[^A-Za-z]+/, '').replace(code === 'el' ? /[^A-Za-z83]+$/ : /[^A-Za-z']+$/, '');
        if (!(code === 'el' ? /^[A-Za-z83]*[A-Za-z][A-Za-z83]*$/ : /^[A-Za-z]+(?:'+[A-Za-z]+)*'?$/).test(word) || (word === word.toUpperCase() && word.length <= 4)) continue;
        const ez = lang.zipf('en', word.replace(/'+$/, ''));
        const hit = best(word, code);
        const nz = hit.word.length >= 2 || hit.word === 'я' ? hit.z : 0;
        const size = word.replace(/'/g, '').length;
        const floor = size <= 2 ? 5 : size === 3 ? 4 : 3;
        const lz = layoutZ(word, code);
        if (nz >= floor && nz >= ez + 1) {
          nat++;
          if (lz < floor) only++;
        } else if (ez >= 3 && ez >= nz + 1) en++;
        else if (lz >= floor && nz < floor) alt++;
        else if (!lz && ez < 3 && size >= 5 && best(word, code, true).z > 0 && !layoutValid(word, code)) only++;
      }
      list.push({ a: m.index, b: m.index + m[0].length, nat: only > 0 && alt * 3 <= nat ? nat : Math.min(nat, 1), en, total, typed });
    }
    const all = list.reduce((t, x) => t + x.total, 0);
    const own = list.reduce((t, x) => t + x.nat, 0);
    const signs = list.reduce((t, x) => t + x.typed, 0);
    if (signs > all / 40 || own * 10 < all * 3) for (const x of list) x.nat = Math.min(x.nat, 0);
    else for (const x of list) if (x.typed) x.nat = Math.min(x.nat, 0);
    last = { text, code, list };
    return list;
  }

  function layoutZ(word, code) {
    let top = 0;
    if (word.length > 40) return 0;
    for (const v of layouts.variants()) {
      let out = '';
      try {
        out = layouts.convert(word.toLowerCase(), 'en', code, v);
      } catch {
        continue;
      }
      if (/[A-Za-z]/.test(out) || !/^\p{L}+$/u.test(out)) continue;
      top = Math.max(top, code === 'el' ? Math.max(lang.zipf(code, out), latin.accentZipf(out)) : lang.zipf(code, out));
    }
    return top;
  }

  function layoutValid(word, code) {
    return word.length <= 40 && layouts.variants().some(v => {
      try {
        const out = layouts.convert(word.toLowerCase(), 'en', code, v);
        return /^\p{L}+$/u.test(out) && !/[A-Za-z]/.test(out) && lang.validWord(code, out);
      } catch {
        return false;
      }
    });
  }

  function sign(token) {
    if (/[A-Za-z][\[\]`<>{}~]|[\[\]`<>{}~][A-Za-z]|[A-Za-z][;:"][A-Za-z]/.test(token)) return true;
    if (/^'[A-Za-z]/.test(token) && !/[A-Za-z]'[^A-Za-z]*$/.test(token)) return true;
    if (/\/\/|@|www\.|\.[a-z]{2,6}(?:\/|[,.!?;:)]*$)/i.test(token) || /^[("«]*(?:[A-Za-z]\.)+[A-Za-z]?\.?[,;:!?)»"]*$/.test(token)) return false;
    return /(?:^|\S)[,.][A-Za-z]/.test(token);
  }

  const at = (text, i) => sentences(text).find(x => i >= x.a && i < x.b) || null;
  const spans = text => sentences(text).filter(x => x.nat >= 2 && x.nat * 2 >= x.total && x.nat > x.en).map(x => [x.a, x.b]);
  const inside = (list, i) => list.some(([a, b]) => i >= a && i < b);
  const english = (text, i) => {
    const x = at(text, i);
    return !x || !RULES[pair.native()] || x.en > x.nat;
  };

  const plain = text => !RULES[pair.native()] || !/[A-Za-z]/.test(text);
  const word = tok => {
    if (!RULES[pair.native()] || pair.native() === 'el' || pair.native() === 'bg') return false;
    const core = tok.replace(/^[^A-Za-z]+/, '').replace(/[^A-Za-z']+$/, '');
    if (core.length < 3 || !/^[A-Za-z]+(?:'+[A-Za-z]+)*'?$/.test(core)) return false;
    const hit = best(core);
    return hit.word.length >= 2 && hit.z >= 4;
  };

  function primary(w, code) {
    const rules = RULES[code];
    let out = '';
    for (let at = 0; at < w.length;) {
      let pick = null;
      for (const r of rules) if (w.startsWith(r[0], at) && (!pick || r[0].length > pick[0].length)) pick = r;
      if (!pick) return '';
      out += pick[1];
      at += pick[0].length;
    }
    return out;
  }

  function shape(from, to) {
    if (from.length > 1 && from === from.toUpperCase() && from !== from.toLowerCase()) return to.toUpperCase();
    return /^[A-Z]/.test(from) ? to.charAt(0).toUpperCase() + to.slice(1) : to;
  }

  function convert(text) {
    const code = pair.native();
    if (!spans(text).length) return text;
    let out = '';
    let last = 0;
    for (const x of sentences(text).filter(y => y.nat >= 1 && y.nat > y.en)) {
      let part = text.slice(x.a, x.b).replace(code === 'el' ? /(?<![\dA-Za-z])[A-Za-z83]*[A-Za-z][A-Za-z83]*/g : /[A-Za-z]+(?:['ʻʼ‘’]+[A-Za-z]+)*['ʻʼ‘’]?/g, (w, at) => {
        const from = x.a + at;
        if (w.length > 40) return w;
        if ((w.match(/[A-Za-z]/g) || []).length < 3 && (/\d-?$/.test(text.slice(Math.max(0, from - 2), from)) || /^-?\d/.test(text.slice(from + w.length, from + w.length + 2)))) return w;
        const lower = w.toLowerCase().replace(/[ʻʼ‘’]/g, "'");
        let hit = best(lower, code);
        const ez = lang.zipf('en', lower.replace(/'+$/, ''));
        if (!hit.z && ez < 3) hit = best(lower, code, true);
        if (hit.z >= 3 || (hit.z > 0 && (hit.z >= ez || ez < 3))) return shape(w, hit.word);
        if (ez >= 3) return w;
        const plainForm = primary(lower, code);
        return plainForm ? shape(w, code === 'el' ? plainForm.replace(/σ$/, 'ς') : plainForm) : w;
      });
      if (code === 'el' && latin.restores()) part = latin.accents(part).out;
      out += text.slice(last, x.a) + part;
      last = x.b;
    }
    return out + text.slice(last);
  }

  return { best, spans, inside, english, plain, word, convert };
})();

const speller = (() => {
  let alphabets = null;
  const ALPHABET = () => alphabets || (alphabets = Object.fromEntries(Object.entries(pair.get().alphabets).map(([code, letters]) => [code, [...letters]])));

  const PARAMS = {
    minLen: 4,
    maxWordLen: 40,
    suspectZipf: 3.0,
    suspectZipfEn: 2.5,
    suspectGap: 1.5,
    poolZipf: 3.0,
    pickZipf: 3.5,
    uniqueFloor: 3.0,
    margin: 0.8,
    endEdits: true,
    minLenKind: { sub: 6, extra: 5, edge: 5, tsya: 5 },
    floor: { swap: 3.0, dupdel: 3.0, dupins: 3.0, near: 3.0, confuse: 3.0, voice: 3.0, softsign: 3.0, miss: 3.0, lead: 3.0, slip: 3.0, extra: 3.0, edge: 3.0, tsya: 3.0, ortho: 3.0, nn: 3.0, breve: 3.0, sub: 3.5 },
    bonus: { swap: 0.6, dupdel: 0.5, dupins: 0.8, near: 0.4, confuse: 0.4, voice: 0.4, softsign: 0.5, miss: 0, lead: -1.0, slip: 0.3, extra: -0.3, edge: -0.3, tsya: 1.5, ortho: 1.5, nn: 1.2, breve: 1.5, sub: -0.6 },
    capKinds: ['swap', 'dupdel', 'confuse', 'near', 'tsya', 'ortho', 'nn', 'breve'],
    capFloor: 4.5,
    firstKinds: ['swap', 'near', 'dupdel', 'dupins', 'slip', 'voice', 'confuse', 'softsign', 'tsya', 'ortho', 'nn', 'breve'],
    weakZipf: 4.2,
    subCompete: false,
    minLenTwo: 6,
    twoTiers: [[7, 5.5], [9, 4.5], [99, 3.5]],
    penaltyTwo: 1.0,
    marginTwo: 1.2,
    twoSwapFloor: 3.0,
    budgetTwo: 12,
    pairZipf: 4.0,
    foreignShare: 0.6,
    foreignKinds: ['swap', 'dupdel', 'dupins'],
    foreignZipf: 4.5,
    pairKnownZipf: 4.5,
    pairMinZipf: 3.5,
    pairGain: 3.0,
    glueZipf: 3.5,
    pairEnZipf: 2.5,
    shoutLetters: 12,
    shoutShare: 0.8,
    splitZipf: 4.5,
    niPairMin: 3,
    pairJoin: true, joinShortZipf: 4.5, uniqueSubLen: 99,
    ctxSplitOne: true, ctxSplitOneLen: 6, alsoAdverbMin: 20,
    glued: true, gluedLen: 8, gluedCount: 30, gluedPart: 4, gluedRare: 1000, gluedRareLen: 7, gluedVowelTail: 200,
    splitEdge: 1.5,
    tailZipf: 4.5,
    notWordZipf: 5.5,
    notJoinZipf: 3.5,
    notAdverbZipf: 4.0,
    helperSplitZipf: 4.0,
    minSplitLen: 7,
    maxOptions: 5,
    hyphenZipf: 4.0,
    weakKnownZipf: 3.5,
    useVocab: true,
    vocabKinds: ['confuse'],
    vocabZipf: 0,
    lenFloor: { near: [6, 4.5], swap: [6, 3.6], confuse: [8, 4.0], dupdel: [6, 4.0], miss: [8, 3.5], lead: [8, 4.0], slip: [8, 4.5] },
    autoTwo: true,
    autoTwoNative: true,
    uniqueNative: true,
    validFloor: 3.0,
    apostropheGain: 0.5,
    singleZipf: 4.0,
    floorKinds: ['dupdel', 'dupins', 'swap', 'confuse', 'ortho', 'softsign', 'tsya', 'two'],
    noAuto: ['edge'],
    twoSecondNo: ['sub'],
    squeezeZipf: 3.5,
    particleZipf: 5.0,
    particleMinLen: 4,
    weakPickZipf: 4.5,
    verbZipf: 1.5,
    softZipf: 3.5,
    softNounZipf: 4.8,
    shortSoftZipf: 4.5,
    shortFloor: 5.0,
    shortGap: 1.5,
    namePenalty: 1.0,
    uniqueLen: 6,
    uniqueWeakKinds: ['near', 'slip', 'miss'],
    uniqueWeakZipf: 3.8,
    listedUniqueZipf: 3.0,
    listedSwapZipf: 5.0,
    listedPairs: ['ао', 'еи', 'шщ'],
    uniqueKinds: ['swap', 'dupdel', 'dupins', 'confuse', 'tsya', 'ortho', 'nn', 'softsign', 'voice', 'breve'],
    compoundLen: 8,
    compoundZipf: 3.0,
    compoundPartZipf: 3.5,
    shortAmbiguityZipf: 4.5,
    ctx: true,
    ctxLambda: 1.0,
    ctxAlpha: 1.0,
    ctxKeep: 1.0,
    ctxOwn: 3,
    ctxWindow: 3.0,
    ctxMargin: 0.5,
    ctxSwitch: 1.5,
    ctxSupport: 0.6,
    ctxGuard: true,
    ctxTie: true,
    ctxMove: false,
    ctxSplit: true,
    ctxSplitLen: 6,
    ctxSplitMin: 3,
    ctxAttested: 30,
    ctxPick: 1.0,
    phrases: true,
    phrasesKnown: true,
    phraseWordZipf: 4.0,
    glueKnownZipf: 4.5,
    glueKnownPair: 2,
    glueKnownRatio: 300,
    hyphen: true,
    hyphenRatio: 1,
    hyphenAdverbRatio: 0.5,
    hyphenAdverbMin: 2,
    hyphenDictMin: 5,
    hyphenDictRatio: 0.75,
    hyphenLongMin: 2,
    hyphenGlued: 7,
    takiInfZipf: 3.3,
    notApartZipf: 3,
    bareTrim: true,
    typoList: true,
    misspell: true,
  };

  const CONFUSE = {
    ru: { confuse: ['ао', 'еи', 'яе', 'ыи', 'эе', 'ое', 'ёо', 'ёе', 'ия', 'ъь', 'шщ'], voice: ['зс', 'дт', 'бп', 'вф', 'гк', 'жш'], breve: ['ий'] },
    uk: { confuse: ['еи', 'иі', 'ії', 'еє', 'гґ', 'шщ'] },
    en: {},
  };

  const SKIP_TOKEN_RE = /[\/\\@_&`$=<>{}|#]|^[a-z][a-z0-9+.-]*:\/\/|^www\./i;

  let adjacency = null;
  function adjacencyOf(code) {
    if (!adjacency) {
      adjacency = {};
      for (const [letters, rows] of Object.entries(pair.get().rows)) {
        const pos = {};
        rows.forEach((row, r) => {
          [...row].forEach((ch, c) => { pos[ch] = [r, c + r * 0.5]; });
        });
        const adj = {};
        for (const a of Object.keys(pos)) {
          adj[a] = new Set();
          for (const b of Object.keys(pos)) {
            if (a === b) continue;
            if (Math.abs(pos[a][0] - pos[b][0]) <= 1 && Math.abs(pos[a][1] - pos[b][1]) <= 1) adj[a].add(b);
          }
        }
        adjacency[letters] = adj;
      }
    }
    return adjacency[code];
  }

  const confusion = {};
  function confusionOf(code) {
    if (confusion[code]) return confusion[code];
    const given = (pair.get().confuse || {})[code] || [];
    const sets = CONFUSE[code] || (Array.isArray(given) ? { confuse: given } : given);
    const map = {};
    for (const kind of Object.keys(sets)) {
      for (const two of sets[kind]) {
        const [a, b] = [...two];
        (map[a] = map[a] || new Map()).set(b, kind);
        (map[b] = map[b] || new Map()).set(a, kind);
      }
    }
    confusion[code] = map;
    return map;
  }

  const APOSTROPHE = { uk: ['яюєї', "аеєиіїоуюяьй'"], be: ['яюеё', "аеёіоуыэюяьйў'"] };

  const ORTHO = { 'жы': 'жи', 'шы': 'ши', 'цы': 'ци', 'чя': 'ча', 'щя': 'ща', 'чю': 'чу', 'щю': 'щу' };
  const OBSTRUENT = 'бвгджзкпстфхцчшщ';

  function voiceSpot(word, i) {
    let next = word[i + 1];
    if (next === 'ь' || next === 'ъ') next = word[i + 2];
    return next === undefined || OBSTRUENT.includes(next);
  }

  function nnTail(cand, at) {
    if (cand.slice(at, at + 2) !== 'нн' || at < 2 || !'аеёиоуыэюя'.includes(cand[at - 1])) return false;
    return /^(?:[аеёиоуыэюяйхм]{0,4}|ость|ости|остью|ик|ика|ица|ицы|ик[аиеу]м?)$/.test(cand.slice(at + 2));
  }

  function edits1(word, code) {
    const alpha = ALPHABET()[code];
    const adj = adjacencyOf(code);
    const out = new Map();
    const plain = code === 'ru' && word.indexOf('ё') < 0;
    const add = (w, kind) => {
      if (plain && w.indexOf('ё') >= 0) w = w.replace(/ё/g, 'е');
      if (w === word || w.length === 0) return;
      const prev = out.get(w);
      if (prev === undefined || PARAMS.bonus[kind] > PARAMS.bonus[prev]) out.set(w, kind);
    };
    for (let i = 0; i <= word.length; i++) {
      if (i < word.length) {
        const ch0 = word[i];
        const dup = (i > 0 && word[i - 1] === ch0) || word[i + 1] === ch0;
        const touch = adj[ch0] && ((i > 0 && adj[ch0].has(word[i - 1])) || (i < word.length - 1 && adj[ch0].has(word[i + 1])));
        let delKind = 'extra';
        if (ch0 === 'ь' && word.endsWith('ться') && i === word.length - 3) delKind = 'tsya';
        else if (ch0 === 'н' && dup && code === 'ru' && nnTail(word, word[i - 1] === 'н' ? i - 1 : i)) delKind = 'nn';
        else if (dup) delKind = 'dupdel';
        else if (ch0 === 'ь' && i > 1 && i < word.length - 1 && 'чшщж'.includes(word[i - 1])) delKind = 'softsign';
        else if (touch && i > 0) delKind = 'slip';
        if (delKind === 'extra' && (i === 0 || i === word.length - 1)) delKind = 'edge';
        add(word.slice(0, i) + word.slice(i + 1), delKind);
        if (i < word.length - 1) add(word.slice(0, i) + word[i + 1] + ch0 + word.slice(i + 2), 'swap');
        for (const ch of alpha) {
          if (ch === ch0 || (ch0 === 'ґ' && code === 'uk')) continue;
          let conf = confusionOf(code)[ch0] ? confusionOf(code)[ch0].get(ch) : undefined;
          if (conf === 'breve' && (ch0 !== 'и' || (i === word.length - 1 && word[i - 1] === 'и'))) conf = undefined;
          const near = adj[ch0] ? adj[ch0].has(ch) : false;
          if (conf === 'voice' && !voiceSpot(word, i)) conf = undefined;
          let kind = conf || (near ? 'near' : 'sub');
          if (code === 'ru' && i > 0 && ORTHO[word[i - 1] + ch0] === word[i - 1] + ch) kind = 'ortho';
          if (i < word.length - 1 || PARAMS.endEdits || conf === 'voice') add(word.slice(0, i) + ch + word.slice(i + 1), kind);
        }
      }
      if (APOSTROPHE[code] && i > 0 && i < word.length && APOSTROPHE[code][0].includes(word[i]) && !APOSTROPHE[code][1].includes(word[i - 1])) add(word.slice(0, i) + "'" + word.slice(i), 'ortho');
      if (code === 'ru' && i < word.length && word[i] === 'щ') {
        add(word.slice(0, i) + 'сч' + word.slice(i + 1), 'ortho');
        add(word.slice(0, i) + 'жч' + word.slice(i + 1), 'ortho');
      }
      if (i < word.length || PARAMS.endEdits) {
        for (const ch of alpha) {
          const tsya = ch === 'ь' && word.endsWith('тся') && i === word.length - 2;
          const twin = (i > 0 && word[i - 1] === ch) || word[i] === ch;
          const cand = word.slice(0, i) + ch + word.slice(i);
          const nn = ch === 'н' && twin && code === 'ru' && nnTail(cand, word[i - 1] === 'н' ? i - 1 : i);
          const soft = ch === 'ь' && code === 'ru' && ((i === word.length && /[ое]ст$/.test(word)) || (i === word.length - 2 && /[бвжчшщ]ся$/.test(word)));
          add(cand, tsya ? 'tsya' : nn ? 'nn' : soft ? 'ortho' : twin ? 'dupins' : i === 0 ? 'lead' : 'miss');
        }
      }
    }
    return out;
  }

  const COMPOUND = ('авто нейро видео аудио фото кино радио теле вело мото электро гидро термо микро макро мини мульти супер мега гипер ультра '
    + 'псевдо анти контр пост само полу недо пере интер транс кибер медиа веб био эко агро аэро вице спец гос').split(' ');
  const compoundMemo = new Map();

  function compound(word) {
    if (word.length < PARAMS.compoundLen) return false;
    let hit = compoundMemo.get(word);
    if (hit !== undefined) return hit;
    hit = false;
    for (const p of COMPOUND) {
      if (word.startsWith(p) && word.length - p.length >= 4 && lang.zipf('ru', word.slice(p.length)) >= PARAMS.compoundPartZipf) {
        hit = true;
        break;
      }
    }
    if (compoundMemo.size > 100000) compoundMemo.clear();
    compoundMemo.set(word, hit);
    return hit;
  }

  function compoundFix(lower, budget) {
    const found = [];
    for (const p of COMPOUND) {
      const rest = lower.slice(p.length);
      if (!lower.startsWith(p) || rest.length < 5 || knownZipf('ru', rest) >= PARAMS.suspectZipf || lang.validWord('ru', rest)) continue;
      const d = decide(rest, 'ru', 0, { budget });
      if (d.fix && strictZipf('ru', d.fix) >= PARAMS.compoundPartZipf) found.push(p + d.fix);
    }
    return found.length === 1 ? found[0] : null;
  }

  function strictZipf(code, word, kind) {
    const z = lang.zipf(code, word);
    if (!kind || code === 'ru' || code === 'en' || z >= PARAMS.validFloor || !PARAMS.floorKinds.includes(kind) || !lang.validWord(code, word)) return z;
    return PARAMS.validFloor;
  }

  const rudeSets = {};

  function rude(code, word) {
    if (!rudeSets[code]) {
      rudeSets[code] = new Set();
      try {
        for (const w of store.text(`rude_${code}.txt`).split('\n')) if (w) rudeSets[code].add(w);
      } catch {}
    }
    return rudeSets[code].has(word);
  }

  function diminutive(lower) {
    const m = lower.match(/^(.{3,})[ое]ч(к.*)$/);
    return m ? lang.zipf('ru', m[1] + m[2]) >= PARAMS.compoundPartZipf : false;
  }

  function knownZipf(code, word) {
    const z = lang.zipf(code, word);
    if (z >= PARAMS.compoundZipf || code !== 'ru') return z;
    const lower = word.toLowerCase();
    return compound(lower) || diminutive(lower) ? PARAMS.compoundZipf : z;
  }

  function allowedKind(kind, length, cap) {
    if (PARAMS.floor[kind] >= 99) return false;
    if (length < (PARAMS.minLenKind[kind] || (kind === 'swap' || kind === 'dupdel' ? 0 : 4))) return false;
    if (cap && !PARAMS.capKinds.includes(kind)) return false;
    return true;
  }

  const memo = new Map();
  const twoMemo = new Map();

  function twoFloor(length) {
    for (const [max, floor] of PARAMS.twoTiers) if (length <= max) return floor;
    return 99;
  }

  function subPair(a, b) {
    if (a.length !== b.length) return '';
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return [a[i], b[i]].sort().join('');
    return '';
  }

  function dropsNot(lower, cand) {
    if (/^н[еи]/.test(lower) && !/^н[еи]/.test(cand) && lower.slice(2).length <= cand.length + 1 && cand.length < lower.length) return true;
    return cand.length === lower.length - 2 && lower.endsWith(cand) && LEAD_WORDS.has(lower.slice(0, 2));
  }

  function twoEdit(lower, code) {
    const key = code + ':' + lower;
    if (twoMemo.has(key)) return twoMemo.get(key);
    const best = new Map();
    for (const [mid, k1] of edits1(lower, code)) {
      if (!PARAMS.firstKinds.includes(k1)) continue;
      for (const [cand, k2] of edits1(mid, code)) {
        if (cand === lower || PARAMS.twoSecondNo.includes(k2) || dropsNot(lower, cand)) continue;
        const floor = k1 === 'swap' && k2 === 'swap' ? Math.min(twoFloor(lower.length), PARAMS.twoSwapFloor) : twoFloor(lower.length);
        const raw = lang.zipf(code, cand);
        const z = raw >= PARAMS.validFloor || floor > PARAMS.validFloor ? raw : strictZipf(code, cand, 'two');
        if (z < floor || rude(code, cand)) continue;
        const score = z + PARAMS.bonus[k1] + PARAMS.bonus[k2] - PARAMS.penaltyTwo;
        const prev = best.get(cand);
        if (!prev || score > prev.score) best.set(cand, { cand, kind: 'two', z, score });
      }
    }
    const ranked = [...best.values()].sort((a, b) => b.score - a.score || (a.cand < b.cand ? -1 : 1)).slice(0, 8);
    if (twoMemo.size > 5000) twoMemo.clear();
    twoMemo.set(key, ranked);
    return ranked;
  }

  function tsyaStem(word) {
    const m = word.match(/^(.+?)(?:ться|тся)$/);
    return m ? m[1] : null;
  }

  function pickTop(list, margin) {
    if (list.length === 0) return null;
    if (list.length === 1) return list[0].cand;
    const stem = tsyaStem(list[0].cand);
    const next = stem !== null && tsyaStem(list[1].cand) === stem ? 2 : 1;
    if (next >= list.length) return list[0].cand;
    return list[0].score - list[next].score >= margin ? list[0].cand : null;
  }

  let names;

  function isName(code, word) {
    if (code !== 'ru' || !word) return false;
    if (names === undefined) {
      try {
        names = store.buffer('names_ru.txt');
      } catch {
        names = null;
      }
    }
    return names ? lang.sortedHas(names, word) : false;
  }

  function decide(word, code, known, opts) {
    const lower = word.toLowerCase();
    const cap = word[0] !== lower[0];
    const key = code + (cap ? '^' : ':') + (opts.kinds ? '#' + opts.kinds.join(',') + '#' : '') + lower;
    const cached = memo.get(key);
    if (cached) return cached;
    const pool = [];
    for (const [cand, kind] of edits1(lower, code)) {
      if (!allowedKind(kind, lower.length, cap)) continue;
      if (opts.kinds && !opts.kinds.includes(kind)) continue;
      if (code === 'ru' && cand.replace(/ё/g, 'е') === lower.replace(/ё/g, 'е')) continue;
      const z = strictZipf(code, cand, kind);
      if (z < PARAMS.poolZipf || rude(code, cand)) continue;
      if (cap && kind !== 'swap' && kind !== 'dupdel' && z < PARAMS.capFloor) continue;
      pool.push({ cand, kind, z, score: z + PARAMS.bonus[kind] - (!cap && isName(code, cand) ? PARAMS.namePenalty : 0) });
    }
    const gap = known > 0 ? known + PARAMS.suspectGap : 0;
    const shortOk = x => {
      const rule = PARAMS.lenFloor[x.kind];
      if (!rule || lower.length > rule[0] || x.z >= rule[1]) return true;
      if (code === 'ru' && known === 0 && x.kind === 'confuse' && subPair(lower, x.cand) === 'шщ' && !opts.kinds) return true;
      if (code === 'ru' && known === 0 && x.kind === 'confuse' && subPair(lower, x.cand) === 'ъь' && !opts.kinds && !lang.validWord(code, lower)) return true;
      const weakKind = PARAMS.uniqueWeakKinds.includes(x.kind) && x.z >= PARAMS.uniqueWeakZipf;
      if (code === 'en' || (code !== 'ru' && !PARAMS.uniqueNative) || known !== 0 || !(PARAMS.uniqueKinds.includes(x.kind) || weakKind) || lower.length < PARAMS.uniqueLen) return false;
      if (!pool.every(y => y === x || y.score <= x.score - PARAMS.margin)) return false;
      return opts.kinds ? x.z >= PARAMS.listedUniqueZipf && PARAMS.listedPairs.includes(subPair(lower, x.cand)) : !lang.validWord(code, lower);
    };
    let ranked = pool.filter(x => x.z >= Math.max(PARAMS.floor[x.kind], gap) && !PARAMS.noAuto.includes(x.kind));
    if (ranked.length === 0 && pool.length === 1 && (pool[0].kind !== 'sub' || (lower.length >= PARAMS.uniqueSubLen && known === 0 && code === 'ru' && !cap && !lang.validWord(code, lower))) && pool[0].kind !== 'extra' && pool[0].kind !== 'edge' && pool[0].z >= Math.max(PARAMS.uniqueFloor, gap)) ranked = pool;
    ranked.sort((a, b) => b.score - a.score || (a.cand < b.cand ? -1 : 1));
    pool.sort((a, b) => b.score - a.score || (a.cand < b.cand ? -1 : 1));
    const rivals = PARAMS.subCompete || ranked.length === 0 || ranked[0].kind === 'sub' ? ranked : ranked.filter(x => x.kind !== 'sub');
    let fix = rivals.length > 0 && rivals[0] === ranked[0] ? pickTop(rivals, PARAMS.margin) : null;
    if (fix && !shortOk(ranked.find(x => x.cand === fix))) fix = null;
    let merged = pool;
    let complete = true;
    const weak = !fix || ranked[0].z < PARAMS.weakZipf;
    if (weak && !cap && !opts.noTwo && lower.length >= PARAMS.minLenTwo && known === 0) {
      const cached2 = twoMemo.has(code + ':' + lower);
      if (cached2 || (opts.budget && opts.budget.left > 0)) {
        if (!cached2 && opts.budget) opts.budget.left--;
        const have = new Set(pool.map(x => x.cand));
        const extra = twoEdit(lower, code).filter(x => !have.has(x.cand));
        merged = pool.concat(extra).sort((a, b) => b.score - a.score || (a.cand < b.cand ? -1 : 1));
        if (PARAMS.autoTwo && (code === 'ru' || code === 'en' || PARAMS.autoTwoNative)) {
          if (fix) {
            if (extra.length > 0 && extra[0].score >= ranked[0].score + PARAMS.marginTwo) fix = pickTop(extra, PARAMS.marginTwo);
          } else {
            fix = pickTop(merged.filter(x => x.kind === 'two' || ranked.includes(x)), PARAMS.marginTwo);
            const chosen = fix ? ranked.find(x => x.cand === fix) : null;
            if (chosen && !shortOk(chosen)) fix = null;
          }
        }
      } else {
        complete = false;
      }
    }
    const options = merged.map(x => x.cand);
    const seen = new Set();
    const list = [];
    for (const o of (fix ? [fix].concat(options) : options)) {
      if (!seen.has(o)) {
        seen.add(o);
        list.push(o);
      }
    }
    const picked = fix ? merged.find(x => x.cand === fix) : null;
    const okSet = new Set(ranked.map(x => x.cand));
    const scored = merged.slice(0, 10).map(x => ({ cand: x.cand, kind: x.kind, z: x.z, score: x.score, ok: x.kind === 'two' || okSet.has(x.cand) }));
    const result = { fix, kind: picked ? picked.kind : '', z: picked ? picked.z : 0, options: list.slice(0, PARAMS.maxOptions), scored };
    if (complete) {
      if (memo.size > 50000) memo.clear();
      memo.set(key, result);
    }
    return result;
  }

  function applyCase(orig, fixed) {
    if (orig.length > 1 && orig === orig.toUpperCase()) return fixed.toUpperCase();
    if (orig[0] !== orig[0].toLowerCase()) return fixed[0].toUpperCase() + fixed.slice(1);
    return fixed;
  }

  function atSentenceStart(text, index) {
    let i = index - 1;
    while (i >= 0 && /[\s"'«(\[]/.test(text[i])) i--;
    return i < 0 || /[.!?…\n]/.test(text[i]);
  }

  const INFINITIVE_AFTER = new Set(('хочу хочешь хочет хотим хотите хотят хотел хотела хотели могу можешь можем можете могут мог могла могли '
    + 'надо нужно нельзя можно пора чтобы чтоб стал стала стали начал начала начали начинаю начинает перестал перестала перестали '
    + 'любит люблю любишь любим любят любил любила должен должна должны должно буду будешь будет будем будете будут '
    + 'умею умеешь умеет умеют научился научилась решил решила решили пытаюсь пытаешься пытается пытались').split(' '));
  const SUBJECT_BEFORE_FINITE = new Set(['он', 'она', 'оно', 'это']);
  const DATIVE = new Set(['мне', 'тебе', 'ему', 'ей', 'нам', 'вам', 'им', 'кому', 'никому', 'всем', 'себе']);
  const IMPERSONAL = { нравиться: 'нравится', понравиться: 'понравится', хотеться: 'хочется', захотеться: 'захочется', казаться: 'кажется',
    показаться: 'покажется', удаваться: 'удается', удаться: 'удастся', приходиться: 'приходится', требоваться: 'требуется',
    полагаться: 'полагается', думаться: 'думается', вериться: 'верится', нездоровиться: 'нездоровится' };
  const CHTOBY_NOT_AFTER = new Set(('знаю знаешь знает знаем знаете знают интересно скажи скажите подумай подумайте представь представьте '
    + 'спросил спросила спросили спрашиваю спрашивает вопрос вообразите угадай угадайте понятия понятие').split(' '));
  const CHTOBY_NOT_BEFORE = new Set(['то', 'это', 'там', 'такое', 'ни']);
  const FINITE_OR_INF = /(?:ть|ться|ешь|ишь|ет|ит|ем|им|ете|ите|ют|ут|ят|ат|ется|ится|ются|утся|ятся|атся|л|ла|ло|ли|лся|лась|лось|лись)$/;
  const PO_DETERMINER = /^(?:котор|как|чь|эт|т|вс|одн|кажд|сам|данн|люб|никак|так|ин|друг|сво|мо|тво|наш|ваш)[а-яё]*$/;
  const PO_ADVERB_OK = new Set(['иному', 'другому', 'своему', 'моему', 'твоему', 'нашему', 'вашему']);
  const CLOTHES = new Set(('платье платья куртку куртки курточку шапку шапки шапочку пальто брюки джинсы штаны шорты юбку юбки кофту кофты кофточку '
    + 'футболку футболки майку майки рубашку рубашки блузку блузки свитер свитера свитшот костюм костюмы пиджак жилет жилетку халат пижаму '
    + 'носки колготки чулки перчатки варежки рукавицы шарф ботинки сапоги туфли кроссовки кеды тапки тапочки шлепки шлепанцы сандалии босоножки '
    + 'балетки валенки угги очки маску кольцо кольца серьги часы браслет цепочку кулон бусы бюстгальтер лифчик трусы трусики купальник плащ '
    + 'пуховик шубу дубленку комбинезон водолазку толстовку худи кардиган лонгслив леггинсы лосины легинсы джеггинсы капюшон бейсболку кепку '
    + 'панаму шляпу бандану ремень пояс галстук обувь одежду белье сорочку ночнушку сарафан топ топик боди корсет гольфы форму фату шлем каску '
    + 'линзы фартук тунику ветровку парку бомбер смокинг фрак мантию платок косынку палантин наушники бахилы').split(' '));
  const ODET = /(?<![\p{L}\p{N}_-])(од)(еть|ел|ела|ело|ели|ену|енешь|енет|енем|енете|енут|ень|еньте|ев|евать|еваю|еваешь|евает|еваем|еваете|евают|евал|евала|евали|евай|евайте|евая)(?![\p{L}\p{N}_-])/giu;
  const ODET_GAP = /^(?:[а-яё]+(?:ое|ую|юю|ые|ие|ий|ый|ой|ее|ей)|мою|твою|свою|нашу|вашу|его|ее|её|их|эту|этот|это|эти|ту|те|сразу|снова|опять|уже|обратно|только|еще|ещё|поверх)$/;
  const HYPHEN_PARTICLE = new Set(['то', 'либо', 'нибудь', 'таки', 'ка', 'де', 'тка']);
  const HYPHEN_PREFIX = new Set(['кое', 'по', 'в', 'во', 'из', 'ни']);
  const TO_WORDS = 'кто|кого|кому|кем|ком|где|куда|откуда|почему|зачем|когда|какой|какая|какое|какие|какую|каким|какого|какому|чей|чья|чьё|чьи|что';
  const CHTO_TO_NEXT = new Set(['есть', 'же', 'что', 'как', 'за', 'ли', 'самое', 'самый', 'и', 'не', 'ни']);
  const PARTICIPLE = /(?:ущ|ющ|ащ|ящ|вш|енн|анн|янн|нн|ем[ыоа]|им[ыоа]|ом[ыоа]|ят[ыоа]|т[ыо][йем])/;
  const NOT_ADVERB = new Set('много мало нужно надо видно слышно можно жаль было ясно должно давно сразу только просто легко трудно'.split(' '));
  const NOT_SEPARATE = new Set(['совсем', 'вовсе', 'далеко', 'отнюдь', 'ничуть', 'нисколько', 'ни', 'никак', 'никогда', 'отнюдь', 'вовсе', 'еще', 'ещё', 'уже', 'и', 'тоже', 'также']);
  const KAK_TO_NEXT = new Set('раз так странно не неловко вечером утром днём днем ночью летом зимой весной осенью сразу сам сама само сами иначе плохо хорошо слишком уж очень быстро незаметно непонятно криво'.split(' '));
  const AN_NEXT = new Set(['нет', 'нету', 'вот', 'глядь', 'глядишь', 'смотришь', 'и', 'уж', 'ведь', 'нет-нет']);
  const DURING_NEXT = new Set(('дня недели месяца года часа минуты секунды суток лет месяцев недель дней часов минут секунд '
    + 'нескольких двух трех трёх четырех четырёх пяти шести семи восьми девяти десяти двадцати тридцати сорока ста '
    + 'всего всей всех этого этой того той последних ближайших следующих первых долгого долгих длительного короткого '
    + 'полугода получаса дня-двух часа-двух вечера ночи утра лета зимы весны осени сезона игры матча урока').split(' '));
  const POETOMU_BEFORE = new Set(('я ты он она оно мы вы они не мне тебе ему ей нам вам им ни и а но что как это то же бы можно нужно надо нельзя '
    + 'пришлось придётся придется стоит').split(' '));

  let ruleCache = null;

  function loadRules() {
    if (ruleCache) return ruleCache;
    ruleCache = {};
    for (const code of Object.keys(ALPHABET())) {
      let built;
      Object.defineProperty(ruleCache, code, {
        enumerable: true,
        get() {
          if (built === undefined) built = buildRules(code);
          return built;
        },
      });
    }
    return ruleCache;
  }

  const SCRIPT = { ru: /[\u0400-\u04ff\u1c80-\u1c8f\u2de0-\u2dff\ua640-\ua69f]/, en: /[a-z]/ };
  SCRIPT.uk = SCRIPT.ru;

  function buildRules(code) {
    let data;
    try {
      data = JSON.parse(store.text(`rules_${code}.json`));
    } catch {
      if (!store.has(`typos_${code}.tsv`)) return null;
      data = {};
    }
    const table = new Map();
    const words = new Map();
    if (PARAMS.typoList) {
      let raw = '';
      try {
        raw = store.text(`typos_${code}.tsv`);
      } catch {
        raw = '';
      }
      for (const line of raw.split('\n')) {
        const [from, to] = line.split('\t');
        if (!from || !to) continue;
        words.set(from, to);
        table.set(from, to);
      }
    }
    for (const key of Object.keys(data.words || {})) {
      words.set(key, data.words[key]);
      table.set(key, data.words[key]);
    }
    const phrases = new Map();
    for (const key of Object.keys(data.phrases || {})) {
      phrases.set(key.replace(/ +/g, ' '), data.phrases[key]);
      table.set(key.replace(/ +/g, ' '), data.phrases[key]);
    }
    const colloquial = new Map(Object.entries(data.colloquial || {}));
    const keys = [...phrases.keys()].sort((x, y) => y.length - x.length || (x < y ? -1 : 1));
    const parts = keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ \\u00a0]+'));
    const first = new Map();
    keys.forEach((k, i) => {
      const run = (k.toLowerCase().match(/^[\p{L}\p{N}_]+/u) || [''])[0];
      if (!first.has(run)) first.set(run, []);
      first.get(run).push(i);
    });
    return { table, words, phrases, colloquial, parts, first, re: keys.length ? phraseRegex(parts) : null };
  }

  function phraseRegex(parts) {
    return new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${parts.join('|')})(?![\\p{L}\\p{N}_-])`, 'giu');
  }

  function phrasesIn(own, text) {
    if (own.first.has('') || /[\u1c80-\u1c88]/.test(text)) return own.re;
    const pick = [];
    for (const run of new Set(text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [])) {
      const list = own.first.get(run);
      if (list) pick.push(...list);
    }
    if (pick.length === 0) return null;
    pick.sort((a, b) => a - b);
    return phraseRegex(pick.map(i => own.parts[i]));
  }

  const PARTICLE_HOSTS = new RegExp('^(?:' + TO_WORDS + '|как|кое|сколько|отчего|чем|чему|чего|кем|ком|какую|каким|каких|какими|чей|чья|чьи|чьё|чье|чьего|чьей|чьим|чьих|кого-|откуда|куда|туда|сюда|так|там|тут|вот|все|всё|опять|снова|только|наконец|давно|уже|ещё|еще|сначала|вообще|всё-таки|прям|почти|точно|правда|хоть|он|она|оно|они|я|ты|мы|вы|тебе|мне|ему|ей|нам|вам|им|этот|эта|это|эти|тот|та|те|того|тому|тем|той|ту|тех)$');
  let letterClass = null;
  const LETTER_CLASS = () => letterClass || (letterClass = `${pair.cls(pair.native())}A-Za-z\u00AD`);
  let phraseCache = null;

  function loadPhrases() {
    if (phraseCache) return phraseCache;
    phraseCache = [];
    let data;
    try {
      data = JSON.parse(store.text(`phrases_${pair.native()}.json`));
    } catch {
      data = {};
    }
    const edge = { words: [true, true], prefix: [true, false], postfix: [false, true], fragments: [false, false] };
    for (const name of ['words', 'prefix', 'postfix', 'fragments']) {
      const [left, right] = edge[name];
      for (const [pattern, fix] of data[name] || []) {
        const source = (left ? `(?<![${LETTER_CLASS()}])` : '') + `(?:${pattern})` + (right ? `(?![${LETTER_CLASS()}])` : '');
        phraseCache.push({ re: null, pattern: source, flags: 'gi', fix, name, quick: [quickLetters(pattern), listQuick(pattern)].filter(Boolean) });
      }
    }
    for (const file of PARAMS.misspell ? [`misspell_${pair.native()}.json`, 'misspell_en.json'] : []) {
      let list = [];
      try {
        list = JSON.parse(store.text(file));
      } catch {
        list = [];
      }
      for (const [pattern, fix, flags] of list) {
        const quick = listQuick(pattern);
        if (quick || !file.endsWith('_en.json')) phraseCache.push({ re: null, pattern, flags: 'g' + flags, fix, name: 'list', backref: true, quick: quick ? [quick] : [] });
      }
    }
    return phraseCache;
  }

  function listQuick(pattern) {
    let depth = 0;
    let inClass = false;
    let run = '';
    let best = '';
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[i];
      const next = pattern[i + 1];
      if (inClass) {
        if (c === '\\') i++;
        else if (c === ']') inClass = false;
        run = '';
        continue;
      }
      if (c === '\\') {
        i++;
        run = '';
        continue;
      }
      if (c === '[') inClass = true;
      if (c === '(') depth++;
      if (c === ')') depth--;
      if (c === '|' && depth === 0) return null;
      if (depth === 0 && /[а-яёa-z]/.test(c) && !/[?*{]/.test(next || '')) {
        run += c;
        if (run.length > best.length) best = run;
      } else {
        run = '';
      }
    }
    return best.length >= 2 ? best : null;
  }

  function expandFix(fix, m) {
    return fix.replace(/\$(\d)/g, (_, d) => m[Number(d)] || '');
  }

  function quickLetters(pattern) {
    const m = pattern.match(/^[а-яёa-z]{2,}/i);
    return m ? m[0].toLowerCase() : null;
  }

  const CURRENT_BEFORE = /^(?:сил[аеуыой]+|источник\w*|удар\w*|утечк\w*|потреблени\w*|величин\w*|частот\w*|плотност\w*|направлени\w*|подач\w*|переменного|постоянного|электрического)$/;

  function colloquialFix(code, word) {
    const rules = loadRules()[code];
    return rules ? rules.colloquial.get(word.toLowerCase().replace(/ё/g, 'е')) : undefined;
  }

  const SLANG_FORMS = /(?:ц+[аоы]|цц[аоы]?)$|(?:^|-)нить$|^(?:йа|смари|смарю|смареть|собсна+|собснн?а+|штол[еиь]|шта|штоле|кста|спс|пжлст|плиз|нить)$/i;

  function slangy(from) {
    return from.split(/[\s-]+/).some(w => SLANG_FORMS.test(w)) || /-нить$/i.test(from);
  }

  function phraseRules(text, slang) {
    const rules = loadPhrases();
    if (!rules.length) return [];
    const lower = text.toLowerCase();
    const hits = [];
    for (const r of rules) {
      if (!r.quick.every(q => lower.includes(q))) continue;
      if (!r.re) {
        try {
          r.re = new RegExp(r.pattern, r.flags);
        } catch {
          r.quick = ['\u0000'];
          continue;
        }
      }
      r.re.lastIndex = 0;
      let m;
      while ((m = r.re.exec(text)) !== null) {
        if (m[0].length === 0) {
          r.re.lastIndex++;
          continue;
        }
        hits.push({ s: m.index, e: m.index + m[0].length, found: m[0], fix: r.backref ? expandFix(r.fix, m) : r.fix, name: r.name, backref: r.backref });
      }
    }
    const taken = [];
    const kept = [];
    for (const h of hits) {
      if (taken.some(([a, z]) => h.s < z && a < h.e)) continue;
      taken.push([h.s, h.e]);
      kept.push(h);
    }
    const letter = new RegExp(`[${LETTER_CLASS()}]`);
    const spans = [];
    for (const h of kept.sort((a, b) => a.s - b.s)) {
      let a = h.s;
      let z = h.e;
      while (a > 0 && letter.test(text[a - 1])) a--;
      while (z < text.length && letter.test(text[z])) z++;
      const last = spans[spans.length - 1];
      if (last && a < last.z) {
        last.z = Math.max(last.z, z);
        last.hits.push(h);
      } else spans.push({ a, z, hits: [h] });
    }
    const changes = [];
    for (const sp of spans) {
      const from = text.slice(sp.a, sp.z);
      let to = '';
      let pos = sp.a;
      for (const h of sp.hits) {
        let fix = h.found.includes('ё') || h.found.includes('Ё') ? h.fix : h.fix.replace(/ё/g, 'е');
        if (h.backref) fix = fix;
        else if (h.found === h.found.toUpperCase() && h.found.length > 1 && h.found !== h.found.toLowerCase()) fix = fix.toUpperCase();
        else if (h.found[0] !== h.found[0].toLowerCase()) fix = fix[0].toUpperCase() + fix.slice(1);
        to += text.slice(pos, h.s) + fix;
        pos = h.e;
      }
      to += text.slice(pos, sp.z);
      if (to.toLowerCase().replace(/ё/g, 'е') === from.toLowerCase().replace(/ё/g, 'е')) continue;
      const [x, y] = tokenBounds(text, sp.a, sp.z);
      if (SKIP_TOKEN_RE.test(text.slice(x, y))) continue;
      if (from[0] !== from[0].toLowerCase() && from !== from.toUpperCase() && !atSentenceStart(text, sp.a)) continue;
      const toWords = to.split(/[\s-]+/).filter(Boolean);
      const hyph = to.match(/([А-Яа-яЁё]+)-([А-Яа-яЁё]+)$/);
      if (hyph && HYPHEN_PARTICLE.has(hyph[2].toLowerCase()) && !PARTICLE_HOSTS.test(hyph[1].toLowerCase())) continue;
      if (!toWords.every(w => knownWord(w) || w.length === 1)) continue;
      if (Boolean(slang) !== slangy(from)) continue;
      const whole = sp.hits.every(h => h.name === 'words');
      if (PARAMS.phrasesKnown && !/[\s-]/.test(from) && (whole ? lang.validWord(pair.codeOf(from), from) || knownZipf(pair.codeOf(from), from) >= PARAMS.phraseWordZipf : knownWord(from))) continue;
      changes.push({ from, to, index: sp.a, options: [], why: 'частая ошибка' });
    }
    return changes;
  }

  function knownWord(word) {
    const code = pair.codeOf(word);
    return knownZipf(code, word) >= PARAMS.suspectZipf || lang.validWord(code, word);
  }

  function tokenBounds(text, from, to) {
    let a = from;
    while (a > 0 && !/\s/.test(text[a - 1])) a--;
    let z = to;
    while (z < text.length && !/\s/.test(text[z])) z++;
    return [a, z];
  }

  function ruleChange(text, found, to, index, nouns = false) {
    const initial = found[0];
    if (!nouns && initial !== initial.toLowerCase() && found !== found.toUpperCase() && !atSentenceStart(text, index)) return null;
    if (found.length <= 3 && found.length > 1 && found === found.toUpperCase()) return null;
    const [a, z] = tokenBounds(text, index, index + found.length);
    if (SKIP_TOKEN_RE.test(text.slice(a, z))) return null;
    return { from: found, to: applyCase(found, to), index, options: [], why: 'частая ошибка' };
  }

  function applyRules(text) {
    const changes = [];
    const rules = loadRules();
    const taken = [];
    for (const code of Object.keys(rules)) {
      if (!(SCRIPT[code] || SCRIPT.ru).test(code === 'en' ? text.toLowerCase() : text)) continue;
      const own = rules[code];
      if (!own || !own.re) continue;
      const { phrases } = own;
      const re = phrasesIn(own, text);
      if (!re) continue;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        const key = m[0].toLowerCase().replace(/[ \u00a0]+/g, ' ');
        const to = phrases.get(key);
        if (to === undefined) continue;
        if (to === key) {
          taken.push([m.index, m.index + m[0].length]);
          continue;
        }
        const c = ruleChange(text, m[0], to, m.index);
        if (!c) continue;
        changes.push(c);
        taken.push([m.index, m.index + m[0].length]);
      }
    }
    if (PARAMS.hyphen) {
      for (const c of compoundChanges(text, taken)) {
        changes.push(c);
        taken.push([c.index, c.index + c.from.length]);
      }
    }
    const tokenRe = /[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/gu;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      const found = m[0];
      const code = pair.codeOf(found);
      if (code === 'en' && !SCRIPT.en.test(found.toLowerCase())) continue;
      if (!rules[code]) continue;
      const to = rules[code].words.get(found.toLowerCase());
      if (to === undefined || taken.some(([a, z]) => m.index < z && a < m.index + found.length)) continue;
      if (/^['’]\p{L}/u.test(text.slice(m.index + found.length)) || /\p{L}['’]$/u.test(text.slice(Math.max(0, m.index - 2), m.index))) continue;
      const c = ruleChange(text, found, to, m.index, code === 'de' && /^\p{Lu}/u.test(to));
      if (c) changes.push(c);
    }
    changes.sort((x, y) => x.index - y.index);
    return changes;
  }

  let compoundCache = null;

  function loadCompounds() {
    if (compoundCache) return compoundCache;
    compoundCache = new Map();
    let raw = '';
    try {
      raw = store.text('compounds_ru.txt');
    } catch {
      return compoundCache;
    }
    for (const line of raw.split('\n')) {
      if (!line) continue;
      const mark = /[*+]$/.test(line) ? line.slice(-1) : '';
      compoundCache.set(mark ? line.slice(0, -1) : line, mark);
    }
    return compoundCache;
  }

  function hyphenate(word) {
    const table = loadCompounds();
    const lower = word.toLowerCase().replace(/ё/g, 'е');
    for (let i = 2; i <= lower.length - 2; i++) {
      const mark = table.get(lower.slice(0, i) + '-' + lower.slice(i));
      if (mark !== undefined && mark !== '+') return word.slice(0, i) + '-' + word.slice(i);
    }
    return null;
  }

  function glueNegation(a, b, text) {
    if (a.code !== 'ru' || b.code !== 'ru' || !/^(?:не|ни)$/i.test(a.word) || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    const wb = b.word.toLowerCase();
    if (wb.length < 3 || b.word[0] !== wb[0] || /нн[аоы]?$/.test(wb) || knownZipf('ru', wb) > 0 || lang.validWord('ru', wb) || attested(b.word)) return null;
    const joined = a.word.toLowerCase() + wb;
    if (strictZipf('ru', joined) < PARAMS.poolZipf) return null;
    return { from: text.slice(a.start, b.start + b.word.length), to: applyCase(a.word, joined), index: a.start, options: [], why: 'пишется слитно' };
  }

  function compoundAllowed(key, mark, parts) {
    if (mark === '+') return true;
    const cp = lang.corpus();
    const h = cp ? cp.count(key) : 0;
    if (parts.length > 2) return h >= PARAMS.hyphenLongMin;
    const s = cp ? cp.count(parts.join(' ')) : 0;
    if (/[ое]$/.test(parts[0]) && lang.zipf('ru', parts[0]) > 0) return h >= PARAMS.hyphenAdverbMin && s <= h * PARAMS.hyphenAdverbRatio;
    if (mark === '*') return s === 0 || s <= h * PARAMS.hyphenRatio;
    return h >= PARAMS.hyphenDictMin && s <= h * PARAMS.hyphenDictRatio;
  }

  function compoundChanges(text, taken) {
    const table = loadCompounds();
    const out = [];
    if (table.size === 0) return out;
    const tokens = [];
    const re = /[\p{L}\p{N}_]+(?:-[\p{L}\p{N}_]+)*/gu;
    let m;
    while ((m = re.exec(text)) !== null) tokens.push({ word: m[0], start: m.index, end: m.index + m[0].length });
    for (let i = 0; i + 1 < tokens.length; i++) {
      for (let n = Math.min(4, tokens.length - i); n >= 2; n--) {
        const group = tokens.slice(i, i + n);
        if (group.some(t => !/^[а-яё]+$/i.test(t.word)) || group.some((t, k) => k > 0 && !/^[ \u00a0]$/.test(text.slice(group[k - 1].end, t.start)))) continue;
        const key = group.map(t => t.word.toLowerCase().replace(/ё/g, 'е')).join('-');
        const mark = table.get(key);
        if (mark === undefined) continue;
        const start = group[0].start;
        const end = group[n - 1].end;
        const same = (t, w) => t && t.word.toLowerCase() === w.toLowerCase();
        if (same(tokens[i + n], group[n - 1].word) || same(tokens[i - 1], group[0].word)) continue;
        if (taken.some(([a, z]) => start < z && a < end) || !compoundAllowed(key, mark, key.split('-'))) continue;
        const words = group.map(t => t.word);
        const to = mark === '+' ? words.join('') : words.join('-');
        if (mark === '+' && lang.zipf('ru', to.toLowerCase()) < PARAMS.poolZipf) continue;
        out.push({ from: text.slice(start, end), to, index: start, options: [], why: mark === '+' ? 'пишется слитно' : 'пишется через дефис' });
        i += n - 1;
        break;
      }
    }
    return out;
  }

  function wordsAfter(text, from, count) {
    const sentence = text.slice(from).split(/[.!?…\n]/)[0];
    return (sentence.match(/[\p{L}-]+/gu) || []).slice(0, count).map(w => w.toLowerCase());
  }

  function wordBefore(text, to) {
    const m = text.slice(0, to).match(/([\p{L}-]+)[\s,;:]*$/u);
    return m ? m[1].toLowerCase() : '';
  }

  const CONCESSIVE = 'кто|что|где|куда|откуда|когда|как|сколько|какой|какая|какое|какие|какую|каким|какими|каком|каких|какого|какому|чей|чья|чьё|чье|чьи|кого|кому|кем|чем|чего|чём';
  const CONC_RE = new RegExp('(?<![\\p{L}\\p{N}_-])(' + CONCESSIVE + ')[ \\u00a0]+бы[ \\u00a0]+((?:[а-яё]+[ \\u00a0]+){0,2}?)(не)[ \\u00a0]+([а-яё]+)', 'giu');
  const FINITE = /(?:л|ла|ло|ли|лся|лась|лось|лись|ет|ит|ут|ют|ат|ят|ешь|ишь|ем|им|ете|ите|ется|ится|ются|утся|ятся|атся|ешься|ишься)$/;
  const CONC_STOP = new Set(['не', 'ни', 'и', 'а', 'но', 'же', 'ли', 'бы', 'б', 'то']);

  function concessives(text) {
    const out = [];
    CONC_RE.lastIndex = 0;
    let m;
    while ((m = CONC_RE.exec(text)) !== null) {
      const word = m[1].toLowerCase();
      const middle = m[2].trim() ? m[2].trim().toLowerCase().split(/[ \u00a0]+/) : [];
      const verb = m[4].toLowerCase();
      const rest = text.slice(m.index);
      const stop = rest.search(/[.!?…\n]/);
      const weak = word === 'что' || word === 'как';
      CONC_RE.lastIndex = m.index + m[1].length;
      if (!FINITE.test(verb) || infinitive(verb) || middle.some(w => CONC_STOP.has(w)) || (stop >= 0 && rest[stop] === '?')) continue;
      if (weak && middle.length === 0) continue;
      const head = m[0].slice(0, m[0].length - m[4].length).replace(/[ \u00a0]+$/, '');
      out.push({ start: m.index, index: m.index + head.length - 2, end: m.index + head.length, weak, word });
    }
    return out;
  }

  const CLOTH_STEM = /^(?:плать|куртк|курточк|шапк|шапочк|пальт|брюк|джинс|штан|шорт|юбк|кофт|кофточк|футболк|майк|рубашк|блузк|свитер|свитшот|костюм|пиджак|жилет|халат|пижам|носк|носоч|колготк|чулк|перчатк|варежк|рукавиц|шарф|ботин|сапог|туфл|кроссовк|кед|тапк|тапоч|шлепк|шлепанц|сандали|босоножк|балетк|валенк|угг|бюстгальтер|лифчик|трус|купальник|плащ|пуховик|шуб|дубленк|дублёнк|комбинезон|водолазк|толстовк|худи|кардиган|лонгслив|леггинс|лосин|легинс|джеггинс|бейсболк|кепк|панам|шляп|бандан|ремн|ремень|галстук|обув|одежд|бель|сорочк|ночнушк|сарафан|топик|боди|корсет|гольф|тунику|туник|ветровк|парк[аиу]|бомбер|смокинг|фрак|мантию|платок|платк|косынк|палантин|бахил)/;
  const ANIMATE_OBJ = new Set('меня тебя себя нас вас ребенка ребёнка детей сына сыночка дочь дочку дочурку малыша малышку мужа жену куклу маму папу бабушку дедушку брата сестру внука внучку девочку мальчика детишек ребят собаку кошку пса'.split(' '));

  function clothNear(text, start, end) {
    const after = wordsAfter(text, end, 2);
    if (after[0] && (ANIMATE_OBJ.has(after[0]) || ['его', 'ее', 'её', 'их'].includes(after[0]))) return false;
    const left = text.slice(0, start);
    const from = Math.max(left.lastIndexOf('.'), left.lastIndexOf('!'), left.lastIndexOf('?'), left.lastIndexOf('\n')) + 1;
    const words = (left.slice(from).match(/[\p{L}-]+/gu) || []).slice(-5).concat(after).map(w => w.toLowerCase());
    return words.some(w => CLOTH_STEM.test(w));
  }

  function clothed(text, from) {
    const next = wordsAfter(text, from, 4);
    let i = 0;
    if (next[i] === 'на' && next[i + 1]) i += 2;
    for (let k = 0; k < 2 && next[i] && !CLOTHES.has(next[i]) && ODET_GAP.test(next[i]); k++) i++;
    if (next[i] === undefined) return null;
    return CLOTHES.has(next[i]);
  }

  const LENGTH_ADJ_BEFORE = new Set(['слишком', 'очень', 'так', 'чересчур', 'довольно', 'достаточно', 'немного', 'слегка', 'не', 'была', 'будет', 'стала']);
  const HARDLY_BEFORE = new Set(['далеко', 'отнюдь', 'вовсе', 'ничуть', 'нисколько']);
  const ACCOUNT_OF = new Set(['карты', 'карточки', 'банка', 'телефона', 'мобильного', 'компании', 'фирмы', 'клиента', 'получателя', 'продавца', 'магазина', 'организации',
    'кошелька', 'депозита', 'вклада', 'абонента', 'номера', 'предприятия', 'государства', 'бюджета', 'фонда', 'партии', 'отправителя', 'владельца', 'заказчика', 'покупателя']);
  const PREPOSITIONS_RU = new Set('в во на с со о об обо из для от до по за у к ко при через над под перед про без после около между среди ради против эта эту этой та ту той наша нашу каждая каждую'.split(' '));
  const VERY_NEXT = new Set(['много', 'мало', 'хорошо', 'плохо', 'приятно', 'понравилось', 'понравился', 'понравилась', 'нравится', 'быстро', 'долго', 'красиво', 'удобно', 'доволен', 'довольна', 'довольны', 'рад', 'рада', 'рады', 'жаль', 'нужно', 'важно', 'сильно', 'классно', 'круто', 'интересно']);
  const FIRST_VERB = /(?:л|ла|ло|ли|лся|лась|лось|лись|ю|у|ешь|ет|ем|ете|ут|ют|ишь|ит|им|ите|ат|ят)$/;
  const HALF_SKIP = new Set(('кухни комнаты дома квартиры балкона зала ванной коридора подъезда сарая гаража вагона автобуса машины салона бани сцены класса '
    + 'палаты кабинета офиса этажа храма избы спальни прихожей террасы веранды беседки лифта склада цеха магазина кузова багажника '
    + 'ребенка ребёнка человека плода малыша малышки младенца животного собаки кошки котенка котёнка щенка птицы пациента клиента автора персонажа').split(' '));
  const HALF_BEFORE = new Set('на в во под с со по о об за через у из до от мыть помыть вымыть мою моет моют мыла мыл мыли подмести подметать протереть протирать покрасить красить чистый грязный весь'.split(' '));

  const REPEAT_WORDS = /^(?:очень|тихо|тихонько|быстро|медленно|аккуратно|осторожно|далеко|давно|близко|высоко|глубоко|низко|нежно|крепко|сильно|чуть|рано|мало|много|долго|еле|едва|(?:бел|черн|чёрн|красн|син|зелен|зелён|жёлт|желт|маленьк|больш|тонк|толст|длинн|высок|нов|стар)(?:ый|ий|ой|ая|яя|ое|ее|ые|ие|ого|его|ую|юю|ым|им|ых|их))$/;

  function halfJoin(x) {
    return /^[аеёиоуыэюял]/i.test(x) || x[0] !== x[0].toLowerCase() ? 'пол-' + x : 'пол' + x;
  }

  function halfNoun(x) {
    const lower = x.toLowerCase();
    return /[аяыи]$/.test(lower) && !ADJECTIVAL.test(lower) && !FINITE_OR_INF.test(lower) && !HALF_SKIP.has(lower) && strictZipf('ru', lower) >= PARAMS.poolZipf;
  }

  function halfRules(text) {
    const changes = [];
    const spaced = /(?<![\p{L}\p{N}_-])(пол|Пол)[ \u00a0]+([А-Яа-яЁё]+)(?![\p{L}\p{N}_-])/gu;
    let m;
    while ((m = spaced.exec(text)) !== null) {
      const x = m[2];
      if (m[1] === 'Пол' && !(atSentenceStart(text, m.index) && x === x.toLowerCase())) continue;
      if (HALF_BEFORE.has(wordBefore(text, m.index))) continue;
      const proper = x[0] !== x[0].toLowerCase() && x.length > 2 && x !== x.toUpperCase();
      if (!proper && !halfNoun(x)) continue;
      const joined = halfJoin(x);
      if (!proper && !joined.startsWith('пол-') && strictZipf('ru', joined.toLowerCase()) < PARAMS.poolZipf && (!/[ая]$/.test(x) || isName('ru', x.toLowerCase()))) continue;
      changes.push({ from: m[0], to: m[1] + joined.slice(3), index: m.index, options: [], why: '«пол» с существительным пишется слитно или через дефис' });
    }
    const hyphen = /(?<![\p{L}\p{N}_-])(пол)-([а-яё]+)(?![\p{L}\p{N}_-])/giu;
    while ((m = hyphen.exec(text)) !== null) {
      const x = m[2];
      const lower = x.toLowerCase();
      if (/^[аеёиоуыэюял]/.test(lower) || x[0] !== lower[0] || isName('ru', lower)) continue;
      const cp = PARAMS.ctx ? lang.corpus() : null;
      if (cp && cp.count('пол-' + lower) > 0 && cp.count('пол-' + lower) >= cp.count('пол' + lower)) continue;
      if (/(?:ого|его|ой|ей)$/.test(lower) && ADJECTIVAL.test(lower) && strictZipf('ru', lower) >= PARAMS.poolZipf) {
        changes.push({ from: m[0], to: m[1] + ' ' + x, index: m.index, options: [], why: '«пол» с прилагательным пишется раздельно' });
      } else if (halfNoun(x)) {
        changes.push({ from: m[0], to: m[1] + x, index: m.index, options: [], why: '«пол» перед согласной пишется слитно' });
      }
    }
    const glued = /(?<![\p{L}\p{N}_-])(пол)([А-Яа-яЁё]{3,})(?![\p{L}\p{N}_-])/gu;
    while ((m = glued.exec(text)) !== null) {
      const word = m[0];
      const x = m[2];
      if (knownZipf('ru', word) > 0 || lang.validWord('ru', word) || attested(word)) continue;
      const lower = x.toLowerCase();
      if (x[0] !== lower[0] && x !== x.toUpperCase()) {
        changes.push({ from: word, to: 'пол-' + x, index: m.index, options: [], why: '«пол» перед заглавной пишется через дефис' });
      } else if (/(?:ого|его|ой|ей)$/.test(lower) && ADJECTIVAL.test(lower) && strictZipf('ru', lower) >= PARAMS.poolZipf) {
        changes.push({ from: word, to: 'пол ' + x, index: m.index, options: [], why: '«пол» с прилагательным пишется раздельно' });
      } else if (/^[аеёиоуыэюял]/.test(lower) && halfNoun(x)) {
        changes.push({ from: word, to: 'пол-' + x, index: m.index, options: [], why: '«пол» перед гласной и «л» пишется через дефис' });
      }
    }
    return changes;
  }

  function contextRules(text) {
    const changes = [];
    const first = /(?<![\p{L}\p{N}_-])(в)([ \u00a0]+)(первые)(?![\p{L}\p{N}_-])/giu;
    let fm;
    while ((fm = first.exec(text)) !== null) {
      const end = fm.index + fm[0].length;
      const next = wordsAfter(text, end, 1)[0];
      const cp = PARAMS.ctx ? lang.corpus() : null;
      let fix;
      if (next === undefined || /^[ \u00a0]*[,.;:!?…)]/.test(text.slice(end))) fix = true;
      else if (cp && cp.count('первые ' + next) + cp.count('впервые ' + next) > 0) fix = cp.count('впервые ' + next) > cp.count('первые ' + next);
      else fix = FIRST_VERB.test(next) && !ADJECTIVAL.test(next);
      if (fix) changes.push({ from: fm[0], to: applyCase(fm[1], 'впервые'), index: fm.index, options: [], why: 'пишется слитно' });
    }
    changes.push(...halfRules(text));
    const hardly = /(?<![\p{L}\p{N}_-])(далеко|отнюдь|вовсе|ничуть|нисколько)[ \u00a0]+(не)([а-яё]{3,})(?![\p{L}\p{N}_-])/giu;
    while ((fm = hardly.exec(text)) !== null) {
      const rest = fm[3].toLowerCase();
      if (strictZipf('ru', rest) < PARAMS.notApartZipf) continue;
      const start = fm.index + fm[0].length - fm[2].length - fm[3].length;
      changes.push({ from: fm[2] + fm[3], to: fm[2] + ' ' + fm[3], index: start, options: [], why: 'после «' + fm[1].toLowerCase() + '» частица «не» пишется раздельно' });
    }
    const contrast = /(?<![\p{L}\p{N}_-])(не)([а-яё]{3,}),[ \u00a0]+а[ \u00a0]+([а-яё]{3,})(?![\p{L}\p{N}_-])/giu;
    while ((fm = contrast.exec(text)) !== null) {
      const x = fm[2].toLowerCase();
      const y = fm[3].toLowerCase();
      const tail = w => w.slice(-2).replace(/^и(?=е$)/, 'ы').replace(/^и(?=х$)/, 'ы');
      if (strictZipf('ru', x) < PARAMS.notApartZipf || strictZipf('ru', y) < PARAMS.poolZipf || tail(x) !== tail(y) || y === 'не') continue;
      changes.push({ from: fm[1] + fm[2], to: fm[1] + ' ' + fm[2], index: fm.index, options: [], why: 'при противопоставлении с «а» частица «не» пишется раздельно' });
    }
    const ADJ_END = '(?:ый|ая|ое|ые|ого|ой|ую|ым|ых|ыми|ому|ом|ий|яя|ее|ие|его|ей|юю|им|их|ими|ему|ем)';
    const numbered = new RegExp('(?<![\\p{L}\\p{N}_.,-])(\\d+|[A-ZА-ЯЁ])([ \\u00a0]?)((?:процентн|миллионн|миллиардн|тысячн|кратн|этажн|комнатн|градусн|минутн|секундн|месячн|недельн|метров|километров|сантиметров|миллиметров|литров|граммов|килограммов|тонн|ваттн|вольтн|битн|разрядн|ядерн|канальн|образн|дюймов|летн|дневн|часов)' + ADJ_END + '|лети[еяюи]|летием)(?![\\p{L}\\p{N}_-])', 'gu');
    while ((fm = numbered.exec(text)) !== null) {
      const word = fm[3].toLowerCase();
      if (fm[2] && (/^(?:летн|дневн)/.test(word) || (/^часов/.test(word) && !/(?:ой|ая|ое|ую|ого|ом|ому)$/.test(word)))) continue;
      if (/^[A-ZА-ЯЁ]$/.test(fm[1]) && !word.startsWith('образн')) continue;
      if (/^[А-ЯЁ]$/.test(fm[1]) && fm[2] && atSentenceStart(text, fm.index)) continue;
      if (!/^(?:лети|образн|дюймов|процентн|этажн|комнатн|кратн|градусн|тысячн|миллионн|миллиардн)/.test(word) && ['пяти', 'двух', 'трех', 'десяти', 'сто', 'много', 'одно'].every(n => strictZipf('ru', n + word) < PARAMS.poolZipf)) continue;
      changes.push({ from: fm[0], to: fm[1] + '-' + fm[3], index: fm.index, options: [], why: 'число со словом пишется через дефис' });
    }
    const repeat = /(?<![\p{L}\p{N}_-])([а-яё]{4,})((?:[ \u00a0]+\1)+)(?![\p{L}\p{N}_-])/giu;
    while ((fm = repeat.exec(text)) !== null) {
      const word = fm[1].toLowerCase();
      if (!REPEAT_WORDS.test(word)) continue;
      const parts = fm[0].split(/[ \u00a0]+/);
      if (parts.some(x => x !== parts[0] && x.toLowerCase() !== word)) continue;
      changes.push({ from: fm[0], to: parts.join('-'), index: fm.index, options: [], why: 'повтор слова для усиления пишется через дефис' });
    }
    const length = /(?<![\p{L}\p{N}_-])(длинна|длинной|длинну|длинне)(?![\p{L}\p{N}_-])/giu;
    while ((fm = length.exec(text)) !== null) {
      const word = fm[1].toLowerCase();
      const before = wordBefore(text, fm.index);
      const after = text.slice(fm.index + fm[0].length);
      if (word === 'длинна' && LENGTH_ADJ_BEFORE.has(before)) continue;
      if (word === 'длинной' && !/^[ \u00a0]+(?:\d|около|до|примерно|почти|более|менее|больше|меньше|не\s+более|в\s+\d)/iu.test(after)) continue;
      const to = { длинна: 'длина', длинной: 'длиной', длинну: 'длину', длинне: 'длине' }[word];
      changes.push({ from: fm[0], to: applyCase(fm[0], to), index: fm.index, options: [], why: 'длина (существительное) с одной н' });
    }
    const pleased = /(?<![\p{L}\p{N}_-])(не)[ \u00a0]+(доволен|довольна|довольны)(?![\p{L}\p{N}_-])/giu;
    while ((fm = pleased.exec(text)) !== null) {
      const before = wordBefore(text, fm.index);
      const after = text.slice(fm.index + fm[0].length);
      if (HARDLY_BEFORE.has(before) || /^[ \u00a0]*,?[ \u00a0]*а[ \u00a0]/u.test(after) || /^[ \u00a0]*ли(?![а-яё])/iu.test(after)) continue;
      changes.push({ from: fm[0], to: fm[1] + fm[2].toLowerCase(), index: fm.index, options: [], why: '«недоволен» пишется слитно' });
    }
    const account = /(?<![\p{L}\p{N}_-])(на)[ \u00a0]+(сч[её]т)[ \u00a0]+([а-яё]+)(?![\p{L}\p{N}_-])/giu;
    while ((fm = account.exec(text)) !== null) {
      const next = fm[3].toLowerCase();
      if (ACCOUNT_OF.has(next) || !/(?:а|я|ы|и|у|ю|ов|ев|ей|ого|его|ой|ей|ых|их)$/.test(next) || strictZipf('ru', next) < PARAMS.poolZipf) continue;
      const head = text.slice(fm.index, fm.index + fm[0].length - fm[3].length).replace(/[ \u00a0]+$/, '');
      changes.push({ from: head, to: applyCase(fm[1], 'на') + fm[2].toLowerCase(), index: fm.index, options: [], why: '«насчёт» (о чём-то) пишется слитно' });
    }
    const autumn = /(?<![\p{L}\p{N}_-])(осень)[ \u00a0]+([а-яё]+)(?![\p{L}\p{N}_-])/giu;
    while ((fm = autumn.exec(text)) !== null) {
      const next = fm[2].toLowerCase();
      const before = wordBefore(text, fm.index);
      if (PREPOSITIONS_RU.has(before) || /(?:ая|яя|ой|ей|ую|юю)$/.test(before)) continue;
      if (!(/(?:ый|ий|ое|ее|ые|ие|ого|его|ым|им|ых|их)$/.test(next) || VERY_NEXT.has(next)) || strictZipf('ru', next) < PARAMS.poolZipf) continue;
      changes.push({ from: fm[1], to: applyCase(fm[1], 'очень'), index: fm.index, options: [], why: 'опечатка (с и ч рядом на клавиатуре)' });
    }
    const particle = /(?<![\p{L}\p{N}_-])([а-яё]+)[ \u00a0]+[-–][ \u00a0]+(то|либо|нибудь|таки)(?![\p{L}\p{N}_-])/giu;
    while ((fm = particle.exec(text)) !== null) {
      if (!PARTICLE_HOSTS.test(fm[1].toLowerCase())) continue;
      changes.push({ from: fm[0], to: fm[1] + '-' + fm[2], index: fm.index, options: [], why: 'частица пишется через дефис без пробелов' });
    }
    const taki = /(?<![\p{L}\p{N}_-])([а-яё]{3,})[ \u00a0]+(таки)(?![\p{L}\p{N}_-])/giu;
    while ((fm = taki.exec(text)) !== null) {
      const verb = fm[1].toLowerCase();
      const inf = verb.replace(/л(?:ся|ась|ось|ись)$/, 'ться').replace(/л[аои]?$/, 'ть');
      if (inf === verb || ADJECTIVAL.test(verb) || strictZipf('ru', verb) < PARAMS.poolZipf || strictZipf('ru', inf) < PARAMS.takiInfZipf) continue;
      changes.push({ from: fm[0], to: fm[1] + '-' + fm[2], index: fm.index, options: [], why: 'после глагола «-таки» пишется через дефис' });
    }
    const toby = /(?<![\p{L}\p{N}_-])(что)([ \u00a0]+)(бы)(?![\p{L}\p{N}_-])/giu;
    const conc = concessives(text);
    let m;
    while ((m = toby.exec(text)) !== null) {
      const end = m.index + m[0].length;
      if (conc.some(c => c.start === m.index)) continue;
      const [a, z] = tokenBounds(text, m.index, end);
      if (SKIP_TOKEN_RE.test(text.slice(a, z))) continue;
      const after = wordsAfter(text, end, 3);
      if (after.some(w => CHTOBY_NOT_BEFORE.has(w))) continue;
      const before = wordBefore(text, m.index);
      if (CHTOBY_NOT_AFTER.has(before) || before === 'во') continue;
      if (after.length > 0 && m[1][0] !== m[1][0].toLowerCase() && atSentenceStart(text, m.index)) continue;
      changes.push({ from: m[0], to: applyCase(m[0], 'чтобы'), index: m.index, options: [] });
    }
    const hyph = /(?<![\p{L}\p{N}_-])([а-яё]{2,})-([а-яё]{2,})(?![\p{L}\p{N}_-])/giu;
    while ((m = hyph.exec(text)) !== null) {
      const a = m[1].toLowerCase();
      const b = m[2].toLowerCase();
      if (HYPHEN_PARTICLE.has(b) || HYPHEN_PREFIX.has(a)) continue;
      const joined = a + b;
      if (lang.zipf('ru', joined) < PARAMS.hyphenZipf) continue;
      const [x, y] = tokenBounds(text, m.index, m.index + m[0].length);
      if (SKIP_TOKEN_RE.test(text.slice(x, y))) continue;
      if (m[1][0] !== m[1][0].toLowerCase() && !atSentenceStart(text, m.index)) continue;
      changes.push({ from: m[0], to: applyCase(m[0], joined), index: m.index, options: [] });
    }
    const tito = new RegExp('(?<![\\p{L}\\p{N}_-])(' + TO_WORDS + '|как)([ \\u00a0]+)(то)(?![\\p{L}\\p{N}_-])', 'giu');
    while ((m = tito.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const tail = text.slice(end);
      if (/^\s*,/.test(tail)) continue;
      if (m[1].toLowerCase() === 'как') {
        const next = wordsAfter(text, end, 1)[0];
        if (!(next === undefined || KAK_TO_NEXT.has(next) || (VERBISH.test(next) && !ADJECTIVAL.test(next)))) continue;
      }
      const [x, y] = tokenBounds(text, m.index, end);
      if (SKIP_TOKEN_RE.test(text.slice(x, y))) continue;
      if (m[1].toLowerCase() === 'что') {
        const next = wordsAfter(text, end, 1)[0];
        if (!next || CHTO_TO_NEXT.has(next) || CHTOBY_NOT_AFTER.has(wordBefore(text, m.index))) continue;
      }
      changes.push({ from: m[0], to: applyCase(m[0], m[1].toLowerCase() + '-то'), index: m.index, options: [] });
    }
    const bound = (from, to) => {
      const [x, y] = tokenBounds(text, from, to);
      return SKIP_TOKEN_RE.test(text.slice(x, y));
    };
    const cutTo = new RegExp('(?<![\\p{L}\\p{N}_-])(' + TO_WORDS + '|как)-т(?![\\p{L}\\p{N}_-])', 'giu');
    while ((m = cutTo.exec(text)) !== null) {
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[1] + '-то', index: m.index, options: [], why: 'частица -то' });
    }
    const glue = /(?<![\p{L}\p{N}_-])([а-яё]+)-(же|ж|ли|ль|бы|б|что|я|ты|мы|вы|он|она|оно|они|мне|тебе|нам|вам)(?![\p{L}\p{N}_-])/giu;
    while ((m = glue.exec(text)) !== null) {
      const left = m[1].toLowerCase();
      if (left.length < 2 || left === m[2].toLowerCase() || (m[2].toLowerCase() === 'что' && left === 'кое')) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[1] + ' ' + m[2], index: m.index, options: [], why: 'пишется раздельно' });
    }
    const twice = /(?<![\p{L}\p{N}_-])(в|во|на|с|со|к|ко|у|по|за|из|от|до|для|при|об|обо|без|под|над|про|через|и|или|но|the|a|an|to|of|in|and|on|for|at|with|from|by)([ \u00a0]+)(\1)(?![\p{L}\p{N}_-])/giu;
    while ((m = twice.exec(text)) !== null) {
      if (m[1].toLowerCase() !== m[3].toLowerCase() || bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[1], index: m.index, options: [], why: 'повтор слова' });
    }
    const an = /(?<![\p{L}\p{N}_-])(ан)([ \u00a0]+)([а-яё]+)/giu;
    while ((m = an.exec(text)) !== null) {
      if (AN_NEXT.has(m[3].toLowerCase()) || bound(m.index, m.index + m[1].length)) continue;
      changes.push({ from: m[1], to: applyCase(m[1], 'на'), index: m.index, options: [], why: 'опечатка' });
    }
    const during = /(?<![\p{L}\p{N}_-])(в[ \u00a0]+)(течении)([ \u00a0]+)([а-яё]+|\d)/giu;
    while ((m = during.exec(text)) !== null) {
      if (!/^\d/.test(m[4]) && !DURING_NEXT.has(m[4].toLowerCase())) continue;
      changes.push({ from: m[2], to: applyCase(m[2], 'течение'), index: m.index + m[1].length, options: [], why: 'в течение (о времени)' });
    }
    const about = /(?<![\p{L}\p{N}_-])(при|о|об|обо)([ \u00a0]+)([а-яё]+[нт]ие)(?![\p{L}\p{N}_-])/giu;
    while ((m = about.exec(text)) !== null) {
      const word = m[3];
      const fixed = word.slice(0, -2) + 'ии';
      if (lang.zipf('ru', fixed.toLowerCase()) < PARAMS.poolZipf || bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: word, to: applyCase(word, fixed), index: m.index + m[1].length + m[2].length, options: [], why: 'окончание после «' + m[1].toLowerCase() + '»' });
    }
    const poAdverb = /(?<![\p{L}\p{N}_-])по([а-яё]{2,}(?:ому|ему))(?![\p{L}\p{N}_-])/giu;
    while ((m = poAdverb.exec(text)) !== null) {
      const whole = m[0].toLowerCase();
      if (knownZipf('ru', whole) >= PARAMS.suspectZipf || lang.validWord('ru', whole) || lang.zipf('ru', m[1].toLowerCase()) < PARAMS.poolZipf) continue;
      if (PO_DETERMINER.test(m[1].toLowerCase()) && !PO_ADVERB_OK.has(m[1].toLowerCase())) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[0].slice(0, 2) + '-' + m[1], index: m.index, options: [], why: 'пишется через дефис' });
    }
    const poSpace = /(?<![\p{L}\p{N}_-])(по)([ \u00a0]+)([а-яё]{2,}(?:ому|ему))(?![\p{L}\p{N}_-])/giu;
    while ((m = poSpace.exec(text)) !== null) {
      const adj = m[3].toLowerCase();
      if ((PO_DETERMINER.test(adj) && !PO_ADVERB_OK.has(adj)) || lang.zipf('ru', adj) < PARAMS.poolZipf) continue;
      const end = m.index + m[0].length;
      const next = wordsAfter(text, end, 1)[0];
      const punct = /^[ \u00a0]*(?:[,.;:!?…)]|$)/.test(text.slice(end));
      const verb = next !== undefined && (next === 'не' || (FINITE_OR_INF.test(next) && !ADJECTIVAL.test(next)));
      if ((!punct && !verb) || bound(m.index, end)) continue;
      changes.push({ from: m[0], to: m[1] + '-' + m[3], index: m.index, options: [], why: 'пишется через дефис' });
    }
    const poHyphen = /(?<![\p{L}\p{N}_-])(по)-([а-яё]{3,})(?![\p{L}\p{N}_-])/giu;
    while ((m = poHyphen.exec(text)) !== null) {
      const rest = m[2].toLowerCase();
      if (/(?:ому|ему|ски|цки|ьи|ьему)$/.test(rest) || bound(m.index, m.index + m[0].length)) continue;
      const glued = 'по' + rest;
      if (lang.zipf('ru', glued) >= PARAMS.poolZipf) {
        changes.push({ from: m[0], to: m[1] + m[2], index: m.index, options: [], why: 'пишется слитно' });
      } else if (lang.zipf('ru', rest) >= PARAMS.poolZipf && !/(?:ее|ей|ше|же)$/.test(rest)) {
        changes.push({ from: m[0], to: m[1] + ' ' + m[2], index: m.index, options: [], why: 'пишется раздельно' });
      }
    }
    const stray = /(?<![\p{L}\p{N}_;:/.-])([A-Za-z]+);([A-Za-z]+)(?![\p{L}\p{N}_;:/.-])/gu;
    while ((m = stray.exec(text)) !== null) {
      const joined = m[1] + m[2];
      if (lang.zipf('en', joined) < PARAMS.poolZipf || (lang.zipf('en', m[1]) >= PARAMS.poolZipf && lang.zipf('en', m[2]) >= PARAMS.poolZipf)) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: joined, index: m.index, options: [], why: 'лишняя клавиша' });
    }
    const also = /(?<![\p{L}\p{N}_-])(а)([ \u00a0]+)(так)([ \u00a0]+)(же)(?![\p{L}\p{N}_-])/giu;
    while ((m = also.exec(text)) !== null) {
      const end = m.index + m[0].length;
      if (/^\s*,/.test(text.slice(end)) || wordsAfter(text, end, 3).includes('как') || bound(m.index, end)) continue;
      const from = text.slice(m.index + m[1].length + m[2].length, end);
      changes.push({ from, to: applyCase(from, 'также'), index: m.index + m[1].length + m[2].length, options: [], why: 'пишется слитно' });
    }
    const alsoStart = /(?:^|[.!?…\n][ \u00a0)]*)(так)([ \u00a0]+)(же)(?![\p{L}\p{N}_-])/giu;
    while ((m = alsoStart.exec(text)) !== null) {
      const from = m[1] + m[2] + m[3];
      const index = m.index + m[0].length - from.length;
      const end = index + from.length;
      const next = wordsAfter(text, end, 6);
      const cp = PARAMS.ctx ? lang.corpus() : null;
      if (/^[ \u00a0]*[,.!?…:;-]/.test(text.slice(end)) || !next.length || next.includes('как') || (/о$/.test(next[0]) && (!cp || cp.count('так ' + next[0]) >= PARAMS.alsoAdverbMin)) || ['и', 'самое', 'самый', 'самая', 'самые', 'же'].includes(next[0]) || bound(index, end)) continue;
      changes.push({ from, to: applyCase(from, 'также'), index, options: [], why: '«также» (тоже) пишется слитно' });
    }
    const priChem = /(?<![\p{L}\p{N}_-])(при)([ \u00a0]+)(ч[её]м)(?![\p{L}\p{N}_-])/giu;
    while ((m = priChem.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const before = wordBefore(text, m.index);
      const next = wordsAfter(text, end, 1)[0];
      const rest = text.slice(m.index);
      const stop = rest.search(/[.!?…\n]/);
      if (before === 'ни' || before === 'не' || next === undefined || ['тут', 'здесь', 'же', 'вообще', 'именно', 'это', 'там', 'тогда', 'я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они'].includes(next)) continue;
      if ((stop >= 0 && rest[stop] === '?') || bound(m.index, end)) continue;
      changes.push({ from: m[0], to: applyCase(m[0], 'причем'), index: m.index, options: [], why: 'пишется слитно' });
    }
    for (const c of conc) {
      if (c.weak || bound(c.index, c.index + 2)) continue;
      changes.push({ from: text.slice(c.index, c.index + 2), to: text[c.index] === 'Н' ? 'Ни' : 'ни', index: c.index, options: [], why: '«ни» в оборотах «кто бы ни», «где бы ни»' });
    }
    ODET.lastIndex = 0;
    while ((m = ODET.exec(text)) !== null) {
      if (bound(m.index, m.index + m[0].length) || (clothed(text, m.index + m[0].length) !== true && !clothNear(text, m.index, m.index + m[0].length))) continue;
      const up = m[1][0] === 'О';
      changes.push({ from: m[0], to: (m[1] === 'ОД' ? 'НАД' : up ? 'Над' : 'над') + m[2], index: m.index, options: [], why: 'надеть что-то, одеть кого-то' });
    }
    const euphony = /(?<![\p{L}\p{N}_-])([вск])([ \u00a0]+)([а-яё]+)/giu;
    while ((m = euphony.exec(text)) !== null) {
      const p0 = m[1].toLowerCase();
      const w = m[3].toLowerCase();
      if ((m[3].length > 1 && m[3] === m[3].toUpperCase()) || !/[аеёиоуыэюя]/.test(w.slice(0, 3))) continue;
      const many = /^(?:мне|мной|многи[ехм]|многими|многое|многом)$/.test(w);
      const need = p0 === 'в' ? /^[вф][^аеёиоуыэюяй]/.test(w) || many : p0 === 'с' ? /^(?:[сзшж][^аеёиоуыэюяй]|вс)/.test(w) || many : /^вс/.test(w) || many;
      if (!need || bound(m.index, m.index + 1)) continue;
      changes.push({ from: m[1], to: m[1] + (m[1] === m[1].toUpperCase() ? 'О' : 'о'), index: m.index, options: [], why: 'предлог с «о»' });
    }
    const notAdj = /(?<![\p{L}\p{N}_-])(не)([ \u00a0]+)([а-яё]{4,})(?![\p{L}\p{N}_-])/giu;
    while ((m = notAdj.exec(text)) !== null) {
      const adj = m[3].toLowerCase();
      const adverb = /[^аеёиоуыэюяй]о$/.test(adj) && !NOT_ADVERB.has(adj);
      if (!adverb && (!/(?:ый|ий|ой|ая|яя|ое|ые|ие|ым|им|ых|их|ую|юю|ыми|ими)$/.test(adj) || /(?:ние|тие|вие|чие)$/.test(adj) || PARTICIPLE.test(adj))) continue;
      const joined = 'не' + adj;
      if (lang.zipf('ru', joined) < (adverb ? PARAMS.notAdverbZipf : PARAMS.notJoinZipf) || lang.zipf('ru', adj) < PARAMS.poolZipf) continue;
      if (adverb && infinitive(wordsAfter(text, m.index + m[0].length, 1)[0] || '')) continue;
      const before = wordBefore(text, m.index);
      const after = wordsAfter(text, m.index + m[0].length, 3);
      if (NOT_SEPARATE.has(before) || after.some(w => w === 'а') || /^\s*,\s*а(?![а-яё])/i.test(text.slice(m.index + m[0].length))) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: applyCase(m[0], joined), index: m.index, options: [], why: 'не с прилагательным слитно' });
    }
    const needless = /(?<![\p{L}\p{N}_-])(ненужно|ненадо|неможно)([ \u00a0]+)([а-яё]+)/giu;
    while ((m = needless.exec(text)) !== null) {
      if (!infinitive(m[3].toLowerCase())) continue;
      changes.push({ from: m[1], to: applyCase(m[1], 'не ' + m[1].toLowerCase().slice(2)), index: m.index, options: [], why: 'пишется раздельно' });
    }
    const etomu = /(?<![\p{L}\p{N}_-])(по)([ \u00a0]+)(этому)(?![\p{L}\p{N}_-])/giu;
    while ((m = etomu.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const tail = text.slice(end);
      const next = wordsAfter(text, end, 1)[0];
      const punct = /^\s*[,.;:!?…)]|^\s*$/.test(tail);
      const cp = PARAMS.ctx ? lang.corpus() : null;
      const verbLike = next && /(?:у|ю)$/.test(next) && cp && cp.count('я ' + next) > cp.count('по ' + next) + cp.count('к ' + next);
      const same = next === 'же' && /(?:у|ю|ому|ему)$/.test(wordsAfter(text, end, 2)[1] || '');
      if (same) continue;
      const other = next && cp && !/(?:у|ю|ому|ему)$/.test(next) && next !== 'же' && /^[а-яё]+$/.test(next) && cp.count('этому ' + next) === 0;
      if (!punct && !(next && POETOMU_BEFORE.has(next)) && !verbLike && !other) continue;
      const [a, z] = tokenBounds(text, m.index, end);
      if (SKIP_TOKEN_RE.test(text.slice(a, z))) continue;
      changes.push({ from: m[0], to: applyCase(m[0], 'поэтому'), index: m.index, options: [] });
    }
    changes.push(...niRules(text, bound));
    const poMore = /(?<![\p{L}\p{N}_-])(по)([ \u00a0]+)([а-яё]{2,}(?:ее|ей|ше|же|че|ще|ре|ле))(?![\p{L}\p{N}_-])/giu;
    while ((m = poMore.exec(text)) !== null) {
      const w = m[3].toLowerCase().replace(/ё/g, 'е');
      const end = m.index + m[0].length;
      if (PO_NOT_MORE.has(w) || (!/е[ей]$/.test(w) && !COMPARATIVES.has(w)) || strictZipf('ru', 'по' + w) === 0 || bound(m.index, end)) continue;
      const next = wordsAfter(text, end, 1)[0] || '';
      if ((w.endsWith('ей') && /[еиюуойя]$/.test(next) && !/^\s*[,.!?;:)…]/.test(text.slice(end))) || ['части', 'мере', 'степени'].includes(next) || (w === 'ниже' && ADJECTIVAL.test(next))) continue;
      changes.push({ from: m[0], to: applyCase(m[1], 'по') + m[3], index: m.index, options: [], why: '«по» со сравнительной степенью пишется слитно' });
    }
    return changes;
  }

  const PO_NOT_MORE = new Set(['уже', 'тоже', 'же', 'более', 'менее']);
  const COMPARATIVES = new Set('больше меньше дальше раньше позже лучше хуже выше шире тише старше младше моложе дороже дешевле короче громче крепче легче мягче жарче ярче строже глубже туже хлеще проще чаще толще слаще жестче жёстче резче глаже чище гуще площе реже ближе круче звонче горче тоньше ниже'.split(' '));

  const NI_ONE = /(?<![\p{L}\p{N}_-])(не)[ \u00a0]+((?:(?:в|во|на|об|о|из|у|с|со|к|ко|по|за|от|до|для|при|без|под|над)[ \u00a0]+)?(?:одного|одной|одном|одним|одних|как(?:ой|ая|ое|ие|ого|ому|им|ом|ую|их|ими)(?![\p{L}\p{N}_]*-)))(?![\p{L}\p{N}_-])/giu;
  const NI_PAIR = /(?<![\p{L}\p{N}_-])(ни)[ \u00a0]+([а-яё]+)[ \u00a0]+((?:и[ \u00a0]+)?)(не)[ \u00a0]+([а-яё]+)(?![\p{L}\p{N}_-])/giu;
  const NI_QUANT = new Set(['один', 'одна', 'одно', 'одни', 'разу', 'капли', 'слова', 'шагу', 'минуты', 'секунды', 'грамма', 'копейки', 'звука', 'дня', 'часу', 'на', 'в', 'с', 'у', 'к', 'о', 'за', 'по', 'от', 'до', 'из']);

  function clauseAround(text, start, end) {
    const left = text.slice(0, start);
    const from = Math.max(left.lastIndexOf('.'), left.lastIndexOf('!'), left.lastIndexOf('?'), left.lastIndexOf(';'), left.lastIndexOf('\n')) + 1;
    const rest = text.slice(end);
    const stop = rest.search(/[.!?;\n]/);
    return { before: text.slice(from, start), after: stop < 0 ? rest : rest.slice(0, stop) };
  }

  function niRules(text, bound) {
    const out = [];
    let m;
    NI_ONE.lastIndex = 0;
    while ((m = NI_ONE.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const { before, after } = clauseAround(text, m.index, end);
      const negated = /(?:^|[^\p{L}])(?:не|нет|ни)[ \u00a0]+\p{L}/iu.test(before.split(/,/).slice(-1)[0] + ' ') || /(?:^|[^\p{L}])(?:не|нет|нету|ни)(?![\p{L}])/iu.test(after.split(/[,—]/)[0]);
      if (!negated || /(?:^|[^\p{L}])а(?![\p{L}])/iu.test(after.split(/[.!?;]/)[0].slice(0, 40)) || HARDLY_BEFORE.has(wordBefore(text, m.index)) || bound(m.index, end)) continue;
      out.push({ from: m[1], to: m[1][0] === 'Н' ? 'Ни' : 'ни', index: m.index, options: [], why: '«ни одного», «ни о каком» при отрицании' });
    }
    const cp = PARAMS.ctx ? lang.corpus() : null;
    NI_PAIR.lastIndex = 0;
    while (cp && (m = NI_PAIR.exec(text)) !== null) {
      const a = m[2].toLowerCase();
      const b = m[5].toLowerCase();
      if (NI_QUANT.has(a) || VERBISH.test(b) || /(?:у|ю|ем|им|ешь|ишь|ете|ите)$/.test(b) || shortParticiple(b) || strictZipf('ru', b) < PARAMS.poolZipf) continue;
      const ni = cp.count('ни ' + b);
      if (ni < PARAMS.niPairMin || ni <= cp.count('не ' + b)) continue;
      const index = text.lastIndexOf(m[4], m.index + m[0].length - m[5].length);
      if (bound(index, index + 2)) continue;
      out.push({ from: m[4], to: m[4][0] === 'Н' ? 'Ни' : 'ни', index, options: [], why: 'повторяющийся союз «ни ... ни»' });
    }
    return out;
  }

  function verbEndings(text) {
    const changes = [];
    const parts = [...text.matchAll(/[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)*|[^А-Яа-яЁё]+/g)];
    for (let i = 2; i < parts.length; i++) {
      const word = parts[i][0];
      if (!/^[А-Яа-яЁё]{5,}$/.test(word) || !/^ +$/.test(parts[i - 1][0])) continue;
      const prev = parts[i - 1].index > 0 && parts[i - 2] ? parts[i - 2][0].toLowerCase() : '';
      const lower = word.toLowerCase();
      let fixed = null;
      const back = k => (parts[i - k] ? parts[i - k][0].toLowerCase() : '');
      const dativeAt = DATIVE.has(prev) ? 4 : prev === 'не' && DATIVE.has(back(4)) ? 6 : 0;
      const governor = dativeAt ? back(dativeAt) : '';
      if (IMPERSONAL[lower] && dativeAt && !INFINITIVE_AFTER.has(governor) && !(VERBISH.test(governor) && !ADJECTIVAL.test(governor))) fixed = IMPERSONAL[lower];
      else if (lower.endsWith('ться') && SUBJECT_BEFORE_FINITE.has(prev)) fixed = lower.slice(0, -4) + 'тся';
      else if (lower.endsWith('тся') && !lower.endsWith('ться') && INFINITIVE_AFTER.has(prev)) fixed = lower.slice(0, -3) + 'ться';
      if (!fixed || lang.zipf('ru', fixed) < PARAMS.verbZipf) continue;
      changes.push({ from: word, to: applyCase(word, fixed), index: parts[i].index, options: [] });
    }
    return changes;
  }

  function reason(from, to) {
    const a = from.toLowerCase().replace(/ё/g, 'е');
    const b = to.toLowerCase().replace(/ё/g, 'е');
    if (from.toLowerCase() === to.toLowerCase()) return 'заглавная буква';
    if (a === b) return 'буква ё';
    const sa = a.replace(/[\s\u00a0-]+/g, '');
    const sb = b.replace(/[\s\u00a0-]+/g, '');
    if (sa === sb) {
      if (b.includes('-')) return 'пишется через дефис';
      if (/[\s\u00a0]/.test(b)) return 'пишется раздельно';
      return 'пишется слитно';
    }
    if (a.replace(/ться$/, 'тся') === b || a.replace(/тся$/, 'ться') === b) return '-тся или -ться';
    const kind = edits1(a, pair.native() === 'ru' ? (/[а-я]/.test(a) ? 'ru' : 'en') : pair.codeOf(a)).get(b);
    return ['confuse', 'voice', 'softsign', 'ortho', 'nn', 'tsya'].includes(kind) ? 'орфография' : 'опечатка';
  }

  let learned = new Map();
  let learnedRe = null;
  let skipWords = new Set();

  function setLearned(entries) {
    learned = new Map();
    skipWords = new Set();
    for (const [from, to] of Object.entries(entries || {})) {
      if (typeof to !== 'string') continue;
      const key = from.toLowerCase().replace(/[\s\u00a0]+/g, ' ').trim();
      if (!key) continue;
      learned.set(key, to.toLowerCase());
      if (!key.includes(' ')) skipWords.add(key);
      skipWords.add(to.toLowerCase());
    }
    learnedRe = null;
    if (learned.size === 0) return;
    const keys = [...learned.keys()].sort((x, y) => y.length - x.length || (x < y ? -1 : 1));
    const body = keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ \\u00a0]+')).join('|');
    learnedRe = new RegExp(`(?<![\\p{L}\\p{N}_-])(?:${body})(?![\\p{L}\\p{N}_-])`, 'giu');
  }

  function applyLearned(text) {
    const own = { changes: [], ranges: [] };
    if (!learnedRe) return own;
    learnedRe.lastIndex = 0;
    let m;
    while ((m = learnedRe.exec(text)) !== null) {
      const to = learned.get(m[0].toLowerCase().replace(/[\s\u00a0]+/g, ' '));
      if (to === undefined) continue;
      own.ranges.push({ start: m.index, end: m.index + m[0].length });
      if (to === m[0].toLowerCase().replace(/[\s\u00a0]+/g, ' ')) continue;
      own.changes.push({ from: m[0], to: applyCase(m[0], to), index: m.index, options: [], why: 'как ты выбирал раньше' });
    }
    return own;
  }

  function keepGaps(from, to) {
    const a = from.match(/\s+/g);
    const b = to.match(/\s+/g);
    if (!a || !b || a.length !== b.length) return to;
    let k = 0;
    return to.replace(/\s+/g, () => a[k++]);
  }

  function applyChanges(text, changes, spans) {
    const out = [];
    let last = 0;
    let size = 0;
    for (const c of changes) {
      if (c.index < last) continue;
      const gap = text.slice(last, c.index);
      const to = keepGaps(c.from, c.to);
      out.push(gap, to);
      size += gap.length;
      if (spans) spans.push([size, size + to.length]);
      size += to.length;
      last = c.index + c.from.length;
    }
    out.push(text.slice(last));
    return out.join('');
  }

  function shortCandidate(lower, code) {
    const pool = [];
    for (const [cand, kind] of edits1(lower, code)) {
      if (kind === 'sub' || kind === 'extra' || kind === 'edge' || rude(code, cand)) continue;
      const z = strictZipf(code, cand);
      if (z >= PARAMS.shortAmbiguityZipf) pool.push({ cand, kind, z });
    }
    pool.sort((a, b) => b.z - a.z);
    if (pool.length > 0 && pool[0].kind === 'swap' && pool[0].z >= PARAMS.shortFloor && (pool.length === 1 || pool[1].z <= pool[0].z - PARAMS.shortGap)) return pool[0].cand;
    if (code === 'ru' && lower.includes('ш')) {
      const hushed = lower.replace(/ш/g, 'щ');
      if (strictZipf(code, hushed) >= PARAMS.pickZipf) return hushed;
    }
    return null;
  }

  function latinTokens(text) {
    const native = pair.native();
    const list = [];
    const tokenRe = /\S+/g;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      const tok = m[0];
      if (SKIP_TOKEN_RE.test(tok)) continue;
      const re = /\p{L}[\p{L}\p{M}]*(?:['’][\p{L}\p{M}]+)*/gu;
      let pm;
      while ((pm = re.exec(tok)) !== null) {
        const word = pm[0];
        const start = m.index + pm.index;
        const before = tok[pm.index - 1];
        const after = tok[pm.index + word.length];
        if ((after && /[\d-]/.test(after)) || (before && /[\d-]/.test(before))) continue;
        if (word.length > PARAMS.maxWordLen || (word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase())) continue;
        if (/\p{Ll}\p{Lu}/u.test(word)) continue;
        if (word[0] !== word[0].toLowerCase() && !atSentenceStart(text, start)) continue;
        const bare = word.length === tok.length || (word.length === tok.replace(/^[(«"„¿¡]+|[,.;:!?…)»"“]+$/g, '').length && tok.replace(/^[(«"„¿¡]+/, '').startsWith(word));
        const own = /[^\x00-\x7f]/.test(word) && pair.codeOf(word) === native;
        const kn = latin.known(native, word);
        const ke = latin.known('en', word);
        const zn = lang.zipf(native, word.toLowerCase());
        const ze = lang.zipf('en', word.toLowerCase());
        const lead = latin.PARAMS.englishZipf;
        const code = own || (kn && !ke) ? native : ke && !kn ? 'en' : kn && ke && ze >= lead && ze > zn + 1 ? 'en' : kn && ke && zn >= lead && zn > ze + 1 ? native : latin.sentenceLang(text, start);
        const cut = code === native && !kn ? Math.max(word.lastIndexOf("'"), word.lastIndexOf('’')) : -1;
        if (cut > 0 && latin.known(native, word.slice(cut + 1))) {
          list.push({ word: word.slice(cut + 1), start: start + cut + 1, code, bare: false });
          continue;
        }
        if (/['’]/.test(word) && !kn) continue;
        list.push({ word, start, code, bare });
      }
    }
    return list;
  }

  function wordTokens(text) {
    if (pair.latinOnly()) return latinTokens(text);
    const native = pair.native();
    const cyr = pair.script(native) === 'Cyrillic';
    const nativeChar = native === 'ru' ? /[А-Яа-яЁё]/ : cyr ? new RegExp(`[${pair.cls(native)}\u0400-\u04ff]`) : new RegExp(`[${pair.cls(native)}\\p{Script=${pair.script(native)}}]`, 'u');
    const nativeHead = new RegExp(`^[${pair.cls(native)}]+`);
    const joined = native === 'ru' ? /'/ : new RegExp(`['\u2019\u02bc${pair.get().joiners && pair.get().joiners[native] ? pair.get().joiners[native].replace(/[\\\]\[^-]/g, '\\$&') : ''}]`);
    const nativeOther = new RegExp(`[^${pair.cls(native)}'\u2019\u02bc\\P{L}]`, 'u');
    const nativeTail = new RegExp(`[${pair.cls(native)}]+$`);
    const list = [];
    const tokenRe = /\S+/g;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      const tok = m[0];
      if (SKIP_TOKEN_RE.test(tok)) continue;
      for (const code of pair.spell() ? [native, 'en'] : ['en']) {
        const re = new RegExp(pair.partRe(code).source, 'g');
        let pm;
        while ((pm = re.exec(tok)) !== null) {
          const word = pm[0];
          const start = m.index + pm.index;
          const before = tok[pm.index - 1];
          const after = tok[pm.index + word.length];
          const other = code === 'en' ? nativeChar : native === 'ru' ? /[A-Za-z]/ : nativeOther;
          if ((before && other.test(before)) || (after && other.test(after))) continue;
          const bare = word.length === tok.length || (PARAMS.bareTrim && word.length === tok.replace(/^[(«"„]+|[,.;:!?…)»"“]+$/g, '').length && tok.replace(/^[(«"„]+/, '').startsWith(word));
          const tailPart = after === '-' ? (tok.slice(pm.index + word.length + 1).match(nativeHead) || [''])[0].toLowerCase() : '';
          const headPart = before === '-' ? (tok.slice(0, pm.index - 1).match(nativeTail) || [''])[0].toLowerCase() : '';
          const particle = code === 'ru' && (after !== '-' || HYPHEN_PARTICLE.has(tailPart)) && (before !== '-' || headPart === 'кое') && (after === '-' || before === '-');
          const partner = before === '-' ? headPart : tailPart;
          const half = code === 'ru' && !particle && before === '-' && after !== '-' && word.length >= 5 && partner.length >= 4
            && (knownZipf('ru', partner) >= PARAMS.suspectZipf || lang.validWord('ru', partner));
          if (!particle && !half && (before === '-' || after === '-')) continue;
          if ((after && /\d/.test(after)) || (before && /\d/.test(before))) continue;
          if (word.length > PARAMS.maxWordLen || (word.length > 1 && word === word.toUpperCase() && word !== word.toLowerCase())) continue;
          if (/\p{Ll}\p{Lu}/u.test(word) || joined.test(word)) continue;
          if (word[0] !== word[0].toLowerCase() && !atSentenceStart(text, start)) continue;
          list.push({ word, start, code, bare });
        }
      }
    }
    list.sort((a, b) => a.start - b.start);
    return list;
  }

  function resolveWord(word, code) {
    const known = knownZipf(code, word);
    if (known >= PARAMS.suspectZipf) return { word, z: known, cost: 0 };
    const rules = loadRules()[code];
    const ruled = rules ? rules.words.get(word) : undefined;
    if (ruled !== undefined && !/\s/.test(ruled)) return { word: ruled, z: strictZipf(code, ruled), cost: 1 };
    if (word.length < PARAMS.minLen) return null;
    const d = decide(word, code, known, { noTwo: true });
    if (d.fix) return { word: d.fix, z: strictZipf(code, d.fix), cost: 1 };
    return null;
  }

  function pairRepair(a, b, text) {
    if (a.code !== b.code || !a.bare || !b.bare || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    const wa = a.word.toLowerCase();
    const wb = b.word.toLowerCase();
    const za = knownZipf(a.code, wa);
    const zb = knownZipf(b.code, wb);
    const single = singleOf(a.code);
    if (wa.length === 1 && wb.length === 1) return null;
    if ((wa.length === 1 && !single.has(wa)) || (wb.length === 1 && !single.has(wb))) {
      const glued = wa + wb;
      const zg = strictZipf(a.code, glued);
      const stray = (wa.length === 1 ? wa : wb);
      const rare = a.code === 'ru' && 'еыьъйэюёщц'.includes(stray);
      if (zg < PARAMS.glueZipf || (!rare && ((wa.length > 1 && za >= zg) || (wb.length > 1 && zb >= zg)))) return null;
      if (/\d/.test(text.slice(Math.max(0, a.start - 2), a.start))) return null;
      return { from: text.slice(a.start, b.start + b.word.length), to: applyCase(a.word, glued), index: a.start, options: [], why: 'лишний пробел' };
    }
    const whole = wa + wb;
    const lone = wa.length === 1 ? zb : wb.length === 1 ? za : null;
    const part = za === 0 ? wa : wb;
    const brokenWord = lone !== null ? lone === 0 && /[аеёиоуыэюя]/.test(part) : (za === 0 || zb === 0) && wa.length + wb.length >= 4;
    const need = wb.length === 1 || part.length < 3 ? PARAMS.joinShortZipf : PARAMS.poolZipf;
    if (PARAMS.pairJoin && a.code === 'ru' && brokenWord && strictZipf(a.code, whole) >= need && !lang.validWord(a.code, part) && !/\d/.test(text.slice(Math.max(0, a.start - 2), a.start))) {
      const shifted = shiftRepair(a, b, wa, wb, za, zb, single);
      if (!shifted || shifted.cost > 0) return { from: text.slice(a.start, b.start + b.word.length), to: applyCase(a.word, whole), index: a.start, options: [], why: 'лишний пробел' };
    }
    if (wa.length < 2 || wb.length < 2 || (wa.length < 3 && wb.length < 3)) return null;
    if (a.code === 'en' && Math.max(za, zb) >= PARAMS.pairEnZipf) return null;
    const best = shiftRepair(a, b, wa, wb, za, zb, single);
    const from = text.slice(a.start, b.start + b.word.length);
    if (!best) return null;
    const to = applyCase(a.word, best.x) + ' ' + best.y;
    return from === to ? null : { from, to, index: a.start, options: [], why: 'пробел не там' };
  }

  function shiftRepair(a, b, wa, wb, za, zb, single) {
    if (wa.length < 2 || wb.length < 2 || (wa.length < 3 && wb.length < 3)) return null;
    const odd = w => a.code === 'ru' && /^[ьъ]/.test(w);
    const sure = odd(wa) || odd(wb);
    const known = Math.max(za, zb);
    if (!sure && (known >= PARAMS.pairKnownZipf || (za !== 0 && zb !== 0))) return null;
    const fits = w => w.length >= 2 || single.has(w);
    let best = null;
    for (const [x, y] of [[wa + wb[0], wb.slice(1)], [wa.slice(0, -1), wa[wa.length - 1] + wb]]) {
      if (!fits(x) || !fits(y)) continue;
      const rx = x.length === 1 ? { word: x, z: 6, cost: 0 } : resolveWord(x, a.code);
      const ry = y.length === 1 ? { word: y, z: 6, cost: 0 } : resolveWord(y, a.code);
      if (!rx || !ry || rx.cost + ry.cost > 1) continue;
      if (Math.max(rx.z, ry.z) < PARAMS.pairZipf) continue;
      if (!sure && Math.min(rx.z, ry.z) < Math.max(PARAMS.pairMinZipf, known + 1)) continue;
      const score = rx.z + ry.z - 2 * (rx.cost + ry.cost);
      if (score < za + zb + PARAMS.pairGain) continue;
      if (!best || score > best.score) best = { score, x: rx.word, y: ry.word, cost: rx.cost + ry.cost };
    }
    return best;
  }

  const VERBISH = /(?:ть|ться|ти|тись|чь|чься|л|ла|ло|ли|лся|лась|лось|лись|ешь|ишь|ет|ит|ем|ете|ите|ют|ут|ят|ат|ется|ится|ются|утся|ятся|атся|юсь|усь|ешься|ишься|[^иье]я|ясь|ав|ив|ев|ув|вши|вшись)$/;
  const ADJECTIVAL = /(?:ый|ий|ой|ая|яя|ое|ее|ые|ие|ого|его|ому|ему|ым|ых|их|ую|юю|ыми|ими|ом|ем)(?:ся|сь)?$|ость$|ание$|ение$/;

  const COMPARATIVE_BEFORE = new Set(['тем', 'гораздо', 'намного', 'значительно', 'ещё', 'еще', 'чуть', 'немного', 'несколько', 'куда', 'всё', 'все', 'стало', 'становится', 'стал', 'стала', 'стали']);
  const FUNCTION_WORDS = new Set('все что как это так там тут где когда если или уже еще ещё тоже только даже очень вот было есть нет'.split(' '));
  const DIMINUTIVE = /(?:очк|ечк|ичк|оньк|еньк|ушк|юшк|ышк)/;

  const SINGLE = { ru: new Set(['в', 'к', 'с', 'у', 'о', 'и', 'а', 'я', 'ж', 'б']), uk: new Set(['в', 'у', 'з', 'і', 'й', 'а', 'о', 'я', 'ж', 'б']), en: new Set(['a', 'i']) };

  function singleOf(code) {
    if (!SINGLE[code]) SINGLE[code] = new Set([...(pair.get().alphabets[code] || '')].filter(ch => lang.zipf(code, ch) >= PARAMS.singleZipf));
    return SINGLE[code];
  }

  const SUFFIX_PARTICLES = { ru: new Set(['же', 'ли', 'бы', 'ж', 'б']) };
  const TAIL_B = new Set(['хотя', 'если', 'как', 'что', 'кто', 'где', 'когда', 'куда', 'был', 'была', 'было', 'были', 'я', 'ты', 'мы', 'вы', 'он', 'она', 'они', 'это', 'то', 'да', 'ну']);
  const TAIL_PRONOUNS = new Set(['ее', 'её', 'их', 'им', 'ей', 'ею']);
  const TAIL_J = new Set(['я', 'ты', 'мы', 'вы', 'он', 'она', 'оно', 'они', 'это', 'то', 'так', 'там', 'тут', 'вот', 'да', 'ну', 'уж']);

  const LEAD_WORDS = new Set(['вы', 'мы', 'ты', 'он', 'на', 'по', 'за', 'из', 'от', 'до', 'во', 'со', 'ко', 'же', 'бы', 'ли', 'то', 'но', 'да']);
  const PRONOUN_SPLIT = new Set(['я', 'ты', 'вы', 'мы', 'он', 'она', 'они']);

  const PREFIX_PARTICLES = {
    ru: new Set(['в', 'с', 'к', 'у', 'о', 'и', 'а', 'на', 'по', 'не', 'за', 'из', 'от', 'до', 'об', 'во', 'со', 'ко', 'ни', 'под', 'про', 'при', 'для', 'без', 'над', 'что', 'как']),
    en: new Set(['a', 'i', 'in', 'on', 'at', 'to', 'of', 'is', 'it', 'no', 'do', 'be', 'so', 'we', 'my', 'me', 'by', 'up', 'the']),
  };

  function shortParticiple(y) {
    const m = y.match(/^(.{3,}[ая]н|.{3,}ен|.{3,}т)([аоы]?)$/);
    return m !== null && strictZipf('ru', m[1] + (m[1].endsWith('т') ? 'ый' : 'ный')) >= PARAMS.poolZipf;
  }

  function gerund(y) {
    const m = y.match(/^(.{3,})([ае])я$/);
    return m !== null && strictZipf('ru', m[1] + m[2] + 'ть') >= PARAMS.takiInfZipf;
  }

  function splitRepair(a) {
    const known = knownZipf(a.code, a.word);
    if (!a.bare || a.word.length < PARAMS.particleMinLen || known >= PARAMS.suspectZipf || a.code !== 'ru') return null;
    const lower = a.word.toLowerCase();
    const particles = PREFIX_PARTICLES[a.code] || new Set();
    const hits = [];
    for (let i = 1; i < lower.length; i++) {
      const x = lower.slice(0, i);
      const y = lower.slice(i);
      const zy = strictZipf(a.code, y);
      if (y.length < 3) {
        const tail = SUFFIX_PARTICLES[a.code];
        const shortOk = y === 'ж' ? TAIL_J.has(x) : y === 'б' ? TAIL_B.has(x) : true;
        if (tail && tail.has(y) && x.length >= 2 && known < PARAMS.suspectZipf && shortOk && strictZipf(a.code, x) >= PARAMS.tailZipf) hits.push({ score: strictZipf(a.code, x), x, y });
        else if (TAIL_PRONOUNS.has(y) && known === 0 && x.length >= 4 && strictZipf(a.code, x) >= PARAMS.tailZipf && pairSeen(x, y)) hits.push({ score: strictZipf(a.code, x), x, y });
        continue;
      }
      if (a.code === 'ru' && PRONOUN_SPLIT.has(x) && y.length >= 3 && known === 0 && !lang.validWord(a.code, lower) && zy >= PARAMS.particleZipf) {
        hits.push({ score: zy, x, y });
        continue;
      }
      if (particles.has(x)) {
        let need = y.length < 4 ? PARAMS.particleZipf + 0.5 : lower.length >= PARAMS.minSplitLen ? PARAMS.splitZipf : PARAMS.particleZipf;
        const verb = VERBISH.test(y) && !ADJECTIVAL.test(y) && !y.startsWith('до');
        const unknownNot = x === 'не' && y.length >= 4 && known === 0 && !lang.validWord(a.code, lower) && ((VERBISH.test(y) && !ADJECTIVAL.test(y)) || gerund(y) || shortParticiple(y)) && !y.startsWith('до') && y !== 'будь';
        if (x === 'не' && !verb && zy < PARAMS.notWordZipf && !unknownNot) continue;
        if (x !== 'не' && x !== 'ни' && verb && VERB_PREFIX.test(x) && y.length >= 5) continue;
        if (unknownNot) need = PARAMS.poolZipf;
        if (zy >= need && zy >= known + 2) hits.push({ score: zy, x, y });
        continue;
      }
      if (lower.length < PARAMS.minSplitLen || i < 3 || DIMINUTIVE.test(lower)) continue;
      const zx = strictZipf(a.code, x);
      const low = Math.min(zx, zy);
      const helper = FUNCTION_WORDS.has(y) || FUNCTION_WORDS.has(x);
      if ((low >= PARAMS.splitZipf || (helper && low >= PARAMS.helperSplitZipf)) && low >= known + 2) hits.push({ score: low, x, y });
    }
    if (hits.length === 0) return corpusSplit(a, lower, known) || gluedSplit(a, lower, known);
    if (hits.length !== 1) return null;
    const strong = hits[0].x === 'не' && hits[0].score >= PARAMS.poolZipf;
    return { from: a.word, to: applyCase(a.word, hits[0].x) + ' ' + hits[0].y, index: a.start, options: [], kind: 'split', z: hits[0].score, known, strong };
  }

  function pairSeen(x, y) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    return cp ? cp.count(x + ' ' + y) >= PARAMS.ctxSplitMin : false;
  }

  const AFTER_COMMA = new Set(['но', 'а', 'что', 'чтобы', 'как', 'если', 'когда', 'где', 'кто', 'или', 'да', 'и', 'же', 'ли', 'то', 'чем', 'пока', 'хотя']);

  function glueKnown(a, b, text) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    if (!cp || a.code !== 'ru' || b.code !== 'ru' || !a.bare || !b.bare || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    const wa = a.word.toLowerCase();
    const wb = b.word.toLowerCase();
    if (wa.length < 2 || wb.length < 2 || /ё/.test(wa + wb) || b.word[0] !== wb[0] || AFTER_COMMA.has(wb) || /[,;:]/.test(text.slice(a.start, a.start + a.word.length + 1))) return null;
    if (strictZipf('ru', wa) === 0 || strictZipf('ru', wb) === 0) return null;
    const joined = wa + wb;
    if (strictZipf('ru', joined) < PARAMS.glueKnownZipf) return null;
    const pair = cp.count(wa + ' ' + wb);
    if (pair > PARAMS.glueKnownPair || cp.count(joined) < PARAMS.glueKnownRatio * (pair + 1)) return null;
    return { from: text.slice(a.start, b.start + b.word.length), to: applyCase(a.word, joined), index: a.start, options: [], why: 'лишний пробел' };
  }

  function corpusSplit(a, lower, known) {
    const cp = PARAMS.ctx && PARAMS.ctxSplit ? lang.corpus() : null;
    if (!cp || known !== 0 || lower.length < PARAMS.ctxSplitLen || lower.includes('ё') || lang.validWord('ru', lower) || cp.count(lower) >= PARAMS.ctxOwn) return null;
    let best = null;
    for (let i = PARAMS.ctxSplitOne && /^[вкс]/.test(lower) && lower.length >= PARAMS.ctxSplitOneLen ? 1 : 2; i <= lower.length - 3; i++) {
      const x = lower.slice(0, i);
      const y = lower.slice(i);
      if (x === 'не' || x === 'ни') continue;
      const z = Math.min(strictZipf('ru', x), strictZipf('ru', y));
      if (z < PARAMS.poolZipf) continue;
      const n = cp.count(x + ' ' + y);
      if (n >= PARAMS.ctxSplitMin && (!best || n > best.n)) best = { n, x, y, z };
    }
    if (!best) return null;
    return { from: a.word, to: applyCase(a.word, best.x) + ' ' + best.y, index: a.start, options: [], kind: 'split', z: best.z, known, strong: false };
  }

  const GLUE_STEMS = /^(?:авто|мото|фото|видео|аудио|радио|теле|кино|супер|мега|микро|макро|мини|макси|поли|моно|мульти|псевдо|квази|гипер|ультра|экстра|контр|анти|пост|после|около|между|сверх|само|взаимо|много|мало|полу|евро|эко|био|гео|нео|агро|аэро|гидро|электро|термо|вело|космо|нарко|порно|спорт|бизнес|интернет|онлайн|офис|медиа|веб|кибер|топ|экс|вице|лже|обер|штаб|кофе|арт|шоу|поп|рок|секс|блиц|пресс|экспресс|прайс|фитнес|смарт|инфо|техно|промо|эконом|социо|психо|нейро|кардио|вибро|изо|стерео|турбо|ретро|треш|трэш|нано|интер|авиа|вита|хард|стрип|байк|гранд|пони|джой|пере|расс|одно|двух|трех|трёх|четырех|четырёх|пяти|шести|семи|восьми|девяти|десяти|\p{L}+надцати|двадцати|тридцати|сорока|пятидесяти|шестидесяти|семидесяти|восьмидесяти|девяноста|ста|сто|двухсот|трехсот|трёхсот|четырехсот|пятисот|тысяче|полутора|пол)$/u;
  const GLUE_FREE = new Set('более менее очень тоже также только почти совсем слишком довольно просто нужно можно нельзя надо было уже еще ещё всегда никогда сейчас тогда потом опять снова вообще наверное конечно точно правда даже вроде вполне весьма крайне абсолютно ранее позже сегодня завтра вчера'.split(' '));
  const GLUE_HEADS = new Set('что как это все или так там тут уже еще ещё его она они оно мне нам вам был была было были когда если чтобы тоже даже очень только'.split(' '));
  const GLUE_TAILS = new Set('из на по за от до не ни но же бы ли что как это все для при без под над его ее её их она они оно мне нам вам был так там тут уже или еще ещё ваш наш мой твой свой весь вся хотя если когда тоже даже меня тебя себя него нее неё них всем всех'.split(' '));

  const VERB_PREFIX = /^(?:по|на|за|при|пере|раз|рас|вы|у|с|о|об|от|до|про|под|над|недо|пре)/;

  function prefixed(lower) {
    const m = lower.match(VERB_PREFIX);
    return m !== null && lower.length - m[0].length >= 5 && strictZipf('ru', lower.slice(m[0].length)) > 0;
  }

  function gluedSplit(a, lower, known) {
    const cp = PARAMS.ctx && PARAMS.glued ? lang.corpus() : null;
    if (!cp || known !== 0 || lower.length < PARAMS.gluedLen || /[^а-яё]/.test(lower) || DIMINUTIVE.test(lower) || lang.validWord('ru', lower) || cp.count(lower) >= PARAMS.ctxOwn || prefixed(lower)) return null;
    const found = [];
    for (let i = 1; i < lower.length; i++) {
      const x = lower.slice(0, i);
      const y = lower.slice(i);
      const longX = x.length >= PARAMS.gluedPart && !GLUE_STEMS.test(x);
      const longY = y.length >= PARAMS.gluedPart + 1;
      if (!((longX && longY) || (GLUE_HEADS.has(x) && longY) || (longX && x.length >= 6 && GLUE_TAILS.has(y)))) continue;
      if (longY && /[^аеёиоуыэюя]$/.test(x) && /^[аеёиоуыэюя]/.test(y) && y.length < 7) continue;
      if (longY && /[ое]$/.test(x) && !GLUE_FREE.has(x) && ADJECTIVAL.test(y)) continue;
      if (longY && /^(?:тельн|тельск|ческ|ическ|ств|ость|ник|щик|чик|ниц|овн|евн)/.test(y)) continue;
      if (isName('ru', x) || isName('ru', y)) continue;
      const cx = longX ? cp.count(x) : Infinity;
      const cy = longY ? cp.count(y) : Infinity;
      const rare = cx >= PARAMS.gluedRare && y.length >= PARAMS.gluedRareLen && (!/[ое]$/.test(x) || GLUE_FREE.has(x)) && (strictZipf('ru', y) > 0 || lang.validWord('ru', y));
      if (cx < PARAMS.gluedCount || (cy < PARAMS.gluedCount && !rare)) continue;
      if (longX && longY && /[ое]$/.test(x) && !GLUE_FREE.has(x) && (cx < PARAMS.gluedRare || cy < PARAMS.gluedVowelTail)) continue;
      if ((longX && strictZipf('ru', x) === 0) || (longY && strictZipf('ru', y) === 0 && !lang.validWord('ru', y))) continue;
      found.push({ x, y });
    }
    if (found.length !== 1) return null;
    const { x, y } = found[0];
    return { from: a.word, to: applyCase(a.word, x) + ' ' + y, index: a.start, options: [], kind: 'split', z: Math.min(strictZipf('ru', x), strictZipf('ru', y)), known, strong: false, why: 'пропущен пробел' };
  }

  function squeeze(word, code) {
    if (!/(.)\1\1/i.test(word)) return null;
    const lower = word.toLowerCase();
    let best = null;
    let bestZ = PARAMS.squeezeZipf;
    for (const keep of ['$1$1', '$1']) {
      const cand = lower.replace(/(.)\1{2,}/g, keep);
      const z = cand.length >= 2 && cand !== lower ? strictZipf(code, cand) : 0;
      if (z >= bestZ && (best === null || z > bestZ)) {
        best = cand;
        bestZ = z;
      }
    }
    return best;
  }

  function verbContext(text, start) {
    const prev = wordBefore(text, start);
    if (prev !== 'не' && prev !== 'ни') return prev;
    const at = text.slice(0, start).toLowerCase().lastIndexOf(prev);
    return at > 0 ? wordBefore(text, at) : prev;
  }

  function infinitive(word) {
    return /(?:ть|ться|ти|тись|чь|чься)$/.test(word);
  }

  function moodFix(fix, options, prev) {
    if (INFINITIVE_AFTER.has(prev) && !(fix && infinitive(fix))) {
      const inf = options.slice(0, 3).filter(o => infinitive(o) && strictZipf('ru', o) >= PARAMS.poolZipf);
      if (inf.length === 1) return inf[0];
    }
    return fix ? tsyaContext(fix, prev) : fix;
  }

  function tsyaContext(fix, prev) {
    let out = fix;
    if (fix.endsWith('ться') && SUBJECT_BEFORE_FINITE.has(prev)) out = fix.slice(0, -4) + 'тся';
    else if (fix.endsWith('тся') && !fix.endsWith('ться') && INFINITIVE_AFTER.has(prev)) out = fix.slice(0, -3) + 'ться';
    return out !== fix && lang.zipf('ru', out) >= PARAMS.verbZipf ? out : fix;
  }

  const CTX_LEFT = /([а-я]+(?:-[а-я]+)*|[a-z]+(?:'[a-z]+)*|\d+(?:[.,:]\d+)*)[ \t\u00a0]+$/;
  const CTX_RIGHT = /^[ \t\u00a0]+([а-я]+(?:-[а-я]+)*|[a-z]+(?:'[a-z]+)*|\d+(?:[.,:]\d+)*)/;

  function ctxForm(tok) {
    const c = tok[0];
    if (c >= 'а' && c <= 'я') return tok;
    if (c >= 'a' && c <= 'z') return '<l>';
    return '<n>';
  }

  function neighbours(text, start, end) {
    const fold = s => s.toLowerCase().replace(/ё/g, 'е');
    const l = fold(text.slice(Math.max(0, start - 40), start)).match(CTX_LEFT);
    const r = fold(text.slice(end, end + 40)).match(CTX_RIGHT);
    return { left: l ? ctxForm(l[1]) : null, right: r ? ctxForm(r[1]) : null };
  }

  function fit(cp, word, left, right) {
    const cand = word.replace(/ё/g, 'е');
    const nc = cp.count(cand);
    let s = 0;
    if (left) s += Math.log10((cp.count(left + ' ' + cand) + PARAMS.ctxAlpha) / (cp.count(left) * nc / cp.total + PARAMS.ctxAlpha));
    if (right) s += Math.log10((cp.count(cand + ' ' + right) + PARAMS.ctxAlpha) / (nc * cp.count(right) / cp.total + PARAMS.ctxAlpha));
    return s;
  }

  function contextPrefers(text, t, lower, near) {
    const cp = PARAMS.ctx && t.code === 'ru' ? lang.corpus() : null;
    if (!cp) return true;
    const { left, right } = neighbours(text, t.start, t.start + t.word.length);
    if (!left && !right) return false;
    const own = fit(cp, lower, left, right);
    return near.some(o => fit(cp, o, left, right) - own >= PARAMS.ctxPick);
  }

  function contextOrder(text, t, d, options) {
    const cp = PARAMS.ctx && t.code === 'ru' && t.bare ? lang.corpus() : null;
    if (!cp || !d || !d.scored) return options;
    const { left, right } = neighbours(text, t.start, t.start + t.word.length);
    if (!left && !right) return options;
    const base = new Map(d.scored.map(x => [x.cand, x.score]));
    const value = o => (base.has(o) ? base.get(o) + PARAMS.ctxLambda * fit(cp, o, left, right) : -Infinity);
    return options.map((o, i) => ({ o, i, v: value(o) })).sort((a, b) => (b.v - a.v) || (a.i - b.i)).map(x => x.o);
  }

  function attested(word) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    return cp ? cp.count(word.toLowerCase().replace(/ё/g, 'е')) >= PARAMS.ctxAttested : false;
  }

  function contextChoice(text, t, d, fix) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    if (!cp || !t.bare || t.code !== 'ru') return null;
    const cands = (d.scored || []).filter(x => x.ok);
    if (cands.length === 0) return null;
    const { left, right } = neighbours(text, t.start, t.start + t.word.length);
    const lower = t.word.toLowerCase().replace(/ё/g, 'е');
    const own = cp.count(lower);
    const top = cands[0].score;
    const list = cands.filter(x => x.score >= top - PARAMS.ctxWindow).map(x => {
      const f = fit(cp, x.cand, left, right);
      return { cand: x.cand, f, s: x.score + PARAMS.ctxLambda * f };
    });
    list.sort((a, b) => b.s - a.s);
    const orig = own >= PARAMS.ctxOwn ? Math.log10(own / cp.total) + 9 + PARAMS.ctxKeep + PARAMS.ctxLambda * fit(cp, lower, left, right) : -Infinity;
    if (fix) {
      const cur = list.find(x => x.cand === fix);
      if (!cur) return null;
      if (PARAMS.ctxGuard && orig >= cur.s) return { keep: true };
      const best = list[0];
      if (PARAMS.ctxMove && (left || right) && best.cand !== fix && best.s - cur.s >= PARAMS.ctxSwitch && best.f >= PARAMS.ctxSupport && best.s - orig >= PARAMS.ctxMargin) return { fix: best.cand };
      return null;
    }
    if (!PARAMS.ctxTie || (!left && !right)) return null;
    const best = list[0];
    const second = list.length > 1 ? list[1].s : -Infinity;
    if (best.f < PARAMS.ctxSupport || best.s - second < PARAMS.ctxMargin || best.s - orig < PARAMS.ctxMargin) return null;
    return { fix: best.cand };
  }

  const FINAL = { he: { כ: 'ך', מ: 'ם', נ: 'ן', צ: 'ץ' }, el: { σ: 'ς' } };
  let back = null;

  function untranslit(word) {
    const tr = pair.get().translit;
    if (!tr || !/[A-Za-z]/.test(word)) return false;
    if (!back) back = Object.entries(tr.map).sort((a, b) => b[1].length - a[1].length);
    let w = word.toLowerCase();
    for (const [cyr, lat] of back) w = w.split(lat).join(cyr);
    return !/[a-z]/.test(w) && (lang.zipf(pair.native(), w) > 0 || lang.validWord(pair.native(), w));
  }

  function finals(text) {
    const code = pair.native();
    const map = FINAL[code];
    if (!map) return [];
    const changes = [];
    const re = code === 'el' ? /[\p{Script=Greek}\p{M}]+/gu : /[\p{Script=Hebrew}]+/gu;
    let m;
    while ((m = re.exec(text)) !== null) {
      const word = m[0];
      const last = word[word.length - 1];
      const before = text[m.index - 1] || '';
      const after = text[m.index + word.length] || '';
      if (!map[last] || /[׳״]/.test(word) || /['’"\p{L}\p{M}\d]/u.test(after) || /[\p{L}\d'’"]/u.test(before)) continue;
      const fixed = word.slice(0, -1) + map[last];
      if (code === 'el' ? word.length < 2 : word.length < 3 || knownZipf(code, word) > 0 || lang.validWord(code, word) || !(knownZipf(code, fixed) > 0 || lang.validWord(code, fixed))) continue;
      changes.push({ from: word, to: fixed, index: m.index, options: [], why: 'орфография' });
    }
    return changes;
  }

  function foreignLatin(text) {
    const spans = [];
    for (const m of text.matchAll(/[^.!?\n]+[.!?\n]*/g)) {
      const words = m[0].match(/[A-Za-z]+(?:'[A-Za-z]+)*/g) || [];
      if (words.length < 3 || /[^\x00-\x7f\s\p{P}\p{N}]/u.test(m[0].replace(/[^\p{L}]/gu, '').replace(/[A-Za-z]/g, ''))) continue;
      if (words.filter(w => w === 'I' || w.toLowerCase() === 'a' || lang.zipf('en', w.toLowerCase()) >= 3).length * 10 < words.length * 3) spans.push([m.index, m.index + m[0].length]);
    }
    return at => spans.some(([a, b]) => at >= a && at < b);
  }

  function dictionary(text, picks) {
    const changes = [];
    const budget = { left: PARAMS.budgetTwo };
    const kept = translit.spans(text);
    const lone = pair.latinOnly() ? () => false : foreignLatin(text);
    const tokens = wordTokens(text).filter(t => !(t.code === 'en' && ((kept.length > 0 && translit.inside(kept, t.start)) || lone(t.start))));
    const used = new Set();
    for (let i = 0; i + 1 < tokens.length; i++) {
      if (used.has(i) || used.has(i + 1)) continue;
      if (skipWords.has(tokens[i].word.toLowerCase()) || skipWords.has(tokens[i + 1].word.toLowerCase())) continue;
      if (colloquialFix(tokens[i].code, tokens[i].word) !== undefined || colloquialFix(tokens[i + 1].code, tokens[i + 1].word) !== undefined) continue;
      const glued = glueNegation(tokens[i], tokens[i + 1], text) || glueKnown(tokens[i], tokens[i + 1], text);
      if (glued) {
        changes.push(glued);
        used.add(i);
        used.add(i + 1);
        continue;
      }
      if (PARAMS.useVocab && (lang.validWord(tokens[i].code, tokens[i].word) || lang.validWord(tokens[i + 1].code, tokens[i + 1].word))) continue;
      const fix = pairRepair(tokens[i], tokens[i + 1], text);
      if (fix) {
        changes.push(fix);
        used.add(i);
        used.add(i + 1);
      }
    }
    const ruShare = tokens.length ? tokens.filter(t => t.code !== 'en').length / tokens.length : 0;
    tokens.forEach((t, i) => {
      if (used.has(i)) return;
      const { word, code, start } = t;
      if (word.length < 3 || skipWords.has(word.toLowerCase())) return;
      if (code === 'en' && untranslit(word)) return;
      if (code !== 'en' && pair.latinOnly() && lang.zipf('en', word.toLowerCase()) >= 3.5 && lang.zipf('en', word.toLowerCase()) > lang.zipf(code, word.toLowerCase()) + 0.5) return;
      if (code !== 'en' && code !== 'ru' && latin.restores() && latin.stripped(word)) return;
      const plain = colloquialFix(code, word);
      if (plain !== undefined) {
        if (picks && !(word.toLowerCase() === 'тока' && CURRENT_BEFORE.test(wordBefore(text, start)))) picks.push({ from: word, index: start, options: [applyCase(word, plain)], why: 'разговорное написание, не менял' });
        return;
      }
      if (code === 'en' && ruShare >= PARAMS.foreignShare) {
        if (word.length < PARAMS.minLen || knownZipf(code, word) >= PARAMS.suspectZipf) return;
        const d = decide(word, code, 0, { noTwo: true });
        if (d.fix && PARAMS.foreignKinds.includes(d.kind) && d.z >= PARAMS.foreignZipf) {
          if (!picks) changes.push({ from: word, to: applyCase(word, d.fix), index: start, options: d.options.filter(o => o !== d.fix).map(o => applyCase(word, o)), kind: d.kind, z: d.z, known: 0 });
          return;
        }
        return;
      }
      const known = knownZipf(code, word);
      const suspect = code === 'en' ? PARAMS.suspectZipfEn : PARAMS.suspectZipf;
      const listed = known < suspect && PARAMS.useVocab && lang.validWord(code, word);
      if (listed && !picks && word.length >= PARAMS.minLen && code === 'ru') {
        const d = decide(word, code, 0, { noTwo: true, kinds: PARAMS.vocabKinds });
        if (d.fix && d.z >= PARAMS.vocabZipf && PARAMS.listedPairs.includes(subPair(word.toLowerCase(), d.fix))) {
          changes.push({ from: word, to: applyCase(word, d.fix), index: start, options: [] });
          return;
        }
        const swapped = decide(word, code, 0, { noTwo: true, kinds: ['swap'] });
        if (swapped.fix && swapped.z >= PARAMS.listedSwapZipf) {
          changes.push({ from: word, to: applyCase(word, swapped.fix), index: start, options: [] });
          return;
        }
      }
      if (code !== 'ru' && code !== 'en' && known > 0 && !listed && !picks && !lang.validWord(code, word)) {
        const apos = apostrophed(word.toLowerCase(), code, known);
        if (apos) {
          changes.push({ from: word, to: applyCase(word, apos), index: start, options: [], kind: 'ortho', z: strictZipf(code, apos), known, why: 'пропущен апостроф' });
          return;
        }
      }
      if (known >= suspect || listed) {
        if (picks && known < PARAMS.weakKnownZipf && word.length >= PARAMS.minLen && !attested(word)) {
          const lower = word.toLowerCase();
          const near = decide(word, code, known, { noTwo: true }).options.filter(o => strictZipf(code, o) >= PARAMS.pickZipf && (lower.includes('ё') || !o.includes('ё')));
          if (near.some(o => strictZipf(code, o) >= PARAMS.weakPickZipf && o.slice(-2) === lower.slice(-2)) && contextPrefers(text, t, lower, near)) {
            picks.push({ from: word, index: start, options: near.map(o => applyCase(word, o)), why: 'редкое слово, не менял' });
          }
        }
        return;
      }
      const stretched = squeeze(word, code);
      if (stretched && word.length - stretched.length === 1 && !picks) {
        changes.push({ from: word, to: applyCase(word, stretched), index: start, options: [], kind: 'squeeze', z: strictZipf(code, stretched), known, why: 'лишняя буква' });
        return;
      }
      if (stretched && word.length - stretched.length === 1) return;
      if (code === 'ru' && known === 0 && PARAMS.hyphen && word.length >= PARAMS.hyphenGlued && !lang.validWord(code, word)) {
        const hy = hyphenate(word);
        if (hy) {
          if (!picks) changes.push({ from: word, to: hy, index: start, options: [], kind: 'hyphen', z: 0, known, why: 'пишется через дефис' });
          return;
        }
      }
      if (stretched) {
        if (picks) picks.push({ from: word, index: start, options: [applyCase(word, stretched)], why: 'растянутые буквы, не менял' });
        return;
      }
      let fix = null;
      let options = [];
      let info = { kind: 'rule', z: 0 };
      let found = null;
      if (word.length < PARAMS.minLen) {
        if (known === 0 && word[0] === word[0].toLowerCase()) {
          fix = shortCandidate(word.toLowerCase(), code);
          info = { kind: 'short', z: fix ? strictZipf(code, fix) : 0 };
          if (!fix && code === 'ru' && /[жчшщ]$/i.test(word) && strictZipf(code, word.toLowerCase() + 'ь') >= PARAMS.shortSoftZipf) {
            fix = word.toLowerCase() + 'ь';
            info = { kind: 'soft', z: strictZipf(code, fix) };
          }
        }
      } else {
        if (code === 'ru' && known < PARAMS.suspectZipf && /[жчшщ]$/i.test(word) && strictZipf(code, word.toLowerCase() + 'ь') >= Math.max(known + PARAMS.suspectGap, /[еи]ш$/i.test(word) ? PARAMS.softZipf : PARAMS.softNounZipf)) {
          fix = word.toLowerCase() + 'ь';
          info = { kind: 'soft', z: strictZipf(code, fix) };
        }
        const d = decide(word, code, known, { budget });
        found = d;
        if (!fix) {
          fix = d.fix;
          info = { kind: d.kind, z: d.z };
        }
        if (code === 'ru') {
          const moved = moodFix(fix, d.options, verbContext(text, start));
          if (moved !== fix) info = { kind: 'mood', z: strictZipf(code, moved) };
          fix = moved;
          if (!fix && (wordsAfter(text, start + word.length, 1)[0] === 'чем' || COMPARATIVE_BEFORE.has(wordBefore(text, start)))) {
            const more = d.options.slice(0, 3).filter(o => /(?:ее|ей|ше|же)$/.test(o));
            if (more.length === 1) {
              fix = more[0];
              info = { kind: 'mood', z: strictZipf(code, fix) };
            }
          }
        }
        if (code === 'ru' && (fix === null || fix === d.fix)) {
          const ctx = contextChoice(text, t, d, fix);
          if (ctx && ctx.keep) {
            if (picks) picks.push({ from: word, index: start, options: d.options.map(o => applyCase(word, o)), why: 'слово встречается в текстах, не менял' });
            return;
          }
          if (ctx && ctx.fix) {
            fix = ctx.fix;
            info = { kind: 'context', z: strictZipf(code, fix) };
          }
        }
        options = d.options.filter(o => o !== fix);
        if (!fix && code === 'ru' && word.length >= PARAMS.compoundLen) {
          const glued = compoundFix(word.toLowerCase(), budget);
          if (glued) {
            fix = glued;
            info = { kind: 'compound', z: PARAMS.compoundZipf };
          }
        }
        const split = splitRepair(t);
        if (split && (!fix || (code === 'ru' && (split.strong || info.kind === 'two' || split.z > info.z + (PARAMS.bonus[info.kind] || 0) + PARAMS.splitEdge)))) {
          changes.push(split);
          return;
        }
      }
      const only = (pair.get().autofix || {})[code];
      const ending = fix && code !== 'ru' && code !== 'uk' && code !== 'en' && sharedStart(word.toLowerCase(), fix.toLowerCase()) >= Math.max(3, Math.max(word.length, fix.length) - 3);
      if (fix && ((only && !only.includes(info.kind)) || (ending && info.kind !== 'swap' && info.kind !== 'dupdel' && info.kind !== 'dupins'))) {
        options = [fix].concat(options);
        fix = null;
      }
      if (fix) changes.push({ from: word, to: applyCase(word, fix), index: start, options: options.map(o => applyCase(word, o)), kind: info.kind, z: info.z, known });
      else if (picks && options.length > 0 && strictZipf(code, options[0].toLowerCase()) >= PARAMS.pickZipf) picks.push({ from: word, index: start, options: contextOrder(text, t, found, options).map(o => applyCase(word, o)), why: 'неоднозначно, не менял' });
    });
    const mark = pair.native() !== 'ru' ? (text.match(/[\u2019\u02bc]/) || [])[0] : undefined;
    if (mark) for (const c of changes) if (c.to.includes("'") && !c.from.includes("'")) c.to = c.to.replace(/'/g, mark);
    changes.sort((a, b) => a.index - b.index);
    return changes;
  }

  function apostrophed(lower, code, known) {
    if (!APOSTROPHE[code]) return null;
    let best = null;
    let bestZ = known + PARAMS.apostropheGain;
    for (let i = 1; i < lower.length; i++) {
      if (!APOSTROPHE[code][0].includes(lower[i]) || APOSTROPHE[code][1].includes(lower[i - 1])) continue;
      const cand = `${lower.slice(0, i)}'${lower.slice(i)}`;
      const z = lang.zipf(code, cand);
      if (z >= bestZ && lang.validWord(code, cand)) {
        best = cand;
        bestZ = z;
      }
    }
    return best;
  }

  function shouted(text) {
    const letters = text.match(/\p{L}/gu) || [];
    if (letters.length < PARAMS.shoutLetters || text.toLowerCase().length !== text.length) return false;
    return letters.filter(c => c !== c.toLowerCase()).length >= letters.length * PARAMS.shoutShare;
  }

  function recase(orig, out) {
    const a = orig.split(/(\s+)/);
    const b = out.split(/(\s+)/);
    const wa = a.filter((t, i) => i % 2 === 0);
    const wb = b.filter((t, i) => i % 2 === 0);
    const n = wa.length;
    const m = wb.length;
    const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = quiet(wa[i]) === wb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const mapped = new Array(m);
    let i = 0;
    let j = 0;
    while (j < m) {
      if (i < n && quiet(wa[i]) === wb[j]) {
        mapped[j++] = wa[i++];
      } else if (i < n && dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        mapped[j] = wb[j].toUpperCase();
        j++;
      }
    }
    return b.map((t, k) => (k % 2 === 0 ? mapped[k / 2] : t)).join('');
  }

  let quietRe = null;

  function quiet(text) {
    if (!quietRe) quietRe = pair.native() === 'ru' ? /[A-Za-z]+|[А-ЯЁа-яё]+/g : new RegExp(`[A-Za-z]+|[${pair.cls(pair.native())}]+`, 'g');
    return text.replace(quietRe, w => (/^[A-Z]{1,4}$/.test(w) ? w : w.toLowerCase()));
  }

  function check(text) {
    if (!shouted(text)) return checkText(text);
    const r = checkText(quiet(text));
    const up = c => Object.assign({}, c, { from: c.from.toUpperCase(), to: c.to.toUpperCase(), options: (c.options || []).map(o => o.toUpperCase()) });
    return { out: recase(text, r.out), changes: r.changes.map(up) };
  }

  function checkText(text) {
    const own = applyLearned(text);
    const blocked = c => own.ranges.some(r => c.index < r.end && r.start < c.index + c.from.length);
    const early = [];
    let reach = 0;
    const ru = pair.native() === 'ru';
    const kept = translit.spans(text);
    const foreign = c => kept.length > 0 && /[A-Za-z]/.test(c.from) && translit.inside(kept, c.index);
    for (const c of applyRules(text).concat(ru ? contextRules(text) : [], ru ? verbEndings(text) : [], finals(text)).filter(c => !blocked(c) && !foreign(c)).concat(own.changes).sort((a, b) => a.index - b.index || b.from.length - a.from.length)) {
      if (c.index < reach) continue;
      early.push(c);
      reach = c.index + c.from.length;
    }
    const stage = applyChanges(text, early);
    const late = dictionary(stage);
    const rules = loadRules();
    for (const c of late) {
      const code = pair.codeOf(c.to);
      const next = rules[code] ? rules[code].table.get(c.to.toLowerCase()) : undefined;
      if (next !== undefined) c.to = applyCase(c.to, next);
    }
    const fixed = [];
    const done = applyChanges(stage, late, fixed);
    const touched = (a, z) => fixed.some(([x, y]) => a < y && x < z) || ownRanges(own, text, done).some(([x, y]) => a < y && x < z);
    const away = c => kept.length > 0 && /[A-Za-z]/.test(c.from) && translit.inside(translit.spans(done), c.index);
    const phrased = PARAMS.phrases ? phraseRules(done).filter(c => !touched(c.index, c.index + c.from.length) && !away(c)) : [];
    const after = phrased.length ? applyChanges(done, phrased) : done;
    const again = late.length || phrased.length ? applyRules(after).filter(c => /[\s\u00a0]/.test(c.from) && !(kept.length > 0 && /[A-Za-z]/.test(c.from) && translit.inside(translit.spans(after), c.index))) : [];
    const changes = early.concat(late, phrased, again);
    for (const c of changes) if (!c.why) c.why = reason(c.from, c.to);
    return { out: again.length ? applyChanges(after, again) : after, changes };
  }

  function ownRanges(own, text, done) {
    if (!own.ranges.length || text !== done) return [];
    return own.ranges.map(r => [r.start, r.end]);
  }

  function concessivePicks(text, picks) {
    for (const c of concessives(text)) {
      if (!c.weak) continue;
      const span = text.slice(c.start, c.end);
      const options = [span.slice(0, -2) + 'ни'];
      if (c.word === 'что') options.push(span.replace(/^(.)то[ \u00a0]+бы/, '$1тобы'));
      picks.push({ from: span, index: c.start, options, why: '«что бы ты ни делал» или «чтобы ты не волновался»' });
    }
  }

  function dressPicks(text, picks) {
    ODET.lastIndex = 0;
    let m;
    while ((m = ODET.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const next = wordsAfter(text, end, 1)[0];
      if (clothed(text, end) === true || (next !== undefined && !['его', 'ее', 'её', 'их', 'это'].includes(next))) continue;
      picks.push({ from: m[0], index: m.index, options: [applyCase(m[0], 'над' + m[2])], why: 'надеть что-то (на себя), одеть кого-то' });
    }
  }

  function flag(text) {
    const picks = [];
    const loud = shouted(text);
    const dress = [];
    if (pair.native() === 'ru') {
      dressPicks(loud ? quiet(text) : text, dress);
      concessivePicks(loud ? quiet(text) : text, dress);
    }
    if (PARAMS.phrases) for (const c of phraseRules(loud ? quiet(text) : text, true)) dress.push({ from: c.from, index: c.index, options: [c.to], why: 'разговорное написание, не менял' });
    dictionary(loud ? quiet(text) : text, picks);
    for (let i = picks.length - 1; i >= 0; i--) if (dress.some(d => d.index < picks[i].index + picks[i].from.length && picks[i].index < d.index + d.from.length)) picks.splice(i, 1);
    picks.push(...dress);
    picks.sort((a, b) => a.index - b.index);
    return loud ? picks.map(p => Object.assign({}, p, { from: text.slice(p.index, p.index + p.from.length), options: p.options.map(o => o.toUpperCase()) })) : picks;
  }

  function suggest(word) {
    const code = pair.codeOf(word);
    const known = knownZipf(code, word);
    const d = decide(word, code, known, { budget: { left: 1 } });
    return d.options.map(o => applyCase(word, o));
  }

  function reset() {
    memo.clear();
    twoMemo.clear();
  }

  return { check, flag, suggest, setLearned, PARAMS, reset, edits1, twoEdit, isName };
})();

const latin = (() => {
  const N = () => pair.native();
  const WORD_RE = /\p{L}[\p{L}\p{M}]*(?:['’][\p{L}\p{M}]+)*/gu;
  const CODE_CHARS = '\\`$={}<>|#';
  const ELISION = new Set(['fr', 'it', 'pt']);
  const ELIDED = {
    fr: new Set('l d j m t s c n qu jusqu lorsqu puisqu quoiqu presqu quelqu aujourd'.split(' ')),
    it: new Set('l d c m t s v n un dell all dall nell sull coll pell quest quell bell sant tutt nessun ciascun buon gl'.split(' ')),
    pt: new Set('d n'.split(' ')),
  };
  let skipRe = null;
  let endRe = null;
  const SKIP = { test: tok => {
    if (!skipRe) {
      const lettered = (ch, v) => /[\p{L}'’-]/u.test(layouts.convert(ch, 'en', N(), v)) || [...'aeiouyzcnrsdlt'].some(x => {
        const c = layouts.convert(ch + x, 'en', N(), v);
        return [...c].length === 1 && /\p{L}/u.test(c);
      });
      const keep = [...CODE_CHARS].filter(ch => !layouts.variants().some(v => lettered(ch, v)));
      const cls = keep.map(ch => `\\${ch}`).join('');
      skipRe = new RegExp(`${cls ? `[${cls}]|` : ''}^[a-z][a-z0-9+.-]*:\\/\\/|^www\\.|\\S@\\S+\\.[a-z]{2,}|\\.[a-z]{2,4}\\/.`, 'i');
      const ends = [...CODE_CHARS].filter(ch => layouts.variants().some(v => /^[.,;:!?]$/.test(layouts.convert(ch, 'en', N(), v))));
      endRe = ends.length ? new RegExp(`(?:(?<=\\S)|^)[${ends.map(ch => (/[\\\]^-]/.test(ch) ? `\\${ch}` : ch)).join('')}]+$`, 'u') : null;
    }
    return skipRe.test(endRe ? tok.replace(endRe, '') : tok);
  } };
  const ODD = /[_[\]{}\\|^~`<>=]/;
  const ODD_ALL = /[_[\]{}\\|^~`<>=]/g;
  const SYMBOLISH = /[_[\]{}\\|^~`<>=+*#$%&@]/;
  const TOKEN = /^[«"“„(¿¡]*[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*['’]?[»"”),.;:!?…]*$/u;
  const PARAMS = { sure: 2.5, margin: 2.0, weakMargin: 1.0, accentDominance: 1.0, accentPick: 1.5, accentFix: 2.0, accentKnownMax: 4.5, englishZipf: 3.0, shortLen: 2, loneZipf: 5.5, ctxSure: 0.95, ctxPrior: 0.995, ctxSmooth: 20, ctxTemper: 0.7, ctxPriorPow: 1, ctxCaps: 5, ctxCapsSure: 0.99, ctxOne: 0.98, ctxFix: 0.9, ctxName: 0.5, digitWord: 7.0, toneSure: 0.98, toneMix: 5, toneForms: 12, dottedZipf: 3.5, dottedMargin: 1.0, stemZ: 1.0 };
  let strips = null;
  let index = null;
  let ctxIndex = null;
  const ctxGroups = new Map();
  let tonesIndex = null;

  const on = () => pair.latinOnly();
  const restores = () => tables().length > 0;
  const words = s => s.match(WORD_RE) || [];
  const letters = s => words(s).join('').length;
  const z = (code, w) => lang.zipf(code, w.toLowerCase());
  const valid = (code, w) => lang.validWord(code, w.toLowerCase());
  const known = (code, w) => z(code, w) > 0 || valid(code, w);
  function one(w, c) {
    const zz = z(c, w);
    if (zz > 0) return zz;
    if (valid(c, w)) return 1;
    const cut = c === 'en' ? -1 : Math.max(w.lastIndexOf("'"), w.lastIndexOf('’'));
    if (cut > 0 && cut <= 6 && cut < w.length - 2 && ((ELISION.has(c) && ELIDED[c].has(w.slice(0, cut).toLowerCase())) || (cut >= 2 && /^[\p{Lu}\d]/u.test(w)))) {
      const head = one(w.slice(0, cut), c);
      const tail = one(w.slice(cut + 1), c);
      if (head > 0 && tail > 0) return Math.min(head, tail);
    }
    return 0;
  }
  const best = (w, codes) => Math.max(...codes.map(c => one(w, c)));

  function score(s, codes) {
    const ws = words(s);
    if (!ws.length) return -1;
    const parts = Math.min(...ws.map(w => (ws.length > 1 && [...w].length < 2 ? Math.min(1, best(w, codes)) : best(w, codes))));
    const whole = s.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
    if (ws.length > 1 && /^[\p{L}\d]+(?:-[\p{L}\d]+)+$/u.test(whole)) return Math.max(parts, ...codes.map(c => z(c, whole)));
    return parts;
  }

  function tables() {
    if (!strips) strips = (((pair.get().accents || {})[N()]) || []).map(t => new Map(Object.entries(t)));
    return strips;
  }

  function strip(word, table) {
    let out = '';
    for (const ch of word) out += table.has(ch) ? table.get(ch) : ch;
    return out;
  }

  function stripForms(key) {
    if (index === null) {
      try {
        index = store.buffer(`strip_${N()}.txt`);
      } catch {
        index = false;
      }
    }
    if (!index || !key) return '';
    const target = Buffer.from(key, 'utf8');
    let lo = 0;
    let hi = index.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const start = mid === 0 ? 0 : index.lastIndexOf(10, mid - 1) + 1;
      let end = index.indexOf(10, mid);
      if (end < 0) end = index.length;
      let sp = index.indexOf(32, start);
      if (sp < 0 || sp > end) sp = end;
      const cmp = Buffer.compare(index.subarray(start, sp), target);
      if (cmp === 0) return sp < end ? index.toString('utf8', sp + 1, end) : '';
      if (cmp < 0) lo = end + 1;
      else hi = start;
    }
    return '';
  }

  function loadCtx() {
    if (ctxIndex) return ctxIndex;
    ctxIndex = new Map();
    let text = '';
    try {
      text = store.text(`ctx_${N()}.txt`);
    } catch {
      return ctxIndex;
    }
    let at = 0;
    while (at < text.length) {
      let nl = text.indexOf('\n', at);
      if (nl < 0) nl = text.length;
      const tab = text.indexOf('\t', at);
      if (tab > at && tab < nl) ctxIndex.set(text.slice(at, tab), text.slice(tab + 1, nl));
      at = nl + 1;
    }
    return ctxIndex;
  }

  function ctxGroup(key) {
    if (ctxGroups.has(key)) return ctxGroups.get(key);
    const raw = loadCtx().get(key);
    let group = null;
    if (raw) {
      const [members, totals, left, right, caps, limit] = raw.split('\t');
      const rows = text => new Map((text ? text.split(' ') : []).map(item => {
        const i = item.lastIndexOf(':');
        return [item.slice(0, i), item.slice(i + 1).split(',').map(Number)];
      }));
      group = { members: members.split(' '), totals: totals.split(',').map(Number), left: rows(left), right: rows(right), caps: caps ? caps.split(',').map(Number) : null, limit: Number(limit) || 0 };
    }
    ctxGroups.set(key, group);
    return group;
  }

  function neighbours(text, start, end) {
    const STOP = /^[¿¡?!.,;:«»"()]$/;
    const near = (gap, word, edge) => {
      if (/\n/.test(gap)) return edge;
      if (!word) return edge;
      if (STOP.test(word)) return word;
      return strip(word.toLowerCase(), tables()[0]);
    };
    const before = text.slice(Math.max(0, start - 60), start);
    const lm = /([\p{L}\p{M}'’]+|[¿¡?!.,;:«»"()])?(\s*)$/u.exec(before);
    const after = text.slice(end, end + 60);
    const rm = /^(\s*)([\p{L}\p{M}'’]+|[¿¡?!.,;:«»"()])?/u.exec(after);
    const cap = (gap, word) => !/\n/.test(gap) && !!word && /^\p{Lu}/u.test(word);
    return [near(lm[2], lm[1], '^'), near(rm[1], rm[2], '$'), cap(lm[2], lm[1]), cap(rm[1], rm[2])];
  }

  function ctxChoice(lower, opts, text, start) {
    const key = strip(opts[0][0], tables()[0]);
    const group = ctxGroup(key);
    if (!group || !group.members.includes(lower) && !opts.some(o => group.members.includes(o[0]))) return null;
    const [l, r, lCap, rCap] = neighbours(text, start, start + lower.length);
    const first = text[start];
    const midCap = first !== first.toLowerCase() && l !== '^' && (/^[,;:]$/.test(l) || !/^[¿¡?!.«»"()]$/.test(l));
    let members = group.members;
    let prior = group.totals;
    const at = members.indexOf(key);
    if (!midCap && at >= 0 && first !== first.toLowerCase() && group.caps && group.caps[at] >= PARAMS.ctxName * group.totals[at]) return null;
    if (midCap && PARAMS.ctxCaps >= 0) {
      if (!group.caps || group.caps.reduce((a, b) => a + b, 0) < PARAMS.ctxCaps) return null;
      if (group.caps.length > members.length) members = members.concat(key);
      prior = group.caps.map(c => c + 0.5);
    }
    const total = group.totals.reduce((a, b) => a + b, 0);
    const psum = prior.reduce((a, b) => a + b, 0);
    const score = prior.map(t => PARAMS.ctxPriorPow * Math.log(t / psum));
    let evidence = 0;
    let sides = 0;
    for (const [rows, tok, cap] of [[group.left, l, lCap], [group.right, r, rCap]]) {
      const row = rows.get(tok) || (cap ? rows.get('<C>') : undefined);
      if (!row) continue;
      const seen = row.reduce((a, b) => a + b, 0);
      evidence += seen;
      sides++;
      score.forEach((v, i) => {
        const c = i < row.length ? row[i] : seen;
        const t = i < row.length ? group.totals[i] : total;
        score[i] += PARAMS.ctxTemper * Math.log((c + PARAMS.ctxSmooth * seen / total) / (t + PARAMS.ctxSmooth));
      });
    }
    const top = Math.max(...score);
    const exp = score.map(v => Math.exp(v - top));
    const sum = exp.reduce((a, b) => a + b, 0);
    const ranked = members.map((w, i) => [w, exp[i] / sum]).sort((a, b) => b[1] - a[1]);
    const sure = midCap && PARAMS.ctxCaps >= 0 ? PARAMS.ctxCapsSure : sides > 1 ? PARAMS.ctxSure : sides ? PARAMS.ctxOne : PARAMS.ctxPrior;
    return { best: ranked[0][0], p: ranked[0][1], ranked, evidence, sure: Math.max(group.limit, members.includes(lower) ? sure : Math.min(sure, PARAMS.ctxFix)) };
  }

  function bareText(text) {
    const marks = tables()[0];
    for (const ch of text.toLowerCase()) if (marks.has(ch)) return false;
    return true;
  }

  function accentOptions(lower) {
    if (!tables().length) return [];
    const keys = new Set([lower]);
    for (const t of tables()) keys.add(strip(lower, t));
    const seen = new Map();
    for (const k of keys) {
      const raw = stripForms(k);
      if (!raw) continue;
      for (const item of raw.split(' ')) {
        const i = item.lastIndexOf(':');
        const w = item.slice(0, i);
        const zz = Number(item.slice(i + 1));
        if (w !== lower && (!seen.has(w) || seen.get(w) < zz)) seen.set(w, zz);
      }
    }
    return [...seen].sort((a, b) => b[1] - a[1]);
  }

  const DOTTED = new Set(['tr', 'az']);

  function shape(orig, word) {
    const up = DOTTED.has(N()) ? x => x.toLocaleUpperCase('tr') : x => x.toUpperCase();
    if (orig === orig.toUpperCase() && orig !== orig.toLowerCase() && orig.length > 1) return up(word);
    if (orig[0] !== orig[0].toLowerCase()) return up(word[0]) + word.slice(1);
    return word;
  }

  const ASKED = { που: 'πού', πως: 'πώς' };

  function questionWords(text, changes, picks) {
    if (N() !== 'el') return;
    const re = /(?:^|(?<=[.!;…\n]\s*))\s*(\p{L}+)(?=[^.!;…\n]*;)/gu;
    let m;
    while ((m = re.exec(text)) !== null) {
      const w = m[1];
      const to = ASKED[w.toLowerCase()];
      const at = m.index + m[0].length - w.length;
      if (!to || changes.some(c => c.index === at) || picks.some(c => c.index === at)) continue;
      picks.push({ from: w, index: at, options: [shape(w, to)], why: 'неоднозначно, не менял' });
    }
  }

  function dottedI(text, changes, picks) {
    const nat = N();
    if (!DOTTED.has(nat)) return;
    const re = /(?<![\p{L}\p{M}\d'’])I[\p{Ll}\p{M}]+(?![\p{L}\p{M}\d])/gu;
    let m;
    while ((m = re.exec(text)) !== null) {
      const at = m.index;
      if (changes.some(c => c.index < at + m[0].length && at < c.index + c.from.length) || picks.some(c => c.index === at)) continue;
      const dotted = 'i' + m[0].slice(1);
      const dotless = 'ı' + m[0].slice(1);
      const zd = Math.max(z(nat, dotted), valid(nat, dotted) ? 1 : 0);
      const zl = Math.max(z(nat, dotless), valid(nat, dotless) ? 1 : 0, ...accentOptions(dotted).filter(o => o[0][0] === 'ı').map(o => o[1]));
      const ze = z('en', dotted);
      if (zd <= zl || (ze >= PARAMS.englishZipf && ze >= zd) || sentenceLang(text, at) !== nat) continue;
      if (zd >= PARAMS.dottedZipf && zd - zl >= PARAMS.dottedMargin) changes.push({ from: m[0], to: 'İ' + m[0].slice(1), index: at, options: [], why: 'пропущены надстрочные знаки' });
      else picks.push({ from: m[0], index: at, options: ['İ' + m[0].slice(1)], why: 'пропущены надстрочные знаки' });
    }
    changes.sort((a, b) => a.index - b.index);
  }

  function telexTone(base, tone) {
    const MARKS = { s: '́', f: '̀', r: '̉', x: '̃', j: '̣' };
    const chars = [...base];
    const vowels = [];
    chars.forEach((ch, i) => {
      if (/[aăâeêioôơuưy]/.test(ch)) vowels.push(i);
    });
    if (!vowels.length) return [];
    const at = [];
    const pri = vowels.find(i => /[ăâêôơư]/.test(chars[i]) && !(chars[i] === 'ư' && chars[i + 1] === 'ơ'));
    if (pri !== undefined) at.push(pri);
    else {
      const end = vowels[vowels.length - 1] === chars.length - 1;
      if (vowels.length === 1) at.push(vowels[0]);
      else if (vowels.length === 3) at.push(vowels[1]);
      else {
        at.push(end ? vowels[0] : vowels[1]);
        at.push(end ? vowels[1] : vowels[0]);
      }
    }
    const qu = /^(qu|gi)/.test(base) && vowels.length > 1;
    return [...new Set(at.map(i => (qu && i === vowels[0] ? vowels[1] : i)))].map(i => chars.map((ch, k) => (k === i ? (ch + MARKS[tone]).normalize('NFC') : ch)).join(''));
  }

  function telex(word) {
    if (!pair.get().telex || !/^[a-z]+$/i.test(word) || word.length < 2) return [];
    const low = word.toLowerCase();
    let tone = '';
    let rest = low;
    const m = /^([^aeiouy]*[aeiouyw][a-z]*?)([sfrxj])([a-z]*)$/.exec(low);
    if (m && !/[sfrxj]/.test(m[3]) && /^(c|ch|m|n|ng|nh|p|t)?$/.test(m[3].replace(/[aeiouwy]/g, ''))) {
      tone = m[2];
      rest = m[1] + m[3];
    }
    let base = rest.replace(/^dd/, 'đ').replace(/uow/g, 'ươ').replace(/uwo/g, 'ươ').replace(/aa/g, 'â').replace(/aw/g, 'ă').replace(/ee/g, 'ê').replace(/oo/g, 'ô').replace(/ow/g, 'ơ').replace(/uw/g, 'ư').replace(/(^|[^aeiou])w/g, '$1ư');
    if (/w/.test(base) || (!tone && base === low)) return [];
    return tone ? telexTone(base, tone) : [base];
  }

  function broken(p) {
    const gaps = p.match(/(?<=\p{L})[^\p{L}\s]+(?=\p{L})/gu) || [];
    return gaps.length >= 2 || gaps.some(g => ODD.test(g));
  }

  function stem(w) {
    const nat = N();
    const ch = [...w.toLowerCase()];
    if (ch.length < 5) return false;
    for (let k = ch.length - 1; k >= Math.max(3, Math.ceil(ch.length * 0.6), ch.length - 4); k--) {
      const head = ch.slice(0, k).join('');
      if (z(nat, head) > 0 || valid(nat, head)) return true;
    }
    return false;
  }

  function accentLike(p, c) {
    const a = words(p).join('').toLowerCase();
    const b = words(c).join('').toLowerCase();
    return tables().some(t => strip(b, t) === a);
  }

  function keepTail(p, c) {
    const a = (/[?!.,:;]+$/.exec(p) || [''])[0];
    const b = (/[^\p{L}\p{M}\d]+$/u.exec(c) || [''])[0];
    if (!a || !b || a === b || /[\p{L}\p{M}\d]/u.test(b) || ODD.test(p)) return c;
    return c.slice(0, c.length - b.length) + a;
  }

  function convert(text, opts = {}) {
    const mode = opts.mode || 'auto';
    const nat = N();
    const parts = text.split(/(\s+)/);
    const usable = (p, i) => i % 2 === 0 && p && !SKIP.test(p);
    const lettered = parts.findIndex(p => /\p{L}/u.test(p));
    const ended = i => {
      let space = true;
      for (let j = i - 1; j >= 0; j--) {
        for (let k = parts[j].length - 1; k >= 0; k--) {
          const ch = parts[j][k];
          if (space && /\s/.test(ch)) continue;
          space = false;
          if (!/["»)]/.test(ch)) return /[.!?…]/.test(ch);
        }
      }
      return false;
    };
    let best = null;
    for (const v of layouts.variants()) {
      const out = parts.slice();
      const stats = { 'en>ru': 0, 'ru>en': 0 };
      let gain = 0;
      let extra = 0;
      if (mode !== 'auto') {
        const [from, to] = mode === 'en>ru' ? ['en', nat] : [nat, 'en'];
        parts.forEach((p, i) => {
          if (!usable(p, i)) return;
          out[i] = layouts.convert(p, from, to, v);
          if (out[i] !== p) {
            stats[mode]++;
            gain += score(out[i], [to]) > 0 ? 1 : 0;
          }
        });
      } else {
        const plans = parts.map((p, i) => {
          if (!usable(p, i) || !/\p{L}/u.test(p)) return null;
          const here = score(p, [nat, 'en']);
          const options = [];
          const a = layouts.convert(p, 'en', nat, v);
          if (a !== p) options.push({ to: a, dir: 'en>ru', z: score(a, [nat]), n: words(a).length });
          const b = layouts.convert(p, nat, 'en', v);
          if (b !== p) options.push({ to: b, dir: 'ru>en', z: score(b, ['en']), n: words(b).length });
          if (here <= 0) for (const t of telex(words(p).length === 1 ? words(p)[0] : '')) options.push({ to: p.replace(words(p)[0], shape(words(p)[0], t)), dir: 'en>ru', z: score(t, [nat]), n: 1, telex: true });
          if (a !== p && !options.some(o => o.z > 0) && broken(p) && words(a).length === 1 && stem(words(a)[0])) options.push({ to: a, dir: 'en>ru', z: PARAMS.stemZ, n: 1, stem: true });
          const len = letters(p);
          const keeps = o => {
            const lost = len - letters(o.to);
            return o.telex || lost <= 0 || (here <= 0 && lost === 1 && /[.,;:!?]$/.test(o.to) && /\p{L}$/u.test(p));
          };
          const fit = options.filter(o => o.z > 0 && words(o.to).length <= words(p).length && keeps(o)).sort((x, y) => y.z - x.z);
          const inner = fit.length > 0 && /\p{L}[^\p{L}\s-]+\p{L}/u.test(p) && words(fit[0].to).length < words(p).length;
          return fit.length ? { i, here: inner ? 0 : here, good: fit[0], fit, len } : null;
        }).filter(Boolean);
        const real = (pl, o) => {
          const a = words(parts[pl.i]);
          const b = words(o.to);
          if (o.dir !== 'en>ru' || b.length !== 1 || a.length !== 1 || /['’]/.test(o.to) || [...a[0]].length < 3 || [...b[0]].length < 3) return true;
          const name = a[0] !== a[0].toLowerCase() && lettered >= 0 && lettered < pl.i && !ended(pl.i);
          return name || !valid(nat, a[0]) || valid(nat, b[0]);
        };
        const dotOnly = pl => pl.good.dir === 'ru>en' && parts[pl.i].replace(/İ/g, 'I') === pl.good.to;
        const sure = plans.filter(pl => pl.len >= 3 && pl.good.z >= PARAMS.sure && (pl.here <= 0 || (pl.good.z - pl.here >= PARAMS.margin && real(pl, pl.good))) && !dotOnly(pl));
        const symbol = parts.some((p, i) => {
          if (!usable(p, i) || /\d/.test(p)) return false;
          const c = layouts.convert(p, 'en', nat, v);
          if (c === p) return false;
          const ws = words(c);
          if (!letters(p) && ODD.test(p) && /^[?!]$/.test(c) && new Set(text.match(ODD_ALL)).size === 1 && (i + 2 >= parts.length || /^\p{Lu}/u.test(parts[i + 2]))) return true;
          if (letters(p) <= 2 && (letters(p) > 0 ? score(p, [nat, 'en']) <= 0 : ODD.test(p)) && ws.length === 1 && letters(c) > letters(p) && z(nat, ws[0]) >= PARAMS.loneZipf) return true;
          if (v !== layouts.variants()[0] && c.slice(0, -1) === p.slice(0, -1) && !/[\p{L}\p{M}]$/u.test(c) && !(/[.!?]$/.test(c) && (i + 2 >= parts.length || /^\p{Lu}/u.test(parts[i + 2])))) return false;
          return ODD.test(p) && !ODD.test(c) && TOKEN.test(c) && letters(p) > 0 && score(c, [nat]) > 0;
        });
        const moved = parts.map((p, i) => (usable(p, i) ? layouts.convert(p, 'en', nat, v) : p)).join('');
        const shut = t => {
          let d = 0;
          for (const ch of t) {
            if (ch === '(') d++;
            else if (ch === ')' && --d < 0) return false;
          }
          return d === 0;
        };
        const marks = (/[\p{L}\d]\((?=$|[\s.,;:!?])/u.test(text) && !shut(text) && shut(moved))
          || (/(?:^|\s)@\p{L}[^@\n]*[\p{L}.!?]@(?=$|[\s.,;:!?])/u.test(text) && !/@/.test(moved) && /"/.test(moved));
        const wrong = sure.length > 0 || symbol || marks;
        const both = pl => pl.fit.some(o => o.dir !== pl.good.dir && words(o.to).join(' ') === words(pl.good.to).join(' '));
        const dirs = new Set(sure.filter(pl => !both(pl)).map(pl => pl.good.dir));
        if (!dirs.size && sure.length) {
          const sum = code => sure.reduce((t, pl) => t + words(pl.good.to).reduce((u, w) => u + z(code, w), 0), 0);
          dirs.add(sum(nat) >= sum('en') ? 'en>ru' : 'ru>en');
        }
        if (symbol || marks) {
          dirs.add('en>ru');
          gain++;
        }
        if (dirs.size === 1) for (const pl of plans) pl.good = pl.fit.find(o => dirs.has(o.dir)) || pl.good;
        const done = new Set();
        const take = plans.filter(pl => {
          if (dotOnly(pl) && dirs.size === 1 && dirs.has('ru>en') && sure.some(x => x !== pl)) return pl.good.z >= pl.here - 1;
          const grows = letters(pl.good.to) > pl.len;
          return pl.here <= 0 ? (pl.len > PARAMS.shortLen || wrong) : (pl.good.z - pl.here >= (wrong ? PARAMS.weakMargin : PARAMS.margin) || (wrong && grows)) && (pl.len >= 3 || wrong) && real(pl, pl.good);
        });
        const hard = take.some(pl => pl.good.dir !== 'en>ru' || !accentLike(parts[pl.i], pl.good.to));
        for (const pl of take) {
          out[pl.i] = hard ? pl.good.to : keepTail(parts[pl.i], pl.good.to);
          stats[pl.good.dir]++;
          done.add(pl.i);
          gain++;
        }
        const later = [];
        for (const d of dirs) {
          const [from, to] = d === 'en>ru' ? ['en', nat] : [nat, 'en'];
          parts.forEach((p, i) => {
            if (done.has(i) || !usable(p, i) || later.some(x => x.i === i)) return;
            const c = layouts.convert(p, from, to, v);
            if (c === p) return;
            const digit = /^\d$/.test(p) && words(c).length === 1 && z(to, words(c)[0]) >= PARAMS.digitWord;
            const mark = /^[^\p{Ll}\s]$/u.test(p) && /^[?!:;]$/.test(c) && (i + 2 >= parts.length || /^[\p{Lu}«"]/u.test(parts[i + 2]));
            if (/^\d+$/.test(p) && !digit && !mark) return;
            const same = words(c).join(' ') === words(p).join(' ');
            const joined = !same && words(p).length > words(c).length && words(c).join('').replace(/['’]/g, '') === words(p).join('') && score(c, [to]) > 0;
            const lone = !same && !words(p).length && words(c).length === 1 && z(to, words(c)[0]) >= PARAMS.loneZipf;
            if (!same && !joined && !lone && !digit && !mark) return;
            if (same && d === 'ru>en' && letters(p) >= 3 && words(p).join('') !== words(p).join('').toUpperCase() && score(p, [nat]) > 0 && score(c, ['en']) <= 0) return;
            later.push({ i, c, same, d });
          });
        }
        const loud = hard || later.some(x => !x.same || SYMBOLISH.test(parts[x.i])) || take.some(pl => SYMBOLISH.test(parts[pl.i]));
        for (const x of later) {
          if (x.same && !loud && x.d === 'en>ru' && !SYMBOLISH.test(parts[x.i]) && !/\p{L}\/$/u.test(parts[x.i])) continue;
          out[x.i] = x.c;
          done.add(x.i);
          if (!x.same) extra++;
        }
      }
      const res = { out: out.join(''), stats, variant: v, gain, extra };
      if (!best || res.gain > best.gain || (res.gain === best.gain && res.extra > best.extra)) best = res;
    }
    const dir = best.stats['ru>en'] > best.stats['en>ru'] ? 'ru>en' : mode === 'ru>en' ? 'ru>en' : 'en>ru';
    return { out: best.out, changed: best.out !== text, dir, stats: best.stats, segs: [], variant: best.variant };
  }

  const spans = { text: null, code: null, last: null, seen: new Map() };

  function sentenceLang(text, at) {
    if (spans.text !== text || spans.code !== N()) Object.assign(spans, { text, code: N(), last: null, seen: new Map() });
    const last = spans.last;
    if (last && at >= last.from && at < last.end) return last.lang;
    const from = Math.max(text.lastIndexOf('.', at), text.lastIndexOf('!', at), text.lastIndexOf('?', at), text.lastIndexOf('\n', at)) + 1;
    const stop = /[.!?\n]/g;
    stop.lastIndex = at;
    const hit = stop.exec(text);
    const end = hit ? hit.index : text.length;
    const key = `${from}:${end}`;
    if (!spans.seen.has(key)) {
      let nat = 0;
      let en = 0;
      for (const w of words(text.slice(from, end))) {
        const kn = known(N(), w);
        const ke = known('en', w);
        if (kn && !ke) nat++;
        else if (ke && !kn) en++;
        else if (kn && ke && z('en', w) > z(N(), w) + 1) en++;
        else if (kn && ke && z(N(), w) > z('en', w) + 1) nat++;
      }
      spans.seen.set(key, en > nat ? 'en' : N());
    }
    spans.last = { from, end, lang: spans.seen.get(key) };
    return spans.last.lang;
  }

  const stripped = w => tables().length > 0 && accentOptions(w.toLowerCase()).some(o => adds(w.toLowerCase(), o[0]));

  function accentZipf(w) {
    const lower = w.toLowerCase();
    return tables().length > 0 ? Math.max(0, ...accentOptions(lower).filter(o => adds(lower, o[0])).map(o => o[1])) : 0;
  }

  function adds(orig, cand) {
    if (/^[\x00-\x7f]*$/.test(orig)) return true;
    const a = [...orig];
    const b = [...cand];
    const t = tables()[0];
    return a.length === b.length && a.every((ch, i) => ch === b[i] || ch === t.get(b[i]));
  }

  function accents(text) {
    const changes = [];
    const picks = [];
    if (!tables().length || pair.get().restore === false) return { out: text, changes, picks };
    if (pair.get().telex) return toneMarks(text);
    const nat = N();
    const bare = bareText(text);
    WORD_RE.lastIndex = 0;
    let m;
    const re = new RegExp(WORD_RE.source, 'gu');
    while ((m = re.exec(text)) !== null) {
      const w = m[0];
      const lower = w.toLowerCase();
      const single = w.length < 2;
      if (single ? !(bare && ctxGroup(strip(lower, tables()[0]))) : w === w.toUpperCase() && w !== lower) continue;
      const opts = accentOptions(lower).filter(o => adds(lower, o[0]));
      if (!opts.length) continue;
      const native = sentenceLang(text, m.index) === nat;
      const ctx = bare && native ? ctxChoice(lower, opts, text, m.index) : null;
      if (ctx && ctx.p >= ctx.sure) {
        if (ctx.best !== lower && adds(lower, ctx.best)) changes.push({ from: w, to: shape(w, ctx.best), index: m.index, options: ctx.ranked.slice(1, 3).map(o => shape(w, o[0])).filter(o => o !== w), why: 'пропущены надстрочные знаки' });
        continue;
      }
      if (single) continue;
      const zn = pair.get().restoreInvalid && !valid(nat, lower) && z(nat, lower) < opts[0][1] ? 0 : z(nat, lower);
      const ze = z('en', lower);
      if (ze >= PARAMS.englishZipf && ze >= zn) continue;
      if (ctx) {
        const order = new Map(ctx.ranked.map(([o], i) => [o, i]));
        opts.sort((a, b) => (order.has(a[0]) ? order.get(a[0]) : 99) - (order.has(b[0]) ? order.get(b[0]) : 99));
      }
      if (zn > 0 || valid(nat, lower)) {
        const diff = opts[0][1] - zn;
        if (diff < PARAMS.accentPick || ze >= PARAMS.englishZipf || !native) continue;
        const one = opts.length === 1 || opts[0][1] - opts[1][1] >= (pair.get().accentDominance || PARAMS.accentDominance);
        if (one && zn <= PARAMS.accentKnownMax && diff >= PARAMS.accentFix && !valid(nat, lower)) changes.push({ from: w, to: shape(w, opts[0][0]), index: m.index, options: [], why: 'пропущены надстрочные знаки' });
        else picks.push({ from: w, index: m.index, options: opts.slice(0, 3).map(o => shape(w, o[0])), why: 'пропущены надстрочные знаки' });
        continue;
      }
      if (!native) continue;
      const sole = opts.length === 1 || opts[0][1] - opts[1][1] >= (pair.get().accentDominance || PARAMS.accentDominance);
      if (sole && opts[0][1] > 0) changes.push({ from: w, to: shape(w, opts[0][0]), index: m.index, options: opts.slice(1, 3).map(o => shape(w, o[0])), why: 'пропущены надстрочные знаки' });
      else picks.push({ from: w, index: m.index, options: opts.slice(0, 3).map(o => shape(w, o[0])), why: 'пропущены надстрочные знаки' });
    }
    dottedI(text, changes, picks);
    questionWords(text, changes, picks);
    let out = '';
    let at = 0;
    for (const c of changes) {
      out += text.slice(at, c.index) + c.to;
      at = c.index + c.from.length;
    }
    out += text.slice(at);
    let shift = 0;
    for (const c of changes) {
      c.index += shift;
      shift += c.to.length - c.from.length;
    }
    return { out, changes, picks };
  }

  function loadTones() {
    if (tonesIndex) return tonesIndex;
    tonesIndex = { uni: new Map(), bi: new Map(), forms: new Map() };
    let text = '';
    try {
      text = store.text(`tones_${N()}.txt`);
    } catch {
      return tonesIndex;
    }
    let at = 0;
    while (at < text.length) {
      let nl = text.indexOf('\n', at);
      if (nl < 0) nl = text.length;
      const tab = text.indexOf('\t', at);
      if (tab > at && tab < nl) {
        const key = text.slice(at, tab);
        (key.includes(' ') ? tonesIndex.bi : tonesIndex.uni).set(key, text.slice(tab + 1, nl));
      }
      at = nl + 1;
    }
    return tonesIndex;
  }

  function toneForms(bare) {
    const t = loadTones();
    if (t.forms.has(bare)) return t.forms.get(bare);
    const raw = t.uni.get(bare);
    let got = { words: [bare], counts: [1] };
    if (raw) {
      const items = raw.split(' ').slice(0, PARAMS.toneForms).map(x => {
        const i = x.lastIndexOf(':');
        return [x.slice(0, i), Number(x.slice(i + 1))];
      });
      got = { words: items.map(x => x[0]), counts: items.map(x => x[1]) };
    }
    t.forms.set(bare, got);
    return got;
  }

  function toneChain(text, toks) {
    const t = loadTones();
    const table = tables()[0];
    const nodes = toks.map(m => {
      const lower = m[0].toLowerCase();
      const f = toneForms(strip(lower, table));
      const sum = f.counts.reduce((a, b) => a + b, 0);
      const k = f.words.length;
      return { m, lower, words: f.words, phi: f.counts.map(c => (c + 0.5) / (sum + 0.5 * k)) };
    });
    const psi = [];
    for (let i = 0; i + 1 < nodes.length; i++) {
      const a = nodes[i];
      const b = nodes[i + 1];
      const raw = t.bi.get(`${strip(a.lower, table)} ${strip(b.lower, table)}`);
      const pairs = new Map();
      let total = 0;
      if (raw) {
        for (const x of raw.split(' ')) {
          const j = x.lastIndexOf(':');
          const c = Number(x.slice(j + 1));
          pairs.set(x.slice(0, j), c);
          total += c;
        }
      }
      psi.push((k, l) => {
        if (!total) return 1;
        const indep = a.phi[k] * b.phi[l];
        const c = pairs.get(k.toString(36) + l.toString(36)) || 0;
        return (c + PARAMS.toneMix * indep) / ((total + PARAMS.toneMix) * indep);
      });
    }
    const norm = v => {
      const s = v.reduce((x, y) => x + y, 0) || 1;
      return v.map(x => x / s);
    };
    const fwd = [norm(nodes[0].phi.slice())];
    for (let i = 1; i < nodes.length; i++) {
      fwd.push(norm(nodes[i].phi.map((p, l) => p * fwd[i - 1].reduce((acc, f, k) => acc + f * psi[i - 1](k, l), 0))));
    }
    const bwd = new Array(nodes.length);
    bwd[nodes.length - 1] = nodes[nodes.length - 1].phi.map(() => 1);
    for (let i = nodes.length - 2; i >= 0; i--) {
      bwd[i] = norm(nodes[i].phi.map((_, k) => nodes[i + 1].phi.reduce((acc, p, l) => acc + psi[i](k, l) * p * bwd[i + 1][l], 0)));
    }
    return nodes.map((n, i) => {
      const mar = norm(fwd[i].map((f, k) => f * bwd[i][k]));
      const ranked = n.words.map((w, k) => [w, mar[k]]).sort((x, y) => y[1] - x[1]);
      return { m: n.m, lower: n.lower, ranked };
    });
  }

  function toneMarks(text) {
    const changes = [];
    const picks = [];
    if (!bareText(text) || !loadTones().uni.size) return { out: text, changes, picks };
    const re = /\p{L}+/gu;
    let chain = [];
    let last = -1;
    const flush = () => {
      if (!chain.length) return;
      for (const r of toneChain(text, chain)) {
        const [best, p] = r.ranked[0];
        if (best === r.lower || sentenceLang(text, r.m.index) !== N()) continue;
        if (p >= PARAMS.toneSure) changes.push({ from: r.m[0], to: shape(r.m[0], best), index: r.m.index, options: r.ranked.slice(1, 3).filter(o => o[1] >= 0.05).map(o => shape(r.m[0], o[0])), why: 'пропущены надстрочные знаки' });
      }
      chain = [];
    };
    let m;
    while ((m = re.exec(text)) !== null) {
      if (last >= 0 && !/^[ \t]+$/.test(text.slice(last, m.index))) flush();
      chain.push(m);
      last = m.index + m[0].length;
    }
    flush();
    let out = '';
    let at = 0;
    for (const c of changes) {
      out += text.slice(at, c.index) + c.to;
      at = c.index + c.from.length;
    }
    out += text.slice(at);
    let shift = 0;
    for (const c of changes) {
      c.index += shift;
      shift += c.to.length - c.from.length;
    }
    return { out, changes, picks };
  }

  function reset() {
    strips = null;
    index = null;
    skipRe = null;
    ctxIndex = null;
    ctxGroups.clear();
    tonesIndex = null;
  }

  return { on, restores, convert, accents, stripped, accentZipf, telex, known, sentenceLang, reset, PARAMS };
})();

const smart = (() => {
  const N = () => pair.native();
  const K = code => (code === 'ru' ? N() : code);
  let variant = '';
  const convert = (text, from, to, v) => layouts.convert(text, K(from), K(to), v === undefined ? variant : v);

  const PARAMS = { kappa: 1.5, tau: 2.25, rho: 12.0, bias: 3.0, resid: 0.3, noLetters: 10.0, bothOov: 0.0, bothOovNative: 0, validZipf: 2.5, quoteOov: 4.0, tailPenalty: 0.5, tailMargin: 4, acronymZipf: 3.0, typoZipf: 3.0, slipZipf: 4.0, mixedZipf: 3.0, digitWordZipf: 7.0, accentLoss: 0.5, seenShort: 20, seenLong: 5, seenSure: 50, seenEnglish: 4.0, translitOov: 20 };

  const ACRONYMS = new Set('ssd hdd usb pdf kde cpu gpu ram rom api url html css sql php ios ui ux ai cd dvd gps sms vpn dns ip tcp udp http https json xml csv hdmi lan wifi wlan nfc bios uefi iso gnu nasa fbi cia usa eu ceo cto hr seo crm erp doc docx xls xlsx ppt txt png jpg jpeg gif svg mp3 mp4 avi mkv zip rar tar gz exe apk app lol omg btw fyi asap faq diy gmt utc usd eur gb mb kb tb khz mhz ghz fps dpi rpm kwh mah gbps mbps ssh ftp git npm sdk ide cli gui os pc ok it pr qa tv dj vip lte vr ar id bmw ibm amd msi hp lg ps ea gta nba nfl bbc cnn ufc mma mms rtx gtx nvme oled lcd led sim imei pin otp kpi mvp roi smm rgb hdr ips atx psu nas raid ntfs gpt llm ocr pvp pve npc rpg mmo afk wtf irl'.split(' '));
  const UNITS = new Set('к кк т тыс млн млрд р руб кг г гр км м см мм л мл гб мб кб тб гц кгц мгц ггц вт квт шт мин ч сек с лет год мес х е й я го ти ой ый ая ое ые ых'.split(' '));

  const ZH_HOSTS_UK = new Set(['що', 'ну', 'так', 'та', 'це', 'вже', 'а', 'і', 'й', 'але', 'ти', 'ми', 'ви', 'я', 'він', 'вона', 'вони', 'там', 'тут', 'тоді', 'все', 'як', 'коли', 'де', 'куди', 'хто']);
  const ZH_HOSTS = new Set(['что', 'вот', 'так', 'ну', 'да', 'это', 'уж', 'а', 'и', 'но', 'ты', 'мы', 'вы', 'я', 'он', 'она', 'они', 'там', 'тут', 'тогда', 'всё', 'все', 'то', 'как', 'когда', 'где', 'куда', 'кто']);

  let digitsAre = null;
  const digitLetters = () => {
    if (digitsAre === null) digitsAre = /[\p{L}\p{M}]/u.test(convert('0123456789', 'en', 'ru'));
    return digitsAre;
  };

  const LETTER_KEYS_RU = /[`~\[\]{};:'",.<>]/;
  let letterKeys = null;
  const LETTER_KEYS_RE = { test: tok => {
    if (!letterKeys) {
      if (N() === 'ru') letterKeys = LETTER_KEYS_RU;
      else {
        const p = pair.get();
        const split = keys => (Array.isArray(keys) ? keys : [...keys]);
        const keys = new Set();
        for (const set of [p.keys].concat(Object.values(p.variants || {}))) {
          const en = split(set.en);
          const nat = split(set[N()]);
          en.forEach((ch, i) => {
            if ([...ch].length === 1 && !/[A-Za-z]/.test(ch) && (/[\p{L}\p{M}]/u.test(nat[i]) || nat[i] === "'")) keys.add(ch);
          });
        }
        letterKeys = keys.size ? new RegExp(`[${[...keys].map(ch => ch.replace(/[\\\]\[^-]/g, '\\$&')).join('')}]`) : /(?!)/;
      }
    }
    return letterKeys.test(tok);
  } };

  const ODD_RE = /[`~@#$^&{}\[\]<>|\\₴]/g;
  const ODD_EN_RE = /[`~@#^&{}\[\]<>|\\]/g;

  const PART_RE = {
    get ru() { return pair.partRe(N()); },
    en: /[A-Za-z]+(?:'[A-Za-z]+)*/g,
  };
  let natSet = null;
  let enExtra = new Set();
  let natClass = null;
  const NAT = () => natClass || (natClass = pair.cls(N()));

  let shifted = null;
  const shiftLetters = () => {
    if (shifted === null) {
      const alpha = (pair.get().alphabets[N()] || '');
      shifted = N() !== 'ru' && !pair.cased() && /[\p{L}\p{M}]/u.test(convert('QWERTYUIOPASDFGHJKLZXCVBNM', 'en', 'ru').replace(/[A-Z]/g, ''));
    }
    return shifted;
  };
  const FIXED_RES = [
    /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$/i,
    /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/,
    /^(?:~|\.{1,2})?\/[\w.@+-]+(?:\/[\w.@+-]*)+$/,
    /^[A-Za-z]:\\\S+$/,
    /^--[a-z][\w-]*(?:=\S*)?$/i,
    /^[a-z]+(?:_[a-z0-9]+)+$/i,
    /^[a-z]+(?:[A-Z][a-z0-9]*){2,}$/,
    /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+$/,
    /^[vV]\d+(?:\.\d+)+[A-Za-z]?[.,;:!?)]*$/,
  ];
  const CAMEL_RES = FIXED_RES.slice(6, 8);

  function scriptOf(ch) {
    const c = ch.charCodeAt(0);
    if (N() !== 'ru') {
      if (!natSet) {
        const p = pair.get();
        const split = keys => (Array.isArray(keys) ? keys : [...keys]);
        const own = [...(p.alphabets[N()] || ''), ...((p.marks || {})[N()] || '')];
        for (const set of [p.keys].concat(Object.values(p.variants || {}))) {
          for (const out of split(set[N()])) if ([...out].length === 1 && /[\p{L}\p{M}]/u.test(out) && !/[A-Za-z]/.test(out)) own.push(out);
        }
        natSet = new Set(own.flatMap(x => [x, x.toUpperCase()]));
        const latin = [];
        for (const set of [p.keys].concat(Object.values(p.variants || {}))) {
          for (const typed of split(set.en)) if ([...typed].length === 1 && /\p{L}/u.test(typed) && !/[A-Za-z]/.test(typed) && !natSet.has(typed)) latin.push(typed);
        }
        enExtra = new Set(latin);
      }
      if (natSet.has(ch)) return 'ru';
      if (enExtra.has(ch)) return 'en';
    } else if ((c >= 0x410 && c <= 0x44f) || c === 0x401 || c === 0x451) return 'ru';
    if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) return 'en';
    if (c > 127 && /\p{L}/u.test(ch)) return 'other';
    return null;
  }

  function analyze(tok) {
    let ru = 0;
    let en = 0;
    let other = 0;
    for (const ch of tok) {
      const s = scriptOf(ch);
      if (s === 'ru') ru++;
      else if (s === 'en') en++;
      else if (s === 'other') other++;
    }
    if (other > 0 || (ru > 0 && en > 0)) return { typed: null, fixed: true };
    if (ru === 0 && en === 0) {
      const digit = digitLetters() && pair.spell() && /^\d[.,:;!?]*$/.test(tok) && lang.zipf(N(), convert(tok[0], 'en', 'ru')) >= PARAMS.digitWordZipf;
      return { typed: null, fixed: false, ll: digit || (LETTER_KEYS_RE.test(tok) && !/\d/.test(tok)) };
    }
    const typed = ru > 0 ? 'ru' : 'en';
    let fixed = false;
    if (typed === 'en' && N() !== 'ru' && !digitLetters() && (pair.script(N()) === 'Cyrillic' ? /[A-Za-z]\d|\d[A-Za-z]/ : /[A-Z]\d|\d[A-Za-z]/).test(tok)) fixed = true;
    if (typed === 'ru' && N() !== 'ru' && N() !== 'uk' && insideJoiner().test(tok)) fixed = true;
    if (typed === 'en' && !fixed && /^[A-Z]{2,6}-\d{1,4}[.,;:!?)]*$/.test(tok) && !lang.isWord(N(), convert(tok.replace(/[^A-Za-z]/g, ''), 'en', 'ru').toLowerCase())) fixed = true;
    if (typed === 'en' && !fixed) {
      for (const re of FIXED_RES) {
        if (CAMEL_RES.includes(re) && shiftLetters()) continue;
        if (re.test(tok)) { fixed = true; break; }
      }
    }
    return { typed, fixed };
  }

  let typoWords = null;

  function typoWord(code, word) {
    if (typoWords === null) {
      typoWords = {};
      for (const c of ['ru']) {
        const only = new RegExp(`^[${NAT().toLowerCase()}]+$`);
        typoWords[c] = new Set();
        try {
          const data = JSON.parse(store.text(`rules_${K(c)}.json`));
          for (const k of Object.keys(data.words || {})) if ((N() === 'ru' ? /^[а-яё]+$/ : only).test(k)) typoWords[c].add(k);
        } catch {}
        try {
          for (const line of store.text(`typos_${K(c)}.tsv`).split('\n')) {
            const k = line.split('\t')[0];
            if (N() !== 'ru' && k && only.test(k)) typoWords[c].add(k);
          }
        } catch {}
      }
    }
    return code === 'ru' && typoWords.ru.has(word.toLowerCase());
  }

  function wordLogProb(code, word, converted) {
    const real = K(code);
    if (!lang.isWord(real, word) && typoWord(code, word)) return { lp: Math.log(10) * (lang.PARAMS.slope * (PARAMS.typoZipf - 6) - 3), hit: true };
    if (real !== 'ru' && real !== 'en' && !lang.isWord(real, word) && lang.validWord(real, word)) return { lp: Math.log(10) * (lang.PARAMS.slope * (PARAMS.validZipf - 6) - 3), hit: true };
    if (!converted && real === N() && !latin.on() && latin.restores() && !lang.isWord(real, word)) {
      const alt = latin.accentZipf(word);
      if (alt > 0) return { lp: Math.log(10) * (lang.PARAMS.slope * (alt - PARAMS.accentLoss - 6) - 3), hit: true };
    }
    return { lp: lang.logProb(real, word), hit: lang.isWord(real, word) };
  }

  function scoreReading(text, target, converted) {
    let sum = 0;
    let hit = false;
    let whole = 0;
    const rest = target === 'en' && /[A-Za-z]-[A-Za-z\d]/.test(text) ? text.replace(/[A-Za-z]+(?:-[A-Za-z\d]+)+/g, m => {
      if (!lang.isWord('en', m.toLowerCase())) return m;
      const w = wordLogProb('en', m, converted);
      sum += w.lp;
      if (w.hit) hit = true;
      whole++;
      return ' ';
    }) : text;
    const matches = rest.match(PART_RE[target]);
    if (matches) {
      for (const p of matches) {
        const w = wordLogProb(target, p, converted);
        sum += w.lp;
        if (w.hit) hit = true;
      }
    } else if (!whole && converted && !/\d/.test(text)) {
      sum -= PARAMS.noLetters;
    }
    const odd = text.match(target === 'en' ? ODD_EN_RE : ODD_RE);
    if (odd) sum -= PARAMS.rho * odd.length;
    if (target === 'en' && /^[,.;'[\]][A-Za-z]/.test(text)) sum -= PARAMS.rho;
    if (text.length > 1 && (text[0] === '/' || text[text.length - 1] === '/')) sum -= PARAMS.rho / 2;
    if (converted && N() !== 'ru') {
      const bad = target === 'en'
        ? text.match(/(?<=[A-Za-z])"(?=[A-Za-z])|'(?![A-Za-z]*$)|(?<![A-Za-z])'(?=[A-Za-z])|[A-Za-z]{2}\.[A-Za-z]{2}|[A-Za-z][,;][A-Za-z]|(?<=[A-Za-z])\d|\d(?=[A-Za-z])/g)
        : text.match(/(?<=\p{L})[?!:;"](?=\p{L})/gu);
      if (bad) sum -= PARAMS.rho * bad.length;
      if (N() !== 'uk' && !/[\p{L}\p{M}]/u.test(text)) sum -= PARAMS.rho;
      const quoted = target === 'en' ? text.match(/^[("]*"([A-Za-z]+)/) : null;
      if (quoted && lang.zipf('en', quoted[1]) < PARAMS.acronymZipf) sum -= PARAMS.quoteOov;
    }
    return { sum, hit };
  }

  const TAIL_RE = { 'en>ru': /[,.;']$/, 'ru>en': /\.$/ };

  function readings(tok, typed, target, v) {
    const wrap = typed === 'en' && /^\(([^()]+)\)([.,:;!?]*)$/.exec(tok);
    if (wrap && /\p{L}/u.test(convert('()', typed, target, v))) return readings(wrap[1], typed, target, v).map(r => `(${r})${wrap[2]}`);
    const amb = typed === 'ru' && target === 'en' ? pair.get().ambiguous : null;
    if (!amb) {
      const whole = convert(tok, typed, target, v);
      const pieces = tok.split('-');
      if (typed !== 'en' || pieces.length < 2 || pieces.length > 5 || !/[\p{L}\p{M}]/u.test(convert('-', typed, target, v))) return [whole];
      const joined = convert('-', typed, target, v);
      const conv = pieces.map(x => convert(x, typed, target, v));
      let outs = [conv[0]];
      for (let k = 1; k < pieces.length; k++) {
        const left = (/[\p{L}\p{M}]+$|\d+$/u.exec(conv[k - 1]) || [''])[0];
        const right = (/^[\p{L}\p{M}]+/u.exec(conv[k]) || [''])[0];
        const split = left !== '' && right !== '' && (/\d/.test(left) || lang.isWord(K(target), left)) && lang.isWord(K(target), right);
        outs = outs.flatMap(o => (split ? [o + joined + conv[k], o + '-' + conv[k]] : [o + joined + conv[k]]));
      }
      return outs;
    }
    let outs = [''];
    let rest = tok;
    const keys = Object.keys(amb);
    while (rest.length) {
      const hit = keys.find(key => rest.startsWith(key));
      if (hit && outs.length < 16) {
        outs = outs.flatMap(o => amb[hit].map(x => o + x));
        rest = rest.slice(hit.length);
      } else {
        const ch = [...rest][0];
        const c = convert(ch, typed, target, v);
        outs = outs.map(o => o + c);
        rest = rest.slice(ch.length);
      }
    }
    return outs;
  }

  let onlyVariant = null;

  function bestReading(tok, typed, target) {
    if (typed === target) return { text: tok, ...scoreReading(tok, target, false) };
    let best = null;
    for (const v of onlyVariant !== null ? [onlyVariant] : layouts.variants()) {
      for (const full of readings(tok, typed, target, v)) {
        const sc = { text: full, variant: v, ...scoreReading(full, target, true) };
        if (!best || sc.sum > best.sum) best = sc;
      }
    }
    const tail = tok.match(TAIL_RE[`${typed}>${target}`]);
    if (tail && tail.index > 0) {
      const alt = convert(tok.slice(0, tail.index), typed, target, best.variant) + tail[0];
      const sc = scoreReading(alt, target, true);
      sc.sum -= PARAMS.tailPenalty;
      const better = typed === 'ru' ? sc.hit : !best.hit && (sc.hit ? sc.sum > best.sum : sc.sum > best.sum + PARAMS.tailMargin);
      if (better) best = { text: alt, variant: best.variant, ...sc };
    }
    return best;
  }

  function tokenEmissions(tok, typed) {
    const ru = bestReading(tok, typed, 'ru');
    const en = bestReading(tok, typed, 'en');
    const convTarget = typed === 'ru' ? 'en' : 'ru';
    const pen = PARAMS.kappa + (ru.hit || en.hit ? 0 : (N() === 'ru' ? PARAMS.bothOov : PARAMS.bothOovNative) + (typed === 'en' && translit.word(tok) ? PARAMS.translitOov : 0));
    const out = { ru: ru.sum, en: en.sum };
    out[convTarget] -= pen;
    if (typed === 'ru' && /[A-Za-z]/.test(en.text || '') && /[^\P{L}A-Za-z]/u.test(en.text || '')) out.en -= PARAMS.rho;

    return { em: out, text: { ru: ru.text, en: en.text }, variant: { ru: ru.variant || '', en: en.variant || '' }, hit: { ru: ru.hit, en: en.hit } };
  }

  function letterlessFlip(tok) {
    const flipped = convert(tok, 'en', 'ru');
    const parts = flipped.match(PART_RE.ru);
    if (!parts || !parts.some(p => p.length >= 2 && lang.isWord(N(), p))) return false;
    let flipScore = -PARAMS.kappa;
    for (const p of parts) flipScore += lang.logProb(N(), p);
    const oddFlip = flipped.match(ODD_RE);
    if (oddFlip) flipScore -= PARAMS.rho * oddFlip.length;
    const oddKeep = tok.match(ODD_RE);
    const keepScore = -(oddKeep ? PARAMS.rho * oddKeep.length : 0) - PARAMS.resid * tok.length;
    return flipScore + PARAMS.bias > keepScore;
  }

  function convertPunct(tok, typed, target) {
    if (digitLetters() && /^[\d.,:%+\-\/]*\d[\d.,:%+\-\/]*$/.test(tok)) return tok;
    let out = '';
    const chars = [...tok];
    chars.forEach((ch, i) => {
      const c = convert(ch, typed, target);
      const between = /[:.,]/.test(ch) && /\d/.test(chars[i - 1] || '') && /\d/.test(chars[i + 1] || '');
      if (c === ch || scriptOf(c) || between || (typed === 'ru' && ch === '.')) out += ch;
      else out += c;
    });
    return out;
  }

  function viterbi(items) {
    const n = items.length;
    const back = new Array(n);
    let prev = [0, 0];
    for (let k = 0; k < n; k++) {
      const e = items[k].em;
      const fromRu = prev[0] >= prev[1] - PARAMS.tau ? 0 : 1;
      const fromEn = prev[1] >= prev[0] - PARAMS.tau ? 1 : 0;
      const cur = [
        (fromRu === 0 ? prev[0] : prev[1] - PARAMS.tau) + e.ru,
        (fromEn === 1 ? prev[1] : prev[0] - PARAMS.tau) + e.en,
      ];
      back[k] = [fromRu, fromEn];
      prev = cur;
    }
    let s = prev[0] >= prev[1] ? 0 : 1;
    const states = new Array(n);
    for (let k = n - 1; k >= 0; k--) {
      states[k] = s === 0 ? 'ru' : 'en';
      s = back[k][s];
    }
    return states;
  }

  function acronym(tok) {
    if (!/^[^A-Za-z]*[A-Z]{2,5}[^A-Za-z]*$/.test(tok)) return false;
    if (/[A-Za-z]/.test(convert(tok, 'en', 'ru'))) return true;
    const word = (convert(tok, 'en', 'ru').match(PART_RE.ru) || []).join('').toLowerCase();
    return lang.zipf(N(), word) < PARAMS.acronymZipf;
  }

  function slipped(prev, tok) {
    const m = N() === 'ru' ? tok.match(/^([ьъ])([А-Яа-яЁё]*)$/) : tok.match(new RegExp(`^([ь])([${NAT()}]*)$`));
    const left = prev.match(N() === 'ru' ? /[А-Яа-яЁё]+$/ : new RegExp(`[${NAT()}]+$`));
    if (!m || !left) return false;
    const joined = (left[0] + m[1]).toLowerCase();
    return lang.zipf(N(), joined) >= PARAMS.slipZipf && lang.zipf(N(), joined) > lang.zipf(N(), left[0].toLowerCase());
  }

  const LOOK_RU = { a: 'а', c: 'с', e: 'е', o: 'о', p: 'р', x: 'х', y: 'у', A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М', O: 'О', P: 'Р', T: 'Т', X: 'Х' };
  const LOOK_EN = Object.fromEntries(Object.entries(LOOK_RU).map(([k, v]) => [v, k]));
  const LOOK_UK = { ...LOOK_RU, i: 'і', I: 'І' };
  const LOOK_UK_EN = Object.fromEntries(Object.entries(LOOK_UK).map(([k, v]) => [v, k]));
  let lookBackMap = null;
  const lookBack = () => lookBackMap || (lookBackMap = Object.fromEntries(Object.entries(pair.lookalikes()).map(([k, v]) => [v, k])));
  let natRe = null;
  const natAll = () => natRe || (natRe = N() === 'ru' ? /[А-Яа-яЁё]/g : new RegExp(`[${NAT()}]`, 'g'));

  function lookalike(word) {
    const toNat = N() === 'ru' ? LOOK_RU : N() === 'uk' ? LOOK_UK : pair.lookalikes();
    const toLat = N() === 'ru' ? LOOK_EN : N() === 'uk' ? LOOK_UK_EN : lookBack();
    const latin = word.match(/[A-Za-z]/g) || [];
    const cyrillic = word.match(natAll()) || [];
    const toRu = latin.every(c => toNat[c]) ? word.replace(/[A-Za-z]/g, c => toNat[c]) : null;
    const toEn = cyrillic.every(c => toLat[c]) ? word.replace(natAll(), c => toLat[c]) : null;
    const zr = toRu ? Math.max(lang.zipf(N(), toRu), lang.validWord(N(), toRu) ? PARAMS.mixedZipf : 0) : 0;
    const ze = toEn ? lang.zipf('en', toEn) : 0;
    if (Math.max(zr, ze) < PARAMS.mixedZipf) return null;
    if (zr > 0 && ze > 0 && Math.abs(zr - ze) < 0.5) return cyrillic.length >= latin.length ? toRu : toEn;
    return zr >= ze ? toRu : toEn;
  }

  let joinerRe = null;
  const insideJoiner = () => {
    if (!joinerRe) {
      const j = [...((pair.get().joiners || {})[N()] || '')].filter(ch => !"'\u2019\u02bc".includes(ch));
      joinerRe = j.length ? new RegExp(`[${NAT()}][${j.map(ch => ch.replace(/[\\\]\[^-]/g, '\\$&')).join('')}][${NAT()}]`) : /(?!)/;
    }
    return joinerRe;
  };

  function mixedWide(tok) {
    const natRe = new RegExp(`[${NAT()}]`);
    if (!/[A-Za-z]/.test(tok) || !natRe.test(tok)) return null;
    if (new RegExp(`^[A-Za-z0-9]+['’-][${NAT()}]+[.,!?;:]*$`).test(tok)) return null;
    const count = s => (s.match(/\p{L}/gu) || []).length;
    const same = lookalike(tok.replace(/[^A-Za-z\p{L}]+$/u, ''));
    if (same) return same + tok.slice(tok.replace(/[^A-Za-z\p{L}]+$/u, '').length);
    const toEn = [...tok].map(ch => (/[A-Za-z]/.test(ch) ? ch : convert(ch, 'ru', 'en'))).join('');
    const toRu = [...tok].map(ch => (natRe.test(ch) ? ch : /[A-Za-z]/.test(ch) ? convert(ch, 'en', 'ru') : ch)).join('');
    const coreEn = toEn.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    const coreRu = (toRu.match(pair.partRe(N())) || []).join('');
    const ze = /^[A-Za-z]+(?:'[A-Za-z]+)*$/.test(coreEn) && count(toEn) >= count(tok) - (/[.,;:!?]$/.test(toEn) ? 1 : 0) ? lang.zipf('en', coreEn) : 0;
    const zr = coreRu && toRu.replace(/[^A-Za-z]/g, '') === '' ? Math.max(lang.zipf(N(), coreRu), lang.validWord(N(), coreRu) ? PARAMS.mixedZipf : 0) : 0;
    if (Math.max(zr, ze) < PARAMS.mixedZipf) return null;
    return zr >= ze ? toRu : toEn;
  }

  function mixedFix(tok) {
    if (N() !== 'ru' && N() !== 'uk') return mixedWide(tok);
    const ru = N() === 'ru';
    const m = tok.match(ru ? /^([A-Za-zА-Яа-яЁё]+)([.,!?;:]*)$/ : new RegExp(`^([A-Za-z${NAT()}]+)([.,!?;:]*)$`));
    if (!m || !/[A-Za-z]/.test(m[1]) || !(ru ? /[А-Яа-яЁё]/ : new RegExp(`[${NAT()}]`)).test(m[1])) return null;
    const same = lookalike(m[1]);
    if (same) return same + m[2];
    const toRu = m[1].replace(/[A-Za-z]+/g, s => convert(s, 'en', 'ru'));
    const toEn = m[1].replace(ru ? /[А-Яа-яЁё]+/g : new RegExp(`[${NAT()}]+`, 'g'), s => convert(s, 'ru', 'en'));
    const zr = (ru ? /^[А-Яа-яЁё]+$/ : new RegExp(`^[${NAT()}]+$`)).test(toRu) ? lang.zipf(N(), toRu) : 0;
    const ze = /^[A-Za-z]+$/.test(toEn) ? lang.zipf('en', toEn) : 0;
    if (Math.max(zr, ze) < PARAMS.mixedZipf) return null;
    return (zr >= ze ? toRu : toEn) + m[2];
  }

  function seenRussian(tok, en) {
    const unit = /^[(«"]*\d+(?:[.,]\d+)?-?([А-Яа-яЁё]{1,3})[$€₽%]?[.,!?:;)»"]*$/.exec(tok);
    if (unit && UNITS.has(unit[1].toLowerCase())) return true;
    const word = (tok.match(/[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)*/g) || []).join('-').toLowerCase();
    if (!word || word.length < 2) return false;
    const seen = w => {
      if (lang.isWord('ru', w) || lang.validWord('ru', w)) return true;
      const c = lang.corpus();
      const n = c ? c.count(w.replace(/ё/g, 'е')) : 0;
      if (w.length === 2) return n >= PARAMS.seenShort;
      return n >= PARAMS.seenSure || (n >= PARAMS.seenLong && (!en || (en.match(PART_RE.en) || []).every(x => lang.zipf('en', x.toLowerCase()) < PARAMS.seenEnglish)));
    };
    if (seen(word)) return true;
    const pieces = word.split('-');
    return pieces.length > 1 && pieces.every(w => w.length >= 2 && seen(w));
  }

  function weakEnglish(tok, en) {
    const letters = t => (t.match(/\p{L}/gu) || []).length;
    const words = en.match(PART_RE.en) || [];
    if (!words.length || letters(en) < letters(tok) || /[^\x00-\x7f]/.test(en.replace(/[^\p{L}]/gu, ''))) return true;
    return /(\p{L})\1\1/iu.test(tok) && words.every(w => lang.zipf('en', w.toLowerCase()) === 0);
  }

  function russianToken(tok, en) {
    if (weakEnglish(tok, en)) return true;
    const letters = tok.replace(/[^А-Яа-яЁё]/g, '');
    const words = (en.match(PART_RE.en) || []).map(w => w.toLowerCase());
    const caps = letters.length >= 2 && letters === letters.toUpperCase();
    if (caps && words.some(w => ACRONYMS.has(w))) return false;
    return seenRussian(tok, en) || (caps && words.every(w => lang.zipf('en', w) === 0));
  }

  function keepRussianRuns(items, states, decision, parts) {
    const kept = k => {
      const it = items[k];
      if (!it || states[k] !== it.typed || (decision[it.i] && decision[it.i].target !== it.typed)) return false;
      return it.typed === 'ru' || /\d/.test(parts[it.i]);
    };
    for (let a = 0; a < items.length; a++) {
      if (items[a].typed !== 'ru' || states[a] !== 'en') continue;
      let b = a;
      while (b + 1 < items.length && items[b + 1].typed === 'ru' && states[b + 1] === 'en') b++;
      const russian = k => kept(k) && items[k].typed === 'ru';
      const bounded = (russian(a - 1) || russian(b + 1)) && (a === 0 || kept(a - 1)) && (b + 1 >= items.length || kept(b + 1));
      const run = items.slice(a, b + 1);
      if (run.length > 3 || items.filter((it, k) => russian(k)).length < run.length) {
        a = b;
        continue;
      }
      if (bounded && run.every(it => russianToken(parts[it.i], (it.text && it.text.en) || ''))) {
        for (const it of run) decision[it.i] = { typed: 'ru', target: 'ru', text: null };
      }
      a = b;
    }
  }

  function smartConvert(text, opts = {}) {
    if (latin.on()) return latin.convert(text, opts);
    const mode = opts.mode || 'auto';
    variant = '';
    const parts = text.split(/(\s+)/);
    const infos = parts.map((p, i) => (i % 2 === 1 || p === '' ? null : analyze(p)));
    const letters = text.match(N() === 'ru' ? /[A-Za-zА-Яа-яЁё]/g : new RegExp(`[A-Za-z${NAT()}]`, 'g')) || [];
    const shouting = letters.filter(c => c !== c.toLowerCase()).length > letters.length * 0.5;

    const items = [];
    for (let i = 0; i < parts.length; i++) {
      const info = infos[i];
      if (info && info.typed && !info.fixed) items.push({ i, typed: info.typed });
    }

    const kept = mode === 'auto' ? translit.spans(text) : [];
    if (kept.length) {
      let at = 0;
      const starts = parts.map(p => {
        const here = at;
        at += p.length;
        return here;
      });
      for (let j = items.length - 1; j >= 0; j--) {
        if (items[j].typed !== 'en' || !translit.inside(kept, starts[items[j].i])) continue;
        infos[items[j].i].fixed = true;
        items.splice(j, 1);
      }
    }
    if (N() === 'sr' && mode === 'auto') {
      const plain = text.replace(/(^|[\s(«"„“])\[([^[\]\n]*[A-Za-zčćđšžČĆĐŠŽ][^[\]\n]*)\](?=$|[\s.,;:!?"»”)])/g, '$1$2');
      const words = plain.match(/[A-Za-zčćđšžČĆĐŠŽ\[\];'\\]+/g) || [];
      const wrong = /[A-Za-z.,!?]@(?![\w.@-])/.test(text) || words.some(w => /[qwxyQWXY\[\];'\\]/.test(w) && lang.zipf('en', w.toLowerCase()) < PARAMS.acronymZipf);
      if (!wrong) {
        for (let j = items.length - 1; j >= 0; j--) {
          if (items[j].typed !== 'en') continue;
          infos[items[j].i].fixed = true;
          items.splice(j, 1);
        }
      }
    }
    let states;
    onlyVariant = null;
    if (mode === 'auto' && layouts.variants().length > 1) {
      let best = -Infinity;
      for (const v of layouts.variants()) {
        let sum = 0;
        for (const it of items) {
          const other = it.typed === 'ru' ? 'en' : 'ru';
          const keep = scoreReading(parts[it.i], it.typed, false).sum;
          const flip = scoreReading(convert(parts[it.i], it.typed, other, v), other, true).sum - PARAMS.kappa;
          sum += Math.max(keep, flip);
        }
        if (sum > best) {
          best = sum;
          onlyVariant = v;
        }
      }
    }
    if (mode === 'auto') {
      for (const it of items) {
        const te = tokenEmissions(parts[it.i], it.typed);
        it.em = te.em;
        it.hit = te.hit;
        it.text = te.text;
        it.variant = te.variant;
      }
      states = viterbi(items);
    } else {
      const [, to] = mode.split('>');
      states = items.map(() => to);
      const names = layouts.variants();
      if (names.length > 1) {
        let best = -Infinity;
        for (const v of names) {
          let sum = 0;
          for (const it of items) if (it.typed !== to) sum += scoreReading(convert(parts[it.i], it.typed, to, v), to, true).sum;
          if (sum > best) {
            best = sum;
            variant = v;
          }
        }
      }
    }

    const decision = new Array(parts.length).fill(null);
    items.forEach((it, k) => {
      decision[it.i] = { typed: it.typed, target: states[k], text: it.text ? it.text[states[k]] : null, variant: it.variant ? it.variant[states[k]] : undefined };
    });

    if (mode === 'auto' && !shouting) {
      const kept = k => !items[k] || states[k] === items[k].typed;
      items.forEach((it, k) => {
        const amid = (items[k - 1] || items[k + 1]) && kept(k - 1) && kept(k + 1);
        if (it.typed === 'ru' && states[k] === 'en' && N() !== 'ru' && N() !== 'uk' && amid) {
          const word = ((it.text && it.text.en) || '').match(PART_RE.en) || [];
          const lettersIn = t => (t.match(/\p{L}/gu) || []).length;
          const enText = (it.text && it.text.en) || '';
          const weak = !word.length || /[^\x00-\x7f]/.test(enText.replace(/[^\p{L}]/gu, '')) || word.some(w => lang.zipf('en', w.toLowerCase()) < PARAMS.acronymZipf) || lettersIn(enText) < lettersIn(parts[it.i]);
          if (/^\p{Lu}{2,5}$/u.test(parts[it.i].replace(/[^\p{L}]/gu, '')) || weak) {
            decision[it.i] = { typed: 'ru', target: 'ru', text: null };
            return;
          }
        }
        if (it.typed !== 'en' || states[k] === 'en') return;
        const tok = parts[it.i];
        let j = it.i - 1;
        while (j >= 0 && !/\S/.test(parts[j])) j--;
        const letter = j >= 0 && /^[^A-Za-z]*[A-Z][^A-Za-z]*$/.test(tok) && !/[.!?…]["»)]*$/.test(parts[j]);
        const lost = N() !== 'ru' && N() !== 'uk' && pair.spell() && amid && it.hit && !it.hit.ru;
        const prev = items[k - 1];
        const caps = /^[^A-Za-z]*[A-Z]{2,5}[^A-Za-z]*$/.test(tok) && prev && prev.typed === 'en' && kept(k - 1) && (parts[prev.i].match(PART_RE.en) || []).some(w => /[a-z]/.test(w) && lang.zipf('en', w.toLowerCase()) >= 3);
        if (!acronym(tok) && !letter && !lost && !caps) return;
        if (kept(k - 1) && kept(k + 1)) decision[it.i] = { typed: 'en', target: 'en', text: null };
      });
      const lone = k => {
        const it = items[k];
        if (!it || it.typed !== 'en' || states[k] === 'en' || !/^[^A-Za-z]*[A-Z](?:[^A-Za-z]+[A-Z])*[^A-Za-z]*$/.test(parts[it.i])) return false;
        let j = it.i - 1;
        while (j >= 0 && !/\S/.test(parts[j])) j--;
        return j >= 0 && !/[.!?…]["»)]*$/.test(parts[j]);
      };
      for (let a = 0; a < items.length; a++) {
        if (!lone(a)) continue;
        let b = a;
        while (b + 1 < items.length && lone(b + 1) && items[b + 1].i === items[b].i + 2) b++;
        if ((b > a || /[A-Z][^A-Za-z]+[A-Z]/.test(parts[items[a].i])) && kept(a - 1) && kept(b + 1)) {
          for (let k = a; k <= b; k++) decision[items[k].i] = { typed: 'en', target: 'en', text: null };
        }
        a = b;
      }
    }
    if (mode === 'auto') {
      items.forEach((it, k) => {
        if (k === 0 || it.typed !== 'ru' || states[k] === 'ru' || states[k - 1] !== 'ru' || items[k - 1].typed !== 'ru') return;
        if (items[k - 1].i !== it.i - 2) return;
        if (slipped(parts[items[k - 1].i], parts[it.i])) decision[it.i] = { typed: 'ru', target: 'ru', text: null };
      });
      if (N() === 'ru') keepRussianRuns(items, states, decision, parts);
    }

    let last = null;
    const firstDecided = decision.find(d => d);
    const out = new Array(parts.length);
    const segs = [];
    const stats = { 'ru>en': 0, 'en>ru': 0 };

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (infos[i] === null) { out[i] = p; continue; }
      const mixed = mode === 'auto' && infos[i].fixed ? mixedFix(p) : null;
      if (mixed) {
        out[i] = mixed;
        const dir = (N() === 'ru' ? /[А-Яа-яЁё]/ : new RegExp(`[${NAT()}]`)).test(mixed) ? 'en>ru' : 'ru>en';
        stats[dir]++;
        segs.push({ from: p, to: mixed, dir });
        continue;
      }
      let d = decision[i];
      if (d) {
        last = d;
        if (d.variant !== undefined && d.typed !== d.target) variant = d.variant;
      }
      else if (infos[i].ll) {
        const prev = i >= 2 && out[i - 2] ? out[i - 2].replace(N() === 'ru' ? /[^А-Яа-яЁё]/g : new RegExp(`[^${NAT()}]`, 'g'), '') : '';
        const loud = prev.length > 0 && prev === prev.toUpperCase();
        const zh = mode === 'auto' && (N() === 'ru' || N() === 'uk') && (/^;[?!.,:]*$/.test(p) || (loud && /^:[?!.,:]*$/.test(p))) && (N() === 'ru' ? ZH_HOSTS : ZH_HOSTS_UK).has(prev.toLowerCase()) && last && last.typed === 'en' && last.target === 'ru';
        const nextD = () => {
          for (let j = i + 2; j < parts.length; j += 2) if (decision[j] || (infos[j] && infos[j].typed)) return decision[j];
          return null;
        };
        const uk = N() === 'uk';
        const first = [...p][0];
        const other = !uk && N() !== 'ru' && mode === 'auto' && LETTER_KEYS_RE.test(first) && /^.[?&^$\/,.!:;]*$/u.test(p) && lang.isWord(N(), convert(first, 'en', 'ru').toLowerCase());
        const native = (uk && mode === 'auto' && /^[;',"][?&^$\/]*$/.test(p)) || other;
        const flowing = native && last && last.typed === 'en' && last.target === 'ru' && prev.length > 0;
        const ahead = native ? nextD() : null;
        const onward = ahead && ahead.typed === 'en' && ahead.target === 'ru';
        const opening = uk && native && p[0] === '"' && onward && (i === 0 || /[.!?…]["»)]*$/.test(out[i - 2] || '') || /\n/.test(parts[i - 1] || ''));
        const lone = opening || (uk ? flowing && p[0] !== '"' && (p[0] === ';' || onward || (p[0] === "'" && !ahead)) : flowing && onward);
        if (zh) d = { typed: 'en', target: 'ru', text: (p[0] === ':' ? 'Ж' : 'ж') + convertPunct(p.slice(1), 'en', 'ru') };
        else if (lone) d = { typed: 'en', target: 'ru', text: convert(first, 'en', 'ru') + convertPunct(p.slice(first.length), 'en', 'ru') };
        else d = (mode === 'auto' ? letterlessFlip(p) : mode === 'en>ru') ? { typed: 'en', target: 'ru', whole: true } : null;
      }
      else if (!infos[i].fixed) {
        const nb = last || firstDecided;
        d = nb ? { typed: nb.typed, target: nb.target } : null;
      }
      if (d && !d.text && infos[i] && !infos[i].typed && d.typed === 'ru' && d.target === 'en' && N() !== 'ru' && N() !== 'uk') {
        const back = convert(p, 'ru', 'en');
        const core = back.replace(/[^A-Za-z']/g, '');
        if (back !== p && core && /^[^A-Za-z]*[A-Za-z']+[^A-Za-z]*$/.test(back) && lang.isWord('en', core)) d = { ...d, text: back };
      }
      if (d && d.typed !== d.target) {
        if (d.text) out[i] = d.text;
        else out[i] = infos[i].typed || d.whole ? convert(p, d.typed, d.target) : convertPunct(p, d.typed, d.target);
        const num = /^\d+[-‐]/.exec(p);
        if (num && d.typed === 'en' && /^\d+[-‐][A-Za-z]+[^A-Za-z\d]*$/.test(p) && !/^\p{Nd}+[-‐]$/u.test(convert(num[0], d.typed, d.target))) out[i] = num[0] + convert(p.slice(num[0].length), d.typed, d.target);
        if (d.typed === 'en' && /[A-Za-z]/.test(out[i]) && /[^\P{L}A-Za-z]/u.test(out[i]) && !/[^\P{L}A-Za-z]/u.test(p)) out[i] = p;
        if (N() !== 'ru' && d.typed === 'en' && infos[i].typed === 'en') {
          if (/^#[A-Za-z]/.test(p) && !(/^\p{L}/u.test(out[i]) && lang.isWord(N(), out[i].replace(/[^\p{L}\p{M}]/gu, '').toLowerCase()))) out[i] = `#${out[i].slice(1)}`;
          const look = /^[A-Za-z]$/.test(p) ? (N() === 'uk' ? LOOK_UK : pair.lookalikes())[p] : '';
          if (look && !lang.isWord(N(), out[i]) && lang.isWord(N(), look)) out[i] = look;
        }
        if (out[i] !== p) {
          stats[`${d.typed}>${d.target}`]++;
          segs.push({ from: p, to: out[i], dir: `${d.typed}>${d.target}` });
        }
      } else {
        out[i] = p;
      }
    }

    const result = out.join('');
    const total = stats['ru>en'] + stats['en>ru'];
    let dir = null;
    if (total > 0) dir = stats['ru>en'] >= stats['en>ru'] ? 'ru>en' : 'en>ru';
    return { out: result, changed: result !== text, dir, stats, segs, variant };
  }

  return { smartConvert, PARAMS };
})();

const marks = (() => {
  const TOKEN_RE = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;
  const MAX_CELLS = 4_000_000;
  const BAND = 250;
  const LOOK = 64;

  function tokens(text) {
    const list = [];
    for (const m of text.matchAll(TOKEN_RE)) list.push({ s: m.index, e: m.index + m[0].length, w: m[0] });
    return list;
  }

  function align(oldText, newText) {
    const a = tokens(oldText);
    const b = tokens(newText);
    const matchA = new Array(a.length).fill(-1);
    const matchB = new Array(b.length).fill(-1);
    let lo = 0;
    while (lo < a.length && lo < b.length && a[lo].w === b[lo].w) {
      matchA[lo] = lo;
      matchB[lo] = lo;
      lo++;
    }
    let hiA = a.length;
    let hiB = b.length;
    while (hiA > lo && hiB > lo && a[hiA - 1].w === b[hiB - 1].w) {
      hiA--;
      hiB--;
      matchA[hiA] = hiB;
      matchB[hiB] = hiA;
    }
    const n = hiA - lo;
    const m = hiB - lo;
    if (n > 0 && m > 0) {
      const full = n * m <= MAX_CELLS;
      const dmin = full ? -n : Math.min(0, m - n) - BAND;
      const dmax = full ? m : Math.max(0, m - n) + BAND;
      const width = full ? m + 1 : dmax - dmin + 1;
      if ((n + 1) * width > MAX_CELLS * 4) {
        let i = lo;
        let j = lo;
        while (i < hiA && j < hiB) {
          if (a[i].w === b[j].w) {
            matchA[i] = j;
            matchB[j] = i;
            i++;
            j++;
            continue;
          }
          let di = 0;
          let dj = 0;
          for (let k = 1; k <= LOOK && !dj && j + k < hiB; k++) if (b[j + k].w === a[i].w) dj = k;
          for (let k = 1; k <= LOOK && !di && i + k < hiA; k++) if (a[i + k].w === b[j].w) di = k;
          if (dj && (!di || dj <= di)) j += dj;
          else if (di) i += di;
          else {
            i++;
            j++;
          }
        }
        return { a, b, matchA, matchB };
      }
      const table = new Uint32Array((n + 1) * width);
      const at = (i, j) => {
        const d = j - i;
        if (j > m || d < dmin || d > dmax) return 0;
        return table[full ? i * width + j : i * width + d - dmin];
      };
      for (let i = n - 1; i >= 0; i--) {
        for (let j = Math.min(m - 1, i + dmax); j >= Math.max(0, i + dmin); j--) {
          table[full ? i * width + j : i * width + j - i - dmin] = a[lo + i].w === b[lo + j].w
            ? at(i + 1, j + 1) + 1
            : Math.max(at(i + 1, j), at(i, j + 1));
        }
      }
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (a[lo + i].w === b[lo + j].w) {
          matchA[lo + i] = lo + j;
          matchB[lo + j] = lo + i;
          i++;
          j++;
        } else if (at(i + 1, j) >= at(i, j + 1)) i++;
        else j++;
      }
    }
    return { a, b, matchA, matchB };
  }

  function hunks(al) {
    const list = [];
    let i = 0;
    let j = 0;
    while (i < al.a.length || j < al.b.length) {
      if (i < al.a.length && j < al.b.length && al.matchA[i] === j) {
        i++;
        j++;
        continue;
      }
      const del = [];
      const ins = [];
      while (i < al.a.length && al.matchA[i] === -1) del.push(i++);
      while (j < al.b.length && al.matchB[j] === -1) ins.push(j++);
      if (del.length === 0 && ins.length === 0) break;
      list.push({ del, ins });
    }
    return list;
  }

  function unique(list) {
    return list.filter((x, i) => list.indexOf(x) === i);
  }

  function whyDefault(orig, now) {
    if (orig.toLowerCase() === now.toLowerCase()) return 'заглавная буква';
    if (orig.replace(/['’]/g, '') === now.replace(/['’]/g, '')) return 'апостроф';
    return 'исправление';
  }

  function changeMarks(baseText, finalText, infoFor) {
    const al = align(baseText, finalText);
    const isWord = t => /[\p{L}\p{N}]/u.test(t.w);
    const out = [];
    for (const h of hunks(al)) {
      const insWords = h.ins.filter(j => isWord(al.b[j]));
      const delWords = h.del.filter(i => isWord(al.a[i]));
      for (const j of h.ins) if (!isWord(al.b[j])) out.push({ s: al.b[j].s, e: al.b[j].e, k: 'fixed', orig: '', alts: [], why: al.b[j].w === ',' ? 'запятая' : 'знак препинания' });
      if (insWords.length === 0) continue;
      const wholeNow = finalText.slice(al.b[insWords[0]].s, al.b[insWords[insWords.length - 1]].e);
      const wholeOrig = delWords.length ? baseText.slice(al.a[delWords[0]].s, al.a[delWords[delWords.length - 1]].e) : '';
      const phrase = insWords.length > 1 && (infoFor(wholeNow, wholeOrig) || {}).to !== undefined;
      const groups = delWords.length === insWords.length && !phrase
        ? insWords.map((j, k) => ({ ins: [j], del: [delWords[k]] }))
        : [{ ins: insWords, del: delWords }];
      for (const g of groups) {
        const first = al.b[g.ins[0]];
        const last = al.b[g.ins[g.ins.length - 1]];
        const orig = g.del.length ? baseText.slice(al.a[g.del[0]].s, al.a[g.del[g.del.length - 1]].e) : '';
        const now = finalText.slice(first.s, last.e);
        const info = infoFor(now, orig) || {};
        out.push({
          s: first.s,
          e: last.e,
          k: 'fixed',
          orig,
          from: orig,
          def: now,
          why: info.why || whyDefault(orig, now),
          alts: orig ? unique([now, orig].concat(info.options || [])) : [],
        });
      }
    }
    out.sort((x, y) => x.s - y.s);
    return out;
  }

  function badMarks(oldText, finalText, picks) {
    const al = align(oldText, finalText);
    const out = [];
    const isWord = t => /[\p{L}\p{N}]/u.test(t.w);
    for (const h of hunks(al)) {
      const insWords = h.ins.filter(j => isWord(al.b[j]));
      const delWords = h.del.filter(i => isWord(al.a[i]));
      const whole = insWords.length ? finalText.slice(al.b[insWords[0]].s, al.b[insWords[insWords.length - 1]].e) : '';
      const place = new Map(delWords.map((d, k) => [d, k]));
      for (const i of h.del) {
        const k = place.has(i) ? place.get(i) : -1;
        const to = k < 0 ? '' : delWords.length === insWords.length ? al.b[insWords[k]].w : k === 0 ? whole : '';
        out.push({ s: al.a[i].s, e: al.a[i].e, k: 'bad', to });
      }
    }
    for (const p of picks) {
      const j = al.b.findIndex(t => t.s <= p.index && p.index < t.e);
      if (j >= 0 && al.matchB[j] >= 0) {
        const t = al.a[al.matchB[j]];
        out.push({ s: t.s, e: t.e, k: 'bad', to: p.options && p.options.length ? `${p.options[0]}?` : '' });
      }
    }
    out.sort((x, y) => x.s - y.s);
    return out;
  }

  return { align, hunks, changeMarks, badMarks };
})();

const spacing = (() => {
  const BEFORE = /(?<=[\p{L}\p{N})»"'\]])[ \t ]+(?=[,.;:!?](?:[ \t]|\n|$))/gu;
  const BEFORE_FR = /(?<=[\p{L}\p{N})»"'\]])[ \t ]+(?=[,.](?:[ \t]|\n|$))/gu;
  const AFTER_COMMA = /(?<=[а-яёіїєґ]),(?=[а-яёіїєґ])/giu;
  const AFTER_STOP = /(?<=[а-яёіїєґ]{2})([.!?])(?=[А-ЯЁІЇЄҐ][а-яёіїєґ])/gu;
  const UNIT = /(?<![\p{L}\p{N}_.,:-])(?![345]г(?![\p{L}\p{N}_]))(\d+(?:[.,]\d+)?)(см|мм|км|кг|мг|мл|гр|руб|шт|мин|сек|мб|гб|кб|тб|мпикс|мгц|ггц|квт|вт|г|л|м|ч|р)(?![\p{L}\p{N}_])/gu;

  let native = null;

  function nativeRes() {
    if (native) return native;
    const code = pair.native();
    if (code === 'ru' || code === 'uk') native = { comma: AFTER_COMMA, stop: AFTER_STOP };
    else {
      const all = pair.cls(code);
      const lower = pair.cased() ? [...(pair.get().alphabets[code] || '')].filter(ch => ch !== ch.toUpperCase()).join('') : '';
      const upper = lower.toUpperCase();
      native = {
        comma: new RegExp(`(?<=[${all}a-z]),(?=[${all}])`, 'giu'),
        stop: lower ? new RegExp(`(?<=[${lower}]{2})([.!?])(?=[${upper}][${lower}])`, 'gu') : null,
      };
    }
    return native;
  }

  function clean(at, text) {
    const start = Math.max(text.lastIndexOf(' ', at), text.lastIndexOf('\n', at), text.lastIndexOf('\t', at)) + 1;
    const gap = /\s/g;
    gap.lastIndex = at + 1;
    const rest = gap.exec(text);
    const left = text.slice(start, at);
    const right = text.slice(at + 1, rest ? rest.index : text.length);
    const one = w => !/\p{Script=Latin}/u.test(w) || !/[^\P{L}\p{Script=Latin}]/u.test(w);
    const known = w => {
      const bare = w.replace(/[^\p{L}\p{M}]/gu, '').toLowerCase();
      return [pair.native(), 'en'].some(c => lang.zipf(c, bare) > 0 || lang.validWord(c, bare));
    };
    return /^[(«"'„“\[]*[\p{L}\p{M}]+$/u.test(left) && /^[\p{L}\p{M}]+[)»"'”\].,!?;:…]*$/u.test(right) && one(left) && one(right) && known(left) && known(right);
  }

  function check(text) {
    let count = 0;
    const swap = (re, to) => {
      if (!re) return;
      text = text.replace(re, (...args) => {
        const out = to(args);
        if (out !== args[0]) count++;
        return out;
      });
    };
    swap(pair.native() === 'fr' ? BEFORE_FR : BEFORE, () => '');
    swap(nativeRes().comma, args => (clean(args[args.length - 2], args[args.length - 1]) ? ', ' : ','));
    swap(nativeRes().stop, args => `${args[1]} `);
    swap(UNIT, args => `${args[1]} ${args[2]}`);
    return { out: text, count };
  }

  return { check };
})();

const grammar = (() => {
  const CONTRACTIONS = {
    dont: "don't", doesnt: "doesn't", didnt: "didn't", isnt: "isn't", arent: "aren't", wasnt: "wasn't", werent: "weren't",
    cant: "can't", couldnt: "couldn't", wouldnt: "wouldn't", shouldnt: "shouldn't", wont: "won't", havent: "haven't",
    hasnt: "hasn't", hadnt: "hadn't", mustnt: "mustn't", neednt: "needn't", im: "I'm", ive: "I've", youre: "you're",
    youve: "you've", youll: "you'll", youd: "you'd", hes: "he's", shes: "she's", thats: "that's", whats: "what's",
    theres: "there's", heres: "here's", theyre: "they're", theyve: "they've", theyll: "they'll", theyd: "they'd",
    weve: "we've", wheres: "where's", whos: "who's", hows: "how's", couldve: "could've", wouldve: "would've",
    shouldve: "should've", hed: "he'd", itll: "it'll", theyll: "they'll", theyd: "they'd", whatll: "what'll", thatll: "that'll",
    whod: "who'd", wholl: "who'll",
  };

  const ABBREVIATIONS = new Set([
    'aka', 'bros', 'esp', 'dept', 'est', 'cf', 'ca', 'ave', 'blvd', 'mt', 'ft', 'gen', 'gov', 'lt', 'col', 'capt', 'sgt', 'rev',
    'hon', 'corp', 'assn', 'bldg', 'incl',
    'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'no', 'approx', 'inc', 'ltd', 'co', 'fig', 'vol',
    'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
    'ул', 'руб', 'коп', 'см', 'напр', 'им', 'др', 'пр', 'тыс', 'млн', 'млрд', 'кв', 'стр', 'рис', 'табл', 'проф',
    'акад', 'доц', 'обл', 'гг', 'тел', 'отд', 'эт', 'корп', 'пос', 'пер', 'просп', 'наб',
  ]);

  const CODE_RE = /[\/\\_=<>{}|~*`^]|\$[A-Za-z_{(]|\w\(|=>|::|\s-{1,2}[a-z]|\b[\w-]+\.(?:js|py|ts|sh|json|txt|md|html|css|cpp|rs|go)\b/i;
  const ITS_NEXT = new Set('a not been time the going very too just hard an all important really my so better about difficult easy like still possible raining true ok already no only your cold impossible getting obvious probably quite nice almost unlikely in always worth dangerous clear more as pretty necessary hot one up tom because you what over likely easier now me something for on strange fun nothing fine done never our his highly okay safe supposed much snowing completely called wrong said that amazing such interesting funny her mine definitely enough absolutely also got useless rather written their even urgent starting become freezing sad him extremely made exactly rude happening pointless sunny totally none certainly far cool common unclear doubtful often out nearly from tough forbidden to ten at beyond working simple truly part gone where quiet weird perfectly well cloudy friday expensive this cheaper monday simply healthy thirty coming yours entirely surprising rare windy alright chilly'.split(' '));
  const LETS_NEXT = new Set('go not get see hope talk do take try have just find eat make wait play meet start be sit drink give leave stop keep all ask buy discuss call look put forget stay walk move begin sing let learn'.split(' '));
  const AMBIGUOUS = {
    ill: ["I'll", new Set('be do go never have get take tell give see try call make let come buy help ask stay wait leave show meet find need probably pay keep just talk always send ever bring put write eat miss lend look pick visit stop teach kill explain phone check only drive start ring speak bet definitely finish fix return follow deal walk sleep catch wash pass work say read remember watch study answer cook turn arrive die clean certainly introduce think spend still play handle stand drop win shoot save change join know run support lose carry order protect stick set love live cut throw likely manage sit open marry hold not hire hang grab treat accompany fire add figure thank prove arrange listen really'.split(' '))],
    id: ["I'd", new Set('like be rather never do love have better known been go really prefer ever had help say done appreciate buy get want hoped suggest just see give advise forgotten stay find lost take expected thought seen ask wait hate probably leave already enjoy left make definitely think feel let try come recommend meet drop tell bought planned gone still studied also wanted look asked kill die call only know change very told refuse made hardly'.split(' '))],
    well: ["we'll", new Set('have see never find need meet take talk make ever help probably miss always arrive work deal buy figure visit continue send lose definitely discuss contact play manage'.split(' '))],
    wed: ["we'd", new Set('better like be do have never hoped find invited need asked help all'.split(' '))],
    hell: ["he'll", new Set('be never come get go probably help win try take wait need find stay leave buy tell make pass call ask eat pay likely succeed miss visit kill ever'.split(' '))],
    shed: ["she'd", new Set('be do been never help like done rather come try call win go have wait gone lost buy look probably made leave also pay just ever known eat already planned likely lied take only spent bought seen quit had love'.split(' '))],
    shell: ["she'll", new Set('be do never come have go get probably try win help wait give need take'.split(' '))],
  };
  const WERE_PREV = new Set('^ if when that because think know now while and but so since as what where how guess sure afraid whether once until though although maybe bet hope glad believe'.split(' '));
  const WERE_NEXT = new Set('going not all still doing here just very trying a looking having getting talking waiting supposed planning ready out about hoping expecting leaving taking coming at making working sorry lucky running moving done now almost gonna pretty being glad meeting always from open friends eating happy safe only staying playing back prepared proud learning giving up heading together no watching living starting finally studying good buying quite losing grateful saying worried afraid probably investigating thinking actually concerned busy lost tired building'.split(' '));
  const SKIP_TOKEN_RE = /[\/\\@_\d]|:\/\/|^www\./i;
  const SENTENCE_START_FIXED = /(^|[.!?]+[)\]]*\s+)([a-zа-яёіїєґ]+(?:'[а-яёіїєґ]+)?)(?=[\s,;:!?"')»\]]|\.(?![a-zа-яёіїєґ])|$)/g;
  let sentenceStartRe = null;
  const SENTENCE_START = () => {
    if (sentenceStartRe) return sentenceStartRe;
    const code = pair.native();
    const lower = pair.cased() ? [...(pair.get().alphabets[code] || '')].filter(ch => ch !== ch.toUpperCase()).join('') : '';
    if (code === 'ru' || code === 'uk' || !lower) sentenceStartRe = code === 'ru' || code === 'uk' ? SENTENCE_START_FIXED : /(^|[.!?]+[)\]]*\s+)([a-z]+(?:'[a-z]+)?)(?=[\s,;:!?"')»\]]|\.(?![a-z])|$)/g;
    else sentenceStartRe = new RegExp(`(^|[.!?]+[)\\]]*\\s+)([a-z${lower}]+(?:'[${lower}]+)?)(?=[\\s,;:!?"')»\\]]|\\.(?![a-z${lower}])|$)`, 'g');
    return sentenceStartRe;
  };

  function matchCase(source, fixed) {
    if (source.length > 1 && source === source.toUpperCase()) return fixed.toUpperCase();
    if (source[0] !== source[0].toLowerCase() && fixed[0] !== 'I') return fixed[0].toUpperCase() + fixed.slice(1);
    return fixed;
  }

  function previousWord(before) {
    const tokens = before.match(/\S+/g);
    if (!tokens) return '^';
    const last = tokens[tokens.length - 1];
    if (/[.!?…]["')\]»]*$/.test(last)) return '^';
    return last.toLowerCase().replace(/[^a-z']/g, '');
  }

  function restoreApostrophes(text) {
    const code = CODE_RE.test(text);
    let count = 0;
    let capitals = 0;
    const out = text.replace(/\S+/g, token => {
      if (SKIP_TOKEN_RE.test(token)) return token;
      const lead = code ? token : token.replace(/(?<![\p{L}'’])i(?=['’](?:m|ll|ve|d)(?![\p{L}]))/gu, () => {
        capitals++;
        return 'I';
      });
      return lead.replace(/(?<![\p{L}'’])([A-Za-z]+)(?![\p{L}'’])/gu, (word, _w, offset, whole) => {
        const lower = word.toLowerCase();
        if (lower === 'i') {
          if (code) return word;
          const next = whole[offset + 1];
          const prev = whole[offset - 1];
          if (word === 'I' || (next && /[.)\]:\-]/.test(next)) || (prev && /[-.]/.test(prev))) return word;
          capitals++;
          return 'I';
        }
        const fixed = CONTRACTIONS[lower];
        if (!fixed) return word;
        count++;
        return matchCase(word, fixed);
      });
    });
    const pronouns = out.replace(/(?<![A-Za-z'’\/@.\-])(its|lets)(\s+)([A-Za-z]+)(?![A-Za-z'’])/gi, (match, word, space, next) => {
      const isIts = word.toLowerCase() === 'its';
      if (!(isIts ? ITS_NEXT : LETS_NEXT).has(next.toLowerCase())) return match;
      count++;
      return matchCase(word, isIts ? "it's" : "let's") + space + next;
    });
    const ambiguous = pronouns.replace(/(?<![A-Za-z0-9_'’\/@.\-])(ill|id|well|wed|hell|shed|shell)(\s+)([A-Za-z]+)(?![A-Za-z0-9_'’@\/])/gi, (match, word, space, next) => {
      if (word === word.toUpperCase() && word.length > 1) return match;
      const [fixed, follow] = AMBIGUOUS[word.toLowerCase()];
      if (!follow.has(next.toLowerCase())) return match;
      count++;
      return matchCase(word, fixed) + space + next;
    });
    const were = ambiguous.replace(/(?<![A-Za-z0-9_'’\/@.\-])were(\s+)([A-Za-z]+)(?![A-Za-z0-9_'’@\/])/gi, (match, space, next, offset, whole) => {
      if (!WERE_NEXT.has(next.toLowerCase()) || !WERE_PREV.has(previousWord(whole.slice(0, offset)))) return match;
      count++;
      return matchCase(match.slice(0, 4), "we're") + space + next;
    });
    return { out: were, count, capitals };
  }

  function precededByAbbreviation(head) {
    const last = /(\S+)$/.exec(head);
    if (!last) return false;
    const body = last[1].replace(/["')»\]]+$/, '');
    if (/\.{2,}$|…$/.test(body)) return true;
    if (!body.endsWith('.')) return false;
    const word = body.slice(0, -1).replace(/^["'(«\[]+/, '');
    return word.length <= 1 || /[.\d]/.test(word) || ABBREVIATIONS.has(word.toLowerCase());
  }

  function capitalizeSentences(text) {
    if (CODE_RE.test(text)) return { out: text, count: 0 };
    let count = 0;
    const out = text.replace(SENTENCE_START(), (match, lead, word, offset) => {
      if (lead && precededByAbbreviation(text.slice(0, offset) + lead.trimEnd())) return match;
      count++;
      return lead + word[0].toUpperCase() + word.slice(1);
    });
    return { out, count };
  }

  function sentenceStarts(text) {
    if (CODE_RE.test(text)) return [];
    const list = [];
    for (const m of text.matchAll(SENTENCE_START())) {
      const lead = m[1];
      if (lead && precededByAbbreviation(text.slice(0, m.index) + lead.trimEnd())) continue;
      list.push({ index: m.index + lead.length, word: m[2] });
    }
    return list;
  }

  function englishOnly(text) {
    if (!pair.latinOnly()) {
      if (translit.plain(text)) return restoreApostrophes(text);
      let count = 0;
      let capitals = 0;
      const out = text.replace(/[^.!?\n]+[.!?\n]*/g, (part, at) => {
        if (!translit.english(text, at)) return part;
        const r = restoreApostrophes(part);
        count += r.count;
        capitals += r.capitals;
        return r.out;
      });
      return { out, count, capitals };
    }
    let count = 0;
    let capitals = 0;
    const out = text.replace(/[^.!?\n]+[.!?\n]*/g, (part, at) => {
      if (latin.sentenceLang(text, at + Math.min(part.length - 1, part.search(/\S/) + 1)) !== 'en') return part;
      const r = restoreApostrophes(part);
      count += r.count;
      capitals += r.capitals;
      return r.out;
    });
    return { out, count, capitals };
  }

  function check(text, opts) {
    const apostrophes = englishOnly(text);
    if (opts && opts.capitals === false) return { out: apostrophes.out, apostrophes: apostrophes.count, capitals: apostrophes.capitals };
    const capitals = capitalizeSentences(apostrophes.out);
    return { out: capitals.out, apostrophes: apostrophes.count, capitals: capitals.count + apostrophes.capitals };
  }

  return { check, sentenceStarts };
})();

const commas = (() => {
  const PREPOSITIONS = new Set('в во на с со о об обо из для от до по за у к ко при через над под перед про без после около между среди ради против сквозь благодаря вопреки согласно вследствие ввиду насчет насчёт вокруг возле вдоль внутри вне помимо вместо мимо позади впереди посреди сверх посредством относительно наподобие из-за из-под'.split(' '));
  const COORDINATORS = new Set(['и', 'а', 'но', 'или', 'да', 'ни']);
  const SKIP_AFTER = new Set(['ну', 'ты', 'вы', 'только', 'не', 'ничего', 'потому', 'кроме', 'чем', 'так', 'ли', 'это', 'пока', 'я', 'есть', 'мало', 'вот', 'почти', 'равно', 'смотря', 'словно', 'будто', 'ведь', 'разве', 'непонятно', 'неизвестно', 'неведомо', 'невесть', 'именно']);
  const WHAT_EVER = new Set(['если', 'вдруг', 'мало']);
  const PICK_FROM = new Set(['самый', 'самая', 'самое', 'самые', 'самых', 'самого', 'самой', 'самым', 'самыми']);
  const KAK_AFTER = /^(?:то|том|(?:у|по)?(?:видел|видела|видели|вижу|видишь|видит|видим|видят|видеть)|(?:у|по)?(?:слышал|слышала|слышали|слышу|слышишь|слышит|слышать)|(?:по)?смотрел|(?:по)?смотрела|(?:по)?смотрели|(?:по)?смотри|наблюдал|наблюдала|наблюдали|заметил|заметила|заметили|знаю|знаешь|знает|знаем|знаете|знают|знал|знала|знали|помню|помнишь|помнит|помнил|помнила|(?:по)?чувствовал|(?:по)?чувствовала|(?:по)?чувствую|представляешь|представляете|представь|понимаю|понимаешь|понял|поняла|объясни|объясните|покажи|покажите|расскажи|расскажите|рассказал|рассказала|рассказали|спросил|спросила|интересно|удивительно|забыл|забыла|понять|знать|видеть|слышать|представить|объяснить|рассказать|показать|узнать|заметить|вспомнить|напоминает|напомнил|напомнила|смотреть|смотрю|смотрит|смотрим|смотрят|сказать|скажи|скажите|подумать|узнай|узнал|узнала|выяснить|выяснил|выяснила|решить|вопрос|важно|неважно|непонятно|неизвестно|понятно|ясно|видно|странно|трудно|сложно|легко)$/;
  const FIXED_NEXT = new Set(['угодно', 'попало', 'нибудь', 'либо', 'хочешь', 'хотите']);
  const NOT_BEFORE_PAIR = new Set(['не', 'именно', 'только', 'лишь', 'и', 'а', 'но', 'или', 'просто', 'как', 'даже', 'уже', 'основном', 'отчасти', 'образом', 'частично', 'хотя', 'наверное', 'может', 'тоже', 'также', 'ещё', 'еще']);
  const GENITIVE_RELATIVES = new Set(['которого', 'которой', 'которых']);
  const RELATIVE_RE = /^котор(?:ый|ая|ое|ые|ого|ому|ым|ой|ую|ых|ыми|ом)$/;
  const SIMPLE = new Set(['что', 'чтобы', 'но', 'а', 'когда', 'где', 'откуда', 'поскольку', 'если', 'почему', 'зачем', 'хотя', 'поэтому', 'сколько', 'куда', 'кто', 'чем', 'пока']);
  const NOT_LAST = new Set(['почему', 'зачем', 'сколько', 'куда', 'кто', 'чем', 'пока', 'где', 'когда', 'откуда']);
  const BEFORE_NEXT = { потому: 'что', несмотря: 'на', прежде: 'чем' };
  const PRONOUNS = new Set(['я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они', 'что', 'чего', 'кто', 'кого', 'это', 'всё', 'все', 'ещё', 'еще']);
  const COMPARATIVE = /(?:ее|ей|ше|же)$/;
  const TAKOY = new Set(['такой', 'такая', 'такое', 'такие', 'такую', 'таким', 'такими', 'такого', 'такому', 'таких']);
  const KAK_NOT_BEFORE = new Set(['будто', 'раз', 'бы', 'правило', 'минимум', 'максимум', 'всегда', 'обычно', 'следует', 'ни', 'же', 'только', 'например']);
  const COMPOUND_PREPS = [['исходя'], ['в', 'обмен'], ['в', 'связи'], ['по', 'сравнению'], ['в', 'отличие'], ['в', 'зависимости'], ['в', 'результате'], ['в', 'процессе'], ['в', 'ходе'], ['с', 'помощью'], ['при', 'помощи'], ['в', 'качестве'], ['за', 'счет'], ['за', 'счёт'], ['в', 'честь'], ['вместе'], ['наряду'], ['в', 'соответствии'], ['по', 'отношению'], ['в', 'течение'], ['на', 'протяжении'], ['в', 'пользу'], ['в', 'адрес']];
  const COMPARATIVE_WORDS = new Set(['больше', 'меньше', 'дольше', 'раньше', 'позже', 'позднее', 'чаще', 'реже', 'дальше', 'ближе', 'выше', 'ниже', 'дороже', 'дешевле', 'быстрее', 'медленнее']);
  const NOT_AFTER_POKA = new Set(['тоже', 'также', 'еще', 'ещё', 'нет', 'рано', 'неясно', 'непонятно', 'никто', 'ничего', 'только', 'лишь', 'так', 'ранний', 'ранняя', 'раннее']);
  const PARTITIVE = /^(?:одн|дв|тр[еёио]|четыр|пят|шест|сем|восем|девят|десят|двадцат|тридцат|сорок|сот|сто|несколь|многи|многих|некотор|большинств|част|половин|кажд|люб|ни)/;

  function core(raw) {
    return raw.toLowerCase().replace(/^[«"(\[„]+|[.,!?;:…»")\]“”]+$/g, '');
  }

  function sentenceFrom(j) {
    let k = j - 1;
    while (k >= 0 && !RAW_END.has(k)) k--;
    return k + 1;
  }

  function commaTarget(words, j) {
    const w = words[j];
    const p = words[j - 1];
    if (RELATIVE_RE.test(w)) {
      if (p === 'из' && j >= 2 && GENITIVE_RELATIVES.has(w) && (PARTITIVE.test(words[j - 2]) || PICK_FROM.has(words[j - 3]))) {
        let k = j - 2;
        if (PICK_FROM.has(words[k - 1])) k--;
        if (PREPOSITIONS.has(words[k - 1])) k--;
        return k - 1;
      }
      if (PREPOSITIONS.has(p)) {
        const lead = COMPOUND_PREPS.find(c => c.every((x, k) => words[j - 1 - c.length + k] === x));
        return lead ? j - 2 - lead.length : j - 2;
      }
      if (p === 'уже') return -1;
      if (GENITIVE_RELATIVES.has(w) || COORDINATORS.has(p)) return -1;
      return j - 1;
    }
    if (w === 'как' && KAK_AFTER.test(p) && words[j + 1] && !['будто', 'раз', 'минимум', 'максимум', 'всегда', 'обычно', 'правило', 'следует', 'ни', 'же', 'бы'].includes(words[j + 1]) && !(words[j + 1] === 'можно' && COMPARATIVE.test(words[j + 2] || ''))) return j - 1;
    if (p === 'знает' && ['бог', 'черт', 'чёрт', 'господь'].includes(words[j - 2])) return -1;
    if (w === 'как' && TAKOY.has(p) && ['не', 'тоже', 'совсем', 'вовсе', 'уже', 'был', 'была', 'было', 'были', 'стал', 'стала', 'стало', 'стали'].includes(words[j - 2]) && words[j + 1] && !KAK_NOT_BEFORE.has(words[j + 1])) return j - 1;
    if (w === 'как' && p !== 'так' && !TAKOY.has(p) && words[j + 1] && !KAK_NOT_BEFORE.has(words[j + 1]) && [words[j - 2], words[j - 3], words[j - 4]].some(x => TAKOY.has(x) || x === 'так') && !COORDINATORS.has(p) && !PREPOSITIONS.has(p)) return j - 1;
    if (w === 'кто' && words[j + 1] === 'знает' && ['то', 'а', 'и', 'но', 'ну'].includes(p)) return -1;
    if (w === 'что' && p === 'то' && (words[j - 2] === 'не' || words[j - 3] === 'несмотря')) return -1;
    if (w === 'как' && words[j + 1] === 'и' && words[j + 2] && !COORDINATORS.has(p) && !PREPOSITIONS.has(p) && !SKIP_AFTER.has(p) && !['точно', 'ровно', 'именно', 'совсем', 'почти', 'вот', 'тогда', 'тут', 'там'].includes(p)) return j - 1;
    if (w === 'как' && words[j + 1] && !KAK_NOT_BEFORE.has(words[j + 1])) {
      const k = ['того', 'тем'].includes(p) && ['после', 'до', 'перед'].includes(words[j - 2]) ? j - 2 : p === 'пор' && words[j - 2] === 'тех' && words[j - 3] === 'с' ? j - 3 : -1;
      if (k > 0 && !RAW_COMMA.has(k - 1) && !RAW_END.has(k - 1) && !COORDINATORS.has(words[k - 1])) return j - 1;
      if (k >= 0) return -1;
    }
    if (w === 'в' && words[j + 1] === 'то' && words[j + 2] === 'время' && words[j + 3] === 'как' && j > 0 && !COORDINATORS.has(p) && !SKIP_AFTER.has(p)) return j - 1;
    if (w === 'тогда' && words[j + 1] === 'как' && j > 0 && !COORDINATORS.has(p) && !SKIP_AFTER.has(p) && !PREPOSITIONS.has(p)) return j - 1;
    if (w === 'то' && words[j + 1] === 'есть' && j > 0 && !COORDINATORS.has(p) && !SKIP_AFTER.has(p) && !PREPOSITIONS.has(p) && !words.slice(sentenceFrom(j), j).some(x => ['если', 'когда', 'раз', 'коли', 'коль', 'ежели', 'как'].includes(x))) return j - 1;
    if (w === 'чтобы' && p === 'того' && words[j - 2] === 'для' && j >= 3 && !RAW_COMMA.has(j - 3)) return j - 1;
    if (COORDINATORS.has(p) || SKIP_AFTER.has(p)) return -1;
    if (BEFORE_NEXT[w] !== undefined && (BEFORE_NEXT[w] === '' || words[j + 1] === BEFORE_NEXT[w]) && !PREPOSITIONS.has(p) && !NOT_BEFORE_PAIR.has(p)) return j - 1;
    if (!SIMPLE.has(w)) return -1;
    if (FIXED_NEXT.has(words[j + 1])) return -1;
    if (NOT_LAST.has(w) && (j + 1 >= words.length || words[j + 1] === '')) return -1;
    if (w === 'хотя' && (words[j + 1] === 'бы' || words[j + 1] === 'б')) return -1;
    if (w === 'пока' && (words[j + 1] === 'что' || PRONOUNS.has(p) || NOT_AFTER_POKA.has(words[j + 1]) || !(SUBJECTS.has(words[j + 1]) || AND_SUBJECTS.has(words[j + 1]) || (FINITE_VERB.test(p) && !NOT_VERB.has(p)) || /(?:и|ите|й|йте)$/.test(p)))) return -1;
    if ((w === 'что' || w === 'кто') && WHAT_EVER.has(p)) return -1;
    if (w === 'что' && ['бог', 'черт', 'чёрт', 'господь'].includes(words[j - 2]) && p === 'знает') return -1;
    if (w === 'чтобы' && p === 'то' && words[j - 2] === 'не') return -1;
    if ((w === 'где' || w === 'когда') && (p === 'еще' || p === 'ещё')) return -1;
    if (w === 'чем' && COMPARATIVE_WORDS.has(p) && ['на', 'за', 'в'].includes(words[j + 1]) && !words.slice(Math.max(0, j - 5), j - 1).includes(words[j + 1])) return -1;
    if (w === 'чем' && (p === 'более' || p === 'менее' || p === 'прежде' || (p === 'больше' && words[j + 1] === 'уверен'))) return -1;
    if (w === 'чем' && words[j - 2] === 'не' && ['больше', 'меньше', 'раньше', 'позже', 'позднее', 'ранее', 'дольше', 'чаще', 'реже'].includes(p)) return -1;
    if (w === 'что' && words[j + 1] === 'ни' && words[j + 2] === 'на' && words[j + 3] === 'есть') return -1;
    if ((w === 'если' || w === 'когда' || w === 'хотя') && (p === 'даже' || p === 'лишь' || p === 'особенно' || p === 'что' || p === 'как' || (w === 'если' && j === 1))) return -1;
    if (w === 'куда' && words[j + 1] && (COMPARATIVE.test(words[j + 1]) || ['больше', 'меньше', 'лучше', 'хуже'].includes(words[j + 1]))) return -1;
    if (PREPOSITIONS.has(p)) return -1;
    if (w === 'чтобы' && p === 'того') return -1;
    return j - 1;
  }

  const INTRO = ['наверное', 'вероятно', 'конечно же', 'конечно', 'кстати', 'например', 'видимо', 'безусловно', 'разумеется', 'пожалуй',
    'впрочем', 'по-моему', 'по-твоему', 'по-вашему', 'по-видимому', 'во-первых', 'во-вторых', 'в-третьих', 'к сожалению', 'к счастью',
    'скорее всего', 'честно говоря', 'кроме того', 'возможно', 'может быть', 'короче говоря', 'короче', 'в общем',
    'более того', 'в частности', 'как правило', 'на мой взгляд', 'на наш взгляд', 'на твой взгляд', 'на ваш взгляд', 'как известно',
    'по всей видимости', 'во всяком случае', 'к примеру', 'следовательно', 'итак', 'стало быть', 'так сказать', 'грубо говоря',
    'откровенно говоря', 'мягко говоря', 'строго говоря', 'собственно говоря', 'иначе говоря', 'другими словами', 'иными словами', 'увы',
    'к несчастью', 'в самом деле', 'с одной стороны', 'с другой стороны', 'таким образом', 'кажется', 'значит', 'естественно', 'правда',
    'очевидно', 'несомненно', 'похоже', 'как всегда', 'как ни странно', 'как выяснилось', 'как оказалось', 'как говорится',
    'как водится'].map(w => w.split(' '));
  const INTRO_PRONOUN_NEXT = new Set(['короче', 'в общем', 'кажется', 'значит', 'естественно', 'правда', 'очевидно', 'похоже']);
  const SUBJECTS = new Set(['я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они', 'это', 'так', 'вот', 'надо', 'нужно', 'все', 'всё', 'там', 'тут', 'щас', 'сейчас', 'завтра', 'сегодня']);
  const INTRO_NOT_AFTER = {
    возможно: new Set(['это', 'всё', 'все', 'вполне', 'не', 'если', 'ли', 'так', 'очень', 'было', 'будет', 'наиболее', 'как', 'где', 'когда', 'что', 'максимально', 'минимально', 'только', 'также', 'тоже', 'всегда', 'уже', 'вряд', 'лишь', 'еще', 'ещё']),
    вероятно: new Set(['это', 'вполне', 'весьма', 'очень', 'не', 'наиболее', 'маловероятно']),
    кстати: new Set(['очень', 'как', 'весьма', 'не', 'было', 'будет', 'пришлось']),
    разумеется: new Set(['собой']),
    конечно: new Set(['не']),
  };
  const LEADS_TO = new Set('ведет ведёт вело вела вели привело привела привели приведет приведёт приводит приводят путь дорога шаг стремиться стремится стремимся стремлюсь идти идет идёт шли шел шёл пришел пришёл пришла пришли прийти приближает ключ'.split(' '));
  const INTRO_START_ONLY = new Set(['может быть', 'короче', 'в общем', 'итак', 'в самом деле', 'с одной стороны', 'с другой стороны', 'таким образом',
    'кажется', 'значит', 'естественно', 'правда', 'очевидно', 'похоже']);
  const INTRO_NOT_END = new Set(['по-моему', 'по-твоему', 'по-вашему', 'кстати', 'возможно', 'вероятно', 'конечно']);

  function sentenceStart(tokens, i, text) {
    return i === 0 || /[.!?…]["»)]*$/.test(tokens[i - 1].raw) || text.slice(tokens[i - 1].end, tokens[i].start).includes('\n');
  }

  function introMarks(text, tokens, words, marks) {
    for (const parts of INTRO) {
      const key = parts.join(' ');
      for (let i = 0; i + parts.length <= words.length; i++) {
        if (parts.some((p, k) => words[i + k] !== p)) continue;
        if (parts.slice(0, -1).some((p, k) => /[^\p{L}-]$/u.test(tokens[i + k].raw))) continue;
        const end = i + parts.length - 1;
        const start = sentenceStart(tokens, i, text);
        const last = end === tokens.length - 1 || /[.!?…]["»)]*$/.test(tokens[end].raw);
        const prev = start ? '' : words[i - 1];
        if (INTRO_START_ONLY.has(key) && (!start || (key === 'может быть' && /о$/.test(words[end + 1] || '')))) continue;
        if (!start && COORDINATORS.has(prev)) continue;
        if (INTRO_PRONOUN_NEXT.has(key) && !SUBJECTS.has(words[end + 1])) continue;
        if (INTRO_NOT_AFTER[key] && INTRO_NOT_AFTER[key].has(prev)) continue;
        if (last && (start || INTRO_NOT_END.has(key))) continue;
        if (key === 'кроме того' && words[end + 1] === 'что') continue;
        if (key === 'конечно' && words[end + 1] === 'же') continue;
        if (key === 'возможно' && /^(?:[а-яё]+(?:ть|ти|чь|ться|тись)|[а-яё]+(?:ние|тие)|ли|лишь|только)$/.test(words[end + 1] || '')) continue;
        if (key === 'как известно' && ['из', 'по', 'от', 'всем', 'нам', 'многим', 'каждому'].includes(words[end + 1])) continue;
        if (key === 'более того' && prev === 'не') continue;
        if (/стороны$/.test(key) && /^[а-яё]{3,}(?:ы|и|а|я|ов|ей|ого|его|ой)$/.test(words[end + 1] || '') && !SUBJECTS.has(words[end + 1]) && !['если', 'надо', 'нельзя', 'когда', 'хотя', 'этого', 'него', 'нее', 'неё', 'них'].includes(words[end + 1])) continue;
        if (key === 'к счастью' && LEADS_TO.has(prev)) continue;
        if (!start && /[\p{L}\p{N}]$/u.test(tokens[i - 1].raw)) marks.add(i - 1);
        if (!last && /[\p{L}\p{N}]$/u.test(tokens[end].raw) && /^[«"(\[„]*[\p{L}\p{N}]/u.test(tokens[end + 1].raw)) marks.add(end);
      }
    }
  }

  const TO_NOT_BEFORE = new Set(['же', 'есть', 'ли', 'что', 'самое', 'и', 'или', 'бы', 'был', 'была', 'было', 'были']);

  function thenMarks(text, tokens, words, marks) {
    let cond = -1;
    for (let j = 0; j < tokens.length; j++) {
      if (sentenceStart(tokens, j, text)) cond = -1;
      if (words[j] === 'если') cond = j;
      if (words[j] !== 'то' || cond < 0 || j - cond < 2 || TO_NOT_BEFORE.has(words[j + 1]) || j + 1 >= tokens.length) continue;
      const p = words[j - 1];
      if (COORDINATORS.has(p) || PREPOSITIONS.has(p) || !/[\p{L}\p{N}]$/u.test(tokens[j - 1].raw)) continue;
      marks.add(j - 1);
      cond = -1;
    }
  }

  const NI_SOLO = new Set(['разу', 'один', 'одна', 'одно', 'одного', 'одной', 'одному', 'одним', 'одну', 'капли', 'слова', 'шагу', 'копейки', 'минуты', 'секунды', 'грамма', 'звука', 'души', 'малейшего', 'малейшей', 'чуточки', 'единого', 'единой', 'на', 'с', 'в', 'за', 'о', 'у', 'к', 'от', 'для', 'при', 'про', 'из']);

  const NI_PERSONAL = new Set('мне тебе ему ей нам вам им меня тебя его её ее нас вас их мной тобой им ею нами вами ими себе себя'.split(' '));

  function niMarks(text, tokens, words, marks) {
    const tail = w => (w || '').slice(-2);
    for (let j = 2; j < tokens.length; j++) {
      if (words[j] !== 'ни' || /[,;:—–-]$/.test(tokens[j - 1].raw) || !/[\p{L}\p{N}]$/u.test(tokens[j - 1].raw)) continue;
      let i = j - 2;
      while (i >= 0 && words[i] !== 'ни' && !/[.!?…;:]["»)]*$/.test(tokens[i].raw) && !/,$/.test(tokens[i].raw)) i--;
      if (i < 0 || words[i] !== 'ни' || /[.!?…]["»)]*$/.test(tokens[i].raw)) continue;
      if (IDIOMS.some(p => p[0] === 'ни' && p.every((x, k) => (words[i + k] || '').replace(/ё/g, 'е') === x))) continue;
      const a = PREPOSITIONS.has(words[i + 1]) ? words[i + 2] : words[i + 1];
      const b = PREPOSITIONS.has(words[j + 1]) ? words[j + 2] : words[j + 1];
      if (!a || !b || (NI_SOLO.has(words[i + 1]) && !PREPOSITIONS.has(words[i + 1])) || (PREPOSITIONS.has(words[i + 1]) !== PREPOSITIONS.has(words[j + 1]))) continue;
      if (COORDINATORS.has(words[j - 1])) continue;
      const short = j - i <= 3 && a.length >= 3 && b.length >= 3;
      if (tail(a) !== tail(b) && tail(words[j - 1]) !== tail(b) && !short && !(NI_PERSONAL.has(a) && NI_PERSONAL.has(b))) continue;
      marks.add(j - 1);
    }
  }

  const SUBORDINATE = new Set(['что', 'чтобы', 'чтоб', 'если', 'когда', 'как', 'будто', 'потому', 'поскольку', 'пока', 'хотя', 'который', 'которая', 'которое', 'которые', 'которого', 'которой', 'которых', 'где', 'куда', 'откуда', 'почему', 'зачем', 'раз', 'ибо', 'словно', 'кто', 'чем']);
  const AND_SUBJECTS = new Set(['я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они']);
  const FINITE_VERB = /(?:ю|у|ешь|ет|ем|ете|ут|ют|ишь|ит|им|ите|ат|ят|ёшь|ёт|ём|ёте|л|ла|ло|ли|лся|лась|лось|лись|ется|ится|ются|утся|ятся|атся)$/;
  const NOT_VERB = new Set(['ему', 'всему', 'чему', 'кому', 'тому', 'моему', 'твоему', 'нему', 'сейчас', 'очень', 'тоже', 'всегда', 'потому', 'почему', 'ничему', 'никому', 'зачем', 'может', 'могу', 'надо', 'нужно', 'один', 'одна', 'одну', 'мою', 'твою', 'свою', 'нашу', 'вашу', 'эту', 'ту', 'всю', 'какую', 'такую', 'одну', 'себе', 'тебе', 'мне', 'им', 'ним', 'всем', 'тем', 'этим', 'своим', 'моим']);

  function andMarks(text, tokens, words, marks) {
    for (let j = 2; j + 2 < tokens.length; j++) {
      if (words[j] !== 'и' || !AND_SUBJECTS.has(words[j + 1]) || !/[\p{L}\p{N}]$/u.test(tokens[j - 1].raw)) continue;
      let k = j - 1;
      let verb = false;
      let subordinate = false;
      while (k >= 0) {
        const w = words[k];
        if (w.length >= 3 && FINITE_VERB.test(w) && !NOT_VERB.has(w) && !AND_SUBJECTS.has(w)) verb = true;
        if (SUBORDINATE.has(w)) subordinate = true;
        if (sentenceStart(tokens, k, text) || (k > 0 && /[,.!?…;:—–-]["»)]*$/.test(tokens[k - 1].raw))) break;
        k--;
      }
      if (!verb || subordinate || AND_SUBJECTS.has(words[j - 1]) || PREPOSITIONS.has(words[j - 1])) continue;
      const after = words.slice(j + 2, j + 5);
      if (!after.some(w => w.length >= 3 && FINITE_VERB.test(w) && !NOT_VERB.has(w))) continue;
      marks.add(j - 1);
    }
  }

  const RAW_COMMA = new Set();
  const RAW_END = new Set();
  const IDIOMS = ['ни да ни нет', 'ни жив ни мертв', 'ни ответа ни привета', 'ни с того ни с сего', 'ни так ни сяк', 'ни то ни се', 'ни свет ни заря',
    'ни рыба ни мясо', 'ни дать ни взять', 'ни больше ни меньше', 'ни много ни мало', 'ни пуха ни пера', 'ни слуху ни духу', 'ни конца ни края',
    'ни шатко ни валко', 'ни взад ни вперед', 'ни днем ни ночью', 'ни себе ни людям', 'ни сном ни духом', 'ни кожи ни рожи', 'ни то ни другое',
    'ни тот ни другой', 'ни та ни другая', 'ни те ни другие', 'ни туда ни сюда', 'ни два ни полтора', 'ни за что ни про что', 'о том о сем',
    'и стар и млад', 'за все про все', 'и так и сяк', 'и так и этак', 'и так и эдак', 'и смех и грех', 'и день и ночь', 'и там и сям', 'и туда и сюда'].map(w => w.split(' '));
  const WHOLE = [['как', 'ни', 'в', 'чем', 'не', 'бывало'], ['что', 'ни', 'на', 'есть']];

  function idiomCommas(tokens, words) {
    const drop = new Set();
    const fold = w => w.replace(/ё/g, 'е');
    const at = (parts, i) => parts.every((p, k) => fold(words[i + k] || '') === p);
    for (let i = 0; i < tokens.length; i++) {
      for (const parts of IDIOMS) {
        if (!at(parts, i)) continue;
        for (let k = 0; k < parts.length - 1; k++) if (/,$/.test(tokens[i + k].raw)) drop.add(i + k);
      }
      for (const parts of WHOLE) {
        if (i === 0 || !at(parts, i) || !/[\p{L}\p{N}],$/u.test(tokens[i - 1].raw)) continue;
        drop.add(i - 1);
        const end = i + parts.length - 1;
        if (end + 1 < tokens.length && /,$/.test(tokens[end].raw)) drop.add(end);
      }
    }
    return drop;
  }

  function check(text) {
    const first = [...text.matchAll(/\S+/g)].map(m => ({ raw: m[0], start: m.index, end: m.index + m[0].length }));
    const drop = idiomCommas(first, first.map(t => core(t.raw)));
    let removed = 0;
    if (drop.size) {
      let cut = '';
      let from = 0;
      for (const i of [...drop].sort((a, b) => a - b)) {
        cut += text.slice(from, first[i].end - 1);
        from = first[i].end;
        removed++;
      }
      text = cut + text.slice(from);
    }
    const tokens = drop.size ? [...text.matchAll(/\S+/g)].map(m => ({ raw: m[0], start: m.index, end: m.index + m[0].length })) : first;
    const words = tokens.map(t => core(t.raw));
    RAW_COMMA.clear();
    RAW_END.clear();
    tokens.forEach((t, i) => {
      if (/[,;:—–-]$/.test(t.raw) || (i + 1 < tokens.length && /^[—–-]$/.test(tokens[i + 1].raw))) RAW_COMMA.add(i);
      if (/[.!?…]["»)]*$/.test(t.raw)) RAW_END.add(i);
    });
    const marks = new Set();
    introMarks(text, tokens, words, marks);
    thenMarks(text, tokens, words, marks);
    for (let j = 1; j < tokens.length; j++) {
      if (!/^[а-яё]+$/.test(words[j])) continue;
      if (NOT_LAST.has(words[j]) && /,$/.test(tokens[j].raw)) continue;
      const target = commaTarget(words, j);
      if (target >= 0 && /[\p{L}\p{N}]$/u.test(tokens[target].raw) && !text.slice(tokens[target].end, tokens[j].start).includes('\n')) marks.add(target);
    }
    niMarks(text, tokens, words, marks);
    andMarks(text, tokens, words, marks);
    const positions = [...marks].map(i => tokens[i].end).sort((a, b) => a - b);
    let out = '';
    let last = 0;
    for (const pos of positions) {
      out += `${text.slice(last, pos)},`;
      last = pos;
    }
    return { out: out + text.slice(last), count: positions.length + removed };
  }

  return { check };
})();

const APPIMAGE = process.platform === 'linux' && process.env.APPIMAGE && process.env.APPDIR && __dirname.startsWith(process.env.APPDIR) ? process.env.APPIMAGE : '';

const clipboard = (() => {
  const WIN = process.platform === 'win32';
  const MAC = process.platform === 'darwin';

  function which(cmd) {
    if (path.isAbsolute(cmd)) return fs.existsSync(cmd) ? cmd : '';
    const exts = WIN ? ['', '.exe', '.cmd', '.bat'] : [''];
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!dir) continue;
      for (const ext of exts) {
        const full = path.join(dir, cmd + ext);
        try {
          fs.accessSync(full, WIN ? fs.constants.F_OK : fs.constants.X_OK);
          if (fs.statSync(full).isFile()) return full;
        } catch {}
      }
    }
    return '';
  }

  const has = cmd => which(cmd) !== '';
  const wayland = () => Boolean(process.env.WAYLAND_DISPLAY);

  function helper() {
    for (const p of [path.join(__dirname, 'klc.exe'), path.join(__dirname, '..', 'klc.exe')]) if (fs.existsSync(p)) return p;
    return '';
  }

  let bundle;
  function bundled() {
    if (bundle !== undefined) return bundle;
    bundle = null;
    const from = APPIMAGE ? path.join(process.env.APPDIR, 'clip') : '';
    if (!from || !fs.existsSync(from)) return null;
    const to = path.join(places.cache, `clip-${VERSION}-${process.arch}`);
    try {
      if (!fs.existsSync(path.join(to, '.done'))) {
        fs.rmSync(to, { recursive: true, force: true });
        fs.cpSync(from, to, { recursive: true });
        fs.writeFileSync(path.join(to, '.done'), '');
      }
      bundle = { bin: path.join(to, 'bin'), env: { ...process.env, LD_LIBRARY_PATH: [path.join(to, 'lib'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') } };
    } catch {}
    return bundle;
  }

  function tools() {
    if (WIN) {
      const h = helper();
      if (h) return { get: [h, ['--paste']], put: [h, ['--copy']], name: 'klc.exe' };
      const ps = ['-NoProfile', '-NonInteractive', '-Command'];
      return {
        get: ['powershell', ps.concat('[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false; $t=Get-Clipboard -Raw; if ($t) { [Console]::Out.Write($t) }')],
        put: ['powershell', ps.concat('$i=[Console]::OpenStandardInput(); $m=New-Object IO.MemoryStream; $i.CopyTo($m); Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString($m.ToArray()))')],
        name: 'powershell',
      };
    }
    if (MAC) {
      const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LC_CTYPE: 'UTF-8' };
      return { get: ['pbpaste', [], env], put: ['pbcopy', [], env], name: 'pbcopy' };
    }
    if (wayland() && has('wl-paste') && has('wl-copy')) return { get: ['wl-paste', ['--no-newline', '--type', 'text']], put: ['wl-copy', []], name: 'wl-copy' };
    if (has('xclip')) return { get: ['xclip', ['-o', '-selection', 'clipboard']], put: ['xclip', ['-selection', 'clipboard']], name: 'xclip' };
    if (has('xsel')) return { get: ['xsel', ['--clipboard', '--output']], put: ['xsel', ['--clipboard', '--input']], name: 'xsel' };
    const b = bundled();
    if (b && wayland()) return { get: [path.join(b.bin, 'wl-paste'), ['--no-newline', '--type', 'text'], b.env], put: [path.join(b.bin, 'wl-copy'), [], b.env], name: 'wl-copy' };
    if (b) return { get: [path.join(b.bin, 'xclip'), ['-o', '-selection', 'clipboard'], b.env], put: [path.join(b.bin, 'xclip'), ['-selection', 'clipboard'], b.env], name: 'xclip' };
    return null;
  }

  function missing() {
    if (tools()) return '';
    return T('clipboard_missing', { tools: wayland() ? 'wl-clipboard (wl-paste, wl-copy)' : 'xclip / xsel' });
  }

  function read(limit) {
    const t = tools();
    if (!t) return Promise.resolve({ text: '', over: false });
    return new Promise(resolve => {
      let child;
      try {
        child = spawn(t.get[0], t.get[1], { stdio: ['ignore', 'pipe', 'ignore'], env: t.get[2] || process.env, windowsHide: true });
      } catch {
        resolve({ text: '', over: false });
        return;
      }
      const parts = [];
      let size = 0;
      let over = false;
      const timer = setTimeout(() => child.kill(), WIN && t.name === 'powershell' ? 6000 : 2500);
      child.stdout.on('data', chunk => {
        if (over) return;
        size += chunk.length;
        parts.push(chunk);
        if (size > limit) {
          over = true;
          child.kill();
        }
      });
      child.on('error', () => {
        clearTimeout(timer);
        resolve({ text: '', over: false });
      });
      child.on('close', status => {
        clearTimeout(timer);
        const text = status === 0 || over ? Buffer.concat(parts).toString('utf8') : '';
        resolve({ text: text.replace(/\r\n?/g, '\n'), over });
      });
    });
  }

  function put(text, errPath) {
    const t = tools();
    if (!t) return 'нет программы для буфера';
    let fd = null;
    try {
      fd = fs.openSync(errPath, 'w', 0o600);
    } catch {}
    const res = spawnSync(t.put[0], t.put[1], { input: text, stdio: ['pipe', 'ignore', fd === null ? 'ignore' : fd], timeout: WIN ? 8000 : 5000, env: t.put[2] || process.env, windowsHide: true });
    if (fd !== null) fs.closeSync(fd);
    let err = '';
    try {
      err = fs.readFileSync(errPath, 'utf8').replace(/\s+/g, ' ').trim().slice(0, 200);
      fs.rmSync(errPath, { force: true });
    } catch {}
    return `${t.name} ${res.error ? res.error.code : res.status}${err ? ` (${err})` : ''}`;
  }

  async function holds(text) {
    for (let i = 0; i < 4; i++) {
      if (i > 0) await new Promise(r => setTimeout(r, 150));
      if ((await read(text.length * 4 + 16)).text === text) return true;
    }
    return false;
  }

  function klipper(text) {
    if (WIN || MAC || Buffer.byteLength(text) > 100000 || !has('busctl')) return false;
    const res = spawnSync('busctl', ['--user', '--auto-start=no', '--', 'call', 'org.kde.klipper', '/klipper', 'org.kde.klipper.klipper', 'setClipboardContents', 's', text], { stdio: 'ignore', timeout: 3000 });
    return res.status === 0;
  }

  async function write(text, dir) {
    const notes = [put(text, path.join(dir, 'copy.err'))];
    if (await holds(text)) return { ok: true, note: notes.join(', ') };
    notes.push('в буфере не то');
    if (klipper(text)) {
      notes.push('klipper');
      if (await holds(text)) return { ok: true, note: notes.join(', ') };
    }
    return { ok: false, note: notes.join(', ') };
  }

  return { which, has, missing, read, write, helper };
})();

const { smartConvert } = smart;

const LOG_DIR = places.data;
const LOG_PATH = path.join(LOG_DIR, 'debug.log');
const LEARN_PATH = path.join(LOG_DIR, 'learned.json');
const THEME_PATH = path.join(LOG_DIR, 'theme.txt');
const UI_PATH = path.join(LOG_DIR, 'ui.json');
const THEMES = ['auto', 'light', 'graphite', 'latte', 'dawn', 'mocha', 'nord', 'tokyo', 'rosepine', 'dracula', 'gruvbox', 'everforest', 'kanagawa', 'notebook', 'marshmallow', 'brutal', 'retro', 'neon'];
const OLD_THEMES = { gray: 'graphite', dark: 'graphite', terminal: 'graphite', dusk: 'tokyo', lavender: 'rosepine', espresso: 'gruvbox' };
const MAX_LEARNED = 5000;

const MAX_INPUT_CHARS = 200_000;
const MAX_FIX_CHARS = 20_000;
const PICK_EXIT = 10;
const RESULT_MARK = 'KLC-RESULT ';
const LEARN_MARK = 'KLC-LEARN ';
const EDIT_MARK = 'KLC-EDIT ';
const UI_MARK = 'KLC-UI ';
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

function log(line) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(LOG_PATH, `[${new Date().toISOString()}] ${line}\n`);
  } catch {}
}

function loadLearned() {
  try {
    const data = JSON.parse(fs.readFileSync(LEARN_PATH, 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function remember(list) {
  if (list.length === 0) return;
  try {
    const data = loadLearned();
    for (const item of list) {
      if (!item || typeof item.from !== 'string' || typeof item.to !== 'string') continue;
      const from = item.from.toLowerCase().replace(/\s+/g, ' ').trim();
      const to = item.to.toLowerCase().replace(/\s+/g, ' ').trim();
      if (!from || !to || from.length > 60 || to.length > 60 || from.split(' ').length > 3) continue;
      delete data[from];
      data[from] = to;
    }
    const keys = Object.keys(data);
    for (const key of keys.slice(0, Math.max(0, keys.length - MAX_LEARNED))) delete data[key];
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(LEARN_PATH, JSON.stringify(data, null, 1));
    speller.setLearned(data);
  } catch (err) {
    log(`could not save the choice: ${err.message}`);
  }
}

function marked(done, mark) {
  if (!done || done.status !== PICK_EXIT) return null;
  const line = done.stderr.split('\n').find(l => l.startsWith(mark));
  if (!line) return null;
  try {
    return JSON.parse(line.slice(mark.length));
  } catch {
    return null;
  }
}

function distance(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) {
    d.push([i]);
    for (let j = 1; j <= b.length; j++) {
      if (i === 0) {
        d[i].push(j);
        continue;
      }
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1);
      d[i].push(v);
    }
  }
  return d[a.length][b.length];
}

function wordCode(w) {
  if (pair.native() !== 'ru' && pair.codeOf(w) !== 'en' && new RegExp(`^[${pair.cls(pair.native())}']+$`).test(w)) return pair.native();
  if (/^[а-яё]+$/.test(w)) return 'ru';
  if (/^[a-z]+$/.test(w)) return 'en';
  return '';
}

function known(code, w) {
  return lang.zipf(code, w) > 0 || lang.validWord(code, w);
}

function editPairs(base, final, fixes, picks = []) {
  const al = marks.align(base, final);
  const words = t => /[\p{L}\p{N}]/u.test(t.w);
  const changed = marks.hunks(al).filter(h => h.del.some(i => words(al.a[i])) || h.ins.some(j => words(al.b[j])));
  if (changed.length === 0 || changed.length > 6) return [];
  const out = [];
  for (const h of changed) {
    const del = h.del.filter(i => words(al.a[i]));
    const ins = h.ins.filter(j => words(al.b[j]));
    if (del.length !== 1 || ins.length !== 1) continue;
    const a = al.a[del[0]];
    const was = a.w.toLowerCase();
    const now = al.b[ins[0]].w.toLowerCase();
    const code = wordCode(now);
    if (was === now || !code || wordCode(was) !== code || now.length > 40) continue;
    const fix = fixes.find(f => f && f.s === a.s && f.e === a.e && typeof f.orig === 'string');
    if (fix) {
      const orig = fix.orig.toLowerCase();
      if (wordCode(orig) !== code) continue;
      if (orig === now) out.push({ from: orig, to: orig });
      else if (known(code, now) && distance(orig, now) <= 2) out.push({ from: orig, to: now });
      continue;
    }
    const pick = picks.find(p => p && p.s === a.s && p.e === a.e && Array.isArray(p.alts));
    if (pick) {
      const from = String(pick.from || '').toLowerCase();
      if (from !== now && wordCode(from) === code && pick.alts.some(x => String(x).toLowerCase() === now)) out.push({ from, to: now });
      continue;
    }
    if (fixes.some(f => f && f.s < a.e && a.s < f.e)) continue;
    if (was.length >= 3 && !known(code, was) && known(code, now) && distance(was, now) <= 2) out.push({ from: was, to: now });
  }
  return out;
}

function learnEdits(edit, result) {
  if (result === null || !edit || typeof edit.base !== 'string') return;
  remember(editPairs(edit.base, result, Array.isArray(edit.fixes) ? edit.fixes : [], Array.isArray(edit.picks) ? edit.picks : []));
}

function cleanScale(value) {
  return Number.isFinite(value) && value >= 0.8 && value <= 1.25 ? Math.round(value * 20) / 20 : null;
}

function loadUi() {
  const ui = { theme: 'auto', width: 0, scale: 1 };
  try {
    const data = JSON.parse(fs.readFileSync(UI_PATH, 'utf8'));
    if (OLD_THEMES[data.theme]) data.theme = OLD_THEMES[data.theme];
    if (THEMES.includes(data.theme)) ui.theme = data.theme;
    if (typeof data.langs === 'string' && /^[a-z]{2,3}-[a-z]{2,3}$/.test(data.langs)) ui.langs = data.langs;
    if (typeof data.uiLang === 'string' && /^[a-z]{2,3}(-[a-z]{4})?$/.test(data.uiLang)) ui.uiLang = data.uiLang;
    if (Number.isFinite(data.width) && data.width > 0 && data.width < 10000) ui.width = Math.round(data.width);
    if (cleanScale(data.scale) !== null) ui.scale = cleanScale(data.scale);
    return ui;
  } catch {}
  try {
    const value = fs.readFileSync(THEME_PATH, 'utf8').trim();
    if (THEMES.includes(value)) ui.theme = value;
  } catch {}
  return ui;
}

function storeUi(data) {
  try {
    const ui = loadUi();
    if (THEMES.includes(data.theme)) ui.theme = data.theme;
    if (typeof data.langs === 'string' && (data.langs === '' || pairs.files().includes(data.langs))) ui.langs = data.langs;
    if (typeof data.uiLang === 'string' && (data.uiLang === '' || i18n.available().includes(data.uiLang))) ui.uiLang = data.uiLang;
    if (Number.isFinite(data.width) && data.width > 0 && data.width < 10000) ui.width = Math.round(data.width);
    if (cleanScale(data.scale) !== null) ui.scale = cleanScale(data.scale);
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(UI_PATH, JSON.stringify(ui, null, 1));
  } catch (err) {
    log(`could not save window settings: ${err.message}`);
  }
}

function saveUi(done) {
  if (!done) return;
  const lines = done.stderr.split('\n').filter(l => l.startsWith(UI_MARK));
  if (lines.length === 0) return;
  try {
    storeUi(JSON.parse(lines[lines.length - 1].slice(UI_MARK.length)));
  } catch (err) {
    log(`could not save window settings: ${err.message}`);
  }
}

function notify(msg) {
  if (process.platform === 'darwin') {
    spawnSync('osascript', ['-e', `display notification ${JSON.stringify(msg)} with title "KLC"`], { stdio: 'ignore', timeout: 5000 });
  } else if (process.platform === 'win32') {
    const helper = clipboard.helper();
    if (helper) spawn(helper, ['--notify', msg], { stdio: 'ignore', detached: true }).unref();
  } else if (clipboard.has('notify-send')) {
    spawnSync('notify-send', ['-i', 'input-keyboard', 'KLC', msg], { stdio: 'ignore', timeout: 5000 });
  }
}

function distro() {
  try {
    const text = fs.readFileSync('/etc/os-release', 'utf8');
    const get = key => ((text.match(new RegExp(`^${key}=(.*)$`, 'm')) || [])[1] || '').replace(/["']/g, '');
    return `${get('ID')} ${get('ID_LIKE')}`.toLowerCase();
  } catch {
    return '';
  }
}

function packageHint() {
  if (process.platform !== 'linux') return '';
  const id = distro();
  const clip = process.env.WAYLAND_DISPLAY ? 'wl-clipboard' : 'xclip';
  if (/arch|manjaro|endeavouros|cachyos|garuda|artix/.test(id)) return `sudo pacman -S --needed qt6-declarative ${clip}`;
  if (/debian|ubuntu|linuxmint|pop|elementary|zorin|neon|raspbian|kali|deepin/.test(id)) return `sudo apt install qml-qt6 qml6-module-qtquick qml6-module-qtquick-controls qml6-module-qtquick-layouts qml6-module-qtquick-window qml6-module-qtqml-workerscript ${clip}`;
  if (/fedora|rhel|centos|rocky|almalinux|nobara/.test(id)) return `sudo dnf install qt6-qtdeclarative qt6-qtdeclarative-devel ${clip}`;
  if (/suse/.test(id)) return `sudo zypper install qt6-declarative-tools qt6-declarative-imports ${clip}`;
  return T('hint_install_qt', { clip });
}

function qmlRuntime() {
  if (process.env.KLC_QML) return clipboard.which(process.env.KLC_QML);
  const near = process.platform === 'win32' ? ['../qt/bin/klc-ui.exe', 'qt/bin/klc-ui.exe']
    : process.platform === 'darwin' ? ['../qt/bin/klc-ui.app/Contents/MacOS/klc-ui', 'qt/bin/klc-ui.app/Contents/MacOS/klc-ui']
    : ['../qt/bin/qml', 'qt/bin/qml'];
  for (const rel of near) {
    const full = path.resolve(__dirname, rel);
    if (fs.existsSync(full)) return full;
  }
  if (process.platform !== 'linux') return '';
  for (const name of ['qml6', 'qml-qt6']) {
    const found = clipboard.which(name);
    if (found) return found;
  }
  const triplets = ['x86_64-linux-gnu', 'aarch64-linux-gnu', 'arm-linux-gnueabihf', 'riscv64-linux-gnu', 'i386-linux-gnu', 'powerpc64le-linux-gnu'];
  const known = ['/usr/lib/qt6/bin/qml', '/usr/lib64/qt6/bin/qml', '/usr/libexec/qt6/qml'].concat(triplets.map(t => `/usr/lib/${t}/qt6/bin/qml`));
  return known.find(p => fs.existsSync(p)) || '';
}


function autoName(res) {
  const nat = pair.short(pair.native());
  if (res.stats['ru>en'] > 0 && res.stats['en>ru'] > 0) return `EN ⇄ ${nat}`;
  return res.dir === 'en>ru' ? `EN → ${nat}` : `${nat} → EN`;
}

function checkedList(apostrophes) {
  const code = pair.native();
  const cased = pair.cased();
  const items = pair.spell() ? [T('checked_spelling'), apostrophes && T('checked_apostrophes'), cased && T('checked_capitals'), code === 'ru' && T('checked_commas')].filter(Boolean) : [];
  return items.length ? i18n.list(items) : '';
}

function fixText(text) {
  const accented = latin.restores() ? latin.accents(text) : { out: text, changes: [] };
  const spelled = speller.check(accented.out);
  const spaced = spacing.check(spelled.out);
  const grammatical = grammar.check(spaced.out, { capitals: false });
  const punctuated = pair.native() === 'ru' ? commas.check(grammatical.out) : { out: grammatical.out, count: 0 };
  const names = [
    accented.changes.length && T('fix_accents'),
    spelled.changes.length && T('fix_spelling'),
    spaced.count && T('fix_spaces'),
    grammatical.apostrophes && T('fix_apostrophes'),
    grammatical.capitals && T('fix_capitals'),
    punctuated.count && T('fix_commas'),
  ].filter(Boolean);
  if (!names.length && punctuated.out !== text) names.push(T('fix_other'));
  return { out: punctuated.out, names, changes: accented.changes.concat(spelled.changes) };
}

function sharedStart(a, b) {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

function unique(list) {
  return list.filter((x, i) => list.indexOf(x) === i);
}

function swapCase(text) {
  return text.replace(/\p{L}/gu, c => {
    const low = c.toLowerCase();
    return c === low ? c.toUpperCase() : low;
  });
}

function capsLevel(text) {
  const letters = text.match(/\p{L}/gu) || [];
  if (letters.length < 4) return 0;
  const upper = letters.filter(c => c !== c.toLowerCase()).length;
  if (upper / letters.length < 0.6) return 0;
  const words = text.match(/\p{L}{2,}/gu) || [];
  const inverted = words.filter(w => /^\p{Ll}\p{Lu}+$/u.test(w)).length;
  return inverted >= Math.max(1, words.length * 0.3) ? 2 : 1;
}

function variants(text) {
  const caps = capsLevel(text);
  const flipped = caps ? swapCase(text) : '';
  const auto = smartConvert(caps === 2 ? flipped : text);
  const autoLabel = caps === 2 && !auto.changed ? T('row_caps_fixed') : T(caps === 2 ? 'row_auto_caps' : 'row_auto', { dir: autoName(auto) });
  const rows = [{ id: 'orig', label: T('row_original'), text, marks: [] }];
  const seen = new Set([text]);
  const add = (id, label, out) => {
    if (seen.has(out)) return false;
    seen.add(out);
    rows.push({ id, label, text: out, marks: [] });
    return true;
  };
  let note = '';
  let changes = [];
  const short = text.length <= MAX_FIX_CHARS;
  const mixed = auto.stats['ru>en'] > 0 && auto.stats['en>ru'] > 0;
  add('auto', mixed ? T('row_both_layouts', { label: autoLabel }) : autoLabel, auto.out);
  const shifted = caps === 2 || auto.changed;
  if (short) {
    const fixed = fixText(auto.out);
    changes = fixed.changes;
    if (fixed.names.length) add('fix', shifted ? T('row_plus', { label: autoLabel, list: i18n.list(fixed.names) }) : T('row_fixes', { list: i18n.list(fixed.names) }), fixed.out);
    if (caps === 1) {
      const other = smartConvert(flipped);
      add('caps', other.changed ? T('row_auto_caps', { dir: autoName(other) }) : T('row_no_caps'), fixText(other.out).out);
    }
    if (caps === 2) {
      const plain = smartConvert(text);
      add('plain', plain.changed ? T('row_auto_ignore_caps', { dir: autoName(plain) }) : T('row_as_is_ignore_caps'), plain.out);
    }
    const nat = pair.short(pair.native());
    add('translit', T('row_translit', { lang: nat }), translit.convert(text));
    for (const [dir, label] of [['en>ru', `EN → ${nat}`], ['ru>en', `${nat} → EN`]]) {
      if (caps !== 2 && auto.changed && !mixed && auto.dir === dir) continue;
      add(dir, label, smartConvert(text, { mode: dir }).out);
    }
  } else {
    note = T(pair.native() === 'ru' ? 'note_long_commas' : 'note_long', { n: i18n.num(MAX_FIX_CHARS) });
    if (caps) add('caps', caps === 2 ? T('row_ignore_caps') : T('row_with_caps'), smartConvert(caps === 2 ? text : flipped).out);
    add('translit', T('row_translit', { lang: pair.short(pair.native()) }), translit.convert(text));
  }

  let main = rows.find(r => r.id === 'fix') || rows.find(r => r.id === 'auto') || null;
  const picks = short ? speller.flag((main || rows[0]).text) : [];
  if (short && latin.restores()) {
    const own = latin.accents((main || rows[0]).text).picks;
    for (let i = picks.length - 1; i >= 0; i--) if (own.some(p => picks[i].index < p.index + p.from.length && p.index < picks[i].index + picks[i].from.length)) picks.splice(i, 1);
    picks.push(...own);
    picks.sort((a, b) => a.index - b.index);
  }
  const starts = short ? grammar.sentenceStarts((main || rows[0]).text) : [];
  if ((picks.length > 0 || starts.length > 0) && !main) {
    main = rows[0];
    if (picks.length > 0) main.label = T('row_original_picks');
  }
  const final = (main || rows[0]).text;
  if (main !== rows[0] && (final !== text || picks.length > 0)) rows[0].marks = marks.badMarks(auto.out.length === text.length ? auto.out : text, final, picks);
  let capCount = 0;
  if (main) {
    if (main.id === 'fix') {
      const exact = new Map(changes.map(c => [c.to.toLowerCase(), c]));
      const parts = (s, w) => s.toLowerCase().split(/\s+/).includes(w.toLowerCase());
      main.marks = marks.changeMarks(auto.out, main.text, (now, orig) => {
        const hit = exact.get(now.toLowerCase());
        if (hit) return hit;
        const part = changes.find(c => parts(c.from, orig) && parts(c.to, now));
        return part ? { why: part.why } : null;
      });
    }
    for (const p of picks) {
      const end = p.index + p.from.length;
      if (main.marks.some(m => m.s < end && p.index < m.e)) continue;
      main.marks.push({ s: p.index, e: end, k: 'pick', orig: p.from, from: p.from, def: p.from, why: p.why, alts: unique([p.from].concat(p.options)) });
    }
    for (const st of starts) {
      const end = st.index + st.word.length;
      const hit = main.marks.find(m => m.orig && m.s <= st.index && st.index < m.e);
      capCount++;
      if (hit) {
        hit.cap = true;
        continue;
      }
      if (main.marks.some(m => m.s < end && st.index < m.e)) continue;
      const up = st.word[0].toUpperCase() + st.word.slice(1);
      main.marks.push({ s: st.index, e: end, k: 'pick', capOnly: true, orig: st.word, from: st.word, def: st.word, why: T('why_sentence_start'), alts: [st.word, up] });
    }
    main.marks.sort((a, b) => a.s - b.s);
  }
  if (picks.length > 0) {
    note = T('note_picks');
  } else if (short && !rows.some(r => r.id === 'fix')) {
    const done = auto.changed ? T('note_layout_clean') : T('note_nothing');
    note = capCount > 0
      ? T('note_sentence_start', { done })
      : !checkedList(true) ? (auto.changed ? T('note_layout') : T('note_nothing'))
      : auto.changed ? T('note_layout_checked', { list: checkedList(false) }) : T('note_checked', { list: checkedList(true) });
  }
  if (caps === 2) {
    const clean = picks.length === 0 && capCount === 0 && !rows.some(r => r.id === 'fix');
    note = clean ? T('note_caps_clean') : T('note_caps', { note }).trim();
  }
  let first = Math.max(0, rows.findIndex(r => r === main));
  const tr = pair.get().translit;
  if (tr && auto.dir === 'en>ru' && rows[first] && rows[first].id !== 'orig') {
    const latin = { id: 'translit', label: T('row_latin', { label: rows[first].label }), text: transliterate(rows[first].text, tr.map), marks: [] };
    if (!rows.some(r => r.text === latin.text)) {
      rows.splice(first + 1, 0, latin);
      const latinHints = /[лнЛН][јЈ]|[дД][жЖ]/.test(rows[first].text) || /[šđčćžŠĐČĆŽ]/.test(text);
      if (latinHints && !/[qwxQWX]/.test(text)) first++;
    }
  }
  return { rows, first, note };
}

function transliterate(text, map) {
  const chars = [...text];
  return chars.map((ch, i) => {
    const low = ch.toLowerCase();
    const to = map[low];
    if (to === undefined) return ch;
    if (ch === low) return to;
    const near = [chars[i - 1], chars[i + 1]].some(c => c && /\p{Lu}/u.test(c));
    return near ? to.toUpperCase() : to[0].toUpperCase() + to.slice(1);
  }).join('');
}

function prepare(raw) {
  return raw.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '');
}

function typedWrong(src, t, at, word, code, memo) {
  if (!src || !/^\p{L}+$/u.test(word) || /[A-Za-z]/.test(word)) return '';
  let latin = '';
  try {
    latin = layouts.convert(word, code, 'en');
  } catch {
    return '';
  }
  if (!/[A-Za-z]/.test(latin) || /[^\x21-\x7e]/.test(latin)) return '';
  const fold = x => x.toUpperCase().toLowerCase();
  const put = (map, key, item) => {
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(item);
  };
  if (!memo.runs) {
    memo.runs = new Map();
    for (const m of t.matchAll(/(?<!\p{L})\p{L}+(?=[,?])/gu)) put(memo.runs, fold(m[0]), { w: m[0], end: m.index + m[0].length });
    memo.starts = new Map();
    for (const m of src.matchAll(/(?<![\p{L}\[\];',.`<>{}:"~])[\x21-\x7e\u212a\u017f]/gu)) {
      put(memo.starts, fold(m[0]), m.index);
      put(memo.starts, fold(m[0]) + fold(src[m.index + 1] || ''), m.index);
    }
  }
  if (!memo.words.has(word)) {
    const same = new RegExp(`^${word}$`, 'iu');
    memo.words.set(word, (memo.runs.get(fold(word)) || []).filter(r => same.test(r.w)).map(r => r.end));
  }
  if (!memo.hits.has(latin)) {
    const re = new RegExp(`${latin.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')}([,?])`, 'iuy');
    const hits = [];
    let next = 0;
    for (const p of memo.starts.get(fold(latin[0]) + (latin.length > 1 ? fold(latin[1]) : '')) || []) {
      if (p < next) continue;
      re.lastIndex = p;
      const m = re.exec(src);
      if (!m) continue;
      hits.push(m);
      next = p + m[0].length;
    }
    memo.hits.set(latin, hits);
  }
  const nth = memo.words.get(word).filter(e => e <= at).length - 1;
  const hits = memo.hits.get(latin);
  return nth >= 0 && hits[nth] ? hits[nth][1] : '';
}

function sharedKey(row, src) {
  const code = pair.native();
  let same = false;
  try {
    same = layouts.convert(',', code, 'en') === '?';
  } catch {}
  if (!same) return;
  const t = row.text;
  const covered = new Uint8Array(t.length + 1);
  for (const m of row.marks) covered.fill(1, Math.max(0, m.s), Math.min(t.length, m.e));
  const tail = t.trimEnd().length;
  const memo = { words: new Map(), hits: new Map() };
  const add = [];
  const fixed = [];
  for (const hit of t.matchAll(/(?<!\p{L})(\p{L}+)([,?])(?=(\s*)(\p{L}*))/gu)) {
    const [, word, mark, gap, next] = hit;
    const at = hit.index + word.length;
    if (covered[at]) continue;
    const before = word.match(/\p{L}$/u)[0];
    const latin = /[A-Za-z]/.test(before);
    if (mark === ',' && !latin) {
      const end = at + 1 >= tail;
      const lower = next.toLowerCase();
      const title = gap && /^\p{Lu}/u.test(next) && (next.length === 1 || /\p{Ll}/u.test(next)) && lang.isWord(code, lower) && !speller.isName(code, lower);
      const typed = row.id === 'orig' || !(end || title || (/\n/.test(gap) && next)) ? '' : typedWrong(src, t, at, word, code, memo);
      if (typed && (end || (title && !/\n/.test(gap) && typed === ','))) {
        fixed.push(at);
        continue;
      }
      if ((end || title || (typed && /\n/.test(gap) && next)) && /\p{Ll}/u.test(word)) add.push({ s: at, e: at + 1, k: 'pick', orig: ',', from: ',', def: ',', why: 'возможно, тут «?»: в другой раскладке он на той же клавише, что и «,»', alts: [',', '?'] });
    }
    if (mark === '?' && latin && gap && /^[a-z]/.test(next) && lang.isWord('en', next)) add.push({ s: at, e: at + 1, k: 'pick', orig: '?', from: '?', def: '?', why: 'возможно, тут «,»: в другой раскладке она на той же клавише, что и «?»', alts: ['?', ','] });
  }
  if (fixed.length) row.text = fixed.reduce((out, at) => `${out.slice(0, at)}?${out.slice(at + 1)}`, t);
  if (!add.length) return;
  row.marks = row.marks.concat(add).sort((x, y) => x.s - y.s);
}

function viewFor(raw) {
  let text = prepare(raw);
  let cut = false;
  if (text.length > MAX_INPUT_CHARS) {
    text = text.slice(0, MAX_INPUT_CHARS);
    cut = true;
  }
  if (!store.ready()) return { rows: [{ id: 'orig', label: T('row_original'), text, marks: [] }], first: 0, note: T('note_no_language'), noLanguage: true };
  if (!pair.hasLetters(text)) return { rows: [], first: 0, note: text.trim() ? T('note_no_letters') : '' };
  const view = variants(text);
  if (cut) view.note = T('note_cut', { n: i18n.num(MAX_INPUT_CHARS), note: view.note }).trim();
  for (const row of view.rows) sharedKey(row, text);
  for (const row of view.rows) for (const m of row.marks) if (m.why) m.why = i18n.why(m.why);
  return view;
}


function appDir() {
  const names = store.list('ui').concat(store.list('fonts').filter(n => n.endsWith('.ttf')));
  if (!names.includes('ui/Main.qml')) throw new Error('no window: ui/Main.qml');
  if (store.uiDir) return store.uiDir;
  const cache = places.cache;
  const dir = path.join(cache, `app-${crypto.createHash('sha1').update(store.sign(names)).digest('hex').slice(0, 12)}`);
  if (fs.existsSync(path.join(dir, 'Main.qml'))) return dir;
  fs.mkdirSync(cache, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(cache, 'tmp-app-'));
  try {
    fs.mkdirSync(path.join(tmp, 'fonts'));
    for (const name of names) fs.writeFileSync(path.join(tmp, name.startsWith('ui/') ? name.slice(3) : name), store.buffer(name));
    try {
      fs.renameSync(tmp, dir);
    } catch (err) {
      if (!fs.existsSync(path.join(dir, 'Main.qml'))) throw err;
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  for (const old of fs.readdirSync(cache)) {
    const full = path.join(cache, old);
    if (full === dir) continue;
    try {
      if (old.startsWith('app-') || old.startsWith('fonts-')) fs.rmSync(full, { recursive: true, force: true });
      else if (old.startsWith('tmp-app-') && Date.now() - fs.statSync(full).mtimeMs > 600000) fs.rmSync(full, { recursive: true, force: true });
    } catch {}
  }
  return dir;
}

function privateDir() {
  const dir = places.run;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') return dir;
  const st = fs.lstatSync(dir);
  if (!st.isDirectory() || st.uid !== process.getuid()) throw new Error(`not our folder ${dir}`);
  if ((st.mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
  return dir;
}

function makeView(raw, url) {
  const view = viewFor(raw);
  view.input = '';
  view.server = '';
  if (view.rows.length === 0) {
    view.input = prepare(raw).slice(0, MAX_INPUT_CHARS);
    view.server = url;
  }
  return view;
}

function agentText() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') return;
  const keys = process.platform === 'win32'
    ? ['agent_launch_failed', 'agent_tip_ok', 'agent_tip_busy', 'agent_hello_title', 'agent_hello', 'agent_busy_title', 'agent_busy', 'agent_open', 'agent_autostart', 'agent_quit']
    : ['agent_launch_failed_mac', 'agent_no_carbon', 'agent_busy_mac', 'agent_running_mac'];
  const slot = process.platform === 'win32' ? '%ls' : '%s';
  const clean = v => (process.platform === 'darwin' ? v.replace(/["\\]/g, "'") : v).replace(/[\r\n\t]/g, ' ');
  const text = keys.map(k => `${k}\t${clean(T(k, { key: '\u0000' })).replace(/%/g, '%%').replace('\u0000', slot)}`).join('\n') + '\n';
  try {
    const file = path.join(places.data, 'agent.txt');
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) return;
    fs.mkdirSync(places.data, { recursive: true });
    fs.writeFileSync(file, text);
  } catch {}
}

function packsView() {
  const cap = text => text.charAt(0).toLocaleUpperCase(i18n.current()) + text.slice(1);
  const list = pairs.codes().map(code => ({ code, id: `${code}-en`, name: cap(String(i18n.name(code))) }));
  list.sort((x, y) => x.name.localeCompare(y.name, i18n.current()));
  return { packs: list, lang: pairs.id(), langChosen: pairs.wanted(), langSystem: pairs.system() };
}

function readJson(req, limit) {
  return new Promise(resolve => {
    const parts = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) req.destroy();
      else parts.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

function relaunch() {
  spawn(process.execPath, [__filename], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
}

function serve(box) {
  const token = crypto.randomBytes(16).toString('hex');
  const send = (res, view) => {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(view));
  };
  const fail = (res, err) => {
    log(`check failed: ${err && err.stack ? err.stack : err}`);
    res.writeHead(500).end();
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === `/${token}/view`) {
      if (box.view) send(res, box.view);
      else box.waiting.push(res);
      return;
    }
    if (req.method === 'POST' && url.pathname === `/${token}/replace`) {
      res.writeHead(204).end();
      if (box.me) box.me.stop();
      return;
    }
    if (req.method === 'POST' && url.pathname === `/${token}/languages`) {
      readJson(req, 4096).then(data => {
        const patch = {};
        if (data && typeof data.langs === 'string') {
          if (data.langs && !pairs.files().includes(data.langs)) {
            res.writeHead(400).end();
            return;
          }
          patch.langs = data.langs;
        }
        if (data && typeof data.uiLang === 'string') patch.uiLang = data.uiLang === '' || i18n.available().includes(data.uiLang) ? data.uiLang : '';
        res.writeHead(204).end();
        if (!Object.keys(patch).length) return;
        if ('uiLang' in patch && !('langs' in patch) && !pairs.settings().langs && pairs.id()) patch.langs = pairs.id();
        storeUi(patch);
        log(`languages: ${JSON.stringify(patch)}`);
        relaunch();
      });
      return;
    }
    if (url.pathname === `/${token}/update`) {
      if (req.method === 'POST') updates.install();
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(updates.view()));
      return;
    }
    if (req.method === 'POST' && url.pathname === `/${token}/update-check`) {
      updates.check().then(r => {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ...(r || {}), update: updates.view() }));
      });
      return;
    }
    if (req.method === 'POST' && (url.pathname === `/${token}/ui` || url.pathname === `/${token}/done`)) {
      const last = url.pathname.endsWith('/done');
      const parts = [];
      let size = 0;
      req.on('data', chunk => {
        size += chunk.length;
        if (size > (last ? MAX_INPUT_CHARS * 8 : 4096)) req.destroy();
        else parts.push(chunk);
      });
      req.on('end', () => {
        try {
          const data = JSON.parse(Buffer.concat(parts).toString('utf8'));
          if (last) {
            box.done = data && typeof data === 'object' ? data : {};
            if (box.done.ui) storeUi(box.done.ui);
          } else {
            storeUi(data);
          }
        } catch {}
        res.writeHead(204).end();
      });
      return;
    }
    if (req.method !== 'POST' || url.pathname !== `/${token}/fix`) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_INPUT_CHARS * 4) req.destroy();
      else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        send(res, viewFor(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        fail(res, err);
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      box.url = `http://127.0.0.1:${server.address().port}/${token}`;
      resolve(server);
    });
  });
}

function windowEnv() {
  const env = { ...process.env, QT_QUICK_CONTROLS_STYLE: 'Basic', QT_MESSAGE_PATTERN: '%{message}', QT_FORCE_STDERR_LOGGING: '1', QML_XHR_ALLOW_FILE_READ: '1' };
  if (APPIMAGE) {
    for (const k of ['QT_PLUGIN_PATH', 'QML_IMPORT_PATH', 'QML2_IMPORT_PATH', 'QT_QPA_PLATFORMTHEME', 'QT_STYLE_OVERRIDE']) delete env[k];
    env.LD_LIBRARY_PATH = [path.join(process.env.APPDIR, 'qt', 'lib'), process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
    env.QT_QPA_PLATFORMTHEME = 'gtk3';
  }
  if (process.platform === 'linux') {
    const off = (process.env.QT_WAYLAND_DISABLED_INTERFACES || '').split(',').filter(Boolean);
    if (!off.includes('xdg_toplevel_icon_manager_v1')) off.push('xdg_toplevel_icon_manager_v1');
    env.QT_WAYLAND_DISABLED_INTERFACES = off.join(',');
  }
  return env;
}

function openWindow(dir, session) {
  return new Promise(resolve => {
    const child = spawn(qmlRuntime(), [path.join(dir, 'Main.qml'), '--', session], {
      env: windowEnv(),
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: process.platform !== 'win32',
    });
    const parts = [];
    child.stderr.on('data', chunk => {
      parts.push(chunk);
      if (process.env.KLC_DEBUG) fs.appendFileSync(process.env.KLC_DEBUG, chunk);
    });
    child.on('error', err => {
      notify(T('notify_window_failed'));
      log(`window (${qmlRuntime() || 'qml'}) did not start: ${err.message}`);
      resolve(null);
    });
    child.on('close', (status, signal) => {
      const stderr = Buffer.concat(parts).toString('utf8');
      if (signal) {
        resolve({ status: 0, stderr });
        return;
      }
      if (status !== 0 && status !== PICK_EXIT) {
        notify(T('notify_window_failed'));
        log(`window exited with code ${status}: ${stderr.slice(0, 300)}`);
        resolve(null);
        return;
      }
      resolve({ status, stderr });
    });
    openWindow.child = child;
  });
}

function outcome(done, report) {
  if (report) {
    return {
      result: typeof report.result === 'string' && report.result.length ? report.result : null,
      learn: Array.isArray(report.learn) ? report.learn : [],
      edit: report.edit && typeof report.edit === 'object' ? report.edit : null,
    };
  }
  saveUi(done);
  const result = marked(done, RESULT_MARK);
  const learn = marked(done, LEARN_MARK);
  return { result: typeof result === 'string' && result.length ? result : null, learn: Array.isArray(learn) ? learn : [], edit: marked(done, EDIT_MARK) };
}

function procArgs(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0');
  } catch {
    return [];
  }
}

function procParent(pid) {
  try {
    return Number(fs.readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[1]);
  } catch {
    return 0;
  }
}

function replaceOld(url) {
  if (typeof url !== 'string' || !url.startsWith('http://127.0.0.1:')) return;
  try {
    const req = http.request(`${url}/replace`, { method: 'POST', timeout: 1500 });
    req.on('error', () => {});
    req.on('timeout', () => req.destroy());
    req.end();
  } catch {}
}

function instance(url) {
  const dir = privateDir();
  const file = path.join(dir, 'instance.json');
  const winFile = pid => path.join(dir, `window-${pid}`);
  const read = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return {};
    }
  };
  const owner = () => read().pid || 0;
  fs.rmSync(path.join(dir, 'state.json'), { force: true });
  const old = read();
  const prev = old.pid || 0;
  fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify({ pid: process.pid, url }), { mode: 0o600 });
  fs.renameSync(`${file}.${process.pid}`, file);
  if (prev && prev !== process.pid) replaceOld(old.url);
  const args = process.platform === 'linux' ? procArgs(prev) : [];
  if (Number.isInteger(prev) && prev > 0 && prev !== process.pid && args.some(a => a.endsWith('klc.js')) && !args.some(a => a.startsWith('--'))) {
    try {
      const qml = Number(fs.readFileSync(winFile(prev), 'utf8'));
      if (qml > 0 && procParent(qml) === prev) process.kill(qml, 'SIGTERM');
    } catch {}
    try {
      process.kill(prev, 'SIGTERM');
    } catch {}
  }
  const me = { replaced: false, child: null };
  const stop = () => {
    me.replaced = true;
    if (me.child && me.child.exitCode === null && me.child.signalCode === null) me.child.kill('SIGTERM');
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const timer = setInterval(() => {
    const now = owner();
    if (now && now !== process.pid) stop();
  }, 400);
  timer.unref();
  me.stop = stop;
  me.watch = child => {
    me.child = child;
    if (child.pid) fs.writeFileSync(winFile(process.pid), String(child.pid), { mode: 0o600 });
    if (me.replaced) stop();
  };
  me.release = () => {
    clearInterval(timer);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    fs.rmSync(winFile(process.pid), { force: true });
    if (owner() === process.pid) fs.rmSync(file, { force: true });
  };
  return me;
}

function desktopQuote(arg) {
  const safe = arg.replace(/%/g, '%%');
  return /^[\w/.+@,:=-]+$/.test(safe) ? safe : `"${safe.replace(/(["`$\\])/g, '\\\\$1')}"`;
}

const APP_ID = 'klc.qml';
const HOTKEY_FILE = 'klc-hotkey.desktop';
const OLD_COMPONENTS = ['klc.qml.desktop', 'klc.desktop'];
const BIND_ACTION = 'fix';
const KDE_APP = 'klc.qml.desktop';
const BIND_NAME = () => T('setup_bind_name');
const META_C = 0x10000043;
const SETUP_PATH = path.join(LOG_DIR, 'setup.json');

function dataHome() {
  return process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
}

function configHome() {
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
}

function shellQuote(arg) {
  return /^[\w/.+@,:=-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

function launchArgs() {
  if (APPIMAGE) return [APPIMAGE];
  const script = path.join(__dirname, 'klc.js');
  if (process.platform === 'linux' && __dirname === '/usr/lib/klc' && fs.existsSync('/usr/bin/klc')) return ['/usr/bin/klc'];
  return [process.execPath, script];
}

function sh(cmd, args, input) {
  if (!clipboard.has(cmd)) return null;
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  return res.status === 0 ? res.stdout : null;
}

function writeIfChanged(file, text) {
  try {
    if (fs.readFileSync(file, 'utf8') === text) return false;
  } catch {}
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return true;
}

function linuxDesktop() {
  const env = process.env;
  const d = `${env.XDG_CURRENT_DESKTOP || ''}:${env.XDG_SESSION_DESKTOP || ''}:${env.DESKTOP_SESSION || ''}`.toLowerCase();
  if (env.KDE_FULL_SESSION || /kde|plasma/.test(d)) return 'kde';
  if (/cinnamon/.test(d)) return 'cinnamon';
  if (/mate/.test(d)) return 'mate';
  if (/xfce/.test(d)) return 'xfce';
  if (/lxqt/.test(d)) return 'lxqt';
  if (/cosmic/.test(d)) return 'cosmic';
  if (/gnome|unity|ubuntu|budgie|pantheon|zorin|pop/.test(d)) return 'gnome';
  if (env.HYPRLAND_INSTANCE_SIGNATURE || /hyprland/.test(d)) return 'hyprland';
  if (env.SWAYSOCK || /sway/.test(d)) return 'sway';
  if (env.I3SOCK || /(^|:)i3/.test(d)) return 'i3';
  if (env.NIRI_SOCKET || /niri/.test(d)) return 'niri';
  return 'other';
}

function kga(method, sig, args) {
  if (!clipboard.has('busctl')) return null;
  const res = spawnSync('busctl', ['--user', '--json=short', `--auto-start=${linuxDesktop() === 'kde' ? 'yes' : 'no'}`, '--', 'call', 'org.kde.kglobalaccel', '/kglobalaccel', 'org.kde.KGlobalAccel', method].concat(sig ? [sig].concat(args.map(String)) : []), { encoding: 'utf8', timeout: 8000 });
  if (res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout).data;
  } catch {
    return [];
  }
}

function keysOf(component, action) {
  const data = kga('shortcutKeys', 'as', [4, component, action, '', '']);
  return data && Array.isArray(data[0]) ? data[0].map(st => (Array.isArray(st[0]) ? st[0][0] : st[0])).filter(k => Number.isInteger(k) && k !== 0) : [];
}

function keyName(key) {
  const mods = [[0x10000000, 'Meta'], [0x04000000, 'Ctrl'], [0x08000000, 'Alt'], [0x02000000, 'Shift']].filter(([bit]) => key & bit).map(m => m[1]);
  const code = key & 0x01ffffff;
  const named = { 0x01000000: 'Esc', 0x01000001: 'Tab', 0x01000003: 'Backspace', 0x01000004: 'Return', 0x01000005: 'Enter', 0x01000006: 'Ins', 0x01000007: 'Del', 0x01000009: 'Print', 0x01000010: 'Home', 0x01000011: 'End', 0x01000012: 'Left', 0x01000013: 'Up', 0x01000014: 'Right', 0x01000015: 'Down', 0x01000016: 'PgUp', 0x01000017: 'PgDown', 0x20: 'Space' };
  let name = named[code];
  if (!name && code >= 0x01000030 && code <= 0x01000052) name = `F${code - 0x0100002f}`;
  if (!name && code > 0x20 && code < 0x7f) name = String.fromCharCode(code);
  return mods.concat(name || `0x${code.toString(16)}`).join('+');
}

function iniSection(text, name) {
  const at = text.indexOf(`[${name}]`);
  return at < 0 ? '' : text.slice(at).split(/\n(?=\[)/)[0];
}

function kdeOwnBindings(mine) {
  const found = [];
  for (const dir of [path.join(dataHome(), 'applications'), path.join(dataHome(), 'kglobalaccel')]) {
    let files = [];
    try {
      files = fs.readdirSync(dir).filter(f => f.endsWith('.desktop') && !mine.includes(f));
    } catch {}
    for (const f of files) {
      let text = '';
      try {
        text = fs.readFileSync(path.join(dir, f), 'utf8');
      } catch {
        continue;
      }
      if (!((text.match(/^Exec=(.*)$/m) || [])[1] || '').includes('klc.js')) continue;
      const keys = keysOf(f, '_launch').map(keyName);
      if (keys.length) found.push(`${keys.join(' / ')} (${f})`);
    }
  }
  return found;
}

function kdeRemovedByUser() {
  try {
    const conf = fs.readFileSync(path.join(configHome(), 'kglobalshortcutsrc'), 'utf8');
    return [[KDE_APP, '_launch'], [HOTKEY_FILE, BIND_ACTION], [OLD_COMPONENTS[0], BIND_ACTION]].some(([c, a]) => [`services][${c}`, c].some(g => new RegExp(`^${a}=none\\b`, 'm').test(iniSection(conf, g))));
  } catch {
    return false;
  }
}

function kdeForget(component) {
  const found = kga('getComponent', 's', [component]);
  if (!found || !found[0]) return;
  spawnSync('busctl', ['--user', '--auto-start=no', '--', 'call', 'org.kde.kglobalaccel', String(found[0]), 'org.kde.kglobalaccel.Component', 'cleanUp'], { stdio: 'ignore', timeout: 8000 });
}

function kdeSetup() {
  if (kga('allMainComponents', '', []) === null) return { ok: false, text: T('setup_kde_unreachable'), manual: true };
  const mine = [KDE_APP, HOTKEY_FILE, 'klc.desktop'];
  const others = kdeOwnBindings(mine);
  const busy = () => (kga('globalShortcutsByKey', '(ai)(i)', [4, META_C, 0, 0, 0, 0]) || [[]])[0].filter(x => !mine.includes(x[2]));
  const old = keysOf(HOTKEY_FILE, BIND_ACTION).concat(keysOf('klc.desktop', '_launch'));
  fs.rmSync(path.join(dataHome(), 'kglobalaccel', HOTKEY_FILE), { force: true });
  kdeForget(HOTKEY_FILE);
  for (const [comp, action] of [[HOTKEY_FILE, BIND_ACTION], [HOTKEY_FILE, '_launch'], ['klc.desktop', '_launch']]) {
    if (keysOf(comp, action).length || kga('getComponent', 's', [comp]) !== null) kga('unregister', 'ss', [comp, action]);
  }
  const where = T('setup_where_kde', { name: BIND_NAME() });
  const wait = () => {
    for (let i = 0; i < 25 && !keysOf(KDE_APP, '_launch').length; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    return keysOf(KDE_APP, '_launch');
  };
  if (kdeRemovedByUser()) return { ok: true, text: T('setup_removed_where', { where }) };
  if (others.length) return { ok: true, text: T('setup_own_kde', { keys: others.join(', '), name: BIND_NAME() }) };
  let now = keysOf(KDE_APP, '_launch');
  if (!now.length && process.env.KDE_SESSION_VERSION !== '5') {
    const tool = ['kbuildsycoca6', 'kbuildsycoca5'].find(t => clipboard.has(t));
    if (tool) spawnSync(tool, [], { stdio: 'ignore', timeout: 60000 });
    now = wait();
  }
  if (!now.length && process.env.KDE_SESSION_VERSION === '5' && !busy().length) {
    const key = old[0] || META_C;
    for (let i = 0; i < 20 && kga('getComponent', 's', [KDE_APP]) === null; i++) {
      kga('doRegister', 'as', [4, KDE_APP, '_launch', 'KLC', BIND_NAME()]);
      if (kga('getComponent', 's', [KDE_APP]) !== null) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    }
    kga('setShortcutKeys', 'asa(ai)u', [4, KDE_APP, '_launch', 'KLC', BIND_NAME(), 1, 4, key, 0, 0, 0, 6]);
    now = keysOf(KDE_APP, '_launch');
  }
  if (now.length) {
    if (now[0] === META_C) return { ok: true, fresh: true, key: 'Meta+C', text: T('setup_set', { key: 'Meta+C', name: BIND_NAME(), where }) };
    return { ok: true, key: keyName(now[0]), text: T('setup_kept', { key: keyName(now[0]), name: BIND_NAME() }) };
  }
  const taken = busy();
  if (taken.length) return { ok: false, text: T('setup_busy', { key: 'Meta+C', list: taken.map(x => `«${x[3] || x[2]}: ${x[1] || x[0]}»`).join(', '), where }), busy: true };
  return { ok: false, text: T('setup_kde_refused', { key: 'Meta+C' }), manual: true, where };
}

function gvString(text) {
  return `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function gvStrings(text) {
  const out = [];
  if (!text) return out;
  const re = /'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text))) out.push((m[1] !== undefined ? m[1] : m[2]).replace(/\\(.)/g, '$1'));
  return out;
}

function prettyAccel(text) {
  const names = { super: 'Super', mod4: 'Super', primary: 'Ctrl', control: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', mod1: 'Alt', shift: 'Shift', meta: 'Meta', hyper: 'Hyper' };
  const mods = (text.match(/<[^>]+>/g) || []).map(m => names[m.slice(1, -1).toLowerCase()] || m.slice(1, -1));
  const key = text.replace(/<[^>]+>/g, '');
  if (!key) return text;
  return [...new Set(mods)].concat(key.length === 1 ? key.toUpperCase() : key).join('+');
}

function accel(text) {
  const mods = (text.match(/<[^>]+>/g) || []).map(m => {
    const v = m.slice(1, -1).toLowerCase();
    return v === 'mod4' ? 'super' : v === 'primary' || v === 'ctrl' ? 'control' : v;
  });
  const key = text.replace(/<[^>]+>/g, '').toLowerCase();
  return key ? `${[...new Set(mods)].sort().map(v => `<${v}>`).join('')}${key}` : '';
}

const gsettings = {
  schemas: null,
  has(schema) {
    if (!this.schemas) this.schemas = new Set(((sh('gsettings', ['list-schemas']) || '') + (sh('gsettings', ['list-relocatable-schemas']) || '')).split('\n').map(s => s.trim()).filter(Boolean));
    return this.schemas.has(schema);
  },
  get(schema, key, where) {
    const out = sh('gsettings', ['get', where ? `${schema}:${where}` : schema, key]);
    return out === null ? null : out.trim();
  },
  set(schema, key, value, where) {
    return sh('gsettings', ['set', where ? `${schema}:${where}` : schema, key, value]) !== null;
  },
  reset(schema, key, where) {
    return sh('gsettings', ['reset', where ? `${schema}:${where}` : schema, key]) !== null;
  },
  taken(schemas, binding) {
    const want = accel(binding);
    const owners = [];
    for (const schema of schemas) {
      if (!this.has(schema)) continue;
      for (const line of (sh('gsettings', ['list-recursively', schema]) || '').split('\n')) {
        const m = line.match(/^(\S+)\s+(\S+)\s+(.*)$/);
        if (m && gvStrings(m[3]).some(v => accel(v) === want)) owners.push(`${m[1]} ${m[2]}`);
      }
    }
    return owners;
  },
};

const GNOME_MK = 'org.gnome.settings-daemon.plugins.media-keys';
const GNOME_BASE = '/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/';
const CINNAMON_KB = 'org.cinnamon.desktop.keybindings';
const CINNAMON_BASE = '/org/cinnamon/desktop/keybindings/custom-keybindings/';
const MATE_KB = 'org.mate.control-center.keybinding';
const MATE_BASE = '/org/mate/desktop/keybindings/';

function customSetup(kind) {
  const cmd = launchArgs().map(shellQuote).join(' ');
  const gnome = kind === 'gnome';
  const cinnamon = kind === 'cinnamon';
  const schema = gnome ? `${GNOME_MK}.custom-keybinding` : cinnamon ? `${CINNAMON_KB}.custom-keybinding` : MATE_KB;
  if (!clipboard.has('gsettings') || !gsettings.has(schema)) return { ok: false, text: T('setup_no_gsettings'), manual: true };
  const base = gnome ? GNOME_BASE : cinnamon ? CINNAMON_BASE : MATE_BASE;
  let ids;
  if (gnome) ids = gvStrings(gsettings.get(GNOME_MK, 'custom-keybindings')).map(p => p.slice(base.length).replace(/\/$/, ''));
  else if (cinnamon) ids = gvStrings(gsettings.get(CINNAMON_KB, 'custom-list'));
  else ids = (sh('dconf', ['list', base]) || '').split('\n').filter(l => l.endsWith('/')).map(l => l.slice(0, -1));
  const action = gnome || cinnamon ? 'command' : 'action';
  const entries = ids.map(id => {
    const where = `${base}${id}/`;
    const binding = gsettings.get(schema, 'binding', where) || '';
    return { id, where, name: gvStrings(gsettings.get(schema, 'name', where))[0] || '', command: gvStrings(gsettings.get(schema, action, where))[0] || '', binding: gvStrings(binding) };
  });
  const own = entries.filter(e => e.id !== 'klc' && /klc\.js|\/usr\/bin\/klc\b/.test(e.command) && e.binding.some(Boolean));
  const ours = entries.find(e => e.id === 'klc');
  const binding = kind === 'mate' ? '<Mod4>c' : '<Super>c';
  if (ours && !ours.binding.some(Boolean)) return { ok: true, text: T('setup_removed') };
  if (ours && ours.binding.some(Boolean)) {
    if (ours.command !== cmd) gsettings.set(schema, action, gvString(cmd), ours.where);
    return { ok: true, key: prettyAccel(ours.binding.find(Boolean)), text: T('setup_kept', { key: prettyAccel(ours.binding.find(Boolean)), name: BIND_NAME() }) };
  }
  if (own.length) return { ok: true, text: T('setup_own', { keys: own.map(e => `${e.binding.filter(Boolean).map(prettyAccel).join(', ')} (${e.name || e.id})`).join('; '), key: 'Super+C' }) };
  const schemas = gnome
    ? ['org.gnome.desktop.wm.keybindings', 'org.gnome.shell.keybindings', 'org.gnome.mutter.keybindings', 'org.gnome.mutter.wayland.keybindings', GNOME_MK]
    : cinnamon
      ? [CINNAMON_KB, `${CINNAMON_KB}.wm`, `${CINNAMON_KB}.media-keys`, 'org.cinnamon.muffin.keybindings']
      : ['org.mate.Marco.global-keybindings', 'org.mate.Marco.window-keybindings', 'org.mate.SettingsDaemon.plugins.media-keys'];
  const busy = gsettings.taken(schemas, binding).concat(entries.filter(e => e.id !== 'klc' && e.binding.some(b => accel(b) === accel(binding))).map(e => T('setup_own_key', { name: e.name || e.id })));
  const where = T(gnome ? 'setup_where_gnome' : cinnamon ? 'setup_where_cinnamon' : 'setup_where_mate');
  if (busy.length) return { ok: false, busy: true, text: T('setup_busy_cmd', { key: 'Super+C', list: busy.slice(0, 3).join(', '), where, cmd }) };
  const at = `${base}klc/`;
  gsettings.set(schema, 'name', gvString(BIND_NAME()), at);
  gsettings.set(schema, action, gvString(cmd), at);
  gsettings.set(schema, 'binding', cinnamon ? `[${gvString(binding)}]` : gvString(binding), at);
  if (gnome && !ids.includes('klc')) gsettings.set(GNOME_MK, 'custom-keybindings', `[${ids.map(id => gvString(`${base}${id}/`)).concat(gvString(at)).join(', ')}]`);
  if (cinnamon && !ids.includes('klc')) gsettings.set(CINNAMON_KB, 'custom-list', `[${ids.concat('klc').map(gvString).join(', ')}]`);
  const check = gvStrings(gsettings.get(schema, 'binding', at));
  if (accel(check[0] || '') !== accel(binding)) return { ok: false, text: T('setup_write_failed'), manual: true, where };
  return { ok: true, fresh: true, key: 'Super+C', text: T('setup_set', { key: 'Super+C', name: BIND_NAME(), where }) };
}

function xfceSetup() {
  if (!clipboard.has('xfconf-query')) return { ok: false, text: T('setup_no_tool', { tool: 'xfconf-query' }), manual: true };
  const cmd = launchArgs().map(shellQuote).join(' ');
  const xq = args => sh('xfconf-query', ['-c', 'xfce4-keyboard-shortcuts'].concat(args));
  const props = (xq(['-l']) || '').split('\n').map(l => l.trim()).filter(Boolean);
  const mine = '/commands/custom/<Super>c';
  const ownProps = props.filter(p => p.startsWith('/commands/custom/') && p !== mine && /klc\.js|\/usr\/bin\/klc\b/.test(xq(['-p', p]) || ''));
  if (props.includes(mine)) {
    const value = (xq(['-p', mine]) || '').trim();
    if (/klc\.js|\/usr\/bin\/klc\b/.test(value)) {
      if (value !== cmd) xq(['-p', mine, '-s', cmd]);
      return { ok: true, key: 'Super+C', text: T('setup_kept', { key: 'Super+C', name: 'KLC' }) };
    }
  }
  if (ownProps.length) return { ok: true, text: T('setup_own', { keys: ownProps.map(p => prettyAccel(p.slice('/commands/custom/'.length))).join(', '), key: 'Super+C' }) };
  const busy = props.filter(p => (p.startsWith('/commands/custom/') || p.startsWith('/xfwm4/custom/')) && accel(p.slice(p.lastIndexOf('/') + 1)) === accel('<Super>c'));
  const where = T('setup_where_xfce');
  if (busy.length) return { ok: false, busy: true, text: T('setup_busy_cmd', { key: 'Super+C', list: busy.map(p => (xq(['-p', p]) || '').trim()).join(', '), where, cmd }) };
  if ((xq(['-p', '/commands/custom/override']) || '').trim() !== 'true') {
    for (const prop of props.filter(p => p.startsWith('/commands/default/'))) {
      const target = `/commands/custom/${prop.slice('/commands/default/'.length)}`;
      if (props.includes(target)) continue;
      const value = (xq(['-p', prop]) || '').replace(/\n$/, '');
      const flag = /\/startup-notify$/.test(prop);
      xq(['-p', target, '-n', '-t', flag ? 'bool' : 'string', '-s', flag ? (value === 'true' ? 'true' : 'false') : value]);
    }
    xq(['-p', '/commands/custom/override', '-n', '-t', 'bool', '-s', 'true']);
  }
  xq(['-p', mine, '-n', '-t', 'string', '-s', cmd]);
  const ok = (xq(['-p', mine]) || '').trim() === cmd;
  return ok ? { ok: true, fresh: true, key: 'Super+C', text: T('setup_set', { key: 'Super+C', name: 'KLC', where }) } : { ok: false, text: T('setup_write_failed'), manual: true };
}

function lxqtCall(method, sig, args) {
  if (!clipboard.has('busctl')) return null;
  const res = spawnSync('busctl', ['--user', '--json=short', '--auto-start=no', '--', 'call', 'org.lxqt.global_key_shortcuts', '/daemon', 'org.lxqt.global_key_shortcuts.daemon', method].concat(sig ? [sig].concat(args.map(String)) : []), { encoding: 'utf8', timeout: 8000 });
  if (res.status !== 0) return null;
  try {
    return JSON.parse(res.stdout).data;
  } catch {
    return [];
  }
}

function busTokens(text) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  let m;
  while ((m = re.exec(text))) {
    if (m[1] === undefined) {
      out.push(m[2]);
      continue;
    }
    const bytes = [];
    for (let i = 0; i < m[1].length; i++) {
      const ch = m[1][i];
      if (ch === '\\' && /[0-7]{3}/.test(m[1].slice(i + 1, i + 4))) {
        bytes.push(parseInt(m[1].slice(i + 1, i + 4), 8));
        i += 3;
      } else if (ch === '\\') {
        bytes.push(...Buffer.from(m[1][++i] || '', 'utf8'));
      } else {
        bytes.push(...Buffer.from(ch, 'utf8'));
      }
    }
    out.push(Buffer.from(bytes).toString('utf8'));
  }
  return out;
}

function lxqtActions() {
  if (!clipboard.has('busctl')) return null;
  const res = spawnSync('busctl', ['--user', '--auto-start=no', '--', 'call', 'org.lxqt.global_key_shortcuts', '/daemon', 'org.lxqt.global_key_shortcuts.daemon', 'getAllActions'], { encoding: 'utf8', timeout: 8000 });
  if (res.status !== 0) return null;
  const t = busTokens(res.stdout);
  const list = [];
  for (let i = 2, n = Number(t[1]) || 0; n > 0 && i + 5 < t.length + 1; n--, i += 6) list.push({ id: t[i], shortcut: t[i + 1], description: t[i + 2], type: t[i + 4], info: t[i + 5] });
  return list;
}

function lxqtSetup() {
  const all = lxqtActions();
  if (!all) return { ok: false, text: T('setup_lxqt_unreachable'), manual: true };
  const ours = all.find(a => a.description === BIND_NAME() || /\([^()]*KLC[^()]*\)$/.test(a.description || ''));
  if (ours && ours.shortcut) return { ok: true, key: ours.shortcut, text: T('setup_kept', { key: ours.shortcut, name: BIND_NAME() }) };
  const own = all.filter(a => a !== ours && /klc\.js|\/usr\/bin\/klc\b/.test(a.info || ''));
  if (own.length) return { ok: true, text: T('setup_own', { keys: own.map(a => a.shortcut).join(', '), key: 'Meta+C' }) };
  const busy = all.filter(a => (a.shortcut || '').toLowerCase() === 'meta+c');
  const where = T('setup_where_lxqt');
  if (busy.length) return { ok: false, busy: true, text: T('setup_busy', { key: 'Meta+C', list: `«${busy[0].description}»`, where }) };
  const args = launchArgs();
  const got = lxqtCall('addCommandAction', 'ssass', ['Meta+C', args[0], args.length - 1, ...args.slice(1), BIND_NAME()]);
  if (!got || String(got[0]).toLowerCase() !== 'meta+c') {
    if (got && got[1]) lxqtCall('removeAction', 't', [got[1]]);
    return { ok: false, text: T('setup_lxqt_refused'), manual: true, where };
  }
  return { ok: true, fresh: true, key: 'Meta+C', text: T('setup_set', { key: 'Meta+C', name: BIND_NAME(), where }) };
}

function manualHint(kind) {
  const args = launchArgs();
  const cmd = args.map(shellQuote).join(' ');
  if (kind === 'sway' || kind === 'i3') return T('setup_manual_config', { file: kind === 'sway' ? '~/.config/sway/config' : '~/.config/i3/config', line: `bindsym Mod4+c exec ${cmd}` });
  if (kind === 'hyprland') return T('setup_manual_config', { file: '~/.config/hypr/hyprland.conf', line: `bind = SUPER, C, exec, ${cmd}` });
  if (kind === 'niri') return T('setup_manual_niri', { line: `Mod+C { spawn ${args.map(a => JSON.stringify(a)).join(' ')}; }` });
  if (kind === 'cosmic') return T('setup_manual_cosmic', { cmd });
  return T('setup_manual_other', { cmd });
}

function hotkeySetup() {
  const kind = linuxDesktop();
  let res;
  if (kind === 'kde') res = kdeSetup();
  else if (kind === 'gnome' || kind === 'cinnamon' || kind === 'mate') res = customSetup(kind);
  else if (kind === 'xfce') res = xfceSetup();
  else if (kind === 'lxqt') res = lxqtSetup();
  else res = { ok: false, text: '', manual: true };
  if (res.manual) res.text = `${res.text ? `${res.text}\n` : ''}${manualHint(kind)}`;
  res.desktop = kind;
  return res;
}

function iconSvg() {
  try {
    return store.text('ui/klc.svg');
  } catch {
    return '';
  }
}

function desktopLines(field, key) {
  const all = i18n.every(key);
  return Object.entries(all).map(([code, text]) => (code === 'en' ? `${field}=${text}` : `${field}[${code.replace('-', '@')}]=${text}`)).sort();
}

function menuEntryText() {
  const exec = launchArgs().map(desktopQuote).join(' ');
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=KLC',
    ...desktopLines('GenericName', 'desktop_name'),
    ...desktopLines('Comment', 'desktop_comment'),
    `Exec=${exec}`,
    'Icon=klc',
    'Terminal=false',
    'StartupNotify=false',
    `StartupWMClass=${APP_ID}`,
    'X-KDE-Shortcuts=Meta+C',
    'Categories=Utility;TextTools;',
    ...desktopLines('Keywords', 'desktop_keywords'),
    '',
  ].join('\n');
}

function systemInstalled() {
  return ['/usr/share/applications', '/usr/local/share/applications'].some(d => fs.existsSync(path.join(d, `${APP_ID}.desktop`)));
}

function userEntries() {
  const apps = path.join(dataHome(), 'applications');
  const icon = path.join(dataHome(), 'icons', 'hicolor', 'scalable', 'apps', 'klc.svg');
  const changed = [];
  if (!systemInstalled()) {
    const svg = iconSvg();
    if (svg && writeIfChanged(icon, svg)) changed.push(icon);
    if (writeIfChanged(path.join(apps, `${APP_ID}.desktop`), menuEntryText())) changed.push(path.join(apps, `${APP_ID}.desktop`));
  }
  if (fs.existsSync(path.join(apps, 'klc.desktop'))) {
    fs.rmSync(path.join(apps, 'klc.desktop'), { force: true });
    changed.push(T('setup_old_removed', { file: path.join(apps, 'klc.desktop') }));
  }
  return changed;
}

function saveSetup(res) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(SETUP_PATH, JSON.stringify({ desktop: res.desktop || process.platform, key: res.key || '', ok: Boolean(res.ok), cmd: launchArgs().join(' '), at: new Date().toISOString() }, null, 1));
  } catch {}
}

function needsFirstRun() {
  return process.platform === 'linux' && !fs.existsSync(SETUP_PATH) && !process.env.KLC_NO_SETUP;
}

function movedAppImage() {
  if (!APPIMAGE || !fs.existsSync(SETUP_PATH) || process.env.KLC_NO_SETUP) return;
  let st = {};
  try {
    st = JSON.parse(fs.readFileSync(SETUP_PATH, 'utf8'));
  } catch {}
  if (st.cmd === APPIMAGE) return;
  userEntries();
  const res = hotkeySetup();
  saveSetup(res);
  log(`AppImage moved to ${APPIMAGE}: menu entry and hotkey updated`);
}

function firstRun() {
  if (fs.existsSync(SETUP_PATH)) return '';
  saveSetup({ ok: false, desktop: linuxDesktop() });
  userEntries();
  const res = hotkeySetup();
  saveSetup(res);
  log(`first run: ${res.text.replace(/\n/g, ' ')}`);
  return res.fresh || res.busy ? res.text.split('\n')[0] : '';
}

function build(targets) {
  const script = path.join(__dirname, 'pkg', 'build.js');
  if (!fs.existsSync(script)) {
    console.log('Building needs the sources: the pkg folder next to klc.js (the whole GitHub repository).');
    process.exitCode = 1;
    return;
  }
  return require(script)({ root: __dirname, version: VERSION, targets });
}

function noProxy(host) {
  const list = (process.env.NO_PROXY || process.env.no_proxy || '').split(',').map(x => x.trim().replace(/^\*?\./, '')).filter(Boolean);
  return list.some(x => x === '*' || host === x || host.endsWith(`.${x}`));
}

function request(url, follow = true, hops = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const port = Number(u.port) || 443;
    const go = socket => {
      const opts = { host: u.hostname, port, path: u.pathname + u.search, headers: { 'User-Agent': `KLC/${VERSION}` }, timeout: 30000 };
      if (socket) Object.assign(opts, { agent: false, createConnection: () => tls.connect({ socket, servername: u.hostname }) });
      const req = https.get(opts, res => {
        const moved = [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location;
        if (moved && !follow) {
          res.resume();
          resolve(res);
          return;
        }
        if (moved && hops < 6) {
          res.resume();
          resolve(request(new URL(res.headers.location, url).href, follow, hops + 1));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        resolve(res);
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
    };
    const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy || '';
    if (!proxy || noProxy(u.hostname)) {
      go(null);
      return;
    }
    const p = new URL(proxy.includes('://') ? proxy : `http://${proxy}`);
    const headers = { Host: `${u.hostname}:${port}` };
    if (p.username) headers['Proxy-Authorization'] = `Basic ${Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64')}`;
    const c = http.request({ host: p.hostname, port: Number(p.port) || 80, method: 'CONNECT', path: `${u.hostname}:${port}`, headers, timeout: 30000 });
    c.on('connect', (res, socket) => {
      socket.on('error', reject);
      if (res.statusCode === 200) go(socket);
      else {
        socket.destroy();
        reject(new Error(`proxy ${res.statusCode}`));
      }
    });
    c.on('timeout', () => c.destroy(new Error('proxy timeout')));
    c.on('error', reject);
    c.end();
  });
}

const updates = (() => {
  const STATE = path.join(places.data, 'update.json');
  const DIR = path.join(places.cache, 'update');
  const DAY = 864e5;
  const CHECK = 3 * DAY;
  const BASE = (process.env.KLC_UPDATE_URL || `https://github.com/${REPO}`).replace(/\/+$/, '');

  function state() {
    try {
      return JSON.parse(fs.readFileSync(STATE, 'utf8'));
    } catch {
      return {};
    }
  }

  function save(patch) {
    try {
      fs.mkdirSync(places.data, { recursive: true });
      fs.writeFileSync(`${STATE}.${process.pid}`, JSON.stringify({ ...state(), ...patch }));
      fs.renameSync(`${STATE}.${process.pid}`, STATE);
    } catch {}
  }

  function target() {
    if (process.platform === 'win32') {
      return fs.existsSync(path.join(__dirname, 'klc.exe')) && fs.existsSync(path.join(__dirname, 'uninstall.exe')) ? { asset: 'KLC-windows-x64-setup.exe' } : null;
    }
    if (APPIMAGE) {
      try {
        fs.accessSync(path.dirname(APPIMAGE), fs.constants.W_OK);
        fs.accessSync(APPIMAGE, fs.constants.W_OK);
      } catch {
        return null;
      }
      return { asset: `KLC-linux-${process.arch === 'arm64' ? 'arm64' : 'x64'}.AppImage`, appimage: APPIMAGE };
    }
    if (process.platform === 'linux') return linuxTarget();
    if (process.platform !== 'darwin') return null;
    const bundle = path.resolve(__dirname, '..', '..', '..');
    if (!bundle.endsWith('.app') || bundle.includes('/AppTranslocation/') || !fs.existsSync(path.join(bundle, 'Contents', 'Info.plist'))) return null;
    try {
      fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
      fs.accessSync(bundle, fs.constants.W_OK);
    } catch {
      return null;
    }
    return { asset: `KLC-macos-${process.arch === 'arm64' ? 'arm64' : 'x64'}.zip`, bundle };
  }

  let linuxFound;
  function linuxTarget() {
    if (linuxFound !== undefined) return linuxFound;
    linuxFound = null;
    if (__dirname !== '/usr/lib/klc') return null;
    if (fs.existsSync('/var/lib/dpkg/info/klc.list')) linuxFound = { asset: 'KLC-linux.deb', linux: 'deb' };
    else if (clipboard.has('rpm') && spawnSync('rpm', ['-q', 'klc'], { stdio: 'ignore', timeout: 8000 }).status === 0) linuxFound = { asset: 'KLC-linux.rpm', linux: 'rpm' };
    return linuxFound;
  }

  function applyAppImage(t, file) {
    const next = `${t.appimage}.new`;
    fs.copyFileSync(file, next);
    fs.chmodSync(next, 0o755);
    fs.renameSync(next, t.appimage);
  }

  function applyLinux(t, file) {
    const cmd = t.linux === 'deb' ? ['apt-get', 'install', '-y', file] : clipboard.has('zypper') ? ['zypper', '--non-interactive', 'install', '--allow-unsigned-rpm', file] : ['dnf', 'install', '-y', file];
    if (!clipboard.has('pkexec')) throw new Error(`pkexec is missing: sudo ${cmd.join(' ')}`);
    const r = spawnSync('pkexec', cmd, { stdio: 'ignore', timeout: 1800000 });
    if (r.status !== 0) throw new Error(r.error ? r.error.message : `pkexec ${cmd[0]}: exit code ${r.status}`);
  }

  function newer(a, b) {
    const x = String(a).split(/[.-]/).map(n => parseInt(n, 10) || 0);
    const y = String(b).split(/[.-]/).map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
    return false;
  }

  function alive(pid) {
    try {
      return Boolean(pid) && process.kill(pid, 0);
    } catch (err) {
      return err.code === 'EPERM';
    }
  }

  function start() {
    const st = state();
    if (st.off || Date.now() < (st.next || 0) || !target()) return;
    save({ next: Date.now() + DAY });
    try {
      const [cmd, ...args] = launchArgs();
      spawn(cmd, [...args, '--update-check'], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
    } catch {}
  }

  async function check() {
    if (!target()) return { error: 'unsupported' };
    try {
      const version = await latest();
      save({ next: Date.now() + CHECK, latest: version });
      return { latest: version };
    } catch (err) {
      log(`update check: ${err && err.message ? err.message : err}`);
      save({ next: Date.now() + DAY });
      return { error: err && err.message ? err.message : String(err) };
    }
  }

  function view() {
    const st = state();
    if (!target() || !st.latest || !newer(st.latest, VERSION)) return null;
    let status = st.version === st.latest ? st.status || '' : '';
    if ((status === 'downloading' || status === 'ready') && !alive(st.pid)) status = 'failed';
    if (status === 'installing') status = '';
    return { current: VERSION, latest: st.latest, status, progress: status === 'downloading' ? st.progress || 0 : 0, error: status === 'failed' ? st.error || '' : '' };
  }

  function install() {
    const v = view();
    if (!v || v.status === 'downloading' || v.status === 'ready') return;
    try {
      const [cmd, ...args] = launchArgs();
      const child = spawn(cmd, [...args, '--update'], { detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => {});
      save({ version: v.latest, status: 'downloading', progress: 0, error: '', pid: child.pid });
      child.unref();
    } catch (err) {
      save({ version: v.latest, status: 'failed', error: err.message });
    }
  }

  async function latest() {
    const res = await request(`${BASE}/releases/latest`, false);
    const m = /\/releases\/tag\/v?(\d+(?:\.\d+)+)\/?$/.exec(String(res.headers.location || ''));
    if (!m) throw new Error(`no release (HTTP ${res.statusCode})`);
    return m[1];
  }

  async function text(url) {
    const res = await request(url);
    const parts = [];
    for await (const chunk of res) parts.push(chunk);
    return Buffer.concat(parts).toString('utf8');
  }

  function sha(file) {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  }

  async function idle() {
    const file = path.join(privateDir(), 'instance.json');
    for (let i = 0; i < 17280; i++) {
      let pid = 0;
      try {
        pid = JSON.parse(fs.readFileSync(file, 'utf8')).pid || 0;
      } catch {}
      if (!alive(pid)) return;
      await new Promise(r => setTimeout(r, 500));
    }
    throw new Error('the KLC window stays open');
  }

  function applyMac(t, file, version) {
    const parent = path.dirname(t.bundle);
    const stage = path.join(parent, `.KLC-update-${process.pid}`);
    const old = path.join(parent, `.KLC-old-${process.pid}.app`);
    fs.rmSync(stage, { recursive: true, force: true });
    fs.mkdirSync(stage);
    try {
      const r = spawnSync('/usr/bin/ditto', ['-x', '-k', file, stage], { timeout: 300000 });
      if (r.status !== 0) throw new Error(`ditto: ${String(r.stderr || r.error || r.status).trim()}`);
      const fresh = path.join(stage, 'KLC.app');
      const plist = fs.readFileSync(path.join(fresh, 'Contents', 'Info.plist'), 'utf8');
      if (!plist.includes(`<key>CFBundleShortVersionString</key><string>${version}</string>`)) throw new Error('the new KLC.app has another version');
      fs.renameSync(t.bundle, old);
      try {
        fs.renameSync(fresh, t.bundle);
      } catch (err) {
        fs.renameSync(old, t.bundle);
        throw err;
      }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    fs.rmSync(old, { recursive: true, force: true });
    spawn(path.join(t.bundle, 'Contents', 'MacOS', 'klc'), ['--install'], { detached: true, stdio: 'ignore' }).on('error', err => log(`update: ${err.message}`)).unref();
  }

  async function run() {
    const t = target();
    const st = state();
    if (!t || !st.latest || !newer(st.latest, VERSION)) return;
    const version = st.latest;
    save({ version, status: 'downloading', progress: 0, error: '', pid: process.pid });
    try {
      fs.mkdirSync(path.join(DIR, version), { recursive: true });
      const file = path.join(DIR, version, t.asset);
      for (const f of fs.readdirSync(DIR)) if (f !== version) fs.rmSync(path.join(DIR, f), { recursive: true, force: true });
      const sums = await text(`${BASE}/releases/download/v${version}/SHA256SUMS`);
      const line = sums.split('\n').map(l => l.trim().split(/\s+\*?/)).find(([, name]) => name === t.asset);
      if (!line || !/^[0-9a-f]{64}$/.test(line[0])) throw new Error(`${t.asset} is not in SHA256SUMS`);
      if (!fs.existsSync(file) || sha(file) !== line[0]) {
        const res = await request(`${BASE}/releases/download/v${version}/${t.asset}`);
        const total = Number(res.headers['content-length']) || 0;
        let got = 0;
        let shown = 0;
        res.on('data', chunk => {
          got += chunk.length;
          const pct = total ? Math.floor((got * 100) / total) : 0;
          if (pct !== shown) {
            shown = pct;
            save({ progress: pct });
          }
        });
        await stream.promises.pipeline(res, fs.createWriteStream(`${file}.part`));
        fs.renameSync(`${file}.part`, file);
        if (sha(file) !== line[0]) {
          fs.rmSync(file, { force: true });
          throw new Error('checksum mismatch');
        }
      }
      save({ status: 'ready', progress: 100 });
      await idle();
      log(`update: ${VERSION} -> ${version}`);
      save({ status: 'installing', pid: 0, at: Date.now() });
      if (t.appimage) applyAppImage(t, file);
      else if (t.linux) applyLinux(t, file);
      else if (t.bundle) applyMac(t, file, version);
      else spawn(file, ['/S', '/OPEN'], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', err => log(`update: ${err.message}`)).unref();
    } catch (err) {
      const message = err && err.message ? err.message : String(err);
      log(`update: ${message}`);
      save({ status: 'failed', error: message, pid: 0 });
    }
  }

  function installing() {
    const st = state();
    return st.status === 'installing' && Date.now() - (st.at || 0) < 600000;
  }

  return { start, check, run, view, install, newer, installing, can: () => Boolean(target()) };

})();

async function main() {
  const arg = process.argv[2];
  if (arg === '--first-run') return void firstRun();
  if (arg === '--build') return build(process.argv.slice(3));
  if (arg === '--version') return console.log(VERSION);
  if (arg === '--agent-text') return void agentText();
  if (arg === '--update') return updates.run();
  if (arg === '--update-check') return updates.check();
  if (arg !== undefined) {
    console.log('node klc.js          the window with options for the copied text');
    console.log('node klc.js --build  build the installers for Windows, Linux and macOS into build/ (or pick: windows, linux, macos, langs, video)');
    console.log(`KLC ${VERSION}`);
    return;
  }
  for (let i = 0; i < 240 && !qmlRuntime() && updates.installing(); i++) await new Promise(r => setTimeout(r, 500));
  if (!qmlRuntime()) {
    const hint = packageHint();
    notify(T(hint ? 'notify_no_qml_hint' : 'notify_no_qml', { hint }));
    log(`qml from Qt 6 not found${hint ? `, hint: ${hint}` : ''}`);
    process.exit(1);
  }
  if (!store.ok()) {
    const lost = path.relative(__dirname, store.missing()) || store.missing();
    notify(T('notify_missing_file', { file: lost }));
    log(`missing ${lost}`);
    process.exit(1);
  }
  const absent = clipboard.missing();
  if (absent) {
    const hint = packageHint();
    notify(hint ? T('notify_with_hint', { text: absent, hint }) : absent);
    log(absent);
    process.exit(1);
  }
  const work = fs.mkdtempSync(path.join(privateDir(), 'w-'));
  try {
    await run(work);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function run(work) {
  const box = { view: null, waiting: [], text: '', url: '', done: null, me: null };
  const server = await serve(box);
  const me = instance(box.url);
  box.me = me;
  try {
    await runWindow(work, me, box, server);
  } finally {
    me.release();
  }
}

async function runWindow(work, me, box, server) {
  const session = path.join(work, 'session.json');
  const dir = appDir();
  agentText();
  const info = { url: box.url, version: VERSION, ui: loadUi(), fonts: pathToFileURL(path.join(dir, 'fonts')).href, lang: pairs.id(), i18n: i18n.forWindow(), update: updates.view(), canUpdate: updates.can(), video: Number(process.env.KLC_VIDEO) || 0, ...packsView() };
  fs.writeFileSync(session, JSON.stringify(info), { mode: 0o600 });
  const win = openWindow(dir, pathToFileURL(session).href);
  me.watch(openWindow.child);
  updates.start();
  box.text = (await clipboard.read(MAX_INPUT_CHARS * 4 + 16)).text;
  if (me.replaced) {
    await win;
    server.close();
    log('closed before showing: a new window opened');
    return;
  }
  try {
    const lines = box.text.length > 600 ? 7 : box.text.split('\n').length;
    fs.writeFileSync(`${session}.tmp`, JSON.stringify({ ...info, size: { chars: box.text.length, lines } }), { mode: 0o600 });
    fs.renameSync(`${session}.tmp`, session);
  } catch {}
  let notice = '';
  if (needsFirstRun()) {
    try {
      notice = firstRun();
    } catch (err) {
      log(`first run: ${err.message}`);
    }
  } else {
    try {
      movedAppImage();
    } catch (err) {
      log(`AppImage: ${err.message}`);
    }
  }
  try {
    speller.setLearned(loadLearned());
    box.view = makeView(box.text, box.url);
    if (notice) box.view.note = `${notice} ${box.view.note || ''}`.trim();
  } catch (err) {
    log(`check failed: ${err && err.stack ? err.stack : err}`);
    box.view = { rows: [], first: 0, note: T('note_failed'), input: prepare(box.text).slice(0, MAX_INPUT_CHARS), server: box.url };
  }
  for (const res of box.waiting.splice(0)) {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(box.view));
  }
  const done = await win;
  server.close();
  const out = outcome(done, box.done);
  remember(out.learn);
  learnEdits(out.edit, out.result);
  const input = box.view.server !== '';
  let copy = '';
  if (out.result !== null && out.result === prepare(box.text).slice(0, MAX_INPUT_CHARS)) {
    copy = ', the clipboard already has it';
  } else if (out.result !== null) {
    const put = await clipboard.write(out.result, work);
    copy = `, ${put.ok ? 'copied' : 'NOT copied'}: ${put.note}`;
    if (!put.ok) notify(T('notify_clipboard_failed', { log: LOG_PATH }));
  }
  const how = out.result !== null ? `result ${out.result.length} chars${copy}` : me.replaced ? 'closed: a new window opened' : 'cancelled';
  log(`${input ? 'input field' : `${box.text.length} chars, ${box.view.rows.length} options`}, ${how}${!box.done && out.result !== null ? ' (window answer taken from stderr)' : ''}`);
}

if (require.main === module) {
  main().catch(err => {
    log(`error: ${err && err.stack ? err.stack : err}`);
    notify(T('notify_error', { text: err && err.message ? err.message : err }));
    process.exit(1);
  });
} else {
  module.exports = { store, layouts, lang, speller, smart, latin, marks, spacing, grammar, commas, clipboard, translit, viewFor, editPairs, pairs, pair, i18n, packsView, VERSION };
}
