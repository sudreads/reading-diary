import * as store from './store.js';
import * as syncer from './syncer.js';
import { h, s, clear, fill, toast, sheet, ago, confetti, icon, hueOf, buzz, ask } from './dom.js';
import { streak, streakState, daysToNextFreeze, FREEZE_EVERY, FREEZE_MAX, streakNudge, MILESTONES, readingDates, awayDates, farFromHome, awayRecord, AWAY_MAX_DAYS, lessonOfDay, localDate, addDays } from './derive.js';
import { validateBackup } from './validate.js';
import { notebookView, commentsView, allNotesView, pagesOf, flushNotebook, resetNotebook, isLessonBlock } from './notebook.js';
import { isConfigured, hasToken as hasDriveToken } from './drive.js';
import { isConfigured as fbConfigured, ensureCatalog } from './firebase.js';
import { bookKeyOf } from './catalog.js';
import { exploreScreen, bookPage, chooseStatusSheet } from './explore.js';
import { dedupePlan } from './dedupe.js';
import { handleSheet, adminPanel } from './reviews.js';
import { progressRow, noteTools, othersSection, teachSheet, forgetShared } from './learn.js';
import { friendsCard, homeFriends, schedulePublish } from './friends.js';
import { shareStreak } from './share.js';
import { readingSession, sessionOpen } from './session.js';
import { pickPrompt, recapFor, dayLabel } from './focus.js';
import { eraseMessage } from './erase.js';
import { sprintsScreen } from './sprint.js';
import { squadScreen, scheduleDays, myNudges, dismissNudges, joinSheet } from './squad.js';
import { cleanCode } from './together.js';

const VERSION = '3.5';
// Explore and Me live in the top bar (3.4); their screens and saved tab names are unchanged.
const TABS = [
  { id: 'home', label: 'Read', icon: 'home' },
  { id: 'sprints', label: 'Sprints', icon: 'bolt' },
  { id: 'books', label: 'Notebook', icon: 'books' },
  { id: 'squad', label: 'Squad', icon: 'people' },
];
// 1.x tab names, so a remembered tab still opens somewhere sensible after the update.
const OLD_TABS = { now: 'home', journal: 'books', trophies: 'books', settings: 'me' };

const ui = { tab: 'home', bookId: null, bookView: null, booksSection: 'shelf', notesFilter: null, section: 'notebook', page: {}, gated: false };
let data = { books: [], blocks: [], sessions: [] };

const main = () => document.getElementById('main');
const byNewest = (a, b) => (b.rev?.t || 0) - (a.rev?.t || 0);
const bookTitle = (id) => data.books.find((b) => b.id === id)?.title || '';
const currentBook = () => data.books.filter((b) => b.status === 'reading').sort(byNewest)[0] || null;

// Notebook typing and drawing write through quiet(), so they don't redraw the page under his
// finger; sync merges that land while he is writing wait until he stops.
let quietDepth = 0, pendingRender = false;
const busy = { current: () => false };
async function quiet(fn) {
  quietDepth++;
  try { return await fn(); } finally { quietDepth--; }
}
function maybeRender() {
  if (!pendingRender || busy.current() || sessionOpen()) return;
  pendingRender = false;
  render();
}

async function load() {
  const [books, blocks, sessions] = await Promise.all([store.list('books'), store.list('blocks'), store.list('sessions')]);
  data = { books, blocks, sessions };
}

async function render() {
  await load();
  busy.current = () => false;
  resetNotebook();
  const el = clear(main());
  document.body.classList.toggle('gated', ui.gated);
  if (ui.gated) { el.append(gateScreen()); return; }
  el.append(SCREENS[ui.tab]());
  document.querySelectorAll('.tabbar button, .top-btn').forEach((b) => b.classList.toggle('on', b.dataset.tab === ui.tab));
}

// ---------- Sign-in gate ----------

// Only the local ownerUid decides, never the network: a phone that signed in once always opens.
async function needsGate() {
  if (!fbConfigured() || (await store.getMeta('ownerUid', ''))) return false;
  // A diary that already has books (from before accounts existed) isn't locked away offline.
  if (!navigator.onLine && (await store.list('books')).length) { toast('Sign in when you\'re online'); return false; }
  return true;
}

