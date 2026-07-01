/**
 * data.ts
 * -----------------------------------------------------------------------------
 * Mock-data generation + localStorage persistence layer.
 *
 * On first run we seed three courses, each with a full roster and ~30 days of
 * historical attendance so the analytics/charts are immediately meaningful.
 * All reads/writes go through the small Store API at the bottom of this file.
 * -----------------------------------------------------------------------------
 */
/** localStorage key. Bump STATE_VERSION to force a reseed after schema changes. */
const STORAGE_KEY = 'teacher-dashboard-state';
const STATE_VERSION = 1;
/** Selectable class slots for the session selector. */
export const LESSON_PERIODS = [
    { id: 'lec1', label: 'Lecture 1' },
    { id: 'lec2', label: 'Lecture 2' },
    { id: 'lab1', label: 'Lab 1' },
    { id: 'lab2', label: 'Lab 2' },
    { id: 'sem1', label: 'Seminar 1' },
];
/* -------------------------------------------------------------------------- */
/*  Deterministic pseudo-random helpers (so a reseed looks the same-ish)      */
/* -------------------------------------------------------------------------- */
/** Small seeded RNG (mulberry32) for reproducible mock data. */
function mulberry32(seed) {
    let a = seed;
    return function () {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const FIRST_NAMES = [
    'Aria', 'Liam', 'Noah', 'Emma', 'Olivia', 'Ethan', 'Sophia', 'Mason',
    'Isabella', 'Lucas', 'Mia', 'Amir', 'Zoe', 'Yusuf', 'Nadia', 'Priya',
    'Diego', 'Chen', 'Fatima', 'Kofi', 'Hana', 'Ivan', 'Leila', 'Marco',
    'Sana', 'Theo', 'Ana', 'Omar', 'Grace', 'Kai',
];
const LAST_NAMES = [
    'Nguyen', 'Patel', 'Garcia', 'Smith', 'Kim', 'Okafor', 'Rossi', 'Haddad',
    'Johnson', 'Silva', 'Cohen', 'Ahmed', 'Novak', 'Reyes', 'Khan', 'Muller',
    'Ivanov', 'Tanaka', 'Diallo', 'Petrov', 'Costa', 'Yilmaz', 'Brown', 'Dubois',
];
/** Build a roster of `count` students with a stable id prefix. */
function generateStudents(prefix, count, rnd) {
    const students = [];
    const used = new Set();
    for (let i = 0; i < count; i++) {
        let name = '';
        // Avoid duplicate names within a course.
        do {
            const f = FIRST_NAMES[Math.floor(rnd() * FIRST_NAMES.length)];
            const l = LAST_NAMES[Math.floor(rnd() * LAST_NAMES.length)];
            name = `${f} ${l}`;
        } while (used.has(name));
        used.add(name);
        const id = `${prefix}-${(1001 + i).toString()}`;
        const email = `${name.toLowerCase().replace(/\s+/g, '.')}@college.edu`;
        students.push({
            id,
            name,
            email,
            avatar: String(Math.floor(rnd() * 8)), // colour index 0–7
            attendanceRate: 100, // recomputed after seeding history
        });
    }
    return students;
}
/** Course blueprints. */
const COURSE_BLUEPRINTS = [
    { name: 'Introduction to Computer Science', classCode: 'CS-101', size: 18 },
    { name: 'Data Structures', classCode: 'CS-201', size: 16 },
    { name: 'Advanced Web Development', classCode: 'CS-340', size: 20 },
];
/** Format a Date as yyyy-mm-dd in local time. */
export function toISODate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}
/**
 * Seed a fresh PersistedState: courses + ~30 days of weekday history so that
 * trends, doughnuts and at-risk counts have real data to chart.
 */
function seedState() {
    const rnd = mulberry32(20260701);
    const courses = COURSE_BLUEPRINTS.map((bp, idx) => ({
        id: `course-${idx + 1}`,
        name: bp.name,
        classCode: bp.classCode,
        students: generateStudents(bp.classCode, bp.size, rnd),
    }));
    const sessions = {};
    const today = new Date();
    // Give each student a hidden "reliability" so some trend toward at-risk.
    const reliability = new Map();
    for (const c of courses) {
        for (const s of c.students) {
            // Mostly reliable, a handful shaky (0.55–0.98).
            reliability.set(s.id, 0.55 + rnd() * 0.43);
        }
    }
    // Walk back 30 calendar days; record one weekday session per course.
    for (let back = 30; back >= 1; back--) {
        const d = new Date(today);
        d.setDate(today.getDate() - back);
        const dow = d.getDay();
        if (dow === 0 || dow === 6)
            continue; // skip weekends
        const date = toISODate(d);
        const periodId = LESSON_PERIODS[dow % 2 === 0 ? 0 : 2].id; // vary the slot
        for (const c of courses) {
            const entries = {};
            for (const s of c.students) {
                const r = reliability.get(s.id);
                const roll = rnd();
                let status;
                if (roll < r)
                    status = 'present';
                else if (roll < r + (1 - r) * 0.5)
                    status = 'late';
                else
                    status = 'absent';
                entries[s.id] = { status, remarks: '' };
            }
            const key = sessionKey(c.id, date, periodId);
            sessions[key] = { courseId: c.id, date, periodId, entries, updatedAt: d.getTime() };
        }
    }
    const state = {
        courses,
        sessions,
        theme: 'light',
        teacher: {
            name: 'Dr. Elena Marsh',
            department: 'Computer Science',
            atRiskThreshold: 75,
        },
        version: STATE_VERSION,
    };
    recomputeAllRates(state);
    return state;
}
/* -------------------------------------------------------------------------- */
/*  Store API                                                                 */
/* -------------------------------------------------------------------------- */
/** Compose the localStorage/session lookup key for a session. */
export function sessionKey(courseId, date, periodId) {
    return `${courseId}|${date}|${periodId}`;
}
/**
 * Recompute every student's overall attendance rate from all stored sessions
 * of their course. Present = 1.0, Late = 0.5, Absent = 0. Students with no
 * history stay at 100 (benefit of the doubt).
 */
export function recomputeAllRates(state) {
    const totals = new Map();
    for (const key in state.sessions) {
        const session = state.sessions[key];
        for (const studentId in session.entries) {
            const rec = session.entries[studentId];
            const weight = rec.status === 'present' ? 1 : rec.status === 'late' ? 0.5 : 0;
            const t = totals.get(studentId) ?? { score: 0, count: 0 };
            t.score += weight;
            t.count += 1;
            totals.set(studentId, t);
        }
    }
    for (const course of state.courses) {
        for (const student of course.students) {
            const t = totals.get(student.id);
            student.attendanceRate = t && t.count > 0
                ? Math.round((t.score / t.count) * 1000) / 10
                : 100;
        }
    }
}
/** Load state from localStorage, seeding + persisting on first run. */
export function loadState() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && parsed.version === STATE_VERSION && Array.isArray(parsed.courses)) {
                // Rates are cheap to recompute and guarantee consistency on load.
                recomputeAllRates(parsed);
                return parsed;
            }
        }
    }
    catch (err) {
        console.warn('Failed to read saved state, reseeding.', err);
    }
    const seeded = seedState();
    saveState(seeded);
    return seeded;
}
/** Persist the full state object. */
export function saveState(state) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
    catch (err) {
        console.error('Failed to persist state.', err);
    }
}
/** Wipe saved data and return a freshly seeded state. */
export function resetState() {
    localStorage.removeItem(STORAGE_KEY);
    return loadState();
}
//# sourceMappingURL=data.js.map