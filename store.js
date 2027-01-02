// Browser replacement for Itunes.py + Db.py + Main.py. Exposes localApi(), autoCheck().
const BASE = 'https://itunes.apple.com';
const CHECK_EVERY_MS = 6 * 3600 * 1000;
const ART_SIZE = '300x300';                 // shown at 64-140px; 300 covers 2x/3x screens
const ROUTINE_LIMIT = 30, FULL_LIMIT = 200; // newest releases per routine check vs. full refresh
const FULL_EVERY_MS = 14 * 864e5;           // each artist gets a full refresh at least this often
const HOT_DAYS = 90;
// Skipping is OFF: every artist is checked every time. To skip artists that were checked recently and
// are not favorites / recently active, set this to e.g. 24 * 3600 * 1000 (24 hours).
const COLD_EVERY_MS = 0;
const isoDaysAgo = n => { const d = new Date(Date.now() - n * 864e5);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- iTunes client (fetch, with JSONP fallback if the browser blocks CORS) ----------
function jsonp(url) {
  return new Promise((res, rej) => {
    const cb = '_jp' + Math.random().toString(36).slice(2), s = document.createElement('script');
    const done = () => { clearTimeout(t); delete window[cb]; s.remove(); };
    const t = setTimeout(() => { done(); rej(new Error('timeout')); }, 10000);
    window[cb] = d => { done(); res(d); };
    s.onerror = () => { done(); rej(new Error('network error')); };
    s.src = url + '&callback=' + cb;
    document.head.append(s);
  });
}
async function get(path, params) {
  const url = BASE + path + '?' + new URLSearchParams(params);
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      let data;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        let response;
        try { response = await fetch(url, { signal: controller.signal }); }
        finally { clearTimeout(timer); }
        if (!response.ok) {
          const err = new Error('HTTP ' + response.status);
          err.status = response.status;
          throw err;
        }
        data = await response.json();
      } catch (e) {
        if (e instanceof TypeError) data = await jsonp(url);
        else throw e;
      }
      if (!data || typeof data !== 'object' || !Array.isArray(data.results))
        throw new Error('Unexpected Apple Music response');
      return data;
    } catch (e) {
      last = e;
      // Do not retry permanent client errors; retry rate limits, server errors and network failures.
      if (e.status && e.status >= 400 && e.status < 500 && e.status !== 429 && e.status !== 403) break;
      if (i < 2) await sleep(Math.min(8000, 1000 * (2 ** i)));
    }
  }
  const err = new Error('Apple Music request failed: ' + (last?.message || 'unknown error'));
  err.status = last?.status;
  // No HTTP status (offline, timeout, bad/blocked response), rate limiting or a server error: not this artist's fault.
  err.transient = !last?.status || last.status === 429 || last.status === 403 || last.status >= 500;
  throw err;
}
const FEATURE_CREDIT_RX = /[\(\[]\s*(?:feat\.?|featuring|ft\.?|with)\s+([^\)\]]+)[\)\]]/gi;
function featuredCredits(title, followedNames = []) {
  const matches = [...String(title || '').matchAll(FEATURE_CREDIT_RX)];
  const raw = matches.flatMap(m => Classify.splitCredits(m[1], followedNames));
  return [...new Map(raw.map(name => [Classify.norm(name), name])).values()];
}
async function searchArtists(term, limit = 10) {
  const d = await get('/search', { term, entity: 'musicArtist', limit, country: 'us' });
  return (d.results || []).filter(a => a.artistId && a.artistName).map(a => ({
    artist_id: a.artistId, name: a.artistName, url: a.artistLinkUrl, genre: a.primaryGenreName }));
}
// Artist picture for a search result. Apple's artist search returns none, so this applies the same rule the
// followed-artist pictures use (see deriveFromReleases in index.html): the newest released album or EP the artist
// owns, never a feature, an unreleased item, a live album or a compilation; the newest single only as a fallback.
const artCache = new Map();
async function fetchArtistArt(id) {
  if (artCache.has(id)) return artCache.get(id);
  const d = await get('/lookup', { id, entity: 'album', sort: 'recent', limit: ROUTINE_LIMIT });
  const a = d.results.find(x => x.wrapperType === 'artist');
  let url = '';
  if (a) {
    const today = isoDaysAgo(0);
    const own = d.results.filter(x => x.wrapperType === 'collection')
      .map(x => parseRelease(x, a.artistName, a.artistId, [a.artistName]))
      .filter(r => r && r.artwork_url && !r.is_feature && !(r.release_date > today))
      .sort((p, q) => q.release_date.localeCompare(p.release_date));
    const cat = r => Classify.categoryOf(r.kind, r.is_feature, r.variant);
    const pick = own.find(r => cat(r) === 'album' || cat(r) === 'ep') || own.find(r => cat(r) === 'single');
    url = pick ? pick.artwork_url : '';
  }
  artCache.set(id, url);
  return url;
}
// Track list for one release. Not stored: fetched when a release sheet is opened and kept for this session only.
// Failures are never cached, so reopening the sheet retries.
const trackCache = new Map();
async function fetchTracks(id) {
  if (trackCache.has(id)) return trackCache.get(id);
  const d = await get('/lookup', { id, entity: 'song', limit: 200 });
  const tracks = d.results.filter(x => x.wrapperType === 'track' && String(x.trackName ?? '').trim())
    .map(x => ({ disc: parseInt(x.discNumber, 10) || 1, number: parseInt(x.trackNumber, 10) || 0, name: String(x.trackName).trim(),
      artist: String(x.artistName || ''), ms: parseInt(x.trackTimeMillis, 10) || 0, explicit: x.trackExplicitness === 'explicit' }))
    .sort((a, b) => a.disc - b.disc || a.number - b.number);
  const col = d.results.find(x => x.wrapperType === 'collection') || {};
  const songs = d.results.filter(x => x.wrapperType === 'track');
  const out = { tracks, copyright: String(col.copyright || ''), unplayable: songs.length > 0 && songs.every(x => x.isStreamable === false) };
  if (trackCache.size >= 50) trackCache.delete(trackCache.keys().next().value);
  trackCache.set(id, out);
  return out;
}
// A release dated in the next few days can already be playable: Apple sometimes lists a day (or more) after the tracks go live, e.g. anniversary editions.
// Such a release counts as out when every track on it is streamable and all the tracks are there. It keeps Apple's listed date; only its place changes
// (Releases instead of Upcoming). The result is kept on the stored row as `early_out` (1 = out early), so a rule update never erases it.
const EARLY_WINDOW_DAYS = 7, EARLY_TTL_MS = 20 * 60 * 1000;
const earlyCache = new Map();   // collection_id -> { at, ok }: an album shared by two followed artists is looked up once per check
async function fetchPlayableNow(id, trackCount) {
  const hit = earlyCache.get(id);
  if (hit && Date.now() - hit.at < EARLY_TTL_MS) return hit.ok;
  const d = await get('/lookup', { id, entity: 'song', limit: 200 });
  const songs = d.results.filter(x => x.wrapperType === 'track');
  const col = d.results.find(x => x.wrapperType === 'collection');
  const expected = parseInt(col?.trackCount, 10) || trackCount || 0;
  const ok = expected > 0 && songs.length === expected && songs.every(x => x.isStreamable === true);
  if (earlyCache.size >= 200) earlyCache.delete(earlyCache.keys().next().value);
  earlyCache.set(id, { at: Date.now(), ok });
  return ok;
}
// Sets r.early_out on parsed releases (known: the stored rows by id). Only releases due in the next week cost a request. A failed lookup
// changes nothing, so what was known before stays; a release moved further out loses its flag.
async function markEarlyOut(releases, known = new Map()) {
  const today = isoDaysAgo(0), last = isoDaysAgo(-EARLY_WINDOW_DAYS);
  for (const r of releases) {
    if (!(r.release_date > today)) continue;
    const had = !!known.get(r.collection_id)?.early_out;
    if (r.release_date > last) { if (had) r.early_out = 0; continue; }
    try {
      const out = await fetchPlayableNow(r.collection_id, r.track_count);
      if (out || had) r.early_out = out ? 1 : 0;
    } catch {}
  }
}
function parseRelease(x, followed, artistId, followedNames = []) {
  const cid = parseInt(x.collectionId, 10), name = String(x.collectionName ?? '').trim();
  if (!cid || !name) return null;
  const date = String(x.releaseDate || '').slice(0, 10), url = x.collectionViewUrl || '';
  const credited = String(x.artistName || '');
  return {
    collection_id: cid, name, primary_artist_credit: credited, primary_artists: credited ? [credited] : [],
    featured_artists: featuredCredits(name, followedNames),
    release_date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
    url: url.startsWith('https://') ? url : null,
    artwork_url: String(x.artworkUrl100 || '').replace('100x100', ART_SIZE),
    type: String(x.collectionType || 'Album'), credited_artist: credited,
    genre: String(x.primaryGenreName || ''), track_count: parseInt(x.trackCount, 10) || 0,
    explicit: String(x.collectionExplicitness || ''),
    ...Classify.classify(name, credited, followed, artistId, parseInt(x.trackCount, 10) || 0),
  };
}
// Apple returns at most `limit` (200) albums per lookup. For full lookups, keep asking for the next page while pages come back nearly full,
// up to MAX_PAGES (about 1000 releases). What can go wrong with a big catalog is reported, not hidden:
//   partial   a later page failed: what was fetched is kept, but the lookup is NOT a complete refresh (the caller must not count it as one)
//   truncated Apple has more than we could load: the page cap was reached, or Apple ignores `offset` (the next page repeats the first). In the second
//             case one more request asks for Apple's "popular" ordering, which usually reaches older albums the newest-first list cannot.
const MAX_PAGES = 5;
async function lookupPages(id, limit) {
  let results = (await get('/lookup', { id, entity: 'album', sort: 'recent', limit })).results || [];
  const out = { results, partial: false, truncated: false };
  if (limit < FULL_LIMIT) return out;
  const seen = new Set(results.filter(x => x.wrapperType === 'collection').map(x => x.collectionId));
  let pageSize = seen.size, page = 1, offsetIgnored = false;
  for (; page < MAX_PAGES && pageSize >= limit - 5; page++) {
    let more;
    try { more = (await get('/lookup', { id, entity: 'album', sort: 'recent', limit, offset: seen.size })).results || []; }
    catch { out.partial = true; break; }
    const cols = more.filter(x => x.wrapperType === 'collection');
    const fresh = cols.filter(x => !seen.has(x.collectionId));
    if (!fresh.length) { offsetIgnored = cols.length > pageSize / 2; break; }   // nothing new: either the end (an empty or tiny page) or the same page again
    for (const x of fresh) seen.add(x.collectionId);
    results = results.concat(fresh);
    pageSize = cols.length;
  }
  if (!out.partial && (offsetIgnored || (page >= MAX_PAGES && pageSize >= limit - 5))) out.truncated = true;
  if (offsetIgnored) {
    try {
      const pop = (await get('/lookup', { id, entity: 'album', sort: 'popular', limit })).results || [];
      results = results.concat(pop.filter(x => x.wrapperType === 'collection' && !seen.has(x.collectionId)));
    } catch {}
  }
  out.results = results;
  return out;
}
async function lookupArtist(id, limit = 200, knownNames = null) {
  const followedNames = knownNames || (await DB.artists()).map(a => a.name);
  const pages = await lookupPages(id, limit), results = pages.results;
  const a = results.find(x => x.wrapperType === 'artist');
  if (!a || !a.artistId || !a.artistName) return null;
  const names = Classify.knownMap([...followedNames, a.artistName]);   // built once for the whole catalog, not once per release
  const releases = []; let skipped = 0;
  for (const x of results) {
    if (x.wrapperType !== 'collection') continue;
    const r = parseRelease(x, a.artistName, a.artistId, names);
    r ? releases.push(r) : skipped++;
  }
  releases.sort((p, q) => q.release_date.localeCompare(p.release_date));
  return { artist_id: a.artistId, name: a.artistName, url: a.artistLinkUrl, genre: a.primaryGenreName || '', releases, skipped,
           partial: pages.partial, truncated: pages.truncated };
}

