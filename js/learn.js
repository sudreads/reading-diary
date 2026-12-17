// 3.5 Learn from others: how far you are in a book, sharing a note (spoiler-free), other readers'
// notes up to your percent, and the Teach Someone board. Everything from other readers is text
// rendered through h() (textContent), never HTML.

import * as fb from './firebase.js';
import * as store from './store.js';
import * as syncer from './syncer.js';
import { h, sheet, toast, ask, fill } from './dom.js';
import { bookKeyOf } from './catalog.js';
import { REPORT_REASONS } from './social.js';
import { clampPct, publicId, shareProblem, visibleNotes, lessonProblem, progressOf, LESSON_MAX, NOTE_MAX } from './learncore.js';

const ready = () => syncer.state.checked && syncer.state.account === 'ready' && !!syncer.state.handle;
const canRead = () => syncer.state.checked && (syncer.state.account === 'ready' || syncer.state.account === 'needs-handle');
const err = (e) => e?.code || e?.message || 'error';

// ---------- how far in ----------

export function progressSheet(book, then) {
  const start = progressOf(book) ?? 0;
  const out = h('div', { class: 'pct-big', 'aria-live': 'polite' }, `${start}%`);
  const range = h('input', { type: 'range', min: '0', max: '100', step: '1', value: String(start), class: 'pct-range', 'aria-label': 'How far into the book, in percent' });
  range.addEventListener('input', () => { out.textContent = `${range.value}%`; });
  const close = sheet('How far in are you?', h('div', { class: 'form' },
    h('p', { class: 'muted small' }, `Roughly is fine. Other readers' notes about ${book.title} show up to this point - nothing later, so nothing is spoiled.`),
    out, range,
    h('button', { class: 'btn primary', onclick: async () => {
      const p = clampPct(range.value);
      await store.save('books', { id: book.id, progress: p });
      close();
      then?.(p);
    } }, 'Save')));
}

export function progressRow(book) {
  const p = progressOf(book);
  if (book.status === 'finished') return h('p', { class: 'muted small pct-row' }, 'Finished - every note is open to you.');
  return h('div', { class: 'pct-row' },
    h('span', { class: 'muted small' }, p === null ? 'How far are you in this book?' : `You're about ${p}% in`),
    h('button', { class: 'link-btn', onclick: () => progressSheet(book) }, p === null ? 'Set it' : 'Change'));
}

// ---------- sharing one note ----------

async function bump(blockId) { await store.outboxBump(blockId, 'noteOutbox'); }

// The tools under one of your own notes: Share / Shared at N%, and Teach this for lessons.
export function noteTools(note, book, { isLesson = false } = {}) {
  if (note.lessonId) return h('p', { class: 'muted tiny' }, 'Saved from Teach Someone');
  const shared = note.shared === true;
  const share = h('button', { class: `chip${shared ? ' on' : ''}`, 'aria-pressed': String(shared), onclick: async () => {
    if (shared) {
      if (!(await ask('Stop sharing this note? It disappears for other readers.', { yes: 'Stop sharing' }))) return;
      await store.save('blocks', { id: note.id, shared: false });
      await bump(note.id);
      return toast('Not shared any more');
    }
    const p = progressOf(book);
    const problem = shareProblem({ text: note.text, bookKey: bookKeyOf(book), progress: p, ready: ready() });
    if (problem && p === null && bookKeyOf(book) && ready()) return progressSheet(book, () => toast('Now tap Share again'));
    if (problem) return toast(problem);
    if (!(await ask(`Share this note as @${syncer.state.handle}? Readers of this book see it once they are ${p}% in.`, { yes: 'Share' }))) return;
    await store.save('blocks', { id: note.id, shared: true, sharedAt: p });
    await bump(note.id);
    toast('Shared - no spoilers for anyone behind you');
  } }, shared ? `Shared at ${note.sharedAt}%` : 'Share');
  return h('div', { class: 'note-tools' }, share,
    isLesson && bookKeyOf(book) && h('button', { class: 'chip', onclick: () => teachSheet(book, note.text) }, 'Teach this'));
}

// A note was deleted, or its whole book: take the public copy down too.
export async function forgetShared(blocks) {
  for (const b of blocks) if (b.shared === true) await bump(b.id);
}

// ---------- other readers' notes, up to your percent ----------

