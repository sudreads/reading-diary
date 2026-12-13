// Live 5-minute sprints: join, wait up to a minute in the lobby with whoever else joined, read
// together in focus mode, then share a one-sentence takeaway with the room. Real readers only:
// every name you see is a person who pressed Join in that same minute.

import * as fb from './firebase.js';
import * as syncer from './syncer.js';
import { h, fill, toast, sheet, hueOf, buzz } from './dom.js';
import {
  roomOf, roomTimes, rosterState, sortRoster, feedOf, reactionCounts, mmss, REACTIONS, ROSTER_LABEL,
} from './together.js';
import { moodById } from './focus.js';
import { sessionOpen } from './session.js';
import { REPORT_REASONS } from './social.js';
import { safeCover } from './catalog.js';

const ready = () => syncer.state.checked && syncer.state.account === 'ready' && !!syncer.state.handle && !!syncer.state.uid;
let offset = 0; // server clock - this phone's clock, ms
const now = () => Date.now() + offset;
const OFF = 'Live sprints aren\'t switched on yet. Check back soon.';
const isDenied = (e) => e?.code === 'permission-denied';

export const avatar = (handle, cls = 'avatar') => h('span', { class: cls, style: `--ah:${hueOf(handle)}`, 'aria-hidden': 'true' }, String(handle || '?')[0].toUpperCase());

// ---------- rooms you were in today (this phone only) ----------
// Kept per account, so another account on this phone never sees them.
const recentKey = () => `rd-sprints-${syncer.state.uid || ''}`;
function recent() {
  try { return JSON.parse(localStorage.getItem(recentKey()) || '[]').filter((r) => r && /^\d{8}$/.test(r.rid)); } catch { return []; }
}
function remember(rid, title) {
  try { localStorage.setItem(recentKey(), JSON.stringify([{ rid, title }, ...recent().filter((r) => r.rid !== rid)].slice(0, 10))); } catch { /* storage blocked */ }
}

// ---------- the lobby line on the Sprints tab ----------
// One listener on the current minute's room, kept across redraws; it stops when the tab is gone.
let lobby = { rid: null, unsub: null, people: [], off: false };
let infoTimer = null;
function stopInfo() {
  clearInterval(infoTimer); infoTimer = null;
  lobby.unsub?.();
  lobby = { rid: null, unsub: null, people: [], off: lobby.off };
}
function watchLobby() {
  const rid = roomOf(now());
  if (lobby.rid === rid) return;
  lobby.unsub?.();
  lobby = { rid, unsub: null, people: [], off: false };
  fb.watchRoom(rid, (people) => { if (lobby.rid === rid) { lobby.people = people; paintInfo(); } },
    (e) => { if (lobby.rid === rid && isDenied(e)) { lobby.off = true; paintInfo(); } })
    .then((u) => { if (lobby.rid === rid) lobby.unsub = u; else u(); })
    .catch(() => {});
}
function paintInfo() {
  const el = document.getElementById('sprint-info');
  if (!el) { stopInfo(); return; }
  if (lobby.off) { el.textContent = OFF; return; }
  watchLobby();
  const left = roomTimes(lobby.rid).start - now();
  const waiting = lobby.people.filter((p) => p.state === 'reading');
  el.textContent = waiting.length
    ? `Next sprint starts in ${mmss(left)} · ${waiting.length} reader${waiting.length === 1 ? '' : 's'} waiting`
    : `No one is waiting yet. Join, and others can join you for ${mmss(left)}.`;
}

