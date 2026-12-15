#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod native;
mod worker;

use std::{
    error::Error,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::{MouseButton, TrayIconBuilder, TrayIconEvent},
    webview::{NewWindowResponse, PermissionResponse},
    window::Monitor,
};
use tauri_plugin_opener::OpenerExt;
use worker::{Event, WindowRequest, Worker};

const SIZE: f64 = 280.0;
const CHAT_SIZE: LogicalSize<f64> = LogicalSize::new(320.0, 440.0);
const WINDOW: &str = "barista";

#[derive(Clone, Copy, Deserialize, Serialize)]
struct Position {
    x: i32,
    y: i32,
}

#[derive(Deserialize)]
struct Region {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

struct Desktop {
    worker: Mutex<Option<Arc<Worker>>>,
    browser: Mutex<native::BrowserWindow>,
    hotkey: Mutex<Option<native::Hotkey>>,
    state: Mutex<Value>,
    regions: Mutex<Vec<Region>>,
    appearance_menu: Mutex<Option<(CheckMenuItem<tauri::Wry>, CheckMenuItem<tauri::Wry>)>>,
    chat_open: AtomicBool,
    closing: AtomicBool,
    move_sequence: AtomicU64,
    origin: String,
}

impl Desktop {
    fn new(origin: String) -> Self {
        Self {
            worker: Mutex::default(),
            browser: Mutex::default(),
            hotkey: Mutex::default(),
            state: Mutex::new(json!({
                "name": "AI 바리스타", "speech": "", "accent": "#bd7957", "avatar": "persona_barista_v2.webp",
                "connected": false, "code": "", "appearance": "cup", "chatOpen": false, "chatSession": 0
            })),
            regions: Mutex::default(),
            appearance_menu: Mutex::default(),
            chat_open: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            move_sequence: AtomicU64::new(0),
            origin,
        }
    }

    fn worker(&self) -> Result<Arc<Worker>, String> {
        self.worker.lock().unwrap().clone().ok_or("바리스타 연결 모듈을 사용할 수 없습니다.".into())
    }

    fn snapshot(&self) -> Value {
        let mut snapshot = self.state.lock().unwrap().clone();
        snapshot["chatOpen"] = self.chat_open.load(Ordering::Relaxed).into();
        snapshot
    }

    fn publish(&self, app: &AppHandle) {
        let snapshot = self.snapshot();
        if let Some((cup, photo)) = &*self.appearance_menu.lock().unwrap() {
            let is_photo = snapshot["appearance"] == "photo";
            let _ = cup.set_checked(!is_photo);
            let _ = photo.set_checked(is_photo);
        }
        if let Err(error) = app.emit_to(WINDOW, "barista-state", snapshot) {
            eprintln!("Could not publish Barista state: {error}");
        }
    }

    fn failed(&self, app: &AppHandle, message: String) {
        let mut state = self.state.lock().unwrap();
        state["error"] = message.into();
        state["connected"] = false.into();
        state["desktopChat"] = false.into();
        state["code"] = "".into();
        drop(state);
        self.publish(app);
    }
}

fn show(window: &WebviewWindow) -> tauri::Result<()> {
    window.show()?;
    if window.is_minimized()? {
        window.unminimize()?;
    }
    window.set_always_on_top(true)?;
    window.set_focus()
}

fn valid_origin(raw: &str) -> Result<String, Box<dyn Error>> {
    let url = tauri::Url::parse(raw)?;
    if !url.username().is_empty() || url.password().is_some() || !matches!(url.scheme(), "http" | "https") {
        return Err("Invalid CoffeeTide URL".into());
    }
    if url.scheme() == "http" && !matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")) {
        return Err("Remote CoffeeTide URLs require HTTPS".into());
    }
    Ok(url.origin().ascii_serialization())
}

async fn open_conversation(app: &AppHandle, desktop: &Desktop) -> Result<(), String> {
    if let Ok(worker) = desktop.worker() {
        if worker.request("requestOpen", Value::Null).await? == true {
            return Ok(());
        }
    }
    app.opener().open_url(format!("{}/#copilot", desktop.origin), None::<&str>).map_err(|error| error.to_string())
}

