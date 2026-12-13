// The focus session: today only counts once a 5-minute timer runs down with the app open.
// With the screen kept awake (Wake Lock), leaving the app ends the session; on phones without
// it the screen may sleep by itself, so leaving only pauses the timer.
// 3.2: a calm full-screen focus mode (progress ring, optional breathing pulse and sound), and at
// 0:00 a 15-second micro-prompt (mood tap + one sentence, typed or spoken) instead of a blank page.

import { h, s, toast, confetti, ask, buzz } from './dom.js';
import { MOODS, ringOffset, cleanNote, MAX_NOTE } from './focus.js';
import { SOUNDS, savedSound, saveSound, startAmbient, stopAmbient, pauseAmbient, resumeAmbient } from './ambient.js';
import { voiceSupported, listen } from './voice.js';

export const SESSION_MS = 5 * 60 * 1000;
const MAX_MS = 1440 * 60 * 1000; // the most minutes a session record may hold
const R = 112, CIRC = 2 * Math.PI * R;
const RECAP_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Pure timer, driven by a monotonic clock so wall-clock changes can't add or remove time.
export function createTimer({ now = () => performance.now() } = {}) {
  let banked = 0, since = null;
  return {
    running: () => since !== null,
    start() { if (since === null) since = now(); },
    pause() { if (since !== null) { banked += now() - since; since = null; } },
    elapsed: () => banked + (since === null ? 0 : now() - since),
  };
}

export const clock = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000)); // 0:00 only once the time is really up
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

let open = false;
export const sessionOpen = () => open;

// Radio groups: one tab stop, arrow keys move and pick (what screen readers announce for role=radio).
function radioKeys(buttons, pick) {
  buttons.forEach((b, i) => b.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const j = (i + step + buttons.length) % buttons.length;
    pick(j); buttons[j].focus();
  }));
}
const rove = (buttons) => {
  const at = Math.max(0, buttons.findIndex((b) => b.getAttribute('aria-checked') === 'true'));
  buttons.forEach((b, i) => { b.tabIndex = i === at ? 0 : -1; });
};

const pref = (key, dflt) => { try { return localStorage.getItem(key) ?? dflt; } catch { return dflt; } };
const setPref = (key, v) => { try { localStorage.setItem(key, v); } catch { /* not remembered */ } };

