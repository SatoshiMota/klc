const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { spawnSync, spawn } = require('child_process');

const PKG = __dirname;
const REPO = 'SatoshiMota/klc';
const QT_WIN = '6.12.1';
const QT_MAC = '6.8.3';
const NODE = '24.22.3';
const ZIG = '0.17.1';
const BUNDLE = 'io.github.SatoshiMota.klc';
const QT_REPO = 'https://download.qt.io/online/qtsdkrepository';
const NSIS_POOL = 'https://deb.debian.org/debian/pool/main/n/nsis/';
const ASSETS = ['KLC-windows-x64-setup.exe', 'KLC-windows-install.ps1', 'KLC-linux.deb', 'KLC-linux.rpm', 'PKGBUILD', 'KLC-linux-x64.AppImage', 'KLC-linux-arm64.AppImage', 'KLC-macos-arm64.zip', 'KLC-macos-x64.zip', 'KLC-macos-install.sh'];
const NAMES = { win: 'windows', windows: 'windows', mac: 'mac', macos: 'mac', osx: 'mac', linux: 'linux', langs: 'langs', video: 'video' };
const OWN = { langs: [], video: [], windows: ['KLC-windows-x64-setup.exe'], linux: ['KLC-linux.deb', 'KLC-linux.rpm', 'PKGBUILD', 'KLC-linux-x64.AppImage', 'KLC-linux-arm64.AppImage'], mac: ['KLC-macos-arm64.zip', 'KLC-macos-x64.zip'] };
const SYSTEM = {
  curl: { pacman: 'curl', apt: 'curl', dnf: 'curl' },
  tar: { pacman: 'tar', apt: 'tar', dnf: 'tar' },
  xz: { pacman: 'xz', apt: 'xz-utils', dnf: 'xz' },
  '7z': { pacman: '7zip', apt: 'p7zip-full', dnf: 'p7zip-plugins' },
  'rsvg-convert': { pacman: 'librsvg', apt: 'librsvg2-bin', dnf: 'librsvg2-tools' },
  Xvfb: { pacman: 'xorg-server-xvfb', apt: 'xvfb', dnf: 'xorg-x11-server-Xvfb' },
  xdotool: { pacman: 'xdotool', apt: 'xdotool', dnf: 'xdotool' },
  xclip: { pacman: 'xclip', apt: 'xclip', dnf: 'xclip' },
  mksquashfs: { pacman: 'squashfs-tools', apt: 'squashfs-tools', dnf: 'squashfs-tools' },
  xsetroot: { pacman: 'xorg-xsetroot', apt: 'x11-xserver-utils', dnf: 'xsetroot' },
  ffmpeg: { pacman: 'ffmpeg', apt: 'ffmpeg', dnf: 'ffmpeg' },
  rpmbuild: { pacman: 'rpm-tools', apt: 'rpm', dnf: 'rpm-build' },
};
const NEEDS = {
  langs: [],
  windows: ['curl', 'tar', 'xz', '7z', 'rsvg-convert'],
  mac: ['curl', 'tar', 'xz', '7z', 'rsvg-convert'],
  linux: ['curl', 'tar', 'xz', '7z', 'rsvg-convert', 'rpmbuild', 'mksquashfs'],
  video: ['Xvfb', 'xdotool', 'xclip', 'xsetroot', 'ffmpeg', 'rsvg-convert'],
};
const LINUX_DEBS = {
  x64: [
    ['pool/main/libx/libxcb/libxcb-randr0_1.13.1-2_amd64.deb', '7d5f213e48f27bd1c4b3a4b5e46f4519cf0d2d33403c19dbf3891fbb2a599fc4'],
    ['pool/main/libx/libxcb/libxcb-render0_1.13.1-2_amd64.deb', '7bd78eb3d27de76d43185d68914e938d60f233737f7a05586888072695cab6fb'],
    ['pool/main/libx/libxcb/libxcb-shape0_1.13.1-2_amd64.deb', '971be06832051730a59ef0db4ed49f49efa0539d36f5acf5d1ee0a6e67a1e3bf'],
    ['pool/main/libx/libxcb/libxcb-shm0_1.13.1-2_amd64.deb', 'a7a9927c9b656c253fe6f61497b94aa7332e2270cc30ca67c2925a3ecb61d742'],
    ['pool/main/libx/libxcb/libxcb-sync1_1.13.1-2_amd64.deb', '991807437dc07687ae2622f0e6ee8aff87695e13003921f469e5b6a495f55e3b'],
    ['pool/main/libx/libxcb/libxcb-xfixes0_1.13.1-2_amd64.deb', 'ade907976731e9c80dd87149647eb94197ae5a6d534712f1c18c58192b6a8be4'],
    ['pool/main/libx/libxcb/libxcb-xkb1_1.13.1-2_amd64.deb', '9e5d709c0644ec44b4d73a7fcb48f87e3d0885fc1adaeb419dc6cc2394934754'],
    ['pool/main/libx/libxmu/libxmu6_1.1.2-2+b3_amd64.deb', '912a1bfb3416f18193824a4ffc5fe8a3a6e6781d9f8e50e26400dd36a7ca5bd0'],
    ['pool/main/libx/libxt/libxt6_1.1.5-1+b3_amd64.deb', '5c474aa7c6bef9c8b0a4cf5cb9102c29ba8c5b2b19a59269ab6e2f0a47a5ec59'],
    ['pool/main/w/wl-clipboard/wl-clipboard_2.0.0-1_amd64.deb', '6ca74071832b1b28db97f0fbc311de2f91409c51cdbd497c2e6fbe4d91c53ed1'],
    ['pool/main/x/xcb-util-cursor/libxcb-cursor0_0.1.1-4_amd64.deb', 'bab731cd0143303f77461dd0a03ad20807bd3d767d5d6af6a11ff99c3b7aeac3'],
    ['pool/main/x/xcb-util-image/libxcb-image0_0.4.0-1+b2_amd64.deb', 'ba84ffa64521f1cb49d672f8fb6d8761097239500b17cd7ce591c952f0529ec3'],
    ['pool/main/x/xcb-util-keysyms/libxcb-keysyms1_0.4.0-1+b2_amd64.deb', 'aed1436db9a3e63b10d00c4ed16248b5c82b5dd2963a83a761f406af65eb4b49'],
    ['pool/main/x/xcb-util-renderutil/libxcb-render-util0_0.3.9-1+b1_amd64.deb', 'be4b38a63e65c84e2f1322f044d05a9baa677e0f3dc68b742a0a109a3ff40ae9'],
    ['pool/main/x/xcb-util-wm/libxcb-icccm4_0.4.1-1.1_amd64.deb', 'f323194cb04cd4e5ae064fafec39db6dcf8a431cbd65a0bc53fa6c359862d8ff'],
    ['pool/main/x/xcb-util/libxcb-util0_0.3.8-3+b2_amd64.deb', '175287e26cf38c72c8bbdb3fb1ce8bbea6bd8d5663b6c1cd24795df09da68f5d'],
    ['pool/main/x/xclip/xclip_0.13-1_amd64.deb', '22da2f062f75cf962f0853129a896ccba89d7d0c410f0373a7b622cb9d6b7614'],
  ],
  arm64: [
    ['pool/main/libx/libxcb/libxcb-randr0_1.13.1-2_arm64.deb', '770e66aa32190400ddfa1be0dc9f6132aed3ddee50b8d3ccbc02a7cd93bd2b38'],
    ['pool/main/libx/libxcb/libxcb-render0_1.13.1-2_arm64.deb', '136ba74bdfcb3898f7367405a5a98570b2c935cfd763b6eae7a3dea296d95bdf'],
    ['pool/main/libx/libxcb/libxcb-shape0_1.13.1-2_arm64.deb', 'aff0007db09c556f803f23c41d93ddef45bd352e65457ab824f9be67088aaac0'],
    ['pool/main/libx/libxcb/libxcb-shm0_1.13.1-2_arm64.deb', '494b048da61222fd1583451389044e06124605d8fb07e1c05480245116f6d8b6'],
    ['pool/main/libx/libxcb/libxcb-sync1_1.13.1-2_arm64.deb', '293af47784126110fdbfbed162f165fd765157c013279ae941d822b21529ca9b'],
    ['pool/main/libx/libxcb/libxcb-xfixes0_1.13.1-2_arm64.deb', 'fb53f8d7f9cad16b639ba984e316900768dd8979331311390c3c2a241470a95a'],
    ['pool/main/libx/libxcb/libxcb-xkb1_1.13.1-2_arm64.deb', '7bcf9804ad5ec5b96ddcde8fdb7b88e1449273c7b4db062e0cf6f7176ebe94ed'],
    ['pool/main/libx/libxmu/libxmu6_1.1.2-2+b3_arm64.deb', '7c4f854b9b346401e13331ce99c0dfb605a88ab70304785c24cd53fa93ccecc8'],
    ['pool/main/libx/libxt/libxt6_1.1.5-1+b3_arm64.deb', '30d6545f7dc40203f815f137f6550a9ce78cf302fc46b0ac71853661d7ec8aef'],
    ['pool/main/w/wl-clipboard/wl-clipboard_2.0.0-1_arm64.deb', '6e65a43b69fb2e7789064033a11b60be65ebc1d4c2f371794614ec6399615b8f'],
    ['pool/main/x/xcb-util-cursor/libxcb-cursor0_0.1.1-4_arm64.deb', '2b68b4c41535b241b3e51dfc9f6e783f6160b4ed005dd422dceadc5a42e84382'],
    ['pool/main/x/xcb-util-image/libxcb-image0_0.4.0-1+b2_arm64.deb', '2e3762b6c86c0f5ebbc2a29b20678e33e582395d21fdaa9e8d0d8e09d8915f5a'],
    ['pool/main/x/xcb-util-keysyms/libxcb-keysyms1_0.4.0-1+b2_arm64.deb', '7fcd8c1489db59403079e0c495999e68e91210553ed3cf4ee91eb6a3793ca572'],
    ['pool/main/x/xcb-util-renderutil/libxcb-render-util0_0.3.9-1+b1_arm64.deb', '3d2ed6974f414cd5da7abff2f55c6f2e534155ccc53b00719f5d4116b91fe1a6'],
    ['pool/main/x/xcb-util-wm/libxcb-icccm4_0.4.1-1.1_arm64.deb', 'fae1ce96d05aa7728ca42a1c3802febdc604781276d067e3c8bfb4898cfd4fe7'],
    ['pool/main/x/xcb-util/libxcb-util0_0.3.8-3+b2_arm64.deb', 'fb3315a787ebce836ee64f18c3d980452022450f923b76fa4cd5f97f54c30f27'],
    ['pool/main/x/xclip/xclip_0.13-1_arm64.deb', '067704d0ecf1359924f1936bee777f218bb0b341eccc8b75fd9af5d5a7e139e3'],
  ],
};
const APPIMAGE_RUNTIME = { tag: '20251108', x64: ['runtime-x86_64', '2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d'], arm64: ['runtime-aarch64', '00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444'] };
const QT_WIN_DLLS = ['Core', 'Gui', 'Widgets', 'Network', 'OpenGL', 'Qml', 'QmlMeta', 'QmlModels', 'QmlWorkerScript', 'Quick', 'QuickControls2', 'QuickControls2Basic', 'QuickControls2BasicStyleImpl', 'QuickControls2Impl', 'QuickLayouts', 'QuickTemplates2'];
const QT_MAC_FRAMEWORKS = ['Core', 'DBus', 'Gui', 'Network', 'OpenGL', 'Qml', 'QmlMeta', 'QmlModels', 'QmlWorkerScript', 'Quick', 'QuickControls2', 'QuickControls2Basic', 'QuickControls2BasicStyleImpl', 'QuickControls2Impl', 'QuickLayouts', 'QuickTemplates2', 'Widgets'];
const VCRT = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll'];

