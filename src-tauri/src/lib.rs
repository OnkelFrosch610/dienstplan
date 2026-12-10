mod commands;
mod config;
mod db;

use commands::{AppInner, AppState};
use config::ConfigManager;
use db::Database;
use std::sync::Mutex;
use tauri::{LogicalSize, Manager, WebviewWindow};

/// Adapts the main window's initial logical size to the user's actual monitor
/// and OS display scaling (Windows 100%–200% DPI, macOS Retina, Linux HiDPI),
/// avoiding both cramped/clipped windows on laptops and tiny windows on large monitors.
fn fit_window_to_monitor(window: &WebviewWindow) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());

    let Some(monitor) = monitor else {
        return;
    };

    let scale = monitor.scale_factor().max(1.0);
    let work = monitor.work_area();
    let logical_w = (work.size.width as f64) / scale;
    let logical_h = (work.size.height as f64) / scale;

    if logical_w < 640.0 || logical_h < 480.0 {
        return;
    }

    // Use ~94% of usable screen on compact/scaled displays, ~88% on large displays
    let ratio = if logical_w <= 1480.0 || logical_h <= 880.0 {
        0.94
    } else {
        0.88
    };

    let target_w = (logical_w * ratio).clamp(860.0_f64.min(logical_w - 24.0), 1860.0);
    let target_h = (logical_h * ratio).clamp(580.0_f64.min(logical_h - 24.0), 1140.0);

    let _ = window.set_size(LogicalSize::new(target_w.round(), target_h.round()));
    let _ = window.center();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("Konnte App-Datenverzeichnis nicht ermitteln: {e}"))?;

            let config_manager = ConfigManager::new(app_data_dir)?;
            let mut config = config_manager.load();
            let resolved_path = config_manager.resolve_db_path(&config);

            // Attempt to open configured DB; if custom path is temporarily unavailable
            // (e.g. unmounted volume), fall back gracefully to default DB path so the app launches.
            let database = match Database::open(&resolved_path) {
                Ok(db) => db,
                Err(first_err) => {
                    if resolved_path != config_manager.default_db_path {
                        eprintln!(
                            "Warnung: Benutzerdefinierte DB ({}) konnte nicht geöffnet werden ({first_err}). Nutze Standard-DB.",
                            resolved_path.display()
                        );
                        config.db_path = None;
                        let _ = config_manager.save(&config);
                        Database::open(&config_manager.default_db_path)?
                    } else {
                        return Err(first_err.into());
                    }
                }
            };

            // Create automatic rotating daily backup on startup (keeps newest 7 auto backups)
            commands::create_auto_startup_backup(&database, &config_manager.backups_dir);

            app.manage(AppState {
                config_manager,
                inner: Mutex::new(AppInner {
                    config,
                    db: Some(database),
                }),
            });

            if let Some(main_win) = app.get_webview_window("main") {
                fit_window_to_monitor(&main_win);
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_app_state,
            commands::get_entries_for_year,
            commands::get_entries_in_range,
            commands::get_year_data,
            commands::set_vacation_allowance,
            commands::create_person,
            commands::update_person,
            commands::set_self_person,
            commands::delete_person,
            commands::reorder_people,
            commands::create_category,
            commands::update_category,
            commands::delete_category,
            commands::reorder_categories,
            commands::set_entries_batch,
            commands::set_setting,
            commands::set_theme,
            commands::change_db_path,
            commands::reset_db_path,
            commands::list_backups,
            commands::create_backup,
            commands::export_backup_file,
            commands::restore_backup,
            commands::save_pdf_file,
            commands::save_text_file,
            commands::open_ics_in_calendar,
            commands::reveal_in_finder,
            commands::open_file,
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten von Dienstplan");
}
