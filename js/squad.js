// Reading squads: 2-4 people with one shared streak. A day counts when every member read (or was
// covered by their own freeze / Far from home). Nudge a squad-mate who hasn't read yet: they see it
// in the app next time they open it, and you can also send it on WhatsApp.

import * as fb from './firebase.js';
import * as syncer from './syncer.js';
import * as store from './store.js';
import { h, fill, toast, sheet, ask, buzz } from './dom.js';
import { localDate } from './derive.js';
import {
  makeCode, cleanCode, myDays, squadStreak, memberToday, inviteText, nudgeText, whatsappLink, SQUAD_MAX,
} from './together.js';
import { avatar } from './sprint.js';

const ready = () => syncer.state.checked && syncer.state.account === 'ready' && !!syncer.state.handle && !!syncer.state.uid;
const isDenied = (e) => e?.code === 'permission-denied';
const OFF = 'Squads aren\'t switched on yet. Check back soon.';
const appUrl = () => location.origin + location.pathname;

// Squad data, kept for a minute (the tab redraws on every sync); anything you do clears it.
let cache = { uid: '', at: 0, data: null };
export function forgetSquad() { cache = { uid: '', at: 0, data: null }; }
async function loadSquad(uid) {
  if (cache.uid === uid && Date.now() - cache.at < 60_000 && cache.data) return cache.data;
  const today = localDate();
  const sq = await fb.mySquadId(uid);
  let data = { sq: null };
  if (sq) {
    const squad = await fb.squadDoc(sq);
    if (squad && squad.members.includes(uid)) {
      const [days, sent] = await Promise.all([fb.squadDays(sq), fb.sentNudges(sq, uid, today).catch(() => [])]);
      data = { sq, squad, days, sent, today };
    }
  }
  cache = { uid, at: Date.now(), data };
  return data;
}

// My days, published when they changed (like the friends card). Called after every store change.
let pubTimer = null;
export function scheduleDays() {
  clearTimeout(pubTimer);
  pubTimer = setTimeout(publishMyDays, 4000);
}
async function publishMyDays() {
  if (!ready() || !navigator.onLine) return;
  const uid = syncer.state.uid;
  try {
    const sq = cache.uid === uid && cache.data ? cache.data.sq : await fb.mySquadId(uid);
    if (!sq) return;
    const d = myDays(await store.list('sessions'));
    const sig = `${sq}|${JSON.stringify(d)}`;
    if (sig === (await store.getMeta('squadDaysSent', ''))) return;
    await fb.publishDays(uid, sq, d);
    await store.setMeta('squadDaysSent', sig);
    if (cache.data?.days) cache.data.days[uid] = d;
  } catch { /* tried again on the next change */ }
}

// ---------- the Squad tab ----------
export function squadScreen(ctx) {
  const body = h('div', { class: 'stack' }, h('div', { class: 'card' }, h('p', { class: 'muted' }, 'Loading your squad…')));
  if (!fb.isConfigured()) return fill(body, h('div', { class: 'card' }, h('p', { class: 'muted' }, 'Squads need the online part of the app.')));
  if (!ready()) {
    return fill(body, h('div', { class: 'card hero' },
      h('div', { class: 'eyebrow' }, 'Squad'), h('h1', null, 'Read with 2-4 friends'),
      h('p', { class: 'muted' }, syncer.state.account === 'needs-handle' ? 'Pick a reader name first.' : 'Sign in first.'),
      syncer.state.account === 'needs-handle' && h('button', { class: 'btn primary wide', onclick: ctx.pickName }, 'Pick a reader name')));
  }
  const uid = syncer.state.uid;
  loadSquad(uid).then(async (d) => {
    // My own row comes from this phone, so it is right the moment a session ends.
    if (d.sq) d = { ...d, days: { ...d.days, [uid]: myDays(await store.list('sessions'), d.today) } };
    fill(body, ...(d.sq ? squadView(ctx, d) : noSquadView(ctx)));
    scheduleDays();
  }).catch((e) => fill(body, h('div', { class: 'card' }, h('p', { class: 'muted' }, isDenied(e) ? OFF : 'Couldn\'t load your squad - check your internet.'))));
  return body;
}

