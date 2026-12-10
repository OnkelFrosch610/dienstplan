use crate::config::{detect_icloud_drive_dir, AppConfig, ConfigManager};
use crate::db::{BatchEntryInput, Category, Database, Entry, Person, VacationAllowance};
use base64::Engine;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use tauri::State;

pub struct AppState {
    pub config_manager: ConfigManager,
    pub inner: Mutex<AppInner>,
}

pub struct AppInner {
    pub config: AppConfig,
    pub db: Option<Database>,
}

impl AppInner {
    fn db_ref(&self) -> Result<&Database, String> {
        self.db
            .as_ref()
            .ok_or_else(|| "Keine Datenbank geöffnet.".to_string())
    }

    fn db_mut(&mut self) -> Result<&mut Database, String> {
        self.db
            .as_mut()
            .ok_or_else(|| "Keine Datenbank geöffnet.".to_string())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppBootstrapPayload {
    pub db_path: String,
    pub default_db_path: String,
    pub is_custom_db_path: bool,
    pub db_size_bytes: u64,
    pub total_entries_count: i64,
    pub icloud_dir: Option<String>,
    pub theme: String,
    pub settings: HashMap<String, String>,
    pub people: Vec<Person>,
    pub categories: Vec<Category>,
    pub entries: Vec<Entry>,
    pub allowances: Vec<VacationAllowance>,
    pub prev_year_remaining: HashMap<i64, f64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YearDataPayload {
    pub entries: Vec<Entry>,
    pub allowances: Vec<VacationAllowance>,
    pub prev_year_remaining: HashMap<i64, f64>,
}

fn build_bootstrap(
    config_manager: &ConfigManager,
    inner: &AppInner,
    year: i32,
) -> Result<AppBootstrapPayload, String> {
    let db = inner.db_ref()?;
    let db_path = db.path().to_string_lossy().to_string();
    let db_size_bytes = fs::metadata(db.path()).map(|m| m.len()).unwrap_or(0);
    let total_entries_count = db.count_all_entries().unwrap_or(0);
    let settings = db.get_all_settings()?;
    let people = db.list_people()?;
    let categories = db.list_categories()?;
    let entries = db.list_entries_for_year(year)?;
    let allowances = db.list_vacation_allowances_for_year(year)?;
    let prev_year_remaining = db.compute_prev_year_remaining(year - 1)?;

    Ok(AppBootstrapPayload {
        db_path,
        default_db_path: config_manager.default_db_path.to_string_lossy().to_string(),
        is_custom_db_path: config_manager.is_custom_path(&inner.config),
        db_size_bytes,
        total_entries_count,
        icloud_dir: detect_icloud_drive_dir(),
        theme: inner.config.theme.clone(),
        settings,
        people,
        categories,
        entries,
        allowances,
        prev_year_remaining,
    })
}

#[tauri::command]
pub fn get_app_state(
    state: State<'_, AppState>,
    year: i32,
) -> Result<AppBootstrapPayload, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    build_bootstrap(&state.config_manager, &inner, year)
}

#[tauri::command]
pub fn get_entries_for_year(state: State<'_, AppState>, year: i32) -> Result<Vec<Entry>, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    inner.db_ref()?.list_entries_for_year(year)
}

#[tauri::command]
pub fn get_entries_in_range(
    state: State<'_, AppState>,
    start_date: String,
    end_date: String,
) -> Result<Vec<Entry>, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    inner.db_ref()?.list_entries_in_range(&start_date, &end_date)
}

#[tauri::command]
pub fn get_year_data(state: State<'_, AppState>, year: i32) -> Result<YearDataPayload, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_ref()?;
    Ok(YearDataPayload {
        entries: db.list_entries_for_year(year)?,
        allowances: db.list_vacation_allowances_for_year(year)?,
        prev_year_remaining: db.compute_prev_year_remaining(year - 1)?,
    })
}

#[tauri::command]
pub fn set_vacation_allowance(
    state: State<'_, AppState>,
    person_id: i64,
    year: i32,
    annual_days: f64,
    carryover_days: f64,
    special_leave_status: String,
    special_leave_note: String,
) -> Result<Vec<VacationAllowance>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    inner.db_mut()?.upsert_vacation_allowance(
        person_id,
        year,
        annual_days,
        carryover_days,
        &special_leave_status,
        &special_leave_note,
    )
}

