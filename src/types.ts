/**
 * types.ts
 * -----------------------------------------------------------------------------
 * Central type definitions for the College Teacher's Attendance Dashboard.
 * Keeping every interface / union in one place makes the data model easy to
 * reason about and keeps the rest of the code base strongly typed.
 * -----------------------------------------------------------------------------
 */

/** The three attendance states a student can be in for a given session. */
export type AttendanceStatus = 'present' | 'absent' | 'late';

/** Navigable views (sidebar sections). */
export type ViewName =
  | 'dashboard'
  | 'attendance'
  | 'roster'
  | 'analytics'
  | 'settings';

/** Quick-filter tabs on the attendance sheet. */
export type AttendanceFilter = 'all' | 'present' | 'absent' | 'late';

/** UI colour theme. */
export type Theme = 'light' | 'dark';

/** A single enrolled student. */
export interface Student {
  /** Stable unique identifier, e.g. "CS-1042". */
  id: string;
  name: string;
  email: string;
  /**
   * Avatar seed. We render initials-based avatars (no network calls), so this
   * simply stores a colour index used to keep a student's colour consistent.
   */
  avatar: string;
  /**
   * Cached overall attendance rate (0–100). Recomputed from history whenever
   * records change so the roster + KPIs always reflect reality.
   */
  attendanceRate: number;
}

/**
 * One student's attendance for one specific session. Stored inside a
 * SessionRecord keyed by studentId.
 */
export interface AttendanceRecord {
  status: AttendanceStatus;
  /** Free-text note, e.g. "Medical excuse" or "Left early". */
  remarks: string;
}

/** A class slot within a day, e.g. "Lecture 1" or "Lab 2". */
export interface LessonPeriod {
  id: string;
  label: string;
}

/** A course/class the teacher runs, with its enrolled roster. */
export interface Course {
  id: string;
  name: string;
  classCode: string;
  students: Student[];
}

/**
 * The saved attendance for a single (course, date, period) session.
 * `entries` maps studentId -> AttendanceRecord.
 */
export interface SessionRecord {
  courseId: string;
  date: string; // ISO yyyy-mm-dd
  periodId: string;
  entries: Record<string, AttendanceRecord>;
  /** Epoch millis of last save, used to sort the historical log. */
  updatedAt: number;
}

/** Shape of everything we persist to localStorage. */
export interface PersistedState {
  courses: Course[];
  /** Key: `${courseId}|${date}|${periodId}` -> SessionRecord. */
  sessions: Record<string, SessionRecord>;
  theme: Theme;
  teacher: TeacherProfile;
  version: number;
}

/** Teacher profile shown in the sidebar / settings. */
export interface TeacherProfile {
  name: string;
  department: string;
  /** At-risk threshold (%). Attendance below this flags a student. */
  atRiskThreshold: number;
}
