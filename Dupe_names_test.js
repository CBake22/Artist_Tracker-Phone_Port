// Run with: node Dupe_names_test.js   (headless: store.js against in-memory storage)
// Two followed artists can share a name (e.g. two "Common"). Their releases must stay separate.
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
  const rel = (id, name, credit) => ({ collection_id: id, name, credited_artist: credit, primary_artist_credit: credit, release_date: '2020-01-01', artwork_url: '', track_count: 5, featured_artists: [] });
  const owners = id => [...S.releases.m.get(id).artist_ids].sort((a, b) => a - b);
  const reset = () => { S.artists.m.clear(); S.releases.m.clear(); S.meta.m.clear(); };

  // same-named artists keep their own releases
  await DB.addArtist({ artist_id: 1, name: 'Common' }); await DB.addArtist({ artist_id: 2, name: 'Common' });
  await DB.addReleases(1, [rel(10, 'Rapper Album', 'Common')]);
  await DB.addReleases(2, [rel(20, 'Other Common Album', 'Common')]);
  assert.deepStrictEqual(owners(10), [1], 'release 10 belongs to artist 1 only');
  assert.deepStrictEqual(owners(20), [2], 'release 20 belongs to artist 2 only');
  console.log('namesakes stay separate ok');

  // a unique name is still matched on collaborations; an ambiguous one is not
  await DB.addArtist({ artist_id: 3, name: 'Nas' }); await DB.addArtist({ artist_id: 4, name: 'Westside Gunn' });
  await DB.addReleases(3, [rel(30, 'Collab', 'Nas & Westside Gunn'), rel(31, 'With Common', 'Nas & Common')]);
  assert.deepStrictEqual(owners(30), [3, 4], 'unique followed names still share a collaboration');
  assert.deepStrictEqual(owners(31), [3], 'a name that two followed artists share does not pick either one');
  console.log('collaborations ok');

  // data stored by older versions (owned by both namesakes) is repaired by one full pass
  S.releases.m.set(40, { ...rel(40, 'Legacy', 'Common'), artist_id: 1, artist_ids: [1, 2], kind: 'Album', is_feature: 0, variant: '', dedupe_key: '1|Album||legacy' });
  S.releases.m.set(41, { ...rel(41, 'Legacy 2', 'Common'), artist_id: 2, artist_ids: [2, 1], kind: 'Album', is_feature: 0, variant: '', dedupe_key: '2|Album||legacy 2' });
  await DB.reclassify(true);
  assert.deepStrictEqual(owners(40), [1]); assert.deepStrictEqual(owners(41), [2]);
  console.log('reclassify repairs old rows ok');

  // the artist's genre is kept when following, so namesakes can be told apart
  reset();
  get = async (p, q) => ({ results: [{ wrapperType: 'artist', artistId: q.id, artistName: 'Common', artistLinkUrl: 'https://a', primaryGenreName: 'Hip-Hop/Rap' },
    { wrapperType: 'collection', collectionId: 900 + q.id, collectionName: 'A', artistName: 'Common', releaseDate: '2020-01-01T00:00:00Z', collectionViewUrl: 'https://c',
      artworkUrl100: 'https://x/100x100bb.jpg', collectionType: 'Album', trackCount: 5 }] });
  await follow(7); await follow(8);
  assert.strictEqual(S.artists.m.get(7).genre, 'Hip-Hop/Rap');
  assert.deepStrictEqual(owners(907), [7]); assert.deepStrictEqual(owners(908), [8]);
  console.log('follow keeps genre and ownership ok');
})().then(() => console.log('ALL OK'), e => { process.stderr.write('FAIL ' + (e && e.stack || e) + '\\n'); process.exitCode = 1; });
`;
vm.runInContext(src, vm.createContext({ console, setTimeout, clearTimeout, structuredClone, process, AbortController, navigator: {}, indexedDB: { open: () => ({}) }, assert, URLSearchParams }));