// ---------- the Sprints tab ----------
export function sprintsScreen(ctx) {
  const book = ctx.currentBook();
  let action;
  if (!fb.isConfigured()) action = h('p', { class: 'muted' }, 'Sprints need the online part of the app.');
  else if (!ready()) {
    action = h('div', { class: 'stack' },
      h('p', { class: 'muted' }, syncer.state.account === 'needs-handle' ? 'Pick a reader name so others see who is reading with them.' : 'Sign in to read with others.'),
      syncer.state.account === 'needs-handle' && h('button', { class: 'btn primary wide', onclick: ctx.pickName }, 'Pick a reader name'));
  } else if (!book) {
    action = h('div', { class: 'stack' },
      h('p', { class: 'muted' }, 'Pick what you\'re reading first - others see the title.'),
      h('button', { class: 'btn primary wide', onclick: () => ctx.go('books') }, 'Go to my books'));
  } else {
    action = h('div', { class: 'stack' },
      h('button', { class: 'btn primary wide focus-start', onclick: () => joinSprint(ctx) },
        h('span', { class: 'focus-start-ring', 'aria-hidden': 'true' }), 'Join a live 5-min sprint'),
      h('p', { id: 'sprint-info', class: 'muted small sprint-info', 'aria-live': 'polite' }, 'Checking who\'s here…'));
  }
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const mine = recent().filter((r) => roomTimes(r.rid).lobby >= today.getTime());
  const el = h('div', { class: 'stack' },
    h('div', { class: 'card hero sprint-hero' },
      h('div', { class: 'eyebrow' }, 'Read together'),
      h('h1', null, 'Live 5-minute sprints'),
      h('p', null, 'Join, wait up to a minute for others, then read for 5 minutes together. Afterwards, share one sentence with the room.'),
      action),
    mine.length > 0 && h('div', { class: 'card' },
      h('h2', null, 'Your sprints today'),
      h('div', { class: 'stack tight' }, mine.map((r) => h('button', { class: 'list-btn', onclick: () => openFeed(r.rid) },
        h('span', { class: 'grow' }, new Date(roomTimes(r.rid).start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })),
        h('span', { class: 'muted small' }, r.title || ''), h('span', { 'aria-hidden': 'true' }, '›'))))),
    h('p', { class: 'muted small center' }, 'Everyone in a sprint sees your reader name, the book title, and anything you choose to share.'));
  if (book && ready()) {
    clearInterval(infoTimer);
    infoTimer = setInterval(paintInfo, 1000);
    setTimeout(paintInfo, 0);
  }
  return el;
}

// ---------- joining ----------
let joining = false;
export async function joinSprint(ctx) {
  if (joining) return;
  if (!ready()) { toast('Sign in and pick a reader name first'); return; }
  const book = ctx.currentBook();
  if (!book) { toast('Pick what you\'re reading first'); return; }
  if (!navigator.onLine) { toast('You\'re offline - sprints need the internet'); return; }
  joining = true;
  const { uid, handle } = syncer.state;
  try {
    try { offset = await fb.serverOffset(uid); } catch (e) { if (isDenied(e)) { toast(OFF); return; } offset = 0; }
    const title = String(book.title || '').trim().slice(0, 300);
    const hint = title ? { title, coverUrl: safeCover(book.coverUrl) || '' } : null;
    // The minute is decided by the server's clock; near a boundary, the neighbour minute is tried.
    const tries = [...new Set([roomOf(now()), roomOf(now() + 4000), roomOf(now() - 4000)])];
    let rid = null, last = null;
    for (const r of tries) {
      try { await fb.joinSprint(uid, r, handle, hint); rid = r; break; } catch (e) { last = e; if (!isDenied(e)) break; }
    }
    if (!rid) { toast(isDenied(last) ? 'Couldn\'t join - check your phone\'s clock, or try again' : `Couldn't join (${last?.message || 'error'})`); return; }
    stopInfo();
    remember(rid, title);
    buzz(20);
    runRoom(ctx, rid, book);
  } finally { joining = false; }
}

