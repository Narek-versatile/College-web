/**
 * app.ts
 * -----------------------------------------------------------------------------
 * Application controller for the College Teacher's Attendance Dashboard.
 *
 * Architecture
 * ------------
 * A single `App` class owns:
 *   - persisted domain state (courses + saved sessions)   -> see data.ts
 *   - transient UI state (current course/date/period, search, filter, view)
 *
 * The UI is a set of pure-ish render functions that read state and paint the
 * DOM. Any mutation goes through a small set of methods that (1) update state,
 * (2) persist, and (3) re-render exactly the pieces that changed. There is no
 * virtual DOM and no framework — just explicit, readable render functions.
 * -----------------------------------------------------------------------------
 */
import { LESSON_PERIODS, loadState, recomputeAllRates, resetState, saveState, sessionKey, toISODate, } from './data.js';
/** Render Lucide icons if the library loaded; otherwise no-op. */
function refreshIcons() {
    try {
        if (typeof lucide !== 'undefined' && lucide)
            lucide.createIcons();
    }
    catch {
        /* icons are non-critical */
    }
}
/** True when Chart.js has finished loading from its CDN. */
function chartsReady() {
    return typeof Chart !== 'undefined';
}
const STATUS_LABELS = {
    present: 'Present',
    absent: 'Absent',
    late: 'Late',
};
const STATUS_COLORS = {
    present: '#16a34a',
    absent: '#dc2626',
    late: '#d97706',
};
class App {
    constructor() {
        // Transient UI state (not persisted).
        this.view = 'dashboard';
        this.date = toISODate(new Date());
        this.periodId = LESSON_PERIODS[0].id;
        this.search = '';
        this.filter = 'all';
        // Live Chart.js instances so we can destroy/refresh them cleanly.
        this.charts = {};
        this.state = loadState();
        this.courseId = this.state.courses[0]?.id ?? '';
        this.applyTheme(this.state.theme);
    }
    /* ---------------------------------------------------------------------- */
    /*  Derived getters                                                        */
    /* ---------------------------------------------------------------------- */
    get course() {
        return (this.state.courses.find((c) => c.id === this.courseId) ??
            this.state.courses[0]);
    }
    /** The saved session for the current selection, if any. */
    currentSession() {
        return this.state.sessions[sessionKey(this.courseId, this.date, this.periodId)];
    }
    /** Whether the current session has any saved marks yet. */
    hasMarks() {
        const s = this.currentSession();
        return !!s && Object.keys(s.entries).length > 0;
    }
    /* ---------------------------------------------------------------------- */
    /*  Mutations                                                              */
    /* ---------------------------------------------------------------------- */
    /** Ensure a SessionRecord exists for the current selection and return it. */
    ensureSession() {
        const key = sessionKey(this.courseId, this.date, this.periodId);
        let s = this.state.sessions[key];
        if (!s) {
            s = {
                courseId: this.courseId,
                date: this.date,
                periodId: this.periodId,
                entries: {},
                updatedAt: Date.now(),
            };
            this.state.sessions[key] = s;
        }
        return s;
    }
    /** Set one student's status, persist, refresh stats + that row. */
    setStatus(studentId, status) {
        const session = this.ensureSession();
        const prev = session.entries[studentId] ?? { status, remarks: '' };
        session.entries[studentId] = { ...prev, status };
        session.updatedAt = Date.now();
        this.persistAndRefresh();
    }
    /** Update a student's remarks note. */
    setRemarks(studentId, remarks) {
        const session = this.ensureSession();
        const prev = session.entries[studentId] ?? { status: 'absent', remarks: '' };
        session.entries[studentId] = { ...prev, remarks };
        session.updatedAt = Date.now();
        // Remarks don't affect stats/charts, so persist quietly without re-render.
        saveState(this.state);
    }
    /** Bulk-set every student in the current course to one status. */
    markAll(status) {
        const session = this.ensureSession();
        for (const student of this.course.students) {
            const prev = session.entries[student.id];
            session.entries[student.id] = { status, remarks: prev?.remarks ?? '' };
        }
        session.updatedAt = Date.now();
        this.persistAndRefresh();
        this.renderView(); // full re-render so every toggle reflects the change
    }
    /** Clear all marks + remarks for the current session. */
    resetSheet() {
        const key = sessionKey(this.courseId, this.date, this.periodId);
        delete this.state.sessions[key];
        this.persistAndRefresh();
        this.renderView();
    }
    /** Recompute rates, persist, and refresh KPI/analytics widgets. */
    persistAndRefresh() {
        recomputeAllRates(this.state);
        saveState(this.state);
        this.refreshLiveWidgets();
    }
    /* ---------------------------------------------------------------------- */
    /*  Theme                                                                  */
    /* ---------------------------------------------------------------------- */
    applyTheme(theme) {
        document.documentElement.setAttribute('data-theme', theme);
    }
    toggleTheme() {
        this.state.theme = this.state.theme === 'light' ? 'dark' : 'light';
        this.applyTheme(this.state.theme);
        saveState(this.state);
        this.renderSidebar();
        // Charts need re-theming (grid/text colours).
        if (this.view === 'dashboard' || this.view === 'analytics')
            this.renderView();
    }
    /* ---------------------------------------------------------------------- */
    /*  Statistics                                                             */
    /* ---------------------------------------------------------------------- */
    /** Tally of the current session's statuses across the whole roster. */
    sessionTally() {
        const tally = { present: 0, absent: 0, late: 0, unmarked: 0 };
        const session = this.currentSession();
        for (const student of this.course.students) {
            const rec = session?.entries[student.id];
            if (!rec)
                tally.unmarked++;
            else
                tally[rec.status]++;
        }
        return tally;
    }
    /** Overall attendance % for the current session (present + half-credit late). */
    sessionPercentage() {
        const t = this.sessionTally();
        const marked = t.present + t.absent + t.late;
        if (marked === 0)
            return 0;
        return Math.round(((t.present + t.late * 0.5) / marked) * 100);
    }
    /** Students below the at-risk threshold in the current course. */
    atRiskStudents() {
        return this.course.students
            .filter((s) => s.attendanceRate < this.state.teacher.atRiskThreshold)
            .sort((a, b) => a.attendanceRate - b.attendanceRate);
    }
    /* ---------------------------------------------------------------------- */
    /*  Boot                                                                   */
    /* ---------------------------------------------------------------------- */
    init() {
        this.renderSidebar();
        this.renderView();
        this.bindGlobalEvents();
    }
    bindGlobalEvents() {
        // Delegate sidebar navigation + theme toggle.
        const sidebar = document.getElementById('sidebar');
        sidebar.addEventListener('click', (e) => {
            const nav = e.target.closest('[data-view]');
            if (nav) {
                this.view = nav.dataset.view;
                this.renderSidebar();
                this.renderView();
                // Collapse the mobile drawer after navigating.
                document.body.classList.remove('sidebar-open');
                return;
            }
            if (e.target.closest('#theme-toggle')) {
                this.toggleTheme();
            }
        });
        // Mobile hamburger.
        document.getElementById('menu-toggle')?.addEventListener('click', () => {
            document.body.classList.toggle('sidebar-open');
        });
        document.getElementById('scrim')?.addEventListener('click', () => {
            document.body.classList.remove('sidebar-open');
        });
    }
    /* ---------------------------------------------------------------------- */
    /*  Sidebar                                                                */
    /* ---------------------------------------------------------------------- */
    renderSidebar() {
        const nav = [
            { view: 'dashboard', label: 'Dashboard Overview', icon: 'layout-dashboard' },
            { view: 'attendance', label: 'Attendance Marker', icon: 'clipboard-check' },
            { view: 'roster', label: 'Student Roster', icon: 'users' },
            { view: 'analytics', label: 'Analytics & Reports', icon: 'bar-chart-3' },
            { view: 'settings', label: 'Settings', icon: 'settings' },
        ];
        const t = this.state.teacher;
        const initials = t.name.split(' ').map((p) => p[0]).slice(0, 2).join('');
        const el = document.getElementById('sidebar');
        el.innerHTML = `
      <div class="brand">
        <i data-lucide="graduation-cap"></i>
        <span>AttendPro</span>
      </div>

      <div class="profile">
        <div class="avatar avatar-lg" style="--seed:5">${initials}</div>
        <div class="profile-meta">
          <strong>${escapeHtml(t.name)}</strong>
          <span>${escapeHtml(t.department)}</span>
        </div>
      </div>

      <nav class="nav">
        ${nav
            .map((n) => `
          <button class="nav-item ${this.view === n.view ? 'active' : ''}" data-view="${n.view}">
            <i data-lucide="${n.icon}"></i>
            <span>${n.label}</span>
          </button>`)
            .join('')}
      </nav>

      <button id="theme-toggle" class="theme-toggle">
        <i data-lucide="${this.state.theme === 'light' ? 'moon' : 'sun'}"></i>
        <span>${this.state.theme === 'light' ? 'Dark Mode' : 'Light Mode'}</span>
      </button>
    `;
        refreshIcons();
    }
    /* ---------------------------------------------------------------------- */
    /*  View router                                                            */
    /* ---------------------------------------------------------------------- */
    renderView() {
        // Destroy any charts from the previous view to avoid canvas leaks.
        this.destroyCharts();
        const main = document.getElementById('view');
        switch (this.view) {
            case 'dashboard':
                main.innerHTML = this.dashboardHTML();
                this.afterDashboard();
                break;
            case 'attendance':
                main.innerHTML = this.attendanceHTML();
                this.afterAttendance();
                break;
            case 'roster':
                main.innerHTML = this.rosterHTML();
                break;
            case 'analytics':
                main.innerHTML = this.analyticsHTML();
                this.afterAnalytics();
                break;
            case 'settings':
                main.innerHTML = this.settingsHTML();
                this.afterSettings();
                break;
        }
        refreshIcons();
        document.getElementById('view').scrollTo({ top: 0 });
    }
    /** Refresh only the widgets whose numbers change as marks are edited. */
    refreshLiveWidgets() {
        if (this.view === 'attendance') {
            this.updateAttendanceStats();
        }
        else if (this.view === 'dashboard') {
            // Simpler + safe: repaint the dashboard KPIs/charts.
            this.renderView();
        }
    }
    /* ====================================================================== */
    /*  DASHBOARD                                                              */
    /* ====================================================================== */
    dashboardHTML() {
        const tally = this.sessionTally();
        const pct = this.sessionPercentage();
        const atRisk = this.atRiskStudents();
        const t = this.state.teacher;
        return `
      ${this.topbarHTML('Dashboard Overview', 'A live snapshot of today’s attendance.')}

      <section class="kpi-grid">
        ${kpiCard('gauge', 'Session Attendance', `${pct}%`, `${STATUS_LABELS.present} + half-credit late`, 'blue')}
        ${kpiCard('user-check', 'Present', String(tally.present), `of ${this.course.students.length} students`, 'green')}
        ${kpiCard('user-x', 'Absent', String(tally.absent), tally.unmarked ? `${tally.unmarked} not marked yet` : 'All accounted for', 'red')}
        ${kpiCard('triangle-alert', 'At-Risk Students', String(atRisk.length), `below ${t.atRiskThreshold}% attendance`, 'amber')}
      </section>

      <section class="grid-2">
        <div class="card">
          <div class="card-head">
            <h3><i data-lucide="trending-up"></i> Attendance Trend</h3>
            <span class="muted">Last 14 sessions</span>
          </div>
          <div class="chart-wrap"><canvas id="trendChart"></canvas></div>
        </div>

        <div class="card">
          <div class="card-head">
            <h3><i data-lucide="pie-chart"></i> Today’s Distribution</h3>
            <span class="muted">${escapeHtml(this.course.name)}</span>
          </div>
          <div class="chart-wrap"><canvas id="donutChart"></canvas></div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h3><i data-lucide="triangle-alert"></i> At-Risk Watchlist</h3>
          <span class="muted">${atRisk.length} student${atRisk.length === 1 ? '' : 's'}</span>
        </div>
        ${atRisk.length === 0
            ? `<p class="empty">🎉 No at-risk students in ${escapeHtml(this.course.name)}. Great work!</p>`
            : `<div class="watchlist">
                ${atRisk
                .slice(0, 8)
                .map((s) => `
                  <div class="watch-row">
                    ${avatarHTML(s)}
                    <div class="watch-meta">
                      <strong>${escapeHtml(s.name)}</strong>
                      <span class="muted">${s.id}</span>
                    </div>
                    <div class="rate-bar" title="${s.attendanceRate}% attendance">
                      <div class="rate-fill" style="width:${s.attendanceRate}%;background:${rateColor(s.attendanceRate)}"></div>
                    </div>
                    <span class="rate-num" style="color:${rateColor(s.attendanceRate)}">${s.attendanceRate}%</span>
                  </div>`)
                .join('')}
              </div>`}
      </section>
    `;
    }
    afterDashboard() {
        this.renderTrendChart('trendChart');
        this.renderDonutChart('donutChart');
    }
    /* ====================================================================== */
    /*  ATTENDANCE MARKER                                                      */
    /* ====================================================================== */
    attendanceHTML() {
        return `
      ${this.topbarHTML('Attendance Marker', 'Select a session, then mark your roster.')}

      <section class="card selector-card">
        <div class="selector">
          <label>
            <span>Course</span>
            <select id="sel-course">
              ${this.state.courses
            .map((c) => `<option value="${c.id}" ${c.id === this.courseId ? 'selected' : ''}>${escapeHtml(c.name)} (${c.classCode})</option>`)
            .join('')}
            </select>
          </label>
          <label>
            <span>Date</span>
            <input type="date" id="sel-date" value="${this.date}" max="${toISODate(new Date())}" />
          </label>
          <label>
            <span>Class Slot</span>
            <select id="sel-period">
              ${LESSON_PERIODS.map((p) => `<option value="${p.id}" ${p.id === this.periodId ? 'selected' : ''}>${p.label}</option>`).join('')}
            </select>
          </label>
          <div class="selector-status" id="save-indicator">${this.saveIndicatorHTML()}</div>
        </div>
      </section>

      <section class="bulk-bar">
        <div class="bulk-actions">
          <button class="btn btn-green" data-bulk="present"><i data-lucide="check-check"></i> Mark All Present</button>
          <button class="btn btn-red" data-bulk="absent"><i data-lucide="x"></i> Mark All Absent</button>
          <button class="btn btn-ghost" data-bulk="reset"><i data-lucide="rotate-ccw"></i> Reset Sheet</button>
        </div>
        <button class="btn btn-primary" id="export-csv"><i data-lucide="download"></i> Export CSV</button>
      </section>

      <section class="card">
        <div class="sheet-toolbar">
          <div class="search-box">
            <i data-lucide="search"></i>
            <input type="search" id="student-search" placeholder="Search by name or ID…" value="${escapeHtml(this.search)}" />
          </div>
          <div class="filter-tabs" id="filter-tabs">
            ${['all', 'present', 'absent', 'late']
            .map((f) => `<button class="filter-tab ${this.filter === f ? 'active' : ''}" data-filter="${f}">${f === 'all' ? 'All' : STATUS_LABELS[f]}</button>`)
            .join('')}
          </div>
        </div>

        <div class="stat-strip" id="attendance-stats">${this.statStripHTML()}</div>

        <div class="roster-list" id="roster-list">${this.rosterRowsHTML()}</div>
      </section>
    `;
    }
    afterAttendance() {
        // Session selectors.
        document.getElementById('sel-course').addEventListener('change', (e) => {
            this.courseId = e.target.value;
            this.renderView();
        });
        document.getElementById('sel-date').addEventListener('change', (e) => {
            this.date = e.target.value || toISODate(new Date());
            this.renderView();
        });
        document.getElementById('sel-period').addEventListener('change', (e) => {
            this.periodId = e.target.value;
            this.renderView();
        });
        // Bulk actions.
        document.querySelectorAll('[data-bulk]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const action = btn.dataset.bulk;
                if (action === 'reset') {
                    if (this.hasMarks() && !confirm('Clear all marks for this session?'))
                        return;
                    this.resetSheet();
                }
                else {
                    this.markAll(action);
                }
            });
        });
        document.getElementById('export-csv').addEventListener('click', () => this.exportCSV());
        // Live search.
        const searchEl = document.getElementById('student-search');
        searchEl.addEventListener('input', () => {
            this.search = searchEl.value;
            this.updateRosterList();
        });
        // Filter tabs.
        document.getElementById('filter-tabs').addEventListener('click', (e) => {
            const tab = e.target.closest('[data-filter]');
            if (!tab)
                return;
            this.filter = tab.dataset.filter;
            document
                .querySelectorAll('.filter-tab')
                .forEach((t) => t.classList.toggle('active', t.dataset.filter === this.filter));
            this.updateRosterList();
        });
        this.bindRosterEvents();
    }
    /** (Re)bind the delegated events on the roster list container. */
    bindRosterEvents() {
        const list = document.getElementById('roster-list');
        if (!list)
            return;
        // Status toggles (event delegation).
        list.onclick = (e) => {
            const btn = e.target.closest('[data-status]');
            if (!btn)
                return;
            const row = btn.closest('[data-student]');
            const studentId = row.dataset.student;
            const status = btn.dataset.status;
            this.setStatus(studentId, status);
            // Update just this row's toggle group.
            row.querySelectorAll('[data-status]').forEach((b) => {
                b.classList.toggle('active', b.dataset.status === status);
            });
            row.dataset.current = status;
            // If a filter is active the row may need to disappear.
            if (this.filter !== 'all' && this.filter !== status)
                this.updateRosterList();
        };
        // Remarks inputs.
        list.oninput = (e) => {
            const input = e.target;
            if (input.matches('[data-remarks]')) {
                const row = input.closest('[data-student]');
                this.setRemarks(row.dataset.student, input.value);
            }
        };
    }
    /** Students filtered by search + status filter. */
    visibleStudents() {
        const q = this.search.trim().toLowerCase();
        const session = this.currentSession();
        return this.course.students.filter((s) => {
            if (q && !(s.name.toLowerCase().includes(q) || s.id.toLowerCase().includes(q))) {
                return false;
            }
            // Status filters match only *explicitly marked* students, so unmarked
            // students never leak into "Only Absent" just because absent is the
            // default rendering state.
            if (this.filter !== 'all') {
                const marked = session?.entries[s.id];
                if (!marked || marked.status !== this.filter)
                    return false;
            }
            return true;
        });
    }
    rosterRowsHTML() {
        const students = this.visibleStudents();
        if (students.length === 0) {
            return `<div class="empty">
        <i data-lucide="search-x"></i>
        <p>No students match your search or filter.</p>
      </div>`;
        }
        const session = this.currentSession();
        return students
            .map((s) => {
            const rec = session?.entries[s.id];
            const current = rec?.status ?? '';
            const remarks = rec?.remarks ?? '';
            return `
        <div class="roster-row" data-student="${s.id}" data-current="${current}">
          <div class="student-cell">
            ${avatarHTML(s)}
            <div class="student-meta">
              <strong>${escapeHtml(s.name)}</strong>
              <span class="muted">${s.id} · ${s.attendanceRate}% overall</span>
            </div>
          </div>
          <div class="toggle-group" role="group" aria-label="Attendance status for ${escapeHtml(s.name)}">
            <button class="toggle t-present ${current === 'present' ? 'active' : ''}" data-status="present" title="Present">
              <i data-lucide="check"></i><span>Present</span>
            </button>
            <button class="toggle t-late ${current === 'late' ? 'active' : ''}" data-status="late" title="Late">
              <i data-lucide="clock"></i><span>Late</span>
            </button>
            <button class="toggle t-absent ${current === 'absent' ? 'active' : ''}" data-status="absent" title="Absent">
              <i data-lucide="x"></i><span>Absent</span>
            </button>
          </div>
          <input class="remarks" data-remarks type="text" placeholder="Add a remark…" value="${escapeHtml(remarks)}" />
        </div>`;
        })
            .join('');
    }
    /** Repaint just the roster list (search/filter changes). */
    updateRosterList() {
        const list = document.getElementById('roster-list');
        if (!list)
            return;
        list.innerHTML = this.rosterRowsHTML();
        refreshIcons();
        this.bindRosterEvents();
    }
    statStripHTML() {
        const t = this.sessionTally();
        const total = this.course.students.length;
        return `
      <span class="chip chip-green"><i data-lucide="user-check"></i> ${t.present} Present</span>
      <span class="chip chip-amber"><i data-lucide="clock"></i> ${t.late} Late</span>
      <span class="chip chip-red"><i data-lucide="user-x"></i> ${t.absent} Absent</span>
      <span class="chip chip-slate"><i data-lucide="minus"></i> ${t.unmarked} Unmarked</span>
      <span class="chip chip-blue"><i data-lucide="percent"></i> ${this.sessionPercentage()}% Attendance</span>
      <span class="chip chip-slate strip-total"><i data-lucide="users"></i> ${total} Total</span>
    `;
    }
    saveIndicatorHTML() {
        if (this.hasMarks()) {
            return `<i data-lucide="cloud-check"></i> Saved locally`;
        }
        return `<i data-lucide="circle-dashed"></i> No marks yet`;
    }
    /** Refresh the stat strip + save indicator without repainting rows. */
    updateAttendanceStats() {
        const strip = document.getElementById('attendance-stats');
        if (strip)
            strip.innerHTML = this.statStripHTML();
        const indicator = document.getElementById('save-indicator');
        if (indicator)
            indicator.innerHTML = this.saveIndicatorHTML();
        refreshIcons();
    }
    /* ====================================================================== */
    /*  STUDENT ROSTER                                                         */
    /* ====================================================================== */
    rosterHTML() {
        const rows = this.course.students
            .slice()
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((s) => `
      <tr>
        <td class="student-cell">
          ${avatarHTML(s)}
          <div class="student-meta"><strong>${escapeHtml(s.name)}</strong></div>
        </td>
        <td class="mono">${s.id}</td>
        <td class="muted">${escapeHtml(s.email)}</td>
        <td>
          <div class="rate-bar">
            <div class="rate-fill" style="width:${s.attendanceRate}%;background:${rateColor(s.attendanceRate)}"></div>
          </div>
        </td>
        <td class="rate-num" style="color:${rateColor(s.attendanceRate)}">${s.attendanceRate}%</td>
        <td>${s.attendanceRate < this.state.teacher.atRiskThreshold
            ? '<span class="badge badge-red">At Risk</span>'
            : '<span class="badge badge-green">On Track</span>'}</td>
      </tr>`)
            .join('');
        return `
      ${this.topbarHTML('Student Roster', 'Everyone enrolled in the selected course.')}
      <section class="card selector-card">
        <div class="selector">
          <label>
            <span>Course</span>
            <select id="roster-course">
              ${this.state.courses
            .map((c) => `<option value="${c.id}" ${c.id === this.courseId ? 'selected' : ''}>${escapeHtml(c.name)} (${c.classCode})</option>`)
            .join('')}
            </select>
          </label>
          <div class="selector-status"><i data-lucide="users"></i> ${this.course.students.length} students enrolled</div>
        </div>
      </section>
      <section class="card">
        <div class="table-wrap">
          <table class="roster-table">
            <thead>
              <tr>
                <th>Student</th><th>ID</th><th>Email</th><th>Attendance</th><th>Rate</th><th>Status</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </section>
    `;
    }
    /* ====================================================================== */
    /*  ANALYTICS & REPORTS                                                    */
    /* ====================================================================== */
    analyticsHTML() {
        const log = this.historyForCourse();
        return `
      ${this.topbarHTML('Analytics & Reports', 'Trends, distributions and a searchable history log.')}

      <section class="card selector-card">
        <div class="selector">
          <label>
            <span>Course</span>
            <select id="analytics-course">
              ${this.state.courses
            .map((c) => `<option value="${c.id}" ${c.id === this.courseId ? 'selected' : ''}>${escapeHtml(c.name)} (${c.classCode})</option>`)
            .join('')}
            </select>
          </label>
        </div>
      </section>

      <section class="grid-2">
        <div class="card">
          <div class="card-head"><h3><i data-lucide="trending-up"></i> Monthly Trend</h3><span class="muted">Attendance % per session</span></div>
          <div class="chart-wrap chart-tall"><canvas id="trendChartBig"></canvas></div>
        </div>
        <div class="card">
          <div class="card-head"><h3><i data-lucide="chart-column"></i> Status Breakdown</h3><span class="muted">All recorded sessions</span></div>
          <div class="chart-wrap chart-tall"><canvas id="breakdownChart"></canvas></div>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <h3><i data-lucide="history"></i> Historical Log</h3>
          <span class="muted">${log.length} recorded session${log.length === 1 ? '' : 's'} · click to edit</span>
        </div>
        ${log.length === 0
            ? '<p class="empty">No sessions recorded yet for this course.</p>'
            : `<div class="table-wrap">
              <table class="log-table">
                <thead><tr><th>Date</th><th>Slot</th><th>Present</th><th>Late</th><th>Absent</th><th>Rate</th><th></th></tr></thead>
                <tbody>
                  ${log
                .map((row) => {
                const marked = row.present + row.late + row.absent;
                const rate = marked ? Math.round(((row.present + row.late * 0.5) / marked) * 100) : 0;
                return `<tr>
                        <td>${formatDate(row.date)}</td>
                        <td>${escapeHtml(row.periodLabel)}</td>
                        <td><span class="pill pill-green">${row.present}</span></td>
                        <td><span class="pill pill-amber">${row.late}</span></td>
                        <td><span class="pill pill-red">${row.absent}</span></td>
                        <td class="rate-num" style="color:${rateColor(rate)}">${rate}%</td>
                        <td><button class="btn btn-ghost btn-sm" data-edit-date="${row.date}" data-edit-period="${row.periodId}">
                          <i data-lucide="pencil"></i> Edit</button></td>
                      </tr>`;
            })
                .join('')}
                </tbody>
              </table>
            </div>`}
      </section>
    `;
    }
    afterAnalytics() {
        document.getElementById('analytics-course').addEventListener('change', (e) => {
            this.courseId = e.target.value;
            this.renderView();
        });
        // Jump to the attendance marker pre-loaded with a past session.
        document.querySelectorAll('[data-edit-date]').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.date = btn.dataset.editDate;
                this.periodId = btn.dataset.editPeriod;
                this.view = 'attendance';
                this.renderSidebar();
                this.renderView();
            });
        });
        this.renderTrendChart('trendChartBig', 30);
        this.renderBreakdownChart('breakdownChart');
    }
    /* ====================================================================== */
    /*  SETTINGS                                                               */
    /* ====================================================================== */
    settingsHTML() {
        const t = this.state.teacher;
        return `
      ${this.topbarHTML('Settings', 'Personalise the dashboard and manage your data.')}
      <section class="card form-card">
        <h3><i data-lucide="user-cog"></i> Teacher Profile</h3>
        <label class="field"><span>Full name</span>
          <input type="text" id="set-name" value="${escapeHtml(t.name)}" /></label>
        <label class="field"><span>Department</span>
          <input type="text" id="set-dept" value="${escapeHtml(t.department)}" /></label>
        <label class="field"><span>At-risk threshold (%)</span>
          <input type="number" id="set-threshold" min="1" max="100" value="${t.atRiskThreshold}" /></label>
        <button class="btn btn-primary" id="save-settings"><i data-lucide="save"></i> Save Changes</button>
      </section>

      <section class="card form-card">
        <h3><i data-lucide="palette"></i> Appearance</h3>
        <p class="muted">Currently using <strong>${this.state.theme === 'light' ? 'Light' : 'Dark'}</strong> mode. Use the toggle in the sidebar to switch.</p>
      </section>

      <section class="card form-card danger">
        <h3><i data-lucide="triangle-alert"></i> Data Management</h3>
        <p class="muted">All data lives in your browser’s localStorage. Reset restores the original demo dataset.</p>
        <button class="btn btn-red" id="reset-data"><i data-lucide="trash-2"></i> Reset All Data</button>
      </section>
    `;
    }
    afterSettings() {
        document.getElementById('save-settings').addEventListener('click', () => {
            const name = document.getElementById('set-name').value.trim();
            const dept = document.getElementById('set-dept').value.trim();
            const threshold = Number(document.getElementById('set-threshold').value);
            this.state.teacher.name = name || this.state.teacher.name;
            this.state.teacher.department = dept || this.state.teacher.department;
            if (threshold >= 1 && threshold <= 100)
                this.state.teacher.atRiskThreshold = threshold;
            saveState(this.state);
            this.renderSidebar();
            toast('Settings saved');
        });
        document.getElementById('reset-data').addEventListener('click', () => {
            if (!confirm('Reset all attendance data back to the demo dataset? This cannot be undone.'))
                return;
            this.state = resetState();
            this.courseId = this.state.courses[0].id;
            this.applyTheme(this.state.theme);
            this.renderSidebar();
            this.renderView();
            toast('Data reset to demo dataset');
        });
    }
    /* ====================================================================== */
    /*  Charts                                                                 */
    /* ====================================================================== */
    themeColors() {
        const dark = this.state.theme === 'dark';
        return {
            text: dark ? '#cbd5e1' : '#475569',
            grid: dark ? 'rgba(148,163,184,0.15)' : 'rgba(100,116,139,0.15)',
        };
    }
    /** Last N recorded sessions for the current course, oldest first. */
    trendSeries(limit) {
        const rows = this.historyForCourse().slice(0, limit).reverse();
        return rows.map((r) => {
            const marked = r.present + r.late + r.absent;
            const rate = marked ? Math.round(((r.present + r.late * 0.5) / marked) * 100) : 0;
            return { label: shortDate(r.date), rate };
        });
    }
    /**
     * Resolve a canvas by id, returning null (and showing a graceful fallback)
     * when the element is missing or Chart.js hasn't loaded from its CDN yet.
     */
    resolveCanvas(canvasId) {
        const el = document.getElementById(canvasId);
        if (!el)
            return null;
        if (!chartsReady()) {
            const wrap = el.closest('.chart-wrap');
            if (wrap) {
                wrap.innerHTML =
                    '<p class="empty" style="height:100%;justify-content:center">Charts unavailable — Chart.js could not load.</p>';
            }
            return null;
        }
        return el;
    }
    renderTrendChart(canvasId, limit = 14) {
        const el = this.resolveCanvas(canvasId);
        if (!el)
            return;
        const series = this.trendSeries(limit);
        const c = this.themeColors();
        this.charts[canvasId] = new Chart(el, {
            type: 'line',
            data: {
                labels: series.map((s) => s.label),
                datasets: [
                    {
                        label: 'Attendance %',
                        data: series.map((s) => s.rate),
                        borderColor: '#4f46e5',
                        backgroundColor: 'rgba(79,70,229,0.12)',
                        fill: true,
                        tension: 0.35,
                        pointRadius: 3,
                        pointBackgroundColor: '#4f46e5',
                    },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    y: { min: 0, max: 100, ticks: { color: c.text, callback: (v) => v + '%' }, grid: { color: c.grid } },
                    x: { ticks: { color: c.text, maxRotation: 0, autoSkip: true }, grid: { display: false } },
                },
            },
        });
    }
    renderDonutChart(canvasId) {
        const el = this.resolveCanvas(canvasId);
        if (!el)
            return;
        const t = this.sessionTally();
        const c = this.themeColors();
        const empty = t.present + t.absent + t.late === 0;
        this.charts[canvasId] = new Chart(el, {
            type: 'doughnut',
            data: {
                labels: ['Present', 'Late', 'Absent', 'Unmarked'],
                datasets: [
                    {
                        data: empty ? [0, 0, 0, 1] : [t.present, t.late, t.absent, t.unmarked],
                        backgroundColor: [STATUS_COLORS.present, STATUS_COLORS.late, STATUS_COLORS.absent, '#94a3b8'],
                        borderWidth: 0,
                    },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '62%',
                plugins: { legend: { position: 'bottom', labels: { color: c.text, padding: 14, usePointStyle: true } } },
            },
        });
    }
    renderBreakdownChart(canvasId) {
        const el = this.resolveCanvas(canvasId);
        if (!el)
            return;
        let present = 0, late = 0, absent = 0;
        for (const key in this.state.sessions) {
            const s = this.state.sessions[key];
            if (s.courseId !== this.courseId)
                continue;
            for (const id in s.entries) {
                const st = s.entries[id].status;
                if (st === 'present')
                    present++;
                else if (st === 'late')
                    late++;
                else
                    absent++;
            }
        }
        const c = this.themeColors();
        this.charts[canvasId] = new Chart(el, {
            type: 'bar',
            data: {
                labels: ['Present', 'Late', 'Absent'],
                datasets: [
                    {
                        label: 'Records',
                        data: [present, late, absent],
                        backgroundColor: [STATUS_COLORS.present, STATUS_COLORS.late, STATUS_COLORS.absent],
                        borderRadius: 8,
                    },
                ],
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: { legend: { display: false } },
                scales: {
                    y: { beginAtZero: true, ticks: { color: c.text }, grid: { color: c.grid } },
                    x: { ticks: { color: c.text }, grid: { display: false } },
                },
            },
        });
    }
    destroyCharts() {
        for (const id in this.charts) {
            this.charts[id]?.destroy?.();
        }
        this.charts = {};
    }
    /* ====================================================================== */
    /*  History + CSV                                                          */
    /* ====================================================================== */
    /** Aggregated history rows for the current course, newest first. */
    historyForCourse() {
        const rows = [];
        for (const key in this.state.sessions) {
            const s = this.state.sessions[key];
            if (s.courseId !== this.courseId)
                continue;
            let present = 0, late = 0, absent = 0;
            for (const id in s.entries) {
                const st = s.entries[id].status;
                if (st === 'present')
                    present++;
                else if (st === 'late')
                    late++;
                else
                    absent++;
            }
            rows.push({
                date: s.date,
                periodId: s.periodId,
                periodLabel: LESSON_PERIODS.find((p) => p.id === s.periodId)?.label ?? s.periodId,
                present, late, absent,
                updatedAt: s.updatedAt,
            });
        }
        rows.sort((a, b) => (a.date === b.date ? b.updatedAt - a.updatedAt : b.date.localeCompare(a.date)));
        return rows;
    }
    /** Build + download a CSV of the current session's roster + marks. */
    exportCSV() {
        const session = this.currentSession();
        const periodLabel = LESSON_PERIODS.find((p) => p.id === this.periodId)?.label ?? this.periodId;
        const header = ['Student ID', 'Name', 'Email', 'Status', 'Remarks', 'Overall Rate %'];
        const lines = [header.map(csvCell).join(',')];
        for (const s of this.course.students) {
            const rec = session?.entries[s.id];
            lines.push([
                s.id,
                s.name,
                s.email,
                rec ? STATUS_LABELS[rec.status] : 'Unmarked',
                rec?.remarks ?? '',
                String(s.attendanceRate),
            ]
                .map(csvCell)
                .join(','));
        }
        const meta = `# ${this.course.name} (${this.course.classCode}) — ${this.date} — ${periodLabel}\n`;
        const blob = new Blob([meta + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `attendance_${this.course.classCode}_${this.date}_${this.periodId}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        toast('CSV exported');
    }
    /* ====================================================================== */
    /*  Shared topbar                                                          */
    /* ====================================================================== */
    topbarHTML(title, subtitle) {
        return `
      <header class="topbar">
        <button id="menu-toggle" class="icon-btn menu-only" aria-label="Open menu"><i data-lucide="menu"></i></button>
        <div class="topbar-titles">
          <h1>${escapeHtml(title)}</h1>
          <p class="muted">${escapeHtml(subtitle)}</p>
        </div>
        <div class="topbar-context">
          <span class="context-chip"><i data-lucide="book-open"></i> ${escapeHtml(this.course.classCode)}</span>
          <span class="context-chip"><i data-lucide="calendar"></i> ${formatDate(this.date)}</span>
        </div>
      </header>`;
    }
}
/* -------------------------------------------------------------------------- */
/*  Small pure helpers (module scope, testable, no `this`)                    */
/* -------------------------------------------------------------------------- */
function kpiCard(icon, label, value, sub, tone) {
    return `
    <div class="kpi-card tone-${tone}">
      <div class="kpi-icon"><i data-lucide="${icon}"></i></div>
      <div class="kpi-body">
        <span class="kpi-label">${label}</span>
        <strong class="kpi-value">${value}</strong>
        <span class="kpi-sub">${escapeHtml(sub)}</span>
      </div>
    </div>`;
}
function avatarHTML(s) {
    const initials = s.name.split(' ').map((p) => p[0]).slice(0, 2).join('');
    return `<div class="avatar" style="--seed:${s.avatar}">${escapeHtml(initials)}</div>`;
}
/** Colour a rate value: red < 60, amber < 75, green otherwise. */
function rateColor(rate) {
    if (rate < 60)
        return '#dc2626';
    if (rate < 75)
        return '#d97706';
    return '#16a34a';
}
/** Escape user/data text before injecting into innerHTML. */
function escapeHtml(str) {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
/** Quote a CSV cell if needed. */
function csvCell(value) {
    if (/[",\n]/.test(value))
        return `"${value.replace(/"/g, '""')}"`;
    return value;
}
function formatDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
function shortDate(iso) {
    const [, m, d] = iso.split('-').map(Number);
    return `${m}/${d}`;
}
/** Lightweight transient toast. */
function toast(message) {
    let host = document.getElementById('toast-host');
    if (!host) {
        host = document.createElement('div');
        host.id = 'toast-host';
        document.body.appendChild(host);
    }
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    host.appendChild(el);
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
        el.classList.remove('show');
        setTimeout(() => el.remove(), 300);
    }, 2200);
}
/* -------------------------------------------------------------------------- */
/*  Bootstrap                                                                 */
/* -------------------------------------------------------------------------- */
document.addEventListener('DOMContentLoaded', () => {
    new App().init();
});
//# sourceMappingURL=app.js.map