const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const S = 1.5;
const W = 1440;
const H = 1200;
const BAND = 240;
const THEMES = ['graphite', 'latte', 'dawn', 'notebook', 'marshmallow', 'brutal', 'retro', 'neon'];

const SCENES = {
  en: {
    langs: 'de-en',
    ui: 'en',
    title: 'Message',
    text: 'hallo yusammen! gestern habe ich den Bericht endlcih fertig gemacht und an meinen Chef geschcikt. er meinte, dass alles gut ausieht, aber wir m[ssen noch ein paar Grafiken hinyuf[gen und die Yahlen im Abschnitt [ber das Budget pr[fen. k;nnen wir mrogen nach dem Mittagessen telefonierne_',
    look: 'aussieht',
    capitals: ['hallo', 'gestern'],
    say: {
      copy: 'Copy the text',
      open: 'Open KLC',
      fixed: 'German typed on an English keyboard: layout and typos fixed',
      look: 'Click a marked word to see the other options',
      caps: 'Capital letters: one at a time or all at once',
      settings: 'Settings: languages, size and 18 styles',
      styles: 'Point at a style to try it',
      enter: 'Copy the fix',
      paste: 'Paste it',
      end: 'Wrong layout, typos and accents fixed in 46 languages',
    },
  },
  ru: {
    langs: 'ru-en',
    ui: 'ru',
    title: 'Сообщение',
    text: 'ghbdtn! dxthf yfrjyw pfrjyxbk jnxtn gj ghjtrne b jngfhdbk tuj yfxfkmyrbe/ jy crfpfk xnj dct dsuzlbn [jhjij yj ye;yj lj,fdbnm gfhe uhafbrjd b ghjdhtbnm wbahs d hfpltkt ghj ,.l;tn/ lfdfq cjpdjybvcz pfdnhf gjckt j,tlf b j,celbv xnj tot vj;yj ekexibnm/',
    look: 'начальнику',
    comma: true,
    capitals: ['привет', 'вчера'],
    say: {
      copy: 'Скопируй текст',
      open: 'Открой KLC',
      fixed: 'Раскладка и опечатки исправлены, запятые расставлены',
      look: 'Нажми на отмеченное слово, чтобы увидеть варианты',
      comma: 'Запятую можно оставить или убрать',
      caps: 'Заглавные буквы: по одной или все сразу',
      settings: 'Настройки: языки, размер и 18 стилей',
      styles: 'Наведи на стиль, чтобы примерить его',
      enter: 'Скопируй исправленный текст',
      paste: 'Вставь',
      end: 'Раскладка, опечатки и буквы с диакритикой на 46 языках',
    },
  },
};

