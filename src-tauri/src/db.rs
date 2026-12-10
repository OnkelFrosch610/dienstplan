use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    pub id: i64,
    pub name: String,
    pub role: String,
    pub is_self: bool,
    pub default_vacation_days: f64,
    pub sort_order: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VacationAllowance {
    pub person_id: i64,
    pub year: i32,
    pub annual_days: f64,
    pub carryover_days: f64,
    pub special_leave_status: String,
    pub special_leave_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub short_code: String,
    pub color: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: i64,
    pub person_id: i64,
    pub date: String,
    pub category_id: Option<i64>,
    pub note: String,
    pub day_fraction: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchEntryInput {
    pub person_id: i64,
    pub date: String,
    pub category_id: Option<i64>,
    /// None = keep existing note (used by brush painting); Some(s) = overwrite note
    pub note: Option<String>,
    /// None = keep existing fraction (or default 1.0); Some(0.5 | 1.0) = explicit half/full day
    pub day_fraction: Option<f64>,
}

pub struct Database {
    conn: Connection,
    path: PathBuf,
}

impl Database {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Konnte Zielordner nicht erstellen: {e}"))?;
            }
        }

        let conn = Connection::open(path)
            .map_err(|e| format!("Konnte SQLite-Datenbank nicht öffnen: {e}"))?;

        // Single-file mode (DELETE journal) ensures clean compatibility with iCloud Drive
        // without lingering -wal/-shm sidecar files.
        conn.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA journal_mode = DELETE;
             PRAGMA synchronous = FULL;",
        )
        .map_err(|e| format!("Ungültige SQLite-Datenbank oder fehlende Schreibrechte: {e}"))?;

        // Quick integrity validation (catches non-SQLite files selected by user)
        let check: String = conn
            .query_row("PRAGMA quick_check;", [], |row| row.get(0))
            .map_err(|e| format!("Datei ist keine gültige SQLite-Datenbank: {e}"))?;
        if check != "ok" {
            return Err(format!("Datenbank-Integritätsprüfung fehlgeschlagen: {check}"));
        }

        let mut db = Self {
            conn,
            path: path.to_path_buf(),
        };
        db.init_schema()?;
        db.seed_defaults()?;
        Ok(db)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn init_schema(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS people (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT '',
                    is_self INTEGER NOT NULL DEFAULT 0 CHECK (is_self IN (0, 1)),
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL DEFAULT (datetime('now'))
                );

                CREATE TABLE IF NOT EXISTS categories (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    short_code TEXT NOT NULL,
                    color TEXT NOT NULL,
                    sort_order INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS entries (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
                    date TEXT NOT NULL,
                    category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
                    note TEXT NOT NULL DEFAULT '',
                    UNIQUE(person_id, date)
                );

                CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date);
                CREATE INDEX IF NOT EXISTS idx_entries_person_date ON entries(person_id, date);

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS vacation_allowances (
                    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
                    year INTEGER NOT NULL,
                    annual_days REAL NOT NULL DEFAULT 30.0,
                    carryover_days REAL NOT NULL DEFAULT 0.0,
                    special_leave_status TEXT NOT NULL DEFAULT 'pending',
                    special_leave_note TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (person_id, year)
                );",
            )
            .map_err(|e| format!("Fehler beim Initialisieren des Datenbankschemas: {e}"))?;

        // Safe migration for existing databases: add default_vacation_days to people if missing
        let has_default_vac: bool = {
            let mut stmt = self
                .conn
                .prepare("PRAGMA table_info(people);")
                .map_err(|e| format!("Fehler bei Schema-Prüfung: {e}"))?;
            let cols = stmt
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(|e| format!("Fehler bei Spalten-Prüfung: {e}"))?;
            let mut found = false;
            for c in cols.flatten() {
                if c == "default_vacation_days" {
                    found = true;
                    break;
                }
            }
            found
        };

        if !has_default_vac {
            self.conn
                .execute(
                    "ALTER TABLE people ADD COLUMN default_vacation_days REAL NOT NULL DEFAULT 30.0;",
                    [],
                )
                .map_err(|e| format!("Fehler bei Migration von default_vacation_days: {e}"))?;
        }

        // Safe migration for existing databases: add day_fraction (0.5 / 1.0) to entries if missing
        let has_day_fraction: bool = {
            let mut stmt = self
                .conn
                .prepare("PRAGMA table_info(entries);")
                .map_err(|e| format!("Fehler bei Schema-Prüfung (entries): {e}"))?;
            let cols = stmt
                .query_map([], |row| row.get::<_, String>(1))
                .map_err(|e| format!("Fehler bei Spalten-Prüfung (entries): {e}"))?;
            let mut found = false;
            for c in cols.flatten() {
                if c == "day_fraction" {
                    found = true;
                    break;
                }
            }
            found
        };

        if !has_day_fraction {
            self.conn
                .execute(
                    "ALTER TABLE entries ADD COLUMN day_fraction REAL NOT NULL DEFAULT 1.0;",
                    [],
                )
                .map_err(|e| format!("Fehler bei Migration von day_fraction: {e}"))?;
        }

        Ok(())
    }

    fn seed_defaults(&mut self) -> Result<(), String> {
        let already_seeded: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'seeded_defaults'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Fehler beim Lesen der Einstellungen: {e}"))?;

        if already_seeded.is_none() {
            let cat_count: i64 = self
                .conn
                .query_row("SELECT COUNT(*) FROM categories", [], |r| r.get(0))
                .unwrap_or(0);

            let tx = self
                .conn
                .transaction()
                .map_err(|e| format!("Transaktionsfehler: {e}"))?;

            if cat_count == 0 {
                let defaults = [
                    ("Arbeit", "A", "#3B82F6", 0),
                    ("Urlaub", "U", "#10B981", 1),
                    ("Krank", "K", "#EF4444", 2),
                    ("Sonderurlaub", "SU", "#8B5CF6", 3),
                    ("Frei / Ausgleich", "F", "#F59E0B", 4),
                    ("Homeoffice", "HO", "#06B6D4", 5),
                ];
                for (name, code, color, order) in defaults {
                    tx.execute(
                        "INSERT INTO categories (name, short_code, color, sort_order) VALUES (?1, ?2, ?3, ?4)",
                        params![name, code, color, order],
                    )
                    .map_err(|e| format!("Fehler beim Anlegen der Standardkategorien: {e}"))?;
                }
            }

            tx.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES ('federal_state', 'BY')",
                [],
            )
            .map_err(|e| format!("Fehler beim Speichern des Standard-Bundeslands: {e}"))?;

            tx.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES ('seeded_defaults', '1')",
                [],
            )
            .map_err(|e| format!("Fehler beim Markieren der Initialisierung: {e}"))?;

            tx.commit()
                .map_err(|e| format!("Fehler beim Abschließen der Initialisierung: {e}"))?;
        }
        Ok(())
    }

    // --- Settings ---

    pub fn get_all_settings(&self) -> Result<HashMap<String, String>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT key, value FROM settings")
            .map_err(|e| format!("Fehler beim Laden der Einstellungen: {e}"))?;
        let rows = stmt
            .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|e| format!("Fehler beim Lesen der Einstellungen: {e}"))?;

        let mut map = HashMap::new();
        for row in rows {
            let (k, v) = row.map_err(|e| format!("Einstellungsfehler: {e}"))?;
            map.insert(k, v);
        }
        Ok(map)
    }

    pub fn set_setting(&mut self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| format!("Fehler beim Speichern der Einstellung: {e}"))?;
        Ok(())
    }

    // --- People ---

    pub fn list_people(&self) -> Result<Vec<Person>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, role, is_self, default_vacation_days, sort_order, created_at
                 FROM people
                 ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|e| format!("Fehler beim Laden der Personen: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Person {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    role: row.get(2)?,
                    is_self: row.get::<_, i64>(3)? != 0,
                    default_vacation_days: row.get(4)?,
                    sort_order: row.get(5)?,
                    created_at: row.get(6)?,
                })
            })
            .map_err(|e| format!("Fehler beim Lesen der Personen: {e}"))?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| format!("Personenfehler: {e}"))?);
        }
        Ok(list)
    }

    pub fn create_person(
        &mut self,
        name: &str,
        role: &str,
        is_self: bool,
        default_vacation_days: Option<f64>,
    ) -> Result<Person, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Bitte einen Namen für die Person angeben.".to_string());
        }
        let vac_days = default_vacation_days.unwrap_or(30.0).clamp(0.0, 365.0);

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Transaktionsfehler: {e}"))?;

        if is_self {
            tx.execute("UPDATE people SET is_self = 0", [])
                .map_err(|e| format!("Fehler beim Aktualisieren von 'Ich': {e}"))?;
        }

        let next_order: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(sort_order) + 1, 0) FROM people",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        tx.execute(
            "INSERT INTO people (name, role, is_self, default_vacation_days, sort_order) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![trimmed, role.trim(), if is_self { 1 } else { 0 }, vac_days, next_order],
        )
        .map_err(|e| format!("Fehler beim Anlegen der Person: {e}"))?;

        let id = tx.last_insert_rowid();
        let person = tx
            .query_row(
                "SELECT id, name, role, is_self, default_vacation_days, sort_order, created_at FROM people WHERE id = ?1",
                params![id],
                |row| {
                    Ok(Person {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        role: row.get(2)?,
                        is_self: row.get::<_, i64>(3)? != 0,
                        default_vacation_days: row.get(4)?,
                        sort_order: row.get(5)?,
                        created_at: row.get(6)?,
                    })
                },
            )
            .map_err(|e| format!("Fehler beim Lesen der neuen Person: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Fehler beim Speichern der Person: {e}"))?;
        Ok(person)
    }

    pub fn update_person(
        &mut self,
        id: i64,
        name: &str,
        role: &str,
        is_self: bool,
        default_vacation_days: Option<f64>,
    ) -> Result<Person, String> {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("Bitte einen Namen für die Person angeben.".to_string());
        }

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Transaktionsfehler: {e}"))?;

        if is_self {
            tx.execute("UPDATE people SET is_self = 0 WHERE id != ?1", params![id])
                .map_err(|e| format!("Fehler beim Aktualisieren von 'Ich': {e}"))?;
        }

        let existing_vac: f64 = tx
            .query_row(
                "SELECT default_vacation_days FROM people WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("Fehler beim Lesen der Person: {e}"))?
            .ok_or_else(|| "Person wurde nicht gefunden.".to_string())?;

        let vac_days = default_vacation_days.unwrap_or(existing_vac).clamp(0.0, 365.0);

        tx.execute(
            "UPDATE people SET name = ?1, role = ?2, is_self = ?3, default_vacation_days = ?4 WHERE id = ?5",
            params![trimmed, role.trim(), if is_self { 1 } else { 0 }, vac_days, id],
        )
        .map_err(|e| format!("Fehler beim Aktualisieren der Person: {e}"))?;

        let person = tx
            .query_row(
                "SELECT id, name, role, is_self, default_vacation_days, sort_order, created_at FROM people WHERE id = ?1",
                params![id],
                |row| {
                    Ok(Person {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        role: row.get(2)?,
                        is_self: row.get::<_, i64>(3)? != 0,
                        default_vacation_days: row.get(4)?,
                        sort_order: row.get(5)?,
                        created_at: row.get(6)?,
                    })
                },
            )
            .map_err(|e| format!("Fehler beim Lesen der Person: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Fehler beim Speichern: {e}"))?;
        Ok(person)
    }

    pub fn set_self_person(&mut self, person_id: Option<i64>) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Transaktionsfehler: {e}"))?;
        tx.execute("UPDATE people SET is_self = 0", [])
            .map_err(|e| format!("Fehler beim Zurücksetzen von 'Ich': {e}"))?;
        if let Some(id) = person_id {
            tx.execute("UPDATE people SET is_self = 1 WHERE id = ?1", params![id])
                .map_err(|e| format!("Fehler beim Markieren als 'Ich': {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("Fehler beim Speichern: {e}"))?;
        Ok(())
    }

    pub fn delete_person(&mut self, id: i64) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM people WHERE id = ?1", params![id])
            .map_err(|e| format!("Fehler beim Löschen der Person: {e}"))?;
        Ok(())
    }

    pub fn reorder_people(&mut self, ordered_ids: &[i64]) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Transaktionsfehler: {e}"))?;
        for (idx, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE people SET sort_order = ?1 WHERE id = ?2",
                params![idx as i64, id],
            )
            .map_err(|e| format!("Fehler beim Sortieren der Personen: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("Fehler beim Speichern der Reihenfolge: {e}"))?;
        Ok(())
    }

    // --- Categories ---

    pub fn list_categories(&self) -> Result<Vec<Category>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, short_code, color, sort_order
                 FROM categories
                 ORDER BY sort_order ASC, id ASC",
            )
            .map_err(|e| format!("Fehler beim Laden der Kategorien: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(Category {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    short_code: row.get(2)?,
                    color: row.get(3)?,
                    sort_order: row.get(4)?,
                })
            })
            .map_err(|e| format!("Fehler beim Lesen der Kategorien: {e}"))?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| format!("Kategoriefehler: {e}"))?);
        }
        Ok(list)
    }

    pub fn create_category(
        &mut self,
        name: &str,
        short_code: &str,
        color: &str,
    ) -> Result<Category, String> {
        let name = name.trim();
        let short_code = short_code.trim();
        let color = color.trim();
        if name.is_empty() {
            return Err("Bitte einen Namen für die Kategorie angeben.".to_string());
        }
        if short_code.is_empty() || short_code.chars().count() > 4 {
            return Err("Das Kürzel muss zwischen 1 und 4 Zeichen lang sein.".to_string());
        }
        if !is_valid_hex_color(color) {
            return Err("Ungültiger Farbwert (erwartet #RRGGBB).".to_string());
        }

        let next_order: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order) + 1, 0) FROM categories",
                [],
                |r| r.get(0),
            )
            .unwrap_or(0);

        self.conn
            .execute(
                "INSERT INTO categories (name, short_code, color, sort_order) VALUES (?1, ?2, ?3, ?4)",
                params![name, short_code, color, next_order],
            )
            .map_err(|e| format!("Fehler beim Erstellen der Kategorie: {e}"))?;

        let id = self.conn.last_insert_rowid();
        Ok(Category {
            id,
            name: name.to_string(),
            short_code: short_code.to_string(),
            color: color.to_string(),
            sort_order: next_order,
        })
    }

    pub fn update_category(
        &mut self,
        id: i64,
        name: &str,
        short_code: &str,
        color: &str,
    ) -> Result<Category, String> {
        let name = name.trim();
        let short_code = short_code.trim();
        let color = color.trim();
        if name.is_empty() {
            return Err("Bitte einen Namen für die Kategorie angeben.".to_string());
        }
        if short_code.is_empty() || short_code.chars().count() > 4 {
            return Err("Das Kürzel muss zwischen 1 und 4 Zeichen lang sein.".to_string());
        }
        if !is_valid_hex_color(color) {
            return Err("Ungültiger Farbwert (erwartet #RRGGBB).".to_string());
        }

        let updated = self
            .conn
            .execute(
                "UPDATE categories SET name = ?1, short_code = ?2, color = ?3 WHERE id = ?4",
                params![name, short_code, color, id],
            )
            .map_err(|e| format!("Fehler beim Aktualisieren der Kategorie: {e}"))?;

        if updated == 0 {
            return Err("Kategorie wurde nicht gefunden.".to_string());
        }

        let sort_order: i64 = self
            .conn
            .query_row(
                "SELECT sort_order FROM categories WHERE id = ?1",
                params![id],
                |r| r.get(0),
            )
            .unwrap_or(0);

        Ok(Category {
            id,
            name: name.to_string(),
            short_code: short_code.to_string(),
            color: color.to_string(),
            sort_order,
        })
    }

    pub fn delete_category(&mut self, id: i64) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Transaktionsfehler: {e}"))?;

        // Clean up entries that only referenced this category and have no note
        tx.execute(
            "DELETE FROM entries WHERE category_id = ?1 AND trim(note) = ''",
            params![id],
        )
        .map_err(|e| format!("Fehler beim Bereinigen der Einträge: {e}"))?;

        // Entries that DO have a note keep their note with category_id = NULL via ON DELETE SET NULL
        tx.execute("DELETE FROM categories WHERE id = ?1", params![id])
            .map_err(|e| format!("Fehler beim Löschen der Kategorie: {e}"))?;

        tx.commit()
            .map_err(|e| format!("Fehler beim Speichern: {e}"))?;
        Ok(())
    }

    pub fn reorder_categories(&mut self, ordered_ids: &[i64]) -> Result<(), String> {
        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Transaktionsfehler: {e}"))?;
        for (idx, id) in ordered_ids.iter().enumerate() {
            tx.execute(
                "UPDATE categories SET sort_order = ?1 WHERE id = ?2",
                params![idx as i64, id],
            )
            .map_err(|e| format!("Fehler beim Sortieren der Kategorien: {e}"))?;
        }
        tx.commit()
            .map_err(|e| format!("Fehler beim Speichern der Reihenfolge: {e}"))?;
        Ok(())
    }

    // --- Entries ---

    pub fn list_entries_for_year(&self, year: i32) -> Result<Vec<Entry>, String> {
        let prefix = format!("{year:04}-%");
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, person_id, date, category_id, note, COALESCE(day_fraction, 1.0)
                 FROM entries
                 WHERE date LIKE ?1
                 ORDER BY date ASC, person_id ASC",
            )
            .map_err(|e| format!("Fehler beim Laden der Einträge: {e}"))?;

        let rows = stmt
            .query_map(params![prefix], |row| {
                Ok(Entry {
                    id: row.get(0)?,
                    person_id: row.get(1)?,
                    date: row.get(2)?,
                    category_id: row.get(3)?,
                    note: row.get(4)?,
                    day_fraction: normalize_day_fraction(row.get(5)?),
                })
            })
            .map_err(|e| format!("Fehler beim Lesen der Einträge: {e}"))?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| format!("Eintragsfehler: {e}"))?);
        }
        Ok(list)
    }

    pub fn count_all_entries(&self) -> Result<i64, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM entries", [], |r| r.get(0))
            .map_err(|e| format!("Fehler beim Zählen der Einträge: {e}"))
    }

    pub fn list_entries_in_range(
        &self,
        start_date: &str,
        end_date: &str,
    ) -> Result<Vec<Entry>, String> {
        if !is_valid_iso_date(start_date) || !is_valid_iso_date(end_date) {
            return Err("Ungültiger Datumsbereich.".to_string());
        }
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, person_id, date, category_id, note, COALESCE(day_fraction, 1.0)
                 FROM entries
                 WHERE date >= ?1 AND date <= ?2
                 ORDER BY date ASC, person_id ASC",
            )
            .map_err(|e| format!("Fehler beim Laden des Datumsbereichs: {e}"))?;

        let rows = stmt
            .query_map(params![start_date, end_date], |row| {
                Ok(Entry {
                    id: row.get(0)?,
                    person_id: row.get(1)?,
                    date: row.get(2)?,
                    category_id: row.get(3)?,
                    note: row.get(4)?,
                    day_fraction: normalize_day_fraction(row.get(5)?),
                })
            })
            .map_err(|e| format!("Fehler beim Lesen des Datumsbereichs: {e}"))?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| format!("Eintragsfehler: {e}"))?);
        }
        Ok(list)
    }

    /// Returns `(YYYY-MM-DD, YYYY-MM-DD_HH-MM-SS)` in local system time via SQLite.
    pub fn local_date_and_timestamp(&self) -> Result<(String, String), String> {
        self.conn
            .query_row(
                "SELECT strftime('%Y-%m-%d', 'now', 'localtime'),
                        strftime('%Y-%m-%d_%H-%M-%S', 'now', 'localtime')",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| format!("Zeitstempelfehler: {e}"))
    }

    /// Creates a transactionally consistent, compact single-file SQLite backup via `VACUUM INTO`.
    pub fn backup_to_file(&self, target: &Path) -> Result<(), String> {
        if target == self.path.as_path() {
            return Err("Backup-Ziel darf nicht mit der aktiven Datenbank identisch sein.".to_string());
        }
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)
                    .map_err(|e| format!("Konnte Backup-Zielordner nicht anlegen: {e}"))?;
            }
        }
        if target.exists() {
            fs::remove_file(target)
                .map_err(|e| format!("Konnte bestehende Backup-Datei nicht überschreiben: {e}"))?;
        }
        let target_str = target.to_string_lossy().to_string();
        self.conn
            .execute("VACUUM INTO ?1;", params![target_str])
            .map_err(|e| format!("Backup fehlgeschlagen: {e}"))?;
        Ok(())
    }

    pub fn set_entries_batch(&mut self, items: &[BatchEntryInput]) -> Result<Vec<Entry>, String> {
        for item in items {
            if !is_valid_iso_date(&item.date) {
                return Err(format!("Ungültiges Datumsformat: {}", item.date));
            }
        }

        let tx = self
            .conn
            .transaction()
            .map_err(|e| format!("Transaktionsfehler: {e}"))?;

        let mut updated_entries = Vec::new();

        for item in items {
            let (existing_note, existing_frac): (String, f64) = tx
                .query_row(
                    "SELECT note, COALESCE(day_fraction, 1.0) FROM entries WHERE person_id = ?1 AND date = ?2",
                    params![item.person_id, item.date],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| format!("Fehler beim Lesen bestehender Notiz: {e}"))?
                .unwrap_or_else(|| (String::new(), 1.0));

            let final_note = match &item.note {
                Some(n) => n.trim().to_string(),
                None => existing_note,
            };

            let final_fraction = match item.day_fraction {
                Some(f) => normalize_day_fraction(f),
                None => {
                    if item.category_id.is_none() {
                        1.0
                    } else {
                        normalize_day_fraction(existing_frac)
                    }
                }
            };

            if item.category_id.is_none() && final_note.is_empty() {
                tx.execute(
                    "DELETE FROM entries WHERE person_id = ?1 AND date = ?2",
                    params![item.person_id, item.date],
                )
                .map_err(|e| format!("Fehler beim Entfernen des Eintrags: {e}"))?;
            } else {
                tx.execute(
                    "INSERT INTO entries (person_id, date, category_id, note, day_fraction)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(person_id, date) DO UPDATE SET
                       category_id = excluded.category_id,
                       note = excluded.note,
                       day_fraction = excluded.day_fraction",
                    params![
                        item.person_id,
                        item.date,
                        item.category_id,
                        final_note,
                        final_fraction
                    ],
                )
                .map_err(|e| format!("Fehler beim Speichern des Eintrags: {e}"))?;

                let entry = tx
                    .query_row(
                        "SELECT id, person_id, date, category_id, note, COALESCE(day_fraction, 1.0)
                         FROM entries WHERE person_id = ?1 AND date = ?2",
                        params![item.person_id, item.date],
                        |row| {
                            Ok(Entry {
                                id: row.get(0)?,
                                person_id: row.get(1)?,
                                date: row.get(2)?,
                                category_id: row.get(3)?,
                                note: row.get(4)?,
                                day_fraction: normalize_day_fraction(row.get(5)?),
                            })
                        },
                    )
                    .map_err(|e| format!("Fehler beim Lesen des gespeicherten Eintrags: {e}"))?;
                updated_entries.push(entry);
            }
        }

        tx.commit()
            .map_err(|e| format!("Fehler beim Speichern der Änderungen: {e}"))?;
        Ok(updated_entries)
    }

    // --- Vacation Allowances ---

    pub fn list_vacation_allowances_for_year(
        &self,
        year: i32,
    ) -> Result<Vec<VacationAllowance>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT person_id, year, annual_days, carryover_days, special_leave_status, special_leave_note
                 FROM vacation_allowances
                 WHERE year = ?1
                 ORDER BY person_id ASC",
            )
            .map_err(|e| format!("Fehler beim Laden der Urlaubsansprüche: {e}"))?;

        let rows = stmt
            .query_map(params![year], |row| {
                Ok(VacationAllowance {
                    person_id: row.get(0)?,
                    year: row.get(1)?,
                    annual_days: row.get(2)?,
                    carryover_days: row.get(3)?,
                    special_leave_status: row.get(4)?,
                    special_leave_note: row.get(5)?,
                })
            })
            .map_err(|e| format!("Fehler beim Lesen der Urlaubsansprüche: {e}"))?;

        let mut list = Vec::new();
        for r in rows {
            list.push(r.map_err(|e| format!("Urlaubsanspruchsfehler: {e}"))?);
        }
        Ok(list)
    }

    pub fn upsert_vacation_allowance(
        &mut self,
        person_id: i64,
        year: i32,
        annual_days: f64,
        carryover_days: f64,
        special_leave_status: &str,
        special_leave_note: &str,
    ) -> Result<Vec<VacationAllowance>, String> {
        let status = match special_leave_status {
            "pending" | "approved" | "rejected" => special_leave_status,
            _ => "pending",
        };
        let clamped_annual = annual_days.clamp(0.0, 365.0);
        let clamped_carry = carryover_days.clamp(-365.0, 365.0);

        self.conn
            .execute(
                "INSERT INTO vacation_allowances
                   (person_id, year, annual_days, carryover_days, special_leave_status, special_leave_note)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(person_id, year) DO UPDATE SET
                   annual_days = excluded.annual_days,
                   carryover_days = excluded.carryover_days,
                   special_leave_status = excluded.special_leave_status,
                   special_leave_note = excluded.special_leave_note",
                params![
                    person_id,
                    year,
                    clamped_annual,
                    clamped_carry,
                    status,
                    special_leave_note.trim()
                ],
            )
            .map_err(|e| format!("Fehler beim Speichern des Urlaubsanspruchs: {e}"))?;

        self.list_vacation_allowances_for_year(year)
    }

    /// Computes remaining unused regular vacation days in `prev_year` for each person
    /// ONLY if `prev_year` had any entries or an explicit vacation_allowances record.
    pub fn compute_prev_year_remaining(&self, prev_year: i32) -> Result<HashMap<i64, f64>, String> {
        let people = self.list_people()?;
        let cats = self.list_categories()?;
        let prev_allowances = self.list_vacation_allowances_for_year(prev_year)?;
        let prev_entries = self.list_entries_for_year(prev_year)?;

        let vac_cat_ids: Vec<i64> = cats
            .iter()
            .filter(|c| {
                let code = c.short_code.trim().to_uppercase();
                let name = c.name.trim().to_lowercase();
                code == "U" || name == "urlaub" || (name.contains("urlaub") && !name.contains("sonder"))
            })
            .map(|c| c.id)
            .collect();

        let allowance_map: HashMap<i64, &VacationAllowance> =
            prev_allowances.iter().map(|a| (a.person_id, a)).collect();

        let mut result = HashMap::new();
        for person in people {
            let person_has_entries = prev_entries.iter().any(|e| e.person_id == person.id);
            let explicit_allowance = allowance_map.get(&person.id);
            if !person_has_entries && explicit_allowance.is_none() {
                continue;
            }
            let total_avail = match explicit_allowance {
                Some(a) => a.annual_days + a.carryover_days,
                None => person.default_vacation_days,
            };
            let used: f64 = prev_entries
                .iter()
                .filter(|e| {
                    e.person_id == person.id
                        && e.category_id.map(|cid| vac_cat_ids.contains(&cid)).unwrap_or(false)
                })
                .map(|e| normalize_day_fraction(e.day_fraction))
                .sum();
            let remaining = ((total_avail - used) * 100.0).round() / 100.0;
            result.insert(person.id, remaining);
        }

        Ok(result)
    }
}

