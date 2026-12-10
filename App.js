// Artist Tracker UI. Loaded by index.html after classify.js and store.js; cached and updated by sw.js (listed in SHELL).
const $ = s => document.querySelector(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
let releases = [], artists = [], lastResults = [], shown = 40;
const FAVORITES_KEY = 'artistTracker.favoriteArtistIds';
let favoriteArtistIds = new Set();
let artistSort = 'favorites';
let artistFilter = 'all';
let upcomingScope = 'all';
let unseenOnly = false;
let artistQuery = '', artistView = 'all', artistsShown = 30;
const ARTIST_PAGE = 30;
let artworkByArtist = new Map();
// Only the visible view is rendered. Changes mark the other views dirty; they render when opened.
let activeView = 'tracker';
const dirtyViews = new Set();
let upcomingShown = 40;
const COLLATOR = new Intl.Collator(undefined, { sensitivity: 'base' });
let artistCheckStatuses = {};
let loaded = false, currentTab = 'tracker', lastTab = 'tracker', lastMusic = 'tracker', openedFromApp = false;
let profileArtist = null;
const fold = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
let selectedPeriod = 'recent', selectedDecade = '', selectedYear = 'all';
// Release formats the user wants to see at all (Menu > Release format). Filters can only narrow this further.
const FORMATS = ['album', 'ep', 'single', 'feature', 'live'], FORMATS_KEY = 'artistTracker.formats';
let formatOn = new Set(FORMATS);
try {
  const saved = JSON.parse(localStorage.getItem(FORMATS_KEY) || 'null');
  const keep = Array.isArray(saved) ? saved.filter(x => FORMATS.includes(x)) : [];
  if (keep.length) formatOn = new Set(keep);
} catch {}
function applyFormatsUI() {
  document.querySelectorAll('.format-chips input').forEach(i => { i.checked = formatOn.has(i.value); });
  document.querySelectorAll('.filters label').forEach(l => { const i = l.querySelector('input'); l.hidden = !!i && !formatOn.has(i.value); });
}
const FILTERS_KEY = 'artistTracker.filters';
function saveFilters() {
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify({ artistFilter, selectedPeriod, selectedDecade, selectedYear, upcomingScope, unseenOnly,
      types: [...document.querySelectorAll('.filters input:checked')].map(i => i.value) }));
  } catch {}
}
(function restoreFilters() {
  try {
    const f = JSON.parse(localStorage.getItem(FILTERS_KEY) || 'null'); if (!f) return;
    artistFilter = f.artistFilter || 'all'; selectedPeriod = f.selectedPeriod || 'recent';
    selectedDecade = f.selectedDecade || ''; selectedYear = f.selectedYear || 'all'; upcomingScope = f.upcomingScope || 'all';
    unseenOnly = !!f.unseenOnly;
    $('#artistFilter').value = artistFilter; $('#upcomingScope').value = upcomingScope; $('#seenFilter').value = unseenOnly ? 'unseen' : 'all';
    if (Array.isArray(f.types)) document.querySelectorAll('.filters input').forEach(i => { i.checked = f.types.includes(i.value); });
  } catch {}
})();
function updateFilterBadge() {
  const n = (artistFilter !== 'all') + (selectedPeriod !== 'recent') + unseenOnly +
    [...document.querySelectorAll('.filters input:not(:checked)')].filter(i => formatOn.has(i.value)).length;   // formats turned off in the Menu do not count
  const b = $('#filterCount'); b.textContent = n || ''; b.hidden = !n;
  saveFilters();
}

// Favorites live in IndexedDB (meta store) next to everything else, so they are backed up,
// restored and evicted together with the rest of the data.
async function loadFavoriteIds() {
  let legacy = null;  // older versions kept favorites in localStorage
  try {
    const stored = JSON.parse(localStorage.getItem(FAVORITES_KEY) || 'null');
    if (Array.isArray(stored)) legacy = new Set(stored.map(String));
  } catch {}
  try {
    const stored = await DB.getMeta('favorites');
    if (stored != null) {
      const list = JSON.parse(stored);
      return new Set(Array.isArray(list) ? list.map(String) : []);
    }
    const migrated = legacy || new Set();  // one-time migration
    await DB.setMeta('favorites', JSON.stringify([...migrated]));
    try { localStorage.removeItem(FAVORITES_KEY); } catch {}
    return migrated;
  } catch { return legacy || new Set(); }
}
function saveFavoriteIds() {
  return DB.setMeta('favorites', JSON.stringify([...favoriteArtistIds]))
    .catch(() => status('Could not save favorites in this browser.', true));
}
const favoritesReady = loadFavoriteIds().then(set => { favoriteArtistIds = set; });
function toggleFavorite(artistId) {
  const id = String(artistId);
  if (favoriteArtistIds.has(id)) favoriteArtistIds.delete(id);
  else favoriteArtistIds.add(id);
  saveFavoriteIds();
  settleOrder(releases);
  // With the full feed on screen only the star and the order within a day change, so patch those rows in place.
  // Anything else (favorites-only filter, another tab open) renders as before.
  if (activeView === 'tracker' && artistFilter === 'all' && patchFavoriteRows(artistId)) {
    updateChrome();
    for (const v of Object.keys(RENDER)) if (v !== 'tracker') dirtyViews.add(v);
    return;
  }
  renderAll();
}
// Redraw the on-screen rows of one artist (new star), then put each affected day's rows back in the order
// settleOrder gave them (favorites first). Returns false if it could not patch.
function patchFavoriteRows(artistId) {
  const feed = $('#feed'), id = Number(artistId);
  const wraps = new Map([...feed.querySelectorAll('.swipe')].map(w => [swipeIds(w)[0], w]));
  const days = new Set();
  for (const r of releases) {
    if (!releaseArtistIds(r).some(x => Number(x) === id)) continue;
    const w = wraps.get(Number(r.collection_id)); if (!w) continue;   // not drawn (paged out or filtered)
    const fresh = releaseRow(r); w.replaceWith(fresh); wraps.set(Number(r.collection_id), fresh);
    days.add(r.release_date || '');
  }
  for (const day of days) {
    const els = releases.filter(r => (r.release_date || '') === day && wraps.has(Number(r.collection_id))).map(r => wraps.get(Number(r.collection_id)));
    if (els.length < 2) continue;
    const first = els.reduce((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING) ? b : a);   // the day's rows are contiguous
    const anchor = document.createComment(''); first.before(anchor);
    for (const e of els) anchor.before(e);   // moved into the new order, ahead of the marker
    anchor.remove();
  }
  return true;
}

function api(path, opts) { return localApi(path, opts); }  // runs in the browser now (store.js)
function status(text, isErr) { const s = $('#status'); s.textContent = text; s.className = 'status' + (isErr ? ' err' : ''); }

let yearsMemo = null;   // reset whenever `releases` changes (deriveFromReleases)
function availableYears() {
  return yearsMemo ||= [...new Set(releases
    .map(r => (r.release_date || '').slice(0, 4))
    .filter(y => /^\d{4}$/.test(y))
    .map(Number))].sort((a, b) => b - a);
}
function availableDecades() {
  return [...new Set(availableYears().map(y => Math.floor(y / 10) * 10))]
    .sort((a, b) => b - a);
}
function populatePeriodControls() {
  const decades = availableDecades(), sel = $('#periodSelect');
  sel.replaceChildren(new Option('Most Recent', 'recent'));
  for (const d of decades) sel.append(new Option(`${d}s`, String(d)));
  if (selectedPeriod === 'decade' && !decades.includes(Number(selectedDecade))) selectedPeriod = 'recent';
  sel.value = selectedPeriod === 'recent' ? 'recent' : selectedDecade;
  populateYearOptions();
  updatePeriodVisibility();
}
function populateYearOptions() {
  const yearSelect = $('#yearSelect');
  const decadeStart = Number(selectedDecade);
  const years = availableYears().filter(y => Math.floor(y / 10) * 10 === decadeStart);
  yearSelect.replaceChildren();
  const all = document.createElement('option');
  all.value = 'all';
  all.textContent = 'All Years';
  yearSelect.append(all);
  for (const year of years) {
    const option = document.createElement('option');
    option.value = String(year);
    option.textContent = String(year);
    yearSelect.append(option);
  }
  if (selectedYear !== 'all' && !years.includes(Number(selectedYear))) selectedYear = 'all';
  yearSelect.value = selectedYear;
}
function updatePeriodVisibility() {
  $('#yearField').hidden = selectedPeriod !== 'decade';
  $('#yearSelect').disabled = !availableYears().some(y => Math.floor(y / 10) * 10 === Number(selectedDecade));
}

// Everything computed from the release list: artist pictures and the period/year pickers.
function deriveFromReleases() {
  yearsMemo = null;
  // Artist picture = cover of their newest released album or EP (no features, no unreleased).
  // Artists with only singles fall back to their newest own single. One pass, first (newest) wins.
  const albums = new Map(), singles = new Map(), todayStr = localDateString();
  for (const r of releases) {
    if (!r.artwork_url || r.is_feature || r.release_date > todayStr) continue;
    const target = r.category === 'album' || r.category === 'ep' ? albums : r.category === 'single' ? singles : null;
    if (!target) continue;
    for (const ownerId of releaseArtistIds(r)) { const id = Number(ownerId); if (!target.has(id)) target.set(id, r.artwork_url); }
  }
  for (const [id, url] of singles) if (!albums.has(id)) albums.set(id, url);
  artworkByArtist = albums;
  populatePeriodControls();
}
// After a check: re-read the database only if release data actually changed; otherwise redraw from memory.
async function syncAfterCheck(result) {
  if (result && (result.found || result.changed)) { await load(); return; }
  try { artistCheckStatuses = JSON.parse(await DB.getMeta('artist_check_status') || '{}'); } catch {}
  renderAll(); refreshUpdated();
}

function load() {
  return Promise.all([api('/artists'), api('/releases'), DB.getMeta('artist_check_status'), favoritesReady])
    .then(([artistData, releaseData, checkStatus]) => {
      artists = artistData; artistsChanged();
      try { artistCheckStatuses = JSON.parse(checkStatus || '{}'); } catch { artistCheckStatuses = {}; }
      releases = settleOrder(releaseData);  // the store already sorts by day; only same-day ties need ordering
      deriveFromReleases();
      renderAll(); refreshUpdated();
      if (!loaded) { loaded = true; routeFromHash(); }  // open a profile link like #artist/123
    })
    .catch(e => status('Could not load your data: ' + e.message, true));
}

function localDateString(date = new Date()) {
  const y = date.getFullYear(), m = String(date.getMonth() + 1).padStart(2, '0'), d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}
function cleanName(n) { return (n || '').replace(/\s-\s(single|ep)$/i, ''); }
const LABEL = { live: 'Live', compilation: 'Compilation' };
const typeOf = r => {
  const t = r.category || (r.is_feature ? 'feature' : (r.kind || 'Album').toLowerCase());
  return t === 'compilation' ? 'album' : t;  // no separate Compilations filter
};

// Shared rule so the counts, the feed, and the Upcoming tab agree on "favorites only".
function releaseArtistIds(r) { return Array.isArray(r.artist_ids) && r.artist_ids.length ? r.artist_ids : [r.artist_id]; }
function inArtistScope(r) {
  return artistFilter !== 'favorites' || releaseArtistIds(r).some(id => favoriteArtistIds.has(String(id)));
}
const isFavorite = r => releaseArtistIds(r).some(id => favoriteArtistIds.has(String(id)));
// Lookups derived from the followed list. Rebuilt only when it changes, not once per row. The credit cache
// lives inside it, so it is discarded automatically when the followed list changes.
let followedIndex = null;
function artistsChanged() { followedIndex = null; }
function getFollowedIndex() {
  return followedIndex ||= { known: Classify.knownMap(artists.map(a => a.name)),
    byName: artists.reduce((m, a) => { const k = Classify.norm(a.name); (m.get(k) || m.set(k, []).get(k)).push(a); return m; }, new Map()),
    credits: new WeakMap() };
}
function splitArtistCredits(raw) { return Classify.splitCredits(raw, getFollowedIndex().known); }
function creditedArtistNames(r) {
  const cache = getFollowedIndex().credits;
  let v = cache.get(r);
  if (!v) { v = computeCreditedArtistNames(r); cache.set(r, v); }
  return v;
}
function computeCreditedArtistNames(r) {
  const primary = splitArtistCredits(r.primary_artist_credit || r.credited_artist || r.artist_name || '');
  // Prefer the corrected structured credits; parse older rows from the title.
  const rawGuests = Array.isArray(r.featured_artists) && r.featured_artists.length
    ? r.featured_artists : splitTitle(r).guests;
  // Structured credits are arrays; the legacy title parser returns one string.
  // Normalize both forms before parsing so older IndexedDB rows remain loadable.
  const guestCredits = Array.isArray(rawGuests) ? rawGuests : (rawGuests ? [rawGuests] : []);
  const guests = guestCredits.flatMap(name => splitArtistCredits(name));
  const guestKeys = new Set(guests.map(Classify.norm));
  const uniquePrimary = [...new Map(primary.filter(n => !guestKeys.has(Classify.norm(n)))
    .map(name => [Classify.norm(name), name])).values()];
  const uniqueGuests = [...new Map(guests.map(name => [Classify.norm(name), name])).values()];
  return { primary: uniquePrimary.length ? uniquePrimary : (guests.length ? [] : [r.artist_name || r.credited_artist || 'Unknown artist']), guests: uniqueGuests };
}

// Favorite artists first within each day. The list must already be newest-day-first with undated rows last
// (the store sorts that way, and removals keep the order), so only runs sharing a day are touched: O(n)
// instead of re-sorting everything. Stable: other ties keep their existing order.
function settleOrder(list) {
  for (let i = 0; i < list.length;) {
    const day = list[i].release_date || '';
    let j = i + 1;
    while (j < list.length && (list[j].release_date || '') === day) j++;
    if (j - i > 1) {
      const run = list.slice(i, j), favs = run.filter(isFavorite);
      if (favs.length && favs.length < run.length) {
        let k = i;
        for (const r of favs) list[k++] = r;
        const favSet = new Set(favs);
        for (const r of run) if (!favSet.has(r)) list[k++] = r;
      }
    }
    i = j;
  }
  return list;
}
function updateCounts() {
  const n = { album: 0, ep: 0, single: 0, feature: 0, live: 0, compilation: 0 };
  for (const r of releases) {
    if (!inArtistScope(r)) continue;
    const t = typeOf(r);
    n[t] = (n[t] || 0) + 1;
  }
  document.querySelectorAll('[data-n]').forEach(e => e.textContent = n[e.dataset.n]);
}
function inSelectedPeriod(r) {
  const date = r.release_date || '';
  if (selectedPeriod !== 'decade') return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const year = Number(date.slice(0, 4));
  if (Math.floor(year / 10) * 10 !== Number(selectedDecade)) return false;
  return selectedYear === 'all' || year === Number(selectedYear);
}
function visible() {
  const on = new Set([...document.querySelectorAll('.filters input:checked')].map(i => i.value));
  return releases.filter(r =>
    inSelectedPeriod(r) &&
    on.has(typeOf(r)) && formatOn.has(typeOf(r)) &&
    (!unseenOnly || r.is_new) &&
    inArtistScope(r)
  );
}

