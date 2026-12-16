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

const CORNER_RADIUS: f64 = 30.0;

// Clip the window to a rounded rectangle; works without a transparent webview.
#[cfg(windows)]
fn round_corners(w: &tauri::WebviewWindow) {
    use windows_sys::Win32::Graphics::Gdi::{CreateRoundRectRgn, SetWindowRgn};
    let (Ok(hwnd), Ok(size)) = (w.hwnd(), w.inner_size()) else { return };
    let d = (CORNER_RADIUS * 2.0 * w.scale_factor().unwrap_or(1.0)).round() as i32;
    unsafe {
        let rgn = CreateRoundRectRgn(0, 0, size.width as i32 + 1, size.height as i32 + 1, d, d);
        SetWindowRgn(hwnd.0 as _, rgn, 1);
    }
}

#[cfg(not(windows))]
fn round_corners(_: &tauri::WebviewWindow) {}

#[tauri::command]
fn round_window(window: tauri::WebviewWindow) {
    round_corners(&window);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(Generation(Arc::new(AtomicU64::new(0))))
        .invoke_handler(tauri::generate_handler![arm, disarm, round_window])
        .setup(|app| {
            if let Some(w) = app.get_webview_window("main") {
                round_corners(&w);
                let w2 = w.clone();
                w.on_window_event(move |e| {
                    if matches!(e, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }) {
                        round_corners(&w2);
                    }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("erreur au lancement de Minuteur");
}
