# Changelog

## TASK 008 — Statistics page frontend

- Added a responsive, separate Statistics page with today's study-time hero, weekly graph, monthly calendar, day details, and custom range results.
- Added shared dashboard/statistics navigation with active-page indication.
- Integrated the five statistics routes through the shared API client; added request ordering guards, loading/error/retry states, future-day treatment, and local input validation.
- Applied exact 3/5/8-hour colour bands and restrained 5–8-hour sparkles and current-day-only 8-hour energy effects, respecting reduced-motion settings.
- Added frontend tests for endpoint URLs, week/month navigation and calendars, duration thresholds, future-day and animation rules, validation, and response metadata.
- Documented the Statistics page and frontend verification steps in README.

## TASK 007 — Historical statistics backend

- Added daily, Monday-to-Sunday weekly, calendar-month, and inclusive custom-range statistics endpoints.
- Aggregate recorded UTC session segments with Asia/Kolkata calendar-day clipping; paused gaps are excluded and boundary-crossing sessions are split across reporting dates.
- Added explicit counts for sessions without segment history instead of inventing historical durations or dates.
- Added isolated database tests for date ranges, midnight/week/month boundaries, future/empty days, paused gaps, validation, and legacy sessions.
- Documented statistics endpoints, timezone calculations, and the historical data limitation in the README.

## V1 — Initial development

- Established the Flask application factory and health-check API.
- Added environment-driven configuration and a reusable SQLite connection with foreign keys enabled.
- Added an intentionally empty schema foundation for future database design.
- Added project documentation and repository ignore rules.