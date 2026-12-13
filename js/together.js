// Live sprints and squads: the pure parts (no DOM, no network), so they can be tested.

import { readingDates, awayDates, freezeDates, localDate, addDays } from './derive.js';

// ---------- sprints ----------
// A room is the server minute you joined in. Minute M is the lobby; reading runs M+1 .. M+6.
export const MINUTE = 60_000;
export const SPRINT_MS = 5 * MINUTE;
export const AWAY_AFTER_MS = 150_000; // no heartbeat for this long: shown as "away"

export const roomOf = (ms) => String(Math.floor(ms / MINUTE));
export function roomTimes(rid) {
  const m = Number(rid);
  return { lobby: m * MINUTE, start: (m + 1) * MINUTE, end: (m + 6) * MINUTE };
}
export function phaseAt(rid, ms) {
  const t = roomTimes(rid);
  return ms < t.start ? 'lobby' : ms < t.end ? 'reading' : 'after';
}

// What a roster row shows for one reader at server time `now` (ms).
export function rosterState(p, now) {
  if (p.state === 'done') return 'done';
  if (p.state === 'left') return 'left';
  const seen = typeof p.seenAt === 'number' ? p.seenAt : p.seenAt?.toMillis?.() ?? 0;
  return now - seen > AWAY_AFTER_MS ? 'away' : 'reading';
}
export const ROSTER_LABEL = { reading: 'reading…', done: '✓ done', left: 'left', away: 'away' };

// People in a room, those still reading first, then by handle.
const ORDER = { reading: 0, away: 1, done: 2, left: 3 };
export function sortRoster(people, now) {
  return [...people].sort((a, b) => ORDER[rosterState(a, now)] - ORDER[rosterState(b, now)] || String(a.handle).localeCompare(String(b.handle)));
}

// The shared takeaways of a room, newest first.
export function feedOf(people) {
  return people.filter((p) => p.state === 'done' && p.takeaway)
    .sort((a, b) => (b.seenAt?.toMillis?.() ?? b.seenAt ?? 0) - (a.seenAt?.toMillis?.() ?? a.seenAt ?? 0) || String(a.handle).localeCompare(String(b.handle)));
}

export const REACTIONS = ['🔥', '💡', '👏'];
export function reactionCounts(list, me) {
  const counts = Object.fromEntries(REACTIONS.map((e) => [e, 0]));
  let mine = null;
  for (const r of list) {
    if (!(r.emoji in counts)) continue;
    counts[r.emoji]++;
    if (r.uid === me) mine = r.emoji;
  }
  return { counts, mine };
}

// The server-clock offset from one round trip: the server stamped `serverMs` somewhere between
// t0 and t1 (local ms), so the middle is the best guess.
export const clockOffset = (serverMs, t0, t1) => Math.round(serverMs - (t0 + t1) / 2);

// "0:42"
export const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ---------- squads ----------
export const SQUAD_MAX = 4;
export const DAYS_WINDOW = 60;
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
export const CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function makeCode(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  // Random bytes; 256 is a multiple of 32, so the low 5 bits are unbiased.
  return Array.from(random(8), (b) => CODE_ALPHABET[b & 31]).join('');
}
// What someone typed or pasted (a code or an invite link) -> a code, or ''.
export function cleanCode(input) {
  const s = String(input || '').trim();
  const m = s.match(/[?&]join=([A-Za-z0-9]+)/);
  const c = (m ? m[1] : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return CODE_RE.test(c) ? c : '';
}

// My days for the squad: read days, and covered = read + away + frozen. Last 60 days, not future.
export function myDays(sessions, today = localDate()) {
  const from = addDays(today, -(DAYS_WINDOW - 1));
  const keep = (set) => [...set].filter((d) => DATE_RE.test(d) && d >= from && d <= today).sort();
  const read = keep(readingDates(sessions));
  const covered = keep(new Set([...read, ...awayDates(sessions), ...freezeDates(sessions, today)]));
  return { read: read.slice(-DAYS_WINDOW), covered: covered.slice(-DAYS_WINDOW) };
}

// The shared streak. joined: { uid: 'YYYY-MM-DD' } of the CURRENT members; days: { uid: {read, covered} }.
// A day counts when every member who had joined by then covered it and at least one of them read.
// A day all covered but nobody read (everyone away/frozen) is stepped over; today, not yet complete,
// is stepped over; the first day someone didn't cover ends it.
export function squadStreak({ joined, days, today = localDate() }) {
  const members = Object.keys(joined || {});
  if (!members.length) return 0;
  const sets = Object.fromEntries(members.map((u) => {
    const d = days?.[u] || {};
    const clean = (l) => new Set((Array.isArray(l) ? l : []).filter((x) => typeof x === 'string' && DATE_RE.test(x)));
    return [u, { read: clean(d.read), covered: clean(d.covered) }];
  }));
  const first = members.map((u) => joined[u]).filter((d) => DATE_RE.test(d)).sort()[0] || today;
  let run = 0;
  for (let i = 0, d = today; i < DAYS_WINDOW && d >= first; i++, d = addDays(d, -1)) {
    const here = members.filter((u) => !DATE_RE.test(joined[u]) || joined[u] <= d);
    if (!here.length) break;
    const all = here.every((u) => sets[u].read.has(d) || sets[u].covered.has(d));
    const anyRead = here.some((u) => sets[u].read.has(d));
    if (all && anyRead) run++;
    else if (all) continue;
    else if (d === today) continue;
    else break;
  }
  return run;
}

// Today's line for one member.
export function memberToday(day, today = localDate()) {
  if (day?.read?.includes?.(today)) return 'read';
  if (day?.covered?.includes?.(today)) return 'covered';
  return 'not-yet';
}

export const nudgeId = (from, to, date) => `${from}_${to}_${date}`;

export function inviteText(code, appUrl) {
  return `Join my reading squad on Reading Diary - 5 minutes a day, together. Code: ${code}\n${appUrl}?join=${code}`;
}
export function nudgeText(handle, appUrl) {
  return `@${handle}, a 5-minute read keeps our squad streak alive 📖 ${appUrl}`;
}
export const whatsappLink = (text) => `https://wa.me/?text=${encodeURIComponent(text)}`;
