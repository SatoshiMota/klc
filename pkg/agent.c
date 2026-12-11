#ifdef _WIN32
#include <windows.h>
#include <shellapi.h>
#include <tlhelp32.h>
#include <wchar.h>
#include <wctype.h>
#include <stdlib.h>
#include <string.h>

#define WM_TRAY (WM_APP + 1)
#define WM_HELLO (WM_APP + 2)
#define CMD_OPEN 101
#define CMD_AUTOSTART 102
#define CMD_QUIT 103
#define TIMER_RAISE 1
#define HOTKEY_ID 1

static const wchar_t AGENT_CLASS[] = L"KLC.Agent";
static const wchar_t WINDOW_TITLE[] = L"KLC";
static const wchar_t RUN_KEY[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";

static wchar_t base[MAX_PATH];
static wchar_t self[MAX_PATH];
static wchar_t keyText[64];
static wchar_t keyWanted[64];
static BOOL keyOk;
static HWND agentHwnd;
static HHOOK keyHook;
static UINT hookMods;
static UINT hookVk;
static BOOL hookEaten;
static NOTIFYICONDATAW tray;
static UINT taskbarCreated;
static DWORD raiseNode;
static int raiseTicks;

static void locate(void) {
  GetModuleFileNameW(NULL, self, MAX_PATH);
  wcscpy(base, self);
  wchar_t *slash = wcsrchr(base, L'\\');
  if (slash) *slash = 0;
}

static DWORD parentOf(DWORD pid) {
  DWORD parent = 0;
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return 0;
  PROCESSENTRY32W pe;
  pe.dwSize = sizeof pe;
  if (Process32FirstW(snap, &pe)) {
    do {
      if (pe.th32ProcessID == pid) {
        parent = pe.th32ParentProcessID;
        break;
      }
    } while (Process32NextW(snap, &pe));
  }
  CloseHandle(snap);
  return parent;
}

typedef struct {
  DWORD node;
  HWND found;
} Hunt;

static BOOL CALLBACK huntWindow(HWND hwnd, LPARAM lp) {
  Hunt *hunt = (Hunt *)lp;
  wchar_t title[64];
  if (!IsWindowVisible(hwnd) || !GetWindowTextW(hwnd, title, 64) || wcsncmp(title, WINDOW_TITLE, 3) || (title[3] && title[3] != L' ')) return TRUE;
  DWORD pid = 0;
  GetWindowThreadProcessId(hwnd, &pid);
  if (hunt->node && parentOf(pid) != hunt->node) return TRUE;
  hunt->found = hwnd;
  return FALSE;
}

static HWND klcWindow(DWORD node) {
  Hunt hunt = { node, NULL };
  EnumWindows(huntWindow, (LPARAM)&hunt);
  return hunt.found;
}

static void bringUp(HWND hwnd) {
  if (GetForegroundWindow() == hwnd) return;
  if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
  if (SetForegroundWindow(hwnd) && GetForegroundWindow() == hwnd) return;
  HWND fg = GetForegroundWindow();
  DWORD fgThread = fg ? GetWindowThreadProcessId(fg, NULL) : 0;
  DWORD me = GetCurrentThreadId();
  BOOL attached = fgThread && fgThread != me && AttachThreadInput(me, fgThread, TRUE);
  BringWindowToTop(hwnd);
  SetForegroundWindow(hwnd);
  if (attached) AttachThreadInput(me, fgThread, FALSE);
}

enum { T_LAUNCH, T_TIP_OK, T_TIP_BUSY, T_HELLO_TITLE, T_HELLO, T_BUSY_TITLE, T_BUSY, T_OPEN, T_AUTOSTART, T_QUIT, T_COUNT };
static wchar_t texts[T_COUNT][384];

static void complain(const wchar_t *text) {
  MessageBoxW(NULL, text, L"KLC", MB_OK | MB_ICONWARNING | MB_TOPMOST | MB_SETFOREGROUND);
}

static DWORD launchNode(void) {
  wchar_t cmd[3 * MAX_PATH + 16];
  _snwprintf(cmd, sizeof cmd / sizeof *cmd, L"\"%ls\\node.exe\" \"%ls\\klc.js\"", base, base);
  cmd[sizeof cmd / sizeof *cmd - 1] = 0;
  STARTUPINFOW si;
  ZeroMemory(&si, sizeof si);
  si.cb = sizeof si;
  PROCESS_INFORMATION pi;
  AllowSetForegroundWindow(ASFW_ANY);
  if (!CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, base, &si, &pi)) {
    complain(texts[T_LAUNCH]);
    return 0;
  }
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return pi.dwProcessId;
}

static BOOL startSelf(const wchar_t *args) {
  wchar_t cmd[MAX_PATH + 64];
  _snwprintf(cmd, sizeof cmd / sizeof *cmd, L"\"%ls\" %ls", self, args);
  cmd[sizeof cmd / sizeof *cmd - 1] = 0;
  STARTUPINFOW si;
  ZeroMemory(&si, sizeof si);
  si.cb = sizeof si;
  PROCESS_INFORMATION pi;
  if (!CreateProcessW(NULL, cmd, NULL, NULL, FALSE, 0, NULL, base, &si, &pi)) return FALSE;
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  return TRUE;
}

static BOOL autostart(void) {
  wchar_t value[MAX_PATH + 32];
  DWORD size = sizeof value;
  return RegGetValueW(HKEY_CURRENT_USER, RUN_KEY, L"KLC", RRF_RT_REG_SZ, NULL, value, &size) == ERROR_SUCCESS;
}

static void setAutostart(BOOL on) {
  if (!on) {
    RegDeleteKeyValueW(HKEY_CURRENT_USER, RUN_KEY, L"KLC");
    return;
  }
  wchar_t value[MAX_PATH + 32];
  _snwprintf(value, sizeof value / sizeof *value, L"\"%ls\" --agent", self);
  value[sizeof value / sizeof *value - 1] = 0;
  RegSetKeyValueW(HKEY_CURRENT_USER, RUN_KEY, L"KLC", REG_SZ, value, (DWORD)((wcslen(value) + 1) * sizeof(wchar_t)));
}