function gateScreen() {
  const msg = h('p', { class: 'muted small' });
  const s = syncer.state;
  if (s.drive === 'disconnected' && /access_denied|not_authorized|unauthorized/i.test(s.error)) msg.textContent = 'That Google account isn\'t invited to the beta yet. Ask the person who sent you the app to add it.';
  else if (s.drive === 'disconnected' && s.error) msg.textContent = `Sign-in didn't finish (${s.error}). Try again.`;
  else if (s.drive === 'wrong-account' || s.account === 'wrong-account') msg.textContent = 'That account doesn\'t match this diary. Pick the right one.';
  else if (s.accountError) msg.textContent = `Google sign-in worked, but the reader account didn't (${s.accountError}). Check your internet and try again.`;
  const btn = h('button', { class: 'btn primary wide', onclick: async () => {
    if (!navigator.onLine) { msg.textContent = 'You\'re offline - connect to the internet to sign in.'; return; }
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    await syncer.syncNow({ interactive: true });
    if (await store.getMeta('ownerUid', '')) { ui.gated = false; renderPill(); }
    render();
  } }, 'Sign in with Google');
  return h('div', { class: 'gate' },
    h('img', { src: 'icons/icon-192.png', alt: '', class: 'gate-icon' }),
    h('h1', null, 'Reading Diary'),
    h('p', null, 'Keep a notebook for every book, keep your reading streak, and see what other readers think.'),
    btn, msg,
    h('p', { class: 'muted small' }, 'Your notebook stays private. Only reviews you choose to post are public. ',
      h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener' }, 'Privacy')));
}

function scheduleMidnight() {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5);
  // Through the busy guard, so a drawing open at midnight isn't wiped by the redraw.
  setTimeout(() => { pendingRender = true; maybeRender(); scheduleMidnight(); }, next - now);
}

async function go(tab, bookId) {
  await flushNotebook();
  ui.tab = tab;
  if (bookId) ui.bookId = bookId;
  if (tab !== 'books') ui.bookView = null;
  try { localStorage.setItem('rd-tab', tab); } catch { /* storage may be blocked */ }
  await render();
  window.scrollTo(0, 0);
}

// A book's private diary (notebook + comments) inside My Books.
async function openMyBook(id, section = 'notebook') {
  ui.bookView = id;
  ui.bookId = id;
  ui.section = section;
  await go('books', id);
  ui.bookView = id;
  render();
}

// The shared Explore context: how Explore and book pages talk to My Books.
const exploreCtx = {
  cover: (b, cls) => cover(b, cls),
  myBookFor: (key) => (key ? data.books.find((b) => bookKeyOf(b) === key) : null),
  currentBook: () => currentBook(),
  openMyBook: (id) => openMyBook(id),
  onUnpublish: async (key) => {
    const b = data.books.find((x) => bookKeyOf(x) === key);
    if (b) { await store.save('books', { id: b.id, publicReview: false }); await store.outboxBump(b.id); }
  },
  addToMyBooks: async (b, status) => {
    if (status === 'reading' && currentBook()) return toast(`Finish ${currentBook().title} first`);
    const rec = await store.save('books', {
      bookKey: b.key || '', olKey: b.olKey || '', title: b.title, author: b.author || '', coverUrl: b.coverUrl || '',
      totalPages: b.pages || 0, isbn13: b.isbn13 || '', status, startedAt: localDate(), finishedAt: status === 'finished' ? localDate() : null, rating: 0, comment: '',
    });
    // Register it in the shared catalog so it can be reviewed (best effort; retried on review).
    if (b.key && syncer.state.checked && syncer.state.uid) ensureCatalog(syncer.state.uid, b).catch(() => {});
    if (status === 'finished') finishSheet(rec);
    else toast(status === 'reading' ? `Started ${rec.title}` : `Saved ${rec.title} for later`);
  },
};

function openBookPageFor(book) {
  const key = bookKeyOf(book);
  if (key) bookPage(key, { title: book.title, author: book.author, coverUrl: book.coverUrl, pages: book.totalPages }, exploreCtx);
}

function cover(book, cls = 'cover') {
  // No picture: a cover in the book's own colour, with its title on it.
  const fallback = () => {
    const el = h('div', { class: `${cls} cover-blank`, 'aria-hidden': 'true' }, (book.title || '').slice(0, 48));
    el.style.setProperty('--ch', hueOf(book.title || ''));
    return el;
  };
  if (!book.coverUrl) return fallback();
  const img = h('img', { class: cls, src: book.coverUrl, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
  img.addEventListener('error', () => img.replaceWith(fallback()), { once: true });
  return img;
}

function stars(n, onPick) {
  return h('div', { class: 'stars', role: onPick ? 'radiogroup' : null, 'aria-label': `${n || 0} of 5 stars` },
    [1, 2, 3, 4, 5].map((i) => onPick
      ? h('button', { class: `star${i <= n ? ' on' : ''}`, 'aria-label': `${i} stars`, onclick: () => onPick(i) }, '★')
      : h('span', { class: `star${i <= n ? ' on' : ''}` }, '★')));
}

// ---------- Now ----------

// The streak number counts up once, the first time Home is shown after opening the app.
let countedUp = false;
function countUp(el, to) {
  if (countedUp || to < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  countedUp = true;
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 800);
    el.textContent = String(Math.round(to * (1 - (1 - k) ** 3)));
    if (k < 1) requestAnimationFrame(step);
  };
  el.textContent = '0';
  requestAnimationFrame(step);
}

function nowScreen() {
  const today = localDate();
  const ss = streakState(data.sessions, today);
  const st = ss.run;
  const dates = readingDates(data.sessions);
  const readToday = dates.has(today);
  const away = awayDates(data.sessions);
  const trip = farFromHome(data.sessions, today);
  const book = currentBook();
  const lesson = lessonOfDay(data.blocks, today);
  // The whole app takes its colour from the book being read.
  document.documentElement.style.setProperty('--h', hueOf(book?.title || 'Reading Diary'));

  if (!data.books.length) {
    return h('div', { class: 'stack' },
      h('div', { class: 'card hero' },
        h('h1', null, 'Your reading diary'),
        h('p', null, 'One book at a time. Keep a notebook for it, keep your streak going, and build a trophy road of everything you finish.'),
        h('button', { class: 'btn primary', onclick: addBookSheet }, 'Add your first book')));
  }

  const week = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const streakCard = h('div', { class: 'card streak-card' },
    h('div', { class: 'streak-line' },
      h('span', { class: 'streak-num' }, String(st)),
      h('span', { class: 'streak-label' }, 'day streak'),
      h('button', { class: 'share-btn', onclick: async () => {
        const how = await shareStreak({ streak: st, title: book?.title || '', handle: syncer.state.handle });
        if (how === 'saved') toast('Saved to your downloads');
      } }, icon('share'), 'Share')),
    h('p', { class: 'streak-nudge' }, streakNudge({ streak: st, readToday, awayToday: away.has(today), hour: new Date().getHours(), frozeYesterday: ss.frozen.has(addDays(today, -1)) })),
    // One state per day, in this order: read > away > frozen.
    h('div', { class: 'week', 'aria-label': 'Last 7 days' }, week.map((d) => {
      const state = dates.has(d) ? 'on' : away.has(d) ? 'away' : ss.frozen.has(d) ? 'frozen' : '';
      const name = { on: 'read', away: 'away', frozen: 'saved by a freeze', '': d === today ? 'not yet' : 'missed' }[state];
      return h('div', { class: `day${state ? ` ${state}` : ''}${d === today ? ' today' : ''}`, role: 'img', 'aria-label': `${new Date(`${d}T12:00`).toLocaleDateString(undefined, { weekday: 'long' })}: ${name}` },
        h('span', { class: 'dot', 'aria-hidden': 'true' }), h('span', { class: 'muted tiny', 'aria-hidden': 'true' }, new Date(`${d}T12:00`).toLocaleDateString(undefined, { weekday: 'narrow' })));
    })),
    h('button', { class: `freeze-pill${ss.bank ? '' : ' empty'}`, onclick: () => freezeSheet(ss) },
      ss.bank ? `❄ ${ss.bank} freeze${ss.bank === 1 ? '' : 's'} ready` : `No freezes ${ss.frozen.size ? 'left' : 'yet'} - ${daysToNextFreeze(st)} reading day${daysToNextFreeze(st) === 1 ? '' : 's'} to the next`),
    trip.until && h('p', { class: 'muted small' }, `Far from home until ${shortDate(trip.until)}. Your streak is safe.`));

  // Streak goals: the ones reached stay lit even after a streak ends (they count your best run).
  const best = ss.best;
  const next = MILESTONES.find((m) => m > st);
  const goals = h('div', { class: 'card goals' },
    h('div', { class: 'row' }, h('h2', { class: 'grow' }, 'Streak goals'),
      next && h('span', { class: 'muted small' }, `${next - st} day${next - st === 1 ? '' : 's'} to ${next}`)),
    h('div', { class: 'milestones' }, MILESTONES.map((m) => h('div', { class: `milestone${best >= m ? ' got' : ''}` },
      h('span', null, String(m)), h('span', { class: 'tiny' }, best >= m ? 'done' : 'days')))));

  // The thing to do today comes straight after the streak; goals sit below it.
  const hour = new Date().getHours();
  const hello = h('h1', { class: 'hello' }, hour < 5 ? 'Still up?' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening');
  countUp(streakCard.querySelector('.streak-num'), st);

  // One primary action: the focus hero comes first, everything else sits quieter below it.
  return h('div', { class: 'stack' },
    hello,
    !readToday && fbConfigured() && nudgeBanner(),
    book ? currentBookCard(book, readToday) : nextBookCard(),
    streakCard,
    fbConfigured() && homeFriends({ myStreak: st, openMe: () => go('me') }),
    goals,
    book && h('button', { class: 'btn ghost wide', onclick: addBookSheet }, '+ Save a book for later'),
    lesson && h('div', { class: 'card lesson-day' },
      h('div', { class: 'eyebrow' }, 'Lesson of the day'),
      h('p', { class: 'lesson-text' }, lesson.text),
      h('div', { class: 'muted' }, `from ${bookTitle(lesson.bookId)}`)));
}

// A squad-mate nudged you today: shown until you read or dismiss it.
function nudgeBanner() {
  const el = h('div', { class: 'nudge-banner', hidden: true, role: 'status' });
  myNudges().then((list) => {
    if (!list.length) return;
    const names = [...new Set(list.map((n) => `@${n.fromHandle}`))].join(', ');
    fill(el, h('span', { class: 'grow' }, `${names} nudged you 📖 5 minutes is enough.`),
      h('button', { class: 'icon-btn', 'aria-label': 'Dismiss', onclick: () => { el.remove(); dismissNudges(list); } }, '✕'));
    el.hidden = false;
  });
  return el;
}

function freezeSheet(ss) {
  sheet('Streak freezes', h('div', { class: 'stack' },
    h('p', { class: 'freeze-big' }, `❄ ${ss.bank} of ${FREEZE_MAX}`),
    h('p', null, `Every ${FREEZE_EVERY} days in a row earns a freeze (you can hold ${FREEZE_MAX}).`),
    h('p', null, 'If you miss a day, a freeze is used automatically and your streak keeps going. Days on a trip use Far from home instead.'),
    ss.frozen.size > 0 && h('p', { class: 'muted small' }, `Freezes have saved ${ss.frozen.size} day${ss.frozen.size === 1 ? '' : 's'} so far.`)));
}

function currentBookCard(book, readToday) {
  const today = localDate();
  const awayToday = awayDates(data.sessions).has(today);
  // Not during a trip: the read that started it holds the streak across the away days.
  const undoable = readToday && !farFromHome(data.sessions, today).until && data.sessions.some((s) => s.bookId === book.id && s.date === today && s.read === true);
  const start = h('button', { class: `btn wide focus-start${readToday ? '' : ' primary'}`, onclick: () => startSession(book) },
    h('span', { class: 'focus-start-ring', 'aria-hidden': 'true' }),
    readToday ? 'Read again' : 'Start 5-min focus');
  return h('div', { class: 'card current focus-hero' },
    h('div', { class: 'current-top' },
      cover(book),
      h('div', null,
        h('div', { class: 'eyebrow' }, 'Reading now'),
        h('h2', null, book.title),
        book.author && h('div', { class: 'muted' }, book.author))),
    readToday && h('div', { class: 'checkin done' },
      h('p', null, 'You read today ✓'),
      undoable && h('button', { class: 'link-btn', onclick: () => undoToday(book) }, 'Undo')),
    awayToday && !readToday && h('p', { class: 'muted small' }, 'Far from home today. Your streak is safe.'),
    start,
    h('div', { class: 'quiet-actions' },
      // Once there are session notes, they're what the notebook opens on - not a blank page.
      h('button', { class: 'link-btn', onclick: () => openMyBook(book.id, data.blocks.some((b) => b.bookId === book.id && b.sessionId) ? 'comments' : 'notebook') }, 'Notebook'),
      fbConfigured() && bookKeyOf(book) && h('button', { class: 'link-btn', onclick: () => openBookPageFor(book) }, 'Reviews'),
      h('button', { class: 'link-btn', onclick: () => finishSheet(book) }, 'Finished it')));
}

// Dev only: http://localhost:8790/?fast makes sessions 10 seconds, to test the whole flow quickly.
const FAST = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('fast');

// Today counts only after a 5-minute session runs down in the app (session.js).
// awayDays: this is the 10-minute read that switches on Far from home for that many days.
// Live sprints pass `sprint`: their own length, a roster, a share hook and their own close handling.
function startSession(book, { awayDays = 0, ...sprint } = {}) {
  const minutes = awayDays ? 10 : 5;
  const today = localDate();
  // The newest note's prompt is never asked twice in a row; nth rotates prompts within a day.
  const lastNote = data.blocks.filter((b) => b.bookId === book.id && b.promptId).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))[0];
  const nth = data.sessions.filter((s) => s.bookId === book.id && s.date === today && s.read === true).length;
  readingSession(book, {
    cover,
    prompt: pickPrompt({ bookId: book.id, date: today, nth, lastId: lastNote?.promptId || null }),
    recap: 'recap' in sprint ? sprint.recap : (() => { const r = recapFor(data.blocks, data.sessions, book.id); return r && { ...r, when: r.date ? dayLabel(r.date, today) : '' }; })(),
    durationMs: sprint.durationMs || (FAST ? 10_000 : minutes * 60 * 1000),
    roster: sprint.roster || null,
    share: sprint.share || null,
    stopped: awayDays ? 'Far from home won\'t be switched on.' : readingDates(data.sessions).has(today) ? 'This session won\'t be saved.' : sprint.stopped,
    complete: async () => {
      const today = localDate(); // the date it finished, even if it started before midnight
      // Saved even if today already counts (a second session, another tab): the streak counts days,
      // and the record keeps this session's minutes.
      const read = { id: crypto.randomUUID(), bookId: book.id, date: today, read: true, pages: 0, minutes };
      // Decided now, not when the sheet opened: the timer may cross midnight or another phone may have started a trip.
      const allowed = awayDays > 0 && farFromHome(await store.list('sessions'), today).canStart;
      const days = allowed ? Array.from({ length: awayDays }, (_, i) => awayRecord(book.id, addDays(today, i + 1))) : [];
      await store.saveMany('sessions', [read, ...days]);
      const note = !awayDays ? '' : allowed ? `Far from home is on until ${shortDate(days.at(-1).date)}. Your streak is safe.` : 'Today counts, but Far from home wasn\'t started: it\'s not available right now.';
      sprint.afterComplete?.();
      return { id: read.id, streak: streak(await store.list('sessions'), today), note };
    },
    addMinutes: async (id, minutes) => {
      if (await store.get('sessions', id)) await store.save('sessions', { id, minutes }); // undone meanwhile: leave it
    },
    setMood: async (id, mood) => {
      if (await store.get('sessions', id)) await store.save('sessions', { id, mood });
    },
    // A comment (or quote) block: the kinds every installed version already keeps and shows.
    saveNote: async ({ sessionId, text, promptId, kind }) => {
      await store.save('blocks', { bookId: book.id, type: kind === 'quote' ? 'quote' : 'comment', text, lesson: false, createdAt: Date.now(), sessionId, promptId });
    },
    onClose: (finished) => { sprint.onClose?.(finished); pendingRender = true; maybeRender(); },
  });
}

const shortDate = (d) => new Date(`${d}T12:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// Far from home: kept out of the way on purpose, at the very bottom of Me.
async function farFromHomeSheet() {
  const today = localDate();
  const sessions = await store.list('sessions');
  const trip = farFromHome(sessions, today);
  const book = currentBook();
  const body = h('div', { class: 'form' });
  const close = sheet('Far from home', body);
  if (trip.until) {
    body.append(h('p', null, `You're away until ${shortDate(trip.until)}. Your streak is safe.`),
      h('button', { class: 'btn', onclick: async () => {
        for (const s of sessions) if (s.away === true && !s.deleted && s.date >= today) await store.remove('sessions', s.id);
        close(); toast('Welcome back!');
      } }, 'I\'m back early'));
    return;
  }
  body.append(h('p', null, 'Going somewhere you can\'t read? Pick the days ahead and your streak waits for you. Those days don\'t add to it.'));
  if (!trip.canStart) { body.append(h('p', { class: 'muted small' }, `You can use this again from ${shortDate(trip.nextAllowed)}.`)); return; }
  if (!book) { body.append(h('p', { class: 'muted small' }, 'Start reading a book first.')); return; }
  const days = h('select', { 'aria-label': 'Days away' }, Array.from({ length: AWAY_MAX_DAYS }, (_, i) => h('option', { value: String(i + 1) }, `${i + 1} day${i ? 's' : ''}`)));
  body.append(days,
    h('p', { class: 'muted small' }, 'Starts tomorrow. To switch it on, read for 10 minutes now. After a trip you wait 14 days before the next one.'),
    h('button', { class: 'btn primary', onclick: () => { const awayDays = Number(days.value); close(); startSession(book, { awayDays }); } }, 'Read 10 minutes to start'));
}