// ---------- releases Apple has pulled ----------
// A release is removed only when a direct lookup says so. A failed request changes nothing. Removed ids are remembered, so a stale artist
// list cannot bring one back; once Apple offers it again, the next check adds it like any other release.
async function isPulled(id) {
  const d = await get('/lookup', { id, entity: 'song', limit: 200 });
  if (!d.results.some(x => x.wrapperType === 'collection')) return true;
  const songs = d.results.filter(x => x.wrapperType === 'track');
  return !songs.length || songs.every(x => x.isStreamable === false);
}
// Which of these stored releases are gone? Many ids are asked about at once. `canary` is a release Apple just listed: if the answer
// leaves it out too, the answer cannot be trusted and nothing is removed.
async function goneFromApple(rows, canary) {
  const gone = [];
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    const d = await get('/lookup', { id: [canary, ...batch.map(r => r.collection_id)].filter(Boolean).join(',') });
    const there = new Set(d.results.map(x => x.collectionId));
    if (canary && !there.has(canary)) return null;
    gone.push(...batch.filter(r => !there.has(r.collection_id)));
  }
  return gone;
}
const SONG_CHECKS = 5;   // per artist and check: releases Apple still has a record of, but no longer lists for the artist
async function findPulled(existing, data, limit) {
  const listed = new Set(data.releases.map(r => r.collection_id));
  const dates = data.releases.map(r => r.release_date).filter(Boolean), oldest = dates[dates.length - 1] || '';
  const whole = !data.partial && !data.truncated && (limit >= FULL_LIMIT || data.releases.length < limit - 2);   // is this the artist's entire list?
  const missing = existing.filter(r => !listed.has(r.collection_id) && (whole || (oldest && r.release_date > oldest)));
  // An empty list is no evidence: there is nothing to check the answer against.
  if (!missing.length || !data.releases.length) return [];
  const gone = await goneFromApple(missing, data.releases[0].collection_id);
  if (!gone) return [];   // the answer cannot be trusted: no further checks either
  const out = isoDaysAgo(1);   // a release of the last day may not have its tracks yet
  const listedNowhere = missing.filter(r => !gone.includes(r) && r.release_date && r.release_date < out);
  for (const r of listedNowhere.slice(0, SONG_CHECKS)) if (await isPulled(r.collection_id)) gone.push(r);
  return gone;
}
async function verifyRelease(id) {   // the release sheet found no playable tracks: confirm, then remove
  const row = (await DB.allReleases()).find(r => r.collection_id === id);
  if (!row || !(row.release_date < isoDaysAgo(1)) || !await isPulled(id)) return { removed: false };
  // Ask a second way, beside another stored release that should still be there, so one odd answer removes nothing.
  const other = (await DB.allReleases()).find(r => r.artist_id === row.artist_id && r.collection_id !== id);
  if (other) {
    const d = await get('/lookup', { id: other.collection_id + ',' + id });
    if (!d.results.some(x => x.collectionId === other.collection_id)) return { removed: false };
  }
  await DB.removePulled([row]);
  return { removed: true };
}