function which(cmd) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    try {
      fs.accessSync(path.join(dir, cmd), fs.constants.X_OK);
      return path.join(dir, cmd);
    } catch {}
  }
  return '';
}

function quiet(cmd, args, env) {
  try {
    return spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 1 << 28 });
  } catch {
    return { status: 1, stdout: '' };
  }
}

function run(cmd, args, opts = {}) {
  const [c, ...a] = opts.root && !(process.getuid && process.getuid() === 0) ? ['sudo', cmd, ...args] : [cmd, ...args];
  const res = spawnSync(c, a, { stdio: opts.silent ? ['ignore', 'ignore', 'inherit'] : 'inherit', cwd: opts.cwd, env: { ...process.env, ...opts.env } });
  if (res.status !== 0) throw new Error(`${path.basename(cmd)} ${args.filter(x => x.length < 80).map(x => path.basename(x)).slice(0, 4).join(' ')} - failed (code ${res.status === null ? res.signal : res.status})`);
}

function runLong(label, cmd, args, env) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    console.log(`${label}: this can take a few minutes without output`);
    const child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
    const timer = setInterval(() => console.log(`  ... ${Math.round((Date.now() - started) / 1000)} s`), 20000);
    child.on('error', err => {
      clearInterval(timer);
      reject(err);
    });
    child.on('exit', code => {
      clearInterval(timer);
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(cmd)} - failed (code ${code})`));
    });
  });
}

function mkdir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sha(file, algo = 'sha256') {
  return crypto.createHash(algo).update(fs.readFileSync(file)).digest('hex');
}

function fetchText(url) {
  const res = quiet('curl', ['-fsSL', '--retry', '3', url]);
  if (res.status !== 0) throw new Error(`could not download ${url}`);
  return res.stdout;
}

function download(url, file, check) {
  if (fs.existsSync(file) && (!check || check(file))) return file;
  mkdir(path.dirname(file));
  const tmp = `${file}.part`;
  run('curl', ['-fL', '--retry', '3', process.env.KLC_BUILD_ONE ? '-sS' : '--progress-bar', '-o', tmp, url]);
  if (check && !check(tmp)) {
    fs.rmSync(tmp, { force: true });
    throw new Error(`${path.basename(file)}: checksum mismatch`);
  }
  fs.renameSync(tmp, file);
  return file;
}

function manager() {
  let text = '';
  try {
    text = fs.readFileSync('/etc/os-release', 'utf8');
  } catch {}
  const id = ` ${((text.match(/^ID=(.*)$/m) || [])[1] || '').replace(/"/g, '')} ${((text.match(/^ID_LIKE=(.*)$/m) || [])[1] || '').replace(/"/g, '')} `;
  if (/ (arch|archlinux|manjaro|cachyos|endeavouros|artix|garuda) /.test(id) && which('pacman')) return 'pacman';
  if (/ (debian|ubuntu) /.test(id) && which('apt-get')) return 'apt';
  if (/ (fedora|rhel|centos) /.test(id) && which('dnf')) return 'dnf';
  if (which('pacman')) return 'pacman';
  if (which('apt-get')) return 'apt';
  if (which('dnf')) return 'dnf';
  return '';
}

function installed(pm) {
  const res = pm === 'pacman' ? quiet('pacman', ['-Qq']) : pm === 'apt' ? quiet('dpkg-query', ['-W', '-f', '${db:Status-Abbrev} ${Package}\n']) : quiet('rpm', ['-qa', '--qf', '%{NAME}\n']);
  const lines = (res.stdout || '').split('\n').filter(Boolean);
  return new Set(pm === 'apt' ? lines.filter(l => l.startsWith('ii')).map(l => l.split(/\s+/).pop()) : lines);
}

function ledger(ctx) {
  return path.join(ctx.work, 'installed-for-build.txt');
}

function remember(ctx, pm, names) {
  if (!names.length) return;
  let old = [];
  try {
    old = fs.readFileSync(ledger(ctx), 'utf8').split('\n').filter(Boolean).slice(1);
  } catch {}
  fs.writeFileSync(ledger(ctx), `${pm}\n${[...new Set([...old, ...names])].join('\n')}\n`);
}

function provision(missing, ctx) {
  if (!missing.length) return;
  const pm = manager();
  if (!pm) throw new Error(`missing ${missing.join(', ')}, and I can only install them with pacman, apt or dnf`);
  const pkgs = [...new Set(missing.map(t => SYSTEM[t][pm]))];
  const before = installed(pm);
  console.log(`\nThe build needs: ${missing.join(', ')}. Installing them for the build and removing them after: ${pkgs.join(' ')}`);
  try {
    if (pm === 'pacman') run('pacman', ['-S', '--needed', '--noconfirm', '--asdeps', ...pkgs], { root: true });
    if (pm === 'apt') {
      run('apt-get', ['update', '-qq'], { root: true });
      run('apt-get', ['install', '-y', '--no-install-recommends', ...pkgs], { root: true });
    }
    if (pm === 'dnf') run('dnf', ['install', '-y', ...pkgs], { root: true });
  } finally {
    remember(ctx, pm, [...installed(pm)].filter(p => !before.has(p)));
  }
}

function unprovision(ctx) {
  let lines = [];
  try {
    lines = fs.readFileSync(ledger(ctx), 'utf8').split('\n').filter(Boolean);
  } catch {
    return;
  }
  const [pm, ...listed] = lines;
  const have = installed(pm);
  const names = listed.filter(n => have.has(n));
  if (names.length) {
    console.log(`\nRemoving what was installed for the build: ${names.join(' ')}`);
    try {
      if (pm === 'pacman') run('pacman', ['-Rns', '--noconfirm', ...names], { root: true });
      if (pm === 'apt') run('apt-get', ['purge', '-y', ...names], { root: true });
      if (pm === 'dnf') run('dnf', ['remove', '-y', ...names], { root: true });
    } catch (err) {
      console.log(`Could not remove them: ${err.message}. The next build tries again; by hand: ${names.join(' ')}`);
      return;
    }
  }
  fs.rmSync(ledger(ctx), { force: true });
}

function wheel(ctx, name, version, match, out) {
  const meta = JSON.parse(fetchText(`https://pypi.org/pypi/${name}/${version ? `${version}/` : ''}json`));
  const file = meta.urls.find(u => u.packagetype === 'bdist_wheel' && match.test(u.filename));
  if (!file) throw new Error(`no matching ${name} on PyPI`);
  const local = download(file.url, path.join(ctx.work, 'cache', file.filename), f => sha(f) === file.digests.sha256);
  const marker = path.join(out, '.wheel');
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === file.filename) return out;
  fs.rmSync(out, { recursive: true, force: true });
  mkdir(out);
  unpack7z(local, out);
  fs.writeFileSync(marker, file.filename);
  return out;
}

function zig(ctx) {
  if (ctx.zig) return ctx.zig;
  const arch = os.arch() === 'arm64' ? 'aarch64' : 'x86_64';
  const dir = wheel(ctx, 'ziglang', ZIG, new RegExp(`manylinux.*${arch}`), path.join(ctx.work, `zig-${ZIG}`));
  ctx.zig = path.join(dir, 'ziglang', 'zig');
  fs.chmodSync(ctx.zig, 0o755);
  return ctx.zig;
}

function debMembers(file, dir) {
  const buf = fs.readFileSync(file);
  if (buf.toString('latin1', 0, 8) !== '!<arch>\n') throw new Error(`${path.basename(file)}: not a deb package`);
  let at = 8;
  while (at + 60 <= buf.length) {
    const name = buf.toString('latin1', at, at + 16).trim().replace(/\/$/, '');
    const len = Number(buf.toString('latin1', at + 48, at + 58).trim());
    if (name.startsWith('data.tar')) {
      const tmp = path.join(dir, name);
      fs.writeFileSync(tmp, buf.subarray(at + 60, at + 60 + len));
      run('tar', ['-xf', tmp, '-C', dir]);
      fs.rmSync(tmp);
      return;
    }
    at += 60 + len + (len % 2);
  }
  throw new Error(`${path.basename(file)}: no data.tar`);
}