async function undoToday(book) {
  const today = localDate();
  for (const s of data.sessions) if (s.bookId === book.id && s.date === today && s.read === true) await store.remove('sessions', s.id);
}

function nextBookCard() {
  const want = data.books.filter((b) => b.status === 'want').sort(byNewest);
  return h('div', { class: 'card' },
    h('h2', null, 'What are you reading next?'),
    want.length > 0 && h('div', { class: 'want-list' }, want.map((b) => h('div', { class: 'row' },
      cover(b, 'cover-xs'), h('span', { class: 'grow' }, b.title),
      h('button', { class: 'btn small primary', onclick: () => startReading(b) }, 'Start reading')))),
    h('button', { class: 'btn wide', onclick: addBookSheet }, '+ Add a book'));
}

async function startReading(book) {
  if (currentBook()) return toast(`Finish ${currentBook().title} first`);
  await store.save('books', { id: book.id, status: 'reading', startedAt: localDate() });
  toast(`Started ${book.title}`);
}

function finishSheet(book) {
  let rating = book.rating || 0;
  const starBox = h('div');
  const drawStars = () => starBox.replaceChildren(stars(rating, (n) => { rating = n; drawStars(); }));
  drawStars();
  const comment = h('textarea', { rows: '4', maxlength: '2000', placeholder: 'What did you think? Would you recommend it?' });
  comment.value = book.comment || '';
  const share = publicSwitch(book, book.publicReview !== false); // on by default for new finishes
  const close = sheet(`Finished ${book.title}!`, h('div', { class: 'form' },
    h('p', null, 'It goes on your trophy road. How was it?'),
    starBox,
    h('label', null, 'Your review', comment),
    share.el,
    h('button', { class: 'btn primary', onclick: async () => {
      if (!rating) return toast('Tap the stars to rate it');
      await store.save('books', { id: book.id, status: 'finished', finishedAt: book.finishedAt || localDate(), rating, comment: comment.value.trim(), publicReview: share.value() });
      await store.outboxBump(book.id);
      close();
      celebrate();
      go('home'); // straight to picking the next book
    } }, 'Add to trophy road')));
}

// "Post publicly" switch. Hidden (and false) when reviews are off or the book can't be matched.
function publicSwitch(book, initial) {
  if (!fbConfigured() || !bookKeyOf(book)) {
    const why = fbConfigured() ? h('p', { class: 'muted small' }, 'Private only - add the book from search to share reviews.') : null;
    return { el: why, value: () => book.publicReview === true };
  }
  const box = h('input', { type: 'checkbox', checked: initial });
  const who = syncer.state.handle ? `@${syncer.state.handle}` : 'your reader name';
  return {
    el: h('label', { class: 'switch-row' }, box,
      h('span', null, h('strong', null, 'Post publicly'), h('span', { class: 'muted small block' }, `Everyone in the beta will see your stars and review as ${who}.`))),
    value: () => box.checked,
  };
}