// ---------- IndexedDB ----------
const dbp = new Promise((res, rej) => {
  const q = indexedDB.open('release-tracker', 3);
  q.onupgradeneeded = e => {
    const d = q.result;
    if (e.oldVersion < 1) {
      d.createObjectStore('artists', { keyPath: 'artist_id' });
      const releases = d.createObjectStore('releases', { keyPath: 'collection_id' });
      releases.createIndex('artist_id', 'artist_id');
      releases.createIndex('artist_ids', 'artist_ids', { multiEntry: true });
      d.createObjectStore('meta', { keyPath: 'key' });
    } else if (e.oldVersion < 2) {
      const releases = q.transaction.objectStore('releases');
      releases.createIndex('artist_ids', 'artist_ids', { multiEntry: true });
      // Convert existing single-owner rows without deleting or re-fetching any data.
      releases.openCursor().onsuccess = event => {
        const cursor = event.target.result;
        if (!cursor) return;
        const row = cursor.value;
        if (!Array.isArray(row.artist_ids)) row.artist_ids = [row.artist_id];
        cursor.update(row);
        cursor.continue();
      };
    }
  };
  q.onsuccess = () => res(q.result);
  q.onerror = () => rej(q.error);
});
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const ownerIds = row => {
  const ids = Array.isArray(row?.artist_ids) && row.artist_ids.length ? row.artist_ids : [row?.artist_id];
  return [...new Set(ids.map(Number).filter(x => Number.isSafeInteger(x) && x > 0))];
};
// Lookups for matching credits to followed artists. Build once and pass to creditedOwnerIds when matching many releases (a big catalog, a full reclassify):
// without it every release re-normalized every followed name.
const ownerContext = arts => {
  const keys = arts.map(a => Classify.norm(a.name)), uses = new Map();
  for (const k of keys) uses.set(k, (uses.get(k) || 0) + 1);
  return { arts, keys, uses, known: Classify.knownMap(arts.map(a => a.name)) };
};
const creditedOwnerIds = (credits, arts, ctx = ownerContext(arts)) => {
  const parsed = (Array.isArray(credits) ? credits : [credits]).flatMap(credit => Classify.splitCredits(credit, ctx.known));
  const credited = new Set(parsed.map(Classify.norm).filter(Boolean));
  // A name shared by several followed artists does not say which of them is credited, so it never assigns
  // ownership by itself: the artist whose lookup returned the release keeps it, the namesake does not get it.
  const out = [];
  ctx.arts.forEach((a, i) => { const k = ctx.keys[i]; if (credited.has(k) && ctx.uses.get(k) === 1) out.push(Number(a.artist_id)); });
  return out;
};
async function tx(stores, mode, fn) {
  const t = (await dbp).transaction(stores, mode);
  const done = new Promise((res, rej) => { t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); });
  const out = await fn(...[].concat(stores).map(s => t.objectStore(s)));
  await done;
  return out;
}
// ---------- "seen" state for New releases ----------
// Seen ids live in the meta store ('seen_releases', a JSON array of collection ids).
async function readIds(metaStore, key) {
  try { return new Set(JSON.parse((await req(metaStore.get(key)))?.value || '[]').map(Number)); } catch { return new Set(); }
}
async function mergeIds(metaStore, key, ids) {
  const set = await readIds(metaStore, key);
  for (const id of ids) { const n = Number(id); if (Number.isSafeInteger(n) && n > 0) set.add(n); }
  metaStore.put({ key, value: JSON.stringify([...set]) });
}
async function dropIds(metaStore, key, ids) {
  const set = await readIds(metaStore, key), before = set.size;
  for (const id of ids) set.delete(Number(id));
  if (set.size !== before) metaStore.put({ key, value: JSON.stringify([...set]) });
}
const mergeSeen = (metaStore, ids) => mergeIds(metaStore, 'seen_releases', ids);
// 'new_marks': releases the user flagged as New by hand (swipe right). Together with the checker's own flag
// (detected and not yet seen) they decide what shows as New; marking a release seen clears both.
// Before seen-tracking, a release stopped being "New" after NEW_FLAG_DAYS. Releases that were
// already past that window count as seen, so updating does not make old releases look new.
const legacySeenIds = rows => rows
  .filter(x => x?.detected && (x.first_seen_at || 0) < Date.now() - Classify.NEW_FLAG_DAYS * 864e5)
  .map(x => x.collection_id);

