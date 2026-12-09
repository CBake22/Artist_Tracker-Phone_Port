// Run with: node Release_sheet_test.js   (headless: store.js against a stubbed Apple Music)
// The release detail sheet asks Apple Music for a release's tracks when it opens: checks the lookup behind it.
const fs = require('fs'), vm = require('vm'), assert = require('assert');
let store = fs.readFileSync('store.js', 'utf8').replace('const ready = DB.reclassify().then(() => DB.migrateSeen());', 'const ready = Promise.resolve();');
const src = fs.readFileSync('classify.js', 'utf8') + '\n' + store + `
;(async () => {
  let calls = 0, params = null;
  get = async (p, q) => { calls++; params = { p, q }; return { results: [
    { wrapperType: 'collection', collectionId: 5, copyright: '(C) 2026 Label' },
    { wrapperType: 'track', trackName: 'Second', trackNumber: 2, discNumber: 1, artistName: 'Nas & Common', trackTimeMillis: 185000, trackExplicitness: 'explicit' },
    { wrapperType: 'track', trackName: 'Disc two', trackNumber: 1, discNumber: 2, artistName: 'Nas', trackTimeMillis: 61000, trackExplicitness: 'notExplicit' },
    { wrapperType: 'track', trackName: 'First', trackNumber: 1, discNumber: 1, artistName: 'Nas', trackTimeMillis: 200000 },
    { wrapperType: 'track', trackName: '  ', trackNumber: 9 },
    { wrapperType: 'artist', artistName: 'Nas' } ] }; };
  const d = await fetchTracks(5);
  assert.deepStrictEqual(params, { p: '/lookup', q: { id: 5, entity: 'song', limit: 200 } });
  assert.deepStrictEqual(d.tracks.map(t => t.name), ['First', 'Second', 'Disc two'], 'sorted by disc then number; blank names and non-tracks dropped');
  assert.strictEqual(d.tracks[1].artist, 'Nas & Common'); assert.strictEqual(d.tracks[1].explicit, true); assert.strictEqual(d.tracks[0].explicit, false);
  assert.strictEqual(d.tracks[0].ms, 200000); assert.strictEqual(d.copyright, '(C) 2026 Label');
  console.log('track lookup ok');

  await fetchTracks(5); assert.strictEqual(calls, 1, 'second open is served from the cache');
  const viaApi = await localApi('/releases/6/tracks'); assert.strictEqual(calls, 2); assert.strictEqual(viaApi.tracks.length, 3);
  console.log('cache and route ok');

  let fail = true; const ok = get;
  get = async (p, q) => { if (fail) throw new Error('offline'); return ok(p, q); };
  await assert.rejects(fetchTracks(7)); fail = false;
  assert.strictEqual((await fetchTracks(7)).tracks.length, 3, 'a failed lookup is not cached');
  console.log('failure retry ok');
  for (let i = 100; i < 160; i++) await fetchTracks(i);   // the cache stays bounded and still works
  assert.strictEqual((await fetchTracks(159)).tracks.length, 3);
  console.log('bounded cache ok');
})().then(() => console.log('ALL OK'), e => { process.stderr.write('FAIL ' + (e && e.stack || e) + '\\n'); process.exitCode = 1; });
`;
vm.runInContext(src, vm.createContext({ console, setTimeout, clearTimeout, structuredClone, process, AbortController, navigator: {}, indexedDB: { open: () => ({}) }, assert, URLSearchParams, URL }));