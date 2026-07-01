# AttendPro — College Teacher's Attendance Dashboard

A modern, fully client-side dashboard for managing student attendance. Built
with **semantic HTML5**, **vanilla CSS3** (custom properties, Grid, Flexbox) and
**vanilla TypeScript** — no frameworks, no backend. Everything persists in the
browser via `localStorage`, so it deploys as-is to any static host (GitHub
Pages, Vercel, Netlify).

![Stack](https://img.shields.io/badge/stack-HTML%20%2B%20CSS%20%2B%20TypeScript-4f46e5)

## Features

- **Dashboard Overview** — KPI cards (session attendance %, present/absent
  counts, at-risk students), a live attendance-trend line chart, a today's
  distribution doughnut, and an at-risk watchlist.
- **Attendance Marker** (the core) — course / date / class-slot selectors, a
  polished roster with 3-state toggles (Present · Late · Absent), inline
  remarks, bulk actions (Mark All Present/Absent, Reset), live search and
  status filter tabs. Stats update instantly as you mark.
- **Student Roster** — sortable table with per-student overall attendance rate
  and an At-Risk / On-Track badge.
- **Analytics & Reports** — monthly trend, all-time status breakdown, and a
  clickable **historical log**; selecting a past session loads it into the
  marker for retroactive editing.
- **Export to CSV** — one click downloads the current session's sheet.
- **Light / Dark mode**, fully responsive (desktop → tablet → mobile drawer),
  and a **Settings** page (profile, at-risk threshold, data reset).

## Data model

Strongly-typed throughout (`src/types.ts`): `Student`, `AttendanceRecord`,
`AttendanceStatus`, `Course`, `SessionRecord`, `PersistedState`. On first run
the app seeds **3 courses** (Intro to CS, Data Structures, Advanced Web Dev),
each with 16–20 students, plus ~30 days of historical attendance so the charts
and at-risk metrics are meaningful immediately.

## Project structure

```
index.html        # App shell + CDN <script> tags (Chart.js, Lucide)
style.css         # All styling (themable via CSS custom properties)
src/
  types.ts        # Domain interfaces / unions
  data.ts         # Mock-data generation + localStorage persistence layer
  app.ts          # App controller: state, render functions, charts, CSV
dist/             # Compiled JS (what index.html actually loads)
tsconfig.json
```

## Run locally

The compiled `dist/` is committed, so you can serve the folder directly:

```bash
# any static server works
python3 -m http.server 8080
# then open http://localhost:8080
```

## Develop (recompile TypeScript)

```bash
npm install -g typescript   # or: npx tsc
tsc            # one-off build -> dist/
tsc --watch    # rebuild on save
```

`index.html` loads `dist/app.js` as an ES module, so no bundler is required.

## Notes

- Chart.js and Lucide icons load from a CDN; if the CDN is blocked the app still
  works — charts show a graceful fallback and icons are simply omitted.
- All state lives under the `teacher-dashboard-state` localStorage key. Use
  **Settings → Reset All Data** to restore the demo dataset.