function sameRow(a, b) {
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)]))
    if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) return false;
  return true;
}
const DB = {
  artists: () => tx('artists', 'readonly', s => req(s.getAll()))
    .then(a => a.sort((x, y) => x.name.localeCompare(y.name, undefined, { sensitivity: 'base' }))),
  allReleases: () => tx('releases', 'readonly', s => req(s.getAll())),
  artistReleases: id => tx('releases', 'readonly', s => req(s.index('artist_ids').getAll(id))),
  addArtist: async a => {
    await tx('artists', 'readwrite', async s => { if (!await req(s.get(a.artist_id))) s.put(a); });
    await DB.reclassify(true, a.name);  // only rows whose credits mention the new artist can change
  },
  removeArtist: id => tx(['releases', 'artists'], 'readwrite', async (r, a) => {
    const rows = await req(r.index('artist_ids').getAll(id));
    for (const row of rows) {
      const owners = ownerIds(row).filter(x => x !== Number(id));
      if (!owners.length) r.delete(row.collection_id);
      else r.put({ ...row, artist_ids: owners, artist_id: owners[0] });
    }
    a.delete(id);
  }),
  // Deletes pulled releases, remembers their ids and leaves a note for the user to read.
  removePulled: rows => tx(['releases', 'meta', 'artists'], 'readwrite', async (r, m, a) => {
    const names = new Map((await req(a.getAll())).map(x => [x.artist_id, x.name]));
    const read = async key => { try { return JSON.parse((await req(m.get(key)))?.value || '[]'); } catch { return []; } };
    const ids = await read('pulled_releases'), notes = await read('removed_notes');
    for (const row of rows) {
      r.delete(row.collection_id);
      if (!ids.includes(row.collection_id)) ids.push(row.collection_id);
      notes.push({ name: row.name, artist: row.primary_artist_credit || row.credited_artist || names.get(row.artist_id) || '' });
    }
    m.put({ key: 'pulled_releases', value: JSON.stringify(ids.slice(-500)) });
    m.put({ key: 'removed_notes', value: JSON.stringify(notes.slice(-50)) });
  }),
  // `detected` and first_seen_at are only set on first insert, like the SQL upsert.
  addReleases: (id, list) => tx(['releases', 'artists'], 'readwrite', async (s, a) => {
    const followed = await req(a.getAll()), ctx = ownerContext(followed);
    if (!followed.some(x => Number(x.artist_id) === Number(id))) return { inserted: 0, changed: 0 };  // unfollowed during the check: write nothing
    // Issue every read at once instead of awaiting them one by one.
    const olds = await Promise.all(list.map(r => req(s.get(r.collection_id))));
    let inserted = 0, changed = 0;
    list.forEach((r, i) => {
      const old = olds[i];
      const owners = new Set([...ownerIds(old), Number(id),
        ...creditedOwnerIds([r.credited_artist, ...(r.featured_artists || [])].filter(Boolean), followed, ctx)].filter(Number.isSafeInteger));
      const merged = { ...old, ...r, artist_id: old?.artist_id ?? id, artist_ids: [...owners],
              detected: old ? old.detected : (r.detected || 0),
              first_seen_at: old ? old.first_seen_at : Date.now() };
      if (old && sameRow(old, merged)) return;   // identical: skip the write (most rows on a routine check)
      s.put(merged);
      old ? changed++ : inserted++;
    });
    return { inserted, changed };
  }),
  exportData: () => tx(['artists', 'releases', 'meta'], 'readonly', async (a, r, m) => ({
    artists: await req(a.getAll()), releases: await req(r.getAll()), meta: await req(m.getAll())
  })),
  restoreData: async data => {
    const result = await tx(['artists', 'releases', 'meta'], 'readwrite', async (a, r, m) => {
    for (const artist of data.artists || []) {
      const id = Number(artist.artist_id);
      if (!Number.isSafeInteger(id) || id <= 0 || typeof artist.name !== 'string' || !artist.name.trim()) continue;
      const old = await req(a.get(id));
      a.put({ ...old, ...artist, artist_id: id });
    }
    for (const release of data.releases || []) {
      const id = Number(release.collection_id);
      if (!Number.isSafeInteger(id) || id <= 0 || typeof release.name !== 'string' || !release.name.trim()) continue;
      const old = await req(r.get(id));
      const incomingOwners = Array.isArray(release.artist_ids) && release.artist_ids.length ? release.artist_ids : [release.artist_id];
      const owners = new Set([...ownerIds(old), ...incomingOwners.map(Number)].filter(x => Number.isSafeInteger(x) && x > 0));
      const preferred = Number(old?.artist_id ?? release.artist_id);
      const primaryId = owners.has(preferred) ? preferred : [...owners][0];
      if (!owners.size || !primaryId) continue;
      const merged = { ...old, ...release, collection_id: id,
        artist_ids: [...owners], artist_id: primaryId,
        detected: old ? old.detected : (release.detected || 0),
        first_seen_at: old?.first_seen_at || release.first_seen_at || Date.now() };
      r.put(merged);
    }
    // Favorites and seen state are merged below / by the UI rather than overwritten.
    const SKIP_META = new Set(['classifier_version', 'favorites', 'seen_releases', 'seen_migrated', 'new_marks', 'last_export', 'export_sig', 'backup_snooze', 'first_run', 'pulled_releases', 'removed_notes']);   // last_export, export_sig, backup_snooze and first_run are about THIS device's backups (see the backup reminder in index.html): a restore must not overwrite them
    for (const item of data.meta || []) if (item?.key && !SKIP_META.has(item.key)) m.put(item);
    const seenItem = (data.meta || []).find(item => item?.key === 'seen_releases');
    let seenIds = [];
    if (seenItem) { try { seenIds = JSON.parse(seenItem.value || '[]'); } catch {} }
    else seenIds = legacySeenIds(data.releases || []);  // backup from before seen-tracking
    await mergeSeen(m, seenIds);
    const marksItem = (data.meta || []).find(item => item?.key === 'new_marks');
    if (marksItem) { try { await mergeIds(m, 'new_marks', JSON.parse(marksItem.value || '[]')); } catch {} }
    m.put({ key: 'seen_migrated', value: '1' });
    m.put({ key: 'classifier_version', value: '0' });
    return { artists: (data.artists || []).length, releases: (data.releases || []).length };
    });
    await DB.reclassify(true);
    return result;
  },
  getMeta: k => tx('meta', 'readonly', async s => (await req(s.get(k)))?.value),
  seenIds: async () => {
    try { return new Set(JSON.parse(await DB.getMeta('seen_releases') || '[]').map(Number)); }
    catch { return new Set(); }
  },
  markSeen: ids => tx('meta', 'readwrite', async m => { await mergeSeen(m, ids); await dropIds(m, 'new_marks', ids); }),
  newMarks: () => tx('meta', 'readonly', m => readIds(m, 'new_marks')),
  markNew: ids => tx('meta', 'readwrite', async m => { await mergeIds(m, 'new_marks', ids); }),
  migrateSeen: () => tx(['meta', 'releases'], 'readwrite', async (m, r) => {
    if (await req(m.get('seen_migrated'))) return;
    await mergeSeen(m, legacySeenIds(await req(r.getAll())));
    m.put({ key: 'seen_migrated', value: '1' });
  }),
  setMeta: (k, v) => tx('meta', 'readwrite', async s => { s.put({ key: k, value: String(v) }); }),
  reclassify: (force = false, onlyName = null) => tx(['meta', 'releases', 'artists'], 'readwrite', async (m, r, a) => {
    const v = await req(m.get('classifier_version'));
    if (!force && v && v.value === String(Classify.VERSION)) return 0;
    // Partial mode: touch only rows whose title or credit contains the given name.
    const needle = onlyName == null ? null : ` ${Classify.norm(onlyName)} `;
    if (needle && !needle.trim()) return 0;
    const arts = new Map((await req(a.getAll())).map(x => [x.artist_id, x]));
    const rows = await req(r.getAll());
    const followed = [...arts.values()], ctx = ownerContext(followed);
    let touched = 0;
    for (const x of rows) {
      const ar = arts.get(x.artist_id); if (!ar) continue;
      if (needle && !` ${Classify.norm((x.primary_artist_credit || x.credited_artist || '') + ' ' + (x.name || ''))} `.includes(needle)) continue;
      touched++;
      // Rebuild inferred ownership from the primary lookup owner and parsed credits.
      // This removes false collaborator links created by the old comma-splitting parser.
      const featured = featuredCredits(x.name, ctx.known);
      const credited = x.primary_artist_credit || x.credited_artist || '';
      const owners = new Set([Number(x.artist_id),
        ...creditedOwnerIds([credited, ...featured].filter(Boolean), followed, ctx)].filter(Number.isSafeInteger));
      r.put({ ...x, ...Classify.classify(x.name, credited, ar.name, ar.artist_id, x.track_count),
        primary_artist_credit: credited,
        primary_artists: credited ? [credited] : [],
        featured_artists: featured,
        artwork_url: String(x.artwork_url || '').replace('600x600', ART_SIZE),  // migrate old large artwork URLs
        artist_ids: [...owners] });
    }
    if (!needle) m.put({ key: 'classifier_version', value: String(Classify.VERSION) });  // partial runs are not a full pass
    return touched;
  }),
};
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});  // ask iOS not to evict
const ready = DB.reclassify().then(() => DB.migrateSeen());