#[tauri::command]
pub fn create_person(
    state: State<'_, AppState>,
    name: String,
    role: String,
    is_self: bool,
    default_vacation_days: Option<f64>,
) -> Result<Vec<Person>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.create_person(&name, &role, is_self, default_vacation_days)?;
    db.list_people()
}

#[tauri::command]
pub fn update_person(
    state: State<'_, AppState>,
    id: i64,
    name: String,
    role: String,
    is_self: bool,
    default_vacation_days: Option<f64>,
) -> Result<Vec<Person>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.update_person(id, &name, &role, is_self, default_vacation_days)?;
    db.list_people()
}

#[tauri::command]
pub fn set_self_person(
    state: State<'_, AppState>,
    person_id: Option<i64>,
) -> Result<Vec<Person>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.set_self_person(person_id)?;
    db.list_people()
}

#[tauri::command]
pub fn delete_person(state: State<'_, AppState>, id: i64) -> Result<Vec<Person>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.delete_person(id)?;
    db.list_people()
}

#[tauri::command]
pub fn reorder_people(
    state: State<'_, AppState>,
    ordered_ids: Vec<i64>,
) -> Result<Vec<Person>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.reorder_people(&ordered_ids)?;
    db.list_people()
}

#[tauri::command]
pub fn create_category(
    state: State<'_, AppState>,
    name: String,
    short_code: String,
    color: String,
) -> Result<Vec<Category>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.create_category(&name, &short_code, &color)?;
    db.list_categories()
}

#[tauri::command]
pub fn update_category(
    state: State<'_, AppState>,
    id: i64,
    name: String,
    short_code: String,
    color: String,
) -> Result<Vec<Category>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.update_category(id, &name, &short_code, &color)?;
    db.list_categories()
}

#[tauri::command]
pub fn delete_category(state: State<'_, AppState>, id: i64) -> Result<Vec<Category>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.delete_category(id)?;
    db.list_categories()
}

#[tauri::command]
pub fn reorder_categories(
    state: State<'_, AppState>,
    ordered_ids: Vec<i64>,
) -> Result<Vec<Category>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.reorder_categories(&ordered_ids)?;
    db.list_categories()
}

#[tauri::command]
pub fn set_entries_batch(
    state: State<'_, AppState>,
    items: Vec<BatchEntryInput>,
    year: i32,
) -> Result<Vec<Entry>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.set_entries_batch(&items)?;
    db.list_entries_for_year(year)
}

#[tauri::command]
pub fn set_setting(
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<HashMap<String, String>, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_mut()?;
    db.set_setting(&key, &value)?;
    db.get_all_settings()
}

#[tauri::command]
pub fn set_theme(state: State<'_, AppState>, theme: String) -> Result<String, String> {
    if theme != "system" && theme != "light" && theme != "dark" {
        return Err("Ungültiges Erscheinungsbild.".to_string());
    }
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    inner.config.theme = theme.clone();
    state.config_manager.save(&inner.config)?;
    Ok(theme)
}