function noSquadView(ctx) {
  return [
    h('div', { class: 'card hero' },
      h('div', { class: 'eyebrow' }, 'Squad'),
      h('h1', null, 'Read with 2-4 friends'),
      h('p', null, 'One shared streak: a day counts when everyone in the squad read. Your own freezes and Far from home still cover you.'),
      h('div', { class: 'stack' },
        h('button', { class: 'btn primary wide', onclick: () => createSheet(ctx) }, 'Start a squad'),
        h('button', { class: 'btn wide', onclick: () => joinSheet(ctx) }, 'Join with a code'))),
    h('p', { class: 'muted small center' }, 'Squad members see your reader name and which days you read (the last 60). Never your notebook.'),
  ];
}

function squadView(ctx, d) {
  const { sq, squad, days, sent, today } = d;
  const uid = syncer.state.uid;
  const run = squadStreak({ joined: squad.joined, days, today });
  const members = [...squad.members].sort((a, b) => (a === uid ? -1 : b === uid ? 1 : String(squad.handles[a]).localeCompare(String(squad.handles[b]))));
  const done = members.filter((m) => memberToday(days[m], today) !== 'not-yet').length;
  const rows = members.map((m) => {
    const handle = squad.handles[m];
    const st = memberToday(days[m], today);
    const nudged = sent.includes(m);
    return h('li', { class: `roster-row ${st}` }, avatar(handle),
      h('span', { class: 'grow' }, h('strong', null, m === uid ? 'You' : `@${handle}`),
        h('span', { class: 'muted small' }, st === 'read' ? ' · read today ✓' : st === 'covered' ? ' · covered today ❄' : ' · not yet')),
      m !== uid && st === 'not-yet' && h('button', { class: `btn small${nudged ? '' : ' primary'}`, disabled: nudged, onclick: (e) => nudgeMember(ctx, sq, m, handle, e.currentTarget) }, nudged ? 'Nudged' : 'Nudge'));
  });
  return [
    h('div', { class: 'card hero squad-card' },
      h('div', { class: 'row' }, h('div', { class: 'eyebrow grow' }, 'Your squad'),
        h('button', { class: 'link-btn small', onclick: () => renameSheet(ctx, sq, squad.name) }, 'Rename')),
      h('h1', null, squad.name),
      h('div', { class: 'streak-line' }, h('span', { class: 'streak-num' }, String(run)), h('span', { class: 'streak-label' }, `day${run === 1 ? '' : 's'} together`)),
      h('p', { class: 'muted small' }, done === members.length ? 'Everyone has read today. 🎉' : `${done} of ${members.length} read today. The day counts when everyone has.`),
      h('ul', { class: 'roster', 'aria-label': 'Squad members' }, rows),
      members.length === 1 && h('p', { class: 'muted small' }, 'Invite someone - a squad needs at least 2 readers.')),
    members.length < SQUAD_MAX && h('div', { class: 'card' },
      h('h2', null, 'Invite'),
      h('p', { class: 'muted small' }, `Room for ${SQUAD_MAX - members.length} more. Share the code or the link:`),
      h('div', { class: 'row' }, h('code', { class: 'squad-code grow' }, squad.code),
        h('button', { class: 'btn small primary', onclick: () => shareInvite(squad.code) }, 'Share invite'))),
    h('button', { class: 'btn ghost wide', onclick: () => leave(ctx, sq, members.length) }, 'Leave squad'),
  ];
}

async function shareInvite(code) {
  const text = inviteText(code, appUrl());
  try {
    if (navigator.share) { await navigator.share({ text }); return; }
  } catch (e) { if (e?.name === 'AbortError') return; }
  window.open(whatsappLink(text), '_blank', 'noopener');
}

async function nudgeMember(ctx, sq, to, handle, btn) {
  const { uid } = syncer.state;
  btn.disabled = true;
  try {
    await fb.nudge(sq, uid, to, syncer.state.handle, localDate());
    buzz(20);
    if (cache.data?.sent) cache.data.sent.push(to);
    btn.textContent = 'Nudged';
    btn.classList.remove('primary');
    const close = sheet('Nudge sent', h('div', { class: 'stack' },
      h('p', null, `@${handle} will see it next time they open Reading Diary.`),
      h('a', { class: 'btn primary wide', href: whatsappLink(nudgeText(handle, appUrl())), target: '_blank', rel: 'noopener', onclick: () => setTimeout(() => close(), 300) }, 'Also send on WhatsApp'),
      h('button', { class: 'link-btn', onclick: () => close() }, 'Done')));
  } catch (e) {
    btn.disabled = false;
    // Already nudged today (the rules allow one per day) shows as sent.
    toast(isDenied(e) ? 'Couldn\'t nudge - you may have nudged them today already' : 'Couldn\'t nudge - check your internet');
  }
}