function nsis(ctx) {
  const dir = path.join(ctx.work, 'nsis');
  const bin = path.join(dir, 'usr', 'bin', 'makensis');
  const data = path.join(dir, 'usr', 'share', 'nsis');
  const works = () => fs.existsSync(path.join(data, 'Stubs')) && quiet(bin, ['-VERSION'], { NSISDIR: data }).status === 0;
  if (!works()) {
    console.log(`makensis: using the ready nsis build from Debian (${NSIS_POOL}), not installed into the system`);
    const html = fetchText(NSIS_POOL);
    const versions = [...new Set([...html.matchAll(/nsis_([^_"]+)_amd64\.deb/g)].map(m => m[1]))]
      .filter(v => html.includes(`nsis-common_${v}_all.deb`))
      .sort((x, y) => y.localeCompare(x, undefined, { numeric: true }));
    for (const v of versions) {
      fs.rmSync(dir, { recursive: true, force: true });
      mkdir(dir);
      for (const f of [`nsis_${v}_amd64.deb`, `nsis-common_${v}_all.deb`]) {
        const tmp = download(NSIS_POOL + f, path.join(dir, f));
        debMembers(tmp, dir);
        fs.rmSync(tmp);
      }
      if (works()) break;
    }
    if (!works()) throw new Error(`could not get makensis from ${NSIS_POOL}`);
  }
  return { bin, data };
}

function qt(ctx, repo, pkg, out, modules) {
  const base = `${QT_REPO}/${repo}`;
  const cache = mkdir(path.join(ctx.work, 'cache'));
  const want = fetchText(`${base}/Updates.xml.sha1`).split(/\s/)[0];
  const xml = fs.readFileSync(download(`${base}/Updates.xml`, path.join(cache, `${pkg}.Updates.xml`), f => sha(f, 'sha1') === want), 'utf8');
  const block = xml.split('<PackageUpdate>').find(b => b.includes(`<Name>${pkg}</Name>`));
  if (!block) throw new Error(`Qt: no package ${pkg}`);
  const version = /<Version>([^<]+)<\/Version>/.exec(block)[1];
  const archives = ((/<DownloadableArchives>([^<]*)<\/DownloadableArchives>/.exec(block) || [])[1] || '').split(',').map(s => s.trim()).filter(Boolean);
  const files = modules.map(m => {
    const name = archives.find(a => a.startsWith(`${m}-`));
    if (!name) throw new Error(`Qt: no ${m} in ${pkg}`);
    return version + name;
  });
  const marker = path.join(out, '.qt');
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === files.join('\n')) return out;
  fs.rmSync(out, { recursive: true, force: true });
  mkdir(out);
  for (const file of files) {
    const url = `${base}/${pkg}/${file}`;
    const sum = fetchText(`${url}.sha1`).split(/\s/)[0];
    const local = download(url, path.join(cache, file), f => sha(f, 'sha1') === sum);
    unpack7z(local, out);
  }
  for (const d of ['include', 'doc', 'metatypes', 'mkspecs', 'modules']) fs.rmSync(path.join(out, d), { recursive: true, force: true });
  if (fs.existsSync(path.join(out, 'lib'))) for (const f of fs.readdirSync(path.join(out, 'lib'))) if (/\.(a|prl|la)$/.test(f)) fs.rmSync(path.join(out, 'lib', f), { force: true });
  fs.writeFileSync(marker, files.join('\n'));
  console.log(`Qt ${version}`);
  return out;
}

function nodeSums() {
  return fetchText(`https://nodejs.org/dist/v${NODE}/SHASUMS256.txt`);
}

function nodeFile(ctx, name, sums) {
  const want = (sums.split('\n').find(l => l.endsWith(`  ${name}`)) || '').split(' ')[0];
  if (!want) throw new Error(`nodejs.org: no checksum for ${name}`);
  return download(`https://nodejs.org/dist/v${NODE}/${name}`, path.join(ctx.work, 'cache', `node-v${NODE}`, name.replace(/\//g, '-')), f => sha(f) === want);
}

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  if (zlib.crc32) return zlib.crc32(buf) >>> 0;
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function decodePng(buf) {
  let at = 8;
  let w = 0;
  let h = 0;
  let type = 0;
  const idat = [];
  while (at < buf.length) {
    const len = buf.readUInt32BE(at);
    const kind = buf.toString('latin1', at + 4, at + 8);
    const body = buf.subarray(at + 8, at + 8 + len);
    if (kind === 'IHDR') {
      w = body.readUInt32BE(0);
      h = body.readUInt32BE(4);
      if (body[8] !== 8 || body[12] !== 0) throw new Error('png: needs 8 bits, not interlaced');
      type = body[9];
    } else if (kind === 'IDAT') idat.push(body);
    at += 12 + len;
  }
  const bpp = type === 6 ? 4 : type === 2 ? 3 : 0;
  if (!bpp) throw new Error('png: needs RGB or RGBA');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const row = w * bpp;
  const out = Buffer.alloc(w * h * 4);
  let prev = Buffer.alloc(row);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)];
    const line = Buffer.from(raw.subarray(y * (row + 1) + 1, (y + 1) * (row + 1)));
    for (let i = 0; i < row; i++) {
      const a = i >= bpp ? line[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[i] = v & 0xff;
    }
    for (let x = 0; x < w; x++) {
      out[(y * w + x) * 4] = line[x * bpp];
      out[(y * w + x) * 4 + 1] = line[x * bpp + 1];
      out[(y * w + x) * 4 + 2] = line[x * bpp + 2];
      out[(y * w + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
    prev = line;
  }
  return { w, h, rgba: out };
}

function pngChunk(kind, body) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(kind, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
  return Buffer.concat([head, body, crc]);
}

function indexedPng(img, colors) {
  const px = [];
  for (let i = 0; i < img.w * img.h; i++) px.push([img.rgba[i * 4], img.rgba[i * 4 + 1], img.rgba[i * 4 + 2], img.rgba[i * 4 + 3]]);
  let boxes = [px.slice()];
  while (boxes.length < colors) {
    let best = -1;
    let bestRange = 0;
    let bestChan = 0;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      for (let ch = 0; ch < 4; ch++) {
        let lo = 255;
        let hi = 0;
        for (const p of box) {
          if (p[ch] < lo) lo = p[ch];
          if (p[ch] > hi) hi = p[ch];
        }
        if (hi - lo > bestRange) {
          bestRange = hi - lo;
          best = i;
          bestChan = ch;
        }
      }
    });
    if (best < 0) break;
    const box = boxes[best].sort((a, b) => a[bestChan] - b[bestChan]);
    boxes.splice(best, 1, box.slice(0, box.length >> 1), box.slice(box.length >> 1));
  }
  const palette = boxes.map(box => [0, 1, 2, 3].map(ch => Math.round(box.reduce((s, p) => s + p[ch], 0) / box.length)));
  const nearest = p => {
    let bi = 0;
    let bd = Infinity;
    palette.forEach((q, i) => {
      const d = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2 + 2 * (p[3] - q[3]) ** 2;
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    return bi;
  };
  const raw = Buffer.alloc(img.h * (img.w + 1));
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) raw[y * (img.w + 1) + 1 + x] = nearest(px[y * img.w + x]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.w, 0);
  ihdr.writeUInt32BE(img.h, 4);
  ihdr[8] = 8;
  ihdr[9] = 3;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('PLTE', Buffer.from(palette.flatMap(p => p.slice(0, 3)))),
    pngChunk('tRNS', Buffer.from(palette.map(p => p[3]))),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function svgPng(svg, w, h, file, env) {
  const src = `${file}.svg`;
  fs.writeFileSync(src, svg);
  run('rsvg-convert', ['-w', String(w), '-h', String(h), src, '-o', file], { env });
  fs.rmSync(src);
  return fs.readFileSync(file);
}

function ico(images) {
  const parts = images.map(({ size, png }) => {
    if (size >= 256) return png;
    const img = decodePng(png);
    const mask = Math.ceil(size / 32) * 4;
    const out = Buffer.alloc(40 + size * size * 4 + mask * size);
    out.writeUInt32LE(40, 0);
    out.writeInt32LE(size, 4);
    out.writeInt32LE(size * 2, 8);
    out.writeUInt16LE(1, 12);
    out.writeUInt16LE(32, 14);
    out.writeUInt32LE(size * size * 4 + mask * size, 20);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const s = ((size - 1 - y) * size + x) * 4;
        const d = 40 + (y * size + x) * 4;
        out[d] = img.rgba[s + 2];
        out[d + 1] = img.rgba[s + 1];
        out[d + 2] = img.rgba[s];
        out[d + 3] = img.rgba[s + 3];
      }
    }
    return out;
  });
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size }, i) => {
    const e = 6 + 16 * i;
    head[e] = size >= 256 ? 0 : size;
    head[e + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(parts[i].length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += parts[i].length;
  });
  return Buffer.concat([head, ...parts]);
}

function icns(pngs) {
  const kinds = [['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024], ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512]];
  const parts = kinds.map(([kind, size]) => {
    const head = Buffer.alloc(8);
    head.write(kind, 0, 'latin1');
    head.writeUInt32BE(8 + pngs[size].length, 4);
    return Buffer.concat([head, pngs[size]]);
  });
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'latin1');
  head.writeUInt32BE(8 + parts.reduce((s, p) => s + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

function bmp(img) {
  const row = Math.ceil((img.w * 3) / 4) * 4;
  const out = Buffer.alloc(54 + row * img.h);
  out.write('BM', 0, 'latin1');
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(img.w, 18);
  out.writeInt32LE(img.h, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(row * img.h, 34);
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      const s = ((img.h - 1 - y) * img.w + x) * 4;
      const d = 54 + y * row + x * 3;
      out[d] = img.rgba[s + 2];
      out[d + 1] = img.rgba[s + 1];
      out[d + 2] = img.rgba[s];
    }
  }
  return out;
}

function icons(ctx) {
  if (ctx.icons) return ctx.icons;
  const dir = mkdir(path.join(ctx.work, 'icons'));
  const svg = fs.readFileSync(path.join(ctx.root, 'ui', 'klc.svg'), 'utf8');
  const pngs = {};
  for (const size of [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024]) pngs[size] = svgPng(svg, size, size, path.join(dir, `klc-${size}.png`));
  fs.writeFileSync(path.join(dir, 'klc.ico'), ico([16, 20, 24, 32, 40, 48, 64, 128, 256].map(size => ({ size, png: pngs[size] }))));
  fs.writeFileSync(path.join(dir, 'klc.icns'), icns(pngs));
  const icon64 = decodePng(pngs[64]);
  let small = null;
  for (const colors of [256, 192, 128, 96, 64, 48, 32]) {
    small = indexedPng(icon64, colors);
    if (small.length <= 2304) break;
  }
  if (small.length > 2304) throw new Error('the 64 px icon does not fit into 2304 bytes');
  fs.writeFileSync(path.join(dir, 'qml-64.png'), small);
  const conf = path.join(dir, 'fonts.conf');
  fs.writeFileSync(conf, `<?xml version="1.0"?>\n<fontconfig><dir>${path.join(ctx.root, 'ui', 'fonts')}</dir><cachedir>${path.join(dir, 'fontcache')}</cachedir><include ignore_missing="yes">/etc/fonts/fonts.conf</include></fontconfig>\n`);
  const welcome = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="164" height="314" viewBox="0 0 164 314">
<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#eef2f8"/><stop offset="1" stop-color="#d6dfed"/></linearGradient></defs>
<rect width="164" height="314" fill="url(#g)"/>
<image x="34" y="64" width="96" height="96" xlink:href="data:image/png;base64,${pngs[256].toString('base64')}"/>
<text x="82" y="208" text-anchor="middle" font-family="KLC Graphite" font-weight="bold" font-size="34" fill="#1f2530">KLC</text>
<text x="82" y="236" text-anchor="middle" font-family="KLC Graphite" font-weight="bold" font-size="12" fill="#4a5568">layout and spelling</text>
</svg>`;
  fs.writeFileSync(path.join(dir, 'welcome.bmp'), bmp(decodePng(svgPng(welcome, 164, 314, path.join(dir, 'welcome.png'), { FONTCONFIG_FILE: conf }))));
  ctx.icons = dir;
  return dir;
}

function patchQml(src, png, out) {
  let data = Buffer.from(fs.readFileSync(src));
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  let at = 0;
  let size = 0;
  for (;;) {
    at = data.indexOf(sig, at);
    if (at < 0) throw new Error('qml.exe has no 64 px icon');
    size = data.readUInt32BE(at - 4);
    if (data.readUInt32BE(at + 16) === 64 && data.readUInt32BE(at + 20) === 64 && data.toString('latin1', at + size - 8, at + size - 4) === 'IEND') break;
    at += 8;
  }
  if (png.length > size) throw new Error('the icon does not fit into qml.exe');
  data.writeUInt32BE(png.length, at - 4);
  png.copy(data, at);
  data.fill(0, at + png.length, at + size);
  const pe = data.readUInt32LE(0x3c);
  if (data.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('qml.exe: not a PE file');
  const opt = pe + 24;
  const sec = opt + (data.readUInt16LE(opt) === 0x20b ? 112 : 96) + 32;
  const off = data.readUInt32LE(sec);
  const len = data.readUInt32LE(sec + 4);
  if (off && len && off + len <= data.length) {
    data = Buffer.concat([data.subarray(0, off), data.subarray(off + len)]);
    data.fill(0, sec, sec + 8);
  }
  data.writeUInt16LE(2, opt + 68);
  data.writeUInt32LE(0, opt + 64);
  let sum = 0;
  for (let i = 0; i + 1 < data.length; i += 2) {
    sum += data.readUInt16LE(i);
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  if (data.length % 2) {
    sum += data[data.length - 1];
    sum = (sum & 0xffff) + (sum >>> 16);
  }
  sum = (sum & 0xffff) + (sum >>> 16);
  data.writeUInt32LE((sum + data.length) >>> 0, opt + 64);
  fs.writeFileSync(out, data);
}

function thin(file, cpu) {
  const data = fs.readFileSync(file);
  if (data.length < 8) return;
  const magic = data.readUInt32BE(0);
  if (magic !== 0xcafebabe && magic !== 0xcafebabf) return;
  const wide = magic === 0xcafebabf;
  const n = data.readUInt32BE(4);
  for (let i = 0; i < n; i++) {
    const e = 8 + i * (wide ? 32 : 20);
    if (data.readInt32BE(e) !== cpu) continue;
    const off = wide ? Number(data.readBigUInt64BE(e + 8)) : data.readUInt32BE(e + 8);
    const len = wide ? Number(data.readBigUInt64BE(e + 16)) : data.readUInt32BE(e + 12);
    fs.writeFileSync(file, data.subarray(off, off + len));
    return;
  }
}

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) out.push({ name, link: fs.readlinkSync(path.join(dir, name)) });
    else if (e.isDirectory()) out.push({ name, dir: true }, ...walk(dir, name));
    else out.push({ name, mode: fs.statSync(path.join(dir, name)).mode & 0o777 });
  }
  return out;
}

function zip(dir, file, prefix = '') {
  const fd = fs.openSync(file, 'w');
  const central = [];
  let offset = 0;
  const write = buf => {
    fs.writeSync(fd, buf);
    offset += buf.length;
  };
  for (const e of walk(dir)) {
    const name = Buffer.from(prefix + e.name + (e.dir ? '/' : ''), 'utf8');
    const raw = e.dir ? Buffer.alloc(0) : e.link !== undefined ? Buffer.from(e.link, 'utf8') : fs.readFileSync(path.join(dir, e.name));
    const packed = e.dir || e.link !== undefined || raw.length === 0 ? raw : zlib.deflateRawSync(raw, { level: 9 });
    const method = packed === raw ? 0 : 8;
    const mode = e.dir ? 0o40755 : e.link !== undefined ? 0o120777 : 0o100000 | e.mode;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0x5a21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(0x0314, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(method, 10);
    head.writeUInt16LE(0x5a21, 14);
    head.writeUInt32LE(crc, 16);
    head.writeUInt32LE(packed.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(name.length, 28);
    head.writeUInt32LE(((mode << 16) | (e.dir ? 0x10 : 0)) >>> 0, 38);
    head.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([head, name]));
    write(Buffer.concat([local, name]));
    write(packed);
  }
  const cd = Buffer.concat(central);
  const start = offset;
  write(cd);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(start, 16);
  write(end);
  fs.closeSync(fd);
}

function tarGz(entries) {
  const blocks = [];
  const octal = (n, len) => `${n.toString(8).padStart(len - 1, '0')}\0`;
  const now = Math.floor(Date.now() / 1000);
  for (const e of entries) {
    const head = Buffer.alloc(512);
    head.write(e.name, 0, 100, 'utf8');
    head.write(octal(e.dir ? 0o755 : e.mode || 0o644, 8), 100, 'latin1');
    head.write(octal(0, 8), 108, 'latin1');
    head.write(octal(0, 8), 116, 'latin1');
    head.write(octal(e.dir ? 0 : e.data.length, 12), 124, 'latin1');
    head.write(octal(now, 12), 136, 'latin1');
    head.write('        ', 148, 'latin1');
    head.write(e.dir ? '5' : '0', 156, 'latin1');
    head.write('ustar\0', 257, 'latin1');
    head.write('00', 263, 'latin1');
    head.write('root', 265, 'latin1');
    head.write('root', 297, 'latin1');
    let sum = 0;
    for (const b of head) sum += b;
    head.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
    blocks.push(head);
    if (!e.dir) blocks.push(e.data, Buffer.alloc((512 - (e.data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return zlib.gzipSync(Buffer.concat(blocks), { level: 9 });
}

function tree(files) {
  const dirs = new Set(['./']);
  for (const [name] of files) {
    const parts = name.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(`./${parts.slice(0, i).join('/')}/`);
  }
  return [...[...dirs].sort().map(name => ({ name, dir: true })), ...files.sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([name, data, mode]) => ({ name: `./${name}`, data, mode }))];
}

function ar(members) {
  const parts = [Buffer.from('!<arch>\n', 'latin1')];
  const now = String(Math.floor(Date.now() / 1000));
  for (const [name, data] of members) {
    parts.push(Buffer.from(`${name.padEnd(16)}${now.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(data.length).padEnd(10)}\`\n`, 'latin1'), data);
    if (data.length % 2) parts.push(Buffer.from('\n'));
  }
  return Buffer.concat(parts);
}

function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
}

function appFiles(ctx) {
  const files = [['klc.js', path.join(ctx.root, 'klc.js')]];
  for (const sub of ['ui', 'ui/fonts', 'ui/i18n']) {
    for (const e of fs.readdirSync(path.join(ctx.root, sub), { withFileTypes: true }).filter(e => e.isFile())) files.push([`${sub}/${e.name}`, path.join(ctx.root, sub, e.name)]);
  }
  for (const name of ['en.txt', 'index.json']) {
    const from = path.join(ctx.root, 'langs', name);
    if (!fs.existsSync(from)) throw new Error(`langs/${name} is missing`);
    files.push([`langs/${name}`, from]);
  }
  const index = JSON.parse(fs.readFileSync(path.join(ctx.root, 'langs', 'index.json'), 'utf8')).packs || {};
  for (const code of Object.keys(index).sort()) {
    const from = path.join(ctx.root, 'langs', `${code}.txt.br`);
    if (!fs.existsSync(from)) throw new Error(`langs/${code}.txt.br is missing: node klc.js --build langs`);
    files.push([`langs/${code}.txt.br`, from]);
  }
  return files;
}

function packVersion(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(65536);
  const n = fs.readSync(fd, head, 0, head.length, 0);
  fs.closeSync(fd);
  const m = /^(?:version|версия): ([0-9a-f]{16})$/m.exec(head.toString('utf8', 0, n));
  return m ? m[1] : '';
}

function buildLangs(ctx) {
  const src = path.join(ctx.root, 'langs');
  const indexFile = path.join(src, 'index.json');
  let old = {};
  try {
    old = JSON.parse(fs.readFileSync(indexFile, 'utf8')).packs || {};
  } catch {}
  const packs = {};
  for (const [code, entry] of Object.entries(old)) if (fs.existsSync(path.join(src, `${code}.txt.br`))) packs[code] = entry;
  const codes = fs.readdirSync(src).filter(f => /^[a-z]{2,3}\.txt$/.test(f) && f !== 'en.txt').map(f => f.slice(0, -4)).sort();
  for (const code of codes) {
    const file = path.join(src, `${code}.txt`);
    const version = packVersion(file);
    const target = path.join(src, `${code}.txt.br`);
    const size = fs.statSync(file).size;
    if (!fs.existsSync(target) || !packs[code] || packs[code].version !== version || packs[code].size !== size) {
      const raw = fs.readFileSync(file);
      console.log(`  ${code}: compressing ${(raw.length / 1048576).toFixed(1)} MB`);
      const out = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
      fs.writeFileSync(`${target}.tmp`, out);
      fs.renameSync(`${target}.tmp`, target);
    }
    packs[code] = { version, size };
  }
  const sorted = {};
  for (const code of Object.keys(packs).sort()) sorted[code] = packs[code];
  fs.writeFileSync(indexFile, `${JSON.stringify({ format: 4, packs: sorted }, null, 1)}\n`);
  const total = Object.keys(sorted).reduce((a, c) => a + fs.statSync(path.join(src, `${c}.txt.br`)).size, 0);
  console.log(`\n${Object.keys(sorted).length} languages, ${(total / 1048576).toFixed(1)} MB in langs/*.txt.br. Commit them with langs/index.json: the installers take them from there.`);
  return [];
}

function licenseFiles(ctx) {
  return [['LICENSE', path.join(ctx.root, 'LICENSE')], ['third-party.txt', path.join(ctx.root, 'LICENSE-THIRD-PARTY.txt')]];
}

function stageApp(ctx, dir, extra = []) {
  for (const [name, from] of [...appFiles(ctx), ...[...licenseFiles(ctx), ...extra].map(([n, f]) => [`licenses/${n}`, f])]) {
    mkdir(path.dirname(path.join(dir, name)));
    fs.copyFileSync(from, path.join(dir, name));
  }
}

function qtNotice(qtDir, version, libs, extra, file) {
  const texts = {};
  for (const part of fs.readFileSync(path.join(PKG, 'spdx.txt'), 'utf8').split(/^==== /m).filter(Boolean)) {
    const [head, ...rest] = part.split('\n');
    texts[head.replace(/ ====$/, '')] = rest.join('\n').trim();
  }
  const parts = new Map();
  const ids = new Set(['LGPL-3.0-only', 'Qt-GPL-exception-1.0']);
  for (const name of fs.readdirSync(path.join(qtDir, 'sbom')).filter(n => n.endsWith('.spdx.json')).sort()) {
    const sbom = JSON.parse(fs.readFileSync(path.join(qtDir, 'sbom', name), 'utf8'));
    for (const e of sbom.hasExtractedLicensingInfos || []) if (!texts[e.licenseId]) texts[e.licenseId] = String(e.extractedText || '').trim();
    for (const p of sbom.packages || []) {
      const lic = p.licenseConcluded || '';
      if (!lic || lic === 'NOASSERTION' || lic.includes('LicenseRef-Qt-Commercial') || /^(Bootstrap|Test|TestInternals)_/.test(p.name)) continue;
      const copyright = String(p.copyrightText || '').trim();
      const key = `${lic}\n${copyright}`;
      if (parts.has(key)) continue;
      parts.set(key, `${p.name.replace(/^\w+?_Attribution_/, '').replace(/^Bundled|Private$/g, '')} ${p.versionInfo || ''}`.trim() + `: ${lic}\n${copyright.split('\n').map(l => `  ${l.trim()}`).join('\n')}`);
      for (const id of lic.split(/[\s()]+/)) if (id && !['AND', 'OR', 'WITH'].includes(id) && !/^GPL-2\.0/.test(id)) ids.add(id);
    }
  }
  const missing = [...ids].filter(id => !texts[id]);
  if (missing.length) throw new Error(`Qt ${version}: no license text for ${missing.join(', ')}; add it to pkg/spdx.txt`);
  const mm = version.split('.').slice(0, 2).join('.');
  const head = [
    `Qt ${version} (The Qt Company Ltd. and other contributors) draws the KLC window.`,
    `Inside KLC: ${libs.join(', ')}, the platform plugin and the QtQuick, QtQuick.Controls and QtQml modules.`,
    'They are used unmodified under the LGPL-3.0, as separate libraries: you can replace them with your own build of the same Qt version.',
    `qml, the program that shows the window (klc-ui), is under the GPL-3.0 with the Qt GPL exception 1.0${extra}.`,
    `Source code: https://download.qt.io/archive/qt/${mm}/${version}/submodules/ (qtbase-everywhere-src-${version}, qtdeclarative-everywhere-src-${version}).`,
    'The GPL-3.0 text is part of the LGPL-3.0 text below.',
    '',
    'Parts of Qt that come from other projects, as listed in the SBOM of these Qt packages:',
    '',
  ];
  const body = [...head, ...parts.values(), '', 'License texts', '', ...[...ids].map(id => `==== ${id} ====\n${texts[id]}\n`)].join('\n');
  fs.writeFileSync(file, `${body}\n`);
  return file;
}

function launcher() {
  return '#!/bin/sh\nif command -v node > /dev/null 2>&1; then\n  exec node /usr/lib/klc/klc.js "$@"\nfi\nexec nodejs /usr/lib/klc/klc.js "$@"\n';
}

function desktopLines(ctx, field, key) {
  const dir = path.join(ctx.root, 'ui', 'i18n');
  const out = [];
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    const code = f.slice(0, -5);
    const text = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))[key];
    if (typeof text === 'string') out.push(code === 'en' ? `${field}=${text}` : `${field}[${code.replace('-', '@')}]=${text}`);
  }
  return out.sort();
}

function desktopEntry(ctx) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=KLC',
    ...desktopLines(ctx, 'GenericName', 'desktop_name'),
    ...desktopLines(ctx, 'Comment', 'desktop_comment'),
    'Exec=/usr/bin/klc',
    'Icon=klc',
    'Terminal=false',
    'StartupNotify=false',
    'StartupWMClass=klc.qml',
    'Categories=Utility;TextTools;',
    ...desktopLines(ctx, 'Keywords', 'desktop_keywords'),
    '',
  ].join('\n');
}