fn switch_database_file(
    config_manager: &ConfigManager,
    inner: &mut AppInner,
    target_path: PathBuf,
    mode: &str,
    store_as_custom: bool,
) -> Result<(), String> {
    let current_path = inner
        .db
        .as_ref()
        .map(|d| d.path().to_path_buf())
        .unwrap_or_else(|| config_manager.resolve_db_path(&inner.config));

    if target_path == current_path {
        inner.config.db_path = if store_as_custom {
            Some(target_path.to_string_lossy().to_string())
        } else {
            None
        };
        config_manager.save(&inner.config)?;
        return Ok(());
    }

    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Konnte Zielordner nicht anlegen: {e}"))?;
        }
    }

    // Close active SQLite handle so the file is flushed cleanly before copy/move
    inner.db.take();

    let result: Result<Database, String> = (|| {
        match mode {
            "copy" | "move" => {
                if current_path.exists() {
                    fs::copy(&current_path, &target_path)
                        .map_err(|e| format!("Fehler beim Kopieren der Datenbank: {e}"))?;
                }
                let new_db = Database::open(&target_path)?;
                if mode == "move" && current_path.exists() && current_path != target_path {
                    let _ = fs::remove_file(&current_path);
                }
                Ok(new_db)
            }
            "open_existing" => Database::open(&target_path),
            _ => Err(format!("Unbekannter Datenbank-Modus: {mode}")),
        }
    })();

    match result {
        Ok(new_db) => {
            inner.db = Some(new_db);
            inner.config.db_path = if store_as_custom {
                Some(target_path.to_string_lossy().to_string())
            } else {
                None
            };
            config_manager.save(&inner.config)?;
            Ok(())
        }
        Err(err) => {
            // Re-open previous DB so app remains functional
            if let Ok(prev_db) = Database::open(&current_path) {
                inner.db = Some(prev_db);
            }
            Err(err)
        }
    }
}

#[tauri::command]
pub fn change_db_path(
    state: State<'_, AppState>,
    new_path: String,
    mode: String,
    year: i32,
) -> Result<AppBootstrapPayload, String> {
    let trimmed = new_path.trim();
    if trimmed.is_empty() {
        return Err("Bitte einen gültigen Dateipfad angeben.".to_string());
    }
    let mut target = PathBuf::from(trimmed);
    if target.is_dir() {
        target = target.join("dienstplan.sqlite");
    }

    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let store_as_custom = target != state.config_manager.default_db_path;
    switch_database_file(
        &state.config_manager,
        &mut inner,
        target,
        &mode,
        store_as_custom,
    )?;
    build_bootstrap(&state.config_manager, &inner, year)
}

#[tauri::command]
pub fn reset_db_path(
    state: State<'_, AppState>,
    copy_current: bool,
    year: i32,
) -> Result<AppBootstrapPayload, String> {
    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let target = state.config_manager.default_db_path.clone();
    let mode = if copy_current { "copy" } else { "open_existing" };
    switch_database_file(&state.config_manager, &mut inner, target, mode, false)?;
    build_bootstrap(&state.config_manager, &inner, year)
}

#[tauri::command]
pub fn save_pdf_file(path: String, base64_data: String) -> Result<String, String> {
    let target = Path::new(path.trim());
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Konnte Zielordner nicht erstellen: {e}"))?;
        }
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.trim())
        .map_err(|e| format!("Ungültige PDF-Daten: {e}"))?;
    fs::write(target, bytes)
        .map_err(|e| format!("Konnte PDF-Datei nicht speichern: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn save_text_file(path: String, content: String) -> Result<String, String> {
    let target = Path::new(path.trim());
    if let Some(parent) = target.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Konnte Zielordner nicht erstellen: {e}"))?;
        }
    }
    fs::write(target, content.as_bytes())
        .map_err(|e| format!("Konnte Datei nicht speichern: {e}"))?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn open_ics_in_calendar(filename: String, content: String) -> Result<String, String> {
    let safe_base: String = filename
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_' || *c == '.')
        .collect();
    let final_name = if safe_base.ends_with(".ics") && safe_base.len() > 4 {
        safe_base
    } else {
        "Dienstplan.ics".to_string()
    };
    let target = std::env::temp_dir().join(final_name);
    fs::write(&target, content.as_bytes())
        .map_err(|e| format!("Konnte temporäre .ics-Datei nicht erstellen: {e}"))?;

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Konnte Kalender-App nicht öffnen: {e}"))?;
        Ok(target.to_string_lossy().to_string())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Konnte Kalender-App nicht öffnen: {e}"))?;
        Ok(target.to_string_lossy().to_string())
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("Konnte Kalender-App nicht öffnen: {e}"))?;
        Ok(target.to_string_lossy().to_string())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Ok(target.to_string_lossy().to_string())
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub is_auto: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupsPayload {
    pub backups_dir: String,
    pub backups: Vec<BackupInfo>,
}

