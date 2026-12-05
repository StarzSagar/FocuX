# Focux

Focux is a personal, cross-platform study time tracker. This repository establishes its V1 foundation; study tracking features and application tables are intentionally not implemented yet.

## Technology stack

- Frontend: HTML5, CSS3, and vanilla JavaScript
- Backend: Python 3 and Flask
- Database: SQLite via Python's built-in `sqlite3`
- Planned synchronization: JSONBin (not implemented)
- Targets: Android/ Jio STB Termux and desktop browsers

## Project structure

```text
.
├── backend/
│   ├── app.py
│   ├── config.py
│   ├── database/
│   │   ├── connection.py
│   │   └── schema.sql
│   ├── routes/
│   └── services/
├── frontend/
│   ├── assets/
│   ├── css/
│   └── js/
├── instance/             # Local SQLite database (ignored by Git)
├── tests/
├── .env.example
├── CHANGELOG.md
├── requirements.txt
└── run.py
```

## Installation

Use Python 3.9 or newer. From the project root, create and activate a virtual environment, then install dependencies:

```sh
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# Android Termux / other POSIX shell:
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Optional: copy `.env.example` to `.env` and export its values in your shell or deployment environment. The project deliberately has no dotenv dependency; Flask does not automatically load `.env` here. Defaults are host `0.0.0.0`, port `5000`, debug disabled, and database `instance/tracker.db`. Override with `FOCUX_HOST`, `FOCUX_PORT`, `FOCUX_DEBUG`, `FOCUX_DATABASE_PATH`, or `FOCUX_SECRET_KEY` environment variables.

## Start the server

```sh
python run.py
```

The server binds to `0.0.0.0` for local network access. Open `http://127.0.0.1:5000/api/health` on the same device, or `http://<device-LAN-IP>:5000/api/health` from a device on the same network. The endpoint returns JSON confirming server availability. Frontend assets placed under `frontend/` are served by Flask at the site root.

The database file is initialized on startup. Its schema has no application tables until they are designed in TASK 002. Keep debug disabled outside local development.