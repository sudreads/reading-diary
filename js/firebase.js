// The public layer: Firebase Auth (signed in with the Google token the app already has) and the
// Firestore reviews database. The SDK loads lazily, so the private diary never waits on it.

import { FIREBASE_CONFIG } from './config.js';

const SDK = 'https://www.gstatic.com/firebasejs/12.19.0';
let sdk = null; // { app, auth, db, fa, fs }
const EMULATED = ['localhost', '127.0.0.1'].includes(location.hostname) && new URLSearchParams(location.search).has('emu');
let loading = null;

export const isConfigured = () => !!FIREBASE_CONFIG;

// Memoised: two early callers must share one initializeApp, or the second one throws.
function load() {
  if (sdk) return Promise.resolve(sdk);
  if (!isConfigured()) return Promise.reject(new Error('firebase-not-configured'));
  loading ||= init().catch((e) => { loading = null; throw e; });
  return loading;
}

async function init() {
  const [{ initializeApp }, fa, fs] = await Promise.all([
    import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`), import(`${SDK}/firebase-firestore.js`),
  ]);
  const app = initializeApp(FIREBASE_CONFIG);
  // No popup/redirect resolver: sign-in is a credential exchange, so no cross-site auth iframe.
  const auth = fa.initializeAuth(app, { persistence: [fa.indexedDBLocalPersistence] });
  // Memory cache only: nothing queued here can replay after sign-out or an account switch.
  const db = fs.initializeFirestore(app, { localCache: fs.memoryLocalCache() });
  // Local testing only (tools/dev_serve.py, localhost + ?emu): talk to the Firebase emulators.
  if (EMULATED) {
    fa.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    fs.connectFirestoreEmulator(db, '127.0.0.1', 8085);
  }
  await auth.authStateReady();
  sdk = { app, auth, db, fa, fs };
  return sdk;
}

export async function currentUser() {
  if (!isConfigured()) return null;
  const { auth } = await load();
  return auth.currentUser;
}

// Exchange the Google access token for a Firebase session (kept in IndexedDB by Firebase).
export async function signInWithGoogleToken(accessToken, email) {
  const { auth, fa } = await load();
  if (auth.currentUser && auth.currentUser.email === email) return auth.currentUser;
  const cred = fa.GoogleAuthProvider.credential(null, accessToken);
  const res = await fa.signInWithCredential(auth, cred);
  return res.user;
}

// Emulator-only test sign-in (the Auth emulator accepts a fake Google id token as JSON).
export async function emuSignIn(email) {
  if (!EMULATED) throw new Error('emulator only');
  const { auth, fa } = await load();
  const sub = email.replace(/[^a-z0-9]/gi, '').slice(0, 20);
  const res = await fa.signInWithCredential(auth, fa.GoogleAuthProvider.credential(JSON.stringify({ sub, email, email_verified: true })));
  return res.user;
}

export async function signOut() {
  if (!sdk) return;
  await sdk.fa.signOut(sdk.auth);
}

// ----- profile -----

export async function myHandle(uid) {
  const { db, fs } = await load();
  const snap = await fs.getDoc(fs.doc(db, 'users', uid));
  return snap.exists() ? snap.data().handle : null;
}

export async function handleTaken(handle) {
  const { db, fs } = await load();
  return (await fs.getDoc(fs.doc(db, 'handles', handle))).exists();
}

export async function claimHandle(uid, handle) {
  const { db, fs } = await load();
  const b = fs.writeBatch(db);
  b.set(fs.doc(db, 'handles', handle), { uid, createdAt: fs.serverTimestamp() });
  b.set(fs.doc(db, 'users', uid), { handle, createdAt: fs.serverTimestamp() });
  await b.commit();
}

export async function isAdmin(uid) {
  const { db, fs } = await load();
  try { return (await fs.getDoc(fs.doc(db, 'admins', uid))).exists(); } catch { return false; }
}

// ----- private diary records (2.0) -----

const RECORD_PAGE = 300;
const recordRef = (fs, db, uid, rid) => fs.doc(db, 'users', uid, 'records', rid);
const toRecordDoc = (fs, d) => ({ kind: d.kind, id: d.id, data: d.data, t: d.t, d: d.d, deleted: d.deleted, u: fs.serverTimestamp() });
const fromSnap = (s) => { const x = s.data(); return { rid: s.id, kind: x.kind, id: x.id, data: x.data, t: x.t, d: x.d, deleted: x.deleted, uMs: x.u?.toMillis?.() || 0, snap: s }; };

// The injected api cloud.js expects, bound to one account.
export function recordsApi(uid) {
  return {
    pageSize: RECORD_PAGE,
    async writeBatch(docs) {
      const { db, fs } = await load();
      const b = fs.writeBatch(db);
      for (const d of docs) b.set(recordRef(fs, db, uid, d.rid), toRecordDoc(fs, d));
      await b.commit();
    },
    async writeOne(d) {
      const { db, fs } = await load();
      await fs.setDoc(recordRef(fs, db, uid, d.rid), toRecordDoc(fs, d));
    },
    async getOne(rid) {
      const { db, fs } = await load();
      const s = await fs.getDoc(recordRef(fs, db, uid, rid));
      return s.exists() ? fromSnap(s) : null;
    },
    async page(sinceMs, after) {
      const { db, fs } = await load();
      const parts = [fs.collection(db, 'users', uid, 'records'), fs.where('u', '>', fs.Timestamp.fromMillis(sinceMs)), fs.orderBy('u')];
      if (after) parts.push(fs.startAfter(after.snap));
      parts.push(fs.limit(RECORD_PAGE));
      const res = await fs.getDocs(fs.query(...parts));
      const docs = res.docs.map(fromSnap);
      return { docs, last: docs.at(-1) || null };
    },
  };
}

// ----- catalog (2.0) -----

// Registers a book in the shared catalog (existence + display hints). Immutable once there, so
// "already exists" is success. Needed before anyone can review it.
export async function ensureCatalog(uid, b) {
  const { db, fs } = await load();
  const ref = fs.doc(db, 'catalog', b.key);
  const have = await fs.getDoc(ref);
  if (have.exists()) return have.data();
  const title = String(b.title || '').slice(0, 300) || 'Untitled';
  try {
    await fs.setDoc(ref, {
      key: b.key, title, titleLower: title.toLowerCase(), author: String(b.author || '').slice(0, 300),
      isbn13: /^97[89]\d{10}$/.test(b.isbn13 || '') ? b.isbn13 : '', pages: Number.isInteger(b.pages) && b.pages >= 0 ? Math.min(b.pages, 100000) : 0,
      coverUrl: b.coverUrl || '', createdBy: uid, createdAt: fs.serverTimestamp(),
    });
  } catch (e) {
    if (!(await fs.getDoc(ref)).exists()) throw e; // someone else registered it a moment ago: fine
  }
  return (await fs.getDoc(ref)).data();
}

export async function catalogDoc(key) {
  const { db, fs } = await load();
  const s = await fs.getDoc(fs.doc(db, 'catalog', key));
  return s.exists() ? s.data() : null;
}

// ----- reviews (2.0: books/{bookKey}/reviews/{uid}; 1.x works/{OL}/reviews stay readable) -----

const legacyWork = (key) => (key.startsWith('ol:') ? key.slice(3) : null);
const toReview2 = (snap, legacy) => {
  const d = snap.data();
  return { id: snap.id, uid: d.uid, handle: d.handle, rating: d.rating, text: d.text, bookKey: d.bookKey || (legacy ? `ol:${d.workId}` : ''),
    title: d.title || '', author: d.author || '', coverUrl: d.coverUrl || '', legacy,
    createdAt: d.createdAt?.toMillis?.() || 0, updatedAt: d.updatedAt?.toMillis?.() || 0, snap };
};

// Newest first; the new path wins over a 1.x review by the same person.
export async function reviewsFor(key, after = null) {
  const { db, fs } = await load();
  const page = (col) => {
    const parts = [col, fs.orderBy('createdAt', 'desc')];
    if (after?.[col.path]) parts.push(fs.startAfter(after[col.path]));
    parts.push(fs.limit(50));
    return fs.getDocs(fs.query(...parts));
  };
  const main = fs.collection(db, 'books', key, 'reviews');
  const old = legacyWork(key) ? fs.collection(db, 'works', legacyWork(key), 'reviews') : null;
  const [a, b] = await Promise.all([page(main), old && !after ? page(old) : null]);
  const byUid = new Map();
  for (const s of b?.docs || []) byUid.set(s.data().uid, toReview2(s, true));
  for (const s of a.docs) byUid.set(s.data().uid, toReview2(s, false));
  const list = [...byUid.values()].sort((x, y) => y.createdAt - x.createdAt);
  const cursor = { [main.path]: a.docs.at(-1) || null };
  return { list, cursor, more: a.docs.length === 50 };
}

export async function upsertReview2(uid, handle, book, rating, text) {
  const { db, fs } = await load();
  const cat = await ensureCatalog(uid, book); // the display fields must match the catalog entry
  const ref = fs.doc(db, 'books', book.key, 'reviews', uid);
  const existing = await fs.getDoc(ref);
  if (existing.exists()) {
    await fs.updateDoc(ref, { rating, text, updatedAt: fs.serverTimestamp() });
  } else {
    await fs.setDoc(ref, { bookKey: book.key, uid, handle, rating, text, title: cat.title, author: cat.author, coverUrl: cat.coverUrl,
      createdAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() });
  }
}

// Removes the review at both homes (a 1.x review may still sit under works/).
export async function deleteReview2(key, uid) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'books', key, 'reviews', uid));
  if (legacyWork(key)) await fs.deleteDoc(fs.doc(db, 'works', legacyWork(key), 'reviews', uid)).catch(() => {});
}

// Explore: the newest reviews across every book, 30 at a time.
export async function latestReviews(after = null) {
  const { db, fs } = await load();
  const parts = [fs.collectionGroup(db, 'reviews'), fs.orderBy('createdAt', 'desc')];
  if (after) parts.push(fs.startAfter(after));
  parts.push(fs.limit(30));
  const res = await fs.getDocs(fs.query(...parts));
  return { list: res.docs.map((s) => toReview2(s, !s.data().bookKey)), last: res.docs.at(-1) || null };
}

// ----- friends (2.2): requests by @handle, two-edge friendships, friends-only activity cards -----

export async function uidForHandle(handle) {
  const { db, fs } = await load();
  const s = await fs.getDoc(fs.doc(db, 'handles', handle));
  return s.exists() ? s.data().uid : null;
}

export async function friendRequests(me) {
  const { db, fs } = await load();
  const col = fs.collection(db, 'friendRequests');
  const [inc, out] = await Promise.all([
    fs.getDocs(fs.query(col, fs.where('to', '==', me), fs.limit(50))),
    fs.getDocs(fs.query(col, fs.where('from', '==', me), fs.limit(50))),
  ]);
  const toObj = (s) => ({ id: s.id, ...s.data() });
  return { incoming: inc.docs.map(toObj), outgoing: out.docs.map(toObj) };
}

export async function sendFriendRequest(me, myHandle, toUid, toHandle) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'friendRequests', `${me}_${toUid}`), { from: me, to: toUid, fromHandle: myHandle, toHandle, createdAt: fs.serverTimestamp() });
}

// One batch: consume the request and create both edges (the rules check all three together).
export async function acceptFriendRequest(me, myHandle, req) {
  const { db, fs } = await load();
  const b = fs.writeBatch(db);
  b.delete(fs.doc(db, 'friendRequests', `${req.from}_${me}`));
  b.set(fs.doc(db, 'friends', me, 'list', req.from), { handle: req.fromHandle, since: fs.serverTimestamp() });
  b.set(fs.doc(db, 'friends', req.from, 'list', me), { handle: myHandle, since: fs.serverTimestamp() });
  await b.commit();
  // If you both pressed Add at the same moment, your own request to them is left over: drop it.
  await fs.deleteDoc(fs.doc(db, 'friendRequests', `${me}_${req.from}`)).catch(() => {});
}

export async function deleteFriendRequest(id) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'friendRequests', id));
}

export async function friendsList(me) {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'friends', me, 'list'), fs.limit(200)));
  return res.docs.map((s) => ({ uid: s.id, handle: s.data().handle })).sort((a, b) => a.handle.localeCompare(b.handle));
}

export async function unfriend(me, other) {
  const { db, fs } = await load();
  const b = fs.writeBatch(db);
  b.delete(fs.doc(db, 'friends', me, 'list', other));
  b.delete(fs.doc(db, 'friends', other, 'list', me));
  await b.commit();
}

export async function writeActivity(me, card) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'activity', me), { ...card, updatedAt: fs.serverTimestamp() });
}

export async function friendActivity(uid) {
  const { db, fs } = await load();
  const s = await fs.getDoc(fs.doc(db, 'activity', uid));
  return s.exists() ? { uid, ...s.data(), updatedAt: s.data().updatedAt?.toMillis?.() || 0 } : null;
}

// ----- reports + admin -----

export async function report(workId, reviewerUid, uid, reason) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'reports', `${workId}_${reviewerUid}_${uid}`), { workId, reviewerUid, uid, reason, createdAt: fs.serverTimestamp() });
}

export async function listReports() {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'reports'), fs.limit(50)));
  return res.docs.map((s) => ({ id: s.id, ...s.data() }));
}

export async function dismissReport(id) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'reports', id));
}

// ----- live sprints (3.4) -----

// The server's clock, from one write + read-back of clock/{uid}: offset = server - local (ms).
export async function serverOffset(uid) {
  const { db, fs } = await load();
  const ref = fs.doc(db, 'clock', uid);
  const t0 = Date.now();
  await fs.setDoc(ref, { at: fs.serverTimestamp() });
  const snap = await fs.getDoc(ref);
  const t1 = Date.now();
  const at = snap.data()?.at?.toMillis?.();
  return typeof at === 'number' ? Math.round(at - (t0 + t1) / 2) : 0;
}

const personRef = (db, fs, rid, uid) => fs.doc(db, 'sprints', rid, 'people', uid);

export async function joinSprint(uid, rid, handle, book) {
  const { db, fs } = await load();
  await fs.setDoc(personRef(db, fs, rid, uid), {
    uid, handle, book, joinedAt: fs.serverTimestamp(), seenAt: fs.serverTimestamp(), state: 'reading', takeaway: '', mood: '',
  });
}

// state: 'reading' (heartbeat) | 'done' | 'left'; extra: { takeaway, mood } (done only).
export async function sprintUpdate(uid, rid, state, extra = {}) {
  const { db, fs } = await load();
  await fs.updateDoc(personRef(db, fs, rid, uid), { seenAt: fs.serverTimestamp(), state, ...extra });
}

const personOf = (s) => ({ ...s.data(), uid: s.id });

// Live roster of one room. Returns the unsubscribe function.
export async function watchRoom(rid, onPeople, onError) {
  const { db, fs } = await load();
  return fs.onSnapshot(fs.query(fs.collection(db, 'sprints', rid, 'people'), fs.limit(50)),
    (snap) => onPeople(snap.docs.map(personOf)), (e) => onError?.(e));
}

export async function roomPeople(rid) {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'sprints', rid, 'people'), fs.limit(50)));
  return res.docs.map(personOf);
}

// emoji null removes my reaction.
export async function react(rid, owner, uid, emoji) {
  const { db, fs } = await load();
  const ref = fs.doc(db, 'sprints', rid, 'people', owner, 'reactions', uid);
  if (emoji) await fs.setDoc(ref, { uid, emoji, at: fs.serverTimestamp() });
  else await fs.deleteDoc(ref);
}

export async function watchReactions(rid, owner, onList) {
  const { db, fs } = await load();
  return fs.onSnapshot(fs.query(fs.collection(db, 'sprints', rid, 'people', owner, 'reactions'), fs.limit(50)),
    (snap) => onList(snap.docs.map((s) => ({ ...s.data(), uid: s.id }))), () => {});
}

export async function reportSprint(rid, owner, uid, reason) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'sprintReports', `${rid}_${owner}_${uid}`), { rid, owner, uid, reason, createdAt: fs.serverTimestamp() });
}

export async function listSprintReports() {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'sprintReports'), fs.limit(50)));
  return res.docs.map((s) => ({ id: s.id, ...s.data() }));
}

export async function dismissSprintReport(id) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'sprintReports', id));
}

// Admin: the post, its reactions and the report, gone.
export async function removeSprintPost(rid, owner, reportId) {
  const { db, fs } = await load();
  const rx = await fs.getDocs(fs.query(fs.collection(db, 'sprints', rid, 'people', owner, 'reactions'), fs.limit(50)));
  const b = fs.writeBatch(db);
  rx.docs.forEach((d) => b.delete(d.ref));
  b.delete(personRef(db, fs, rid, owner));
  if (reportId) b.delete(fs.doc(db, 'sprintReports', reportId));
  await b.commit();
}

// ----- squads (3.4) -----

export async function mySquadId(uid) {
  const { db, fs } = await load();
  const s = await fs.getDoc(fs.doc(db, 'squadOf', uid));
  return s.exists() ? s.data().squad : null;
}

export async function squadDoc(sq) {
  const { db, fs } = await load();
  const s = await fs.getDoc(fs.doc(db, 'squads', sq));
  return s.exists() ? { id: s.id, ...s.data() } : null;
}

// A new squad with its code and my squadOf, one batch. A taken code fails the batch: try another.
export async function createSquad(uid, handle, name, today, makeCode) {
  const { db, fs } = await load();
  for (let i = 0; i < 4; i++) {
    const code = makeCode();
    const ref = fs.doc(fs.collection(db, 'squads'));
    const b = fs.writeBatch(db);
    b.set(ref, { name, code, members: [uid], handles: { [uid]: handle }, joined: { [uid]: today }, createdAt: fs.serverTimestamp() });
    b.set(fs.doc(db, 'squadCodes', code), { squad: ref.id });
    b.set(fs.doc(db, 'squadOf', uid), { squad: ref.id });
    try { await b.commit(); return ref.id; } catch (e) {
      if (e.code !== 'permission-denied' || i === 3 || (await fs.getDoc(fs.doc(db, 'squadOf', uid))).exists()) throw e;
    }
  }
  throw new Error('no free code');
}

export async function squadForCode(code) {
  const { db, fs } = await load();
  const s = await fs.getDoc(fs.doc(db, 'squadCodes', code));
  return s.exists() ? s.data().squad : null;
}

// Joining: the squad id comes from the code. A non-member cannot read the member list, so the
// server appends me (arrayUnion); the rules still see the full new list and check it (max 4).
export async function joinSquad(uid, handle, sq, today) {
  const { db, fs } = await load();
  const b = fs.writeBatch(db);
  b.update(fs.doc(db, 'squads', sq), { members: fs.arrayUnion(uid), [`handles.${uid}`]: handle, [`joined.${uid}`]: today });
  b.set(fs.doc(db, 'squadOf', uid), { squad: sq });
  await b.commit();
}

export async function renameSquad(sq, name) {
  const { db, fs } = await load();
  await fs.updateDoc(fs.doc(db, 'squads', sq), { name });
}

// Leave in one batch (squad update or, as the last member, delete with its code); then the
// nudges to and from me, best effort.
export async function leaveSquad(uid, sq) {
  const { db, fs } = await load();
  const ref = fs.doc(db, 'squads', sq);
  const snap = await fs.getDoc(ref);
  const nudges = fs.collection(db, 'squads', sq, 'nudges');
  if (snap.exists()) {
    const d = snap.data();
    const last = d.members.length === 1 && d.members[0] === uid;
    // Nudges first, while still a member (only members can look them up): as the last member all
    // of them, otherwise those to and from me.
    const queries = last ? [fs.query(nudges, fs.limit(200))]
      : ['from', 'to'].map((f) => fs.query(nudges, fs.where(f, '==', uid), fs.limit(100)));
    for (const q of queries) {
      const found = await fs.getDocs(q).catch(() => null);
      for (const n of found?.docs || []) await fs.deleteDoc(n.ref).catch(() => {});
    }
    const b = fs.writeBatch(db);
    if (last) { b.delete(ref); b.delete(fs.doc(db, 'squadCodes', d.code)); }
    else b.update(ref, { members: d.members.filter((m) => m !== uid), [`handles.${uid}`]: fs.deleteField(), [`joined.${uid}`]: fs.deleteField() });
    b.delete(fs.doc(db, 'squadOf', uid));
    b.delete(fs.doc(db, 'squads', sq, 'days', uid));
    await b.commit();
  } else {
    await fs.deleteDoc(fs.doc(db, 'squadOf', uid));
  }
}

export async function squadDays(sq) {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'squads', sq, 'days'), fs.limit(10)));
  return Object.fromEntries(res.docs.map((s) => [s.id, s.data()]));
}

export async function publishDays(uid, sq, { read, covered }) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'squads', sq, 'days', uid), { read, covered, updatedAt: fs.serverTimestamp() });
}

export async function nudge(sq, from, to, fromHandle, date) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'squads', sq, 'nudges', `${from}_${to}_${date}`), { from, to, fromHandle, date, at: fs.serverTimestamp() });
}

export async function nudgesFor(sq, uid, date) {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'squads', sq, 'nudges'), fs.where('to', '==', uid), fs.where('date', '==', date), fs.limit(10)));
  return res.docs.map((s) => ({ id: s.id, ...s.data() }));
}

export async function sentNudges(sq, uid, date) {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'squads', sq, 'nudges'), fs.where('from', '==', uid), fs.where('date', '==', date), fs.limit(10)));
  return res.docs.map((s) => s.data().to);
}

export async function dismissNudge(sq, id) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'squads', sq, 'nudges', id));
}

// ----- deleting an account (decisions in erase.js, the flow in syncer.js) -----

export const emulated = () => EMULATED;
export const googleSubOf = (user) => user?.providerData?.find((p) => p.providerId === 'google.com')?.uid || '';

// The permanent marker: once it exists the rules refuse every write from this account.
export async function isMarked(uid) {
  const { db, fs } = await load();
  return (await fs.getDoc(fs.doc(db, 'deleting', uid))).exists();
}
export async function mark(uid) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'deleting', uid), { at: fs.serverTimestamp() });
}

// Signs in with a fresh Google token. isNew: Firebase created the account for this very sign-in.
export async function signInFresh(accessToken) {
  const { auth, fa } = await load();
  const res = await fa.signInWithCredential(auth, fa.GoogleAuthProvider.credential(null, accessToken));
  return { user: res.user, isNew: !!fa.getAdditionalUserInfo(res)?.isNewUser };
}

// Firebase only deletes a user who signed in moments ago. (The emulator has no Google: it takes
// the same fake id token emuSignIn uses.)
export async function reauth(user, accessToken) {
  const { fa } = await load();
  const cred = EMULATED
    ? fa.GoogleAuthProvider.credential(JSON.stringify({ sub: user.email.replace(/[^a-z0-9]/gi, '').slice(0, 20), email: user.email, email_verified: true }))
    : fa.GoogleAuthProvider.credential(null, accessToken);
  await fa.reauthenticateWithCredential(user, cred);
}

// ----- learn from others (3.5): spoiler-free shared notes, Teach Someone lessons -----

const tsMs = (v) => v?.toMillis?.() || 0;
const noteOf = (snap) => { const d = snap.data(); return { id: snap.id, ...d, createdAt: tsMs(d.createdAt), updatedAt: tsMs(d.updatedAt) }; };

// Create or update one shared note. The percent stamp is fixed at creation (the rules refuse a change).
export async function shareNote(uid, handle, book, id, { kind, text, at }) {
  const { db, fs } = await load();
  await ensureCatalog(uid, book);
  const ref = fs.doc(db, 'books', book.key, 'notes', id);
  const have = await fs.getDoc(ref);
  if (have.exists()) {
    const d = have.data();
    if (d.text === text && d.kind === kind) return;
    await fs.updateDoc(ref, { text, kind, updatedAt: fs.serverTimestamp() });
  } else {
    await fs.setDoc(ref, { uid, handle, bookKey: book.key, kind, text, at, createdAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() });
  }
}

export async function unshareNote(key, id) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'books', key, 'notes', id));
}

// The 50 nearest notes at or before a percent, and whether there are any after it.
export async function notesUpTo(key, pct) {
  const { db, fs } = await load();
  const col = fs.collection(db, 'books', key, 'notes');
  const [upTo, later] = await Promise.all([
    fs.getDocs(fs.query(col, fs.where('at', '<=', pct), fs.orderBy('at', 'desc'), fs.orderBy('createdAt', 'desc'), fs.limit(50))),
    pct < 100 ? fs.getDocs(fs.query(col, fs.where('at', '>', pct), fs.limit(1))) : null,
  ]);
  return { list: upTo.docs.map(noteOf), later: !!later && !later.empty };
}

export async function isModerated(type, id) {
  const { db, fs } = await load();
  return (await fs.getDoc(fs.doc(db, 'moderated', `${type}_${id}`))).exists();
}

export async function postLesson(uid, handle, book, id, text) {
  const { db, fs } = await load();
  const cat = await ensureCatalog(uid, book); // the display fields must match the catalog entry
  await fs.setDoc(fs.doc(db, 'lessons', id), { uid, handle, bookKey: book.key, title: cat.title, author: cat.author, coverUrl: cat.coverUrl,
    text, createdAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() });
}

export async function deleteLesson(id) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'lessons', id));
}

export async function latestLessons(after = null) {
  const { db, fs } = await load();
  const parts = [fs.collection(db, 'lessons'), fs.orderBy('createdAt', 'desc')];
  if (after) parts.push(fs.startAfter(after));
  parts.push(fs.limit(30));
  const res = await fs.getDocs(fs.query(...parts));
  return { list: res.docs.map(noteOf), last: res.docs.at(-1) || null, more: res.docs.length === 30 };
}

export async function myLessons(uid) {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'lessons'), fs.where('uid', '==', uid), fs.limit(30)));
  return res.docs.map(noteOf).sort((a, b) => b.createdAt - a.createdAt);
}

export async function reportContent(uid, { type, bookKey, targetId, reason }) {
  const { db, fs } = await load();
  await fs.setDoc(fs.doc(db, 'contentReports', `${type}_${targetId}_${uid}`), { type, bookKey, targetId, uid, reason, createdAt: fs.serverTimestamp() });
}

// Admin: the reported item with its report (the item may already be gone).
export async function listContentReports() {
  const { db, fs } = await load();
  const res = await fs.getDocs(fs.query(fs.collection(db, 'contentReports'), fs.limit(50)));
  return Promise.all(res.docs.map(async (s) => {
    const r = { id: s.id, ...s.data() };
    const ref = r.type === 'note' ? fs.doc(db, 'books', r.bookKey, 'notes', r.targetId) : fs.doc(db, 'lessons', r.targetId);
    const t = await fs.getDoc(ref).catch(() => null);
    return { ...r, target: t?.exists() ? t.data() : null };
  }));
}

export async function dismissContentReport(id) {
  const { db, fs } = await load();
  await fs.deleteDoc(fs.doc(db, 'contentReports', id));
}

// Admin removal: the marker and the delete in one batch, so the author can't share it again.
export async function moderate(r) {
  const { db, fs } = await load();
  const b = fs.writeBatch(db);
  b.set(fs.doc(db, 'moderated', `${r.type}_${r.targetId}`), { at: fs.serverTimestamp() });
  b.delete(r.type === 'note' ? fs.doc(db, 'books', r.bookKey, 'notes', r.targetId) : fs.doc(db, 'lessons', r.targetId));
  if (r.id) b.delete(fs.doc(db, 'contentReports', r.id));
  await b.commit();
}

export async function deleteUser(user) { await user.delete(); }

// Everything other members can see of this account. Requests go first, then friendships, so
// nobody can accept a request into a friendship that is about to be removed; a last pass catches
// anything that arrived meanwhile. Safe to run again after an interruption.
export async function deletePublic(uid, bookKeys) {
  const { db, fs } = await load();
  const clearRequests = async () => {
    for (;;) {
      const { incoming, outgoing } = await friendRequests(uid);
      if (!incoming.length && !outgoing.length) break;
      for (const r of [...incoming, ...outgoing]) await fs.deleteDoc(fs.doc(db, 'friendRequests', r.id));
    }
  };
  const clearFriends = async () => {
    for (;;) {
      const list = await fs.getDocs(fs.query(fs.collection(db, 'friends', uid, 'list'), fs.limit(100)));
      if (list.empty) break;
      for (const d of list.docs) await unfriend(uid, d.id);
    }
  };
  await clearRequests();
  await clearFriends();
  // Every review, wherever it is (books/ and 1.x works/), in pages of 30 - then the keys this
  // phone knows as a second pass.
  for (;;) {
    const mine = await fs.getDocs(fs.query(fs.collectionGroup(db, 'reviews'), fs.where('uid', '==', uid), fs.limit(30)));
    if (mine.empty) break;
    for (const d of mine.docs) await fs.deleteDoc(d.ref);
  }
  for (const k of bookKeys) {
    await fs.deleteDoc(fs.doc(db, 'books', k, 'reviews', uid));
    if (k.startsWith('ol:')) await fs.deleteDoc(fs.doc(db, 'works', k.slice(3), 'reviews', uid));
  }
  const reports = await fs.getDocs(fs.query(fs.collection(db, 'reports'), fs.where('uid', '==', uid)));
  for (const d of reports.docs) await fs.deleteDoc(d.ref);
  await fs.deleteDoc(fs.doc(db, 'activity', uid));
  // 3.4: my squad (leaving it, or deleting it as the last member), every sprint post of mine with
  // its reactions, every reaction of mine, my sprint reports and clock.
  const sq = await mySquadId(uid).catch(() => null);
  if (sq) await leaveSquad(uid, sq);
  for (;;) {
    const posts = await fs.getDocs(fs.query(fs.collectionGroup(db, 'people'), fs.where('uid', '==', uid), fs.limit(50)));
    if (posts.empty) break;
    for (const p of posts.docs) {
      const rx = await fs.getDocs(fs.query(fs.collection(p.ref, 'reactions'), fs.limit(50)));
      for (const r of rx.docs) await fs.deleteDoc(r.ref);
      await fs.deleteDoc(p.ref);
    }
  }
  for (;;) {
    const rx = await fs.getDocs(fs.query(fs.collectionGroup(db, 'reactions'), fs.where('uid', '==', uid), fs.limit(50)));
    if (rx.empty) break;
    for (const r of rx.docs) await fs.deleteDoc(r.ref);
  }
  const sprintReports = await fs.getDocs(fs.query(fs.collection(db, 'sprintReports'), fs.where('uid', '==', uid)));
  for (const d of sprintReports.docs) await fs.deleteDoc(d.ref);
  await fs.deleteDoc(fs.doc(db, 'clock', uid));
  // 3.5: my shared notes, my lessons, my content reports.
  for (;;) {
    const notes = await fs.getDocs(fs.query(fs.collectionGroup(db, 'notes'), fs.where('uid', '==', uid), fs.limit(50)));
    if (notes.empty) break;
    for (const d of notes.docs) await fs.deleteDoc(d.ref);
  }
  for (;;) {
    const lessons = await fs.getDocs(fs.query(fs.collection(db, 'lessons'), fs.where('uid', '==', uid), fs.limit(30)));
    if (lessons.empty) break;
    for (const d of lessons.docs) await fs.deleteDoc(d.ref);
  }
  const contentReports = await fs.getDocs(fs.query(fs.collection(db, 'contentReports'), fs.where('uid', '==', uid)));
  for (const d of contentReports.docs) await fs.deleteDoc(d.ref);
  await clearRequests();
  await clearFriends();
}

// The private diary saved in the account. Allowed by the rules only once the marker exists.
export async function deleteRecords(uid) {
  const { db, fs } = await load();
  for (;;) {
    const page = await fs.getDocs(fs.query(fs.collection(db, 'users', uid, 'records'), fs.limit(300)));
    if (page.empty) break;
    const b = fs.writeBatch(db);
    for (const d of page.docs) b.delete(d.ref);
    await b.commit();
  }
}
