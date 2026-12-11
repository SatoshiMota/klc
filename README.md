<div align="center">

<img src="ui/klc.svg" width="88" alt="">

# KLC

Fixes text typed in the wrong keyboard layout, typos and missing accents.<br>
46 languages, each paired with English. Works offline. Windows, Linux, macOS.

[![Latest release](https://img.shields.io/github/v/release/SatoshiMota/klc?label=release&color=1f5fd6)](https://github.com/SatoshiMota/klc/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SatoshiMota/klc/total?color=1f5fd6)](https://github.com/SatoshiMota/klc/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-1f5fd6)](LICENSE)

</div>

English + German, demo video:

<img src=".github/klc-demo-en.webp" width="880" alt="KLC demo: German typed on an English keyboard is fixed, marked words show their options, capital letters are added with a click, window styles are tried in Settings">

[Watch with pause and rewind](https://satoshimota.github.io/klc/#en)

Russian + English, demo video:

<img src=".github/klc-demo-ru.webp" width="880" alt="KLC demo in Russian: Russian typed in the English layout is fixed, commas are added, capital letters are added all at once, window styles are tried in Settings">

[Watch with pause and rewind](https://satoshimota.github.io/klc/#ru)

You copy the text, press the hotkey, check the result and press Enter. The fixed text is in the clipboard, paste it where you need it.

| You typed | You get |
|---|---|
| `ghbdtn? z pfrjyxbk jnxtn` | привет, я закончил отчет |
| `Vielen Dank f[r die Gr[-e` | Vielen Dank für die Grüße |
| `Vieejt Nam` | Việt Nam |
| `руддщ` | hello |

## Windows

Windows 10 and 11. Open PowerShell (Win+X, then Terminal) and paste:

```powershell
irm https://github.com/SatoshiMota/klc/releases/latest/download/KLC-windows-install.ps1 | iex
```

It downloads the installer into Downloads and opens it, you click through it. Downloaded this way, Windows does not show the SmartScreen warning. You can also download `KLC-windows-x64-setup.exe` from the [latest release](https://github.com/SatoshiMota/klc/releases/latest) yourself: then SmartScreen says "Windows protected your PC", click More info and Run anyway. The installer is not signed because a certificate costs money every year. If Smart App Control is on in Windows 11, it blocks unsigned programs and KLC will not run.

KLC installs into your profile: no admin rights, no services, no drivers. It adds shortcuts to Start and the desktop, a tray icon and autostart.

The processor has to be x64. Windows 11 on ARM (Snapdragon laptops) runs KLC through its built-in emulation, Windows 10 on ARM cannot.

The hotkey is Win+C. If another program already uses it, KLC takes Ctrl+Alt+C and the installer tells you. To change it, write one line such as `Ctrl+Alt+K` into `%APPDATA%\KLC\hotkey.txt`, then choose Exit in the tray menu and start KLC again.

Updates: when a new version is out, Settings show it with an Install update button. The installer then runs silently and keeps your settings, autostart and shortcuts.

Settings are in `%APPDATA%\KLC`, the unpacked language in `%LOCALAPPDATA%\KLC\langs`.

To uninstall: Settings, Apps, KLC, Uninstall. Your settings stay in `%APPDATA%\KLC`, delete that folder to remove everything.

## Linux

Arch, Manjaro, EndeavourOS, CachyOS (AUR):

```sh
yay -S klc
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

Any other Linux, or an older one (AppImage):

```sh
mkdir -p ~/Applications && curl -fL -o ~/Applications/KLC.AppImage "https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/').AppImage" && chmod +x ~/Applications/KLC.AppImage && ~/Applications/KLC.AppImage
```

The packages above use the node and Qt of your system (Qt 6.4 or newer), so they fit any processor but need a fairly fresh distribution. The AppImage is one file that carries its own node and Qt and installs nothing into the system. On x64 it runs on any distribution from 2019 on (glibc 2.28: Ubuntu 20.04, Debian 10, RHEL, Alma and Rocky 8, openSUSE Leap 15, and everything newer). The arm64 AppImage needs a newer system (glibc 2.38: Ubuntu 24.04, Debian 13, Fedora 39 and newer), so Raspberry Pi OS 12 can't run it. If the AppImage says FUSE is missing, install `fuse3` with your package manager.

Open KLC once (the AppImage command above already does). On KDE Plasma, GNOME, Cinnamon, MATE, Xfce and LXQt it binds Super+C by itself. On Hyprland, Sway, i3, niri and COSMIC it shows the line to add to their config. You change the hotkey in your desktop's keyboard settings, where it is called "Fix layout and spelling (open KLC)". The AppImage also adds KLC to the menu; if you move the file, start it once from the new place and the menu entry and hotkey follow it.

Updates: with a `.deb` or `.rpm` Settings show a new version with an Install update button, and the system asks for your password to install the new package. The AppImage replaces its own file the same way, without a password. The AUR package does not check for updates, it updates with the system (`yay -Syu`).

Settings and the unpacked language are in `~/.local/share/klc`.

To uninstall: `yay -R klc`, `sudo apt remove klc`, `sudo dnf remove klc` or `sudo zypper remove klc`. For the AppImage delete the file and `~/.local/share/applications/klc.qml.desktop`. The Super+C entry stays in your keyboard settings, delete it there (KDE: System Settings, Shortcuts, Applications, KLC). Delete `~/.local/share/klc` to remove everything.

## macOS

macOS 13.5 or later, Apple Silicon or Intel. Open Terminal (Cmd+Space, type Terminal) and paste:

```sh
curl -fsSL https://github.com/SatoshiMota/klc/releases/latest/download/KLC-macos-install.sh | sh
```

It picks the build for your processor, puts KLC.app into Applications and turns on the hotkey. There is nothing to click. This is the only way to install KLC on a Mac: the app is not signed with a paid Apple developer account, and macOS refuses to open such an app when it was downloaded with a browser ("KLC is damaged"). A file downloaded with `curl` is not blocked.

The hotkey is ⌃⌥C (Control+Option+C). It is three keys because every two-key combination with C is already taken on a Mac: ⌘C copies, ⌃C stops programs in Terminal, ⌥C types ç. To change it, write one line such as `Ctrl+Option+K` into `~/Library/Application Support/KLC/hotkey.txt` and start KLC again.

Updates: Settings show a new version with an Install update button, and KLC.app is replaced in place. If KLC.app sits in a folder you cannot write to, there is no update line.

Settings and the unpacked language are in `~/Library/Application Support/KLC`.

To uninstall, drag KLC.app from Applications to the Trash. Within a minute KLC removes itself from the login items. Delete `~/Library/Application Support/KLC` to remove everything.

I don't have a Mac, and macOS may only run on Apple hardware, so I can't test it in a virtual machine either. Every release is installed and started automatically on a Mac at GitHub, but nobody uses the macOS version every day. If something doesn't work, please [open an issue](https://github.com/SatoshiMota/klc/issues).

## Using KLC

Copy text (Ctrl+C, on a Mac ⌘C) and press the hotkey. The window shows the original and the fixed variants. Enter copies the selected one and closes the window, Esc closes it without changes. The clipboard changes only on Enter or the Copy button. If the clipboard is empty, the window opens with a field to type into.

| Key | Action |
|---|---|
| Enter | copy and close |
| ↑ ↓ | choose a variant |
| Tab | edit the text by hand |
| Alt+↓ | next marked word |
| Esc | close without changes |

Words KLC is not sure about are marked. Click one to see the options; KLC remembers what you pick. Capital letters, colloquial spellings and ambiguous words are only suggested, never changed by themselves. When you click the first word of a sentence that starts with a small letter, the list also offers to capitalize all sentence starts at once, and later to undo that.

In Settings you choose the size of the window (also Ctrl+plus, Ctrl+minus, Ctrl+0), the layout language, the interface language (34 languages) and one of 18 window styles: point at a style to try it, click to keep it.

The layout language is the one you type in besides English. By default it follows the interface language, and that follows the system. If your system is in English or in a language KLC doesn't have, the first window opens Settings so you can pick it. All 46 languages are inside KLC, nothing is downloaded.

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

Where typos are only highlighted, a wrong fix is too likely, and a wrong fix is worse than none. For the same reason, outside Russian and Ukrainian a change that touches only the last letters of a word is highlighted, not made: it is more often another form of the same word than a typo. A missing accent is restored by itself only when one spelling is far more common than the others; otherwise the word is highlighted with the choices.

## Privacy

KLC doesn't send or store your text. The window talks to the engine only inside your computer (`127.0.0.1`).

The only thing KLC does online is check for updates. Every 3 days it asks GitHub which release is the latest; nothing else is sent. A downloaded update is checked against the release's `SHA256SUMS` before it is installed. To turn the check off, put `{"off": true}` into `update.json` in the settings folder. KLC uses `HTTPS_PROXY` (or `ALL_PROXY`) and `NO_PROXY` from the environment.

The settings folder holds your settings, the word variants you picked (`learned.json`) and a log without any text (`debug.log`). The languages are compressed inside KLC (81 MB together); the one you use is unpacked once (0.5 to 55 MB) and replaced when you pick another language or install a version with a newer dictionary.

## Build

You need Linux (Arch, Debian/Ubuntu, Fedora or a derivative) and node 18+. The Windows and macOS versions are built there too. Run the commands from the project folder:

```sh
node klc.js                    # open the window without installing (needs qml from Qt 6)
node klc.js --build            # Windows + Linux + macOS
node klc.js --build video      # Record the 2 demo videos
node klc.js --build Windows    # One: Windows / Linux / macOS
node klc.js --build langs      # compress edited langs/<code>.txt into langs/<code>.txt.br
```

Everything lands in `build/`: `KLC-windows-x64-setup.exe` and `KLC-windows-install.ps1`, `KLC-linux.deb`, `KLC-linux.rpm`, `PKGBUILD` for the AUR, `KLC-linux-x64.AppImage` and `KLC-linux-arm64.AppImage`, `KLC-macos-arm64.zip`, `KLC-macos-x64.zip` and `KLC-macos-install.sh`, plus `SHA256SUMS`. The three systems build at the same time; each line of output starts with its name.

Missing tools (curl, 7z, rsvg-convert, rpmbuild, mksquashfs, and Xvfb, xdotool, xclip, xsetroot, ffmpeg for the video) are installed for the build and removed afterwards; sudo asks for the password once. Zig, NSIS, Qt, node, the AppImage runtime and a few X11 libraries from old Debian packages are downloaded into `~/.cache/klc-build`, not installed; you can delete that folder.

`--build langs` compresses every changed `langs/<code>.txt` and updates `langs/index.json`. The plain `.txt` files (462 MB) are not in the repository; when one is next to its `.txt.br`, `node klc.js` reads it directly. A language file is plain text: unpack it with `brotli -d ru.txt.br` and open it in any editor. It starts with a description and a table of contents, then word lists with frequencies, word forms, the keyboard layout and the rules.

`--build video` records both demos on a virtual screen with the KLC from this folder. It writes the two `.github/klc-demo-*.webp` animations shown at the top and `docs/klc-demo-en.mp4`, `docs/klc-demo-ru.mp4` for the [player page](https://satoshimota.github.io/klc/) (`docs/index.html`, GitHub Pages). It takes a few minutes.

All the code is `klc.js`; the window is in `ui/` (Qt Quick), the build in `pkg/build.js`. On Windows, macOS and in the AppImage node and Qt ship inside KLC; the Linux packages use those of the system.

## License

KLC is [MIT](LICENSE). The dictionaries are built from open sources (wordfreq, Hunspell dictionaries, Wikipedia word counts, OpenSubtitles frequency lists and others) and follow their terms; some of them allow only non-commercial use. The fonts are SIL OFL 1.1. The Windows, macOS and AppImage versions include Qt (LGPL-3.0) and Node.js (MIT); the AppImage also has xclip (GPL-2.0), wl-clipboard (GPL-3.0) and X11 libraries from Debian. All sources and licenses: [LICENSE-THIRD-PARTY.txt](LICENSE-THIRD-PARTY.txt).
