// Run with: node Large_catalog_test.js   (headless: store.js against in-memory storage and a simulated Apple Music)
// Artists with more than 200 releases: paging, what is reported when Apple has more than we can load, routine checks that meet a flood of new releases,
// and that matching credits stays cheap on big catalogs. (Apple's real behavior with `offset` could not be tried from here: the simulator covers both
// "offset works" and "offset is ignored".)
const fs = require('fs'), vm = require('vm'), assert = require('assert');
let store = fs.readFileSync('store.js', 'utf8').replace('const ready = DB.reclassify().then(() => DB.migrateSeen());', 'const ready = Promise.resolve();');
const src = fs.readFileSync('classify.js', 'utf8') + '\n' + store + `
;(async () => {
  const mk = keyPath => { const m = new Map(); const rq = v => { const r = {}; setTimeout(() => { r.result = v; r.onsuccess && r.onsuccess(); }, 0); return r; };
    return { m, get: k => rq(structuredClone(m.get(k))), getAll: () => rq([...m.values()].map(x => structuredClone(x))),
      index: () => ({ getAll: id => rq([...m.values()].filter(v => (v.artist_ids || [v.artist_id]).includes(id)).map(x => structuredClone(x))) }),
      put: v => { m.set(v[keyPath], structuredClone(v)); return rq(); }, delete: k => { m.delete(k); return rq(); } }; };
  const S = { artists: mk('artist_id'), releases: mk('collection_id'), meta: mk('key') };
  tx = async (stores, mode, fn) => fn(...[].concat(stores).map(s => S[s]));
  const reset = () => { S.artists.m.clear(); S.releases.m.clear(); S.meta.m.clear(); };
  const quiet = console.error; console.error = () => {};

  // A catalog, newest first. k = position from the oldest, so ids never change when newer releases are added.
  const mkCat = (n, firstId = 1000, ago0 = 100) => Array.from({ length: n }, (_, i) => ({ id: firstId + (n - 1 - i), name: 'Album ' + (firstId + n - 1 - i), date: isoDaysAgo(ago0 + i), pop: ((n - 1 - i) * 37) % n }));
  // The simulated Apple. o.cat: the catalog; o.offsetWorks: false = offset is ignored; o.failFrom: pages from this offset fail; o.failLimit: lookups with this limit fail.
  const apple = o => async (p, q) => {
    (o.calls = o.calls || []).push({ limit: q.limit, offset: q.offset || 0, sort: q.sort });
    if (o.failFrom != null && (q.offset || 0) >= o.failFrom) throw new Error('offline');
    if (o.failLimit != null && q.limit === o.failLimit) throw new Error('offline');
    let list = o.cat;
    if (q.sort === 'popular') list = [...list].sort((a, b) => a.pop - b.pop);
    const off = o.offsetWorks === false ? 0 : (q.offset || 0), take = q.limit - 1;   // the artist record counts toward the limit
    const cols = list.slice(off, off + take).map(x => ({ wrapperType: 'collection', collectionId: x.id, collectionName: x.name, artistName: 'Big Artist',
      releaseDate: x.date + 'T00:00:00Z', collectionViewUrl: 'https://c', artworkUrl100: 'https://x/100x100bb.jpg', collectionType: 'Album', trackCount: 5 }));
    return { results: (off === 0 ? [{ wrapperType: 'artist', artistId: q.id, artistName: 'Big Artist', artistLinkUrl: 'https://a' }] : []).concat(cols) };
  };
  const unique = d => new Set(d.releases.map(r => r.collection_id)).size === d.releases.length;

  // ---- paging: every size around the limits, with offset working
  for (const n of [150, 199, 200, 201, 450]) {
    const o = { cat: mkCat(n) }; get = apple(o);
    const d = await lookupArtist(1, 200, ['Big Artist']);
    assert.strictEqual(d.releases.length, n, 'all ' + n + ' releases are loaded (got ' + d.releases.length + ')');
    assert.ok(unique(d), 'no release twice');
    assert.ok(!d.truncated && !d.partial, n + ' releases: nothing was cut off');
  }
  { const o = { cat: mkCat(450) }; get = apple(o); await lookupArtist(1, 200, ['Big Artist']);
    assert.strictEqual(o.calls.length, 3, '450 releases take 3 requests'); }
  { const o = { cat: mkCat(150) }; get = apple(o); await lookupArtist(1, 200, ['Big Artist']);
    assert.strictEqual(o.calls.length, 1, 'a catalog under one page costs one request'); }
  console.log('paging ok');

  // ---- the page cap: 1200 releases cannot all be loaded, and that is said
  { const o = { cat: mkCat(1200) }; get = apple(o);
    const d = await lookupArtist(1, 200, ['Big Artist']);
    assert.strictEqual(d.releases.length, 5 * 199, 'five pages are loaded');
    assert.ok(d.truncated && !d.partial && unique(d), 'the rest is reported as missing');
    assert.strictEqual(d.releases[0].release_date >= d.releases[d.releases.length - 1].release_date, true, 'what is kept is the newest'); }
  console.log('page cap ok');

  // ---- Apple ignores offset: the same page comes back. Reported, and the popular ordering adds older albums
  { const o = { cat: mkCat(450), offsetWorks: false }; get = apple(o);
    const d = await lookupArtist(1, 200, ['Big Artist']);
    assert.ok(d.truncated && !d.partial, 'a repeated page means there is more than we can load');
    assert.ok(d.releases.length > 199 && d.releases.length <= 398 && unique(d), 'the popular ordering added older albums (' + d.releases.length + ')');
    assert.ok(o.calls.some(c => c.sort === 'popular') && o.calls.length === 3, 'one extra request for the popular ordering: ' + o.calls.length); }
  { const o = { cat: mkCat(150), offsetWorks: false }; get = apple(o);
    const d = await lookupArtist(1, 200, ['Big Artist']);
    assert.ok(!d.truncated && o.calls.length === 1, 'a small catalog never asks for a second page'); }
  console.log('offset ignored ok');

  // ---- a failing later page: what was fetched is kept and flagged
  { const o = { cat: mkCat(450), failFrom: 199 }; get = apple(o);
    const d = await lookupArtist(1, 200, ['Big Artist']);
    assert.ok(d.partial && !d.truncated && d.releases.length === 199, 'a failed page makes the lookup partial (' + d.releases.length + ')'); }
  console.log('failed page ok');

  // ---- through the real check: a partial lookup does not count as a full refresh
  reset(); S.artists.m.set(1, { artist_id: 1, name: 'Big Artist' });
  const o = { cat: mkCat(450), failFrom: 199 }; get = apple(o);
  let r = await checkReleases();
  let st = JSON.parse(S.meta.m.get('artist_check_status').value)[1];
  assert.ok(r.succeeded === 1 && st.partial && !st.full_at, 'a partial lookup must not set full_at: ' + JSON.stringify(st));
  assert.strictEqual(S.releases.m.size, 199);
  o.failFrom = null; o.calls = [];
  await checkReleases();
  st = JSON.parse(S.meta.m.get('artist_check_status').value)[1];
  assert.ok(o.calls[0].limit === 200 && st.full_at && !st.partial && !st.truncated, 'the next check does a full lookup again and completes it');
  assert.strictEqual(S.releases.m.size, 450, 'the whole catalog is stored');
  console.log('partial is not a full refresh ok');

  // ---- a routine check that meets a flood of new releases turns into a full lookup
  const news = (n, tag, firstId) => Array.from({ length: n }, (_, j) => ({ id: firstId + j, name: tag + ' ' + j, date: isoDaysAgo(j), pop: 0 }));
  o.cat = [...news(40, 'Flood', 5000), ...o.cat]; o.calls = [];
  r = await checkReleases();
  assert.strictEqual(o.calls[0].limit, 30, 'the check starts as a routine one');
  assert.ok(o.calls.length === 4 && o.calls.slice(1).every(c => c.limit === 200), 'a full lookup follows: ' + JSON.stringify(o.calls.map(c => [c.limit, c.offset])));
  assert.strictEqual(S.releases.m.size, 490, 'all 40 new releases are stored, not only the 29 that fit the window');
  assert.strictEqual(r.found, 31, 'the ones from the last 30 days are New (' + r.found + ')');
  console.log('flood escalates ok');
  // a handful of new releases does not
  o.cat = [...news(5, 'Few', 6000), ...o.cat]; o.calls = [];
  r = await checkReleases();
  assert.ok(o.calls.length === 1 && o.calls[0].limit === 30 && r.found === 5 && S.releases.m.size === 495, 'five new releases stay a routine check (' + o.calls.length + ' requests)');
  console.log('few new releases stay routine ok');
  // the full lookup fails: the artist fails this check, nothing half-stored, and the next check completes it
  o.cat = [...news(35, 'Burst', 7000), ...o.cat]; o.calls = []; o.failLimit = 200;
  r = await checkReleases();
  st = JSON.parse(S.meta.m.get('artist_check_status').value)[1];
  assert.ok(r.failed === 1 && st.status === 'error' && S.releases.m.size === 495, 'a failed escalation stores nothing (' + S.releases.m.size + ')');
  o.failLimit = null;
  await checkReleases();
  assert.strictEqual(S.releases.m.size, 530, 'the next check stores all 35');
  console.log('failed escalation retries ok');

  // ---- matching credits on a big catalog: lookups are built once per batch
  reset();
  for (let i = 1; i <= 400; i++) S.artists.m.set(i, { artist_id: i, name: 'Artist ' + i });
  const rows = Array.from({ length: 1000 }, (_, i) => ({ collection_id: 20000 + i, name: 'R' + i, credited_artist: 'Artist 1 & Artist ' + (2 + i % 50),
    primary_artist_credit: 'Artist 1 & Artist ' + (2 + i % 50), release_date: '2020-01-01', artwork_url: '', track_count: 5, featured_artists: [] }));
  const origNorm = Classify.norm, origSplit = Classify.splitCredits; let norms = 0, bigArrays = 0;
  Classify.norm = (...a) => { norms++; return origNorm(...a); };
  Classify.splitCredits = (raw, known) => { if (Array.isArray(known) && known.length > 50) bigArrays++; return origSplit(raw, known); };
  let t0 = Date.now();
  await DB.addReleases(1, rows);
  const addMs = Date.now() - t0;
  assert.strictEqual(bigArrays, 0, 'no per-release rebuild of the followed list (addReleases)');
  assert.ok(norms < 60000, 'addReleases normalized ' + norms + ' names for 1000 releases and 400 artists');
  assert.deepStrictEqual([...S.releases.m.get(20005).artist_ids].sort((a, b) => a - b), [1, 7], 'collaborations are still matched');
  norms = 0; bigArrays = 0; t0 = Date.now();
  await DB.reclassify(true);
  const reMs = Date.now() - t0;
  assert.strictEqual(bigArrays, 0, 'no per-release rebuild of the followed list (reclassify)');
  assert.ok(norms < 60000, 'reclassify normalized ' + norms + ' names');
  assert.deepStrictEqual([...S.releases.m.get(20005).artist_ids].sort((a, b) => a - b), [1, 7], 'reclassify keeps the same owners');
  Classify.norm = origNorm; Classify.splitCredits = origSplit;
  console.log('credit matching ok (addReleases ' + addMs + ' ms, reclassify ' + reMs + ' ms for 1000 releases x 400 artists)');
  console.error = quiet;
})().then(() => console.log('ALL OK'), e => { process.stderr.write('FAIL ' + (e && e.stack || e) + '\\n'); process.exitCode = 1; });
`;
vm.runInContext(src, vm.createContext({ console, setTimeout, clearTimeout, structuredClone, process, AbortController, navigator: {}, indexedDB: { open: () => ({}) }, assert, URLSearchParams, URL }));