static BOOL same(const wchar_t *a, const wchar_t *b) {
  return _wcsicmp(a, b) == 0;
}

static BOOL parseKey(const wchar_t *text, UINT *mods, UINT *vk) {
  wchar_t part[32];
  int len = 0;
  *mods = 0;
  *vk = 0;
  for (const wchar_t *p = text;; p++) {
    if (*p && *p != L'+') {
      if (*p != L' ' && len < 31) part[len++] = *p;
      continue;
    }
    part[len] = 0;
    if (!len) return FALSE;
    if (same(part, L"win") || same(part, L"super") || same(part, L"meta")) *mods |= MOD_WIN;
    else if (same(part, L"ctrl") || same(part, L"control")) *mods |= MOD_CONTROL;
    else if (same(part, L"alt")) *mods |= MOD_ALT;
    else if (same(part, L"shift")) *mods |= MOD_SHIFT;
    else if (*vk) return FALSE;
    else if (len == 1 && part[0] < 128 && iswalnum(part[0])) *vk = towupper(part[0]);
    else if ((part[0] == L'F' || part[0] == L'f') && len <= 3 && _wtoi(part + 1) >= 1 && _wtoi(part + 1) <= 24) *vk = VK_F1 + _wtoi(part + 1) - 1;
    else if (same(part, L"space")) *vk = VK_SPACE;
    else if (same(part, L"pause")) *vk = VK_PAUSE;
    else if (same(part, L"insert") || same(part, L"ins")) *vk = VK_INSERT;
    else if (same(part, L"scrolllock") || same(part, L"scroll")) *vk = VK_SCROLL;
    else return FALSE;
    len = 0;
    if (!*p) break;
  }
  return *vk != 0;
}

static void keyName(UINT mods, UINT vk, wchar_t *out) {
  out[0] = 0;
  if (mods & MOD_WIN) wcscat(out, L"Win+");
  if (mods & MOD_CONTROL) wcscat(out, L"Ctrl+");
  if (mods & MOD_ALT) wcscat(out, L"Alt+");
  if (mods & MOD_SHIFT) wcscat(out, L"Shift+");
  wchar_t key[16];
  if (vk >= VK_F1 && vk <= VK_F24) _snwprintf(key, 16, L"F%u", vk - VK_F1 + 1);
  else if (vk == VK_SPACE) wcscpy(key, L"Space");
  else if (vk == VK_PAUSE) wcscpy(key, L"Pause");
  else if (vk == VK_INSERT) wcscpy(key, L"Insert");
  else if (vk == VK_SCROLL) wcscpy(key, L"ScrollLock");
  else {
    key[0] = (wchar_t)vk;
    key[1] = 0;
  }
  key[15] = 0;
  wcscat(out, key);
}

static BOOL dataFile(const wchar_t *name, wchar_t *out) {
  DWORD n = GetEnvironmentVariableW(L"APPDATA", out, MAX_PATH);
  if (!n || n > MAX_PATH - 40) return FALSE;
  wcscat(out, L"\\KLC");
  CreateDirectoryW(out, NULL);
  wcscat(out, L"\\");
  wcscat(out, name);
  return TRUE;
}

static const char *const TEXT_KEYS[T_COUNT] = { "agent_launch_failed", "agent_tip_ok", "agent_tip_busy", "agent_hello_title", "agent_hello", "agent_busy_title", "agent_busy", "agent_open", "agent_autostart", "agent_quit" };
static const wchar_t *const TEXT_DEFAULTS[T_COUNT] = {
  L"Could not start KLC (node.exe). Please reinstall KLC.",
  L"KLC: copy text and press %ls",
  L"KLC: %ls is taken, open KLC from here",
  L"KLC is running",
  L"Copy text (Ctrl+C) and press %ls.",
  L"KLC: the hotkey is taken",
  L"%ls is used by another program. Open KLC from the tray icon or the Start menu. Your own key: the file %%APPDATA%%\\KLC\\hotkey.txt, for example Ctrl+Alt+K.",
  L"Open KLC",
  L"Start with Windows",
  L"Quit",
};

static BOOL safeFormat(const wchar_t *s) {
  int slots = 0;
  for (; *s; s++) {
    if (*s != L'%') continue;
    if (s[1] == L'%') s++;
    else if (s[1] == L'l' && s[2] == L's') {
      s += 2;
      slots++;
    } else return FALSE;
  }
  return slots <= 1;
}

static void loadTexts(void) {
  for (int i = 0; i < T_COUNT; i++) wcscpy(texts[i], TEXT_DEFAULTS[i]);
  wchar_t file[MAX_PATH];
  if (!dataFile(L"agent.txt", file)) return;
  if (GetFileAttributesW(file) == INVALID_FILE_ATTRIBUTES) {
    wchar_t cmd[3 * MAX_PATH + 32];
    _snwprintf(cmd, sizeof cmd / sizeof *cmd, L"\"%ls\\node.exe\" \"%ls\\klc.js\" --agent-text", base, base);
    cmd[sizeof cmd / sizeof *cmd - 1] = 0;
    STARTUPINFOW si;
    ZeroMemory(&si, sizeof si);
    si.cb = sizeof si;
    PROCESS_INFORMATION pi;
    if (CreateProcessW(NULL, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, base, &si, &pi)) {
      WaitForSingleObject(pi.hProcess, 5000);
      CloseHandle(pi.hThread);
      CloseHandle(pi.hProcess);
    }
  }
  HANDLE h = CreateFileW(file, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, NULL, OPEN_EXISTING, 0, NULL);
  if (h == INVALID_HANDLE_VALUE) return;
  static char buf[32768];
  DWORD got = 0;
  ReadFile(h, buf, sizeof buf - 1, &got, NULL);
  CloseHandle(h);
  buf[got] = 0;
  for (char *line = buf; line && *line;) {
    char *next = strchr(line, '\n');
    if (next) *next++ = 0;
    char *tab = strchr(line, '\t');
    if (tab) {
      *tab = 0;
      for (int i = 0; i < T_COUNT; i++) {
        if (strcmp(line, TEXT_KEYS[i])) continue;
        wchar_t w[384];
        int n = MultiByteToWideChar(CP_UTF8, 0, tab + 1, -1, w, 384);
        if (n > 1 && safeFormat(w)) wcscpy(texts[i], w);
      }
    }
    line = next;
  }
}