// "(feat. X)" leaves the title; guests show on the gray line instead.
const FEAT_RX = /\s*[\(\[]\s*(?:feat\.?|featuring|ft\.?|with)\s+([^\)\]]+)[\)\]]/gi;
function splitTitle(r) {
  const clean = cleanName(r.name || ''), m = [...clean.matchAll(FEAT_RX)];
  return { title: m.length ? clean.replace(FEAT_RX, '').trim() || clean : clean, guests: m.length ? m[0][1].trim() : '' };
}
// Which followed artist does a credited name refer to? One match is easy; with namesakes, the release's own
// owners decide, and if that still leaves more than one we do not guess (no link rather than the wrong profile).
function followedFor(matches, r) {
  if (!matches || !matches.length) return null;
  if (matches.length === 1) return matches[0];
  const owners = releaseArtistIds(r).map(Number), mine = matches.filter(a => owners.includes(Number(a.artist_id)));
  return mine.length === 1 ? mine[0] : null;
}
const typePill = r => { const t = typeOf(r); return el('span', 'pill pill-' + t, CAT_LABEL[t] || 'Album'); };
function metaLine(r, withPill) {
  const m = el('div', 'meta'), credits = el('span', 'credits');
  const followedByName = getFollowedIndex().byName;
  const credited = creditedArtistNames(r);
  const appendNames = (names, separator) => names.forEach((name, i) => {
    if (i) credits.append(separator);
    const followed = followedFor(followedByName.get(Classify.norm(name)), r);
    credits.append(followed ? artistLink(followed.artist_id, name) : name);
  });
  appendNames(credited.primary, ', ');
  if (credited.guests.length) {
    if (credited.primary.length) credits.append(' feat. ');
    else credits.append('feat. ');
    appendNames(credited.guests, ' & ');
  }
  // Featured artists parsed from the title are included in the full credit above.
  m.append(credits);
  if (withPill) m.append(typePill(r));   // Condensed: the type ends the credits line (Default and Grid place it elsewhere)
  return m;
}
function dayCell(r, above, below) {
  const d = el('div', 'day');
  if (above) d.append(above);   // Default: the flags cell sits above the date number
  d.append(el('span', 'dnum', r.release_date ? String(parseInt(r.release_date.slice(8, 10), 10)) : '\u2013'));
  if (isoDate(r.release_date)) {
    const [y, mo, da] = r.release_date.split('-').map(Number);
    d.append(el('small', null, new Date(y, mo - 1, da).toLocaleDateString('en-US', { weekday: 'short' })));
  }
  if (below) d.append(below);   // Default: the type pill sits under the weekday
  return d;
}
const SUGGESTED_ARTISTS = ['Kendrick Lamar', 'Taylor Swift', 'Billie Eilish', 'Bad Bunny', 'SZA', 'Radiohead'];
function searchFor(term) {
  goTab('artists');
  $('#q').value = term;
  $('#searchForm').dispatchEvent(new Event('submit', { cancelable: true }));
}
function onboardingCard() {
  const c = el('section', 'onboarding');
  c.append(el('h2', null, 'Welcome to Artist Tracker'),
    el('p', 'ob-lead', 'Follow your favorite artists and see every new album, EP and single in one feed.'));
  const steps = el('div', 'ob-steps');
  ['Search for an artist in the Artists tab and tap Follow.',
   'Star your favorites to see them first and filter to just them.',
   'New releases show up here after each check. Announced ones go in the Upcoming tab.']
    .forEach((text, i) => { const s = el('div', 'ob-step'); s.append(el('b', null, String(i + 1)), el('span', null, text)); steps.append(s); });
  c.append(steps, el('p', 'ob-label', 'Try searching for'));
  const chips = el('div', 'ob-suggest');
  for (const name of SUGGESTED_ARTISTS) {
    const b = el('button', 'suggest-chip', name); b.type = 'button';
    b.onclick = () => searchFor(name);
    chips.append(b);
  }
  const actions = el('div', 'ob-actions');
  const find = el('button', 'btn primary', 'Find artists'); find.type = 'button';
  find.onclick = () => { goTab('artists'); $('#q').focus(); };
  const restore = el('button', 'btn', 'Import a backup'); restore.type = 'button';
  restore.onclick = () => $('#importFile').click();
  actions.append(find, restore);
  c.append(chips, actions);
  return c;
}
// Progress for release checks: bar under the status line, counter on the Check button.
const CHECK_LABEL = '↻ Check';
function showCheckProgress(p) {
  const box = $('#progress'), btn = $('#checkBtn');
  if (!p || p.finished) {
    if (!p && checking) return;  // another check is still running; leave its progress up
    box.hidden = true; btn.textContent = CHECK_LABEL; return;
  }
  const pct = p.total ? Math.round(p.done / p.total * 100) : 0;
  box.hidden = false;
  $('#progressFill').style.width = pct + '%';
  box.querySelector('[role=progressbar]').setAttribute('aria-valuenow', String(pct));
  $('#progressText').textContent = `Checking ${Math.min(p.done + 1, p.total)} of ${p.total}${p.artist ? ' · ' + p.artist : ''}`;
  btn.textContent = `↻ ${p.done}/${p.total}`;
}

const trackedArtistCount = () => artistFilter === 'favorites'
  ? artists.filter(a => favoriteArtistIds.has(String(a.artist_id))).length : artists.length;
function updateHeader(total) {
  if (total == null) { const today = localDateString(); total = visible().filter(r => !(r.release_date > today)).length; }
  const n = trackedArtistCount();
  $('#count').textContent = `${total.toLocaleString()} releases · ${n} ${artistFilter === 'favorites' ? 'favorite' : 'followed'} artist${n === 1 ? '' : 's'}`;
}
const upcomingList = () => { const today = localDateString();
  return releases.filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r.release_date || '') && r.release_date > today &&
    formatOn.has(typeOf(r)) && (upcomingScope !== 'favorites' || isFavorite(r))); };
function updateUpcomingBadge() { const n = upcomingList().length, b = $('#upCount'); b.textContent = n || ''; b.hidden = !n; }
function titleLine(r) { const t = el('div', 'title'); t.append(el('span', 'title-text', splitTitle(r).title)); return t; }
// Reserved flag cells (favorite, New): a flag always sits in the same cell whatever the text around it does.
function flagCells(withFav, withNew) {
  const c = { box: el('span', 'flags'), count: 0 };
  if (withFav) { c.box.append(c.fav = el('span', 'slot fav')); c.count++; }
  if (withNew) { c.box.append(c.nw = el('span', 'slot new')); c.count++; }
  return c;
}
// Star-only favorite marker (the label stays available to screen readers and on hover).
function favFlag() { const f = el('span', 'flag-star'); f.title = 'Favorite artist'; f.setAttribute('role', 'img'); f.setAttribute('aria-label', 'Favorite artist'); return f; }
// Missing or failed artwork becomes a tinted tile with the artist's initial, the same look as the artist avatars.
const hueOf = s => { let h = 0; for (const ch of String(s || '')) h = (h * 31 + ch.codePointAt(0)) % 360; return h; };
const initialOf = s => (String(s || '').match(/[\p{L}\p{N}]/u)?.[0] || '?').toUpperCase();
function tint(node, name) { node.classList.add('ph'); node.setAttribute('style', '--h:' + hueOf(name)); }
function artTile(r) {
  const name = r.artist_name || r.credited_artist || r.name || '?';
  const tile = () => { const d = el('div', 'art', initialOf(name)); d.setAttribute('aria-hidden', 'true'); tint(d, name); return d; };
  if (!r.artwork_url) return tile();
  const img = el('img', 'art'); img.alt = ''; img.loading = 'lazy'; img.decoding = 'async';
  img.src = layout === 'grid' ? r.artwork_url.replace('300x300bb', '400x400bb') : r.artwork_url;   // the grid shows it larger
  img.onerror = () => img.replaceWith(tile());
  return img;
}
// One release row, shared by the Releases feed and the Upcoming tab.
// Feed rows can carry a "New" badge (and opening one marks it seen); Upcoming rows get a countdown instead.
// Where things go, per layout:
//   Default   date column (star and New above the date, type under the weekday, as tall as the artwork) | artwork | title, credits
//   Condensed date column | artwork | title (star and New at its right end), credits with the type at the right end
//   Grid      one tight row above the artwork (date, type, star and New side by side), then artwork, title, credits
function releaseRow(r, { upcoming = false } = {}) {
  const lay = layout, row = el('article', upcoming ? 'row upcoming' : 'row');
  const fav = isFavorite(r), isNew = !upcoming && r.is_new, ids = r.group_ids || [r.collection_id];
  const cells = flagCells(true, !upcoming);
  if (isNew) {
    const nb = el('button', 'badge new', 'New'); nb.type = 'button'; nb.title = 'Mark as seen';
    nb.setAttribute('aria-label', 'Mark ' + cleanName(r.name || '') + ' as seen');
    nb.onclick = () => markSeen(ids);
    cells.nw.append(nb);
  }
  if (fav) cells.fav.append(favFlag());
  const pill = typePill(r), day = lay === 'default' ? dayCell(r, cells.box, pill) : dayCell(r);
  const info = el('div', 'info'), t = titleLine(r);
  const meta = metaLine(r, false);   // the type pill never goes in the credits line now
  info.append(t, meta);
  if (upcoming) {   // the countdown has its own line under the credits
    const n = daysUntil(r.release_date), when = el('div', 'meta when');
    when.append(el('span', 'countdown', n === 1 ? 'Tomorrow' : `In ${n} days`)); info.append(when);
  }
  if (lay === 'default') row.append(day, artTile(r), info);
  else if (lay === 'condensed') { const side = el('div', 'side'); side.append(cells.box, pill); row.append(day, artTile(r), info, side); }
  else { const strip = el('div', 'strip'); strip.append(day, pill); if (cells.count) strip.append(cells.box); row.append(strip, artTile(r), info); }
  // The whole card opens the detail sheet (Apple Music is one tap further, from the sheet). Viewing a New release there counts as seen.
  const open = el('button', 'row-link'); open.type = 'button'; open.setAttribute('aria-label', 'Show details for ' + cleanName(r.name || ''));
  open.onclick = () => openSheet(r);
  row.append(open);
  if (upcoming) return row;
  // Releases can be swiped: left clears the New flag, right sets it. The labels wait behind the row (see the swipe handlers).
  const wrap = el('div', 'swipe');
  wrap.dataset.new = isNew ? '1' : '0'; wrap.dataset.ids = ids.join(',');
  const bg = el('div', 'swipe-bg'); bg.setAttribute('aria-hidden', 'true');
  bg.append(el('span', 'sl-new', isNew ? 'Already new' : 'Mark as new'), el('span', 'sl-seen', isNew ? 'Mark as seen' : 'Already seen'));
  wrap.append(bg, row);
  return wrap;
}
function renderFeed() {
  const feed = $('#feed'); feed.replaceChildren();
  updateFilterBadge(); updateJump();   // (the jump button's label depends on the period)
  const today = localDateString();
  const weekAgoDate = new Date(); weekAgoDate.setDate(weekAgoDate.getDate() - 7);
  const weekAgo = localDateString(weekAgoDate);

  // The tracker only shows releases that are already out; upcoming ones live in the Upcoming tab.
  let list = visible().filter(r => !(r.release_date > today)), recentWeek = [];
  if (selectedPeriod === 'recent') {
    // "Most Recent" starts with a "Past week" section (last 7 days up to today), then the months.
    recentWeek = list.filter(r => r.release_date >= weekAgo);
    list = list.filter(r => !(r.release_date >= weekAgo));
  }
  const total = recentWeek.length + list.length;

  const trackedCount = trackedArtistCount();
  updateHeader(total);
  $('.filter-bar').hidden = !artists.length;
  if (!artists.length) $('#filterPanel').hidden = true;
  if (!total && !artists.length) { feed.append(onboardingCard()); return; }
  if (!total) {
    const message = !artists.length
      ? 'Search for an artist and follow them to start your feed.'
      : artistFilter === 'favorites' && trackedCount === 0
        ? 'You have not favorited any artists yet. Mark artists with a star in the Artist Menu.'
        : unseenOnly ? 'No unseen releases. You are all caught up.'
        : 'No releases match this period and these filters.';
    feed.append(el('p', 'empty', message));
    return;
  }

  // Draw the first `shown` rows (Past week group first, then the months). "Show more" appends the next batch to
  // this same list instead of rebuilding it, using the rows and header state kept in feedState.
  const rows = [...recentWeek, ...list];
  const prevIds = feedState.ids;
  feedState = { rows, weekRows: new Set(recentWeek), grp: null, month: null, ids: new Set() };
  drawFeedRows(feed, rows.slice(0, shown), prevIds);
  appendMoreButton(feed);
  syncMonths(true);
}
let feedState = { rows: [], weekRows: new Set(), grp: null, month: null, ids: new Set() };
// Rows that were not on screen before ease in (a few at a time); rows already shown, or patched in place, do not.
function enter(node, i) {
  node.classList.add('enter'); node.setAttribute('style', '--i:' + Math.min(i, 10));
  node.addEventListener('animationend', () => { node.classList.remove('enter'); node.removeAttribute('style'); }, { once: true });
  return node;
}
function drawFeedRows(feed, batch, prev) {
  const st = feedState; let n = 0;
  for (const r of batch) {
    if (st.weekRows.has(r)) {
      const n = -daysUntil(r.release_date), g = n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : 'This week';
      if (g !== st.grp) { st.grp = g; feed.append(el('h2', 'month', g)); }
    } else {
      const m = r.release_date ? r.release_date.slice(0, 7) : 'unknown';
      if (m !== st.month) {
        st.month = m;
        const label = m === 'unknown' ? 'Date unknown' : new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
        feed.append(el('h2', 'month', label));
      }
    }
    st.ids.add(r.collection_id);
    const node = releaseRow(r);
    feed.append(prev && prev.has(r.collection_id) ? node : enter(node, n++));
  }
}
function appendMoreButton(feed) {
  const left = feedState.rows.length - feedState.ids.size;
  if (left <= 0) return;
  const more = el('button', 'btn', `Show more (${left} left)`);
  more.type = 'button'; more.style.marginTop = '1rem';
  more.onclick = showMoreFeed;
  feed.append(more);
}
function showMoreFeed() {
  const feed = $('#feed'), last = feed.lastElementChild;
  if (last && last.tagName === 'BUTTON') last.remove();
  shown += 40;
  // Rows already on screen are skipped, so a reorder since the last draw cannot duplicate one.
  drawFeedRows(feed, feedState.rows.filter(r => !feedState.ids.has(r.collection_id)).slice(0, 40));
  appendMoreButton(feed);
  syncMonths(true);
}

const unseenReleases = () => { const today = localDateString(); return releases.filter(r => r.is_new && !(r.release_date > today) && formatOn.has(typeOf(r))); };
function updateNew() {
  const n = unseenReleases().length, badge = $('#newCount');
  badge.textContent = n > 99 ? '99+' : (n || ''); badge.hidden = !n;
  const sb = $('#subNewCount'); sb.textContent = n > 99 ? '99+' : (n || ''); sb.hidden = !n;   // same count on the Releases sub-heading
  $('#markSeenBtn').hidden = !n;
  applyBadge(n);
}
async function markSeen(ids) {
  try { await DB.markSeen(ids); }
  catch (e) { status('Could not save seen state: ' + e.message, true); return; }
  const set = new Set(ids.map(Number));
  for (const r of releases) if ((r.group_ids || [r.collection_id]).some(id => set.has(Number(id)))) r.is_new = false;
  updateNew(); patchFeedRows(ids);
}