const notesCache = new Map(); // `${key}|${pct}` -> { at, promise }
function loadNotes(key, p) {
  const k = `${key}|${p}`;
  const hit = notesCache.get(k);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.promise;
  const promise = fb.notesUpTo(key, p);
  notesCache.set(k, { at: Date.now(), promise });
  promise.catch(() => notesCache.delete(k));
  return promise;
}

// book: a book on your shelf, or null (book page of a book you don't have: only the first 10%).
export function othersSection(key, book) {
  const box = h('section', { class: 'stack others' });
  if (!key || !canRead()) return box;
  const p = book ? progressOf(book) : 10;
  if (p === null) {
    box.append(h('div', { class: 'card' }, h('h3', null, 'Notes from other readers'),
      h('p', { class: 'muted small' }, 'Say roughly how far you are and you will see what other readers noted up to there - never further.'),
      h('button', { class: 'btn', onclick: () => progressSheet(book) }, 'Set how far I am')));
    return box;
  }
  box.append(h('h3', { class: 'section-title' }, p >= 100 ? 'Notes from other readers' : `Other readers, up to ${p}%`), h('p', { class: 'muted small' }, 'Loading…'));
  loadNotes(key, p).then(({ list, later }) => {
    const shown = visibleNotes(list, p, syncer.state.uid);
    fill(box, h('h3', { class: 'section-title' }, p >= 100 ? 'Notes from other readers' : `Other readers, up to ${p}%`),
      shown.length ? h('div', { class: 'stack' }, shown.map((n) => noteCard(n, key)))
        : h('p', { class: 'muted small' }, 'No notes from other readers up to here yet.'),
      shown.length >= 50 && h('p', { class: 'muted tiny' }, 'The 50 nearest notes.'),
      later && h('p', { class: 'muted small' }, book ? 'There are more notes later in the book. Keep reading.' : 'Start reading it to see notes from further in.'));
  }).catch((e) => fill(box, h('p', { class: 'muted small' }, navigator.onLine ? `Couldn't load other readers' notes (${err(e)}).` : 'Other readers\' notes need the internet.')));
  return box;
}

function noteCard(n, key) {
  const admin = syncer.state.admin;
  const card = h('article', { class: 'review' },
    h('div', { class: 'review-head' }, h('strong', null, `@${n.handle}`), h('span', { class: 'badge' }, `${n.at}%`)),
    h('p', { class: `review-text${n.kind === 'quote' ? ' quote' : ''}` }, n.text),
    h('div', { class: 'review-tools' },
      h('button', { class: 'link-btn', onclick: () => reportSheet({ type: 'note', bookKey: key, targetId: n.id, handle: n.handle }) }, 'Report'),
      admin && h('button', { class: 'link-btn', onclick: async () => {
        if (!(await ask(`Remove @${n.handle}'s note for everyone?`, { yes: 'Remove', danger: true }))) return;
        try { await fb.moderate({ type: 'note', bookKey: key, targetId: n.id }); card.remove(); notesCache.clear(); } catch (e) { toast(`Couldn't remove (${err(e)})`); }
      } }, 'Remove')));
  return card;
}

// ---------- Teach Someone ----------

let boardCache = null; // { at, list, last, more }
export function teachSheet(book, prefill = '') {
  if (!ready()) return toast('Pick a reader name first (Me tab).');
  const key = bookKeyOf(book);
  if (!key) return toast('Only books found in search can be taught.');
  const input = h('textarea', { rows: '6', maxlength: String(LESSON_MAX), placeholder: 'One idea, in your own words, as if telling a friend over coffee.' });
  input.value = String(prefill || '').slice(0, LESSON_MAX);
  const count = h('span', { class: 'muted tiny' });
  const upd = () => { count.textContent = `${input.value.trim().length}/${LESSON_MAX}`; };
  input.addEventListener('input', upd); upd();
  const go = h('button', { class: 'btn primary', onclick: async () => {
    const text = input.value.trim();
    const problem = lessonProblem(text);
    if (problem) return toast(problem);
    go.disabled = true;
    try {
      const uid = syncer.state.uid;
      await fb.postLesson(uid, syncer.state.handle, { key, title: book.title || '', author: book.author || '', coverUrl: book.coverUrl || '', pages: book.totalPages || 0, isbn13: book.isbn13 || '' },
        publicId(uid, crypto.randomUUID()), text);
      boardCache = null;
      close();
      toast('Posted to Teach - thank you');
    } catch (e) { go.disabled = false; toast(`Couldn't post (${err(e)})`); }
  } }, 'Post');
  const close = sheet(`Teach one idea from ${book.title}`, h('div', { class: 'form' },
    h('p', { class: 'muted small' }, 'Explaining something is the best way to keep it. Everyone in the beta can read it.'),
    input, h('div', { class: 'composer-row' }, count, go)));
}