const KEYS = {
  copy: [['Windows', ['Ctrl', 'C']], ['Linux', ['Ctrl', 'C']], ['macOS', ['⌘ Cmd', 'C']]],
  open: [['Windows', ['Win', 'C']], ['Linux', ['Super', 'C']], ['macOS', ['⌃ Control', '⌥ Option', 'C']]],
  paste: [['Windows', ['Ctrl', 'V']], ['Linux', ['Ctrl', 'V']], ['macOS', ['⌘ Cmd', 'V']]],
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

async function record(ctx, qml, code) {
  const scene = SCENES[code];
  const say = scene.say;
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'klc-video-'));
  const n = freeDisplay();
  const home = path.join(work, 'home');
  const env = { PATH: process.env.PATH, LANG: 'C.UTF-8', HOME: home, XDG_DATA_HOME: path.join(home, '.local', 'share'), XDG_CACHE_HOME: path.join(home, '.cache'), XDG_CONFIG_HOME: path.join(home, '.config'), XDG_RUNTIME_DIR: path.join(work, 'run'), DISPLAY: `:${n}`, QT_SCALE_FACTOR: String(S), XCURSOR_THEME: 'Adwaita', XCURSOR_SIZE: '36' };
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 });
  const procs = [];
  const start = (cmd, args, extra = {}) => {
    const p = spawn(cmd, args, { env: { ...env, ...extra.env }, stdio: extra.stdio || 'ignore' });
    procs.push(p);
    return p;
  };
  const x = (...args) => spawnSync('xdotool', args, { env, encoding: 'utf8' }).stdout || '';
  const data = path.join(home, '.local', 'share', 'klc');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'ui.json'), JSON.stringify({ langs: scene.langs, uiLang: scene.ui, scale: 1.25 }));
  fs.writeFileSync(path.join(data, 'update.json'), JSON.stringify({ off: true }));
  const debug = path.join(work, 'qml.log');
  const stateFile = path.join(work, 'state.json');
  const logo = path.join(work, 'klc.png');
  spawnSync('rsvg-convert', ['-w', '320', '-h', '320', '-o', logo, path.join(ctx.root, 'ui', 'klc.svg')], { stdio: 'ignore' });
  let state = { logo: fs.existsSync(logo) ? `file://${logo}` : '', text: scene.text, title: scene.title, selected: false, caption: '', keys: [], platforms: [], shadow: null, end: false, endTitle: say.end };
  const set = patch => {
    state = { ...state, ...patch };
    fs.writeFileSync(`${stateFile}.tmp`, JSON.stringify(state));
    fs.renameSync(`${stateFile}.tmp`, stateFile);
  };
  const caption = (text, extra = {}) => set({ caption: text, keys: [], platforms: [], ...extra });
  const raw = path.join(work, 'raw.mkv');
  const mp4 = path.join(ctx.root, 'docs', `klc-demo-${code}.mp4`);
  const webp = path.join(ctx.root, '.github', `klc-demo-${code}.webp`);
  let mouse = [W * S / 2, (H - 60) * S];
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
  const klcWindow = () => x('search', '--name', '^KLC [0-9]').trim().split('\n').filter(Boolean).pop() || '';
  const geometry = id => {
    const out = x('getwindowgeometry', id);
    const pos = /Position: (-?\d+),(-?\d+)/.exec(out);
    const size = /Geometry: (\d+)x(\d+)/.exec(out);
    return pos && size ? [Number(pos[1]), Number(pos[2]), Number(size[1]), Number(size[2])] : null;
  };
  const layout = () => {
    let text = '';
    try {
      text = fs.readFileSync(debug, 'utf8');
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
  const waitFor = async (test, ms, what) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      const v = test();
      if (v) return v;
      await sleep(100);
    }
    throw new Error(`${what} did not happen`);
  };
  let id = '';
  let hide = false;
  const toScreen = (r, fx = 0.5, fy = 0.5) => {
    const g = geometry(id);
    return [Math.round(g[0] + (r[0] + r[2] * fx) * S), Math.round(g[1] + (r[1] + r[3] * fy) * S)];
  };
  const rect = name => {
    const m = layout();
    return m && m[name] ? m[name] : null;
  };
  const item = async name => {
    const map = await waitFor(() => {
      const m = layout();
      return m && m[name] ? m : null;
    }, 8000, `${name} on screen`);
    return toScreen(map[name]);
  };
  const mark = async word => {
    const hit = await waitFor(() => {
      const m = layout();
      return m && (m.marks || []).find(k => k[5] === word);
    }, 8000, `the marked word «${word}»`);
    return toScreen(hit);
  };
  const place = () => {
    const g = geometry(id);
    if (!g) return;
    hide = false;
    set({ shadow: [g[0] / S, g[1] / S, g[2] / S, g[3] / S] });
  };
  const click = async (px, py, ms = 500) => {
    await glide(px, py, ms);
    await sleep(220);
    x('click', '1');
  };
  const pick = async (word, option, pause = 900) => {
    const [mx, my] = await mark(word);
    await click(mx, my, 520);
    await sleep(pause);
    const [ox, oy] = await item(`opt:${option}`);
    await glide(ox, oy, 380);
    await sleep(500);
    x('click', '1');
    await sleep(900);
  };
  let recorder = null;
  let track = null;
  let app = null;
  try {
    console.log(`${code}: recording on a virtual screen :${n}`);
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
    await sleep(1500);
    x('mousemove', String(mouse[0]), String(mouse[1]));
    recorder = start('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-draw_mouse', '1', '-framerate', '30', '-video_size', `${W * S}x${H * S}`, '-i', `:${n}`, '-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '0', raw], { stdio: ['pipe', 'ignore', 'inherit'] });
    await sleep(1500);
    caption(say.copy, { selected: true, platforms: KEYS.copy });
    const clip = spawn('xclip', ['-selection', 'clipboard'], { env, stdio: ['pipe', 'ignore', 'ignore'] });
    clip.stdin.end(scene.text);
    await sleep(3800);
    caption(say.open, { platforms: KEYS.open });
    await sleep(2200);
    app = start(process.execPath, [path.join(ctx.root, 'klc.js')], { env: { KLC_NO_SETUP: '1', KLC_VIDEO: String(BAND), KLC_DEBUG: debug } });
    id = await waitFor(klcWindow, 30000, 'the KLC window');
    place();
    await waitFor(() => (layout() || {}).copy, 30000, 'the fixed text');
    place();
    track = setInterval(() => {
      const g = geometry(id);
      const box = g && [g[0] / S, g[1] / S, g[2] / S, g[3] / S];
      if (box && !hide && JSON.stringify(box) !== JSON.stringify(state.shadow)) set({ shadow: box });
    }, 80);
    await sleep(1800);
    set({ selected: false });
    caption(say.fixed);
    await sleep(4500);
    caption(say.look);
    await sleep(1200);
    await pick(scene.look, 0, 2600);
    if (scene.comma) {
      caption(say.comma);
      await sleep(1200);
      await pick(',', 0, 2200);
    }
    caption(say.caps);
    await sleep(1200);
    await pick(scene.capitals[0], 1, 1300);
    await pick(scene.capitals[1], 'all', 2200);
    await sleep(1600);
    caption(say.settings);
    await sleep(1500);
    let [sx, sy] = await item('settings');
    await glide(sx, sy, 700);
    await sleep(300);
    hide = true;
    set({ shadow: null });
    x('click', '1');
    await waitFor(() => (layout() || {})['theme:neon'], 8000, 'the settings panel');
    await sleep(500);
    place();
    await sleep(900);
    caption(say.styles);
    await sleep(1200);
    for (const key of THEMES) {
      await item(`theme:${key}`);
      const view = rect('gallery');
      const shown = r => r && view && r[1] >= view[1] && r[1] + r[3] <= view[1] + view[3];
      let tile = rect(`theme:${key}`);
      if (view && !shown(tile)) {
        const [vx, vy] = toScreen(view);
        await glide(vx, vy, 260);
        for (let i = 0; i < 30 && !shown(tile); i++) {
          x('click', tile[1] < view[1] ? '4' : '5');
          await sleep(160);
          tile = rect(`theme:${key}`) || tile;
        }
        await sleep(300);
        tile = rect(`theme:${key}`) || tile;
      }
      if (!shown(tile)) continue;
      const [tx, ty] = toScreen(tile);
      await glide(tx, ty, 420);
      await sleep(1500);
    }
    [sx, sy] = await item('done');
    await glide(sx, sy, 600);
    await sleep(300);
    hide = true;
    set({ shadow: null });
    x('click', '1');
    await sleep(900);
    place();
    const [cx, cy] = await item('copy');
    await glide(cx - 220, cy - 60, 600);
    caption(say.enter, { keys: ['Enter'] });
    await sleep(2500);
    x('key', 'Return');
    await waitFor(() => app.exitCode !== null, 15000, 'the window closing');
    clearInterval(track);
    caption('', { shadow: null });
    await sleep(600);
    const fixed = spawnSync('xclip', ['-o', '-selection', 'clipboard'], { env, encoding: 'utf8' }).stdout || '';
    if (!fixed || fixed === scene.text) throw new Error('KLC did not copy the fix');
    await glide(Math.round(W * S * 0.93), Math.round((H - 60) * S), 500);
    caption(say.paste, { platforms: KEYS.paste });
    await sleep(1600);
    set({ text: fixed });
    await sleep(4000);
    caption('', { end: true });
    await sleep(4500);
    recorder.stdin.end('q');
    await new Promise(r => recorder.on('exit', r));
    recorder = null;
    const enc = (args, what) => {
      const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', raw, ...args], { stdio: 'inherit' });
      if (r.status !== 0) throw new Error(`ffmpeg could not make ${what}`);
    };
    enc(['-vf', `scale=${W}:${H}:flags=lanczos`, '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-tune', 'stillimage', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4], path.basename(mp4));
    enc(['-vf', 'fps=15,scale=1200:-2:flags=lanczos', '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '82', '-compression_level', '4', '-loop', '0', '-an', webp], path.basename(webp));
    return [mp4, webp];
  } catch (err) {
    const shot = path.join(ctx.out, `video-${code}-failed.png`);
    spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'x11grab', '-video_size', `${W * S}x${H * S}`, '-i', `:${n}`, '-frames:v', '1', shot], { stdio: 'ignore' });
    throw new Error(`${code}: ${err.message} (the screen at that moment: ${path.relative(ctx.root, shot)})`);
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

module.exports = async function video(ctx) {
  const qml = qmlTool();
  if (!qml) throw new Error('qml from Qt 6 is missing (Arch: qt6-declarative, Debian/Ubuntu: qml6-module-qtquick and qt6-declarative-dev-tools)');
  fs.mkdirSync(ctx.out, { recursive: true });
  fs.mkdirSync(path.join(ctx.root, 'docs'), { recursive: true });
  console.log('Two demo videos: English interface with German text, Russian interface with Russian text. A few minutes.');
  const made = [];
  for (const code of Object.keys(SCENES)) made.push(...(await record(ctx, qml, code)));
  const mb = f => (fs.statSync(f).size / 1048576).toFixed(1);
  for (const f of made) console.log(`  ${path.relative(ctx.root, f)}  ${mb(f)} MB`);
  console.log('README.md shows the .webp files; the .mp4 files are the player page (docs/index.html, GitHub Pages).');
  return [];
};