fn move_to(window: &WebviewWindow, monitor: &Monitor, position: Option<Position>, size: LogicalSize<f64>) -> tauri::Result<()> {
    let area = monitor.work_area();
    let scale = monitor.scale_factor();
    let requested = size.to_physical::<u32>(scale);
    let width = requested.width.min(area.size.width);
    let height = requested.height.min(area.size.height);
    let max_x = area.position.x + (area.size.width - width) as i32;
    let max_y = area.position.y + (area.size.height - height) as i32;
    let margin = (24.0 * scale).round() as i32;
    let position = position.unwrap_or(Position { x: max_x - margin, y: max_y - margin });
    window.set_position(PhysicalPosition::new(position.x.clamp(area.position.x, max_x), position.y.clamp(area.position.y, max_y)))?;
    window.set_size(tauri::PhysicalSize::new(width, height))
}

fn position_window(window: &WebviewWindow, position: Option<Position>) -> tauri::Result<()> {
    let monitor = if let Some(point) = position {
        window.monitor_from_point(point.x.into(), point.y.into())?
    } else {
        None
    };
    if let Some(monitor) = monitor.or(window.primary_monitor()?) {
        move_to(window, &monitor, position, LogicalSize::new(SIZE, SIZE))?;
    }
    Ok(())
}

fn set_chat(window: &WebviewWindow, desktop: &Desktop, open: bool) -> tauri::Result<()> {
    if desktop.chat_open.load(Ordering::Relaxed) == open {
        return Ok(());
    }
    if let Some(monitor) = window.current_monitor()? {
        let position = window.outer_position()?;
        let old = window.inner_size()?;
        let size = if open { CHAT_SIZE } else { LogicalSize::new(SIZE, SIZE) };
        let new = size.to_physical::<i32>(monitor.scale_factor());
        move_to(window, &monitor, Some(Position {
            x: position.x + old.width as i32 - new.width,
            y: position.y + old.height as i32 - new.height,
        }), size)?;
    }
    desktop.chat_open.store(open, Ordering::Relaxed);
    desktop.publish(window.app_handle());
    if open {
        show(window)?;
    }
    Ok(())
}

fn poll_hit_regions(window: WebviewWindow, desktop: Arc<Desktop>) {
    tauri::async_runtime::spawn(async move {
        let mut ignored = false;
        while !desktop.closing.load(Ordering::Relaxed) {
            tokio::time::sleep(Duration::from_millis(40)).await;
            if !matches!(window.is_visible(), Ok(true)) {
                continue;
            }
            let (Ok(cursor), Ok(position), Ok(scale)) = (window.cursor_position(), window.inner_position(), window.scale_factor()) else {
                continue;
            };
            let x = (cursor.x - f64::from(position.x)) / scale;
            let y = (cursor.y - f64::from(position.y)) / scale;
            let hit = desktop.regions.lock().unwrap().iter().any(|region| {
                x >= region.x && x <= region.x + region.width && y >= region.y && y <= region.y + region.height
            });
            if hit == ignored && window.set_ignore_cursor_events(!hit).is_ok() {
                ignored = !hit;
            }
        }
    });
}

#[derive(Deserialize)]
#[serde(tag = "name", content = "value", rename_all = "camelCase")]
enum Action {
    Ready,
    OpenWeb,
    Action(String),
    Hide,
    Appearance(String),
    ChatOpen(bool),
    ChatSend(Value),
    AiStatus,
    AiModels(Value),
    AiModelSave(Value),
    AiUsage,
    Regions(Vec<Region>),
    Drag,
}