function celebrate() {
  confetti();
  toast('New trophy!');
}

// ---------- Add book ----------

function addBookSheet() {
  go('explore').then(() => document.querySelector('.search-input')?.focus());
}

// ---------- Notebook + comments ----------

// ---------- My Books ----------

function booksScreen() {
  const book = ui.bookView && data.books.find((b) => b.id === ui.bookView);
  if (book) return bookDiary(book);
  ui.bookView = null;
  const seg = (id, label) => h('button', { class: `seg${ui.booksSection === id ? ' on' : ''}`, onclick: () => { ui.booksSection = id; render(); } }, label);
  return h('div', { class: 'stack' },
    h('div', { class: 'segmented' }, seg('notes', 'Notes'), seg('shelf', 'Shelf'), seg('road', 'Trophy road')),
    ui.booksSection === 'road' ? trophyScreen()
      : ui.booksSection === 'notes' ? allNotesView({
        books: data.books, blocks: data.blocks, sessions: data.sessions, today: localDate(), cover,
        openBook: (id) => openMyBook(id, 'comments'),
        filter: ui.notesFilter, setFilter: (id) => { ui.notesFilter = id; render(); },
      })
        : shelf());
}

function shelf() {
  if (!data.books.length) {
    return h('div', { class: 'card hero' }, h('h2', null, 'No books yet'), h('p', { class: 'muted' }, 'Find any book in Explore and add it here.'),
      h('button', { class: 'btn primary', onclick: addBookSheet }, 'Find a book'));
  }
  const group = (status, title) => {
    const list = data.books.filter((b) => b.status === status).sort(byNewest);
    if (!list.length) return null;
    return h('section', null, h('h2', { class: 'section-title' }, `${title} · ${list.length}`),
      h('div', { class: 'stack' }, list.map((b) => {
        const written = data.blocks.filter((x) => x.bookId === b.id && ((x.text || '').trim() || x.drawingId)).length;
        return h('button', { class: 'book-row', onclick: () => openMyBook(b.id) }, cover(b, 'cover-sm'),
          h('span', { class: 'book-row-text' }, h('strong', null, b.title), h('span', { class: 'muted small' }, b.author || ''),
            h('span', { class: 'muted tiny' }, [written ? `${written} note${written === 1 ? '' : 's'}` : 'Notebook empty', b.rating ? '★'.repeat(b.rating) : ''].filter(Boolean).join(' · '))));
      })));
  };
  return h('div', { class: 'stack' }, group('reading', 'Reading now'), group('want', 'Want to read'), group('finished', 'Finished'),
    h('button', { class: 'btn ghost wide', onclick: addBookSheet }, '+ Add a book'));
}

function bookDiary(book) {
  const pages = pagesOf(data.blocks, book.id);
  const section = (id, label) => h('button', { class: `seg${ui.section === id ? ' on' : ''}`, onclick: async () => { await flushNotebook(); ui.section = id; render(); } }, label);
  const statusBtn = book.status === 'want'
    ? h('button', { class: 'btn small primary', onclick: () => startReading(book) }, 'Start reading')
    : book.status === 'reading' ? h('button', { class: 'btn small', onclick: () => finishSheet(book) }, 'Finished') : null;
  return h('div', { class: 'stack' },
    h('button', { class: 'link-btn back-link', onclick: async () => { await flushNotebook(); ui.bookView = null; render(); } }, '← My Books'),
    h('div', { class: 'journal-head' }, cover(book, 'cover-sm'),
      h('div', { class: 'grow' }, h('h2', null, book.title), book.author && h('div', { class: 'muted' }, book.author),
        h('div', { class: 'actions tight' }, statusBtn,
          bookKeyOf(book) && h('button', { class: 'btn small', onclick: () => openBookPageFor(book) }, 'Book page'),
          book.status === 'finished' && h('button', { class: 'btn small', onclick: () => trophySheet(book) }, 'My review'),
          h('button', { class: 'icon-btn', 'aria-label': `Remove ${book.title}`, onclick: () => removeWholeBook(book) }, icon('trash'))))),
    h('div', { class: 'segmented' }, section('notebook', 'Notebook'), section('comments', 'Notes')),
    ui.section === 'comments' // route key kept from 3.2; the tab is called Notes now
      ? commentsView({ book, blocks: data.blocks, sessions: data.sessions, today: localDate(), learn: {
        top: h('div', { class: 'stack tight' }, progressRow(book),
          bookKeyOf(book) && book.status !== 'want' && h('button', { class: 'btn ghost wide', onclick: () => teachSheet(book) }, 'Teach someone one idea from this book')),
        tools: (note, isLesson) => noteTools(note, book, { isLesson }),
        after: othersSection(bookKeyOf(book), book),
      } })
      : notebookView({
        book, pages, pageIndex: ui.page[book.id] ?? Math.max(0, pages.length - 1),
        setPage: (i) => { ui.page[book.id] = i; render(); }, quiet, isBusy: busy,
      }));
}

// ---------- Trophy road ----------