async function markNew(ids) {
  try { await DB.markNew(ids); }
  catch (e) { status('Could not save the New flag: ' + e.message, true); return; }
  const set = new Set(ids.map(Number));
  for (const r of releases) if ((r.group_ids || [r.collection_id]).some(id => set.has(Number(id)))) r.is_new = true;
  updateNew(); patchFeedRows(ids);
}
// A New flag changed: redraw only those rows, so the list keeps its scroll position and nothing else is rebuilt.
// A full render (with the scroll position restored) is only needed when a row has to appear or disappear in a way
// patching cannot express: a row that was filtered out comes back, the paging button's count changes, or the feed empties.
function patchFeedRows(ids) {
  if (activeView !== 'tracker') { dirtyViews.add('tracker'); return; }
  const feed = $('#feed'), set = new Set(ids.map(Number));
  const full = () => { const y = window.scrollY; renderFeed(); window.scrollTo(0, y); };
  const onScreen = new Map([...feed.querySelectorAll('.swipe')].map(w => [swipeIds(w)[0], w]));
  const gone = [];
  for (const r of releases) {
    if (!(r.group_ids || [r.collection_id]).some(id => set.has(Number(id)))) continue;
    const w = onScreen.get(Number(r.collection_id));
    if (!w) { if (unseenOnly && r.is_new) return full(); continue; }   // not drawn: either paged out, or it must come back under "Unseen only"
    if (unseenOnly && !r.is_new) gone.push(w); else w.replaceWith(releaseRow(r));
  }
  if (!gone.length) return;
  if (feed.lastElementChild && feed.lastElementChild.tagName === 'BUTTON') return full();   // "Show more (N left)" would be stale
  for (const w of gone) {
    const prev = w.previousElementSibling, next = w.nextElementSibling;
    if (prev && prev.classList.contains('month') && (!next || next.classList.contains('month'))) prev.remove();   // its group is now empty
    w.remove();
  }
  if (!feed.querySelector('.swipe')) return full();   // nothing left: show the empty message
  updateHeader(); syncMonths(true);
}

function daysUntil(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((new Date(y, m - 1, d) - today) / 86400000);
}

function renderUpcoming() {
  const feed = $('#upcomingFeed'); feed.replaceChildren();
  const list = upcomingList()
    .sort((a, b) => a.release_date.localeCompare(b.release_date)
      || isFavorite(b) - isFavorite(a)
      || a.name.localeCompare(b.name));
  if (!list.length) {
    feed.append(el('p', 'empty', !artists.length
      ? 'Follow some artists to see their announced releases here.'
      : upcomingScope === 'favorites'
        ? 'No upcoming releases from your favorite artists.'
        : 'No announced releases right now. New ones show up after a check.'));
    return;
  }
  const prevIds = upState.ids;
  upState = { list, month: null, ids: new Set(), more: null };
  drawUpcomingRows(feed, list.slice(0, upcomingShown), prevIds);
  appendUpcomingMore(feed);
  syncMonths(true);
}
let upState = { list: [], month: null, ids: new Set(), more: null };
function drawUpcomingRows(feed, batch, prev) {
  const st = upState; let n = 0;
  for (const r of batch) {
    const m = r.release_date.slice(0, 7);
    if (m !== st.month) {
      st.month = m;
      feed.append(el('h2', 'month', new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1)
        .toLocaleString('en-US', { month: 'long', year: 'numeric' })));
    }
    st.ids.add(r.collection_id);
    const node = releaseRow(r, { upcoming: true });
    feed.append(prev && prev.has(r.collection_id) ? node : enter(node, n++));
  }
}
function appendUpcomingMore(feed) {
  const left = upState.list.length - upState.ids.size;
  if (left <= 0) { upState.more = null; return; }
  const more = el('button', 'btn', `Show more (${left} left)`);
  more.type = 'button'; more.style.marginTop = '1rem';
  more.onclick = showMoreUpcoming;
  feed.append(more); upState.more = more;
}
// Appends the next batch to the list already on screen; nothing above it is rebuilt.
function showMoreUpcoming() {
  const feed = $('#upcomingFeed');
  if (upState.more) upState.more.remove();
  upcomingShown += 40;
  drawUpcomingRows(feed, upState.list.filter(r => !upState.ids.has(r.collection_id)).slice(0, 40));
  appendUpcomingMore(feed);
  syncMonths(true);
}

function artistArtwork(artistId) {
  // Most recent stored release artwork, looked up from a map built once per load.
  return artworkByArtist.get(Number(artistId)) || '';
}
function artistIdentity(name, artworkUrl, artistId, sub) {
  const identity = el('div', 'artist-identity'); const avatar = el('div', 'artist-avatar');
  if (artworkUrl) {
    const img = el('img'); img.src = artworkUrl; img.alt = ''; img.loading = 'lazy';
    img.onerror = () => { avatar.textContent = initialOf(name); tint(avatar, name); };
    avatar.append(img);
  } else { avatar.textContent = initialOf(name); tint(avatar, name); }
  const nameEl = artistId != null ? artistLink(artistId, name) : el('span', null, name);
  nameEl.classList.add('artist-name');
  if (sub) { const label = el('div', 'artist-label'); label.append(nameEl, el('small', null, sub)); identity.append(avatar, label); }
  else identity.append(avatar, nameEl);
  return identity;
}
function renderFollowing() {
  const ul = $('#following'); ul.replaceChildren();
  const isFav = a => favoriteArtistIds.has(String(a.artist_id));
  const favoriteCount = artists.filter(isFav).length;
  const q = fold(artistQuery.trim());
  const sorted = artists
    .filter(a => (artistView !== 'favorites' || isFav(a)) && (!q || (a._fold ??= fold(a.name)).includes(q)))
    .sort((a, b) => {
      if (artistSort === 'favorites' && isFav(a) !== isFav(b)) return isFav(a) ? -1 : 1;
      return COLLATOR.compare(a.name, b.name);
    });

  const filtering = q || artistView === 'favorites';
  $('#artistCount').textContent = `${artists.length} followed · ${favoriteCount} favorite${favoriteCount === 1 ? '' : 's'}` +
    (filtering ? ` · ${sorted.length} shown` : '');
  const more = $('#moreArtists');
  more.hidden = true;

  if (!sorted.length) {
    ul.append(el('li', 'empty', !artists.length
      ? 'No artists yet. Search on the left to add your first artist.'
      : artistView === 'favorites' && !q && !favoriteCount
        ? 'No favorites yet. Tap the star next to an artist.'
        : 'No followed artists match your filter.'));
    return;
  }

  // The limit applies to favorites and to the other artists separately: at most artistsShown of each (30 to start, 30 more of each per Show more).
  let favDrawn = 0, restDrawn = 0;
  const page = sorted.filter(a => isFav(a) ? favDrawn++ < artistsShown : restDrawn++ < artistsShown);
  const nameUses = new Map();   // namesakes get a genre line so they can be told apart
  for (const x of artists) { const k = Classify.norm(x.name); nameUses.set(k, (nameUses.get(k) || 0) + 1); }
  let genres = null;
  const genreOf = x => {
    if (x.genre) return x.genre;
    if (!genres) {
      genres = new Map();
      for (const r of releases) if (r.genre && r.genre !== 'Music') for (const id of releaseArtistIds(r)) {
        const c = genres.get(Number(id)) || genres.set(Number(id), new Map()).get(Number(id)); c.set(r.genre, (c.get(r.genre) || 0) + 1);
      }
    }
    const c = genres.get(Number(x.artist_id));
    return c ? [...c].sort((p, q) => q[1] - p[1])[0][0] : '';
  };
  const mixed = sorted.some(isFav) && sorted.some(a => !isFav(a));
  let group = null;
  for (const a of page) {
    const fav = isFav(a);
    let g = null;
    if (artistSort === 'alphabetical') {
      const ch = fold(a.name).trim().charAt(0).toUpperCase();
      g = /[A-Z]/.test(ch) ? ch : '#';
    } else if (mixed) {
      g = fav ? '★ Favorites' : 'Other artists';
    }
    if (g && g !== group) { group = g; ul.append(el('li', 'artist-group', g)); }

    const li = el('li');
    const identity = artistIdentity(a.name, artistArtwork(a.artist_id), a.artist_id, nameUses.get(Classify.norm(a.name)) > 1 ? (genreOf(a) || 'Same name as another artist') : '');
    // Keep check metadata out of the compact followed-artist list; it appears on the artist profile.
    li.append(identity);

    const actions = el('div', 'artist-actions');
    const favorite = el('button', 'favorite-btn', fav ? '★' : '☆');
    favorite.type = 'button';
    favorite.setAttribute('aria-label', (fav ? 'Remove ' : 'Add ') + a.name + (fav ? ' from favorites' : ' to favorites'));
    favorite.setAttribute('aria-pressed', String(fav));
    favorite.title = fav ? 'Remove from favorites' : 'Add to favorites';
    favorite.onclick = () => toggleFavorite(a.artist_id);

    const remove = el('button', 'btn quiet', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'Remove ' + a.name);
    remove.onclick = () => removeArtistWithUndo(a);
    actions.append(favorite, remove);
    li.append(actions);
    ul.append(li);
  }
  if (page.length < sorted.length) {
    more.textContent = `Show more (${sorted.length - page.length} left)`;
    more.hidden = false;
  }
}
// Apple's artist search returns no artwork, so fetch each result's newest cover one at a time after the list shows.
async function hydrateResultArt(list, seq) {
  for (const a of list) {
    if (seq !== searchSeq) return;               // a newer search replaced these results
    const sel = `#results li[data-id="${a.artist_id}"] .artist-avatar`;
    if (document.querySelector(sel)?.querySelector('img')) continue;  // already has art
    if (a.artwork_url == null) {
      try { a.artwork_url = await api(`/artists/${a.artist_id}/art`); }
      catch { a.artwork_url = ''; }
    }
    if (seq !== searchSeq) return;
    const av = document.querySelector(sel);
    if (av && a.artwork_url && !av.querySelector('img')) {
      const img = el('img'); img.src = a.artwork_url; img.alt = ''; img.loading = 'lazy';
      av.classList.remove('ph'); av.removeAttribute('style'); av.textContent = ''; av.append(img);
    }
  }
}
function renderResults() {
  const ul = $('#results'); ul.replaceChildren();
  const followed = new Set(artists.map(a => a.artist_id));
  for (const a of lastResults) {
    const twin = artists.some(x => x.artist_id !== a.artist_id && Classify.norm(x.name) === Classify.norm(a.name));
    const li = el('li'); li.dataset.id = a.artist_id;
    const left = artistIdentity(a.name, a.artwork_url || artistArtwork(a.artist_id), null, [a.genre, twin ? 'Same name as an artist you follow' : ''].filter(Boolean).join(' · '));
    const b = el('button', 'btn' + (followed.has(a.artist_id) ? '' : ' primary'), followed.has(a.artist_id) ? 'Following' : 'Follow');
    b.type = 'button'; b.disabled = followed.has(a.artist_id);
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Following…';
      try {
        const r = await api(`/artists/${a.artist_id}/follow`, { method: 'POST' });
        status(`Following ${r.followed}.` + (twin ? ' You follow another artist with this name; their releases stay separate.' : ''));
        await load();
      } catch (e) { status('Could not follow: ' + e.message, true); b.disabled = false; b.textContent = 'Follow'; }
    };
    li.append(left, b); ul.append(li);
  }
}

// Render scheduling: badges and the header are cheap and always current; each view's DOM is rebuilt only when
// it is on screen. A change marks every view dirty; a dirty view is rendered the moment it is opened.
const RENDER = {
  tracker: () => renderFeed(),
  upcoming: () => renderUpcoming(),
  artists: () => { renderFollowing(); renderResults(); },
  profile: () => rerenderProfile(),
};
function flushDirty() { if (dirtyViews.delete(activeView)) RENDER[activeView]?.(); }   // the Menu has nothing to render
function updateChrome() {
  updateCounts(); updateNew(); updateUpcomingBadge();
  if (activeView !== 'tracker') updateHeader();   // the feed updates it itself when it is the visible view
}
function renderAll() { updateChrome(); for (const v of Object.keys(RENDER)) dirtyViews.add(v); flushDirty(); scheduleGlow(); refreshScrollUI(true); }