pub fn collect_backups_list(backups_dir: &Path) -> Result<BackupsPayload, String> {
    fs::create_dir_all(backups_dir)
        .map_err(|e| format!("Konnte Backup-Ordner nicht öffnen: {e}"))?;
    let mut items: Vec<(std::time::SystemTime, BackupInfo)> = Vec::new();

    if let Ok(entries) = fs::read_dir(backups_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let filename = entry.file_name().to_string_lossy().to_string();
            if !filename.ends_with(".sqlite") && !filename.ends_with(".db") {
                continue;
            }
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            let modified = meta.modified().unwrap_or(std::time::SystemTime::UNIX_EPOCH);
            let is_auto = filename.starts_with("dienstplan_auto_");
            items.push((
                modified,
                BackupInfo {
                    filename,
                    path: path.to_string_lossy().to_string(),
                    size_bytes: meta.len(),
                    is_auto,
                },
            ));
        }
    }

    // Sort newest first (by modification time, then filename descending)
    items.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.filename.cmp(&a.1.filename)));
    let backups = items.into_iter().map(|(_, info)| info).collect();

    Ok(BackupsPayload {
        backups_dir: backups_dir.to_string_lossy().to_string(),
        backups,
    })
}

/// Creates at most 1 automatic rotating backup per day on startup (when the DB contains data)
/// and keeps the 7 newest `dienstplan_auto_*.sqlite` backups.
pub fn create_auto_startup_backup(db: &Database, backups_dir: &Path) {
    let has_people = db.list_people().map(|p| !p.is_empty()).unwrap_or(false);
    let has_entries = db.count_all_entries().unwrap_or(0) > 0;
    if !has_people && !has_entries {
        return;
    }

    let (today_str, _) = match db.local_date_and_timestamp() {
        Ok(v) => v,
        Err(_) => return,
    };

    let auto_file = backups_dir.join(format!("dienstplan_auto_{today_str}.sqlite"));
    if !auto_file.exists() {
        let _ = db.backup_to_file(&auto_file);
    }

    // Keep only the 7 newest auto backups
    if let Ok(payload) = collect_backups_list(backups_dir) {
        let mut auto_backups: Vec<BackupInfo> =
            payload.backups.into_iter().filter(|b| b.is_auto).collect();
        // Sort by filename descending (YYYY-MM-DD lexical order)
        auto_backups.sort_by(|a, b| b.filename.cmp(&a.filename));
        for old in auto_backups.into_iter().skip(7) {
            let _ = fs::remove_file(&old.path);
        }
    }
}

#[tauri::command]
pub fn list_backups(state: State<'_, AppState>) -> Result<BackupsPayload, String> {
    collect_backups_list(&state.config_manager.backups_dir)
}

#[tauri::command]
pub fn create_backup(state: State<'_, AppState>) -> Result<BackupsPayload, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_ref()?;
    let (_, ts) = db.local_date_and_timestamp()?;
    let mut target = state
        .config_manager
        .backups_dir
        .join(format!("dienstplan_backup_{ts}.sqlite"));
    if target.exists() {
        target = state
            .config_manager
            .backups_dir
            .join(format!("dienstplan_backup_{ts}_1.sqlite"));
    }
    db.backup_to_file(&target)?;
    collect_backups_list(&state.config_manager.backups_dir)
}

#[tauri::command]
pub fn export_backup_file(state: State<'_, AppState>, target_path: String) -> Result<String, String> {
    let inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;
    let db = inner.db_ref()?;
    let target = Path::new(target_path.trim());
    db.backup_to_file(target)?;
    Ok(target.to_string_lossy().to_string())
}