// ---------- lobby -> reading -> feed ----------
function runRoom(ctx, rid, book) {
  const { uid } = syncer.state;
  const t = roomTimes(rid);
  let people = [], unsub = null, ended = false, phase = 'lobby';
  const count = h('div', { class: 'lobby-count', role: 'timer', 'aria-live': 'off' }, mmss(t.start - now()));
  const status = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const lobbyList = h('ul', { class: 'roster', 'aria-label': 'Readers in this sprint' });
  const readingList = h('ul', { class: 'roster roster-inline', 'aria-label': 'Reading with you' });
  const leaveBtn = h('button', { class: 'link-btn', type: 'button', onclick: () => leave(true) }, 'Leave');
  const card = h('div', { class: 'checkin-card focus-card lobby-card' },
    h('div', { class: 'eyebrow' }, 'Live sprint'),
    h('h1', { class: 'lobby-title' }, 'Starting in'),
    count, status, lobbyList, leaveBtn);
  const wrap = h('div', { class: 'checkin-screen session-screen focus-screen', role: 'dialog', 'aria-label': 'Sprint lobby' }, card);
  document.body.append(wrap);

  const row = (p, st) => h('li', { class: `roster-row ${st}` }, avatar(p.handle),
    h('span', { class: 'grow' }, h('strong', null, `@${p.handle}`), p.book?.title ? h('span', { class: 'muted small' }, ` · ${p.book.title}`) : null),
    h('span', { class: 'muted small' }, p.uid === uid && st === 'reading' ? 'you' : ROSTER_LABEL[st]));
  function paint() {
    if (ended) return;
    const n = now();
    if (phase === 'lobby') {
      const left = t.start - n;
      if (left <= 0) { begin(); return; }
      count.textContent = mmss(left);
      const here = sortRoster(people.filter((p) => p.state !== 'left'), n);
      const others = here.filter((p) => p.uid !== uid).length;
      status.textContent = others ? `${others} other reader${others === 1 ? '' : 's'} joined` : `Just you so far. Others can join for ${mmss(left)}.`;
      fill(lobbyList, here.map((p) => row(p, rosterState(p, n))));
    } else {
      const others = sortRoster(people.filter((p) => p.uid !== uid), n);
      fill(readingList, others.length ? others.map((p) => {
        const st = rosterState(p, n);
        return h('li', { class: `roster-chip ${st}`, title: `@${p.handle} ${ROSTER_LABEL[st]}` }, avatar(p.handle, 'avatar sm'), h('span', { class: 'tiny' }, ROSTER_LABEL[st]));
      }) : [h('li', { class: 'muted small' }, 'Reading solo this round - it still counts.')]);
    }
  }
  const tick = setInterval(paint, 500);
  const heart = setInterval(() => { if (phase !== 'after') fb.sprintUpdate(uid, rid, 'reading').catch(() => {}); }, 60_000);
  fb.watchRoom(rid, (p) => { people = p; paint(); }, () => {})
    .then((u) => { if (ended) u(); else unsub = u; }).catch(() => {});
  paint();

  function cleanup() {
    ended = true;
    clearInterval(tick); clearInterval(heart);
    unsub?.(); unsub = null;
    wrap.remove();
  }
  async function leave(fromLobby) {
    if (ended) return;
    cleanup();
    fb.sprintUpdate(uid, rid, 'left').catch(() => {});
    if (fromLobby) toast('You left the sprint');
  }
  // Done is accepted from 5 s before the end (server clock); if this phone was early, try once more.
  let doneSent = null;
  function markDone() {
    doneSent ||= fb.sprintUpdate(uid, rid, 'done').catch(async (e) => {
      if (!isDenied(e)) return;
      await new Promise((r) => setTimeout(r, 6000));
      await fb.sprintUpdate(uid, rid, 'done').catch(() => {});
    });
    return doneSent;
  }

  function begin() {
    phase = 'reading';
    const ms = t.end - now();
    wrap.remove();
    if (ms < 30_000) { leave(false); toast('This sprint has already ended'); return; }
    // Another focus session is already on screen: don't pretend to be reading in this room.
    if (sessionOpen()) { leave(false); toast('You left the sprint - another session is open'); return; }
    paint();
    ctx.runSession(book, {
      durationMs: ms,
      recap: null,
      roster: h('div', { class: 'sprint-roster' }, h('div', { class: 'eyebrow' }, 'Reading with you'), readingList),
      stopped: 'You\'ll leave the sprint and today isn\'t counted yet.',
      afterComplete: () => { phase = 'after'; markDone(); },
      share: async ({ text, mood }) => {
        await markDone();
        await fb.sprintUpdate(uid, rid, 'done', { takeaway: text.slice(0, 280), mood: moodById(mood) ? mood : '' });
      },
      onClose: (finished) => {
        if (!finished) { leave(false); return; }
        cleanup();
        openFeed(rid);
      },
    });
  }
}