static void writeStatus(const wchar_t *text) {
  wchar_t file[MAX_PATH];
  if (!dataFile(L"hotkey-active.txt", file)) return;
  char buf[128];
  int n = WideCharToMultiByte(CP_UTF8, 0, text, -1, buf, sizeof buf, NULL, NULL);
  HANDLE h = CreateFileW(file, GENERIC_WRITE, FILE_SHARE_READ, NULL, CREATE_ALWAYS, 0, NULL);
  if (h == INVALID_HANDLE_VALUE) return;
  DWORD done;
  if (n > 1) WriteFile(h, buf, (DWORD)(n - 1), &done, NULL);
  CloseHandle(h);
}

static void readHotkeyFile(wchar_t *out, int cap) {
  out[0] = 0;
  wchar_t file[MAX_PATH];
  if (!dataFile(L"hotkey.txt", file)) return;
  HANDLE h = CreateFileW(file, GENERIC_READ, FILE_SHARE_READ, NULL, OPEN_EXISTING, 0, NULL);
  if (h == INVALID_HANDLE_VALUE) return;
  char buf[128];
  DWORD got = 0;
  ReadFile(h, buf, sizeof buf - 1, &got, NULL);
  CloseHandle(h);
  buf[got] = 0;
  char *start = buf;
  if ((unsigned char)start[0] == 0xEF && (unsigned char)start[1] == 0xBB && (unsigned char)start[2] == 0xBF) start += 3;
  char *end = start;
  while (*end && *end != '\r' && *end != '\n') end++;
  *end = 0;
  int len = MultiByteToWideChar(CP_UTF8, 0, start, -1, out, cap);
  if (len <= 0) out[0] = 0;
  int i = (int)wcslen(out);
  while (i > 0 && out[i - 1] == L' ') out[--i] = 0;
}

static BOOL held(int vk) {
  return (GetAsyncKeyState(vk) & 0x8000) != 0;
}

static void maskWin(void) {
  INPUT in[2];
  ZeroMemory(in, sizeof in);
  in[0].type = INPUT_KEYBOARD;
  in[0].ki.wVk = 0xE8;
  in[1] = in[0];
  in[1].ki.dwFlags = KEYEVENTF_KEYUP;
  SendInput(2, in, sizeof *in);
}

static LRESULT CALLBACK keyProc(int code, WPARAM wp, LPARAM lp) {
  if (code == HC_ACTION) {
    KBDLLHOOKSTRUCT *k = (KBDLLHOOKSTRUCT *)lp;
    if (!(k->flags & LLKHF_INJECTED) && k->vkCode == hookVk) {
      if (wp == WM_KEYDOWN || wp == WM_SYSKEYDOWN) {
        BOOL win = held(VK_LWIN) || held(VK_RWIN);
        BOOL ctrl = held(VK_CONTROL);
        BOOL alt = held(VK_MENU);
        BOOL shift = held(VK_SHIFT);
        if (win && ctrl == !!(hookMods & MOD_CONTROL) && alt == !!(hookMods & MOD_ALT) && shift == !!(hookMods & MOD_SHIFT)) {
          if (!hookEaten) {
            maskWin();
            PostMessageW(agentHwnd, WM_HOTKEY, HOTKEY_ID, 0);
          }
          hookEaten = TRUE;
          return 1;
        }
      } else if (hookEaten) {
        hookEaten = FALSE;
        return 1;
      }
    }
  }
  return CallNextHookEx(keyHook, code, wp, lp);
}

static void registerKey(HWND hwnd) {
  wchar_t custom[64];
  readHotkeyFile(custom, 64);
  const wchar_t *choices[2] = { L"Win+C", L"Ctrl+Alt+C" };
  int count = 2;
  if (custom[0]) {
    choices[0] = custom;
    count = 1;
  }
  wcscpy(keyWanted, choices[0]);
  keyOk = FALSE;
  for (int i = 0; i < count; i++) {
    UINT mods, vk;
    if (!parseKey(choices[i], &mods, &vk)) continue;
    if (mods & MOD_WIN) {
      hookMods = mods;
      hookVk = vk;
      keyHook = SetWindowsHookExW(WH_KEYBOARD_LL, keyProc, GetModuleHandleW(NULL), 0);
    }
    if (RegisterHotKey(hwnd, HOTKEY_ID, mods | MOD_NOREPEAT, vk) || RegisterHotKey(hwnd, HOTKEY_ID, mods, vk) || keyHook) {
      keyOk = TRUE;
      keyName(mods, vk, keyText);
      writeStatus(keyText);
      return;
    }
  }
  wcscpy(keyText, keyWanted);
  writeStatus(L"-");
}

static void trayText(void) {
  _snwprintf(tray.szTip, 128, texts[keyOk ? T_TIP_OK : T_TIP_BUSY], keyText);
  tray.szTip[127] = 0;
}

