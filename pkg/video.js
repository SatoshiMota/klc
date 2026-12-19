const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const S = 1.5;
const W = 1120;
const H = 700;
const LOW = 150;
const STYLES = ['light', 'graphite', 'latte', 'nord', 'tokyo', 'rosepine', 'notebook', 'brutal', 'neon'];

const KEYS = {
  copy: [['Windows', ['Ctrl', 'C']], ['Linux', ['Ctrl', 'C']], ['macOS', ['⌘', 'C']]],
  open: [['Windows', ['Win', 'C']], ['Linux', ['Super', 'C']], ['macOS', ['⌃', '⌥', 'C']]],
  paste: [['Windows', ['Ctrl', 'V']], ['Linux', ['Ctrl', 'V']], ['macOS', ['⌘', 'V']]],
};

const CHATS = [
  {
    langs: 'ru-en',
    name: 'Аня',
    avatar: '#e0703a',
    before: [{ me: false, text: 'Мы с ребятами собираемся у меня в субботу' }, { me: true, text: 'Круто! Во сколько?' }, { me: false, text: 'В семь. Ты придёшь?' }],
    typed: 'Lf? jxtym [jxe! <ele d ctvm? pf[dfxe njhn',
  },
  {
    langs: 'de-en',
    name: 'Lena',
    avatar: '#3f9a6b',
    before: [{ me: false, text: 'Hast du mein Paket bekommen?' }, { me: true, text: 'Ja, heute Morgen!' }, { me: false, text: 'Liebe Grüße aus Berlin!' }],
    typed: 'Vielen Dank f[r die Gr[-e! Bis n\'chste Woche',
  },
];

