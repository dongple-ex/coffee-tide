use std::{
    cell::RefCell,
    collections::HashSet,
    io,
    path::Path,
    ptr::{null, null_mut},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, LPARAM, LRESULT, WPARAM},
    System::{
        LibraryLoader::GetModuleHandleW,
        Threading::{
            GetCurrentThreadId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            QueryFullProcessImageNameW,
        },
    },
    UI::{
        Input::KeyboardAndMouse::GetAsyncKeyState,
        WindowsAndMessaging::{
            CallNextHookEx, EnumWindows, GetMessageW, GetWindowTextW, GetWindowThreadProcessId,
            IsIconic, KBDLLHOOKSTRUCT, LLKHF_INJECTED, MSG, PM_NOREMOVE, PeekMessageW,
            PostThreadMessageW, SW_MINIMIZE, SW_RESTORE, SetForegroundWindow, SetWindowsHookExW,
            ShowWindowAsync, UnhookWindowsHookEx, WH_KEYBOARD_LL, WM_APP, WM_KEYDOWN, WM_KEYUP,
            WM_QUIT, WM_SYSKEYDOWN, WM_SYSKEYUP,
        },
    },
};

const LEFT_SHIFT: u32 = 0xA0;
const DOUBLE_TAP: u32 = WM_APP + 1;

#[derive(Default)]
struct Gesture {
    pressed: HashSet<u32>,
    started: Option<u128>,
    previous_release: Option<u128>,
}

impl Gesture {
    fn feed(&mut self, key: u32, down: bool, now: u128, injected: bool) -> bool {
        let repeated = if down {
            !self.pressed.insert(key)
        } else {
            self.pressed.remove(&key);
            false
        };
        if injected || key != LEFT_SHIFT {
            self.started = None;
            self.previous_release = None;
            return false;
        }
        if down {
            if repeated || self.pressed.len() != 1 {
                self.started = None;
                self.previous_release = None;
            } else {
                self.started = Some(now);
            }
            return false;
        }
        if !self.started.take().is_some_and(|start| now - start <= 250) || !self.pressed.is_empty() {
            self.previous_release = None;
            return false;
        }
        if self.previous_release.is_some_and(|last| (70..=500).contains(&(now - last))) {
            self.previous_release = None;
            return true;
        }
        self.previous_release = Some(now);
        false
    }
}

thread_local! {
    static HOOK_STATE: RefCell<Option<(Gesture, Instant)>> = const { RefCell::new(None) };
}

unsafe extern "system" fn keyboard_hook(code: i32, kind: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0 && matches!(kind as u32, WM_KEYDOWN | WM_SYSKEYDOWN | WM_KEYUP | WM_SYSKEYUP) {
        let key = unsafe { &*(data as *const KBDLLHOOKSTRUCT) };
        let down = matches!(kind as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
        let triggered = HOOK_STATE.with_borrow_mut(|state| {
            state.as_mut().is_some_and(|(gesture, clock)| {
                gesture.feed(key.vkCode, down, clock.elapsed().as_millis(), key.flags & LLKHF_INJECTED != 0)
            })
        });
        if triggered {
            unsafe { PostThreadMessageW(GetCurrentThreadId(), DOUBLE_TAP, 0, 0) };
        }
    }
    unsafe { CallNextHookEx(null_mut(), code, kind, data) }
}

pub struct Hotkey(u32);

impl Hotkey {
    pub fn start(trigger: impl Fn() + Send + 'static) -> io::Result<Self> {
        let (ready, status) = mpsc::sync_channel(1);
        thread::Builder::new().name("left-shift".into()).spawn(move || unsafe {
            let mut gesture = Gesture::default();
            for key in 8..255 {
                if !matches!(key, 0x10..=0x12) && GetAsyncKeyState(key as i32) < 0 {
                    gesture.pressed.insert(key);
                }
            }
            HOOK_STATE.with_borrow_mut(|slot| *slot = Some((gesture, Instant::now())));
            let mut message = MSG::default();
            PeekMessageW(&mut message, null_mut(), 0, 0, PM_NOREMOVE);
            let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), GetModuleHandleW(null()), 0);
            if hook.is_null() {
                let _ = ready.send(Err(io::Error::last_os_error()));
                return;
            }
            if ready.send(Ok(GetCurrentThreadId())).is_ok() {
                while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
                    if message.message == DOUBLE_TAP {
                        trigger();
                    }
                }
            }
            UnhookWindowsHookEx(hook);
        })?;
        status.recv().map_err(io::Error::other)?.map(Self)
    }
}

