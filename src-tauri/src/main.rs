#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, UserAttentionType, WebviewWindow, WindowEvent};
use tauri_plugin_notification::NotificationExt;

struct Generation(Arc<AtomicU64>);
struct Radii(Mutex<HashMap<String, f64>>);

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn args_have(flag: &str) -> bool {
    std::env::args().any(|a| a == flag)
}

// ---------- timer (wall clock, survives sleep and WebView throttling) ----------

#[tauri::command]
fn arm(app: AppHandle, generation: State<Generation>, end_ms: u64, title: String, body: String) {
    let id = generation.0.fetch_add(1, SeqCst) + 1;
    let counter = generation.0.clone();
    std::thread::spawn(move || {
        loop {
            if counter.load(SeqCst) != id {
                return;
            }
            let now = now_ms();
            if now >= end_ms {
                break;
            }
            std::thread::sleep(Duration::from_millis((end_ms - now).min(250)));
        }
        let _ = app.notification().builder().title(&title).body(&body).show();
        let _ = app.emit("timer-fired", end_ms);
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.request_user_attention(Some(UserAttentionType::Critical));
        }
    });
}

#[tauri::command]
fn disarm(generation: State<Generation>) {
    generation.0.fetch_add(1, SeqCst);
}

// ---------- windows ----------

fn is_visible(app: &AppHandle, label: &str) -> bool {
    app.get_webview_window(label).and_then(|w| w.is_visible().ok()).unwrap_or(false)
}

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        clip(&w);
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn show_main(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn main_visible(app: AppHandle) -> bool {
    is_visible(&app, "main")
}

#[tauri::command]
fn quit_if_hidden(app: AppHandle) {
    if !is_visible(&app, "main") && !is_visible(&app, "widget") {
        app.exit(0);
    }
}

#[tauri::command]
fn demo_mode() -> bool {
    args_have("--demo")
}

#[tauri::command]
fn round(window: WebviewWindow, radii: State<Radii>, radius: f64) {
    if let Ok(mut m) = radii.0.lock() {
        m.insert(window.label().to_string(), radius);
    }
    clip(&window);
}

// The window is opaque and cut to a rounded rectangle by Windows itself,
// so no corner can show whatever the transparency settings of the PC.
#[cfg(windows)]
fn clip(w: &WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    use windows_sys::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};

    let radius = w
        .state::<Radii>()
        .0
        .lock()
        .ok()
        .and_then(|m| m.get(w.label()).copied())
        .unwrap_or(if w.label() == "widget" { 40.0 } else { 38.0 });
    let (Ok(hwnd), Ok(size), Ok(scale)) = (w.hwnd(), w.inner_size(), w.scale_factor()) else { return };
    let hwnd = hwnd.0 as _;
    let d = (radius * scale * 2.0).round() as i32;
    let no_round: u32 = 1; // DWMWCP_DONOTROUND
    let no_border: u32 = 0xFFFF_FFFE; // DWMWA_COLOR_NONE
    unsafe {
        DwmSetWindowAttribute(hwnd, 33, &no_round as *const u32 as _, 4);
        DwmSetWindowAttribute(hwnd, 34, &no_border as *const u32 as _, 4);
        let rgn = CreateRoundRectRgn(0, 0, size.width as i32 + 1, size.height as i32 + 1, d, d);
        SetWindowRgn(hwnd, rgn, 1);
    }
}

#[cfg(not(windows))]
fn clip(_: &WebviewWindow) {}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main_window(app)))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(tauri_plugin_window_state::StateFlags::POSITION)
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--widget"]),
        ))
        .plugin(tauri_plugin_notification::init())
        .manage(Generation(Arc::new(AtomicU64::new(0))))
        .manage(Radii(Mutex::new(HashMap::new())))
        .invoke_handler(tauri::generate_handler![
            arm,
            disarm,
            show_main,
            main_visible,
            quit_if_hidden,
            demo_mode,
            round
        ])
        .setup(|app| {
            for label in ["main", "widget"] {
                let Some(w) = app.get_webview_window(label) else { continue };
                clip(&w);
                let w2 = w.clone();
                w.on_window_event(move |e| {
                    if matches!(e, WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }) {
                        clip(&w2);
                    }
                });
            }

            if let Some(main) = app.get_webview_window("main") {
                if !args_have("--widget") {
                    show_main_window(app.handle());
                }
                let handle = app.handle().clone();
                let main2 = main.clone();
                main.on_window_event(move |e| {
                    if let WindowEvent::CloseRequested { api, .. } = e {
                        api.prevent_close();
                        if is_visible(&handle, "widget") {
                            let _ = main2.hide();
                        } else {
                            handle.exit(0);
                        }
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erreur au lancement de Minuteur");
}
