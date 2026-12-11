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
  - **Betrieblich (Cloud- & Self-Hosted-Modus mit 3-Rollen-RBAC & DSGVO ab v1.5.0):** Optionales **Cloudflare Workers + D1 (EU)** oder **Docker**-Backend mit **Teams** (`teams`), sicherer PBKDF2-Passwort-Verschlüsselung, signierten Session-Tokens und streng serverseitig durchgesetztem Rollenmodell:
    - **`admin` (Administrator):** Vollzugriff auf alle Teams, Benutzer, Dienstpläne (inkl. Krankheitstage), globale Einstellungen, Audit-Log sowie DSGVO-Löschung/Anonymisierung & Aufbewahrungsfristen.
    - **`teamlead` (Teamleitung):** Sieht und verwaltet alle Dienstpläne, Urlaubsanträge und Krankheitstage ausschließlich für Mitglieder des eigenen Teams.
    - **`user` (Mitarbeiter):** Strenge Datenminimierung (Art. 5 DSGVO) – sieht und exportiert ausschließlich eigene Einträge (keine Namen, Status oder Krankheitstage anderer Kollegen).
  - **DSGVO-Betroffenenrechte & Schutz von Gesundheitsdaten (Art. 5, 9, 15, 17, 20 DSGVO):** Selbstbedienungs-Datenexport (JSON & CSV) im Profil, Recht auf Vergessenwerden (vollständiges Löschen oder Anonymisieren ausgeschiedener Mitarbeiter), konfigurierbare automatische Aufbewahrungsfrist, anpassbarer Datenschutzhinweis im Login & Profil sowie Admin-Audit-Log ohne medizinische Details.
- **Natives & voll-responsives Design (Light & Dark Mode):** Passt sich automatisch dem Systemdesign und jeder Bildschirm- oder Fenstergröße an – vom kleinen Split-Fenster (kompakte Icon-Leiste) bis zu 1440p/4K-Monitoren (3-Spalten-Übersicht für Feiertage, Schulferien & Brückentage) inkl. Tastenkürzeln (`⌘/Strg+K` Schnellsuche, `⌘/Strg+Z` Rückgängig, `⇧⌘/Strg+Z` Wiederholen, `⌘/Strg+P` PDF/Drucken, `⌘/Strg+E` `.ics`-Export, `⌘/Strg+,` Einstellungen, `1–9` Statuswahl, `0` Leeren).
- **Kalenderwochen (`KW 1–53`), Feiertage & Schulferien (alle 16 deutschen Bundesländer):**
  - Automatische Offline-Berechnung aller gesetzlichen Feiertage (`date-holidays`, rot markiert).
  - Offizielle KMK-**Schulferien (2024–2030)** für alle 16 Bundesländer komplett offline (Bernstein/Gold markiert) – direkt im Kalender, in der Jahresübersicht und optional als Filter im Serien-/KW-Planer.
- **Schnelle Eingabe, Halbe Tage (`0,5`), „Nur Werktage“ & Serien-/KW-Planer:**
  - Klicken, Ziehen über ganze Wochen und `Shift + Klick` für Bereiche; optionaler **½ Halber Tag**-Schalter (ideal für Heiligabend, Silvester oder halbe Urlaubstage mit automatischer `0,5`-Berechnung in Urlaubskonto, Statistik & PDF) sowie **Nur Werktage**-Schalter (überspringt Wochenenden, Feiertage und `BFT`).
  - **Serien- & Kalenderwochen-Planer** (z. B. für Berufsschule): unterstützt Wechselwochen (A/B), jede Woche gleich oder rein manuelles Anklicken pro einzelner Kalenderwoche – inklusive optionalem Auslassen von Feiertagen und Schulferien.
- **Urlaubskonto (`U` vs. `GU`), Nächster Urlaub, Jahresnotizen & Brückentags-Finder:**
  - Live-Urlaubskonto mit Jahresanspruch, Vorjahresübertrag, zweistufiger Trennung von festem `Urlaub (U)` und `Geplantem Urlaub (GU)`, 1-Klick-Bestätigung ganzer `GU`-Blöcke im Rechtsklick-Popover, Sonderurlaub-Genehmigungsstatus, Countdown zum nächsten Urlaub, klickbarer Jahresnotizen-Liste sowie automatischem **Brückentags-Finder** mit 1-Klick-Einplanung.