static void balloon(BOOL hello) {
  tray.uFlags = NIF_INFO;
  tray.dwInfoFlags = keyOk ? NIIF_INFO : NIIF_WARNING;
  if (keyOk) {
    _snwprintf(tray.szInfoTitle, 64, L"%ls", texts[T_HELLO_TITLE]);
    _snwprintf(tray.szInfo, 256, texts[T_HELLO], keyText);
  } else {
    _snwprintf(tray.szInfoTitle, 64, L"%ls", texts[T_BUSY_TITLE]);
    _snwprintf(tray.szInfo, 256, texts[T_BUSY], keyText);
  }
  tray.szInfoTitle[63] = 0;
  tray.szInfo[255] = 0;
  if (hello || !keyOk) Shell_NotifyIconW(NIM_MODIFY, &tray);
  tray.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
}

static void addTray(HWND hwnd, BOOL hello) {
  ZeroMemory(&tray, sizeof tray);
  tray.cbSize = sizeof tray;
  tray.hWnd = hwnd;
  tray.uID = 1;
  tray.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
  tray.uCallbackMessage = WM_TRAY;
  tray.hIcon = (HICON)LoadImageW(GetModuleHandleW(NULL), MAKEINTRESOURCEW(1), IMAGE_ICON, GetSystemMetrics(SM_CXSMICON), GetSystemMetrics(SM_CYSMICON), 0);
  trayText();
  Shell_NotifyIconW(NIM_ADD, &tray);
  balloon(hello);
}

static void openKlc(HWND hwnd) {
  raiseNode = launchNode();
  raiseTicks = 80;
  if (raiseNode) SetTimer(hwnd, TIMER_RAISE, 100, NULL);
}

static void menu(HWND hwnd) {
  HMENU m = CreatePopupMenu();
  wchar_t open[96];
  if (keyOk) _snwprintf(open, 96, L"%ls\t%ls", texts[T_OPEN], keyText);
  else _snwprintf(open, 96, L"%ls", texts[T_OPEN]);
  open[95] = 0;
  AppendMenuW(m, MF_STRING, CMD_OPEN, open);
  AppendMenuW(m, MF_STRING | (autostart() ? MF_CHECKED : MF_UNCHECKED), CMD_AUTOSTART, texts[T_AUTOSTART]);
  AppendMenuW(m, MF_SEPARATOR, 0, NULL);
  AppendMenuW(m, MF_STRING, CMD_QUIT, texts[T_QUIT]);
  SetMenuDefaultItem(m, CMD_OPEN, FALSE);
  POINT p;
  GetCursorPos(&p);
  SetForegroundWindow(hwnd);
  TrackPopupMenu(m, TPM_RIGHTBUTTON | TPM_BOTTOMALIGN, p.x, p.y, 0, hwnd, NULL);
  PostMessageW(hwnd, WM_NULL, 0, 0);
  DestroyMenu(m);
}

static LRESULT CALLBACK agentProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp) {
  if (taskbarCreated && msg == taskbarCreated) {
    addTray(hwnd, FALSE);
    return 0;
  }
  switch (msg) {
  case WM_HOTKEY:
    if (wp == HOTKEY_ID) openKlc(hwnd);
    return 0;
  case WM_HELLO:
    balloon(TRUE);
    return 0;
  case WM_TIMER:
    if (wp == TIMER_RAISE) {
      HWND w = klcWindow(raiseNode);
      if (w) bringUp(w);
      if (w || --raiseTicks <= 0) KillTimer(hwnd, TIMER_RAISE);
    }
    return 0;
  case WM_TRAY:
    if (lp == WM_LBUTTONUP) openKlc(hwnd);
    else if (lp == WM_RBUTTONUP || lp == WM_CONTEXTMENU) menu(hwnd);
    return 0;
  case WM_COMMAND:
    if (LOWORD(wp) == CMD_OPEN) openKlc(hwnd);
    else if (LOWORD(wp) == CMD_AUTOSTART) setAutostart(!autostart());
    else if (LOWORD(wp) == CMD_QUIT) DestroyWindow(hwnd);
    return 0;
  case WM_CLOSE:
    DestroyWindow(hwnd);
    return 0;
  case WM_DESTROY:
    if (keyHook) UnhookWindowsHookEx(keyHook);
    UnregisterHotKey(hwnd, HOTKEY_ID);
    Shell_NotifyIconW(NIM_DELETE, &tray);
    PostQuitMessage(0);
    return 0;
  }
  return DefWindowProcW(hwnd, msg, wp, lp);
}

static int agent(BOOL hello) {
  HANDLE mutex = CreateMutexW(NULL, FALSE, L"Local\\KLC.Agent");
  if (GetLastError() == ERROR_ALREADY_EXISTS) {
    HWND other = FindWindowW(AGENT_CLASS, NULL);
    if (other && hello) PostMessageW(other, WM_HELLO, 0, 0);
    return 0;
  }
  WNDCLASSW wc;
  ZeroMemory(&wc, sizeof wc);
  wc.lpfnWndProc = agentProc;
  wc.hInstance = GetModuleHandleW(NULL);
  wc.lpszClassName = AGENT_CLASS;
  wc.hIcon = LoadIconW(wc.hInstance, MAKEINTRESOURCEW(1));
  RegisterClassW(&wc);
  HWND hwnd = CreateWindowExW(WS_EX_TOOLWINDOW, AGENT_CLASS, L"KLC", WS_POPUP, 0, 0, 0, 0, NULL, NULL, wc.hInstance, NULL);
  if (!hwnd) return 1;
  taskbarCreated = RegisterWindowMessageW(L"TaskbarCreated");
  agentHwnd = hwnd;
  registerKey(hwnd);
  addTray(hwnd, hello);
  MSG m;
  while (GetMessageW(&m, NULL, 0, 0) > 0) {
    TranslateMessage(&m);
    DispatchMessageW(&m);
  }
  if (mutex) CloseHandle(mutex);
  return 0;
}