function trophyScreen() {
  const done = data.books.filter((b) => b.status === 'finished').sort((a, b) => (b.finishedAt || '').localeCompare(a.finishedAt || '') || byNewest(a, b));
  const next = currentBook();
  const rated = done.filter((b) => b.rating);
  const avg = rated.length ? (rated.reduce((n, b) => n + b.rating, 0) / rated.length).toFixed(1) : '-';

  const nodes = [...(next ? [{ book: next, ghost: true }] : []), ...done.map((book) => ({ book }))];
  const STEP = 132, TOP = 70;
  const height = TOP + Math.max(1, nodes.length) * STEP;
  const xs = (i) => (i % 2 ? 72 : 28);
  let d = '';
  nodes.forEach((_, i) => {
    const y = TOP + i * STEP;
    if (i === 0) d = `M ${xs(0)} ${y}`;
    else { const py = TOP + (i - 1) * STEP; d += ` C ${xs(i - 1)} ${py + STEP / 2}, ${xs(i)} ${y - STEP / 2}, ${xs(i)} ${y}`; }
  });

  return h('div', { class: 'stack' },
    h('div', { class: 'card trophy-stats' },
      h('div', null, h('div', { class: 'big' }, String(done.length)), h('div', { class: 'muted' }, done.length === 1 ? 'book read' : 'books read')),
      h('div', null, h('div', { class: 'big' }, `${avg}★`), h('div', { class: 'muted' }, 'average rating')),
      h('div', null, h('div', { class: 'big' }, String(data.blocks.filter(isLessonBlock).length)), h('div', { class: 'muted' }, 'lessons kept'))),
    nodes.length ? h('div', { class: 'road', style: `height:${height}px` },
      s('svg', { class: 'road-path', viewBox: `0 0 100 ${height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        s('path', { d, fill: 'none', 'vector-effect': 'non-scaling-stroke' })),
      nodes.map(({ book, ghost }, i) => h('button', {
        class: `node${ghost ? ' ghost' : ''}`, style: `top:${TOP + i * STEP - 52}px;left:${xs(i)}%`,
        onclick: () => (ghost ? openMyBook(book.id) : trophySheet(book)),
      },
      cover(book, 'cover-sm'),
      h('span', { class: 'node-title' }, book.title),
      ghost ? h('span', { class: 'node-sub' }, 'Reading now…') : stars(book.rating)))) :
      h('div', { class: 'card' }, h('p', null, 'Finish a book to place your first trophy.')));
}

function trophySheet(book) {
  const lessons = data.blocks.filter((b) => b.bookId === book.id && isLessonBlock(b)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  let rating = book.rating || 0;
  const starBox = h('div');
  const comment = h('textarea', { rows: '4', maxlength: '2000', placeholder: 'Your review' });
  comment.value = book.comment || '';
  const drawStars = () => starBox.replaceChildren(stars(rating, (n) => { rating = n; drawStars(); }));
  drawStars();
  const share = publicSwitch(book, book.publicReview === true); // books finished before 1.2 stay private
  const close = sheet(book.title, h('div', { class: 'form' },
    h('div', { class: 'trophy-head' }, cover(book), h('div', null,
      book.author && h('div', null, book.author),
      h('div', { class: 'muted small' }, `Finished ${book.finishedAt || ''}`))),
    starBox,
    h('label', null, 'Review', comment),
    share.el,
    lessons.length > 0 && h('div', null, h('div', { class: 'eyebrow' }, 'Lessons'), lessons.map((l) => h('p', { class: 'lesson-text small' }, l.text))),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', onclick: async () => {
        await store.save('books', { id: book.id, rating, comment: comment.value.trim(), publicReview: share.value() });
        await store.outboxBump(book.id);
        close();
        toast('Saved');
      } }, 'Save'),
      fbConfigured() && bookKeyOf(book) && h('button', { class: 'btn', onclick: () => { close(); openBookPageFor(book); } }, '★ Reviews'),
      h('button', { class: 'btn', onclick: () => { close(); openMyBook(book.id); } }, 'Open notebook'),
      h('button', { class: 'btn ghost', onclick: async () => { if (await removeWholeBook(book)) close(); } }, 'Remove'))));
}

// Any book, any status. The confirm says how much is written, so the right copy gets removed.
async function removeWholeBook(book) {
  const mine = data.blocks.filter((x) => x.bookId === book.id);
  const written = mine.filter((x) => (x.text || '').trim() || x.drawingId).length;
  if (!(await ask(`Remove "${book.title}"?${written ? ` The ${written} page${written === 1 ? '' : 's'} and comment${written === 1 ? '' : 's'} you wrote go with it.` : ''}`, { yes: 'Remove', danger: true }))) return false;
  for (const b of mine) await store.remove('blocks', b.id);
  await store.remove('books', book.id);
  await forgetShared(mine); // shared notes come down with the book
  await store.outboxBump(book.id); // the outbox sees the tombstone and deletes any public review
  // ...then any other copy of the same book re-asserts its review (drained in order: delete, upsert).
  const key = bookKeyOf(book);
  for (const other of data.books) if (other.id !== book.id && key && bookKeyOf(other) === key) await store.outboxBump(other.id);
  ui.bookView = null;
  toast(`Removed ${book.title}`);
  return true;
}



// ---------- Settings ----------

function settingsScreen() {
  const box = h('div', { class: 'stack' });
  (async () => {
    const st = await store.status();
    const persisted = (await navigator.storage?.persisted?.()) ?? false;
    const logEntries = await store.getMeta('syncLog', []);
    const drawingsWaiting = (await store.pendingDrawings()).length;
    const ds = syncer.state;
    const fileIn = h('input', { type: 'file', accept: 'application/json,.json', class: 'hidden-input', onchange: (e) => restoreFrom(e.target.files[0]) });

    // Native append() would print a skipped card (false) as the word "false", so filter first.
    box.append(...[
      fbConfigured() && accountCard(ds, { uid: await store.getMeta('ownerUid', ''), email: await store.getMeta('ownerEmail', '') }),
      fbConfigured() && ds.admin && adminPanel(),
      fbConfigured() && friendsCard({ cover, rerender: render }),
      h('div', { class: 'card' },
        h('h2', null, 'Backup file'),
        h('p', { class: 'muted small' }, 'A single file with everything, drawings included. Save it to Drive or send it to yourself.'),
        h('div', { class: 'actions' },
          h('button', { class: 'btn', onclick: downloadBackup }, 'Download backup'),
          h('button', { class: 'btn', onclick: () => fileIn.click() }, 'Restore from file'), fileIn),
        h('p', { class: 'muted small' }, 'Restoring only adds what is missing - it never changes or deletes anything you already have.')),
      remindersCard(),
      h('details', { class: 'help' }, h('summary', null, 'Help and troubleshooting'), h('div', { class: 'stack' },
      st.cloud ? h('div', { class: 'card' },
        h('h2', null, 'Where your diary is saved'),
        h('p', { class: 'small' }, st.pending ? `${st.pending} change${st.pending === 1 ? '' : 's'} waiting to save to your account.` : `Saved to your reader account · ${ago(st.lastSyncOk)}. Nothing to do: it saves by itself.`),
        h('p', { class: 'muted small' }, drawingsWaiting
          ? `${drawingsWaiting} drawing${drawingsWaiting === 1 ? '' : 's'} not backed up yet. Drawings are kept in your own Google Drive.`
          : 'Drawings are kept in your own Google Drive.'),
        drawingsWaiting > 0 && h('div', { class: 'actions' },
          h('button', { class: 'btn primary', onclick: () => syncer.syncNow({ interactive: true }).then(render) }, 'Back up drawings'))) :
      h('div', { class: 'card' },
        h('h2', null, 'Google Drive backup'),
        !isConfigured() ? h('p', null, 'Not set up yet. Everything is saved on this phone; use "Download backup" until Drive is connected.') :
          h('div', null,
            h('p', null, ds.drive === 'connected' ? `Connected as ${ds.email}` : ds.drive === 'needs-confirm' ? `Signed in as ${ds.email}. Back up this diary to that account?` : 'Not connected.'),
            h('p', { class: 'muted small' }, `Last saved to Drive: ${ago(st.lastSyncOk)}${st.pending > 0 ? ` · ${st.pending} changes waiting` : ''}`),
            ds.error && h('p', { class: 'muted small' }, `Last problem: ${ds.error}`),
            h('div', { class: 'actions' },
              ds.drive === 'needs-confirm'
                ? h('button', { class: 'btn primary', onclick: () => syncer.confirmAccount().then(render) }, `Yes, use ${ds.email}`)
                : h('button', { class: 'btn primary', onclick: () => syncer.syncNow({ interactive: true }).then(render) }, ds.drive === 'connected' ? 'Sync now' : 'Connect Google Drive')))),
      h('div', { class: 'card' },
        h('h2', null, 'Get book ideas'),
        h('p', { class: 'muted small' }, 'Copies your ratings, comments and lessons as text. Paste it to Claude and ask what to read next.'),
        h('button', { class: 'btn', onclick: exportForClaude }, 'Export for Claude')),
      h('div', { class: 'card' },
        h('h2', null, 'Storage'),
        h('p', { class: 'small' }, persisted ? 'Chrome agreed to keep this app\'s data (best effort).' : 'Chrome has not promised to keep this app\'s data. The Drive backup is what really protects it.'),
        h('details', null, h('summary', null, 'Sync log'),
          logEntries.length ? h('ul', { class: 'log' }, logEntries.map((e) => h('li', null, `${new Date(e.time).toLocaleString()} · ${e.op} · ${e.ok ? 'ok' : 'failed'}${e.code ? ` · ${e.code}` : ''}`))) : h('p', { class: 'muted small' }, 'Nothing yet.'),
          h('button', { class: 'btn small', onclick: () => navigator.clipboard?.writeText(JSON.stringify(logEntries, null, 1)).then(() => toast('Copied')) }, 'Copy log'))))),
      h('p', { class: 'center' }, h('button', { class: 'link-btn muted small', onclick: farFromHomeSheet }, 'Far from home?')),
      h('p', { class: 'muted small center' }, `Reading Diary ${VERSION}`)].filter(Boolean));
  })();
  return box;
}

function accountCard(ds, owner) {
  const privacy = h('a', { href: 'privacy.html', target: '_blank', rel: 'noopener', class: 'muted small' }, 'Privacy: what is public and how to delete it');
  // Who this diary belongs to - shown whenever the phone is bound to an account.
  const who = owner.uid && h('div', { class: 'whoami' },
    h('div', { class: 'whoami-name' }, ds.handle ? `@${ds.handle}` : 'No reader name yet'),
    h('div', { class: 'muted small' }, owner.email || ds.email || 'Google account'));
  const signOutBtn = owner.uid && h('button', { class: 'btn', onclick: signOutSheet }, 'Sign out');
  let body;
  const deleteBtn = h('button', { class: 'btn ghost', onclick: deleteAccountSheet }, 'Delete my account');
  if (ds.account === 'ready') {
    body = [
      h('p', { class: 'muted small' }, 'Members see your stars and review on books you finish with "Post publicly" on. Everything else in this diary stays private.'),
      deleteBtn,
    ];
  } else if (ds.account === 'needs-handle') {
    body = [h('p', null, 'Pick your reader name to share reviews.'),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => handleSheet(render) }, 'Pick a name'), deleteBtn)];
  } else if (ds.account === 'wrong-account') {
    // Not a dead end: the diary on this phone can still be saved to a file, or cleared.
    body = [h('p', null, 'This diary belongs to a different Google account. Sign in with that one to back up and share reviews.'),
      h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: downloadBackup }, 'Download backup')),
      erasePhoneControl()];
  } else if (owner.uid && (!ds.checked || ds.account === 'checking')) {
    body = [h('p', { class: 'muted small' }, 'Connecting to your account…')]; // never a fake "Sign in"
  } else {
    body = [h('p', null, 'Sign in with Google to back up your diary and share reviews with other readers.'),
      h('button', { class: 'btn primary', onclick: () => syncer.syncNow({ interactive: true }).then(render) }, 'Sign in with Google')];
  }
  return h('div', { class: 'card' }, h('h2', null, 'Reader account'), who, body, signOutBtn && h('div', { class: 'actions' }, signOutBtn), privacy);
}

// "Erase this phone", always in two taps, always saying what it does not do.
function erasePhoneControl(onError = (text) => toast(text)) {
  const warn = h('p', { class: 'note', hidden: true }, 'This clears the diary from this phone only. Anything not yet saved to your account is lost, and nothing is checked as backed up first. Nothing is removed from the cloud.');
  let armed = false;
  const btn = h('button', { class: 'btn ghost wide', onclick: async () => {
    if (!armed) { armed = true; warn.hidden = false; btn.textContent = 'Yes, erase this phone'; btn.classList.add('danger'); return; }
    btn.disabled = true;
    try { await syncer.erasePhone(); location.reload(); } catch (e) { btn.disabled = false; onError(eraseMessage(e)); }
  } }, 'Erase this phone');
  return h('div', { class: 'stack tight' }, warn, btn);
}

function deleteAccountSheet() {
  const steps = h('ul', { class: 'steps-live' });
  const msg = h('p', { class: 'note', hidden: true });
  const fail = (text) => { msg.hidden = false; msg.textContent = text; };
  const go = h('button', { class: 'btn danger', disabled: true }, 'Delete account and diary');
  const backup = h('button', { class: 'btn', onclick: async () => {
    backup.disabled = true;
    await downloadBackup();
    backup.disabled = false;
    go.disabled = false;
  } }, 'Download backup first');
  const noBackup = h('button', { class: 'link-btn', onclick: () => { go.disabled = false; noBackup.hidden = true; } }, 'I don\'t need a backup');
  go.onclick = async () => {
    go.disabled = backup.disabled = true;
    noBackup.hidden = true;
    msg.hidden = true;
    steps.replaceChildren();
    try {
      await syncer.deleteAccount({ say: (t) => steps.append(h('li', null, t)) });
      steps.append(h('li', null, 'Done.'));
      setTimeout(() => location.reload(), 900);
    } catch (e) {
      fail(eraseMessage(e));
      // Past the point of no return the erase screen takes over; before it, nothing changed.
      const started = await store.getMeta('eraseStage', '').catch(() => 'wipe');
      if (started) { go.textContent = 'Continue'; go.disabled = false; go.onclick = () => location.reload(); }
      else go.disabled = backup.disabled = false;
    }
  };
  sheet('Delete my account', h('div', { class: 'form' },
    h('p', null, 'This removes, for good:'),
    h('ul', { class: 'plain-list' },
      h('li', null, 'your reviews, your friends and the reading card they see'),
      h('li', null, 'the diary saved in your account, and your drawings in Google Drive'),
      h('li', null, 'the diary on this phone, and your sign-in')),
    h('p', { class: 'muted small' }, 'What stays: your reader name stays reserved so nobody can pretend to be you, and books you added to the shared list keep their title and author. Another phone signed in to this account keeps its copy until you erase it there; if it is open right now it can put drawings back into your Drive for up to an hour.'),
    backup, noBackup, steps, msg, go));
}

// The only screen while a deletion is unfinished: no tabs, no syncing, no sign-out.
function eraseScreen(stage) {
  document.body.classList.add('gated');
  const steps = h('ul', { class: 'steps-live' });
  const msg = h('p', { class: 'note', hidden: true });
  const fail = (text) => { msg.hidden = false; msg.textContent = text; };
  const reload = h('button', { class: 'btn wide', hidden: true, onclick: () => location.reload() }, 'Reload');
  const box = h('div', { class: 'gate' });
  const done = () => fill(box, h('h1', null, 'Your account is deleted'), h('p', null, 'Everything was removed and this phone is clear.'),
    h('button', { class: 'btn primary', onclick: () => location.reload() }, 'OK'));
  const stuck = (e) => { fail(eraseMessage(e)); if (e.kind === 'blocked') reload.hidden = false; };

  if (stage === 'wipe') {
    fill(box, h('h1', null, 'Almost done'), h('p', null, 'Your account is deleted. Clearing this phone…'), msg, reload);
    syncer.erasePhone().then(done, stuck);
  } else {
    let driveFailed = false;
    const finish = h('button', { class: 'btn primary wide', onclick: () => run(false) }, 'Finish deleting');
    const skip = h('button', { class: 'btn wide', hidden: true, onclick: () => run(true) }, 'Finish without removing drawings');
    const run = async (skipDrive) => {
      finish.disabled = skip.disabled = true;
      msg.hidden = true;
      steps.replaceChildren();
      try { await syncer.deleteAccount({ say: (t) => steps.append(h('li', null, t)), skipDrive }); done(); } catch (e) {
        stuck(e);
        if (e.kind === 'drive') {
          if (driveFailed) { skip.hidden = false; fail(`${eraseMessage(e)} Or finish without them and remove them yourself: in Google Drive open Settings, Manage apps, Reading Diary, Delete hidden app data.`); }
          driveFailed = true;
        }
        finish.disabled = skip.disabled = false;
      }
    };
    fill(box, h('h1', null, 'Deleting isn\'t finished'),
      h('p', null, 'Deleting this account was started and has not finished. Nothing new can be saved to it. Finish it here, or clear this phone.'),
      finish, skip, steps, msg, reload,
      h('button', { class: 'btn wide', onclick: downloadBackup }, 'Download backup'),
      erasePhoneControl(fail));
  }
  fill(main(), box);
}

function signOutSheet() {
  const steps = h('ul', { class: 'steps-live' });
  const out = h('div', { class: 'form' });
  const go = h('button', { class: 'btn primary', onclick: run }, 'Sign out');
  out.append(
    h('p', null, 'Everything in this diary is saved to your account first (drawings to your Google Drive). Then this phone is cleared so someone else can sign in. Sign back in any time to get it all back.'),
    steps, go);
  const close = sheet('Sign out', out);
  async function run() {
    go.disabled = true;
    go.textContent = 'Working…';
    steps.replaceChildren();
    try {
      await syncer.signOut((t) => steps.append(h('li', null, t)));
      steps.append(h('li', null, 'Done - restarting…'));
      setTimeout(() => location.reload(), 600);
    } catch (e) {
      steps.append(h('li', { class: 'bad' }, e.message));
      go.disabled = false;
      go.textContent = e.reload ? 'Reload' : 'Try again';
      if (e.reload) go.onclick = () => location.reload();
      if (!out.querySelector('.backup-escape')) {
        out.append(h('div', { class: 'backup-escape' },
          h('p', { class: 'muted small' }, 'Nothing was deleted. You can also keep a copy on this phone:'),
          h('button', { class: 'btn', onclick: downloadBackup }, 'Download backup')));
      }
    }
  }
  return close;
}

async function downloadBackup() {
  const snap = await store.snapshot();
  const used = new Set(snap.blocks.filter((b) => !b.deleted && b.drawingId).map((b) => b.drawingId));
  const drawings = [];
  for (const id of used) {
    const d = await store.getDrawing(id);
    if (!d) continue;
    const bytes = new Uint8Array(await d.blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    drawings.push({ id, webp: btoa(bin) });
  }
  const json = JSON.stringify({ app: 'reading-diary', schemaVersion: 1, exportedAt: new Date().toISOString(), ...snap, drawings });
  const a = h('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: `reading-diary-${localDate()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('Backup downloaded');
}

async function restoreFrom(file) {
  if (!file) return;
  if (file.size > 200 * 1024 * 1024) return toast('That file is too big to be a backup');
  let parsed;
  try { parsed = JSON.parse(await file.text()); } catch { return toast('That is not a backup file'); }
  const maxT = Math.max(Date.now(), await store.getMeta('highestT', 0));
  const { data: clean, errors, fatal } = validateBackup(parsed, { maxT });
  if (fatal) return toast(errors[0]);
  if (!clean.books.length && !clean.blocks.length && !clean.sessions.length) return toast(errors[0] || 'Nothing to restore');
  const added = await store.restore(clean);
  toast(`Added ${added.books} books, ${added.blocks} entries${errors.length ? ` (${errors.length} skipped)` : ''}`);
  render();
}

async function exportForClaude() {
  const lines = ['My reading so far (from my Reading Diary):', ''];
  const books = [...data.books].sort((a, b) => (a.finishedAt || '9').localeCompare(b.finishedAt || '9'));
  for (const b of books) {
    lines.push(`## ${b.title}${b.author ? ` - ${b.author}` : ''}`);
    lines.push(`Status: ${b.status}${b.rating ? ` · My rating: ${b.rating}/5` : ''}`);
    if (b.comment) lines.push(`My comment: ${b.comment}`);
    const notes = data.blocks.filter((x) => x.bookId === b.id && ['comment', 'text', 'quote', 'lesson'].includes(x.type))
      .sort((x, y) => (x.createdAt || 0) - (y.createdAt || 0));
    for (const n of notes) lines.push(`- ${isLessonBlock(n) ? 'Lesson' : 'Comment'}: ${n.text}`);
    lines.push('');
  }
  lines.push('Based on what I liked and what I learned, what should I read next? Give me 5 options and say why each fits me.');
  const text = lines.join('\n');
  try {
    if (navigator.share) await navigator.share({ title: 'My reading', text });
    else { await navigator.clipboard.writeText(text); toast('Copied - paste it to Claude'); }
  } catch { /* share sheet dismissed */ }
}

// ---------- Shell ----------

// Explore: while the search box has focus, background changes wait (redrawing would close the keyboard).
function exploreTab() {
  const el = exploreScreen(exploreCtx);
  busy.current = () => !!document.activeElement?.classList?.contains('search-input');
  return el;
}

// What the Sprints and Squad tabs need from the app.
const togetherCtx = {
  currentBook: () => currentBook(),
  go: (tab) => go(tab),
  pickName: () => handleSheet(() => render()),
  redraw: () => render(),
  runSession: (book, opts) => startSession(book, opts),
};
const SCREENS = {
  home: nowScreen, explore: exploreTab, books: booksScreen, me: settingsScreen,
  sprints: () => sprintsScreen(togetherCtx), squad: () => squadScreen(togetherCtx),
};

async function renderPill() {
  const pill = document.getElementById('pill');
  const st = await store.status();
  const ds = syncer.state;
  let cls = 'grey', text = 'Saved on this phone · Drive not set up';
  if (st.cloud) {
    // 2.0: the diary saves to the reader account by itself. Drive only matters for drawings.
    const n = st.pending;
    const drawings = (await store.pendingDrawings()).length;
    if (ds.account === 'wrong-account') { cls = 'red'; text = 'Different Google account - tap for details'; }
    else if (n && !navigator.onLine) { cls = 'amber'; text = `${n} change${n === 1 ? '' : 's'} on this phone · will save when online`; }
    else if (ds.stuck) { cls = 'red'; text = `${ds.stuck} change${ds.stuck === 1 ? '' : 's'} couldn't be saved · kept on this phone`; }
    else if (n || ds.cloudSyncing) { cls = 'amber'; text = 'Saving…'; }
    else if (drawings && !hasDriveToken()) { cls = 'amber'; text = `Back up ${drawings} drawing${drawings === 1 ? '' : 's'} · tap`; }
    else { cls = 'green'; text = st.lastSyncOk ? `Saved · ${ago(st.lastSyncOk)}` : 'Saved'; }
    pill.className = `pill ${cls}`;
    pill.textContent = text;
    pill.hidden = cls === 'green'; // all saved: nothing to say
    pill.dataset.action = drawings && !hasDriveToken() ? 'drawings' : '';
    return;
  }
  if (isConfigured()) {
    if (ds.drive === 'wrong-account' || ds.account === 'wrong-account') { cls = 'red'; text = 'Different Google account - tap for details'; }
    else if (ds.drive === 'needs-confirm') { cls = 'amber'; text = `Back up to ${ds.email}? Tap to confirm`; }
    else if (ds.drive === 'disconnected') { cls = 'red'; text = 'Drive disconnected - tap to reconnect'; }
    else if (ds.drive !== 'connected') {
      // Signed out just means no fresh Google token yet; the truth is what's waiting.
      if (st.pending > 0) { cls = 'amber'; text = `${st.pending} change${st.pending === 1 ? '' : 's'} not backed up · tap to save`; }
      else if (st.lastSyncOk) { cls = 'green'; text = `Saved to Drive · ${ago(st.lastSyncOk)}`; }
      else { cls = 'amber'; text = 'Tap to connect Google Drive'; }
    }
    else if (ds.syncing) { cls = 'amber'; text = 'Saving to Drive…'; }
    else if (st.pending > 0) { cls = 'amber'; text = `Not backed up yet · ${st.pending} change${st.pending === 1 ? '' : 's'}`; }
    else { cls = 'green'; text = `Saved to Drive · ${ago(st.lastSyncOk)}`; }
  }
  pill.className = `pill ${cls}`;
  pill.textContent = text;
  pill.hidden = false;
}

function setupShell() {
  const nav = document.querySelector('.tabbar');
  nav.replaceChildren(...TABS.map((t) => h('button', { 'data-tab': t.id, onclick: () => go(t.id) }, h('span', { class: 'tab-icon' }, icon(t.icon)), h('span', null, t.label))));
  document.getElementById('pill').after(h('div', { class: 'top-actions' },
    h('button', { class: 'top-btn', 'data-tab': 'explore', 'aria-label': 'Explore books', onclick: () => go('explore') }, icon('search')),
    h('button', { class: 'top-btn', 'data-tab': 'me', 'aria-label': 'Me and settings', onclick: () => go('me') }, icon('person'))));
  document.getElementById('pill').addEventListener('click', async (e) => {
    const d = syncer.state.drive;
    if (e.currentTarget.dataset.action === 'drawings') { await syncer.syncNow({ interactive: true }); renderPill(); return; }
    if (!(await store.getMeta('migratedV2', false)) && (d === 'disconnected' || d === 'signed-out')) syncer.syncNow({ interactive: true });
    else go('me');
  });
  setInterval(renderPill, 30000);
}

// ---------- Reading reminders (no server: Chrome's Periodic Background Sync wakes the worker) ----------

const REMINDER_TAG = 'read-reminder';
const REMINDER_INTERVAL = 12 * 60 * 60 * 1000;

// What is really true right now - never just what was switched on earlier.
async function reminderStatus() {
  if (!('serviceWorker' in navigator) || !('Notification' in window)) return { ok: false, why: 'This browser can\'t show reminders.' };
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg || !('periodicSync' in reg)) return { ok: false, why: 'Reminders need Chrome on Android, with Reading Diary installed to your home screen.' };
  // The new worker (with the reminder code) only takes over once the update is accepted.
  if (reg.waiting) return { ok: false, why: 'Tap "A new version is ready" at the top first, then switch reminders on here.' };
  if (reg.active && !reg.active.scriptURL.endsWith('/sw.js')) return { ok: false, why: "Reminders aren't available in this browser." };
  const periodic = await navigator.permissions.query({ name: 'periodic-background-sync' }).then((p) => p.state).catch(() => 'denied');
  const tags = await reg.periodicSync.getTags().catch(() => []);
  return { ok: true, reg, notif: Notification.permission, periodic, registered: tags.includes(REMINDER_TAG), on: await store.getMeta('remindersOn', false) };
}

// On every launch: if reminders are meant to be on but the browser dropped them, put them back.
async function reconcileReminders(reg) {
  try {
    if (!(await store.getMeta('remindersOn', false)) || !('periodicSync' in reg) || Notification.permission !== 'granted') return;
    const tags = await reg.periodicSync.getTags();
    if (!tags.includes(REMINDER_TAG)) await reg.periodicSync.register(REMINDER_TAG, { minInterval: REMINDER_INTERVAL });
  } catch { /* permission withdrawn: the card says so */ }
}

async function setReminders(on) {
  const st = await reminderStatus();
  if (!st.ok) return toast(st.why);
  if (!on) {
    await st.reg.periodicSync.unregister(REMINDER_TAG).catch(() => {});
    await store.setMeta('remindersOn', false);
    return;
  }
  if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') {
    return toast('Notifications are off for Reading Diary - allow them in your phone\'s settings.');
  }
  try {
    await st.reg.periodicSync.register(REMINDER_TAG, { minInterval: REMINDER_INTERVAL });
    await store.setMeta('remindersOn', true);
    toast('Reminders on');
  } catch {
    toast('Chrome didn\'t allow background reminders. Install the app to your home screen and open it from there.');
  }
}

function remindersCard() {
  const box = h('div', { class: 'card' }, h('h2', null, 'Reading reminders'), h('p', { class: 'muted small' }, 'Checking…'));
  reminderStatus().then((st) => {
    if (!st.ok) { box.replaceChildren(h('h2', null, 'Reading reminders'), h('p', { class: 'small' }, st.why)); return; }
    const active = st.on && st.registered && st.notif === 'granted';
    const sw = h('input', { type: 'checkbox', checked: active });
    sw.addEventListener('change', async () => { sw.disabled = true; await setReminders(sw.checked); render(); });
    const state = active ? 'On. If you haven\'t read yet, your phone reminds you about once a day.'
      : st.on && st.notif !== 'granted' ? 'Notifications for Reading Diary seem to be blocked - check your phone\'s settings, then switch this on again.'
        : st.on && !st.registered ? 'Chrome dropped the reminder - switch it off and on again.' : 'Off.';
    fill(box,
      h('h2', null, 'Reading reminders'),
      h('label', { class: 'switch-row' }, sw, h('span', null, h('strong', null, 'Remind me to read'), h('span', { class: 'muted small block' }, state))),
      h('p', { class: 'muted small' }, 'Chrome decides the exact time (roughly daily, more reliable the more you use the app). Never at night, at most once a day, and only on days you haven\'t read. Opening the app asks too.'),
      st.notif === 'granted' && h('button', { class: 'btn small', onclick: async () => {
        const reg = await navigator.serviceWorker.ready;
        await reg.showNotification('Test reminder', { body: 'This is what a reading reminder looks like.', tag: 'read-reminder-test', icon: 'icons/icon-192.png' });
      } }, 'Send a test reminder'));
  });
  return box;
}

function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (new URLSearchParams(location.search).has('emu')) return; // emulator testing: always fresh files
  let updating = false;
  // Classic, never a module worker: see the top of sw.js for how that stranded phones on 2.0.
  navigator.serviceWorker.register('sw.js')
    .then((reg) => {
    reconcileReminders(reg);
    // Updates install themselves: people never noticed the bar and stayed on old versions.
    // Right away if one is waiting as the app opens (nothing is in progress yet), otherwise the
    // next time the app is hidden - never during a reading session, and after the notebook is saved.
    const apply = (w) => { updating = true; w.postMessage('skipWaiting'); };
    const offer = (w) => {
      const bar = document.getElementById('update');
      bar.hidden = false;
      bar.onclick = () => apply(w);
    };
    if (reg.waiting && navigator.serviceWorker.controller) apply(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w.addEventListener('statechange', () => { if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w); });
    });
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState === 'visible') { reg.update().catch(() => {}); return; } // look for a new version
      // Not with a sheet open either: a half-written review there isn't saved anywhere yet.
      if (!reg.waiting || !navigator.serviceWorker.controller || sessionOpen() || document.getElementById('sheets').children.length) return;
      await flushNotebook();
      apply(reg.waiting);
    });
  }).catch(() => {});
  // Reload only for an update he accepted - not when the first install claims the page.
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updating) { updating = false; location.reload(); } });
}

