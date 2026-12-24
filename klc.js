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
  const whole = () => open() !== null && readAt(pack.fd, fs.fstatSync(pack.fd).size - 1, 1)[0] === 10;

  function close() {
    if (pack && pack.fd !== undefined) {
      try {
        fs.closeSync(pack.fd);
      } catch {}
    }
    pack = undefined;
  }

  return { buffer, list, has, sign, ok, file, close, version, whole };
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

const VERSION = '1.0.8';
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
      return pack.whole() ? pack.version() : '';
    } catch {
      return '';
    } finally {
      pack.close();
    }
  }

  function unpack(code) {
    const name = `${code}.txt`;
    const plain = path.join(LANGS_DIR, name);
    if (fs.existsSync(plain)) return plain;
    const want = (bundled()[code] || {}).version || '';
    const src = path.join(LANGS_DIR, `${name}.br`);
    let old = '';
    let data = null;
    for (const folder of [() => HOME_LANGS, () => path.join(privateDir(), 'langs')]) {
      let part = '';
      try {
        const dir = folder();
        const target = path.join(dir, name);
        const have = fs.existsSync(target) ? versionOf(target) : '';
        if (have && have === want) return target;
        if (have && !old) old = target;
        if (!fs.existsSync(src)) continue;
        if (!data) data = zlib.brotliDecompressSync(fs.readFileSync(src));
        fs.mkdirSync(dir, { recursive: true });
        part = `${target}.${process.pid}.part`;
        fs.writeFileSync(part, data);
        fs.renameSync(part, target);
        log(`language unpacked: ${code}`);
        for (const f of fs.readdirSync(dir)) {
          if (f === name || !/^[a-z]{2,3}\.txt$/.test(f)) continue;
          try {
            fs.rmSync(path.join(dir, f), { force: true });
          } catch {}
        }
        return target;
      } catch (err) {
        log(`language ${code}: ${err.message}`);
        try {
          if (part) fs.rmSync(part, { force: true });
        } catch {}
      }
    }
    return old;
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

function held(name, files, make) {
  const file = path.join(places.cache, `${name}-${pairs.id()}.json`);
  let sign = '';
  try {
    sign = `1 ${store.sign(files.filter(f => store.has(f)))}`;
    const old = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (old.sign === sign) return old.value;
  } catch {}
  const value = make();
  if (!sign) return value;
  try {
    const part = `${file}.${process.pid}.part`;
    fs.mkdirSync(places.cache, { recursive: true });
    fs.writeFileSync(part, JSON.stringify({ sign, value }));
    fs.renameSync(part, file);
  } catch {}
  return value;
}

const hangul = (() => {
  const HEAD = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const BODY = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅗㅏ', 'ㅗㅐ', 'ㅗㅣ', 'ㅛ', 'ㅜ', 'ㅜㅓ', 'ㅜㅔ', 'ㅜㅣ', 'ㅠ', 'ㅡ', 'ㅡㅣ', 'ㅣ'];
  const FOOT = ['', 'ㄱ', 'ㄲ', 'ㄱㅅ', 'ㄴ', 'ㄴㅈ', 'ㄴㅎ', 'ㄷ', 'ㄹ', 'ㄹㄱ', 'ㄹㅁ', 'ㄹㅂ', 'ㄹㅅ', 'ㄹㅌ', 'ㄹㅍ', 'ㄹㅎ', 'ㅁ', 'ㅂ', 'ㅂㅅ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  const PAIRS = { ㅘ: 'ㅗㅏ', ㅙ: 'ㅗㅐ', ㅚ: 'ㅗㅣ', ㅝ: 'ㅜㅓ', ㅞ: 'ㅜㅔ', ㅟ: 'ㅜㅣ', ㅢ: 'ㅡㅣ', ㄳ: 'ㄱㅅ', ㄵ: 'ㄴㅈ', ㄶ: 'ㄴㅎ', ㄺ: 'ㄹㄱ', ㄻ: 'ㄹㅁ', ㄼ: 'ㄹㅂ', ㄽ: 'ㄹㅅ', ㄾ: 'ㄹㅌ', ㄿ: 'ㄹㅍ', ㅀ: 'ㄹㅎ', ㅄ: 'ㅂㅅ' };
  const any = list => [...list].filter(Boolean).sort((a, b) => b.length - a.length).join('|');
  const SYLLABLE = new RegExp(`([${HEAD}])(${any(BODY)})(?:(${any(FOOT)})(?![ㅏ-ㅣ]))?`, 'g');
  const LONE = new RegExp(Object.values(PAIRS).filter(p => /[ㅏ-ㅣ]/.test(p)).join('|'), 'g');
  const single = new Map(Object.entries(PAIRS).map(([k, v]) => [v, k]));

  function split(text) {
    return text.normalize('NFC').replace(/[가-힣ㅘ-ㅢㄳㄵㄶㄺ-ㅀㅄ]/g, ch => {
      const n = ch.charCodeAt(0) - 0xac00;
      return n < 0 ? PAIRS[ch] || ch : HEAD[Math.floor(n / 588)] + BODY[Math.floor((n % 588) / 28)] + FOOT[n % 28];
    });
  }

  function join(text) {
    return text.replace(SYLLABLE, (all, head, body, foot = '') => String.fromCharCode(0xac00 + HEAD.indexOf(head) * 588 + BODY.indexOf(body) * 28 + FOOT.indexOf(foot))).replace(LONE, p => single.get(p));
  }

  return { split, join };
})();

const pair = (() => {
  let data = null;
  let letters = null;
  const classes = {};
  const parts = {};
  let nativeRe = null;
  const get = () => data || (data = JSON.parse(store.text('pair.json')));
  const SYLLABLES = '\uac00-\ud7a3\u3131-\u3163';
  const escape = chars => chars.map(ch => ch.replace(/[\\\]\[^-]/g, '\\$&')).join('');
  const hasLetters = text => {
    if (!letters) {
      const all = [...new Set(Object.values(get().alphabets).join('').split('').flatMap(ch => [ch, ch.toUpperCase()]))];
      letters = new RegExp(`[${escape(all)}${native() === 'ko' ? SYLLABLES : ''}]`);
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
      classes[code] = escape([...new Set(lower.concat(lower.map(ch => ch.toUpperCase())))]) + (script(code) === 'Hangul' ? SYLLABLES : '');
    }
    return classes[code];
  };
  const SCRIPTS = {
    Cyrillic: /[\u0400-\u052f]/, Greek: /[\u0370-\u03ff\u1f00-\u1fff]/, Hebrew: /[\u0590-\u05ff]/, Arabic: /[\u0600-\u06ff\u0750-\u077f]/, Thai: /[\u0e00-\u0e7f]/,
    Armenian: /[\u0530-\u058f]/, Georgian: /[\u10a0-\u10ff]/, Devanagari: /[\u0900-\u097f]/, Khmer: /[\u1780-\u17ff]/, Myanmar: /[\u1000-\u109f]/, Lao: /[\u0e80-\u0eff]/,
    Hangul: /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/, Latin: /[A-Za-z\u00aa\u00ba\u00c0-\u024f\u1e00-\u1eff]/,
  };
  const script = code => {
    const first = (get().alphabets[code] || 'а')[0];
    return Object.keys(SCRIPTS).find(name => SCRIPTS[name].test(first)) || 'Cyrillic';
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
    if (code === 'ko') return hangul.split(word);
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
  const cased = () => !['Hebrew', 'Arabic', 'Thai', 'Georgian', 'Khmer', 'Myanmar', 'Lao', 'Devanagari', 'Hangul'].includes(script(native()));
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
            if (!map.has(ch) || (/^(?:(?!\p{Lm})\p{L})+$/u.test(dst[i]) && !/^(?:(?!\p{Lm})\p{L})+$/u.test(map.get(ch)))) map.set(ch, dst[i]);
            longest = Math.max(longest, [...ch].length);
          });
          tables[`${from}>${to}${name ? `#${name}` : ''}`] = { map, longest };
        }
      }
    }
    return tables;
  }

  const TONE = /[\u0300\u0301\u0303\u0309\u0323]/g;

  function apart(text) {
    return text.replace(/[^\x00-\x7f]/g, ch => {
      const parts = ch.normalize('NFD');
      const tone = parts.match(TONE);
      return tone && parts.length > 1 ? parts.replace(TONE, '').normalize('NFC') + tone.join('') : ch;
    });
  }

  function convert(text, from, to, variant) {
    const all = tables || build();
    if (from !== 'en' && pair.get().telex) text = apart(text);
    if (from === 'ko') text = hangul.split(text);
    const table = all[`${from}>${to}${variant ? `#${variant}` : ''}`] || all[`${from}>${to}`];
    if (!table) throw new Error(`no table ${from}>${to}`);
    const { map, longest } = table;
    if (longest === 1) {
      let out = '';
      for (const ch of text) out += map.has(ch) ? map.get(ch) : ch;
      if (to === 'ko') return hangul.join(out);
      return from === 'en' && pair.get().telex ? out.normalize('NFC') : out;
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

  let low = 0;
  let high = 0;

  function mark(s) {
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
    low = a >>> 0;
    high = b >>> 16;
  }

  function hash48(s) {
    mark(s);
    return high * 4294967296 + low;
  }

  function shelves(keys) {
    const start = new Uint32Array(65537);
    for (let i = 0; i < keys.length; i++) start[Math.floor(keys[i] / 4294967296) + 1]++;
    for (let i = 0; i < 65536; i++) start[i + 1] += start[i];
    return start;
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
    if (buf.length < 20 || buf.toString('latin1', 0, 4) !== 'KLV2' || buf.toString('latin1', buf.length - 4) !== 'KLV2') return null;
    const n = buf.readUInt32LE(4);
    if (buf.readDoubleLE(8) !== sign || buf.length !== 20 + n * 9) return null;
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
    const buf = Buffer.alloc(20 + n * 9);
    buf.write('KLV2', 0, 'latin1');
    buf.write('KLV2', buf.length - 4, 'latin1');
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
    if (m.index) m.index.start = shelves(m.index.keys);
    return m.index;
  }

  function wordZ(m, code, word) {
    const ix = wordIndex(m, code);
    if (ix) {
      const h = hash48(word);
      const { keys, start } = ix;
      for (let i = start[high], end = start[high + 1]; i < end; i++) if (keys[i] >= h) return keys[i] === h ? ix.z[i] / 10 : undefined;
      return undefined;
    }
    const first = word[0];
    if (!m.loaded.has(first)) {
      m.loaded.add(first);
      loadChunk(code, first, m.words);
    }
    return m.words.get(word);
  }

  const often = {};

  function lettersOf(word) {
    let mask = 0;
    for (let i = 0; i < word.length; i++) mask |= 1 << (word.charCodeAt(i) & 31);
    return mask;
  }

  function common(code, least) {
    if (often[code]) return often[code];
    const words = [];
    for (const name of store.list(code)) {
      if (!name.endsWith('.txt')) continue;
      const buf = store.buffer(name);
      for (let at = 0; at < buf.length;) {
        let end = buf.indexOf(10, at);
        if (end < 0) end = buf.length;
        const cut = buf.indexOf(32, at);
        if (cut > at && cut < end) {
          if (Number(buf.toString('latin1', at, cut)) < least * 10) break;
          for (const w of buf.toString('utf8', cut + 1, end).split(' ')) words.push(w);
        }
        at = end + 1;
      }
    }
    words.sort((a, b) => a.length - b.length);
    const masks = Int32Array.from(words, lettersOf);
    const from = [];
    words.forEach((w, i) => {
      while (from.length <= w.length) from.push(i);
    });
    const near = word => {
      const own = lettersOf(word);
      const out = [];
      const end = word.length + 3 < from.length ? from[word.length + 3] : words.length;
      for (let i = word.length < from.length + 2 ? from[Math.max(0, word.length - 2)] : end; i < end; i++) {
        let x = masks[i] ^ own;
        x &= x - 1;
        x &= x - 1;
        x &= x - 1;
        if ((x & (x - 1)) === 0) out.push(words[i]);
      }
      return out;
    };
    often[code] = { words, near };
    return often[code];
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

  function extraIndex(code) {
    if (extra[code]) return extra[code];
    const name = `extra_${code}.txt`;
    let ix = null;
    if (store.has(name)) {
      const file = path.join(places.cache, `extra-${pairs.id()}-${code}.bin`);
      const sign = sourceSign([name]);
      ix = readIndex(file, sign);
      if (!ix) {
        const words = new Map();
        for (const line of store.text(name).split('\n')) if (line) words.set(hash48(line.replace(/-$/, '')), line.endsWith('-') ? 1 : 0);
        const rows = [...words].sort((x, y) => x[0] - y[0]);
        ix = { keys: Float64Array.from(rows, r => r[0]), z: Uint8Array.from(rows, r => r[1]) };
        writeIndex(file, sign, ix);
      }
    }
    if (!ix) ix = { keys: new Float64Array(0), z: new Uint8Array(0) };
    ix.start = shelves(ix.keys);
    extra[code] = ix;
    return ix;
  }

  function extraKind(code, word) {
    const { keys, z, start } = extraIndex(code);
    const h = hash48(word);
    for (let i = start[high], end = start[high + 1]; i < end; i++) if (keys[i] >= h) return keys[i] === h ? z[i] : -1;
    return -1;
  }

  const extraZ = (code, word) => (extraKind(code, word) < 0 ? undefined : PARAMS.extraZipf);

  const seldom = (code, word) => extraKind(code, word) === 1;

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
        if (word.endsWith(suf) && !(suf === "'t" && !word.endsWith("n't")) && !(suf === "'m" && word !== "i'm")) {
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

  function logProb(code, word, bonus) {
    const m = model(code);
    const w = code !== 'en' && code !== 'ru' ? pair.norm(code, word.toLowerCase()) : word.toLowerCase();
    const caps = isAllCaps(word);
    const rare = bonus !== undefined && seldom(code, w);
    const key = (rare ? `${bonus}-` : '') + (caps ? w.toUpperCase() : w);
    const hit = m.memo.get(key);
    if (hit !== undefined) return hit;
    const r = rare ? null : lookup(code, w);
    let lp;
    if (r && w.length === 1) lp = PARAMS.singleDict;
    else if (r) lp = LN10 * (PARAMS.slope * (r.z - 6) - 3) - r.penalty;
    else if (w.length === 1) lp = PARAMS.single;
    else lp = (PARAMS[code] || PARAMS.ru).oov + triLogProb(m, w.replace(/'/g, '')) + (caps ? PARAMS.capsOov : 0) + (rare ? bonus : 0);
    if (m.memo.size > 200000) m.memo.clear();
    m.memo.set(key, lp);
    return lp;
  }

  function reset() {
    for (const code in cache) cache[code].memo.clear();
  }

  const letters = (code, word) => triLogProb(model(code), word.replace(/'/g, ''));

  const tables = {};

  function table(name) {
    if (!tables[name]) {
      const map = tables[name] = new Map();
      let text = '';
      try {
        text = store.text(name);
      } catch {}
      for (const line of text.split('\n')) {
        const [z, ...words] = line.split(' ');
        for (const w of words) map.set(w, Number(z) / 10);
      }
    }
    return tables[name];
  }

  const formFiles = new Map();

  function formIn(list, code, word) {
    if (code === 'en' && list !== 'valid' && list !== 'proper') return false;
    const folded = code === 'en' ? word.toLowerCase() : code === 'ru' ? word.toLowerCase().replace(/ё/g, 'е') : pair.norm(code, word.toLowerCase());
    const first = folded[0];
    if (first === undefined) return false;
    const key = `${list}_${code}/${first}`;
    let buf = formFiles.get(key);
    if (buf === undefined) {
      try {
        buf = store.buffer(`${list}_${code}/${first.codePointAt(0).toString(16).padStart(4, '0')}.txt`);
      } catch {
        buf = null;
      }
      formFiles.set(key, buf);
    }
    return buf ? sortedHas(buf, folded) : false;
  }

  const FOURS = 35;
  const letterAt = (word, i) => (i < 0 ? 0 : i === word.length ? 1 : word[i] === '-' ? 2 : word[i] === 'ё' ? 8 : word.charCodeAt(i) - 1069);
  let fours;

  function plausible(word) {
    if (fours === undefined) fours = pair.native() === 'ru' && store.has('fours_ru.bin') ? store.buffer('fours_ru.bin') : null;
    if (!fours || /[^а-яё-]/.test(word)) return true;
    for (let i = -2; i + 3 <= word.length; i++) {
      let at = 0;
      for (let j = i; j < i + 4; j++) at = at * FOURS + letterAt(word, j);
      if (!(fours[at >> 3] & (1 << (at & 7)))) return false;
    }
    return true;
  }

  const ELIDED_IN = {
    it: /^(?:[ldcmtsvn]|un|[dn]ell|all|dall|sull|coll|pell|quest|quell|bell|sant|tutt|nessun|ciascun|qualcun|alcun|buon|gl|mezz|senz|anch|dov|quand|com)['’](?=[aeiouàèéìòùh])/i,
    fr: /^(?:[ldjmtscn]|qu|jusqu|lorsqu|puisqu|quoiqu|quelqu)['’](?=[aeiouyâàäéèêëîïôöùûüœæh])/i,
    pt: /^[dn]['’](?=[aeiouáàâãéêíóôõúh])/i
  };

  function elided(code, word) {
    if (code === 'fr' && /oe/i.test(word)) return formIn('valid', code, word.replace(/oe/gi, 'œ'));
    const head = ELIDED_IN[code] ? ELIDED_IN[code].exec(word) : null;
    if (!head) return false;
    const rest = word.slice(head[0].length);
    return formIn('valid', code, rest) || (rest.length > 1 && zipf(code, rest) >= 3);
  }

  const validWord = (code, word) => formIn('valid', code, word) || (code in ELIDED_IN && elided(code, word));
  const properWord = (code, word) => formIn('proper', code, word);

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
    if (buf.length < 28 || buf.toString('latin1', 0, 4) !== 'KLG2' || buf.toString('latin1', buf.length - 4) !== 'KLG2') return null;
    const n = buf.readUInt32LE(4);
    if (buf.readDoubleLE(8) !== sign || buf.length !== 28 + n * 5) return null;
    if (buf.byteOffset % 8 !== 0) buf = Buffer.from(new Uint8Array(buf).buffer);
    return { keys: new Uint32Array(buf.buffer, buf.byteOffset + 24, n), counts: new Uint8Array(buf.buffer, buf.byteOffset + 24 + n * 4, n), total: buf.readDoubleLE(16) };
  }

  function saveGrams(file, sign, g) {
    const n = g.keys.length;
    const buf = Buffer.alloc(28 + n * 5);
    buf.write('KLG2', 0, 'latin1');
    buf.write('KLG2', buf.length - 4, 'latin1');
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

  return { logProb, isWord, zipf, common, plausible, validWord, properWord, seldom, sortedHas, reset, corpus, letters, table, PARAMS };
})();

const MENTION = /^@[A-Za-z][\w.]{1,31}[,:]?$/;
const QUOTED = /\S@(?![\p{L}\p{N}@]|_[\p{L}\p{N}])|[^\s([{«„“"]@[\p{L};]{1,6}(?![\p{L}\p{N}_@;]|\.\p{L})/u;
const mentioned = (parts, i) => {
  if (!MENTION.test(parts[i]) || QUOTED.test(parts.slice(i + 1).join(''))) return false;
  const nat = pair.native();
  const full = parts[i].slice(1);
  const name = full.replace(/[,:]$/, '');
  const known = lang.zipf('en', name.toLowerCase());
  if (name.length < 4 && known >= 5.5) return false;
  if (/\p{L}/u.test(layouts.convert('@', 'en', nat))) {
    const whole = layouts.convert(`@${name}`, 'en', nat).toLowerCase();
    if (known < 3 || lang.zipf(nat, whole) > 0 || lang.validWord(nat, whole)) return false;
  }
  return !layouts.variants().some(v => [name, full].some(part => {
    const word = layouts.convert(part, 'en', nat, v).toLowerCase();
    if (!/^[\p{L}\p{M}]+$/u.test(word)) return false;
    if (word === part.toLowerCase()) return lang.zipf(nat, word) >= Math.max(4.5, known + 1);
    return lang.zipf(nat, word) >= Math.max(2.5, known + 0.5) || (known === 0 && word.length > 4 && lang.validWord(nat, word));
  }));
};
const STRUCK = /(?:^|\s)~~(?=[^\s~])[^\n~]*[^\s~]~~(?=$|[\s.,!?;:)])/;
const RANGES = {
  L: 'A-Za-z\u00aa\u00b5\u00ba\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u0250-\u02c1\u02c6-\u02d1\u02e0-\u02e4\u02ec\u02ee\u0370-\u0374\u0376-\u037d\u037f\u0386\u0388-\u03f5\u03f7-\u03ff\u0400-\u0481\u048a-\u052f\u0531-\u0559\u0560-\u0588\u05d0-\u05f2\u0620-\u064a\u066e\u066f\u0671-\u06d3\u06d5\u06e5\u06e6\u06ee\u06ef\u06fa-\u06fc\u06ff\u0750-\u077f\u0904-\u0939\u093d\u0950\u0958-\u0961\u0971-\u097f\u0e01-\u0e30\u0e32\u0e33\u0e40-\u0e46\u10a0-\u10fa\u10fc-\u10ff\u1100-\u11ff\u1c90-\u1cbf\u1e00-\u1fbc\u1fbe\u1fc2-\u1fcc\u1fd0-\u1fdb\u1fe0-\u1fec\u1ff2-\u1ffc\u3041-\u3096\u309d-\u309f\u30a1-\u30fa\u30fc-\u30ff\u3131-\u318e\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7a3\ufb1d\ufb1f-\ufb28\ufb2a-\ufb4f\ufb50-\ufbb1\ufbd3-\ufd3d\ufd50-\ufd8f\ufd92-\ufdc7\ufdf0-\ufdfb\ufe70-\ufefc',
  M: '\u0300-\u036f\u0483-\u0489\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u0900-\u0903\u093a-\u093c\u093e-\u094f\u0951-\u0957\u0962\u0963\u0e31\u0e34-\u0e3a\u0e47-\u0e4e\u3099\u309a\ufb1e',
  N: '0-9\u00b2\u00b3\u00b9\u00bc-\u00be\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\u0e50-\u0e59',
};

function lean(source) {
  let inside = false;
  return source.replace(/\\p\{([LMN])\}|\\[^]|[[\]]/g, (all, kind) => {
    if (kind) return inside ? RANGES[kind] : `[${RANGES[kind]}]`;
    if (all === '[') inside = true;
    else if (all === ']') inside = false;
    return all;
  });
}

const APOSTROPHE = /(?<=\p{Script=Latin}\p{M}*)['’](?=\p{Script=Latin})/gu;
const straight = text => text.replace(/(?<=\p{Script=Latin}\p{M}*)’(?=\p{Script=Latin})/gu, "'");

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
    be: SHARED.concat([['ye', 'е'], ['je', 'е'], ['ie', 'е'], ['yo', 'ё'], ['jo', 'ё'], ['io', 'ё'], ['g', 'г'], ['h', 'г'], ['h', 'х'], ['e', 'э'], ['i', 'і'], ['i', 'й'], ['y', 'ы'], ['y', 'й'], ['u', 'ў'], ['w', 'ў'], ["'", "'"]]),
    mn: SHARED.concat([['ye', 'е'], ['je', 'е'], ['yo', 'ё'], ['jo', 'ё'], ['g', 'г'], ['h', 'х'], ['e', 'э'], ['i', 'и'], ['i', 'й'], ['i', 'ь'], ['y', 'ы'], ['y', 'й'], ['j', 'ж'], ['dj', 'ж'], ['z', 'з'], ['o', 'ө'], ['u', 'ү'], ['v', 'ү'], ['w', 'в'], ['f', 'ө']]),
    el: [
      ['th', 'θ'], ['ps', 'ψ'], ['ks', 'ξ'], ['ch', 'χ'], ['kh', 'χ'], ['ph', 'φ'], ['ou', 'ου'], ['ai', 'αι'], ['ei', 'ει'], ['oi', 'οι'],
      ['av', 'αυ'], ['af', 'αυ'], ['ev', 'ευ'], ['ef', 'ευ'], ['au', 'αυ'], ['eu', 'ευ'], ['mp', 'μπ'], ['nt', 'ντ'], ['gk', 'γκ'],
      ['a', 'α'], ['b', 'β'], ['b', 'μπ'], ['g', 'γ'], ['d', 'δ'], ['d', 'ντ'], ['e', 'ε'], ['e', 'αι'], ['z', 'ζ'], ['h', 'η'], ['h', 'χ'],
      ['i', 'ι'], ['i', 'η'], ['i', 'υ'], ['i', 'ει'], ['i', 'οι'], ['k', 'κ'], ['l', 'λ'], ['m', 'μ'], ['n', 'ν'], ['x', 'χ'], ['x', 'ξ'],
      ['o', 'ο'], ['o', 'ω'], ['p', 'π'], ['r', 'ρ'], ['s', 'σ'], ['t', 'τ'], ['y', 'υ'], ['f', 'φ'], ['v', 'β'], ['w', 'ω'], ['u', 'ου'],
      ['u', 'υ'], ['c', 'κ'], ['q', 'κ'], ['j', 'ξ'], ['8', 'θ'], ['3', 'ξ'],
    ],
    sr: [
      ['lj', 'љ'], ['nj', 'њ'], ['dž', 'џ'], ['dz', 'џ'], ['dj', 'ђ'], ['đ', 'ђ'], ['č', 'ч'], ['ć', 'ћ'], ['š', 'ш'], ['ž', 'ж'], ['a', 'а'], ['b', 'б'], ['v', 'в'],
      ['g', 'г'], ['d', 'д'], ['e', 'е'], ['z', 'з'], ['z', 'ж'], ['i', 'и'], ['j', 'ј'], ['k', 'к'], ['l', 'л'], ['m', 'м'], ['n', 'н'], ['o', 'о'], ['p', 'п'],
      ['r', 'р'], ['s', 'с'], ['s', 'ш'], ['t', 'т'], ['u', 'у'], ['f', 'ф'], ['h', 'х'], ['c', 'ц'], ['c', 'ч'], ['c', 'ћ'],
    ],
  };
  const LATIN = { sr: 'A-Za-zčćđšžČĆĐŠŽ' };
  const TWIN = new Set(['bg', 'el']);
  const res = {};
  const latinRes = code => {
    if (!res[code]) {
      const c = LATIN[code] || 'A-Za-z';
      const more = code === 'el' ? `${c}83` : c;
      res[code] = {
        letter: new RegExp(`[${c}]`), letters: new RegExp(`[${c}]`, 'g'), lead: new RegExp(`^[^${more}]+`), tail: new RegExp(`[^${more}${code === 'el' ? '' : "'"}]+$`),
        word: code === 'el' ? /^[A-Za-z83]*[A-Za-z][A-Za-z83]*$/ : new RegExp(`^[${c}]+(?:'+[${c}]+)*'?$`),
        run: code === 'el' ? /(?<![\dA-Za-z])[A-Za-z83]*[A-Za-z][A-Za-z83]*/g : new RegExp(`[${c}]+(?:['ʻʼ‘’]+[${c}]+)*['ʻʼ‘’]?`, 'g'),
      };
    }
    return res[code];
  };
  const SOFT = /[бвгґдзклмнпрстфхцчшщ]$/;
  const SPLIT = { ru: ['ь', 'ъ'], uk: ['ь', "'"], be: ['ь', "'"] };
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
    if (rules && w.length <= 40 && latinRes(code).word.test(w)) walk(0, '', 0);
    if (memo.size > 20000) memo.clear();
    memo.set(key, top);
    return top;
  }

  function sentences(text) {
    const code = pair.native();
    if (!RULES[code] || !/[A-Za-z]/.test(text)) return [];
    if (last.text === text && last.code === code) return last.list;
    const own = latinRes(code);
    const list = [];
    const twin = TWIN.has(code);
    for (const m of text.matchAll(/[\s\S]+?(?:[.!?…]+(?=\s+["'«(\[]*[A-ZА-ЯЁ]|\s*$)|\n|$)/g)) {
      if (!m[0]) break;
      let nat = 0;
      let en = 0;
      let total = 0;
      let typed = 0;
      let only = 0;
      let alt = 0;
      let said = 0;
      let keyed = 0;
      let both = 0;
      for (const raw of m[0].split(/\s+/)) {
        const token = raw.length > 60 ? raw : raw.replace(/(?<=[A-Za-z])[ʻʼ‘’](?=[A-Za-z]|$)/g, "'");
        if (code === 'bg' && /^[("«]*[vw][,.!;:?)"»]*$/i.test(token)) {
          total++;
          if (/v/i.test(token)) said++;
          else keyed++;
          continue;
        }
        if ((token.match(own.letters) || []).length < 2 && !(code === 'el' && /^[("«]*8a[,.!;?)"»]*$/i.test(token))) continue;
        if (token.length > 60) {
          total++;
          continue;
        }
        total++;
        if (sign(token)) typed++;
        else if (code === 'sr' && (/[A-Za-z.,!?]@(?![\w.@-])|^[:;][A-Za-z]/.test(token) || (token.match(/[A-Za-z\[\];'\\]+/g) || []).some(slip))) typed += 3;
        if (code === 'sr' && /[čćđšž]/i.test(token)) {
          nat++;
          only++;
          continue;
        }
        const word = token.replace(own.lead, '').replace(own.tail, '');
        if (!own.word.test(word) || (word === word.toUpperCase() && word.length <= 4)) continue;
        const ez = lang.zipf('en', word.replace(/'+$/, ''));
        const hit = best(word, code);
        const nz = hit.word.length >= 2 || hit.word === 'я' ? hit.z : 0;
        const size = word.replace(/'/g, '').length;
        const floor = size <= 2 ? 5 : size === 3 ? 4 : 3;
        const lz = layoutZ(word, code);
        if (twin) {
          const sound = hit.z > 0 || best(word, code, true).z > 0;
          const keys = lz > 0 || layoutValid(word, code);
          if (sound && keys) both++;
          else if (sound) said++;
          else if (keys) keyed++;
        }
        if (nz >= floor && nz >= ez + 1) {
          nat++;
          if (lz < floor) only++;
        } else if (ez >= 3 && ez >= nz + 1) en++;
        else if (lz >= floor && nz < floor) alt++;
        else if (!lz && ez < 3 && size >= 5 && best(word, code, true).z > 0 && !layoutValid(word, code)) only++;
      }
      list.push({ a: m.index, b: m.index + m[0].length, nat: code === 'sr' || (only > 0 && alt * 3 <= nat) ? nat : Math.min(nat, 1), en, total, typed, only, said, keyed, both });
    }
    const all = list.reduce((t, x) => t + x.total, 0);
    const theirs = list.reduce((t, x) => t + x.nat, 0);
    const signs = list.reduce((t, x) => t + x.typed, 0);
    if (signs > all / 40 || theirs * 10 < all * 3) for (const x of list) x.nat = Math.min(x.nat, 0);
    else for (const x of list) if (x.typed) x.nat = Math.min(x.nat, 0);
    last = { text, code, list };
    return list;
  }

  function slip(w) {
    const low = w.toLowerCase();
    if (!/[qwxy\[\];'\\]/.test(low) || lang.zipf('en', low) >= 3) return false;
    const core = low.replace(/^'+|[;']+$/g, '');
    return (/[čćđšž]/.test(low) ? ['latin'] : ['', 'latin']).some(v => {
      const whole = layouts.convert(low, 'en', 'sr', v).replace(/[čćđšž]/g, ch => ({ č: 'ч', ć: 'ћ', đ: 'ђ', š: 'ш', ž: 'ж' })[ch]);
      const z = Math.max(lang.zipf('sr', whole), lang.validWord('sr', whole) ? 1 : 0);
      return z > 0 && (core === low || z > best(core, 'sr').z);
    });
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
  const brief = text => sentences(text).filter(x => x.nat === 1 && x.only > 0 && !x.typed && !x.en && x.total <= 2).map(x => [x.a, x.b]);
  const spoken = text => (TWIN.has(pair.native()) ? sentences(text).filter(x => !x.typed && x.said > x.keyed * 2 && x.said + x.both > x.en && (x.said + x.both) * 3 >= x.total * 2).map(x => [x.a, x.b]) : []);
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
    const heard = spoken(text);
    if (!spans(text).length && !brief(text).length && !heard.length) return text;
    let out = '';
    let last = 0;
    for (const x of sentences(text).filter(y => (y.nat >= 1 && y.nat > y.en) || inside(heard, y.a))) {
      let part = text.slice(x.a, x.b).replace(latinRes(code).run, (w, at) => {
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

  return { best, spans, spoken, inside, english, plain, word, convert, slip };
})();

const near = (() => {
  const TOKEN = /[\p{L}\p{M}]+(?:['’‘][\p{L}\p{M}]+)*['’‘]?|\d+(?:[.,]\d+)*|\.{2,}|[…“”„«»"–—.,!?;:()-]/gu;
  const JOINED = /[\p{L}\p{M}]+(?:['’‘-][\p{L}\p{M}]+)*['’‘]?|\d+(?:[.,]\d+)*|\.{2,}|[…“”„«»"–—.,!?;:()-]/gu;
  const CHOICE = 2;
  const KNOWN = 3.5;
  const sets = {};

  function sections(name) {
    let buf;
    try {
      buf = store.buffer(name);
    } catch {
      return [];
    }
    const out = [];
    let from = buf[0] === 61 ? 1 : 0;
    for (let next = 0; next >= 0; from = next + 2) {
      next = buf.indexOf('\n=', Math.max(0, from - 1));
      const start = from;
      const stop = next < 0 ? buf.length : next + 1;
      const line = buf.indexOf(10, start);
      const text = (a, b) => buf.toString('utf8', a, Math.min(b, stop));
      out.push({
        mark: String.fromCharCode(buf[start] || 0),
        whole: () => text(start, stop),
        head: line >= 0 && line < stop ? text(start, line) : null,
        second: () => text(line + 1, buf.indexOf(10, line + 1)),
        body: () => text(line + 1, stop),
        rest: () => text(buf.indexOf(10, line + 1) + 1, stop),
      });
      if (next < 0) break;
    }
    return out;
  }

  function load(code) {
    if (sets[code]) return sets[code];
    const words = new Map();
    const forms = [];
    let list = null;
    const known = sections(`near_${code}.txt`);
    if (known.length && known[0].mark === '@') {
      try {
        list = store.buffer(`kin_${code}.txt`);
      } catch {}
    }
    for (const part of known.concat(sections(`root_${code}.txt`))) {
      if (part.head === null) continue;
      if (part.mark === '@') {
        for (const line of part.whole().split('\n')) {
          const [id, own, cut, stem, ...to] = line.slice(1).split(' ');
          if (own) forms[id] = { own, cut: Number(cut), stem, to: to.map(x => x.split(':')) };
        }
        continue;
      }
      if (part.mark === ':') {
        const rule = { bias: Number(part.head.slice(1)), raw: part.rest, table: null, wide: true };
        for (const item of part.second().split(' ')) {
          const [first, second, forth, back] = item.split('/');
          for (const [from, to, sign, limit] of [[first, second, 1, forth], [second, first, -1, back]]) {
            if (limit === '-') continue;
            if (!words.has(from)) words.set(from, []);
            words.get(from).push({ to, sign, limit: Number(limit), rule });
          }
        }
        continue;
      }
      const [first, second, bias, forth, back, bare, alone] = part.head.split('|');
      const rule = { bias: Number(bias), raw: part.body, table: null };
      for (const [from, to, sign, limit] of [[first, second, 1, forth], [second, first, -1, back]]) {
        if (limit === '-' && !bare) continue;
        if (!words.has(from)) words.set(from, []);
        words.get(from).push({ to, sign, limit: limit === '-' ? Infinity : Number(limit), rule, bare: bare ? Number(bare) : Infinity, alone: alone ? Number(alone) : Infinity });
      }
    }
    sets[code] = { words, forms, list, seen: new Map(), double: new Set([...words.keys()].filter(w => w.includes(' ')).map(w => w.split(' ')[0])), joined: pair.script(code) === 'Cyrillic' || [...words.keys()].some(w => w.includes('-')) };
    return sets[code];
  }

  function table(rule) {
    if (!rule.table) {
      rule.table = new Map();
      for (const line of rule.raw().split('\n')) {
        const [head, ...list] = line.split(' ');
        const weight = Number(head.slice(1)) / 10;
        for (const w of list) rule.table.set(head[0] + w, weight);
      }
      rule.raw = null;
    }
    return rule.table;
  }

  function formOf(list, word) {
    const target = Buffer.from(word, 'utf8');
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const start = mid === 0 ? 0 : list.lastIndexOf(10, mid - 1) + 1;
      let end = list.indexOf(10, mid);
      if (end < 0) end = list.length;
      const gap = list.indexOf(32, start);
      const cmp = Buffer.compare(list.subarray(start, gap), target);
      if (cmp === 0) return Number(list.toString('latin1', gap + 1, end));
      if (cmp < 0) lo = end + 1;
      else hi = start;
    }
    return -1;
  }

  function kin(set, word) {
    if (!set.list) return null;
    if (set.seen.has(word)) return set.seen.get(word);
    const form = word.length > 3 ? set.forms[formOf(set.list, word)] : undefined;
    let found = null;
    if (form) {
      const head = word.slice(0, word.length - form.cut);
      const ways = (set.words.get(form.own) || []).flatMap(way => form.to.filter(([kind]) => kind === way.to).map(([, end]) => ({ ...way, own: form.own, kind: way.to, to: head + end })));
      if (ways.length) found = { stem: head + form.stem, ways };
    }
    if (set.seen.size > 20000) set.seen.clear();
    set.seen.set(word, found);
    return found;
  }

  const plain = w => {
    if (/^\d/.test(w)) return '#';
    if (/^[….]/.test(w)) return '.';
    if (/^[“”„«»"]/.test(w)) return '"';
    if (/^[–—-]/.test(w)) return '-';
    return w.toLowerCase().replace(/i̇/g, 'i').replace(/[’‘]/g, "'").replace(/'+$/, '').replace(/ё/g, 'е');
  };

  const EDGE = { w: '^', three: '', two: '' };
  const LAST = { w: '$', three: '', two: '' };

  function token(m) {
    const w = plain(m[0]);
    const letters = w.length >= 5 && !w.includes('-') ? [...w] : [];
    const long = letters.length >= 5;
    return { w, at: m.index, end: m.index + m[0].length, three: long ? `~${letters.slice(-3).join('')}` : '', two: long ? `~${letters.slice(-2).join('')}` : '' };
  }

  function signs(list, k, size, stem) {
    const at = j => (j < 0 ? EDGE : j >= list.length ? LAST : list[j]);
    const [p1, p2, p3, n1, n2, n3] = [at(k - 1), at(k - 2), at(k - 3), at(k + size), at(k + size + 1), at(k + size + 2)];
    const out = [`a${p1.w}`, `b${n1.w}`, `c${p2.w}`, `d${n2.w}`, `e${p2.w}_${p1.w}`, `f${n1.w}_${n2.w}`, `g${p1.w}_${n1.w}`];
    if (stem) out.push(`k${stem}`);
    if (n1.three) out.push(`h${n1.three}`, `l${p1.w}_${n1.three}`, `p${n1.two}`);
    if (p1.three) out.push(`i${p1.three}`, `m${p1.three}_${n1.w}`, `o${p1.two}`);
    if (p1.three && n1.three) out.push(`n${p1.three}_${n1.three}`);
    if (p2.three) out.push(`q${p2.three}`);
    if (n2.three) out.push(`r${n2.three}`);
    out.push(`s${p2.three || p2.w}_${p1.three || p1.w}`, `t${n1.three || n1.w}_${n2.three || n2.w}`);
    for (const w of new Set([p1.w, p2.w, p3.w, n1.w, n2.w, n3.w])) if (w !== '^' && w !== '$') out.push(`j${w}`);
    return out;
  }

  const ENDINGS = new Set(('иями аешь яешь уешь аете яете уете ями ами иях ием ией ого его ому ему ыми ими ешь ишь ете ите ают яют уют ала яла ила ела ыла ало яло ило ело али яли или ели ыли '
    + 'ать ять ить еть уть ыть ает яет ует аем яем уем ьев ьям ьях ьем йте ях ах ий ый ой ей ая яя ое ее ые ие ых их ым им ом ем ам ям ую юю ою ею ют ут ат ят ет ит ал ял ил ел ыл ул '
    + 'ть ов ев ью ья ье ии ия ию а я о е и ы у ю ь й').split(' '));

  function root(word) {
    const w = word.length > 5 ? word.replace(/с[яь]$/, '') : word;
    for (let cut = 4; cut > 0; cut--) if (w.length - cut > 2 && ENDINGS.has(w.slice(-cut))) return w.slice(0, -cut);
    return w;
  }

  function about(list, k, size) {
    const out = new Set();
    for (const step of [-1, 1]) {
      for (let j = step < 0 ? k - 1 : k + size, n = 0; n < 6 && list[j] && !/^[.!?]$/.test(list[j].w); j += step, n++) {
        if (!/^[,;:()"-]$/.test(list[j].w)) out.add(`u${root(list[j].w)}`);
      }
    }
    return out;
  }

  function split(text, joined) {
    const list = [];
    for (const m of text.matchAll(joined ? JOINED : TOKEN)) {
      const t = token(m);
      const last = list[list.length - 1];
      if (last && ((last.w === '.' && t.w === '.') || (last.w === '#' && last.end === t.at && /^\p{L}/u.test(t.w)))) last.end = t.end;
      else list.push(t);
    }
    return list;
  }

  const lean = (way, seen) => {
    const weights = table(way.rule);
    let sum = way.rule.bias;
    for (const sign of seen) sum += weights.get(sign) || 0;
    return sum * way.sign;
  };

  function choose(text, index, length, options, code) {
    const set = load(code);
    const [option] = options;
    const kind = option ? kin(set, option) : null;
    const rivals = kind ? kind.ways.filter(way => options.includes(way.to)) : [];
    if (!rivals.length) return null;
    const from = Math.max(0, index - 160);
    const list = split(text.slice(from, index + length + 160), set.joined);
    const k = list.findIndex(t => t.at === index - from);
    if (k < 0) return null;
    const end = list[k].w.slice(-2);
    const seen = signs(list, k, 1, kind.stem);
    let best = null;
    for (const way of rivals) {
      const turn = lean(way, seen);
      if (!best || turn > best.turn) best = { turn, way };
    }
    if (best.turn > (option.endsWith(end) ? best.way.limit : CHOICE)) return best.way.to;
    return option.endsWith(end) || best.turn < -CHOICE ? option : null;
  }

  function scan(text, code, slack, apart) {
    const set = load(code);
    const { words, double, joined } = set;
    const found = [];
    if (!words.size) return found;
    const list = split(text, joined);
    list.forEach((t, k) => {
      const next = list[k + 1];
      for (const size of double.has(t.w) && next && /^[ \u00a0]+$/.test(text.slice(t.end, next.at)) ? [2, 1] : [1]) {
        const kind = size === 1 && !apart ? kin(set, t.w) : null;
        const ways = (kind ? kind.ways : []).concat(words.get(size === 2 ? `${t.w} ${next.w}` : t.w) || []).filter(way => !apart || size === 2 || way.to.includes(' '));
        if (!ways.length) continue;
        const seen = signs(list, k, size, kind && kind.stem);
        if (ways.some(way => way.rule.wide)) seen.push(...about(list, k, size));
        if (size === 1 && !seen.some(sign => sign[0] === 'j' && /\p{L}/u.test(sign.slice(1)))) continue;
        let best = null;
        for (const way of ways) {
          const over = lean(way, seen) - way.limit;
          if (over > -slack && (!best || over > best.over)) best = { over, to: way.to, kind: way.kind };
        }
        if (!best) continue;
        found.push({ k, from: text.slice(t.at, size === 2 ? next.end : t.end), to: best.to, sure: best.over > 0, over: best.over, kind: best.kind, index: t.at, before: list[k - 1] ? list[k - 1].w : '^', after: list[k + size] ? list[k + size].w : '$' });
        break;
      }
    });
    return found.filter((h, i) => ![-3, -2, -1, 1, 2, 3].some(d => found[i + d] && Math.abs(found[i + d].k - h.k) <= 3 && found[i + d].over > h.over));
  }

  function ways(text, code) {
    const set = load(code);
    const found = [];
    if (!set.words.size) return found;
    const list = split(text, set.joined);
    list.forEach((t, k) => {
      const kind = kin(set, t.w);
      const all = (kind ? kind.ways : []).concat(set.words.get(t.w) || []).filter(way => !way.to.includes(' '));
      if (!all.length) return;
      const seen = signs(list, k, 1, kind && kind.stem);
      if (all.some(way => way.rule.wide)) seen.push(...about(list, k, 1));
      if (!seen.some(sign => sign[0] === 'j' && /\p{L}/u.test(sign.slice(1)))) return;
      for (const way of all) {
        found.push({ index: t.at, end: t.end, from: t.w, to: way.to, kind: way.kind || '', key: `${way.own || t.w}|${way.kind || way.to}`, turn: lean(way, seen), limit: way.limit, bare: way.bare, alone: way.alone, before: list[k - 1] ? list[k - 1].w : '^', after: list[k + 1] ? list[k + 1].w : '$' });
      }
    });
    return found;
  }

  const breaks = {};
  const OBJECTION = -2;
  const LISTED = /^[^.!?\n]*(?<![а-яё])то(?![а-яё-])/i;
  const CONDITION = /(?<![а-яё])(?:если|когда|раз|коли|поскольку|как|хотя|что|кто|чем)(?![а-яё])[^.!?\n]*$/i;

  function loadBreaks(code) {
    if (breaks[code] !== undefined) return breaks[code];
    const words = new Map();
    const after = new Map();
    const phrases = new Map();
    const before = new Set();
    const asked = {};
    const openers = new Map();
    const aux = new Set();
    const whole = [];
    const start = [];
    let calls = null;
    let tail = null;
    let held = null;
    for (const piece of sections(`comma_${code}.txt`)) {
      const part = '@^/<&?%'.includes(piece.mark) ? piece.whole() : '';
      if (part[0] === '@') {
        for (const w of part.slice(1).trim().split(' ')) before.add(w);
        continue;
      }
      if (part[0] === '^') {
        const [any, verb, pairs, it, greet, people, me, you, self, last, not, speak] = part.slice(1).split('\n').map(line => new Set(line.split('|')));
        calls = { any, verb, pairs, it, greet, people, me, you, self, last, not, speak };
        continue;
      }
      if (part[0] === '/') {
        for (const line of part.slice(1).trim().split('\n')) whole.push(line.split('\t').map(x => new RegExp(x, 'iu')));
        continue;
      }
      if (part[0] === '<') {
        for (const [least, re] of part.slice(1).trim().split('\n').map(line => line.split('\t'))) start.push({ least: Number(least), re: new RegExp(re, 'u') });
        continue;
      }
      if (part[0] === '&') {
        const [heads, ends, more = ''] = part.slice(1).split('\n');
        for (const w of more.split(' ')) aux.add(w);
        for (const group of heads.split('|')) {
          const list = group.replace('+', '').split(' ');
          for (const w of list) openers.set(w, { name: list[0], first: group[0] === '+' });
        }
        tail = ends ? new RegExp(`.(?:${ends.replace(/ /g, '|')})$`, 'u') : /(?!)/;
        continue;
      }
      if (part[0] === '?') {
        [asked.verbs, asked.words, asked.links] = part.slice(1).trim().split('\n').map(line => new Set(line.split(' ')));
        continue;
      }
      if (part[0] === '%') {
        for (const phrase of part.slice(1).trim().split('|')) {
          const [head, ...rest] = phrase.split(' ');
          if (!phrases.has(head)) phrases.set(head, []);
          phrases.get(head).push(rest);
        }
        for (const list of phrases.values()) list.sort((x, y) => y.length - x.length);
        continue;
      }
      if (piece.head === null) continue;
      const [names, bias, limit, within = limit] = piece.head.split('|');
      const way = { sign: 1, limit: Number(limit), within: Number(within), rule: { bias: Number(bias), raw: piece.body, table: null }, bound: names[0] === '*', wide: names[0] === '~', verb: names[0] === '!' };
      if (names === '+') held = way;
      else for (const w of names.replace(/^[*>~!]/, '').split(' ')) (names[0] === '>' ? after : words).set(w, way);
    }
    breaks[code] = words.size ? { words, after, phrases, before, held, asked: asked.verbs ? asked : null, openers, tail, aux, whole, start, calls, joined: pair.script(code) === 'Cyrillic' } : null;
    return breaks[code];
  }

  function follow(set, list, word) {
    let clause = { opener: null, far: 0, verbs: 0, all: 0 };
    return list.map(t => {
      const { opener, far, verbs, all } = clause;
      if (!word(t)) clause = { opener: null, far: 0, verbs: 0, all: 0 };
      else if (set.openers.has(t.w)) clause = { opener: set.openers.get(t.w), far: 0, verbs: 0, all };
      else {
        const way = set.words.get(t.w);
        const verb = Boolean(way && way.verb) || set.tail.test(t.w) || set.aux.has(t.w);
        clause = { opener, far: far + 1, verbs: Math.min(2, verbs + verb), all: Math.min(3, all + verb) };
      }
      return clause;
    });
  }

  function called(text, list, calls, word, apart) {
    const out = [];
    const joined = i => word(list[i]) && word(list[i + 1]) && apart(list[i], list[i + 1]);
    const known = (set, w) => set.has(w.replace(/_/g, ' '));
    for (let i = 0; i + 1 < list.length; i++) {
      if (!joined(i) || (i > 0 && !/^[.!?]$/.test(list[i - 1].w) && !text.slice(list[i - 1].end, list[i].at).includes('\n'))) continue;
      const two = `${list[i].w} ${list[i + 1].w}`;
      const wide = joined(i + 1) && (known(calls.pairs, two) || known(calls.greet, two));
      const end = wide ? i + 1 : i;
      const head = (wide ? two : list[i].w).replace(/_/g, ' ');
      const next = list[end + 1].w;
      const last = !joined(end + 1);
      const you = calls.you.has(next);
      const fits = calls.greet.has(head) && calls.people.has(next) && (last || !calls.last.has(head));
      if (fits) out.push(list[end].end);
      else if (last || calls.not.has(`${head} ${next}`)) continue;
      else if (calls.self.has(next)) {
        if (calls.it.has(head)) out.push(list[end].end);
      } else if (you || calls.me.has(next)) {
        if (calls.any.has(head) || ((calls.pairs.has(head) || calls.verb.has(head)) && !(you && calls.verb.has(head))) || (calls.people.has(head) && calls.speak.has(next))) out.push(list[end].end);
      }
    }
    return out;
  }

  function gaps(text, code, note) {
    const set = loadBreaks(code);
    const found = new Map();
    if (!set) return found;
    const apart = (a, b) => /^[ \t\u00a0]+$/.test(text.slice(a.end, b.at));
    const forced = [];
    const list = [];
    const raw = split(text, set.joined);
    for (let i = 0; i < raw.length; i++) {
      const rest = (set.phrases.get(raw[i].w) || []).find(more => more.every((w, j) => raw[i + j + 1] && raw[i + j + 1].w === w && apart(raw[i + j], raw[i + j + 1])));
      const last = raw[i + (rest ? rest.length : 0)];
      const t = { w: rest ? [raw[i].w, ...rest].join('_') : raw[i].w, at: raw[i].at, end: last.end, three: '', two: '' };
      const letters = [...t.w];
      if (letters.length >= 5) {
        t.three = `~${letters.slice(-3).join('')}`;
        t.two = `~${letters.slice(-2).join('')}`;
      }
      list.push(t);
      if (rest) i += rest.length;
    }
    const word = t => t && /[\p{L}\p{N}#]/u.test(t.w);
    const clauses = set.tail ? follow(set, list, word) : null;
    const around = (k, size, stem) => {
      const seen = signs(list, k, size, stem);
      if (!clauses || k < 1) return seen;
      const { opener, far, verbs, all } = clauses[k - 1];
      const distance = far <= 3 ? far : far <= 5 ? 4 : far <= 8 ? 5 : far <= 12 ? 6 : 7;
      if (opener) seen.push(`u${opener.name}`, `v${opener.name}_${stem}`, `w${opener.name}_${distance}${verbs}`, `y${opener.name}_${list[k - 1].three || list[k - 1].w}`);
      seen.push(`x=${all}_${stem}`);
      return seen;
    };
    const asks = k => {
      if (!set.asked || !set.asked.words.has(list[k].w) || !word(list[k + 1]) || !apart(list[k], list[k + 1])) return false;
      let j = k - 1;
      while (j > 0 && k - j < 4 && !set.asked.verbs.has(list[j].w) && set.asked.links.has(list[j].w)) j--;
      return set.asked.verbs.has(list[j].w);
    };
    const put = (at, way, k, size, name, sure) => {
      const score = lean(way, around(k, size, list[k].w));
      const clause = clauses && k > 0 ? clauses[k - 1] : null;
      const inside = Boolean(clause && clause.verbs && clause.opener && clause.opener.first);
      const limit = inside ? way.within : way.limit;
      const old = found.get(at) || { hit: false, low: Infinity, score: -Infinity };
      const hit = old.hit || score > (sure ? Math.min(-1.5, limit) : limit);
      const low = Math.min(old.low, score);
      if (note) note(at, name, score, inside);
      found.set(at, { hit, low, sure: hit && low > OBJECTION, score: Math.max(old.score, score) });
    };
    list.forEach((t, k) => {
      const small = text[t.at] === text[t.at].toLowerCase() || (code === 'en' && /^i(?:'|$)/.test(t.w));
      const next = list[k + 1];
      const closing = set.after.get(t.w);
      if (closing && word(next) && apart(t, next)) put(t.end, closing, k, 1, `>${t.w}`);
      if (set.start.length && small && k > 1 && word(list[k - 1]) && apart(list[k - 1], t)) {
        const { opener, far, verbs } = clauses[k - 1];
        if (opener && opener.first && far && set.start.some(({ least, re }) => verbs >= least && re.test(text.slice(t.at, t.at + 40)))) forced.push(list[k - 1].end);
      }
      let way = small && k > 0 ? set.words.get(t.w) : null;
      if (!way && small && k > 0 && apart(list[k - 1], t) && asks(k)) found.set(list[k - 1].end, { hit: true, low: 0, sure: true, score: 0 });
      if (!way || (code === 'ru' && t.w === 'то' && LISTED.test(text.slice(t.end, t.end + 60)) && !CONDITION.test(text.slice(Math.max(0, t.at - 160), t.at)))) return;
      let at = k;
      if (way.bound && set.held && set.before.has(list[k - 1].w) && apart(list[k - 1], t)) {
        at = k - 1;
        way = set.held;
      }
      const last = list[at - 1];
      if (way.wide && [2, 3].some(d => list[at - d] && list[at - d].w === ',')) return;
      if (t.w === 'de' && last && next && /^\p{Lu}/u.test(text.slice(last.at)) && /^\p{Lu}/u.test(text.slice(next.at))) return;
      if (word(last) && apart(last, list[at])) put(last.end, way, at, k - at + 1, at < k ? `+${t.w}` : t.w, at === k && asks(k));
    });
    if (set.calls) forced.push(...called(text, list, set.calls, word, apart));
    for (const at of forced) found.set(at, { hit: true, low: 0, sure: true, score: 9 });
    if (set.whole.length) {
      for (const [at, gap] of found) if (gap.sure && set.whole.some(([left, right]) => right.test(text.slice(at, at + 40)) && left.test(text.slice(Math.max(0, at - 30), at)))) gap.sure = false;
    }
    return found;
  }

  function anglophone(text, at) {
    const from = Math.max(...['.', '!', '?', '\n'].map(mark => text.lastIndexOf(mark, at - 1))) + 1;
    const size = text.slice(at).search(/[.!?\n]/);
    const line = text.slice(from, size < 0 ? text.length : at + size);
    const found = line.match(/\p{L}+(?:['’]\p{L}+)*/gu) || [];
    return found.length > 1 && found.filter(w => w.length < 3 || /['’]/.test(w) || lang.zipf('en', w.toLowerCase()) >= KNOWN).length * 5 >= found.length * 4;
  }

  function pauses(text, code) {
    if (code === 'en' && !/[a-z] [a-z]/i.test(text)) return { out: text, count: 0 };
    const own = at => {
      if (code === 'en') return pair.latinOnly() ? latin.sentenceLang(text, at - 1) === 'en' : anglophone(text, at);
      return pair.script(code) !== 'Latin' || latin.sentenceLang(text, at - 1) !== 'en';
    };
    const spots = [...gaps(text, code)].filter(([at, gap]) => gap.sure && own(at)).map(([at]) => at).sort((a, b) => a - b);
    let out = '';
    let from = 0;
    for (const at of spots) {
      out += `${text.slice(from, at)},`;
      from = at;
    }
    return { out: out + text.slice(from), count: spots.length };
  }

  return { scan, ways, choose, gaps, pauses, root, reset: () => { for (const map of [sets, breaks]) for (const code in map) delete map[code]; } };
})();

const sense = (() => {
  const TOKENS = /[а-яё]+(?:-[а-яё]+)*|[a-z][\w.\-/@:]*|\d+(?:[.,:/]\d+)*|[.!?…]+|\n+|,|[:;]|(?<=\s)[-–—](?=\s)/gi;
  const COMMON = 0.75;
  const RAREST = -19;
  const OFTEN = 5;
  let model = null;
  const inner = new Map();
  const outer = new Map();

  function hash(name) {
    let h = model.seed;
    for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  function open(buf) {
    model = false;
    inner.clear();
    outer.clear();
    if (buf.length < 32 || buf.toString('latin1', 0, 4) !== 'KLS1') return model;
    const [d, side, deep] = [4, 6, 8].map(i => buf.readUInt16LE(i));
    const [n, seed] = [12, 16].map(i => buf.readUInt32LE(i));
    const [slope, base, unit] = [20, 24, 28].map(i => buf.readFloatLE(i));
    let at = 32;
    const take = size => {
      at += size;
      return buf.subarray(at - size, at);
    };
    const keys = new Uint32Array(n);
    const raw = take(n * 4);
    for (let i = 0; i < n; i++) keys[i] = raw.readUInt32LE(i * 4);
    const steps = { inner: take(n), outer: take(n) };
    const lean = take(n);
    const cells = { inner: take(n * d / 2), outer: take(n * d / 2) };
    const matrix = (rows, cols, out, put) => {
      const scale = take(4).readFloatLE(0);
      const src = take(rows * cols);
      for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) out[put(i, j)] = src.readInt8(i * cols + j) * scale;
      return out;
    };
    const span = side * 2 * d;
    const turns = new Float64Array(d * span);
    for (let k = 0; k < side * 2; k++) matrix(d, d, turns, (i, j) => j * span + k * d + i);
    const layer = {
      from: matrix(deep, d, new Float64Array(deep * d), (i, j) => i * d + j),
      to: matrix(deep, d, new Float64Array(deep * d), (i, j) => j * deep + i),
      base: matrix(1, deep, new Float64Array(deep), (i, j) => j),
    };
    model = { d, side, deep, span, seed, slope, base, unit, keys, steps, lean, cells, turns, layer };
    return model;
  }

  function load() {
    if (model !== null) return model;
    model = false;
    const name = `sense_${pair.native()}.bin`;
    try {
      if (store.has(name)) open(store.buffer(name));
    } catch {}
    return model;
  }

  function slot(name) {
    const { keys } = model;
    const h = hash(name);
    let low = 0;
    let high = keys.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (keys[mid] === h) return mid;
      if (keys[mid] < h) low = mid + 1;
      else high = mid - 1;
    }
    return -1;
  }

  function names(word, find) {
    const cut = word.lastIndexOf('-') + 1;
    const own = word.slice(cut);
    const list = [];
    if (lang.zipf('ru', word) > 0 || lang.validWord('ru', word) || (cut && find(`w:${word}`) >= 0)) {
      const stem = near.root(own);
      list.push(`w:${word}`, `r:${stem}`, `e:${own.slice(stem.length)}`);
      if (cut) list.push(`p:${cut - 1 < 8 ? word.slice(0, cut - 1) : word.slice(cut - 4, cut - 1)}`);
    }
    if (own.length >= 4) list.push(`3:${own.slice(-3)}`);
    return list;
  }

  function parts(word) {
    if (/^[^а-я]/.test(word)) return [slot(`s:${word}`)].filter(x => x >= 0);
    const found = names(word, slot).map(slot).filter(x => x >= 0);
    return found.length ? found : [`3:${word.slice(-2)}`, 's:<unk>'].map(slot).filter(x => x >= 0).slice(0, 1);
  }

  function vector(side, memo, word) {
    let v = memo.get(word);
    if (v) return v;
    const { d, steps, cells, lean, unit } = model;
    v = new Float64Array(d + 1);
    for (const p of parts(word)) {
      const step = 2 ** ((steps[side][p] - 160) / 16);
      for (let i = 0, at = p * d / 2; i < d; i += 2, at++) {
        const two = cells[side][at];
        v[i] += ((two >> 4) - 8) * step;
        v[i + 1] += ((two & 15) - 8) * step;
      }
      v[d] += lean.readInt8(p) * unit;
    }
    if (side === 'outer') {
      const prior = Math.max((lang.zipf('ru', word) - 9) * Math.LN10, RAREST);
      v[d] += model.base + (model.slope + COMMON) * prior;
    }
    if (memo.size > 30000) memo.clear();
    memo.set(word, v);
    return v;
  }

  function read(text) {
    const list = [];
    let last = '.';
    for (const m of text.matchAll(TOKENS)) {
      const c = m[0].charCodeAt(0);
      let word;
      if (c > 0x400 && c < 0x460) {
        word = m[0].toLowerCase().replace(/ё/g, 'е');
        word = CHAT.get(word) || word;
      } else if ((c | 32) > 96 && (c | 32) < 123) word = '<l>';
      else if (c > 47 && c < 58) word = '<n>';
      else word = c === 44 ? ',' : c === 58 || c === 59 ? ':' : c === 45 || c === 0x2013 || c === 0x2014 ? '-' : '.';
      if (c < 0x400 || c >= 0x460) if ((word === last && word !== '<l>') || (last === '.' && word.length === 1)) continue;
      list.push({ word, start: m.index, end: m.index + m[0].length });
      last = word;
    }
    return list;
  }

  function dot(a, from, b, n) {
    let w = 0;
    let x = 0;
    let y = 0;
    let z = 0;
    for (let i = 0; i < n; i += 4) {
      w += a[from + i] * b[i];
      x += a[from + i + 1] * b[i + 1];
      y += a[from + i + 2] * b[i + 2];
      z += a[from + i + 3] * b[i + 3];
    }
    return w + x + y + z;
  }

  function turned(word, place) {
    const { d, side, span, turns } = model;
    const v = vector('inner', inner, word);
    const kept = v.turned && v.turned[place];
    if (kept) return kept;
    const out = new Float64Array(d);
    for (let k = 0; k < d; k++) out[k] = dot(turns, k * span + place * d, v, d);
    if (!v.turned && (word[0] < 'а' || lang.zipf('ru', word) >= OFTEN)) v.turned = new Array(side * 2);
    if (v.turned) v.turned[place] = out;
    return out;
  }

  function around(list, i) {
    const { d, side, deep, layer } = model;
    const h = new Float64Array(d);
    for (let j = -side; j <= side; j++) {
      const near = j && list[i + j];
      if (!near) continue;
      const v = turned(near.word, j < 0 ? j + side : j + side - 1);
      for (let k = 0; k < d; k++) h[k] += v[k];
    }
    const more = new Float64Array(deep);
    for (let r = 0; r < deep; r++) more[r] = Math.max(0, layer.base[r] + dot(layer.from, r * d, h, d));
    for (let k = 0; k < d; k++) h[k] += dot(layer.to, k * deep, more, deep);
    return h;
  }

  function value(h, word) {
    const v = vector('outer', outer, word);
    return v[model.d] + dot(v, 0, h, model.d);
  }

  function reset() {
    model = null;
    inner.clear();
    outer.clear();
  }

  return { load, open, read, names, around, value, reset };
})();

const CHAT = new Map(Object.entries({
  ладно: 'лан ладн ладушки', слушай: 'слуш', кстати: 'кст кста', конечно: 'канеш канешн кнч', короче: 'короч крч', сейчас: 'щя сча', 'что-то': 'чото', ничего: 'ничо', очень: 'оч', только: 'токо', тебя: 'тя',
  меня: 'мя', сколько: 'скок скока', спасибо: 'спасиб пасиб сенкс сенк спасибки', пожалуйста: 'пж пжл пжлст пжлста плис плиз пож', люди: 'челы', брат: 'братиш братка', ребята: 'ребзя', девочки: 'девчат',
  сегодня: 'седня сеня', завтра: 'завтр', почему: 'поч пчм', зачем: 'зач', чтобы: 'штоб шоб', ок: 'оке оки окич окс', понял: 'пон', ясно: 'ясн', понятно: 'понятн',
  привет: 'приветик приветики здарова здаров дарова драсте здрасте', пока: 'покеда', лол: 'кек', блять: 'блэт блэд', нормально: 'нормас нормуль', хорошо: 'харашо хорош', вообще: 'ваапще', может: 'мож',
  человек: 'челик',
}).flatMap(([full, short]) => short.split(' ').map(word => [word, full])));

const pause = (() => {
  const TOKENS = /[а-яё\u0301]+(?:[-‐‑][а-яё\u0301]+)*|[a-z\u00c0-\u024f][\w\u00c0-\u024f]*(?:[._\-/:@?=&%+#~']+[\w\u00c0-\u024f]+)*|\d+(?:[.,:/]\d+)*|[\u0400-\u052f]+|[:;][-()]+|\n|\S/gi;
  const MARKS = ['comma', 'end', 'colon', 'dash', 'openp', 'closep', 'openq', 'closeq', 'smile', 'line', 'cap', 'caps'];
  const [COMMA, END, COLON, DASH, OPEN, CLOSE, QUOTE, UNQUOTE, SMILE, LINE, CAP, CAPS] = MARKS.map((_, i) => 1 << i);
  const PARAMS = { sure: 0.8, next: 0.72, typed: 0.82, least: 0.08, doubt: 0.3, odd: 0.04, whose: 0.98, rival: 0.1, dash: 0.15, rounds: 4 };
  const WHOSE = /^котор(?:ого|ой|ых|ым|ом|ому|ыми)$/;
  const LED = /^(?:в|во|на|с|со|из|о|об|обо|от|ото|до|по|за|у|к|ко|при|через|над|под|перед|про|без|для|из-за|из-под|среди|против|между|после|около|возле|вокруг|внутри|вместо|кроме|благодаря|согласно|ради)$/;
  const SPAN = 400;
  const LAP = 24;
  const native = t => t.word[0] !== '<';
  let net = null;
  let last = null;
  const memo = new Map();

  function engine(floats, kernel) {
    if (kernel.length) {
      try {
        const memory = new WebAssembly.Memory({ initial: Math.ceil(floats * 4 / 65536) });
        const { f, g } = new WebAssembly.Instance(new WebAssembly.Module(kernel), { e: { m: memory } }).exports;
        return {
          cells: new Float32Array(memory.buffer),
          turn: (y, a, x, rows, cols) => f(y * 4, a * 4, x * 4, rows, cols),
          gate: (a, r, h, out, size) => g(a * 4, r * 4, h * 4, out * 4, size),
        };
      } catch {}
    }
    const cells = new Float32Array(floats);
    const turn = (y, a, x, rows, cols) => {
      for (let i = 0, at = a; i < rows; i++) {
        let p = 0;
        let q = 0;
        let r = 0;
        let s = 0;
        for (let j = 0; j < cols; j += 4, at += 4) {
          p += cells[at] * cells[x + j];
          q += cells[at + 1] * cells[x + j + 1];
          r += cells[at + 2] * cells[x + j + 2];
          s += cells[at + 3] * cells[x + j + 3];
        }
        cells[y + i] += p + q + r + s;
      }
    };
    const gate = (a, r, h, out, size) => {
      for (let i = 0; i < size; i++) {
        const keep = 1 / (1 + Math.exp(-cells[a + i] - cells[r + i]));
        const mix = 1 / (1 + Math.exp(-cells[a + size + i] - cells[r + size + i]));
        const fresh = 2 / (1 + Math.exp(-2 * (cells[a + 2 * size + i] + mix * cells[r + 2 * size + i]))) - 1;
        cells[out + i] = cells[h + i] = fresh + keep * (cells[h + i] - fresh);
      }
    };
    return { cells, turn, gate };
  }

  function open(buf, wasm = true) {
    net = false;
    last = null;
    memo.clear();
    if (buf.length < 32 || buf.toString('latin1', 0, 4) !== 'KLP1') return net;
    const [wide, deep, levels, top, ways] = [4, 6, 8, 10, 12].map(i => buf.readUInt16LE(i));
    const [n, seed] = [16, 20].map(i => buf.readUInt32LE(i));
    let at = 24;
    const take = size => {
      at += size;
      return buf.subarray(at - size, at);
    };
    const kernel = take(buf.readUInt16LE(14));
    const raw = take(n * 4);
    const keys = new Uint32Array(n);
    for (let i = 0; i < n; i++) keys[i] = raw.readUInt32LE(i * 4);
    const steps = take(n);
    const rows = take(n * wide);
    const sizes = [];
    for (let k = 0; k < levels; k++) for (let way = 0; way < 2; way++) sizes.push(3 * deep * (k ? 2 * deep : wide), 3 * deep * deep, 3 * deep);
    sizes.push(top * 2 * deep, top, ways * top, ways);
    const space = SPAN + 2;
    const work = [space * wide, ...new Array(levels).fill(space * 2 * deep), 3 * deep, 3 * deep, deep, 2 * deep, top, ways];
    const places = [];
    let total = 16;
    for (const size of sizes.concat(work)) {
      places.push(total);
      total += Math.ceil(size / 16) * 16;
    }
    const { cells, turn, gate } = engine(total, wasm ? kernel : '');
    sizes.forEach((size, k) => {
      const scale = take(4).readFloatLE(0);
      const src = take(size * 2);
      for (let i = 0; i < size; i++) cells[places[k] + i] = src.readInt16LE(i * 2) * scale;
    });
    net = { wide, deep, levels, top, ways, seed, keys, steps, rows, cells, turn, gate, places, work: sizes.length };
    net.signs = ['sep', ...MARKS].map(name => sum([slot(`c:${name}`)]));
    net.care = sum([slot('c:care')]);
    return net;
  }

  function load() {
    if (net !== null) return net;
    net = false;
    const name = `pause_${pair.native()}.bin`;
    try {
      if (store.has(name)) open(store.buffer(name));
    } catch {}
    return net;
  }

  function slot(name) {
    const { keys, seed } = net;
    let h = seed;
    for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
    h >>>= 0;
    let low = 0;
    let high = keys.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (keys[mid] === h) return mid;
      if (keys[mid] < h) low = mid + 1;
      else high = mid - 1;
    }
    return -1;
  }

  function sum(slots) {
    const { wide, steps, rows } = net;
    const v = new Float32Array(wide);
    for (const p of slots) {
      if (p < 0) continue;
      const step = 2 ** ((steps[p] - 200) / 16);
      for (let i = 0, at = p * wide; i < wide; i++, at++) v[i] += rows.readInt8(at) * step;
    }
    return v;
  }

  function vector(word) {
    let v = memo.get(word);
    if (v) return v;
    let slots;
    if (word[0] === '<') slots = [slot(`s:${word}`)];
    else {
      slots = sense.names(word, slot).map(slot).filter(x => x >= 0);
      if (!slots.length) slots = [`3:${word.slice(-2)}`, 's:<unk>'].map(slot).filter(x => x >= 0).slice(0, 1);
    }
    v = sum(slots);
    if (memo.size > 20000) memo.clear();
    memo.set(word, v);
    return v;
  }

  function read(text) {
    const list = [];
    let marks = 0;
    let open = 0;
    let quoted = false;
    let edge = -1;
    let lines = 0;
    let fresh = true;
    for (const m of text.matchAll(TOKENS)) {
      const [s] = m;
      const c = s.charCodeAt(0);
      const low = c | 32;
      const cyrillic = (c >= 0x410 && c <= 0x44f) || c === 0x401 || c === 0x451;
      let word = '';
      if (cyrillic) {
        word = s.toLowerCase().replace(/ё/g, 'е').replace(/\u0301/g, '').replace(/[‐‑]/g, '-');
        word = CHAT.get(word) || word;
      } else if ((low > 96 && low < 123) || (c >= 0xc0 && c < 0x250 && c !== 0xd7 && c !== 0xf7)) word = '<l>';
      else if (c > 47 && c < 58) word = '<n>';
      else if (c >= 0x400 && c < 0x530) word = '<f>';
      if (word) {
        if (cyrillic) {
          const letters = s.replace(/[^а-яё]/gi, '');
          if (letters.length > 1 && letters === letters.toUpperCase()) marks |= CAPS;
          else if (s[0] !== s[0].toLowerCase()) marks |= CAP;
        } else if (word === '<l>' && s[0] !== s[0].toLowerCase()) marks |= CAP;
        if (fresh) marks &= ~(COMMA | END | LINE);
        edge = m.index + s.length;
        list.push({ word, marks, fresh, start: m.index, end: edge });
        marks = 0;
        lines = 0;
        fresh = false;
        continue;
      }
      const glued = m.index === edge;
      const next = text[m.index + 1] || '';
      if (s === '\n') {
        lines++;
        marks |= LINE;
        if (lines > 1) {
          fresh = true;
          marks = 0;
          open = 0;
          quoted = false;
        }
      } else if (s === ',') marks |= COMMA;
      else if (/[.!?…]/.test(s)) marks |= END;
      else if (s === ':' || s === ';') marks |= COLON;
      else if (c === 58 || c === 59) marks |= SMILE;
      else if (s === '—' || s === '–' || (s === '-' && !glued && /[ -]/.test(next))) marks |= DASH;
      else if (s === '(') {
        if (glued || /[()]/.test(text[m.index - 1] || '')) marks |= SMILE;
        else {
          open++;
          marks |= OPEN;
        }
      } else if (s === ')') {
        marks |= open ? CLOSE : SMILE;
        if (open) open--;
      } else if (/[«“„]/.test(s)) marks |= QUOTE;
      else if (/[»”]/.test(s)) marks |= UNQUOTE;
      else if (s === '"') {
        marks |= quoted ? UNQUOTE : QUOTE;
        quoted = !quoted;
      } else if (c >= 0xd800 || (c >= 0x2600 && c < 0x27c0)) marks |= SMILE;
    }
    return list;
  }

  function sweep(level, back, count) {
    const { wide, deep, cells, turn, gate, places, work } = net;
    const [w, u, b] = [0, 1, 2].map(k => places[(level * 2 + back) * 3 + k]);
    const from = places[work + level];
    const cols = level ? 2 * deep : wide;
    const to = places[work + level + 1] + back * deep;
    const [a, r, h] = [1, 2, 3].map(k => places[work + net.levels + k]);
    const size = 3 * deep;
    cells.fill(0, h, h + deep);
    for (let s = 0; s < count; s++) {
      const t = back ? count - 1 - s : s;
      cells.copyWithin(a, b, b + size);
      turn(a, w, from + t * cols, size, cols);
      cells.fill(0, r, r + size);
      turn(r, u, h, size, deep);
      gate(a, r, h, to + t * 2 * deep, deep);
    }
  }

  function pass(items) {
    const { wide, deep, levels, top, ways, cells, turn, places, work, signs, care } = net;
    const count = items.length + 2;
    const x = places[work];
    for (let t = 0; t < count; t++) cells.set(care, x + t * wide);
    const put = (t, v) => {
      for (let i = 0, at = x + t * wide; i < wide; i++) cells[at + i] += v[i];
    };
    put(0, signs[0]);
    put(count - 1, signs[0]);
    items.forEach(({ word, marks }, k) => {
      put(k + 1, vector(word));
      for (let i = 0; marks >> i; i++) if ((marks >> i) & 1) put(k + 1, signs[i + 1]);
    });
    for (let level = 0; level < levels; level++) for (const back of [0, 1]) sweep(level, back, count);
    const [a1, b1, a2, b2] = [0, 1, 2, 3].map(k => places[levels * 6 + k]);
    const [both, mid, out] = [4, 5, 6].map(k => places[work + levels + k]);
    const last = places[work + levels];
    const step = 2 * deep;
    const seen = new Float32Array(items.length * ways);
    for (let k = 1; k < items.length; k++) {
      cells.copyWithin(both, last + k * step, last + k * step + deep);
      cells.copyWithin(both + deep, last + (k + 1) * step + deep, last + (k + 2) * step);
      cells.copyWithin(mid, b1, b1 + top);
      turn(mid, a1, both, top, step);
      for (let i = mid; i < mid + top; i++) if (cells[i] < 0) cells[i] = 0;
      cells.copyWithin(out, b2, b2 + ways);
      turn(out, a2, mid, ways, top);
      let all = 0;
      for (let i = 0; i < ways; i++) all += Math.exp(cells[out + i] - cells[out]);
      for (let i = 0; i < ways; i++) seen[k * ways + i] = Math.exp(cells[out + i] - cells[out]) / all;
    }
    return seen;
  }

  function windows(list, run) {
    let from = 0;
    while (from < list.length) {
      let to = from + 1;
      while (to < list.length && !list[to].fresh) to++;
      for (let a = from; a < to;) {
        let b = Math.min(to, a + SPAN);
        let next = b;
        if (b < to) {
          while (next > a + SPAN / 2 && !(list[next].marks & END)) next--;
          if (list[next].marks & END) b = next;
          else next = b - LAP;
        }
        run(a, b, a > from && !(list[a].marks & END) ? LAP / 2 : 0);
        a = next;
      }
      from = to;
    }
  }

  function look(text) {
    if (last && last.text === text) return last;
    const list = read(text);
    const { ways } = net;
    const seen = new Float32Array(list.length * ways);
    windows(list, (a, b, skip) => {
      const items = list.slice(a, b);
      if (items.some(native)) seen.set(pass(items).subarray(skip * ways), (a + skip) * ways);
    });
    last = { text, list, seen };
    return last;
  }

  function stray(text) {
    if (!load()) return [];
    const { list, seen } = look(text);
    const found = [];
    list.forEach((t, i) => {
      if (!i || t.fresh || !(t.marks & COMMA) || seen[i * net.ways + 1] >= PARAMS.odd || !(native(t) || native(list[i - 1]))) return;
      const { end } = list[i - 1];
      if (/^,[ \u00a0]+$/.test(text.slice(end, t.start))) found.push(end);
    });
    return found;
  }

  function settle(text, seeds, { strong, demand, ease }) {
    if (!load()) return null;
    const { list, seen } = look(text);
    const { ways } = net;
    const kept = new Set(seeds);
    const dashes = new Set();
    const spot = list.map((t, i) => {
      if (!i || t.fresh || t.marks & (COMMA | END | COLON | DASH | SMILE | LINE) || !(native(t) || native(list[i - 1]))) return -1;
      const { end } = list[i - 1];
      const m = /^([»”"’')\]]*)[ \u00a0\t]+[«“„"'‘]*$/.exec(text.slice(end, t.start));
      return m ? end + m[1].length : -1;
    });
    windows(list, (a, b, skip) => {
      const items = list.slice(a, b).map(t => ({ ...t }));
      const typed = items.some(t => t.marks & COMMA);
      let now = seen.subarray(a * ways, b * ways);
      const chance = i => now[i * ways + 1];
      const free = i => i >= skip && i > 0 && spot[a + i] >= 0 && !(items[i].marks & (COMMA | DASH));
      for (let round = 0; round < PARAMS.rounds; round++) {
        if (round) now = pass(items);
        const bar = typed ? PARAMS.typed : round ? PARAMS.next : PARAMS.sure;
        const picked = new Set();
        const drawn = new Set();
        items.forEach((t, i) => {
          if (!free(i)) return;
          const at = spot[a + i];
          const seed = seeds.has(at);
          const comma = chance(i);
          const p = comma < PARAMS.least ? comma : comma + (t.marks & (CAP | CAPS) ? 0 : now[i * ways + 2]);
          if (t.word === 'это') {
            const dash = now[i * ways + 3];
            let j = i - 1;
            while (j > 0 && !(items[j].marks & ~(CAP | CAPS))) j--;
            while (j < i - 1 && /^(?:а|и|но|да|ну|что|то|так|вот|ведь)$/.test(items[j].word)) j++;
            if (LED.test(items[j].word) ? dash >= 0.5 : dash >= PARAMS.dash || (dash >= 0.1 && dash + comma >= 0.25)) {
              drawn.add(i);
              return;
            }
          }
          let fine = seed ? p >= PARAMS.doubt || strong(at) || p >= ease(at) : p >= demand(at) && (p >= bar || p >= ease(at));
          const bare = WHOSE.test(t.word);
          if (bare || (LED.test(t.word) && items[i + 1] && WHOSE.test(items[i + 1].word))) {
            const opened = items[i - 1].marks & COMMA || (bare && i > 1 && items[i - 2].marks & COMMA);
            let best = 0;
            for (let j = i - 1; !opened && j >= i - 3 && free(j) && spot[a + j + 1] >= 0; j--) if (chance(j) > chance(best)) best = j;
            const other = best ? chance(best) : 0;
            const sure = comma >= PARAMS.whose;
            if (opened || !sure || (bare && other > PARAMS.rival)) {
              fine = false;
              if (other >= (sure ? 0.6 : PARAMS.rival) && other >= demand(spot[a + best])) picked.add(best);
            }
          }
          if (fine) picked.add(i);
          else if (seed) kept.delete(at);
        });
        for (const i of picked) {
          items[i].marks |= COMMA;
          kept.add(spot[a + i]);
        }
        for (const i of drawn) {
          items[i].marks |= DASH;
          kept.delete(spot[a + i]);
          dashes.add(spot[a + i]);
        }
        if (!picked.size && !drawn.size) break;
      }
    });
    return { commas: kept, dashes };
  }

  function reset() {
    net = null;
    last = null;
    memo.clear();
  }

  return { load, open, read, look, stray, settle, reset, PARAMS };
})();

const speller = (() => {
  let alphabets = null;
  const ALPHABET = () => alphabets || (alphabets = Object.fromEntries(Object.entries(pair.get().alphabets).map(([code, letters]) => [code, [...letters]])));

  const PARAMS = {
    minLen: 4,
    sure: 0.7,
    steady: 0.6,
    shaky: 0.8,
    least: 0.5,
    bold: 0.98,
    sober: 0.9,
    equal: 0.6,
    slight: 0.12,
    scant: 0.3,
    certain: 0.8,
    verbal: 0.86,
    mated: 0.965,
    sworn: 0.985,
    veto: 0.24,
    mixed: 0.006,
    hint: 0.4,
    calm: -10,
    knownFloor: 2,
    declinedZipf: 4.5,
    sensePause: 4,
    maxWordLen: 40,
    suspectZipf: 3.0,
    suspectZipfEn: 2.5,
    builtZipf: 4.7,
    suspectGap: 1.5,
    poolZipf: 3.0,
    pickZipf: 3.5,
    uniqueFloor: 3.0,
    margin: 0.8,
    endEdits: true,
    minLenKind: { sub: 6, extra: 5, edge: 5, tsya: 5, sound: 3 },
    floor: { swap: 3.0, dupdel: 3.0, dupins: 3.0, near: 3.0, confuse: 3.0, voice: 3.0, softsign: 3.0, miss: 3.0, lead: 3.0, slip: 3.0, extra: 3.0, edge: 3.0, tsya: 3.0, ortho: 3.0, nn: 3.0, breve: 3.0, sound: 3.0, sub: 3.5 },
    bonus: { swap: 0.6, dupdel: 0.5, dupins: 0.8, near: 0.4, confuse: 0.4, voice: 0.4, softsign: 0.5, miss: 0, lead: -1.0, slip: 0.3, extra: -0.3, edge: -0.3, tsya: 1.5, ortho: 1.5, nn: 1.2, breve: 1.5, sound: 0.9, sub: -0.6 },
    capKinds: ['swap', 'dupdel', 'confuse', 'near', 'tsya', 'ortho', 'nn', 'breve', 'sound'],
    capFloor: 4.5,
    startLong: 8,
    echoZipf: 3.2,
    waslaZipf: 3.5,
    waslaGap: 0.6,
    soundStart: 6,
    soundEnglish: 5,
    soundEndZipf: 4,
    soundEndGap: 2,
    placeLong: 8,
    nounCaps: 1,
    firstKinds: ['swap', 'near', 'dupdel', 'dupins', 'slip', 'voice', 'confuse', 'softsign', 'tsya', 'ortho', 'nn', 'breve', 'sound'],
    weakZipf: 4.2,
    subCompete: false,
    minLenTwo: 6,
    twoTiers: [[7, 5.5], [9, 4.5], [99, 3.5]],
    penaltyTwo: 1.0,
    marginTwo: 1.2,
    twoSwapFloor: 3.0,
    wideZipf: 3.1,
    budgetTwo: 100,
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
    ctxSplitOne: true, ctxSplitOneLen: 6, alsoAdverbMin: 20, poAdverbMin: 2,
    glued: true, gluedLen: 8, gluedCount: 30, gluedPart: 4, gluedRare: 1000, gluedRareLen: 7, gluedVowelTail: 200,
    splitEdge: 1.5,
    tailZipf: 4.5,
    notWordZipf: 5.5,
    notJoinZipf: 3.5,
    notRareZipf: 2.8,
    notPairMin: 4,
    notAdverbZipf: 4.0,
    helperSplitZipf: 4.0,
    minSplitLen: 7,
    maxOptions: 5,
    hyphenZipf: 4.0,
    weakKnownZipf: 3.5,
    useVocab: true,
    affixedZipf: 3.5, nearSlack: 2, heardZipf: 2,
    gate: true,
    slipSpace: 5.5,
    vocabKinds: ['confuse'],
    vocabZipf: 3.4,
    lenFloor: { near: [6, 4.5], swap: [6, 3.6], confuse: [8, 4.0], dupdel: [6, 4.0], miss: [8, 3.5], lead: [8, 4.0], slip: [8, 4.5], sound: [5, 4.0] },
    autoTwo: true,
    autoTwoNative: true,
    uniqueNative: true,
    validFloor: 3.0,
    apostropheGain: 0.5,
    singleZipf: 4.0,
    floorKindsEn: ['dupdel', 'dupins', 'swap', 'miss'],
    floorKinds: ['dupdel', 'dupins', 'swap', 'confuse', 'ortho', 'softsign', 'tsya', 'two', 'sound'],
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
    uniqueKinds: ['swap', 'dupdel', 'dupins', 'confuse', 'tsya', 'ortho', 'nn', 'softsign', 'voice', 'breve', 'sound'],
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
    splitSeenMin: 1,
    splitSeenOne: 25,
    negationRatio: 4,
    coinedZipf: 3,
    derivedZipf: 3,
    ctxAttested: 30,
    ctxPick: 1.0,
    phrases: true,
    phrasesKnown: true,
    phraseWordZipf: 4.0,
    glueKnownZipf: 4.5,
    surnameZipf: 3.4,
    lengthy: 3,
    hyphenPartZipf: 3.5,
    mendSeen: 30,
    mendDenied: 8,
    mendRatio: 20,
    mendBoth: 6,
    mendNot: 7,
    mendOdd: 4,
    mendSevered: 9,
    mendSeldom: 10,
    mendLead: 8,
    mendShort: 4.5,
    mendRare: 3,
    mendFew: 3,
    mendUsual: 4.3,
    mendSlip: 4,
    glueKnownPair: 2,
    glueKnownRatio: 300,
    glueVerbRatio: 40,
    nounPairZipf: 2.5,
    apartZipf: 3,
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
    bg: { confuse: ['ъа', 'оу', 'еи', 'яе', 'ьъ'], voice: ['зс', 'дт', 'бп', 'вф', 'гк', 'жш'], breve: ['ий'] },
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

  const SOUNDS = {
    en: 'ie=ei ys=ies icly=ically full=ful ley=ly ph=f ck=k ck=c tion=sion tion=cion ssion=tion ance=ence ant=ent able=ible ar=er er=or ur=er ea=ee ee=ie ea=ie ai=a ay=ai ou=ow oo=u oo=ou au=or au=o y=i ey=y sc=s ss=c wr=r kn=n wh=w gn=n tch=ch dge=ge dg=g cs=x ks=x ew=u ough=uff cial=tial cian=tion ous=us ious=eous',
    pl: 'rz=ż ó=u ch=h om=ą on=ą em=ę en=ę sz=ż sz=rz ł=u ś=si ć=ci ź=zi ń=ni',
    cs: 'y=i ý=í ů=ú mě=mně bě=bje vě=vje pě=pje s=z',
    sk: 'y=i ý=í ä=e s=z ľ=l',
    hr: 'č=ć dž=đ ije=je ije=i je=i dk=tk dp=tp zk=sk zp=sp zt=st bp=pp',
    sr: 'дк=тк дп=тп дс=тс зк=ск зп=сп зт=ст бк=пк бс=пс',
    mk: 'дк=тк дп=тп зк=ск зп=сп зт=ст бс=пс вств=ств',
    bg: 'стн=сн здн=зн вств=ств ия=иа',
    de: 'ie=i ie=ih ä=e ss=ß tz=z ck=k äu=eu ai=ei ph=f th=t rh=r v=f end=ent ü=ue ö=oe ä=ae chs=x',
    fr: 'ph=f an=en am=em au=o eau=au eau=o ss=c ss=ç qu=c qu=k ge=j th=t y=i ei=ai euil=ueil é=e è=e rh=r h',
    es: 'b=v ll=y z=s c=s c=z g=j qu=k x=s np=mp nb=mb nv=mv xc=x sc=c h',
    pt: 'ss=ç ss=c s=ç s=c s=z x=ch g=j l=u e=i o=u lh=li x=z x=s x=ss sc=c sc=ss qu=k np=mp nb=mb h',
    it: 'cq=q qu=cu gn=gni gl=li gl=gli sc=sci ce=cie ge=gie np=mp nb=mb h',
    ro: 'î=â x=cs x=gz ii=i np=mp nb=mb',
    hu: 'ly=j',
    tr: 'z=s np=mp nb=mb',
    el: 'ει=ι ει=η οι=ι οι=η αι=ε εί=ί εί=ή οί=ί οί=ή αί=έ αυ=αφ αυ=αβ ευ=εφ ευ=εβ αύ=άφ αύ=άβ εύ=έφ εύ=έβ',
    lt: 'y=i y=į uo=o ie=e',
  };

  const sounds = {};

  function soundsOf(code) {
    if (sounds[code]) return sounds[code];
    const rules = [];
    let silent = '';
    for (const item of (SOUNDS[code] || '').split(' ')) {
      const [a, b] = item.split('=');
      if (b) rules.push([a, b], [b, a]);
      else silent += a;
    }
    const map = new Map();
    for (const [a, b] of rules) {
      if (!map.has(a[0])) map.set(a[0], []);
      map.get(a[0]).push([a, b]);
    }
    sounds[code] = { map, silent };
    return sounds[code];
  }

  const VOWEL = /[aeiouyáéíóúàâêôãõäöüìòùèîû]/;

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

  function shared(a, b) {
    const most = Math.min(a.length, b.length);
    let head = 0;
    let tail = 0;
    while (head < most && a[head] === b[head]) head++;
    while (tail < most && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
    return [head, tail];
  }

  function oneStep(a, b) {
    const gap = b.length - a.length;
    if (gap > 1 || gap < -1) return false;
    const [head, tail] = shared(a, b);
    if (gap) return head + tail >= Math.min(a.length, b.length);
    return head + tail >= a.length - 1 || (head + tail === a.length - 2 && a[head] === b[head + 1] && a[head + 1] === b[head]);
  }

  function within(a, b, left, i = 0, j = 0, n = a.length, m = b.length) {
    while (i < n && j < m && a[i] === b[j]) {
      i++;
      j++;
    }
    while (n > i && m > j && a[n - 1] === b[m - 1]) {
      n--;
      m--;
    }
    const [x, y] = [n - i, m - j];
    if (!x || !y) return x + y <= left;
    if (left < Math.max(1, Math.abs(x - y))) return false;
    if (within(a, b, left - 1, i + 1, j + 1, n, m) || within(a, b, left - 1, i + 1, j, n, m) || within(a, b, left - 1, i, j + 1, n, m)) return true;
    if (x > 1 && y > 1 && a[i] === b[j + 1] && a[i + 1] === b[j] && within(a, b, left - 1, i + 2, j + 2, n, m)) return true;
    return left > 1 && ((x > 2 && y > 1 && a[i] === b[j + 1] && a[i + 2] === b[j] && within(a, b, left - 2, i + 3, j + 2, n, m)) || (x > 1 && y > 2 && a[i] === b[j + 2] && a[i + 1] === b[j] && within(a, b, left - 2, i + 2, j + 3, n, m)));
  }

  function leaps(word, code) {
    const heard = soundsOf(code);
    const out = new Set();
    for (let i = 0; i < word.length; i++) {
      for (const [a, b] of heard.map.get(word[i]) || []) if ((a.length > 1 || b.length > 1) && word.startsWith(a, i)) out.add(word.slice(0, i) + b + word.slice(i + a.length));
      if (code === 'ru' && word[i] === 'щ') out.add(`${word.slice(0, i)}сч${word.slice(i + 1)}`).add(`${word.slice(0, i)}жч${word.slice(i + 1)}`);
    }
    out.delete(word);
    return out;
  }

  let lastEdits = { out: null };

  function edits1(word, code, target) {
    const only = target !== undefined;
    if (!only && lastEdits.word === word && lastEdits.code === code) return lastEdits.out;
    const [head, tail] = only ? shared(word, target) : [0, 0];
    const gap = only ? target.length - word.length : 0;
    const fits = (i, gone, more) => !only || (gap === more - gone && word.length - i - gone <= tail);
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
    const heard = soundsOf(code);
    for (let i = 0; i <= (only ? head : word.length); i++) {
      if (i < word.length) {
        const ch0 = word[i];
        for (const [a, b] of heard.map.get(ch0) || []) if (word.startsWith(a, i) && (!only || (fits(i, a.length, b.length) && target.startsWith(b, i)))) add(word.slice(0, i) + b + word.slice(i + a.length), 'sound');
        if (heard.silent.includes(ch0)) {
          if (fits(i, 1, 0)) add(word.slice(0, i) + word.slice(i + 1), 'sound');
        } else if (heard.silent && VOWEL.test(ch0) && (i === 0 || VOWEL.test(word[i - 1])) && fits(i, 0, heard.silent.length) && (!only || target.startsWith(heard.silent, i))) add(word.slice(0, i) + heard.silent + word.slice(i), 'sound');
        const dup = (i > 0 && word[i - 1] === ch0) || word[i + 1] === ch0;
        const touch = adj[ch0] && ((i > 0 && adj[ch0].has(word[i - 1])) || (i < word.length - 1 && adj[ch0].has(word[i + 1])));
        let delKind = 'extra';
        if (ch0 === 'ь' && word.endsWith('ться') && i === word.length - 3) delKind = 'tsya';
        else if (ch0 === 'н' && dup && code === 'ru' && nnTail(word, word[i - 1] === 'н' ? i - 1 : i)) delKind = 'nn';
        else if (dup) delKind = 'dupdel';
        else if (ch0 === 'ь' && i > 1 && 'чшщж'.includes(word[i - 1])) delKind = 'softsign';
        else if (touch && i > 0) delKind = 'slip';
        if (delKind === 'extra' && (i === 0 || i === word.length - 1)) delKind = 'edge';
        if (fits(i, 1, 0)) add(word.slice(0, i) + word.slice(i + 1), delKind);
        if (i < word.length - 1 && fits(i, 2, 2) && (!only || (target[i] === word[i + 1] && target[i + 1] === ch0))) add(word.slice(0, i) + word[i + 1] + ch0 + word.slice(i + 2), 'swap');
        for (const ch of fits(i, 1, 1) ? alpha : []) {
          if (ch === ch0 || (only && ch !== target[i] && !(plain && ch === 'ё' && target[i] === 'е')) || (ch0 === 'ґ' && code === 'uk')) continue;
          let conf = confusionOf(code)[ch0] ? confusionOf(code)[ch0].get(ch) : undefined;
          if (conf === 'breve' && (ch0 !== 'и' || (i === word.length - 1 && word[i - 1] === 'и'))) conf = undefined;
          const near = adj[ch0] ? adj[ch0].has(ch) : false;
          if (conf === 'voice' && !voiceSpot(word, i)) conf = undefined;
          let kind = conf || (near ? 'near' : 'sub');
          if (code === 'ru' && i > 0 && ORTHO[word[i - 1] + ch0] === word[i - 1] + ch) kind = 'ortho';
          if (i < word.length - 1 || PARAMS.endEdits || conf === 'voice') add(word.slice(0, i) + ch + word.slice(i + 1), kind);
        }
      }
      if (APOSTROPHE[code] && (!only || (target[i] === "'" && fits(i, 0, 1))) && i > 0 && i < word.length && APOSTROPHE[code][0].includes(word[i]) && !APOSTROPHE[code][1].includes(word[i - 1])) add(word.slice(0, i) + "'" + word.slice(i), 'ortho');
      if (APOSTROPHE[code] && (!only || (target[i] === "'" && fits(i, 1, 1))) && i > 0 && i + 1 < word.length && 'ьъ'.includes(word[i]) && APOSTROPHE[code][0].includes(word[i + 1]) && !APOSTROPHE[code][1].includes(word[i - 1])) add(word.slice(0, i) + "'" + word.slice(i + 1), 'ortho');
      if (code === 'ru' && i < word.length && word[i] === 'щ' && fits(i, 1, 2)) {
        for (const two of ['сч', 'жч']) if (!only || target.startsWith(two, i)) add(word.slice(0, i) + two + word.slice(i + 1), 'ortho');
      }
      if ((i < word.length || PARAMS.endEdits) && fits(i, 0, 1)) {
        for (const ch of alpha) {
          if (only && ch !== target[i] && !(plain && ch === 'ё' && target[i] === 'е')) continue;
          const tsya = ch === 'ь' && word.endsWith('тся') && i === word.length - 2;
          const twin = (i > 0 && word[i - 1] === ch) || word[i] === ch;
          const cand = word.slice(0, i) + ch + word.slice(i);
          const nn = ch === 'н' && twin && code === 'ru' && nnTail(cand, word[i - 1] === 'н' ? i - 1 : i);
          const soft = ch === 'ь' && code === 'ru' && ((i === word.length && /[ое]ст$/.test(word)) || (i === word.length - 2 && /[бвжчшщ]ся$/.test(word)));
          add(cand, tsya ? 'tsya' : nn ? 'nn' : soft ? 'ortho' : twin ? 'dupins' : i === 0 ? 'lead' : 'miss');
        }
      }
    }
    if (only) return out.get(target);
    lastEdits = { word, code, out };
    return out;
  }

  let lastNear = { all: [], short: [] };

  function nearby(word, code) {
    if (lastNear.word === word && lastNear.code === code) return lastNear;
    const all = lang.common(code, code === 'ru' ? PARAMS.wideZipf : 3.4).near(word);
    lastNear = { word, code, all, short: all.filter(w => within(word, w, 2)) };
    return lastNear;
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
      if (d.fix && strictZipf('ru', d.fix) >= (d.kind === 'swap' && rest.length >= 8 ? PARAMS.poolZipf : PARAMS.compoundPartZipf)) found.push(p + d.fix);
    }
    return found.length === 1 ? found[0] : null;
  }

  function strictZipf(code, word, kind) {
    const z = lang.zipf(code, word);
    if (!kind || code === 'ru' || z >= PARAMS.validFloor || !(code === 'en' ? word.length > 8 && PARAMS.floorKindsEn.includes(kind) : PARAMS.floorKinds.includes(kind)) || !lang.validWord(code, word)) return z;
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
    return rudeSets[code].has(word) || lang.seldom(code, word);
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
    const floor = twoFloor(lower.length);
    const offer = (cand, k1, k2) => {
      if (k2 === undefined || cand === lower || PARAMS.twoSecondNo.includes(k2) || dropsNot(lower, cand)) return;
      const least = k1 === 'swap' && k2 === 'swap' ? Math.min(floor, PARAMS.twoSwapFloor) : floor;
      const raw = lang.zipf(code, cand);
      const z = raw >= PARAMS.validFloor || least > PARAMS.validFloor ? raw : strictZipf(code, cand, 'two');
      if (z < least || rude(code, cand)) return;
      const score = z + PARAMS.bonus[k1] + PARAMS.bonus[k2] - PARAMS.penaltyTwo;
      const prev = best.get(cand);
      if (!prev || score > prev.score) best.set(cand, { cand, kind: 'two', z, score, odds: odds(k1) + odds(k2) + (k1 === 'swap' && k2 === 'swap' ? 0 : ODDS.more) });
    };
    const firsts = [...edits1(lower, code)].filter(([, kind]) => PARAMS.firstKinds.includes(kind) && !(code === 'en' && kind === 'sound'));
    const near = /['’ё]/.test(lower) || (code !== 'en' && code !== 'ru' && (pair.get().normalize || code === 'el')) || floor < 3.4 ? null : nearby(lower, code);
    for (const [mid, k1] of firsts) {
      if (!near || !oneStep(lower, mid)) {
        for (const [cand, k2] of edits1(mid, code)) offer(cand, k1, k2);
        continue;
      }
      if (k1 === 'swap') {
        for (let i = 0; i + 1 < mid.length; i++) {
          const cand = mid.slice(0, i) + mid[i + 1] + mid[i] + mid.slice(i + 2);
          if (cand !== mid) offer(cand, k1, edits1(mid, code, cand));
        }
      }
      for (const cand of leaps(mid, code)) offer(cand, k1, edits1(mid, code, cand));
      for (const cand of k1 === 'sound' || k1 === 'ortho' ? near.all : near.short) if (cand !== mid && oneStep(mid, cand)) offer(cand, k1, edits1(mid, code, cand));
    }
    const ranked = [...best.values()].sort((a, b) => b.score - a.score || (a.cand < b.cand ? -1 : 1)).slice(0, 8);
    if (twoMemo.size > 5000) twoMemo.clear();
    twoMemo.set(key, ranked);
    return ranked;
  }

  const ODDS = { swap: -3.5, miss: -3.4, confuse: -2.7, sub: -8, near: -6.4, dupins: -0.3, dupdel: -5, extra: -9, slip: -7.5, tsya: 0.8, nn: -1, voice: -4.8, ortho: -2, edge: -9.4, again: -6.4, echo: -5.3, breve: -3.6, softsign: -3.9, lead: -5.6, skip: -5.6, soft: -2.1, space: -1.8, more: -3 };
  const odds = kind => (kind in ODDS ? ODDS[kind] : -6);
  const rivalMemo = new Map();

  function repeated(lower, cand) {
    if (lower.length !== cand.length + 1) return false;
    let i = 0;
    while (i < cand.length && lower[i] === cand[i]) i++;
    return lower.slice(i + 1) === cand.slice(i) && (cand[i - 2] === lower[i] || cand[i + 1] === lower[i]);
  }

  function kindOf(from, to, way = edits1(from, 'ru', to)) {
    return (way === 'slip' || way === 'extra') && repeated(from, to) ? 'again' : way;
  }

  function doubles(lower) {
    const near = nearby(lower, 'ru').short.filter(w => !w.includes('ё') && !dropsNot(lower, w));
    const best = new Map();
    for (const [mid, way] of near.length ? edits1(lower, 'ru') : []) {
      for (const cand of near) {
        if (cand === mid || cand === lower || !oneStep(mid, cand)) continue;
        const ways = [kindOf(lower, mid, way), kindOf(mid, cand)];
        const sum = ways[1] === undefined ? -Infinity : odds(ways[0]) + odds(ways[1]) + (ways[0] === 'swap' && ways[1] === 'swap' ? 0 : ODDS.more);
        if (sum > (best.has(cand) ? best.get(cand) : -Infinity)) best.set(cand, sum);
      }
    }
    return best;
  }

  function rivals(lower, known) {
    const hit = rivalMemo.get(lower);
    if (hit) return hit;
    const map = new Map();
    for (const [cand, way] of edits1(lower, 'ru')) {
      const z = lang.zipf('ru', cand);
      const kind = (way === 'slip' || way === 'extra') && repeated(lower, cand) ? 'again' : way === 'sub' && lower.endsWith('ии') && cand === `${lower.slice(0, -1)}й` ? 'breve' : way;
      if (known ? z >= PARAMS.knownFloor : z > 0 || (lang.plausible(cand) && lang.validWord('ru', cand))) map.set(cand, { cand, kind, z, odds: odds(kind), rude: rude('ru', cand) });
    }
    if (!known && lower.length >= PARAMS.minLenTwo) {
      for (const x of twoEdit(lower, 'ru')) {
        const cand = x.cand.replace(/ё/g, 'е');
        if (!map.has(cand)) map.set(cand, { cand, kind: 'two', z: x.z, odds: x.odds });
      }
      for (let i = 0; i < lower.length; i++) {
        for (const ch of ALPHABET().ru) {
          const cand = `${lower.slice(0, i + 1)}${ch}${lower.slice(i)}`;
          const z = lang.zipf('ru', cand);
          if (z > 0 && !map.has(cand)) map.set(cand, { cand, kind: 'skip', z, odds: ODDS.skip, rude: rude('ru', cand) });
        }
      }
      for (const [cand, sum] of doubles(lower)) if (!map.has(cand)) map.set(cand, { cand, kind: 'two', z: lang.zipf('ru', cand), odds: sum, rude: rude('ru', cand) });
      const once = lower.length >= 7 ? unecho(lower, 'ru') : null;
      if (once) map.set(once.replace(/ё/g, 'е'), { cand: once.replace(/ё/g, 'е'), kind: 'echo', z: lang.zipf('ru', once), odds: ODDS.echo });
    }
    const soft = map.get(/[бвджзлмнпрсшщч]те(?:сь)?$/.test(lower) ? lower.replace(/те(?:сь)?$/, 'ь$&') : /[жчшщ]$/.test(lower) ? `${lower}ь` : '');
    if (soft && soft.odds < ODDS.soft) soft.odds = ODDS.soft;
    const list = [...map.values()];
    if (rivalMemo.size > 20000) rivalMemo.clear();
    rivalMemo.set(lower, list);
    return list;
  }

  const KINDS = ['swap', 'miss', 'confuse', 'sub', 'near', 'dupins', 'dupdel', 'extra', 'slip', 'tsya', 'nn', 'voice', 'ortho', 'edge', 'two', 'sound', 'again', 'echo', 'breve', 'softsign', 'lead', 'skip'];

  function weigh(view, at, lower, known, h = sense.around(view, at)) {
    const list = rivals(lower, known).map(r => ({ ...r, score: sense.value(h, r.cand) + r.odds })).sort((a, b) => b.score - a.score || (a.cand < b.cand ? -1 : 1));
    let sum = 0;
    const top = list.length ? list[0].score : 0;
    const stems = new Map();
    const kins = new Map();
    for (const r of list) {
      const part = Math.exp(r.score - top);
      const stem = tsyaStem(r.cand);
      r.root = near.root(r.cand);
      sum += part;
      if (stem) stems.set(stem, (stems.get(stem) || 0) + part);
      kins.set(r.root, (kins.get(r.root) || 0) + part);
    }
    for (const r of list) {
      const own = Math.exp(r.score - top);
      r.lead = Math.log((own + 1e-6) / (sum - (stems.get(tsyaStem(r.cand)) || own) + 1e-6));
      r.kin = Math.max(-6, Math.min(Math.log((kins.get(r.root) + 1e-6) / (sum - kins.get(r.root) + 1e-6)), 10));
    }
    return { list: list.filter(r => !r.rude), own: sense.value(h, lower), view, at };
  }

  const MOTOR = new Set(['swap', 'miss', 'sub', 'near', 'extra', 'slip', 'edge', 'two', 'again', 'echo', 'lead', 'skip']);
  const kinMemo = new WeakMap();
  const isKnown = word => lang.zipf('ru', word) > 0 || lang.validWord('ru', word);

  function kin(view) {
    let book = kinMemo.get(view);
    if (book) return book;
    book = { odd: new Map(), known: new Map(), same: new Map(), strange: view.map(() => 0) };
    view.forEach((t, i) => {
      if (t.word.length < 3 || t.word[0] < 'а') return;
      const fine = isKnown(t.word);
      book.strange[i] = fine ? 0 : 1;
      const root = near.root(t.word);
      const map = fine ? book.known : book.odd;
      map.set(root, (map.get(root) || 0) + 1);
      if (fine) book.same.set(t.word, (book.same.get(t.word) || 0) + 1);
    });
    kinMemo.set(view, book);
    return book;
  }

  function company(w, r, lower, known) {
    const book = kin(w.view);
    const [mine, its] = [near.root(lower), near.root(r.cand)];
    if (known) {
      const same = Math.min((book.same.get(lower) || 1) - 1, 3);
      const family = Math.min((book.known.get(mine) || 1) - 1, 3);
      const told = Math.min(mine === its ? (book.same.get(r.cand) || 0) : (book.known.get(its) || 0), 3);
      return [same, family, told];
    }
    const twins = Math.min((book.odd.get(mine) || 1) - 1, 3);
    let noise = 0;
    for (let j = Math.max(0, w.at - 4); j <= w.at + 4 && j < book.strange.length; j++) if (j !== w.at) noise += book.strange[j];
    return [MOTOR.has(r.kind) ? twins : 0, MOTOR.has(r.kind) ? 0 : twins, Math.min(book.known.get(its) || 0, 3), noise];
  }

  function counted(lower) {
    const cp = lang.corpus();
    return cp ? Math.log10(1 + cp.count(lower)) : 0;
  }

  const PLAIN = /^[а-я]+(?:-[а-я]+)*$/;

  function beside(view, at, lower, cand) {
    const cp = lang.corpus();
    const [prev, next] = [view[at - 1], view[at + 1]].map(t => (t && PLAIN.test(t.word) ? t.word : null));
    const seen = key => (cp ? Math.log10(1 + cp.count(key)) : 0);
    const [a, b, c, d] = [lower, cand].flatMap(word => [prev ? seen(`${prev} ${word}`) : 0, next ? seen(`${word} ${next}`) : 0]);
    return [a, b, c, d, Math.min(Math.max(a, b), 2), Math.min(Math.max(c, d), 2)];
  }

  function clues(w, r, lower, upper, known, old) {
    const n = lower.length;
    const kinds = KINDS.map(k => (k === r.kind ? 1 : 0));
    if (known) {
      const gap = r.score - w.own;
      const zipf = lang.zipf('ru', lower);
      return [gap, Math.min(gap, 6), r.score, w.own, Math.min(n, 10), n <= 2 ? 1 : 0, n === 3 ? 1 : 0, zipf, Math.min(zipf, 3), r.z, upper === 1 ? 1 : 0, upper === 2 ? 1 : 0, r.odds, counted(lower), counted(r.cand), r.lead, r.kin, ...company(w, r, lower, true), ...kinds];
    }
    return [Math.max(-6, Math.min(r.lead, 10)), r.kin, r.score, w.own, Math.min(n, 14), Math.min(n, 7), r.z, Math.min(r.z, 3), upper === 1 ? 1 : 0, upper === 2 ? 1 : 0, old === r.cand ? 1 : 0, old && old !== r.cand ? 1 : 0, r.odds, lang.logProb('ru', lower) / n, Math.min(counted(lower), 3), derived(lower) || coined(lower) || compound(lower) || diminutive(lower) ? 1 : 0, ...company(w, r, lower, false), w.cuts && w.cuts.length ? Math.max(-12, Math.min(w.cuts[0].score - r.score, 12)) : -12, ...kinds];
  }

  let nets = null;

  function judges() {
    if (nets) return nets;
    nets = {};
    const name = `trust_${pair.native()}.bin`;
    const buf = store.has(name) ? store.buffer(name) : Buffer.alloc(0);
    if (buf.toString('latin1', 0, 4) !== 'KLT1') return nets;
    let at = 4;
    const take = n => Float64Array.from({ length: n }, () => buf.readFloatLE((at += 4) - 4));
    for (const kind of ['unknown', 'known', 'apart', 'pair']) {
      if (at >= buf.length) break;
      const [inputs, deep] = [buf.readUInt16LE(at), buf.readUInt16LE(at + 2)];
      at += 4;
      nets[kind] = { inputs, deep, shift: take(inputs), scale: take(inputs), from: take(inputs * deep), base: take(deep), to: take(deep + 1) };
    }
    return nets;
  }

  function trust(kind, values) {
    const { inputs, deep, shift, scale, from, base, to } = judges()[kind];
    const x = values.map((v, i) => Math.max(-6, Math.min(6, (v - shift[i]) * scale[i])));
    let sum = to[deep];
    for (let r = 0; r < deep; r++) {
      let y = base[r];
      for (let i = 0; i < inputs; i++) y += from[r * inputs + i] * x[i];
      if (y > 0) sum += y * to[r];
    }
    return 1 / (1 + Math.exp(-sum));
  }

  function placeOf(view, start, end) {
    let low = 0;
    let high = view.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (view[mid].start === start) return view[mid].end === end ? mid : -1;
      if (view[mid].start < start) low = mid + 1;
      else high = mid - 1;
    }
    return -1;
  }

  const BEFORE_TO = new Set('если раз что или либо для при над под про без как когда'.split(' '));
  const LONE = new Set('в к с у о и а я'.split(' '));
  const BEFORE_NOUN = new Set('в к с у о на по за из от до об во со под про над при без для'.split(' '));
  const BRIEF = new Set('не на по то ты он мы вы но же бы за из от до да ну их им ей ее об во со ни ли уж'.split(' '));

  const isVerb = word => VERB_SHAPE.test(word) && !VERB_NOT.has(word) && (!/л[аои]?(?:с[ья])?$/.test(word) || isKnown(word.replace(/л[аои]?(с[ья])?$/, (m, tail) => (tail ? 'ться' : 'ть'))));

  const verbal = word => isVerb(word) || isKnown(`${word}те`) || (/[еи]м$/.test(word) && isKnown(`${word.slice(0, -1)}те`)) || (/ую$/.test(word) && ['овать', 'евать'].some(end => isKnown(word.slice(0, -2) + end))) || (/[еи]те$/.test(word) && isKnown(`${word.slice(0, -2)}шь`)) || (/[ая]я$/.test(word) && isKnown(`${word.slice(0, -1)}ть`));

  const ADJ_END = /(?:[ыиое]й|[ая]я|[ое]е|[ыи]е|[ое]го|[ое]му|[ыи]м|[ыи]х|[ую]ю|[ыи]ми|[ое]м)(?:ся)?$/;

  const LOOSE = new Set('много мало плохо хорошо быстро медленно давно равно скоро вечно около после право легко тяжело слабо сильно'.split(' '));

  function chained(left, pair, right) {
    const [x, y] = pair.map(word => ({ word }));
    const unknown = { word: '<unk>' };
    const fit = (a, b, side) => sense.value(sense.around([...left, a, b, ...right], left.length + side), pair[side]);
    const [first, second] = [fit(x, y, 0), fit(x, y, 1)];
    return { first, second, score: (first + fit(unknown, y, 1) + fit(x, unknown, 0) + second) / 2 };
  }

  function unbroken(text, start, next, to) {
    const whole = to.toLowerCase().replace(/ё/g, 'е');
    if (pair.native() !== 'ru' || !/^[а-я]+$/.test(whole) || !sense.load()) return true;
    if (TWO_WORDS.has(text.slice(start, next + 6).toLowerCase().match(/^[а-яё]+ [а-яё]+/)?.[0])) return false;
    const view = sense.read(text.slice(Math.max(0, start - 200), next + 200));
    const at = view.findIndex(t => t.start === Math.min(start, 200));
    if (at < 0 || !view[at + 1] || view[at + 1].start !== Math.min(start, 200) + next - start) return true;
    if (whole === 'зачем' && at > 0 && view[at - 1].word === 'не') return true;
    const left = view.slice(Math.max(0, at - 4), at);
    const right = view.slice(at + 2, at + 6);
    return sense.value(sense.around([...left, { word: whole }, ...right], left.length), whole) >= chained(left, [view[at].word, view[at + 1].word], right).score;
  }

  const SEVERED = new Set('ка ли же бы но не ни то или ты вы мы он она они ведь вот там тут так уж уже еще это был была есть нет да ну'.split(' '));
  const LEFT_ALONE = new Set('и ж б з ль ла ля ст ул пр нг'.split(' '));
  const AHEAD = new Set('де ка се эт ст ул м ч т ж б кв сс'.split(' '));
  const OFTEN_CUT = new Set('столько всегда ранее ближе больше раньше даже этому тому сюда куда роде пример прочем верх низ разу час жеж будь кто кого чего где когда как какой'.split(' '));
  const NOBODY = new Set('кто кого кому кем чего чему чем где куда откуда когда как какой какая какое какие каких каким какими какую какого какому каком сколько чей чья чьи'.split(' '));
  const TWO_WORDS = new Set(['во зле', 'свет очей', 'не деля', 'мед ведь', 'сего дня', 'пяти десяти', 'шести десяти', 'семи десяти', 'восьми десяти']);
  const WITH_NOUN = { 'за ранее': /^ [а-я]+(?:ую|юю|ый|ий|ое|ее|ые|ие|ого|его|ых|их)(?![а-я])/, 'на верное': /^ [а-я]+(?:[ое]|мя)(?![а-я])/ };
  const BY_WHAT = /^[^.!?\n]*(?:скуча|соскуч|тоску|суд(?:ить|ят|ишь|ите|им)|опозна|узна[юеёлт]|определ|ориентир|удар)/i;
  const DENIED = /(?:^|[^а-яё])(?:ник|нич|ниск|нич|вовсе|отнюдь|далеко|ни)[а-яё]*[^а-яё](?:[^.!?\n]{0,12}[^а-яё])?$/i;

  function mended(text) {
    const cp = pair.native() === 'ru' && /[а-яё][ \u00a0][а-яё]/.test(text) && sense.load() ? lang.corpus() : null;
    if (!cp) return [];
    const view = sense.read(text);
    const known = w => (w.length === 1 ? LONE.has(w) || /[жбз]/.test(w) : isKnown(w));
    const faulty = loadRules().ru;
    const found = [];
    for (let i = 0; i + 1 < view.length; i++) {
      const [a, b] = [view[i], view[i + 1]];
      const [x, , y, rest = ''] = [a.word, ...(b.word.match(/^([а-я]+?)(-(?:то|нибудь|либо|нить))?$/) || [])];
      if (!y || b.start !== a.end + 1 || x === y || (x === 'то' && i > 0 && /^(?:а|и|или|не|что)$/.test(view[i - 1].word)) || TWO_WORDS.has(`${x} ${y}`) || (WITH_NOUN[`${x} ${y}`] && WITH_NOUN[`${x} ${y}`].test(text.slice(b.end, b.end + 40).toLowerCase().replace(/ё/g, 'е'))) || (x === 'по' && y === 'чему' && BY_WHAT.test(text.slice(b.end, b.end + 80))) || (x === 'де' && b.word === 'ла') || !/^[а-я]+$/.test(x) || !/[ \u00a0]/.test(text[a.end])) continue;
      const both = known(x) && known(y);
      const whole = x + y;
      const often = lang.zipf('ru', whole);
      let one = isKnown(whole) && !LEFT_ALONE.has(y) && !AHEAD.has(x) && !(rest && /^н[еи]$/.test(x)) && (y.length > 1 || /[ьъыйеюё]/.test(y) || (known(x) ? whole === 'он' : x.length > 2)) && (whole.length > 4 || often >= PARAMS.mendShort) && !(faulty && faulty.words.has(whole)) && colloquialFix('ru', whole) === undefined;
      if (both && !one) continue;
      const end = b.end - rest.length;
      const [first, second] = [text.slice(a.start, a.end), text.slice(b.start, end)];
      if (second !== second.toLowerCase() || first.slice(1) !== first.slice(1).toLowerCase() || (first[0] !== first[0].toLowerCase() && !atSentenceStart(text, a.start))) continue;
      if (/[\p{L}\p{M}\p{N}\u00ad_@#$&/\\=<>*+~^`'’.-]$/u.test(text.slice(Math.max(0, a.start - 1), a.start)) || /^(?:[\p{L}\p{M}\p{N}\u00ad_@#$&/\\=<>*+~^`’'-]|\.[ \u00a0]?[\p{L}\p{N}])/u.test(text.slice(b.end, b.end + 3)) || (y.length < 3 && text[b.end] === '.' && text[b.end + 1] === ' ')) continue;
      const denial = x === 'не' || x === 'ни';
      const severed = SEVERED.has(y);
      let need = often < PARAMS.mendRare && cp.count(whole) < PARAMS.mendFew ? PARAMS.mendSeldom : often < PARAMS.mendShort && x.length < 4 && lang.zipf('ru', x) >= PARAMS.mendShort ? PARAMS.mendLead : PARAMS.mendOdd;
      if (one && (both || severed)) {
        const [solid, loose] = [cp.count(whole), cp.count(`${x} ${y}`)];
        const seldom = solid < (denial ? PARAMS.mendDenied : PARAMS.mendSeen);
        if (y.length < 2 || solid < 1 || (seldom ? loose > 0 : solid < PARAMS.mendRatio * (loose + 1)) || (denial && DENIED.test(text.slice(Math.max(0, a.start - 40), a.start)))) one = false;
        if (both && !one) continue;
        const usual = both && !denial && !OFTEN_CUT.has(y) && Math.min(lang.zipf('ru', x), lang.zipf('ru', y)) >= PARAMS.mendUsual;
        need = x === 'ни' && NOBODY.has(y) ? PARAMS.mendOdd : seldom || usual ? PARAMS.mendSeldom : severed ? PARAMS.mendSevered : denial ? PARAMS.mendNot : PARAMS.mendBoth;
      }
      const left = view.slice(Math.max(0, i - 4), i);
      const right = view.slice(i + 2, i + 6);
      const now = chained(left, [x, b.word], right).score;
      const ways = [];
      if (one) ways.push({ to: first + second, need, gain: sense.value(sense.around([...left, { word: whole + rest }, ...right], left.length), whole + rest) - now });
      if (!both) {
        for (const at of [x.length + 1, x.length - 1]) {
          const [p, q] = [whole.slice(0, at), whole.slice(at)];
          if (p && q && known(p) && known(q) && !(p.length < x.length && LONE.has(q[0]) && known(y))) ways.push({ to: `${(first + second).slice(0, at)} ${(first + second).slice(at)}`, need: PARAMS.mendOdd, gain: chained(left, [p, q + rest], right).score - now - (p.length === 1 || q.length === 1 ? 2 : 1) * PARAMS.mendSlip });
        }
      }
      const best = ways.sort((p, q) => q.gain - p.gain)[0];
      if (!best || best.gain < best.need) continue;
      if (/ /.test(best.to) && known(x) !== known(y)) {
        const odd = known(x) ? 1 : 0;
        const [top] = weigh(view, i + odd, odd ? y : x).list;
        if (top && chained(left, odd ? [x, top.cand + rest] : [top.cand, b.word], right).score + top.odds - now >= best.gain) continue;
      }
      const from = text.slice(a.start, end);
      found.push({ gain: best.gain, change: { from, to: best.to, index: a.start, options: [], why: / /.test(best.to) ? 'пробел не там' : 'лишний пробел' } });
    }
    const kept = [];
    for (const { change } of found.sort((p, q) => q.gain - p.gain)) if (kept.every(k => change.index >= k.index + k.from.length || k.index >= change.index + change.from.length)) kept.push(change);
    return kept;
  }

  function parted(view, at, lower) {
    const from = Math.max(0, at - 4);
    const k = at - from;
    const around = view.slice(from, at + 5);
    const joint = lower.match(LONG_PREFIX);
    const [prev, next] = [view[at - 1], view[at + 1]];
    const echo = rivals(lower, false).some(r => r.kind === 'echo');
    const out = [];
    for (let i = 1; i < lower.length; i++) {
      const pair = [lower.slice(0, i), lower.slice(i)];
      if (!pair.every(w => (w.length === 1 ? LONE.has(w) : w.length === 2 ? BRIEF.has(w) : lang.zipf('ru', w) >= PARAMS.poolZipf))) continue;
      if ((prev && prev.word === pair[0]) || (next && next.word === pair[1]) || /^(?:нибудь|либо|таки)$/.test(pair[1]) || (((joint && joint[1] === pair[1]) || (BOUND.has(pair[0]) && pair[1].length > 4)) && !LOOSE.has(pair[0])) || (echo && Math.min(i, lower.length - i) < 4)) continue;
      if (/^[аоиу]$/.test(pair[1]) && (declined(lower) || /[аеиоуыя]л$/.test(pair[0]))) continue;
      if (pair[0] === 'не' && pair[1].length > 4 && ADJ_END.test(pair[1]) && !verbal(pair[1]) && lang.zipf('ru', pair[1]) < 5) continue;
      if (/^подобн/.test(pair[1]) || (pair[1].length === 1 && pair[0].endsWith(pair[1])) || (BEFORE_NOUN.has(pair[0]) && pair[1].length > 4 && verbal(pair[1]))) continue;
      if (NUMERAL.test(`${pair[0]}ааааа`) && ADJ_END.test(pair[1]) && /[аияухь]$/.test(pair[0])) continue;
      if (pair[0] === 'говно' || (/^(?:без|выше|ниже)$/.test(pair[0]) && ADJ_END.test(pair[1]))) continue;
      if ((BEFORE_NOUN.has(pair[0]) && isVerb(pair[1])) || (BEFORE_NOUN.has(pair[1]) && !(next && /^[а-я<]/.test(next.word)))) continue;
      const { first, second, score } = chained(around.slice(0, k), pair, around.slice(k + 1));
      out.push({ at: i, pair, first, second, score: score + ODDS.space });
    }
    return out.sort((a, b) => b.score - a.score);
  }

  function traits(w, lower, upper, old) {
    const [best, next] = w.cuts;
    const [x, y] = best.pair;
    const cp = lang.corpus();
    const n = lower.length;
    const small = Math.min(x.length, y.length);
    const top = w.list[0];
    return [best.score, top ? Math.max(-12, Math.min(best.score - top.score, 12)) : 12, top ? top.odds : -12, next ? Math.min(best.score - next.score, 10) : 10, w.own, Math.min(best.first, best.second), Math.max(best.first, best.second), Math.min(n, 16), Math.min(small, 6),
      x.length === 1 ? 1 : 0, y.length === 1 ? 1 : 0, small === 2 ? 1 : 0, small > 1 ? lang.zipf('ru', x) : 6, small > 1 ? lang.zipf('ru', y) : 6, cp ? Math.min(Math.log10(1 + cp.count(`${x} ${y}`)), 4) : 0,
      cp ? Math.max(0, Math.log10((1 + cp.count(lower)) / (1 + 0.01 * cp.count(`${x} ${y}`)))) : 0, derived(lower) || coined(lower) || compound(lower) || diminutive(lower) ? 1 : 0, upper === 1 ? 1 : 0, upper === 2 ? 1 : 0, old ? 1 : 0, lang.logProb('ru', lower) / n, ...company(w, { kind: 'miss', cand: lower }, lower, false)];
  }

  const OBSCENE = /(?:^|[аеиоуязсвдтпб])(?:дрочи|драчива|сира(?:[ею]|л|т)|срал|срат|пизд|трах[аиун]|хуй|хуя|хуе|ебан|ебат|ебал|ебну|ебаш|ебл[аои])/;

  const NUMERAL = /^(?:одно|дву(?=[а-я]{5})х?|трех|четырех|(?:пят|шест|сем|восьм)идесяти|(?:один|две|три|четыр|пят|шест|сем|восем|девят)надцати|пяти|шести|семи|восьми|девяти|десяти|двадцати|тридцати|сорока|девяносто|сто|двухсот|трехсот|четырехсот|пятисот|тысяче|полутора)(?=[а-я]{4})/;

  const JOINT = /^со?([а-я]{3,}ир(?:овать|овал[аио]?|ую|ует|уем|уете|уешь|уют|уй|уйте|ован[аоы]?|ованн[а-я]{2,3})(?:ся|сь)?)$/;

  function composed(lower) {
    const m = lower.match(JOINT) || lower.match(/^не([а-я]{4,})$/);
    return m !== null && (lang.zipf('ru', m[1]) > 0 || lang.validWord('ru', m[1]));
  }

  function daring(lower, r) {
    const [mine, its] = [lower, r.cand].map(w => (w.match(NUMERAL) || [''])[0]);
    if (mine && its && mine !== its) return 0;
    if (r.kind === 'nn' && r.cand.length > lower.length && /[аеяи]н[аы]$/.test(lower)) return PARAMS.least;
    const risky = r.kind === 'two' || (r.kind !== 'echo' && r.p < (DERIVED_KINDS.has(r.kind) ? PARAMS.bold : STEADY.has(r.kind) ? PARAMS.certain : PARAMS.sober));
    if ((declined(lower) && lower.startsWith(r.cand)) || (OBSCENE.test(lower) && !OBSCENE.test(r.cand))) return 0;
    return risky && (derived(lower) || coined(lower) || composed(lower) || declined(lower)) ? PARAMS.least : 1;
  }

  function verbForm(text, index, found) {
    if (!/(?:[юяуа]т(?:ся)?|[бвдзмпстф]ю(?:сь)?|щ(?:ий|ая|ее|ие|его|ей|ему|им|ем|их|ими|ую|ею)(?:ся)?|[гк][её](?:т|шь|м|те)(?:ся)?)$/i.test(found) || (found[0] !== found[0].toLowerCase() && !atSentenceStart(text, index))) return undefined;
    const hit = conjugated(found.toLowerCase());
    return hit && hit.plain ? dotted(found, hit.to) : undefined;
  }

  const THEY = { ют: ['ят', 'ут'], ят: ['ют', 'ут'], ут: ['ят', 'ют'], ат: ['ут', 'ют'] };
  const THEY_HUSHED = { ют: ['ат', 'ут'], ят: ['ут', 'ат'], ут: ['ат'], ат: ['ут'] };
  const PERSONS = { ет: ['ит', 'ишь'], ит: ['ет', 'ешь'], ешь: ['ишь', 'ит'], ишь: ['ешь', 'ет'], ем: ['им', 'ит'], им: ['ем', 'ет'], ете: ['ите', 'ит'], ите: ['ете', 'ет'] };
  const ACTING = /^(.{2,}?)([юяуа])щ((?:ий|ая|ее|ие|его|ей|ему|им|ем|их|ими|ую|ею)(?:ся)?)$/;
  const STEM_VOWEL = /^(.*[^аеёиоуыэюя])([аяеи])((?:ть(?:ся)?|л(?:ся)?|л[аои](?:сь)?)|м(?:ый|ая|ое|ые|ого|ому|ым|ых|ыми|ой|ую|о|ость|ости|остью))$/;
  const conjugatedMemo = new Map();

  function conjugated(lower) {
    if (conjugatedMemo.has(lower)) return conjugatedMemo.get(lower);
    if (conjugatedMemo.size > 5000) conjugatedMemo.clear();
    const found = conjugate(lower.replace(/ё/g, 'е'));
    conjugatedMemo.set(lower, found);
    return found;
  }

  function conjugate(w) {
    const has = x => strictZipf('ru', x) > 0 || lang.validWord('ru', x);
    if (w.length < 4 || has(w)) return null;
    const only = (list, plain) => {
      const good = [...new Set(list)].filter(has);
      return good.length === 1 ? { to: good[0], plain } : null;
    };
    if (/[аяуюеи]ться$/.test(w) && has(`${w.slice(0, -3)}ся`)) return { to: `${w.slice(0, -3)}ся`, plain: true };
    const back = /ся$/.test(w) ? 'ся' : '';
    const core = back ? w.slice(0, -2) : w;
    const third = (stem, end) => has(stem + end + back) || (end === 'ет' && /[гкх]$/.test(stem) && has(stem.slice(0, -1) + { г: 'ж', к: 'ч', х: 'ш' }[stem.slice(-1)] + end + back));
    const mine = firstPerson('ru', w, has);
    if (mine) return { to: mine, plain: true };
    const they = /^(.{2,})(ют|ят|ут|ат)$/.exec(core);
    if (they && !/(?:аут|^[вг]рят)$/.test(core) && !(strictZipf('ru', `${core}ь${back}`) > 0)) {
      const end = (/[жшщч]$/.test(they[1]) ? THEY_HUSHED : THEY)[they[2]].find(e => has(they[1] + e + back) && third(they[1], /[яа]т/.test(e) ? 'ит' : 'ет'));
      if (end) return { to: they[1] + end + back, plain: true };
    }
    const part = ACTING.exec(w);
    if (part && /[ую]/.test(part[2]) && (has(`${part[1]}ующ${part[3]}`) || ['ого', 'ых'].every(end => strictZipf('ru', part[1] + end) >= 2))) return null;
    if (part) {
      const hit = only('юяуа'.replace(part[2], '').split('').map(v => `${part[1]}${v}щ${part[3]}`), true);
      if (hit) return { to: hit.to, plain: strictZipf('ru', hit.to) > 0 };
    }
    const ran = /^(.*)бег(ет|ешь|ем|ете)$/.exec(core);
    if (ran) return only([`${ran[1]}беж${PERSONS[ran[2]][0]}`], true);
    const hard = /^(.+)([гк])(ет|ешь|ем|ете)$/.exec(core);
    if (hard && has(`${hard[1]}${hard[2]}ут${back}`)) return only([`${hard[1]}${hard[2] === 'г' ? 'ж' : 'ч'}${hard[3]}${back}`], true);
    const person = /^(.{2,})(ет|ит|ешь|ишь|ем|им|ете|ите)$/.exec(core);
    if (person) {
      const [to, proof] = PERSONS[person[2]];
      return has(person[1] + proof + back) ? only([person[1] + to + back], false) : null;
    }
    const inner = STEM_VOWEL.exec(w);
    if (!inner || inner[1].length < 2 || (/и$/.test(w) && has(`${w.slice(0, -1)}ы`))) return null;
    const near = { е: 'ия', и: 'ея', я: 'ие', а: '' }[inner[2]] + (/[жшщчц]$/.test(inner[1]) && inner[2] !== 'а' ? 'а' : '');
    return only(near.split('').filter(v => !/^м/.test(inner[3]) || /[еи]/.test(v)).map(v => inner[1] + v + inner[3]), false);
  }

  const SOFTENED = {
    ru: [[/^(.*)ст$/, ['щ']], [/^(.*)т$/, ['ч', 'щ']], [/^(.*)[дз]$/, ['ж']], [/^(.*)с$/, ['ш']]],
    uk: [[/^(.*)ст$/, ['щ']], [/^(.*)т$/, ['ч']], [/^(.*)зд$/, ['ждж']], [/^(.*)д$/, ['дж']], [/^(.*)з$/, ['ж']], [/^(.*)с$/, ['ш']]],
  };

  function firstPerson(code, w, has) {
    const m = /^([а-яіїєґ]*[аеиоуыюяіїєьб-щ][бвдзмпстф])ю(с[ья])?$/.exec(w);
    if (!m || m[1].length < 3 || /^(?:[бч]уд|(?:у|по|пере|разу|раз)бед|о[чщ]ут)$/.test(m[1]) || !has(`${m[1]}${code === 'uk' ? 'ить' : 'ит'}${m[2] ? 'ся' : ''}`)) return '';
    const back = m[2] || '';
    if (/[бвмпф]$/.test(m[1])) return has(`${m[1]}лю${back}`) ? `${m[1]}лю${back}` : '';
    const [stem, ends] = SOFTENED[code].find(([re]) => re.test(m[1]));
    const good = ends.map(e => `${m[1].replace(stem, '$1')}${e}у${back}`).filter(has);
    return good.sort((x, y) => strictZipf(code, y) - strictZipf(code, x))[0] || '';
  }

  const UK_ENDS = [
    [/^(.{2,}?)(?:уть|ють|ать|ять|ут|ют|ат|ят)$/, ['уть', 'ють', 'ать', 'ять']],
    [/^(.{2,}?)(?:[еє]т?|[ії]т|ит|[еєії]ть)$/, ['ить', 'їть', 'е', 'є']],
    [/^(.{2,}?)(?:[еєиї]шь|[еєиї]ш)$/, ['еш', 'єш', 'иш', 'їш']],
    [/^(.{2,}?)[еєиї]мо$/, ['емо', 'ємо', 'имо', 'їмо']],
    [/^(.{2,}?)[еєиї]те$/, ['ете', 'єте', 'ите', 'їте']],
  ];
  const UK_ONLY = /(?:^|[^\p{L}'’ʼ])(?:він|вона|воно|вони|що|щоб|як|це|цей|цього|цю|але|або|дуже|його|її|їх|йому|їй|мені|тобі|собі|було|були|буде|будуть|треба|потрібно|можна|якщо|коли|чому|також|вже|ще|від|після|тільки|навіть|краще|зараз|сьогодні|вчора|всі|усі|і|із|ми|ви|ти|хто|де|які|яка|який|яке|немає|має|хоче|теж|та|бо|там де|щось|хтось|завжди)(?![\p{L}'’ʼ])/iu;
  const RU_ONLY = /(?:^|[^\p{L}'’ʼ])(?:он|она|они|оно|что|чтобы|как|если|когда|его|мне|тебе|тебя|меня|себя|был|была|будет|есть|нет|очень|или|уже|еще|где|кто|тоже|только|потом|сейчас|сегодня|вчера|нужно|надо|можно|потому|почему|этого|ничего|больше|хорошо|дома|мой|моя|какой|какая|все[йх]?|всем|чем|раз|пока)(?![\p{L}'’ʼ])/iu;

  function ukrainian(text, at, length, russian) {
    const line = sentenceOf(text, at);
    const rest = line.replace(text.slice(at, at + length), ' ');
    if (/[ыэёъ]/i.test(rest)) return false;
    const own = /[іїєґ]/i.test(rest) || UK_ONLY.test(rest);
    const alien = !/[іїєґ]/i.test(rest) && RU_ONLY.test(rest.replace(/(?<!\p{L})(?:все|раз|дома|чем|пока|есть)(?!\p{L})/giu, ' '));
    return russian ? own && !alien : own || !RU_ONLY.test(rest);
  }

  function verbFormUk(text, index, found) {
    const lower = found.toLowerCase();
    if (lower.length < 4 || (found[0] !== lower[0] && !(lower.length > 4 && /(?:ю|[уюая]ть|шь|[еиї]ш|[еєиї]те|[еєиї]мо)(?:ся|сь)?$/.test(lower) && atSentenceStart(text, index) && !lang.properWord('uk', found))) || !/(?:[еєю]|шь?|[мт]о|[мт]е|ть?|ся|сь)$/.test(lower)) return undefined;
    const to = conjugateUk(lower, text.slice(Math.max(0, index - 24), index).toLowerCase());
    return to && ukrainian(text, index, found.length, /(?:[ияаюуеє]т|[еи]шь|еть|[аояие]ть)(?:ся)?$/.test(lower)) ? to : undefined;
  }

  function conjugateUk(w, before) {
    const has = x => lang.validWord('uk', x);
    const often = x => strictZipf('uk', x);
    const asked = /(?:^|[^а-яіїєґ'’ʼ])(?:він|вона|воно|хто|ніхто|який|яка|яке)(?: (?!(?:в|у|на|по|о|об|при|до|з|із|за|для|від|про|під|над|через) )[а-яіїєґ'’ʼ]+){0,2} $/.test(before) && !/(?:^|[^а-яіїєґ'’ʼ])(?:в|у|на|по|о|об|при|до|з|із|за|для|від|про|під|над|через) $/.test(before);
    if ((/(?:[^тс]е|іть)$/.test(w) && !asked) || /тиме(?:ся)?$/.test(w)) return '';
    const known = has(w);
    const rarer = to => !known || (often(w) < 3.6 && often(to) >= often(w) + 1.4);
    const mine = firstPerson('uk', w, has);
    if (mine) return rarer(mine) ? mine : '';
    if (known && !/[уюя]ть(?:ся)?$/.test(w) && !(asked && /е$/.test(w))) return '';
    const back = /[^ьт]ся$|(?:ть|шь|ш|т)ся$/.test(w) ? 'ся' : /(?:[уюео]|те)сь$/.test(w) ? 'сь' : '';
    const core = back ? w.slice(0, -2) : w;
    for (const [shape, ends] of UK_ENDS) {
      const m = shape.exec(core);
      if (!m) continue;
      const stem = m[1].replace(/([бвмпф])л$/, '$1');
      const forms = ends.flatMap(e => {
        const ready = back && /[еє]$/.test(e) ? `${e}ть` : e;
        return [`${m[1]}${ready}${back}`, `${stem}${ready}${back}`, ...(/[бвмпф]$/.test(stem) && /^[юя]/.test(e) ? [`${stem}л${ready}${back}`] : [])];
      });
      const soft = /[бвмпф][яю]ть$/.test(core) && has(`${stem}лять${back}`) ? [`${stem}лять${back}`] : null;
      const good = (soft || [...new Set(forms)].filter(x => x !== w && has(x))).sort((x, y) => often(y) - often(x));
      const hard = /[аиїуюя]т$/.test(core) && has(`${core}ь${back}`) ? `${core}ь${back}` : '';
      if (!good.length) continue;
      if (!hard && good.length > 1 && often(good[0]) < often(good[1]) + 1) return '';
      const to = hard || good[0];
      const they = list => Math.max(...list.map(e => (has(`${m[1]}${e}`) ? 0.1 + often(`${m[1]}${e}`) : 0)));
      const self = known && /е$/.test(w) && they(['уть', 'ють']) >= they(['ать', 'ять', 'лять']);
      if (self || (known && (/е$/.test(w) ? often(to) < often(w) + 0.8 : !rarer(to)))) return '';
      if (/[ую]ть$/.test(core) && ['юють', 'ують'].some(e => has(`${m[1]}${e}${back}`) && often(`${m[1]}${e}${back}`) >= often(to) - 1)) return '';
      const kin = back ? 'ся' : '';
      if (/ть(?:ся|сь)?$/.test(w) && ends[0] === 'уть' && !(/[ая]ть/.test(to.slice(m[1].length)) ? ['ить', 'їть'] : back ? ['еть', 'єть'] : ['е', 'є']).some(e => has(`${stem}${e}${kin}`) || has(`${m[1]}${e}${kin}`))) return '';
      const verb = ['ити', 'іти', 'їти', 'ати', 'яти', 'ути', 'ти', 'уть', 'ють', 'ать', 'ять'].some(e => has(`${stem}${e}${back ? 'ся' : ''}`));
      if (!verb) return '';
      if (/[иї]те$/.test(core) && !/(?:^|[^а-яіїєґ'’ʼ])ви(?: (?:не|вже|завжди|часто|ще|теж|також|там|тут|все|щось))? $/.test(before)) return '';
      if (/[ая]ть$/.test(core) && /[ую]ть/.test(to) && !/(?:вони|всі|усі|які|люди|діти)(?: не)? $/.test(before)) return '';
      return to;
    }
    return '';
  }

  function dotted(word, cand) {
    const lower = word.toLowerCase();
    const at = lower.indexOf('ё');
    if (at < 0 || cand.includes('ё')) return cand;
    const plain = lower.replace(/ё/g, 'е');
    let head = 0;
    while (head < plain.length && plain[head] === cand[head]) head++;
    const to = at < head ? at : at + cand.length - plain.length;
    if (/(?<!д|ст|зн)[ая]е(?:т|шь|м|те)$/.test(cand) || /може(?:т|шь|м|те)$/.test(cand)) return cand;
    return cand[to] === 'е' && (at < head || cand.slice(to) === plain.slice(at)) ? `${cand.slice(0, to)}ё${cand.slice(to + 1)}` : cand;
  }

  const STEADY = new Set(['miss', 'dupdel', 'dupins', 'nn', 'voice', 'ortho', 'tsya', 'breve', 'softsign', 'skip']);
  const limitOf = kind => (STEADY.has(kind) ? PARAMS.steady : PARAMS.shaky);

  function casing(text, start, word) {
    if (word[0] === word[0].toLowerCase()) return 0;
    if (word.length > 1 && word === word.toUpperCase()) {
      const before = text.slice(Math.max(0, start - 30), start).match(/(\p{L}{2,})[^\p{L}\n]*$/u);
      const after = text.slice(start + word.length, start + word.length + 30).match(/^[^\p{L}\n]*(\p{L}{2,})/u);
      return [before, after].some(m => m && m[1] === m[1].toUpperCase()) ? 0 : 2;
    }
    return atSentenceStart(text, start) ? 1 : 2;
  }

  function judge(text, view, t, old, budget) {
    const lower = t.word.toLowerCase().replace(/ё/g, 'е');
    const at = placeOf(view, t.start, t.start + t.word.length);
    if (at < 0) return null;
    if (!rivalMemo.has(lower) && !twoMemo.has(`ru:${lower}`) && lower.length >= PARAMS.minLenTwo) {
      if (budget.left <= 0) return null;
      budget.left--;
    }
    const w = weigh(view, at, lower);
    w.cuts = parted(view, at, lower);
    const plain = old ? old.toLowerCase().replace(/ё/g, 'е') : null;
    const upper = casing(text, t.start, t.word);
    const rows = w.list.filter((r, i) => i < 6 || r.cand === plain);
    for (const r of rows) {
      r.p = trust('unknown', clues(w, r, lower, upper, false, plain));
      if (upper === 1 && lower.length > 4 && SURNAME.test(lower) && r.z < (isName('ru', r.cand) ? PARAMS.surnameZipf : PARAMS.poolZipf)) r.p = 0;
      r.p = Math.min(r.kind === 'echo' && r.z >= PARAMS.poolZipf && !lower.endsWith(r.cand) ? Math.max(r.p, PARAMS.certain) : r.p, daring(lower, r));
    }
    rows.sort((x, y) => y.p - x.p);
    rows.need = rows.length ? limitOf(rows[0].kind) : 1;
    rows.cut = null;
    if (w.cuts.length) {
      const [{ at: place, pair: [x, y] }] = w.cuts;
      const sum = trust('apart', traits(w, lower, upper, splitRepair(t, '')));
      const wary = (/^[свкоу]$/.test(y) && x.length > 1) || (x === 'не' && y.length > 4 && lang.zipf('ru', y) < 5 && !verbal(y) && !/(?:о|ы|а|ен)$/.test(y));
      const p = Math.min(sum, (wary && sum < PARAMS.sober) || (y === 'я' && /[аоеия]$/.test(x) && isKnown(`${x.slice(0, -1)}ая`)) ? PARAMS.least : 1);
      rows.cut = { p: x === 'не' && verbal(y) ? Math.max(p, PARAMS.certain) : p, x, y, text: t.word.slice(0, place) + (y === 'то' && x.length > 2 && !BEFORE_TO.has(x) ? '-' : ' ') + t.word.slice(place) };
    }
    return rows;
  }

  function contested([first, second]) {
    const stem = tsyaStem(first.cand);
    return second !== undefined && second.p >= PARAMS.equal && (stem === null || stem !== tsyaStem(second.cand));
  }

  const SOLID = new Set('ток акк чо чот чет прост ужо тык тяп гео дев кот опрос опросы допрос сеть эхо туже эмо танк пред атм фарма рома нот гады рак псиной петь спам двушка бат долог сели люд яму иго лан истерия истерии лего баков бутыли гад аля оптом вязь мала малы дуо средь еж оной оного оному оным оные оных ато мни тгк аид ночки ночку ост скин скины кде вые считаный считаные считаных считаным считаными бить били била било выла выли выть икать мисо чрез игрек пук пука пуки пуков вдеть вдел вдела иены иен иена иену ест поучает поучать'.split(' '));

  function meant(view, i, lower, upper) {
    if ([view[i - 1], view[i + 1]].some(n => n && n.word === lower)) return {};
    const h = sense.around(view, i);
    if (sense.value(h, lower) > PARAMS.calm) return {};
    const w = weigh(view, i, lower, true, h);
    const top = w.list.find(r => r.cand !== `э${lower}` && lower !== `э${r.cand}`);
    return top ? { top, p: trust('known', [...clues(w, top, lower, upper, true), ...beside(view, i, lower, top.cand)]) } : {};
  }

  function unsure(text) {
    if (!judges().known || !sense.load()) return () => false;
    const view = sense.read(text);
    return end => {
      const i = view.findIndex(t => t.end === end);
      if (i < 0 || !/^[а-я]{2,}$/.test(view[i].word) || !isKnown(view[i].word)) return false;
      const { p } = meant(view, i, view[i].word, casing(text, view[i].start, text.slice(view[i].start, end)));
      return p >= PARAMS.hint;
    };
  }

  const NUMBERED = /(?:^|[^а-яё])(?:оба|обе|два|две|три|четыре)[ \u00a0]+(?:[а-яё]+[иыех][ \u00a0]+){1,2}$/i;

  function misread(text, weak) {
    if (pair.native() !== 'ru' || !sense.load()) return [];
    const view = sense.read(text);
    const found = [];
    view.forEach((t, i) => {
      const lower = t.word;
      if (lower.length < 2 || !/^[а-я]+$/.test(lower) || skipWords.has(lower)) return;
      const from = text.slice(t.start, t.end);
      if (/ё/i.test(from) || (from.length > 1 && from === from.toUpperCase())) return;
      const upper = from[0] !== lower[0];
      if (upper && (lower.length < 3 || !atSentenceStart(text, t.start) || lang.properWord('ru', from))) return;
      if (/[\p{L}\p{M}\p{N}\u00ad_@#$&/\\=<>*+~^`'’.-]$/u.test(text.slice(Math.max(0, t.start - 1), t.start)) || /^(?:[\p{L}\p{M}\p{N}\u00ad_@#$&/\\=<>*+~^`’'-]|\.[\p{L}\p{N}])/u.test(text.slice(t.end, t.end + 2))) return;
      if (!(lang.zipf('ru', lower) > 0 || lang.validWord('ru', lower)) || colloquialFix('ru', from) !== undefined) return;
      const { top, p } = meant(view, i, lower, upper ? 1 : 0);
      if (/^[кч]ем$/.test(lower) && /^[ \u00a0]+ин(?:ым|ой)(?![а-яё])/i.test(text.slice(t.end))) return;
      if (top && [lower, top.cand].every(w => /л[ао](?:сь)?$/.test(w)) && /["»”][ \u00a0]*$/.test(text.slice(Math.max(0, t.start - 3), t.start))) return;
      if (top && /[аяыи]$/.test(lower) && NUMBERED.test(text.slice(Math.max(0, t.start - 50), t.start))) return;
      const enough = top && STEADY.has(top.kind) && top.kind !== 'miss' ? PARAMS.sure : PARAMS.certain;
      if (!top || p < (weak ? PARAMS.hint : enough) || (weak ? p >= enough && !SOLID.has(lower) : SOLID.has(lower))) return;
      found.push({ from, to: applyCase(from, top.cand), index: t.start, options: [], kind: 'sense', z: top.z, p, at: i, why: 'не подходит к соседним словам' });
    });
    found.sort((x, y) => y.p - x.p);
    const kept = [];
    for (const f of found) if (!kept.some(k => Math.abs(k.at - f.at) < PARAMS.sensePause)) kept.push(f);
    return kept.sort((x, y) => x.index - y.index);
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

  const SURNAME = /(?:(?:[оеё]в|[иы]н)(?:а|у|ым|ой|е|ы|ых|ыми)?|[сц]к(?:ий|ого|ому|им|ом|ая|ой|ую|ие|их|ими)|(?:енко|чук|щук|юк|як|ян|дзе|швили|[оеё]вич)(?:а|у|ом|ем|е|и|ей)?)$/;
  const DRESSED = new Set(['swap', 'dupdel', 'dupins', 'confuse', 'sound']);
  const MISSPELT = new Set(['confuse', 'voice', 'breve', 'ortho', 'nn', 'tsya', 'softsign', 'dupins', 'dupdel', 'sound']);

  const SLIPS = new Set(['swap', 'dupdel', 'dupins', 'slip', 'near', 'miss', 'squeeze', 'sound', 'soft', 'rule', 'short', 'confuse', 'voice', 'softsign', 'breve', 'ortho', 'apostrophe', 'accent']);

  function opensRight(text, start, word, info) {
    if (!info.kind || info.kind === 'rule' || info.kind === 'squeeze') return true;
    const named = /^[ \u00a0]\p{Lu}/u.test(text.slice(start + word.length, start + word.length + 2));
    if (named) return info.z >= 6 && ['swap', 'dupdel', 'miss'].includes(info.kind);
    if (word.length >= 9) return info.z >= 3.5 && info.kind !== 'two';
    return SLIPS.has(info.kind) && info.z >= (info.kind === 'swap' || info.kind === 'dupdel' ? 4.5 : 5);
  }

  let places;

  function isPlace(word) {
    if (places === undefined) {
      try {
        places = store.buffer('places_ru.txt');
      } catch {
        places = null;
      }
    }
    return places ? lang.sortedHas(places, word) : false;
  }

  const INNER_RE = /(?<![\p{L}\p{M}\p{N}_@#./\\-])[А-ЯЁ][а-яё]{5,}(?![\p{L}\p{M}\p{N}_@/\\-])/gu;

  function placeNames(text) {
    const changes = [];
    INNER_RE.lastIndex = 0;
    let m;
    while ((m = INNER_RE.exec(text)) !== null) {
      const word = m[0];
      const lower = word.toLowerCase();
      if (lang.zipf('ru', lower) >= PARAMS.suspectZipf || lang.validWord('ru', lower) || lang.properWord('ru', lower) || isName('ru', lower)) continue;
      const d = decide(word, 'ru', 0, { noTwo: true, start: true, place: true });
      if (!d.fix || !isPlace(d.fix.replace(/ё/g, 'е')) || ((word.length < PARAMS.placeLong || atSentenceStart(text, m.index)) && !MISSPELT.has(d.kind) && d.kind !== 'swap')) continue;
      const [a, z] = tokenBounds(text, m.index, m.index + word.length);
      if (SKIP_TOKEN_RE.test(text.slice(a, z))) continue;
      changes.push({ from: word, to: applyCase(word, d.fix), index: m.index, options: d.options.filter(o => o !== d.fix && isPlace(o)).map(o => applyCase(word, o)), kind: d.kind, z: d.z, known: 0 });
    }
    return changes;
  }

  const EN_PREFIX = /^(?:un|non|re|de|dis|mis|pre|over|under|out|sub|super|multi|auto|micro|mini|anti|hyper|semi|counter|pseudo|cross|meta|self|mega|nano|bio|cyber|crypto|geo|neuro|ultra|infra|inter|intra|post)([a-z]{4,})$/;

  function affixed(lower, fix, kind) {
    const m = EN_PREFIX.exec(lower);
    return m !== null && (m[1] === fix || (kind === 'two' && m[1].length > 5 && strictZipf('en', m[1]) >= PARAMS.affixedZipf));
  }

  const GATE = {
    near: { 5: [6, 1], 6: [4.5, 2], 9: [0, 2] }, slip: { 4: [6, 1], 5: [5.5, 1], 6: [4.8, 1] }, extra: { 5: [9, 0], 6: [5, 1], 7: [4, 1] }, lead: { 6: [9, 0], 7: [4.5, 1] },
    sub: { 6: [9, 0], 7: [5, 1], 9: [0, 2] }, two: { 7: [9, 0], 30: [0, 2] }, miss: { 4: [5, 0], 5: [4.5, 0] }, dupdel: { 4: [6, 0], 5: [5.5, 0] }, dupins: { 4: [4.5, 0] }, swap: { 5: [4.5, 0] }, sound: { 5: [5, 1], 6: [4, 2] },
  };

  function doubtful(length, kind, z, margin) {
    const rule = GATE[kind] && Object.entries(GATE[kind]).find(([max]) => length <= Number(max));
    return Boolean(rule) && (z < rule[1][0] || margin < rule[1][1]);
  }

  function decide(word, code, known, opts) {
    const lower = word.toLowerCase();
    const upper = word[0] !== lower[0];
    const cap = upper && !opts.start;
    const first = upper && !cap;
    const surname = first && lower.length >= 5 && SURNAME.test(lower);
    const key = code + (cap ? '^' : opts.place ? '@' : first ? '!' : ':') + (opts.kinds ? '#' + opts.kinds.join(',') + '#' : '') + lower;
    const cached = memo.get(key);
    if (cached) return cached;
    const pool = [];
    const bare = code !== 'ru' && code !== 'en' && latin.restores();
    for (const [edit, kind] of edits1(lower, code)) {
      if (!allowedKind(kind, lower.length, cap)) continue;
      if (opts.kinds && !opts.kinds.includes(kind)) continue;
      if (code === 'ru' && edit.replace(/ё/g, 'е') === lower.replace(/ё/g, 'е')) continue;
      let cand = edit;
      let z = strictZipf(code, cand, kind);
      const full = bare && (z >= PARAMS.poolZipf || DRESSED.has(kind)) ? latin.dressed(cand, z) : null;
      if (full && upper && !DRESSED.has(kind)) continue;
      if (full) [cand, z] = full;
      if (cand === lower) continue;
      if (z < PARAMS.poolZipf || rude(code, cand)) continue;
      if (cap && kind !== 'swap' && kind !== 'dupdel' && z < PARAMS.capFloor) continue;
      if (kind === 'sound' && code === 'en' && lower.length < PARAMS.soundEnglish) continue;
      if (first && kind === 'sound' && (z < PARAMS.capFloor || lower.length < PARAMS.soundStart)) continue;
      if (first && !MISSPELT.has(kind) && (known > 0 || (z < PARAMS.capFloor && (surname || code !== 'ru')))) continue;
      if (first && z < PARAMS.capFloor && isName(code, cand) && !(opts.place && isPlace(cand))) continue;
      const entry = { cand, kind, z, score: z + PARAMS.bonus[kind] - (!cap && isName(code, cand) && !(opts.place && isPlace(cand)) ? PARAMS.namePenalty : 0) };
      const twin = bare ? pool.findIndex(x => x.cand === cand) : -1;
      if (twin < 0) pool.push(entry);
      else if (pool[twin].score < entry.score) pool[twin] = entry;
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
        const extra = twoEdit(lower, code).filter(x => !have.has(x.cand) && !(first && x.z < PARAMS.capFloor && (surname || code !== 'ru' || isName(code, x.cand))));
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
    if (fix && code === 'en' && known === 0) {
      const near = lower.length > 7 && (merged.find(x => x.cand === fix) || {}).kind === 'two' ? pool.filter(x => (x.kind === 'sound' || PARAMS.floorKindsEn.includes(x.kind)) && x.cand.slice(-2) === lower.slice(-2)) : [];
      if (near.length === 1) fix = near[0].cand;
      const top = merged.find(x => x.cand === fix) || {};
      const next = merged.find(x => x.cand !== fix);
      if (affixed(lower, fix, top.kind) || (PARAMS.gate && doubtful(lower.length, top.kind, top.z, next ? top.score - next.score : 9))) fix = null;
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

  const loudly = text => (pair.native() === 'el' ? text.toUpperCase().normalize('NFD').replace(/\u0301/g, '').normalize('NFC') : text.toUpperCase());

  function applyCase(orig, fixed) {
    if (orig.length > 1 && orig === orig.toUpperCase()) return loudly(fixed);
    if (orig[0] !== orig[0].toLowerCase()) return fixed[0].toUpperCase() + fixed.slice(1);
    return fixed;
  }

  const INITIAL = /(?:^|[^\p{L}])\p{Lu}$/u;
  const ABBREVIATED = /(?:^|[^\p{L}])(?:г|гг|ул|им|проф|акад|д|стр|пр|пер|пл|оз|св|тов|гр|мр|др|доц|обл|с|пос|дер|ст|mr|mrs|ms|dr|prof|st|vs)$/iu;
  const LISTING = /(?:т\. ?[деп]|и др|и пр|etc)$/i;

  function atSentenceStart(text, index) {
    let i = index - 1;
    while (i >= 0 && /[ \t\u00a0"'«“„(\[*_]/.test(text[i])) i--;
    if (i < 0 || /[!?…\n\r¿¡]/.test(text[i])) return true;
    if (text[i] === '.') {
      const before = text.slice(Math.max(0, i - 12), i);
      return LISTING.test(before) || !(INITIAL.test(before) || ABBREVIATED.test(before));
    }
    if (text[i] === ')') {
      let open = 0;
      for (let j = i; j >= 0 && i - j < 200 && text[j] !== '\n'; j--) {
        if (text[j] === ')') open++;
        else if (text[j] === '(' && --open === 0) return false;
      }
      return true;
    }
    if (/[-–—•·+>]/.test(text[i])) {
      while (i >= 0 && /[-–—•·+> \t\u00a0]/.test(text[i])) i--;
      return i < 0 || text[i] === '\n' || text[i] === '\r';
    }
    return text[i] === ':' || /[\p{Extended_Pictographic}\ufe0f\u200d]$/u.test(text.slice(Math.max(0, i - 1), i + 1));
  }

  const INFINITIVE_AFTER = new Set(('обязан обязана обязано обязаны намерен намерена намерены вынужден вынуждена вынуждены способен способна способно способны хочу хочешь хочет хотим хотите хотят хотел хотела хотели могу можешь можем можете могут мог могла могли '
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
  const NOT_EVEN = /(?:^|[^а-яё])ни (?:за|на|об?|во?|про|при|от|из|до|для|с|у|к|над|под|перед|через) $/i;

  const BY_HOW_MUCH = /^[^.!?\n]*(?:хват|опозда|при(?:ех|ед|езж)|у(?:ех|ед|езж)|зав[её]л|завод|договор|выгля[дж]|назнач|перен[её]с|отлож|продл|поху[дж]|постав|вырос|увелич|уменьш|подорож|подешев|дороже|дешевле|старше|младше|выше|ниже|раньше|позже|забронир|снял|сним|лет(?![а-яё])|рубл|процент|градус)/i;
  const NOBODY_WHO = /(?:^|[^а-яё])(?:нет|никого|никто|ничего|ничто|нигде|никогда|ни одн[а-яё]+|таког?о?|такой|такая|такие|таких|такому|таким|тот|того|тех|те|вряд ли|едва ли|редк[а-яё]+|сомневаюсь)(?:[^а-яё.!?\n][^.!?\n]*)?,[ \u00a0]*(?:(?:у|к|в|во|о|об|для|с|за|на|от|из|перед|про|без)[ \u00a0]+)?$/i;
  const OPENING = /(?:^|[.!?…\n«"—–-])[ \u00a0]*(?:(?:и|а|но|ну|так|да|тогда|вот)[ \u00a0]+)*$/i;

  function lengthy(text, start, end) {
    if (!sense.load()) return false;
    const view = sense.read(text.slice(Math.max(0, start - 200), end + 200));
    const at = placeOf(view, Math.min(start, 200), Math.min(start, 200) + end - start);
    const h = at < 0 ? null : sense.around(view, at);
    return h !== null && sense.value(h, 'длинна') + PARAMS.lengthy > sense.value(h, 'длина');
  }

  function wondered(text, start, end) {
    const head = text.slice(Math.max(0, start - 160), start);
    if (OPENING.test(head) && /^[ \u00a0]+(?:я|ты|мы|вы|он|она|они|все)(?:[ \u00a0]+[а-яё-]+){0,3}[ \u00a0]+дела(?:л|ла|ли)(?![а-яё])/i.test(text.slice(end))) return true;
    const m = text.slice(end).match(/^([^.!?\n]*)([.!?\n]|$)/);
    if (!m) return false;
    const [clause, rest] = [m[1].split(',')[0], m[1].split(',').slice(1).join(' ')];
    const asked = /(?:^|[^а-яё])(?:спро(?:с|ш)|спраш|поинтересова|дума(?:ешь|ете)|счита(?:ешь|ете)|полага(?:ешь|ете)|по-?тво|по-?ваш|гада[юе]|представля)[^.!?\n]*,[ \u00a0]*$/i.test(head);
    if (m[2] !== '?' && !asked) return false;
    if (m[2] === '?' && /^[ \u00a0]+(?:я|ты|мы|вы|он|она|они)(?:[ \u00a0]+[а-яё-]+){0,2}[ \u00a0]+с?дела(?:л|ла|ли)(?![а-яё])/i.test(clause)) return true;
    const words = clause.toLowerCase().match(/[а-яё-]+/g) || [];
    if (!words.slice(0, 6).some(w => /[аеиоуыя]л(?:а|о|и)?(?:с[ья])?$|^(?:мог|могл[аои]|нес|вез|помог)$/.test(w)) || /(?:ть|ти|чь)(?:ся)?$/.test(words[0]) || ((rest.match(/[а-яё]+/gi) || []).length > 2 && !/^[ \u00a0]*(?:если|когда)(?![а-яё])/i.test(rest))) return false;
    return asked || OPENING.test(head) || /(?:^|[^а-яё])если[ \u00a0]+б[^.!?\n]*,[ \u00a0]*(?:то[ \u00a0]+)?$/i.test(head);
  }

  const CHTOBY_NOT_BEFORE = new Set(['то', 'это', 'там', 'такое', 'ни']);
  const FINITE_OR_INF = /(?:ть|ться|ешь|ишь|ет|ит|ем|им|ете|ите|ют|ут|ят|ат|ется|ится|ются|утся|ятся|атся|л|ла|ло|ли|лся|лась|лось|лись)$/;
  const PO_DETERMINER = /^(?:котор|как|чь|эт|т|вс|одн|кажд|сам|данн|люб|никак|так|ин|друг|сво|мо|тво|наш|ваш)[а-яё]*$/;
  const MINE_VIEW = /^(?:мо|тво|ваш|наш)ему$/;
  const MINE_NEXT = new Set('я ты он она оно мы вы они это все всё там тут здесь тогда сейчас просто вообще лучше надо нужно можно нет да очень так уже именно в на у'.split(' '));
  const PO_ADVERB_OK = new Set(['иному', 'другому', 'своему', 'моему', 'твоему', 'нашему', 'вашему']);
  const CLOTHES = new Set(('платье платья куртку куртки курточку шапку шапки шапочку пальто брюки джинсы штаны шорты юбку юбки кофту кофты кофточку '
    + 'футболку футболки майку майки рубашку рубашки блузку блузки свитер свитера свитшот костюм костюмы пиджак жилет жилетку халат пижаму '
    + 'носки колготки чулки перчатки варежки рукавицы шарф ботинки сапоги туфли кроссовки кеды тапки тапочки шлепки шлепанцы сандалии босоножки '
    + 'балетки валенки угги очки маску кольцо кольца серьги часы браслет цепочку кулон бусы бюстгальтер лифчик трусы трусики купальник плащ '
    + 'пуховик шубу дубленку комбинезон водолазку толстовку худи кардиган лонгслив леггинсы лосины легинсы джеггинсы капюшон бейсболку кепку '
    + 'панаму шляпу бандану ремень пояс галстук обувь одежду белье сорочку ночнушку сарафан топ топик боди корсет гольфы форму фату шлем каску '
    + 'линзы фартук тунику ветровку парку бомбер смокинг фрак мантию платок косынку палантин наушники бахилы').split(' '));
  const ODET = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(од)(еть|ел|ела|ело|ели|ену|енешь|енет|енем|енете|енут|ень|еньте|ев|евать|еваю|еваешь|евает|еваем|еваете|евают|евал|евала|евали|евай|евайте|евая)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
  const ODET_GAP = /^(?:[а-яё]+(?:ое|ую|юю|ые|ие|ий|ый|ой|ее|ей)|мою|твою|свою|нашу|вашу|его|ее|её|их|эту|этот|это|эти|ту|те|сразу|снова|опять|уже|обратно|только|еще|ещё|поверх)$/;
  const HYPHEN_PARTICLE = new Set(['то', 'либо', 'нибудь', 'таки', 'ка', 'де', 'тка']);
  const HYPHEN_PREFIX = new Set(['кое', 'по', 'в', 'во', 'из', 'ни']);
  const TO_WORDS = 'кто|кого|кому|кем|ком|где|куда|откуда|почему|зачем|когда|какой|какая|какое|какие|какую|каким|какого|какому|чей|чья|чьё|чьи|что';
  const CHTO_TO_NEXT = new Set(['же', 'что', 'за', 'ли', 'самое', 'самый']);
  const CHTO_TO_FREE = new Set(['потому', 'оттого', 'затем', 'после', 'тем', 'так']);
  const PARTICIPLE = /(?:ущ|ющ|ащ|ящ|вш|енн|анн|янн|нн|ем[ыоа]|им[ыоа]|ом[ыоа]|ят[ыоа]|т[ыо][йем])/;
  const NOT_ADVERB = new Set('много мало нужно надо видно слышно можно жаль было ясно должно сразу только просто легко трудно'.split(' '));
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
    const listed = new Set();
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
        listed.add(from);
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
    const context = new Map(Object.entries(data.context || {}));
    const keys = [...phrases.keys()].sort((x, y) => y.length - x.length || (x < y ? -1 : 1));
    const parts = keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ \\u00a0]+').replace(/'/g, "['\\u2019]"));
    const first = new Map();
    keys.forEach((k, i) => {
      const run = (k.toLowerCase().match(/^[\p{L}\p{N}_]+/u) || [''])[0];
      if (!first.has(run)) first.set(run, []);
      first.get(run).push(i);
    });
    return { table, words, listed, phrases, colloquial, context, parts, first, re: keys.length ? phraseRegex(parts) : null };
  }

  function phraseRegex(parts) {
    return new RegExp(lean(`(?<![\\p{L}\\p{N}_-])(?:${parts.join('|')})(?![\\p{L}\\p{N}_-])`), 'giu');
  }

  function* phrasesIn(own, text) {
    if (own.first.has('') || /[\u1c80-\u1c88]/.test(text)) {
      yield* text.matchAll(own.re);
      return;
    }
    let end = 0;
    for (const m of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
      if (m.index < end) continue;
      const run = m[0].toLowerCase();
      let re = own.first.get(run);
      if (!re) continue;
      if (Array.isArray(re)) {
        re = new RegExp(phraseRegex(re.map(i => own.parts[i])).source, 'iuy');
        own.first.set(run, re);
      }
      re.lastIndex = m.index;
      const hit = re.exec(text);
      if (!hit) continue;
      end = m.index + hit[0].length;
      yield hit;
    }
  }

  const PARTICLE_HOSTS = new RegExp('^(?:' + TO_WORDS + '|как|кое|сколько|отчего|чем|чему|чего|кем|ком|какую|каким|каких|какими|чей|чья|чьи|чьё|чье|чьего|чьей|чьим|чьих|кого-|откуда|куда|туда|сюда|так|там|тут|вот|все|всё|опять|снова|только|наконец|давно|уже|ещё|еще|сначала|вообще|всё-таки|прям|почти|точно|правда|хоть|он|она|оно|они|я|ты|мы|вы|тебе|мне|ему|ей|нам|вам|им|этот|эта|это|эти|тот|та|те|того|тому|тем|той|ту|тех)$');
  let letterClass = null;
  const LETTER_CLASS = () => letterClass || (letterClass = `${pair.cls(pair.native())}A-Za-z\u00AD`);
  let phraseCache = null;
  let phraseGrams = null;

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
    const files = ['usage_en.json', `usage_${pair.native()}.json`, `misspell_${pair.native()}.json`, 'misspell_en.json'];
    for (const file of PARAMS.misspell ? files : []) {
      let list = [];
      try {
        list = JSON.parse(store.text(file));
      } catch {
        list = [];
      }
      for (const [pattern, fix, flags] of list) {
        const quick = listQuick(pattern);
        if (quick || !file.startsWith('misspell_en')) phraseCache.push({ re: null, pattern, flags: 'g' + flags.replace('x', ''), fix, name: file.startsWith('usage') ? 'usage' : 'list', backref: true, odd: flags.includes('x'), own: file === `usage_${pair.native()}.json` && !file.startsWith('usage_en') && pair.script(pair.native()) === 'Latin', foreign: file.startsWith('usage_en') && pair.latinOnly(), quick: quick ? [quick] : [] });
      }
    }
    const words = needed(phraseCache, [`phrases_${pair.native()}.json`, ...files]);
    phraseCache.forEach((r, i) => (r.needs = words[i]));
    phraseGrams = Int32Array.from(phraseCache.flatMap(r => {
      const [long] = r.quick.concat((r.needs || []).filter(set => set.length === 1).map(([w]) => w)).filter(q => q.length > 2).sort((a, b) => b.length - a.length);
      return long ? [0, (long.length - 3) >> 1, long.length - 3].map(at => gram(long, at)) : [0, 0, 0];
    }));
    return phraseCache;
  }

  const gram = (text, at) => ((text.charCodeAt(at) * 961 + text.charCodeAt(at + 1) * 31 + text.charCodeAt(at + 2)) & 32767) + 1;

  function needs(pattern) {
    let at = 0;
    let depth = 0;
    const rows = [];
    const cost = list => list.reduce((sum, w) => sum + 12 ** -w.length, 0);
    const least = sets => sets.reduce((a, b) => (b && (!a || cost(b) < cost(a)) ? b : a), null);

    function quantity() {
      const m = /^(?:[?*+]|\{(\d+)(?:,\d*)?\})[?+]?/.exec(pattern.slice(at, at + 12));
      if (!m) return 1;
      at += m[0].length;
      return m[0][0] === '+' || Number(m[1]) > 0 ? 2 : 0;
    }

    function either() {
      const ways = [];
      let open = true;
      while (open) {
        ways.push(row());
        open = pattern[at] === '|';
        if (open) at++;
      }
      return ways.some(w => !w) ? null : [...new Set(ways.flat())];
    }

    function row() {
      const sets = [];
      let runs = [''];
      const close = () => {
        if (runs.every(r => r.length >= 2)) sets.push(runs);
        runs = [''];
      };
      const push = letters => {
        const times = quantity();
        if (!times || !letters || runs.length * letters.length > 12) {
          close();
          if (times && letters && letters.length <= 12) runs = letters.slice();
          if (times === 2) close();
          return;
        }
        runs = runs.flatMap(r => letters.map(l => r + l));
        if (times === 2) {
          const tail = letters.slice();
          close();
          runs = tail;
        }
      };
      while (at < pattern.length && pattern[at] !== '|' && pattern[at] !== ')') {
        const c = pattern[at];
        if (c === '(') {
          const m = /^\((?:\?(?:[:=!]|<[=!]|<[^>]*>))?/.exec(pattern.slice(at, at + 40));
          at += m[0].length;
          depth++;
          const inside = either();
          depth--;
          at++;
          const looks = /[=!]$/.test(m[0]);
          const against = m[0].endsWith('!');
          const times = looks ? 1 : quantity();
          if (!looks) close();
          if (!against && times && inside) sets.push(inside);
        } else if (c === '[') {
          let end = at + 1;
          if (pattern[end] === '^') end++;
          if (pattern[end] === ']') end++;
          while (pattern[end] !== ']') end += pattern[end] === '\\' ? 2 : 1;
          const inside = pattern.slice(at + 1, end);
          at = end + 1;
          push(/^[\p{L}'’]{1,4}$/u.test(inside) ? [...new Set([...inside.toLowerCase()])] : null);
        } else if (c === '\\') {
          const m = /^\\(?:[pP]\{[^}]*\}|u\{[^}]*\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/s.exec(pattern.slice(at, at + 40));
          at += m[0].length;
          if (/^\\[bB]$/.test(m[0])) close();
          else push(/^\\[^\p{L}\d]$/u.test(m[0]) ? [m[0][1]] : null);
        } else if (c === '^' || c === '$') {
          at++;
          close();
        } else {
          at++;
          push(c === '.' ? null : [c.toLowerCase()]);
        }
      }
      close();
      if (!depth) rows.push(sets);
      return least(sets);
    }

    const list = either();
    if (!list || at < pattern.length) return null;
    const sets = [];
    for (const set of rows.length === 1 ? rows[0].sort((a, b) => cost(a) - cost(b)) : [list]) {
      if (set.every(w => w.length >= 2) && !sets.some(old => old.every(a => set.some(b => a.includes(b))))) sets.push(set);
    }
    return sets.length ? sets.slice(0, 4) : null;
  }

  function needed(rules, files) {
    return held('wants', files, () => rules.map(r => {
      try {
        return needs(r.pattern);
      } catch {
        return null;
      }
    }));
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

  function raised(found, fix) {
    const letters = found.replace(/[^\p{L}]/gu, '');
    const a = fix.search(/\p{L}/u);
    if (!letters || a < 0 || letters[0] === letters[0].toLowerCase()) return fix;
    if (letters.length > 1 && letters === letters.toUpperCase()) return fix.toUpperCase();
    return fix.slice(0, a) + fix[a].toUpperCase() + fix.slice(a + 1);
  }

  function expandFix(fix, m) {
    return fix.replace(/\$(\d)/g, (_, d) => m[Number(d)] || '');
  }

  function quickLetters(pattern) {
    const m = pattern.match(/^[а-яёa-z]{2,}/i);
    return m ? m[0].toLowerCase() : null;
  }

  const LAUGH = /^(?=(?:.*х){2})[ахпвбмуыэеиігъь]{4,}$/i;
  const CURRENT_BEFORE = /^(?:сил[аеуыой]+|источник\w*|удар\w*|утечк\w*|потреблени\w*|величин\w*|частот\w*|плотност\w*|направлени\w*|подач\w*|переменного|постоянного|электрического)$/;

  function colloquialFix(code, word) {
    const rules = loadRules()[code];
    return rules ? rules.colloquial.get(word.toLowerCase().replace(/ё/g, 'е')) : undefined;
  }

  const SLANG_FORMS = /(?:ц+[аоы]|цц[аоы]?)$|(?:^|-)нить$|^(?:йа|смари|смарю|смареть|собсна+|собснн?а+|штол[еиь]|шта|штоле|кста|спс|пжлст|плиз|нить)$/i;

  function slangy(from) {
    return from.split(/[\s-]+/).some(w => SLANG_FORMS.test(w)) || /-нить$/i.test(from);
  }

  function namedInside(from, to) {
    if (from === from.toUpperCase()) return false;
    const kept = to.toLowerCase().split(/[\s-]+/);
    return from.split(/[\s-]+/).slice(1).some(w => /^[A-Z][a-z]/.test(w) && !/^(?:I'|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?$)/.test(w) && !kept.includes(w.toLowerCase()));
  }

  function phraseRules(text, slang) {
    const rules = loadPhrases();
    if (!rules.length) return [];
    const lower = text.toLowerCase();
    const grams = new Uint8Array(32769);
    grams[0] = 1;
    for (let i = 0; i + 2 < lower.length; i++) grams[gram(lower, i)] = 1;
    const hits = [];
    for (let k = 0; k < rules.length; k++) {
      if ((grams[phraseGrams[k * 3]] & grams[phraseGrams[k * 3 + 1]] & grams[phraseGrams[k * 3 + 2]]) === 0) continue;
      const r = rules[k];
      if (!r.quick.every(q => lower.includes(q)) || (r.needs && !r.needs.every(set => set.some(q => lower.includes(q))))) continue;
      if (!r.re) {
        try {
          r.re = new RegExp(lean(r.pattern), r.flags);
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
        if ((r.own || r.foreign) && (latin.sentenceLang(text, m.index) === 'en') === r.own) continue;
        if (r.odd && (lang.validWord(pair.native(), m[0]) || m[0] === m[0].toUpperCase() || !expandFix(r.fix, m).split(/[\s-]+/).every(w => w.length < 4 || knownWord(w)))) continue;
        hits.push({ s: m.index, e: m.index + m[0].length, found: m[0], fix: r.backref ? expandFix(r.fix, m) : r.fix, name: r.name, backref: r.backref });
      }
    }
    const taken = [];
    const kept = [];
    for (const h of hits.filter(x => x.name === 'usage').concat(hits.filter(x => x.name !== 'usage'))) {
      if (taken.some(([a, z]) => h.s < z && a < h.e)) continue;
      taken.push([h.s, h.e]);
      kept.push(h);
    }
    const letter = new RegExp(`[${LETTER_CLASS()}]`);
    const nouns = pair.native() === 'de' && text !== lower;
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
        if (h.name === 'usage') fix = fix.toLowerCase() === h.found.toLowerCase() ? fix : raised(h.found, fix);
        else if (!h.backref && h.found === h.found.toUpperCase() && h.found.length > 1 && h.found !== h.found.toLowerCase()) fix = fix.toUpperCase();
        else if (!h.backref && h.found[0] !== h.found[0].toLowerCase()) fix = fix[0].toUpperCase() + fix.slice(1);
        to += text.slice(pos, h.s) + fix;
        pos = h.e;
      }
      to += text.slice(pos, sp.z);
      if (to.toLowerCase().replace(/ё/g, 'е') === from.toLowerCase().replace(/ё/g, 'е') && !((nouns || pair.native() === 'uk') && to !== from && sp.hits.every(h => h.name === 'usage'))) continue;
      const [x, y] = tokenBounds(text, sp.a, sp.z);
      if (SKIP_TOKEN_RE.test(text.slice(x, y))) continue;
      const usage = sp.hits.some(h => h.name === 'usage');
      if (/^[A-Za-z]/.test(from) && /\s/.test(from) && !(usage && pair.native() === 'de') && namedInside(from, to)) continue;
      if (from[0] !== from[0].toLowerCase() && from !== from.toUpperCase() && !(usage && /^(?:de|uk)$/.test(pair.native())) && !atSentenceStart(text, sp.a)) continue;
      const toWords = to.split(/[\s-]+/).filter(Boolean);
      const hyph = usage ? null : to.match(/([А-Яа-яЁё]+)-([А-Яа-яЁё]+)$/);
      if (hyph && HYPHEN_PARTICLE.has(hyph[2].toLowerCase()) && !PARTICLE_HOSTS.test(hyph[1].toLowerCase())) continue;
      if (!usage && !toWords.every(w => knownWord(w) || w.length === 1)) continue;
      if (usage ? slang : Boolean(slang) !== slangy(from)) continue;
      const whole = sp.hits.every(h => h.name === 'words');
      if (PARAMS.phrasesKnown && !/[\s-]/.test(from) && !usage && (whole ? lang.validWord(pair.codeOf(from), from) || knownZipf(pair.codeOf(from), from) >= PARAMS.phraseWordZipf : knownWord(from))) continue;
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

  const PLACES = /^(?:росси[яиюей]|белорусси[яиюей]|таиланд|гава[йи]|сталлоне|андроид|малайзи|филиппин|аргентин|голланди|финлянди|екатеринбург|петербург|\S+ович[ауем]*$)/i;

  function ruleChange(text, found, to, index, nouns = false) {
    const initial = found[0];
    if (!nouns && initial !== initial.toLowerCase() && found !== found.toUpperCase() && !PLACES.test(to) && !atSentenceStart(text, index)) return null;
    if (found.length <= 3 && found.length > 1 && found === found.toUpperCase()) return null;
    if (/^[A-Z]+$/.test(found) && /[\u0400-\u04ff]{3}/.test(text)) return null;
    const [a, z] = tokenBounds(text, index, index + found.length);
    if (SKIP_TOKEN_RE.test(text.slice(a, z))) return null;
    const cased = applyCase(found, to);
    return cased === found ? null : { from: found, to: cased, index, options: [], why: 'частая ошибка' };
  }

  const FEMININE_NEXT = /^[ \u00a0]+[а-яё]+(?:[ую]ю|[ую]|ь)(?![а-яё-])/i;
  const ADJECTIVE_NEXT = /^[ \u00a0]+[а-яё]+(?:ое|ее|ую|юю|ые|ие|ий|ый|ой|ых|их|ого|его|ом|ем|ая|яя)(?![а-яё-])/i;
  const PHRASE_BARS = [
    [/^в (?:тихую|крутую|пустую|слепую|ручную|развалку|наглую|ничью|рассыпную|раскорячку)$/, null, FEMININE_NEXT],
    [/^на совсем$/, null, ADJECTIVE_NEXT],
    [/^не капли$/, /(?:^|[^а-яё])(?:бы|если|это|были|было)[ \u00a0]+$/i, null],
    [/^во? (?:первых|вторых|третьих)$/, null, /^[ \u00a0]+[а-яё]+(?:ах|ях|их|ых)(?![а-яё-])/i],
    [/^\S+ либо$/, null, /^[^.!?\n]{0,90}[, ]либо(?![а-яё])/i],
    [/^под час$/, null, /^[ \u00a0]+пик/i],
    [/^от роду не$/, /(?:лет|год[а-яё]*|месяц[а-яё]*|недел[а-яё]*|дн[а-яё]*|ему|ей|мне|им)[ \u00a0]+$/i, null],
    [/^ни (?:кто|что|где|когда|куда|как|кого|чего|кому|чем)$/, null, /^[^.!?\n]{0,80},[ \u00a0]*ни(?![а-яё])/i],
    [/^в правду$/, /(?:вер|игра|резал|смотр)[а-яё]*[ \u00a0]+$/i, /^[ \u00a0]+об?(?![а-яё])/i],
    [/^в слух$/, /(?:превра|обрати|обраща)[а-яё]*[ \u00a0]+$/i, null],
    [/^с права$/, null, /^[ \u00a0]+(?:голоса|собственности)/i],
  ];

  function attributive(joined, plain, next, adverb) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    if (!cp || !next || lang.zipf('ru', joined) < PARAMS.notRareZipf) return false;
    if (adverb) return /(?:ан|ен|ён|ят|ыт|ут)[аоы]?$/.test(next) && lang.zipf('ru', joined) >= PARAMS.notJoinZipf;
    const both = cp.count(`${joined} ${next}`);
    return both >= PARAMS.notPairMin && both >= cp.count(`${plain} ${next}`);
  }

  function phraseBarred(key, text, from, to) {
    for (const [name, before, after] of PHRASE_BARS) {
      if (name.test(key) && ((before && before.test(text.slice(Math.max(0, from - 40), from))) || (after && after.test(text.slice(to, to + 100))))) return true;
    }
    return false;
  }

  const WASLA_RE = /(?<![\p{L}\p{M}\p{N}_-])(?:[وف]?[بلك]?(?:ال)?)إ[\u0621-\u064a]{2,}(?![\p{L}\p{M}\p{N}_-])/gu;

  function wasla(text) {
    const changes = [];
    if (pair.native() !== 'ar') return changes;
    for (const m of text.matchAll(WASLA_RE)) {
      const to = m[0].replace('إ', 'ا');
      const z = lang.zipf('ar', to);
      if (z < PARAMS.waslaZipf || z - lang.zipf('ar', m[0]) < PARAMS.waslaGap || lang.zipf('ar', m[0].replace('إ', 'أ')) >= z) continue;
      changes.push({ from: m[0], to, index: m.index, options: [], why: 'орфография' });
    }
    return changes;
  }

  const CONTRACTED = new Map(("don't doesn't didn't isn't aren't wasn't weren't can't couldn't wouldn't shouldn't won't haven't hasn't hadn't mustn't needn't ain't "
    + "I'm I've I'll I'd you're you've you'll you'd he's she's it's that's what's there's here's who's where's how's let's they're they've they'll they'd "
    + "we're we've we'll we'd could've would've should've might've must've it'll that'll he'll she'll").split(' ').map(w => [w.toLowerCase().replace("'", ''), w]));
  const NEGATED = [...CONTRACTED.keys()].filter(k => k.endsWith('nt'));
  const MISCONTRACTED = new Map(Object.entries({
    "doesn't": 'dosent doesent dosnt doenst deosnt doestn doent doesntt', "didn't": 'didint diddnt dident dindt', "couldn't": 'coudnt culdnt couldt coulnt coudlnt couldent',
    "shouldn't": 'shoudnt shuldnt shouldt shoulnt shoudlnt shouldent', "wouldn't": 'woudnt wuldnt wouldt woulnt woudlnt wouldent', "haven't": 'havnt',
    "hasn't": 'hasent', "hadn't": 'hadent', "wasn't": 'wasent', "weren't": 'wernt', "aren't": 'arnt', "isn't": 'isint', "don't": 'dontt',
  }).flatMap(([to, list]) => list.split(' ').map(w => [w, to])));
  const SPLINTERED = new Map(Object.entries({ iam: "I'm", iv: "I've", iev: "I've", itss: "it's", your: "you're", youer: "you're", yourre: "you're", theyr: "they're", theyer: "they're", wer: "we're", dot: "don't", cat: "can't", ist: "isn't" }));
  const MARKED_RE = /(?<![\p{L}\p{N}\p{M}'’`´‘;@#$&\/\\_.=<>-])([A-Za-z]{1,9})(['’`´‘;])([A-Za-z]{1,4})(?![\p{L}\p{N}\p{M}'’`´‘\/\\_=(<>-])/gu;
  const PARTED_RE = /(?<![\p{L}\p{N}\p{M}'’`´‘@#$&\/\\_.=<>-])(don|doesn|didn|isn|aren|wasn|weren|can|couldn|wouldn|shouldn|won|haven|hasn|hadn)(?: ['’`´] ?| ?['’`´] )t(?![\p{L}\p{N}\p{M}'’`´‘\/\\_=(<>-])/giu;
  const TRAILED_RE = /(?<![\p{L}\p{N}\p{M}'’`´‘"@#$&\/\\_.=<>-])([A-Za-z]{2,8})(['’`´])(?![\p{L}\p{N}\p{M}'’`´])/gu;
  const BARE_RE = /(?<![\p{L}\p{N}\p{M}'’`´‘@#$&\/\\_.=<>-])[A-Za-z]{5,8}(?![\p{L}\p{N}\p{M}'’`´‘@\/\\_=(<>-])/gu;

  function contracted(text) {
    const changes = [];
    if (!/[A-Za-z]t|[A-Za-z] ?['’`´‘;]/i.test(text)) return changes;
    const english = at => !pair.latinOnly() || latin.sentenceLang(text, at) === 'en';
    const put = (from, index, to, why) => {
      if (from.replace(/’/g, "'") === to || from.replace(/’/g, "'").toLowerCase() === to.toLowerCase() || !english(index) || changes.some(c => c.index < index + from.length && index < c.index + c.from.length)) return;
      changes.push({ from, to: to[0] === 'I' && from !== from.toUpperCase() ? to : applyCase(from, to), index, options: [], why });
    };
    for (const m of text.matchAll(MARKED_RE)) {
      const letters = (m[1] + m[3]).toLowerCase();
      const sure = CONTRACTED.get(letters) || MISCONTRACTED.get(letters) || (m[2] !== ';' && SPLINTERED.get(letters));
      if (sure) put(m[0], m.index, sure, CONTRACTED.has(letters) ? 'апостроф' : 'опечатка');
      else if (m[2] !== ';' && /t$/.test(letters) && letters.length > 3 && /n/.test(letters) && lang.zipf('en', `${m[1]}'${m[3]}`.toLowerCase()) < PARAMS.suspectZipfEn) {
        const near = NEGATED.filter(k => distance(letters, k) === 1 && (letters.length > 4 || k.length === 4));
        if (near.length === 1) put(m[0], m.index, CONTRACTED.get(near[0]), 'опечатка');
      }
    }
    for (const m of text.matchAll(PARTED_RE)) put(m[0], m.index, CONTRACTED.get(m[1].toLowerCase() + 't'), 'лишний пробел');
    for (const m of text.matchAll(TRAILED_RE)) {
      const letters = m[1].toLowerCase();
      if ((!NEGATED.includes(letters) && !/^(?:im|ive|youre|theyre|hes|thats|whats|theres)$/.test(letters)) || /(?:^|[\s(\[«"“])['’`´‘]\S/.test(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index))) continue;
      put(m[0], m.index, CONTRACTED.get(letters), 'апостроф');
    }
    for (const m of text.matchAll(BARE_RE)) if (MISCONTRACTED.has(m[0].toLowerCase())) put(m[0], m.index, MISCONTRACTED.get(m[0].toLowerCase()), 'опечатка');
    return changes;
  }

  function slippedSpace(text) {
    const changes = [];
    const words = [...text.matchAll(/(?<![\p{L}\p{N}\p{M}'’@#\/\\_.=-])[A-Za-z]{1,14}(?![\p{L}\p{N}\p{M}'’`´;@\/\\_=(-])/gu)];
    const freq = w => (w.length === 1 ? (/^[ai]$/i.test(w) ? 6 : 0) : CONTRACTED.has(w.toLowerCase()) ? 5.5 : lang.zipf('en', w.toLowerCase()));
    for (let i = 0; i + 1 < words.length; i++) {
      const [a, b] = [words[i][0], words[i + 1][0]];
      const at = words[i].index;
      if (words[i + 1].index !== at + a.length + 1 || text[at + a.length] !== ' ' || /[A-Z]/.test(a.slice(1) + b)) continue;
      const own = Math.min(freq(a), freq(b));
      if (own >= 3 || (Math.max(freq(a), freq(b)) >= 3 && (own >= 2 || lang.validWord('en', (freq(a) < freq(b) ? a : b).toLowerCase()))) || lang.zipf('en', (a + b).toLowerCase()) >= 3 || (a.length === 1 && freq(b) > 0) || (b.length === 1 && freq(a) > 0) || (b[0] === b[1] && freq(a) >= 4.5 && lang.zipf('en', b.slice(1)) >= 3) || /^don$/i.test(b)) continue;
      const near = [[a.slice(0, -1), a.slice(-1) + b, freq(a)], [a + b[0], b.slice(1), freq(b)]].filter(([x, y, whole]) => whole < 3.5 && x && y && freq(x) >= PARAMS.slipSpace && freq(y) >= PARAMS.slipSpace && !(b.length === 2 && y.length === 1) && !(a.length === 2 && x.length === 1))
        .sort((x, y) => Math.min(freq(y[0]), freq(y[1])) - Math.min(freq(x[0]), freq(x[1])));
      if (!near.length || (pair.latinOnly() && latin.sentenceLang(text, at) !== 'en')) continue;
      changes.push({ from: `${a} ${b}`, to: `${near[0][0]} ${near[0][1]}`, index: at, options: [], why: 'пробел не там' });
      i++;
    }
    return changes;
  }

  function quotedApostrophes(text) {
    const code = pair.native();
    const changes = [];
    if ((code !== 'uk' && code !== 'be') || !text.includes('"')) return changes;
    for (const m of text.matchAll(/(?<![\p{L}\p{M}"])([а-яіїєґёў]+)"([яюєїеё][а-яіїєґёў]*)(?![\p{L}\p{M}])/giu)) {
      const whole = `${m[1]}'${m[2]}`.toLowerCase();
      if (lang.zipf(code, whole) >= 2 || lang.validWord(code, whole)) changes.push({ from: m[0], to: `${m[1]}'${m[2]}`, index: m.index, options: [], why: 'апостроф' });
    }
    return changes;
  }

  const AN_SOUND = /^(?:[ai]|o(?!ne(?!ir)|nce|ui)|e(?!u|w)|un(?!i|anim|esc)|uni(?:n|m(?!o)|d)|up|um[bp]|ul|ug|ush|utt|utm|ur[gbn]|uncle|hour|honest|honou?r|heir)/;
  const A_SOUND = /^(?:[bcdfgjklmnpqrstvwyz]|h(?!our|on(?:est|ou?r)|eir|istor|otel|abit|yster|ero|eredit|allucin|erb|ypot|orr|armon|ebr|omage|tml|ttp)|uni(?!n|m|d)|us[aeiu]|ut[aeio]|ur[aeio]|ubi|uk[eru]|eu|ewe|one(?!ir)|once)/;
  const ARTICLE_SKIP = new Set(('are and as at am is in it its if of on or into onto also again already although about above after across around among along against under until unless upon ie eg etc us up out off else ever even '
    + 'always actually any another every each either all once ok okay oh eh uh um aka amp over other others an ii iii iv '
    + 'mba nba nfl nhl nda nfc npc nft mvp mri rna rss rpg rtx sms sms sql ssd suv seo sos led lcd lte lgbt llc faq fbi fda fcc fps hiv hdmi hr hp html http mma mmo mit sat sas sap xml svg sdk smb smtp ssh ssl ftp mpeg mp3 mp4 nsfw nyc nyt nhs nsa nasdaq lan lsd lng nba msn msg mvc mdf rfid rsvp rv sim src std fyi fx fm').split(' '));
  const LETTER_A = /(?:^|[^\p{L}])(?:vitamins?|grade|group|type|plan|hepatitis|class|section|option|series|team|side|part|point|case|step|column|row|key|note|figure|fig|table|appendix|exhibit|level|block|building|room|gate|version|variant|schedule|category|zone|form|model|line|student|person|player|user|company|letters?|and|or|be|to|between|capital|lowercase|uppercase|say|says|said|x|y|b|c|vs)[\s\u00a0]+$/iu;

  function articles(text) {
    const changes = [];
    for (const m of text.matchAll(/(?<![\p{L}\p{N}\p{M}'’`"@#$&\/\\_.=<>*+-])(an?)([ \u00a0]+)([A-Za-z]+(?:[-'][A-Za-z]+)*)(?![\p{L}\p{N}\p{M}_@\/\\]|\.\p{L})/giu)) {
      const [, article, , next] = m;
      const an = article.length === 2;
      const word = next.toLowerCase();
      const [first] = word.split(/[-']/);
      if (article === 'AN' || (next.length > 1 && next !== word && next.slice(1) !== next.slice(1).toLowerCase()) || first.length < 2 || !/[aeiouy]/.test(first)) continue;
      if (/'/.test(word) && !/'s$/.test(word)) continue;
      if (first === word ? ARTICLE_SKIP.has(word) || (lang.zipf('en', word) < (an ? (word.length < 4 ? 4.8 : 3.5) : 2.5) && !(word.length > 4 && lang.validWord('en', word))) : lang.zipf('en', first) < 3.5) continue;
      if (an ? !A_SOUND.test(first) : !AN_SOUND.test(first)) continue;
      if (!an && LETTER_A.test(text.slice(Math.max(0, m.index - 14), m.index))) continue;
      if (article === 'A' && !atSentenceStart(text, m.index)) continue;
      if (pair.latinOnly() && latin.sentenceLang(text, m.index) !== 'en') continue;
      changes.push({ from: article, to: an ? article[0] : article + 'n', index: m.index, options: [], why: 'орфография' });
    }
    return changes;
  }

  const ONTO = new Set(['в', 'во', 'на', 'о', 'об']);
  const THIS_AFTER = new Set('в на за через под про и а но или'.split(' '));
  const NEITHER_NOR = new Set('о об обо за с со к ко у на по из от до для в во над под при через перед между'.split(' '));
  const WHATEVER = /(?:^|[^\p{L}])(?:бы|что|чего|чему|кто|кого|кому|как|куда|где|когда|сколько|чей|чья|чьё|чье|чьи|как(?:ой|ая|ое|ие|ого|ую|им|их|ими)|ни)(?=[^\p{L}])[^.!?;]*$/iu;

  const GOVERNS = /(?:^|[^\p{L}])(?:буд(?:у|ешь|ет|ем|ете|ут|ь|ьте)|с?мо(?:гу|жешь|жет|жем|жете|гут|г|гла|гло|гли|чь)|(?:за)?хо(?:чу|чешь|чет|тим|тите|тят|тел[аио]?|чется|телось)|долж(?:ен|на|но|ны)|над[оа]|нуж(?:ен|на|но|ны)|можно|нельзя|пора|лень|стал[аио]?|стан(?:у|ешь|ет|ем|ете|ут)|нач[аи]\p{L}+|продолж\p{L}+|перест\p{L}+|прекра[тщ]\p{L}+|реши\p{L}+|пыт?а\p{L}+|стара\p{L}+|уме\p{L}+|люб\p{L}+|способ\p{L}+|готов\p{L}*|чтобы?|прид[её]тся|пришлось|приходи\p{L}+|стои(?:т|ло)|следу\p{L}+|бы|давай(?:те)?|собира\p{L}+|намер\p{L}+|обяза\p{L}+|вынужд\p{L}+|разреш\p{L}+|запре\p{L}+|позвол\p{L}+|помо[гжч]\p{L}+|меша\p{L}+|как|куда|где|чем|зачем)(?=[^\p{L}])[^.!?;:,()]*$/iu;
  const LOCATIVE = /(?:^|[^\p{L}])(?:во?|об?|на|при) \p{L}+(?:[ое]м|[ое]мся) [^.!?;:,()]*$/iu;
  const MAYBE_AFTER = /(?:^|[.,!?;:()…\n—-]|(?:^|[^\p{L}])(?:а|и|но|или|да|ну|тут|там|вот|вдруг|хоть|же|ж|если|то|так|потом|тогда|еще|ещё|уже|просто|вообще)) *может +$/iu;

  function unlikely(text, index, end, from, to, kind, before, after, over) {
    if (/^об(?:[ао]|е|[ео]их|[ео]ими?)$/i.test(from) && [before, after].some(w => /^(?:мы|вы|они|нас|вас|них|их|нам|вам|им|ним|нами|вами|ими|ними)$/i.test(w))) return true;
    const head = text.slice(Math.max(0, index - 90), index);
    if (/ем$/i.test(from) && /им$/i.test(to) && before === ',' && /(?:^|[^\p{L}])(?:об?|обо|во?|на|при)(?: [\p{L}-]+){1,4}, *$/iu.test(head)) return true;
    if (kind === '_ите') return /^[^.!?;]*\?/.test(text.slice(end));
    if (kind === '_ть') return before === 'может' && !/(?:^|[^\p{L}])не может +$/iu.test(head);
    if (kind === '_т') return GOVERNS.test(head);
    if (kind === '_е') return ONTO.has(before) && over < 2.5;
    if (kind === '_ться') return before === 'может' && MAYBE_AFTER.test(head);
    if (kind === '_тся') return GOVERNS.test(head);
    if (kind === '_ие') return LOCATIVE.test(head) || /^(?:достойн|полн|лиш|заслужив|требующ)/.test(before);
    if (to === 'этот') return !THIS_AFTER.has(before);
    if (to === 'ни') return NEITHER_NOR.has(after) || /(?:^|[^\p{L}])ни(?: [\p{L}-]+){1,4} +$/iu.test(head);
    if (/^ни$/i.test(from)) return to === 'не' && WHATEVER.test(head);
    if (/^но$/i.test(from)) return before === ',' || before === '^' || before === '-';
    if (/^был[ао]?$/.test(to)) return / и [\p{L}-]+ +$/u.test(head);
    return to === 'себя' && after.startsWith('подобн');
  }

  const MATES = {
    '_тся|_ться': 0.08, '_ться|_тся': 0.08, '_т|_ть': 0.003, '_ть|_т': 0.006, '_ете|_ите': 0.03, '_ите|_ете': 0.03, '_е|_ы': 0.002, '_ы|_е': 0.003,
    '_ие|_ии': 0.001, '_ии|_ие': 0.006, '_ие|_ия': 0.008, '_ия|_ие': 0.01, '_ии|_ия': 0.004, '_ия|_ии': 0.0005, '_ом|_ым': 0.003, '_ым|_ом': 0.001,
    '_ой|_ый': 0.0005, '_ый|_ой': 0.0005, '_ое|_ые': 0.005, '_ые|_ое': 0.005, '_ое|_ая': 0.002, '_ая|_ое': 0.002, '_ла|_ло': 0.01, '_ло|_ла': 0.004,
    '_нам|_ном': 0.005, '_ном|_нам': 0.004, 'кода|когда': 0.002,
  };
  const MATES_KEYS = Object.keys(MATES).filter(key => key[0] === '_');

  function mates(text) {
    const view = sense.read(text);
    const out = [];
    let last = null;
    for (const way of near.ways(text, 'ru')) {
      const { index, from, to, turn, limit, kind, key } = way;
      if (!last || last.index !== index) {
        const at = placeOf(view, index, way.end);
        last = { index, h: at < 0 ? null : sense.around(view, at), near: view.slice(Math.max(0, at - 4), at + 5).filter(t => /^[а-я]/.test(t.word)).length - 1 };
        last.own = last.h && isKnown(from) ? sense.value(last.h, from) : null;
      }
      if (last.own === null || !isKnown(to) || from === to) continue;
      const [x, y] = [from, to].map(w => lang.zipf('ru', w));
      const verb = /^_т/.test(kind);
      const other = sense.value(last.h, to);
      const alike = from.length < 4 && to.length < 4 ? 0 : sharedStart(from, to) >= Math.min(from.length, to.length) - 2 ? 1 : 2;
      out.push({ ...way, clues: [other - last.own, last.own, Math.max(-8, Math.min(turn, 8)), Math.max(-8, Math.min(turn - limit, 8)), y - x, Math.min(x, y), verb && governed(text, index) ? 1 : 0, verb && GOVERNS.test(text.slice(Math.max(0, index - 90), index)) ? 1 : 0, last.near,
        ...MATES_KEYS.map(name => (name === key ? 1 : 0)), ...[0, 1, 2].map(k => (!kind && k === alike ? 1 : 0))] });
    }
    return out;
  }

  const PERHAPS = /(?:^|[^а-яё])(?<!(?<![а-яё])не )может(?: [а-яё-]+){0,4} $/i;
  const AWAITS = /(?:^|[^а-яё])(?:буд(?:у|ешь|ет|ем|ете|ут)|с?мо(?:гу|жешь|жет|жем|жете|гут|г|гла|гло|гли)|(?:за)?хо(?:чу|чешь|чет|тим|тите|тят|тел[аи]?)|долж(?:ен|на|но|ны)|надо|нужно|можно|нельзя|пора|перест[а-яё]+|нач[ани][а-яё]+|продолж[а-яё]+|прекра[а-яё]+|стал[аио]?|стан(?:у|ешь|ет|ем|ете|ут)|реши[а-яё]+|уме[а-яё]+|пыта[а-яё]+|позвол[а-яё]+|помо[гч][а-яё]+|обязан[аоы]?|готов[аоы]?|рад[аы]?|вынужден[аоы]?|намерен[аоы]?|способ(?:ен|на|но|ны)|склон(?:ен|на|но|ны)|хо(?:чется|телось)|при(?:ходится|ходилось|шлось|дется|дётся)|уда(?:лось|стся|ется|ётся)|следу(?:ет|ло)|следовало|стоит|стоило|люб(?:лю|ишь|ит|им|ите|ят|ил[аи]?)|бо(?:юсь|ится|ятся|ялся|ялась)|невозможно|трудно|легко|сложно|приятно|привык[а-яё]*|собира[а-яё]+|мечта[а-яё]+|успе[а-яё]+)(?:(?! [а-яё]+(?:ть|ти|чь)(?:ся)?(?![а-яё])) [а-яё-]+){0,5} $/i;
  const NEVER_WILL = /(?:^|[^а-яё])(?:мне|тебе|ему|ей|нам|вам|им|никому|этому|тому)(?: (?![а-яё]*(?:[еиу]т|ют|[ая]т|л[аои]?)(?:с[яь])? )[а-яё-]+){0,4} не $/i;
  const THIS_IS = /(?:^|[^а-яё])(?:так )?(?:это|значит)[ ,—–-]*$/i;
  const THAT_ONE = /(?:^|[^а-яё])(?:что|пока|если|когда)(?: (?!(?:надо|нужно|можно|нельзя|пора|буд|мо[гж]|хо[чт]|долж|стал|нач|реш|уме|пыт|люб|обязан|готов|следу|стоит|лучше)[а-яё]*)[а-яё-]+){1,3} $/i;
  const COUNT_WORD = /^(?:од(?:ин|но|ну)|дв[ае]|дво[её]х?|тр[ио]е?х?|четыр[её]х?|четверых|пят(?:ь|ерых|надцать|ьдесят|ьсот)|шест(?:ь|надцать|ьдесят|ьсот)|сем(?:ь|надцать|ьдесят|ьсот)|восем(?:ь|надцать|ьдесят|ьсот)|девят(?:ь|надцать|ьсот)|девяносто|десят(?:ь|ок|ки)|одиннадцать|двенадцать|тринадцать|четырнадцать|двадцать|тридцать|сорок|сто|двести|триста|четыреста|тысяч[аиу]?|полтора|полторы|пол)$/i;
  const FILLED = /(?:^|[^а-яё])(?:хо(?:чет|тят)|люб(?:ит|ят)|уме(?:ет|ют)|начина(?:ет|ют)|продолжа(?:ет|ют)|стан(?:ет|ут)|нач(?:нет|нут)|требу(?:ет|ют)|прос(?:ит|ят))(?:(?! [а-яё]+(?:ть|ти|чь)(?:ся)?(?![а-яё])) [а-яё-]+){1,6}(?:,| и| а) $/i;
  const ROW = /(?:^|[^а-яё])буд(?:у|ешь|ет|ем|ете|ут) [^.!?\n]*[а-яё](?:ть|ти|чь)(?:ся)?(?![а-яё])[^.!?\n]*, (?:а также |и |или )?$/i;

  const swaps = new Map();

  function swapped(text) {
    if (swaps.has(text)) return swaps.get(text);
    const best = new Map();
    for (const { clues: values, ...way } of mates(text)) {
      const own = trust('pair', values);
      const often = MATES[way.key] || PARAMS.mixed;
      const odds = own / (1 - own + 1e-9) * often / (1 - often);
      const p = odds / (1 + odds);
      const both = way.turn > way.limit && p >= PARAMS.veto;
      const over = both ? 1 + p : p;
      if (over < PARAMS.equal || (best.has(way.index) && best.get(way.index).over >= over)) continue;
      const need = /^_(?:ть?ся|[еи]те)$/.test(way.kind) ? PARAMS.verbal : /^_(?:ло|ном|нам)$/.test(way.kind) ? PARAMS.sworn : PARAMS.mated;
      const head = text.slice(Math.max(0, way.index - 90), way.index);
      const loose = (way.kind === '_тся' && (AWAITS.test(head) || (NEVER_WILL.test(head) && !IMPERSONAL[way.from.toLowerCase()]) || (THIS_IS.test(head) && /нельзя|всегда|хо[чт]|мечт|люб/i.test(head)) || ROW.test(text.slice(Math.max(0, way.index - 240), way.index)))) || (way.key === 'не|на' && way.after === '#') || (way.from.toLowerCase() === 'на' && COUNT_WORD.test(way.after)) || (/^на$/i.test(way.from) && /^,/.test(text.slice(way.end, way.end + 1))) || /^неде/.test(way.after) || (/^_л[оа]$/.test(way.kind) && /(?:["»”]|(?:^|[^а-яё])это)[ \u00a0]*$/i.test(head)) || (way.kind === '_ться' && FILLED.test(head)) || (/ться$/.test(way.to) && /тся$/.test(way.from) && (THAT_ONE.test(head) || /(?:^|[^а-яё])как следует $/i.test(head)))
        || (/^будите$/i.test(way.from) && !/(?:^|[^а-яё])вы[^а-яё]/i.test(head) && !/^[^.!?\n]{0,40}[а-яё](?:ть|ти|чь)(?:ся)?(?![а-яё])/i.test(text.slice(way.end)))
        || (way.to === 'нечего' && /(?:^|[^а-яё])не(?:т|льзя)?[^а-яё][^.!?;]*$/i.test(head)) || (/^(?:_ия|_ие)/.test(way.kind) && /[а-яё](?:ое|ее|ье) и [а-яё]+(?:ое|ее|ье) $/i.test(head));
      best.set(way.index, { ...way, p, over, sure: !loose && (both || (p >= need && !(way.kind === '_ться' && PERHAPS.test(head)))) });
    }
    const hits = [...best.values()].sort((a, b) => a.index - b.index);
    const kept = hits.filter((h, i) => ![i - 1, i + 1].some(k => hits[k] && hits[k].over > h.over && hits[k].sure >= h.sure && Math.abs(hits[k].index - h.index) < 24 && !/[.!?\n]/.test(text.slice(Math.min(h.end, hits[k].end), Math.max(h.index, hits[k].index)))));
    if (swaps.size > 8) swaps.clear();
    swaps.set(text, kept);
    return kept;
  }

  const CLITICS = "(?:(?:ne|me|te|se|le|la|les|lui|leur|y|en|nous|vous) |[nmtsl]['’])*$";
  const AFTER_TU = new RegExp(`(?:^|[^\\p{L}-])tu ${CLITICS}`, 'iu');
  const AFTER_ILS = new RegExp(`(?:^|[^\\p{L}'’-])(?<!(?:entre|avec|chez|pour|sur|sans|par|comme|contre|vers|que|et|ou) )(?:ils|elles) ${CLITICS}`, 'iu');
  const AFTER_QUI = /(?:^|[^\p{L}])(?:moi|toi|nous|vous)(?:[- ]même)?,? qui(?: [\p{L}']+){0,3} +$/iu;

  const PT_AGO = /^ (?:(?:cerca de|mais de|menos de|quase|uns|umas|aproximadamente|apenas|já|só|bem|pelo menos) ){0,2}(?:\d|(?:um|uma|dois|duas|três|quatro|cinco|seis|sete|oito|nove|dez|quinze|vinte|trinta|cem|v[áa]ri[oa]s|muit[oa]s?|algu(?:m|ns|mas)|pouc[oa]s?|tant[oa]s?|anos|meses|dias|horas|minutos|séculos|décadas|semanas|tempos?)(?![\p{L}]))/iu;
  const PT_AWAY = /^ (?:[\p{L}\d.,]+ ){1,3}(?:horas?|minutos?|km|quil[óô]metros?|metros?|passos?|dias?|semanas?|mês|meses|anos?) (?:de|da|do|das|dos)(?![\p{L}])/iu;
  const IT_HARD = /^ (?:s[^aeiouàèéìòù\W]|z|gn|ps|pn|x|y)/i;
  const RO_NO_NOUN = /^ (?:este|e|nu|se|a|va|ar|era|îi|îl|i|l|o|și|şi|si|să|sa|în|in|de|cu|la|din|pe|ca|că|pentru|înseamnă|inseamna|poate|trebuie|fiind|sunt|au|am|ne|vă|le|îmi|îți|îţi|după|dupa|fără|fara|mai|doar|care|când|cand|sau|iar|dar|ci|deci|chiar|nici)(?!\p{L})/iu;
  const DE_DATIVE = /^(?:aus|bei|mit|nach|von|zu|seit|gegenüber|außer)$/i;

  function awkward(text, index, code, from, to, kind, before) {
    const tail = text.slice(index + from.length, index + from.length + 60);
    const [was, now] = [from.toLowerCase(), to.toLowerCase()];
    if (now === 'ha' && /^[aà]$/.test(was)) return /^ \p{Lu}/u.test(tail);
    if (code === 'pt') return (was === 'há' && now === 'a' && PT_AGO.test(tail)) || (was === 'a' && now === 'há' && PT_AWAY.test(tail)) || (was === 'à' && /^ \p{Lu}/u.test(tail));
    if (code === 'it') return (was === 've' && now === 'vi' && /^ (?:l['’]|n['’]|(?:lo|la|li|le|ne)(?![a-z]))/i.test(tail)) || (/(?:nello|dello|allo|dallo|sullo|quello|bello)$/.test(was) && IT_HARD.test(tail));
    if (code === 'de') return was === 'den' && now === 'dem' && DE_DATIVE.test(before) && /^ [\p{L}-]*-?\p{Lu}[\p{Ll}-]*n(?![\p{L}-])/u.test(tail);
    if (code === 'ro') return (now === 'această' && !/^ \p{Ll}/u.test(tail)) || (now === 'această' && RO_NO_NOUN.test(tail)) || now === 'acestă' || (/[-\u2010\u2011]$/.test(text.slice(Math.max(0, index - 1), index)) && was === 'in');
    if (code === 'uk') return was === 'що б' && now === 'щоб' && /^[^.!;\n]*\?/.test(text.slice(index + from.length));
    if (code !== 'fr') return false;
    const head = text.slice(Math.max(0, index - 60), index);
    if (kind === '_pes') return !AFTER_TU.test(head);
    if (kind === '_pent') return !/es?$/.test(from) || !AFTER_ILS.test(head);
    return (to === 'là' && before === '-') || (from === 'as' && AFTER_TU.test(head)) || AFTER_QUI.test(head);
  }

  function confused(text, weak) {
    const changes = [];
    for (const code of new Set([pair.native(), 'en'])) {
      const joint = code === 'ru' && Boolean(judges().pair) && sense.load();
      const hits = near.scan(text, code, weak ? PARAMS.nearSlack : 0, joint).concat(joint ? swapped(text) : []).filter(h => h.sure !== !!weak);
      const lone = hits.length && code === 'en' && !pair.latinOnly() ? foreignLatin(text) : () => false;
      for (const { from: { length }, to, index, before, after, over, kind } of hits) {
        const end = index + length;
        const from = text.slice(index, end);
        if ((from.length > 1 && from === from.toUpperCase()) || (/^\p{Lu}/u.test(from) && !atSentenceStart(text, index) && !(joint && /^_(?:ой|ый)$/.test(kind)))) continue;
        if (/[\p{L}\p{M}\p{N}\u00ad_@#$&\/\\=<>*+~^`'’.-]$/u.test(text.slice(0, index).slice(-1)) || /^(?:[\p{L}\p{M}\p{N}\u00ad_@#$&\/\\=<>*+~^`’'-]|\.[\p{L}\p{N}])/u.test(text.slice(end, end + 2))) continue;
        if ((before === '"' && after === '"') || lone(index) || (pair.latinOnly() && latin.sentenceLang(text, index) !== code)) continue;
        const gap = code === 'ru' && joint && /^[а-яё]+$/i.test(to) ? from.search(/[ \u00a0][а-яё]+$/i) : -1;
        if (gap > 0 && from.indexOf(' ') === gap && !unbroken(text, index, index + gap + 1, to)) continue;
        if (gap > 0 && to.toLowerCase() === 'насколько' && BY_HOW_MUCH.test(text.slice(end, end + 80))) continue;
        if ((/^an$/i.test(from) && AN_SOUND.test(after)) || (/^сечи$/i.test(from) && /^запорожск/i.test(before))) continue;
        if (code === 'ru' ? !(joint && /^_(?:т|тся|е)$/.test(kind)) && unlikely(text, index, end, from, to, kind, before, after, over) : awkward(text, index, code, from, to, kind, before)) continue;
        if (code !== 'ru' && code !== 'en' && /^ ?(?:\.{2}|…)/.test(text.slice(end))) continue;
        if (/['’‘]$/.test(from) || (from === 'were' && /\b(?:if|wish(?:es|ed)?|though|suppose|supposing)\b[^.!?;]{0,40}$/i.test(text.slice(Math.max(0, index - 60), index)))) continue;
        const fixed = applyCase(from, to);
        changes.push(weak ? { from, index, options: [fixed], why: 'неоднозначно, не менял' } : { from, to: fixed, index, options: [], why: /^_ть?ся$/.test(kind) ? undefined : 'частая ошибка' });
      }
    }
    return changes;
  }

  function sentenceOf(text, at) {
    let from = Math.max(0, at);
    while (from > 0 && !'.!?\n'.includes(text[from - 1])) from--;
    let end = at;
    while (end < text.length && !'.!?\n'.includes(text[end])) end++;
    return text.slice(from, end);
  }

  function englishAt(text, at) {
    if (!pair.latinOnly() || pair.native() === 'en' || latin.sentenceLang(text, at) === 'en') return true;
    return (sentenceOf(text, at).match(/[\p{L}\p{M}]+/gu) || []).length < 3;
  }

  function outdone(text, index, found, to) {
    if (pair.native() !== 'ru' || !/^[а-яё]+$/i.test(to) || !sense.load()) return false;
    const from = Math.max(0, index - 200);
    const view = sense.read(text.slice(from, index + found.length + 200));
    const at = placeOf(view, index - from, index - from + found.length);
    if (at < 0) return false;
    const rows = judge(text.slice(from, index + found.length + 200), view, { word: found, start: index - from }, to, { left: 1 });
    return rows !== null && rows.length > 1 && rows[0].cand !== to.replace(/ё/g, 'е') && rows[0].p >= PARAMS.sober && !contested(rows);
  }

  function applyRules(text) {
    const changes = [];
    const rules = loadRules();
    const taken = [];
    for (const code of Object.keys(rules)) {
      if (SCRIPT[code] && !SCRIPT[code].test(code === 'en' ? text.toLowerCase() : text)) continue;
      const own = rules[code];
      if (!own || !own.re) continue;
      const { phrases } = own;
      for (const m of phrasesIn(own, text)) {
        const key = m[0].toLowerCase().replace(/[ \u00a0]+/g, ' ').replace(/\u2019/g, "'");
        const plain = phrases.get(key);
        if (plain === undefined) continue;
        const to = m[0].includes('\u2019') ? plain.replace(/'/g, '\u2019') : plain;
        if (plain === key) {
          taken.push([m.index, m.index + m[0].length]);
          continue;
        }
        if (code === 'ru' && phraseBarred(key, text, m.index, m.index + m[0].length)) continue;
        if (/^(?:uk|be)$/.test(code) && /^['’ʼ`"]\p{L}/u.test(text.slice(m.index + m[0].length, m.index + m[0].length + 2))) continue;
        if (code === 'en' && (/^-\p{L}/u.test(text.slice(m.index + m[0].length, m.index + m[0].length + 2)) || /\p{L}-$/u.test(text.slice(Math.max(0, m.index - 2), m.index)))) continue;
        if (code === 'en' && !englishAt(text, m.index)) continue;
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
      let code = pair.codeOf(found);
      if (code === 'en' && !SCRIPT.en.test(found.toLowerCase())) continue;
      if (code === 'en' && pair.latinOnly() && ruled(pair.native(), found.toLowerCase()) !== undefined && !englishAt(text, m.index)) code = pair.native();
      if (!rules[code]) continue;
      const to = rules[code].words.get(found.toLowerCase()) || (code === 'uk' ? verbFormUk(text, m.index, found) : code !== 'ru' ? undefined : found.includes('-') ? hyphenParts(found, rules[code].words) : verbForm(text, m.index, found));
      if (to === undefined || taken.some(([a, z]) => m.index < z && a < m.index + found.length)) continue;
      if (code === 'uk' && /[ыэёъ]/i.test(sentenceOf(text, m.index).replace(found, ''))) continue;
      if (code === 'en' && !englishAt(text, m.index)) continue;
      if (found.length < 3 && (!/^ +\p{L}/u.test(text.slice(m.index + found.length)) || /\d\s*$/.test(text.slice(Math.max(0, m.index - 12), m.index)))) continue;
      if (/^['’]\p{L}/u.test(text.slice(m.index + found.length)) || /\p{L}['’]$/u.test(text.slice(Math.max(0, m.index - 2), m.index))) continue;
      if (code === 'ru' && rules.ru.listed.has(found.toLowerCase()) && outdone(text, m.index, found, to)) continue;
      if (code !== 'ru' && found.length > 2 && found === found.toUpperCase() && text !== text.toUpperCase() && /(?:^|[^\p{L}])\p{Lu}[\p{L}-]+[ \u00a0]$/u.test(text.slice(Math.max(0, m.index - 30), m.index))) continue;
      if (pair.latinOnly() && DOMAIN.test(text.slice(m.index + found.length, m.index + found.length + 8))) continue;
      if (/^иво$/i.test(found) && /^[ \u00a0]+[А-ЯЁ]/.test(text.slice(m.index + found.length))) continue;
      if (/^груп$/i.test(found) && /(?:^|[^\p{L}])[\p{Lu}][\p{L}-]*[ \u00a0]+$/u.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
      const c = ruleChange(text, found, to, m.index, code === 'de' && /^\p{Lu}/u.test(to));
      if (c) changes.push(c);
    }
    const soft = /^(?:uk|be)$/.test(pair.native()) ? rules[pair.native()] : null;
    for (const hit of soft ? text.matchAll(/(?<![\p{L}\p{N}_'’ʼ-])[а-яіїєґў]+(?:['’ʼ][а-яіїєґў]+)+(?![\p{L}\p{N}_'’ʼ-])/giu) : []) {
      const to = soft.words.get(hit[0].toLowerCase().replace(/[’ʼ]/g, "'"));
      if (to === undefined || taken.some(([a, z]) => hit.index < z && a < hit.index + hit[0].length)) continue;
      const c = ruleChange(text, hit[0], to.replace(/'/g, hit[0].match(/['’ʼ]/)[0]), hit.index);
      if (c) changes.push(c);
    }
    changes.sort((x, y) => x.index - y.index);
    return changes;
  }

  const MANNERS = ('английски русски немецки французски украински китайски японски испански итальянски польски турецки чешски корейски арабски латински белорусски казахски татарски моему твоему своему нашему вашему другому'
    + ' разному прежнему настоящему новому старому хорошему плохому видимому любому человечески дружески братски детски женски мужски взрослому честному быстрому доброму тихому умному свойски житейски царски домашнему'
    + ' семейному нормальному простому легкому крупному мелкому серьезному деловому военному спортивному хозяйски армейски городски деревенски студенчески стариковски').split(' ');
  let hyphenHeads = null;

  function hyphenSides() {
    if (hyphenHeads) return hyphenHeads;
    hyphenHeads = { first: new Map(), last: new Map() };
    for (const [key, mark] of loadCompounds()) {
      const at = key.indexOf('-');
      if (mark === '+' || mark === '=' || at < 0 || key.indexOf('-', at + 1) > 0) continue;
      const [a, b] = [key.slice(0, at), key.slice(at + 1)];
      for (const [map, x, y] of [[hyphenHeads.first, a, b], [hyphenHeads.last, b, a]]) {
        if (!map.has(x)) map.set(x, []);
        map.get(x).push(y);
      }
    }
    return hyphenHeads;
  }

  function hyphenParts(found, words) {
    const parts = found.split('-');
    if (!parts.every(p => /^[а-яё]+$/i.test(p))) return undefined;
    const fixed = parts.map(p => {
      const to = p.length > 3 ? words.get(p.toLowerCase()) : undefined;
      return to && /^[а-яё]+$/i.test(to) ? to : null;
    });
    if (fixed.some(Boolean)) return parts.map((p, i) => (fixed[i] ? applyCase(p, fixed[i]) : p)).join('-');
    if (parts.length !== 2 || loadCompounds().has(found.toLowerCase().replace(/ё/g, 'е'))) return undefined;
    const [a, b] = parts.map(p => p.toLowerCase().replace(/ё/g, 'е'));
    const strange = w => w.length > 3 && strictZipf('ru', w) === 0 && !lang.validWord('ru', w);
    const bent = (w, x) => /^(?:а|у|е|ы|и|я|ю|ь|ом|ем|ов|ев|ам|ям|ах|ях|ами|ями|ой|ей|ою)?$/.test(w.slice(x.replace(/[аяьйоеуыи]$/, '').length)) && w.startsWith(x.replace(/[аяьйоеуыи]$/, ''));
    const near = (w, list) => ((list || []).some(x => bent(w, x)) ? [] : (list || []).filter(x => Math.abs(x.length - w.length) < 2 && distance([...w], x) === 1));
    const { first, last } = hyphenSides();
    const ends = a === 'по' ? MANNERS : PARTICLE_HOSTS.test(a) ? ['нибудь', 'либо', 'таки'] : [];
    const tail = strange(b) ? near(b, (first.get(a) || []).concat(ends)) : [];
    if (tail.length === 1) return `${parts[0]}-${applyCase(parts[1], tail[0])}`;
    const head = strange(a) ? near(a, last.get(b)) : [];
    return head.length === 1 ? `${applyCase(parts[0], head[0])}-${parts[1]}` : undefined;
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
      const mark = /[*+!=~]$/.test(line) ? line.slice(-1) : '';
      compoundCache.set(mark ? line.slice(0, -1) : line, mark);
    }
    return compoundCache;
  }

  function hyphenate(word) {
    const table = loadCompounds();
    const lower = word.toLowerCase().replace(/ё/g, 'е');
    for (let i = 2; i <= lower.length - 2; i++) {
      const mark = table.get(lower.slice(0, i) + '-' + lower.slice(i));
      if (mark !== undefined && mark !== '+' && mark !== '=') return word.slice(0, i) + '-' + word.slice(i);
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
    if (mark === '~') return false;
    if (/[+!=]/.test(mark)) return true;
    const cp = lang.corpus();
    const h = cp ? cp.count(key) : 0;
    if (parts.length > 2) return h >= PARAMS.hyphenLongMin;
    const s = cp ? cp.count(parts.join(' ')) : 0;
    if (/[ое]$/.test(parts[0]) && lang.zipf('ru', parts[0]) > 0) return h >= PARAMS.hyphenAdverbMin && s <= h * PARAMS.hyphenAdverbRatio;
    if (mark === '*') return s === 0 ? h > 0 || parts.some(p => lang.zipf('ru', p) < PARAMS.hyphenPartZipf) : s <= h * PARAMS.hyphenRatio;
    return h >= PARAMS.hyphenDictMin && s <= h * PARAMS.hyphenDictRatio;
  }

  const BOUND = new Set(('авиа авто агро аква анти аудио аэро био вело видео взаимо водо воен газо гео гидро гипер глав гос дет евро загран земле зоо квази кардио кибер кино контр крипто лже макро'
    + ' мед медиа мега недо метео микро моно мото мульти нано нац нейро нефте обще онко орг паро пед пере пищ пред полит порно проф псевдо психо пром радио сель сис снего соц спец спорт стерео строй суб супер'
    + ' теле термо тех техно турбо ультра физ фарм фито хим хоз экзо эко экстра электро энерго этно вет лесо звуко пыле цвето свето').split(' '));
  const BOUND_SOME = {
    зар: /^плат/,
    само: /^(?:оценк|изоляц|критик|защит|контрол|регуляц|дисциплин|анализ|реализац|деятельност|уверенн|обман|гипноз|суд|удовлетвор|достаточн|надеянн|влюбл)/,
    ген: /^(?:дир|директор|прокур|подряд|план|штаб|инженер|консул)/,
    гор: /^(?:совет|исполком|больниц|администраци|электро|поликлиник|прокур)/,
    жил: /^площад/,
    кап: /^(?:ремонт|строительств|вложени|затрат)/,
    лен: /^област/,
    мат: /^(?:капитал|част|помощ|анализ|ожидани|статистик|модел|плат)/,
    меж: /^город$/,
    мин: /^(?:оборон|труд|образовани|здрав|культур|юст|обр|фин|энерго|транс|природ|спорт|строй|сельхоз|ват)/,
    обл: /^(?:исполком|администраци|совет|суд|центр|больниц|прокур|газ|энерго)/,
    парт: /^(?:билет|актив|собрани|конференц)/,
    поли: /^(?:клини|техн|граф|мер|этилен|уретан|пропилен|карбонат|глот|гон|неврит|метал)/,
    рай: /^(?:центр|отдел|исполком|совет|администраци|больниц|прокур)/,
    рос: /^(?:гварди|гвардее?ц|гвардей|нефт|реестр|атом|комнадзор|потребнадзор|стат|технадзор|телеком|банк|сельхоз|космос|природнадзор|молод|финмониторинг)/,
    сан: /^(?:узел|узл|част|техник|инспекци|инструктор|обработ|книжк|станци|врач|эпид|контрол|пост|пропускник|пин)/,
    сверх: /^(?:прибыль|разум|способност|держав|доходы$|человек$|человеком$|задач|[а-яё]+(?:ый|ий|ая|яя|ое|ее|ые|ие|ого|его|ому|ему|ой|ей|ую|юю|ых|их|ым|им|ыми|ими)$)/,
    тепло: /^(?:снабжени|изоляци|обмен|потер|сет|провод|электро|энерг|ход|воз)/,
    травм: /^пункт/,
    тур: /^(?:фирм|операт|агент|индустри|баз|поездк|пут[её]вк|поход|слет|бизнес|пакет|групп|инструктор|маршрут)/,
    фин: /^(?:план|отдел|директор|помощ|мониторинг|отчет|организаци|поддержк)/,
    фото: /^(?:аппарат|сесси|отч[её]т|обо[ияе]|ателье|вспышк|альбом(?!а$|ов$)|галере[яюе]|охот|конкурс(?!а$|ов$)|модель|камер[аоу]|студи[яюе]|карточк[ауо]|печать|рамк[ауо]|съ[её]мк[ауо]|материал$|материалы|магазин|банк$|бумаг|корреспондент|коллаж|фиксаци|выставк[ауо]|архив$|редактор|шоп|репортаж)/,
    худ: /^(?:рук|совет|фильм|школ)/,
    цвет: /^мет$/,
    юр: /^(?:лиц|фак|отдел|адрес|консульт|помощ|служб|компани)/,
  };
  const BOUND_SHORT = new Set(('детсад детдом медвуз главбух главгад главред гендир физлиц физмат физрук физфак физтех юрлиц юрфак спортзал спортпит спорткар супермен суперкар цветмет хозмаг санпин техред худрук минздрав минюст минфин'
    + ' минобр сельхоз сельпо спецназ спецкор военком нефтебаз нефтегаз облсуд турбаз еврозон евротур промзон телешоу видеоигр видеоряд видеочат видеочип кинозал автобан автовоз автозак автошоу авиашоу авиабаз автобаз'
    + ' зоосад микрочип микромир электроток электрокар электрошок электробус электрощит снегоход снегопад пароход паровоз теплоход тепловоз водопад лесоруб звукоряд пылесос светофор').split(' '));
  const BOUND_NOT = new Set(('видео рядом,видео видео,супер компьютер,супер компьютера,супер компьютеры,супер класс,супер позиции,супер позиция,супер игра,мед ведь,мед лишь,мед веди,мед ведя,кино веду,тех ники,тех ник,тех нику').split(','));
  const BOUND_NAMES = new Set(['гос', 'рос', 'мин', 'соц', 'лже']);

  function boundJoin(a, b, text) {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    if (!(BOUND_SOME[x] ? BOUND_SOME[x].test(y) : BOUND.has(x)) || BOUND_NOT.has(`${x} ${y}`)) return null;
    if (a === a.toUpperCase() && b !== b.toUpperCase()) return null;
    const joined = (x + y).replace(/ё/g, 'е');
    if ((y.length < 4 && !BOUND_SHORT.has(joined)) || GLUE_TAILS.has(y) || GLUE_FREE.has(y) || (x !== 'рос' && lang.zipf('ru', joined) < PARAMS.poolZipf && !lang.validWord('ru', joined))) return null;
    if (/^[А-ЯЁ][а-яё]/.test(b) && !BOUND_NAMES.has(x)) return null;
    if (x === 'тех' && (!/^(?:поддержк|осмотр|процесс|паспорт|задани|обслуживани|надзор|персонал|отдел|регламент|документац|характеристик|карт|директор|центр|помощ|редактор|служб|ред)/.test(y) || /(?:[ои]в|ей|ий|ых|служб|карт|поддержек)$/.test(y))) return null;
    if (x === 'теле' && /(?:^|[^а-яё])(?:в|о|на)[ \u00a0]$/i.test(text)) return null;
    if ((x === 'мин' || x === 'евро') && /\d[ \u00a0]?$/.test(text)) return null;
    const cp = lang.corpus();
    if (cp && cp.count(`${x} ${y}`) > 3 * cp.count(joined) + 3) return null;
    return b === b.toUpperCase() && a === a.toUpperCase() ? a + b : a + y;
  }

  function hyphened(key, joined) {
    const cp = lang.corpus();
    return Boolean(cp) && cp.count(key) > cp.count(joined.toLowerCase().replace(/ё/g, 'е'));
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
        const start = group[0].start;
        const end = group[n - 1].end;
        const joined = n === 2 && !/[+!=]/.test(mark || '') && !taken.some(([a, z]) => start < z && a < end) ? boundJoin(group[0].word, group[1].word, text.slice(Math.max(0, start - 6), start)) : null;
        const allowed = mark !== undefined && compoundAllowed(key, mark, key.split('-'));
        if (joined === null && !allowed) continue;
        if (joined !== null && !(allowed && hyphened(key, joined))) {
          if (!unbroken(text, start, group[1].start, joined)) continue;
          out.push({ from: text.slice(start, end), to: joined, index: start, options: [], why: 'пишется слитно' });
          i++;
          break;
        }
        const same = (t, w) => t && t.word.toLowerCase() === w.toLowerCase();
        if (same(tokens[i + n], group[n - 1].word) || same(tokens[i - 1], group[0].word)) continue;
        const words = group.map(t => t.word);
        if (taken.some(([a, z]) => start < z && a < end) || (mark === '!' && n === 2 && /^[А-ЯЁ][а-яё]/.test(words[1]) && words[1].toLowerCase() !== 'яга')) continue;
        const solid = mark === '+' || mark === '=';
        const to = !solid ? words.join('-') : words[0] === words[0].toUpperCase() ? words.join('') : words[0] + words.slice(1).join('').toLowerCase();
        if (mark === '+' && lang.zipf('ru', to.toLowerCase()) < PARAMS.poolZipf) continue;
        out.push({ from: text.slice(start, end), to, index: start, options: [], why: solid ? 'пишется слитно' : 'пишется через дефис' });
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
    const m = text.slice(Math.max(0, to - 60), to).match(/([\p{L}-]+)[\s,;:]*$/u);
    return m ? m[1].toLowerCase() : '';
  }

  const STRAY_AFTER = new Set('ввиду вкратце вроде всегда вообще вокруг вместо вместе вдруг вполне вовсе'.split(' '));
  const WITH_O = {
    в: /^(?:[вф][^аеёиоуыэюяй]|льд|(?:мне|многи[ехм]|многими|многое|многом|рт[уеы]|сне|лб[уы]|[рл]жи|мгл[еуы]|мху|мрак[еу]?|двор[ея]?|дворы|дворах|дворец|дворц(?:е|ы|ах)|сколько|что|благо)$)/,
    с: /^(?:[сзшж][^аеёиоуыэюяй]|щ|вс(?:[еёя]|ю$)|льд|льв|льн|лж|вчера|(?:мной|мною|мне|многи[ехм]|многими|времен|времени|временем|вторник[ау]|вторым|второго|второй|вторыми|вторых|вкусом|вкуса|вкусами|лб[ао]м?|рт[ао]м?|дна)$)/,
    к: /^(?:вс(?:[еёя]|ю$)|вчераш|вторник|льд|(?:мне|мной|многи[ехм]|многими|многому|второму|второй|вторым|дну|сну|рту|лбу|льву)$)/,
  };

  const CONCESSIVE = 'кто|что|где|куда|откуда|когда|как|сколько|какой|какая|какое|какие|какую|каким|какими|каком|каких|какого|какому|чей|чья|чьё|чье|чьи|кого|кому|кем|чем|чего|чём';
  const CONC_RE = new RegExp('(?<![A-Za-zÀ-ɏЀ-ԯ\\d_-])(' + CONCESSIVE + ')[ \\u00a0]+бы[ \\u00a0]+((?:[а-яё]+[ \\u00a0]+){0,2}?)(не)[ \\u00a0]+([а-яё]+)', 'giu');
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
      if (NOT_EVEN.test(text.slice(Math.max(0, m.index - 12), m.index)) || NOBODY_WHO.test(text.slice(Math.max(0, m.index - 120), m.index)) || !FINITE.test(verb) || infinitive(verb) || middle.some(w => CONC_STOP.has(w)) || (stop >= 0 && rest[stop] === '?')) continue;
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
    const words = (left.slice(from).match(/[A-Za-zÀ-ɏЀ-ԯ-]+/gu) || []).slice(-5).concat(after).map(w => w.toLowerCase());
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

  const LENGTH_ADJ_BEFORE = new Set(['слишком', 'очень', 'так', 'чересчур', 'довольно', 'достаточно', 'немного', 'слегка', 'настолько', 'весьма', 'не', 'была', 'были', 'будет', 'будут', 'стала', 'стали']);
  const NEGATIVE_BEFORE = /(?:^|[^а-яё])(?:ни(?:кто|кого|кому|кем|что|чего|чему|чем|где|куда|откуда|когда|чуть|сколько|как(?:ой|ая|ое|ие|их|им|ими|ого|ому|ом|ую)?)|отнюдь|вовсе|далеко|разве|неужели|неужто)(?![а-яё])[^,.;:!?\n]{0,30}$/i;
  const MONEY_BEFORE = /(?:поступ|перевод|перевед|перевес[тл]|перекин|отправ|перевел|перевё|перечисл|зачисл|внес|внёс|положи|клад|деньг|денег|средств|рубл|доллар|миллион|миллиард|банковск|плат[её]ж|пополн|списа|закин|скин|выплат|транш|направл)[а-яё]*(?![а-яё])[^,.!?\n]{0,60}$/i;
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

  const HOW_LONG = /^[ \u00a0]+(?:so|all|over|almost|nearly|about|quite|more|many|several|some|ages|hours|days|weeks|months|years|decades|a (?:long|very|while|few|couple|week|day|month|year)|an hour|the (?:last|past|whole|longest)|two|three|four|five|six|seven|eight|nine|ten|\d+)(?![a-z])/i;
  const STRANDED = {
    a: [/(?:^|\s)$/, /^[ \u00a0]+time(?![a-z])/i],
    for: [/(?:^|[^a-z])(?:wait|look|ask|search|hop|long|work|fight|call|pray|prepar)(?:ed|ing|e)?[ \u00a0]+$/i, HOW_LONG],
    to: [/(?:^|[^a-z])(?:go|goes|gone|going|went|talk|talked|talking|speak|listen|turn|turned)[ \u00a0]+$/i, /^[ \u00a0]+(?!(?:the|a|an|my|your|his|her|our|their|its|this|that|these|those|me|you|him|us|them|school|work|bed|home|sleep|church)(?![a-z]))[a-z]/i],
    in: [/(?:^|[^a-z])(?:mov|phas|join|log|logg|settl|sett|set|check|sign|com|go|get|gett|turn|hand|giv|break|plug|kick|step|dropp|drop|stay|bring|call|pull|cav|chip|clock|clos|fad|zoom|usher|sink|roll|sleep|be|liv|chim|tun|weigh|opt|buy|let|lett|fly|cash|dial|trad)(?:e|es|s|ed|ing)?[ \u00a0]+$|(?:^|[^a-z])(?:came|went|got|gave|given|broke|broken|brought|sank|sunk|bought|flew|gone|crept|creep|creeping)[ \u00a0]+$/i, null],
    on: [/(?:^|[^a-z])(?:go|goes|going|went|gone|put|puts|putting|light|lights|keep|kept|carry|carried|move|moved|moving|hold|hang|turn|turned|log|logged|logging|sign|signed|get|got|early|later|further|stays?|stayed)[ \u00a0]+$/i, /^[ \u00a0]+(?!(?:a|an|my|your|his|her)(?![a-z]))/i],
    at: [/(?:^|[^a-z])(?:look|looks|looked|looking|staring|stared|laughing|laughed|staying|stayed|working|aiming|arrived|arriving)[ \u00a0]+$/i, /^[ \u00a0]+(?:the (?:moment|time|end|same)|this|night|noon|midnight|home|least|first|once|all|\d+)(?![a-z])/i],
    by: [/(?:^|[^a-z])(?:pass|passed|passes|passing|go|goes|going|went|gone|drop|dropped|stop|stopped|swing|stand|stood|live|lived)[ \u00a0]+$/i, null]
  };

  function stranded(text, at, word, end) {
    const kind = STRANDED[word.toLowerCase()];
    if (kind === undefined) return false;
    return kind[0].test(text.slice(Math.max(0, at - 24), at)) && (kind[1] === null || kind[1].test(text.slice(end, end + 24)));
  }

  const REPEAT_WORDS = /^(?:очень|тихо|тихонько|быстро|медленно|аккуратно|осторожно|далеко|давно|близко|высоко|глубоко|низко|нежно|крепко|сильно|чуть|рано|мало|много|долго|еле|едва|(?:бел|черн|чёрн|красн|син|зелен|зелён|жёлт|желт|маленьк|больш|тонк|толст|длинн|высок|нов|стар)(?:ый|ий|ой|ая|яя|ое|ее|ые|ие|ого|его|ую|юю|ым|им|ых|их))$/;

  function halfJoin(x) {
    return /^[аеёиоуыэюял]/i.test(x) || x[0] !== x[0].toLowerCase() ? 'пол-' + x : 'пол' + x;
  }

  function halfNoun(x) {
    if (x.length < 3) return false;
    const lower = x.toLowerCase();
    return /[аяыи]$/.test(lower) && !ADJECTIVAL.test(lower) && !FINITE_OR_INF.test(lower) && !HALF_SKIP.has(lower) && strictZipf('ru', lower) >= PARAMS.poolZipf;
  }

  function halfRules(text) {
    const changes = [];
    const spaced = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(пол|Пол)[ \u00a0]+([А-Яа-яЁё]+)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/gu;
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
    const hyphen = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(пол)-([а-яё]+)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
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
    const glued = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(пол)([А-Яа-яЁё]{3,})(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/gu;
    while ((m = glued.exec(text)) !== null) {
      const word = m[0];
      const x = m[2];
      if ([word, word.replace(/([аеуя])н([а-яё]{2,3})$/, '$1нн$2')].some(w => knownZipf('ru', w) > 0 || lang.validWord('ru', w)) || attested(word)) continue;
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

  const ORDINAL_END = { й: 'й', ый: 'й', ой: 'й', ий: 'й', я: 'я', ая: 'я', яя: 'я', е: 'е', ое: 'е', ее: 'е', ые: 'е', ие: 'е', го: 'го', ого: 'го', его: 'го', му: 'му', ому: 'му', ему: 'му', ым: 'м', ом: 'м', ем: 'м', ю: 'ю', ую: 'ю', юю: 'ю', х: 'х', ых: 'х', их: 'х', ыми: 'ми', ими: 'ми', ух: 'х', ех: 'х', ёх: 'х' };
  const ORDINAL_RE = new RegExp(`(?<![A-Za-zÀ-ɏЀ-ԯ\\d.,:/_№#*+=-])(\\d{1,4})(-?)(${Object.keys(ORDINAL_END).sort((a, b) => b.length - a.length).join('|')})(?![A-Za-zÀ-ɏЀ-ԯ\\d_-])`, 'gu');
  const COUNTED = /^[ \u00a0]+[а-яё]*(?:ов|ев|ей|ах|ях|лет|раз|недель|минут|секунд|суток|тысяч|часа|ых|их)(?![а-яё])/i;
  const DECADE_BEFORE = /(?:^|[^а-яё])(?:в|начал[аоеу]|конц[аеу]|середин[аеыу]|до|с|из|от|после|дал[её]ких|лихих|наших|тех)[ \u00a0]+$/i;
  const MEASURED = /(?<![A-Za-zÀ-ɏЀ-ԯ\d.,:/_№#*+=-])(\d{1,6})(лет|год(?:а|у|ов|ах)?|день|дн(?:я|ей|ях)|час(?:а|ов)?|минут[аыу]?|секунд[аыу]?|недел[яьюи]|недель|месяц(?:а|ев|ах)?|раза?|рубл(?:ь|я|ей|ях)|копе(?:йка|йки|ек)|доллар(?:а|ов)?|баксов|евро|человека?|тысяч[аиу]?|процент(?:а|ов)?|метр(?:а|ов)?|километр(?:а|ов)?|градус(?:а|ов)?|литр(?:а|ов)?|тонн[аы]?|штук[аи]?|этаж(?:а|ей)?|класс(?:а|ов|е)?|января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;

  function numberEndings(text) {
    const changes = [];
    let m;
    ORDINAL_RE.lastIndex = 0;
    while ((m = ORDINAL_RE.exec(text)) !== null) {
      const [all, n, dash, end] = m;
      const to = ORDINAL_END[end];
      const after = text.slice(m.index + all.length);
      if (dash && to === end) continue;
      const decade = /^(?:[6-9]0|1[89]\d0|20[0-2]0)$/.test(n) || (/^[2-5]0$/.test(n) && (/^[ \u00a0]+(?:год|гг)/i.test(after) || DECADE_BEFORE.test(text.slice(Math.max(0, m.index - 24), m.index))));
      if (end === 'х' && !decade && !(/^[234]$/.test(n) && COUNTED.test(after))) continue;
      if (/^[уеё]х$/.test(end) && !/^[234]$/.test(n)) continue;
      if (end === 'е' && !/^[2-9]0$|\d\d\d0$/.test(n) && !/^[ \u00a0]+[а-яё]/i.test(after)) continue;
      changes.push({ from: all, to: `${n}-${to}`, index: m.index, options: [], why: dash ? 'орфография' : 'число со словом пишется через дефис' });
    }
    MEASURED.lastIndex = 0;
    while ((m = MEASURED.exec(text)) !== null) changes.push({ from: m[0], to: `${m[1]} ${m[2]}`, index: m.index, options: [], why: 'пропущен пробел' });
    return changes;
  }

  function contextRules(text) {
    const changes = numberEndings(text);
    const first = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(в)([ \u00a0]+)(первые)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    let fm;
    while ((fm = first.exec(text)) !== null) {
      const end = fm.index + fm[0].length;
      const next = wordsAfter(text, end, 1)[0];
      const cp = PARAMS.ctx ? lang.corpus() : null;
      let fix;
      if (/^[ \u00a0]+\d/.test(text.slice(end))) fix = false;
      else if (next === undefined || /^[ \u00a0]*[,.;:!?…)]/.test(text.slice(end))) fix = true;
      else if (cp && cp.count('первые ' + next) + cp.count('впервые ' + next) > 0) fix = cp.count('впервые ' + next) > cp.count('первые ' + next);
      else fix = FIRST_VERB.test(next) && !ADJECTIVAL.test(next);
      if (fix) changes.push({ from: fm[0], to: applyCase(fm[1], 'впервые'), index: fm.index, options: [], why: 'пишется слитно' });
    }
    changes.push(...halfRules(text));
    const hardly = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(далеко|отнюдь|вовсе|ничуть|нисколько)[ \u00a0]+(не)([а-яё]{3,})(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = hardly.exec(text)) !== null) {
      const rest = fm[3].toLowerCase();
      if (strictZipf('ru', rest) < PARAMS.notApartZipf) continue;
      const start = fm.index + fm[0].length - fm[2].length - fm[3].length;
      changes.push({ from: fm[2] + fm[3], to: fm[2] + ' ' + fm[3], index: start, options: [], why: 'после «' + fm[1].toLowerCase() + '» частица «не» пишется раздельно' });
    }
    const contrast = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(не)([а-яё]{3,}),[ \u00a0]+а[ \u00a0]+([а-яё]{3,})(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = contrast.exec(text)) !== null) {
      const x = fm[2].toLowerCase();
      const y = fm[3].toLowerCase();
      const tail = w => w.slice(-2).replace(/^и(?=е$)/, 'ы').replace(/^и(?=х$)/, 'ы');
      if (strictZipf('ru', x) < PARAMS.notApartZipf || strictZipf('ru', y) < PARAMS.poolZipf || tail(x) !== tail(y) || y === 'не' || /(?:^|[^а-яё])не[ \u00a0][^.!?,;\n]*$/i.test(text.slice(Math.max(0, fm.index - 60), fm.index))) continue;
      changes.push({ from: fm[1] + fm[2], to: fm[1] + ' ' + fm[2], index: fm.index, options: [], why: 'при противопоставлении с «а» частица «не» пишется раздельно' });
    }
    const ADJ_END = '(?:ый|ая|ое|ые|ого|ой|ую|ым|ых|ыми|ому|ом|ий|яя|ее|ие|его|ей|юю|им|их|ими|ему|ем)';
    const numbered = new RegExp('(?<![A-Za-zÀ-ɏЀ-ԯ\\d_.,-])(\\d+|[A-ZА-ЯЁ])([ \\u00a0]?)((?:процентн|миллионн|миллиардн|тысячн|кратн|этажн|комнатн|градусн|минутн|секундн|месячн|недельн|метров|километров|сантиметров|миллиметров|литров|граммов|килограммов|тонн|ваттн|вольтн|битн|разрядн|ядерн|канальн|образн|дюймов|летн|дневн|часов)' + ADJ_END + '|лети[еяюи]|летием)(?![A-Za-zÀ-ɏЀ-ԯ\\d_-])', 'gu');
    while ((fm = numbered.exec(text)) !== null) {
      const word = fm[3].toLowerCase();
      if (fm[2] && (/^(?:летн|дневн)/.test(word) || (/^часов/.test(word) && !/(?:ой|ая|ое|ую|ого|ом|ому)$/.test(word)))) continue;
      if (/^[A-ZА-ЯЁ]$/.test(fm[1]) && !word.startsWith('образн')) continue;
      if (/^ядерн/.test(word) && fm[2] && !/^[ \u00a0]+(?:проц|чип|cpu|камен|камн|машин|сервер|intel|amd|ryzen|xeon|snapdragon|снап|интел|райзен|ксеон|арм|arm|систем|комп|пк|нот|ноут)/i.test(text.slice(fm.index + fm[0].length))) continue;
      const behind = text.slice(fm.index + fm[0].length, fm.index + fm[0].length + 24);
      if (/^процентн/.test(word) && /^[ \u00a0]+(?:пункт|ставк|облигац|плат[её]ж|доход|расход|бумаг|выплат)/i.test(behind)) continue;
      if (fm[2] && /[ыи](?:х|ми)$/.test(word) && /^(?:комнатн|минутн|секундн|месячн|недельн|метров|километров|сантиметров|миллиметров|литров|граммов|килограммов|дюймов|тысячн|миллионн|миллиардн)/.test(word) && !(/^комнатн/.test(word) && /^[ \u00a0]+(?:квартир|номер|дом|апартамент|люкс|студи|секци|блок)/i.test(behind))) continue;
      if (fm[2] && /[ыи]е$/.test(word) && /(?:^|[^1])[234]$/.test(fm[1]) && /^(?:комнатн|минутн|секундн|месячн|недельн|метров|километров|сантиметров|миллиметров|литров|граммов|килограммов|дюймов|тысячн|миллионн|миллиардн)/.test(word)) continue;
      if (/^[А-ЯЁ]$/.test(fm[1]) && fm[2] && atSentenceStart(text, fm.index)) continue;
      if (!/^(?:лети|образн|дюймов|процентн|этажн|комнатн|кратн|градусн|тысячн|миллионн|миллиардн)/.test(word) && ['пяти', 'двух', 'трех', 'десяти', 'сто', 'много', 'одно'].every(n => strictZipf('ru', n + word) < PARAMS.poolZipf)) continue;
      changes.push({ from: fm[0], to: fm[1] + '-' + fm[3], index: fm.index, options: [], why: 'число со словом пишется через дефис' });
    }
    const repeat = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])([а-яё]{4,})((?:[ \u00a0]+\1)+)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = repeat.exec(text)) !== null) {
      const word = fm[1].toLowerCase();
      if (!REPEAT_WORDS.test(word)) continue;
      const parts = fm[0].split(/[ \u00a0]+/);
      if (parts.some(x => x !== parts[0] && x.toLowerCase() !== word)) continue;
      changes.push({ from: fm[0], to: parts.join('-'), index: fm.index, options: [], why: 'повтор слова для усиления пишется через дефис' });
    }
    const length = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(длинна|длинны|длинной|длинну|длинне)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = length.exec(text)) !== null) {
      const word = fm[1].toLowerCase();
      const before = wordBefore(text, fm.index);
      const after = text.slice(fm.index + fm[0].length);
      if (word === 'длинна' && (LENGTH_ADJ_BEFORE.has(before) || lengthy(text, fm.index, fm.index + word.length))) continue;
      if (word === 'длинны' && (LENGTH_ADJ_BEFORE.has(before) || /[ыи]$/.test(before))) continue;
      if (word === 'длинной' && !/^[ \u00a0]+(?:\d|около|до|примерно|почти|более|менее|больше|меньше|не\s+более|в\s+\d)/iu.test(after)) continue;
      const to = { длинна: 'длина', длинны: 'длины', длинной: 'длиной', длинну: 'длину', длинне: 'длине' }[word];
      changes.push({ from: fm[0], to: applyCase(fm[0], to), index: fm.index, options: [], why: 'длина (существительное) с одной н' });
    }
    const pleased = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(не)[ \u00a0]+(доволен|довольна|довольны)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = pleased.exec(text)) !== null) {
      const before = wordBefore(text, fm.index);
      const after = text.slice(fm.index + fm[0].length);
      if (HARDLY_BEFORE.has(before) || /^[ \u00a0]*,?[ \u00a0]*а[ \u00a0]/u.test(after) || /^[ \u00a0]*ли(?![а-яё])/iu.test(after)) continue;
      changes.push({ from: fm[0], to: fm[1] + fm[2].toLowerCase(), index: fm.index, options: [], why: '«недоволен» пишется слитно' });
    }
    const account = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(на)[ \u00a0]+(сч[её]т)[ \u00a0]+([а-яё]+)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = account.exec(text)) !== null) {
      const next = fm[3].toLowerCase();
      if (ACCOUNT_OF.has(next) || MONEY_BEFORE.test(text.slice(Math.max(0, fm.index - 90), fm.index)) || !/(?:а|я|ы|и|у|ю|ов|ев|ей|ого|его|ой|ей|ых|их)$/.test(next) || strictZipf('ru', next) < PARAMS.poolZipf) continue;
      const head = text.slice(fm.index, fm.index + fm[0].length - fm[3].length).replace(/[ \u00a0]+$/, '');
      changes.push({ from: head, to: applyCase(fm[1], 'на') + fm[2].toLowerCase(), index: fm.index, options: [], why: '«насчёт» (о чём-то) пишется слитно' });
    }
    const autumn = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(осень)[ \u00a0]+([а-яё]+)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = autumn.exec(text)) !== null) {
      const next = fm[2].toLowerCase();
      const before = wordBefore(text, fm.index);
      if (PREPOSITIONS_RU.has(before) || /(?:ая|яя|ой|ей|ую|юю)$/.test(before)) continue;
      if (!(/(?:ый|ий|ое|ее|ые|ие|ого|его|ым|им|ых|их)$/.test(next) || VERY_NEXT.has(next)) || strictZipf('ru', next) < PARAMS.poolZipf) continue;
      changes.push({ from: fm[1], to: applyCase(fm[1], 'очень'), index: fm.index, options: [], why: 'опечатка (с и ч рядом на клавиатуре)' });
    }
    const particle = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])([а-яё]+)[ \u00a0]+[-–][ \u00a0]+(то|либо|нибудь|таки)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = particle.exec(text)) !== null) {
      if (!PARTICLE_HOSTS.test(fm[1].toLowerCase()) || (fm[2].toLowerCase() === 'то' && /^[ \u00a0]+(?:ли|есть|же|самое)(?![а-яё-])/i.test(text.slice(fm.index + fm[0].length)))) continue;
      changes.push({ from: fm[0], to: fm[1] + '-' + fm[2], index: fm.index, options: [], why: 'частица пишется через дефис без пробелов' });
    }
    const taki = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])([а-яё]{3,})[ \u00a0]+(таки)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((fm = taki.exec(text)) !== null) {
      const verb = fm[1].toLowerCase();
      const inf = verb.replace(/л(?:ся|ась|ось|ись)$/, 'ться').replace(/л[аои]?$/, 'ть');
      if (inf === verb || ADJECTIVAL.test(verb) || strictZipf('ru', verb) < PARAMS.poolZipf || strictZipf('ru', inf) < PARAMS.takiInfZipf) continue;
      changes.push({ from: fm[0], to: fm[1] + '-' + fm[2], index: fm.index, options: [], why: 'после глагола «-таки» пишется через дефис' });
    }
    const toby = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(что)([ \u00a0]+)(бы)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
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
      if (CHTOBY_NOT_AFTER.has(before) || before === 'во' || NOT_EVEN.test(text.slice(Math.max(0, m.index - 12), m.index)) || wondered(text, m.index, end)) continue;
      if (after.length > 0 && m[1][0] !== m[1][0].toLowerCase() && atSentenceStart(text, m.index)) continue;
      changes.push({ from: m[0], to: applyCase(m[0], 'чтобы'), index: m.index, options: [] });
    }
    const hyph = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])([а-яё]{2,})-([а-яё]{2,})(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = hyph.exec(text)) !== null) {
      const a = m[1].toLowerCase();
      const b = m[2].toLowerCase();
      if (HYPHEN_PARTICLE.has(b) || HYPHEN_PREFIX.has(a) || (m[2][0] !== b[0] && m[1] !== m[1].toUpperCase())) continue;
      const joined = a + b;
      if (lang.zipf('ru', joined) < PARAMS.hyphenZipf) continue;
      const [x, y] = tokenBounds(text, m.index, m.index + m[0].length);
      if (SKIP_TOKEN_RE.test(text.slice(x, y))) continue;
      if (m[1][0] !== m[1][0].toLowerCase() && !atSentenceStart(text, m.index)) continue;
      changes.push({ from: m[0], to: applyCase(m[0], joined), index: m.index, options: [] });
    }
    const tito = new RegExp('(?<![A-Za-zÀ-ɏЀ-ԯ\\d_-])(' + TO_WORDS + '|как)([ \\u00a0]+)(то)(?![A-Za-zÀ-ɏЀ-ԯ\\d_-])', 'giu');
    while ((m = tito.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const tail = text.slice(end);
      if (/^\s*,/.test(tail) || /^[ \u00a0]+(?:ли(?![а-яё-])|или[ \u00a0]+ин(?:ой|ая|ое|ые|ого|ую|ым|ых|ом|ому)(?![а-яё-]))/i.test(tail)) continue;
      if (m[1].toLowerCase() === 'как') {
        const next = wordsAfter(text, end, 1)[0];
        if (!(next === undefined || KAK_TO_NEXT.has(next) || (VERBISH.test(next) && !ADJECTIVAL.test(next)))) continue;
      }
      const [x, y] = tokenBounds(text, m.index, end);
      if (SKIP_TOKEN_RE.test(text.slice(x, y))) continue;
      if (m[1].toLowerCase() === 'что') {
        const [next, second] = wordsAfter(text, end, 2);
        const prev = wordBefore(text, m.index);
        const ended = /^\s*(?:[.!?…)»"]|$)/.test(tail);
        if (!ended && (CHTO_TO_NEXT.has(next) || CHTO_TO_FREE.has(prev) || CHTOBY_NOT_AFTER.has(prev))) continue;
        if (!ended && ((next === 'и' && /^(?:другое|это|дело)$/.test(second)) || (next === 'как' && !/^то(?:-то)?$/.test(second) && second !== undefined))) continue;
      }
      changes.push({ from: m[0], to: applyCase(m[0], m[1].toLowerCase() + '-то'), index: m.index, options: [] });
    }
    const bound = (from, to) => {
      const [x, y] = tokenBounds(text, from, to);
      return SKIP_TOKEN_RE.test(text.slice(x, y));
    };
    const cutTo = new RegExp('(?<![A-Za-zÀ-ɏЀ-ԯ\\d_-])(' + TO_WORDS + '|как)-т(?![A-Za-zÀ-ɏЀ-ԯ\\d_-])', 'giu');
    while ((m = cutTo.exec(text)) !== null) {
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[1] + '-то', index: m.index, options: [], why: 'частица -то' });
    }
    const glue = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])([а-яё]+)-(же|ж|ли|ль|бы|б|что|я|ты|мы|вы|он|она|оно|они|мне|тебе|нам|вам)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = glue.exec(text)) !== null) {
      const left = m[1].toLowerCase();
      if (left.length < 2 || left === m[2].toLowerCase() || (m[2].toLowerCase() === 'что' && left === 'кое') || (left === 'во' && m[2].toLowerCase() === 'он')) continue;
      if (m[2] !== m[2].toLowerCase() && m[1] !== m[1].toUpperCase()) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[1] + ' ' + m[2], index: m.index, options: [], why: 'пишется раздельно' });
    }
    const twice = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(в|во|на|с|со|к|ко|у|по|за|из|от|до|для|при|об|обо|без|под|над|про|через|и|или|но|the|a|an|to|of|in|and|on|for|at|with|from|by)([ \u00a0]+)(\1)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = twice.exec(text)) !== null) {
      if (stranded(text, m.index, m[1], m.index + m[0].length)) continue;
      if (m[1].toLowerCase() !== m[3].toLowerCase() || (m[3].length === 1 && m[3] !== m[3].toLowerCase() && m[1] !== m[3]) || bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[1], index: m.index, options: [], why: 'повтор слова' });
    }
    const an = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(ан)([ \u00a0]+)([а-яё]+)/giu;
    while ((m = an.exec(text)) !== null) {
      if (AN_NEXT.has(m[3].toLowerCase()) || (m[1] === 'Ан' && !atSentenceStart(text, m.index)) || (m[1] === 'АН' && (/[а-яё]{3}/.test(text) || /ССР$/.test(m[3]))) || bound(m.index, m.index + m[1].length)) continue;
      changes.push({ from: m[1], to: applyCase(m[1], 'на'), index: m.index, options: [], why: 'опечатка' });
    }
    const during = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(в[ \u00a0]+)(течении)([ \u00a0]+)([а-яё]+|\d)/giu;
    while ((m = during.exec(text)) !== null) {
      if (!/^\d/.test(m[4]) && !DURING_NEXT.has(m[4].toLowerCase())) continue;
      changes.push({ from: m[2], to: applyCase(m[2], 'течение'), index: m.index + m[1].length, options: [], why: 'в течение (о времени)' });
    }
    const about = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(при|о|об|обо)([ \u00a0]+)([а-яё]+[нт]ие)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = about.exec(text)) !== null) {
      const word = m[3];
      const fixed = word.slice(0, -2) + 'ии';
      if (lang.zipf('ru', fixed.toLowerCase()) < PARAMS.poolZipf || bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: word, to: applyCase(word, fixed), index: m.index + m[1].length + m[2].length, options: [], why: 'окончание после «' + m[1].toLowerCase() + '»' });
    }
    const poKnown = adj => {
      const cp = PARAMS.ctx ? lang.corpus() : null;
      return adj[0] === adj[0].toLowerCase() && (!cp || cp.count('по-' + adj.replace(/ё/g, 'е')) >= PARAMS.poAdverbMin);
    };
    const poAdverb = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])по([а-яё]{2,}(?:ому|ему))(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = poAdverb.exec(text)) !== null) {
      const whole = m[0].toLowerCase();
      if (knownZipf('ru', whole) >= PARAMS.suspectZipf || lang.validWord('ru', whole) || lang.zipf('ru', m[1].toLowerCase()) < PARAMS.poolZipf) continue;
      if ((PO_DETERMINER.test(m[1].toLowerCase()) && !PO_ADVERB_OK.has(m[1].toLowerCase())) || !poKnown(m[1])) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: m[0].slice(0, 2) + '-' + m[1], index: m.index, options: [], why: 'пишется через дефис' });
    }
    const poSpace = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(по)([ \u00a0]+)([а-яё]{2,}(?:ому|ему))(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = poSpace.exec(text)) !== null) {
      const adj = m[3].toLowerCase();
      if ((PO_DETERMINER.test(adj) && !PO_ADVERB_OK.has(adj)) || lang.zipf('ru', adj) < PARAMS.poolZipf || !poKnown(m[3])) continue;
      const end = m.index + m[0].length;
      const next = wordsAfter(text, end, 1)[0];
      if (/(?:^|[^а-яё])по[ \u00a0]+одно(?:му|й)(?![а-яё])[^.!?\n]*$/i.test(text.slice(Math.max(0, m.index - 160), m.index)) || /^,[ \u00a0]+[а-яё]+(?:ому|ему)(?![а-яё])/i.test(text.slice(end))) continue;
      const punct = /^[ \u00a0]*(?:[,.;:!?…)]|$)/.test(text.slice(end));
      const verb = next !== undefined && (next === 'не' || ((FINITE_OR_INF.test(next) || next.endsWith('ся')) && !ADJECTIVAL.test(next)));
      const view = MINE_VIEW.test(adj) && MINE_NEXT.has(next) && !/(?:ому|ему|у|ю)$/.test(wordsAfter(text, end, 2)[1] || '');
      if ((!punct && !verb && !view) || bound(m.index, end)) continue;
      changes.push({ from: m[0], to: m[1] + '-' + m[3], index: m.index, options: [], why: 'пишется через дефис' });
    }
    const poHyphen = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(по)-([а-яё]{3,})(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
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
    const stray = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_;:/.-])([A-Za-z]+);([A-Za-z]+)(?![A-Za-zÀ-ɏЀ-ԯ\d_;:/.-])/gu;
    while ((m = stray.exec(text)) !== null) {
      const joined = m[1] + m[2];
      if (CONTRACTED.has(joined.toLowerCase()) || lang.zipf('en', joined) < PARAMS.poolZipf || (lang.zipf('en', m[1]) >= PARAMS.poolZipf && lang.zipf('en', m[2]) >= PARAMS.poolZipf)) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: joined, index: m.index, options: [], why: 'лишняя клавиша' });
    }
    const also = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(а)([ \u00a0]+)(так)([ \u00a0]+)(же)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = also.exec(text)) !== null) {
      const end = m.index + m[0].length;
      if (/^\s*,/.test(text.slice(end)) || wordsAfter(text, end, 3).includes('как') || bound(m.index, end)) continue;
      const from = text.slice(m.index + m[1].length + m[2].length, end);
      changes.push({ from, to: applyCase(from, 'также'), index: m.index + m[1].length + m[2].length, options: [], why: 'пишется слитно' });
    }
    const alsoStart = /(?:^|[.!?…\n][ \u00a0)]*)(так)([ \u00a0]+)(же)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = alsoStart.exec(text)) !== null) {
      const from = m[1] + m[2] + m[3];
      const index = m.index + m[0].length - from.length;
      const end = index + from.length;
      const next = wordsAfter(text, end, 6);
      const cp = PARAMS.ctx ? lang.corpus() : null;
      if (/^[ \u00a0]*[,.!?…:;-]/.test(text.slice(end)) || !next.length || next.includes('как') || (/о$/.test(next[0]) && (!cp || cp.count('так ' + next[0]) >= PARAMS.alsoAdverbMin)) || ['и', 'самое', 'самый', 'самая', 'самые', 'же'].includes(next[0]) || (/(?:л[аои]?|[еёуюия]т|н[аоы]?|л[аои]?с[ья]|тся)$/.test(next[0]) && next.slice(1, 3).includes('и')) || bound(index, end)) continue;
      changes.push({ from, to: applyCase(from, 'также'), index, options: [], why: '«также» (тоже) пишется слитно' });
    }
    const priChem = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(при)([ \u00a0]+)(ч[её]м)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = priChem.exec(text)) !== null) {
      const end = m.index + m[0].length;
      const before = wordBefore(text, m.index);
      const next = wordsAfter(text, end, 1)[0];
      const rest = text.slice(m.index);
      const stop = rest.search(/[.!?…\n]/);
      if (/^(?:ни|не|кто|что|я|ты|он|она|мы|вы|они)$/.test(before || '') || next === undefined || /^[ \u00a0]*[—–,.!?)]/.test(text.slice(end)) || ['тут', 'здесь', 'же', 'вообще', 'именно', 'это', 'там', 'тогда', 'я', 'ты', 'он', 'она', 'оно', 'мы', 'вы', 'они'].includes(next)) continue;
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
    const euphony = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-]|[A-Za-zÀ-ɏЀ-ԯ]\.)([вскВСК])([ \u00a0]+)([а-яё]+)/giu;
    while ((m = euphony.exec(text)) !== null) {
      const w = m[3].toLowerCase();
      if ((m[3].length > 1 && m[3] === m[3].toUpperCase()) || !/[аеёиоуыэюя]/.test(w) || STRAY_AFTER.has(w) || (w.length > 6 && /(?:[аеиыуя]л[аои]?|ть|ться)$/.test(w))) continue;
      if (!WITH_O[m[1].toLowerCase()].test(w) || bound(m.index, m.index + 1)) continue;
      const cp = lang.corpus();
      if (cp && !(/в/i.test(m[1]) && /^[вф]/.test(w)) && cp.count(`${m[1].toLowerCase()} ${w}`) > cp.count(`${m[1].toLowerCase()}о ${w}`)) continue;
      changes.push({ from: m[1], to: m[1] + (m[1] === m[1].toUpperCase() && m[3].length > 1 && m[3] === m[3].toUpperCase() ? 'О' : 'о'), index: m.index, options: [], why: 'предлог с «о»' });
    }
    const notAdj = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(не)([ \u00a0]+)([а-яё]{4,})(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
    while ((m = notAdj.exec(text)) !== null) {
      const adj = m[3].toLowerCase();
      const adverb = /[^аеёиоуыэюяй]о$/.test(adj) && !NOT_ADVERB.has(adj);
      if (!adverb && (!/(?:ый|ий|ой|ая|яя|ое|ые|ие|ым|им|ых|их|ую|юю|ыми|ими)$/.test(adj) || /(?:ние|тие|вие|чие)$/.test(adj) || PARTICIPLE.test(adj))) continue;
      const joined = 'не' + adj;
      const next = wordsAfter(text, m.index + m[0].length, 1)[0] || '';
      if ((adj === 'давно' && next === 'ли') || (adj === 'сколько' && next === 'не')) continue;
      if (lang.zipf('ru', joined) < (adverb ? PARAMS.notAdverbZipf : PARAMS.notJoinZipf) && !attributive(joined, adj, next, adverb)) continue;
      if (lang.zipf('ru', adj) < PARAMS.poolZipf) continue;
      if (adverb && infinitive(wordsAfter(text, m.index + m[0].length, 1)[0] || '')) continue;
      const before = wordBefore(text, m.index);
      const after = wordsAfter(text, m.index + m[0].length, 3);
      if ((adj === 'известно' && DATIVE.has(before)) || NOT_SEPARATE.has(before) || NEGATIVE_BEFORE.test(text.slice(Math.max(0, m.index - 60), m.index)) || after.some(w => w === 'а') || /^\s*,\s*а(?![а-яё])/i.test(text.slice(m.index + m[0].length))) continue;
      if (bound(m.index, m.index + m[0].length)) continue;
      changes.push({ from: m[0], to: applyCase(m[0], joined), index: m.index, options: [], why: 'не с прилагательным слитно' });
    }
    const needless = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(ненужно|ненадо|неможно)([ \u00a0]+)([а-яё]+)/giu;
    while ((m = needless.exec(text)) !== null) {
      if (!infinitive(m[3].toLowerCase())) continue;
      changes.push({ from: m[1], to: applyCase(m[1], 'не ' + m[1].toLowerCase().slice(2)), index: m.index, options: [], why: 'пишется раздельно' });
    }
    const etomu = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(по)([ \u00a0]+)(этому)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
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
    const poMore = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(по)([ \u00a0]+)([а-яё]{2,}(?:ее|ей|ше|же|че|ще|ре|ле))(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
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

  const NI_ONE = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(не)[ \u00a0]+((?:(?:в|во|на|об|о|из|у|с|со|к|ко|по|за|от|до|для|при|без|под|над)[ \u00a0]+)?(?:одного|одной|одном|одним|одних|как(?:ой|ая|ое|ие|ого|ому|им|ом|ую|их|ими)(?![A-Za-zÀ-ɏЀ-ԯ\d_]*-)))(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
  const NI_PAIR = /(?<![A-Za-zÀ-ɏЀ-ԯ\d_-])(ни)[ \u00a0]+([а-яё]+)[ \u00a0]+((?:и[ \u00a0]+)?)(не)[ \u00a0]+([а-яё]+)(?![A-Za-zÀ-ɏЀ-ԯ\d_-])/giu;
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

  const GOVERNOR = /^(?:собира|пыта|стара|привык|приуч|науч|реши|реша|хоте|хоч|мог|мож|смог|смож|успе|долж|нача|начин|стал|стан|продолж|перест|плани|намерев|намерен|бои|боял|стесня|люб|уме|обеща|согласи|соглаша|отказа|отказы|готов|способ|обязан|вынужд|предпоч|мечта|надея|разреш|запре|прос|предл|прикаж|приказ|дава|дал|прид|приш|буд|стрем|жела|спеш|думал|дума)/;

  const THIS_BEFORE = /(?:^|[.!?\n,]|(?:^|[^а-яё])(?:как|что|где|когда|почему|если|чем|зачем|откуда|и|а|но|всё|все|кому|мне|тебе|ему|ей|нам|вам|им|всем|очень|уже|так))[ \u00a0]*$/i;

  function singularTsya(lower) {
    const plain = lower.slice(0, -4) + 'тся';
    if (!/[ауюя]тся$/.test(plain)) return plain;
    const one = /нуться$/.test(lower) ? lower.slice(0, -5) + 'ется' : /[ая]ться$/.test(lower) ? lower.slice(0, -5) + 'ится' : null;
    return one && lang.zipf('ru', one) >= PARAMS.verbZipf ? one : null;
  }

  function governed(text, at) {
    const near = (text.slice(Math.max(0, at - 60), at).match(/[^,.;:!?—()\n]*$/) || [''])[0].toLowerCase().match(/[а-яё]+/g) || [];
    return near.slice(-4).some(w => GOVERNOR.test(w) || INFINITIVE_AFTER.has(w));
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
      if (IMPERSONAL[lower] && dativeAt && !(/^(?:как|чем|где|куда|кому|зачем|когда|почему|с|кем|что)$/.test(governor) && /^[^.!?\n]*\?/.test(text.slice(parts[i].index))) && !INFINITIVE_AFTER.has(governor) && !(VERBISH.test(governor) && !ADJECTIVAL.test(governor))) fixed = IMPERSONAL[lower];
      else if (lower.endsWith('ться') && SUBJECT_BEFORE_FINITE.has(prev) && !governed(text, parts[i - 2].index) && (prev !== 'это' || (THIS_BEFORE.test(text.slice(Math.max(0, parts[i - 2].index - 24), parts[i - 2].index)) && !/(?:^|[^а-яё])(?:хо(?:чу|тел[аи]?|чет|тим)|нужно|надо|мечт|люб|главное|важно|обязан)[^.!?\n]*$/i.test(text.slice(Math.max(0, parts[i - 2].index - 60), parts[i - 2].index))))) fixed = singularTsya(lower);
      else if (lower.endsWith('тся') && !lower.endsWith('ться') && INFINITIVE_AFTER.has(prev)) fixed = lower.slice(0, -3) + 'ться';
      if (!fixed || lang.zipf('ru', fixed) < PARAMS.verbZipf) continue;
      changes.push({ from: word, to: applyCase(word, fixed), index: parts[i].index, options: [] });
    }
    return changes;
  }

  const YOU_AFTER = 'если|когда|пока|как|что|раз|где|куда|кого|чего|чем|кому|котор[а-яё]+|сколько|почему|зачем|какой|какая|какое|какие|каких|какую|надеюсь|думаю';
  const YOU_BETWEEN = 'не|сами|сам|сейчас|мне|нам|его|ее|её|их|ему|ей|им|это|этого|сначала|всё|все|тут|там|так|уже|просто|постоянно|вдруг|потом|случайно|сюда|туда|и|тоже|ещё|еще|правильно|сразу|хорошо|точно|себе|себя|часто|обычно|сегодня|завтра|здесь';
  const YOU_RE = new RegExp(`(?<![а-яё-])(?:(${YOU_AFTER}),?[ \\u00a0]+(?:(?:же|ли|бы|уж|то)[ \\u00a0]+)?)?вы[ \\u00a0]+((?:(?:${YOU_BETWEEN})[ \\u00a0]+){0,2})([а-яё]{2,}ите(?:сь)?)(?![а-яё-])`, 'giu');
  const YOU_ALWAYS = /^(?:пишите|ищите|можите|хочите)$/;

  function secondPerson(text) {
    const changes = [];
    YOU_RE.lastIndex = 0;
    let m;
    while ((m = YOU_RE.exec(text)) !== null) {
      const word = m[3].toLowerCase();
      const self = word.endsWith('сь') ? 'ся' : '';
      const stem = word.replace(/ите(?:сь)?$/, '');
      const fixed = word.replace(/ите(сь)?$/, 'ете$1');
      const not = /(?:^|[ \u00a0])не[ \u00a0]/i.test(m[2]);
      if (!YOU_ALWAYS.test(word) && !m[1] && !(not && !word.startsWith('пойм'))) continue;
      if (word.endsWith('едите') || lang.zipf('ru', `${stem}ет${self}`) < PARAMS.poolZipf || lang.zipf('ru', `${stem}ит${self}`) >= PARAMS.suspectZipf) continue;
      if (lang.zipf('ru', fixed) === 0 && !lang.validWord('ru', fixed)) continue;
      changes.push({ from: m[3], to: applyCase(m[3], fixed), index: m.index + m[0].length - m[3].length, options: [], why: 'орфография' });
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
      const key = straight(from.toLowerCase().replace(/[\s\u00a0]+/g, ' ').trim());
      if (!key) continue;
      const value = straight(to.toLowerCase());
      learned.set(key, value);
      if (!key.includes(' ')) skipWords.add(key);
      skipWords.add(value);
    }
    learnedRe = null;
    if (learned.size === 0) return;
    const keys = [...learned.keys()].sort((x, y) => y.length - x.length || (x < y ? -1 : 1));
    const body = keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[ \\u00a0]+')).join('|');
    learnedRe = new RegExp(lean(`(?<![\\p{L}\\p{N}_-])(?:${body})(?![\\p{L}\\p{N}_-])`), 'giu');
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
      if (spans) spans.push([size, size + to.length, c]);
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
        if (word[0] !== word[0].toLowerCase() && !(native === 'de' && PARAMS.nounCaps) && !atSentenceStart(text, start)) continue;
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

  function alienRanges(text) {
    const ranges = [];
    for (const line of text.matchAll(/[^\n]+/g)) {
      const words = line[0].match(/[\u0400-\u04ff']+/g) || [];
      const theirs = words.filter(w => /[іїєґўІЇЄҐЎ]/.test(w)).length;
      if (theirs === 0) continue;
      if (theirs > 2 && theirs * 8 >= words.length) ranges.push([line.index, line.index + line[0].length]);
      else for (const m of line[0].matchAll(/[^.!?…]+/g)) if (/[іїєґўІЇЄҐЎ]/.test(m[0])) ranges.push([line.index + m.index, line.index + m.index + m[0].length]);
    }
    return ranges;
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
    const alien = native === 'ru' && /[іїєґўІЇЄҐЎ]/.test(text) ? alienRanges(text) : [];
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      const tok = m[0];
      if (SKIP_TOKEN_RE.test(tok) || alien.some(([a, z]) => m.index >= a && m.index < z)) continue;
      for (const code of pair.spell() ? [native, 'en'] : ['en']) {
        const re = new RegExp(pair.partRe(code).source, 'g');
        let pm;
        while ((pm = re.exec(tok)) !== null) {
          const word = pm[0];
          const start = m.index + pm.index;
          const before = tok[pm.index - 1];
          const after = tok[pm.index + word.length];
          const other = code === 'en' || native === 'ru' ? /[\p{L}\p{M}\u00ad]/u : nativeOther;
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
    if (d.fix) return { word: d.fix, z: strictZipf(code, d.fix), cost: 1, loose: true };
    return null;
  }

  function pairRepair(a, b, text) {
    if (a.code !== b.code || !a.bare || !b.bare || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    const wa = a.word.toLowerCase();
    const wb = b.word.toLowerCase();
    if (a.code === 'en' && (untranslit(wa) || untranslit(wb))) return null;
    if (pair.native() === 'de' && (b.word[0] !== wb[0] || (a.word[0] !== wa[0] && !atSentenceStart(text, a.start)))) return null;
    const za = knownZipf(a.code, wa);
    const zb = knownZipf(b.code, wb);
    const single = singleOf(a.code);
    if ((wa.length === 1 && wb.length === 1) || (wa === 'де' && /^(?:л[ая]|лос|лас|ль|ле|си|сантос)$/.test(wb))) return null;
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
    if (!best || (best.loose && a.code === 'ru' && Math.max(za, zb) >= PARAMS.suspectZipf)) return null;
    const to = applyCase(a.word, best.x) + (/^(?:нибудь|либо)$/.test(best.y) ? '-' : ' ') + best.y;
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
      if (!best || score > best.score) best = { score, x: rx.word, y: ry.word, cost: rx.cost + ry.cost, loose: rx.loose || ry.loose };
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
  const TAIL_B = new Set('хотя если как что кто где когда куда был была было были я ты мы вы он она они это то да ну мне тебе ему ей нам вам им еще ещё уже мог могла могли хотел хотела хотели надо лучше нужно только так тогда кому кого чего сам сама сами может можно почему зачем сколько'.split(' '));
  const TAIL_PRONOUNS = new Set(['ее', 'её', 'их', 'им', 'ей', 'ею']);
  const TAIL_J = new Set('был была было были буду будет есть знаю хочу говорю говорил сказал я ты мы вы он она оно они это то так там тут вот да ну уж что кто где когда куда чего чем кого кому сколько почему зачем откуда какой какая какие какое твою все всё мне тебе ему ей нам вам им меня тебя его ее её нас вас их нет раз ведь сам сама сами такой такая такие еще ещё уже че чё надо можно нельзя'.split(' '));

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

  function splitRepair(a, text) {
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
        if (tail && tail.has(y) && x.length >= 2 && known < PARAMS.suspectZipf && shortOk && (y.length === 1 || strictZipf(a.code, x) >= PARAMS.tailZipf)) hits.push({ score: strictZipf(a.code, x), x, y });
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
      if (endingLike(x, y) || (!helper && pairCount(x, y) < PARAMS.ctxSplitMin)) continue;
      if ((low >= PARAMS.splitZipf || (helper && low >= PARAMS.helperSplitZipf)) && low >= known + 2) hits.push({ score: low, x, y });
    }
    if (hits.length === 0) return corpusSplit(a, lower, known) || gluedSplit(a, lower, known);
    if (hits.length !== 1 || !splitSeen(hits[0].x, hits[0].y)) return null;
    const strong = hits[0].x === 'не' && hits[0].score >= PARAMS.poolZipf;
    return { from: a.word, to: applyCase(a.word, negation(hits[0].x, hits[0].y, text, a.start)) + ' ' + hits[0].y, index: a.start, options: [], kind: 'split', z: hits[0].score, known, strong };
  }

  const COINED_KINDS = new Set(['near', 'sub', 'slip', 'two']);
  const DERIVED_KINDS = new Set(['near', 'sub', 'slip', 'two', 'extra', 'again', 'edge', 'lead', 'split', 'mood']);
  const LONG_PREFIX = new RegExp('^(?:' + ('авиа авто агро анти арт аудио аэро банд бизнес био бое вело веб видео внутри газо гео гига гидро гипер гос градо дип евро зам зоо инвест интер инфо кардио квази кибер кино контр крипто крио лже макро мало мега мед медиа меж мета метео микро мини много моно мото мульти нано нарко нац нейро нео нефте обще одно около онко палео пневмо полит полу полутора порно пост право пред пресс прод противо проф псевдо психо радио райо ретро робо само сверх сейсмо сельхоз соц спец спорт стерео строй супер теле тепло термо техно тех транс тур турбо ультра фарм фин физ фото хим хоз эко экзо эконом экс экстра электро энерго этно двух трех четырех пяти шести семи восьми девяти десяти южно северо западно восточно ново старо лево разно высоко низко средне легко тяжело слабо сильно густо плотно свеже сладко вечно плохо хорошо быстро медленно крупно мелко тонко толсто узко широко глубоко ярко светло темно красно черно бело сине зелено желто серо золото железо водо воздухо огне пыле влаго морозо жаро звуко шумо свето цвето скоро равно нижне верхне ранне поздне древне после давно полно мульти мото фото аудио нефте газо судо авто').split(' ').sort((a, b) => b.length - a.length).join('|') + ')([а-яё]{5,})$');
  const derivedMemo = new Map();

  function derived(lower) {
    let hit = derivedMemo.get(lower);
    if (hit !== undefined) return hit;
    const known = w => lang.zipf('ru', w) >= PARAMS.derivedZipf || lang.validWord('ru', w);
    const heard = (w, z = PARAMS.derivedZipf) => strictZipf('ru', w) >= z || (z <= PARAMS.derivedZipf && lang.validWord('ru', w));
    let m;
    hit = ((m = lower.match(/^не([а-яё]{3,})(?:[ыио]й|[ая]я|[оеы]е|ие|[ое]го|[ое]му|[ыи]м|[ыи]х|[ую]ю|[ыи]ми|[ое]м|ей)$/)) !== null && !PARTICIPLE.test(m[1] + 'ый') && ['ый', 'ий', 'ой'].some(e => heard(m[1] + e)))
      || ((m = lower.match(/^([а-яё]{3,}[аяеи])ни(?:е|я|ю|ем|и|й|ям|ями|ях)$/)) !== null && heard(m[1] + 'ть'))
      || (lower.length >= 11 && /ировани(?:е|я|ю|ем|и|й|ям|ями|ях)$/.test(lower))
      || ((m = lower.match(/^([а-яё]{3,})[ео]ньк(?:о|и[йемх]|ими|ая|ое|ого|ому|ом|ой|ую)$/)) !== null && ['ый', 'ий', 'ой', 'о'].some(e => heard(m[1] + e)))
      || ((m = lower.match(/^([а-яё]{3,}н)ост(?:ь|и|ью|ей|ям|ями|ях)$/)) !== null && heard(m[1] + 'ый'))
      || ((m = lower.match(/^([а-яё]{3,}н)ьиц(?:е|а|у|ем|ам|ами|ах)$/)) !== null && heard(m[1] + 'ие'))
      || ((m = lower.match(/^([а-яё]{3,})ющ(?:ий|ая|ее|ие|его|ему|им|ими|их|ую|ей|ем)$/)) !== null && ['ый', 'ий', 'ой'].some(e => heard(m[1] + e)))
      || ((m = lower.match(/^([а-яё]{4,}[бвгджзклмнпрстфхчшщ])к(?:а|и|у|ой|е|ам|ами|ах)$/)) !== null && heard(m[1] + 'а') && heard(m[1] + 'у'))
      || ((m = lower.match(/^([а-яё]{4,}[нтвлр])ее$/)) !== null && heard(m[1] + 'ый'))
      || ((m = lower.match(/^([а-яё]{4,}[ущюя]щ)е$/)) !== null && heard(m[1] + 'ий'))
      || ((m = lower.match(/^([а-яё]{2,})ечк(?:а|и|у|ой|е|ам|ами|ах)$/)) !== null && heard(m[1] + 'йка'))
      || ((m = lower.match(/^([а-яё]{3,}[аеиуя])л(?:к(?:а|и|у|ой|е|ам|ами|ах)|ок)$/)) !== null && heard(m[1] + 'ть'))
      || ((m = lower.match(/^([а-яё]{4,}[бвгджзклмнпрстфхцчшщ])ик(?:а|у|ом|е|и|ов|ам|ами|ах)?$/)) !== null && heard(m[1]) && heard(m[1] + 'а') && heard(m[1] + 'ом') && !known(`${m[1]}ник`) && !known(`${m[1]}щик`))
      || ((m = lower.match(/^([а-яё]{4,}[бвгджзклмнпрстфхцчшщ])ов(?:ый|ая|ое|ые|ого|ому|ым|ом|ой|ую|ых|ыми)$/)) !== null && known(m[1]))
      || ((m = lower.match(/^([а-яё]{3,}(?:ист|нт|ер|ор|лог|вт|ат|рг))(?:к(?:а|и|у|ой|е|ам|ами|ах)|ок)$/)) !== null && heard(m[1]))
      || ((m = lower.match(/^([а-яё]{3,})ич(?:ек|к(?:а|и|у|ом|е|ов|ам|ами|ах|ой))$/)) !== null && (heard(m[1] + 'ик') || heard(m[1] + 'ица')))
      || ((m = lower.match(/^([а-яё]{3,})[оеё]ч(?:ек|к(?:а|и|у|ом|е|ов|ам|ами|ах|ой))$/)) !== null && ['ок', 'ек', 'ёк', 'ка'].some(e => heard(m[1] + e)))
      || ((m = lower.match(LONG_PREFIX)) !== null && (lower.length - m[1].length > 3 || m[1].length > 5) && heard(m[1], m[1].length > 6 || (lower.length - m[1].length > 4 && ADJECTIVAL.test(m[1])) ? PARAMS.derivedZipf : PARAMS.compoundPartZipf));
    if (derivedMemo.size > 20000) derivedMemo.clear();
    derivedMemo.set(lower, hit);
    return hit;
  }

  const declinedMemo = new Map();

  function declined(lower) {
    let hit = declinedMemo.get(lower);
    if (hit !== undefined) return hit;
    const m = lower.match(/^([а-я]{3,}[бвгджзклмнпрстфхцчшщ])(а|у|ом|е|ы|и|ов|ам|ами|ах)$/);
    hit = m !== null && isKnown(m[1]) && lang.zipf('ru', m[1]) < PARAMS.declinedZipf && ['а', 'у', 'ом', 'е'].every(end => !isKnown(m[1] + end));
    if (declinedMemo.size > 20000) declinedMemo.clear();
    declinedMemo.set(lower, hit);
    return hit;
  }

  function coined(lower) {
    const m = lower.match(/^(пере|недо|по|на|за|про|раз|рас|ото?|до|под|вы|при|об|из)([а-яё]{3,}(?:[аеиоуыя]ть|[аеиоуыя]л[аои]?|нул[аои]?|[еёиаяую]т|[еи]шь)(?:с[яь])?)$/);
    return m !== null && (strictZipf('ru', m[2]) >= PARAMS.coinedZipf || (m[1].length > 1 && m[2].length > 5 && isKnown(m[2]) && isVerb(m[2])));
  }

  const starred = (text, start, end) => /\p{L}\*+$/u.test(text.slice(Math.max(0, start - 4), start)) || (/(?:^|[^*])\*$/.test(text.slice(Math.max(0, start - 2), start)) && !/^[^\n]*\*/.test(text.slice(end))) || /^\*+\p{L}/u.test(text.slice(end, end + 4));

  function halfWord(lower) {
    const m = lower.match(/^пол([бвгджзкмнпрстфхцчшщ][а-яё]{2,}[аяыи])$/);
    return m !== null && m[1] !== 'тара' && m[1] !== 'вина' && strictZipf('ru', m[1]) >= PARAMS.poolZipf;
  }

  const INFLECTED = /^(?:[а-яё]{3,}(?:ть|ую|аю|ею|ем|ет|ит|ут|ют|ат|ят|ый|ий|ой|ая|яя|ое|ее|ые|ие|ых|их|ым|им|ом|ого|его|ому|ему|юю|ами|ями|ях|ств)|[а-яё]{6,}ь|[а-яё]{5,}[ая])$/;
  const HAPPENED = /(?:[аеиоуыя]л[аои]?|л[аои]?с[ья]|[ае]н[аоы]|[яы]т[аоы]|чески)$/;
  const ENDING_LIKE = new Set(['или', 'но', 'на', 'ни', 'не', 'нее', 'неё', 'ее', 'её']);
  const endingLike = (x, y) => ENDING_LIKE.has(y) && x.length > 3 && /[бвгджзйклмнпрстфхцчшщьи]$/.test(x);

  function pairCount(x, y) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    return cp ? cp.count(`${x} ${y}`.replace(/ё/g, 'е')) : Infinity;
  }

  function splitSeen(x, y) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    if (!cp || /^н[еи]$/.test(x) || y.length < 3) return true;
    if (x.length >= 5 && !GLUE_STEMS.test(x) && (y.length >= 5 || (x.length >= 6 && GLUE_TAILS.has(y)))) return true;
    return cp.count(`${x} ${y}`.replace(/ё/g, 'е')) >= (x.length === 1 ? PARAMS.splitSeenOne : PARAMS.splitSeenMin);
  }

  function negation(x, y, text, at) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    if (x !== 'ни' || !cp || /^один|^одн/.test(y) || /(?:^|[^а-яё])(?:бы|то|кто|что|где|куда|как|какой|какая|какие|какое|каким|когда|сколько|чем|кого|чего|ни)[^а-яё]*$/i.test(text.slice(Math.max(0, at - 24), at))) return x;
    return cp.count(`не ${y}`) > PARAMS.negationRatio * (cp.count(`ни ${y}`) + 1) ? 'не' : x;
  }

  function pairSeen(x, y) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    return cp ? cp.count(x + ' ' + y) >= PARAMS.ctxSplitMin : false;
  }

  const AFTER_COMMA = new Set(['но', 'а', 'что', 'чтобы', 'как', 'если', 'когда', 'где', 'кто', 'или', 'да', 'и', 'же', 'ли', 'то', 'чем', 'пока', 'хотя']);

  const PREVERB = new Set(['по', 'на', 'за', 'от', 'до', 'под', 'при', 'про', 'о', 'об', 'с', 'у', 'из', 'в', 'пере', 'недо', 'рас', 'ис']);
  const VERB_SHAPE = /(?:[аеиоуыя]л[аои]?с[ья]|[аеиуыя]л[аои]?|[аиеыуя]ть(?:ся)?|[еи]шь|[еиаяую]тся|[аяуюе]ет|[аяуюе]ют)$/;
  const VERB_NOT = new Set(('дел дела дело дели пил пила пили сел села сели сил сила мил мила бел бела стал стали начал начала начало крыла крыло крыл мыла мыло шила шило рыло рыла жало жала правила мало есть лишь'
    + ' мать часть власть честь сеть кровать печать память смерть область нить плоть жесть месть опять пять шесть девять десять пусть хоть путь рать знать гладь стать зять пядь десятеть суть муть жуть ртуть сыть прыть копоть кладь'
    + ' вокзал канал зал вал бал провал подвал журнал материал сериал финал персонал капитал металл сигнал генерал квартал скандал терминал овал перевал отвал развал обвал привал стул караул гул отгул прогул загул разгул тыл пыл цел цела цело цели тел тела тело дуло дула светило светила точило точила кадило громила страшила ели мели жила покрывало покрывала вили лили чел').split(' '));
  const VERBS_ODD = new Set('шел шла шло шли вел вела вело вели шелся шлось мог могла могло могли'.split(' '));
  const VERBS_IT = /^(?:мож|ход|сто|говор|смотр|прос|нос|вод|воз|люб|уч|плат|чист|вар|мер|вер|корм|служ|леч|дав|став|луч|куп|звон|лет|беж|рол|дел|крич|молч|леж|вис|каж|маж|пиш)[еи]?[еи]т$/;

  function glueVerb(a, b, text) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    if (!cp || a.code !== 'ru' || b.code !== 'ru' || !a.bare || !b.bare || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    const wa = a.word.toLowerCase();
    const wb = b.word.toLowerCase().replace(/ё/g, 'е');
    if (!PREVERB.has(wa) || wb.length < 3 || b.word[0] !== b.word[0].toLowerCase() || VERB_NOT.has(wb) || !(VERB_SHAPE.test(wb) || VERBS_IT.test(wb) || VERBS_ODD.has(wb))) return null;
    if (wb === 'правил' && wa !== 'по' && wa !== 'ис') return null;
    if ((wa === 'про' && /ть(?:ся)?$/.test(wb)) || (wa.length === 1 && (/\p{L}\.$/u.test(text.slice(Math.max(0, a.start - 2), a.start)) || (wa === 'о' && atSentenceStart(text, a.start))))) return null;
    if (!VERBS_ODD.has(wb) && /[аеиоуыя]л[аои]?(?:с[ья])?$/.test(wb) && strictZipf('ru', wb.replace(/л[аои]?(?:с[ья])?$/, 'ть')) < PARAMS.poolZipf) return null;
    const joined = wa + wb;
    if (strictZipf('ru', joined) < PARAMS.poolZipf || strictZipf('ru', wb) === 0) return null;
    const pair = cp.count(`${wa} ${wb}`);
    if (pair > 0 && cp.count(joined) < PARAMS.glueVerbRatio * pair) return null;
    return { from: text.slice(a.start, b.start + b.word.length), to: applyCase(a.word, wa + b.word.toLowerCase()), index: a.start, options: [], why: 'лишний пробел' };
  }

  const NOUN_LEAD = new Set(('ein eine einen einem einer aus mit auf vor nach des der die den dem das dieses diese dieser diesem diesen jedes jede jeder jeden zwei drei vier fünf sechs sieben acht neun zehn von unter über laut schon beim im am zum zur um'
    + ' pro in an bei für ohne gegen durch bis seit als wie wenn und oder aber auch nur noch sehr hier da dort heute morgen gestern mein meine dein deine sein seine ihr ihre unser unsere kein keine alle viele einige mehr herr frau dr prof jahr'
    + ' menschen leute ist sind war hat haben wird kann karl hans anna ann marie maria eva gian jean klaus jan peter heinz zu so wer was wo man es er sie wir ich du').split(' '));
  const NOUN_TAIL = new Set('tausende hunderte millionen milliarden opfer bad ende anfang mitte uhr prozent euro jahre jahren mal'.split(' '));
  const NOUN_NOT = new Set(['stadtplatz', 'stadthalle', 'spielhalle', 'automotor', 'weltbilder']);
  const NAME_LEAD = /^(?:alt|neu|groß|klein|hoh|schwarz|weiß|rot|grün|blau|lang|schön)e[nrsm]?$/;

  function glueNoun(a, b, text) {
    if (a.code !== 'de' || b.code !== 'de' || pair.native() !== 'de' || !a.bare || !b.bare || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    if (![a, b].every(t => /^[A-ZÄÖÜ][a-zäöüß]{2,}$/.test(t.word))) return null;
    const wa = a.word.toLowerCase();
    const wb = b.word.toLowerCase();
    const whole = wa + wb;
    if (NOUN_LEAD.has(wa) || NOUN_TAIL.has(wb) || NOUN_NOT.has(whole) || NAME_LEAD.test(wa) || lang.zipf('de', whole) < PARAMS.nounPairZipf) return null;
    const before = (text.slice(Math.max(0, a.start - 40), a.start).match(/([\p{L}'’-]+)[ \u00a0]$/u) || [])[1] || '';
    if ((/^\p{Lu}/u.test(before) && !NOUN_LEAD.has(before.toLowerCase())) || /^[ \u00a0]\p{Lu}/u.test(text.slice(b.start + b.word.length, b.start + b.word.length + 2))) return null;
    if ([wa, wb].every(w => lang.zipf('en', w) > lang.zipf('de', w)) || latin.sentenceLang(text, a.start) === 'en') return null;
    const loose = apart('de');
    if ((loose && loose.pairs.has(`${wa} ${wb.toLowerCase()}`)) || /^[ \u00a0]\d/.test(text.slice(b.start + b.word.length, b.start + b.word.length + 2))) return null;
    return { from: text.slice(a.start, b.start + b.word.length), to: a.word + wb, index: a.start, options: [], why: 'пишется слитно' };
  }

  const apartMemo = new Map();

  function apart(code) {
    if (apartMemo.has(code)) return apartMemo.get(code);
    let raw = '';
    try {
      if (store.has(`apart_${code}.txt`)) raw = store.text(`apart_${code}.txt`);
    } catch {}
    const [head, ...pairs] = raw.split('\n');
    const [ratio, rarer] = head.split(' ').map(Number);
    const hit = ratio > 0 ? { ratio, rarer, pairs: new Set(pairs.filter(Boolean)) } : null;
    apartMemo.set(code, hit);
    return hit;
  }

  const NOT_BEFORE = { sk: ['ne', /(?:^|[^\p{L}])(?:na|pre|od|bez|do|o|cez|za|v|pri|nad|po|u|proti|s|k)[ \u00a0]$/iu], uk: ['ви', /$/], be: ['вы', /$/], ro: ['a', /$/] };

  function glueSpace(a, b, text) {
    const code = pair.native();
    const rule = apart(code);
    if (!rule || !a.bare || !b.bare || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    const wa = a.word.toLowerCase();
    const wb = b.word;
    const whole = wa + wb;
    if (whole.length < 4 || wb !== wb.toLowerCase() || rule.pairs.has(`${wa} ${wb}`) || (/^(?:fr|it|pt)$/.test(code) && /^\p{L}{1,8}['’]/u.test(wb))) return null;
    const z = lang.zipf(code, whole);
    if (z < PARAMS.apartZipf || (!pair.latinOnly() && (a.code !== code || b.code !== code))) return null;
    const za = lang.zipf(code, wa);
    const zb = lang.zipf(code, wb);
    if (z - Math.max(za, 1) - Math.max(zb, 1) + 9 < rule.ratio || Math.min(za, zb) >= rule.rarer) return null;
    if ((wb.length === 1 && zb >= 4 && za >= 1.5) || (wa.length === 1 && za >= 4 && zb >= 1.5)) return null;
    if (code === 'ro' && wb === 'a' && /re$/.test(wa)) return null;
    if (code === 'uk' && wa === 'пів' && !/^(?:остр|захист|кол[оауі]|сфер|фінал|місяц|круг|оберт|фабрикат|пальт)/.test(wb)) return null;
    if (code === 'pl' && wb === 'ów') return null;
    if (code === 'el' && /^(?:κατ|απ|αφ|μετ|υπ|επ|εφ|καθ|ανθ|παρ|αντ|αλλ|εξ|εκ|εν)$/.test(wa)) return null;
    const not = NOT_BEFORE[code];
    if (not && wa === not[0] && not[1].test(text.slice(0, a.start)) && (code !== 'uk' || /(?:те|ли|єте|ите)$/.test(wb)) && (code !== 'be' || /(?:це|лі)$/.test(wb))) return null;
    if (/\d[ \u00a0]$/.test(text.slice(Math.max(0, a.start - 2), a.start)) || /^\.\p{L}/u.test(text.slice(b.start + wb.length, b.start + wb.length + 2))) return null;
    if (pair.latinOnly() && (latin.sentenceLang(text, a.start) === 'en' || lang.zipf('en', whole) > z)) return null;
    return { from: text.slice(a.start, b.start + wb.length), to: applyCase(a.word, whole), index: a.start, options: [], why: 'лишний пробел' };
  }

  function glueKnown(a, b, text) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    if (!cp || a.code !== 'ru' || b.code !== 'ru' || !a.bare || !b.bare || text.slice(a.start + a.word.length, b.start) !== ' ') return null;
    const wa = a.word.toLowerCase();
    const wb = b.word.toLowerCase();
    if (wa.length < 2 || wb.length < 2 || /ё/.test(wa + wb) || b.word[0] !== wb[0] || AFTER_COMMA.has(wb) || /[,;:]/.test(text.slice(a.start, a.start + a.word.length + 1))) return null;
    if (strictZipf('ru', wa) === 0 || strictZipf('ru', wb) === 0) return null;
    if (wa === 'де' || wb === 'де' || (wb === 'те' && /^[ \u00a0]+(?:же|самые|что|кто|которые)(?![а-яё])/i.test(text.slice(b.start + 2)))) return null;
    if (wa === 'за' && /(?:^|[^а-яё])(?:что|чего|кто|какой)(?![а-яё])[^.!?\n]{0,20}$/i.test(text.slice(Math.max(0, a.start - 28), a.start))) return null;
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
      if (endingLike(x, y)) continue;
      const n = cp.count(x + ' ' + y);
      if (n >= (i === 1 ? PARAMS.splitSeenOne : PARAMS.ctxSplitMin) && (!best || n > best.n)) best = { n, x, y, z };
    }
    if (!best) return null;
    return { from: a.word, to: applyCase(a.word, best.x) + ' ' + best.y, index: a.start, options: [], kind: 'split', z: best.z, known, strong: false };
  }

  const GLUE_STEMS = /^(?:авто|мото|фото|видео|аудио|радио|теле|кино|супер|мега|микро|макро|мини|макси|поли|моно|мульти|псевдо|квази|гипер|ультра|экстра|контр|анти|пост|после|около|между|сверх|само|взаимо|много|мало|полу|евро|эко|био|гео|нео|агро|аэро|гидро|электро|термо|вело|космо|нарко|порно|спорт|бизнес|интернет|онлайн|офис|медиа|веб|кибер|топ|экс|вице|лже|обер|штаб|кофе|арт|шоу|поп|рок|секс|блиц|пресс|экспресс|прайс|фитнес|смарт|инфо|техно|промо|эконом|социо|психо|нейро|кардио|вибро|изо|стерео|турбо|ретро|треш|трэш|нано|интер|авиа|вита|хард|стрип|байк|гранд|пони|джой|пере|расс|одно|двух|трех|трёх|четырех|четырёх|пяти|шести|семи|восьми|девяти|десяти|\p{L}+надцати|двадцати|тридцати|сорока|пятидесяти|шестидесяти|семидесяти|восьмидесяти|девяноста|ста|сто|двухсот|трехсот|трёхсот|четырехсот|пятисот|тысяче|полутора|пол|кросс|транс|псих|взрыв|спец)$/u;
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
      if (!((longX && longY) || (GLUE_HEADS.has(x) && longY) || (longX && x.length >= 6 && GLUE_TAILS.has(y) && !endingLike(x, y)))) continue;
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
    if (x.length >= PARAMS.gluedPart && y.length > PARAMS.gluedPart && !GLUE_FREE.has(x) && !GLUE_HEADS.has(x) && !INFLECTED.test(x) && !(y.length >= 6 && HAPPENED.test(y)) && pairCount(x, y) === 0) return null;
    return { from: a.word, to: applyCase(a.word, x) + ' ' + y, index: a.start, options: [], kind: 'split', z: Math.min(strictZipf('ru', x), strictZipf('ru', y)), known, strong: false, why: 'пропущен пробел' };
  }

  function unecho(lower, code) {
    for (const re of [/(\p{L}{3})\1/gu, /(\p{L}{2})\1/gu]) {
      for (const m of lower.matchAll(re)) {
        const once = lower.slice(0, m.index) + lower.slice(m.index + m[1].length);
        if (once.length >= 4 && m[1][0] !== m[1][1] && (m.index + 2 * m[1].length < lower.length || code !== 'ru' || /(?:л[иао]|с[яь]|те|ть)$/.test(lower)) && strictZipf(code, once) >= (once.length >= 8 ? PARAMS.poolZipf : PARAMS.echoZipf)) return once;
      }
    }
    return null;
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
    if (fix.endsWith('ться') && SUBJECT_BEFORE_FINITE.has(prev)) out = singularTsya(fix) || fix;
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

  const LINK_WORDS = new Set('и в на не с что а также но он она они его ее по из за к о от до для у это как был была было были'.split(' '));

  function leadsTo(word, text, end) {
    const cp = PARAMS.ctx ? lang.corpus() : null;
    const next = (text.slice(end, end + 40).match(CTX_RIGHT) || [])[1];
    return !cp || (next !== undefined && !LINK_WORDS.has(next.toLowerCase()) && cp.count(`${word.replace(/ё/g, 'е')} ${ctxForm(next.toLowerCase().replace(/ё/g, 'е'))}`) > 0);
  }

  function mistaken(text, t) {
    const rules = loadRules()[t.code];
    const lower = t.word.toLowerCase().replace(/ё/g, 'е');
    const hit = rules && t.bare ? rules.context.get(lower) : undefined;
    const cp = hit && PARAMS.ctx ? lang.corpus() : null;
    if (!cp) return null;
    if (hit[2] && new RegExp(hit[2], 'i').test(text.slice(Math.max(0, t.start - 160), t.start) + ' ' + text.slice(t.start + t.word.length, t.start + 160))) return null;
    const { left, right } = neighbours(text, t.start, t.start + t.word.length);
    const to = fit(cp, hit[0], left, right);
    if (Math.min(to - fit(cp, lower, left, right), to + 0.5) < hit[1]) return null;
    if (pair.native() !== 'ru' || !sense.load()) return hit[0];
    const view = sense.read(text.slice(Math.max(0, t.start - 200), t.start + t.word.length + 200));
    const at = placeOf(view, Math.min(t.start, 200), Math.min(t.start, 200) + t.word.length);
    const h = at < 0 ? null : sense.around(view, at);
    return h && sense.value(h, hit[0]) < sense.value(h, lower) ? null : hit[0];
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

  const TONGUES = [
    'que los las una por con para del el es en su como pero han hay muy sin sobre este esta esto eso lo le les se si te tu mi yo fue son cuando donde porque todo todos hace desde entre nos hasta sus al un la de más está',
    'que os uma um para com nao da dos das em na se mais como mas foi ele ela isso esta seu sua ao pelo pela muito tem voce eu nos no não são você já',
    'le la les des et est une un du dans pour qui que sur pas au aux ne ce ces cette je tu il elle nous vous ils sont avec plus mais son ses leur tout comme en de où être',
    'di che il lo gli la le non una un sono della dei delle del ma con come anche si nel nella questo questa io tu lui lei noi ci al ai alla mi ti se cosa più è',
    'der die das und ist nicht ein eine einen ich sie er wir ihr mit den dem des von zu auf im auch es wie haben sind sich bei nach aus aber oder wenn nur noch für über',
    'het een de van en ik dat niet op te zijn voor met aan er maar om hij zij je dit bij ook wat naar heeft uit nog',
    'nie sie na jest ze jak co ale tak od po czy jego jej tym dla przez oraz juz się że już był',
    'bir ve bu icin ile de da ne ben sen cok gibi var yok mi ama daha kadar için çok',
    'yang dan di ini itu dengan untuk tidak dari dalam akan pada ke ada adalah saya kamu aku juga karena bisa oleh kita mereka sudah',
    'ang ng sa mga na ay ko mo ka hindi ito si ni kay para kung pa lang naman siya ako',
    'och att det som en av med den till inte ett jag har de var han hon vi du och på är för',
    'og det som en av med den til ikke et jeg har de var han hun vi du på er',
    'ja ei se oli mutta kun niin kuin myös olla ovat että hän',
    'yn yr mae ar ei wedi bod gan fod yng ac ddim hyn oedd nhw sy rhai',
    'hai ka ki ke ko mein nahi nahin aur kya bhi toh yeh woh se kar hain tha thi raha rahi kuch tum mera tera',
    'et est cum sed qui quod ab aut nec sunt esse atque ad'
  ].map(words => new Set(words.split(' ')));
  const AT_HOME = new Set('the and is are was were that this with you your for not have has had it its they we he she what when which who how from but there their will would can could did been be by my our if then than about just all some because more any out up get know like think want good time of i'.split(' '));
  const BORROWED = /^(?:café|cafés|naïve|résumé|résumés|cliché|clichés|fiancé|fiancée|déjà|façade|jalapeño|jalapeños|piñata|über|señor|señora|crème|brûlée|né|née|pokémon|beyoncé|touché|exposé|soufflé|sauté|sautéed|protégé|décor|entrée|matinée|risqué|blasé|passé|purée|château|coöperate|vis-à-vis|voilà|doppelgänger|smörgåsbord|führer|jalapeno)$/i;

  function abroad(text) {
    const spans = [];
    for (const m of text.matchAll(/[A-Za-z\u00c0-\u024f][^.!?\n"«»“”„();:\u0400-\u04ff]*/g)) {
      const words = m[0].toLowerCase().match(/[a-z\u00c0-\u024f]+(?:['’][a-z\u00c0-\u024f]+)*/g) || [];
      if (words.length < 3) continue;
      const kinds = [...new Set(words)];
      const lettered = kinds.filter(w => /[\u00c0-\u024f]/.test(w) && !BORROWED.test(w)).length;
      const elided = kinds.filter(w => /^(?:[ljmnst]|qu|dell|nell|all|sull)['’]/.test(w) && !/['’](?:s|t|d|m|re|ll|ve)$/.test(w)).length;
      const most = Math.max(...TONGUES.map(set => kinds.filter(w => set.has(w)).length)) + elided;
      const home = kinds.filter(w => AT_HOME.has(w)).length;
      if (most + lettered > 1 && most + lettered > home) spans.push([m.index, m.index + m[0].length]);
    }
    return spans;
  }

  const guarded = text => (/[A-Za-z]/.test(text) && !pair.latinOnly() ? translit.spans(text).concat(abroad(text)) : translit.spans(text));

  function foreignLatin(text) {
    const spans = [];
    for (const m of text.matchAll(/[^.!?\n]+[.!?\n]*/g)) {
      const words = m[0].match(/[A-Za-z]+(?:'[A-Za-z]+)*/g) || [];
      if (words.length < 3 || /[^\x00-\x7f\s\p{P}\p{N}]/u.test(m[0].replace(/[^\p{L}]/gu, '').replace(/[A-Za-z]/g, ''))) continue;
      const heard = w => w === 'I' || w === 'a' || w === 'A' || lang.zipf('en', w.toLowerCase()) >= 3 || CONTRACTED.has(w.toLowerCase())
        || (words.length < 30 && w.length > 2 && ((loadRules().en && loadRules().en.words.has(w.toLowerCase())) || (w.length > 4 && w.length < 12 && decide(w.toLowerCase(), 'en', 0, { noTwo: true, kinds: ['swap'] }).z >= 4)));
      if (words.filter(heard).length * 10 < words.length * 3) spans.push([m.index, m.index + m[0].length]);
    }
    return at => spans.some(([a, b]) => at >= a && at < b);
  }

  const HEARD = [[/^(.+[аеиоуыюя])(?:т|ть|тт)?(?:сс?|цц?|тц)[ао]$/, ['тся', 'ться']], [/^(.+[аеиоуыяё]л)са$/, ['ся']], [/^(.+л[аои])са$/, ['сь']], [/^(.+[еиё]м)са$/, ['ся']], [/^(.+[еиё]ш)с[ая]$/, ['ься']]];

  function reflexive(word) {
    if (word.length < 6 || lang.validWord('ru', word)) return [];
    return HEARD.flatMap(([re, ends]) => { const m = re.exec(word); return m ? ends.map(end => m[1] + end) : []; }).filter(w => strictZipf('ru', w) >= PARAMS.heardZipf).sort((a, b) => strictZipf('ru', b) - strictZipf('ru', a));
  }

  const BUILT_KINDS = new Set(['two', 'near', 'sub', 'slip', 'swap', 'extra']);
  const BUILT_BEFORE = /^(?:(?:non|mid|over|under|super|anti|post|inter|multi|semi|micro|mega|mini|hyper|ultra|counter|pseudo|cyber|trans|after)(?=[a-z]{4})|(?:un|re|pre|sub|mis|dis|out|co|de)(?=[a-z]{5}))/;
  const BUILT_AFTER = /(?:ers?|ish|like|less|able|ness|i[sz](?:e|ed|es|ing|ation|ations)|hoods?|ships?|dom|wise|wards?|ity|ists?|esque|lets?|proof)$/;
  const NOT_BUILT = new Set('with that this have from they your what when then than were been some more very just also into them their there these those which where while will would could should about after before because being does done each even ever every here most much must only other such took upon want well went whom whose without'.split(' '));

  function builtUp(word, kind) {
    if (word.length < 7 || !/^[a-z]+$/.test(word)) return false;
    const z = w => lang.zipf('en', w);
    const before = BUILT_BEFORE.exec(word);
    if (before && z(word.slice(before[0].length)) >= 3.3) return true;
    const after = BUILT_AFTER.exec(word);
    if (after && after.index >= 4) {
      const stem = word.slice(0, after.index);
      if (z(stem) >= 3.3 || (/^(?:er|able|i[sz]|ity|ist|ish)/.test(after[0]) && z(stem + 'e') >= 3.3) || (/^(?:i[sz]|ist)/.test(after[0]) && z(stem + 'y') >= 3.3)) return true;
    }
    if (kind === 'extra') return false;
    for (let i = 4; i <= word.length - 4; i++) {
      const [left, right] = [word.slice(0, i), word.slice(i)];
      if (!NOT_BUILT.has(left) && !NOT_BUILT.has(right) && z(left) >= 3.6 && z(right) >= 3.6) return true;
    }
    return false;
  }

  const PARTICLES = /^(?:de|la|le|les|du|des|el|los|las|del|di|della|dei|delle|von|und|der|et|il|gli|une|una|que|qui)$/i;

  function besideParticle(text, tokens, i) {
    const { start, word } = tokens[i];
    const left = tokens[i - 1];
    const right = tokens[i + 1];
    return Boolean((left && left.start + left.word.length + 1 === start && PARTICLES.test(left.word)) || (right && start + word.length + 1 === right.start && PARTICLES.test(right.word)));
  }

  const DOMAIN = /^\.(?:com|org|net|info|gov|edu|io|ai|tv|eu|fr|de|es|it|pt|br|pl|ch|at|be|cat|mx|ar|cl|uk|cz|sk|ro|hu|hr|tr|gr|bg|lt|lv|ee)(?![\p{L}\p{N}])/iu;

  function dictionary(text, picks) {
    const changes = [];
    const budget = { left: PARAMS.budgetTwo };
    const kept = guarded(text);
    const lone = pair.latinOnly() ? () => false : foreignLatin(text);
    const tokens = wordTokens(text).filter(t => !(t.code === 'en' && ((kept.length > 0 && translit.inside(kept, t.start)) || lone(t.start))) && !(pair.latinOnly() && DOMAIN.test(text.slice(t.start + t.word.length, t.start + t.word.length + 8))));
    let seen = null;
    const view = () => seen || (seen = sense.read(text));
    const used = new Set();
    const loose = (a, b, fix) => fix && a.code === 'ru' && ((/^то$/i.test(a.word) && /(?:^|[^а-яё])(?:а|и|или|не|что)[ \u00a0]$/i.test(text.slice(Math.max(0, a.start - 5), a.start))) || /^\.[ \u00a0]*\d/.test(text.slice(b.start + b.word.length, b.start + b.word.length + 3)) || !unbroken(text, a.start, b.start, fix.to));
    for (let i = 0; i + 1 < tokens.length; i++) {
      if (used.has(i) || used.has(i + 1)) continue;
      if (skipWords.has(tokens[i].word.toLowerCase()) || skipWords.has(tokens[i + 1].word.toLowerCase())) continue;
      if (colloquialFix(tokens[i].code, tokens[i].word) !== undefined || colloquialFix(tokens[i + 1].code, tokens[i + 1].word) !== undefined) continue;
      const glued = glueNegation(tokens[i], tokens[i + 1], text) || glueVerb(tokens[i], tokens[i + 1], text) || glueKnown(tokens[i], tokens[i + 1], text) || glueNoun(tokens[i], tokens[i + 1], text) || glueSpace(tokens[i], tokens[i + 1], text);
      if (glued && !loose(tokens[i], tokens[i + 1], glued)) {
        changes.push(glued);
        used.add(i);
        used.add(i + 1);
        continue;
      }
      if (PARAMS.useVocab && !/^[ьъ]/i.test(tokens[i + 1].word) && (lang.validWord(tokens[i].code, tokens[i].word) || lang.validWord(tokens[i + 1].code, tokens[i + 1].word))) continue;
      const fix = glued ? null : pairRepair(tokens[i], tokens[i + 1], text);
      if (fix && !loose(tokens[i], tokens[i + 1], fix)) {
        changes.push(fix);
        used.add(i);
        used.add(i + 1);
      }
    }
    const ruShare = tokens.length ? tokens.filter(t => t.code !== 'en').length / tokens.length : 0;
    const thou = /(?:^|[^a-z'])(?:thou|thee|thy|thine|hath|doth|saith|unto)(?![a-z])/i.test(text);
    tokens.forEach((t, i) => {
      if (used.has(i)) return;
      const { word, code, start } = t;
      if (word.length < 3 || skipWords.has(word.toLowerCase()) || LAUGH.test(word) || /^(.)\1+$/iu.test(word)) return;
      if ((code === 'ru' || word !== word.toUpperCase()) && word[0] !== word[0].toLowerCase() && lang.properWord(code, word)) return;
      if (code === 'en' && word.length < 6 && word === word.toUpperCase()) return;
      if ((code === 'uk' || code === 'be') && (/\p{L}"$/u.test(text.slice(Math.max(0, start - 2), start)) || /^"[яюєїеё]/i.test(text.slice(start + word.length, start + word.length + 2)))) return;
      if (code === 'en' && knownZipf(code, word) < PARAMS.suspectZipfEn && besideParticle(text, tokens, i)) return;
      if (code === 'en' && (untranslit(word) || (thou && /[a-z](?:e?st|eth)$/i.test(word)))) return;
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
      const known = code === 'ru' && /ё/i.test(word) ? Math.max(knownZipf(code, word), knownZipf(code, word.replace(/ё/g, 'е').replace(/Ё/g, 'Е'))) : knownZipf(code, word);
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
        const meant = code === 'ru' && !picks ? mistaken(text, t) : null;
        if (meant) {
          changes.push({ from: word, to: applyCase(word, meant), index: start, options: [], kind: 'context', z: strictZipf(code, meant), known });
          return;
        }
        if (picks && known < PARAMS.weakKnownZipf && word.length >= PARAMS.minLen && !attested(word)) {
          const lower = word.toLowerCase();
          const near = decide(word, code, known, { noTwo: true }).options.filter(o => strictZipf(code, o) >= PARAMS.pickZipf && (lower.includes('ё') || !o.includes('ё')));
          if (near.some(o => strictZipf(code, o) >= PARAMS.weakPickZipf && o.slice(-2) === lower.slice(-2)) && contextPrefers(text, t, lower, near)) {
            picks.push({ from: word, index: start, options: near.map(o => applyCase(word, o)), why: 'редкое слово, не менял' });
          }
        }
        return;
      }
      if (code === 'ru' && (halfWord(word.toLowerCase()) || (known === 0 && starred(text, start, start + word.length)))) return;
      if (code === 'ru' && known === 0 && /[жш]ы/i.test(word) && isKnown(word.toLowerCase().replace(/([жш])ы/g, '$1и'))) {
        if (!picks) changes.push({ from: word, to: applyCase(word, word.toLowerCase().replace(/([жш])ы/g, '$1и')), index: start, options: [], kind: 'ortho', z: PARAMS.poolZipf, known, why: 'орфография' });
        return;
      }
      if (code === 'ru' && known === 0 && /^[ьъ]/.test(word) && strictZipf(code, word.slice(1)) >= PARAMS.poolZipf) {
        if (!picks) changes.push({ from: word, to: word.slice(1), index: start, options: [], kind: 'edge', z: strictZipf(code, word.slice(1)), known, why: 'лишняя буква' });
        return;
      }
      if (code === 'ru' && known === 0 && /ються$/i.test(word) && isKnown(word.toLowerCase().slice(0, -4))) {
        if (!picks) changes.push({ from: word, to: word.replace(/ь(?=ся$)/i, ''), index: start, options: [], kind: 'ortho', z: PARAMS.poolZipf, known, why: 'орфография' });
        return;
      }
      if (known === 0 && /^(\p{L}{2})\1{2,}\p{L}?$/iu.test(word)) return;
      if (code === 'ru' && /(?:л[аои]|те)ся$/i.test(word) && strictZipf(code, word.toLowerCase().slice(0, -1) + 'ь') >= PARAMS.poolZipf) {
        if (!picks) changes.push({ from: word, to: applyCase(word, word.toLowerCase().slice(0, -1) + 'ь'), index: start, options: [], kind: 'ortho', z: strictZipf(code, word.toLowerCase().slice(0, -1) + 'ь'), known, why: 'орфография' });
        return;
      }
      const stretched = squeeze(word, code);
      if (stretched && word.length < 6 && word.length - stretched.length === 1 && /(.)\1$/.test(stretched)) return;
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
      const heard = code === 'ru' && known === 0 ? reflexive(word.toLowerCase()) : [];
      const instead = heard.length ? decide(word, code, 0, { noTwo: true }).fix : null;
      if (heard.length && !(instead && !heard.includes(instead) && strictZipf(code, instead) > strictZipf(code, heard[0]))) {
        const to = near.choose(text, start, word.length, heard, code) || (heard.length === 1 || strictZipf(code, heard[0]) >= strictZipf(code, heard[1]) + 1 ? heard[0] : null);
        if (to && !picks) changes.push({ from: word, to: applyCase(word, to), index: start, options: [], kind: 'ortho', z: strictZipf(code, to), known, why: 'орфография' });
        if (!to && picks) picks.push({ from: word, index: start, options: heard.map(o => applyCase(word, o)), why: 'неоднозначно, не менял' });
        return;
      }
      if (code === 'ru' && known > 0 && !/[жчшщ]$/i.test(word) && judges().known && sense.load() && !splitRepair(t, text)) {
        const lower = word.toLowerCase().replace(/ё/g, 'е');
        const at = placeOf(view(), start, start + word.length);
        const { top, p } = at < 0 ? {} : meant(view(), at, lower, casing(text, start, word));
        const old = top && p >= PARAMS.slight ? decide(word, code, known, { budget }).fix : null;
        if (top && !picks && !SOLID.has(lower) && (p >= PARAMS.least || (old && old.toLowerCase().replace(/ё/g, 'е') === top.cand))) changes.push({ from: word, to: applyCase(word, dotted(word, top.cand)), index: start, options: [], kind: top.kind, z: top.z, known });
        else if (!picks && word === word.toLowerCase()) {
          const verb = conjugated(lower);
          if (verb && !(top && p >= PARAMS.slight && top.cand !== verb.to)) changes.push({ from: word, to: applyCase(word, dotted(word, verb.to)), index: start, options: [], kind: 'ortho', z: strictZipf(code, verb.to), known, why: 'орфография' });
        }
        return;
      }
      const rows = code === 'ru' && known === 0 && judges().unknown && sense.load() ? judge(text, view(), t, word.length < 3 ? null : decide(word, code, 0, { budget }).fix, budget) : null;
      const cut = rows && rows.cut;
      const loose = rows ? splitRepair(t, text) : null;
      const top = rows && rows.length ? rows[0].p : 0;
      const particle = Boolean(loose) && / (?:ж|б|же|бы|ли)$/.test(loose.to) && !/(..) \1$/.test(loose.to) && !(top >= PARAMS.sure && rows[0].cand !== loose.to.toLowerCase().replace(/ё/g, 'е').split(' ')[0]);
      if (particle && !picks) {
        changes.push(loose);
        return;
      }
      if (cut && cut.p >= PARAMS.least && cut.p > top && !particle) {
        const near = [cut.text, ...rows.filter(r => r.p >= PARAMS.slight).slice(0, PARAMS.maxOptions - 1).map(r => applyCase(word, dotted(word, r.cand)))];
        if (cut.p >= PARAMS.sure && top < PARAMS.equal && !picks) changes.push({ from: word, to: near[0], index: start, options: near.slice(1), kind: 'split', z: 0, known });
        else if (picks) picks.push({ from: word, index: start, options: near, why: 'неоднозначно, не менял' });
        return;
      }
      if (rows && top >= rows.need && !contested(rows) && !(cut && cut.p >= PARAMS.equal) && !particle) {
        const near = rows.filter(r => r.p >= PARAMS.slight).slice(0, PARAMS.maxOptions).map(r => applyCase(word, dotted(word, r.cand)));
        if (picks) picks.push({ from: word, index: start, options: near, why: 'неоднозначно, не менял' });
        else changes.push({ from: word, to: near[0], index: start, options: near.slice(1), kind: rows[0].kind, z: rows[0].z, known });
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
        const opens = word[0] !== word[0].toLowerCase() && word.slice(1) === word.slice(1).toLowerCase() && ((code === 'de' && PARAMS.nounCaps) || atSentenceStart(text, start));
        const d = decide(word, code, known, { budget, start: opens });
        found = d;
        if (!fix) {
          fix = d.fix;
          info = { kind: d.kind, z: d.z };
          const echo = known === 0 && word.length >= 7 && (!fix || d.kind === 'two') ? unecho(word.toLowerCase(), code) : null;
          if (echo) {
            fix = echo;
            info = { kind: 'extra', z: strictZipf(code, echo) };
          }
          if (fix && opens && code === 'ru' && d.z < PARAMS.capFloor && !MISSPELT.has(d.kind) && word.length < PARAMS.startLong && !leadsTo(fix, text, start + word.length)) fix = null;
        }
        if (code === 'ru') {
          const moved = moodFix(fix, d.options, verbContext(text, start));
          if (moved !== fix) info = { kind: 'mood', z: strictZipf(code, moved) };
          fix = moved;
          const told = fix ? near.choose(text, start, word.length, [fix, ...d.options.filter(o => o !== fix)], code) : null;
          if (told && told !== fix) {
            fix = told;
            info = { kind: info.kind, z: strictZipf(code, told) };
          }
          if (!fix && (wordsAfter(text, start + word.length, 1)[0] === 'чем' || COMPARATIVE_BEFORE.has(wordBefore(text, start)))) {
            const more = d.options.slice(0, 3).filter(o => /(?:ее|ей|ше|же)$/.test(o));
            if (more.length === 1) {
              fix = more[0];
              info = { kind: 'mood', z: strictZipf(code, fix) };
            }
          }
        }
        if (code === 'ru' && fix && known === 0 && ((COINED_KINDS.has(info.kind) && coined(word.toLowerCase())) || (DERIVED_KINDS.has(info.kind) && derived(word.toLowerCase()) && !(/ни(?:е|я|ю|ем|и|й|ям|ями|ях)$/.test(fix) && fix.length === word.length)))) {
          if (picks) picks.push({ from: word, index: start, options: d.options.map(o => applyCase(word, o)), why: 'редкое слово, не менял' });
          return;
        }
        if (code === 'en' && fix && known === 0 && BUILT_KINDS.has(info.kind) && (info.kind === 'two' || info.z < PARAMS.builtZipf) && builtUp(word.toLowerCase(), info.kind)) {
          if (picks) picks.push({ from: word, index: start, options: d.options.map(o => applyCase(word, o)), why: 'редкое слово, не менял' });
          return;
        }
        if (code === 'ru' && (fix === null || fix === d.fix)) {
          const ctx = contextChoice(text, t, d, fix);
          if (ctx && ctx.keep) {
            if (picks) picks.push({ from: word, index: start, options: d.options.map(o => applyCase(word, o)), why: 'слово встречается в текстах, не менял' });
            return;
          }
          if (ctx && ctx.fix) {
            if (known === 0 && coined(word.toLowerCase())) {
              if (picks) picks.push({ from: word, index: start, options: d.options.map(o => applyCase(word, o)), why: 'редкое слово, не менял' });
              return;
            }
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
        const longer = code === 'ru' && d.options.some(o => o.length === word.length + 1 && o.startsWith(word.toLowerCase()) && strictZipf(code, o) >= PARAMS.splitZipf);
        const split = (rows && !particle && !(cut && cut.p >= PARAMS.scant)) || (code === 'ru' && !fix && derived(word.toLowerCase())) ? null : longer && /^[а-яё] /i.test((splitRepair(t, text) || { to: '' }).to) ? null : splitRepair(t, text);
        if (split && (!fix || (code === 'ru' && (split.strong || info.kind === 'two' || split.z > info.z + (PARAMS.bonus[info.kind] || 0) + PARAMS.splitEdge)))) {
          changes.push(split);
          return;
        }
      }
      if (fix && code !== 'ru' && /^\p{Lu}/u.test(word) && !(atSentenceStart(text, start) ? opensRight(text, start, word, info) : code !== 'de' || pair.native() !== 'de' || german.fits(text, start, word, fix, info))) {
        options = [fix].concat(options);
        fix = null;
      }
      const only = (pair.get().autofix || {})[code];
      const ending = fix && code !== 'ru' && code !== 'uk' && code !== 'en' && sharedStart(word.toLowerCase(), fix.toLowerCase()) >= Math.max(3, Math.max(word.length, fix.length) - 3);
      const headless = fix && code !== 'ru' && word.length - fix.length > 1 && word.toLowerCase().endsWith(fix.toLowerCase());
      if (fix && ((only && !only.includes(info.kind)) || headless || (ending && info.kind !== 'swap' && info.kind !== 'dupdel' && info.kind !== 'dupins' && !(info.kind === 'sound' && info.z >= PARAMS.soundEndZipf && info.z - lang.zipf(code, word) >= PARAMS.soundEndGap)))) {
        options = [fix].concat(options);
        fix = null;
      }
      if (rows) {
        const plain = fix ? fix.toLowerCase().replace(/ё/g, 'е') : null;
        const own = fix ? rows.find(r => r.cand === plain) : null;
        if (own && own.p < limitOf(own.kind) && !(/ё/i.test(word) && fix.includes('ё'))) fix = null;
        if (!fix) {
          const near = rows.filter(r => r.p >= PARAMS.slight).slice(0, PARAMS.maxOptions);
          const verb = code === 'ru' && word === word.toLowerCase() ? conjugated(word.toLowerCase()) : null;
          if (verb && (!rows.length || rows[0].cand === verb.to || rows[0].p < PARAMS.equal)) {
            if (!picks) changes.push({ from: word, to: applyCase(word, dotted(word, verb.to)), index: start, options: near.filter(r => r.cand !== verb.to).map(r => applyCase(word, dotted(word, r.cand))), kind: 'ortho', z: strictZipf(code, verb.to), known, why: 'орфография' });
            return;
          }
          if (picks && near.length) picks.push({ from: word, index: start, options: near.map(r => applyCase(word, dotted(word, r.cand))), why: 'неоднозначно, не менял' });
          return;
        }
      }
      if (fix) changes.push({ from: word, to: applyCase(word, fix), index: start, options: options.map(o => applyCase(word, o)), kind: info.kind, z: info.z, known });
      else if (picks && options.length > 0 && strictZipf(code, options[0].toLowerCase()) >= PARAMS.pickZipf) picks.push({ from: word, index: start, options: contextOrder(text, t, found, options).map(o => applyCase(word, o)), why: 'неоднозначно, не менял' });
    });
    if (pair.native() === 'ru' && !picks) changes.push(...placeNames(text).filter(c => !changes.some(x => c.index < x.index + x.from.length && x.index < c.index + c.from.length)));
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
        mapped[j] = loudly(wb[j]);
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
    const up = c => Object.assign({}, c, { from: loudly(c.from), to: loudly(c.to), options: (c.options || []).map(loudly) });
    return { out: recase(text, r.out), changes: r.changes.map(up) };
  }

  function swiss(text) {
    if (pair.native() !== 'de' || text.includes('ß')) return false;
    if (/^de-(?:CH|LI)\b/i.test(locale.system())) return true;
    const seen = new Set();
    for (const [word] of text.matchAll(/\p{L}*ss\p{L}*/giu)) {
      const lower = word.toLowerCase();
      if (seen.has(lower) || lang.validWord('de', lower)) continue;
      for (let at = lower.indexOf('ss'); at >= 0; at = lower.indexOf('ss', at + 1)) if (lang.validWord('de', `${lower.slice(0, at)}ß${lower.slice(at + 2)}`)) seen.add(lower);
      if (seen.size > 1) return true;
    }
    return false;
  }

  function checkText(text) {
    const own = applyLearned(text);
    const ranged = c => own.ranges.some(r => c.index < r.end && r.start < c.index + c.from.length);
    const sharp = swiss(text);
    const blocked = c => ranged(c) || (sharp && c.to.replace(/ß/g, 'ss') === c.from);
    const early = [];
    let reach = 0;
    const ru = pair.native() === 'ru';
    const kept = guarded(text);
    const foreign = c => kept.length > 0 && /[A-Za-z]/.test(c.from) && translit.inside(kept, c.index);
    const whole = mended(text);
    const rival = c => whole.some(m => c.index < m.index + m.from.length && m.index < c.index + c.from.length);
    for (const c of applyRules(text).concat(ru ? contextRules(text) : [], ru ? verbEndings(text) : [], ru ? secondPerson(text) : [], finals(text), wasla(text), contracted(text), slippedSpace(text), quotedApostrophes(text)).filter(c => !rival(c)).concat(whole).filter(c => !blocked(c) && !foreign(c)).concat(own.changes).sort((a, b) => a.index - b.index || b.from.length - a.from.length)) {
      if (c.index < reach) continue;
      early.push(c);
      reach = c.index + c.from.length;
    }
    const stage = applyChanges(text, early);
    const ruled = PARAMS.phrases && ru ? phraseRules(stage).filter(c => !/\s/.test(c.from)) : [];
    const late = dictionary(stage).filter(c => !(sharp && c.to.replace(/ß/g, 'ss') === c.from) && !ruled.some(r => r.index < c.index + c.from.length && c.index < r.index + r.from.length && sharedStart(r.to.toLowerCase(), c.to.toLowerCase()) < 3));
    const rules = loadRules();
    for (const c of late) {
      const code = pair.codeOf(c.to);
      const next = rules[code] ? rules[code].table.get(c.to.toLowerCase()) : undefined;
      if (next !== undefined) c.to = applyCase(c.to, next);
    }
    const fixed = [];
    let done = applyChanges(stage, late, fixed);
    let hits = confused(done);
    let turned = false;
    for (const h of hits) {
      const own = fixed.find(([x, y]) => x === h.index && y === h.index + h.from.length);
      if (!own || /\s/.test(own[2].from)) continue;
      own[2].to = h.to;
      turned = true;
    }
    if (turned) {
      fixed.length = 0;
      done = applyChanges(stage, late, fixed);
      hits = confused(done);
    }
    const touched = (a, z) => fixed.some(([x, y]) => a < y && x < z) || ownRanges(own, text, done).some(([x, y]) => a < y && x < z);
    const away = c => kept.length > 0 && /[A-Za-z]/.test(c.from) && translit.inside(guarded(done), c.index);
    const phrased = PARAMS.phrases ? phraseRules(done).concat(hits, articles(done)).filter((c, i, all) => !touched(c.index, c.index + c.from.length) && !away(c) && !all.slice(0, i).some(o => o.index < c.index + c.from.length && c.index < o.index + o.from.length)).sort((a, b) => a.index - b.index) : [];
    const misplaced = judges().known ? misread(done).filter(c => !touched(c.index, c.index + c.from.length) && !phrased.some(o => o.index < c.index + c.from.length && c.index < o.index + o.from.length)) : [];
    if (misplaced.length) phrased.push(...misplaced), phrased.sort((x, y) => x.index - y.index);
    const spots = [];
    const after = phrased.length ? applyChanges(done, phrased, spots) : done;
    const spread = late.length || phrased.length ? applyRules(after).filter(c => /[\s\u00a0]/.test(c.from) && !(kept.length > 0 && /[A-Za-z]/.test(c.from) && translit.inside(guarded(after), c.index))) : [];
    const beside = hits.length && kept.length === 0 ? besides(after, spots.filter(([, , c]) => hits.includes(c))).filter(h => ![...early, ...late].some(c => c.to === h.from) && ![...spots, ...spread.map(c => [c.index, c.index + c.from.length])].some(([x, y]) => h.index < y && x < h.index + h.from.length)) : [];
    const again = spread.concat(beside).sort((a, b) => a.index - b.index);
    const changes = early.concat(late, phrased, again).filter(c => c.from.replace(/\u00a0/g, ' ') !== c.to.replace(/\u00a0/g, ' '));
    for (const c of changes) if (!c.why) c.why = reason(c.from, c.to);
    return { out: again.length ? applyChanges(after, again) : after, changes };
  }

  function besides(text, spots) {
    const found = [];
    let reach = 0;
    for (const [x, y] of spots) {
      if (x < reach) continue;
      const start = Math.max(0, text.slice(0, x).search(/[^.!?\n]*$/));
      const stop = text.slice(y).search(/[.!?\n]/);
      reach = stop < 0 ? text.length : y + stop + 1;
      for (const c of confused(text.slice(start, reach))) found.push({ ...c, index: c.index + start });
    }
    return found;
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
    if (judges().known) for (const c of misread(loud ? quiet(text) : text, true)) if (![...picks, ...dress].some(d => d.index < c.index + c.from.length && c.index < d.index + d.from.length)) picks.push({ from: c.from, index: c.index, options: [c.to], why: 'неоднозначно, не менял' });
    for (const c of confused(loud ? quiet(text) : text, true)) if (![...picks, ...dress].some(d => d.index < c.index + c.from.length && c.index < d.index + d.from.length)) picks.push(c);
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
    rivalMemo.clear();
    lastEdits = { out: null };
    lastNear = { all: [], short: [] };
    nets = null;
    swaps.clear();
  }

  function ruled(code, word) {
    const rules = loadRules()[code];
    return rules ? rules.words.get(word) : undefined;
  }

  function phrased(code, text) {
    const own = loadRules()[code];
    const spans = [];
    if (!own || !own.re) return spans;
    for (const m of phrasesIn(own, text)) {
      const key = m[0].toLowerCase().replace(/[ \u00a0]+/g, ' ').replace(/\u2019/g, "'");
      const to = own.phrases.get(key);
      if (to !== undefined && to !== key) spans.push([m.index, m.index + m[0].length]);
    }
    return spans;
  }

  return { check, swiss, conjugate, conjugateUk, phrased, flag, suggest, setLearned, mended, abroad, PARAMS, reset, edits1, twoEdit, isName, placeNames, decide, ruled, rivals, weigh, clues, beside, trust, mates, misread, unsure, casing, parted, traits, splitRepair, derived, coined };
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
  let startRe = null;
  let deadKeys = null;
  const weights = new Map();
  const SKIP = { test: tok => {
    if (!skipRe) {
      const lettered = (ch, v) => /[\p{L}'’-]/u.test(layouts.convert(ch, 'en', N(), v)) || [...'aeiouyzcnrsdlt'].some(x => {
        const c = layouts.convert(ch + x, 'en', N(), v);
        return /^(?:(?!\p{Lm})\p{L})+$/u.test(c);
      });
      const keep = [...CODE_CHARS].filter(ch => !layouts.variants().some(v => lettered(ch, v)));
      const cls = keep.map(ch => `\\${ch}`).join('');
      skipRe = new RegExp(`${cls ? `[${cls}]|` : ''}^[a-z][a-z0-9+.-]*:\\/\\/|^www\\.|^(?:ctrl|alt|shift|win|cmd|super|meta|strg|altgr|fn|maj|may[uú]s|del|entf|esc|tab)\\+|&#?[a-z\\d]+;|^<\\/?[a-z]+\\d?>|\\S<\\/(?:a|b|i|p|em|li|ul|td|tr|div|span|strong|h\\d)>$|\\S@\\S+\\.[a-z]{2,}|\\.[a-z]{2,4}\\/.`, 'i');
      const ends = [...CODE_CHARS].filter(ch => layouts.variants().some(v => /^[.,;:!?)"]$/.test(layouts.convert(ch, 'en', N(), v))));
      endRe = ends.length ? new RegExp(`(?:(?<=\\S)|^)[${ends.map(ch => (/[\\\]^-]/.test(ch) ? `\\${ch}` : ch)).join('')}]+$`, 'u') : null;
      const starts = [...CODE_CHARS].filter(ch => layouts.variants().some(v => /^[¿¡("]$/.test(layouts.convert(ch, 'en', N(), v))));
      startRe = starts.length ? new RegExp(`^[@"(]*[${starts.map(ch => (/[\\\]^-]/.test(ch) ? `\\${ch}` : ch)).join('')}]+(?=[\\p{L}\\d'"\\[{])`, 'u') : null;
    }
    const inner = endRe ? tok.replace(endRe, '') : tok;
    return skipRe.test(startRe ? inner.replace(startRe, '') : inner);
  } };
  const ODD = /[_[\]{}\\|^~`<>=]/;
  const ODD_ALL = /[_[\]{}\\|^~`<>=]/g;
  const SYMBOLISH = /[_[\]{}\\|^~`<>=+*#$%&@]/;
  const TOKEN = /^[«"“„(¿¡]*[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*['’]?[»"”),.;:!?…]*$/u;
  const PARAMS = { sure: 2.5, margin: 2.0, weakMargin: 1.0, accentDominance: 1.0, accentPick: 1.5, accentFix: 2.0, accentKnownMax: 4.5, accentRare: 3, accentName: 4.5, accentTurn: 1.5, accentCaps: 1.2, englishZipf: 3.0, shortLen: 2, loneZipf: 5.5, ctxSure: 0.95, ctxPrior: 0.995, ctxSureBare: 0.93, ctxOneBare: 0.94, ctxPriorBare: 0.95, ctxSmooth: 20, ctxTemper: 0.7, ctxPriorPow: 1, ctxCaps: 5, ctxCapsSure: 0.99, ctxCapsBare: 0.95, ctxOne: 0.98, ctxFix: 0.9, ctxName: 0.5, ctxKnown: 200, ctxCareless: 0.2, ctxHalf: 0.97, nearBare: true, digitWord: 7.0, toneSure: 0.98, toneMix: 5, toneForms: 12, dottedZipf: 3.5, dottedMargin: 1.0, stemZ: 1.0, lineSure: 5, lineKeep: 3, lineOwn: 4, deadFirst: 6.5, deadInside: 4, deadZipf: 4 };
  let strips = null;
  let index = null;
  let ctxIndex = null;
  const ctxGroups = new Map();
  let tonesIndex = null;

  const on = () => pair.latinOnly();
  const restores = () => tables().length > 0;
  const words = s => s.match(WORD_RE) || [];
  const letters = s => words(s).join('').replace(/['’]/g, '').length;
  const z = (code, w) => lang.zipf(code, w.toLowerCase());
  const valid = (code, w) => code !== 'en' && lang.validWord(code, w.toLowerCase());
  const known = (code, w) => (z(code, w) > 0 && !(code === 'en' && lang.seldom(code, w.toLowerCase()))) || valid(code, w);
  function one(w, c, either) {
    const zz = z(c, w);
    if (zz > 0) return c === 'en' && lang.seldom('en', w.toLowerCase()) ? (either ? 0 : 1) : zz;
    const cut = c === 'en' ? -1 : Math.max(w.lastIndexOf("'"), w.lastIndexOf('’'));
    const elided = cut > 0 && ELISION.has(c) && ELIDED[c].has(w.slice(0, cut).toLowerCase());
    if (cut > 0 && cut <= 6 && ((cut < w.length - 2 && (elided || (cut >= 2 && /^[\p{Lu}\d]/u.test(w)))) || (elided && cut === w.length - 2 && z(c, w.slice(-1)) >= 5.5))) {
      const head = one(w.slice(0, cut), c);
      const tail = one(w.slice(cut + 1), c);
      if (head > 0 && tail > 0) return Math.min(head, tail);
    }
    return valid(c, w) ? 1 : 0;
  }
  const best = (w, codes, either = codes.length > 1) => Math.max(...codes.map(c => one(w, c, either)));

  function score(s, codes, either) {
    const ws = words(s);
    if (!ws.length) return -1;
    if (ws.length > 1) either = true;
    const parts = Math.min(...ws.map(w => (ws.length > 1 && [...w].length < 2 ? Math.min(1, best(w, codes, either)) : best(w, codes, either))));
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

  function ctxChoice(lower, opts, text, start, proved) {
    const key = strip(opts[0][0], tables()[0]);
    const group = ctxGroup(key);
    if (!group || !group.members.includes(lower) && !opts.some(o => group.members.includes(o[0]))) return null;
    const [l, r, lCap, rCap] = neighbours(text, start, start + lower.length);
    const first = text[start];
    const midCap = N() !== 'de' && first !== first.toLowerCase() && l !== '^' && (/^[,;:]$/.test(l) || !/^[¿¡?!.«»"()]$/.test(l));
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
    const ended = /^\s*(?:$|\n)/.test(text.slice(start + lower.length, start + lower.length + 60));
    let evidence = 0;
    let sides = 0;
    for (const [rows, tok, cap] of [[group.left, l, lCap], [group.right, r, rCap]]) {
      const row = rows.get(tok === '$' && ended ? '.' : tok) || (cap ? rows.get('<C>') : undefined);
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
    const sure = midCap && PARAMS.ctxCaps >= 0 ? (proved ? PARAMS.ctxCapsBare : PARAMS.ctxCapsSure) : proved ? (sides > 1 ? PARAMS.ctxSureBare : sides ? PARAMS.ctxOneBare : PARAMS.ctxPriorBare) : sides > 1 ? PARAMS.ctxSure : sides ? PARAMS.ctxOne : PARAMS.ctxPrior;
    return { best: ranked[0][0], p: ranked[0][1], ranked, evidence, sure: Math.max(group.limit, members.includes(lower) ? sure : Math.min(sure, PARAMS.ctxFix)) };
  }

  function bareText(text) {
    const marks = tables()[0];
    for (const ch of text.toLowerCase()) if (marks.has(ch)) return false;
    return true;
  }

  const opens = (text, at) => /(?:^|[.!?…\n])[\s"'«„“”(¿¡–—-]*$/u.test(text.slice(Math.max(0, at - 12), at));

  function apostrophed(word) {
    const cut = word.search(/['’]/);
    return cut > 0 && cut < word.length - 1 && ELISION.has(N()) && ELIDED[N()].has(word.slice(0, cut).toLowerCase()) ? cut + 1 : 0;
  }

  const PLAIN_ENDINGS = new Set(('s es as os ös e a i n en on an ön k ek ok ak ök t et at ot öt nek nak ben ban be ba re ra hez hoz höz vel val cel cal kel kal del dal tel tal gel gal mel mal bel bal sel sal gyel gyal zel zal lel lal pel pal fel fal ig szer szor ször'
    + ' asok esek osok eseket asokat osokat eset asat osat esben asban osban esre asra osra eket okat akat ökkel ekkel okkal akkal eknek oknak aknak ekben okban akban ekre okra akra ekhez okhoz eken okon akon ekig okig ei ai je ja jei jai jet jat jan jen').split(' '));

  function ending(text, at, lower) {
    if (!/[-\u2010\u2011\u2013]/.test(text[at - 1] || '')) return false;
    return N() === 'hu' ? /[\p{L}\p{M}\d.%)"”»]/u.test(text[at - 2] || '') && PLAIN_ENDINGS.has(lower) : lower.length < 5 && /\d/.test(text[at - 2] || '');
  }

  const EUROPEAN = /[óé][mn]ic|(?<!\p{L})(?:facto|factos|equipa|equipas|autocarro|telem[óo]vel|comboio|casa de banho|pequeno-almoço|acç[ãõ]\p{L}+|direcç\p{L}+|colecç\p{L}+|eléctric\p{L}+|electr[óo]n\p{L}+|actual\p{L}*|actividad\p{L}+|projecto\p{L}*|óptim\p{L}+|baptism\p{L}+|est(?:ou|á|ão|ava|avam|amos) a \p{L}+r)(?!\p{L})/iu;

  const BRAZILIAN = /(?<!\p{L})(?:voc[êe]s?|[ôo]nibus|trem|celular|est(?:ou|[áa]|[ãa]o|ava|avam|amos) \p{L}+ndo|a gente|pra|governo federal|reais|brasil\p{L}*|s[ãa]o paulo|rio de janeiro)(?!\p{L})|R\$/iu;

  function atlantic(ways, text) {
    if (ways.length < 2) return ways;
    const [one, two] = ways;
    const level = w => w.replace(/ô/g, 'ó').replace(/ê/g, 'é');
    if (one[0] === two[0] || level(one[0]) !== level(two[0])) return ways;
    const wide = EUROPEAN.test(text) || /^pt-(?!BR)/i.test(locale.system());
    if (!wide && !BRAZILIAN.test(text) && !/^pt-BR/i.test(locale.system())) return ways;
    const first = [one, two].find(o => /[ôê]/.test(o[0]) !== wide) || one;
    return [[first[0], Math.max(one[1], two[1])], ...ways.slice(2)];
  }

  const WITHOUT_NOUN = /^(?:να|είναι|ειναι|ήταν|ηταν|και|για|στο|στη|στην|στον|στους|στις|σε|με|από|απο|που|δεν|θα|έχει|εχει|είχε|ειχε|ως|ότι|οτι|κατά|κατα|προς|μετά|μετα|πριν|χωρίς|χωρις|ή|αλλά|αλλα|όταν|οταν|αν|τον|την|το|τους|τις|τα|ο|η|οι|μια|ένα|ενα|όπως|οπως)$/iu;

  function enclitic(ways, after) {
    const twice = o => (o[0].match(/[άέήίόύώΐΰ]/g) || []).length > 1;
    if (ways.length < 2 || !ways.some(twice)) return ways;
    const own = /^[ \u00a0](?:(?:[μσ]ου|[μσ]ας)(?!\p{L})|(?:του|της|τους)(?=[.,;!?)»"”\n]|$|[ \u00a0](?:να|είναι|ειναι|ήταν|ηταν|θα|δεν|και|για|στο|στη|στην|στον|με|από|απο|σε|έχει|εχει|είχε|ειχε)(?!\p{L})))/iu.test(after);
    const owner = !own && /^[ \u00a0](?:του|της|τους)[ \u00a0]([\p{L}]+)/iu.exec(after);
    if (owner && !(after.length > 14 && !WITHOUT_NOUN.test(owner[1]) && /(?:ου|ων|ών|ης|ής|ας|άς|ούς|ους|εως|έως|εων|έων|ία|ιου|ίου|ος|ός)$/u.test(owner[1]))) return ways;
    const left = ways.filter(o => twice(o) === own);
    return left.length ? left : ways;
  }

  const COMPOUNDS = new Set(['de', 'hu']);

  function compounded(lower) {
    if (lower.length < 8) return '';
    const nat = N();
    const piece = w => {
      const own = z(nat, w);
      const [top] = accentOptions(w);
      if (top && top[1] >= Math.max(own + 1, 3)) return { w: top[0], z: top[1] };
      return own >= 3 || (w.length > 7 && valid(nat, w)) ? { w, z: Math.max(3, own) } : null;
    };
    let best = null;
    let plain = 0;
    for (let i = 4; i <= lower.length - 4; i++) {
      const tail = piece(lower.slice(i));
      if (!tail) continue;
      const full = piece(lower.slice(0, i));
      const head = full || (nat === 'de' && i > 5 && lower[i - 1] === 's' ? piece(lower.slice(0, i - 1)) : null);
      if (!head) continue;
      const weight = Math.min(head.z, tail.z);
      const whole = head.w + (full ? '' : 's') + tail.w;
      if (whole === lower) plain = Math.max(plain, weight);
      else if (!best || weight > best.weight) best = { whole, weight };
    }
    return best && best.weight >= Math.max(3, plain + 1) ? best.whole : '';
  }

  function accentedEnding(text, at, lower) {
    if (!/[\p{L}\d)"”»][-\u2010\u2011\u2013]$/u.test(text.slice(Math.max(0, at - 2), at))) return '';
    if (/^(?:nal|nel|ert|kent)$/.test(lower)) return lower.replace('a', 'á').replace('e', 'é');
    if (!/^[brt]ol$/.test(lower)) return '';
    const vowels = (text.slice(Math.max(0, at - 24), at - 1).toLowerCase().match(/[\p{L}]+$/u) || [''])[0].match(/[aáeéiíoóöőuúüű]/g);
    return vowels ? lower.replace('o', vowels.some(ch => /[aáoóuú]/.test(ch)) ? 'ó' : 'ő') : '';
  }

  function neverBare(lower, text, at) {
    const group = ctxGroup(strip(lower, tables()[0]));
    if (!group || group.members.includes(lower) || group.totals.reduce((x, y) => x + y, 0) < PARAMS.ctxKnown) return false;
    const known = z('en', lower);
    if (known < PARAMS.englishZipf || z(N(), group.members[0]) - known >= 0.8) return true;
    if (text === undefined || z(N(), group.members[0]) < known - 1) return false;
    const beside = [/([\p{L}\p{M}]+)[ \u00a0]$/u.exec(text.slice(Math.max(0, at - 30), at)), /^[ \u00a0]([\p{L}\p{M}]+)/u.exec(text.slice(at + lower.length, at + lower.length + 30))].filter(Boolean).map(m => m[1].toLowerCase());
    return beside.length > 0 && beside.every(w => z(N(), w) >= z('en', w) || !bareText(w));
  }

  function seldomName(lower) {
    const group = ctxGroup(strip(lower, tables()[0]));
    return !!group && (!group.caps || group.caps.reduce((x, y) => x + y, 0) < 0.3 * group.totals.reduce((x, y) => x + y, 0));
  }

  function plainName(lower) {
    const group = ctxGroup(strip(lower, tables()[0]));
    const at = group ? group.members.indexOf(lower) : -1;
    return at >= 0 && !!group.caps && group.caps[at] >= 0.3 * group.totals[at];
  }

  function seldomBare(lower) {
    const group = ctxGroup(strip(lower, tables()[0]));
    const at = group ? group.members.indexOf(lower) : -1;
    const sum = group ? group.totals.reduce((x, y) => x + y, 0) : 0;
    return at >= 0 && sum >= 5000 && group.totals[at] <= sum * 0.002 && lower !== 'ano' && z('en', lower) < PARAMS.englishZipf;
  }

  function unmarked(text) {
    let kept = 0;
    let lost = N() === 'it' && /(?<!\p{L})(?:c|dov|com|cos|quand)['’]e(?!\p{L})/iu.test(text) ? 1 : 0;
    for (const m of text.matchAll(/[\p{L}\p{M}]{2,}/gu)) {
      const w = m[0];
      const lower = w.toLowerCase();
      if (!bareText(lower)) kept++;
      else if (w === lower && neverBare(lower, text, m.index) && !lang.seldom(N(), lower) && !apart(text, m.index, m.index + w.length, N(), false) && !address(text, m.index)) lost++;
    }
    return { whole: kept === 0, proved: lost > 0, bare: kept === 0 || (lost > 0 && lost >= kept * PARAMS.ctxCareless) };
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

  function vni(word, loose) {
    if (!pair.get().telex || !/^[a-z]+(?:[1-9]{1,2}[a-z]*){1,4}$/i.test(word) || (!loose && !/[a-z]\d*[a-z]/i.test(word)) || (!loose && (MODEL.test(word) || CODE.test(word)))) return [];
    let base = '';
    let tone = '';
    for (const ch of word.toLowerCase()) {
      if (/[a-z]/.test(ch)) {
        base += ch;
        continue;
      }
      if (ch <= '5') {
        if (tone) return [];
        tone = 'sfrxj'[Number(ch) - 1];
        continue;
      }
      const before = base;
      if (ch === '9') base = base.replace(/^d/, 'đ');
      else if (ch === '8') base = base.replace(/a(?=[^a]*$)/, 'ă');
      else if (ch === '6') base = base.replace(/[aeo](?=[^aeo]*$)/, c => ({ a: 'â', e: 'ê', o: 'ô' })[c]);
      else if (/[uư]o/.test(base)) base = base.replace(/[uư]o/, 'ươ');
      else base = base.replace(/[ou](?=[^ou]*$)/, c => ({ o: 'ơ', u: 'ư' })[c]);
      if (base === before) return [];
    }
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

  const MISPLACED = /\p{L}[[\];\\,.]\p{L}|\p{L}[/_]+(?:\s|$)|(?<!\p{L})[[\];]\p{L}|(?<![\p{L}'’])\p{Ll}+'\p{L}/u;
  let misplaced = false;

  function own(p, v) {
    const cry = /(?<=[^!])!+["'”»)]*$/.exec(p);
    if (cry && /\p{L}/u.test(layouts.convert('!', 'en', N(), v))) return layouts.convert(p.slice(0, cry.index), 'en', N(), v) + cry[0];
    const made = layouts.convert(p, 'en', N(), v);
    const end = DOTTED.has(N()) && !misplaced ? /[.,]["'”»)]*$/.exec(p) : null;
    if (!end || end.index < 2) return made;
    const kept = layouts.convert(p.slice(0, end.index), 'en', N(), v) + end[0];
    return score(kept, [N()]) > score(made, [N()]) ? kept : made;
  }

  const NUMBER = /^[([«"'„“¿¡]*[+\-–−]?\d[\d.,:;\/–\-%°ªº]*[)\]»"'“”.,;:!?…]*$/;
  const MARKS = /^[-–—•*.,;:!?…"'«»„“”()\/&+¿¡]+$/;
  const MODEL = /^(?:[A-Z]{1,3}-?\d{1,4}|mp[34]|h[1-6]|ps[1-5]|gta\d|win\d{1,2}|i[3579]|g\d{1,2}|covid\d\d)$/;
  const CODE = /^(?:(?:[ckdm]?m|dm)[23]|\d+(?:[.,]\d+)?(?:[ckdmn]?m|k?g|m?l|mah|[kmgt]b|[kmg]?hz|k?wh?|k?v|px|pt|fps|st|nd|rd|th|x|d|h|s|k|min|[ap]m)[²³]?)$/i;
  const STRANGE = /[_[\]{}\\|^~`<>=$#@*´¨ˇ]/g;

  function weight(s, codes) {
    const key = `${codes[0]}${codes.length} ${s}`;
    if (weights.has(key)) return weights.get(key);
    if (weights.size > 50000) weights.clear();
    const value = weigh(s, codes);
    weights.set(key, value);
    return value;
  }

  function weigh(s, codes) {
    if (NUMBER.test(s)) return 2;
    const given = score(s, codes);
    if (given < 0) return MARKS.test(s) ? 1 : -3;
    const whose = given <= 0 && codes.includes('en') && /^[^\p{L}\d]*([A-Za-z]+)'s[^\p{L}\d]*$/u.exec(s);
    const base = whose ? Math.max(0, score(whose[1], ['en']) - 1) : given === 1 && words(s).some(w => codes.some(c => valid(c, w))) ? 3 : given;
    const core = s.replace(/^[(«"'„“”¿¡]+|[)»"'“”.,;:!?…]+$/gu, '');
    let sum = base > 0 ? Math.min(base, 7) - 3 : -3;
    if (/\p{L}\d|\d\p{L}/u.test(core)) sum = CODE.test(core) || MODEL.test(core) ? 1 : sum - 3;
    sum -= 2 * (core.match(/(?<=[\p{L}\p{M}\d])[^\p{L}\p{M}\d\s'’\-–.\/&_[\]{}\\|^~`<>=$#@*´¨ˇ]+(?=\p{L})/gu) || []).length;
    return sum;
  }

  function deads(v) {
    if (!deadKeys) deadKeys = new Map();
    if (!deadKeys.has(v)) {
      const p = pair.get();
      const set = v ? p.variants[v] : p.keys;
      const nat = Array.isArray(set[N()]) ? set[N()] : [...set[N()]];
      deadKeys.set(v, new Set((Array.isArray(set.en) ? set.en : [...set.en]).filter((x, i) => [...x].length === 2 && [...nat[i]].length === 1)));
    }
    return deadKeys.get(v);
  }

  const PARTNER = { "'": "'", '"': '"', '[': ']', '{': '}', '`': '`', '|': '|', '~': '~', '^': '^' };

  function paired(p, v, text) {
    const set = deads(v);
    for (const [open, shut] of [['[', ']'], ['{', '}']]) {
      if (!set.size || (!p.includes(open) && !p.includes(shut))) continue;
      const a = text.indexOf(open);
      if (a >= 0 && text.indexOf(shut, a) > a && text.split(open).length === text.split(shut).length) return true;
    }
    return false;
  }

  function pressed(p, zc, v, line, at) {
    const set = deads(v);
    if (!set.size) return 0;
    let sum = 0;
    for (let i = 0; i + 1 < p.length; i++) {
      if (!set.has(p.slice(i, i + 2)) || (i > 0 && p[i] === "'" && score(p, [N(), 'en']) > 0)) continue;
      const shut = PARTNER[p[i]];
      if (shut && line.count(shut) > (shut === p[i] ? 1 : 0) && line.shut(shut) > at + i) continue;
      if (i === 0 || !/[\p{L}\p{M}]/u.test(p[i - 1])) {
        if (p[i] !== '#' && zc >= (/['"]/.test(p[i]) ? PARAMS.deadZipf : 2.5)) sum += PARAMS.deadFirst;
      } else if (/[=+]/.test(p[i])) {
        if (zc >= (letters(p) < 3 ? 5.5 : 2.5) || (/^\p{L}{2,}[=+]\p{L}+[.,;:!?)]*$/u.test(p) && letters(p) >= 4)) sum += PARAMS.deadInside;
      } else if (zc >= 2.5 || p[i] !== "'" || !/(?:^|[^\p{L}])(?:[ldjmtscnok]|qu|al|all|del|dell|nell|un)$/iu.test(p.slice(0, i))) sum += PARAMS.deadInside;
    }
    return sum;
  }

  const TAILED = /\p{L}[+§=&]+$/u;

  function lineView(text) {
    const known = new Map();
    const once = (key, make) => {
      if (!known.has(key)) known.set(key, make());
      return known.get(key);
    };
    return {
      text,
      count: ch => once(ch, () => text.split(ch).length - 1),
      shut: ch => once(`${ch}.`, () => {
        for (let i = text.lastIndexOf(ch); i > 0; i = text.lastIndexOf(ch, i - 1)) if (/[\p{L}.,!?]/u.test(text[i - 1]) && !/\p{L}/u.test(text[i + 1] || '')) return i;
        return -1;
      }),
      quote: () => once('quote', () => text.search(/(?:^|[\s(«"„“])'/)),
      opening: () => once('opening', () => text.search(/(?:^|\s)'/)),
      closed: () => once('closed', () => /\p{L}'(?!\p{L})/u.test(text)),
    };
  }

  function household(parts, from, to, usable) {
    const nat = N();
    const keep = new Map();
    let own = 0;
    let alien = 0;
    for (let i = from; i < to; i++) {
      const p = parts[i];
      if (i % 2 || !p || !usable(p, i) || !/\p{L}/u.test(p) || /\d/.test(p)) continue;
      const a = score(p, [nat]);
      const b = score(p, ['en']);
      if (a > 0 && a >= b - 1) own++;
      else if (b > 0) alien++;
    }
    const home = own >= 2 && own > 1.5 * alien;
    return { home, away: alien >= 2 && alien > 1.5 * own, near: own > alien, keep, line: lineView(parts.slice(from, to).join('')) };
  }

  function typedWeight(p, { home, away }, open) {
    const nat = N();
    const odd = (p.match(STRANGE) || []).length;
    let sum = Math.max(weight(p, [nat]) - (away && /[^\x00-\x7f]/.test(p) ? 2 : 0), weight(p, ['en']) - (home ? 2 : 0));
    const stuck = /^[;:,)!?\]}]\p{L}/u.test(p) && !/^(?::['-]?[DPpOoSsXxcCvV]|;['-]?[DPp])$/.test(p);
    if ((odd || stuck) && words(p).every(w => w.length < 2)) sum = Math.min(sum, 0);
    if (stuck) sum -= 4;
    if (home && !open && /\p{L}'[.,;:!?)]*$/u.test(p)) sum -= 3;
    return sum - 2 * (odd - (/\p{L}\*+[.,;:!?)]*$/u.test(p) ? 1 : 0)) - (TAILED.test(p) ? 1.5 : 0);
  }

  function clues(p, c, dir, v, line, at, { home, near }, last) {
    const { text } = line;
    const nat = N();
    if (MODEL.test(p.replace(/[.,:;!?)"]+$/, '')) || /^[a-z]\d$/.test(p)) {
      const before = text.slice(Math.max(0, at - 24), at);
      if (/^\p{Lu}/u.test(p) && !/(?:^|[.!?:»"”)]\s+)[(«"„]*$/.test(before)) return -9;
      if (/(?:audi|kelias|kelio|kelyje|plentas|formatas|formato)\s$/iu.test(before) || /^\s*(?:format|lap|dyd|popier|keli|plent|baterij|auto|modeli|šrift)/iu.test(text.slice(at + p.length))) return -9;
    }
    if (dir !== 'en>ru') {
      if (last && score(c, ['en']) > 0 && ((/\p{L}_$/u.test(p) && /\?$/.test(c)) || (/\p{L}'$/u.test(p) && /!$/.test(c) && line.opening() < 0))) return 5;
      return /^[A-Za-z]+'(?:t|s|re|ll|ve|d|m)(?![A-Za-z])/.test(c) && score(p, [nat, 'en']) < 3 ? 2 : 0;
    }
    if (/^\d{1,2}>[0-5]\d[.,;!?]*$/.test(p) && /^\d{1,2}:[0-5]\d/.test(c)) return home ? 5 : 0;
    const own = words(c);
    if (!/\p{L}/u.test(p) || !own.length) return 0;
    let sum = 0;
    if (last && /\p{L}[_$&]$/u.test(p) && /\p{L}[?!]$/u.test(c)) sum += near || score(p, [nat]) > 0 ? 6 : 4;
    if (last && /\p{L}\/[`"']?$/u.test(p) && /\.["']?$/.test(c) && (near || score(p, [nat]) > 0)) sum += 5;
    if (/\p{L}\d|\d\p{L}/u.test(p) && !/\d/.test(c) && own.length === 1 && z(nat, own[0]) >= 3) sum += home ? 3 : 2;
    const core = c.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
    if (/\p{L}\/\p{L}/u.test(p) && /^\p{L}+(?:-\p{L}+)+$/u.test(core) && (z(nat, core) >= 3 || (/^\p{Lu}{2,}-\p{Ll}{1,3}$/u.test(core) && ['hr', 'sl', 'sr'].includes(nat)))) sum += 5;
    if (nat === 'fr' && /\p{L}\d/u.test(p) && /-(?:t-)?(?:ils?|elles?|on|ce|je|tu|vous|nous|moi|toi|les?|la|lui|leur|y|en)[.,;:!?)]*$/i.test(c)) sum += 3;
    if (own.length !== 1) return sum;
    const zc = z(nat, own[0]);
    const cut = /^[«"“(]*(\p{L}+)-(?=[aeiouhàèéìòùáíóúâêîôûëïü])/iu.exec(p);
    if (cut && ELISION.has(nat) && ELIDED[nat].has(cut[1].toLowerCase()) && c[p.indexOf('-')] === "'" && !/^t-(?:il|elle|on)/i.test(p)) sum += 6;
    if (nat === 'it' && /^po-[.,;:!?)]*$/i.test(p)) sum += 5;
    if (nat === 'it' && /^(?:per|ci);$/i.test(p)) sum += 7;
    if (nat === 'de' && zc >= 3 && /\p{L}-\p{L}/u.test(p) && /ß/.test(core) && !/-/.test(core)) sum += 3;
    if (deads(v).size && sentenceLang(text, at) === nat) sum += pressed(p, zc, v, line, at);
    if (nat === 'es' && /^[=+]\p{L}/u.test(p) && ((/^¿/.test(c) && /_\s*$/.test(text.slice(-40))) || (/^¡/.test(c) && /!\s*$/.test(text.slice(-40))))) sum += 5;
    if (!sum && home && zc >= 5 && /^'\p{L}/u.test(p) && !line.closed()) sum += 7;
    if (!sum && home && zc >= 3 && (score(p, [nat]) <= 0 || (score(p, [nat]) < 4.5 && score(p, ['en']) >= score(p, [nat]))) && /[^\x00-\x7f]/.test(own[0]) && !/[^\x00-\x7f]/.test(p)) sum += 5;
    if (!sum && zc < 1 && words(p).length === 1 && own[0].length >= 6 && score(p, [nat, 'en']) <= 0) sum += Math.max(-3, Math.min(3, 0.6 * (lang.letters(nat, own[0].toLowerCase()) - lang.letters(nat, words(p)[0].toLowerCase()))));
    return sum;
  }

  function unaccented(p) {
    const [w, more] = words(p);
    if (!w || more || w.length < 3 || !bareText(w)) return 0;
    const top = accentOptions(w.toLowerCase())[0];
    return top && adds(w.toLowerCase(), top[0]) ? Math.max(0, top[1] - 1) : 0;
  }

  function listing(p, c) {
    const items = p.split(/[;,]/);
    return items.length > 1 && !/[;,]/.test(c) && !words(c).every(w => valid(N(), w) || z(N(), w) > 0) && items.every(w => /^\p{L}{4,}[.!?]?$/u.test(w) && (score(w, [N(), 'en']) >= 3 || unaccented(w) >= 2.5));
  }

  const TURKISH_ENDING = /^["'“”(]*(?:\p{Lu}[\p{L}\d.]*|\d[\d.,]*)['’](?:[dt][ea]n?|[dt][ea]ki(?:ler)?(?:n?[ien]+)?|[yn]?[eaıiuü]|[yn]?[ıiuü]n|y?l[ea]|l[iıuü]|n[dt][ea]n?|s[ıiuü]|n?c[ea]|d[ıiuü]r|y[dt][ıiuü]|l[ea]r(?:[ieıa]n?)?)["'“”).,:;!?]*$/iu;

  function undotted(p, c) {
    if (misplaced || !DOTTED.has(N()) || c.replace(/ı/g, 'i').replace(/I/g, 'İ') !== p.replace(/I/g, 'İ')) return false;
    const [was, now] = [words(p)[0] || '', words(c)[0] || ''];
    return z(N(), was) > z(N(), now) || (z(N(), now) === 0 && valid(N(), was));
  }

  function awkward(p, c, dst) {
    if ((/\d["'’”]\p{L}/u.test(p) && !/\d["'’”]\p{L}/u.test(c)) || (/^["'“”]+(?:\d|$)/.test(p) && /^\p{L}/u.test(c)) || (/^\p{L}*\d+\p{Lu}*[:;]$/u.test(p) && /\p{L}$/u.test(c))) return true;
    if (pair.latinOnly() && (listing(p, c) || (/^\p{Lu}\.$/u.test(p) && /\p{L}$/u.test(c)) || (/\p{Ll}\p{Lu}$/u.test(c) && !/\p{Ll}\p{Lu}$/u.test(p)) || (DOTTED.has(dst) && TURKISH_ENDING.test(p) && (/^["'“”(]*(?:\d|\p{Lu}{2})/u.test(p) || !words(c).every(w => valid(dst, w) || z(dst, w) > 0))))) return true;
    if (dst === 'en') return (/^[^\x00-\x7f]/.test(p) && /^[^\p{L}\d"“(]\p{L}/u.test(c)) || /\p{L}\.\d|\p{L}[;:,[\]\\/=-][.,;:!?]$/u.test(c) || (/é[.,;:!?)"]*$/i.test(p) && z('en', (words(p)[0] || '').normalize('NFD').replace(/\p{M}/gu, '')) >= 2);
    if (/^[;:,!?)]\p{L}|^'\p{L}(?!\p{L})|\($/u.test(c) || /^t-(?:il|elle|on)/i.test(p)) return true;
    return /(?:^|[^\p{L}])\p{L}{1,4}'[^aeiouhyàâæéèêëîïôœùûüáíóúãõ]/iu.test(c) && /-/.test(p) && !/'/.test(p);
  }

  function unmade(p, c, v) {
    if (pair.get().telex && /[\u0300\u0301\u0303\u0309\u0323]/.test(p.normalize('NFD'))) return true;
    const set = deads(v);
    for (let i = 0; set.size && i + 1 < c.length; i++) {
      if (set.has(c.slice(i, i + 2)) && !(c[i] === "'" && /[A-Za-z]/.test(c[i - 1] || '')) && !p.includes(c.slice(i, i + 2))) return true;
    }
    return false;
  }

  function lineOf(parts, from, to, dir, v, usable, house, last) {
    const nat = N();
    const [src, dst] = dir === 'en>ru' ? ['en', nat] : [nat, 'en'];
    const list = [];
    let sum = 0;
    let full = 0;
    const line = house.line;
    let next = 0;
    for (let i = from; i < to; i += 1) {
      const p = parts[i];
      const at = next;
      next += p.length;
      const c = i % 2 === 0 && p ? (src === 'en' ? own(p, v) : layouts.convert(p, src, dst, v)) : p;
      if (!usable(p, i) && !(i % 2 === 0 && c !== p && /\d/.test(c) && ((!/\p{L}/u.test(p) && NUMBER.test(c)) || /^\d[\d.,]*-\p{L}+[.,:;!?)]*$/u.test(c)))) continue;
      if (c === p) {
        if (dir === 'en>ru' && /[^\x00-\x7f]/.test(words(p).join(''))) sum -= PARAMS.lineOwn;
        continue;
      }
      if (!house.keep.has(i)) house.keep.set(i, typedWeight(p, house, line.quote() >= 0 && line.quote() <= at));
      if (dst === 'en' && unmade(p, c, v)) continue;
      const plain = Math.max(weight(c, [dst]), dst === 'en' ? -9 : weight(c, ['en']) - 2);
      const flip = plain - 4 * (c.match(STRANGE) || []).length - (TAILED.test(c) || (/\p{L}-$/u.test(c) && !/-$/.test(p)) ? 3 : 0) - (awkward(p, c, dst) ? 4 : 0);
      const clue = clues(p, c, dir, v, line, at, house, last(i));
      const gain = flip - house.keep.get(i) + clue;
      const holes = plain < 0 ? (p.match(/(?<=\p{L})[^\p{L}\p{M}\s'’.\/&@-](?=\p{L})/gu) || []).length - (c.match(/(?<=\p{L})[^\p{L}\p{M}\s'’-](?=\p{L})/gu) || []).length : 0;
      const most = Math.min(6, (plain < 0 ? (holes > 1 ? 4 : 2) : words(p).join(' ') === words(c).join(' ') ? 1 : 6) + Math.max(0, clue));
      if (/\p{L}/u.test(p) || clue) sum += Math.max(-6, Math.min(most, gain));
      else if (/\p{L}/u.test(c)) sum += Math.max(-6, Math.min(ODD.test(p) && words(c).length === 1 && z(dst, words(c)[0]) >= PARAMS.loneZipf ? 3 : 0, gain));
      if (dir === 'en>ru' && !/[\p{L}\d]/u.test(p) && !MARKS.test(p) && NUMBER.test(c)) sum += 1.5;
      full += gain;
      if (sum < -30) return { sum, full, list: [] };
      list.push({ i, c, gain, digits: /^\d+[.,:;!?)]*$/.test(p) });
    }
    return { sum, full, list };
  }

  function convert(text, opts = {}) {
    const mode = opts.mode || 'auto';
    const nat = N();
    misplaced = MISPLACED.test(text);
    const parts = text.split(mode === 'auto' && STRUCK.test(text) ? /(\s+|~~)/ : /(\s+)/);
    const starts = [];
    for (let i = 0, at = 0; i < parts.length; at += parts[i].length, i++) starts.push(at);
    const bullet = (p, i) => /^[-*>#•–—]$/.test(p) && i + 2 < parts.length && (i === 0 || /\n/.test(parts[i - 1]) || (i === 2 && !parts[0]));
    const named = mode === 'auto' && text.includes('@') ? parts.map((p, i) => mentioned(parts, i)) : [];
    const usable = (p, i) => i % 2 === 0 && p && !SKIP.test(p) && !named[i] && !(mode === 'auto' && (bullet(p, i) || /^(?:[a-z][+=*/-]){2,}[a-z][.,;]?$/i.test(p)));
    const closes = i => i + 2 >= parts.length || /\n/.test(parts[i + 1]) || !parts[i + 2];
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
    const keyedWords = mode === 'auto' && pair.get().telex && /[a-z][1-9]/i.test(text) ? parts.filter(p => /\d/.test(p)) : [];
    const typedVni = (() => {
      const marks = keyedWords.map(p => Math.max(0, ...vni((/[a-z\d]+/i.exec(p) || [''])[0]).map(t => score(t, [nat]))));
      const keys = keyedWords.map(p => Math.max(0, score(layouts.convert(p, 'en', nat), [nat])));
      const sum = list => list.reduce((a, b) => a + b, 0);
      return sum(keys) > sum(marks) ? 0 : marks.filter(x => x >= 3.5).length;
    })();
    const houses = new Map();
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
          const digits = /\d/.test(p) ? /[a-z\d]+/i.exec(p)[0] : '';
          const keyed = digits ? vni(digits, typedVni > 1).map(t => ({ to: p.replace(digits, shape(digits.replace(/\d/g, ''), t)), dir: 'en>ru', z: score(t, [nat]), n: 1, telex: true })).filter(o => o.z >= (typedVni > 1 ? 1.5 : 3.5)) : [];
          const here = keyed.length ? 0 : Math.max(score(p, [nat, 'en']), !misplaced && sentenceLang(text, starts[i]) === nat ? unaccented(p) : 0);
          const options = keyed;
          const a = own(p, v);
          const vowels = typedVni > 0 && keyed.length > 0;
          if (a !== p && !vowels && !awkward(p, a, nat)) options.push({ to: a, dir: 'en>ru', z: score(a, [nat]), n: words(a).length });
          const b = layouts.convert(p, nat, 'en', v);
          if (b !== p && !vowels && !unmade(p, b, v)) options.push({ to: b, dir: 'ru>en', z: score(b, ['en'], words(b).join('') === words(p).join('')), n: words(b).length });
          if (here <= 0) for (const t of telex(words(p).length === 1 ? words(p)[0] : '')) options.push({ to: p.replace(words(p)[0], shape(words(p)[0], t)), dir: 'en>ru', z: score(t, [nat]), n: 1, telex: true });
          if (a !== p && !options.some(o => o.z > 0) && broken(p) && words(a).length === 1 && stem(words(a)[0])) options.push({ to: a, dir: 'en>ru', z: PARAMS.stemZ, n: 1, stem: true });
          const len = letters(p);
          const keeps = o => {
            const lost = len - letters(o.to);
            return o.telex || lost <= 0 || (here <= 0 && lost === 1 && (o.dir === 'en>ru' || o.z > 1) && /[.,;:!?]$/.test(o.to) && /\p{L}$/u.test(p));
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
          const c = own(p, v);
          if (c === p) return false;
          const ws = words(c);
          if (!letters(p) && ODD.test(p) && /^[?!]$/.test(c) && new Set(text.match(ODD_ALL)).size === 1 && (closes(i) || /^\p{Lu}/u.test(parts[i + 2]))) return true;
          if (letters(p) <= 2 && (letters(p) > 0 ? score(p, [nat, 'en']) <= 0 : ODD.test(p)) && ws.length === 1 && letters(c) > letters(p) && z(nat, ws[0]) >= PARAMS.loneZipf) return true;
          if (v !== layouts.variants()[0] && c.slice(0, -1) === p.slice(0, -1) && !/[\p{L}\p{M}]$/u.test(c) && !(/[.!?]$/.test(c) && (closes(i) || /^\p{Lu}/u.test(parts[i + 2])))) return false;
          if (paired(p, v, text)) return false;
          if (/^[=+]/.test(p) && /^[¿¡]/.test(c) && !(c[0] === '¡' ? /!/ : /[_?]/).test(parts.slice(i).join(''))) return false;
          return ODD.test(p) && !ODD.test(c) && TOKEN.test(c) && letters(p) > 0 && score(c, [nat]) > 0;
        });
        const moved = parts.map((p, i) => (usable(p, i) ? own(p, v) : p)).join('');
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
            const mark = /^[^\p{Ll}\s]$/u.test(p) && /^[?!:;]$/.test(c) && (closes(i) || /^[\p{Lu}«"]/u.test(parts[i + 2]));
            if (/^\d+$/.test(p) && !digit && !mark) return;
            const same = words(c).join(' ') === words(p).join(' ');
            const joined = !same && words(p).length > words(c).length && words(c).join('').replace(/['’]/g, '') === words(p).join('') && score(c, [to]) > 0;
            const lone = !same && !words(p).length && words(c).length === 1 && z(to, words(c)[0]) >= PARAMS.loneZipf && !(pair.latinOnly() && /^["'“”]/.test(p));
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
      let line = 0;
      if (mode === 'auto' && !typedVni) {
        for (let from = 0; from < parts.length;) {
          let to = from;
          while (to < parts.length && !(to % 2 === 1 && /\n/.test(parts[to]))) to++;
          if (!houses.has(from)) houses.set(from, household(parts, from, to, usable));
          const ways = ['en>ru', 'ru>en'].map(dir => ({ dir, ...lineOf(parts, from, to, dir, v, usable, houses.get(from), closes) })).sort((x, y) => (y.sum >= PARAMS.lineSure) - (x.sum >= PARAMS.lineSure) || y.full - x.full);
          const way = ways[0];
          if (way.sum >= PARAMS.lineSure) {
            line += way.full;
            for (const t of way.list) {
              if (t.gain <= -PARAMS.lineKeep || undotted(parts[t.i], t.c) || (t.digits && !(z(nat, words(t.c).join('')) >= (/^0\d/.test(parts[t.i]) ? 5.5 : PARAMS.digitWord))) || out[t.i] === t.c) continue;
              if (out[t.i] === parts[t.i]) stats[way.dir]++;
              out[t.i] = t.c;
            }
          }
          from = to + 1;
        }
      }
      const sense = layouts.variants().length > 1 ? out.reduce((sum, p, i) => (p === parts[i] || words(p).join(' ') === words(parts[i]).join(' ') ? sum : sum + Math.max(0, score(p, [nat, 'en']))), 0) : 0;
      const res = { out: out.join(''), stats, variant: v, rank: [line, gain, extra, sense] };
      const at = best ? res.rank.findIndex((x, i) => Math.abs(x - best.rank[i]) > 1e-9) : 0;
      if (!best || (at >= 0 && res.rank[at] > best.rank[at])) best = res;
    }
    const dir = best.stats['ru>en'] > best.stats['en>ru'] ? 'ru>en' : mode === 'ru>en' ? 'ru>en' : 'en>ru';
    return { out: best.out, changed: best.out !== text, dir, stats: best.stats, segs: [], variant: best.variant };
  }

  const spans = { text: null, code: null, last: null, seen: new Map() };

  function sentenceLang(text, at) {
    if (spans.text !== text || spans.code !== N()) Object.assign(spans, { text, code: N(), last: null, seen: new Map() });
    const last = spans.last;
    if (last && at >= last.from && at < last.end) return last.lang;
    let from = at + 1;
    while (from > 0 && !'.!?\n'.includes(text[from - 1] || ' ')) from--;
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

  function dressed(w, zw) {
    if (valid(N(), w)) return null;
    const opts = accentOptions(w).filter(o => adds(w, o[0]));
    return opts.length && opts[0][1] - zw >= PARAMS.accentPick ? opts[0] : null;
  }

  function adds(orig, cand) {
    if (cand === 'acestă') return false;
    if (/^[\x00-\x7f]*$/.test(orig)) return true;
    const a = [...orig];
    const b = [...cand];
    const t = tables()[0];
    return a.length === b.length && a.every((ch, i) => ch === b[i] || ch === t.get(b[i]));
  }

  const CLIPPED = new Set('po mo be di da va fa sta to te ve ca pie vo de co su pe a i que quie se me ma fe die tra so nu ste sti sto no vie to bono ho o'.split(' '));
  const TICKS = { a: 'à', e: 'éè', i: 'ì', o: 'ò', u: 'ù' };

  function tickAccents(text, changes) {
    const spans = [];
    if (!/['’]/.test(text)) return spans;
    for (const m of text.matchAll(/(?<![\p{L}\p{M}\p{N}'’])((?:\p{L}+['’])?)(\p{L}*[aeiou])['’](?![\p{L}\p{M}\p{N}])/giu)) {
      const word = m[2].toLowerCase();
      if (CLIPPED.has(word)) continue;
      const before = text.slice(Math.max(0, m.index - 80), m.index);
      if (/(?<!\p{L})['‘]$/u.test(before) || (before.match(/(?<!\p{L})['‘](?=\p{L})/gu) || []).length > (before.match(/(?<=[\p{L}.,!?])['’](?!\p{L})/gu) || []).length) continue;
      const fits = word === 'e' ? ['è'] : [...TICKS[word.slice(-1)]].map(c => word.slice(0, -1) + c).filter(w => (z('it', w) >= 2 || valid('it', w)) && z('it', w) >= z('it', word) - 2.5).sort((a, b) => z('it', b) - z('it', a));
      if (!fits.length) continue;
      const at = m.index + m[1].length;
      const from = text.slice(at, at + word.length + 1);
      const to = m[2] === m[2].toUpperCase() && (m[2].length > 1 || m[1] !== m[1].toLowerCase() || !m[1]) && m[2] !== word ? fits[0].toUpperCase() : shape(m[2], fits[0]);
      changes.push({ from, to, index: at, options: [], why: 'пропущены надстрочные знаки' });
      spans.push([m.index, at + from.length]);
    }
    return spans;
  }

  const HAVING = new Set('ai as avons avez ont avais avait avions aviez avaient aurai auras aura aurons aurez auront aurais aurait aurions auriez auraient ayant aient ait eu eut eurent'.split(' '));
  const HAVING_WITH = new Set('pas plus jamais rien bien mal deja toujours aussi egalement ensuite enfin encore tout meme souvent notamment finalement vraiment ainsi beaucoup trop recemment depuis longtemps largement'.split(' '));
  const HAVING_NOUN = new Set('peine honte hate charge force cause place chance prise forme marque garde confiance connaissance conscience aide autre comme presque quelque quelques entre contre grace table terre titre droite gauche partir peu une deux quatre cinq onze douze quinze seize trente cette notre votre leurs plusieurs certaines certains'.split(' '));

  const optional = (word, to) => N() === 'fr' && to.replace(/œ/g, 'oe').replace(/î/g, 'i').replace(/û/g, 'u') === word;

  function afterHas(word, end, before) {
    const group = ctxGroup(word);
    if (!group) return true;
    let sum = 0;
    let fit = 0;
    for (const w of before === 'a' ? ['a'] : ['a', ...HAVING]) {
      const row = group.left.get(w);
      if (!row) continue;
      sum += row.reduce((x, y) => x + y, 0);
      fit += row[group.members.indexOf(end)] || 0;
    }
    return sum < 5 ? before !== 'a' : fit >= sum * 0.97;
  }

  const AUXILIARY = /(?<![\p{L}\p{M}])(?:ai|as|a|avons|avez|ont|avais|avait|avaient|aura|auront|aurait|auraient|ayant|avoir|es|est|sont|sommes|etes|etais|etait|etaient|ete|etre|sera|seront|serait|seraient|soit|soient|fut|furent)(?: \p{L}{2,8})? $/iu;
  const FINITE = /(?<![\p{L}\p{M}])(?:je|tu|il|elle|on|ne|se|me|te|qui|ils|elles|ca|cela|y) $/iu;
  const TO_DO = /(?:.{2}[eé]?er|.{2}ir|oir|dire|lire|crire|faire|ettre|endre|oire|uire|uivre|vivre|erdre|ondre|aitre|aître|etre|être)$/;
  const NOT_TO_DO = new Set('hier fier cher premier dernier entier papier quartier janvier fevrier février hiver super leader soir espoir pouvoir loisir plaisir avenir souvenir particulier'.split(' '));

  function participles(text, changes, picks) {
    if (N() !== 'fr') return;
    const words = [...text.matchAll(/(?<![\p{L}\p{M}])[\p{L}\p{M}]+(?![\p{L}\p{M}])/gu)];
    words.forEach((m, i) => {
      const w = m[0];
      const next = words[i + 1];
      if (w === 'a' && next && next.index === m.index + 2 && TO_DO.test(next[0]) && !NOT_TO_DO.has(next[0]) && (valid('fr', next[0]) || z('fr', next[0]) >= 3 || accentOptions(next[0]).length)) {
        if (!aloof(text, m.index, m.index + 1, 'a') && !changes.some(c => c.index === m.index) && !/['’]$/.test(text.slice(0, m.index)) && sentenceLang(text, m.index) === 'fr') changes.push({ from: 'a', to: 'à', index: m.index, options: [], why: 'пропущены надстрочные знаки' });
        return;
      }
      if (w.length < 4 || w !== w.toLowerCase() || !/e(?:e?s?)$/.test(w) || HAVING_NOUN.has(w) || changes.some(c => c.index === m.index)) return;
      let k = i - 1;
      while (k > 0 && i - k < 3 && HAVING_WITH.has(words[k][0].toLowerCase())) k--;
      const before = k >= 0 ? words[k][0].toLowerCase() : '';
      const end = w.replace(/e(e?s?)$/, 'é$1');
      if (k < 0 || !/^[ \u00a0\p{L}\p{M}]+$/u.test(text.slice(words[k].index, m.index)) || !((HAVING.has(before) || (before === 'a' && k === i - 1)) && afterHas(w, end, before))) return;
      if (!accentOptions(w).some(o => o[0] === end) || sentenceLang(text, m.index) !== 'fr') return;
      changes.push({ from: w, to: end, index: m.index, options: [], why: 'пропущены надстрочные знаки' });
      const pick = picks.findIndex(c => c.index === m.index);
      if (pick >= 0) picks.splice(pick, 1);
    });
  }

  function fuller(lower, to) {
    let k = 0;
    while (k < to.length && to[k] === lower[k]) k++;
    const same = accentOptions(lower).filter(o => o[0].length === to.length && o[0].slice(k) === to.slice(k));
    return same.length ? same[0][0] : to;
  }

  function aloof(text, at, end, lower) {
    if (lower === 'a') return N() === 'fr' && /(?:^|[^\p{L}])(?:il|elle|on|qui|y|ça|ca|cela|personne|rien)[ \u00a0]$/iu.test(text.slice(Math.max(0, at - 10), at));
    if (lower === 'unas') return /^[ \u00a0]\d/.test(text.slice(end, end + 2));
    if (lower === 'aceasta') return !/^[ \u00a0]\p{L}/u.test(text.slice(end, end + 2)) || /^[ \u00a0](?:[iî]n|de|pe|la|cu|din|din?tr-o|este|e|a|va|nu|se|[sș]i|sau|dar|c[aă]|care|am|ai|au|era|s[aă]|o|s-a|nu-i|ar|fiind|pentru|prin|asupra)(?!\p{L})/iu.test(text.slice(end, end + 12));
    if (lower === 'afara') return /(?:^|[^\p{L}])(?:[iî]n|din)[ \u00a0]$/iu.test(text.slice(Math.max(0, at - 5), at)) && !/^(?:[ \u00a0]de(?!\p{L})|[ \u00a0]*[.,!?;:)]|$)/u.test(text.slice(end, end + 5));
    return false;
  }

  function ambiguous(text, changes, picks, proved) {
    const nat = N();
    const marks = tables()[0];
    for (let round = 0; round < 2; round++) {
      let out = '';
      let at = 0;
      for (const c of changes.sort((a, b) => a.index - b.index)) {
        if (c.to.length !== c.from.length) return;
        out += text.slice(at, c.index) + c.to;
        at = c.index + c.from.length;
      }
      out += text.slice(at);
      let more = 0;
      const ways = near.ways(out, nat);
      const limit = way => (proved ? way.bare : way.alone);
      const listed = new Set(ways.filter(way => !way.kind && limit(way) < Infinity).map(way => way.index));
      for (const way of ways) {
        if (!(way.turn >= limit(way)) || strip(way.to, marks) !== strip(way.from, marks) || way.to === strip(way.to, marks) || (way.kind && listed.has(way.index))) continue;
        const w = text.slice(way.index, way.end);
        if (w !== w.toLowerCase() && !opens(text, way.index)) continue;
        const old = changes.findIndex(c => c.index < way.end && way.index < c.index + c.from.length);
        if (w.length !== way.from.length || ending(text, way.index, way.from) || sentenceLang(text, way.index) !== nat || (w === w.toUpperCase() && w.length > 1)) continue;
        if (aloof(text, way.index, way.end, way.from)) continue;
        const best = way.kind ? fuller(way.from, way.to) : way.to;
        const to = shape(w, best);
        if (old >= 0) {
          if (changes[old].index !== way.index || changes[old].from !== w) continue;
          changes.splice(old, 1);
        }
        if (to !== w && adds(w.toLowerCase(), best)) changes.push({ from: w, to, index: way.index, options: [], why: 'пропущены надстрочные знаки' });
        const pick = picks.findIndex(c => c.index === way.index);
        if (pick >= 0) picks.splice(pick, 1);
        more++;
      }
      if (!more) break;
    }
    changes.sort((a, b) => a.index - b.index);
  }

  function settled(text, changes, picks) {
    const open = picks.filter(p => p.options.length > 1 && p.options.slice(0, 2).every(o => o.length === p.from.length));
    if (!open.length || changes.some(c => c.to.length !== c.from.length)) return;
    const chosen = new Map();
    for (const first of [0, 1]) {
      const list = changes.map(c => [c.index, c.to]).concat(open.map(p => [p.index, p.options[first]])).sort((a, b) => a[0] - b[0]);
      let out = '';
      let at = 0;
      for (const [index, to] of list) {
        if (index < at) return;
        out += text.slice(at, index) + to;
        at = index + to.length;
      }
      for (const way of near.ways(out + text.slice(at), N())) {
        const p = open.find(x => x.index === way.index);
        if (!p || p.options[1 - first].toLowerCase() !== way.to || Math.abs(way.turn) < PARAMS.accentTurn) continue;
        const to = p.options[way.turn > 0 ? 1 - first : first];
        if (!chosen.has(p)) chosen.set(p, to);
        else if (chosen.get(p) !== to) chosen.set(p, '');
      }
    }
    for (const [p, to] of chosen) {
      if (!to) continue;
      picks.splice(picks.indexOf(p), 1);
      if (to !== p.from) changes.push({ from: p.from, to, index: p.index, options: p.options.filter(o => o !== to && o !== p.from), why: 'пропущены надстрочные знаки' });
    }
    changes.sort((a, b) => a.index - b.index);
  }

  const LAST_VOWEL = { hu: /^[aeo]$/, cs: /^[aeiouy]$/, sk: /^[aeiouy]$/, pl: /^[ae]$/ };
  const HYPHENLESS = new Set(['cs', 'hu', 'pl', 'de', 'hr', 'sk', 'sl']);
  const GERMAN_PLAIN = /(?:nahe|schwache|starke|warme|kalte|harte|scharfe|arme|lange)[nmrs]?$/;
  const VIDEO = /^videó(?=klip|játék|jatek|felv|konf|kamer|hív|hiv|kárty|karty|megoszt|tár|tar(?!t)|üzen|uzen|csator|anyag|interj|bejegy|rend|riport|vág|vag|szer|műv|muv|biró|bíró|blog|chat|cset|tartal|link|sáv|sav|stream|lejátsz|lejatsz|közvetít|kozvetit)/;

  function twinEnding(nat, lower, to, zipf) {
    if (!LAST_VOWEL[nat] || lower.length !== to.length || zipf >= 3.5) return false;
    let at = lower.length - 1;
    while (at >= 0 && !/[aeiouyáéíóúůýěöőüűąę]/.test(lower[at])) at--;
    return at > 0 && LAST_VOWEL[nat].test(lower[at]) && lower.slice(0, at) === to.slice(0, at) && lower.slice(at + 1) === to.slice(at + 1);
  }

  function plainPart(nat, lower, to) {
    if (nat === 'de' && GERMAN_PLAIN.test(lower)) return true;
    if (nat === 'hu' && ((/^elő/.test(lower) && /^élő/.test(to)) || (/beli/.test(lower) && /béli/.test(to)))) return true;
    if (!COMPOUNDS.has(nat) || lower.length !== to.length || lower.length < 8) return false;
    const solid = w => valid(nat, w) && z(nat, w) >= 3;
    let from = 0;
    while (lower[from] === to[from]) from++;
    let last = lower.length - 1;
    while (lower[last] === to[last]) last--;
    for (let i = Math.min(from, lower.length - 4); i >= 3; i--) if (solid(lower.slice(i))) return true;
    for (let i = Math.max(last + 1, 4); i <= lower.length - 4; i++) if (solid(lower.slice(0, i)) && valid(nat, lower.slice(i))) return true;
    return false;
  }

  function apart(text, start, end, nat, bare) {
    const before = text.slice(Math.max(0, start - 10), start);
    const after = text.slice(end, end + 10);
    if (/[_@#\ufffd\u00ad]$|&[a-z]{2,8};$|\p{L}\*+$/iu.test(before) || /^[_\ufffd\u00ad]|^&[a-z]{2,8};|^\*+\p{L}/iu.test(after)) return true;
    const word = text.slice(start, end);
    if (word.length < 4 && word[0] !== word[0].toLowerCase() && /^ \p{Lu}\p{Ll}/u.test(after) && word !== word.toUpperCase()) return true;
    if (bare) return false;
    if (HYPHENLESS.has(nat) && (/[-\u2010\u2011]$/u.test(before) || /^[-\u2010\u2011]\p{L}/u.test(after)) && !/^-(?:li|e)(?!\p{L})/iu.test(after)) return true;
    const head = nat === 'ro' && /(\p{L}+)[-\u2010\u2011]$/u.exec(before);
    return !!head && z('ro', head[1].toLowerCase()) < z('en', head[1].toLowerCase());
  }

  function address(text, at) {
    let from = at;
    while (from > 0 && at - from < 400 && !/\s/.test(text[from - 1])) from--;
    return /:\/\/|^\(?www\.|^[\p{L}\d-]+(?:\.[\p{L}\d-]+)+\//iu.test(text.slice(from, at + 1));
  }

  function accents(text) {
    const changes = [];
    const picks = [];
    if (!tables().length || pair.get().restore === false) return { out: text, changes, picks };
    if (pair.get().telex) return toneMarks(text);
    const nat = N();
    const { whole, proved, bare } = unmarked(text);
    const ticked = nat === 'it' ? tickAccents(text, changes) : [];
    const sharp = nat === 'de' && !whole && speller.swiss(text);
    WORD_RE.lastIndex = 0;
    let m;
    const re = new RegExp(WORD_RE.source, 'gu');
    while ((m = re.exec(text)) !== null) {
      const head = apostrophed(m[0]);
      const w = m[0].slice(head);
      if (head) m.index += head;
      if (ticked.some(([a, z]) => m.index >= a && m.index < z)) continue;
      if (/^(?:[.@/]|-[\p{L}-]+[.@])[\p{L}\d]/u.test(text.slice(m.index + w.length, m.index + w.length + 40)) || /[\p{L}\d][.@/-]$/u.test(text.slice(Math.max(0, m.index - 2), m.index)) && /(?:[@/]|\p{L}\.)[\p{L}\d-]*$/u.test(text.slice(Math.max(0, m.index - 40), m.index))) continue;
      if (head && w.length < 2) {
        if (!whole && !bare) continue;
        const to = nat === 'it' && /^(?:c|dov|com|cos|quand|n|cos|dov)['’]$/i.test(m[0].slice(0, head)) ? 'è' : nat === 'fr' && /^jusqu['’]$/i.test(m[0].slice(0, head)) ? 'à' : '';
        if (to && strip(to, tables()[0]) === w) changes.push({ from: w, to, index: m.index, options: [], why: 'пропущены надстрочные знаки' });
        continue;
      }
      if (/[[\]{}\\|=^~`<>\d]/.test(text[m.index - 1] || '') || /[[\]{}\\|=^~`\d]/.test(text[m.index + w.length] || '')) continue;
      const lower = w.toLowerCase();
      if (/^\p{Lu}{2,}['’]\p{Ll}/u.test(w) || apart(text, m.index, m.index + w.length, nat, bare)) continue;
      const single = w.length < 2;
      if (single ? !(bare && ctxGroup(strip(lower, tables()[0]))) : w === w.toUpperCase() && w !== lower) continue;
      if (nat === 'fr' && /^etes?$/.test(w) && /(?<!\p{L})vous $/iu.test(text.slice(Math.max(0, m.index - 6), m.index))) {
        changes.push({ from: w, to: 'êtes', index: m.index, options: [], why: 'пропущены надстрочные знаки' });
        continue;
      }
      const verb = nat === 'fr' && /^-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles)(?!\p{L})/iu.test(text.slice(m.index + w.length, m.index + w.length + 9));
      const behind = text.slice(m.index + w.length, m.index + w.length + 14);
      if (nat === 'it' && (/^(?:giu|gen|feb|mar|apr|mag|lug|ago|set|ott|nov|dic)$/.test(lower) && /\d[ \u00a0]$/.test(text.slice(Math.max(0, m.index - 2), m.index)))) continue;
      if (nat === 'ro' && (lower === 'in' && /^ (?:extremis|vitro|vivo|memoriam|situ|corpore|dubio|rem|absentia|natura|folio)(?!\p{L})/iu.test(behind))) continue;
      if (aloof(text, m.index, m.index + w.length, lower)) continue;
      const tail = nat === 'hu' && bare ? accentedEnding(text, m.index, lower) : nat === 'ro' && lower === 'sa' && /^-(?:m[iaă]|[tsșț]i|[ilo]|n[ei]|v[aăi]|l[ei]|te|se|nu)(?!\p{L})/iu.test(behind) ? shape(w, 'să') : '';
      if (tail) {
        changes.push({ from: w, to: tail, index: m.index, options: [], why: 'пропущены надстрочные знаки' });
        continue;
      }
      if (ending(text, m.index, lower) || (!bare && w.length < 5 && /^\.(?:[/),;:]|[ \u00a0]?[\p{Ll}\d])/u.test(text.slice(m.index + w.length, m.index + w.length + 3)))) continue;
      const ways = accentOptions(lower).filter(o => adds(lower, o[0]) && !(verb && /ée?s?$/.test(o[0])) && !(nat === 'hu' && VIDEO.test(o[0])));
      const opts = nat === 'el' ? enclitic(ways, text.slice(m.index + w.length, m.index + w.length + 40)) : nat === 'pt' ? atlantic(ways, text) : sharp ? ways.filter(o => o[0].replace(/ß/g, 'ss') !== lower) : ways;
      if (!opts.length) {
        const joint = bare && COMPOUNDS.has(nat) && speller.ruled(nat, lower) === undefined && bareText(lower) && !valid(nat, lower) && z(nat, lower) === 0 && z('en', lower) === 0 && (w === lower || (nat === 'de' && w.slice(1) === lower.slice(1))) && sentenceLang(text, m.index) === nat ? compounded(lower) : '';
        if (joint) changes.push({ from: w, to: shape(w, joint.replace(VIDEO, 'video')), index: m.index, options: [], why: 'пропущены надстрочные знаки' });
        continue;
      }
      const native = sentenceLang(text, m.index) === nat;
      const told = native && !single ? speller.ruled(nat, lower) : undefined;
      if (told !== undefined) {
        changes.push({ from: w, to: shape(w, told), index: m.index, options: [], why: 'частая ошибка' });
        continue;
      }
      if (head && valid(nat, lower) && !(nat === 'it' && lower === 'eta' && bare)) continue;
      if (!bare && lang.seldom(nat, lower)) continue;
      if (!whole && opts.every(o => optional(lower, o[0]))) continue;
      const sure = !bare && (w === lower || (w.slice(1) === lower.slice(1) && opens(text, m.index) && seldomName(lower))) && neverBare(lower, text, m.index);
      const rare = !bare && !sure && w === lower && seldomBare(lower);
      const ctx = (bare || sure || rare) && native ? ctxChoice(lower, opts, text, m.index, proved) : null;
      const loose = ctx && nat === 'fr' && /ée?s?$/.test(ctx.best) && valid(nat, lower) && !AUXILIARY.test(text.slice(Math.max(0, m.index - 24), m.index));
      if (ctx && ctx.p >= (rare ? 0.998 : loose ? 0.99 : whole || sure ? ctx.sure : Math.max(ctx.sure, PARAMS.ctxHalf)) && !(loose && FINITE.test(text.slice(Math.max(0, m.index - 12), m.index)))) {
        if (ctx.best !== lower && adds(lower, ctx.best) && !(!bare && LAST_VOWEL[nat] && nat !== 'pl' && valid(nat, lower) && twinEnding(nat, lower, ctx.best, 0))) changes.push({ from: w, to: shape(w, ctx.best), index: m.index, options: ctx.ranked.slice(1, 3).map(o => shape(w, o[0])).filter(o => o !== w), why: 'пропущены надстрочные знаки' });
        continue;
      }
      if (single) continue;
      const listed = lang.seldom(nat, lower);
      const known = listed || valid(nat, lower);
      const heard = listed ? 0 : z(nat, lower);
      const begins = opens(text, m.index);
      const usual = w === lower || (w.slice(1) === lower.slice(1) && (nat === 'de' || begins));
      if (!bare && w !== lower && nat !== 'el' && (nat === 'de' ? (opts[0][1] < PARAMS.accentRare + 0.5 && (lower.length < 9 || /er$/.test(lower) || !valid(nat, opts[0][0]))) || (heard > 0 && opts[0][1] - heard < 1.85) || /[aou]e/.test(lower) || lang.properWord('de', lower) : opts[0][1] < (begins ? (seldomName(lower) ? 0 : PARAMS.accentName - 0.5) : PARAMS.accentName))) {
        if (native && opts[0][1] - heard >= PARAMS.accentPick) picks.push({ from: w, index: m.index, options: opts.slice(0, 3).map(o => shape(w, o[0])), why: 'пропущены надстрочные знаки' });
        continue;
      }
      if (!bare && !known && (twinEnding(nat, lower, opts[0][0], opts[0][1]) || plainPart(nat, lower, opts[0][0]) || (/^(?:cs|sk|tr)$/.test(nat) && opts[0][1] === 0) || (nat === 'et' && opts[0][1] < 3))) continue;
      if (bare && nat === 'de' && !known && GERMAN_PLAIN.test(lower) && opts[0][1] === 0) continue;
      const kin = known ? null : ctxGroup(strip(lower, tables()[0]));
      const doubtful = !known && heard < opts[0][1] && (pair.get().restoreInvalid || (usual && lower.length > 3 && !(kin && kin.members.includes(lower)) && valid(nat, opts[0][0]) && heard + (whole || proved ? 0 : 0.5) < opts[0][1]));
      const unheard = known && !listed && usual && (heard === 0 ? opts[0][1] >= (bare ? PARAMS.accentRare : PARAMS.accentName) : (w === lower || nat === 'de' || (seldomName(lower) && !plainName(lower))) && opts[0][1] - heard >= (bare ? PARAMS.accentFix : PARAMS.accentRare + 0.5));
      const zn = doubtful || unheard ? 0 : heard;
      const ze = z('en', lower);
      if (ze >= PARAMS.englishZipf && ze >= zn && !(bare && proved && native && usual && !known && (heard < PARAMS.accentRare && valid(nat, opts[0][0]) ? opts[0][1] > 0 : opts[0][1] - Math.max(ze, heard) >= PARAMS.accentPick))) continue;
      if (ctx) {
        const order = new Map(ctx.ranked.map(([o], i) => [o, i]));
        opts.sort((a, b) => (order.has(a[0]) ? order.get(a[0]) : 99) - (order.has(b[0]) ? order.get(b[0]) : 99));
      }
      if (zn > 0 || (known && !unheard)) {
        const diff = opts[0][1] - zn;
        const named = bare && proved && !usual && w !== lower && !valid(nat, lower);
        if (diff < (named ? PARAMS.accentCaps : PARAMS.accentPick) || (ze >= PARAMS.englishZipf && !(named && diff >= PARAMS.accentPick)) || !native) continue;
        const one = opts.length === 1 || opts[0][1] - opts[1][1] >= (pair.get().accentDominance || PARAMS.accentDominance);
        if (one && zn <= PARAMS.accentKnownMax && diff >= (named ? PARAMS.accentCaps : PARAMS.accentFix) && !valid(nat, lower)) changes.push({ from: w, to: shape(w, opts[0][0]), index: m.index, options: [], why: 'пропущены надстрочные знаки' });
        else picks.push({ from: w, index: m.index, options: opts.slice(0, 3).map(o => shape(w, o[0])), why: 'пропущены надстрочные знаки' });
        continue;
      }
      if (!native) continue;
      const sole = opts.length === 1 || opts[0][1] - opts[1][1] >= (pair.get().accentDominance || PARAMS.accentDominance);
      if (sole && (opts[0][1] > 0 || (nat !== 'az' && usual && opts.length === 1 && valid(nat, opts[0][0])))) changes.push({ from: w, to: shape(w, opts[0][0]), index: m.index, options: opts.slice(1, 3).map(o => shape(w, o[0])), why: 'пропущены надстрочные знаки' });
      else picks.push({ from: w, index: m.index, options: opts.slice(0, 3).map(o => shape(w, o[0])), why: 'пропущены надстрочные знаки' });
    }
    for (let i = changes.length; i--;) if (changes[i].from === changes[i].to) changes.splice(i, 1);
    if (bare) participles(text, changes, picks);
    if (bare && PARAMS.nearBare) ambiguous(text, changes, picks, proved);
    if (bare && PARAMS.nearBare) settled(text, changes, picks);
    dottedI(text, changes, picks);
    questionWords(text, changes, picks);
    if (ticked.length) changes.sort((a, b) => a.index - b.index);
    if (changes.length || picks.length) {
      const spans = speller.phrased(nat, text);
      for (const list of [changes, picks]) {
        for (let i = list.length; i--;) if (address(text, list[i].index) || apart(text, list[i].index, list[i].index + list[i].from.length, nat, bare) || spans.some(([a, z]) => list[i].index < z && a < list[i].index + list[i].from.length)) list.splice(i, 1);
      }
    }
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
    endRe = null;
    startRe = null;
    deadKeys = null;
    weights.clear();
    ctxIndex = null;
    ctxGroups.clear();
    tonesIndex = null;
  }

  return { on, restores, convert, accents, unmarked, stripped, accentZipf, dressed, telex, known, sentenceLang, reset, PARAMS };
})();

const smart = (() => {
  const N = () => pair.native();
  const K = code => (code === 'ru' ? N() : code);
  let variant = '';
  const convert = (text, from, to, v) => layouts.convert(text, K(from), K(to), v === undefined ? variant : v);

  const PARAMS = { kappa: 1.5, tau: 2.25, rho: 12.0, bias: 3.0, resid: 0.3, noLetters: 10.0, validZipf: 2.5, quoteOov: 4.0, tailPenalty: 0.5, tailMargin: 4, acronymZipf: 3.0, typoZipf: 3.0, slipZipf: 4.0, mixedZipf: 3.0, digitWordZipf: 7.0, accentLoss: 0.5, translitOov: 20, soberRun: 2, soberZipf: 2.5, oddLetters: -4.6, heldZipf: 4, seldomBonus: 3, weigh: { prior: 4.1, first: 2.5, split: 2.5, oovNative: -3.9, oovLatin: -7, tech: 1.5, title: 3, mixed: 6, caps: 2.7, shift: 2.4, digits: 8, unit: 4, unknown: 4 }, judge: { initials: -11, prior: 5.2, first: 2.8, jump: 0.7, again: 2.6, stay: 2, phrase: 3.9, english: 1.9, lone: 0.35, next: 0.55, oovEn: -3.95, oovIso: -7.8, unknown: 3, tech: 2.2, flag: 8, tiny: 3.85, floor: -99, capsLone: 1.2, leave: 2.8, wrong: 0.4, letter: 4, anyLat: -12, eachLat: 2.95, anyNat: -15.2, eachNat: 3.15, slash: 2.2, point: 6.1, bare: 3.5, reply: 2.3, camel: 10, single: 0.8, code: 3.7 } };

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
  const ORPHAN = /(?:^|[^\p{L}\p{M}])\p{M}/u;

  let natWords = null;
  const nativeWords = () => natWords || (natWords = N() === 'ru' ? /[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)*/g : new RegExp(`[${NAT()}]+(?:-[${NAT()}]+)*`, 'g'));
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
    if (N() === 'ko' && ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x3131 && c <= 0x3163))) return 'ru';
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

  function zigzag(tok) {
    const pieces = tok.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) || [];
    if (pieces.some(w => w.length > 2 && lang.zipf('en', w.toLowerCase()) >= 3)) return false;
    const text = convert(tok, 'en', 'ru');
    const own = text.toLowerCase();
    if (!/^[а-яё]{3,}$/.test(own) || lang.zipf('en', tok.toLowerCase())) return false;
    return lang.zipf('ru', own) >= 2.5 || text.match(/[А-ЯЁ]+(?![а-яё])|[А-ЯЁ]?[а-яё]+/g).every(w => lang.zipf('ru', w.toLowerCase()) >= 4);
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
    let fixed = N() === 'ko' && typed === 'en' && KEPT_CAPS.test(tok) && (/[a-z]/.test(tok) || tok.length < 7);
    if (N() === 'ko' && typed === 'ru' && !/[\u3131-\u3163]/.test(tok) && !(convert(tok, 'ru', 'en').match(/[A-Za-z]+/g) || []).some(w => lang.zipf('en', w.toLowerCase()) >= PARAMS.validZipf)) fixed = true;
    if (typed === 'en' && N() !== 'ru' && !digitLetters() && (pair.script(N()) === 'Cyrillic' ? /[A-Za-z]\d|\d[A-Za-z]/ : /[A-Z]\d|\d[A-Za-z]/).test(tok)) fixed = true;
    if (typed === 'ru' && N() !== 'ru' && N() !== 'uk' && insideJoiner().test(tok)) fixed = true;
    if (typed === 'en' && !fixed && /^[A-Z]{2,6}-\d{1,4}[.,;:!?)]*$/.test(tok) && !lang.isWord(N(), convert(tok.replace(/[^A-Za-z]/g, ''), 'en', 'ru').toLowerCase())) fixed = true;
    if (typed === 'en' && !fixed && /^[("«]*[A-Z]{1,3}&[A-Z]{1,3}[)"».,:;!?]*$/.test(tok) && !/\p{L}/u.test(convert('&', 'en', 'ru'))) fixed = true;
    if (typed === 'en' && !fixed) {
      for (const re of FIXED_RES) {
        if (CAMEL_RES.includes(re) && shiftLetters()) continue;
        if (re.test(tok)) { fixed = !(CAMEL_RES.includes(re) && N() === 'ru' && zigzag(tok)); break; }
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
    const rare = real === 'en' && lang.seldom('en', word.toLowerCase());
    return { lp: lang.logProb(real, word, rare ? (converted ? 0 : PARAMS.seldomBonus) : undefined), hit: !(rare && converted) && lang.isWord(real, word) };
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
    const held = target === 'en' && !converted && /^'([A-Za-z]+)'[.,;:!?)]*$/.exec(text);
    if (target === 'en' && /^[,.;'[\]][A-Za-z]/.test(text) && !(held && lang.zipf('en', held[1].toLowerCase()) >= PARAMS.heldZipf)) sum -= PARAMS.rho;
    if (text.length > 1 && (text[0] === '/' || text[text.length - 1] === '/')) sum -= PARAMS.rho / 2;
    if (converted && N() !== 'ru') {
      const bad = target === 'en'
        ? text.match(/(?<=[A-Za-z])"(?=[A-Za-z])|'(?![A-Za-z]*$)|(?<![A-Za-z])'(?=[A-Za-z])|[A-Za-z]{2}\.[A-Za-z]{2}|[A-Za-z][,;][A-Za-z]|(?<=[A-Za-z])\d|\d(?=[A-Za-z])/g)
        : text.match(/(?<=\p{L})[?!:;"](?=\p{L})/gu);
      if (bad) sum -= PARAMS.rho * bad.length;
      if (N() !== 'uk' && !/[\p{L}\p{M}]/u.test(text)) sum -= PARAMS.rho;
      if (target !== 'en' && ORPHAN.test(text)) sum -= PARAMS.rho;
      if (target !== 'en' && N() === 'ko') for (const w of text.match(/[\u3131-\u3163\uac00-\ud7a3]+/g) || []) if (/[\u3131-\u3163]/.test(w) && !lang.isWord('ko', w)) sum -= PARAMS.rho;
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
    const pen = PARAMS.kappa + (!ru.hit && !en.hit && typed === 'en' && translit.word(tok) ? PARAMS.translitOov : 0);
    const out = { ru: ru.sum, en: en.sum };
    out[convTarget] -= pen;
    if (typed === 'ru' && ((/[A-Za-z]/.test(en.text || '') && /[^\P{L}A-Za-z]/u.test(en.text || '')) || (!en.hit && /(\p{L})\1\1/iu.test(tok) && !/^www\./i.test(en.text)))) out.en -= PARAMS.rho;
    return { em: out, text: { ru: ru.text, en: en.text }, variant: { ru: ru.variant || '', en: en.variant || '' }, hit: { ru: ru.hit, en: en.hit } };
  }

  function letterlessFlip(tok, beside) {
    const flipped = convert(tok, 'en', 'ru');
    const parts = flipped.match(PART_RE.ru);
    if (!parts || !parts.some(p => p.length >= 2 && lang.isWord(N(), p)) || (!beside && new Set(parts.join('')).size < 2)) return false;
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

  const KEPT_CAPS = /[YUIASDFGHJKLZXCVBNM]/;

  function mixedWide(tok) {
    const natRe = new RegExp(`[${NAT()}]`);
    if (!/[A-Za-z]/.test(tok) || !natRe.test(tok) || (N() === 'ko' && KEPT_CAPS.test(tok))) return null;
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
    const edge = /^([«“„(*]*|")([^«“„(*].*?)([»”“)*]*|")$/su.exec(tok);
    if (edge && (edge[1] || edge[3]) && ((edge[1] === '"') === (edge[3] === '"') || (tok.match(natAll()) || []).length * 2 > (tok.match(/\p{L}/gu) || []).length) && /[\p{L}\d.,!?;:]$/u.test(edge[2])) {
      const inner = mixedFix(edge[2]);
      return inner && edge[1] + inner + edge[3];
    }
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

  const LN = Math.log(10);
  const SHORTENED = /^[(«"]*(?:т\.(?:е|д|п|к|н|о|ч)|и\.о|н\.э|з\.ы|п\.с|б\.у|к\.[мт]\.?н|пы\.сы)\.?[,:;)»"]*$/i;
  const EYES = /^[оО0][._]?[оО0]$|^[тТ][._][тТ]$/;
  const POLITE = /^(?:вы|вас|вам|вами|ваш|ваша|ваше|ваши|вашего|вашей|вашему|вашим|ваших|вашу)$/;
  const SMILEY = /^[(\[]*(?:[:;=xX8][-'^o]?[dDpPoO03sSzZ)(*|\\\/]+|[oO0][._]?[oO0]|\\[mM]\/|[xX][xX]*[dD]+)[)\]]*[.,!?]*$/;
  const CODE = /^[(«"]*(?:[cCfF](?:#|\+\+\d*)|\([cC]\)|&[a-z]+;|\$[A-Za-z_]\w*)[)\]»".,!?:;]*$/;
  const KEY_COST = { ',': 4, ';': 5, "'": 2, '[': 7, ']': 7, '{': 7, '}': 7, '`': 7, '<': 5, '>': 5, ':': 2, '.': 1, '~': 2, '^': 2, '&': 2, $: 1 };
  const KEY_LEAD = { ',': 5, ';': 6, "'": 2.5, '[': 6, ']': 8, '{': 6, '}': 8, '`': 6, '<': 7, '>': 6, ':': 4, '.': 3, '~': 4, '^': 4, '&': 4, $: 2 };
  const KEY_TAIL = { ';': 3, "'": 2, '[': 7, ']': 5, '{': 7, '}': 5, '`': 5, '<': 7, '>': 5, ':': 0.5, '~': 4 };
  const KEY_PAIR = { '[': ']', '{': '}', '`': '`', '<': '>', "'": "'" };
  const loud = w => w.length >= 2 && w === w.toUpperCase() && w !== w.toLowerCase();

  function spelled(w) {
    const corpus = lang.corpus();
    let z = lang.zipf(N(), w);
    if (!z && [...w].length > 1) {
      if (lang.validWord(N(), w)) z = 1.5;
      const n = corpus && (w.length < 6 || w.includes('-') || lang.letters(N(), w) > PARAMS.oddLetters * w.length) ? corpus.count(w.replace(/ё/g, 'е')) : 0;
      if (n >= 3) z = Math.max(z, Math.log10(n) + 1);
    }
    return z;
  }

  function nativeOdds(text, tok, quiet, start) {
    const W = PARAMS.weigh;
    const words = text.match(nativeWords()) || [];
    if (!words.length) return -20;
    const capitals = lang.table(`caps_${N()}.txt`);
    const one = (word, first) => {
      const w = word.toLowerCase();
      const size = [...w].length;
      let z = spelled(w);
      if (!z && /(\p{L})\1\1/u.test(w)) z = Math.max(0, spelled(w.replace(/(\p{L})\1{2,}/gu, '$1')) - 1.5, spelled(w.replace(/(\p{L})\1{2,}/gu, '$1$1')) - 1.5);
      if (quiet && loud(word)) return capitals.has(w) ? LN * (capitals.get(w) - 9) : z ? LN * (z - W.caps - 9) : W.oovNative + lang.letters(N(), w) - 3;
      let lp = z ? LN * (z - 9) : size === 1 ? -16 : W.oovNative + lang.letters(N(), w) - (size <= 5 ? W.unknown : W.unknown / 2);
      if (first && quiet && !start && size === 1 && word !== w) lp -= 3;
      if (/\p{Ll}\p{Lu}/u.test(word)) lp -= W.mixed;
      else if (first && !start && /^\p{Lu}/u.test(word) && !(z && speller.isName(w)) && !POLITE.test(w)) lp -= W.title;
      return lp;
    };
    let sum = 0;
    if (/[=_$\\/|<>(){}#+]/.test(tok.replace(/^[(]+|[)\\/]+$/g, '')) && /\p{L}[^\p{L}\p{M}\s-]+\p{L}/u.test(text) && !words.every(w => w.length > 1 && spelled(w.toLowerCase()) > 0)) sum -= 8;
    if (/^[;:!?%]\p{L}/u.test(text)) sum -= 6;
    if (ORPHAN.test(text)) sum -= PARAMS.rho;
    for (const word of words) {
      const whole = one(word, true);
      const pieces = word.split('-').filter(Boolean);
      sum += pieces.length > 1 ? Math.max(whole, pieces.reduce((s, p, i) => s + one(p, i === 0), -3)) : whole;
    }
    const odd = text.match(ODD_RE);
    return odd ? sum - 6 * odd.length : sum;
  }

  const latinWords = tok => tok.match(digitLetters() ? /[A-Za-z\d]*[A-Za-z][A-Za-z\d]*/g : PART_RE.en) || [];
  const latinZipf = w => Math.max(lang.table('latin_en.txt').get(w) || 0, w.length === 1 ? 3 : lang.seldom('en', w.toLowerCase()) ? 0 : lang.zipf('en', w) - PARAMS.weigh.shift);

  function latinOdds(tok, quiet, start, rest) {
    const W = PARAMS.weigh;
    let sum = 0;
    for (const word of latinWords(tok)) {
      const w = word.length > 1 ? word.toLowerCase() : word;
      const z = latinZipf(w);
      if (z > 0) sum += LN * (z - 9);
      else if (/\d/.test(w)) sum -= 8 + 3 * w.length;
      else sum += w.length <= 3 ? -17 - w.length : Math.max(W.oovLatin + lang.letters('en', w), quiet && loud(word) ? -11 - 3 * w.length : -99);
      if (!pair.cased()) sum -= 4 * (word.match(/[a-z][A-Z]/g) || []).length;
      else if (start && /^[A-Z][a-z]{1,2}$/.test(word)) sum -= 2;
    }
    const lead = /^[^A-Za-z0-9]*/.exec(tok)[0];
    const tail = /[^A-Za-z0-9]*$/.exec(tok)[0];
    const core = tok.slice(lead.length, tok.length - tail.length).replace(/[A-Za-z]'[A-Za-z]/g, '');
    for (const ch of lead) if (KEY_COST[ch] && !(KEY_PAIR[ch] && rest.includes(KEY_PAIR[ch]))) sum -= KEY_COST[ch];
    for (const ch of core) if (/[,;'\[\]{}`<>:]/.test(ch)) sum -= ch === ':' ? 1.5 : 3;
    for (const ch of tail) {
      const open = Object.keys(KEY_PAIR).find(k => KEY_PAIR[k] === ch);
      if (/[;'\[\]{}`<>]/.test(ch) && !(open && tok.slice(0, tok.length - tail.length).includes(open))) sum -= ch === ';' ? 1.5 : KEY_COST[ch];
    }
    return sum - (/\^[()DР]+$/.test(tail) ? 6 : /[&^$]$/.test(tail) ? 4 : /^\/+$/.test(tail) ? 3 : 0);
  }

  function digitOdds(tok, text) {
    const W = PARAMS.weigh;
    const seen = lang.table('latin_en.txt');
    const latinWord = (tok.match(/[A-Za-z]+/) || [''])[0].toLowerCase();
    const m = /^[(«"]*\d+(?:[.,-]\d+)?(-?)([А-Яа-яЁё]+)[.,!?:;…)»"]*$/.exec(/^\d+[A-Za-z],$/.test(tok) ? text.replace(/б$/, ',') : text);
    if (m) {
      const w = m[2].toLowerCase();
      const known = UNITS.has(w) || lang.zipf('ru', w) >= Math.max(3, (seen.get(latinWord) || 0) + 1);
      if (m[1] || w.length >= 2) return known && (w.length > 2 || UNITS.has(w) || m[1]) ? W.unit + 2 : -W.digits;
      if ((w === 'р' && /h/.test(tok)) || (w === 'к' && /r/.test(tok))) return W.unit + 2;
      return w === 'й' || (w === 'я' && !/^(?:7|00|350|370)z/i.test(tok)) || (w === 'е' && /0t/i.test(tok)) ? W.unit : -W.digits;
    }
    const n = /^[(«"]*([А-Яа-яЁё]{3,})-?\d{1,3}[.,!?:;…)»"]*$/.exec(text);
    return n && lang.zipf('ru', n[1].toLowerCase()) >= 3.5 && !seen.has(latinWord) && !lang.zipf('en', latinWord) ? W.unit : -W.digits;
  }

  function together(a, b) {
    const corpus = lang.corpus();
    if (!corpus || !a || !b || [a, b].some(w => w.length === 1 && !/[абвжикосуяАБВЖИКОСУЯ]/.test(w))) return 0;
    const [x, y] = [a, b].map(w => w.toLowerCase().replace(/ё/g, 'е'));
    const want = corpus.count(x) * corpus.count(y) / corpus.total;
    if (!want) return 0;
    const got = corpus.count(`${x} ${y}`);
    if (got) return Math.max(-2, Math.min(4, Math.log(got / want)));
    return want > 30 ? -2 : want > 3 ? -1 : want > 0.5 ? -0.5 : 0;
  }

  function sober(items, decision, parts) {
    const flips = k => k >= 0 && k < items.length && items[k].typed === 'ru' && decision[items[k].i].target === 'en';
    for (let a = 0; a < items.length; a++) {
      if (!flips(a)) continue;
      let b = a;
      while (flips(b + 1)) b++;
      const text = items.slice(a, b + 1).map(it => decision[it.i].text || convert(parts[it.i], 'ru', 'en')).join(' ');
      const words = latinWords(text).filter(w => w.length > 1).map(w => w.toLowerCase());
      const heard = words.filter(w => latinZipf(w) > 0 || lang.zipf('en', w) >= PARAMS.soberZipf).length;
      const torn = b === a && (text.match(/"/g) || []).length % 2 === 1 && !/"/.test(parts[items[a].i]);
      const beside = items.some((it, k) => (k < a || k > b) && it.typed === 'ru' && decision[it.i].target === 'ru');
      if (words.length > 0 && b - a < PARAMS.soberRun && ((heard === 0 && beside) || torn)) for (let k = a; k <= b; k++) decision[items[k].i] = { typed: 'ru', target: 'ru', text: null };
      a = b;
    }
  }

  function weighLatin(items, decision, parts) {
    const W = PARAMS.weigh;
    const foreign = pair.script(N()) !== 'Cyrillic';
    const dash = !/\p{L}/u.test(convert('-', 'en', 'ru'));
    const at = k => decision[items[k].i].target;
    const native = k => k >= 0 && k < items.length && items[k].typed === 'ru' && at(k) === 'ru';
    const near = (k, j) => k >= 0 && j < items.length && items[j].i === items[k].i + 2;
    const reading = k => (items[k].typed === 'ru' ? parts[items[k].i] : (items[k].text && items[k].text.ru) || convert(parts[items[k].i], 'en', 'ru'));
    const last = k => (/([\p{L}\p{M}]+)[»")]*$/u.exec(reading(k)) || ['', ''])[1];
    const first = k => (/^[«"(]*([\p{L}\p{M}]+)/u.exec(reading(k)) || ['', ''])[1];
    const kept = items.filter((it, k) => at(k) === it.typed);
    const spoken = kept.some(it => latinWords(parts[it.i]).some(w => w.length > 1 && lang.zipf('en', w.toLowerCase()) >= PARAMS.heldZipf));
    if (spoken && items.every((it, k) => it.typed === 'en' && (at(k) === 'en' || /^[^A-Za-z]*[A-Za-z][^A-Za-z]*$/.test(parts[it.i])))) {
      for (const it of items) if (decision[it.i].target === 'ru') decision[it.i] = { typed: 'en', target: 'en', text: null };
      return;
    }
    for (let a = 0; a < items.length; a++) {
      if (items[a].typed !== 'en') continue;
      let b = a;
      while (b + 1 < items.length && items[b + 1].typed === 'en') b++;
      const from = a;
      a = b;
      const alone = !native(from - 1) && !native(b + 1);
      if ((alone && b - from > 2) || !items.slice(from, b + 1).some((it, x) => at(from + x) === 'ru')) continue;
      const quiet = !alone && ![[from - 1, from - 2], [b + 1, b + 2]].some(side => {
        const words = side.filter(native).map(k => parts[items[k].i].replace(/[^\p{L}]/gu, '')).filter(w => w.length >= 3);
        return words.length > 0 && words.every(loud);
      });
      const tech = items.some((it, k) => (k < from || k > b) && it.typed === 'en' && at(k) === 'en') ? W.tech : 0;
      const gain = [];
      for (let k = from; k <= b; k++) {
        const i = items[k].i;
        const tok = parts[i];
        const text = reading(k);
        let j = i - 1;
        while (j >= 0 && !/\S/.test(parts[j])) j--;
        const before = j < 0 ? '' : k > from && items[k - 1].i === j ? reading(k - 1) : parts[j];
        const start = j < 0 || /[.!?…:;]["»)]*$|^[-–—*•]$|[:;][()]+$/.test(before) || MENTION.test(before) || /\n/.test(parts[i - 1] || '');
        let g;
        if (CODE.test(tok) || SMILEY.test(tok)) g = -20;
        else if ((foreign || alone) && !latinWords(tok).every(w => (w.length > 1 ? latinZipf(w.toLowerCase()) > 0 : !alone) || (!alone && loud(w) && w.length < 6 && !pair.cased()))) g = 40;
        else {
          g = nativeOdds(text, tok, quiet, start) - latinOdds(tok, quiet, start, tok.slice(1) + parts.slice(i + 1, i + 12).join('')) - tech;
          if (dash && (/^-[a-z]{1,3}$/.test(tok) || (/^-[A-Za-z]{1,3}$/.test(tok) && !start))) g -= 6;
          if (/^[A-Za-z]{2,}:$/.test(tok) && /^\d/.test(parts[i + 2] || '') && lang.zipf('en', tok.slice(0, -1).toLowerCase()) >= PARAMS.heldZipf) g -= W.digits;
        }
        gain.push([g, alone && k === from ? 0 : j < 0 ? W.first : W.prior]);
      }
      const size = gain.length;
      const flip = [];
      const keep = [];
      gain.forEach(([g, enter], x) => {
        const k = from + x;
        const link = near(k - 1, k) && (x > 0 || native(k - 1)) ? together(last(k - 1), first(k)) : 0;
        const close = x === size - 1 && native(k + 1) && near(k, k + 1) ? together(last(k), first(k + 1)) : 0;
        const on = x ? flip[x - 1][0] + g + link : -Infinity;
        const fresh = (x ? keep[x - 1][0] - enter + g : g - enter) + (x ? 0 : link);
        flip.push([Math.max(on, fresh) + close, on >= fresh]);
        const leave = x ? flip[x - 1][0] - W.split : -Infinity;
        keep.push(x ? [Math.max(keep[x - 1][0], leave), leave > keep[x - 1][0]] : [0, false]);
      });
      let turned = flip[size - 1][0] > keep[size - 1][0];
      for (let x = size - 1; x >= 0; x--) {
        const it = items[from + x];
        const cur = decision[it.i];
        const text = reading(from + x);
        if (!turned && cur.target === 'ru') decision[it.i] = { typed: 'en', target: 'en', text: null };
        else if (turned && !alone && cur.target === 'en' && /^[«"(]*[\p{L}\p{M}]+(?:-[\p{L}\p{M}]+)*[.,!?:;…)»"]*$/u.test(text) && spelled((text.match(nativeWords()) || [''])[0].toLowerCase()) >= 2.5) decision[it.i] = { typed: 'en', target: 'ru', text, variant: it.variant ? it.variant.ru : undefined };
        turned = (turned ? flip : keep)[x][1];
      }
    }
  }

  const judge = (() => {
    const J = PARAMS.judge;
    const W = PARAMS.weigh;
    const OWN = 0;
    const ALONE = 1;
    const FIRST = 2;
    const NEXT = 3;
    const FUNCTION = new Set('of the to and is in at for with from by an be as or if on that this was were are its his her their our your my he she we they it us me him them'.split(' '));
    const REPLIES = new Set('щас счас сейчас yw jk jw afk gj hbu hbd kk tyt nbd wfh brb bbl ttyl ik idk idc ikr imo imho fyi tbh smh nvm nm wb wth stfu gn gm pls plz ya yup yea hru wyd wbu lmk btw asap rip irl ily xoxo hmu ffs fml ngl iirc afaik sup yo hey hiya yay nah meh bruh bro dude gz gratz congrats wp ggwp ez glhf sry cya obv prob def lmao lmfao rofl np ty tyvm да нет не что ок окей оке ладно ага угу хз я круто пон понял понятно почему зачем пока ура привет приветик прив пр ку хай спасибо спс пасиба конечно согл согласен здравствуйте дарова здарова даров давай где когда куда кто кого чего чо чё че шо ой ох эх ах ух ого вау неа норм нормально хорошо жиза бывает жаль жалко зря прикольно ну мда фу уф хм лол кайф капец блин блять бля пиздец жесть точно возможно очень наверное уже пожалуйста помогите молодец удачи мяу ес йес тоже мне как какой это вот класс отлично ясно просто никак никогда нельзя можно есть надо готово стоп yes no ok okay hi hey hello bye thanks thank thx please sorry what why who where when how wow yeah yep nope nah cool nice good great sure stop help test lol omg wtf fuck shit damn oh ah ha haha hmm huh hm oops ouch really never maybe done wait go me you fine right true false agree welcome congrats love boring gg gl'.split(' '));
    const ORDINAL = /^(?:й|я|е|ю|м|х|го|му|ом|ем|ой|ей|ый|ий|ая|яя|ое|ее|ые|ие|ых|их|ым|им|ую|юю|ти|ми|ого|ому|тых|тые)$/;
    const SMILE = /^[:;=]['’-]?[ЗзРрДдОоСсХхЪъЮюЛл)(|\/]+$/;
    const FILE = 'com|org|net|ru|io|dev|me|info|edu|gov|uk|js|ts|py|txt|md|html?|php|exe|json|xml|css|c|h|cpp|sh|bat|dll|so|jar|apk|iso|docx?|pdf|zip|rar|png|jpe?g|gif|mp[34]|avi|mkv|env|gitignore|htaccess|bashrc';
    const DOMAIN = new RegExp(`[A-Za-z]{2,}\\.(?:${FILE})\\b`, 'i');
    const SUFFIX = new RegExp(`^\\.(?:${FILE})\\b`, 'i');
    const KEY_LEAD = { ',': 5, ';': 6, "'": 2.5, '[': 6, ']': 8, '{': 6, '}': 8, '`': 6, '<': 7, '>': 6, ':': 4, '.': 3, '~': 4, '^': 4, '&': 4, $: 2 };
    const KEY_CORE = { ',': 3.5, ';': 3.5, '[': 3.5, ']': 3.5, '{': 3.5, '}': 3.5, ':': 1.5, '`': 6, "'": 5, '<': 5, '>': 4, '~': 4 };
    const KEY_TAIL = { ';': 3, "'": 2, '[': 7, ']': 5, '{': 7, '}': 5, '`': 5, '<': 7, '>': 5, ':': 0.5, '~': 4 };
    const OPENS = Object.fromEntries(Object.entries(KEY_PAIR).map(([a, b]) => [b, a]));

    const bare = t => t.toLowerCase().replace(/[^\p{L}]/gu, '');
    const lower = w => (w.length > 1 ? w.toLowerCase() : w);
    const letters = t => t.replace(/[^А-Яа-яЁё]/g, '');
    const squeeze = w => w.replace(/(.)\1{2,}/giu, '$1$1').replace(/(..)\1{2,}/giu, '$1$1').replace(/(...)\1{2,}/giu, '$1$1');
    const stretched = (w, freq) => (/(\p{L})\1\1/iu.test(w) ? Math.max(0, ...['$1', '$1$1'].map(r => freq(w.replace(/(\p{L})\1{2,}/giu, r)) - 1.5)) : 0);
    const isReply = t => !/^[~[\]{};:'`,.<>].*[A-Za-z]/.test(t) && (REPLIES.has(bare(t)) || REPLIES.has(bare(t).replace(/(.)\1+$/u, '$1')));
    const typedZ = w => lang.table('seen_ru.txt').get(w) || 0;
    const ownZ = w => Math.max(spelled(w), typedZ(w.replace(/ё/g, 'е')));
    const joined = t => (/^[^A-Za-z]*([A-Za-z]+(?:-[A-Za-z]+)+)[^A-Za-z]*$/.exec(t) || ['', ''])[1].toLowerCase();
    const shape = (w, caps) => J.anyLat + (!caps ? 0 : w.length > 1 && w.length < 6 ? 4 : 0.5) - J.eachLat * w.length - 2 * Math.max(0, w.length - 5);

    function aloneZ(w) {
      const z = lang.table('iso_en.txt').get(w);
      if (z !== undefined) return z;
      if (w.length < 2) return 3;
      return w.includes('-') ? 0 : Math.max(0, 0.6 * lang.zipf('en', w) - 1.2);
    }

    const phraseZ = w => Math.max(w.length > 1 ? lang.zipf('en', w) : 'aIi'.includes(w) ? 6 : 4, lang.table('after_en.txt').get(w) || 0);

    let capitalMemo = null;

    function capitalOdds(ch) {
      if (!capitalMemo) {
        capitalMemo = new Map();
        let all = 0;
        for (const w of lang.table('caps_ru.txt').keys()) for (const c of w) {
          capitalMemo.set(c, (capitalMemo.get(c) || 0) + 1);
          all++;
        }
        for (const [c, n] of capitalMemo) capitalMemo.set(c, Math.log(n / all));
      }
      return capitalMemo.get(ch) || -9;
    }

    function ownWord(word, first, quiet, start, typed) {
      const w = word.toLowerCase();
      const raised = word !== w;
      if (w.length === 1) {
        const z = (raised && quiet && !start && typedZ(`${word}-`)) || Math.max(typedZ(word), lang.zipf('ru', w) - (raised ? 1.5 : 0)) || 2.5;
        return LN * (z - 9);
      }
      const z = ownZ(w) || stretched(w, ownZ);
      if (quiet && loud(word)) {
        const capitals = lang.table('caps_ru.txt').get(w);
        const initials = w.length < 6 ? J.initials + [...w].reduce((sum, ch) => sum + capitalOdds(ch), 0) : -99;
        return Math.max(capitals ? LN * (capitals - 9) : -99, z ? LN * (z - (quiet === 2 ? J.capsLone : W.caps) - 9) : Math.max(initials, W.oovNative + lang.letters('ru', w) - 3));
      }
      const lp = z ? LN * (z - 9) : W.oovNative + lang.letters('ru', squeeze(w));
      if (/\p{Ll}\p{Lu}/u.test(word)) return lp - (typed ? 2 : W.mixed);
      if (!first || start || !/^\p{Lu}/u.test(word) || (z && speller.isName(w)) || POLITE.test(w)) return lp;
      return lp - (typed ? 1.5 : W.title);
    }

    function ownText(text, tok, quiet, start) {
      const typed = text === tok;
      if (SHORTENED.test(text)) return -10;
      if (EYES.test(text.replace(/[^А-Яа-яЁё0._]/g, ''))) return -12;
      if (typed && SMILE.test(text)) return -8;
      const words = text.match(nativeWords()) || [];
      if (!words.length) return -20;
      let sum = 0;
      if (!typed) {
        if (/[=_$\\/|<>(){}#+]/.test(tok.replace(/^[(]+|[)\\/]+$/g, '')) && /\p{L}[^\p{L}\p{M}\s-]+\p{L}/u.test(text) && !words.every(w => w.length > 1 && spelled(w.toLowerCase()) > 0)) sum -= 8;
        if (/^[;:!?%]\p{L}/u.test(text)) sum -= 6;
        sum -= 6 * (text.match(ODD_RE) || []).length + 4 * (words.length - 1);
      }
      for (const word of words) {
        const whole = ownWord(word, true, quiet, start, typed);
        const pieces = word.split('-').filter(Boolean);
        sum += pieces.length > 1 ? Math.max(whole, pieces.reduce((s, p, i) => s + ownWord(p, i === 0, quiet, start, typed), -3)) : whole;
      }
      return sum;
    }

    function lostKeys(typed, text) {
      const a = [...typed];
      const b = [...text];
      const end = text.replace(/[^A-Za-z\d]+$/, '').length;
      const begin = /^[^A-Za-z\d]*/.exec(text)[0].length;
      const native = i => /[А-Яа-яЁё]/.test(a[i] || '');
      const once = make => {
        let value;
        return () => (value === undefined ? (value = make()) : value);
      };
      const alone = once(() => b.filter(x => x === '"').length === 1 && loud(letters(typed)));
      const domain = once(() => DOMAIN.test(text));
      const clipped = once(() => {
        const word = (text.match(PART_RE.en) || []).find(w => w.includes("'"));
        return Boolean(word) && lang.zipf('en', word) > 0;
      });
      let cost = 0;
      b.forEach((ch, i) => {
        if (a[i] === ch || /[A-Za-z\d]/.test(ch)) return;
        const tail = i >= end;
        const head = i < begin;
        if (!native(i)) cost += /[\/&^@$|#]/.test(ch) ? 6 : 2;
        else if (ch === '"') cost += alone() ? 8 : tail ? 1.5 : head ? 3 : 8;
        else if (ch === '.' && tail && b[i - 1] === '.') return;
        else if (ch === "'") cost += tail || head ? 4 : clipped() ? 0 : 11;
        else if ((ch === ',' || ch === '.') && tail) cost += 1.5;
        else if (ch === '.' && !head && domain()) cost += 2;
        else cost += (ch === ';' || ch === ':') && tail ? 3 : 11;
      });
      const gone = b.filter((ch, i) => i >= end && native(i) && !(ch === '.' && b[i - 1] === '.')).length;
      return cost + (gone > 2 ? 8 : 0);
    }

    function turnedText(typed, text, freq, oov) {
      if (/^[("]*(?:[A-Za-z]\.){2,}[A-Za-z]?[)",;:!?]*$/.test(text)) return -15;
      if (/^\.{2,}$/.test(text) && freq === phraseZ) return -6;
      const words = text.match(PART_RE.en) || [];
      if (!words.length) return -40;
      let sum = -lostKeys(typed, text);
      const known = joined(text) ? freq(joined(text)) : 0;
      if (known) return sum + LN * (known - 9);
      const camel = words.length === 1 && /[a-z][A-Z]/.test(words[0]) ? words[0].match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) : null;
      if (camel && camel.some(w => w.length > 2) && camel.every(w => w.length < 3 || lang.zipf('en', w.toLowerCase()) >= 3)) return sum - J.camel - 3 * camel.length;
      for (const word of words) {
        const w = lower(word);
        const y = squeeze(w);
        const z = freq(w) || stretched(w, freq);
        if (!freq(w) && /(.)\1{3}/.test(w)) sum -= 5;
        sum += z > 0 ? LN * (z - 9) : y.length < 4 ? oov - 10 - 3 * y.length : oov + lang.letters('en', y);
      }
      return /[^\p{L}\d'-]/u.test(typed.replace(/[^\p{L}]+$/u, '')) ? sum - 4 : sum;
    }

    function latinText(tok, closed, freq, oov) {
      let sum = 0;
      const words = tok.match(PART_RE.en) || [];
      const known = joined(tok) ? freq(joined(tok)) : 0;
      if (known) sum += LN * (known - 9);
      else for (const word of words) {
        const w = lower(word);
        const y = squeeze(w);
        const z = freq(w) || stretched(w, freq);
        sum += Math.max(z > 0 ? LN * (z - 9) : oov + lang.letters('en', y), shape(y, loud(word)));
        if (/^[A-Z][a-z]{1,2}$/.test(word)) sum -= 2;
        if (word.includes("'") && !lang.zipf('en', w)) sum -= 5;
      }
      const lead = /^[^A-Za-z0-9]*/.exec(tok)[0];
      const tail = /[^A-Za-z0-9]*$/.exec(tok)[0];
      const body = tok.slice(0, tok.length - tail.length);
      const once = part => (/^[f[{]+$/i.test(tok) ? part : part.replace(/(.)\1+/g, '$1'));
      for (const ch of once(lead)) if (KEY_LEAD[ch] && !(KEY_PAIR[ch] && closed)) sum -= ch === '.' && SUFFIX.test(tok) ? 0.5 : KEY_LEAD[ch];
      for (const ch of once(body.slice(lead.length).replace(/[A-Za-z]'[A-Za-z]/g, ''))) sum -= KEY_CORE[ch] || 0;
      [...once(tail)].forEach((ch, i, all) => {
        if (KEY_TAIL[ch] && !(OPENS[ch] && (body + all.slice(0, i).join('')).includes(OPENS[ch]))) sum -= KEY_TAIL[ch];
      });
      if (/[,.]/.test(tail) && /[;'\[\]`]/.test(tail) && !/^['\]]?[;,.]+$/.test(tail)) sum -= 8;
      return sum - (/\^[()DР]+$/.test(tail) ? 6 : /[&^$]$/.test(tail) ? 4 : /^\/+$/.test(tail) ? 3 : 0);
    }

    function ownDigits(tok, one, full) {
      const item = /^[(«"]*\d+[).:]+([А-Яа-яЁё]{2,}[.,!?:;…)»"]*)$/.exec(tok);
      if (item) return [ownText(item[1], item[1], 1, true), -40, -40];
      if (/^[(«"]*№?\d+(?:[/-]\d+)*-[А-ЯЁ]{1,4}[).,;:!?»"]*$/.test(tok) && (tok.includes('№') || /-[А-ЯЁ][^А-ЯЁ]*$/.test(tok))) return [0, -40, -40];
      const code = (one.match(/[A-Za-z\d-]+/) || [''])[0].toLowerCase();
      const z = aloneZ(code) || Math.max(0, aloneZ(code.replace(/[^a-z]/g, '')) - 2);
      const w = letters(tok).toLowerCase();
      const plain = /^[($€£#+±~-]*\d[\d.,:\/-]*(?:st|nd|rd|th|s|am|pm|k|m|v|p|[kmgt]b|[kmg]?hz|kg|km|cm|mm|px|pt|fps|min|sec)?[).,;:!?%"]*$/i.test(full);
      const word = /^[(]*\d+-([A-Za-z]{3,})(?:-[A-Za-z]+)*[).,;:!?"]*$/.exec(full);
      const phrase = plain ? -7 : word && lang.zipf('en', word[1].toLowerCase()) > 3 ? -12 : z ? LN * (z - 9) - lostKeys(tok, full) : -30;
      const unit = /^[(«"]*\d+(?:[.,]\d+)?[-–]?[а-яё]{1,4}[).,;:!?»"]*$/i.test(tok) && !/^\d+[бюжэхъ]$/i.test(tok.replace(/[).,;:!?»"]+$/, ''));
      const seen = typedZ((tok.match(/[А-Яа-яЁё\d]+/) || [''])[0].toLowerCase());
      const base = seen || (UNITS.has(w) ? 5 : w.length > 2 ? Math.max(2, spelled(w) - 1) : unit ? 3 : plain ? -2 : 2);
      return [LN * (base - 9), z ? LN * (z - 9) - lostKeys(tok, one) : -30, phrase];
    }

    function latinDigits(tok, text) {
      const m = /^[(«"]*\d+(?:[.,]\d+)?(-?)([A-Za-z]{2,})[.,!?:;…)»"]*$/.exec(tok);
      const own = m && /^[(«"]*\d+(?:[.,]\d+)?-?([а-яё]+)[.,!?:;…)»"]*$/i.exec(text);
      if (own) {
        const w = own[1].toLowerCase();
        if (m[1] && ORDINAL.test(w)) return [W.unit + 2, 0, 0];
        const code = aloneZ((tok.match(/[A-Za-z\d-]+/) || [''])[0].toLowerCase());
        const known = Math.max(code ? LN * (code - 9) : -99, LN * (aloneZ(m[2].toLowerCase()) - 9) - 2, shape(m[2], false));
        const z = spelled(w);
        return [UNITS.has(w) ? -8 : z && w.length > 2 ? LN * (z - 9) - 4 : -30, known, known];
      }
      return [/^\d-[A-Z][.,!?:;)]*$/.test(tok) ? -W.digits : digitOdds(tok, text), 0, 0];
    }

    function readOwn(tok) {
      const m = /^([^\p{L}\d]*)(.*?)([.,!?:;…)»"]*)$/u.exec(tok);
      const dots = /\.*$/.exec(tok)[0];
      const one = m[1] + convert(m[2], 'ru', 'en') + m[3];
      const words = one.match(PART_RE.en) || [];
      return { own: tok, one, full: convert(tok.slice(0, tok.length - dots.length), 'ru', 'en') + dots, many: words.length > 1, strange: !words.some(w => aloneZ(lower(w)) > 0) };
    }

    function readLatin(tok) {
      let own = convert(tok, 'en', 'ru');
      let top = /[A-Za-z].*[,.;']$/.test(tok) ? ownText(own, tok, 1, true) : 0;
      for (const m of top ? [/^(.+)([,.;'])$/.exec(tok), /^(.+?)(\.{2,})$/.exec(tok)] : []) {
        if (!m) continue;
        const cut = convert(m[1], 'en', 'ru') + m[2];
        const value = ownText(cut, m[1], 1, true) - J.point - (/[;']/.test(m[2]) ? 4 : 0);
        if (value <= top) continue;
        top = value;
        own = cut;
      }
      const code = CODE.test(tok) || SMILEY.test(tok) || /^p[.\/]?s[.\/]?$/i.test(tok);
      let less = 0;
      if (/^[-\/][A-Za-z]{1,3}['",;)]*$|^\(?[A-Za-z-]*-\)$|^\(?[a-z]*--/.test(tok)) less += J.flag;
      if (/^[a-z]{1,3}-[a-z][.,;:!?)]*$/i.test(tok) || tok[0] === '+') less += J.code;
      const odd = /[A-Za-z][~@#&]|[~@#]$/.test(tok) && !/^[\w.+-]+@/.test(tok) ? 4 : 0;
      return { own, one: tok, full: tok, many: (tok.match(PART_RE.en) || []).length > 1, strange: !(own.match(nativeWords()) || []).some(w => spelled(w.toLowerCase()) > 0), code, less, odd, letter: /^[«"(]*[A-Za-z][.,!?:;)»"\/]*$/.test(tok), opens: /^[^A-Za-z0-9]*[\[{`<']/.test(tok) };
    }

    const tokens = new Map();

    function read(tok, typed) {
      let t = tokens.get(tok);
      if (t) return t;
      t = typed === 'ru' ? readOwn(tok) : readLatin(tok);
      const w = tok.replace(/[^\p{L}]/gu, '');
      t.loud = w.length < 3 ? 0 : loud(w) ? 1 : -1;
      t.digits = /\d/.test(tok);
      t.head = (/^[«"(]*([А-Яа-яЁё]+)/.exec(t.own) || ['', ''])[1];
      t.tail = (/([А-Яа-яЁё]+)[»")]*$/.exec(t.own) || ['', ''])[1];
      t.unit = t.own.replace(/[.,!?:;…)»"]+$/, '').toLowerCase();
      t.odds = {};
      if (tokens.size > 50000) tokens.clear();
      tokens.set(tok, t);
      return t;
    }

    function odds(tok, typed, quiet, start, single, closed) {
      const t = read(tok, typed);
      const key = quiet * 8 + (start ? 4 : 0) + (single ? 2 : 0) + (closed ? 1 : 0);
      if (t.odds[key]) return t.odds[key];
      const reply = text => (single && isReply(text) ? J.reply : 0);
      const size = squeeze(letters(t.own)).length;
      const own = ownText(t.own, tok, quiet, start);
      let result;
      if (t.digits) result = typed === 'ru' ? ownDigits(tok, t.one, t.full) : latinDigits(tok, t.own);
      else if (typed === 'ru') {
        const less = size === 1 && !/[ФфШш]/.test(tok) ? J.letter : 0;
        const phrase = turnedText(tok, t.full, phraseZ, J.oovEn) - less;
        const alone = turnedText(tok, single ? t.full : t.one, aloneZ, J.oovIso) - less;
        result = [Math.max(own, J.anyNat - J.eachNat * size - 1.5 * Math.max(0, size - 5)) + reply(tok), t.many ? Math.max(alone, phrase - J.phrase) : alone, phrase - (single && FUNCTION.has(bare(t.full)) ? J.bare : 0) + reply(t.full)];
      } else {
        const known = f => w => { const z = f(w); return z < 3 && w.length > 2 && translit.word(w) ? 3 : z; };
        const less = t.odd + (single && /[A-Za-z]\/$/.test(tok) ? J.slash : 0);
        const phrase = Math.max(J.floor, latinText(tok, closed, known(phraseZ), J.oovEn)) - less;
        const alone = Math.max(J.floor, latinText(tok, closed, known(aloneZ), W.oovLatin)) - less;
        result = [Math.max(own, J.anyNat - J.eachNat * size - 4) + reply(t.own), t.many ? Math.max(alone, phrase - J.phrase) : alone, phrase + reply(tok)];
      }
      t.odds[key] = result;
      return result;
    }

    const STOP = /[.!?…:;]["»)]*$/;
    const BREAK = /[.!?…:;,)»"]$/;
    const SIGN = /^(?:[=+*\/<>^|&%~]+|[-=~]+>|<[-=~]+)=?$/;

    function weigh(items, parts, typed, info) {
      const n = items.length;
      const single = n === 1;
      const all = typed.join('').replace(/[^\p{L}]/gu, '');
      const shouting = all.length > 3 && all.replace(/[^\p{Lu}]/gu, '').length > all.length * 0.5;
      const shy = new Array(n).fill(false);
      for (let a = 0; a < n; a++) {
        if (items[a].typed !== 'en') continue;
        let b = a;
        while (b + 1 < n && items[b + 1].typed === 'en') b++;
        if (b - a + 1 < n && info.slice(a, b + 1).every(t => t.letter)) shy.fill(true, a, b + 1);
        a = b;
      }
      const formula = items.some((it, k) => it.typed === 'en' && !shy[k]) || shy.filter(Boolean).length > 1 || /[=*^+<>|{}]/.test(parts.join(''));
      const loudSide = (...side) => { const seen = side.filter(x => x >= 0 && x < n && info[x].loud).map(x => info[x].loud); return seen.length > 0 && seen.every(x => x > 0); };
      const cap = k => k >= 0 && k < n && /^[A-Z]$/.test(typed[k]);
      const list = [];
      const strange = [];
      for (let k = 0; k < n; k++) {
        const t = info[k];
        const tok = typed[k];
        if (k > 0 && tok === typed[k - 1]) {
          const last = list[k - 1];
          list.push(Math.abs(Math.max(last[1], items[k].typed === 'en' ? -Infinity : last[2]) - last[0]) < 8 ? [-10, -10, -10] : last);
          strange.push(strange[k - 1]);
          continue;
        }
        const i = items[k].i;
        const quiet = shouting || loudSide(k - 1, k - 2) || loudSide(k + 1, k + 2) ? 0 : single ? 2 : 1;
        let j = i - 1;
        while (j >= 0 && !/\S/.test(parts[j])) j--;
        const before = j < 0 ? '' : parts[j];
        const fresh = j < 0 || STOP.test(before) || MENTION.test(before) || (k > 0 && items[k - 1].i === j && STOP.test(info[k - 1].own)) || parts[i - 1].includes('\n');
        const start = fresh || /^[-–—*•]$/.test(before);
        const counted = /^\d/.test(parts[i + 2] || '');
        const short = counted && /^(?:ст|стр|рис|гл|п|см|пп|кв|табл|ч|т|д)\.$/i.test(t.own);
        strange.push(t.strange && !t.digits && !t.code);
        if (t.code && !short) {
          list.push([-60, -5, -5]);
          continue;
        }
        const closed = t.opens ? (tok.slice(1) + parts.slice(i + 1, i + 12).join('')).includes(KEY_PAIR[/[\[{`<']/.exec(tok)[0]]) : false;
        const [own, alone, phrase] = odds(tok, items[k].typed, quiet, start, single, closed);
        let g = own;
        if (!t.digits) {
          if (/^\(?[\d.,-]*\d$/.test(parts[i - 2] || '')) {
            if (/^(?:[acdikmvxp]|mb|gb|kb)$/i.test(tok)) g -= J.code;
            else if (UNITS.has(t.unit)) g += W.unit + (t.unit.length === 1 ? 4 : 0);
          }
          if (short) g += W.unit;
          if ((/^[тТ]\.$/.test(t.own) && k + 1 < n && /^[депкн]\.[,;:)]?$/.test(info[k + 1].own)) || (/^[депкн]\.[,;:)]?$/.test(t.own) && k > 0 && /^[тТ]\.$/.test(info[k - 1].own))) g += 6;
          if (k > 0 && i === items[k - 1].i + 2 && slipped(info[k - 1].own, t.own)) g = Math.max(g, -10);
          if (items[k].typed === 'en') {
            g -= short ? 0 : t.less;
            if (/^(?:lt|gt|nbsp|amp|quot);$/.test(tok) && parts[i - 2] === '&') g -= J.flag;
            if (shy[k] && tok !== 'c') g -= (formula ? J.tiny : J.single) / (fresh ? 2 : 1);
            if (!shouting && cap(k) && (cap(k - 1) || cap(k + 1))) g -= J.code;
            if (tok === 'N' && counted) g -= J.flag;
            if (SIGN.test(parts[i - 2] || '') || SIGN.test(parts[i + 2] || '')) g -= J.code;
          }
        }
        list.push([g, alone, phrase]);
      }
      return { list, strange };
    }

    return (items, parts) => {
      const n = items.length;
      if (!n) return [];
      const typed = items.map(it => parts[it.i]);
      const info = items.map((it, k) => read(typed[k], it.typed));
      const { list, strange } = weigh(items, parts, typed, info);
      const mine = new Set(items.map(it => it.i));
      const foreign = i => i >= 0 && i < parts.length && !mine.has(i) && /[A-Za-z]{2}/.test(parts[i]) && !/[А-Яа-яЁё]/.test(parts[i]) && !MENTION.test(parts[i]);
      const after = items.map(it => foreign(it.i - 2) && !BREAK.test(parts[it.i - 2]));
      const ahead = items.map((it, k) => foreign(it.i + 2) && !BREAK.test(typed[k]));
      const strong = list.map((e, k) => items[k].typed === 'en' && Math.max(e[1], e[2] - J.phrase) - e[0] > 6);
      let latin = strong.filter(Boolean).length;
      for (let i = 0; i < parts.length; i += 2) if (foreign(i)) latin++;
      const from = new Int8Array(n * 8).fill(-1);
      let old = new Float64Array(8).fill(-Infinity);
      for (let k = 0; k < n; k++) {
        const now = new Float64Array(8).fill(-Infinity);
        const en = items[k].typed === 'en';
        const same = k > 0 && items[k - 1].typed === items[k].typed;
        const next = k > 0 && items[k].i === items[k - 1].i + 2;
        const apart = !next || /[.!?…:;,)»"\/]$/.test(typed[k - 1]) || parts[items[k].i - 1].includes('\n');
        const link = next && typed[k] !== typed[k - 1] ? together(info[k - 1].tail, info[k].head) : 0;
        for (let to = 0; to < 8; to++) {
          const s = to >> 1;
          const stuck = to & 1;
          const right = (s !== OWN) === en;
          if (stuck ? right && !en : !right) continue;
          const odd = right ? 0 : (strange[k] ? J.unknown : 0) + (s === OWN && latin > (strong[k] ? 1 : 0) ? J.tech : 0);
          const e = list[k][s === OWN ? 0 : s === ALONE ? 1 : 2] - (stuck ? (right ? J.stay : J.wrong) : 0);
          if (k === 0) {
            if (s !== NEXT || after[k]) now[to] = e - (s === FIRST ? (n === 1 && en ? 0.5 : J.english) : 0) - (stuck ? J.first + odd : 0);
            continue;
          }
          for (let q = 0; q < 8; q++) {
            if (old[q] === -Infinity) continue;
            const p = q >> 1;
            if (p === FIRST && s !== NEXT && !ahead[k - 1]) continue;
            if ((s === ALONE || s === FIRST) && p !== OWN && !apart) continue;
            if (s === NEXT && p < FIRST && !after[k]) continue;
            const step = s === OWN ? (p === OWN ? link : p === NEXT ? -J.leave : 0) : s === FIRST ? -J.phrase : s === NEXT ? -J.next : 0;
            const slip = !stuck ? 0 : q & 1 ? (same ? 0 : J.again) : J.prior + (same ? 0 : J.jump) + odd;
            const v = old[q] + step - slip + e;
            if (v > now[to]) {
              now[to] = v;
              from[k * 8 + to] = q;
            }
          }
        }
        old = now;
      }
      for (const x of [FIRST * 2, FIRST * 2 + 1]) old[x] -= ahead[n - 1] ? 0 : n > 1 ? 1000 : items[0].typed === 'en' ? 0 : J.lone;
      let best = old.indexOf(Math.max(...old));
      const out = new Array(n);
      for (let k = n - 1; k >= 0; k--) {
        const s = best >> 1;
        const target = s === OWN ? 'ru' : 'en';
        const text = target === items[k].typed ? null : target === 'ru' ? info[k].own : s === ALONE && n > 1 ? info[k].one : info[k].full;
        out[k] = { typed: items[k].typed, target, text };
        best = from[k * 8 + best];
      }
      return out;
    };
  })();

  function standing(p, prev, flowing, next) {
    const onward = next && next.typed === 'en' && next.target === 'ru';
    if (!/^[,;'"`~\[\]{}<>:]+[?&!\/]*$/.test(p) || (next ? !onward : !flowing) || (!flowing && !/^["']'/.test(p))) return null;
    const core = p.replace(/[?&!\/]+$/, '');
    if (core.length === 1 && /[,;:]/.test(core)) {
      const corpus = lang.corpus();
      return corpus && prev && corpus.count(`${prev} ${convert(core, 'en', 'ru')}`.toLowerCase().replace(/ё/g, 'е')) >= 5 ? convert(p, 'en', 'ru') : null;
    }
    if (core.length === 1 && !next) return null;
    return core.length === 1 || /^(?:,+|["']'+)$/.test(core) ? convert(p, 'en', 'ru') : null;
  }

  const MEASURES = new Set(['cm', 'gb', 'tb', 'em', 'dm']);

  function tied(parts, mode) {
    if (N() !== 'ko' || mode !== 'auto') return parts;
    return parts.flatMap((p, i) => {
      if (i % 2 || !/[A-Za-z]/.test(p) || !/[\d\p{Script=Han}~]/u.test(p)) return [p];
      const runs = p.match(/[A-Za-z]+(?:[^A-Za-z\d\p{Script=Han}~]+[A-Za-z]+)*|[^A-Za-z]+/gu);
      const fits = r => !/[A-Za-z]/.test(r) || r.match(/[A-Za-z]+/g).every(w => {
        const word = convert(w, 'en', 'ru');
        return !MEASURES.has(w.toLowerCase()) && /^[\uac00-\ud7a3]+$/.test(word) && lang.logProb('ko', word) > lang.logProb('en', w);
      });
      return runs.length > 1 && runs.every(fits) ? runs.flatMap((r, k) => (k ? ['', r] : [r])) : [p];
    });
  }

  function smartConvert(text, opts = {}) {
    if (latin.on()) return latin.convert(text, opts);
    const mode = opts.mode || 'auto';
    variant = '';
    const parts = tied(text.split(mode === 'auto' && STRUCK.test(text) ? /(\s+|~~)/ : /(\s+)/), mode);
    const infos = parts.map((p, i) => (i % 2 === 1 || p === '' ? null : mode === 'auto' && p[0] === '@' && mentioned(parts, i) ? { typed: 'en', fixed: true } : analyze(p)));
    const letters = text.match(N() === 'ru' ? /[A-Za-zА-Яа-яЁё]/g : new RegExp(`[A-Za-z${NAT()}]`, 'g')) || [];
    const shouting = letters.filter(c => c !== c.toLowerCase()).length > letters.length * 0.5;

    const items = [];
    for (let i = 0; i < parts.length; i++) {
      const info = infos[i];
      if (info && info.typed && !info.fixed) items.push({ i, typed: info.typed });
    }

    let wrong = false;
    if (N() === 'sr' && mode === 'auto') {
      const plain = text.replace(/(^|[\s(«"„“])\[([^[\]\n]*[A-Za-zčćđšžČĆĐŠŽ][^[\]\n]*)\](?=$|[\s.,;:!?"»”)])/g, '$1$2');
      wrong = /[A-Za-z.,!?]@(?![\w.@-])/.test(text) || (plain.match(/[A-Za-zčćđšžČĆĐŠŽ\[\];'\\]+/g) || []).some(translit.slip);
    }
    const kept = mode === 'auto' && !wrong ? translit.spans(text).concat(translit.spoken(text)) : [];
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
    if (N() === 'sr' && mode === 'auto' && !wrong) {
      for (let j = items.length - 1; j >= 0; j--) {
        if (items[j].typed !== 'en') continue;
        infos[items[j].i].fixed = true;
        items.splice(j, 1);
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
    const judged = mode === 'auto' && N() === 'ru' ? judge(items, parts) : null;
    if (judged) states = judged.map(d => d.target);
    else if (mode === 'auto') {
      for (const it of items) {
        Object.assign(it, tokenEmissions(parts[it.i], it.typed));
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
      decision[it.i] = judged ? judged[k] : { typed: it.typed, target: states[k], text: it.text ? it.text[states[k]] : null, variant: it.variant ? it.variant[states[k]] : undefined };
    });

    if (mode === 'auto' && N() === 'ko') {
      const korean = j => infos[j] && infos[j].fixed && infos[j].typed === 'ru';
      items.forEach((it, k) => {
        if (it.typed !== 'ru' || states[k] !== 'en' || !(korean(it.i - 2) || korean(it.i + 2))) return;
        if (lang.isWord('ko', parts[it.i].replace(/^[^\uac00-\ud7a3]+|[^\uac00-\ud7a3]+$/g, ''))) decision[it.i] = { typed: 'ru', target: 'ru', text: null };
      });
    }
    if (mode === 'auto' && !shouting && !judged) {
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
    if (mode === 'auto' && !judged) {
      items.forEach((it, k) => {
        if (k === 0 || it.typed !== 'ru' || states[k] === 'ru' || states[k - 1] !== 'ru' || items[k - 1].typed !== 'ru') return;
        if (items[k - 1].i !== it.i - 2) return;
        if (slipped(parts[items[k - 1].i], parts[it.i])) decision[it.i] = { typed: 'ru', target: 'ru', text: null };
      });
      weighLatin(items, decision, parts);
      if (N() !== 'ru') sober(items, decision, parts);
    }

    let last = null;
    const firstDecided = decision.find(d => d);
    const out = new Array(parts.length);
    const segs = [];
    const stats = { 'ru>en': 0, 'en>ru': 0 };

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (infos[i] === null) { out[i] = p; continue; }
      const blend = mode === 'auto' && infos[i].fixed ? mixedFix(p) : null;
      const mixed = blend && N() === 'ko' ? hangul.join(hangul.split(blend)) : blend;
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
        const beside = N() === 'ru' && mode === 'auto' && !zh ? standing(p, prev, last && last.typed === 'en' && last.target === 'ru', nextD()) : null;
        if (beside) d = { typed: 'en', target: 'ru', text: beside };
        else if (zh) d = { typed: 'en', target: 'ru', text: (p[0] === ':' ? 'Ж' : 'ж') + convertPunct(p.slice(1), 'en', 'ru') };
        else if (lone) d = { typed: 'en', target: 'ru', text: convert(first, 'en', 'ru') + convertPunct(p.slice(first.length), 'en', 'ru') };
        else d = (mode === 'auto' ? letterlessFlip(p, [last, nextD()].some(x => x && x.typed === 'en' && x.target === 'ru')) : mode === 'en>ru') ? { typed: 'en', target: 'ru', whole: true } : null;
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
      for (const j of h.ins) if (!isWord(al.b[j])) out.push({ s: al.b[j].s - (/^[—–-]$/.test(al.b[j].w) && finalText[al.b[j].s - 1] === ' ' ? 1 : 0), e: al.b[j].e, k: 'fixed', orig: '', alts: [], why: al.b[j].w === ',' ? 'запятая' : 'знак препинания' });
      if (insWords.length === 0) {
        const j = h.del.length === 1 && !h.ins.length && h.del[0] > 0 && al.a[h.del[0]].w === ',' ? al.matchA[h.del[0] - 1] : -1;
        if (j < 0 || !isWord(al.b[j])) continue;
        const { s, e } = al.b[j];
        const now = finalText.slice(s, e);
        out.push({ s, e, k: 'fixed', orig: `${now},`, from: '', def: now, why: 'лишняя запятая', alts: [now, `${now},`] });
        continue;
      }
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
    return out.filter(m => m.why !== 'лишняя запятая' || !out.some(x => x !== m && x.s < m.e && m.s < x.e)).sort((x, y) => x.s - y.s);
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
  const BEFORE = /(?<=[\p{L}\p{N})»"'\]])[ \t\u00a0\u202f]+(?=[,.;:!?](?:[ \t\u00a0]|\n|$)|[,.!?][»"”“’)\]*~\u200e\u200f]+(?:[ \t\u00a0]|\n|$))/gu;
  const BEFORE_FR = /(?<=[\p{L}\p{N})»"'\]])[ \t\u00a0]+(?=[,.][»"”“’)\]*~]*(?:[ \t\u00a0]|\n|$))/gu;
  const AFTER_COMMA = /(?<=[а-яёіїєґ]),(?=[а-яёіїєґ])/giu;
  const AFTER_STOP = /(?<=[а-яёіїєґ]{2})([.!?])(?=[А-ЯЁІЇЄҐ][а-яёіїєґ])/gu;
  const UNIT = /(?<![\p{L}\p{N}_.,:-])(?![345]г(?![\p{L}\p{N}_]))(\d+(?:[.,]\d+)?)(см|мм|км|кг|мг|мл|гр|руб|грн|тыс|млн|млрд|трлн|шт|мин|сек|мб|гб|кб|тб|мпикс|мгц|ггц|квт|вт|г|л|м|ч|р)(?![\p{L}\p{N}_])/gu;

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
    if (/(?<!\p{L})[όο]$/iu.test(left) && /^τι/iu.test(right)) return false;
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
  const ITS_HELD = new Set('of for in with on by from at into over under through during within without against upon unlike despite across behind towards toward among around between per beyond above below to via inside outside near'.split(' '));
  const ITS_LOOSE = new Set(('hard important easy difficult possible true cold impossible obvious nice unlikely dangerous clear pretty necessary hot likely easier strange fun fine highly safe called wrong amazing interesting funny useless urgent sad rude pointless '
    + 'sunny far cool common unclear doubtful tough working simple quiet weird cloudy expensive cheaper healthy surprising rare windy alright chilly more better only one time part forbidden truly perfectly entirely surprisingly extremely certainly completely coming rather almost').split(' '));
  const ITS_CLOSE = new Set(('to that for when if and but or because cause cuz coz how what not in on at here there now today tonight outside enough right why where as than of about so too just this it you i we they he she my your his her their our the a an been going getting '
    + 'like lol lmao haha tho though tbh man bro dude guys yeah yes no ok okay then again also still really very isnt innit anyway out with from by up off all after before since until we\'re i\'m you\'re they\'re he\'s she\'s it\'s im isn\'t don\'t dont').split(' '));
  const PLAIN_PREV = new Set(('the a an my your his her its our their this that these those to as may might could can would will must should do did does be is was were are been became become becomes fell fall falls feel feels felt feeling '
    + 'so very too really in of like from for no not quite pretty how just user group device product order item account app client seriously mentally critically terminally gravely chronically get got getting taken goes go went going').split(' '));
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
  const WERE_PREV = new Set('^ if when because think know now while so since what where how guess sure afraid whether once until though although maybe bet hope glad believe'.split(' '));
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
    const away = /[A-Za-z]/.test(text) && !pair.latinOnly() ? speller.abroad(text) : [];
    const out = text.replace(/\S+/g, (token, spot) => {
      if (SKIP_TOKEN_RE.test(token) || away.some(([a, b]) => spot >= a && spot < b)) return token;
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
    const pronouns = out.replace(/(?<![A-Za-z'’\/@.\-])(its|lets)(\s+)([A-Za-z]+)(?![A-Za-z'’])/gi, (match, word, space, next, offset, whole) => {
      const isIts = word.toLowerCase() === 'its';
      if (!(isIts ? ITS_NEXT : LETS_NEXT).has(next.toLowerCase())) return match;
      if (isIts && ITS_HELD.has(previousWord(whole.slice(0, offset)))) return match;
      if (isIts && ITS_LOOSE.has(next.toLowerCase())) {
        const [, link, after] = /^(-)?(?:[ \t\u00a0]+([A-Za-z']+))?/.exec(whole.slice(offset + match.length));
        if (link || (after && !ITS_CLOSE.has(after.toLowerCase()) && !/ing$/i.test(after))) return match;
      }
      count++;
      return matchCase(word, isIts ? "it's" : "let's") + space + next;
    });
    const ambiguous = pronouns.replace(/(?<![A-Za-z0-9_'’\/@.\-])(ill|id|well|wed|hell|shed|shell)(\s+)([A-Za-z]+)(?![A-Za-z0-9_'’@\/])/gi, (match, word, space, next, offset, whole) => {
      if ((word === word.toUpperCase() && word.length > 1) || PLAIN_PREV.has(previousWord(whole.slice(0, offset)))) return match;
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

  const mostlyEnglish = part => {
    const words = (part.match(/[A-Za-z]+(?:'[A-Za-z]+)*/g) || []).filter(w => !/^[ia]$/i.test(w));
    return words.length < 3 || words.filter(w => lang.zipf('en', w.toLowerCase()) >= (w.length < 3 ? 5 : 3.5) || CONTRACTIONS[w.toLowerCase()]).length * 2 >= words.length;
  };

  function englishOnly(text) {
    if (!pair.latinOnly()) {
      const free = translit.plain(text);
      let count = 0;
      let capitals = 0;
      const out = text.replace(/[^.!?\n]+[.!?\n]*/g, (part, at) => {
        if (free ? !mostlyEnglish(part) : !translit.english(text, at)) return part;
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

const german = (() => {
  const DET = /^(?:der|die|das|dem|den|des|(?:ein|mein|dein|sein|unser|kein)(?:e|en|em|er|es)?|ihre[mnrs]?|eure[mnrs]?|diese[mnrs]?|jede[mnrs]?|jene[mnrs]?|welche[mnrs]?|zum|zur|im|am|vom|beim|ins|ans|aufs|fürs)$/;
  const FEMALE = /^(?:zur|\p{L}+er?)$/u;
  const ACTIONS = new Set(('leben essen treffen wissen rennen vertrauen verhalten vorgehen versprechen lächeln beben rasen bedenken schrecken eintreffen vorhaben verfahren unternehmen vermögen fernsehen fragen antworten folgen stimmen grenzen '
    + 'gründen tagen steuern siegen rollen formen regeln posten gießen ringen gedenken vernehmen baden graben filmen kreisen zielen werten summen streifen schwächen haushalten abendessen').split(' '));
  const NEUTER = new Set(('leben essen spiel licht wetter band recht treffen unternehmen verfahren verhalten vertrauen vorhaben finale rennen verbot kreuz schiff bein baby design magazin marketing image model heim fach vermögen eintreffen lächeln beben dutzend '
    + 'versprechen wiedersehen leid maß ticket match event profil bild alter viertel dach geld ende gras glück').split(' '));
  let sure = null;
  let loose = null;

  function load() {
    if (sure) return;
    let raw = '';
    try {
      raw = store.text('nouns_de.txt');
    } catch {}
    const [a, b = ''] = raw.split('\n~\n');
    sure = new Set(a.split('\n').filter(Boolean));
    loose = new Set(b.split('\n').filter(Boolean));
  }

  const SLIPS = new Set(['swap', 'dupdel', 'slip', 'near', 'miss', 'squeeze', 'sound', 'soft', 'rule', 'short']);
  const DESCRIBED = /^(?:\p{Ll}{2,}(?:e|en|er|es|em)|\p{Ll}+ste[nrs]?)$/u;
  const LINKING = /^(?:oder|aber|unter|über|hinter|gegen|zwischen|neben|außer|wider|immer|wieder|heute|gerne|leider|bisher|vorher|nachher|sondern|haben|werden|wurden|waren|hatten|sagen|sagte[nr]?|meinte|erklärte|berichte[nt]|unterlag|besiegte|traf|spielte|heißen|namens|wegen|neuer|ohne)$/;

  function fits(text, at, word, fix, info) {
    const kind = info.kind;
    if (!SLIPS.has(kind) && !(kind === 'dupins' && word.length >= 9)) return false;
    const after = (text.slice(at + word.length, at + word.length + 30).match(/^[ \u00a0]([\p{L}\p{M}'’-]+)/u) || [])[1] || '';
    if (/^\p{Lu}/u.test(after)) return false;
    load();
    const lower = fix.toLowerCase();
    const noun = sure.has(lower) || loose.has(lower);
    if (!noun) return false;
    const before = (text.slice(Math.max(0, at - 40), at).match(/([\p{L}\p{M}'’-]+)[ \u00a0]$/u) || [])[1] || '';
    if (/^\p{Lu}/u.test(before) && !DET.test(before.toLowerCase())) return false;
    const led = DET.test(before.toLowerCase()) || (DESCRIBED.test(before) && !LINKING.test(before));
    return led || word.length >= 9;
  }

  function check(text) {
    const first = (text.match(/\p{L}/u) || [''])[0];
    if (pair.native() !== 'de' || !first || first === first.toLowerCase() || text === text.toUpperCase()) return { out: text, count: 0 };
    load();
    if (!sure.size) return { out: text, count: 0 };
    let count = 0;
    const out = text.replace(/(?<![\p{L}\p{M}\p{N}@#_/\\.'’-])\p{Ll}[\p{L}\p{M}]+(?![\p{L}\p{M}\p{N}@_/\\'’-]|\.\p{L})/gu, (word, at) => {
      if (word !== word.toLowerCase()) return word;
      if (!sure.has(word)) {
        if (!loose.has(word)) return word;
        const det = (text.slice(0, at).match(/([\p{L}]+)[ \u00a0]$/u) || [])[1];
        const next = (text.slice(at + word.length).match(/^[ \u00a0]([\p{L}-]+)/u) || [])[1] || '';
        if (!det || !DET.test(det.toLowerCase())) return word;
        const d = det.toLowerCase();
        if (word.endsWith('e') && !FEMALE.test(d)) return word;
        if (d === 'das' && !NEUTER.has(word)) return word;
        if (ACTIONS.has(word) && (d === 'die' || (d === 'das' && /^(?:wir|sie|alle|die)$/i.test(next)))) return word;
        if (next && (/^\p{Lu}/u.test(next) || sure.has(next.toLowerCase()))) return word;
      }
      if (latin.sentenceLang(text, at) !== 'de') return word;
      count++;
      return word[0].toUpperCase() + word.slice(1);
    });
    return { out, count };
  }

  return { check, fits };
})();

const commas = (() => {
  const PARAMS = { doubt: 0.5 };
  const WAITING = /(?<![а-яё])(?:(?:по|пере|обо)?жд(?:и|ите|ать|ем|у|ала?|али)|подожд(?:и|ите|ать|ем|у)|погоди(?:те)?|постой(?:те)?|посиди(?:те)?|сиди(?:те)?|потерпи(?:те)?|дожди(?:сь|тесь))[ \u00a0]+пока(?![а-яё])/i;
  const PREPOSITIONS = new Set('в во на с со о об обо из для от до по за у к ко при через над под перед про без после около между среди ради против сквозь благодаря вопреки согласно вследствие ввиду насчет насчёт вокруг возле вдоль внутри вне помимо вместо мимо позади впереди посреди сверх посредством относительно наподобие из-за из-под'.split(' '));
  const COORDINATORS = new Set(['и', 'а', 'но', 'или', 'да', 'ни']);
  const SKIP_AFTER = new Set(['ну', 'ты', 'вы', 'только', 'не', 'ничего', 'потому', 'кроме', 'чем', 'так', 'ли', 'это', 'пока', 'я', 'есть', 'мало', 'вот', 'почти', 'равно', 'смотря', 'словно', 'будто', 'ведь', 'разве', 'непонятно', 'неизвестно', 'неведомо', 'невесть', 'именно']);
  const WHAT_EVER = new Set(['если', 'вдруг', 'мало']);
  const PICK_FROM = new Set(['самый', 'самая', 'самое', 'самые', 'самых', 'самого', 'самой', 'самым', 'самыми']);
  const KAK_AFTER = /^(?:то|том|(?:у|по)?(?:видел|видела|видели|вижу|видишь|видит|видим|видят|видеть)|(?:у|по)?(?:слышал|слышала|слышали|слышу|слышишь|слышит|слышать)|(?:по)?смотрел|(?:по)?смотрела|(?:по)?смотрели|(?:по)?смотри|наблюдал|наблюдала|наблюдали|заметил|заметила|заметили|знаю|знаешь|знает|знаем|знаете|знают|знал|знала|знали|помню|помнишь|помнит|помнил|помнила|(?:по)?чувствовал|(?:по)?чувствовала|(?:по)?чувствую|представляешь|представляете|представь|понимаю|понимаешь|понял|поняла|объясни|объясните|покажи|покажите|расскажи|расскажите|рассказал|рассказала|рассказали|спросил|спросила|интересно|удивительно|забыл|забыла|понять|знать|видеть|слышать|представить|объяснить|рассказать|показать|узнать|заметить|вспомнить|напоминает|напомнил|напомнила|смотреть|смотрю|смотрит|смотрим|смотрят|сказать|скажи|скажите|подумать|узнай|узнал|узнала|выяснить|выяснил|выяснила|решить|вопрос|важно|неважно|непонятно|неизвестно|понятно|ясно|видно|странно|трудно|сложно|легко)$/;
  const FIXED_NEXT = new Set(['угодно', 'попало', 'нибудь', 'либо', 'хочешь', 'хотите']);
  const NOT_BEFORE_PAIR = new Set(['не', 'именно', 'только', 'лишь', 'и', 'а', 'но', 'или', 'просто', 'как', 'даже', 'уже', 'основном', 'отчасти', 'образом', 'частично', 'хотя', 'наверное', 'наверно', 'может', 'тоже', 'также', 'ещё', 'еще']);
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

  const INTRO = ['наверное', 'наверно', 'вероятно', 'конечно же', 'конечно', 'кстати', 'например', 'видимо', 'безусловно', 'разумеется', 'пожалуй',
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
    return i === 0 || /[.!?…]["»)]*$/.test(tokens[i - 1].raw) || MENTION.test(tokens[i - 1].raw) || text.slice(tokens[i - 1].end, tokens[i].start).includes('\n');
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
  const IDIOMS = ['ни да ни нет', 'ни кола ни двора', 'ни нашим ни вашим', 'ни здесь ни там', 'ни жарко ни холодно', 'ни жив ни мертв', 'ни ответа ни привета', 'ни с того ни с сего', 'ни так ни сяк', 'ни то ни се', 'ни свет ни заря',
    'ни рыба ни мясо', 'ни дать ни взять', 'ни больше ни меньше', 'ни много ни мало', 'ни пуха ни пера', 'ни слуху ни духу', 'ни конца ни края',
    'ни шатко ни валко', 'ни взад ни вперед', 'ни днем ни ночью', 'ни себе ни людям', 'ни сном ни духом', 'ни кожи ни рожи', 'ни то ни другое',
    'ни тот ни другой', 'ни та ни другая', 'ни те ни другие', 'ни туда ни сюда', 'ни два ни полтора', 'ни за что ни про что', 'о том о сем',
    'и стар и млад', 'за все про все', 'и так и сяк', 'и так и этак', 'и так и эдак', 'и смех и грех', 'и день и ночь', 'и там и сям', 'и туда и сюда'].map(w => w.split(' '));
  const WHOLE = [['как', 'ни', 'в', 'чем', 'не', 'бывало'], ['что', 'ни', 'на', 'есть']];

  function idiomSpots(tokens, words) {
    const spots = new Set();
    const fold = w => w.replace(/ё/g, 'е');
    const at = (parts, i) => parts.every((p, k) => fold(words[i + k] || '') === p);
    for (let i = 0; i < tokens.length; i++) {
      for (const parts of IDIOMS) if (at(parts, i)) for (let k = 0; k < parts.length - 1; k++) spots.add(i + k);
      for (const parts of WHOLE) {
        if (i === 0 || !at(parts, i) || !/[\p{L}\p{N}],?$/u.test(tokens[i - 1].raw)) continue;
        spots.add(i - 1);
        const end = i + parts.length - 1;
        if (end + 1 < tokens.length && /,$/.test(tokens[i - 1].raw)) spots.add(end);
      }
    }
    return spots;
  }

  const TOGETHER = [
    [/(?<![а-яё])тем более$/, /^ что(?![а-яё])/],
    [/, тогда$/, /^ как(?![а-яё])/],
    [/, (?:например|к примеру|в частности)$/, /^/],
    [/(?<![а-яё])ну$/, /^ а(?![а-яё])/],
    [/(?<![а-яё])вместо того$/, /^ чтоб/],
    [/(?:^|[.!?…] )(?:оттого|потому|после того|до того|перед тем|для того|несмотря на то|в силу того|ввиду того|вследствие того|благодаря тому|вместо того|с тех пор|в связи с тем|в то время)$/, /^ (?:что|как|чтобы?)(?![а-яё])/],
    [/(?<![а-яё])(?:не|ни|во?|на|со?|из|от|до|у|ко?|об?|обо|за|по|под|над|при|про|без|для|через|между|среди|ради|из-за|из-под|ввиду|насч[её]т|вместо)$/, /^/],
    [/(?<![а-яё])вместе$/, /^ со? /],
    [/^/, /^ (?:хотя бы?|что ни на есть)(?![а-яё])/],
    [/(?<![а-яё])в то время$/, /^ как(?![а-яё])/],
    [/(?<![а-яё])(?:подожди|погоди|посиди|постой|потерпи)(?:те)?$/, /^ (?:час|день|дня|минут|секунд|пар[уы]|недел|месяц|год|раз|дв[ае]|тр[иё])/],
    [/(?<![а-яё])(?:делай|говори|бери|пиши|думай|ешь|пей|носи)(?:те)?$/, /^ (?:что|кто|как|где|сколько) (?:хочешь|хотите|угодно)(?![а-яё])/],
    [/(?<![а-яё])(?:одн|дв|тр[еёио]|четыр|пят|шест|сем|восем|девят|десят|двадцат|тридцат|сорок|сот|сто|несколь|мног|некотор|большинств|част|половин|кажд|люб|больш|меньш|ни од|перв|втор|последн|как)[а-яё-]*$/, /^ из котор/],
    [/(?:^|[.!?…] )(?:том|а|и)$/, /^/],
    [/(?:^|[.!?…] )знаешь$/, /^ что(?=[?,!]|$)/],
    [/(?:^|[.!?…] )то$/, /^ что (?:нужно|надо)(?=[.,!?…]|$)/],
    [/(?<![а-яё])(?:одно|большое|единственное|маленькое)$/, /^ но(?=[.,:!?…]|$)/],
    [/(?<![а-яё])(?:абы|ч[её]рт-те|чёрти|ого-го)$/, /^ (?:кто|что|чего|кого|кому|чем|как|где|куда|когда|сколько|откуда|какой|какая|какое|какие)(?![а-яё])/],
    [/^/, /^ (?:кто|что|чем|как|где|куда|когда|сколько|почему|зачем|откуда|какой|какая|какое|какие)(?=[.!?…]|$)/],
    [/(?<![а-яё])(?:кстати|честно|короче|собственно|вообще|откровенно|строго|грубо|мягко|проще|иначе|попросту|образно|точнее|вернее|коротко|кратко|условно|прямо|по правде|по совести|между нами|не)$/, /^ (?:говоря|выражаясь)(?![а-яё])/],
    [/(?<![а-яё])(?:большое|всегда)$/, /^ пожалуйста/],
    [/(?<!(?:зна|скаж|спро|посмотр|реш|дума|пон|помн|объясн|покаж)[а-яё]*)$/, /^ куда (?:как )?[а-яё]{2,}(?:ее|ше|же|че|ще)(?=[.,!?…]|$| чем | [а-яё]+(?:ого|его|ых|их)(?![а-яё]))/],
    [/(?<![а-яё])говор(?:ю|ишь|ит|им|ите|ят|ил|ила|или|ить)$/, /^ по-(?:вашему|твоему|моему|нашему)/],
    [/(?<![а-яё])(?:думаю|надеюсь|боюсь|полагаю|рассчитываю|обещаю)$/, /^ (?:(?:там|тут|здесь|туда|сюда|завтра|сегодня|потом|скоро|сейчас|ещё|еще|тоже|просто|разок|снова|опять|вместе|как-нибудь|когда-нибудь) )?(?!(?:есть|опять|хоть|чуть|мать|память|путь|[а-яё]*(?:[ая]сть|ость|ерть|[тцщс]ать|вять|пять))(?![а-яё]))(?:[а-яё]+(?:ть|ться|чь|чься|тись)|[а-яё]*(?:[дй]|нес|вез|вес|спас|полз|рас)ти)(?![а-яё])/],
    [/(?<![а-яё])(?:господи|боже|ой|ах|эх|ох)? ?да$/, /^ (?:(?:я|ты|он|она|оно|мы|вы|они|это) )?(?:же|ведь|просто|ну|и)(?![а-яё])/],
    [/^/, /^ потому,/],
    [/(?<![а-яё])(?:уже|только|лишь|именно|просто|отчасти|хотя бы)$/, /^ потому что/],
    [/(?<!(?<![а-яё])(?:там|тут|здесь|было|будет|стало|так|очень|не|вс[её]|это|совсем|везде) )(?<![а-яё])чисто$/, /^ (?:где|когда|куда|откуда|если|чтобы?|потому что|как|кто|что|сколько)(?![а-яё])/],
    [/(?<!(?<![а-яё])(?:это|так|очень|было|будет|не|вс[её]|довольно|совсем|вроде|как-то|слишком) )(?<![а-яё])(?:просто|тупо)$/, /^ (?:где|куда|когда|чтобы?|если)(?![а-яё])/],
    [/(?<![а-яё])(?:прям|особенно|исключительно|как раз)$/, /^ (?:где|когда|куда|если|чтобы?|потому что)(?![а-яё])/],
    [/(?<![а-яё])каков[аоы]?$/, /^ (?:я|ты|он|она|оно|мы|вы|они|это)(?![а-яё])/],
    [/^/, /^ как (?:свои пять|свои 5|облупленн|две капли|снег на голов|рукой сн|ветром сду|корова языком|об стен|сквозь землю|ни в ч[её]м не|(?:нельзя|можно)(?= (?:не )?[а-яё]*(?:[её]е|ей|ше|же|че|ще|кстати|[а-яё]о)(?![а-яё]))|из ведра|белк[аи] в|по маслу|на ладони|на иголках|в воду)/],
    [/(?<!(?<![а-яё])(?:столько|вс[её]|всего|всем|всему|то|того|тем|тому|туда|там|тогда|так|такой|такая|такие|такую))$/, /^ (?:кто|что|чего|кому|чем|как|где|куда|когда|сколько|откуда|какой|какая|какие|какую) (?:угодно|попало|прид[её]тся|хочешь|хотите|хочет|хотят)(?=$|[.,!?…)»"])/],
    [/^/, /^ как знае(?:шь|те)(?=$|[.,!?…)»"])/],
    [/(?<![а-яё])ни (?:жива|живы|та|те|того|тому|тем|той|тех|в тех|в то|в тот)$/, /^ ни (?:м[её]ртв|друг|в друг)/],
  ];

  function certain(text, at) {
    return WAITING.test(text.slice(Math.max(0, at - 12), at + 6))
      || /^[ \u00a0]+(?:[а-яё]+[ \u00a0]+){2,3}котор/i.test(text.slice(at, at + 60))
      || /^[ \u00a0]+в то время как(?![а-яё])/i.test(text.slice(at, at + 20))
      || /(?:^|[.!?…\n][ \u00a0]*)(?:короче|наверное?|конечно|кажется|к счастью|скорее всего|по-(?:моему|твоему|вашему)|по всей видимости)$/i.test(text.slice(Math.max(0, at - 20), at))
      || /^[ \u00a0]+пожалуйста(?![а-яё])/i.test(text.slice(at, at + 14))
      || /(?<![а-яё])пожалуйста$/i.test(text.slice(Math.max(0, at - 12), at));
  }

  const LOOSE = [
    [/(?:^|[.!?…] )да$/, 0.97],
    [/(?:^|[.!?…] )ну$/, 0.95],
  ];

  const ASKING = /^ (?:(?:во?|на|об?|ко?|со?|за|для|от|из|до|по|про|у) )?(?:кто|что|ч[еоё]|чего|кого|кому|чему|чем|ч[её]м|ком|как|где|куда|откуда|когда|почему|зачем|отчего|сколько|насколько|как(?:ой|ая|ое|ие|ого|ую|им|их|ом)|чей|чья|чь[её]|чьи) [а-яё]/;
  const EASY = [
    [/если что$/, /^ (?!(?:то|не)(?![а-яё]))/, 0.3],
    [/(?:в общем|короче|кароч[ье]?|имхо|кста|кст|кстати)$/, /^/, 0.4],
    [/(?:допустим|собственно|соответственно|естественно|точнее|вернее|к примеру|например|судя по всему|слава богу|на мой взгляд|скажем)$/, /^/, 0.5],
    [/по идее$/, /^/, 0.55],
    [/получается$/, /^/, 0.62],
    [/(?:(?:я|ты|он|она|мы|уже|сначала|тоже) ){0,2}думал[аи]?$/, /^/, 0.35],
    [/(?:помню|надеюсь)$/, /^/, 0.35],
    [/я (?:помню|думаю)$/, /^/, 0.5],
    [/думаю$/, /^/, 0.55],
    [/(?:я так пон(?:имаю|яла?)|как я пон(?:имаю|яла?)|насколько я (?:понимаю|поняла?|знаю|помню)|если честно|честно говоря|если не ошибаюсь)$/, /^ (?!(?:из|по|от|со?) )/, 0.4],
    [/(?:говорят|оказывается|жаль|я надеюсь)$/, /^/, 0.42],
    [/(?:(?:я|до сих пор|пока|уже|вообще|честно|даже|тоже|сам|сама|мне) ){0,2}(?:не (?:знаю|понимаю|помню|пойму|представляю)|не могу понять|непонятно|хз)$/, ASKING, 0.25],
    [/(?:подскажи|скажи|объясни|расскажи|покажи|напиши|посмотри|смотри|глянь|проверь|спроси|узнай)(?:те)?$/, ASKING, 0.25],
    [/(?:спс|спасибо)$/, /^ (?!(?:большое|огромное|большущее|вам|тебе|всем|за|и|что|от|ещ[её]|заранее)(?![а-яё]))/, 0.55],
    [/(?:спс|спасибо) (?:большое|огромное|большущее)$/, /^/, 0.5],
    [/(?:привет|приветики?|здаро?ва?|дарова|здрасьте|здрасте|дратути|хай)$/, /^/, 0.36],
    [/(?:здравствуй(?:те)?|добрый (?:день|вечер)|доброе утро|доброй ночи|всем привет|привет всем)$/, /^/, 0.6],
    [/(?:ох|эх|ух|ах)$/, /^ (?!(?:ты|вы|как|как(?:ой|ая|ое|ие)|и|уж|да|же|эт|вон|вот)(?![а-яё]))/, 0.5],
    [/(?:ой|блин|ч[её]рт|бля|блять|блядь)$/, /^/, 0.55],
    [/(?:ура|упс|вау|ого|стоп|погоди|подожди|угу|неа|ок|окей)$/, /^/, 0.62],
    [/как (?:ты |вы )?(?:думаешь|думаете|считаешь|считаете|полагаешь|полагаете)$/, /^/, 0.45],
  ].map(([left, right, least]) => [new RegExp(`(?:^|[.!?…,:;] )(?:(?:ну|а|и|но|да|так|просто|вот) )?${left.source}`), right, least]);
  const KNOWS = /(?<![а-яё])(?<!(?<![а-яё])(?:бог|господь|ч[её]рт|хрен|хуй|фиг|пёс|пес|хер|кто|не|ни|сам|сама|сами) )(?:(?:под|рас)?ска(?:зать|зал[аи]?|жу|жешь|жет|жем|жете|жут)|рассказыва(?:ть|л[аи]?|ю|ет|й|йте)|объясн(?:ить|ил[аи]?|ю|ит|ите)|объясня(?:ть|л[аи]?|ю|ет)|пока(?:зать|зал[аи]?|жу|жешь|жет|жем|жете)|узна(?:ть|л[аи]?|ю|ем|ет|ют|й)|зна(?:ть|л[аи]?|ю|ешь|ет|ем|ете|ют)|поня(?:ть|л[аи]?)|пойм(?:у|[её]шь|[её]т|[её]м|[её]те|ут|и|ите)|понима(?:ть|л[аи]?|ю|ешь|ет|ем|ете|ют)|помн(?:ить|ю|ишь|ит|им|ите|ят)|вспомн(?:ить|ил[аи]?|ю|и)|выясн(?:ить|ил[аи]?|ю|им)|сообра(?:зить|жу|жаю)|представля(?:ю|ешь|ет|ете)|представ(?:ь|ьте|ить)|удивляюсь|проверить|решить|спросить|спросил[аи]?|спрошу|посмотреть|посмотрю|посмотрим|види(?:шь|те)|интересно|непонятно|неизвестно|неважно|важно|вс[её] равно|без разницы|забыл[аи]?|угадай(?:те)?|почувствовать|думать)$/;
  const ALOUD = [
    [/(?:^|[.!?…] )о$/, /^/, 0.9],
    [/(?:^|[.!?…] )не$/, /^ (?:я(?! (?:один|одна|сам|сама|первый|первая)(?![а-яё]))|ты|мы|вы|он|она|они|ну|никто|не|это|там|тут|у (?:меня|нас|тебя|вас|него|не[её]|них))(?![а-яё])/, 0.9],
    [/(?:^|[.!?…] )а$/, /^ (?:ну (?:да|ладно|понятно|ясно|ок|окей|оке|тогда|норм|хорошо|вс[её]|и ладно)|да|нет|поняла?|понятно|ясно|сорр?и|спс|спасибо|ок|окей|оке|жаль|точно|блин|привет|тогда (?:понятно|ясно|ок|ладно)|вс[её],? (?:поняла?|понятно|ясно))(?![а-яё])/, 0.85],
  ];

  function ease(text, at) {
    const left = lead(text, at);
    const right = next(text, at);
    const hit = EASY.find(([before, after]) => before.test(left) && after.test(right));
    return hit ? hit[2] : ASKING.test(right) && !/^ как (?:минимум|максимум|раз|правило|обычно|всегда|будто|бы|один|одну|тольк)/.test(right) && KNOWS.test(left) ? 0.3 : 1;
  }

  function demand(text, at) {
    const left = lead(text, at);
    const right = next(text, at);
    const loud = ALOUD.find(([before, after]) => before.test(left) && after.test(right));
    if (loud) return loud[2];
    if (misplaced(text, at)) return 2;
    const hit = LOOSE.find(([before]) => before.test(left));
    return hit ? hit[1] : 0;
  }

  const next = (text, at) => text.slice(at, at + 45).toLowerCase().replace(/[ \u00a0]+/g, ' ');

  function lead(text, at) {
    const from = Math.max(0, at - 30);
    const left = text.slice(from, at).toLowerCase().replace(/[ \u00a0]*\n\s*/g, '. ').replace(/[ \u00a0]+/g, ' ');
    return (from ? left : left.replace(/^@\S+ /, '').replace(/^[^а-яёa-z\d]+/, ''))
      .replace(/([.!?…] )[^а-яёa-z\d]+/g, '$1')
      .replace(/ (?:[–—-] |["«“„(]+)(?=[а-яё])/g, '. ');
  }

  function misplaced(text, at) {
    if (/^[ \u00a0]*(?:\(|["«“„]?А(?![а-яёА-ЯЁ]))/.test(text.slice(at, at + 5))) return true;
    const left = lead(text, at);
    const right = next(text, at);
    return TOGETHER.some(([before, after]) => after.test(right) && before.test(left));
  }

  function check(text) {
    const first = [...text.matchAll(/\S+/g)].map(m => ({ raw: m[0], start: m.index, end: m.index + m[0].length }));
    const drop = [...idiomSpots(first, first.map(t => core(t.raw)))].filter(i => /,$/.test(first[i].raw)).map(i => first[i].end - 1);
    let removed = 0;
    const cut = places => {
      if (!places.length) return;
      let out = '';
      let from = 0;
      for (const at of places.sort((a, b) => a - b)) {
        out += text.slice(from, at);
        from = at + 1;
        removed++;
      }
      text = out + text.slice(from);
    };
    cut(drop);
    cut(pause.stray(text));
    const tokens = removed ? [...text.matchAll(/\S+/g)].map(m => ({ raw: m[0], start: m.index, end: m.index + m[0].length })) : first;
    const words = tokens.map(t => {
      const word = core(t.raw);
      return CHAT.get(word) || CHAT.get(word.replace(/ё/g, 'е')) || word;
    });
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
    const weighed = near.gaps(text, 'ru');
    const ruled = [...marks].filter(i => !MENTION.test(tokens[i].raw)).map(i => tokens[i].end).filter(at => !(weighed.has(at) && weighed.get(at).score < PARAMS.doubt && !certain(text, at)) && !misplaced(text, at));
    const drawn = new Set(ruled.concat([...weighed].filter(([at, gap]) => gap.sure && !misplaced(text, at)).map(([at]) => at)));
    const whole = new Set([...idiomSpots(tokens, words)].map(i => tokens[i].end));
    const settled = pause.settle(text, drawn, { strong: at => certain(text, at), demand: at => (whole.has(at) ? 2 : demand(text, at)), ease: at => ease(text, at) }) || { commas: drawn, dashes: new Set() };
    const places = [...settled.commas, ...settled.dashes];
    const unsure = places.length ? speller.unsure(text) : null;
    const positions = places.filter(at => !unsure(at)).sort((a, b) => a - b);
    const stroke = / - /.test(text) && !/ [–—] /.test(text) ? ' -' : ' —';
    let dashes = 0;
    let out = '';
    let last = 0;
    for (const pos of positions) {
      const line = settled.dashes.has(pos);
      if (line) dashes++;
      out += text.slice(last, pos) + (line ? stroke : ',');
      last = pos;
    }
    return { out: out + text.slice(last), count: positions.length - dashes + removed, dashes };
  }

  return { check, PARAMS };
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
const CRASHES = new Set(['SIGABRT', 'SIGSEGV', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGTRAP', 'SIGSYS']);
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

function saveText(file, text) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  let target = file;
  try {
    target = fs.realpathSync(file);
  } catch {}
  const part = `${target}.${process.pid}.part`;
  try {
    fs.writeFileSync(part, text);
    fs.renameSync(part, target);
  } catch {
    fs.rmSync(part, { force: true });
    fs.writeFileSync(target, text);
  }
}

function loadLearned() {
  let text = '';
  try {
    text = fs.readFileSync(LEARN_PATH, 'utf8');
    const data = JSON.parse(text);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch (err) {
    if (text.trim()) {
      try {
        fs.copyFileSync(LEARN_PATH, `${LEARN_PATH}.broken`);
      } catch {}
      log(`${path.basename(LEARN_PATH)}: ${err.message}, a copy is in ${LEARN_PATH}.broken`);
    }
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
    saveText(LEARN_PATH, JSON.stringify(data, null, 1));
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
    saveText(UI_PATH, JSON.stringify(ui, null, 1));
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
  const items = pair.spell() ? [T('checked_spelling'), apostrophes && T('checked_apostrophes'), cased && T('checked_capitals'), (code === 'ru' || store.has(`comma_${code}.txt`)) && T('checked_commas')].filter(Boolean) : [];
  return items.length ? i18n.list(items) : '';
}

const serbian = (() => {
  const TWO = { lj: 'љ', nj: 'њ', dž: 'џ' };
  const FAR = 1.5;

  function single(word, map) {
    return [...word].map(ch => map[ch] || ch).join('');
  }

  function letters() {
    const map = {};
    for (const [cyr, lat] of Object.entries(pair.get().translit.map)) if (lat.length === 1) map[lat] = cyr;
    return map;
  }

  function native(word, map, bare) {
    const low = word.toLowerCase();
    if (/[^a-zčćđšž]|[qwxy]/.test(low) || (word !== low && word !== word.toUpperCase() && word.slice(1) !== low.slice(1))) return null;
    let own = low.replace(/lj|nj|dž|./g, x => TWO[x] || map[x] || x);
    let z = lang.zipf('sr', own);
    if (z === 0 && /lj|nj|dž/.test(low)) {
      const apart = single(low, map);
      const other = lang.zipf('sr', apart);
      if (other > 0 || (lang.validWord('sr', apart) && !lang.validWord('sr', own))) [own, z] = [apart, other];
    }
    const top = translit.best(low, 'sr');
    const valid = lang.validWord('sr', own);
    if (top.word && top.word !== own && top.z >= 3 && (valid ? bare && top.z >= z + FAR : top.z >= z + (bare ? 0.3 : 0.8) && lang.validWord('sr', top.word))) return top.word;
    return z === 0 && !valid && top.z < 3 && lang.zipf('en', low) >= 3 ? null : own;
  }

  function check(text) {
    if (pair.native() !== 'sr' || !/[A-Za-z]{2}/.test(text) || /[\u0400-\u04ff]/.test(text)) return null;
    const spans = translit.spans(text);
    if (!spans.length) return null;
    const map = letters();
    const bare = !/[čćđšž]/i.test(text);
    const loud = text === text.toUpperCase();
    const cyrillic = text.replace(/(?<![\p{L}\p{N}@#_/\\.])[A-Za-zčćđšžČĆĐŠŽ]+(?![\p{N}@_/\\]|\.\p{L})/gu, (word, at) => {
      if (!translit.inside(spans, at) || (word.length < 6 && word === word.toUpperCase() && !loud)) return word;
      const hit = native(word, map, bare);
      return hit ? recase(word, hit) : word;
    });
    if (cyrillic === text) return null;
    const back = part => transliterate(part, pair.get().translit.map);
    const fixed = fixText(cyrillic);
    const out = back(fixed.out);
    const plain = back(cyrillic);
    const changes = fixed.changes.map(c => ({ ...c, from: back(c.from), to: back(c.to), options: c.options.map(back) }));
    const names = [...fixed.names];
    if (plain !== text) {
      const was = text.match(/[\p{L}]+/gu) || [];
      const now = plain.match(/[\p{L}]+/gu) || [];
      if (was.length === now.length) was.forEach((w, i) => w !== now[i] && changes.push({ from: w, to: now[i], index: 0, options: [], why: 'пропущены надстрочные знаки' }));
      names.unshift(T('fix_accents'));
    }
    return { out, names, changes };
  }

  function recase(source, word) {
    if (source === source.toLowerCase()) return word;
    return source.length > 1 && source === source.toUpperCase() ? word.toUpperCase() : word[0].toUpperCase() + word.slice(1);
  }

  return { check };
})();

const kindred = (() => {
  const TURN = { uk: { ы: 'і', э: 'є', ъ: 'ї', ё: "'" }, ru: { і: 'ы', є: 'э', ї: 'ъ' }, be: { и: 'і', щ: 'ў', ъ: "'" } };
  const OWN = {
    uk: 'він вона воно вони що щоб це цей ця ці цього цьому цю цим її їх йому їй мені мене тобі собі був була було були буде будуть треба потрібно якщо чому також вже ще від після тільки навіть всі усі і хто які яка який яке немає має можу можеш можемо зі хоче щось хтось дякую робити бути цих ніхто ніколи нічого завжди жодного',
    ru: 'он она они оно что чтобы как если когда его ему мне тебя меня себя был была были было нет очень или еще ещё где кто тоже только сейчас сегодня вчера нужно можно потому почему зачем этого ничего больше хорошо какой какая какие всё всех привет спасибо пожалуйста это этот эта эти бы этом этой и с со к ко из от ведь ему ней него своей своего будет будут может могут хочет хотят есть',
    be: 'гэта гэты гэтая гэтага яго ён быў ёсць калі таму вельми таксама які якая якое якія будзе дзе ці яшчэ толькі вельмі трэба мяне цябе дзякуй няма',
    bg: 'ще няма това тази този тези като което който която които беше бяха съм още когато защото към също всички всичко имам искам трябва се са във със е',
  };
  const MORE = { uk: new Set('як та але або дуже ми ви ти зараз краще вчора коли де прошу ласка тому теж бо потім поки добре гарно тоді був й з маю буду'.split(' ')), be: new Set(['што', 'як', 'і', 'яна', 'яны', 'кали']) };
  const TOLD = Object.fromEntries(Object.entries(OWN).map(([code, words]) => [code, new Set(words.split(' '))]));
  const SAME = {
    uk: new Set(('был была было были бы быт быта быту быстро выл выла дыра дыры дыру дырка дырку дырки дым дыма сыт сыр сыра сыро сырую мыл мыла мыть рыл тыл тыла тылу пыл пыль ныл сын сына сыну сыном сыны сыновья это эта эти этот эту этой этом этого этому этим этих эх эй мыло рыла выть быть крылья забыл забыла забыли рыба рыбу рыбы'
      + ' мышка мышки мышь мыши мышцы выше выйти призыв навык навыки выдать выдал выдала выдали выдало выдай вызова вызов вызовы вызовов вызову вызове обыграл обыграла обыграли обыграть дык крыс крыса крысу тыкать пробыл повысить повысил повысили повысилась бык мыс клыки дыни вытер умыть помыть смыть стыки стык').split(' ')),
    ru: new Set('ті біла біло біли білі білого білому біль дім бік стіл стіну ліс лісі лісом вітер вітру тіло тіла тіл міло сіла сіли віл ніс міг вів ліки рік ріка ній сіро сірого мішки кріс єва собі'.split(' ')),
    be: new Set(),
  };
  const LOOK = {
    ru: /(?:ая|яя|ое|ее|ие|шь|[^ь]тся|[аяуюе]ет|[аяуюе]ют)$/,
    uk: /(?:ння|ттям?|[бвдзлмпрст]ий|[сцз]ький|[сцз]ьк(?:а|е|ого|ому|им|их)|[уюо]вати|[а-я]{2}(?:тися|лася|лися|лося|вся|уся|юся))$|^[а-я]*ьо/,
    be: /(?:ць|дзь|цца)$|дз[еияёі]|^щ$/,
    bg: /(?:ът|ята|ите|ото|ване)$/,
  };
  const FOREIGN_LOOK = { ru: new RegExp(`${LOOK.uk.source}|(?:ите|ият|ата|ото|ване)$`), uk: LOOK.ru, be: /(?:ое|ее|ие|шь|тся|ть|ться|его)$/, bg: /(?:ый|ые|ых|ть|ться|тся|шь)$/ };
  const SHARED = {
    uk: new Set(['от']),
    be: new Set('и мне была было были бы больше может к с'.split(' ')),
    bg: new Set('и с от из как или нужно него бы вчера привет к ней'.split(' ')),
  };
  const JOKED = new Set('треба ще вже хто чому яка мене буде бути потрібно няма гэта дзе трэба може имам се са е'.split(' '));
  const SPELT = { э: 'є', мы: 'ми', вы: 'ви', ты: 'ти' };
  const RIVALS = { ru: ['uk', 'be', 'bg'], uk: ['ru'], be: ['ru'], bg: ['ru'] };
  const STRANGE = { ru: /[іїєґўјљњћђџ]|ъ(?![еёюяи])/, uk: /[ыэёъ]/, be: /[ищъ]/, bg: /[ыэё]/ };
  const HOME = { uk: /[іїєґ]/, ru: /[ыэё]/, be: /[ўі]/, bg: /ъ/ };
  const UKRAINIAN_KEYS = /ъ(?![еёюя])|[аеиуюя]э(?:$|ш|мо|те|ться)/;
  const RUSSIAN_END = /(?:ы[йехм]|ыми)$/;
  const SHORT_OWN = /^(?:мый|твый|свый|чый|всых|усых|всым|усым|ъх|ъм)$/;
  const WORD = /[\u0400-\u04ff]+(?:['’ʼ][\u0400-\u04ff]+)*/g;

  function turned(word, nat) {
    const swap = keys => [...word].map(ch => keys[ch] || ch).join('');
    const known = w => lang.zipf(nat, w) >= 2 || lang.validWord(nat, w);
    const to = swap(TURN[nat]);
    if (known(to)) return { to, sure: true };
    const near = nat === 'ru' && word.includes('і') ? swap({ ...TURN.ru, і: 'и' }) : '';
    return near && lang.zipf('ru', near) >= 3 ? { to: near, sure: false, spelt: true } : { to, sure: false };
  }

  function read(line, nat) {
    const seen = { words: 0, own: 0, alien: 0, conv: 0, miss: 0, spelt: 0, unheard: 0, heard: 0, twins: 0, best: 0, strong: 0, open: 0, inner: 0, native: 0, found: [] };
    if (nat === 'ru' && /(?:^|[^а-яіїєґ])будь ласка/i.test(line)) seen.alien += 2;
    for (const m of line.matchAll(WORD)) {
      const word = m[0].toLowerCase();
      if (/\d/.test(line[m.index - 1] || '')) continue;
      const named = m[0] !== word && word !== 'ві' && word !== 'э' && m.index > 0 && /[^.!?…"«“„(\s-]/.test(line.slice(0, m.index));
      seen.words++;
      if (HOME[nat] && HOME[nat].test(word)) seen.native++;
      if (RIVALS[nat].some(code => TOLD[code].has(word)) && !(nat === 'uk' && SPELT[word]) && !(SHARED[nat] && SHARED[nat].has(word))) seen.alien += nat === 'ru' && !JOKED.has(word) ? 2 : 1;
      else if (STRANGE[nat].test(word)) {
        if (!TURN[nat] || (nat === 'ru' && word.length < 2)) {
          seen.miss++;
          continue;
        }
        if (nat === 'uk' && SPELT[word]) {
          if (word !== 'э') seen.alien++;
          seen.found.push({ word, raw: m[0], at: m.index, to: SPELT[word], sure: true });
          continue;
        }
        const { to, sure, spelt } = turned(word, nat);
        const same = SAME[nat].has(word);
        if (nat === 'be' ? LOOK.be.test(word) : nat === 'uk' && UKRAINIAN_KEYS.test(word)) seen.own++;
        const twin = nat === 'uk' && !same && RUSSIAN_END.test(word) && !SHORT_OWN.test(word);
        const often = lang.zipf(nat, to);
        const last = nat === 'ru' ? /^[^ієї]{2,}і$/.test(word) : nat === 'uk' && /^[^ыэъё]+ы$/.test(word);
        if (sure && !last && !named && word !== 'ті') seen.inner++;
        seen.found.push({ word, raw: m[0], at: m.index, to, sure, spelt, twin, same, named });
        if (named) seen.miss += sure ? 0 : 0.5;
        else if (same) seen[nat === 'uk' ? 'alien' : 'open']++;
        else if (sure && twin) seen.twins++;
        else if (sure) {
          seen.conv++;
          seen.best = Math.max(seen.best, often);
          if (often >= (nat !== 'ru' ? (last ? 4.8 : 3) : last ? 5.5 : 3.5)) seen.strong++;
        } else if (spelt) seen.spelt++;
        else seen.miss++;
      } else if (TOLD[nat].has(word) || (MORE[nat] && MORE[nat].has(word)) || (HOME[nat] && HOME[nat].test(word))) seen.own++;
      else if (word.length > 1 && lang.zipf(nat, word) < 2.5 && !lang.validWord(nat, word)) {
        seen.unheard++;
        if (FOREIGN_LOOK[nat].test(word)) seen.alien++;
        else if (nat === 'be' && LOOK.be.test(word)) seen.own++;
      } else if (LOOK[nat] && LOOK[nat].test(word)) seen.own++;
      else if (word.length > 3) seen.heard++;
    }
    seen.fluent = seen.heard > 1 && seen.heard >= 3 * seen.unheard ? (seen.unheard === 0 ? 2 : 1) : 0;
    seen.against = seen.alien + seen.spelt + (nat === 'uk' ? Math.max(0, seen.miss - seen.conv) : seen.miss > seen.conv / 4 ? seen.miss : 0);
    if (nat === 'ru' && seen.against === 0 && ((seen.unheard === 0 && seen.words > 2 && seen.inner > 0) || (seen.own > 0 && seen.conv + seen.open > 0 && seen.unheard === 0))) seen.strong++;
    seen.twinned = seen.twins > 0 && seen.against === 0 && seen.own + seen.strong > 1 && seen.unheard === 0;
    if (!seen.twinned) seen.against += seen.twins;
    seen.pure = seen.against === 0 && (seen.strong > 0 || seen.own > 1);
    return seen;
  }

  function clearly(r, nat, trend) {
    const own = r.own + r.strong + trend;
    if (r.native > 0 || own <= r.against || r.unheard * 5 > r.words + 1) return false;
    if (nat === 'be') return r.own > 0 || r.strong > 1 || (r.strong > 0 && r.unheard === 0);
    if (nat !== 'ru') return true;
    return own + r.fluent > 1 || (r.words < 3 && (r.best >= 4.5 || (r.best >= 3.5 && r.inner > 0 && r.heard > 0 && r.unheard === 0)));
  }

  function check(text) {
    const nat = pair.native();
    if (!STRANGE[nat] || !/[\u0400-\u04ff]/.test(text)) return { out: text, changes: [], spans: [] };
    const lines = [...text.matchAll(/[^.!?…\n]+[.!?…\n]*|[.!?…\n]+/g)].map(([line]) => ({ line, ...read(line, nat) }));
    for (const r of lines) r.strange = r.against > r.own + r.strong && (r.against > 1 || (r.own + r.strong === 0 && r.unheard > (nat === 'ru' && r.miss < 1 ? 1 : 0)));
    const trend = lines.some(r => r.strong > 0 && !r.strange && clearly(r, nat, 0)) && !lines.some(r => r.strange) ? 1 : 0;
    const changes = [];
    const spans = [];
    let out = '';
    for (const r of lines) {
      if (r.strange) {
        spans.push([out.length, out.length + r.line.length]);
        out += r.line;
        continue;
      }
      const list = r.found.length && clearly(r, nat, trend) ? r.found.filter(f => (f.same ? nat === 'ru' : f.named ? r.pure : f.twin ? r.twinned : f.sure || r.pure || (f.spelt && r.alien === 0 && r.own > 0))) : [];
      if (nat === 'uk' && r.native > 0 && r.unheard === 0 && r.miss === 0 && r.own > r.alien) {
        for (const f of r.found) {
          const plain = SPELT[f.word] || f.word.replace(/ы/g, 'и');
          if (f.word !== 'э' && plain !== f.word && !/[ыэъ]/.test(plain) && (SPELT[f.word] || f.twin) && lang.zipf('uk', plain) >= 3.5) list.push({ ...f, to: plain });
        }
      }
      let at = 0;
      let made = '';
      for (const f of list) {
        const plain = f.twin && r.strong === 0 ? f.word.replace(/ы/g, 'и') : '';
        if (plain && lang.zipf(nat, plain) > lang.zipf(nat, f.to)) f.to = plain;
        const to = f.raw === f.raw.toUpperCase() && f.raw.length > 1 ? f.to.toUpperCase() : f.raw[0] !== f.word[0] ? f.to[0].toUpperCase() + f.to.slice(1) : f.to;
        made += r.line.slice(at, f.at) + to;
        at = f.at + f.raw.length;
        changes.push({ from: f.raw, to, index: out.length + made.length - to.length, options: [], why: 'опечатка' });
      }
      out += made + r.line.slice(at);
    }
    return { out, changes, spans };
  }

  function english(text) {
    const map = TURN[pair.native()];
    if (!map || /[A-Za-z]/.test(text) || text.length > MAX_FIX_CHARS || !new RegExp(`[${Object.keys(map).join('')}]`, 'i').test(text)) return null;
    const made = smartConvert([...text].map(ch => {
      const to = map[ch.toLowerCase()];
      return to ? (ch === ch.toLowerCase() ? to : to.toUpperCase()) : ch;
    }).join(''));
    if (!made.changed || /[\u0400-\u04ff]/.test(made.out)) return null;
    const words = made.out.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) || [];
    return words.filter(w => lang.zipf('en', w) >= 3).length * 10 >= words.length * 7 ? made : null;
  }

  function whole(text) {
    if (/[A-Za-z]/.test(text) || text.length > MAX_FIX_CHARS) return false;
    const { spans } = check(text);
    return spans.length > 0 && spans.reduce((sum, [a, z]) => sum + z - a, 0) === text.length;
  }

  return { check, whole, english, inside: (spans, at) => spans.some(([a, z]) => at >= a && at < z) };
})();

function fixText(text) {
  const read = kindred.check(text);
  if (!read.spans.length && !read.changes.length) return mendText(text);
  const names = [];
  const changes = [...read.changes];
  let out = '';
  let at = 0;
  for (const [a, z] of [...read.spans, [read.out.length, read.out.length]]) {
    const part = read.out.slice(at, a);
    const done = /[\p{L}\p{N}]/u.test(part) ? mendText(part) : { out: part, names: [], changes: [] };
    out += done.out + read.out.slice(a, z);
    names.push(...done.names);
    changes.push(...done.changes);
    at = z;
  }
  if (read.changes.length) names.unshift(T('fix_spelling'));
  return { out, names: unique(names), changes };
}

function mendText(text) {
  const latinized = serbian.check(text);
  if (latinized) return latinized;
  const accented = latin.restores() ? latin.accents(text) : { out: text, changes: [] };
  const spelled = speller.check(accented.out);
  const spaced = spacing.check(spelled.out);
  const grammatical = grammar.check(spaced.out, { capitals: false });
  const titled = german.check(grammatical.out);
  const paused = pair.native() === 'ru' ? commas.check(grammatical.out) : near.pauses(titled.out, pair.native());
  const english = near.pauses(paused.out, 'en');
  const punctuated = { out: english.out, count: paused.count + english.count };
  const names = [
    accented.changes.length && T('fix_accents'),
    spelled.changes.length && T('fix_spelling'),
    spaced.count && T('fix_spaces'),
    grammatical.apostrophes && T('fix_apostrophes'),
    (grammatical.capitals || titled.count) && T('fix_capitals'),
    punctuated.count && T('fix_commas'),
    paused.dashes && T('fix_other'),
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
  const spoken = kindred.english(caps === 2 ? flipped : text);
  const turned = spoken || smartConvert(caps === 2 ? flipped : text);
  const auto = !spoken && turned.changed && kindred.whole(text) ? { ...turned, out: text, changed: false, stats: { 'ru>en': 0, 'en>ru': 0 } } : turned;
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
    if (caps) add('caps', caps === 2 ? T('row_ignore_caps') : T('row_bothcaps'), smartConvert(caps === 2 ? text : flipped).out);
    add('translit', T('row_translit', { lang: pair.short(pair.native()) }), translit.convert(text));
  }

  let main = rows.find(r => r.id === 'fix') || rows.find(r => r.id === 'auto') || null;
  const abroad = short ? kindred.check((main || rows[0]).text).spans : [];
  const picks = short ? speller.flag((main || rows[0]).text).filter(p => !kindred.inside(abroad, p.index)) : [];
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

function curl(view, text) {
  const had = text.match(APOSTROPHE);
  const most = had.filter(ch => ch === '’').length * 2 >= had.length ? '’' : "'";
  for (const row of view.rows) {
    const same = (row.text.match(APOSTROPHE) || []).length === had.length;
    let n = 0;
    row.text = row.text.replace(APOSTROPHE, () => (same ? had[n++] : most));
    row.marks = row.marks.map(m => {
      const now = row.text.slice(m.s, m.e);
      const bend = s => (typeof s !== 'string' ? s : s === straight(now) ? now : s.replace(APOSTROPHE, most));
      const mark = { ...m };
      for (const k of ['orig', 'from', 'def']) if (k in m) mark[k] = bend(m[k]);
      if (m.alts) mark.alts = m.alts.map(bend);
      return mark;
    });
  }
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
  let text = raw.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').replace(/[\u00ad\u2060\ufeff]/g, '').normalize('NFC');
  if (!/[\u0e00-\u0eff\u1000-\u109f\u1780-\u17ff]/.test(text)) text = text.replace(/\u200b/g, '');
  if (!/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(text)) text = text.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
  return text;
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
  const plain = straight(text);
  const view = variants(plain);
  if (plain !== text) curl(view, text);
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

const complaint = stderr => stderr.split('\n').filter(line => line.trim() && !line.startsWith('KLC-')).join('\n').slice(0, 1200);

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
        resolve({ status: 0, stderr, crash: CRASHES.has(signal) ? signal : '' });
        return;
      }
      if (status !== 0 && status !== PICK_EXIT) {
        notify(T('notify_window_failed'));
        log(`window exited with code ${status}: ${complaint(stderr)}`);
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
    saveText(SETUP_PATH, JSON.stringify({ desktop: res.desktop || process.platform, key: res.key || '', ok: Boolean(res.ok), cmd: launchArgs().join(' '), at: new Date().toISOString() }, null, 1));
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
    notify(hint ? T('notify_bothhint', { text: absent, hint }) : absent);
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
  if (done && done.crash && !box.done) {
    notify(T('notify_window_failed'));
    log(`window crashed with ${done.crash}: ${complaint(done.stderr)}`);
  }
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
  module.exports = { store, layouts, lang, speller, near, sense, pause, german, serbian, smart, latin, marks, spacing, grammar, commas, clipboard, translit, viewFor, editPairs, pairs, pair, i18n, packsView, VERSION };
}