function rcFile(ctx, dir) {
  const v = ctx.version.split('.').concat(['0', '0', '0']).slice(0, 4).join(',');
  fs.writeFileSync(path.join(dir, 'klc.manifest'), `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity type="win32" name="KLC" version="${v.replace(/,/g, '.')}" processorArchitecture="amd64"/>
  <description>KLC</description>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3"><security><requestedPrivileges><requestedExecutionLevel level="asInvoker" uiAccess="false"/></requestedPrivileges></security></trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1"><application><supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/></application></compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings>
    <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true/pm</dpiAware>
    <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2</dpiAwareness>
  </windowsSettings></application>
  <dependency><dependentAssembly><assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/></dependentAssembly></dependency>
</assembly>
`);
  const rc = path.join(dir, 'klc.rc');
  fs.writeFileSync(rc, `#include <windows.h>
1 ICON "klc.ico"
1 24 "klc.manifest"
1 VERSIONINFO
FILEVERSION ${v}
PRODUCTVERSION ${v}
FILEOS VOS_NT_WINDOWS32
FILETYPE VFT_APP
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904B0"
    BEGIN
      VALUE "CompanyName", "KLC"
      VALUE "FileDescription", "KLC"
      VALUE "FileVersion", "${ctx.version}"
      VALUE "InternalName", "klc"
      VALUE "OriginalFilename", "klc.exe"
      VALUE "ProductName", "KLC"
      VALUE "ProductVersion", "${ctx.version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
`);
  return rc;
}