#[tauri::command]
pub fn restore_backup(
    state: State<'_, AppState>,
    backup_path: String,
    year: i32,
) -> Result<AppBootstrapPayload, String> {
    let src = PathBuf::from(backup_path.trim());
    if !src.exists() {
        return Err("Die gewählte Sicherungsdatei existiert nicht.".to_string());
    }
    // Validate backup before touching active DB
    let test_open = Database::open(&src)?;
    drop(test_open);

    let mut inner = state
        .inner
        .lock()
        .map_err(|_| "Interner Sperrfehler.".to_string())?;

    let active_path = inner
        .db
        .as_ref()
        .map(|d| d.path().to_path_buf())
        .unwrap_or_else(|| state.config_manager.resolve_db_path(&inner.config));

    if src == active_path {
        return build_bootstrap(&state.config_manager, &inner, year);
    }

    // Create a safety backup of the active DB before overwriting
    if let Some(db) = inner.db.as_ref() {
        if let Ok((_, ts)) = db.local_date_and_timestamp() {
            let safety = state
                .config_manager
                .backups_dir
                .join(format!("dienstplan_vor_restore_{ts}.sqlite"));
            let _ = db.backup_to_file(&safety);
        }
    }

    inner.db.take();
    fs::copy(&src, &active_path)
        .map_err(|e| format!("Fehler beim Wiederherstellen des Backups: {e}"))?;
    let reopened = Database::open(&active_path)?;
    inner.db = Some(reopened);

    build_bootstrap(&state.config_manager, &inner, year)
}