// ---------- the room feed ----------
export function openFeed(rid) {
  const uid = syncer.state.uid;
  const body = h('div', { class: 'feed', 'aria-live': 'polite' }, h('p', { class: 'muted' }, 'Loading…'));
  let unsub = null, closed = false, people = [];
  const rx = new Map(); // post owner -> reactions
  const rxWatch = new Map(); // post owner -> unsubscribe (live reactions)
  sheet('Takeaways from this sprint', body, { onClose: () => { closed = true; unsub?.(); rxWatch.forEach((u) => u?.()); } });

  function watchReactions(posts) {
    for (const p of posts) {
      if (rxWatch.has(p.uid)) continue;
      rxWatch.set(p.uid, null);
      fb.watchReactions(rid, p.uid, (list) => { rx.set(p.uid, list); paint(); })
        .then((u) => { if (closed) u(); else rxWatch.set(p.uid, u); }).catch(() => {});
    }
  }
  async function toggle(post, emoji) {
    const list = rx.get(post.uid) || [];
    const { mine } = reactionCounts(list, uid);
    const next = mine === emoji ? null : emoji;
    const before = list;
    rx.set(post.uid, [...list.filter((r) => r.uid !== uid), ...(next ? [{ uid, emoji: next }] : [])]);
    buzz();
    paint();
    try { await fb.react(rid, post.uid, uid, next); } catch { rx.set(post.uid, before); paint(); toast('Couldn\'t react - try again'); }
  }
  function reportSheet(post) {
    const close = sheet('Report this takeaway', h('div', { class: 'stack' },
      Object.entries(REPORT_REASONS).map(([k, label]) => h('button', { class: 'btn wide', onclick: async () => {
        try { await fb.reportSprint(rid, post.uid, uid, k); toast('Reported. Thank you.'); } catch { toast('Couldn\'t send the report'); }
        close();
      } }, label))));
  }
  function paint() {
    if (closed) return;
    const posts = feedOf(people);
    const t = roomTimes(rid);
    const readers = people.length;
    fill(body,
      h('p', { class: 'muted small' }, `${new Date(t.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} · ${readers} reader${readers === 1 ? '' : 's'} this round`),
      posts.length ? posts.map((p) => {
        const { counts, mine } = reactionCounts(rx.get(p.uid) || [], uid);
        const mood = moodById(p.mood);
        return h('article', { class: 'feed-post' },
          h('div', { class: 'row' }, avatar(p.handle),
            h('div', { class: 'grow' }, h('strong', null, `@${p.handle}`), p.book?.title && h('div', { class: 'muted small' }, p.book.title)),
            mood && h('span', { class: 'feed-mood', title: mood.label }, mood.emoji)),
          h('p', { class: 'feed-text' }, p.takeaway),
          h('div', { class: 'row reactions' },
            REACTIONS.map((e) => h('button', { class: `react${mine === e ? ' on' : ''}`, type: 'button', 'aria-pressed': String(mine === e), 'aria-label': `React ${e}, ${counts[e]} so far`, onclick: () => toggle(p, e) },
              h('span', { 'aria-hidden': 'true' }, e), h('span', { class: 'tiny' }, String(counts[e] || '')))),
            h('span', { class: 'grow' }),
            p.uid !== uid && h('button', { class: 'link-btn tiny', type: 'button', onclick: () => reportSheet(p) }, 'Report')));
      }) : h('p', { class: 'muted' }, 'No takeaways shared yet. They show up here as readers finish.'));
  }
  fb.watchRoom(rid, async (p) => {
    people = p;
    watchReactions(feedOf(p));
    paint();
  }, (e) => fill(body, h('p', { class: 'muted' }, isDenied(e) ? OFF : 'Couldn\'t load the room.')))
    .then((u) => { if (closed) u(); else unsub = u; })
    .catch(() => fill(body, h('p', { class: 'muted' }, 'Couldn\'t load the room - check your internet.')));
}
