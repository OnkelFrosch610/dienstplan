# Dienstplan (Open-Source Desktop-App für macOS, Windows & Linux)

Eine schnelle, moderne und datensparsame Dienstplan- und Urlaubsplaner-Desktop-App auf Basis von **Tauri v2**, **TypeScript + Vite** und **SQLite** – wahlweise **100 % lokal & offline (Privat)** oder als gemeinsamer **Team-/Firmen-Dienstplan über Cloudflare Workers & D1 (Betrieblich)**.

---

## Download (Windows, macOS & Linux)

Fertige Installationspakete stehen unter **[Releases](../../releases)** zum kostenlosen Download bereit:

| Betriebssystem | Empfohlene Datei |
| :--- | :--- |
| **Windows (64-Bit)** | `Dienstplan_*_x64-setup.exe` oder `Dienstplan_*_x64_en-US.msi` |
| **macOS (Apple Silicon M1–M4)** | `Dienstplan_*_aarch64.dmg` |
| **macOS (Intel)** | `Dienstplan_*_x64.dmg` |
| **Linux (universell)** | `Dienstplan_*.AppImage` |
| **Linux (Debian / Ubuntu)** | `Dienstplan_*.deb` |
| **Linux (Fedora / openSUSE)** | `Dienstplan_*.rpm` |

> **Hinweis zu unsignierten Open-Source-Builds:**
> - **macOS:** Beim ersten Start ggf. Rechtsklick auf `Dienstplan.app` → **Öffnen** (oder im Terminal `xattr -cr /Applications/Dienstplan.app`).
> - **Windows:** Bei der SmartScreen-Meldung auf **Weitere Informationen → Trotzdem ausführen** klicken.

---

## Funktionen im Überblick

- **Hybrid-Modus (Privat & Betrieblich):**
  - **Privat (100 % offline):** Lokale Einzeldatei-SQLite-Datenbank mit frei wählbarem Speicherort (z. B. iCloud Drive, OneDrive, Nextcloud, NAS) sowie automatischen Tages-Backups (rotierend, letzte 7 Tage) + 1-Klick-Backup & Wiederherstellung.
  - **Betrieblich (Cloud-Modus):** Optionales, selbst hostbares **Cloudflare Workers + D1 (EU)** Backend mit Benutzername + Passwort, Admin-Benutzerverwaltung und pro Mitarbeiter einstellbaren Rechten (z. B. *Nur eigener Plan* oder *Team lesend mit automatischer DSGVO-Maskierung sensibler Kategorien wie „Krank“ als neutrales „Abwesend“*).
- **Natives Design (Light & Dark Mode):** Passt sich automatisch dem Systemdesign an (oder manuell umschaltbar) inkl. Tastenkürzeln (`⌘/Strg+Z` Rückgängig, `⇧⌘/Strg+Z` Wiederholen, `⌘/Strg+P` PDF/Drucken, `⌘/Strg+E` `.ics`-Export, `⌘/Strg+,` Einstellungen, `1–9` Statuswahl, `0` Leeren).
- **Kalenderwochen (`KW 1–53`), Feiertage & Schulferien (alle 16 deutschen Bundesländer):**
  - Automatische Offline-Berechnung aller gesetzlichen Feiertage (`date-holidays`, rot markiert).
  - Offizielle KMK-**Schulferien (2024–2030)** für alle 16 Bundesländer komplett offline (Bernstein/Gold markiert) – direkt im Kalender, in der Jahresübersicht und optional als Filter im Serien-/KW-Planer.
- **Schnelle Eingabe, „Nur Werktage“ & Serien-/KW-Planer:**
  - Klicken, Ziehen über ganze Wochen und `Shift + Klick` für Bereiche; optionaler **Nur Werktage**-Schalter überspringt Wochenenden, Feiertage und betriebliche Feiertage (`BFT`).
  - **Serien- & Kalenderwochen-Planer** (z. B. für Berufsschule): unterstützt Wechselwochen (A/B), jede Woche gleich oder rein manuelles Anklicken pro einzelner Kalenderwoche – inklusive optionalem Auslassen von Feiertagen und Schulferien.
- **Urlaubskonto (`U` vs. `GU`), Block-Bestätigung & Brückentags-Finder:**
  - Live-Urlaubskonto mit Jahresanspruch, Vorjahresübertrag, zweistufiger Trennung von festem `Urlaub (U)` und `Geplantem Urlaub (GU)`, 1-Klick-Bestätigung ganzer `GU`-Blöcke im Rechtsklick-Popover, Sonderurlaub-Genehmigungsstatus sowie automatischem **Brückentags-Finder** mit 1-Klick-Einplanung.
- **DIN-A4-Querformat PDF-Export, Druck & Kalender-Export (`.ics`):**
  - Vektor-PDF im DIN-A4-Querformat (`@page { size: A4 landscape; }`) für Einzelmonat oder Jahresübersicht („Nur Ich“ oder Team).
  - RFC-5545-konformer `.ics`-Export für Apple Kalender, Outlook, Google Calendar & Thunderbird.
- **Automatische 1-Klick-Updates (ab v1.1.0):**
  - Prüft beim Start leise auf neue signierte GitHub-Releases (Windows, macOS & Linux) und installiert Updates per Klick direkt in der App – ohne Datenverlust und komplett offline-kompatibel.

---

## Selbst bauen (Entwicklung)

### Voraussetzungen
- **Node.js 22+** & npm
- **Rust & Cargo** (https://rustup.rs)
- **Systemabhängigkeiten (nur Linux):**
  ```bash
  sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
  ```

### Starten, Testen & Bauen

```bash
git clone https://github.com/OnkelFrosch610/dienstplan.git
cd dienstplan

# 1. Abhängigkeiten installieren
npm install

# 2. Entwicklungsmodus starten
npm run tauri dev

# 3. Alle Tests ausführen (Frontend, Backend & Rust/SQLite)
npm test
cargo test --manifest-path src-tauri/Cargo.toml

# 4. Produktions-Installer für das aktuelle Betriebssystem bauen
npm run tauri build
```

---

## Eigenes Cloudflare-Backend (Free Tier) für den betrieblichen Modus

Im Ordner `backend/` liegt der fertige **Cloudflare Worker + D1 (SQLite)** Server (läuft im kostenlosen Cloudflare-Free-Tarif ohne automatisches Pausieren):

```bash
cd backend
npm install

# 1. Einmalig bei Cloudflare anmelden
npx cf auth login

# 2. EU-D1-Datenbank anlegen und Schema einspielen
npx cf d1 create --name dienstplan-cloud-db --jurisdiction eu
# (Ausgegebene Datenbank-UUID kopieren)
npx cf d1 migrations apply <DEINE-D1-UUID> --dir ./migrations

# 3. Worker deployen
CLOUDFLARE_D1_ID=<DEINE-D1-UUID> npx cf deploy
```

Trage anschließend die ausgegebene `https://dienstplan-api.<deine-subdomain>.workers.dev`-Adresse in der App unter **Betrieblich → Server-Adresse ändern** ein und richte direkt in der App dein erstes Admin-Konto ein.

---

## Lizenz

Veröffentlicht unter der **MIT-Lizenz** – siehe [LICENSE](./LICENSE).