// ---------- release list (collapses repeat editions) ----------
async function listReleases() {
  const [rows, arts, seen, marks] = await Promise.all([DB.allReleases(), DB.artists(), DB.seenIds(), DB.newMarks()]);
  const names = new Map(arts.map(a => [a.artist_id, a.name]));
  rows.sort((a, b) => (!a.release_date - !b.release_date) ||
    b.release_date.localeCompare(a.release_date) || b.collection_id - a.collection_id);
  const kept = [], lastDate = {}, lastRow = {};
  for (const r of rows) {
    r.artist_ids = [...new Set((Array.isArray(r.artist_ids) ? r.artist_ids : [r.artist_id]).map(Number))];
    r.artist_names = r.artist_ids.map(id => names.get(id)).filter(Boolean);
    r.artist_name = names.get(r.artist_id) || r.artist_names[0] || '';
    r.is_feature = !!r.is_feature;
    r.is_new = (!!r.detected && !seen.has(Number(r.collection_id))) || marks.has(Number(r.collection_id));
    r.group_ids = [r.collection_id];  // this row plus any repeat editions collapsed into it
    const key = r.dedupe_key, d = Classify.parseDate(r.release_date), prev = lastDate[key];
    if (key && prev != null && d !== null && Math.abs(prev - d) <= Classify.DUP_DAYS) {
      lastRow[key].is_new = lastRow[key].is_new || r.is_new;
      lastRow[key].group_ids.push(r.collection_id);
      continue;
    }
    if (key) { lastDate[key] = d; lastRow[key] = r; }
    r.category = Classify.categoryOf(r.kind, r.is_feature, r.variant);
    kept.push(r);
  }
  return kept;
}