#[tauri::command]
pub fn reveal_in_finder(path: String) -> Result<(), String> {
    let target = Path::new(path.trim());
    if !target.exists() {
        return Err("Datei oder Ordner existiert nicht.".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-R")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Konnte Finder nicht öffnen: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        if target.is_dir() {
            Command::new("explorer")
                .arg(target)
                .spawn()
                .map_err(|e| format!("Konnte Explorer nicht öffnen: {e}"))?;
        } else {
            Command::new("explorer")
                .arg(format!("/select,{}", target.display()))
                .spawn()
                .map_err(|e| format!("Konnte Explorer nicht öffnen: {e}"))?;
        }
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let open_target = if target.is_dir() {
            target
        } else {
            target.parent().unwrap_or(target)
        };
        Command::new("xdg-open")
            .arg(open_target)
            .spawn()
            .map_err(|e| format!("Konnte Dateimanager nicht öffnen: {e}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Err("Ordner öffnen wird auf diesem System nicht unterstützt.".to_string())
    }
}

#[tauri::command]
pub fn open_file(path: String) -> Result<(), String> {
    let target = Path::new(path.trim());
    if !target.exists() {
        return Err("Datei existiert nicht.".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Konnte Datei nicht öffnen: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", ""])
            .arg(target)
            .spawn()
            .map_err(|e| format!("Konnte Datei nicht öffnen: {e}"))?;
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Konnte Datei nicht öffnen: {e}"))?;
        Ok(())
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Err("Datei öffnen wird auf diesem System nicht unterstützt.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("dienstplan_cmd_{label}_{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn test_db_path_switching_copy_move_open_and_corrupt_recovery() {
        let root = unique_temp_dir("switch");
        let app_data = root.join("app_data");
        let cm = ConfigManager::new(app_data).unwrap();
        let initial_db = Database::open(&cm.default_db_path).unwrap();

        let mut inner = AppInner {
            config: AppConfig::default(),
            db: Some(initial_db),
        };

        // Add test person, federal state & vacation week entry
        {
            let db = inner.db_mut().unwrap();
            let p = db.create_person("Alex", "Leitung", true, Some(30.0)).unwrap();
            db.set_setting("federal_state", "NW").unwrap();
            let cats = db.list_categories().unwrap();
            let urlaub = cats.iter().find(|c| c.short_code == "U").unwrap();
            db.set_entries_batch(&[
                BatchEntryInput {
                    person_id: p.id,
                    date: "2026-07-06".to_string(),
                    category_id: Some(urlaub.id),
                    note: Some("Sommerurlaub".to_string()),
                    day_fraction: Some(1.0),
                },
                BatchEntryInput {
                    person_id: p.id,
                    date: "2026-07-07".to_string(),
                    category_id: Some(urlaub.id),
                    note: None,
                    day_fraction: Some(0.5),
                },
            ])
            .unwrap();
        }

        // 1. Copy DB to simulated iCloud Drive folder
        let icloud_target = root.join("iCloudDrive").join("dienstplan.sqlite");
        switch_database_file(&cm, &mut inner, icloud_target.clone(), "copy", true).unwrap();
        assert!(icloud_target.exists());
        assert!(cm.default_db_path.exists()); // original preserved on copy
        assert_eq!(inner.db_ref().unwrap().path(), icloud_target.as_path());
        assert_eq!(inner.db_ref().unwrap().list_people().unwrap().len(), 1);
        assert_eq!(
            inner.db_ref().unwrap().get_all_settings().unwrap().get("federal_state").map(String::as_str),
            Some("NW")
        );
        assert_eq!(inner.db_ref().unwrap().list_entries_for_year(2026).unwrap().len(), 2);

        // 2. Move DB to another folder
        let moved_target = root.join("Archive").join("team.sqlite");
        switch_database_file(&cm, &mut inner, moved_target.clone(), "move", true).unwrap();
        assert!(moved_target.exists());
        assert!(!icloud_target.exists()); // removed on move
        assert_eq!(inner.db_ref().unwrap().list_people().unwrap()[0].name, "Alex");

        // 3. Attempting to open a non-SQLite file must fail cleanly and recover previous DB!
        let corrupt_file = root.join("not_a_db.sqlite");
        fs::write(&corrupt_file, b"This is plain text, not SQLite!").unwrap();
        let err = switch_database_file(&cm, &mut inner, corrupt_file, "open_existing", true);
        assert!(err.is_err());
        // Previous DB must still be open and intact!
        assert_eq!(inner.db_ref().unwrap().path(), moved_target.as_path());
        assert_eq!(inner.db_ref().unwrap().list_people().unwrap().len(), 1);

        // 4. Test save_pdf_file roundtrip
        let pdf_target = root.join("out").join("Dienstplan_2026.pdf");
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"%PDF-1.3\n%test\n%%EOF");
        let saved = save_pdf_file(pdf_target.to_string_lossy().to_string(), b64).unwrap();
        assert_eq!(PathBuf::from(&saved), pdf_target);
        assert!(fs::read(&pdf_target).unwrap().starts_with(b"%PDF-1.3"));

        // 5. Test save_text_file (.ics) roundtrip
        let ics_target = root.join("out").join("Dienstplan_2026.ics");
        let ics_body = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n".to_string();
        let saved_ics =
            save_text_file(ics_target.to_string_lossy().to_string(), ics_body.clone()).unwrap();
        assert_eq!(PathBuf::from(&saved_ics), ics_target);
        assert_eq!(fs::read_to_string(&ics_target).unwrap(), ics_body);

        // 6. Test online SQLite VACUUM INTO backup & auto-backup pruning (max 7)
        {
            let db = inner.db_ref().unwrap();
            for day in 1..=9 {
                let fake_auto = cm
                    .backups_dir
                    .join(format!("dienstplan_auto_2025-01-{day:02}.sqlite"));
                db.backup_to_file(&fake_auto).unwrap();
            }
            create_auto_startup_backup(db, &cm.backups_dir);
            let listed = collect_backups_list(&cm.backups_dir).unwrap();
            let auto_count = listed.backups.iter().filter(|b| b.is_auto).count();
            assert_eq!(auto_count, 7);

            // Verify backup is a valid standalone SQLite database with Alex's entries
            let reopened_backup = Database::open(Path::new(&listed.backups[0].path)).unwrap();
            assert_eq!(reopened_backup.list_people().unwrap().len(), 1);
            let range = reopened_backup
                .list_entries_in_range("2026-07-01", "2026-07-31")
                .unwrap();
            assert_eq!(range.len(), 2);
        }

        drop(inner);
        let _ = fs::remove_dir_all(&root);
    }
}