const NSIS_LANGS = { en: 'English', ru: 'Russian', uk: 'Ukrainian', be: 'Belarusian', bg: 'Bulgarian', sr: 'Serbian', mk: 'Macedonian', el: 'Greek', he: 'Hebrew', ar: 'Arabic', fa: 'Farsi', ps: 'Pashto', tr: 'Turkish', ka: 'Georgian', hy: 'Armenian', uz: 'Uzbek', mn: 'Mongolian', tt: 'Tatar', de: 'German', fr: 'French', es: 'Spanish', pt: 'Portuguese', it: 'Italian', pl: 'Polish', cs: 'Czech', sk: 'Slovak', ro: 'Romanian', hu: 'Hungarian', hr: 'Croatian', sl: 'Slovenian', lt: 'Lithuanian', lv: 'Latvian', et: 'Estonian', vi: 'Vietnamese', th: 'Thai' };
const NSIS_KEYS = ['inst_caption', 'inst_uncaption', 'inst_header', 'inst_subheader', 'inst_finished', 'inst_finish_title', 'inst_summary', 'inst_key_other', 'inst_key_win', 'inst_key_none', 'inst_shortcut'];

function nsisLangs(ctx) {
  const dir = path.join(ctx.root, 'ui', 'i18n');
  const read = code => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, `${code}.json`), 'utf8'));
    } catch {
      return null;
    }
  };
  const en = read('en');
  const esc = text => String(text).replace(/\$/g, '$$$$').replace(/"/g, '$\\"').replace(/\n/g, '$\\r$\\n').replace(/\{key\}/g, '$Key');
  const lines = [];
  for (const [code, name] of Object.entries(NSIS_LANGS)) {
    const own = read(code);
    if (!own) continue;
    lines.push(`!insertmacro MUI_LANGUAGE "${name}"`);
    for (const key of NSIS_KEYS) lines.push(`LangString ${key} \${LANG_${name.toUpperCase()}} "${esc(own[key] !== undefined ? own[key] : en[key])}"`);
  }
  return lines.join('\n');
}

function nsisScript(ctx, stage, iconDir, out, sizeKb) {
  const uninst = 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\KLC';
  const status = '$APPDATA\\KLC\\hotkey-active.txt';
  return String.raw`Unicode true
Target amd64-unicode
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
RequestExecutionLevel user
!include "MUI2.nsh"
Name "KLC"
Caption "$(inst_caption)"
UninstallCaption "$(inst_uncaption)"
OutFile "${out}"
InstallDir "$LOCALAPPDATA\Programs\KLC"
BrandingText "KLC ${ctx.version}"
ShowInstDetails nevershow
ShowUninstDetails nevershow
VIProductVersion "${ctx.version}.0"
VIFileVersion "${ctx.version}.0"
VIAddVersionKey /LANG=1033 "ProductName" "KLC"
VIAddVersionKey /LANG=1033 "FileDescription" "KLC Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${ctx.version}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${ctx.version}"
VIAddVersionKey /LANG=1033 "CompanyName" "KLC"
VIAddVersionKey /LANG=1033 "LegalCopyright" "KLC"
Var Key
Var Done
Var Upgrade
Var Autostart
!define MUI_ICON "${iconDir}/klc.ico"
!define MUI_UNICON "${iconDir}/klc.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${iconDir}/welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${iconDir}/welcome.bmp"
!define MUI_ABORTWARNING
!define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "$(inst_finished)"
!define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT ""
!define MUI_PAGE_HEADER_TEXT "$(inst_header)"
!define MUI_PAGE_HEADER_SUBTEXT "$(inst_subheader)"
!define MUI_FINISHPAGE_TITLE "$(inst_finish_title)"
!define MUI_FINISHPAGE_TEXT "$Done"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
${nsisLangs(ctx)}

Function ReadKey
  StrCpy $Key ""
  StrCpy $1 0
  wait:
    IfFileExists "${status}" read
    IntOp $1 $1 + 1
    IntCmp $1 40 finish
    Sleep 100
    Goto wait
  read:
    Sleep 100
    FileOpen $0 "${status}" r
    FileRead $0 $Key
    FileClose $0
  trim:
    StrCpy $2 $Key 1 -1
    StrCmp $2 "$\n" cut
    StrCmp $2 "$\r" cut
    StrCmp $2 " " cut finish
  cut:
    StrCpy $Key $Key -1
    Goto trim
  finish:
FunctionEnd

Section "KLC"
  SetOutPath "$INSTDIR"
  StrCpy $Upgrade ""
  StrCpy $Autostart ""
  IfFileExists "$INSTDIR\klc.exe" 0 fresh
    StrCpy $Upgrade "1"
    ReadRegStr $Autostart HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "KLC"
    ExecWait '"$INSTDIR\klc.exe" --quit'
  fresh:
  RMDir /r "$INSTDIR\qt"
  RMDir /r "$INSTDIR\langs"
  RMDir /r "$INSTDIR\ui"
  RMDir /r "$INSTDIR\licenses"
  Delete "$INSTDIR\klc.txt"
  Delete "$INSTDIR\ui.txt"
  File "${stage}/klc.exe"
  File "${stage}/node.exe"
  File "${stage}/klc.js"
  File /r "${stage}/ui"
  File /r "${stage}/langs"
  File /r "${stage}/qt"
  File /r "${stage}/licenses"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  CreateShortcut "$SMPROGRAMS\KLC.lnk" "$INSTDIR\klc.exe" "--open" "$INSTDIR\klc.exe" 0 SW_SHOWNORMAL "" "$(inst_shortcut)"
  StrCmp $Upgrade "1" 0 desktop
  IfFileExists "$DESKTOP\KLC.lnk" desktop nodesktop
  desktop:
  CreateShortcut "$DESKTOP\KLC.lnk" "$INSTDIR\klc.exe" "--open" "$INSTDIR\klc.exe" 0 SW_SHOWNORMAL "" "$(inst_shortcut)"
  nodesktop:
  WriteRegStr HKCU "${uninst}" "DisplayName" "KLC"
  WriteRegStr HKCU "${uninst}" "DisplayVersion" "${ctx.version}"
  WriteRegStr HKCU "${uninst}" "Publisher" "KLC"
  WriteRegStr HKCU "${uninst}" "DisplayIcon" "$INSTDIR\klc.exe,0"
  WriteRegStr HKCU "${uninst}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${uninst}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "${uninst}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKCU "${uninst}" "NoModify" 1
  WriteRegDWORD HKCU "${uninst}" "NoRepair" 1
  WriteRegDWORD HKCU "${uninst}" "EstimatedSize" ${sizeKb}
  Delete "${status}"
  StrCmp $Upgrade "1" 0 install
  StrCmp $Autostart "" 0 install
  Exec '"$INSTDIR\klc.exe" --agent'
  Goto started
  install:
  ExecWait '"$INSTDIR\klc.exe" --install'
  started:
  Call ReadKey
  StrCpy $3 "$\r$\n$\r$\n$(inst_summary)"
  StrCmp $Key "Win+C" win
  StrCmp $Key "" none
  StrCmp $Key "-" none
  StrCpy $Done "$(inst_key_other)$3"
  Goto set
  win:
  StrCpy $Done "$(inst_key_win)$3"
  Goto set
  none:
  StrCpy $Done "$(inst_key_none)$3"
  set:
SectionEnd

Section "Uninstall"
  ExecWait '"$INSTDIR\klc.exe" --uninstall'
  Delete "$SMPROGRAMS\KLC.lnk"
  Delete "$DESKTOP\KLC.lnk"
  Delete "$INSTDIR\klc.exe"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\klc.js"
  Delete "$INSTDIR\ui.txt"
  Delete "$INSTDIR\klc.txt"
  RMDir /r "$INSTDIR\ui"
  RMDir /r "$INSTDIR\langs"
  RMDir /r "$INSTDIR\qt"
  RMDir /r "$INSTDIR\licenses"
  RMDir /r "$APPDATA\KLC\langs"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  RMDir /r "$LOCALAPPDATA\KLC"
  RMDir /r "$LOCALAPPDATA\QtProject\Qml Runtime"
  RMDir "$LOCALAPPDATA\QtProject"
  Delete "${status}"
  DeleteRegKey HKCU "${uninst}"
SectionEnd
`;
}

function dirSizeKb(dir) {
  let total = 0;
  for (const e of walk(dir)) if (!e.dir && e.link === undefined) total += fs.statSync(path.join(dir, e.name)).size;
  return Math.ceil(total / 1024);
}

