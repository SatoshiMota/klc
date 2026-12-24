<div align="center">

<img src="ui/klc.svg" width="96" alt="">

# KLC

Fixes text typed in the wrong keyboard layout, typos, commas and missing accents.<br>
47 languages, each paired with English. Works offline. Windows, Linux, macOS.

[![Latest release](https://img.shields.io/github/v/release/SatoshiMota/klc?label=release&color=1f5fd6)](https://github.com/SatoshiMota/klc/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/SatoshiMota/klc/total?color=1f5fd6)](https://github.com/SatoshiMota/klc/releases)
[![AUR](https://img.shields.io/aur/version/klc?label=AUR&color=1f5fd6)](https://aur.archlinux.org/packages/klc)
[![License: MIT](https://img.shields.io/badge/license-MIT-1f5fd6)](LICENSE)

**English** · [Русский](README.ru.md)

<img src="https://raw.githubusercontent.com/SatoshiMota/klc/media/klc-demo-en.webp" width="880" alt="A chat message typed in the wrong layout is copied, KLC opens with the fixed text, Enter copies it, and the message is pasted and sent. Then the same with German typed without umlauts.">

</div>

Copy the text, press the hotkey, check the result, press <kbd>Enter</kbd>. The fixed text is now in the clipboard.

| You typed | You get | |
|---|---|---|
| `ghbdtn? rfr ltkf` | привет, как дела | Russian typed with the English layout on |
| `руддщ цщкдв` | hello world | English typed with the Russian layout on |
| `z ytpyf. xnj ltkfnm` | я не знаю, что делать | layout, spelling and a comma at once |
| `Vielen Dank f[r die Gr[-e` | Vielen Dank für die Grüße | German typed on an English keyboard |
| `Zolta lodz` | Żółta łódź | Polish without its letters |
| `Vieejt Nam` | Việt Nam | Vietnamese Telex without a Vietnamese keyboard |
| `+C'omo est'as_` | ¿Cómo estás? | Spanish typed with the English layout on |
| `akuo` | שלום | Hebrew typed with the English layout on |
| `dkssudgktpdy` | 안녕하세요 | Korean typed with the English layout on |
| `дякую за пыдтримку` | дякую за підтримку | Ukrainian typed with the Russian layout on; the same for Russian with the Ukrainian one |
| `privet, kak dela` | unchanged, and one row down: привет, как дела | Russian written in Latin letters on purpose; the same for Ukrainian, Bulgarian, Uzbek and Greeklish |

The hotkey is <kbd>Win</kbd>+<kbd>C</kbd> on Windows, <kbd>Super</kbd>+<kbd>C</kbd> on Linux and <kbd>⌃</kbd><kbd>⌥</kbd><kbd>C</kbd> on a Mac. KLC doesn't switch layouts while you type: it fixes only the text you give it, and the clipboard changes only when you press Enter or Copy.

## Install

### Windows 10 and 11

Open PowerShell (<kbd>Win</kbd>+<kbd>X</kbd>, then Terminal) and paste:

```powershell
irm https://github.com/SatoshiMota/klc/releases/latest/download/KLC-windows-install.ps1 | iex
```

<details>
<summary>SmartScreen, hotkey, updates, files, uninstall</summary>

The script downloads the installer and opens it; click through. Installed this way, KLC gets no SmartScreen warning. If you download `KLC-windows-x64-setup.exe` from the [latest release](https://github.com/SatoshiMota/klc/releases/latest) yourself, SmartScreen says "Windows protected your PC": click More info, then Run anyway. The installer is unsigned because a certificate costs money every year, so if Smart App Control is on in Windows 11, KLC will not run.

KLC installs into your profile without admin rights, services or drivers, and adds Start and desktop shortcuts, a tray icon and autostart. It needs an x64 processor. Windows 11 on ARM runs it through emulation, Windows 10 on ARM can't.

Hotkey: Win+C. To change it, put one line such as `Ctrl+Alt+K` into `%APPDATA%\KLC\hotkey.txt`, then choose Quit in the tray menu and start KLC again.

Updates: Settings show a new version with an Install update button. The installer runs silently and keeps your settings, autostart and shortcuts.

Files: settings in `%APPDATA%\KLC`, the unpacked language in `%LOCALAPPDATA%\KLC\langs`.

Uninstall: Settings, Apps, KLC, Uninstall. To remove everything, also delete `%APPDATA%\KLC`.

</details>

### Linux

Arch, Manjaro, EndeavourOS, CachyOS (AUR):

```sh
yay -S klc
```

Debian 12+, Ubuntu 23.04+, Mint 22+:

```sh
curl -fL -o /tmp/KLC-linux.deb https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux.deb
sudo apt install /tmp/KLC-linux.deb
```

<details>
<summary>Fedora, openSUSE, AppImage, hotkey, updates, uninstall</summary>

Fedora:

```sh
curl -fL -o /tmp/KLC-linux.rpm https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux.rpm
sudo dnf install /tmp/KLC-linux.rpm
```

openSUSE:

```sh
curl -fL -o /tmp/KLC-linux.rpm https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux.rpm
sudo zypper install --allow-unsigned-rpm /tmp/KLC-linux.rpm
```

Any other or older Linux (AppImage):

```sh
mkdir -p ~/Applications
curl -fL -o ~/Applications/KLC.AppImage "https://github.com/SatoshiMota/klc/releases/latest/download/KLC-linux-$(uname -m | sed 's/x86_64/x64/;s/aarch64/arm64/').AppImage"
chmod +x ~/Applications/KLC.AppImage && ~/Applications/KLC.AppImage
```

The packages use your system's node and Qt (6.4 or newer), so they run on any processor but need a recent distribution. The AppImage carries its own node and Qt and installs nothing into the system. The x64 AppImage needs glibc 2.28: Ubuntu 20.04, Debian 10, RHEL, Alma and Rocky 8, openSUSE Leap 15 or newer. The arm64 one needs glibc 2.38: Ubuntu 24.04, Debian 13, Fedora 39 or newer, so not Raspberry Pi OS 12. If it says FUSE is missing, install `fuse3`.

Hotkey: start KLC once (the AppImage command already does). On KDE Plasma, GNOME, Cinnamon, MATE, Xfce and LXQt it binds Super+C itself. On Hyprland, Sway, i3, niri and COSMIC it shows the line to add to their config. To change it, open your desktop's keyboard settings and find "Fix layout and spelling (open KLC)". The AppImage also adds KLC to the menu. If you move the file, start it once from the new place and the menu entry and hotkey follow.

Updates: with a `.deb` or `.rpm`, Settings show a new version with an Install update button, and the system asks for your password. The AppImage replaces its own file, without a password. The AUR package doesn't check for updates; `yay -Syu` updates it with the rest of the system.

Files: `~/.local/share/klc`.

Uninstall: `sudo pacman -R klc`, `sudo apt remove klc`, `sudo dnf remove klc` or `sudo zypper remove klc`. For the AppImage, delete the file and `~/.local/share/applications/klc.qml.desktop`. KDE removes the Super+C entry by itself; on other desktops it stays in the keyboard settings, delete it there. To remove everything, also delete `~/.local/share/klc`.

</details>

### macOS 13.5 or later

Apple Silicon or Intel. Open Terminal (<kbd>⌘</kbd>+<kbd>Space</kbd>, type Terminal) and paste:

```sh
curl -fsSL https://github.com/SatoshiMota/klc/releases/latest/download/KLC-macos-install.sh | sh
```

<details>
<summary>Why only this way, hotkey, updates, uninstall</summary>

The script picks the build for your processor, puts KLC.app into Applications and turns on the hotkey. There is nothing to click. Install KLC only this way: the app isn't signed with a paid Apple developer account, and macOS calls such an app "damaged" when it comes from a browser. A file downloaded with `curl` isn't blocked.

Hotkey: ⌃⌥C (Control+Option+C). It takes three keys because every two-key combination with C is taken: ⌘C copies, ⌃C stops programs in Terminal, ⌥C types ç. To change it, put one line such as `Ctrl+Option+K` into `~/Library/Application Support/KLC/hotkey.txt` and start KLC again.

Updates: Settings show a new version with an Install update button, and KLC.app is replaced in place. If KLC.app sits in a folder you can't write to, the update line doesn't appear.

Files: `~/Library/Application Support/KLC`.

Uninstall: drag KLC.app from Applications to the Trash. Within a minute KLC removes itself from the login items. To remove everything, also delete `~/Library/Application Support/KLC`.

I don't have a Mac, and macOS may only run on Apple hardware, so I can't test it in a virtual machine either. Every release is installed and started automatically on a GitHub Mac, but nobody uses the macOS version every day. If something breaks, please [open an issue](https://github.com/SatoshiMota/klc/issues).

</details>

## Using KLC

The window shows the original and the fixed variants. If the clipboard is empty, it opens with a field to type into.

| Key | Action |
|---|---|
| <kbd>Enter</kbd> | copy and close |
| <kbd>↑</kbd> <kbd>↓</kbd> | choose a variant |
| <kbd>Tab</kbd> | edit the text by hand |
| <kbd>Alt</kbd>+<kbd>↓</kbd> | next marked word |
| <kbd>Esc</kbd> | close without changes |

Green words were fixed, yellow ones are KLC's guesses. Click any of them to see the options; KLC remembers what you pick. Capital letters, colloquial spellings and ambiguous words are only suggested, never changed on their own. Click the first word of a sentence that starts with a small letter, and the list offers to capitalize all sentence starts at once (and later to undo it).

<p align="center"><img src="https://raw.githubusercontent.com/SatoshiMota/klc/media/klc-demo-options-en.webp" width="760" alt="A yellow word shows its options and gelsen becomes gelesen; then the first word of a sentence offers to capitalize all sentence starts at once"></p>

Settings hold the window size (also <kbd>Ctrl</kbd>+<kbd>+</kbd>, <kbd>Ctrl</kbd>+<kbd>-</kbd>, <kbd>Ctrl</kbd>+<kbd>0</kbd>), the layout language, the interface language (36 languages) and 18 window styles: point at a style to try it, click to keep it.

<p align="center"><img src="https://raw.githubusercontent.com/SatoshiMota/klc/media/klc-demo-styles.webp" width="760" alt="The same fix in nine of the 18 window styles"></p>

The layout language is the one you type in besides English. It follows the interface language, which follows the system. If your system is in English or in a language KLC doesn't have, the first window opens Settings so you can pick one. All 47 languages ship inside KLC; nothing is downloaded.

## Languages

| Language | Wrong layout | Typos | Also |
|---|---|---|---|
| Russian | yes | fixed, the sentence decides between similar words | commas, also the ones that don't belong, words apart, together or with a hyphen (соц сети → соцсети), «не» and «ни», -тся/-ться, one real word typed for another (живем в частом доме → в частном), wrong verb endings (смотрют → смотрят), common mistakes in phrases, text typed with the Ukrainian layout on (чтобі → чтобы); text in Latin letters is left alone and gets a Cyrillic row (privet → привет) |
| Ukrainian | yes | fixed | commas, missing apostrophe (п'ять) and hyphens (будь-який), wrong verb endings (вони бачуть → вони бачать), text typed with the Russian layout on (привыт → привіт), common mistakes (самий кращий → найкращий); text in Latin letters is left alone and gets a Cyrillic row (pryvit → привіт) |
| Belarusian | yes | fixed | commas, ў, apostrophe, hyphens (па-беларуску), text typed with the Russian layout on (прывитанне → прывітанне) |
| Bulgarian | yes, phonetic and BDS | fixed | commas, common mistakes (незнам → не знам); text in Latin letters is left alone and gets a Cyrillic row (blagodarya → благодаря) |
| Serbian | yes | fixed | commas, common mistakes (немогу → не могу), missing accents in Latin letters (vec → već); Cyrillic result plus a Latin-script row |
| Macedonian | yes | fixed | commas, common mistakes (неможам → не можам) |
| Kazakh, Kyrgyz, Tajik, Uzbek (Cyrillic), Tatar, Bashkir, Chuvash | yes | local letters typed as Russian ones (қ → к) and swapped letters; the rest is highlighted | Uzbek in Latin letters is left alone and gets a Cyrillic row (havo → ҳаво) |
| Mongolian (Cyrillic) | yes | fixed | |
| Greek | yes, accents via «;» | fixed | missing accents (καλημερα → καλημέρα), final ς (κόσμοσ → κόσμος), common mistakes (ότι θες → ό,τι θες); Greeklish is left alone and gets a Greek row (8a pame → θα πάμε) |
| Armenian | yes, Eastern and Western | highlighted (swapped and doubled letters are fixed) | |
| Georgian | yes | highlighted (swapped and doubled letters are fixed) | |
| Hebrew | yes | highlighted (final letters ך ם ן ץ are fixed: שלומ → שלום) | |
| Arabic, Persian, Urdu, Pashto, Kurdish (Sorani), Uyghur | yes | highlighted (swapped and doubled letters are fixed) | Arabic: common mistakes are fixed (لاكن → لكن, إستخدام → استخدام); Persian: the half-space (می خواهم → می‌خواهم) |
| Korean | yes, 2-set | no | common mistakes (되요 → 돼요, 몇일 → 며칠) |
| Thai, Khmer, Lao, Burmese | yes | no | |
| German, French, Spanish, Portuguese, Italian | yes (QWERTZ, AZERTY and the layouts of Belgium, Switzerland, Canada, Latin America and Brazil), with dead keys (est'a → está, for[et → forêt) | fixed | commas, missing accents (Grusse → Grüße), words that sound alike (das/dass, a/à, hai/ai), German nouns with a small letter, hyphens and split words (ce jour là → ce jour-là), common mistakes (qual'è → qual è) |
| Polish, Czech, Slovak, Hungarian, Romanian, Croatian, Slovenian, Lithuanian, Latvian, Estonian, Turkish, Azerbaijani | yes, with dead keys (Czech te+d → teď) | fixed | commas except in Turkish and Azerbaijani, missing accents and special letters, Turkish İ and ı (Isik → Işık, Iyi → İyi), common mistakes except in Lithuanian, Latvian and Estonian (napewno → na pewno, herşey → her şey) |
| Vietnamese | yes | highlighted | Telex and VNI typed without a Vietnamese keyboard (Vieejt, Vie65t → Việt), text typed with no tone marks at all (Toi khong biet → Tôi không biết) |

English is checked in every pair: typos, apostrophes (dont → don't), commas, a/an, their/there, common mistakes of learners (he dont know → he doesn't know).

KLC adds a comma only when it is sure. In Russian a small network inside KLC reads the sentence: it finds about two thirds of the missing commas, removes the ones that don't belong (Он ответил, что, не придёт → Он ответил, что не придёт) and puts the dash before «это» (лучшая игра это шахматы → лучшая игра — это шахматы). The other languages go by rules. In news they find about half of the missing commas in Ukrainian, Czech, Slovak, Slovenian, Latvian and Estonian, a quarter in German, and only a few percent in English, French, Italian and Spanish, where commas depend more on the writer.

Where typos are only highlighted, a wrong fix is too likely, and a wrong fix is worse than none. For the same reason, outside Russian and Ukrainian KLC highlights a change that touches only the last letters of a word instead of making it: that is more often another form of the same word than a typo. Letters that sound alike are the exception (Spanish nuebo → nuevo, Czech jazik → jazyk). A missing accent is restored on its own only when one spelling is far more common than the others or when the neighbouring words point to one spelling (esta casa, está en casa); otherwise the word is highlighted with the choices. It doesn't matter whether all accents are missing or only some; names in a text that has accents are left alone.

## Privacy

KLC doesn't send or store your text. The window talks to the engine only inside your computer (`127.0.0.1`).

Online, KLC only checks for updates: every 3 days, or when you press Check for updates in Settings, it asks GitHub for the latest release and sends nothing else. A downloaded update is checked against the release's `SHA256SUMS` before it is installed. To turn the check off, put `{"off": true}` into `update.json` in the settings folder. KLC uses `HTTPS_PROXY` (or `ALL_PROXY`) and `NO_PROXY` from the environment.

The settings folder holds your settings, the word variants you picked (`learned.json`) and a log without any text (`debug.log`). All languages are compressed inside KLC (111 MB). The one you use is unpacked once (1 to 79 MB) and replaced when you pick another language or install a version with a newer dictionary.

## Build

You need Linux (Arch, Debian/Ubuntu, Fedora or a derivative) and node 18+. The Windows and macOS versions are built there too. Run from the project folder:

```sh
node klc.js                    # open the window without installing (needs qml from Qt 6)
node klc.js --build            # Windows + Linux + macOS
node klc.js --build video      # the demo pictures from this page
node klc.js --build Windows    # One: Windows / Linux / macOS
node klc.js --build langs      # compress edited langs/<code>.txt into langs/<code>.txt.br
```

The results go to `build/`: `KLC-windows-x64-setup.exe`, `KLC-windows-install.ps1`, `KLC-linux.deb`, `KLC-linux.rpm`, `KLC-linux-x64.AppImage`, `KLC-linux-arm64.AppImage`, `KLC-macos-arm64.zip`, `KLC-macos-x64.zip`, `KLC-macos-install.sh` and `SHA256SUMS`. The three systems build in parallel, and each output line starts with its name.

Missing tools (curl, 7z, rsvg-convert, rpmbuild, mksquashfs; for the video also Xvfb, xdotool, xclip, xsetroot, ffmpeg) are installed for the build and removed afterwards; sudo asks for the password once. Zig, NSIS, Qt, node, the AppImage runtime and a few X11 libraries from old Debian packages are downloaded into `~/.cache/klc-build` without installing; you can delete that folder.

`--build langs` compresses every changed `langs/<code>.txt` and updates `langs/index.json`. The plain `.txt` files (590 MB) aren't in the repository; when one sits next to its `.txt.br`, `node klc.js` reads it directly. A language file is plain text: unpack it with `brotli -d ru.txt.br` and open it in any editor. It starts with a description and a table of contents, followed by word lists with frequencies, word forms, the keyboard layout and the rules.

`--build video` films the KLC from this folder on a virtual screen, in a few minutes, into `build/media/`: the chat demo and the marked-word demo in English and Russian and the window styles. The pictures on this page come from the `media` branch, which holds only the latest set.

All the code is in `klc.js`, the window in `ui/` (Qt Quick), the build in `pkg/build.js`. The Windows, macOS and AppImage versions carry their own node and Qt; the Linux packages use the system's.

## License

KLC is [MIT](LICENSE). The dictionaries are built from open sources (wordfreq, Hunspell dictionaries, Wikipedia word counts, OpenSubtitles frequency lists and others) and follow their terms; some of them allow only non-commercial use. The fonts are SIL OFL 1.1. The Windows, macOS and AppImage versions include Qt (LGPL-3.0) and Node.js (MIT); the AppImage also has xclip (GPL-2.0), wl-clipboard (GPL-3.0) and X11 libraries from Debian. All sources and licenses: [LICENSE-THIRD-PARTY.txt](LICENSE-THIRD-PARTY.txt).
