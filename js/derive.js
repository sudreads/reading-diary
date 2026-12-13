// Everything shown on screen that is computed rather than stored.

export function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + n));
}

const live = (list) => list.filter((r) => !r.deleted);

// A day counts once a reading session finished (read: true; 2.0-2.2 also by tapping "I read today") or, for 1.0 data, logged pages or minutes.
export function readingDates(sessions) {
  return new Set(live(sessions).filter((s) => s.read === true || (s.pages || 0) > 0 || (s.minutes || 0) > 0).map((s) => s.date));
}

// Far from home: days chosen ahead that keep the streak without adding to it.
export function awayDates(sessions) {
  return new Set(live(sessions).filter((s) => s.away === true).map((s) => s.date));
}

export const AWAY_MAX_DAYS = 14; // longest trip
export const AWAY_COOLDOWN_DAYS = 14; // first new start = last away day + this

// Works on the set of dates, so trips started on two offline phones still read sensibly.
export function farFromHome(sessions, today = localDate()) {
  const last = [...awayDates(sessions)].sort().at(-1);
  if (!last) return { until: null, nextAllowed: null, canStart: true };
  const nextAllowed = addDays(last, AWAY_COOLDOWN_DAYS);
  return { until: last >= today ? last : null, nextAllowed, canStart: today >= nextAllowed };
}

// One fixed id per date, so the same day from two phones is one record and "back early" clears it everywhere.
export function awayRecord(bookId, date) {
  return { id: `f4f4f4f4-0000-4000-8000-0000${date.replace(/-/g, '')}`, bookId, date, away: true, read: false, pages: 0, minutes: 0, deleted: false };
}

// ---------- Streak freezes (3.3) ----------
// Freezes are worked out from the sessions, never stored: every phone gets the same answer once
// synced, and there is nothing to conflict. Before FREEZE_FROM the old rules hold exactly, so the
// update changes no earlier day. Dates are local dates, as everywhere else in the diary.
export const FREEZE_FROM = '2026-12-13'; // launch day: everyone gets FREEZE_START here
export const FREEZE_EVERY = 7;           // reading days in a row that earn one freeze
export const FREEZE_MAX = 2;
export const FREEZE_START = 1;

// One pass over every day from the first record (or launch day) to today.
// Day states, in order: read > away > frozen > missed. Today unread never spends a freeze.
// run: the streak, best: the longest run, bank: freezes ready, frozen: days a freeze covered.
export function streakState(sessions, today = localDate()) {
  const dates = readingDates(sessions), away = awayDates(sessions);
  let first = FREEZE_FROM;
  for (const d of dates) if (d < first) first = d;
  for (const d of away) if (d < first) first = d;
  const frozen = new Set();
  let run = 0, best = 0, bank = 0;
  if (first > today) return { run, best, bank, frozen };
  for (let day = first; day <= today; day = addDays(day, 1)) {
    if (day === FREEZE_FROM) bank = FREEZE_START;
    const after = day >= FREEZE_FROM;
    if (dates.has(day)) {
      run++;
      if (run > best) best = run;
      if (after && run % FREEZE_EVERY === 0 && bank < FREEZE_MAX) bank++;
    } else if (away.has(day) || day === today) {
      // stepped over: neither counts nor breaks (today isn't over yet)
    } else if (after && bank > 0) {
      bank--;
      frozen.add(day);
    } else {
      run = 0;
    }
  }
  return { run, best, bank, frozen };
}

// Consecutive days with reading, ending today - or yesterday, since today is not over yet.
// Away days and frozen days are stepped over without counting.
export function streak(sessions, today = localDate()) { return streakState(sessions, today).run; }

// The longest run ever, counted the same way.
export function bestStreak(sessions, today = localDate()) { return streakState(sessions, today).best; }

export function freezesLeft(sessions, today = localDate()) { return streakState(sessions, today).bank; }
export function freezeDates(sessions, today = localDate()) { return streakState(sessions, today).frozen; }

// Reading days still needed in this run before the next freeze is earned.
export function daysToNextFreeze(run) { return FREEZE_EVERY - (run % FREEZE_EVERY); }

export const MILESTONES = [3, 7, 14, 30, 60, 100, 365];

// The one line under the streak: what today is worth. hour is the local hour, 0-23.
export function streakNudge({ streak: n, readToday, awayToday, hour, frozeYesterday = false }) {
  if (readToday) return `Done for today. Come back tomorrow for day ${n + 1}.`;
  if (awayToday) return 'Far from home today. Your streak is safe.';
  if (!n) return 'Read for 5 minutes today to start a streak.';
  if (frozeYesterday) return `A streak freeze saved yesterday. Read today to make it ${n + 1}.`;
  if (hour >= 18) return `Your ${n}-day streak ends at midnight. 5 minutes keeps it.`;
  return `Read today to make it ${n + 1}.`;
}

export function dayTotals(sessions, date) {
  let pages = 0, minutes = 0;
  for (const s of live(sessions)) if (s.date === date) { pages += s.pages || 0; minutes += s.minutes || 0; }
  return { pages, minutes };
}

export function currentPage(bookId, sessions) {
  let page = 0;
  for (const s of live(sessions)) if (s.bookId === bookId && (s.toPage || 0) > page) page = s.toPage;
  return page;
}

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Same lesson all day, on every device.
export function lessonOfDay(blocks, date = localDate()) {
  const lessons = live(blocks).filter((b) => (b.type === 'lesson' || (b.type === 'comment' && b.lesson === true)) && (b.text || '').trim())
    .sort((x, y) => (x.id < y.id ? -1 : 1));
  if (!lessons.length) return null;
  return lessons[hash(date) % lessons.length];
}