// Runs once per diary (1.4.1): removes empty copies of a book added twice. See dedupe.js for the
// rules; the removals sync to Drive as ordinary deletions, so other devices follow.
async function cleanUpDuplicates() {
  if (await store.getMeta('dedupe-v1', false)) return;
  const [books, blocks, sessions] = await Promise.all([store.all('books'), store.all('blocks'), store.all('sessions')]);
  if (!books.length) return; // nothing here yet (fresh phone before its first sync): check next time
  const plan = dedupePlan(books, blocks);
  for (const { from, to } of plan.moveSessions) {
    for (const s of sessions) if (!s.deleted && s.bookId === from) await store.save('sessions', { id: s.id, bookId: to });
  }
  for (const { id, status } of plan.setStatus) await store.save('books', { id, status });
  for (const id of plan.remove) {
    for (const b of blocks) if (!b.deleted && b.bookId === id) await store.remove('blocks', b.id);
    // No review-outbox bump: the empty copy had no rating, and both copies share one public
    // review slot, so "delete the removed copy's review" would wipe the kept copy's review.
    await store.remove('books', id);
  }
  await store.setMeta('dedupe-v1', true);
  if (plan.remove.length) toast(plan.remove.length === 1 ? 'Removed an empty duplicate book' : `Removed ${plan.remove.length} empty duplicate books`);
}