#[tauri::command]
async fn barista(window: WebviewWindow, desktop: State<'_, Arc<Desktop>>, action: Action) -> Result<Value, String> {
    if window.label() != WINDOW {
        return Err("허용되지 않은 요청입니다.".into());
    }
    let local = |result: tauri::Result<()>| result.map(|()| Value::Null).map_err(|error| error.to_string());
    match action {
        Action::Ready => Ok(desktop.snapshot()),
        Action::Hide => local(window.hide()),
        Action::Drag => local(window.start_dragging()),
        Action::ChatOpen(open) => local(set_chat(&window, &desktop, open)),
        Action::OpenWeb => open_conversation(window.app_handle(), &desktop).await.map(|()| Value::Null),
        Action::Action(name) => desktop.worker()?.request("action", json!({ "name": name })).await,
        Action::Appearance(value) => desktop.worker()?.request("appearance", value.into()).await,
        Action::ChatSend(value) => reply_for_renderer(&desktop, "chatSend", value).await,
        Action::AiStatus => desktop.worker()?.request("aiStatus", Value::Null).await,
        Action::AiModels(value) => reply_for_renderer(&desktop, "aiModels", value).await,
        Action::AiModelSave(value) => reply_for_renderer(&desktop, "aiModelSave", value).await,
        Action::AiUsage => {
            if let Some(url) = desktop.worker()?.request("aiUsage", Value::Null).await?.as_str() {
                window.opener().open_url(url, None::<&str>).map_err(|error| error.to_string())?;
            }
            Ok(Value::Null)
        }
        Action::Regions(mut regions) => {
            let size = window.inner_size().map_err(|error| error.to_string())?;
            let logical = size.to_logical::<f64>(window.scale_factor().map_err(|error| error.to_string())?);
            if regions.len() > 32 {
                regions.clear();
            }
            regions.retain(|region| region.x >= 0.0 && region.y >= 0.0 && region.width > 0.0 && region.height > 0.0
                && region.x + region.width <= logical.width + 1.0 && region.y + region.height <= logical.height + 1.0);
            *desktop.regions.lock().unwrap() = regions;
            Ok(Value::Null)
        }
    }
}

async fn reply_for_renderer(desktop: &Desktop, name: &str, value: Value) -> Result<Value, String> {
    let reply = match desktop.worker() {
        Ok(worker) => worker.request(name, value).await,
        Err(message) => Err(message),
    };
    Ok(reply.unwrap_or_else(|error| json!({ "error": error })))
}

fn handle_worker_event(app: &AppHandle, desktop: &Desktop, event: Event) {
    match event {
        Event::Ready { value } => {
            *desktop.state.lock().unwrap() = value.state;
            if let Some(window) = app.get_webview_window(WINDOW) {
                if let Err(error) = position_window(&window, value.position) {
                    eprintln!("Could not position Barista: {error}");
                }
            }
            desktop.publish(app);
        }
        Event::State { value } => {
            *desktop.state.lock().unwrap() = value;
            desktop.publish(app);
        }
        Event::Show => {
            if let Some(window) = app.get_webview_window(WINDOW) {
                let _ = show(&window);
            }
        }
        Event::Restore => { desktop.browser.lock().unwrap().restore(); }
        Event::Window { id, value } => {
            let mut browser = desktop.browser.lock().unwrap();
            let ok = match value {
                WindowRequest::Minimize { marker } => browser.minimize(&marker),
                WindowRequest::Restore => browser.restore(),
            };
            if let Ok(worker) = desktop.worker() {
                let _ = worker.window_result(id, ok);
            }
        }
        Event::Failed { value } => desktop.failed(app, value),
        Event::Exited => {
            if !desktop.closing.load(Ordering::Relaxed) {
                desktop.browser.lock().unwrap().restore();
                desktop.worker.lock().unwrap().take();
                if desktop.snapshot()["error"].is_null() {
                    desktop.failed(app, "웹 연결이 종료되었습니다. 바리스타를 다시 실행해 주세요.".into());
                }
            }
        }
    }
}