- **Globale Schnellsuche (`⌘K` / `Strg+K`):** Findet offline in Echtzeit Tagesnotizen, gesetzliche Feiertage, Schulferien, Personen und Einträge und springt direkt in den passenden Monat.
- **Urlaubsantrags-Workflow, Besetzungsleiste & Audit-Log (ab v1.4.0):**
  - **Urlaubsanträge:** Mitarbeiter beantragen Urlaub oder Sonderurlaub (automatisch als `GU` vorgemerkt) → Admins sehen offene Anträge mit Zähler-Badge und genehmigen (`GU` → `U`) oder lehnen mit Kommentar per Klick ab.
  - **Besetzungs- & Abwesenheitsleiste:** Zeigt in der Monatsansicht pro Werktag an, wie viele Personen anwesend sind – mit farblicher Warnung bei Unterbesetzung (< 50 %).
  - **Änderungshistorie (Audit-Log):** Admins sehen nachvollziehbar, wer wann welchen Eintrag, Antrag oder Benutzer geändert hat.
- **Handy- & Tablet-Web-App (PWA für iPhone, iPad & Android):**
  - Der Firmen-Server (sowohl Cloudflare Workers als auch der Docker-Server) liefert die komplette App direkt als installierbare Web-App (PWA) aus – optimiert für **Smartphones** (Bottom-Tab-Bar, Touch-Swipe, Long-Press für Notizen) und **Tablets** (iPad / Android-Tablet im Hoch- & Querformat). Einfach die Server-URL im mobilen Browser öffnen und auf **„Zum Home-Bildschirm hinzufügen“** tippen!
- **DIN-A4-Querformat PDF-Export, Druck & Kalender-Export (`.ics`):**
  - Vektor-PDF im DIN-A4-Querformat (`@page { size: A4 landscape; }`) für Einzelmonat oder Jahresübersicht („Nur Ich“ oder Team) – inklusive Feiertagen **und** Schulferien passend zum Bundesland.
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

## Eigenen Firmen-Server einrichten (Betrieblicher Modus)

Jeder Betrieb betreibt seine **eigene, komplett getrennte Datenbank** mit voller Datenhoheit (DSGVO). Du hast die freie Wahl zwischen **Cloudflare (kostenlos in der Cloud)** und **Docker (im eigenen Büro / NAS / Raspberry Pi)** – bei beiden Varianten legt der Server alle Tabellen beim ersten Start vollautomatisch an.

### Option A: 1-Klick-Deploy auf Cloudflare (Free Tier, $0 / Monat)

Ideal, wenn du keinen eigenen Server betreiben möchtest. Cloudflare legt automatisch deinen eigenen Worker und deine eigene EU-SQLite-Datenbank (D1) auf deinem kostenlosen Cloudflare-Account an:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/OnkelFrosch610/dienstplan/tree/main/backend)

1. Klicke auf **Deploy to Cloudflare** und melde dich bei deinem kostenlosen Cloudflare-Account an.
2. Nach ca. 1 Minute zeigt Cloudflare deine persönliche Server-URL an (z. B. `https://dienstplan-api.<dein-betrieb>.workers.dev`).
3. Trage diese URL in der Dienstplan-App unter **Betrieblich → Server-Adresse ändern** ein – beim allerersten Verbinden werden alle Tabellen automatisch angelegt und du kannst direkt dein erstes Admin-Konto erstellen.

*(Alternativ per Terminal im Ordner `backend/`: `npm install && npx cf auth login && npx cf deploy`.)*

---

### Option B: Self-Hosting mit Docker (Eigener Server, Synology NAS, Raspberry Pi)

Ideal, wenn die Daten das eigene Firmennetzwerk oder VPN gar nicht verlassen sollen. Das fertige Multi-Arch-Image (`linux/amd64` & `linux/arm64`) nutzt dieselbe Backend-Logik mit einer persistenten SQLite-Datenbank im Volume `/data`:

```bash
# docker-compose.yml herunterladen und starten
curl -O https://raw.githubusercontent.com/OnkelFrosch610/dienstplan/main/docker-compose.yml
docker compose up -d
```

Oder als einzelner Befehl ohne Compose:

```bash
docker run -d \
  --name dienstplan-server \
  --restart unless-stopped \
  -p 8787:8787 \
  -v dienstplan-data:/data \
  ghcr.io/onkelfrosch610/dienstplan-server:latest
```

Danach ist dein Firmen-Server sofort erreichbar unter `http://<SERVER-IP>:8787` (bzw. per Reverse Proxy wie Caddy, Traefik oder Nginx unter `https://dienstplan.deine-firma.de`). Trage die Adresse in der App unter **Betrieblich** ein und richte dein erstes Admin-Konto ein.

---

## Lizenz

Veröffentlicht unter der **MIT-Lizenz** – siehe [LICENSE](./LICENSE).