static BOOL ours(DWORD pid, const wchar_t *const *names, int count) {
  HANDLE p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
  if (!p) return FALSE;
  wchar_t image[MAX_PATH * 2];
  DWORD size = MAX_PATH * 2;
  BOOL hit = FALSE;
  if (QueryFullProcessImageNameW(p, 0, image, &size)) {
    for (int i = 0; i < count && !hit; i++) {
      wchar_t want[MAX_PATH * 2];
      _snwprintf(want, MAX_PATH * 2, L"%ls\\%ls", base, names[i]);
      want[MAX_PATH * 2 - 1] = 0;
      hit = _wcsicmp(image, want) == 0;
    }
  }
  CloseHandle(p);
  return hit;
}

static int stopOurs(BOOL kill) {
  static const wchar_t *const names[] = { L"klc.exe", L"node.exe", L"qt\\bin\\klc-ui.exe" };
  int left = 0;
  DWORD me = GetCurrentProcessId();
  HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
  if (snap == INVALID_HANDLE_VALUE) return 0;
  PROCESSENTRY32W pe;
  pe.dwSize = sizeof pe;
  if (Process32FirstW(snap, &pe)) {
    do {
      if (pe.th32ProcessID == me || !ours(pe.th32ProcessID, names, 3)) continue;
      left++;
      if (!kill) continue;
      HANDLE p = OpenProcess(PROCESS_TERMINATE, FALSE, pe.th32ProcessID);
      if (p) {
        TerminateProcess(p, 0);
        CloseHandle(p);
      }
    } while (Process32NextW(snap, &pe));
  }
  CloseHandle(snap);
  return left;
}

static void quitAll(void) {
  HWND a = FindWindowW(AGENT_CLASS, NULL);
  if (a) PostMessageW(a, WM_CLOSE, 0, 0);
  HWND w = klcWindow(0);
  if (w) PostMessageW(w, WM_CLOSE, 0, 0);
  for (int i = 0; i < 30 && stopOurs(FALSE); i++) Sleep(100);
  stopOurs(TRUE);
}

static int paste(void) {
  BOOL open = FALSE;
  for (int i = 0; i < 40 && !(open = OpenClipboard(NULL)); i++) Sleep(25);
  if (!open) return 2;
  HANDLE h = GetClipboardData(CF_UNICODETEXT);
  const wchar_t *w = h ? (const wchar_t *)GlobalLock(h) : NULL;
  if (!w) {
    CloseClipboard();
    return 1;
  }
  SIZE_T cap = GlobalSize(h) / sizeof(wchar_t);
  int len = 0;
  while ((SIZE_T)len < cap && w[len]) len++;
  int n = len ? WideCharToMultiByte(CP_UTF8, 0, w, len, NULL, 0, NULL, NULL) : 0;
  char *buf = (char *)malloc(n + 1);
  if (buf && n) WideCharToMultiByte(CP_UTF8, 0, w, len, buf, n, NULL, NULL);
  GlobalUnlock(h);
  CloseClipboard();
  if (!buf) return 3;
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  for (int off = 0; off < n;) {
    DWORD done = 0;
    if (!WriteFile(out, buf + off, (DWORD)(n - off), &done, NULL) || !done) break;
    off += (int)done;
  }
  free(buf);
  return 0;
}

static int copy(void) {
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  size_t cap = 65536, len = 0;
  char *buf = (char *)malloc(cap);
  if (!buf) return 3;
  for (;;) {
    if (len == cap) {
      char *more = (char *)realloc(buf, cap * 2);
      if (!more) return 3;
      buf = more;
      cap *= 2;
    }
    DWORD got = 0;
    if (!ReadFile(in, buf + len, (DWORD)(cap - len), &got, NULL) || !got) break;
    len += got;
  }
  int n = len ? MultiByteToWideChar(CP_UTF8, 0, buf, (int)len, NULL, 0) : 0;
  wchar_t *wide = (wchar_t *)malloc((n + 1) * sizeof(wchar_t));
  if (!wide) return 3;
  if (n) MultiByteToWideChar(CP_UTF8, 0, buf, (int)len, wide, n);
  free(buf);
  int lone = 0;
  for (int i = 0; i < n; i++)
    if (wide[i] == L'\n' && (i == 0 || wide[i - 1] != L'\r')) lone++;
  HGLOBAL h = GlobalAlloc(GMEM_MOVEABLE, (n + lone + 1) * sizeof(wchar_t));
  if (!h) return 3;
  wchar_t *dst = (wchar_t *)GlobalLock(h);
  int j = 0;
  for (int i = 0; i < n; i++) {
    if (wide[i] == L'\n' && (i == 0 || wide[i - 1] != L'\r')) dst[j++] = L'\r';
    dst[j++] = wide[i];
  }
  dst[j] = 0;
  GlobalUnlock(h);
  free(wide);
  BOOL open = FALSE;
  for (int i = 0; i < 40 && !(open = OpenClipboard(NULL)); i++) Sleep(25);
  if (!open) {
    GlobalFree(h);
    return 2;
  }
  EmptyClipboard();
  BOOL ok = SetClipboardData(CF_UNICODETEXT, h) != NULL;
  CloseClipboard();
  if (!ok) {
    GlobalFree(h);
    return 4;
  }
  return 0;
}

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR line, int show) {
  locate();
  loadTexts();
  int argc = 0;
  wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  const wchar_t *mode = argc > 1 ? argv[1] : L"--open";
  if (!wcscmp(mode, L"--paste")) return paste();
  if (!wcscmp(mode, L"--copy")) return copy();
  if (!wcscmp(mode, L"--notify")) {
    MessageBoxW(NULL, argc > 2 ? argv[2] : L"", L"KLC", MB_OK | MB_ICONINFORMATION | MB_TOPMOST | MB_SETFOREGROUND);
    return 0;
  }
  if (!wcscmp(mode, L"--agent")) return agent(argc > 2 && !wcscmp(argv[2], L"--hello"));
  if (!wcscmp(mode, L"--install")) {
    setAutostart(TRUE);
    return startSelf(L"--agent") ? 0 : 1;
  }
  if (!wcscmp(mode, L"--uninstall")) {
    setAutostart(FALSE);
    quitAll();
    return 0;
  }
  if (!wcscmp(mode, L"--quit")) {
    quitAll();
    return 0;
  }
  if (!FindWindowW(AGENT_CLASS, NULL)) startSelf(L"--agent");
  DWORD node = launchNode();
  for (int i = 0; node && i < 80; i++) {
    Sleep(100);
    HWND w = klcWindow(node);
    if (w) {
      bringUp(w);
      break;
    }
  }
  return 0;
}
#else
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