async function buildWindows(ctx) {
  const work = mkdir(path.join(ctx.work, 'windows'));
  const v = QT_WIN.replace(/\./g, '');
  const qtDir = qt(ctx, `windows_x86/desktop/qt6_${v}/qt6_${v}_msvc2022_64`, `qt.qt6.${v}.win64_msvc2022_64`, path.join(work, 'qt'), ['qtbase', 'qtdeclarative']);
  const nodeDir = path.join(work, 'node');
  fs.rmSync(nodeDir, { recursive: true, force: true });
  run('7z', ['e', '-y', '-bd', `-o${nodeDir}`, nodeFile(ctx, `node-v${NODE}-win-x64.zip`, nodeSums()), `node-v${NODE}-win-x64/node.exe`, `node-v${NODE}-win-x64/LICENSE`], { silent: true });
  const nodeExe = path.join(nodeDir, 'node.exe');
  const qtLicenses = qtNotice(qtDir, QT_WIN, QT_WIN_DLLS.map(m => `Qt6${m}.dll`), '; on Windows it is qml.exe with only its icon replaced (pkg/build.js, patchQml)', path.join(work, 'qt.txt'));
  const vcrt = wheel(ctx, 'msvc-runtime', '', /win_amd64\.whl$/, path.join(work, 'vcrt'));
  const icon = icons(ctx);
  const stage = path.join(work, 'stage');
  fs.rmSync(stage, { recursive: true, force: true });
  const bin = mkdir(path.join(stage, 'qt', 'bin'));
  const res = mkdir(path.join(work, 'res'));
  fs.copyFileSync(path.join(icon, 'klc.ico'), path.join(res, 'klc.ico'));
  await runLong('Building klc.exe (the first time zig prepares the Windows libraries)', zig(ctx), ['cc', '-target', 'x86_64-windows-gnu', '-municode', '-Wl,--subsystem,windows', '-O2', '-s', '-o', path.join(stage, 'klc.exe'), path.join(PKG, 'agent.c'), rcFile(ctx, res), '-luser32', '-lshell32', '-ladvapi32']);
  stageApp(ctx, stage, [['qt.txt', qtLicenses], ['node.txt', path.join(nodeDir, 'LICENSE')]]);
  fs.copyFileSync(nodeExe, path.join(stage, 'node.exe'));
  for (const m of QT_WIN_DLLS) fs.copyFileSync(path.join(qtDir, 'bin', `Qt6${m}.dll`), path.join(bin, `Qt6${m}.dll`));
  const dlls = walk(vcrt).filter(e => VCRT.includes(path.basename(e.name)));
  for (const name of VCRT) {
    const hit = dlls.find(e => path.basename(e.name) === name);
    if (!hit) throw new Error(`msvc-runtime has no ${name}`);
    fs.copyFileSync(path.join(vcrt, hit.name), path.join(bin, name));
  }
  patchQml(path.join(qtDir, 'bin', 'qml.exe'), fs.readFileSync(path.join(icon, 'qml-64.png')), path.join(bin, 'klc-ui.exe'));
  fs.writeFileSync(path.join(bin, 'qt.conf'), '[Paths]\r\nPrefix=..\r\n');
  mkdir(path.join(stage, 'qt', 'plugins', 'platforms'));
  fs.copyFileSync(path.join(qtDir, 'plugins', 'platforms', 'qwindows.dll'), path.join(stage, 'qt', 'plugins', 'platforms', 'qwindows.dll'));
  copyTree(path.join(qtDir, 'qml', 'QtQml'), path.join(stage, 'qt', 'qml', 'QtQml'));
  for (const d of ['qmldir', 'qtquick2plugin.dll', 'Layouts', 'Templates', 'Window']) copyTree(path.join(qtDir, 'qml', 'QtQuick', d), path.join(stage, 'qt', 'qml', 'QtQuick', d));
  for (const d of ['qmldir', 'qtquickcontrols2plugin.dll', 'Basic', 'impl']) copyTree(path.join(qtDir, 'qml', 'QtQuick', 'Controls', d), path.join(stage, 'qt', 'qml', 'QtQuick', 'Controls', d));
  for (const e of walk(path.join(stage, 'qt'))) {
    const full = path.join(stage, 'qt', e.name);
    if (e.dir || !fs.existsSync(full)) continue;
    if (/\.(qmltypes|pdb|prl)$/.test(e.name) || (/d\.dll$/.test(e.name) && fs.existsSync(full.replace(/d\.dll$/, '.dll')))) fs.rmSync(full);
  }
  const ns = nsis(ctx);
  const script = path.join(work, 'klc.nsi');
  const out = path.join(work, 'KLC-windows-x64-setup.exe');
  fs.writeFileSync(script, nsisScript(ctx, stage, icon, out, dirSizeKb(stage)));
  await runLong('Compressing KLC-windows-x64-setup.exe', ns.bin, ['-V2', script], { NSISDIR: ns.data });
  fs.copyFileSync(out, path.join(ctx.out, 'KLC-windows-x64-setup.exe'));
  return ['KLC-windows-x64-setup.exe'];
}

function plist(id, exe, version) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>KLC</string>
  <key>CFBundleDisplayName</key><string>KLC</string>
  <key>CFBundleIdentifier</key><string>${id}</string>
  <key>CFBundleExecutable</key><string>${exe}</string>
  <key>CFBundleIconFile</key><string>klc</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>13.5</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`;
}

function buildMac(ctx) {
  const work = mkdir(path.join(ctx.work, 'mac'));
  const v = QT_MAC.replace(/\./g, '');
  const qtDir = qt(ctx, `mac_x64/desktop/qt6_${v}/qt6_${v}`, `qt.qt6.${v}.clang_64`, path.join(work, 'qt'), ['qtbase', 'qtdeclarative']);
  const icon = icons(ctx);
  const sums = nodeSums();
  const qtLicenses = qtNotice(qtDir, QT_MAC, QT_MAC_FRAMEWORKS.map(f => `Qt${f}.framework`), '', path.join(work, 'qt.txt'));
  const made = [];
  for (const [arch, target, cpu] of [['arm64', 'aarch64', 0x0100000c], ['x64', 'x86_64', 0x01000007]]) {
    const out = path.join(work, arch);
    fs.rmSync(out, { recursive: true, force: true });
    const app = mkdir(path.join(out, 'KLC.app', 'Contents'));
    const res = mkdir(path.join(app, 'Resources', 'app'));
    const ui = path.join(res, 'qt', 'bin', 'klc-ui.app', 'Contents');
    for (const d of ['MacOS', 'Resources', 'lib', 'plugins/platforms', 'qml/QtQuick/Controls', 'qml/QtQml']) mkdir(path.join(ui, d));
    mkdir(path.join(app, 'MacOS'));
    fs.writeFileSync(path.join(app, 'Info.plist'), plist(BUNDLE, 'klc', ctx.version));
    fs.writeFileSync(path.join(ui, 'Info.plist'), plist(`${BUNDLE}.window`, 'klc-ui', ctx.version));
    fs.copyFileSync(path.join(icon, 'klc.icns'), path.join(app, 'Resources', 'klc.icns'));
    fs.copyFileSync(path.join(icon, 'klc.icns'), path.join(ui, 'Resources', 'klc.icns'));
    run(zig(ctx), ['cc', '-target', `${target}-macos.13.5`, '-O2', '-o', path.join(app, 'MacOS', 'klc'), path.join(PKG, 'agent.c')]);
    const tarball = nodeFile(ctx, `node-v${NODE}-darwin-${arch}.tar.gz`, sums);
    run('tar', ['-xzf', tarball, '-C', out, `node-v${NODE}-darwin-${arch}/bin/node`, `node-v${NODE}-darwin-${arch}/LICENSE`]);
    fs.renameSync(path.join(out, `node-v${NODE}-darwin-${arch}`, 'bin', 'node'), path.join(res, 'node'));
    fs.renameSync(path.join(out, `node-v${NODE}-darwin-${arch}`, 'LICENSE'), path.join(out, 'node-license.txt'));
    fs.rmSync(path.join(out, `node-v${NODE}-darwin-${arch}`), { recursive: true, force: true });
    stageApp(ctx, res, [['qt.txt', qtLicenses], ['node.txt', path.join(out, 'node-license.txt')]]);
    fs.copyFileSync(path.join(qtDir, 'bin', 'qml'), path.join(ui, 'MacOS', 'klc-ui'));
    fs.chmodSync(path.join(ui, 'MacOS', 'klc-ui'), 0o755);
    for (const f of QT_MAC_FRAMEWORKS) {
      const fw = path.join(ui, 'lib', `Qt${f}.framework`);
      copyTree(path.join(qtDir, 'lib', `Qt${f}.framework`), fw);
      fs.rmSync(path.join(fw, 'Headers'), { recursive: true, force: true });
      fs.rmSync(path.join(fw, 'Versions', 'A', 'Headers'), { recursive: true, force: true });
    }
    fs.copyFileSync(path.join(qtDir, 'plugins', 'platforms', 'libqcocoa.dylib'), path.join(ui, 'plugins', 'platforms', 'libqcocoa.dylib'));
    for (const d of ['qmldir', 'libqmlplugin.dylib', 'Models', 'WorkerScript']) copyTree(path.join(qtDir, 'qml', 'QtQml', d), path.join(ui, 'qml', 'QtQml', d));
    for (const d of ['qmldir', 'libqtquick2plugin.dylib', 'Layouts', 'Templates', 'Window']) copyTree(path.join(qtDir, 'qml', 'QtQuick', d), path.join(ui, 'qml', 'QtQuick', d));
    for (const d of ['qmldir', 'libqtquickcontrols2plugin.dylib', 'Basic', 'impl']) copyTree(path.join(qtDir, 'qml', 'QtQuick', 'Controls', d), path.join(ui, 'qml', 'QtQuick', 'Controls', d));
    for (const e of walk(ui)) {
      const full = path.join(ui, e.name);
      if (!fs.existsSync(full)) continue;
      if (/\.dSYM$|\.qmltypes$|\.prl$|_debug/.test(e.name)) {
        fs.rmSync(full, { recursive: true, force: true });
        continue;
      }
      if (!e.dir && e.link === undefined && (e.name.startsWith('MacOS/') || e.name.endsWith('.dylib') || /\.framework\/Versions\/A\/Qt\w+$/.test(e.name))) thin(full, cpu);
    }
    const file = `KLC-macos-${arch}.zip`;
    zip(path.join(out, 'KLC.app'), path.join(ctx.out, file), 'KLC.app/');
    made.push(file);
  }
  return made;
}

function buildDeb(ctx) {
  const files = [...appFiles(ctx).map(([n, f]) => [`usr/lib/klc/${n}`, fs.readFileSync(f), 0o644]), ...licenseFiles(ctx).map(([n, f]) => [`usr/share/doc/klc/${n}`, fs.readFileSync(f), 0o644])];
  files.push(['usr/bin/klc', Buffer.from(launcher()), 0o755], ['usr/share/applications/klc.qml.desktop', Buffer.from(desktopEntry(ctx)), 0o644], ['usr/share/icons/hicolor/scalable/apps/klc.svg', fs.readFileSync(path.join(ctx.root, 'ui', 'klc.svg')), 0o644]);
  const size = files.reduce((s, f) => s + f[1].length, 0);
  const control = [
    'Package: klc',
    `Version: ${ctx.version}`,
    'Architecture: all',
    `Maintainer: SatoshiMota <https://github.com/${ctx.repo.split('/')[0]}>`,
    `Installed-Size: ${Math.ceil(size / 1024)}`,
    'Depends: nodejs (>= 18), qml-qt6 (>= 6.4), qml6-module-qtquick, qml6-module-qtquick-controls, qml6-module-qtquick-layouts, qml6-module-qtquick-templates, qml6-module-qtquick-window, qml6-module-qtqml-workerscript',
    'Recommends: wl-clipboard | xclip, libnotify-bin',
    'Section: utils',
    'Priority: optional',
    `Homepage: https://github.com/${ctx.repo}`,
    'Description: fixes text typed in the wrong keyboard layout and typos',
    ' KLC turns "ghbdtn" into "привет" and "руддщ" into "hello", restores missing',
    ' accents and fixes typos in 46 languages, each paired with English.',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(ctx.out, 'KLC-linux.deb'), ar([['debian-binary', Buffer.from('2.0\n')], ['control.tar.gz', tarGz(tree([['control', Buffer.from(control), 0o644]]))], ['data.tar.gz', tarGz(tree(files))]]));
  return 'KLC-linux.deb';
}

