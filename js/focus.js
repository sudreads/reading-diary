// The focus session's pure parts: the after-session prompts, the moods and the progress ring.
// No DOM and no browser APIs here, so the tests import it under plain node.

export const PROMPTS = [
  { id: 'explain', kind: 'note', text: 'Explain one idea you just read in one sentence.' },
  { id: 'next', kind: 'note', text: 'What do you think happens next?' },
  { id: 'quote', kind: 'quote', text: 'Save one line worth keeping.' },
  { id: 'feel', kind: 'note', text: 'What did this part make you feel?' },
  { id: 'ask', kind: 'note', text: 'What question would you ask the author?' },
  { id: 'change', kind: 'note', text: 'Did anything here change your mind?' },
  { id: 'who', kind: 'note', text: 'Who in this part would you want to talk to, and why?' },
  { id: 'picture', kind: 'note', text: 'Describe one picture that stuck in your head.' },
];

export const MOODS = [
  { id: 'boring', label: 'Boring', emoji: '😴' },
  { id: 'interesting', label: 'Interesting', emoji: '🤔' },
  { id: 'mindblowing', label: 'Mind-blowing', emoji: '🤯' },
];

export const MAX_NOTE = 280;

// Unknown ids (written by a newer version) are "no prompt", never an error.
export const promptById = (id) => PROMPTS.find((p) => p.id === id) || null;
export const moodById = (id) => MOODS.find((m) => m.id === id) || null;

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// Same inputs, same prompt (on this device: nth counts the sessions this device knows about).
// Never the prompt of the newest note for this book, so two sessions in a row don't repeat.
export function pickPrompt({ bookId = '', date = '', nth = 0, lastId = null } = {}) {
  const pool = PROMPTS.filter((p) => p.id !== lastId);
  return pool[hash(`${bookId}|${date}|${nth}`) % pool.length];
}

// stroke-dashoffset for the progress ring: full circumference at the start, 0 when time is up.
export function ringOffset(elapsed, duration, circumference) {
  if (!(duration > 0)) return 0;
  const done = Math.min(1, Math.max(0, elapsed / duration));
  return circumference * (1 - done);
}

// The prompt is shown while he may be holding the book: only a real sentence becomes a note.
export function cleanNote(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTE);
}

// ---------- 3.3: notes timeline and recap ----------

// Shorten to max characters (counted as code points, so an emoji is never cut in half).
export function clip(text, max) {
  const chars = [...String(text)];
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
}

const NOTE_TYPES = ['comment', 'text', 'quote', 'lesson'];
export const isNote = (b) => !b.deleted && NOTE_TYPES.includes(b.type) && !!String(b.text || '').trim();

function localDay(ms) {
  const d = new Date(ms), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// The live sessions by id, for joining a note to its session (mood, date).
export function sessionsById(sessions) {
  const m = new Map();
  for (const s of sessions) if (!s.deleted) m.set(s.id, s);
  return m;
}

// The day a note belongs to: its session's date, else the device-local day it was written
// (1.x notes have neither and return null).
export function noteDate(block, byId) {
  const s = block.sessionId && byId.get(block.sessionId);
  if (s?.date) return s.date;
  return block.createdAt ? localDay(block.createdAt) : null;
}

// Newest first, the same order everywhere: written time, then day, then id.
export function sortNotes(blocks, byId) {
  return [...blocks].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)
    || String(noteDate(b, byId) || '').localeCompare(String(noteDate(a, byId) || ''))
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

// The note to recall before a session: the newest one for this book. null = no recap.
export function recapFor(blocks, sessions, bookId) {
  const byId = sessionsById(sessions);
  const note = sortNotes(blocks.filter((b) => b.bookId === bookId && isNote(b)), byId)[0];
  if (!note) return null;
  const s = note.sessionId && byId.get(note.sessionId);
  const text = String(note.text).trim();
  return {
    text: clip(text, 200),
    date: noteDate(note, byId),
    prompt: promptById(note.promptId)?.text || null,
    mood: moodById(s?.mood),
    isQuote: note.type === 'quote',
  };
}

function shiftDay(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return localDay(new Date(y, m - 1, d + n).getTime());
}

export function dayLabel(date, today) {
  if (date === today) return 'Today';
  if (date === shiftDay(today, -1)) return 'Yesterday';
  const [y, m, d] = date.split('-').map(Number);
  const dt = new Date(y, m - 1, d, 12);
  const sameYear = y === Number(today.slice(0, 4));
  return dt.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

// [{ day, label, items }] newest day first; notes without a day go last, under "Earlier".
export function groupByDay(blocks, sessions, today) {
  const byId = sessionsById(sessions);
  const groups = new Map();
  for (const b of sortNotes(blocks, byId)) {
    const day = noteDate(b, byId);
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(b);
  }
  return [...groups.keys()]
    .sort((a, b) => (a === null ? 1 : b === null ? -1 : b.localeCompare(a)))
    .map((day) => ({ day, label: day === null ? 'Earlier' : dayLabel(day, today), items: groups.get(day) }));
}
