use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub db_path: Option<String>,
    #[serde(default = "default_theme")]
    pub theme: String,
}

fn default_theme() -> String {
    "system".to_string()
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            db_path: None,
            theme: default_theme(),
        }
    }
}

pub struct ConfigManager {
    pub config_file: PathBuf,
    pub default_db_path: PathBuf,
    pub backups_dir: PathBuf,
}

impl ConfigManager {
    pub fn new(app_data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&app_data_dir)
            .map_err(|e| format!("Konnte App-Datenordner nicht erstellen: {e}"))?;
        let backups_dir = app_data_dir.join("backups");
        fs::create_dir_all(&backups_dir)
            .map_err(|e| format!("Konnte Backup-Ordner nicht erstellen: {e}"))?;
        let config_file = app_data_dir.join("config.json");
        let default_db_path = app_data_dir.join("dienstplan.sqlite");
        Ok(Self {
            config_file,
            default_db_path,
            backups_dir,
        })
    }

    pub fn load(&self) -> AppConfig {
        match fs::read_to_string(&self.config_file) {
            Ok(content) => serde_json::from_str(&content).unwrap_or_default(),
            Err(_) => AppConfig::default(),
        }
    }

    pub fn save(&self, config: &AppConfig) -> Result<(), String> {
        if let Some(parent) = self.config_file.parent() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Konnte Konfigurationsordner nicht anlegen: {e}"))?;
        }
        let json = serde_json::to_string_pretty(config)
            .map_err(|e| format!("Konnte Konfiguration nicht serialisieren: {e}"))?;
        fs::write(&self.config_file, json)
            .map_err(|e| format!("Konnte Konfiguration nicht speichern: {e}"))?;
        Ok(())
    }

    pub fn resolve_db_path(&self, config: &AppConfig) -> PathBuf {
        match &config.db_path {
            Some(p) if !p.trim().is_empty() => PathBuf::from(p),
            _ => self.default_db_path.clone(),
        }
    }

    pub fn is_custom_path(&self, config: &AppConfig) -> bool {
        match &config.db_path {
            Some(p) if !p.trim().is_empty() => Path::new(p) != self.default_db_path.as_path(),
            _ => false,
        }
    }
}

/// Detects the macOS iCloud Drive root directory if available on this Mac.
pub fn detect_icloud_drive_dir() -> Option<String> {
    let home = std::env::var_os("HOME")?;
    let icloud = PathBuf::from(home)
        .join("Library")
        .join("Mobile Documents")
        .join("com~apple~CloudDocs");
    if icloud.exists() && icloud.is_dir() {
        Some(icloud.to_string_lossy().to_string())
    } else {
        None
    }
}
