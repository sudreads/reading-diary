// Spoiler-free shared notes and Teach Someone lessons: the pure parts (no DOM, no network).

export const NOTE_MAX = 1000;
export const LESSON_MIN = 20;
export const LESSON_MAX = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const PUB_ID = /^[A-Za-z0-9]{1,128}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// How far into a book: a whole percent 0-100, or null when unknown / not a number.
export function clampPct(v) {
  const n = typeof v === 'string' ? Number(v.trim().replace(/%$/, '')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

// A public id from the owner and a local block/lesson UUID (always lowercase, as the rules want).
export function publicId(uid, uuid) {
  const u = String(uuid || '').toLowerCase();
  return UUID.test(u) && /^[A-Za-z0-9]{1,128}$/.test(uid || '') ? `${uid}_${u}` : null;
}
export const ownerOf = (id) => (PUB_ID.test(id || '') ? id.split('_')[0] : null);

// Why a note can't be shared right now ('' = it can).
export function shareProblem({ text, bookKey, progress, ready }) {
  if (!ready) return 'Pick a reader name first.';
  if (!bookKey) return 'Only books found in search can be shared.';
  if (clampPct(progress) === null) return 'Set how far you are in the book first.';
  const t = String(text || '').trim();
  if (!t) return 'Write something first.';
  if (t.length > NOTE_MAX) return `Shorten it to ${NOTE_MAX} characters to share.`;
  return '';
}

// What a shared note looks like in public. kind: quote blocks stay quotes; everything else is a note.
export function publicNote(block) {
  return { kind: block.type === 'quote' ? 'quote' : 'note', text: String(block.text || '').trim().slice(0, NOTE_MAX) };
}
export const noteSig = (pub) => `${pub.kind}|${pub.text}`;

// What the public copy of one local note should be right now, or null (= no public copy).
// Saved lessons (someone else's words) are never shared.
export function desiredShare(block, book, keyOf) {
  if (!block || block.deleted || block.shared !== true || block.lessonId) return null;
  if (!book || book.deleted || !Number.isInteger(block.sharedAt)) return null;
  const key = keyOf(book);
  const pub = publicNote(block);
  if (!key || !pub.text || String(block.text || '').trim().length > NOTE_MAX) return null;
  return { key, at: block.sharedAt, ...pub };
}

// Drain the note outbox serially, like the review outbox: each entry recomputes from the current
// local records, so a stale entry can't publish a note that was unshared or deleted meanwhile.
// sent remembers which book each note was published under, so it can be removed later.
// Deleting is safe to repeat (a note that is already gone is not an error).
export async function drainNotes({ entries, uid, getBlock, getBook, keyOf, sent, api, ack }) {
  const done = [];
  for (const [blockId, gen] of Object.entries(entries)) {
    const block = await getBlock(blockId);
    const book = block ? await getBook(block.bookId) : null;
    const want = desiredShare(block, book, keyOf);
    const id = publicId(uid, blockId);
    if (!id) { if (await ack(blockId, gen)) done.push(blockId); continue; }
    const had = sent[blockId];
    const oldKey = had?.key || (book ? keyOf(book) : null);
    if (oldKey && (!want || oldKey !== want.key)) {
      await api.unshare(oldKey, id);
      delete sent[blockId];
      await api.saveSent(sent);
    }
    if (want && (!had || had.key !== want.key || had.sig !== noteSig(want))) {
      try {
        await api.share(want, id, book);
      } catch (e) {
        // Removed by a moderator: stop trying, and stop showing it as shared.
        if (e?.code === 'permission-denied' && await api.moderated(id)) {
          await api.unshareLocal(blockId);
          if (await ack(blockId, gen)) done.push(blockId);
          continue;
        }
        throw e;
      }
      sent[blockId] = { key: want.key, sig: noteSig(want) };
      await api.saveSent(sent);
    }
    if (await ack(blockId, gen)) done.push(blockId);
  }
  return done;
}

// The percent that counts for a book: finished is 100, otherwise what the reader set.
export function progressOf(book) {
  if (!book) return null;
  if (book.status === 'finished') return 100;
  return Number.isInteger(book.progress) ? book.progress : null;
}

// Other readers' notes you may see: only from at or before your percent, never your own.
export function visibleNotes(notes, progress, me) {
  const p = clampPct(progress);
  if (p === null) return [];
  return notes.filter((n) => n.uid !== me && Number.isInteger(n.at) && n.at <= p)
    .sort((a, b) => b.at - a.at || (b.createdAt || 0) - (a.createdAt || 0));
}

export function lessonProblem(text) {
  const t = String(text || '').trim();
  if (t.length < LESSON_MIN) return `A little more - at least ${LESSON_MIN} characters.`;
  if (t.length > LESSON_MAX) return `Keep it to ${LESSON_MAX} characters - one idea.`;
  return '';
}
