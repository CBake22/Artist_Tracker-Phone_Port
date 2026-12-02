// Run with: node New_marks_test.js   (headless: store.js against in-memory storage)
// The New flag can be set by hand (swipe right) and cleared (swipe left): checks the storage behind it.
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
  await DB.addArtist({ artist_id: 1, name: 'Nas' });
  const rel = (id, name, date, detected, extra = {}) => ({ collection_id: id, artist_id: 1, artist_ids: [1], name, primary_artist_credit: 'Nas', credited_artist: 'Nas',
    release_date: date, artwork_url: '', track_count: 5, featured_artists: [], detected, first_seen_at: 1, ...Classify.classify(name, 'Nas', 'Nas', 1), ...extra });
  S.releases.m.set(10, rel(10, 'Old Album', '2015-05-05', 0));           // older release: never flagged by a check
  S.releases.m.set(11, rel(11, 'Fresh Album', '2026-01-10', 1));         // found by a check, not yet seen
  S.releases.m.set(12, rel(12, 'Edition', '2026-02-01', 0));             // two editions a day apart collapse into one row
  S.releases.m.set(13, rel(13, 'Edition (Deluxe)', '2026-02-02', 0, { dedupe_key: S.releases.m.get(12).dedupe_key }));
  const isNew = async id => (await listReleases()).find(r => (r.group_ids || []).includes(id)).is_new;

  assert.strictEqual(await isNew(10), false, 'an old release is not New');
  assert.strictEqual(await isNew(11), true, 'a detected, unseen release is New');
  await DB.markNew([10]);
  assert.strictEqual(await isNew(10), true, 'swipe right: any release can be flagged New');
  await DB.markSeen([10]);
  assert.strictEqual(await isNew(10), false, 'swipe left clears a hand-made flag');
  assert.deepStrictEqual([...await DB.newMarks()], [], 'marks are cleaned up when a release is marked seen');
  console.log('flag and clear ok');

  await DB.markSeen([11]); assert.strictEqual(await isNew(11), false, 'seen');
  await DB.markNew([11]);  assert.strictEqual(await isNew(11), true, 'a seen release can be flagged New again');
  await DB.markSeen([11]); assert.strictEqual(await isNew(11), false, 'and cleared again');
  console.log('re-flagging a seen release ok');

  const rows = await listReleases(); const edition = rows.find(r => (r.group_ids || []).includes(12));
  assert.deepStrictEqual([...edition.group_ids].sort(), [12, 13], 'editions collapse into one row');
  await DB.markNew(edition.group_ids);
  assert.strictEqual(await isNew(12), true, 'flagging the row flags it');
  await DB.markSeen(edition.group_ids);
  assert.strictEqual(await isNew(12), false);
  console.log('collapsed editions ok');

  // survives a backup: restoring merges the marks instead of replacing them
  await DB.markNew([10]);
  const backup = await DB.exportData();
  assert.ok(backup.meta.some(x => x.key === 'new_marks'), 'the backup carries the marks');
  await DB.markSeen([10]); await DB.markNew([11]);                       // now: marks = {11}
  await DB.restoreData(backup);                                          // backup has marks = {10}
  assert.deepStrictEqual([...await DB.newMarks()].sort((a, b) => a - b), [10, 11], 'restore merges marks');
  console.log('backup and restore ok');
  await DB.markNew([-5, 0, 'x', 14.5]);
  assert.deepStrictEqual([...await DB.newMarks()].sort((a, b) => a - b), [10, 11], 'junk ids are ignored');
  console.log('input checks ok');
})().then(() => console.log('ALL OK'), e => { process.stderr.write('FAIL ' + (e && e.stack || e) + '\\n'); process.exitCode = 1; });
`;
vm.runInContext(src, vm.createContext({ console, setTimeout, clearTimeout, structuredClone, process, AbortController, navigator: {}, indexedDB: { open: () => ({}) }, assert, URLSearchParams }));