async function boot() {
  // GitHub Pages can't send X-Frame-Options, and CSP frame-ancestors doesn't work in a <meta>,
  // so refuse to run inside someone else's frame (clickjacking).
  if (window.top !== window.self) {
    clear(main()).append(h('div', { class: 'card' }, h('p', null, 'Open Reading Diary directly: '), h('a', { href: location.href, target: '_top' }, location.href)));
    return;
  }
  try {
    await store.open();
  } catch (e) {
    clear(main()).append(h('div', { class: 'card' }, h('h2', null, 'Could not open your diary'), h('p', null, e.message)));
    return;
  }
  navigator.storage?.persist?.().catch(() => {});
  if (await store.getMeta('deleteJob', false)) await store.setMeta('deleteJob', false); // 2.5 and earlier; replaced by eraseStage
  // An unfinished account deletion comes before everything else: no shell, no syncing.
  const eraseStage = await store.getMeta('eraseStage', '');
  if (eraseStage) { setupServiceWorker(); eraseScreen(eraseStage); return; }
  try { const t = localStorage.getItem('rd-tab'); const tab = OLD_TABS[t] || t; if (SCREENS[tab]) ui.tab = tab; } catch { /* ignore */ }
  setupShell();
  store.onChange(() => {
    renderPill();
    schedulePublish(); // friends see your streak and current book; sent only when it changed
    scheduleDays(); // your squad sees which days you read; sent only when they changed
    if (quietDepth > 0) return; // his own notebook typing - the page is already showing it
    pendingRender = true;
    maybeRender();
  });
  // Something he writes or draws is finished once focus leaves it or "Done" is tapped.
  document.addEventListener('focusout', () => setTimeout(maybeRender, 0));
  document.addEventListener('click', (e) => { if (e.target.closest?.('.btn.primary, .tabbar button, .seg')) buzz(); }, true);
  document.addEventListener('click', () => setTimeout(maybeRender, 0));
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'hidden') await flushNotebook(); // keep a half-finished drawing
    else { schedulePublish(); if (!busy.current() && !sessionOpen()) render(); } // a new day: the streak updates
  });
  window.addEventListener('pagehide', () => { flushNotebook(); });
  let askedHandle = false, lastAccount = '';
  // ?join=CODE: kept in memory only, and taken out of the address bar at once.
  let pendingJoin = '';
  try {
    const u = new URL(location.href);
    if (u.searchParams.has('join')) {
      pendingJoin = cleanCode(u.searchParams.get('join'));
      u.searchParams.delete('join');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
  } catch { /* ignore */ }
  syncer.onStatus((s) => {
    // Settings shows who you are and Explore needs the account: redraw them when the check settles (not on every tick).
    const acct = `${s.account}|${s.handle}|${s.checked}`;
    if (acct !== lastAccount) { lastAccount = acct; schedulePublish(); if (['me', 'explore', 'sprints', 'squad'].includes(ui.tab)) { pendingRender = true; maybeRender(); } }
    // An invite link (?join=CODE) opens the join sheet once you can join.
    if (pendingJoin && s.checked && s.account === 'ready' && s.handle) { const code = pendingJoin; pendingJoin = ''; go('squad').then(() => joinSheet(togetherCtx, code)); }
    if (s.erasePending && !s.erasing) { // this account is being deleted: only the erase screen from here
      s.erasePending = false;
      flushNotebook().finally(() => location.reload());
      return;
    }
    if (s.signedOut) { // another tab signed out: this one's diary is gone
      document.body.classList.add('gated');
      clear(main()).append(h('div', { class: 'gate' }, h('h1', null, 'Signed out'), h('p', null, 'You signed out in another tab.'),
        h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Reload')));
      return;
    }
    renderPill();
    // First sign-in: ask for the reader name once per app open.
    if (s.account === 'needs-handle' && !askedHandle) { askedHandle = true; handleSheet(() => render()); }
  });
  await cleanUpDuplicates();
  ui.gated = await needsGate();
  syncer.start();
  setupServiceWorker();
  scheduleMidnight();
  await render();
  renderPill();
}

boot();