function createSheet(ctx) {
  const input = h('input', { type: 'text', maxlength: '40', placeholder: 'e.g. Night owls', 'aria-label': 'Squad name' });
  const msg = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn primary wide', onclick: async () => {
    const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) { msg.textContent = 'Give it a name.'; return; }
    btn.disabled = true;
    try {
      await fb.createSquad(syncer.state.uid, syncer.state.handle, name, localDate(), () => makeCode());
      await store.setMeta('squadDaysSent', '');
      forgetSquad(); close(); ctx.redraw();
      toast('Squad started - now invite someone');
    } catch (e) { btn.disabled = false; msg.textContent = isDenied(e) ? 'Couldn\'t start it - are you already in a squad?' : 'Couldn\'t start it - check your internet.'; }
  } }, 'Start squad');
  const close = sheet('Start a squad', h('div', { class: 'form' }, input, msg, btn));
}

export function joinSheet(ctx, preset = '') {
  const input = h('input', { type: 'text', maxlength: '80', value: preset, placeholder: '8-letter code', autocapitalize: 'characters', 'aria-label': 'Invite code' });
  const msg = h('p', { class: 'muted small', 'aria-live': 'polite' });
  const btn = h('button', { class: 'btn primary wide', onclick: async () => {
    const code = cleanCode(input.value);
    if (!code) { msg.textContent = 'That doesn\'t look like a squad code (8 letters and numbers).'; return; }
    btn.disabled = true;
    try {
      const uid = syncer.state.uid;
      if (await fb.mySquadId(uid)) { msg.textContent = 'You\'re already in a squad. Leave it first to join another.'; btn.disabled = false; return; }
      const sq = await fb.squadForCode(code);
      if (!sq) { msg.textContent = 'No squad has that code. Check it and try again.'; btn.disabled = false; return; }
      await fb.joinSquad(uid, syncer.state.handle, sq, localDate());
      await store.setMeta('squadDaysSent', '');
      forgetSquad(); close(); ctx.redraw();
      toast('You\'re in the squad');
    } catch (e) {
      btn.disabled = false;
      msg.textContent = isDenied(e) ? 'Couldn\'t join - the squad may be full (4 readers).' : 'Couldn\'t join - check your internet.';
    }
  } }, 'Join squad');
  const close = sheet('Join a squad', h('div', { class: 'form' }, input, msg, btn));
}

function renameSheet(ctx, sq, current) {
  const input = h('input', { type: 'text', maxlength: '40', value: current, 'aria-label': 'Squad name' });
  const btn = h('button', { class: 'btn primary wide', onclick: async () => {
    const name = input.value.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!name) return;
    btn.disabled = true;
    try { await fb.renameSquad(sq, name); forgetSquad(); close(); ctx.redraw(); } catch { btn.disabled = false; toast('Couldn\'t rename it'); }
  } }, 'Save');
  const close = sheet('Rename squad', h('div', { class: 'form' }, input, btn));
}

async function leave(ctx, sq, count) {
  const last = count === 1;
  if (!(await ask(last ? 'Leave and close this squad? Its streak ends.' : 'Leave this squad? The others keep going without you.', { yes: 'Leave', danger: true }))) return;
  try {
    await fb.leaveSquad(syncer.state.uid, sq);
    await store.setMeta('squadDaysSent', '');
    forgetSquad(); ctx.redraw();
    toast(last ? 'Squad closed' : 'You left the squad');
  } catch { toast('Couldn\'t leave - check your internet'); }
}

// ---------- nudges for me, shown on Read ----------
let nudgeCache = { key: '', at: 0, list: [] };
export async function myNudges() {
  if (!ready() || !navigator.onLine) return [];
  const uid = syncer.state.uid, today = localDate();
  const key = `${uid}|${today}`;
  if (nudgeCache.key === key && Date.now() - nudgeCache.at < 120_000) return nudgeCache.list;
  try {
    const d = await loadSquad(uid);
    const list = d.sq ? (await fb.nudgesFor(d.sq, uid, today)).map((n) => ({ ...n, sq: d.sq })) : [];
    nudgeCache = { key, at: Date.now(), list };
  } catch { nudgeCache = { key, at: Date.now(), list: [] }; }
  return nudgeCache.list;
}
export async function dismissNudges(list) {
  nudgeCache.list = [];
  await Promise.all(list.map((n) => fb.dismissNudge(n.sq, n.id).catch(() => {})));
}
