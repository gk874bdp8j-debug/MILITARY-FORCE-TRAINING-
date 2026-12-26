# MILITARY FORCE MDT

## Run locally

1. Use Node.js 22.
2. Run `npm ci`.
3. Copy `.env.example` to `.env` and set a unique `SESSION_SECRET` (at least 32 characters) and `ADMIN_PASSWORD` (at least 12 characters).
4. Run `npm start`.

The SQLite database is created at `DATABASE_PATH`. Do not commit `.env` or database files.

## Deploy with Render

Connect this GitHub repository to Render and create a Blueprint from `render.yaml`. Set `ADMIN_USERNAME` and a new `ADMIN_PASSWORD` in Render's environment settings. The blueprint generates `SESSION_SECRET` and mounts a persistent disk for SQLite.

The browser application files must be placed in `public/` as `index.html`, `app.js`, and `style.css`. The API is served from `/api`; the health check is `/health`.

The repository should contain no real personnel records or operational data.
