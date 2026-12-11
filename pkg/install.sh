#!/bin/sh
set -eu

REPO=${KLC_REPO:-__REPO__}
BASE=${KLC_RELEASE_URL:-https://github.com/$REPO/releases/latest/download}

say() { printf '%s\n' "$*"; }
die() { printf 'KLC: %s\n' "$*" >&2; exit 1; }
has() { command -v "$1" > /dev/null 2>&1; }
case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in ru*) ru=1 ;; *) ru= ;; esac
m() { if [ -n "$ru" ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }

fetch() {
  say "$(m "Downloading $1" "Скачиваю $1")"
  curl -fL --retry 3 --progress-bar -o "$tmp/$1" "$BASE/$1" || die "$(m "could not download $BASE/$1" "не скачался $BASE/$1")"
}

mac_install() {
  case $(uname -m) in
    arm64) arch=arm64 ;;
    *) arch=x64 ;;
  esac
  fetch "KLC-macos-$arch.zip"
  dest=/Applications
  [ -w "$dest" ] || dest=$HOME/Applications
  mkdir -p "$dest"
  app=$dest/KLC.app
  support="$HOME/Library/Application Support/KLC"
  if [ -d "$app" ]; then
    "$app/Contents/MacOS/klc" --uninstall > /dev/null 2>&1 || true
    rm -rf "$app"
  fi
  ditto -x -k "$tmp/KLC-macos-$arch.zip" "$dest"
  xattr -dr com.apple.quarantine "$app" 2> /dev/null || true
  mkdir -p "$support"
  : > "$support/welcomed"
  rm -f "$support/hotkey-active.txt"
  "$app/Contents/MacOS/klc" --install
  n=0
  while [ ! -s "$support/hotkey-active.txt" ] && [ $n -lt 60 ]; do
    sleep 0.1
    n=$((n + 1))
  done
  key=$(cat "$support/hotkey-active.txt" 2> /dev/null || true)
  say ''
  say "$(m "KLC is installed: $app" "KLC установлен: $app")"
  if [ -n "$key" ]; then
    say "$(m "Copy text (Cmd+C) and press $key: KLC shows it in the right layout with the typos fixed." "Скопируй текст (Cmd+C) и нажми $key - KLC покажет его в правильной раскладке и с исправленными опечатками.")"
  else
    say "$(m '⌃⌥C and ⌃⌥⌘C are used by other programs. Open KLC from Applications, and write your own key' 'Клавиши ⌃⌥C и ⌃⌥⌘C заняты другими программами. Открывай KLC из «Программ», а свою клавишу запиши')"
    say "$(m 'into ~/Library/Application Support/KLC/hotkey.txt (for example Ctrl+Option+K), then open KLC again.' 'в ~/Library/Application Support/KLC/hotkey.txt (например Ctrl+Option+K) и открой KLC ещё раз.')"
  fi
  say "$(m 'To remove: drag KLC.app from Applications to the Trash (within a minute KLC removes itself from the login items).' 'Удалить: перетащи KLC.app из «Программ» в Корзину (через минуту KLC сам уберёт себя из автозапуска).')"
}

main() {
  [ "$(uname -s)" = Darwin ] || die "$(m 'this command is for macOS; for Windows the README has a PowerShell command, for Linux - the packages' 'эта команда для macOS; для Windows в README есть команда для PowerShell, для Linux - пакеты')"
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then
    die "$(m 'run the command without sudo' 'запусти команду без sudo')"
  fi
  has curl || die "$(m 'curl is needed' 'нужен curl')"
  tmp=$(mktemp -d)
  chmod 755 "$tmp"
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' INT TERM
  mac_install
}

main "$@"
