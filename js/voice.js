// Voice-to-note with the browser's own speech recognition. Chrome sends the audio to Google's
// speech service to turn it into text (said in privacy.html); the app never records or keeps audio.

const Rec = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
export const voiceSupported = () => !!Rec();

export const MAX_LISTEN_MS = 20000;

const ERRORS = {
  'not-allowed': 'Microphone is blocked for this app',
  'service-not-allowed': 'Microphone is blocked for this app',
  'audio-capture': 'No microphone found',
  network: 'Voice needs a connection',
};

// onFinal(text): each finished phrase, exactly once. onInterim(text): the phrase being spoken now
// (replaces the previous preview). onEnd(errorMessage|null): exactly once, however it ended.
// Returns stop().
export function listen({ lang = navigator.language || 'en-US', onFinal, onInterim, onEnd }) {
  const R = Rec();
  if (!R) { onEnd?.('Voice notes aren\'t available in this browser'); return () => {}; }
  const r = new R();
  r.lang = lang;
  r.interimResults = true;
  r.continuous = false;
  r.maxAlternatives = 1;
  let ended = false, error = null;
  const done = new Set(); // final results already handed over (some Android builds repeat them)
  const timer = setTimeout(() => stop(), MAX_LISTEN_MS);

  function finish() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    onInterim?.('');
    onEnd?.(error);
  }
  function stop() {
    if (ended) return;
    try { r.stop(); } catch { finish(); }
    // Some builds never fire onend after stop(): don't leave the button stuck on "Listening".
    setTimeout(finish, 1500);
  }

  r.onresult = (e) => {
    if (ended) return;
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i];
      if (res.isFinal) { if (!done.has(i)) { done.add(i); onFinal?.(res[0].transcript.trim()); } }
      else interim += res[0].transcript;
    }
    onInterim?.(interim.trim());
  };
  r.onerror = (e) => {
    if (ended) return;
    if (e.error !== 'no-speech' && e.error !== 'aborted') error = ERRORS[e.error] || 'Voice note didn\'t work - try typing';
    finish(); // don't wait for an onend that some builds never send
  };
  r.onend = finish;
  try { r.start(); } catch { error = 'Voice note didn\'t work - try typing'; finish(); }
  return stop;
}
