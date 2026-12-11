<div align="center">

<img src="ui/klc.svg" width="88" alt="">

# KLC

Fixes text typed in the wrong keyboard layout, typos and missing accents.<br>
46 languages, each paired with English. Works offline. Windows, Linux, macOS.

[![Latest release](https://img.shields.io/github/v/release/SatoshiMota/klc?label=release&color=1f5fd6)](https://github.com/SatoshiMota/klc/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SatoshiMota/klc/total?color=1f5fd6)](https://github.com/SatoshiMota/klc/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-1f5fd6)](LICENSE)

</div>

Copy the text, press the hotkey, check the result, press Enter. The fixed text is now in the clipboard.

| You typed | You get |
|---|---|
| `ghbdtn? z pfrjyxbk jnxtn` | привет, я закончил отчет |
| `Vielen Dank f[r die Gr[-e` | Vielen Dank für die Grüße |
| `Vieejt Nam` | Việt Nam |
| `руддщ` | hello |

Two demos: German typed on an English keyboard, then Russian. Click one to open it in a player.

<a href="https://satoshimota.github.io/klc/#en"><img src=".github/klc-demo-en.webp" width="880" alt="KLC demo: German typed on an English keyboard is fixed, marked words show their options, capital letters are added with a click, window styles are tried in Settings"></a>

<a href="https://satoshimota.github.io/klc/#ru"><img src=".github/klc-demo-ru.webp" width="880" alt="KLC demo in Russian: Russian typed in the English layout is fixed, commas are added, capital letters are added all at once, window styles are tried in Settings"></a>

## Windows 10 and 11

Open PowerShell (Win+X, then Terminal) and paste:

```powershell
irm https://github.com/SatoshiMota/klc/releases/latest/download/KLC-windows-install.ps1 | iex
```

The script downloads the installer and opens it; click through. Installed this way, KLC gets no SmartScreen warning. If you download `KLC-windows-x64-setup.exe` from the [latest release](https://github.com/SatoshiMota/klc/releases/latest) yourself, SmartScreen says "Windows protected your PC": click More info, then Run anyway. The installer is unsigned because a certificate costs money every year, so if Smart App Control is on in Windows 11, KLC will not run.

KLC installs into your profile without admin rights, services or drivers, and adds Start and desktop shortcuts, a tray icon and autostart. It needs an x64 processor. Windows 11 on ARM runs it through emulation, Windows 10 on ARM can't.

Hotkey: Win+C, or Ctrl+Alt+C if another program already has Win+C (the installer tells you). To change it, put one line such as `Ctrl+Alt+K` into `%APPDATA%\KLC\hotkey.txt`, then choose Exit in the tray menu and start KLC again.

Updates: Settings show a new version with an Install update button. The installer runs silently and keeps your settings, autostart and shortcuts.

Files: settings in `%APPDATA%\KLC`, the unpacked language in `%LOCALAPPDATA%\KLC\langs`.

Uninstall: Settings, Apps, KLC, Uninstall. To remove everything, also delete `%APPDATA%\KLC`.

## Linux

Arch, Manjaro, EndeavourOS, CachyOS (AUR):

```sh
yay -S klc
```

Or without yay:

```sh
sudo pacman -S --needed git base-devel && rm -rf /tmp/klc && git clone https://aur.archlinux.org/klc.git /tmp/klc && cd /tmp/klc && makepkg -si
```

Debian 12+, Ubuntu 23.04+, Mint 22+:

```sh
curl -fL -o /tmp/KLC-linux.deb https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux.deb && sudo apt install /tmp/KLC-linux.deb
```

Fedora:

```sh
curl -fL -o /tmp/KLC-linux.rpm https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux.rpm && sudo dnf install /tmp/KLC-linux.rpm
```

openSUSE:

```sh
curl -fL -o /tmp/KLC-linux.rpm https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux.rpm && sudo zypper install --allow-unsigned-rpm /tmp/KLC-linux.rpm
```

Any other or older Linux (AppImage):

```sh
mkdir -p ~/Applications && curl -fL -o ~/Applications/KLC.AppImage "https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/').AppImage" && chmod +x ~/Applications/KLC.AppImage && ~/Applications/KLC.AppImage
```

The packages use your system's node and Qt (6.4 or newer), so they run on any processor but need a recent distribution. The AppImage carries its own node and Qt and installs nothing into the system. The x64 AppImage needs glibc 2.28: Ubuntu 20.04, Debian 10, RHEL, Alma and Rocky 8, openSUSE Leap 15 or newer. The arm64 one needs glibc 2.38: Ubuntu 24.04, Debian 13, Fedora 39 or newer, so not Raspberry Pi OS 12. If it says FUSE is missing, install `fuse3`.

Hotkey: start KLC once (the AppImage command already does). On KDE Plasma, GNOME, Cinnamon, MATE, Xfce and LXQt it binds Super+C itself. On Hyprland, Sway, i3, niri and COSMIC it shows the line to add to their config. To change it, open your desktop's keyboard settings and find "Fix layout and spelling (open KLC)". The AppImage also adds KLC to the menu. If you move the file, start it once from the new place and the menu entry and hotkey follow.

Updates: with a `.deb` or `.rpm`, Settings show a new version with an Install update button, and the system asks for your password. The AppImage replaces its own file, without a password. The AUR package doesn't check for updates: `yay -Syu` updates it with the rest of the system, or run the command without yay again.

Files: `~/.local/share/klc`.

Uninstall: `sudo pacman -R klc`, `sudo apt remove klc`, `sudo dnf remove klc` or `sudo zypper remove klc`. For the AppImage, delete the file and `~/.local/share/applications/klc.qml.desktop`. The Super+C entry stays in your keyboard settings; delete it there (KDE: System Settings, Shortcuts, Applications, KLC). To remove everything, also delete `~/.local/share/klc`.

## macOS 13.5 or later

Apple Silicon or Intel. Open Terminal (Cmd+Space, type Terminal) and paste:

```sh
curl -fsSL https://github.com/SatoshiMota/klc/releases/latest/download/KLC-macos-install.sh | sh
```

The script picks the build for your processor, puts KLC.app into Applications and turns on the hotkey. There is nothing to click. Install KLC only this way: the app isn't signed with a paid Apple developer account, and macOS calls such an app "damaged" when it comes from a browser. A file downloaded with `curl` isn't blocked.

Hotkey: ⌃⌥C (Control+Option+C). It takes three keys because every two-key combination with C is taken: ⌘C copies, ⌃C stops programs in Terminal, ⌥C types ç. To change it, put one line such as `Ctrl+Option+K` into `~/Library/Application Support/KLC/hotkey.txt` and start KLC again.

Updates: Settings show a new version with an Install update button, and KLC.app is replaced in place. If KLC.app sits in a folder you can't write to, the update line doesn't appear.

Files: `~/Library/Application Support/KLC`.

Uninstall: drag KLC.app from Applications to the Trash. Within a minute KLC removes itself from the login items. To remove everything, also delete `~/Library/Application Support/KLC`.

I don't have a Mac, and macOS may only run on Apple hardware, so I can't test it in a virtual machine either. Every release is installed and started automatically on a GitHub Mac, but nobody uses the macOS version every day. If something breaks, please [open an issue](https://github.com/SatoshiMota/klc/issues).

## Using KLC

The window shows the original and the fixed variants. The clipboard changes only on Enter or the Copy button. If the clipboard is empty, the window opens with a field to type into.

| Key | Action |
|---|---|
| Enter | copy and close |
| ↑ ↓ | choose a variant |
| Tab | edit the text by hand |
| Alt+↓ | next marked word |
| Esc | close without changes |

KLC marks the words it isn't sure about. Click one to see the options; KLC remembers what you pick. Capital letters, colloquial spellings and ambiguous words are only suggested, never changed on their own. Click the first word of a sentence that starts with a small letter, and the list offers to capitalize all sentence starts at once (and later to undo it).

Settings hold the window size (also Ctrl+plus, Ctrl+minus, Ctrl+0), the layout language, the interface language (34 languages) and 18 window styles: point at a style to try it, click to keep it.

The layout language is the one you type in besides English. It follows the interface language, which follows the system. If your system is in English or in a language KLC doesn't have, the first window opens Settings so you can pick one. All 46 languages ship inside KLC; nothing is downloaded.

## Languages

| Language | Wrong layout | Typos | Also |
|---|---|---|---|
| Russian | yes | fixed | commas, «не» with verbs, -тся/-ться, common mistakes |
| Ukrainian | yes | fixed | missing apostrophe (п'ять) |
| Belarusian | yes | fixed | ў, apostrophe |
| Bulgarian | yes, phonetic and BDS | fixed | |
| Serbian | yes | fixed | Cyrillic result plus a Latin-script row |
| Macedonian | yes | fixed | |
| Kazakh, Kyrgyz, Tajik, Uzbek (Cyrillic), Tatar, Bashkir, Chuvash | yes | local letters typed as Russian ones (қ → к) and swapped letters; the rest is highlighted | |
| Mongolian (Cyrillic) | yes | fixed | |
| Greek | yes, accents via «;» | fixed | |
| Armenian | yes, Eastern and Western | highlighted (swapped and doubled letters are fixed) | |
| Georgian | yes | highlighted (swapped and doubled letters are fixed) | |
| Hebrew | yes | highlighted (final letters ך ם ן ף ץ are fixed) | |
| Arabic, Persian, Urdu, Pashto, Kurdish (Sorani), Uyghur | yes | highlighted (swapped and doubled letters are fixed) | |
| Thai, Khmer, Lao, Burmese | yes | no | |
| German, French, Spanish, Portuguese, Italian | yes (QWERTZ, AZERTY and national layouts) | fixed | missing accents (Grusse → Grüße) |
| Polish, Czech, Slovak, Hungarian, Romanian, Croatian, Slovenian, Lithuanian, Latvian, Estonian, Turkish, Azerbaijani | yes | fixed | missing accents and special letters |
| Vietnamese | yes | highlighted | Telex typed without a Vietnamese keyboard (Vieejt → Việt) |

Where typos are only highlighted, a wrong fix is too likely, and a wrong fix is worse than none. For the same reason, outside Russian and Ukrainian KLC highlights a change that touches only the last letters of a word instead of making it: that is more often another form of the same word than a typo. A missing accent is restored on its own only when one spelling is far more common than the others; otherwise the word is highlighted with the choices.

## Privacy

KLC doesn't send or store your text. The window talks to the engine only inside your computer (`127.0.0.1`).

Online, KLC only checks for updates: every 3 days it asks GitHub for the latest release and sends nothing else. A downloaded update is checked against the release's `SHA256SUMS` before it is installed. To turn the check off, put `{"off": true}` into `update.json` in the settings folder. KLC uses `HTTPS_PROXY` (or `ALL_PROXY`) and `NO_PROXY` from the environment.

The settings folder holds your settings, the word variants you picked (`learned.json`) and a log without any text (`debug.log`). All languages are compressed inside KLC (81 MB). The one you use is unpacked once (0.5 to 55 MB) and replaced when you pick another language or install a version with a newer dictionary.

## Build

You need Linux (Arch, Debian/Ubuntu, Fedora or a derivative) and node 18+. The Windows and macOS versions are built there too. Run from the project folder:

```sh
node klc.js                    # open the window without installing (needs qml from Qt 6)
node klc.js --build            # Windows + Linux + macOS
node klc.js --build video      # Record the 2 demo videos
node klc.js --build Windows    # One: Windows / Linux / macOS
node klc.js --build langs      # compress edited langs/<code>.txt into langs/<code>.txt.br
```

The results go to `build/`: `KLC-windows-x64-setup.exe`, `KLC-windows-install.ps1`, `KLC-linux.deb`, `KLC-linux.rpm`, `KLC-linux-x64.AppImage`, `KLC-linux-arm64.AppImage`, `KLC-macos-arm64.zip`, `KLC-macos-x64.zip`, `KLC-macos-install.sh` and `SHA256SUMS`. The three systems build in parallel, and each output line starts with its name.

Missing tools (curl, 7z, rsvg-convert, rpmbuild, mksquashfs; for the video also Xvfb, xdotool, xclip, xsetroot, ffmpeg) are installed for the build and removed afterwards; sudo asks for the password once. Zig, NSIS, Qt, node, the AppImage runtime and a few X11 libraries from old Debian packages are downloaded into `~/.cache/klc-build` without installing; you can delete that folder.

`--build langs` compresses every changed `langs/<code>.txt` and updates `langs/index.json`. The plain `.txt` files (462 MB) aren't in the repository; when one sits next to its `.txt.br`, `node klc.js` reads it directly. A language file is plain text: unpack it with `brotli -d ru.txt.br` and open it in any editor. It starts with a description and a table of contents, followed by word lists with frequencies, word forms, the keyboard layout and the rules.

`--build video` records both demos on a virtual screen with the KLC from this folder, in a few minutes. It writes the animations at the top of this page (`.github/klc-demo-*.webp`) and the videos for the player (`docs/klc-demo-*.mp4`).

All the code is in `klc.js`, the window in `ui/` (Qt Quick), the build in `pkg/build.js`. The Windows, macOS and AppImage versions carry their own node and Qt; the Linux packages use the system's.

## License

KLC is [MIT](LICENSE). The dictionaries are built from open sources (wordfreq, Hunspell dictionaries, Wikipedia word counts, OpenSubtitles frequency lists and others) and follow their terms; some of them allow only non-commercial use. The fonts are SIL OFL 1.1. The Windows, macOS and AppImage versions include Qt (LGPL-3.0) and Node.js (MIT); the AppImage also has xclip (GPL-2.0), wl-clipboard (GPL-3.0) and X11 libraries from Debian. All sources and licenses: [LICENSE-THIRD-PARTY.txt](LICENSE-THIRD-PARTY.txt).
