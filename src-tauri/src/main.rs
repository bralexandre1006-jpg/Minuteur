#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State, UserAttentionType};
use tauri_plugin_notification::NotificationExt;

struct Generation(Arc<AtomicU64>);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Wall-clock polling so the alarm survives sleep/hibernate and WebView throttling.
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

fn window_visible(app: &AppHandle, label: &str) -> bool {
    app.get_webview_window(label)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

fn show_main_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn show_main(app: AppHandle) {
    show_main_window(&app);
}

#[tauri::command]
fn main_visible(app: AppHandle) -> bool {
    window_visible(&app, "main")
}

#[tauri::command]
fn quit_if_hidden(app: AppHandle) {
    if !window_visible(&app, "main") && !window_visible(&app, "widget") {
        app.exit(0);
    }
}

// Windows 11: native anti-aliased rounded corners, no light border.
#[cfg(windows)]
fn style_window(w: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Dwm::DwmSetWindowAttribute;
    let Ok(hwnd) = w.hwnd() else { return };
    let round: u32 = 2; // DWMWCP_ROUND
    let no_border: u32 = 0xFFFF_FFFE; // DWMWA_COLOR_NONE
    unsafe {
        DwmSetWindowAttribute(hwnd.0 as _, 33, &round as *const u32 as _, 4);
        DwmSetWindowAttribute(hwnd.0 as _, 34, &no_border as *const u32 as _, 4);
    }
}

#[cfg(not(windows))]
fn style_window(_: &tauri::WebviewWindow) {}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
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
        .invoke_handler(tauri::generate_handler![arm, disarm, show_main, main_visible, quit_if_hidden])
        .setup(|app| {
            let widget_only = std::env::args().any(|a| a == "--widget");
            for label in ["main", "widget"] {
                if let Some(w) = app.get_webview_window(label) {
                    style_window(&w);
                }
            }
            if let Some(main) = app.get_webview_window("main") {
                if !widget_only {
                    let _ = main.show();
                }
                let handle = app.handle().clone();
                let main2 = main.clone();
                main.on_window_event(move |e| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                        api.prevent_close();
                        if window_visible(&handle, "widget") {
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
