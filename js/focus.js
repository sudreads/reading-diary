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