extern char **environ;

typedef int32_t OSStatus;
typedef uint32_t UInt32;
typedef void *EventTargetRef;
typedef void *EventHandlerRef;
typedef void *EventHandlerCallRef;
typedef void *EventRef;
typedef void *EventHotKeyRef;
typedef struct {
  UInt32 eventClass;
  UInt32 eventKind;
} EventTypeSpec;
typedef struct {
  UInt32 signature;
  UInt32 id;
} EventHotKeyID;
typedef OSStatus (*EventHandlerProc)(EventHandlerCallRef, EventRef, void *);

static EventTargetRef (*getTarget)(void);
static OSStatus (*installHandler)(EventTargetRef, EventHandlerProc, unsigned long, const EventTypeSpec *, void *, EventHandlerRef *);
static OSStatus (*registerHotKey)(UInt32, UInt32, EventHotKeyID, EventTargetRef, UInt32, EventHotKeyRef *);
static void (*runLoop)(void);

static const char LABEL[] = "com.klc.agent";
static char self[PATH_MAX];
static char bundle[PATH_MAX];
static char app[PATH_MAX];
static char support[PATH_MAX];
static char plist[PATH_MAX];
static char keyText[64];

enum { CMD = 0x0100, SHIFT = 0x0200, OPTION = 0x0800, CONTROL = 0x1000 };

static const struct {
  const char *name;
  UInt32 code;
} KEYS[] = {
  { "a", 0x00 }, { "s", 0x01 }, { "d", 0x02 }, { "f", 0x03 }, { "h", 0x04 }, { "g", 0x05 }, { "z", 0x06 }, { "x", 0x07 },
  { "c", 0x08 }, { "v", 0x09 }, { "b", 0x0B }, { "q", 0x0C }, { "w", 0x0D }, { "e", 0x0E }, { "r", 0x0F }, { "y", 0x10 },
  { "t", 0x11 }, { "1", 0x12 }, { "2", 0x13 }, { "3", 0x14 }, { "4", 0x15 }, { "6", 0x16 }, { "5", 0x17 }, { "9", 0x19 },
  { "7", 0x1A }, { "8", 0x1C }, { "0", 0x1D }, { "o", 0x1F }, { "u", 0x20 }, { "i", 0x22 }, { "p", 0x23 }, { "l", 0x25 },
  { "j", 0x26 }, { "k", 0x28 }, { "n", 0x2D }, { "m", 0x2E }, { "space", 0x31 }, { "f1", 0x7A }, { "f2", 0x78 },
  { "f3", 0x63 }, { "f4", 0x76 }, { "f5", 0x60 }, { "f6", 0x61 }, { "f7", 0x62 }, { "f8", 0x64 }, { "f9", 0x65 },
  { "f10", 0x6D }, { "f11", 0x67 }, { "f12", 0x6F },
};

static void locate(void) {
  char raw[PATH_MAX];
  uint32_t size = sizeof raw;
  if (_NSGetExecutablePath(raw, &size) != 0 || !realpath(raw, self)) {
    fprintf(stderr, "klc: cannot find itself\n");
    exit(1);
  }
  snprintf(bundle, sizeof bundle, "%s", self);
  for (int i = 0; i < 3; i++) {
    char *slash = strrchr(bundle, '/');
    if (slash) *slash = 0;
  }
  snprintf(app, sizeof app, "%s/Contents/Resources/app", bundle);
  const char *home = getenv("HOME");
  if (!home) home = "/tmp";
  snprintf(support, sizeof support, "%s/Library/Application Support/KLC", home);
  snprintf(plist, sizeof plist, "%s/Library/LaunchAgents/%s.plist", home, LABEL);
}

static void ensureDir(const char *dir) {
  char buf[PATH_MAX];
  snprintf(buf, sizeof buf, "%s", dir);
  for (char *p = buf + 1; *p; p++) {
    if (*p != '/') continue;
    *p = 0;
    mkdir(buf, 0755);
    *p = '/';
  }
  mkdir(buf, 0755);
}

static pid_t run(char *const argv[], int quiet) {
  posix_spawn_file_actions_t fa;
  posix_spawn_file_actions_init(&fa);
  posix_spawn_file_actions_addopen(&fa, 0, "/dev/null", O_RDONLY, 0);
  if (quiet) {
    posix_spawn_file_actions_addopen(&fa, 1, "/dev/null", O_WRONLY, 0);
    posix_spawn_file_actions_addopen(&fa, 2, "/dev/null", O_WRONLY, 0);
  }
  pid_t pid = 0;
  int rc = posix_spawn(&pid, argv[0], &fa, NULL, argv, environ);
  posix_spawn_file_actions_destroy(&fa);
  return rc == 0 ? pid : 0;
}

static void notify(const char *text) {
  char script[1024];
  snprintf(script, sizeof script, "display notification \"%s\" with title \"KLC\"", text);
  char *argv[] = { "/usr/bin/osascript", "-e", script, NULL };
  run(argv, 1);
}

enum { M_LAUNCH, M_NO_CARBON, M_BUSY, M_RUNNING, M_COUNT };
static const char *const MAC_KEYS[M_COUNT] = { "agent_launch_failed_mac", "agent_no_carbon", "agent_busy_mac", "agent_running_mac" };
static char macTexts[M_COUNT][512] = {
  "Could not start KLC. Please reinstall it.",
  "KLC: this macOS has no Carbon for hotkeys.",
  "%s is taken. Your own key: the file hotkey.txt in ~/Library/Application Support/KLC.",
  "KLC is running: copy text and press %s.",
};