impl Drop for Hotkey {
    fn drop(&mut self) {
        unsafe { PostThreadMessageW(self.0, WM_QUIT, 0, 0) };
    }
}

#[derive(Default)]
pub struct BrowserWindow {
    minimized: Option<(String, Instant)>,
}

impl BrowserWindow {
    pub fn minimize(&mut self, marker: &str) -> bool {
        if marker.len() != 32 || !marker.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)) {
            return false;
        }
        if self.minimized.as_ref().is_some_and(|(active, _)| active != marker) {
            return false;
        }
        self.minimized = Some((marker.to_owned(), Instant::now()));
        change_browser_window(marker, true)
    }

    pub fn active(&self) -> bool {
        self.minimized.is_some()
    }

    pub fn hotkey_marker(&self) -> Option<String> {
        self.minimized.as_ref().filter(|(_, since)| since.elapsed() >= Duration::from_millis(600))
            .map(|(marker, _)| marker.clone())
    }

    pub fn restore(&mut self) -> bool {
        let Some((marker, _)) = &self.minimized else { return true };
        if !change_browser_window(marker, false) {
            return false;
        }
        self.minimized = None;
        true
    }
}

struct WindowSearch {
    title_marker: String,
    matches: Vec<HWND>,
}

unsafe extern "system" fn find_browser(window: HWND, data: LPARAM) -> i32 {
    let search = unsafe { &mut *(data as *mut WindowSearch) };
    let mut title = [0; 2048];
    let len = unsafe { GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32) };
    if len == 0 || !String::from_utf16_lossy(&title[..len as usize]).contains(&search.title_marker) {
        return 1;
    }
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return 1;
    }
    let mut image = [0; 1024];
    let mut len = image.len() as u32;
    let read = unsafe { QueryFullProcessImageNameW(process, 0, image.as_mut_ptr(), &mut len) };
    unsafe { CloseHandle(process) };
    if read != 0 {
        let image = String::from_utf16_lossy(&image[..len as usize]);
        let executable = Path::new(&image).file_name().and_then(|name| name.to_str());
        if executable.is_some_and(|name| matches!(name.to_ascii_lowercase().as_str(),
            "chrome.exe" | "msedge.exe" | "brave.exe" | "whale.exe" | "electron.exe")) {
            search.matches.push(window);
        }
    }
    1
}

fn change_browser_window(marker: &str, minimize: bool) -> bool {
    let mut search = WindowSearch { title_marker: format!("[CoffeeTide:{marker}]"), matches: Vec::new() };
    if unsafe { EnumWindows(Some(find_browser), &mut search as *mut _ as LPARAM) } == 0 {
        return false;
    }
    let [window] = search.matches.as_slice() else { return false };
    unsafe { ShowWindowAsync(*window, if minimize { SW_MINIMIZE } else { SW_RESTORE }) };
    for _ in 0..30 {
        if (unsafe { IsIconic(*window) } != 0) == minimize {
            if !minimize {
                unsafe { SetForegroundWindow(*window) };
            }
            return true;
        }
        thread::sleep(Duration::from_millis(20));
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_only_two_clean_left_shift_taps() {
        let mut gesture = Gesture::default();
        let tap = |gesture: &mut Gesture, key, start, end| {
            assert!(!gesture.feed(key, true, start, false));
            gesture.feed(key, false, end, false)
        };
        assert!(!tap(&mut gesture, LEFT_SHIFT, 10, 30));
        assert!(tap(&mut gesture, LEFT_SHIFT, 150, 170));
        assert!(!tap(&mut gesture, LEFT_SHIFT, 330, 340));
        assert!(!tap(&mut gesture, 0xA1, 450, 460));
        assert!(!tap(&mut gesture, LEFT_SHIFT, 490, 510));
        assert!(!gesture.feed(LEFT_SHIFT, true, 630, true));
        assert!(!gesture.feed(LEFT_SHIFT, false, 650, true));
        assert!(!tap(&mut gesture, LEFT_SHIFT, 720, 740));
        assert!(!tap(&mut gesture, LEFT_SHIFT, 900, 1200));
    }
}