// ---------- checking for new releases ----------
async function checkArtist(artist, followedNames, limit = FULL_LIMIT) {
  const started = Date.now();
  let data = await lookupArtist(artist.artist_id, limit, followedNames);
  if (!data) throw new Error('Artist was not returned by Apple Music');
  const existing = await DB.artistReleases(artist.artist_id);
  const known = new Set(existing.map(r => r.collection_id));
  // A routine check sees the newest 30 releases. If even the OLDEST dated one of them is new to us, more than 30 releases appeared since the last check
  // and some may lie beyond the window: look again with a full lookup now, instead of waiting for the next scheduled full refresh. (If that lookup fails,
  // the error fails this artist's check, nothing is stored, and the next check tries again: storing only the window would hide the rest for good.)
  let escalated = false;
  if (limit < FULL_LIMIT) {
    const dated = data.releases.filter(r => r.release_date), oldest = dated[dated.length - 1];
    if (data.releases.length >= limit - 2 && oldest && !known.has(oldest.collection_id)) {
      const more = await lookupArtist(artist.artist_id, FULL_LIMIT, followedNames);
      if (more) { data = more; escalated = true; }
    }
  }
  // Pulled releases. A problem here never fails the check: the next one tries again.
  let removed = [];
  try {
    removed = await findPulled(existing, data, escalated ? FULL_LIMIT : limit);
    if (removed.length) await DB.removePulled(removed);
  } catch { removed = []; }
  const goneIds = new Set(removed.map(r => r.collection_id));
  let pulledBefore = new Set();
  try { pulledBefore = new Set(JSON.parse(await DB.getMeta('pulled_releases') || '[]')); } catch {}
  const keep = [];
  for (const r of data.releases) {   // Apple's artist list can lag behind: ask again before bringing a removed one back
    if (goneIds.has(r.collection_id)) continue;
    if (pulledBefore.has(r.collection_id) && !known.has(r.collection_id)) {
      try { if (await isPulled(r.collection_id)) continue; } catch { continue; }
    }
    keep.push(r);
  }
  data = { ...data, releases: keep };
  await markEarlyOut(data.releases, new Map(existing.map(r => [r.collection_id, r])));
  const seen = {};
  for (const r of existing.filter(r => !goneIds.has(r.collection_id))) {
    const d = Classify.parseDate(r.release_date);
    if (r.dedupe_key && d !== null) (seen[r.dedupe_key] ||= []).push(d);
  }
  let found = 0;
  for (const r of data.releases) {
    if (!known.has(r.collection_id)) {
      r.detected = Classify.isRecent(r.release_date) && !Classify.isRepeat(r.dedupe_key, r.release_date, seen) ? 1 : 0;
      found += r.detected;
    }
    const d = Classify.parseDate(r.release_date);
    if (r.dedupe_key && d !== null) (seen[r.dedupe_key] ||= []).push(d);
  }
  const wrote = (await DB.addReleases(artist.artist_id, data.releases)) || {};
  return { found, releases: data.releases.length, changed: (wrote.inserted || 0) + (wrote.changed || 0) + removed.length, escalated,
           partial: !!data.partial, truncated: !!data.truncated, duration_ms: Date.now() - started };
}
let checking = false;
// Decide who needs a lookup now, and whether it is a routine (newest 30) or full (200) one.
// Hot artists (favorites, or any release within HOT_DAYS / announced) are checked every time; the rest
// at most once per COLD_EVERY_MS. Failed or never-checked artists are always due.
async function dueArtists(artists, statuses) {
  const now = Date.now();
  const withFull = a => {   // routine vs. full lookup still applies when nobody is skipped
    const st = statuses[a.artist_id] || {};
    const lastFull = st.full_at ?? (st.status === 'success' ? st.checked_at || 0 : 0);
    return { artist: a, full: now - lastFull >= FULL_EVERY_MS };
  };
  if (!COLD_EVERY_MS) return artists.map(withFull);
  const [rows, favRaw] = await Promise.all([DB.allReleases(), DB.getMeta('favorites')]);
  let favs = new Set(); try { favs = new Set(JSON.parse(favRaw || '[]').map(String)); } catch {}
  const cutoff = isoDaysAgo(HOT_DAYS), active = new Set(), due = [];
  for (const r of rows) if ((r.release_date || '') >= cutoff) for (const id of ownerIds(r)) active.add(id);
  for (const a of artists) {
    const st = statuses[a.artist_id] || {};
    const hot = favs.has(String(a.artist_id)) || active.has(Number(a.artist_id));
    const ok = st.status === 'success';
    if (ok && !hot && now - (st.checked_at || 0) < COLD_EVERY_MS) continue;
    due.push(withFull(a));  // old successful checks count as full ones (they all were)
  }
  return due;
}
const CONCURRENCY = 4, PAUSE_MS = 100, FLUSH_EVERY = 10;
const BREAKER = 5;                         // consecutive network-type failures before a check gives up
const INTERRUPTED_RETRY_MS = 2 * 60 * 1000; // an unfinished check is retried after this, not after 6 hours
let flushNow = null;                        // lets the page save progress the moment it goes to the background
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (document.hidden && flushNow) flushNow(); });
async function pool(items, n, fn, shouldStop = () => false) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length && !shouldStop()) await fn(items[i++]);  // fn must not throw
  }));
}
async function checkReleases(onProgress) {
  if (checking) return { skipped: true, succeeded: 0, failed: 0, found: 0 };
  // Offline: do nothing and touch no state, so nothing is marked failed and the next check retries normally.
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
    return { skipped: false, offline: true, succeeded: 0, failed: 0, found: 0, deferred: 0, errors: [] };
  checking = true;
  const summary = { skipped: false, offline: false, aborted: false, notChecked: 0, succeeded: 0, failed: 0, found: 0, changed: 0, deferred: 0, errors: [] };
  try {
    const artists = await DB.artists();
    const followedNames = artists.map(a => a.name);  // loaded once for the whole check
    // Cleared only when the check finishes, so a check killed midway is retried soon (see autoCheck).
    await DB.setMeta('check_started', Date.now());
    await DB.setMeta('check_incomplete', '1');
    let statuses = {};
    try { statuses = JSON.parse(await DB.getMeta('artist_check_status') || '{}'); } catch {}
    const followedIds = new Set(artists.map(a => String(a.artist_id)));
    for (const k of Object.keys(statuses)) if (!followedIds.has(k)) delete statuses[k];  // drop unfollowed artists
    const due = await dueArtists(artists, statuses);
    summary.deferred = artists.length - due.length;
    let done = 0, unsaved = 0, streak = 0, aborted = false;
    const report = extra => { try { onProgress?.({ done, total: due.length, artist: '', ...extra }); } catch {} };
    const flush = () => { unsaved = 0; return DB.setMeta('artist_check_status', JSON.stringify(statuses)).catch(() => {}); };
    flushNow = flush;
    await pool(due, CONCURRENCY, async ({ artist: a, full }) => {
      report({ artist: a.name });
      const started = Date.now(), prev = statuses[a.artist_id] || {};
      const lastFull = prev.full_at ?? (prev.status === 'success' ? prev.checked_at || 0 : 0);
      try {
        const result = await checkArtist(a, followedNames, full ? FULL_LIMIT : ROUTINE_LIMIT);
        summary.succeeded++; summary.found += result.found; summary.changed += result.changed; streak = 0;
        const didFull = full || result.escalated;   // a routine check that found a flood of new releases turned into a full lookup
        statuses[a.artist_id] = { status: 'success', checked_at: Date.now(), releases: result.releases,
          new_releases: result.found, duration_ms: result.duration_ms, error: '',
          full_at: didFull && !result.partial ? Date.now() : lastFull,   // a lookup that lost a page does not count: the next check does a full one again
          last_success_at: Date.now(), partial: result.partial, truncated: didFull ? result.truncated : !!prev.truncated };
      } catch (e) {
        summary.failed++; summary.errors.push({ artist: a.name, message: e.message });
        // A failure must not erase when this artist last checked out fine.
        const lastOk = prev.last_success_at ?? (prev.status === 'success' ? prev.checked_at : undefined);
        statuses[a.artist_id] = { status: 'error', checked_at: Date.now(), duration_ms: Date.now() - started,
          error: e.message, full_at: lastFull, last_success_at: lastOk };
        if (e.transient) { if (++streak >= BREAKER) aborted = true; } else streak = 0;
        console.error('Check failed for', a.name, e);
      }
      done++;
      if (++unsaved >= FLUSH_EVERY) await flush();  // periodic save: a closed app loses little
      await sleep(PAUSE_MS);
    }, () => aborted);
    // Artists never attempted (after an abort) keep their previous status untouched.
    summary.aborted = aborted; summary.notChecked = due.length - done;
    await flush();
    report({ finished: true });
    await DB.setMeta('last_attempt', Date.now());
    await DB.setMeta('check_incomplete', '0');
    if (!summary.failed) await DB.setMeta('last_check', Date.now());
    return summary;
  } finally { checking = false; flushNow = null; }
}
// Called on open, when the app returns to the foreground, and when the network comes back. Returns the check summary, or false if it did not run.
async function autoCheck(onProgress) {
  await ready;
  if (checking || (typeof navigator !== 'undefined' && navigator.onLine === false) || !(await DB.artists()).length) return false;
  const interrupted = (await DB.getMeta('check_incomplete')) === '1';
  const since = interrupted ? Number(await DB.getMeta('check_started') || 0)
    : Number(await DB.getMeta('last_attempt') || await DB.getMeta('last_check') || 0);
  if (Date.now() - since < (interrupted ? INTERRUPTED_RETRY_MS : CHECK_EVERY_MS)) return false;
  return await checkReleases(onProgress);  // the summary (always truthy) so callers can tell whether data changed
}