static int safeFormat(const char *s) {
  int slots = 0;
  for (; *s; s++) {
    if (*s == '"' || *s == '\\') return 0;
    if (*s != '%') continue;
    if (s[1] == '%') s++;
    else if (s[1] == 's') {
      s++;
      slots++;
    } else return 0;
  }
  return slots <= 1;
}

static void loadTexts(void) {
  char file[PATH_MAX];
  snprintf(file, sizeof file, "%s/agent.txt", support);
  if (access(file, F_OK) != 0) {
    char node[PATH_MAX], script[PATH_MAX];
    snprintf(node, sizeof node, "%s/node", app);
    snprintf(script, sizeof script, "%s/klc.js", app);
    char *argv[] = { node, script, "--agent-text", NULL };
    pid_t pid = run(argv, 1);
    for (int i = 0; pid && i < 50 && kill(pid, 0) == 0; i++) usleep(100000);
  }
  FILE *f = fopen(file, "r");
  if (!f) return;
  char line[1024];
  while (fgets(line, sizeof line, f)) {
    line[strcspn(line, "\r\n")] = 0;
    char *tab = strchr(line, '\t');
    if (!tab) continue;
    *tab = 0;
    for (int i = 0; i < M_COUNT; i++) {
      if (strcmp(line, MAC_KEYS[i]) || !safeFormat(tab + 1) || strlen(tab + 1) >= sizeof macTexts[i]) continue;
      snprintf(macTexts[i], sizeof macTexts[i], "%s", tab + 1);
    }
  }
  fclose(f);
}

static void launchctl(const char *verb) {
  char domain[64];
  snprintf(domain, sizeof domain, "gui/%d", (int)getuid());
  char *argv[] = { "/bin/launchctl", (char *)verb, domain, plist, NULL };
  pid_t pid = run(argv, 1);
  for (int i = 0; pid && i < 50 && kill(pid, 0) == 0; i++) usleep(100000);
}

static void openWindow(void) {
  char node[PATH_MAX], script[PATH_MAX];
  snprintf(node, sizeof node, "%s/node", app);
  snprintf(script, sizeof script, "%s/klc.js", app);
  char *argv[] = { node, script, NULL };
  if (!run(argv, 1)) notify(macTexts[M_LAUNCH]);
}

static int same(const char *a, const char *b) {
  return strcasecmp(a, b) == 0;
}

static int parseKey(const char *text, UInt32 *mods, UInt32 *code) {
  char buf[64];
  snprintf(buf, sizeof buf, "%s", text);
  *mods = 0;
  *code = UINT32_MAX;
  for (char *part = strtok(buf, "+ "); part; part = strtok(NULL, "+ ")) {
    if (same(part, "cmd") || same(part, "command") || same(part, "super") || same(part, "win")) *mods |= CMD;
    else if (same(part, "ctrl") || same(part, "control")) *mods |= CONTROL;
    else if (same(part, "alt") || same(part, "option") || same(part, "opt")) *mods |= OPTION;
    else if (same(part, "shift")) *mods |= SHIFT;
    else {
      int found = 0;
      for (size_t i = 0; i < sizeof KEYS / sizeof *KEYS; i++) {
        if (same(part, KEYS[i].name)) {
          *code = KEYS[i].code;
          found = 1;
        }
      }
      if (!found || *code == UINT32_MAX) return 0;
    }
  }
  return *code != UINT32_MAX && *mods != 0;
}

static void keyName(UInt32 mods, const char *key, char *out, size_t cap) {
  snprintf(out, cap, "%s%s%s%s%c%s", mods & CONTROL ? "⌃" : "", mods & OPTION ? "⌥" : "", mods & SHIFT ? "⇧" : "", mods & CMD ? "⌘" : "",
           key[1] ? key[0] : (char)(key[0] >= 'a' && key[0] <= 'z' ? key[0] - 32 : key[0]), key[1] ? key + 1 : "");
}

static void readHotkeyFile(char *out, size_t cap) {
  out[0] = 0;
  char file[PATH_MAX];
  snprintf(file, sizeof file, "%s/hotkey.txt", support);
  FILE *f = fopen(file, "r");
  if (!f) return;
  if (!fgets(out, (int)cap, f)) out[0] = 0;
  fclose(f);
  out[strcspn(out, "\r\n")] = 0;
}

static void writeStatus(const char *text) {
  char file[PATH_MAX];
  snprintf(file, sizeof file, "%s/hotkey-active.txt", support);
  FILE *f = fopen(file, "w");
  if (!f) return;
  fprintf(f, "%s\n", text);
  fclose(f);
}

static OSStatus onHotKey(EventHandlerCallRef call, EventRef event, void *data) {
  openWindow();
  return 0;
}

static void onSignal(int sig) {
  openWindow();
}

static int loadCarbon(void) {
  void *carbon = dlopen("/System/Library/Frameworks/Carbon.framework/Carbon", RTLD_LAZY);
  if (!carbon) return 0;
  getTarget = (EventTargetRef(*)(void))dlsym(carbon, "GetApplicationEventTarget");
  installHandler = (OSStatus(*)(EventTargetRef, EventHandlerProc, unsigned long, const EventTypeSpec *, void *, EventHandlerRef *))dlsym(carbon, "InstallEventHandler");
  registerHotKey = (OSStatus(*)(UInt32, UInt32, EventHotKeyID, EventTargetRef, UInt32, EventHotKeyRef *))dlsym(carbon, "RegisterEventHotKey");
  runLoop = (void (*)(void))dlsym(carbon, "RunApplicationEventLoop");
  return getTarget && installHandler && registerHotKey && runLoop;
}

