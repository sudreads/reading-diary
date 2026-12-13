// Optional focus sound, made in the browser (WebAudio): no audio files, nothing downloaded, works
// offline. Rain = filtered noise with soft random drops; Brown = deep, steady brown noise.
// At most one live AudioContext. A generation number makes every late callback from an older
// start/stop a no-op, so quick toggling can never leave two sounds playing.

export const SOUNDS = ['off', 'rain', 'brown'];
const KEY = 'rd-focus-sound';
const FADE = 1.5; // seconds

let ctx = null, graph = null, gen = 0;

export function savedSound() {
  try { const v = localStorage.getItem(KEY); return SOUNDS.includes(v) ? v : 'off'; } catch { return 'off'; }
}
export function saveSound(kind) {
  try { localStorage.setItem(KEY, kind); } catch { /* storage blocked: just not remembered */ }
}

function noiseBuffer(ac, kind) {
  const len = ac.sampleRate * 4;
  const buf = ac.createBuffer(2, len, ac.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    let last = 0, b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (kind === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
      else { b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0527; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.11; } // pink-ish
    }
  }
  return buf;
}

function build(ac, kind) {
  const out = ac.createGain();
  out.gain.value = 0;
  out.connect(ac.destination);
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac, kind);
  src.loop = true;
  const filter = ac.createBiquadFilter();
  if (kind === 'brown') { filter.type = 'lowpass'; filter.frequency.value = 500; }
  else { filter.type = 'bandpass'; filter.frequency.value = 1400; filter.Q.value = 0.5; }
  src.connect(filter).connect(out);
  src.start();
  const level = kind === 'brown' ? 0.5 : 0.35;
  out.gain.linearRampToValueAtTime(level, ac.currentTime + FADE);
  let drops = null;
  if (kind === 'rain') {
    // A few soft, random "drops" on top of the hiss.
    drops = setInterval(() => {
      if (ac.state !== 'running') return;
      const g = ac.createGain(), o = ac.createBufferSource(), f = ac.createBiquadFilter();
      o.buffer = src.buffer; f.type = 'highpass'; f.frequency.value = 2500 + Math.random() * 2500;
      const t = ac.currentTime;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.06 + Math.random() * 0.06, t + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      o.connect(f).connect(g).connect(out);
      o.start(t, Math.random() * 3, 0.1);
    }, 140);
  }
  return { out, src, drops };
}

function teardown(g) {
  if (!g) return;
  clearInterval(g.drops);
  try { g.src.stop(); } catch { /* already stopped */ }
  g.out.disconnect();
}

// Call from a tap (or from a function a tap called, synchronously): browsers only let sound start
// from a user gesture.
export function startAmbient(kind) {
  if (!SOUNDS.includes(kind) || kind === 'off') return stopAmbient();
  const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AC) return;
  const mine = ++gen;
  teardown(graph); graph = null;
  if (!ctx || ctx.state === 'closed') ctx = new AC();
  ctx.resume?.().catch(() => {});
  if (mine !== gen) return;
  graph = build(ctx, kind);
}

// Leaving the app mid-session: pause the same context (resuming it later needs no new tap).
export function pauseAmbient() { ctx?.suspend?.().catch(() => {}); }
export function resumeAmbient() { if (graph && ctx) ctx.resume?.().catch(() => {}); }

export function stopAmbient() {
  const mine = ++gen;
  const g = graph, ac = ctx;
  graph = null;
  if (!g || !ac) return;
  const t = ac.currentTime;
  g.out.gain.cancelScheduledValues(t);
  g.out.gain.setValueAtTime(g.out.gain.value, t);
  g.out.gain.linearRampToValueAtTime(0, t + 0.4);
  setTimeout(() => {
    teardown(g);
    // Close only if nothing newer started meanwhile; the next start makes a fresh context.
    if (mine === gen && ctx === ac) { ctx = null; ac.close().catch(() => {}); }
  }, 450);
}