// ---------- same routes the old FastAPI server exposed ----------
async function follow(id) {
  const data = await lookupArtist(id);
  if (!data) throw new Error('Artist not found');
  await DB.addArtist({ artist_id: data.artist_id, name: data.name, url: data.url, genre: data.genre });
  await markEarlyOut(data.releases);
  await DB.addReleases(data.artist_id, data.releases);  // seeded silently, no "New" flags
  return { followed: data.name, releases_stored: data.releases.length, skipped: data.skipped };
}
async function localApi(path, opts = {}) {
  await ready;
  const method = (opts.method || 'GET').toUpperCase(), u = new URL(path, 'http://x'), p = u.pathname;
  let m;
  if (p === '/artists' && method === 'GET') return DB.artists();
  if (p === '/releases') return listReleases();
  if (p === '/search') return searchArtists(u.searchParams.get('q') || '');
  if (p === '/check-now' && method === 'POST') return checkReleases(opts.onProgress);
  if ((m = p.match(/^\/releases\/(\d+)\/tracks$/))) return fetchTracks(+m[1]);
  if ((m = p.match(/^\/releases\/(\d+)\/verify$/))) return verifyRelease(+m[1]);
  if ((m = p.match(/^\/artists\/(\d+)\/art$/))) return fetchArtistArt(+m[1]);
  if ((m = p.match(/^\/artists\/(\d+)\/follow$/))) return follow(+m[1]);
  if ((m = p.match(/^\/artists\/(\d+)$/)) && method === 'DELETE') { await DB.removeArtist(+m[1]); return { unfollowed: +m[1] }; }
  throw new Error('Not found');
}