static int registerKey(void) {
  char custom[64];
  readHotkeyFile(custom, sizeof custom);
  const char *choices[2] = { "Ctrl+Option+C", "Ctrl+Option+Cmd+C" };
  int count = 2;
  if (custom[0]) {
    choices[0] = custom;
    count = 1;
  }
  EventTypeSpec spec = { 0x6B657962, 5 };
  installHandler(getTarget(), onHotKey, 1, &spec, NULL, NULL);
  for (int i = 0; i < count; i++) {
    UInt32 mods, code;
    if (!parseKey(choices[i], &mods, &code)) continue;
    EventHotKeyID id = { 0x4B4C4331, 1 };
    EventHotKeyRef ref = NULL;
    if (registerHotKey(code, mods, id, getTarget(), 0, &ref) == 0) {
      const char *name = "?";
      for (size_t k = 0; k < sizeof KEYS / sizeof *KEYS; k++)
        if (KEYS[k].code == code) name = KEYS[k].name;
      keyName(mods, name, keyText, sizeof keyText);
      writeStatus(keyText);
      return 1;
    }
  }
  snprintf(keyText, sizeof keyText, "%s", choices[0]);
  writeStatus("");
  return 0;
}

static void *watch(void *unused) {
  for (;;) {
    sleep(20);
    if (access(self, X_OK) == 0) continue;
    unlink(plist);
    writeStatus("");
    _exit(0);
  }
  return NULL;
}

static int lockAgent(void) {
  ensureDir(support);
  char file[PATH_MAX];
  snprintf(file, sizeof file, "%s/agent.lock", support);
  int fd = open(file, O_RDWR | O_CREAT, 0644);
  if (fd < 0 || flock(fd, LOCK_EX | LOCK_NB) != 0) return -1;
  ftruncate(fd, 0);
  dprintf(fd, "%d\n", (int)getpid());
  return fd;
}

static pid_t agentPid(void) {
  char file[PATH_MAX];
  snprintf(file, sizeof file, "%s/agent.lock", support);
  int fd = open(file, O_RDONLY);
  if (fd < 0) return 0;
  int held = flock(fd, LOCK_EX | LOCK_NB) != 0;
  char buf[32] = { 0 };
  read(fd, buf, sizeof buf - 1);
  close(fd);
  return held ? (pid_t)atoi(buf) : 0;
}

static int agent(void) {
  if (lockAgent() < 0) return 0;
  signal(SIGUSR1, onSignal);
  if (!loadCarbon()) {
    notify(macTexts[M_NO_CARBON]);
    return 1;
  }
  pthread_t t;
  pthread_create(&t, NULL, watch, NULL);
  if (!registerKey()) {
    char text[640];
    snprintf(text, sizeof text, macTexts[M_BUSY], keyText);
    notify(text);
  }
  runLoop();
  return 0;
}

static int writePlist(void) {
  char dir[PATH_MAX];
  snprintf(dir, sizeof dir, "%s", plist);
  *strrchr(dir, '/') = 0;
  ensureDir(dir);
  char want[4096];
  snprintf(want, sizeof want,
           "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
           "<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n"
           "<plist version=\"1.0\">\n<dict>\n"
           "  <key>Label</key>\n  <string>%s</string>\n"
           "  <key>ProgramArguments</key>\n  <array>\n    <string>%s</string>\n    <string>--agent</string>\n  </array>\n"
           "  <key>RunAtLoad</key>\n  <true/>\n"
           "  <key>LimitLoadToSessionType</key>\n  <string>Aqua</string>\n"
           "  <key>ProcessType</key>\n  <string>Interactive</string>\n"
           "</dict>\n</plist>\n",
           LABEL, self);
  char have[4096] = { 0 };
  FILE *f = fopen(plist, "r");
  if (f) {
    fread(have, 1, sizeof have - 1, f);
    fclose(f);
    if (strcmp(have, want) == 0) return 0;
  }
  f = fopen(plist, "w");
  if (!f) return -1;
  fputs(want, f);
  fclose(f);
  return 1;
}

static int install(int first) {
  ensureDir(support);
  writePlist();
  pid_t running = agentPid();
  char status[PATH_MAX];
  snprintf(status, sizeof status, "%s/hotkey-active.txt", support);
  launchctl("bootout");
  if (running) kill(running, SIGTERM);
  unlink(status);
  launchctl("bootstrap");
  char marker[PATH_MAX];
  snprintf(marker, sizeof marker, "%s/welcomed", support);
  if (!first || access(marker, F_OK) == 0) return 0;
  FILE *f = NULL;
  for (int i = 0; i < 50 && !(f = fopen(status, "r")); i++) usleep(100000);
  if (!f) return 0;
  if (!fgets(keyText, sizeof keyText, f)) keyText[0] = 0;
  fclose(f);
  keyText[strcspn(keyText, "\r\n")] = 0;
  if (keyText[0]) {
    char text[640];
    snprintf(text, sizeof text, macTexts[M_RUNNING], keyText);
    notify(text);
  }
  FILE *m = fopen(marker, "w");
  if (m) fclose(m);
  return 0;
}

static int uninstall(void) {
  launchctl("bootout");
  unlink(plist);
  pid_t running = agentPid();
  if (running) kill(running, SIGTERM);
  writeStatus("");
  return 0;
}

int main(int argc, char **argv) {
  locate();
  signal(SIGCHLD, SIG_IGN);
  loadTexts();
  const char *mode = argc > 1 ? argv[1] : "";
  if (!strcmp(mode, "--agent")) return agent();
  if (!strcmp(mode, "--install")) return install(0);
  if (!strcmp(mode, "--uninstall")) return uninstall();
  if (!strcmp(mode, "--fire")) {
    pid_t running = agentPid();
    return running && kill(running, SIGUSR1) == 0 ? 0 : 1;
  }
  install(1);
  openWindow();
  return 0;
}
#endif