const SAVED = 'savedLessons';
async function savedList() { return store.getMeta(SAVED, []); }

// Save = a private copy: in your notebook if the book is on your shelf, always in Teach > Saved.
async function toggleSave(l, ctx) {
  const list = await savedList();
  const had = list.some((x) => x.id === l.id);
  const blocks = (await store.list('blocks')).filter((b) => b.lessonId === l.id && !b.deleted);
  if (had || blocks.length) {
    await store.setMeta(SAVED, list.filter((x) => x.id !== l.id));
    for (const b of blocks) await store.remove('blocks', b.id);
    toast('Removed from saved');
    return false;
  }
  await store.setMeta(SAVED, [{ id: l.id, uid: l.uid, handle: l.handle, bookKey: l.bookKey, title: l.title, author: l.author, coverUrl: l.coverUrl, text: l.text, savedAt: Date.now() }, ...list].slice(0, 200));
  const mine = ctx.myBookFor(l.bookKey);
  if (mine) await store.save('blocks', { bookId: mine.id, type: 'quote', text: `${l.text}\n- @${l.handle}`, lessonId: l.id, createdAt: Date.now() });
  toast(mine ? `Saved to your notebook for ${mine.title}` : 'Saved');
  return true;
}

function lessonCard(l, ctx, savedIds, { onGone } = {}) {
  const me = syncer.state;
  const mine = l.uid === me.uid;
  let saved = savedIds.has(l.id);
  const save = h('button', { class: `chip${saved ? ' on' : ''}`, 'aria-pressed': String(saved), onclick: async () => {
    saved = await toggleSave(l, ctx);
    save.classList.toggle('on', saved); save.setAttribute('aria-pressed', String(saved)); save.textContent = saved ? 'Saved' : 'Save';
  } }, saved ? 'Saved' : 'Save');
  const card = h('article', { class: 'lesson-card' },
    h('button', { class: 'note-book', onclick: () => ctx.openBook?.(l.bookKey, l) }, ctx.cover(l, 'cover-xs'), h('span', null, l.title)),
    h('p', { class: 'review-text' }, l.text),
    h('div', { class: 'review-tools' },
      h('span', { class: 'muted small' }, `@${l.handle}`),
      !mine && l.uid && save,
      !mine && l.uid && h('button', { class: 'link-btn', onclick: () => reportSheet({ type: 'lesson', bookKey: l.bookKey, targetId: l.id, handle: l.handle }) }, 'Report'),
      (mine || (me.admin && l.uid)) && h('button', { class: 'link-btn', onclick: async () => {
        if (!(await ask(mine ? 'Delete your lesson?' : `Remove @${l.handle}'s lesson for everyone?`, { yes: 'Delete', danger: true }))) return;
        try {
          if (mine) await fb.deleteLesson(l.id);
          else await fb.moderate({ type: 'lesson', bookKey: l.bookKey, targetId: l.id });
          boardCache = null; card.remove(); onGone?.();
        } catch (e) { toast(`Couldn't delete (${err(e)})`); }
      } }, 'Delete')));
  return card;
}