// complete(): saves the session, returns { id, streak, note? }.
// setMood(sessionId, mood) and saveNote({ sessionId, text, promptId, kind }): the micro-prompt's
// two writes; both may throw, and then the prompt stays open with nothing lost.
// prompt: { id, kind, text } from focus.js pickPrompt, or null for no prompt line.
// recap: { text, when, prompt, mood, isQuote } (focus.js recapFor + a day label), or null: the
// 10-second "last time" warm-up shown before the countdown starts.
// durationMs: length of the countdown. stopped: what stopping early costs, in one sentence.
// addMinutes(id, minutes): records how long "Keep reading" ran. All owned by app.js.
// onClose(finished): finished is false when he stopped or left before 0:00.
// Live sprints (sprint.js): roster is a node shown under the ring; share({ text, mood }) posts the
// note to the room when the visible "Share with the room" switch is on (default on).
export function readingSession(book, { cover, complete, addMinutes, setMood, saveNote, prompt = null, recap = null, roster = null, share = null, onClose, durationMs = SESSION_MS, stopped = 'Today isn\'t counted yet.' }) {
  if (open) return;
  open = true;
  const timer = createTimer();
  let phase = recap ? 'recap' : 'counting'; // (recap ->) counting -> done -> extra -> closed
  let recapTimer = null, recapTick = null;
  let locked = false, lock = null, epoch = 0, tick = null, savedId = null;
  let sound = savedSound();
  let stopVoice = null;

  // ---------- focus screen ----------
  const time = h('div', { class: 'session-time', role: 'timer', 'aria-live': 'off' }, clock(durationMs));
  const arc = s('circle', { class: 'ring-arc', cx: 130, cy: 130, r: R, 'stroke-dasharray': CIRC.toFixed(2), 'stroke-dashoffset': CIRC.toFixed(2) });
  const ring = h('div', { class: 'focus-ring' },
    h('div', { class: 'breath', 'aria-hidden': 'true' }),
    s('svg', { viewBox: '0 0 260 260', 'aria-hidden': 'true' }, s('circle', { class: 'ring-track', cx: 130, cy: 130, r: R }), arc),
    time);
  const note = h('p', { class: 'muted small session-note' }, 'Read until the ring closes. Leaving the app stops the session.');

  const pulseBtn = h('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', onclick: () => setPulse(pulseBtn.getAttribute('aria-pressed') !== 'true') }, 'Pulse');
  const soundBtns = SOUNDS.map((k) => h('button', { class: 'chip', type: 'button', role: 'radio', 'aria-checked': 'false', 'data-sound': k, onclick: () => setSound(k) },
    { off: 'Silent', rain: 'Rain', brown: 'Deep' }[k]));
  const soundGroup = h('div', { class: 'chips', role: 'radiogroup', 'aria-label': 'Focus sound' }, soundBtns);
  const stopBtn = h('button', { class: 'link-btn', type: 'button', onclick: stop }, 'Stop session');

  const focusKids = () => [
    h('div', { class: 'focus-book' }, cover(book, 'cover mini'), h('div', null, h('div', { class: 'eyebrow' }, 'Focus'), h('h2', null, book.title))),
    ring, note, roster,
    h('div', { class: 'focus-controls' }, pulseBtn, soundGroup),
    stopBtn];
  const card = h('div', { class: 'checkin-card focus-card' });
  if (phase === 'recap') showRecap(); else card.append(...focusKids());
  const wrap = h('div', { class: 'checkin-screen session-screen focus-screen', role: 'dialog', 'aria-label': 'Focus session' }, card);
  document.body.append(wrap);

  function setPulse(on) {
    pulseBtn.setAttribute('aria-pressed', String(on));
    wrap.classList.toggle('pulse', on);
    setPref('rd-focus-pulse', on ? 'on' : 'off');
  }
  function setSound(k) {
    sound = k;
    saveSound(k);
    for (const b of soundBtns) b.setAttribute('aria-checked', String(b.dataset.sound === k));
    rove(soundBtns);
    if (k === 'off' || phase === 'closed') stopAmbient(); else startAmbient(k);
  }
  radioKeys(soundBtns, (j) => setSound(SOUNDS[j]));
  setPulse(pref('rd-focus-pulse', 'on') === 'on');
  // The Start tap that opened this screen is the gesture that lets sound begin.
  setSound(sound);

  // ---------- wake lock ----------
  const awake = () => phase === 'counting' || phase === 'extra';
  async function takeLock() {
    const mine = ++epoch;
    let sl = null;
    try { sl = await navigator.wakeLock?.request('screen'); } catch { sl = null; }
    if (mine !== epoch || !awake() || document.visibilityState !== 'visible') { sl?.release().catch(() => {}); return; }
    lock = sl; locked = !!sl;
    // The system can drop the lock (battery saver) without him leaving: from then on, pause instead.
    // (The browser also drops it when the page hides; that must still count as leaving.)
    sl?.addEventListener('release', () => {
      if (lock !== sl) return;
      lock = null;
      if (document.visibilityState === 'visible') locked = false;
    });
    if (!locked && phase === 'counting') note.textContent = 'Read until the ring closes. If you leave the app, the timer pauses.';
  }
  function dropLock() { epoch++; const sl = lock; lock = null; sl?.release().catch(() => {}); }

  function paint() {
    if (phase === 'counting') {
      const el = timer.elapsed(), left = durationMs - el;
      time.textContent = clock(left);
      arc.setAttribute('stroke-dashoffset', ringOffset(el, durationMs, CIRC).toFixed(2));
      if (left <= 0) finish();
    } else if (phase === 'extra') {
      const ms = Math.min(timer.elapsed(), MAX_MS);
      time.textContent = clock(ms);
      if (ms >= MAX_MS) endExtra();
    }
  }

  function close() {
    if (phase === 'closed') return;
    const finished = phase === 'done' || phase === 'extra';
    phase = 'closed';
    clearInterval(tick);
    clearInterval(recapTick);
    dropLock();
    stopAmbient();
    stopVoice?.();
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onHide);
    wrap.remove();
    open = false;
    onClose?.(finished);
  }

  async function stop() {
    if (phase !== 'counting') return;
    if (!(await ask(`Stop now? ${stopped}`, { yes: 'Stop', danger: true }))) return;
    if (phase !== 'counting') return; // the timer ran out while he was deciding
    close();
    toast(`Session stopped. ${stopped}`);
  }

  async function finish() {
    phase = 'done';
    timer.pause();
    clearInterval(tick);
    dropLock();
    stopAmbient();
    let st = null, extraNote = '';
    try { const r = await complete(); savedId = r?.id || null; st = r?.streak ?? null; extraNote = r?.note || ''; }
    catch (e) { close(); toast(`Couldn't save (${e.message})`); return; }
    if (phase === 'closed') return;
    buzz(30);
    confetti();
    showPrompt(st, extraNote);
  }

  // ---------- the micro-prompt ----------
  function showPrompt(st, extraNote) {
    let mood = null, moodSaved = true, busy = false, committed = '';
    const status = h('p', { class: 'muted small prompt-status', 'aria-live': 'polite' });
    const say = (t) => { status.textContent = t || ''; };

    const moodBtns = MOODS.map((m) => h('button', { class: 'mood', type: 'button', role: 'radio', 'aria-checked': 'false', onclick: () => pickMood(m.id) },
      h('span', { class: 'mood-emoji', 'aria-hidden': 'true' }, m.emoji), h('span', null, m.label)));
    async function sendMood() {
      if (!mood || moodSaved || !savedId) return true;
      const sent = mood;
      // Only the mood still chosen when the write lands counts as saved (two quick taps).
      try { await setMood(savedId, sent); if (mood === sent) moodSaved = true; return true; }
      catch { toast('Couldn\'t save how it felt - Save will try again'); return false; }
    }
    function pickMood(id) {
      mood = id; moodSaved = false;
      moodBtns.forEach((b, i) => b.setAttribute('aria-checked', String(MOODS[i].id === id)));
      rove(moodBtns);
      buzz();
      sendMood();
    }

    rove(moodBtns);
    radioKeys(moodBtns, (j) => pickMood(MOODS[j].id));
    const ta = h('textarea', { class: 'prompt-input', rows: '2', maxlength: String(MAX_NOTE), placeholder: prompt?.kind === 'quote' ? 'Type or say the line…' : 'One sentence is enough…', 'aria-label': prompt?.text || 'Your note' });
    const interim = h('p', { class: 'muted small interim', 'aria-hidden': 'true' });
    let mic = null;
    if (voiceSupported()) {
      mic = h('button', { class: 'mic', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Say it instead of typing', onclick: toggleVoice }, '🎙');
    }
    function toggleVoice() {
      if (stopVoice) { stopVoice(); return; }
      committed = ta.value;
      mic.setAttribute('aria-pressed', 'true');
      say('Listening… say one sentence.');
      stopVoice = listen({
        onFinal: (text) => {
          if (!text) return;
          committed = cleanNote(`${ta.value} ${text}`); // on top of anything typed meanwhile
          ta.value = committed;
        },
        onInterim: (text) => { interim.textContent = text; },
        onEnd: (err) => {
          stopVoice = null;
          mic.setAttribute('aria-pressed', 'false');
          interim.textContent = '';
          say(err || '');
          if (err) toast(err);
        },
      });
    }

    let shareOn = !!share;
    const shareBtn = share && h('button', { class: 'chip share-toggle', type: 'button', 'aria-pressed': 'true', onclick: () => {
      shareOn = !shareOn;
      shareBtn.setAttribute('aria-pressed', String(shareOn));
      shareBtn.textContent = shareOn ? '✓ Share with the room' : 'Keep it private';
    } }, '✓ Share with the room');
    const saveBtn = h('button', { class: 'btn primary wide big-btn', type: 'button', onclick: () => save(close) }, 'Save');
    const moreBtn = h('button', { class: 'btn wide', type: 'button', onclick: () => save(keepGoing) }, 'Keep reading');
    const skipBtn = h('button', { class: 'link-btn', type: 'button', onclick: close }, 'Skip');

    async function save(then) {
      if (busy) return;
      busy = true; stopVoice?.();
      [saveBtn, moreBtn, skipBtn].forEach((b) => { b.disabled = true; });
      try {
        await sendMood();
        const text = cleanNote(ta.value);
        if (text) {
          if (!savedId || !UUID.test(savedId)) throw new Error('no session');
          await saveNote({ sessionId: savedId, text, promptId: prompt?.id || '', kind: prompt?.kind || 'note' });
          toast('Saved to your notebook');
          if (share && shareOn) {
            // The room is a bonus: the note is already safe in the notebook.
            try { await share({ text, mood }); } catch { toast('Saved, but couldn\'t share with the room'); }
          }
        }
        then();
      } catch {
        say('Couldn\'t save - try again.');
      } finally {
        busy = false;
        [saveBtn, moreBtn, skipBtn].forEach((b) => { b.disabled = false; });
      }
    }

    card.replaceChildren(
      h('div', { class: 'eyebrow' }, durationMs >= 60000 ? `${Math.round(durationMs / 60000)} minutes done` : 'Done'),
      h('h1', { class: 'prompt-streak' }, st ? `${st} day${st === 1 ? '' : 's'} in a row` : '✓'),
      h('p', { class: 'muted small' }, extraNote || (st ? 'Today counts.' : 'Today is already counted.')),
      h('p', { class: 'prompt-q' }, 'How was it?'),
      h('div', { class: 'moods', role: 'radiogroup', 'aria-label': 'How was it?' }, moodBtns),
      prompt && h('p', { class: 'prompt-q' }, prompt.text),
      h('div', { class: 'prompt-row' }, ta, mic),
      shareBtn,
      interim, status,
      h('div', { class: 'stack wide' }, saveBtn, moreBtn),
      skipBtn);
  }

  function keepGoing() {
    phase = 'extra';
    note.textContent = 'Every extra minute is saved. Tap Done when you stop.';
    arc.setAttribute('stroke-dashoffset', '0');
    card.replaceChildren(
      h('div', { class: 'focus-book' }, cover(book, 'cover mini'), h('div', null, h('div', { class: 'eyebrow' }, 'Keep reading'), h('h2', null, book.title))),
      ring, note,
      h('div', { class: 'focus-controls' }, pulseBtn, soundGroup),
      h('button', { class: 'btn primary wide big-btn', type: 'button', onclick: endExtra }, 'Done'));
    if (sound !== 'off') startAmbient(sound);
    timer.start();
    takeLock();
    tick = setInterval(paint, 500);
    paint();
  }

  async function endExtra() {
    if (phase !== 'extra') return;
    timer.pause();
    const minutes = Math.min(1440, Math.floor(timer.elapsed() / 60000));
    close();
    if (savedId && minutes > durationMs / 60000) {
      try { await addMinutes(savedId, minutes); toast(`${minutes} minutes today`); } catch { /* the day already counts */ }
    }
  }

  function leave() {
    if (phase === 'recap') { recapTimer.pause(); pauseAmbient(); return; }
    if (phase === 'counting' && locked) { close(); toastWhenBack(`Session stopped: you left the app. ${stopped}`); }
    else if (phase === 'counting') { timer.pause(); pauseAmbient(); }
    else if (phase === 'extra' && locked) endExtra();
    else if (phase === 'extra') { timer.pause(); pauseAmbient(); }
    // phase 'done': the prompt stays open (he may be checking the book); nothing holds the screen.
  }
  function onVisibility() {
    if (document.visibilityState === 'hidden') return leave();
    if (phase === 'recap') { recapTimer.start(); if (sound !== 'off') resumeAmbient(); return; }
    if (phase === 'counting' || phase === 'extra') {
      timer.start(); paint(); takeLock();
      if (sound !== 'off') resumeAmbient(); // the same context, paused when he left
    }
  }
  function onHide() { leave(); }
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onHide);

  // ---------- the recap: 10 seconds with the last note, then the countdown starts by itself ----------
  function showRecap() {
    recapTimer = createTimer();
    const bar = h('div', { class: 'recap-bar-fill' });
    const go = h('button', { class: 'btn primary wide big-btn', type: 'button', onclick: beginCounting }, 'Start reading');
    card.append(
      h('div', { class: 'eyebrow' }, ['Last time', recap.when].filter(Boolean).join(' · '), recap.mood ? ` ${recap.mood.emoji}` : ''),
      h('h2', { class: 'recap-book' }, book.title),
      recap.prompt && h('p', { class: 'muted small recap-prompt' }, recap.prompt),
      h('blockquote', { class: `recap-text${recap.isQuote ? ' quote' : ''}` }, recap.text),
      h('p', { class: 'muted' }, 'Remember where you were?'),
      h('div', { class: 'recap-bar', role: 'progressbar', 'aria-label': 'Starting soon', 'aria-valuemin': '0', 'aria-valuemax': '10' }, bar),
      go,
      h('button', { class: 'link-btn', type: 'button', onclick: close }, 'Not now'));
    if (document.visibilityState === 'visible') recapTimer.start();
    recapTick = setInterval(() => {
      const el = recapTimer.elapsed();
      bar.style.width = `${Math.min(100, (el / RECAP_MS) * 100)}%`;
      bar.parentElement.setAttribute('aria-valuenow', String(Math.min(10, Math.floor(el / 1000))));
      if (el >= RECAP_MS) beginCounting();
    }, 100);
    setTimeout(() => go.focus(), 50);
  }

  function beginCounting() {
    if (phase !== 'recap' && phase !== 'counting') return;
    if (phase === 'recap') {
      clearInterval(recapTick);
      phase = 'counting';
      card.replaceChildren(...focusKids());
    }
    // The clock starts only once we know whether the screen will stay awake, so the rule is settled.
    takeLock().then(() => {
      if (phase !== 'counting' || tick) return;
      if (document.visibilityState === 'visible') timer.start();
      tick = setInterval(paint, 500);
    });
  }
  if (phase === 'counting') beginCounting();
}

// A toast shown while the app is hidden would be gone before he sees it.
function toastWhenBack(msg) {
  if (document.visibilityState === 'visible') return toast(msg);
  const show = () => { if (document.visibilityState !== 'visible') return; document.removeEventListener('visibilitychange', show); toast(msg); };
  document.addEventListener('visibilitychange', show);
}