const OPTIONS = {
  en: {
    langs: 'de-en',
    text: 'hallo zusammen! ich habe deinen Brief gelsen, er ist wirklich sch;n. k;nnen wir mrogen telefonieren_',
    look: 'gelsen',
    choose: 'gelesen',
    capital: 'hallo',
    say: { look: 'Yellow means KLC is not sure. Click to choose', caps: 'Capital letters: one at a time or all at once', done: 'Enter copies the result' },
  },
  ru: {
    langs: 'ru-en',
    text: 'ghbdtn! dxthf z jltk rehnre b gjitk uekznm c cj,frjq/ yf ekbwt ,skj [jkjlyj? yj rhfcbdj',
    look: 'надел',
    choose: 'надел',
    capital: 'привет',
    say: { look: 'Нажми на исправленное слово: KLC объяснит правку', caps: 'Заглавные буквы: по одной или все сразу', done: 'Enter копирует результат' },
  },
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

function qmlTool() {
  for (const c of ['qml6', 'qml', '/usr/lib/qt6/bin/qml', '/usr/lib64/qt6/bin/qml']) {
    const r = spawnSync(c, ['--help'], { stdio: 'ignore' });
    if (!r.error) return c;
  }
  return null;
}

function freeDisplay() {
  for (let n = 91; n < 140; n++) if (!fs.existsSync(`/tmp/.X${n}-lock`) && !fs.existsSync(`/tmp/.X11-unix/X${n}`)) return n;
  throw new Error('no free X display number');
}

async function session(ctx, qml, name, body) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'klc-video-'));
  const n = freeDisplay();
  const home = path.join(work, 'home');
  const env = { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_CACHE_HOME: path.join(home, '.cache'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_RUNTIME_DIR: path.join(work, 'run'), DISPLAY: `:${n}`, QT_SCALE_FACTOR: String(S), XCURSOR_THEME: 'Adwaita', XCURSOR_SIZE: '36' };
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 });
  const data = path.join(home, '.local', 'share', 'klc');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'update.json'), JSON.stringify({ off: true }));
  const procs = [];
  const start = (cmd, args, extra = {}) => {
    const p = spawn(cmd, args, { env: { ...env, ...extra.env }, stdio: extra.stdio || 'ignore' });
    procs.push(p);
    return p;
  };
  const x = (...args) => spawnSync('xdotool', args, { env, encoding: 'utf8' }).stdout || '';
  const stateFile = path.join(work, 'state.json');
  let state = { chat: false, messages: [], input: '', typing: 0, selected: false, keys: [], platforms: [], caption: '', shadow: null, dim: false, low: 0, cursor: false };
  const set = patch => {
    state = { ...state, ...patch };
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state));
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  const waitFor = async (test, ms, what) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const v = test();
      if (v) return v;
      await sleep(50);
    }
    throw new Error(`${what} did not happen`);
  };
  let mouse = [Math.round(W * S * 0.97), Math.round(H * S * 0.6)];
  const glide = async (tx, ty, ms = 450) => {
    const steps = Math.max(10, Math.round(ms / 16));
    const [fx, fy] = mouse;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      x('mousemove', String(Math.round(fx + (tx - fx) * e)), String(Math.round(fy + (ty - fy) * e)));
      await sleep(14);
    }
    mouse = [tx, ty];
  };
  const app = { scale: 1.2 };
  const geometry = id => {
    const out = x('getwindowgeometry', id);
    const pos = /Position: (-?\d+),(-?\d+)/.exec(out);
    const size = /Geometry: (\d+)x(\d+)/.exec(out);
    return pos && size ? [Number(pos[1]), Number(pos[2]), Number(size[1]), Number(size[2])] : null;
  };
  const layout = () => {
    let text = '';
    try {
      text = fs.readFileSync(app.debug, 'utf8');
    } catch {}
    const lines = text.split('\n').filter(l => l.includes('KLC-VIDEO {') && l.trim().endsWith('}'));
    if (!lines.length) return null;
    const last = lines[lines.length - 1];
    try {
      return JSON.parse(last.slice(last.indexOf('KLC-VIDEO ') + 10));
    } catch {
      return null;
    }
  };
  const toScreen = (r, fx = 0.5, fy = 0.5) => {
    const g = geometry(app.id);
    const k = S * app.scale;
    return [Math.round(g[0] + (r[0] + r[2] * fx) * k), Math.round(g[1] + (r[1] + r[3] * fy) * k)];
  };
  const item = async key => {
    const map = await waitFor(() => {
      const m = layout();
      return m && m[key] ? m : null;
    }, 8000, `${key} on screen`);
    return toScreen(map[key]);
  };
  const mark = async word => {
    const hit = await waitFor(() => {
      const m = layout();
      return m && (m.marks || []).find(k => k[5] === word);
    }, 8000, `the marked word «${word}»`);
    return toScreen(hit);
  };
  const click = async (px, py, ms = 500) => {
    await glide(px, py, ms);
    await sleep(160);
    x('click', '1');
  };
  const pick = async (word, option, pause = 900) => {
    const [mx, my] = await mark(word);
    await click(mx, my, 560);
    await sleep(pause);
    let key = `opt:${option}`;
    if (typeof option === 'string' && option !== 'all' && option !== 'cap') {
      const map = await waitFor(() => {
        const m = layout();
        return m && m.alts && m.alts.includes(option) ? m : null;
      }, 8000, `the option «${option}»`);
      key = `opt:${map.alts.indexOf(option)}`;
    }
    const [ox, oy] = await item(key);
    await glide(ox, oy, 380);
    await sleep(420);
    x('click', '1');
    await sleep(650);
  };
  let track = null;
  const shadow = () => {
    const g = app.id && geometry(app.id);
    const box = g && [g[0] / S, g[1] / S, g[2] / S, g[3] / S];
    if (box && JSON.stringify(box) !== JSON.stringify(state.shadow)) set({ shadow: box });
  };
  const open = async (langs, text, ui, extra = {}) => {
    app.scale = extra.scale || 1.2;
    fs.writeFileSync(path.join(data, 'ui.json'), JSON.stringify({ langs, uiLang: ui, scale: 1.25, width: extra.width || 760, theme: extra.theme || 'light' }));
    const clip = spawn('xclip', ['-selection', 'clipboard'], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    clip.stdin.end(text);
    await new Promise(r => clip.on('exit', r));
    app.debug = path.join(work, `qml-${Date.now()}.log`);
    const band = Math.round(((extra.low === undefined ? LOW : extra.low) * S) / (S * app.scale));
    app.proc = start(process.execPath, [path.join(ctx.root, 'klc.js')], { env: { KLC_NO_SETUP: '1', KLC_VIDEO: String(Math.max(1, band)), KLC_DEBUG: app.debug, QT_SCALE_FACTOR: String(S * app.scale) } });
    app.id = await waitFor(() => x('search', '--onlyvisible', '--name', '^KLC [0-9]').trim().split('\n').filter(Boolean).pop() || '', 30000, 'the KLC window');
    await waitFor(() => (layout() || {}).copy, 30000, 'the fixed text');
    await sleep(120);
    shadow();
    track = setInterval(shadow, 50);
  };
  const close = async (key, after = {}) => {
    const id = app.id;
    x('key', key);
    await waitFor(() => !x('search', '--onlyvisible', '--name', '^KLC [0-9]').split('\n').includes(id), 15000, 'the window closing');
    clearInterval(track);
    app.id = '';
    set({ shadow: null, ...after });
    await waitFor(() => app.proc.exitCode !== null, 15000, 'KLC exiting');
  };
  const warm = langs => {
    const r = spawnSync(process.execPath, ['-e', "require(process.argv[1]).viewFor('x')", path.join(ctx.root, 'klc.js')], { env: { ...env, KLC_LANGS: langs }, stdio: 'ignore' });
    if (r.status !== 0) throw new Error(`could not load ${langs}`);
  };
  const raw = path.join(work, 'raw.mkv');
  let recorder = null;
  const record = async () => {
    recorder = start('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-draw_mouse', '1', '-framerate', '30', '-video_size', `${W * S}x${H * S}`, '-i', `:${n}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', raw], { stdio: ['pipe', 'ignore', 'inherit'] });
    await sleep(600);
  };
  const stop = async () => {
    recorder.stdin.end('q');
    await new Promise(r => recorder.on('exit', r));
    recorder = null;
  };
  const grab = file => spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-draw_mouse', '0', '-video_size', `${W * S}x${H * S}`, '-i', `:${n}`, '-frames:v', '1', file], { stdio: 'ignore' });
  const pasted = () => spawnSync('xclip', ['-o', '-selection', 'clipboard'], { env, encoding: 'utf8' }).stdout || '';
  const where = () => (app.id ? geometry(app.id) : null);
  try {
    console.log(`  ${name}`);
    start('Xvfb', [`:${n}`, '-screen', '0', `${W * S}x${H * S}x24`, '-nolisten', 'tcp']);
    await waitFor(() => spawnSync('xdotool', ['getdisplaygeometry'], { env }).status === 0, 10000, 'Xvfb start');
    set({});
    const stageLog = path.join(work, 'stage.log');
    for (let attempt = 1; ; attempt++) {
      const stage = start(qml, [path.join(__dirname, 'video.qml'), '--', stateFile], { env: { QML_XHR_ALLOW_FILE_READ: '1' }, stdio: ['ignore', 'ignore', fs.openSync(stageLog, 'a')] });
      const until = Date.now() + 15000;
      while (Date.now() < until && stage.exitCode === null && !x('search', '--name', '^klc-video-stage$').trim()) await sleep(150);
      if (stage.exitCode === null && x('search', '--name', '^klc-video-stage$').trim()) break;
      stage.kill();
      if (attempt === 3) throw new Error(`the stage window did not open: ${fs.readFileSync(stageLog, 'utf8').trim().split('\n').slice(-3).join(' | ')}`);
      await sleep(1000);
    }
    spawnSync('xsetroot', ['-cursor_name', 'left_ptr'], { env, stdio: 'ignore' });
    x('mousemove', String(mouse[0]), String(mouse[1]));
    await sleep(1000);
    return await body({ set, sleep, glide, click, pick, mark, item, open, close, warm, record, stop, grab, pasted, where, raw, work, get state() { return state; } });
  } catch (err) {
    const shot = path.join(ctx.out, `video-${name.split(':')[0].replace(/\W+/g, '-')}-failed.png`);
    grab(shot);
    throw new Error(`${name}: ${err.message} (the screen at that moment: ${path.relative(ctx.root, shot)})`);
  } finally {
    clearInterval(track);
    if (recorder) {
      const done = new Promise(r => recorder.on('exit', r));
      recorder.stdin.end('q');
      await Promise.race([done, sleep(5000)]);
      if (recorder.exitCode === null) recorder.kill('SIGKILL');
    }
    for (const p of procs.reverse()) if (p.exitCode === null) p.kill();
    await sleep(300);
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function webp(raw, out, skip = 0) {
  if (process.env.KLC_VIDEO_RAW) fs.copyFileSync(raw, path.join(process.env.KLC_VIDEO_RAW, `${path.basename(out, '.webp')}.mkv`));
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-ss', String(skip), '-i', raw, '-vf', `fps=24,scale=${W}:-2:flags=lanczos`, '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '82', '-compression_level', '5', '-loop', '0', '-an', out], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`ffmpeg could not make ${path.basename(out)}`);
}

async function hero(ctx, qml, ui) {
  const out = path.join(ctx.out, 'media', `klc-demo-${ui}.webp`);
  await session(ctx, qml, `${path.basename(out)}: a message typed in the wrong layout, then German without umlauts`, async s => {
    for (const c of CHATS) s.warm(c.langs);
    const show = c => s.set({ chat: true, name: c.name, status: 'online', avatar: c.avatar, messages: c.before, input: '', typing: 0 });
    show(CHATS[0]);
    await s.sleep(500);
    await s.record();
    for (const [i, c] of CHATS.entries()) {
      const quick = i > 0;
      if (quick) {
        s.set({ chat: false });
        await s.sleep(380);
        show(c);
        await s.sleep(450);
      } else await s.sleep(300);
      s.set({ input: c.typed, typing: quick ? 1100 : 1300 });
      await s.sleep(quick ? 1400 : 1700);
      s.set({ selected: true, platforms: KEYS.copy, low: 0 });
      await s.sleep(quick ? 850 : 1050);
      s.set({ platforms: KEYS.open });
      await s.sleep(300);
      await s.open(c.langs, c.typed, ui);
      s.set({ selected: false, dim: true, platforms: [], low: LOW });
      await s.sleep(quick ? 1700 : 2300);
      s.set({ keys: ['Enter'] });
      await s.sleep(550);
      await s.close('Return', { keys: [], dim: false, platforms: KEYS.paste, low: 0 });
      await s.sleep(350);
      const fixed = s.pasted();
      if (!fixed || fixed === c.typed) throw new Error('KLC did not copy the fix');
      s.set({ input: fixed, typing: 0 });
      await s.sleep(quick ? 600 : 750);
      s.set({ platforms: [] });
      await s.sleep(220);
      s.set({ messages: [...c.before, { me: true, text: fixed }], input: '' });
      await s.sleep(quick ? 1700 : 1200);
    }
    await s.stop();
    webp(s.raw, out, 0.5);
  });
  return [out];
}

async function options(ctx, qml, ui) {
  const out = path.join(ctx.out, 'media', `klc-demo-options-${ui}.webp`);
  const sc = OPTIONS[ui];
  await session(ctx, qml, `${path.basename(out)}: options of a marked word and capital letters`, async s => {
    s.warm(sc.langs);
    s.set({ chat: false, cursor: true });
    await s.open(sc.langs, sc.text, ui, { low: 120, scale: 1.2 });
    await s.record();
    await s.sleep(700);
    s.set({ caption: sc.say.look, low: 120 });
    await s.sleep(700);
    await s.pick(sc.look, sc.choose, 1900);
    await s.sleep(500);
    s.set({ caption: sc.say.caps });
    await s.sleep(600);
    await s.pick(sc.capital, 'all', 1600);
    await s.sleep(900);
    s.set({ caption: sc.say.done, keys: ['Enter'] });
    await s.sleep(1500);
    await s.close('Return', { caption: '', keys: [] });
    await s.sleep(300);
    await s.stop();
    webp(s.raw, out, 0.4);
  });
  return [out];
}

async function styles(ctx, qml) {
  const out = path.join(ctx.out, 'media', 'klc-demo-styles.webp');
  const shots = [];
  await session(ctx, qml, `${path.basename(out)}: ${STYLES.length} window styles`, async s => {
    s.warm('de-en');
    s.set({ chat: false });
    for (const theme of STYLES) {
      await s.open('de-en', 'Vielen Dank f[r die Gr[-e! Bis n\'chste Woche', 'en', { theme, low: 1, scale: 1 });
      await s.sleep(700);
      const g = s.where();
      const file = path.join(s.work, `${theme}.png`);
      s.grab(file);
      shots.push({ file, box: g });
      await s.close('Escape');
    }
    const cols = 3;
    const cell = shots[0].box;
    const gap = 36;
    const rows = Math.ceil(shots.length / cols);
    const tw = cols * cell[2] + (cols + 1) * gap;
    const th = rows * cell[3] + (rows + 1) * gap;
    const args = ['-loglevel', 'error', '-y'];
    for (const sh of shots) args.push('-i', sh.file);
    const parts = shots.map((sh, i) => `[${i}:v]crop=${sh.box[2]}:${sh.box[3]}:${sh.box[0]}:${sh.box[1]}[c${i}]`);
    let chain = `color=c=0xdfe4eb:s=${tw}x${th}[bg0]`;
    shots.forEach((sh, i) => {
      const cx = gap + (i % cols) * (cell[2] + gap);
      const cy = gap + Math.floor(i / cols) * (cell[3] + gap);
      chain += `;[bg${i}][c${i}]overlay=${cx}:${cy}[bg${i + 1}]`;
    });
    const graph = `${parts.join(';')};${chain};[bg${shots.length}]scale=${W}:-2:flags=lanczos[out]`;
    const r = spawnSync('ffmpeg', [...args, '-filter_complex', graph, '-map', '[out]', '-frames:v', '1', '-c:v', 'libwebp', '-quality', '88', out], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error('ffmpeg could not make the styles picture');
  });
  return [out];
}

module.exports = async function video(ctx) {
  const qml = qmlTool();
  if (!qml) throw new Error('qml from Qt 6 is missing (Arch: qt6-declarative, Debian/Ubuntu: qml6-module-qtquick and qt6-declarative-dev-tools)');
  fs.mkdirSync(path.join(ctx.out, 'media'), { recursive: true });
  const only = (process.env.KLC_VIDEO_ONLY || '').split(',').filter(Boolean);
  const want = what => !only.length || only.includes(what);
  console.log('Demo pictures for README.md and README.ru.md. A few minutes.');
  const made = [];
  for (const ui of ['en', 'ru']) {
    if (want(`hero-${ui}`)) made.push(...(await hero(ctx, qml, ui)));
    if (want(`options-${ui}`)) made.push(...(await options(ctx, qml, ui)));
  }
  if (want('styles')) made.push(...(await styles(ctx, qml)));
  const mb = f => (fs.statSync(f).size / 1048576).toFixed(1);
  for (const f of made) console.log(`  ${path.relative(ctx.root, f)}  ${mb(f)} MB`);
  console.log('README.md and README.ru.md show them from the media branch on GitHub; the release commands in RELEASE.md push build/media there.');
  return [];
};
