// Run with: node Pulled_release_test.js   (headless: store.js against a simulated Apple Music)
// Releases Apple pulls are removed and noted; failed or untrustworthy answers remove nothing.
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
  const listed = new Set([10, 11, 12]), exists = new Set([10, 11, 12]);
  let mode = 'ok';
  const col = id => ({ wrapperType: 'collection', collectionId: id, collectionName: 'Alb ' + id, artistName: 'Ye', releaseDate: '2020-01-' + id + 'T00:00:00Z', trackCount: 5 });
  get = async (p, q) => {
    if (q.entity === 'album') return { results: [{ wrapperType: 'artist', artistId: 1, artistName: 'Ye' }, ...[...listed].sort((a, b) => b - a).map(col)] };
    if (mode === 'offline') throw new Error('offline');
    if (mode === 'empty') return { results: [] };
    if (q.entity === 'song') return { results: exists.has(q.id) ? [col(q.id), { wrapperType: 'track', trackName: 'T', isStreamable: true }] : [] };
    return { results: String(q.id).split(',').map(Number).filter(id => exists.has(id)).map(col) };
  };
  await follow(1);
  const ids = () => [...S.releases.m.keys()].sort();
  listed.delete(12); exists.delete(12);
  for (mode of ['offline', 'empty']) { await checkReleases(); assert.deepStrictEqual(ids(), [10, 11, 12], mode + ' must remove nothing'); }
  console.log('untrusted answers ok');
  mode = 'ok';
  let r = await checkReleases();
  assert.deepStrictEqual(ids(), [10, 11]); assert.ok(r.changed >= 1, 'the page must reload');
  assert.deepStrictEqual(JSON.parse(await DB.getMeta('removed_notes')), [{ name: 'Alb 12', artist: 'Ye' }]);
  console.log('pulled release removed and noted ok');
  listed.add(12); await checkReleases(); assert.deepStrictEqual(ids(), [10, 11], 'a lagging artist list does not bring it back');
  exists.add(12); await checkReleases(); assert.deepStrictEqual(ids(), [10, 11, 12], 'offered again: added again');
  console.log('no flapping, returns when offered ok');
  listed.delete(11); await checkReleases(); assert.deepStrictEqual(ids(), [10, 11, 12], 'unlisted but still playable stays');
  assert.strictEqual((await verifyRelease(10)).removed, false); exists.delete(10);
  assert.strictEqual((await verifyRelease(10)).removed, true); assert.deepStrictEqual(ids(), [11, 12]);
  console.log('release sheet check ok');
})().then(() => console.log('ALL OK'), e => { process.stderr.write('FAIL ' + (e && e.stack || e) + '\\n'); process.exitCode = 1; });
`;
vm.runInContext(src, vm.createContext({ console, setTimeout, clearTimeout, structuredClone, process, AbortController, navigator: {}, indexedDB: { open: () => ({}) }, assert, URLSearchParams, URL }));