function buildRpm(ctx, work) {
  const top = path.join(work, 'rpm');
  fs.rmSync(top, { recursive: true, force: true });
  const src = mkdir(path.join(top, 'SOURCES'));
  const files = [...appFiles(ctx), ...licenseFiles(ctx).map(([n, f]) => [`licenses/${n}`, f])].map(([n, f]) => [n, fs.readFileSync(f), 0o644]);
  fs.writeFileSync(path.join(src, 'klc.tar.gz'), tarGz(tree(files)));
  fs.writeFileSync(path.join(src, 'klc'), launcher());
  fs.writeFileSync(path.join(src, 'klc.qml.desktop'), desktopEntry(ctx));
  const spec = path.join(top, 'klc.spec');
  fs.writeFileSync(spec, [
    'Name: klc',
    `Version: ${ctx.version}`,
    'Release: 1',
    'Summary: Fixes text typed in the wrong keyboard layout and typos',
    'License: MIT AND OFL-1.1 AND LicenseRef-KLC-data',
    `URL: https://github.com/${ctx.repo}`,
    'Source0: klc.tar.gz',
    'Source1: klc',
    'Source2: klc.qml.desktop',
    'BuildArch: noarch',
    'Requires: nodejs >= 18',
    'Requires: ((qt6-qtdeclarative and qt6-qtdeclarative-devel) or (qt6-declarative-imports and qt6-declarative-tools))',
    'Recommends: (wl-clipboard or xclip)',
    '',
    '%description',
    'KLC turns "ghbdtn" into "привет" and "руддщ" into "hello", restores missing accents and fixes typos in 46 languages, each paired with English.',
    '',
    '%prep',
    '%setup -q -c -T',
    'tar -xzf %{SOURCE0}',
    '',
    '%install',
    'mkdir -p %{buildroot}/usr/lib/klc',
    'cp -r klc.js ui langs %{buildroot}/usr/lib/klc/',
    'install -Dm755 %{SOURCE1} %{buildroot}%{_bindir}/klc',
    'install -Dm644 %{SOURCE2} %{buildroot}%{_datadir}/applications/klc.qml.desktop',
    'install -Dm644 ui/klc.svg %{buildroot}%{_datadir}/icons/hicolor/scalable/apps/klc.svg',
    '',
    '%files',
    '%license licenses/*',
    '/usr/lib/klc',
    '%{_bindir}/klc',
    '%{_datadir}/applications/klc.qml.desktop',
    '%{_datadir}/icons/hicolor/scalable/apps/klc.svg',
    '',
  ].join('\n'));
  run('rpmbuild', ['-bb', '--nodeps', '--quiet', '--define', `_topdir ${top}`, spec]);
  fs.copyFileSync(path.join(top, 'RPMS', 'noarch', `klc-${ctx.version}-1.noarch.rpm`), path.join(ctx.out, 'KLC-linux.rpm'));
  return 'KLC-linux.rpm';
}

function pkgbuild(ctx) {
  fs.writeFileSync(path.join(ctx.out, 'PKGBUILD'), String.raw`pkgname=klc
pkgver=${ctx.version}
pkgrel=1
pkgdesc='Fixes text typed in the wrong keyboard layout and common typos'
arch=('any')
url='https://github.com/${ctx.repo}'
license=('MIT' 'OFL-1.1' 'LicenseRef-KLC-data')
depends=('nodejs' 'qt6-declarative')
optdepends=('wl-clipboard: clipboard on Wayland without Klipper'
            'xclip: clipboard on X11'
            'libnotify: desktop notifications')
source=("$pkgname-$pkgver.tar.gz::$url/archive/refs/tags/v$pkgver.tar.gz")
sha256sums=('SKIP')

package() {
  cd "$pkgname-$pkgver"
  install -dm755 "$pkgdir/usr/lib/klc" "$pkgdir/usr/bin" "$pkgdir/usr/share/applications"
  cp -r klc.js ui langs "$pkgdir/usr/lib/klc/"
  install -Dm644 ui/klc.svg "$pkgdir/usr/share/icons/hicolor/scalable/apps/klc.svg"
  install -Dm644 LICENSE "$pkgdir/usr/share/licenses/klc/LICENSE"
  install -Dm644 LICENSE-THIRD-PARTY.txt "$pkgdir/usr/share/licenses/klc/third-party.txt"
  cat > "$pkgdir/usr/bin/klc" << 'EOF'
${launcher().trim()}
EOF
  chmod 755 "$pkgdir/usr/bin/klc"
  cat > "$pkgdir/usr/share/applications/klc.qml.desktop" << 'EOF'
${desktopEntry(ctx).trim()}
EOF
}
`);
  return 'PKGBUILD';
}

function buildLinux(ctx) {
  const work = mkdir(path.join(ctx.work, 'linux'));
  return [buildDeb(ctx), buildRpm(ctx, work), pkgbuild(ctx), ...buildAppImages(ctx, work)];
}

