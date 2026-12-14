# Focux

Focux is a personal, cross-platform study time tracker with a local Flask/SQLite backend, stopwatch, daily checklist, dashboard, and historical statistics.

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

# To Start as debug mode, edit this env to true,
``` $env:FOCUX_DEBUG = "false" ```

Optional: copy `.env.example` to `.env` and export its values in your shell or deployment environment. The project deliberately has no dotenv dependency; Flask does not automatically load `.env` here. Defaults are host `0.0.0.0`, port `5000`, debug disabled, and database `instance/tracker.db`. Override with `FOCUX_HOST`, `FOCUX_PORT`, `FOCUX_DEBUG`, `FOCUX_DATABASE_PATH`, or `FOCUX_SECRET_KEY` environment variables.

## Start the server

```sh
python run.py
```

The server binds to `0.0.0.0` for local network access. Open `http://127.0.0.1:5000/api/health` on the same device, or `http://<device-LAN-IP>:5000/api/health` from a device on the same network. The endpoint returns JSON confirming server availability. Frontend assets placed under `frontend/` are served by Flask at the site root.

The database file and migrations are initialized on startup. Keep debug disabled outside local development.

## Historical statistics API

Statistics are computed from recorded rows in `study_session_segments`; paused gaps are never counted. Segment timestamps remain UTC, and reporting dates are interpreted in the configured `Asia/Kolkata` timezone. Segment intervals are clipped to timezone-aware local midnight boundaries and split across reporting dates, including week and month edges.

All endpoints return `{"success": true, "statistics": {...}}` on success and `{"success": false, "error": "..."}` with HTTP 400 for invalid parameters. `total_seconds` and daily breakdowns use clipped time inside the selected dates. Completed-session count, average completed-session duration, and longest completed session use each complete recorded session total for completed sessions that contribute any segment time to the selected period. `contributing_session_count` reports unique sessions with any time in the period, whether currently open or completed:

| Method and path | Description |
| --- | --- |
| `GET /api/statistics/today` | Statistics for the current Asia/Kolkata date. |
| `GET /api/statistics/day?date=YYYY-MM-DD` | One reporting date. |
| `GET /api/statistics/week?date=YYYY-MM-DD` | Monday-to-Sunday week containing the requested date. |
| `GET /api/statistics/month?year=2026&month=12` | Calendar month and month-clipped weekly breakdown. |
| `GET /api/statistics/range?start_date=YYYY-MM-DD&end_date=YYYY-MM-DD` | Inclusive custom date range. |

Responses use ISO `start_date`/`end_date` values, integer seconds and `daily_breakdown` arrays of `{ "date": "YYYY-MM-DD", "total_seconds": 0 }`. Weekly and monthly results include a `best_study_day`; monthly `weekly_breakdown` buckets run Monday through Sunday, clipped at month boundaries. Future day portions are zeroed using the current UTC instant.

**Historical-data limitation:** sessions without any recorded segment rows cannot be assigned accurate study time or reporting dates. They are excluded from duration/session metrics and counted in `historical_data.unattributed_legacy_sessions_count`; their records are not modified or backfilled.

The legacy count is the number of segment-free sessions whose `started_at` falls within the requested UTC window and no later than the current instant. Since those old rows have no reliable interval boundaries, the count cannot indicate which portion of the requested period they may have affected.

## Statistics page

Open `http://127.0.0.1:5000/statistics.html` while the Flask server is running, or select **Statistics** in the shared navigation. The page shows today's total, Monday-to-Sunday weekly bars with an adaptive hour axis, and a month section with summary metrics, a navigable daily bar graph and the existing calendar. The monthly graph uses the backend's daily breakdown, with one selectable bar for each day; on narrow screens, scroll horizontally while the hour axis stays visible. Selecting a graph or calendar date opens its statistics and historical sessions. The page also shows custom inclusive date-range totals. Its contribution heatmap defaults to three inclusive calendar months ending in the current Asia/Kolkata reporting month; choose 1–12 months to change the window. Each weekday-aligned square represents one actual backend reporting date; future dates are patterned separately from completed zero-study dates. Green/cyan intensity maps respectively to 0, 1, 2–3, 4–6, 7–9, 10–12 and >12 hours. Hover or select a date for its exact duration and completed-session count. The heatmap uses one `/api/statistics/range` request per selection, and selecting a day uses `/api/statistics/day` for detail.

When Flask debug mode is enabled (`FOCUX_DEBUG=true`), a **Heatmap Preview** appears with temporary sample intensities and a sample month. It is frontend-only, labelled SAMPLE / DEMO, and never sends sample values to statistics APIs or writes them to SQLite. With debug disabled or if the config request fails, it remains hidden. Existing bar colour bands are `<3h`, `3–<5h`, `5–<8h`, and `8h+`; the restrained 8-hour energy animation remains eligible only on today's weekly/monthly bar, and reduced-motion preferences disable animations.

## Frontend checks

With Node.js installed, run `node --test frontend/tests/api.test.mjs frontend/tests/sessions.test.mjs frontend/tests/historical_sessions.test.mjs` for shared API helpers, statistics utilities and session UI behavior. The project does not include browser automation; manually check `http://127.0.0.1:5000/` and `/statistics.html` at desktop and mobile widths, including loading/offline/retry and date selections.