let boardMode = 'latest';
// ctx: { cover, myBookFor(key), openBook(key, hint) }
export function teachBoard(ctx) {
  const body = h('div', { class: 'stack' });
  const chip = (id, label) => h('button', { class: `chip${boardMode === id ? ' on' : ''}`, 'aria-pressed': String(boardMode === id), onclick: () => { boardMode = id; fill(root, ...parts()); } }, label);
  const intro = h('p', { class: 'muted small' }, 'One idea from a book, explained simply by a reader. Teach one from any book on its Notes tab.');
  const parts = () => [h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' }, chip('latest', 'Latest'), chip('saved', 'Saved'), chip('yours', 'Yours')), intro, body, draw()];
  const root = h('div', { class: 'stack' });
  function draw() {
    body.replaceChildren(h('p', { class: 'muted small' }, 'Loading…'));
    (async () => {
      const savedIds = new Set((await savedList()).map((x) => x.id));
      if (boardMode === 'saved') {
        const list = await savedList();
        fill(body, list.length ? list.map((l) => lessonCard(l, ctx, savedIds)) : h('p', { class: 'muted' }, 'Lessons you save land here (and in your notebook when the book is on your shelf).'));
        return;
      }
      if (!canRead()) return fill(body, h('p', { class: 'muted' }, 'Sign in to see what other readers teach.'));
      if (boardMode === 'yours') {
        const list = await fb.myLessons(syncer.state.uid);
        fill(body, list.length ? list.map((l) => lessonCard(l, ctx, savedIds)) : h('p', { class: 'muted' }, 'You haven\'t taught anything yet. Open a book you\'re reading, tap Notes, then Teach someone.'));
        return;
      }
      if (!boardCache || Date.now() - boardCache.at > 2 * 60 * 1000) boardCache = { at: Date.now(), ...(await fb.latestLessons(null)) };
      const more = h('button', { class: 'btn wide', hidden: !boardCache.more }, 'Load more');
      more.onclick = async () => {
        more.disabled = true;
        try {
          const page = await fb.latestLessons(boardCache.last);
          boardCache.list.push(...page.list); boardCache.last = page.last; boardCache.more = page.more;
          more.before(...page.list.map((l) => lessonCard(l, ctx, savedIds)));
          more.hidden = !page.more;
        } catch (e) { toast(`Couldn't load more (${err(e)})`); }
        more.disabled = false;
      };
      fill(body, boardCache.list.length ? boardCache.list.map((l) => lessonCard(l, ctx, savedIds)) : h('p', { class: 'muted' }, 'Nothing here yet - be the first to teach one idea.'), more);
    })().catch((e) => fill(body, h('p', { class: 'muted' }, navigator.onLine ? `Couldn't load (${err(e)}).` : 'Teach needs the internet.')));
    return null;
  }
  fill(root, ...parts());
  return root;
}

// ---------- reports + admin ----------

function reportSheet({ type, bookKey, targetId, handle }) {
  if (!ready()) return toast('Pick a reader name first (Me tab).');
  const close = sheet(type === 'note' ? 'Report note' : 'Report lesson', h('div', { class: 'form' },
    h('p', { class: 'muted small' }, `Reporting @${handle}. The admin will look at it.`),
    Object.entries(REPORT_REASONS).map(([reason, label]) => h('button', { class: 'btn', onclick: async () => {
      try { await fb.reportContent(syncer.state.uid, { type, bookKey, targetId, reason }); toast('Reported - thanks'); }
      catch (e) { toast(e.code === 'permission-denied' ? 'You already reported this one' : `Couldn't report (${err(e)})`); }
      close();
    } }, label))));
}

export function contentReportsBox() {
  const box = h('div', { class: 'stack' }, h('h2', null, 'Note and lesson reports'), h('p', { class: 'muted small' }, 'Loading…'));
  fb.listContentReports().then((reports) => {
    const rows = reports.map((r) => {
      const row = h('div', { class: 'report-row' },
        h('div', null, h('strong', null, `${r.type === 'note' ? 'Note' : 'Lesson'}: ${REPORT_REASONS[r.reason] || r.reason}`),
          h('div', { class: 'muted small' }, r.target ? `@${r.target.handle}: ${String(r.target.text).slice(0, NOTE_MAX)}` : 'Already gone')),
        h('div', { class: 'actions' },
          r.target && h('button', { class: 'btn small', onclick: async () => {
            if (!(await ask('Remove it for everyone? It can\'t be shared again.', { yes: 'Remove', danger: true }))) return;
            try { await fb.moderate(r); row.remove(); } catch (e) { toast(`Couldn't remove (${err(e)})`); }
          } }, 'Remove'),
          h('button', { class: 'btn small ghost', onclick: async () => { await fb.dismissContentReport(r.id).catch(() => {}); row.remove(); } }, 'Dismiss')));
      return row;
    });
    fill(box, h('h2', null, 'Note and lesson reports'), rows.length ? h('div', { class: 'stack' }, rows) : h('p', { class: 'muted small' }, 'No open reports.'));
  }).catch(() => fill(box, h('h2', null, 'Note and lesson reports'), h('p', { class: 'muted small' }, 'Couldn\'t load them.')));
  return box;
}