async fn handle_hotkey(app: AppHandle, desktop: Arc<Desktop>) {
    let restore = {
        let mut browser = desktop.browser.lock().unwrap();
        if browser.active() {
            let Some(marker) = browser.hotkey_marker() else { return };
            if !browser.restore() {
                return;
            }
            Some(marker)
        } else {
            None
        }
    };
    if let Some(marker) = restore {
        if let Ok(worker) = desktop.worker() {
            let _ = worker.request("action", json!({ "name": "restore-web-main", "marker": marker })).await;
        }
        return;
    }
    let snapshot = desktop.snapshot();
    if snapshot["connected"] == true && snapshot["webMiniCardControl"] == true {
        return;
    }
    if let Some(window) = app.get_webview_window(WINDOW) {
        let _ = show(&window);
    }
    if let Err(error) = open_conversation(&app, &desktop).await {
        eprintln!("Could not open CoffeeTide: {error}");
    }
}

fn setup_tray(app: &AppHandle, desktop: &Desktop, hotkey_ready: bool) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "바리스타 보이기", true, None::<&str>)?;
    let hotkey_label = if hotkey_ready { "왼쪽 Shift 두 번 · 호출 준비됨" } else { "왼쪽 Shift 단축키 사용 불가 · 앱을 다시 실행해 주세요" };
    let hotkey = MenuItem::with_id(app, "hotkey", hotkey_label, false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "CoffeeTide 열기", true, None::<&str>)?;
    let cup = CheckMenuItem::with_id(app, "cup", "① 아이스커피 아이콘", true, true, None::<&str>)?;
    let photo = CheckMenuItem::with_id(app, "photo", "② 현재 바리스타 사진", true, false, None::<&str>)?;
    let appearance = Submenu::with_items(app, "설정 · 캐릭터 모습", true, &[&cup, &photo])?;
    let reset = MenuItem::with_id(app, "reset", "웹 연결 해제 / 코드 재발급", true, None::<&str>)?;
    let position = MenuItem::with_id(app, "position", "화면 안으로 위치 복원", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "종료", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &hotkey, &open, &appearance, &reset, &position, &separator, &quit])?;
    *desktop.appearance_menu.lock().unwrap() = Some((cup, photo));

    let icon = tauri::image::Image::from_bytes(include_bytes!("../../assets/coffeetide-tray.png"))?;
    TrayIconBuilder::with_id("barista")
        .icon(icon)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .tooltip("CoffeeTide 바리스타 · 더블클릭하여 보이기")
        .on_menu_event(|app, event| {
            let desktop = Arc::clone(&app.state::<Arc<Desktop>>());
            match event.id().as_ref() {
                "show" => {
                    if let Some(window) = app.get_webview_window(WINDOW) {
                        let _ = show(&window);
                    }
                }
                "position" => {
                    if let Some(window) = app.get_webview_window(WINDOW) {
                        let size = if desktop.chat_open.load(Ordering::Relaxed) { CHAT_SIZE } else { LogicalSize::new(SIZE, SIZE) };
                        if let Ok(Some(monitor)) = window.primary_monitor() {
                            let _ = move_to(&window, &monitor, None, size);
                        }
                        let _ = show(&window);
                    }
                }
                "quit" => app.exit(0),
                "open" => {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) = open_conversation(&app, &desktop).await {
                            eprintln!("Could not open CoffeeTide: {error}");
                        }
                    });
                }
                action @ ("cup" | "photo" | "reset") => {
                    if let Ok(worker) = desktop.worker() {
                        let (request, value) = if action == "reset" { ("reset", Value::Null) } else { ("appearance", action.into()) };
                        tauri::async_runtime::spawn(async move {
                            if let Err(error) = worker.request(request, value).await {
                                eprintln!("Barista tray action failed: {error}");
                            }
                        });
                    }
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(event, TrayIconEvent::DoubleClick { button: MouseButton::Left, .. }) {
                if let Some(window) = tray.app_handle().get_webview_window(WINDOW) {
                    let _ = show(&window);
                }
            }
        })
        .build(app)?;
    Ok(())
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn Error>> {
    let default_url = if cfg!(debug_assertions) { "http://localhost:3000" } else { "https://coffee-tide.dongple.kr" };
    let origin = valid_origin(&std::env::var("COFFEETIDE_URL").unwrap_or_else(|_| default_url.into()))?;
    let desktop = Arc::new(Desktop::new(origin));
    app.manage(Arc::clone(&desktop));
    let smoke = std::env::args().any(|arg| arg == "--smoke-test");
    let data = app.path().app_data_dir()?;
    let data = if smoke { data.join("smoke") } else { data };
    let legacy = app.path().data_dir()?.join("coffeetide-barista");
    let legacy = if smoke { data.clone() } else { legacy };
    let runtime = if cfg!(debug_assertions) {
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../dist/tauri-runtime")
    } else {
        app.path().resource_dir()?.join("runtime")
    };
    let window = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
        .title("CoffeeTide Barista")
        .inner_size(SIZE, SIZE)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .resizable(false)
        .maximizable(false)
        .visible(false)
        .devtools(false)
        .disable_drag_drop_handler()
        .on_navigation(|url| matches!((url.scheme(), url.host_str()), ("http", Some("tauri.localhost")) | ("tauri", Some("localhost")))
            && url.port().is_none()
            && matches!(url.path(), "/" | "/index.html"))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .build()?;

    position_window(&window, None)?;
    let app_handle = app.handle().clone();
    let events = Arc::clone(&desktop);
    match Worker::start(&runtime, &desktop.origin, &data, &legacy, smoke, move |event| handle_worker_event(&app_handle, &events, event)) {
        Ok(worker) => *desktop.worker.lock().unwrap() = Some(worker),
        Err(error) => {
            eprintln!("Could not start Barista worker: {error}");
            desktop.failed(app.handle(), "웹 연결을 시작하지 못했습니다. 바리스타를 다시 설치해 주세요.".into());
        }
    }
    let app_handle = app.handle().clone();
    let hotkey_desktop = Arc::clone(&desktop);
    let hotkey = if smoke { None } else {
        match native::Hotkey::start(move || {
            tauri::async_runtime::spawn(handle_hotkey(app_handle.clone(), Arc::clone(&hotkey_desktop)));
        }) {
            Ok(hotkey) => Some(hotkey),
            Err(error) => {
                eprintln!("Could not register Barista hotkey: {error}");
                None
            }
        }
    };
    let hotkey_ready = hotkey.is_some();
    *desktop.hotkey.lock().unwrap() = hotkey;
    setup_tray(app.handle(), &desktop, hotkey_ready)?;
    let window_events = window.clone();
    let settings = Arc::clone(&desktop);
    window.on_window_event(move |event| {
        if let WindowEvent::Moved(_) = event {
            let revision = settings.move_sequence.fetch_add(1, Ordering::Relaxed) + 1;
            let window = window_events.clone();
            let desktop = Arc::clone(&settings);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_millis(300)).await;
                if desktop.move_sequence.load(Ordering::Relaxed) != revision || desktop.closing.load(Ordering::Relaxed) {
                    return;
                }
                if let (Ok(position), Ok(size), Ok(scale), Ok(worker)) = (window.outer_position(), window.inner_size(), window.scale_factor(), desktop.worker()) {
                    let compact = (SIZE * scale).round() as i32;
                    let position = Position { x: position.x + size.width as i32 - compact, y: position.y + size.height as i32 - compact };
                    if let Err(error) = worker.notify("position", json!(position)) {
                        eprintln!("Could not save Barista position: {error}");
                    }
                }
            });
        }
    });
    poll_hit_regions(window.clone(), desktop);
    show(&window)?;
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window(WINDOW) {
                let _ = show(&window);
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![barista])
        .setup(setup)
        .build(tauri::generate_context!())
        .expect("Could not initialize CoffeeTide Barista")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let desktop = app.state::<Arc<Desktop>>();
                desktop.closing.store(true, Ordering::Relaxed);
                desktop.hotkey.lock().unwrap().take();
                desktop.browser.lock().unwrap().restore();
                if let Ok(worker) = desktop.worker() {
                    worker.close();
                }
            }
        });
}