function unpack7z(file, out) {
  const r = spawnSync('7z', ['x', '-y', '-bd', `-o${out}`, file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status === 0) return;
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  const errors = text.split('\n').filter(l => /ERROR|Error:/.test(l));
  if (r.status === 2 && errors.length && errors.every(l => /Dangerous link/.test(l))) return;
  throw new Error(`7z x ${path.basename(file)} failed (code ${r.status}): ${errors.slice(-3).join(' | ') || text.trim().split('\n').slice(-3).join(' | ')}`);
}

function elfNeeded(file) {
  const b = fs.readFileSync(file);
  if (b.readUInt32BE(0) !== 0x7f454c46 || b[4] !== 2) return [];
  const shoff = Number(b.readBigUInt64LE(0x28));
  const shentsize = b.readUInt16LE(0x3a);
  const shnum = b.readUInt16LE(0x3c);
  const sec = i => {
    const o = shoff + i * shentsize;
    return { type: b.readUInt32LE(o + 4), offset: Number(b.readBigUInt64LE(o + 0x18)), size: Number(b.readBigUInt64LE(o + 0x20)), link: b.readUInt32LE(o + 0x28) };
  };
  for (let i = 0; i < shnum; i++) {
    const s = sec(i);
    if (s.type !== 6) continue;
    const str = sec(s.link);
    const out = [];
    for (let o = s.offset; o < s.offset + s.size; o += 16) {
      const tag = Number(b.readBigInt64LE(o));
      if (tag === 0) break;
      if (tag !== 1) continue;
      const at = str.offset + Number(b.readBigUInt64LE(o + 8));
      out.push(b.toString('latin1', at, b.indexOf(0, at)));
    }
    return out;
  }
  return [];
}

function debFiles(file, to) {
  const b = fs.readFileSync(file);
  let o = 8;
  while (o < b.length) {
    const name = b.toString('latin1', o, o + 16).trim().replace(/\/$/, '');
    const size = Number(b.toString('latin1', o + 48, o + 58).trim());
    if (name.startsWith('data.tar')) {
      const tmp = path.join(to, name);
      fs.writeFileSync(tmp, b.subarray(o + 60, o + 60 + size));
      run('tar', ['-xf', tmp, '-C', to]);
      fs.rmSync(tmp);
      return;
    }
    o += 60 + size + (size % 2);
  }
  throw new Error(`${path.basename(file)}: no data inside`);
}

function appRun() {
  return `#!/bin/sh
here="$(dirname "$(readlink -f "$0")")"
exec "$here/node/bin/node" "$here/app/klc.js" "$@"
`;
}

function buildAppImages(ctx, work) {
  const v = QT_MAC.replace(/\./g, '');
  const icon = icons(ctx);
  const sums = nodeSums();
  const made = [];
  for (const [arch, repo, pkg, triplet] of [['x64', 'linux_x64', 'linux_gcc_64', 'x86_64-linux-gnu'], ['arm64', 'linux_arm64', 'linux_gcc_arm64', 'aarch64-linux-gnu']]) {
    const out = mkdir(path.join(work, `appimage-${arch}`));
    const qtDir = qt(ctx, `${repo}/desktop/qt6_${v}/qt6_${v}`, `qt.qt6.${v}.${pkg}`, path.join(out, 'qt'), ['qtbase', 'qtdeclarative', 'qtwayland', 'icu']);
    const dir = path.join(out, 'KLC.AppDir');
    fs.rmSync(dir, { recursive: true, force: true });
    const qtOut = mkdir(path.join(dir, 'qt'));
    const libOut = mkdir(path.join(qtOut, 'lib'));
    const debs = mkdir(path.join(out, 'debs'));
    const root = path.join(out, 'debroot');
    fs.rmSync(root, { recursive: true, force: true });
    mkdir(root);
    for (const [rel, want] of LINUX_DEBS[arch]) debFiles(download(`https://archive.debian.org/debian/${rel}`, path.join(ctx.work, 'cache', 'debian', path.basename(rel)), f => sha(f) === want), root);
    const sysLib = path.join(root, 'usr', 'lib', triplet);
    const have = new Map();
    for (const name of fs.readdirSync(path.join(qtDir, 'lib'))) if (/\.so\.\d+$/.test(name)) have.set(name, path.join(qtDir, 'lib', name));
    for (const name of fs.readdirSync(qtDir)) if (/^libicu\w+\.so\.\d+$/.test(name)) have.set(name, path.join(qtDir, name));
    for (const name of fs.readdirSync(sysLib)) if (/^libxcb-/.test(name) && /\.so\.\d+$/.test(name)) have.set(name, path.join(sysLib, name));
    const pick = [['bin/qml', 'bin/qml']];
    const plugins = { platforms: ['libqxcb.so', 'libqwayland-generic.so', 'libqwayland-egl.so'], xcbglintegrations: null, 'wayland-shell-integration': null, 'wayland-decoration-client': null, 'wayland-graphics-integration-client': ['libqt-plugin-wayland-egl.so'], platforminputcontexts: null, platformthemes: null };
    for (const [d, files] of Object.entries(plugins)) {
      for (const f of files || fs.readdirSync(path.join(qtDir, 'plugins', d))) if (fs.existsSync(path.join(qtDir, 'plugins', d, f))) pick.push([`plugins/${d}/${f}`, `plugins/${d}/${f}`]);
    }
    for (const [base, items] of [['qml/QtQml', ['qmldir', 'libqmlplugin.so', 'Models', 'WorkerScript']], ['qml/QtQuick', ['qmldir', 'libqtquick2plugin.so', 'Layouts', 'Templates', 'Window']], ['qml/QtQuick/Controls', ['qmldir', 'libqtquickcontrols2plugin.so', 'Basic', 'impl']]]) {
      for (const it of items) {
        const from = path.join(qtDir, base, it);
        if (!fs.existsSync(from)) continue;
        if (fs.statSync(from).isDirectory()) for (const e of walk(from)) { if (!e.dir && e.link === undefined && !/\.qmltypes$/.test(e.name)) pick.push([`${base}/${it}/${e.name}`, `${base}/${it}/${e.name}`]); }
        else pick.push([`${base}/${it}`, `${base}/${it}`]);
      }
    }
    const libs = new Set();
    const queue = [];
    for (const [from, to] of pick) {
      const dest = path.join(qtOut, to);
      mkdir(path.dirname(dest));
      fs.copyFileSync(path.join(qtDir, from), dest);
      if (/\.so$|bin\/qml$/.test(to)) queue.push(dest);
    }
    fs.chmodSync(path.join(qtOut, 'bin', 'qml'), 0o755);
    while (queue.length) {
      for (const need of elfNeeded(queue.shift())) {
        if (libs.has(need) || !have.has(need)) continue;
        libs.add(need);
        fs.copyFileSync(have.get(need), path.join(libOut, need));
        queue.push(path.join(libOut, need));
      }
    }
    const clip = mkdir(path.join(dir, 'clip', 'bin'));
    mkdir(path.join(dir, 'clip', 'lib'));
    for (const t of ['xclip', 'wl-copy', 'wl-paste']) {
      fs.copyFileSync(path.join(root, 'usr', 'bin', t), path.join(clip, t));
      fs.chmodSync(path.join(clip, t), 0o755);
    }
    for (const name of fs.readdirSync(sysLib)) if (/^lib(Xmu|Xt)\.so\.\d+$/.test(name)) fs.copyFileSync(path.join(sysLib, name), path.join(dir, 'clip', 'lib', name));
    const docs = mkdir(path.join(out, 'docs'));
    for (const p of fs.readdirSync(path.join(root, 'usr', 'share', 'doc'))) {
      const c = path.join(root, 'usr', 'share', 'doc', p, 'copyright');
      if (fs.existsSync(c)) fs.copyFileSync(c, path.join(docs, p));
    }
    const debianText = path.join(out, 'debian.txt');
    fs.writeFileSync(debianText, [
      'Libraries and programs taken unmodified from Debian 10 and 11 packages (archive.debian.org; source packages next to them in the same pool folder):',
      ...LINUX_DEBS[arch].map(([rel]) => `  https://archive.debian.org/debian/${rel}`),
      '',
      `The AppImage runtime (the start of the KLC-linux-${arch}.AppImage file) is github.com/AppImage/type2-runtime, release ${APPIMAGE_RUNTIME.tag}, MIT; it contains libfuse (LGPL-2.1), squashfuse (BSD-2-Clause) and zstd (BSD-3-Clause), source code at the same address.`,
      '',
      ...fs.readdirSync(docs).sort().map(p => `==== ${p} ====\n${fs.readFileSync(path.join(docs, p), 'utf8').trim()}\n`),
    ].join('\n'));
    const tarball = nodeFile(ctx, `node-v${NODE}-linux-${arch}.tar.xz`, sums);
    run('tar', ['-xJf', tarball, '-C', out, `node-v${NODE}-linux-${arch}/bin/node`, `node-v${NODE}-linux-${arch}/LICENSE`]);
    mkdir(path.join(dir, 'node', 'bin'));
    fs.renameSync(path.join(out, `node-v${NODE}-linux-${arch}`, 'bin', 'node'), path.join(dir, 'node', 'bin', 'node'));
    fs.renameSync(path.join(out, `node-v${NODE}-linux-${arch}`, 'LICENSE'), path.join(out, 'node-license.txt'));
    fs.rmSync(path.join(out, `node-v${NODE}-linux-${arch}`), { recursive: true, force: true });
    const qtLicenses = qtNotice(qtDir, QT_MAC, [...libs].filter(l => l.startsWith('libQt6')).sort(), '', path.join(out, 'qt.txt'));
    stageApp(ctx, path.join(dir, 'app'), [['qt.txt', qtLicenses], ['node.txt', path.join(out, 'node-license.txt')], ['debian.txt', debianText]]);
    fs.writeFileSync(path.join(dir, 'AppRun'), appRun(), { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'klc.desktop'), desktopEntry(ctx).replace('Exec=/usr/bin/klc', 'Exec=klc'));
    fs.copyFileSync(path.join(icon, 'klc-256.png'), path.join(dir, 'klc.png'));
    fs.symlinkSync('klc.png', path.join(dir, '.DirIcon'));
    const squash = path.join(out, 'klc.squashfs');
    fs.rmSync(squash, { force: true });
    run('mksquashfs', [dir, squash, '-root-owned', '-noappend', '-comp', 'zstd', '-Xcompression-level', '19', '-b', '1M', '-quiet']);
    const [rtName, rtSum] = APPIMAGE_RUNTIME[arch];
    const runtime = download(`https://github.com/AppImage/type2-runtime/releases/download/${APPIMAGE_RUNTIME.tag}/${rtName}`, path.join(ctx.work, 'cache', `appimage-${APPIMAGE_RUNTIME.tag}-${rtName}`), f => sha(f) === rtSum);
    const file = `KLC-linux-${arch}.AppImage`;
    const dest = path.join(ctx.out, file);
    fs.writeFileSync(dest, Buffer.concat([fs.readFileSync(runtime), fs.readFileSync(squash)]), { mode: 0o755 });
    fs.chmodSync(dest, 0o755);
    fs.rmSync(squash, { force: true });
    made.push(file);
  }
  return made;
}

function scripts(ctx) {
  for (const [name, src] of [['KLC-macos-install.sh', 'install.sh'], ['KLC-windows-install.ps1', 'install.ps1']]) {
    fs.writeFileSync(path.join(ctx.out, name), fs.readFileSync(path.join(PKG, src), 'utf8').split('__REPO__').join(ctx.repo), { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
  }
  return ['KLC-macos-install.sh', 'KLC-windows-install.ps1'];
}

function repoName(root) {
  const env = process.env.KLC_REPO || process.env.GITHUB_REPOSITORY;
  if (env) return env;
  const m = /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\s*$/.exec(quiet('git', ['-C', root, 'remote', 'get-url', 'origin']).stdout || '');
  return m ? m[1] : REPO;
}

function size(file) {
  const bytes = fs.statSync(file).size;
  return bytes < 1048576 ? `${Math.ceil(bytes / 1024).toString().padStart(6)} KB` : `${(bytes / 1048576).toFixed(1).padStart(6)} MB`;
}

function keepSudo(ctx) {
  if ((process.getuid && process.getuid() === 0) || !which('sudo')) return null;
  if (!fs.existsSync(ledger(ctx)) && !ctx.missing.length) return null;
  console.log('\nsudo asks for your password once; it stays valid until the build ends.');
  run('sudo', ['-v']);
  const keeper = spawn('sh', ['-c', `while kill -0 ${process.pid} 2> /dev/null; do sudo -n -v 2> /dev/null; sleep 50; done`], { stdio: 'ignore', detached: true });
  keeper.unref();
  return keeper;
}

async function buildOne(ctx, target) {
  if (target === 'langs') return buildLangs(ctx);
  if (target === 'windows') return buildWindows(ctx);
  if (target === 'mac') return buildMac(ctx);
  return buildLinux(ctx);
}

function buildApart(ctx, target) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ctx.root, 'klc.js'), '--build', target], { env: { ...process.env, KLC_BUILD_ONE: '1', KLC_KEEP_TOOLS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let made = [];
    let failed = '';
    const tag = `[${target}]`.padEnd(10);
    for (const stream of [child.stdout, child.stderr]) {
      let rest = '';
      stream.on('data', chunk => {
        const lines = (rest + chunk.toString('utf8')).split(/\r?\n|\r/);
        rest = lines.pop();
        for (const line of lines) {
          if (line.startsWith('KLC-BUILT ')) made = JSON.parse(line.slice(10));
          else if (line.startsWith('KLC-FAILED ')) failed = line.slice(11);
          else if (line.trim()) console.log(`${tag}${line}`);
        }
      });
    }
    child.on('exit', code => resolve({ made, failed: failed || (code === 0 ? '' : `exit code ${code}`) }));
  });
}

module.exports = async function build({ root, version, targets }) {
  if (process.platform !== 'linux') {
    console.log('The installers are built on Linux only: the Windows and macOS versions are built there too.');
    process.exitCode = 1;
    return;
  }
  const bad = targets.filter(t => !NAMES[t.toLowerCase()]);
  if (bad.length) {
    console.log(`Unknown target ${bad.join(', ')}. Use: windows, linux, macos, langs, video (no target builds the first three).`);
    process.exitCode = 1;
    return;
  }
  const want = targets.length ? [...new Set(targets.map(t => NAMES[t.toLowerCase()]))] : ['windows', 'linux', 'mac'];
  const out = mkdir(path.join(root, 'build'));
  const work = mkdir(path.resolve(process.env.KLC_BUILD_WORK || path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'klc-build')));
  fs.rmSync(path.join(out, 'work'), { recursive: true, force: true });
  const ctx = { root, version, out, work, repo: repoName(root) };
  if (process.env.KLC_BUILD_ONE) {
    const target = want[0];
    for (const f of OWN[target]) fs.rmSync(path.join(out, f), { force: true });
    try {
      console.log(`KLC-BUILT ${JSON.stringify(await buildOne(ctx, target))}`);
    } catch (err) {
      console.log(`KLC-FAILED ${err.message}`);
      process.exitCode = 1;
    }
    return;
  }
  ctx.missing = [...new Set(want.flatMap(t => NEEDS[t]))].filter(t => !which(t));
  const made = [];
  const problems = [];
  let keeper = null;
  try {
    keeper = keepSudo(ctx);
    provision(ctx.missing, ctx);
    if (want.includes('langs')) {
      console.log('\n== langs');
      made.push(...buildLangs(ctx));
    }
    if (want.includes('video')) {
      console.log('\n== video');
      made.push(...(await require('./video.js')(ctx)));
    }
    const apps = want.filter(t => t !== 'langs' && t !== 'video');
    if (apps.length === 1) {
      for (const f of OWN[apps[0]]) fs.rmSync(path.join(out, f), { force: true });
      console.log(`\n== ${apps[0]}`);
      try {
        made.push(...(await buildOne(ctx, apps[0])));
      } catch (err) {
        problems.push(`${apps[0]}: ${err.message}`);
      }
    } else if (apps.length) {
      console.log(`\nBuilding ${apps.join(', ')} at the same time; each line starts with its target.`);
      if (apps.includes('windows') || apps.includes('mac')) {
        zig(ctx);
        icons(ctx);
      }
      const started = Date.now();
      const results = await Promise.all(apps.map(t => buildApart(ctx, t).then(r => ({ target: t, ...r, s: Math.round((Date.now() - started) / 1000) }))));
      for (const r of results) {
        made.push(...r.made);
        if (r.failed) problems.push(`${r.target}: ${r.failed}`);
        else console.log(`${r.target}: done in ${r.s} s`);
      }
    }
  } catch (err) {
    problems.push(err.message);
  } finally {
    if (!process.env.KLC_KEEP_TOOLS) unprovision(ctx);
    if (keeper) keeper.kill();
  }
  made.push(...scripts(ctx));
  const sums = ASSETS.filter(f => fs.existsSync(path.join(out, f))).map(f => `${sha(path.join(out, f))}  ${f}`);
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`);
  console.log(`\nKLC ${version}, folder ${path.relative(process.cwd(), out) || out}:`);
  for (const f of ASSETS.filter(f => fs.existsSync(path.join(out, f)))) console.log(`  ${f.padEnd(30)}${size(path.join(out, f))}${made.includes(f) ? '' : '  (old, not rebuilt)'}`);
  console.log('  SHA256SUMS');
  if (problems.length) {
    console.log('\nNot built:');
    for (const p of problems) console.log(`  ${p}`);
    process.exitCode = 1;
  }
  console.log(`\nThese are the files of the v${version} release on GitHub. The downloads for the build (Qt, node, zig, nsis) are in ${work.replace(os.homedir(), '~')}; that folder can be deleted.`);
};