// Views: tracker (Music > Releases), upcoming (Music > Upcoming), artists, menu, and the profile page.
// The bottom bar has three tabs (Music, Artists, Menu); Music holds the two sub-views.
const MUSIC_VIEWS = new Set(['tracker', 'upcoming']);
// Each view remembers its own scroll position: the page is one long scroll, so without this, scrolling in one view moved the others.
const scrollPos = {};
function selectTab(which) {
  scrollPos[activeView] = window.scrollY || 0;   // where the view we are leaving was scrolled to
  document.body.classList.toggle('profile-open', which === 'profile');
  document.body.classList.toggle('releases-view', which === 'tracker');   // Filters and Mark all seen belong to Releases only
  document.body.classList.toggle('music-view', MUSIC_VIEWS.has(which));   // the Releases / Upcoming bar is showing
  for (const t of ['tracker', 'upcoming', 'artists', 'menu', 'profile']) $('#' + t + 'Panel').hidden = t !== which;
  $('#subTabs').hidden = !MUSIC_VIEWS.has(which);
  const tabOf = MUSIC_VIEWS.has(which) ? 'music' : which;   // the profile page has no tab
  for (const t of ['music', 'artists', 'menu']) {
    const tab = $('#' + t + 'Tab'), on = t === tabOf;
    tab.classList.toggle('active', on); tab.setAttribute('aria-selected', String(on));
  }
  for (const [view, id] of [['tracker', '#releasesSub'], ['upcoming', '#upcomingSub']]) {
    const sub = $(id), on = view === which;
    sub.classList.toggle('active', on); sub.setAttribute('aria-selected', String(on));
  }
  if (which !== 'profile') { currentTab = lastTab = which; if (MUSIC_VIEWS.has(which)) lastMusic = which; document.title = 'Release Tracker'; }
  activeView = which;
  flushDirty();
  window.scrollTo(0, which === 'profile' ? 0 : (scrollPos[which] || 0));   // each view comes back where it was left (a profile always opens at the top)
  placeTabPill(); scheduleGlow(); syncTabBar(true); refreshScrollUI(true);   // a view comes back with the full-size bar
}
// ---- Glass: the glass pill under the active tab
function placeSubPill() {   // the selection pill under Releases / Upcoming (only drawn in Glass or with a floating bar)
  try {
    const pill = $('#subPill'), tab = document.querySelector('.subtab.active');
    if (!pill) return;
    if (!tab || !tab.offsetWidth) { pill.classList.add('off'); return; }
    pill.style.setProperty('--pill-x', (tab.offsetLeft + 6) + 'px'); pill.style.setProperty('--pill-w', (tab.offsetWidth - 12) + 'px');
    if (pill.classList.contains('off')) { pill.style.transition = 'none'; pill.classList.remove('off'); void pill.offsetWidth; pill.style.transition = ''; }
  } catch {}
}
function placeTabPill() {
  placeSubPill();
  try {
    const pill = $('#tabPill'), tab = document.querySelector('.tab.active');
    if (!pill) return;
    if (!tab || !tab.offsetWidth) { pill.classList.add('off'); return; }   // no tab is active on the profile page
    pill.style.setProperty('--pill-x', (tab.offsetLeft + 6) + 'px'); pill.style.setProperty('--pill-w', (tab.offsetWidth - 12) + 'px');
    if (pill.classList.contains('off')) { pill.style.transition = 'none'; pill.classList.remove('off'); void pill.offsetWidth; pill.style.transition = ''; }   // appears in place; only moves between tabs animate
  } catch {}
}
// ---- Glass: the background glow takes its color from the cover near the top of the feed and crossfades as you scroll.
// Built to stay smooth while scrolling fast: the cover is softened once into a tiny canvas (the stretch to full screen is the blur), a swap is only
// an opacity crossfade, the card under the focal point is looked up at most every 120 ms, and the glow changes at most once every 0.9 s, so a
// fade has finished before the next one starts and a quick flick across many covers does not flicker.
const GLOW_EVAL_MS = 120, GLOW_MIN_GAP = 900;
const glowState = { url: '', active: 0, queued: false, timer: 0, evalAt: -1e9, last: -1e9, swaps: 0, times: [] };
function drawSoft(img, canvas) {   // reduce in halves so every source pixel is averaged in (a single big downscale would skip most of them)
  const T = canvas.width; let src = img, w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  while (w / 2 > T && h / 2 > T) {
    w = Math.round(w / 2); h = Math.round(h / 2);
    const step = document.createElement('canvas'); step.width = w; step.height = h;
    const sg = step.getContext('2d'); sg.imageSmoothingQuality = 'high'; sg.drawImage(src, 0, 0, w, h); src = step;
  }
  const g = canvas.getContext('2d'); g.clearRect(0, 0, T, T); g.imageSmoothingQuality = 'high';
  if ('filter' in g) g.filter = 'saturate(165%)';   // richer color where the browser supports it (not Safari); harmless elsewhere
  g.drawImage(src, 0, 0, T, T);
}
// How sharp the glow is drawn: the canvas is stretched over the whole screen, so a bigger screen gets a bigger canvas (a fixed 40 px one looked blocky and
// blurry on tablets and desktops). Still tiny next to the screen, so a swap stays cheap and scrolling stays smooth (the layers only ever fade in opacity).
function glowRes() { const long = Math.max(window.innerWidth || 0, window.innerHeight || 0); return long >= 1100 ? 160 : long >= 700 ? 112 : 80; }
function commitGlow(want) {   // want: {url, img} to show that cover, or '' to fade the glow out
  const layers = document.querySelectorAll('#glowArt .glow-layer');
  if (layers.length < 2) return;
  const cur = layers[glowState.active];
  if (!want) { cur.classList.remove('on'); glowState.url = ''; glowState.last = performance.now(); return; }   // (the next glow still waits for this fade to finish)
  const next = layers[1 - glowState.active];
  const res = glowRes(); if (next.width !== res) { next.width = next.height = res; }   // (resizing a canvas clears it; it is redrawn right here)
  drawSoft(want.img, next);
  next.classList.add('on'); cur.classList.remove('on');
  glowState.active = 1 - glowState.active; glowState.url = want.url; glowState.swaps++;
  glowState.last = (typeof performance !== 'undefined' ? performance.now() : 0); glowState.times.push(glowState.last);
}
function pickGlow() {   // the cover to show now: {url, img}; '' for none; null to keep what is showing
  const root = document.documentElement;
  if (!root || root.dataset.style !== 'glass' || root.dataset.glassBg === 'spots' || (activeView !== 'tracker' && activeView !== 'upcoming')) return '';
  const feed = activeView === 'upcoming' ? '#upcomingFeed' : '#feed';
  let row = null;
  probe: for (const fy of [.28, .33, .23, .38]) for (const fx of [.5, .25, .75]) {   // the card under a point near the top of the screen; more probes get past the gaps between cards
    const hit = document.elementFromPoint(innerWidth * fx, innerHeight * fy);
    row = hit && hit.closest ? hit.closest(feed + ' .row') : null;
    if (row) break probe;
  }
  if (!row && scrollY < 300) row = document.querySelector(feed + ' .row');   // at the top of the page the header is there: use the first card
  if (!row) return null;
  const img = row.querySelector('img.art');
  if (!img) return '';   // a card with no artwork has no cover to borrow
  if (!img.complete || !img.naturalWidth) { img.addEventListener('load', scheduleGlow, { once: true }); return null; }   // not loaded yet: try again when it is
  return { url: img.currentSrc || img.src, img };
}
function updateGlow() {
  glowState.queued = false;
  try {
    const now = performance.now();
    const rearm = ms => { if (!glowState.timer) glowState.timer = setTimeout(() => { glowState.timer = 0; updateGlow(); }, Math.max(16, ms)); };
    const evalWait = GLOW_EVAL_MS - (now - glowState.evalAt);
    if (evalWait > 0) { rearm(evalWait); return; }   // looked a moment ago: look again shortly, not on every scroll frame
    glowState.evalAt = now;
    const want = pickGlow();
    if (want === null) return;
    if (!want) { if (glowState.url) commitGlow(''); return; }   // fading out (tab or style change) is never held back
    if (want.url === glowState.url) return;
    const gapWait = GLOW_MIN_GAP - (now - glowState.last);
    if (gapWait > 0) { rearm(gapWait); return; }   // the last fade is still running: wait, then look again (the cover may have changed by then)
    commitGlow(want);
  } catch {}
}
function scheduleGlow() { if (glowState.queued || typeof requestAnimationFrame !== 'function') return; glowState.queued = true; requestAnimationFrame(updateGlow); }
addEventListener('scroll', scheduleGlow, { passive: true });
addEventListener('resize', () => { placeTabPill(); scheduleGlow(); });
// ---- Floating tab bar: slims down (labels fold away) while you scroll up or down, and expands again when scrolling stops,
// near the top, or when you touch the bar. Small movements never slim it.
let tabBarY = 0, tabBarQueued = false, tabBarIdle = 0, tabBarHold = 0;   // tabBarHold: until this time (ms) the bar is being used and stays expanded
const TABBAR_IDLE_MS = 450;
let badgeOn = false; try { badgeOn = localStorage.getItem('artistTracker.badge') === 'on'; } catch {}   // Menu > App badge
let tabShrinkOn = true; try { if (localStorage.getItem('artistTracker.tabShrink') === 'off') tabShrinkOn = false; } catch {}   // Menu > Tab bar > Shrink on scroll
function syncTabBar(reset) {
  const bar = document.querySelector('.tabs'); if (!bar) return;
  clearTimeout(tabBarIdle);
  const y = Math.max(0, window.scrollY || 0);
  if (reset || y < 40 || !tabShrinkOn || (document.documentElement && document.documentElement.dataset.tabbar === 'attached')) { tabBarY = y; bar.classList.remove('compact'); return; }
  if (Date.now() < tabBarHold) { tabBarY = y; bar.classList.remove('compact'); return; }   // being touched: scrolling must not slim it again
  const d = y - tabBarY;
  if ((d > 14 && y > 90) || d < -10) { bar.classList.add('compact'); tabBarY = y; }   // moved far enough, either way
  tabBarIdle = setTimeout(() => { tabBarY = Math.max(0, window.scrollY || 0); bar.classList.remove('compact'); }, TABBAR_IDLE_MS);   // scrolling stopped
}
addEventListener('scroll', () => {
  if (tabBarQueued || typeof requestAnimationFrame !== 'function') return;
  tabBarQueued = true; requestAnimationFrame(() => { tabBarQueued = false; syncTabBar(); });
}, { passive: true });
// ---- Glass: drag the selection pill to another tab; it lifts while held and the nearest tab opens on release
(function dragPill() {
  const bar = document.querySelector('.tabs'), pill = $('#tabPill');
  if (!bar || !pill) return;
  let d = null, blockUntil = 0, tap = null;
  const spots = () => [...bar.querySelectorAll('.tab')].map(t => ({ t, x: t.offsetLeft + 6 }));
  bar.addEventListener('pointerdown', e => {
    const root = document.documentElement;
    if ((root.dataset.style !== 'glass' && root.dataset.tabbar !== 'floating') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const active = bar.querySelector('.tab.active');
    if (!active || !active.contains(e.target)) return;   // a drag starts on the selected tab
    d = { id: e.pointerId, x0: e.clientX, base: active.offsetLeft + 6, x: active.offsetLeft + 6, locked: false, active };
  });
  bar.addEventListener('pointermove', e => {
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x0;
    if (!d.locked) {
      if (Math.abs(dx) < 8) return;
      d.locked = true; pill.classList.add('drag'); pill.style.transition = 'scale .25s cubic-bezier(.34,1.56,.64,1),opacity .2s';   // follows the finger with no easing
      try { bar.setPointerCapture(e.pointerId); } catch {}
    }
    const s = spots(); d.x = Math.max(s[0].x, Math.min(s[s.length - 1].x, d.base + dx));
    pill.style.setProperty('--pill-x', d.x + 'px');
  });
  const tabUnder = x => [...bar.querySelectorAll('.tab')].find(t => { const r = t.getBoundingClientRect(); return x >= r.left && x <= r.right; });
  const end = e => {
    tabBarHold = Date.now() + 700;   // keep the bar expanded just after the touch ends, even if scrolling carries on
    if (tap && e.pointerId === tap.id) {
      // A tap on another tab is handled here, not left to the browser's click: the click can be lost when the touch only stops a scroll,
      // or land on the wrong element while the bar changes size. The tab under the finger now opens, and the pill moves to it.
      const s = tap; tap = null;
      if (e.type === 'pointerup' && Math.hypot(e.clientX - s.x0, e.clientY - s.y0) < 10 && !(d && d.locked)) {
        const target = tabUnder(e.clientX) || s.tab;
        if (target !== bar.querySelector('.tab.active')) { d = null; target.click(); blockUntil = Date.now() + 450; return; }
      }
    }
    if (!d || e.pointerId !== d.id) return;
    const s = d; d = null; if (!s.locked) return;
    pill.classList.remove('drag'); pill.style.transition = '';
    const near = e.type === 'pointerup' ? spots().reduce((a, b) => Math.abs(b.x - s.x) < Math.abs(a.x - s.x) ? b : a).t : s.active;
    if (near === s.active) placeTabPill(); else near.click();
    blockUntil = Date.now() + 450;   // the click that ends a drag must not also press a tab
  };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
  bar.addEventListener('pointerdown', e => {   // touching the bar always expands it, and scrolling cannot slim it again while it is in use
    const wasCompact = bar.classList.contains('compact');
    tabBarHold = Date.now() + 3000; syncTabBar(true);
    const t = e.target.closest ? e.target.closest('.tab') : null, root = document.documentElement;
    tap = t && root && root.dataset.tabbar === 'floating' ? { id: e.pointerId, x0: e.clientX, y0: e.clientY, tab: t } : null;
    // A shrunk bar means the page is moving or has only just stopped, when the browser may hold back the tap: a touch on another tab opens it at once.
    if (wasCompact && tap && t !== bar.querySelector('.tab.active')) { tap = null; t.click(); blockUntil = Date.now() + 450; }   // (the guard against a drag's trailing click goes up after our own click)
  });
  bar.addEventListener('click', e => { if (Date.now() < blockUntil) { e.preventDefault(); e.stopPropagation(); } }, true);
})();
// ---- The Releases / Upcoming bar works the same way: drag its selection pill (Glass, or a floating bar) to the other item; the nearest one opens on release.
(function dragSubPill() {
  const bar = $('#subTabs'), pill = $('#subPill');
  if (!bar || !pill) return;
  let d = null, blockUntil = 0;
  const spots = () => [...bar.querySelectorAll('.subtab')].map(t => ({ t, x: t.offsetLeft + 6 }));
  bar.addEventListener('pointerdown', e => {
    const root = document.documentElement;
    if ((root.dataset.style !== 'glass' && root.dataset.tabbar !== 'floating') || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const active = bar.querySelector('.subtab.active');
    if (!active || !active.contains(e.target)) return;   // a drag starts on the selected item
    d = { id: e.pointerId, x0: e.clientX, base: active.offsetLeft + 6, x: active.offsetLeft + 6, locked: false, active };
  });
  bar.addEventListener('pointermove', e => {
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.x0;
    if (!d.locked) {
      if (Math.abs(dx) < 8) return;
      d.locked = true; pill.classList.add('drag'); pill.style.transition = 'scale .25s cubic-bezier(.34,1.56,.64,1),opacity .2s';   // follows the finger with no easing
      try { bar.setPointerCapture(e.pointerId); } catch {}
    }
    const sp = spots(); d.x = Math.max(sp[0].x, Math.min(sp[sp.length - 1].x, d.base + dx));
    pill.style.setProperty('--pill-x', d.x + 'px');
  });
  const end = e => {
    if (!d || e.pointerId !== d.id) return;
    const s = d; d = null; if (!s.locked) return;
    pill.classList.remove('drag'); pill.style.transition = '';
    const near = e.type === 'pointerup' ? spots().reduce((a, b) => Math.abs(b.x - s.x) < Math.abs(a.x - s.x) ? b : a).t : s.active;
    if (near === s.active) placeSubPill(); else near.click();
    blockUntil = Date.now() + 450;   // the click that ends a drag must not also press an item
  };
  bar.addEventListener('pointerup', end); bar.addEventListener('pointercancel', end);
  bar.addEventListener('click', e => { if (Date.now() < blockUntil) { e.preventDefault(); e.stopPropagation(); } }, true);
})();
selectTab('tracker');

// ---- artist profile pages: #artist/<id> in the address bar, so Back and bookmarks work ----
function artistLink(id, name) {
  const b = el('button', 'name-link', name);
  b.type = 'button'; b.title = 'Open artist profile';
  b.onclick = () => openArtist(id);
  return b;
}
function openArtist(id) {
  openedFromApp = true;
  const target = '#artist/' + id;
  if (location.hash === target) routeFromHash(); else location.hash = target;
}
function clearArtistHash() {
  if (location.hash.startsWith('#artist/')) history.replaceState(null, '', location.pathname + location.search);
  openedFromApp = false;
}
function goTab(which) { clearArtistHash(); selectTab(which); }
function routeFromHash() {
  const m = location.hash.match(/^#artist\/(\d+)$/);
  if (m) showProfile(Number(m[1]));
  else if (!$('#profilePanel').hidden) selectTab(lastTab);
}

const CAT_LABEL = { album: 'Album', ep: 'EP', single: 'Single', feature: 'Feat.', live: 'Live', compilation: 'Compilation' };
const CAT_GROUPS = [['album', 'Albums'], ['ep', 'EPs'], ['single', 'Singles'], ['feature', 'Features'], ['live', 'Live albums'], ['compilation', 'Compilations']];
const isoDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
function fmtDate(d, withYear) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleString('en-US', withYear ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });
}
function profileSection(title) { const s = el('section', 'profile-section'); s.append(el('h3', null, title)); return s; }
function externalLink(url, text) {
  const a = el('a', 'link', text); a.href = url; a.target = '_blank'; a.rel = 'noopener'; return a;
}

function showProfile(id) {
  const artist = artists.find(a => Number(a.artist_id) === Number(id));
  dirtyViews.delete('profile');   // renderProfile below draws the right artist; skip a pointless redraw of the old one
  selectTab('profile');
  window.scrollTo(0, 0);
  if (!artist) {
    profileArtist = null; document.title = 'Release Tracker';
    $('#profile').replaceChildren(el('p', 'empty', 'This artist is not in your followed list.'));
    return;
  }
  renderProfile(artist);
}
function rerenderProfile() {
  if (profileArtist && !$('#profilePanel').hidden) renderProfile(profileArtist);
}

function discoGroup(title, items, open, showFullDate) {
  const d = el('details', 'disco-group'); d.open = open;
  d.append(el('summary', null, title));
  const grid = el('div', 'disco-grid');
  for (const r of items) {
    const hasUrl = r.url && r.url.startsWith('https://');
    const item = el(hasUrl ? 'a' : 'div', 'disco-item');
    if (hasUrl) { item.href = r.url; item.target = '_blank'; item.rel = 'noopener'; }
    const img = el('img'); img.alt = ''; img.loading = 'lazy';
    if (r.artwork_url) img.src = r.artwork_url;
    img.onerror = () => img.removeAttribute('src');
    const title = el('span', 't', cleanName(r.name || ''));
    const when = isoDate(r.release_date) ? (showFullDate ? fmtDate(r.release_date, true) : r.release_date.slice(0, 4)) : '';
    item.append(img, title, el('span', 'y', when));
    grid.append(item);
  }
  d.append(grid);
  return d;
}

function renderProfile(artist) {
  profileArtist = artist;
  const id = Number(artist.artist_id), fav = favoriteArtistIds.has(String(id));
  const box = $('#profile'); box.replaceChildren();
  document.title = `${artist.name} · Release Tracker`;

  const today = localDateString();
  const mine = releases.filter(r => releaseArtistIds(r).some(ownerId => Number(ownerId) === id));
  const out = mine.filter(r => !(r.release_date > today));
  const upcoming = mine.filter(r => r.release_date > today).sort((a, b) => a.release_date.localeCompare(b.release_date));
  const dated = out.filter(r => isoDate(r.release_date));

  // ---- header: artwork from their latest release, name, favorite star, Apple Music link
  const head = el('div', 'profile-head');
  const photo = el('div', 'profile-photo'), initial = initialOf(artist.name);
  const imgUrl = artistArtwork(id);
  if (imgUrl) {
    const img = el('img'); img.src = imgUrl; img.alt = '';
    img.onerror = () => { img.remove(); photo.textContent = initial; tint(photo, artist.name); };
    photo.append(img);
  } else { photo.textContent = initial; tint(photo, artist.name); }
  const text = el('div');
  const nameRow = el('div', 'profile-name'); nameRow.append(el('h2', null, artist.name));
  const star = el('button', 'favorite-btn', fav ? '★' : '☆');
  star.type = 'button'; star.setAttribute('aria-pressed', String(fav));
  star.setAttribute('aria-label', (fav ? 'Remove ' : 'Add ') + artist.name + (fav ? ' from favorites' : ' to favorites'));
  star.title = fav ? 'Remove from favorites' : 'Add to favorites';
  star.onclick = () => toggleFavorite(id);
  nameRow.append(star); text.append(nameRow);
  // genres: Apple's genre on each stored release, most common first (shows after the next check for older data)
  const genreCounts = new Map();
  for (const r of mine) if (r.genre && r.genre !== 'Music') genreCounts.set(r.genre, (genreCounts.get(r.genre) || 0) + 1);
  const genres = [...genreCounts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(g => g[0]);
  const check = artistCheckStatuses[id];
  if (genres.length || check) {
    const chips = el('div', 'chips');
    for (const g of genres) chips.append(el('span', 'chip', g));
    if (check) {
      const validDate = check.checked_at && Number.isFinite(new Date(check.checked_at).getTime());
      const lastOk = check.last_success_at && Number.isFinite(new Date(check.last_success_at).getTime())
        ? ` · last OK ${new Date(check.last_success_at).toLocaleDateString()}` : '';
      const detail = check.status === 'error' ? 'Last check failed' + lastOk
        : validDate ? `Checked ${new Date(check.checked_at).toLocaleDateString()}` : 'Checked';
      chips.append(el('span', 'chip' + (check.status === 'error' ? ' check-error' : ''), detail));
    }
    text.append(chips);
  }
  if (artist.url && artist.url.startsWith('https://')) {
    const a = externalLink(artist.url, 'Open in Apple Music'); a.style.display = 'inline-block'; a.style.marginTop = '.5rem'; text.append(a);
  }
  head.append(photo, text); box.append(head);

  // ---- at a glance
  const counts = {};
  for (const r of out) counts[typeOf(r)] = (counts[typeOf(r)] || 0) + 1;
  const stats = profileSection('At a glance'), grid = el('div', 'stats');
  const stat = (v, label) => { const d = el('div', 'stat'); d.append(el('b', null, String(v)), el('span', null, label)); grid.append(d); };
  stat(out.length, 'Releases'); stat(counts.album || 0, 'Albums'); stat(counts.ep || 0, 'EPs'); stat(counts.single || 0, 'Singles');
  if (dated.length) {
    const dates = dated.map(r => r.release_date).sort();
    stat(dates[0].slice(0, 4), 'First release'); stat(fmtDate(dates[dates.length - 1], true), 'Latest release');
  }
  stats.append(grid); box.append(stats);

  // ---- discography, grouped by type (long groups start collapsed)
  const disco = profileSection('Discography');
  if (upcoming.length) disco.append(discoGroup(`Upcoming (${upcoming.length})`, upcoming, false, true));
  for (const [cat, label] of CAT_GROUPS) {
    const items = out.filter(r => typeOf(r) === cat);
    if (items.length) disco.append(discoGroup(`${label} (${items.length})`, items, false, false));
  }
  if (!out.length && !upcoming.length) disco.append(el('p', 'meta', 'No releases stored for this artist yet.'));
  box.append(disco);

  // ---- release history: releases per year, then a dated list for each year
  const hist = profileSection('Release history');
  if (!dated.length) hist.append(el('p', 'meta', 'No dated releases yet.'));
  else {
    const byYear = new Map();
    for (const r of dated) { const y = r.release_date.slice(0, 4); if (!byYear.has(y)) byYear.set(y, []); byYear.get(y).push(r); }
    const years = [...byYear.keys()].sort((a, b) => b - a);
    const max = Math.max(...[...byYear.values()].map(v => v.length));
    const bars = el('div', 'year-bars'); bars.setAttribute('role', 'img'); bars.setAttribute('aria-label', 'Releases per year');
    for (let y = Number(years[years.length - 1]); y <= Number(years[0]); y++) {
      const n = (byYear.get(String(y)) || []).length, bar = el('div', 'bar');
      bar.style.height = n ? Math.max(6, Math.round(n / max * 100)) + '%' : '0';
      bar.title = `${y}: ${n} release${n === 1 ? '' : 's'}`;
      bars.append(bar);
    }
    hist.append(bars, el('p', 'meta', years[years.length - 1] === years[0] ? years[0] : `${years[years.length - 1]} – ${years[0]}`));
    years.forEach((y, i) => {
      const list = byYear.get(y), d = el('details', 'year'); d.open = false;
      d.append(el('summary', null, `${y} · ${list.length} release${list.length === 1 ? '' : 's'}`));
      for (const r of list) {
        const row = el('div', 'hist-row'), body = el('span');
        const hasUrl = r.url && r.url.startsWith('https://');
        const title = el(hasUrl ? 'a' : 'span', 'hist-title', cleanName(r.name || ''));
        if (hasUrl) { title.href = r.url; title.target = '_blank'; title.rel = 'noopener'; }
        body.append(title);
        body.append(el('span', 'meta', ` · ${CAT_LABEL[typeOf(r)] || 'Album'}`));
        row.append(el('span', 'd', fmtDate(r.release_date, false)), body);
        d.append(row);
      }
      hist.append(d);
    });
  }
  box.append(hist);

  // ---- manage: the same actions the Artists list offers, available here whichever layout the list uses
  const manage = profileSection('Manage'), actions = el('div', 'artist-tools');
  const favBtn = el('button', 'btn', fav ? '\u2605 Remove from favorites' : '\u2606 Add to favorites');
  favBtn.type = 'button'; favBtn.id = 'profileFavorite'; favBtn.onclick = () => toggleFavorite(id);
  const removeBtn = el('button', 'btn danger', 'Remove artist');
  removeBtn.type = 'button'; removeBtn.id = 'profileRemove'; removeBtn.setAttribute('aria-label', 'Remove ' + artist.name);
  removeBtn.onclick = () => removeFromProfile(artist);
  actions.append(favBtn, removeBtn);
  manage.append(el('p', 'meta', 'Removing stops tracking this artist and takes their releases off your lists. You can undo it right afterwards.'), actions);
  box.append(manage);
}

// Jump controls. Tapping the tab you are already on scrolls its view back to the top (smooth, or instant under reduce motion).
// The round button in long feeds does the same; it says "Today" where the top of the list is the present (Releases' Most Recent, Upcoming).
function reduceMotion() { try { return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } }
function scrollToTop() { try { window.scrollTo({ top: 0, behavior: reduceMotion() ? 'auto' : 'smooth' }); } catch { window.scrollTo(0, 0); } }
function updateJump() {
  const b = $('#jumpBtn'); if (!b) return;
  const feedView = activeView === 'tracker' || activeView === 'upcoming';
  const long = (window.scrollY || 0) > (window.innerHeight || 800) * 1.5;   // about a screen and a half down
  const today = activeView === 'upcoming' || selectedPeriod === 'recent', label = today ? 'Today' : 'Top';
  if (b.dataset.label !== label) { b.dataset.label = label; b.textContent = '\u2191 ' + label; b.setAttribute('aria-label', today ? 'Jump to today' : 'Back to top'); }
  b.classList.toggle('show', feedView && long);
}
// Month headers all stick to the top of the same list, so they used to pile up there (in Glass, where they are see-through and only as wide as their
// text, a wider "September 2026" showed behind "August 2026"). Only the header of the section you are in is kept: every header before the last one
// that has reached the top band is hidden, and an outgoing header steps aside as soon as the next one touches it. Headers sit in document order and
// their tops never decrease, so a binary search finds the right one in a few measurements per frame.
function syncMonths(force) {
  try {
    const feed = activeView === 'upcoming' ? $('#upcomingFeed') : activeView === 'tracker' ? $('#feed') : null;
    if (!feed) return;
    const heads = feed.getElementsByClassName('month'), n = heads.length;
    if (!n) { feed._under = -1; return; }
    const reach = (parseFloat(getComputedStyle(heads[0]).top) || 0) + heads[0].getBoundingClientRect().height + 0.5;
    let lo = 0, hi = n - 1, idx = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (heads[mid].getBoundingClientRect().top <= reach) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    const prev = force ? null : feed._under;
    if (prev === idx) return;
    const a = prev == null ? 0 : Math.max(0, Math.min(prev, idx)), b = prev == null ? n - 1 : Math.max(prev, idx);
    for (let i = a; i <= b && i < n; i++) heads[i].classList.toggle('under', i < idx);
    feed._under = idx;
  } catch {}
}
function refreshScrollUI(force) { updateJump(); syncMonths(force); }
let jumpQueued = false;
addEventListener('scroll', () => { if (jumpQueued || typeof requestAnimationFrame !== 'function') return; jumpQueued = true; requestAnimationFrame(() => { jumpQueued = false; refreshScrollUI(false); }); }, { passive: true });
addEventListener('resize', () => syncMonths(true));
$('#jumpBtn').addEventListener('click', scrollToTop);
// Keep the jump button just above the dock, whatever is in it: Releases / Upcoming plus the main bar, or only the main bar once the sub bar folds away (the observer fires on every frame of the fold).
(function trackDock() {
  const dock = $('#dock'); if (!dock) return;
  const set = () => { const root = document.documentElement; if (root && dock.getBoundingClientRect) root.style.setProperty('--dock-h', Math.round(dock.getBoundingClientRect().height) + 'px'); };
  set(); addEventListener('resize', set);
  if (typeof ResizeObserver === 'function') new ResizeObserver(set).observe(dock);
})();

// ---- Release detail sheet. The heading (cover, title, tags) stays put while the rest scrolls; dragging the heading down closes the sheet. Stored facts (track count, genre, credits) show at once; the track list comes from Apple Music when the sheet opens.
let sheetRelease = null, sheetSeq = 0, sheetFocus = null;
const fmtMs = ms => { const s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
function creditsNode(raw, r) {   // artist names, linking the ones you follow to their profile
  const span = el('span'), byName = getFollowedIndex().byName;
  splitArtistCredits(raw).forEach((name, i) => {
    if (i) span.append(', ');
    const f = followedFor(byName.get(Classify.norm(name)), r);
    span.append(f ? artistLink(f.artist_id, name) : name);
  });
  return span;
}
function sheetHead(r) {
  const head = el('div', 'sheet-head'), info = el('div'), t = typeOf(r), chips = el('div', 'chips');
  const title = el('h2', 'sheet-title', splitTitle(r).title); title.id = 'sheetTitle';
  chips.append(el('span', 'chip', t === 'feature' ? 'Feature' : (CAT_LABEL[t] || 'Album')));
  if (r.explicit === 'explicit') chips.append(el('span', 'chip', 'Explicit'));
  info.append(title, chips);
  head.append(artTile(r), info);
  return head;
}
function sheetStats(r) {   // just the values: track count, genre, release date (whatever is known)
  const grid = el('div', 'stats');
  const stat = v => { const d = el('div', 'stat'); d.append(el('b', null, v)); grid.append(d); };
  if (r.track_count) stat(r.track_count + (r.track_count === 1 ? ' track' : ' tracks'));
  if (r.genre && r.genre !== 'Music') stat(r.genre);
  if (isoDate(r.release_date)) stat(fmtDate(r.release_date, true));
  return grid.childElementCount ? grid : document.createDocumentFragment();
}
function trackList(d, r) {
  const box = el('div'), list = el('div', 'tracks'), discs = new Set(d.tracks.map(x => x.disc));
  list.setAttribute('role', 'list');
  let disc = null;
  for (const x of d.tracks) {
    if (discs.size > 1 && x.disc !== disc) { disc = x.disc; list.append(el('div', 'track-disc', 'Disc ' + disc)); }
    const row = el('div', 'track'), body = el('div'), title = el('div', 'track-t', x.name);
    row.setAttribute('role', 'listitem');
    if (x.explicit) { const e = el('span', 'track-e', 'E'); e.title = 'Explicit'; e.setAttribute('aria-label', 'Explicit'); title.append(e); }
    body.append(title);
    if (x.artist) { const a = el('div', 'track-a'); a.append(creditsNode(x.artist, r)); body.append(a); }
    row.append(el('div', 'track-n', x.number ? String(x.number) : ''), body, el('div', 'track-d', x.ms ? fmtMs(x.ms) : ''));
    list.append(row);
  }
  box.append(list);
  if (d.copyright) box.append(el('p', 'sheet-copy', d.copyright));
  return box;
}
async function loadSheetTracks(r, holder, seq) {
  try {
    const d = await api(`/releases/${r.collection_id}/tracks`);
    if (seq !== sheetSeq) return;   // the sheet was closed or another release opened
    if (!d.tracks.length) { holder.textContent = isoDate(r.release_date) && daysUntil(r.release_date) > 0 ? 'The track list has not been published yet.' : 'Apple Music has no track list for this release.'; return; }
    holder.replaceWith(trackList(d, r));
  } catch (e) {
    if (seq !== sheetSeq) return;
    const retry = el('button', 'btn quiet', 'Retry'); retry.type = 'button';
    retry.onclick = () => { holder.replaceChildren('Loading tracks\u2026'); loadSheetTracks(r, holder, seq); };
    holder.replaceChildren(el('span', null, 'Could not load the track list.'), retry);
  }
}
function openSheet(r) {
  const back = $('#sheetBack'), body = $('#sheetBody'); if (!back || !body) return;
  if (sheetCloseTimer) { clearTimeout(sheetCloseTimer); sheetCloseTimer = 0; resetSheetStyles(); }   // reopened while the last one was still sliding away
  const seq = ++sheetSeq; sheetRelease = r; sheetFocus = document.activeElement;
  const credits = el('section', 'sheet-credits'); credits.append(el('p', 'sheet-label', 'Credits'), metaLine(r, false));
  const tracks = el('section'), holder = el('div', 'sheet-state', 'Loading tracks\u2026');
  tracks.append(el('h3', null, 'Tracks'), holder);
  $('#sheetHeadBox').replaceChildren(sheetHead(r)); body.replaceChildren(sheetStats(r), credits, tracks);
  if (r.url && r.url.startsWith('https://')) {
    const act = el('div', 'sheet-actions'), a = el('a', 'btn primary', 'Open in Apple Music');
    a.href = r.url; a.target = '_blank'; a.rel = 'noopener';
    act.append(a); body.append(act);
  }
  back.hidden = false; document.documentElement?.classList.add('sheet-open');
  $('#sheetScroll').scrollTop = 0; $('#sheetClose').focus();
  if (r.is_new) markSeen(r.group_ids || [r.collection_id]);   // looking at a New release counts as seen (as opening it used to)
  loadSheetTracks(r, holder, seq);
}
let sheetCloseTimer = 0;
function resetSheetStyles() {
  const s = $('#sheet'), b = $('#sheetBack');
  s.style.transition = ''; s.style.transform = ''; b.style.transition = ''; b.style.opacity = '';
}
// Closing slides the sheet the rest of the way down (from wherever a drag left it) and fades the backdrop; it is hidden only once it is out of frame.
function closeSheet() {
  if (!sheetRelease) return;
  sheetRelease = null; sheetSeq++;
  const back = $('#sheetBack'), sheet = $('#sheet'), f = sheetFocus; sheetFocus = null;
  const finish = () => { clearTimeout(sheetCloseTimer); sheetCloseTimer = 0; back.hidden = true; document.documentElement?.classList.remove('sheet-open'); resetSheetStyles(); };
  if (reduceMotion()) finish();
  else {
    sheet.style.transition = 'transform .28s cubic-bezier(.4,0,1,1)'; sheet.style.transform = 'translateY(100%)';
    back.style.transition = 'opacity .28s ease'; back.style.opacity = '0';
    sheetCloseTimer = setTimeout(finish, 300);
  }
  if (f && f.isConnected && f.focus) { try { f.focus({ preventScroll: true }); } catch {} }
}
$('#sheetClose').addEventListener('click', closeSheet);
$('#sheetBack').addEventListener('click', e => { if (e.target === e.currentTarget) closeSheet(); });
$('#sheetBody').addEventListener('click', e => { if (e.target.closest && e.target.closest('.name-link')) closeSheet(); });   // an artist link opens that profile, so the sheet steps aside
document.addEventListener('keydown', e => {
  if (!sheetRelease) return;
  if (e.key === 'Escape') { closeSheet(); return; }
  if (e.key !== 'Tab') return;
  const items = [...$('#sheet').querySelectorAll('button,a[href]')].filter(x => !x.disabled && x.offsetParent !== null);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
(function dragSheet() {   // drag the fixed heading (handle, cover, title, tags) down to dismiss the sheet
  const top = $('#sheetTop'), sheet = $('#sheet'); let d = null;
  top.addEventListener('pointerdown', e => { if (e.target.closest && e.target.closest('button')) return; d = { id: e.pointerId, y0: e.clientY, dy: 0 }; try { top.setPointerCapture(e.pointerId); } catch {} sheet.style.transition = 'none'; });
  top.addEventListener('pointermove', e => { if (!d || e.pointerId !== d.id) return; d.dy = Math.max(0, e.clientY - d.y0); sheet.style.transform = `translateY(${d.dy}px)`; $('#sheetBack').style.opacity = String(1 - Math.min(1, d.dy / (sheet.offsetHeight || 1)) * .7); });
  const end = e => {
    if (!d || e.pointerId !== d.id) return;
    const close = e.type === 'pointerup' && d.dy > 90; d = null;
    if (close) { closeSheet(); return; }   // keeps sliding down from where the finger let go
    const back = $('#sheetBack');
    sheet.style.transition = 'transform .2s ease'; sheet.style.transform = ''; back.style.transition = 'opacity .2s ease'; back.style.opacity = '';
    setTimeout(() => { if (sheetRelease) { sheet.style.transition = ''; back.style.transition = ''; } }, 220);
  };
  top.addEventListener('pointerup', end); top.addEventListener('pointercancel', end);
})();
$('#musicTab').addEventListener('click', () => MUSIC_VIEWS.has(activeView) ? scrollToTop() : goTab(lastMusic));   // already on Music: top; otherwise back to whichever of Releases / Upcoming you were on
$('#releasesSub').addEventListener('click', () => activeView === 'tracker' ? scrollToTop() : goTab('tracker'));
$('#upcomingSub').addEventListener('click', () => activeView === 'upcoming' ? scrollToTop() : goTab('upcoming'));
$('#artistsTab').addEventListener('click', () => activeView === 'artists' ? scrollToTop() : goTab('artists'));
$('#menuTab').addEventListener('click', () => activeView === 'menu' ? scrollToTop() : goTab('menu'));
// Leave the profile the way Back does, then remove the artist (the usual Undo toast follows).
function removeFromProfile(artist) {
  profileArtist = null;
  if (openedFromApp) { openedFromApp = false; history.back(); }
  else clearArtistHash();
  selectTab(lastTab);
  removeArtistWithUndo(artist);
}
$('#profileBack').addEventListener('click', () => {
  if (openedFromApp) { openedFromApp = false; history.back(); }   // return to where the click came from
  else { clearArtistHash(); selectTab(lastTab); }
});
window.addEventListener('hashchange', () => { if (loaded) routeFromHash(); });
$('#upcomingScope').addEventListener('change', e => { upcomingScope = e.target.value; upcomingShown = 40; saveFilters(); updateUpcomingBadge(); renderUpcoming(); });
$('#seenFilter').addEventListener('change', e => { unseenOnly = e.target.value === 'unseen'; shown = 40; renderFeed(); });
// ---- Swipe a release row: left clears its New flag, right sets it ----
const SWIPE_LOCK = 10, SWIPE_MAX = 140, SWIPE_RUBBER = 36;
let swipe = null, swipeToastTimer = 0, swipeClickBlockUntil = 0;
function swipeToast(msg, undo, ms = 4500) {   // also used by Mark all seen
  if (pending) return;   // an artist removal is waiting out its Undo window and owns the toast
  showToast(msg, async () => { clearTimeout(swipeToastTimer); hideToast(); await undo(); });
  clearTimeout(swipeToastTimer);
  swipeToastTimer = setTimeout(() => { if ($('#toast').firstChild?.textContent === msg) hideToast(); }, ms);
}
const swipeIds = w => (w.dataset.ids || '').split(',').map(Number).filter(Boolean);
const swipeThreshold = s => Math.min(88, s.width * 0.35);
$('#feed').addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const w = e.target.closest ? e.target.closest('.swipe') : null;
  if (!w || layout === 'grid') return;   // no swiping in the grid layout. Elsewhere a swipe may start anywhere on the card, even on the New badge
  swipe = { w, row: w.querySelector('.row'), id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, locked: false,
            isNew: w.dataset.new === '1', width: w.getBoundingClientRect().width };
});
$('#feed').addEventListener('pointermove', e => {
  const s = swipe; if (!s || e.pointerId !== s.id) return;
  const dx = e.clientX - s.x0, dy = e.clientY - s.y0;
  if (!s.locked) {
    if (Math.abs(dy) > SWIPE_LOCK && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; }   // a scroll, not a swipe
    if (Math.abs(dx) < SWIPE_LOCK || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    s.locked = true; s.w.classList.add('swiping'); s.row.style.transition = 'none';
    try { s.w.setPointerCapture(e.pointerId); } catch {}
  }
  const applies = dx < 0 ? s.isNew : !s.isNew, limit = applies ? SWIPE_MAX : SWIPE_RUBBER;   // nothing to do: only a small tug
  s.dx = Math.max(-limit, Math.min(limit, dx));
  s.row.style.transform = `translateX(${s.dx}px)`;
  s.w.dataset.dir = s.dx < 0 ? 'left' : 'right';
  s.w.classList.toggle('armed', applies && Math.abs(s.dx) >= swipeThreshold(s));
});
function endSwipe(e) {
  const s = swipe; if (!s || e.pointerId !== s.id) return; swipe = null;
  if (!s.locked) return;
  const applies = s.dx < 0 ? s.isNew : !s.isNew;
  const commit = e.type === 'pointerup' && applies && Math.abs(s.dx) >= swipeThreshold(s);
  swipeClickBlockUntil = Date.now() + 450;   // the click that ends a drag must not open the release
  const ids = swipeIds(s.w), seen = s.dx < 0;
  s.row.style.transition = 'transform .18s ease'; s.row.style.transform = '';
  // The row slides back first; only once it is at rest is it swapped for the updated one, so nothing jumps.
  setTimeout(() => {
    s.w.classList.remove('swiping', 'armed'); delete s.w.dataset.dir; s.row.style.transition = '';
    if (!commit) return;
    if (seen) { markSeen(ids); swipeToast('Marked as seen', () => markNew(ids)); }
    else { markNew(ids); swipeToast('Marked as new', () => markSeen(ids)); }
  }, 200);
}
$('#feed').addEventListener('pointerup', endSwipe);
$('#feed').addEventListener('pointercancel', endSwipe);
$('#feed').addEventListener('click', e => { if (Date.now() < swipeClickBlockUntil) { e.preventDefault(); e.stopPropagation(); } }, true);
// Mark all seen is one tap for many releases, so it gets an Undo that puts the New flag back on exactly those releases.
$('#markSeenBtn').addEventListener('click', () => {
  const rows = unseenReleases(), ids = rows.flatMap(r => r.group_ids || [r.collection_id]);
  if (!ids.length) return;
  markSeen(ids);
  swipeToast(`Marked ${rows.length} release${rows.length === 1 ? '' : 's'} as seen`, () => markNew(ids), 8000);
});
$('#filterBtn').addEventListener('click', () => { const p = $('#filterPanel'); p.hidden = !p.hidden; $('#filterBtn').setAttribute('aria-expanded', String(!p.hidden)); });
$('#artistFilter').addEventListener('change', e => {
  artistFilter = e.target.value;
  shown = 40;
  updateCounts();
  renderFeed();
});
$('#artistSort').addEventListener('change', e => {
  artistSort = e.target.value;
  artistsShown = ARTIST_PAGE;
  renderFollowing();
});
$('#artistView').addEventListener('change', e => {
  artistView = e.target.value;
  artistsShown = ARTIST_PAGE;
  renderFollowing();
});
$('#artistQuery').addEventListener('input', e => {
  artistQuery = e.target.value;
  artistsShown = ARTIST_PAGE;
  renderFollowing();
});
$('#artistQuery').addEventListener('keydown', e => {
  if (e.key === 'Escape' && e.target.value) {
    e.target.value = ''; artistQuery = ''; artistsShown = ARTIST_PAGE; renderFollowing();
  }
});
$('#moreArtists').addEventListener('click', () => { artistsShown += ARTIST_PAGE; renderFollowing(); });
$('#periodSelect').addEventListener('change', e => {
  const v = e.target.value;
  selectedPeriod = v === 'recent' ? 'recent' : 'decade';
  if (selectedPeriod === 'decade') selectedDecade = v;
  selectedYear = 'all';
  populateYearOptions();
  shown = 40;
  updatePeriodVisibility();
  renderFeed();
});
$('#yearSelect').addEventListener('change', e => {
  selectedYear = e.target.value;
  shown = 40;
  renderFeed();
});
let searchSeq = 0;
function clearSearchResults() {
  searchSeq++;                 // ignore any search still in flight
  lastResults = [];
  renderResults();
  status('');
}
$('#searchForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = $('#q').value.trim(); if (!q) { clearSearchResults(); return; }
  const seq = ++searchSeq;
  try {
    const found = await api('/search?q=' + encodeURIComponent(q));
    if (seq !== searchSeq) return;   // box was cleared or a newer search started
    lastResults = found;
    renderResults();
    hydrateResultArt(found, seq);
    status(lastResults.length ? '' : `No artists found for “${q}”.`);
  } catch (err) { if (seq === searchSeq) status('Search failed: ' + err.message, true); }
});
// Emptying the box (typing, the clear "x", or Escape) removes the results.
$('#q').addEventListener('input', e => { if (!e.target.value.trim()) clearSearchResults(); });
$('#q').addEventListener('keydown', e => {
  if (e.key === 'Escape' && e.target.value) { e.target.value = ''; clearSearchResults(); }
});
document.querySelectorAll('.filters input').forEach(i => i.addEventListener('change', () => { shown = 40; renderFeed(); }));
$('#checkBtn').addEventListener('click', async e => {
  const b = e.currentTarget; b.disabled = true; status('Checking for new releases…');
  try { const result = await api('/check-now', { method: 'POST', onProgress: showCheckProgress });
    if (result.skipped) status('A release check is already in progress.');
    else if (result.offline) status('You appear to be offline. Try again once you are connected.', true);
    else if (result.aborted) { await syncAfterCheck(result);
      status(`Check stopped after repeated network errors: ${result.succeeded} artists updated, ${result.notChecked} not checked. Try again shortly.`, true); }
    else { await syncAfterCheck(result);
    const skippedNote = result.deferred ? ` ${result.deferred} checked recently, skipped.` : '';
    status((result.failed ? `Check finished with ${result.failed} error${result.failed === 1 ? '' : 's'}; ${result.succeeded} artists updated.` : `Check finished. ${result.succeeded} artists checked; ${result.found} new releases found.`) + skippedNote, result.failed > 0); } }
  catch (err) { status('Check failed: ' + err.message, true); }
  showCheckProgress(null);
  b.disabled = false;
});
async function refreshUpdated() {
  let t = 0; try { t = Number(await DB.getMeta('last_check') || 0); } catch {}
  const m = Math.floor((Date.now() - t) / 60000);
  $('#updated').textContent = !t ? 'Not checked yet' : m < 1 ? 'Updated just now' : m < 60 ? `Updated ${m}m ago`
    : m < 1440 ? `Updated ${Math.floor(m / 60)}h ago` : `Updated ${Math.floor(m / 1440)}d ago`;
}
setInterval(refreshUpdated, 60000);
(function pullToRefresh() {
  const bar = el('div', 'ptr', '↓ Pull to check for new releases'); document.body.append(bar);
  let y0 = null, x0 = 0, dy = 0;
  const PULL_GO = 170;   // how far to pull before letting go refreshes (was 110: too easy to trigger by accident)
  addEventListener('touchstart', e => { const ok = window.scrollY <= 0 && e.touches.length === 1 && !sheetRelease; y0 = ok ? e.touches[0].clientY : null; x0 = ok ? e.touches[0].clientX : 0; dy = 0; }, { passive: true });
  addEventListener('touchmove', e => {
    if (y0 === null) return;
    dy = Math.max(0, e.touches[0].clientY - y0);
    if (Math.abs(e.touches[0].clientX - x0) > dy) dy = 0;   // mostly sideways (e.g. swiping a release): not a pull
    bar.style.transition = 'none'; bar.style.opacity = String(Math.min(1, Math.max(0, (dy - 10) / 70)));
    bar.style.transform = `translate(-50%, ${Math.min(dy / 4, 26) - 12}px)`;
    bar.textContent = dy > PULL_GO ? '↑ Release to check' : '↓ Pull to check for new releases';
  }, { passive: true });
  addEventListener('touchend', () => {
    const go = y0 !== null && dy > PULL_GO;
    bar.style.transition = ''; bar.style.transform = ''; bar.style.opacity = ''; y0 = null; dy = 0;
    if (go && !$('#checkBtn').disabled) $('#checkBtn').click();
  });
})();
let pending = null;  // artist removal waiting out its undo window
const hideToast = () => { $('#toast').hidden = true; };
function showToast(msg, onUndo) {
  const t = $('#toast'), b = el('button', 'btn quiet', 'Undo'); b.type = 'button'; b.onclick = onUndo;
  t.replaceChildren(el('span', null, msg), b); t.hidden = false;
}
// What DB.removeArtist does to one stored release, applied to the in-memory row (null = row is deleted).
function withoutOwner(r, id) {
  const owners = releaseArtistIds(r).map(Number).filter(x => Number.isSafeInteger(x) && x > 0 && x !== Number(id));
  if (!owners.length) return null;
  const names = new Map(artists.map(a => [Number(a.artist_id), a.name]));
  const ownerNames = owners.map(x => names.get(x)).filter(Boolean);
  return { ...r, artist_ids: owners, artist_id: owners[0], artist_names: ownerNames, artist_name: names.get(owners[0]) || ownerNames[0] || '' };
}
async function commitRemoval() {
  if (!pending) return;
  const p = pending; pending = null; clearTimeout(p.timer); hideToast();
  try {
    await api('/artists/' + p.id, { method: 'DELETE' });
    favoriteArtistIds.delete(String(p.id)); saveFavoriteIds();
    // The screen already shows the removal, so no database reload: just re-apply the favorites ordering.
    settleOrder(releases); renderAll();
  } catch (e) { status('Could not remove artist: ' + e.message, true); await load(); }
}
async function removeArtistWithUndo(a) {
  await commitRemoval();  // finalise any earlier removal first
  const keepArtists = artists, keepReleases = releases;
  artists = artists.filter(x => x.artist_id !== a.artist_id); artistsChanged();
  releases = releases.flatMap(r => {
    if (!releaseArtistIds(r).some(id => Number(id) === Number(a.artist_id))) return [r];
    const next = withoutOwner(r, a.artist_id);
    return next ? [next] : [];
  });
  deriveFromReleases();
  renderAll();
  const p = pending = { id: a.artist_id, timer: setTimeout(commitRemoval, 6000) };
  showToast(`Removed ${a.name}`, () => {
    if (pending !== p) return;
    clearTimeout(p.timer); pending = null; artists = keepArtists; artistsChanged(); releases = keepReleases; deriveFromReleases(); hideToast(); renderAll();
  });
}
document.addEventListener('visibilitychange', () => { if (document.hidden) commitRemoval(); });
// Theme: System follows the device; Light and Dark override it. The choice is a device setting, so it lives in
// localStorage (the <head> script applies it before first paint).
const THEME_KEY = 'artistTracker.theme';
function applyTheme(mode) {
  const forced = mode === 'light' || mode === 'dark', root = document.documentElement;
  if (root) { if (forced) root.dataset.theme = mode; else delete root.dataset.theme; }
  document.querySelectorAll('[data-theme-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.themeOpt === (forced ? mode : 'system'))));
  // Browser/status-bar color: follow the device by default, or the page's own choice when Light or Dark is forced.
  const bg = { light: '#ECEFF3', dark: '#0F1218' };
  document.querySelectorAll('meta[name="theme-color"]').forEach(m => {
    const own = /dark/.test(m.getAttribute('media') || '') ? 'dark' : 'light';
    m.setAttribute('content', bg[forced ? mode : own]);
  });
}
function savedTheme() { try { return localStorage.getItem(THEME_KEY) || 'system'; } catch { return 'system'; } }
document.querySelectorAll('[data-theme-opt]').forEach(b => b.addEventListener('click', () => {
  const mode = b.dataset.themeOpt;
  try { mode === 'system' ? localStorage.removeItem(THEME_KEY) : localStorage.setItem(THEME_KEY, mode); } catch {}
  applyTheme(mode);
}));
applyTheme(savedTheme());
// ---- Accent color, text size and card density (Menu > Appearance). Device settings kept in localStorage; the <head> script applies them before first paint.
// The accent is stored as its base color plus the two shades computed from it, so the head script needs no color math.
const ACCENT_KEY = 'artistTracker.accent', TEXT_KEY = 'artistTracker.textSize', DENSITY_KEY = 'artistTracker.density';
const ACCENTS = [{ label: 'Blue (default)', hex: '#2f4bff', def: true }, { label: 'Violet', hex: '#7b4dff' }, { label: 'Teal', hex: '#0e9f8e' },
  { label: 'Green', hex: '#2e9e4f' }, { label: 'Orange', hex: '#e8630a' }, { label: 'Pink', hex: '#e0357a' }, { label: 'Red', hex: '#d6372f' }];
const HEX_RX = /^#[0-9a-f]{6}$/i;
const hexToRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const rgbToHex = c => '#' + c.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const lumOf = c => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const contrastOf = (a, b) => { const x = lumOf(a), y = lumOf(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
function rgbToHsl(c) {
  const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  let h = 0, s = 0;
  if (mx !== mn) {
    const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = t => { if (t < 0) t += 1; if (t > 1) t -= 1; return (t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p) * 255; };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
// Light mode: darken until white text on the accent (and the accent as text on the light cards) reads well. Dark mode: lighten until the accent
// stands out from the dark page and the dark text on it reads well. The margins above 4.5:1 are for Glass, where fills are slightly see-through.
function deriveAccent(hex) {
  const hsl = rgbToHsl(hexToRgb(hex)), h = hsl[0], s = hsl[1], base = hsl[2];
  let l = Math.min(base, 0.5), rgb = hslToRgb(h, s, l);
  while (contrastOf(rgb, [255, 255, 255]) < 5.2 && l > 0.08) { l -= 0.01; rgb = hslToRgb(h, s, l); }
  const light = rgbToHex(rgb);
  l = Math.max(base, 0.62); rgb = hslToRgb(h, s, l);
  while (contrastOf(rgb, [15, 18, 24]) < 7 && l < 0.97) { l += 0.01; rgb = hslToRgb(h, s, l); }
  const dark = rgbToHex(rgb), neutral = s < 0.08, sat = neutral ? s : Math.max(s, 0.55);
  // Background blobs: the accent's own hue first, then neighbours on the color wheel (a gentle spread for the first palette, an offset one for the
  // second palette of Color spots, so the crossfade changes the mood without leaving the accent's neighbourhood). Light mode uses mid-dark tones and dark mode lighter ones, as the fixed colors did, so text on the glass keeps its contrast.
  const offs = [0, 35, -35, 20, 55, -55];
  const tone = (off, dark) => {   // keep the blob's brightness in the range the fixed colors had: pure blue is lifted in light mode, pure yellow or cyan is pulled down in dark mode
    const hue = (((h + off / 360) % 1) + 1) % 1; let l = dark ? 0.65 : 0.45, c = hslToRgb(hue, sat, l);
    if (dark) while (lumOf(c) > 0.3 && l > 0.2) { l -= 0.01; c = hslToRgb(hue, sat, l); }
    else while (lumOf(c) < 0.12 && l < 0.8) { l += 0.01; c = hslToRgb(hue, sat, l); }
    return rgbToHex(c);
  };
  return { l: light, d: dark, bl: offs.map(o => tone(o, false)), bd: offs.map(o => tone(o, true)) };
}
function savedAccent() { try { const a = JSON.parse(localStorage.getItem(ACCENT_KEY) || 'null'); return a && HEX_RX.test(a.h || '') ? a.h.toLowerCase() : ''; } catch { return ''; } }
function renderAccentPicks() {
  const box = $('#accentPicks'); box.replaceChildren();
  for (const a of ACCENTS) {
    const b = el('button', 'swatch'); b.type = 'button'; b.setAttribute('role', 'radio'); b.title = a.label; b.setAttribute('aria-label', a.label);
    b.dataset.accentOpt = a.def ? 'default' : a.hex; b.setAttribute('style', '--sw:' + a.hex);
    b.onclick = () => applyAccent(a.def ? '' : a.hex, true);
    box.append(b);
  }
  const c = el('label', 'swatch swatch-custom'); c.title = 'Custom color';
  const inp = el('input'); inp.type = 'color'; inp.id = 'accentCustom'; inp.value = '#2f4bff'; inp.setAttribute('aria-label', 'Custom accent color');
  inp.addEventListener('input', () => applyAccent(inp.value, true));
  c.append(inp); box.append(c);
}
function syncAccentUI(cur) {
  let preset = false;
  document.querySelectorAll('#accentPicks button.swatch').forEach(b => {
    const on = b.dataset.accentOpt === 'default' ? !cur : b.dataset.accentOpt === cur;
    if (on) preset = true; b.setAttribute('aria-checked', String(on));
  });
  const custom = document.querySelector('.swatch-custom'), inp = $('#accentCustom');
  if (custom) { const on = !!cur && !preset; custom.classList.toggle('on', on); if (on) custom.setAttribute('style', '--sw:' + cur); else custom.removeAttribute('style'); }
  if (inp && cur && inp.value !== cur) inp.value = cur;
}
function applyAccent(hex, persist) {
  const root = document.documentElement, ok = HEX_RX.test(hex || ''), v = ok ? deriveAccent(hex) : null;
  if (root) {
    if (v) {
      root.dataset.accent = 'custom'; root.style.setProperty('--accent-l', v.l); root.style.setProperty('--accent-d', v.d);
      for (let i = 0; i < 6; i++) { root.style.setProperty('--gbl-' + (i + 1), v.bl[i]); root.style.setProperty('--gbd-' + (i + 1), v.bd[i]); }
    } else {
      delete root.dataset.accent; root.style.removeProperty('--accent-l'); root.style.removeProperty('--accent-d');
      for (let i = 0; i < 6; i++) { root.style.removeProperty('--gbl-' + (i + 1)); root.style.removeProperty('--gbd-' + (i + 1)); }
    }
  }
  if (persist) { try { v ? localStorage.setItem(ACCENT_KEY, JSON.stringify({ h: hex.toLowerCase(), l: v.l, d: v.d, bl: v.bl, bd: v.bd })) : localStorage.removeItem(ACCENT_KEY); } catch {} }
  syncAccentUI(ok ? hex.toLowerCase() : '');
}
renderAccentPicks(); applyAccent(savedAccent(), true);   // (saving again upgrades an older stored accent with the background hues)
// Text size: Small, Default or Large (the root font size; everything is in rem). Card density: Comfortable or Compact (CSS keyed on <html data-density>).
function applyTextSize(v) {
  const s = v === 'small' || v === 'large' ? v : 'default', root = document.documentElement;
  if (root) { if (s === 'default') delete root.dataset.textSize; else root.dataset.textSize = s; }
  document.querySelectorAll('[data-size-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sizeOpt === s)));
  placeTabPill(); syncTabBar(true);
}
function savedTextSize() { try { const v = localStorage.getItem(TEXT_KEY); return v === 'small' || v === 'large' ? v : 'default'; } catch { return 'default'; } }
document.querySelectorAll('[data-size-opt]').forEach(b => b.addEventListener('click', () => {
  const v = b.dataset.sizeOpt;
  try { v === 'default' ? localStorage.removeItem(TEXT_KEY) : localStorage.setItem(TEXT_KEY, v); } catch {}
  applyTextSize(v);
}));
applyTextSize(savedTextSize());
function applyDensity(v) {
  const compact = v === 'compact', root = document.documentElement;
  if (root) { if (compact) root.dataset.density = 'compact'; else delete root.dataset.density; }
  document.querySelectorAll('[data-density-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.densityOpt === (compact ? 'compact' : 'comfortable'))));
}
function savedDensity() { try { return localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable'; } catch { return 'comfortable'; } }
document.querySelectorAll('[data-density-opt]').forEach(b => b.addEventListener('click', () => {
  const v = b.dataset.densityOpt;
  try { v === 'compact' ? localStorage.setItem(DENSITY_KEY, 'compact') : localStorage.removeItem(DENSITY_KEY); } catch {}
  applyDensity(v);
}));
applyDensity(savedDensity());
// Tab bar: Floating or Attached (Menu > Appearance > Tab bar). Unless chosen, Glass floats and Standard stays attached.
// The effective value always sits on <html data-tabbar>, which the CSS reads. (Plain functions: applyStyle runs before the rest of the script.)
function effectiveTabBar() {
  let v = null; try { v = localStorage.getItem('artistTracker.tabBar'); } catch {}
  const root = document.documentElement;
  return v === 'floating' || v === 'attached' ? v : (root && root.dataset.style === 'glass' ? 'floating' : 'attached');
}
function applyTabBar() {
  const mode = effectiveTabBar(), root = document.documentElement;
  if (root) root.dataset.tabbar = mode;
  document.querySelectorAll('[data-tabbar-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tabbarOpt === mode)));
  const row = document.querySelector('#tabShrinkRow'); if (row) row.hidden = mode !== 'floating';   // only a floating bar shrinks
  document.querySelectorAll('[data-tabshrink-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.tabshrinkOpt === (tabShrinkOn ? 'on' : 'off'))));
  placeTabPill(); syncTabBar(true);
}
// Style: Standard (flat) or Glass. Like the theme, a device setting kept in localStorage; the <head> script applies it before first paint.
const STYLE_KEY = 'artistTracker.style';
function applyStyle(mode) {
  const glass = mode === 'glass', root = document.documentElement;
  if (root) { if (glass) root.dataset.style = 'glass'; else delete root.dataset.style; }
  document.querySelectorAll('[data-style-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.styleOpt === (glass ? 'glass' : 'standard'))));
  for (const id of ['#glassBgRow', '#glassLevelRow']) { const row = $(id); if (row) row.hidden = !glass; }   // these only mean something in Glass
  scheduleGlow(); applyTabBar();   // the tab bar's default follows the style, so refresh it too
}
function savedStyle() { try { return localStorage.getItem(STYLE_KEY) === 'glass' ? 'glass' : 'standard'; } catch { return 'standard'; } }
document.querySelectorAll('[data-style-opt]').forEach(b => b.addEventListener('click', () => {
  const mode = b.dataset.styleOpt;
  try { mode === 'glass' ? localStorage.setItem(STYLE_KEY, 'glass') : localStorage.removeItem(STYLE_KEY); } catch {}
  applyStyle(mode);
}));
applyStyle(savedStyle());
// Glass intensity: Subtle, Medium (default) or Strong. Also a device setting in localStorage; the CSS reads <html data-glass-level>.
// Glass background: Album cover (default; the glow follows the cover near the top of the feed) or Color spots (slowly drifting spots of color).
const GLASS_BG_KEY = 'artistTracker.glassBg';
function applyGlassBg(mode) {
  const spots = mode === 'spots', root = document.documentElement;
  if (root) { if (spots) root.dataset.glassBg = 'spots'; else delete root.dataset.glassBg; }
  document.querySelectorAll('[data-bg-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.bgOpt === (spots ? 'spots' : 'album'))));
  scheduleGlow();   // the cover glow fades out for Color spots and back in for Album cover
}
function savedGlassBg() { try { return localStorage.getItem(GLASS_BG_KEY) === 'spots' ? 'spots' : 'album'; } catch { return 'album'; } }
document.querySelectorAll('[data-bg-opt]').forEach(b => b.addEventListener('click', () => {
  const mode = b.dataset.bgOpt;
  try { mode === 'spots' ? localStorage.setItem(GLASS_BG_KEY, 'spots') : localStorage.removeItem(GLASS_BG_KEY); } catch {}
  applyGlassBg(mode);
}));
applyGlassBg(savedGlassBg());
const GLASS_LEVEL_KEY = 'artistTracker.glassLevel';
function applyGlassLevel(level) {
  const root = document.documentElement, l = level === 'subtle' || level === 'strong' ? level : 'medium';
  if (root) { if (l === 'medium') delete root.dataset.glassLevel; else root.dataset.glassLevel = l; }
  document.querySelectorAll('[data-glass-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.glassOpt === l)));
}
function savedGlassLevel() { try { const v = localStorage.getItem(GLASS_LEVEL_KEY); return v === 'subtle' || v === 'strong' ? v : 'medium'; } catch { return 'medium'; } }
document.querySelectorAll('[data-glass-opt]').forEach(b => b.addEventListener('click', () => {
  const level = b.dataset.glassOpt;
  try { level === 'medium' ? localStorage.removeItem(GLASS_LEVEL_KEY) : localStorage.setItem(GLASS_LEVEL_KEY, level); } catch {}
  applyGlassLevel(level);
}));
applyGlassLevel(savedGlassLevel());
document.querySelectorAll('[data-tabshrink-opt]').forEach(b => b.addEventListener('click', () => {
  tabShrinkOn = b.dataset.tabshrinkOpt === 'on';
  try { tabShrinkOn ? localStorage.removeItem('artistTracker.tabShrink') : localStorage.setItem('artistTracker.tabShrink', 'off'); } catch {}
  applyTabBar();
}));
document.querySelectorAll('[data-tabbar-opt]').forEach(b => b.addEventListener('click', () => {
  const mode = b.dataset.tabbarOpt;
  try { localStorage.setItem('artistTracker.tabBar', mode); } catch {}
  applyTabBar();
}));
applyTabBar();
// A Home Screen copy added before the translucent status bar setting existed (or a device that ignores it) keeps an opaque strip that
// iOS paints above the page, in the page's plain background color. The page cannot draw there, so in that case Glass's glow fades out
// toward the top edge and the strip and the page meet without a visible seam. (Standalone with a safe-area inset of 0 = opaque strip.)
function detectSolidBar() {
  try {
    const standalone = navigator.standalone === true || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;top:env(safe-area-inset-top,0px);height:0;visibility:hidden';
    document.body.append(probe); const inset = probe.getBoundingClientRect().top; probe.remove();
    if (standalone && inset === 0) document.documentElement.dataset.bar = 'solid'; else delete document.documentElement.dataset.bar;
  } catch {}
}
detectSolidBar(); addEventListener('pageshow', detectSolidBar);

// Release layout: Default (card list), Condensed (compact list) or Grid (two per row, larger artwork).
// Applies to Releases and Upcoming; the CSS does the work, keyed on <html data-layout>.
const LAYOUT_KEY = 'artistTracker.layout', LAYOUTS = ['default', 'condensed', 'grid'];
let layout = 'default';
try { const v = localStorage.getItem(LAYOUT_KEY); if (LAYOUTS.includes(v)) layout = v; } catch {}
function applyLayout(next, rerender) {
  layout = next;
  const root = document.documentElement;
  if (root) { if (layout === 'default') delete root.dataset.layout; else root.dataset.layout = layout; }
  document.querySelectorAll('[data-layout-opt]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.layoutOpt === layout)));
  if (rerender) renderAll();   // rows are rebuilt so the grid can use larger artwork
}
document.querySelectorAll('[data-layout-opt]').forEach(b => b.addEventListener('click', () => {
  const next = b.dataset.layoutOpt; if (next === layout) return;
  try { next === 'default' ? localStorage.removeItem(LAYOUT_KEY) : localStorage.setItem(LAYOUT_KEY, next); } catch {}
  applyLayout(next, true);
}));
applyLayout(layout, false);

// Artist layout: Default (list) or Grid (three per row) for the followed artists on the Artists tab. Pure CSS, keyed on
// <html data-artist-layout>; stored separately from the release layout.
const ARTIST_LAYOUT_KEY = 'artistTracker.artistLayout';
let followedLayout = 'default';
try { if (localStorage.getItem(ARTIST_LAYOUT_KEY) === 'grid') followedLayout = 'grid'; } catch {}
function applyArtistLayout(next) {
  followedLayout = next;
  const root = document.documentElement;
  if (root) { if (next === 'grid') root.dataset.artistLayout = 'grid'; else delete root.dataset.artistLayout; }
  document.querySelectorAll('[data-artist-layout-opt]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.artistLayoutOpt === next)));
}
document.querySelectorAll('[data-artist-layout-opt]').forEach(b => b.addEventListener('click', () => {
  const next = b.dataset.artistLayoutOpt; if (next === followedLayout) return;
  try { next === 'grid' ? localStorage.setItem(ARTIST_LAYOUT_KEY, 'grid') : localStorage.removeItem(ARTIST_LAYOUT_KEY); } catch {}
  applyArtistLayout(next);
}));
applyArtistLayout(followedLayout);

// Release formats: Menu checkboxes. At least one stays on.
applyFormatsUI();
document.querySelectorAll('.format-chips input').forEach(box => box.addEventListener('change', () => {
  const next = new Set([...document.querySelectorAll('.format-chips input:checked')].map(i => i.value));
  if (!next.size) {
    box.checked = true;
    const msg = 'Keep at least one release format on.'; status(msg);
    setTimeout(() => { if ($('#status').textContent === msg) status(''); }, 4000);
    return;
  }
  formatOn = next;
  try { localStorage.setItem(FORMATS_KEY, JSON.stringify([...next])); } catch {}
  shown = 40; upcomingShown = 40; applyFormatsUI(); renderAll();
}));

// Menu rows open and close; which ones are open is remembered on this device.
(function menuRows() {
  const KEY = 'artistTracker.menu', rows = [...document.querySelectorAll('#menuPanel details.menu-row')];
  let saved = []; try { const v = localStorage.getItem(KEY); saved = v === '*' ? '*' : JSON.parse(v || '[]'); } catch {}   // '*' opens everything (used by the layout test)
  for (const d of rows) d.open = saved === '*' || (Array.isArray(saved) && saved.includes(d.dataset.menu));
  for (const d of rows) d.addEventListener('toggle', () => {
    try { localStorage.setItem(KEY, JSON.stringify(rows.filter(x => x.open).map(x => x.dataset.menu))); } catch {}
  });
})();
// App badge: the New count on the Home Screen icon (Badging API). Off by default; turning it on asks for notification permission, which iOS requires.
const badgeSupported = () => typeof navigator !== 'undefined' && typeof navigator.setAppBadge === 'function';
function applyBadge(n) {
  try {
    if (!badgeSupported()) return;
    if (badgeOn && n > 0) navigator.setAppBadge(n).catch(() => {});
    else if (typeof navigator.clearAppBadge === 'function') navigator.clearAppBadge().catch(() => {});
  } catch {}
}
function syncBadgeUI() {
  const row = $('#badgeRow'); if (row) row.hidden = !badgeSupported();   // browsers without the Badging API do not show the option
  document.querySelectorAll('[data-badge-opt]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.badgeOpt === (badgeOn ? 'on' : 'off'))));
}
document.querySelectorAll('[data-badge-opt]').forEach(b => b.addEventListener('click', async () => {
  const on = b.dataset.badgeOpt === 'on';
  if (on && typeof Notification !== 'undefined' && Notification.permission !== 'granted') {
    let perm = Notification.permission;
    if (perm === 'default') { try { perm = await Notification.requestPermission(); } catch {} }
    if (perm !== 'granted') { status('Allow notifications for Artist Tracker in your device settings to show the badge.', true); return; }
  }
  badgeOn = on;
  try { on ? localStorage.setItem('artistTracker.badge', 'on') : localStorage.removeItem('artistTracker.badge'); } catch {}
  syncBadgeUI(); updateNew();
}));
syncBadgeUI();
// App icon. A web app cannot change the icon of a copy already on the Home Screen; the choice sets the icon that
// "Add to Home Screen" will use (the apple-touch-icon link, plus a generated manifest for browsers that read icons from it).
const ICON_KEY = 'artistTracker.appIcon';
const APP_ICONS = {
  default: { label: 'Default', touch: 'apple-touch-icon.png', m192: 'icon-192.png', m512: 'icon-512.png' },
  minimal: { label: 'Minimalistic', touch: 'icon-minimal-180.png', m192: 'icon-minimal-192.png', m512: 'icon-minimal-512.png' },
  dark: { label: 'Dark', touch: 'icon-dark-180.png', m192: 'icon-dark-192.png', m512: 'icon-dark-512.png' },
};
const MANIFEST_HREF = document.querySelector('link[rel="manifest"]')?.getAttribute('href') || 'manifest.json';
let manifestUrl = null;
async function applyAppIcon(choice) {
  const set = APP_ICONS[choice] || APP_ICONS.default;
  const touch = document.querySelector('link[rel="apple-touch-icon"]'), link = document.querySelector('link[rel="manifest"]');
  if (touch) touch.href = set.touch;
  if (!link) return;
  if (set === APP_ICONS.default) { link.href = MANIFEST_HREF; return; }   // the original manifest, untouched
  try {
    const m = await (await fetch(MANIFEST_HREF)).json(), abs = u => new URL(u, location.href).href;   // a blob manifest needs absolute URLs
    m.start_url = abs(m.start_url || './'); m.scope = abs(m.scope || './');
    m.icons = [{ src: abs(set.m192), sizes: '192x192', type: 'image/png' }, { src: abs(set.m512), sizes: '512x512', type: 'image/png', purpose: 'any maskable' }];
    if (manifestUrl) URL.revokeObjectURL(manifestUrl);
    manifestUrl = URL.createObjectURL(new Blob([JSON.stringify(m)], { type: 'application/manifest+json' }));
    link.href = manifestUrl;
  } catch {}   // keep the static manifest if anything goes wrong
}
function savedIcon() { try { const v = localStorage.getItem(ICON_KEY); return v in APP_ICONS ? v : 'default'; } catch { return 'default'; } }
function renderIconPicks(current) {
  const box = $('#iconPicks'); box.replaceChildren();
  for (const [key, set] of Object.entries(APP_ICONS)) {
    const b = el('button', 'icon-pick'); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(key === current)); b.dataset.iconOpt = key;
    const img = el('img'); img.alt = ''; img.width = 60; img.height = 60;
    img.onerror = () => img.replaceWith(el('div', 'icon-fallback', '\u266A'));   // preview file missing: show a plain tile
    img.src = set.touch;
    b.append(img, el('span', null, set.label));
    b.onclick = () => {
      try { key === 'default' ? localStorage.removeItem(ICON_KEY) : localStorage.setItem(ICON_KEY, key); } catch {}
      document.querySelectorAll('.icon-pick').forEach(x => x.setAttribute('aria-checked', String(x.dataset.iconOpt === key)));
      applyAppIcon(key);
    };
    box.append(b);
  }
}
renderIconPicks(savedIcon()); applyAppIcon(savedIcon());
$('#exportBtn').addEventListener('click', async () => {
  try {
    const db = await DB.exportData();
    const data = { app: 'artist-tracker', version: 2, exported: new Date().toISOString(),
      artists: db.artists, releases: db.releases, meta: db.meta, favorites: [...favoriteArtistIds] };
    const file = new File([JSON.stringify(data, null, 2)], `artist-tracker-backup-${localDateString()}.json`, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
    status(`Exported ${db.artists.length} artists and ${db.releases.length} releases.`);
  } catch (e) { if (e.name !== 'AbortError') status('Export failed: ' + e.message, true); }
});
$('#importBtn').addEventListener('click', () => $('#importFile').click());
$('#importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (d.app !== 'artist-tracker' || !Array.isArray(d.artists)) throw new Error('Not a valid Artist Tracker backup');
    if (d.releases != null && !Array.isArray(d.releases)) throw new Error('Backup release data is invalid');
    if (d.meta != null && !Array.isArray(d.meta)) throw new Error('Backup metadata is invalid');
    if (d.favorites != null && !Array.isArray(d.favorites)) throw new Error('Backup favorites data is invalid');
    if (d.artists.length > 10000 || (d.releases || []).length > 100000) throw new Error('Backup is unexpectedly large');
    let result;
    if (Array.isArray(d.releases)) {
      result = await DB.restoreData(d);
    } else {
      // Backward compatibility with v1 backups, which contained artists but no release records.
      let restored = 0, failed = 0;
      for (const a of d.artists) {
        try { await api(`/artists/${Number(a.artist_id)}/follow`, { method: 'POST' }); restored++; }
        catch { failed++; }
        await new Promise(r => setTimeout(r, 300));
      }
      result = { artists: restored, releases: 0, failed };
    }
    for (const id of d.favorites || []) if (id != null) favoriteArtistIds.add(String(id));
    await saveFavoriteIds();
    await load();
    status(`Restored ${result.artists} artists${Array.isArray(d.releases) ? ` and ${result.releases} releases` : ' from legacy backup'}${result.failed ? `; ${result.failed} failed` : ''}.`, !!result.failed);
  } catch (err) { status('Import failed: ' + err.message, true); }
});
const runAutoCheck = () => autoCheck(showCheckProgress)
  .then(ran => { if (ran) { showCheckProgress(null); return syncAfterCheck(ran); } })
  .catch(() => showCheckProgress(null));
load().then(runAutoCheck);
document.addEventListener('visibilitychange', () => { if (!document.hidden) runAutoCheck(); });
addEventListener('online', runAutoCheck);  // catch up as soon as the connection returns
if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloadTimer;
  const scheduleReload = () => {  // debounce, and never reload in the middle of a check
    clearTimeout(reloadTimer);
    const go = () => (checking || $('#checkBtn').disabled) ? (reloadTimer = setTimeout(go, 3000)) : location.reload();
    reloadTimer = setTimeout(go, 1500);
  };
  navigator.serviceWorker.addEventListener('message', e => { if (e.data === 'updated') scheduleReload(); });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) scheduleReload(); });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  });
}