fn normalize_day_fraction(val: f64) -> f64 {
    if (val - 0.5).abs() < 0.01 {
        0.5
    } else {
        1.0
    }
}

fn is_valid_hex_color(color: &str) -> bool {
    let bytes = color.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

fn is_valid_iso_date(date: &str) -> bool {
    let b = date.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(|c| c.is_ascii_digit())
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[8..10].iter().all(|c| c.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_db_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("dienstplan_test_{name}_{nanos}.sqlite"))
    }

    #[test]
    fn test_seed_defaults_and_single_file_journal() {
        let path = temp_db_path("seed");
        let db = Database::open(&path).expect("open db");
        let cats = db.list_categories().expect("list cats");
        assert_eq!(cats.len(), 6);
        assert_eq!(cats[0].short_code, "A");
        assert_eq!(cats[1].short_code, "U");
        let settings = db.get_all_settings().expect("settings");
        assert_eq!(settings.get("federal_state").map(String::as_str), Some("BY"));
        drop(db);
        // Verify no WAL/SHM sidecar files remain
        assert!(!PathBuf::from(format!("{}-wal", path.display())).exists());
        assert!(!PathBuf::from(format!("{}-shm", path.display())).exists());
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn test_people_unique_self_and_cascade_delete() {
        let path = temp_db_path("people");
        let mut db = Database::open(&path).expect("open db");
        let p1 = db.create_person("Anna Müller", "Leitung", true, Some(30.0)).unwrap();
        let p2 = db.create_person("Max Weber", "Team", true, None).unwrap();
        let people = db.list_people().unwrap();
        assert_eq!(people.len(), 2);
        assert_eq!(people[0].default_vacation_days, 30.0);
        // Only p2 should be is_self now
        assert!(!people.iter().find(|p| p.id == p1.id).unwrap().is_self);
        assert!(people.iter().find(|p| p.id == p2.id).unwrap().is_self);

        let cats = db.list_categories().unwrap();
        db.set_entries_batch(&[BatchEntryInput {
            person_id: p1.id,
            date: "2026-05-04".to_string(),
            category_id: Some(cats[1].id),
            note: Some("Flug gebucht".to_string()),
            day_fraction: Some(0.5),
        }])
        .unwrap();
        let initial = db.list_entries_for_year(2026).unwrap();
        assert_eq!(initial.len(), 1);
        assert_eq!(initial[0].day_fraction, 0.5);

        // Brush paint without note preserves existing note
        db.set_entries_batch(&[BatchEntryInput {
            person_id: p1.id,
            date: "2026-05-04".to_string(),
            category_id: Some(cats[0].id),
            note: None,
            day_fraction: Some(1.0),
        }])
        .unwrap();
        let entries = db.list_entries_for_year(2026).unwrap();
        assert_eq!(entries[0].category_id, Some(cats[0].id));
        assert_eq!(entries[0].note, "Flug gebucht");
        assert_eq!(entries[0].day_fraction, 1.0);

        // Deleting person cascades entries
        db.delete_person(p1.id).unwrap();
        assert_eq!(db.list_entries_for_year(2026).unwrap().len(), 0);

        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn test_category_delete_preserves_notes() {
        let path = temp_db_path("cat_del");
        let mut db = Database::open(&path).expect("open db");
        let p = db.create_person("Alex", "", true, None).unwrap();
        let custom = db.create_category("Fortbildung", "FB", "#EC4899").unwrap();

        db.set_entries_batch(&[
            BatchEntryInput {
                person_id: p.id,
                date: "2026-07-10".to_string(),
                category_id: Some(custom.id),
                note: None,
                day_fraction: None,
            },
            BatchEntryInput {
                person_id: p.id,
                date: "2026-07-11".to_string(),
                category_id: Some(custom.id),
                note: Some("Workshop in München".to_string()),
                day_fraction: None,
            },
        ])
        .unwrap();

        db.delete_category(custom.id).unwrap();
        let entries = db.list_entries_for_year(2026).unwrap();
        // Entry without note removed; entry with note preserved with category_id = None
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].date, "2026-07-11");
        assert_eq!(entries[0].category_id, None);
        assert_eq!(entries[0].note, "Workshop in München");

        drop(db);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn test_vacation_allowances_and_prev_year_carryover() {
        let path = temp_db_path("vac_allow");
        let mut db = Database::open(&path).expect("open db");
        let p = db.create_person("Alex", "Leitung", true, Some(30.0)).unwrap();
        let cats = db.list_categories().unwrap();
        let urlaub_id = cats.iter().find(|c| c.short_code == "U").unwrap().id;

        // 2025: 30 annual + 0 carryover, take 27 full days + 1 half day (27.5) -> 2.5 remaining!
        db.upsert_vacation_allowance(p.id, 2025, 30.0, 0.0, "approved", "Umzug")
            .unwrap();
        let batch_2025: Vec<BatchEntryInput> = (1..=28)
            .map(|d| BatchEntryInput {
                person_id: p.id,
                date: format!("2025-08-{d:02}"),
                category_id: Some(urlaub_id),
                note: None,
                day_fraction: Some(if d == 28 { 0.5 } else { 1.0 }),
            })
            .collect();
        db.set_entries_batch(&batch_2025).unwrap();

        let prev_rem = db.compute_prev_year_remaining(2025).unwrap();
        assert_eq!(prev_rem.get(&p.id).copied(), Some(2.5));

        // Upsert 2026 with 2 carryover days
        let list_2026 = db
            .upsert_vacation_allowance(p.id, 2026, 30.0, 2.0, "approved", "Hochzeit genehmigt")
            .unwrap();
        assert_eq!(list_2026.len(), 1);
        assert_eq!(list_2026[0].annual_days, 30.0);
        assert_eq!(list_2026[0].carryover_days, 2.0);
        assert_eq!(list_2026[0].special_leave_status, "approved");

        drop(db);
        let _ = fs::remove_file(&path);
    }
}
