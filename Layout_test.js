// Run with: node layout_test.js
// Layout regression test: loads the real index.html in headless Chromium, seeds a small database, and checks the
// geometry of every release row in all three layouts at several phone and desktop widths.
// Needs Playwright:  npm i -D playwright && npx playwright install chromium
// (The node harnesses use a fake DOM and cannot see CSS; this is the one that can.)
const path = require('path'), fs = require('fs');
let chromium;
try { ({ chromium } = require('playwright')); } catch { ({ chromium } = require('playwright-core')); }

const PAGE = 'file://' + path.join(__dirname, 'index.html');
const LAYOUTS = ['default', 'condensed', 'grid'];
const WIDTHS = [320, 360, 390, 700, 1000];
const STYLES = ['standard', 'glass'];   // the geometry must be identical in both
const failures = [];
let checks = 0;

const ymd = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

// ---- the data: every combination of flags and every release type, plus one row whose title and credits wrap a lot
const LONG_TITLE = 'A very long release title that keeps going and going so that it wraps onto several lines in every layout';
const LONG_CREDIT = 'Alpha, Beta, Gamma, Delta, Epsilon & Zeta & Eta & Theta';
const ROWS = [  // id, owner, title, credit, daysAgo (negative = upcoming), detected (= shows New)
  [11, 1, 'Fav New Album', 'Alpha', 1, 1],                 // star + New, Album
  [12, 1, 'Fav Seen Single - Single', 'Alpha', 2, 0],      // star only, Single
  [13, 2, 'Plain New EP - EP', 'Beta', 3, 1],              // New only, EP
  [14, 2, 'Plain Seen Live (Live)', 'Beta', 4, 0],         // no flags, Live
  [15, 1, LONG_TITLE, LONG_CREDIT, 5, 1],                  // star + New, long title and credits
  [16, 2, 'Someone Else Feature', 'Zed', 6, 0],            // no flags, Feat.
  [17, 1, 'Up Soon', 'Alpha', -5, 0],                      // upcoming, star only
];

async function seed(page, art = false) {   // art: give every release a (different, flat-color) cover instead of the initial tile; 'dark' or 'bright' sets the lightness of the cover at the top of the feed, the one the glow borrows
  await page.evaluate(async ({ rows, dates, art }) => {
    const db = await new Promise((res, rej) => {
      const q = indexedDB.open('release-tracker', 3);
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    });
    const t = db.transaction(['artists', 'releases', 'meta'], 'readwrite');
    const names = { 1: 'Alpha', 2: 'Beta' };
    for (const id of [1, 2]) t.objectStore('artists').put({ artist_id: id, name: names[id], url: 'https://a' });
    for (const [id, owner, name, credit, , detected] of rows) {
      t.objectStore('releases').put({ collection_id: id, artist_id: owner, artist_ids: [owner], name, primary_artist_credit: credit,
        credited_artist: credit, featured_artists: [], release_date: dates[id], artwork_url: art ? 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="hsl(${id * 47 % 360},80%,${id === 11 && art === 'dark' ? 6 : id === 11 && art === 'bright' ? 94 : 50}%)"/></svg>`) : '', url: 'https://c/' + id, track_count: 5,
        genre: 'Pop', detected, first_seen_at: Date.now(), ...Classify.classify(name, credit, names[owner], owner) });
    }
    const meta = (key, value) => t.objectStore('meta').put({ key, value });
    meta('favorites', '["1"]'); meta('seen_migrated', '1'); meta('classifier_version', String(Classify.VERSION));
    meta('last_attempt', String(Date.now())); meta('check_incomplete', '0'); meta('last_check', String(Date.now()));   // no network check on load
    await new Promise(r => { t.oncomplete = r; });
  }, { rows: ROWS, dates: Object.fromEntries(ROWS.map(r => [r[0], ymd(-r[4])])), art });
}

// ---- what the page measures for every row (all numbers are CSS pixels)
const MEASURE = `(() => {
  const g = e => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom, cx: b.x + b.width / 2, cy: b.y + b.height / 2 }; };
  const rows = [...document.querySelectorAll('.tab-panel:not([hidden]) .row')].map(r => ({
    title: (r.querySelector('.title-text') || {}).textContent || '', titleBox: g(r.querySelector('.title-text')), row: g(r), art: g(r.querySelector('.art')), pill: g(r.querySelector('.pill')),
    star: g(r.querySelector('.flag-star')), nw: g(r.querySelector('.badge.new')), flags: g(r.querySelector('.flags')), day: g(r.querySelector('.day')),
    dnum: g(r.querySelector('.dnum')), small: g(r.querySelector('.day small')), strip: g(r.querySelector('.strip')), side: g(r.querySelector('.side')),
    placeholder: parseFloat((getComputedStyle(r).containIntrinsicSize || '').split(' ').pop()) || null }));
  return { rows, pageWidth: document.documentElement.scrollWidth, viewWidth: innerWidth };
})()`;

// ---- assertions
function makeCheck(label) {
  return (ok, msg) => { checks++; if (!ok) failures.push(label + ': ' + msg); };
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const f = n => (Math.round(n * 10) / 10).toString();

function checkRows(label, layout, data, { feed }) {
  const ok = makeCheck(label), rows = data.rows;
  ok(rows.length === (feed ? 6 : 1), `expected ${feed ? 6 : 1} rows, found ${rows.length}`);
  ok(data.pageWidth <= data.viewWidth + 1, `page scrolls sideways (${data.pageWidth} > ${data.viewWidth})`);
  if (!rows.length) return;

  // the type pills are one size
  const p0 = rows[0].pill;
  for (const r of rows) ok(r.pill && near(r.pill.w, p0.w, 0.5) && near(r.pill.h, p0.h, 0.5), `type pill size differs (${r.title}: ${r.pill && f(r.pill.w)}x${r.pill && f(r.pill.h)} vs ${f(p0.w)}x${f(p0.h)})`);

  for (const r of rows) {
    const t = `"${r.title.slice(0, 24)}"`;
    // the star is as tall as the NEW pill, and the two never overlap
    if (r.star && r.nw) {
      ok(near(r.star.h, r.nw.h, 0.5), `${t}: star ${f(r.star.h)}px vs NEW pill ${f(r.nw.h)}px tall`);
      ok(r.star.r <= r.nw.x + 0.5 || r.nw.r <= r.star.x + 0.5, `${t}: star and NEW pill overlap`);
      ok(near(r.star.cy, r.nw.cy, 1), `${t}: star and NEW pill are not level`);
    }
    // art is square
    if (r.art) ok(near(r.art.w, r.art.h, 1), `${t}: artwork is ${f(r.art.w)}x${f(r.art.h)}`);

    if (layout === 'default' || layout === 'condensed') {
      const flagged = r.star || r.nw;
      if (flagged) {
        ok(near(r.flags.cx, r.pill.cx, 1.5), `${t}: flags are not centered over the type pill (${f(r.flags.cx)} vs ${f(r.pill.cx)})`);
        ok(r.flags.b <= r.pill.y + 0.5, `${t}: flags are not above the type pill`);
        if (r.star && r.nw) ok(near(r.flags.w, r.pill.w, 1), `${t}: star + NEW is ${f(r.flags.w)}px, type pill ${f(r.pill.w)}px`);
      }
    }
    if (layout === 'default') {
      ok(near(r.day.h, r.art.h, 1), `${t}: date column ${f(r.day.h)}px vs artwork ${f(r.art.h)}px`);
      ok(near(r.day.w, r.pill.w, 1), `${t}: date column ${f(r.day.w)}px wide, type pill ${f(r.pill.w)}px`);
      if (r.flags && (r.star || r.nw)) ok(r.flags.b <= r.dnum.y + 0.5, `${t}: flags are not above the date number`);
      if (r.small) ok(r.pill.y >= r.small.b - 0.5, `${t}: type pill is not under the weekday`);
      ok(r.day.y >= r.row.y - 0.5 && r.day.b <= r.row.b + 0.5, `${t}: date column sticks out of the card`);
    }
    if (layout === 'condensed') ok(r.pill.y >= (r.flags ? r.flags.b : 0) - 0.5, `${t}: type pill is not on the second row`);
    if (layout === 'grid') {
      ok(r.strip.h <= 36, `${t}: date, type and flags wrapped onto two lines (strip is ${f(r.strip.h)}px tall)`);
      ok(r.day.r <= r.pill.x + 0.5, `${t}: date is not left of the type pill`);
      if (r.flags && (r.star || r.nw)) {
        ok(r.flags.x >= r.pill.r - 0.5, `${t}: flags are not right of the type pill`);
        ok(near(r.flags.cy, r.pill.cy, 3), `${t}: flags are not on the type pill's line`);
        ok(r.flags.r <= r.row.r + 0.5, `${t}: flags run past the card edge`);
      }
      ok(r.art.y >= r.strip.b - 0.5, `${t}: artwork is not below the strip`);
    }
  }

  // wrapping must not move anything: every card's flags/pill stay in their own cells
  const long = rows.find(r => r.title.startsWith('A very long'));
  const plain = rows.filter(r => r !== long && r.title);
  if (long && feed) {
    ok(long.titleBox.h > plain[0].titleBox.h * 1.5, `the long title did not wrap (${f(long.titleBox.h)}px vs ${f(plain[0].titleBox.h)}px): the test data no longer exercises wrapping`);
    if (layout === 'condensed') ok(rows.every(r => near(r.side.h, rows[0].side.h, 0.5)), 'the right-hand column changes height with the flags');
  }
  // the placeholder height used for off-screen rows matches a real one-line card. Cards sharing a grid row with a tall
  // neighbour are stretched, so compare with the shortest card of the same kind.
  const natural = Math.min(...plain.map(r => r.row.h));
  for (const r of plain) if (r.placeholder) ok(near(r.placeholder, natural, layout === 'grid' ? 15 : 3), `${r.title.slice(0, 24)}: placeholder ${f(r.placeholder)}px vs real ${f(natural)}px`);
}

async function openLayout(browser, layout, width, { style = 'standard', motion = false, scheme = 'light', art = false, height = 3000, density = '', textSize = '', accent = '' } = {}) {
  // Motion is off for the geometry checks (an easing-in row is measured mid-animation otherwise).
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: motion ? 'no-preference' : 'reduce', colorScheme: scheme });
  await context.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());   // offline: no fonts, no Apple
  const page = await context.newPage();
  const label = `${style} ${layout}@${width}`;
  page.on('pageerror', e => { if (!/ServiceWorker/.test(e.message)) failures.push(`${label}: page error: ${e.message}`); });   // a service worker cannot register on file://
  await page.goto(PAGE);
  await page.waitForFunction(() => document.querySelector('#count') && document.querySelector('#count').textContent !== 'Loading…');
  await seed(page, art);
  await page.evaluate(([l, st, extra]) => { l === 'default' ? localStorage.removeItem('artistTracker.layout') : localStorage.setItem('artistTracker.layout', l); st === 'glass' ? localStorage.setItem('artistTracker.style', 'glass') : localStorage.removeItem('artistTracker.style');
    localStorage.setItem('artistTracker.menu', '*');   // every Menu row open, so the tests can click inside them
    for (const [k, v] of Object.entries(extra)) v ? localStorage.setItem(k, v) : localStorage.removeItem(k); },
    [layout, style, { 'artistTracker.density': density, 'artistTracker.textSize': textSize, 'artistTracker.accent': accent }]);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
  return { context, page };
}

(async () => {
  const browser = await chromium.launch();
  const want = name => !process.env.ONLY || process.env.ONLY === name;   // ONLY=filters | logo | seen runs just that section
  // ---- Filter panel: Artists and Releases are one button each (tap to flip between the two options) on one row, Period has its own row below at half width, and the buttons filter the feed and are remembered.
  // (Run just this section with:  ONLY=filters node Layout_test.js)
  for (const [style, scheme] of want('filters') ? [['standard', 'light'], ['glass', 'dark']] : []) for (const width of [320, 390, 1000]) {
    const ok = makeCheck(`filter panel ${style}/${scheme}@${width}`);
    const { context, page } = await openLayout(browser, 'default', width, { style, scheme });
    await page.click('#filterBtn'); await page.waitForTimeout(350);
    const box = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom, clipped: e.scrollWidth > e.clientWidth + 1 }; }, sel);
    const a = await box('#artistToggle'), s1 = await box('#seenToggle'), at = await box('#artistToggle .ft-text'), st = await box('#seenToggle .ft-text');
    const p = await box('#periodSelect'), t = await box('.filters');
    ok(Math.abs(a.y - s1.y) <= 1 && a.r <= s1.x + 0.5, `the Artists and Releases buttons are not side by side (y ${a.y.toFixed(0)} vs ${s1.y.toFixed(0)})`);
    ok(a.h >= 40 && s1.h >= 40 && Math.abs(a.w - s1.w) <= 1, `the two buttons differ in size (${a.w.toFixed(0)}x${a.h.toFixed(0)} vs ${s1.w.toFixed(0)}x${s1.h.toFixed(0)})`);
    ok(!at.clipped && !st.clipped, `a button's words are cut off (${at.clipped}, ${st.clipped})`);
    ok(p.y >= Math.max(a.b, s1.b) + 4, `Period (y ${p.y.toFixed(0)}) is not on its own row below the buttons (bottom ${Math.max(a.b, s1.b).toFixed(0)})`);
    ok(t.y >= p.b + 4, 'the type chips are not below Period');
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'the page scrolls sideways');
    ok(await page.evaluate(() => !document.querySelector('#artistFilter, #seenFilter, .seg.pair')), 'an old filter control is still in the panel');
    ok(!(await page.evaluate(() => { const y = document.querySelector('#yearField'); return !y.hidden; })), 'Year is showing outside a decade view');
    // Period is half the row and keeps that width when a decade is picked (Year then appears beside it)
    const panelW = await page.evaluate(() => { const c = getComputedStyle(document.querySelector('#filterPanel')); const r = document.querySelector('#filterPanel').getBoundingClientRect(); return r.width - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) - 2; });
    ok(p.w <= panelW / 2 + 1 && p.w >= panelW / 2 - 12, `Period is ${p.w.toFixed(0)}px wide in Most Recent, not half of the ${panelW.toFixed(0)}px row`);
    ok(Math.abs(p.x - a.x) <= 1 && Math.abs(p.w - a.w) <= 1, 'Period does not line up with the Artists button above it');
    await page.selectOption('#periodSelect', '2020'); await page.waitForTimeout(200);
    const p2 = await box('#periodSelect'), y2 = await box('#yearSelect');
    ok(Math.abs(p2.w - p.w) <= 1 && Math.abs(p2.x - p.x) <= 1 && Math.abs(p2.y - p.y) <= 1, `Period changed size or place when a decade was picked (${p.w.toFixed(0)}px -> ${p2.w.toFixed(0)}px)`);
    ok(y2 && y2.w > 0 && y2.x >= p2.r && Math.abs(y2.y - p2.y) <= 1, 'Year does not sit beside Period in a decade view');
    await page.selectOption('#periodSelect', 'recent'); await page.waitForTimeout(200);
    if (width === 390 && scheme === 'light') {
      const titles = () => page.evaluate(() => [...document.querySelectorAll('#feed .title-text')].map(e => e.textContent).sort());
      const state = () => page.evaluate(() => [...document.querySelectorAll('#artistToggle,#seenToggle')].map(b => b.querySelector('.ft-text').textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : '')).join(' / '));
      const badge = () => page.evaluate(() => document.querySelector('#filterCount').textContent);
      const settle = () => page.waitForTimeout(250);
      ok((await titles()).length === 6 && await state() === 'All artists / All releases' && await badge() === '', `the panel should start on All artists / All releases with 6 releases (${await state()})`);
      const label = await page.evaluate(() => document.querySelector('#artistToggle').getAttribute('aria-label'));
      ok(/Press to show favorite/.test(label), `the Artists button has no useful screen reader label ("${label}")`);
      await page.click('#artistToggle'); await settle();
      let got = await titles();
      ok(got.length === 3 && got.every(x => /^(Fav |A very long)/.test(x)) && await state() === 'Favorites* / All releases' && await badge() === '1', `one tap on Artists should show Favorites: 3 releases of the starred artist (got ${got.length}: ${got.join(' | ')}; ${await state()}; badge ${await badge()})`);
      await page.click('#seenToggle'); await settle();
      got = await titles();
      ok(got.length === 2 && got.includes('Fav New Album') && await state() === 'Favorites* / New releases*' && await badge() === '2', `Favorites + New releases should show 2 releases (got ${got.length}: ${got.join(' | ')}; badge ${await badge()})`);
      await page.click('#artistToggle'); await settle();
      got = await titles();
      ok(got.length === 3 && got.includes('Plain New EP') && await state() === 'All artists / New releases*' && await badge() === '1', `a second tap on Artists should flip back to All artists (got ${got.length}: ${got.join(' | ')}; ${await state()})`);
      await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 3);
      ok(await state() === 'All artists / New releases*' && (await titles()).length === 3, 'the choices were not remembered after a reload');
      await page.click('#filterBtn'); await page.waitForTimeout(350);   // the panel starts closed after a reload
      await page.click('#seenToggle'); await settle();
      ok(await state() === 'All artists / All releases' && (await titles()).length === 6 && await badge() === '', 'tapping New releases again did not restore the whole feed');
      // Upcoming has the same single Artists button
      await page.evaluate("goTab('upcoming')"); await settle();
      const up = () => page.evaluate(() => { const b = document.querySelector('#upcomingToggle'); return b.querySelector('.ft-text').textContent + (b.getAttribute('aria-pressed') === 'true' ? '*' : ''); });
      ok(await up() === 'All artists', 'Upcoming should start on All artists');
      await page.click('#upcomingToggle'); await settle();
      ok(await up() === 'Favorites*' && await page.evaluate(() => document.querySelectorAll('#upcomingFeed .row').length) === 1, 'the Upcoming button did not switch to Favorites');
      await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 1); await page.evaluate("goTab('upcoming')");
      ok(await up() === 'Favorites*', 'the Upcoming choice was not remembered after a reload');
    }
    await page.screenshot({ path: process.env.SHOTS ? `filters-${style}-${scheme}-${width}.png` : undefined, clip: process.env.SHOTS ? { x: 0, y: 0, width, height: 700 } : undefined }).catch(() => {});
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'filters') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Logo animation: the four bars rise together to a little above the tallest, drop together to nothing, return together; about 1.9 s in all; it starts with a check.
  if (want('logo')) {
    const ok = makeCheck('logo animation');
    const { context, page } = await openLayout(browser, 'default', 390, { motion: true });
    const base = await page.evaluate(() => [...document.querySelectorAll('.logo svg rect')].map(r => +r.getAttribute('height')));
    ok(base.length === 4 && Math.max(...base) === 283, `unexpected logo bars: ${base}`);
    const record = () => page.evaluate(() => new Promise(res => {
      const rects = [...document.querySelectorAll('.logo svg rect')], t0 = performance.now(), frames = [];
      const tick = () => { const t = performance.now() - t0; frames.push([t, rects.map(r => +r.getAttribute('height')), rects.map(r => +r.getAttribute('y') + +r.getAttribute('height'))]);
        if (t < 3300) requestAnimationFrame(tick); else res(frames); };
      window.__logoStart = () => playLogo(); requestAnimationFrame(tick);
    }));
    const rec = record(); await page.waitForTimeout(100);
    await page.evaluate(() => window.__logoStart());
    const frames = await rec;
    const spread = h => Math.max(...h) - Math.min(...h);
    const moved = frames.filter(f => f[1].some((v, i) => Math.abs(v - base[i]) > 0.5));
    const first = moved[0][0], last = moved[moved.length - 1][0], dur = last - first;
    ok(dur >= 1700 && dur <= 2100, `the animation took ${Math.round(dur)} ms (wanted about 1880)`);
    const peakFrame = frames.reduce((a, f) => Math.max(...f[1]) > Math.max(...a[1]) ? f : a);
    ok(Math.max(...peakFrame[1]) > 283 && Math.max(...peakFrame[1]) <= 283 * 1.25, `the bars peak at ${Math.max(...peakFrame[1]).toFixed(0)}, which is not a little above the tallest bar (283)`);
    ok(spread(peakFrame[1]) < 0.5, `the bars do not reach the top together (${peakFrame[1].map(v => v.toFixed(0))})`);
    const low = frames.filter(f => f[0] >= first && f[0] <= last).reduce((a, f) => Math.max(...f[1]) < Math.max(...a[1]) ? f : a);
    ok(Math.max(...low[1]) < 0.5, `the bars do not drop to nothing (lowest ${Math.max(...low[1]).toFixed(1)})`);
    ok(frames.every(f => f[2].every(b => Math.abs(b - 370) < 0.01 || f[1].every(h => h < 0.01))), 'the bars came loose from the baseline');
    // order of events: peak, then bottom, then back to normal
    ok(peakFrame[0] < low[0], 'the bars should peak before they drop');
    const fin = frames[frames.length - 1][1];
    ok(fin.every((v, i) => v === base[i]), `the bars did not return to their usual heights (${fin})`);
    const yEnd = await page.evaluate(() => [...document.querySelectorAll('.logo svg rect')].map(r => +r.getAttribute('y')));
    ok(yEnd.join() === '214,87,153,256', `the bars did not return to their usual place (${yEnd})`);
    ok(await page.evaluate(() => getComputedStyle(document.querySelector('.logo svg')).overflow) === 'visible', 'the logo clips the bars when they rise');
    // it starts with a check, once per check
    await page.waitForTimeout(300);
    const started = page.evaluate(() => new Promise(res => { const r = document.querySelector('.logo svg rect:nth-child(2)'); let changed = false; const t0 = performance.now();
      const tick = () => { if (+r.getAttribute('height') !== 283) changed = true; if (performance.now() - t0 < 400) requestAnimationFrame(tick); else res(changed); }; requestAnimationFrame(tick); }));
    await page.click('#checkBtn');
    ok(await started, 'pressing Check did not start the logo animation');
    await page.waitForTimeout(3200);
    ok((await page.evaluate(() => [...document.querySelectorAll('.logo svg rect')].map(r => +r.getAttribute('height')))).join() === base.join(), 'the logo did not settle after a check');
    await context.close();
    // reduced motion: nothing moves
    const calm = await openLayout(browser, 'default', 390);
    const ran = await calm.page.evaluate(() => playLogo());
    ok(ran === null, 'the logo animation ran although the device asked for reduced motion');
    await calm.context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'logo') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Early out: a release dated in the coming week that is already fully playable shows in Releases (under Today, New if unseen) with Apple's listed date
  if (want('early')) {
    const ok = makeCheck('early out');
    const { context, page } = await openLayout(browser, 'default', 390);
    const look = () => page.evaluate(() => { const w = [...document.querySelectorAll('#feed .swipe')].find(w => w.textContent.includes('Up Soon'));
      let head = ''; if (w) { let e = w.previousElementSibling; while (e && !e.classList.contains('month')) e = e.previousElementSibling; head = e ? e.textContent : ''; }
      return { inFeed: !!w, dnum: w ? w.querySelector('.dnum').textContent : '', head, isNew: !!(w && w.querySelector('.badge.new')), upcoming: upcomingList().length, newBadge: document.querySelector('#newCount').textContent }; });
    let v = await look();
    ok(!v.inFeed && v.upcoming === 1 && v.newBadge === '3', `Up Soon should start in Upcoming: ${JSON.stringify(v)}`);
    await page.evaluate(() => new Promise(done => { const q = indexedDB.open('release-tracker', 3); q.onsuccess = () => { const t = q.result.transaction('releases', 'readwrite'), st = t.objectStore('releases'), g = st.get(17);
      g.onsuccess = () => { const row = g.result; row.early_out = 1; row.detected = 1; st.put(row); }; t.oncomplete = () => done(); }; }));
    await page.evaluate(() => load()); await page.waitForTimeout(300);
    v = await look();
    ok(v.inFeed, 'the early release is not in Releases');
    ok(v.dnum === String(parseInt(ymd(5).slice(8, 10), 10)), `the card should keep Apple's listed day (${ymd(5)}), but shows ${v.dnum}`);
    ok(v.head === 'Today', `it should sit under Today, not "${v.head}"`);
    ok(v.isNew && v.newBadge === '4', `an unseen early release should be New (badge ${v.newBadge}, pill ${v.isNew})`);
    ok(v.upcoming === 0, 'it is still in the Upcoming list');
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
    v = await look();
    ok(v.inFeed && v.upcoming === 0, 'the early release was not remembered after a reload');
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'early') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Release sheet: a Mark as new / Mark as seen button (the swipe alternative) for releases that are out
  if (want('sheet')) {
    const ok = makeCheck('sheet new button');
    const { context, page } = await openLayout(browser, 'default', 390);
    const openRow = async title => { await page.evaluate(t => [...document.querySelectorAll('#feed .swipe')].find(w => w.textContent.includes(t)).querySelector('.row-link').click(), title); await page.waitForTimeout(350); };
    const btn = () => page.evaluate(() => { const b = document.querySelector('#sheetNewBtn'); return b ? { text: b.textContent, w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height, disabled: b.disabled } : null; });
    const apple = () => page.evaluate(() => { const a = document.querySelector('#sheetBody .sheet-actions a.btn'); const r = a && a.getBoundingClientRect(); return a ? { w: r.width, y: r.y } : null; });
    const newCount = () => page.evaluate(() => document.querySelector('#newCount').textContent);
    const rowNew = title => page.evaluate(t => { const w = [...document.querySelectorAll('#feed .swipe')].find(w => w.textContent.includes(t)); return !!(w && w.querySelector('.badge.new')); }, title);
    const close = async () => { await page.click('#sheetClose'); await page.waitForTimeout(200); };
    ok(await newCount() === '3' && await rowNew('Fav New Album'), 'the test feed should start with 3 New releases');
    await openRow('Fav New Album');
    let b = await btn();
    ok(b && b.text === 'Mark as new', `opening a New release marks it seen, so the button should offer Mark as new (${JSON.stringify(b)})`);
    const shareW = await page.evaluate(() => { const e = document.querySelector('#sheetShare'), n = document.querySelector('#sheetNewBtn'); if (!e) return null; const r = e.getBoundingClientRect(), q = n.getBoundingClientRect(); return { w: r.width, y: r.y, ny: q.y }; });
    const am = await apple();
    ok(b && b.h >= 44 && shareW && Math.abs(b.w - shareW.w) <= 2 && Math.abs(shareW.y - shareW.ny) <= 1, `Mark as new and Share should be equal buttons on one row (${b && b.w.toFixed(0)} vs ${shareW && shareW.w.toFixed(0)})`);
    ok(am.y > shareW.y + 20 && am.w >= b.w + shareW.w, `Open in Apple Music should have its own full-width row (${am.w.toFixed(0)}px wide)`);
    ok(await newCount() === '2' && !(await rowNew('Fav New Album')), 'opening the sheet should have marked the release seen');
    await page.click('#sheetNewBtn'); await page.waitForTimeout(250);
    b = await btn();
    ok(b.text === 'Mark as seen' && await newCount() === '3' && await rowNew('Fav New Album'), `Mark as new did not flag the release (${b.text}, badge ${await newCount()})`);
    await page.click('#sheetNewBtn'); await page.waitForTimeout(250);
    b = await btn();
    ok(b.text === 'Mark as new' && await newCount() === '2' && !(await rowNew('Fav New Album')), `Mark as seen did not clear the flag (${b.text}, badge ${await newCount()})`);
    await page.click('#sheetNewBtn'); await page.waitForTimeout(250); await close();   // leave it flagged, then look again
    ok(await newCount() === '3' && await rowNew('Fav New Album'), 'the flag was lost when the sheet closed');
    await openRow('Fav Seen Single');
    b = await btn();
    ok(b && b.text === 'Mark as new', `an already seen release should offer Mark as new (${JSON.stringify(b)})`);
    await close();
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
    ok(await rowNew('Fav New Album'), 'the New flag set from the sheet was not remembered after a reload');
    // an upcoming release has nothing to flag yet
    await page.evaluate("goTab('upcoming')"); await page.waitForTimeout(250);
    await page.evaluate(() => document.querySelector('#upcomingFeed .row-link').click());
    await page.waitForTimeout(350);
    ok((await btn()) === null && !!(await apple()), 'an upcoming release should show Apple Music only, with no New / seen button');
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'sheet') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Infinite scroll: Releases, Upcoming and the Artists list load the next batch as you near the bottom (no Show more button); without IntersectionObserver the button remains
  if (want('scroll')) {
    const ok = makeCheck('infinite scroll');
    const { context, page } = await openLayout(browser, 'default', 390, { height: 780 });
    await page.evaluate(async () => {
      const db = await new Promise(r => { const q = indexedDB.open('release-tracker', 3); q.onsuccess = () => r(q.result); });
      const t = db.transaction(['artists', 'releases'], 'readwrite');
      for (let a = 100; a < 170; a++) t.objectStore('artists').put({ artist_id: a, name: 'Extra Artist ' + a, url: 'https://a' });
      const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
      for (let i = 0; i < 150; i++) { const nm = 'Old Release ' + i; t.objectStore('releases').put({ collection_id: 5000 + i, artist_id: 1, artist_ids: [1], name: nm, primary_artist_credit: 'Alpha', credited_artist: 'Alpha',
        featured_artists: [], release_date: day(-(20 + i * 7)), artwork_url: '', url: 'https://c/' + i, track_count: 5, detected: 0, first_seen_at: 1, ...Classify.classify(nm, 'Alpha', 'Alpha', 1) }); }
      for (let i = 0; i < 60; i++) { const nm = 'Soon Release ' + i; t.objectStore('releases').put({ collection_id: 7000 + i, artist_id: 1, artist_ids: [1], name: nm, primary_artist_credit: 'Alpha', credited_artist: 'Alpha',
        featured_artists: [], release_date: day(20 + i), artwork_url: '', url: 'https://c/u' + i, track_count: 5, detected: 0, first_seen_at: 1, ...Classify.classify(nm, 'Alpha', 'Alpha', 1) }); }
      await new Promise(r => { t.oncomplete = r; }); await load();
    });
    const rows = sel => page.evaluate(s => document.querySelectorAll(s).length, sel);
    const buttons = sel => page.evaluate(s => [...document.querySelectorAll(s + ' button, ' + s + ' .btn')].filter(b => /Show more/.test(b.textContent)).length, sel);
    const bottom = async () => { await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(500); };
    // Releases
    ok(await rows('#feed .swipe') === 40 && await rows('#feed .more-sentinel') === 1 && await buttons('#feed') === 0, `Releases should start with 40 rows and a marker, no button (${await rows('#feed .swipe')} rows)`);
    await bottom();
    ok(await rows('#feed .swipe') === 80, `scrolling to the bottom should load one more batch (80 rows), not everything (${await rows('#feed .swipe')})`);
    for (let i = 0; i < 6 && await rows('#feed .more-sentinel'); i++) await bottom();
    ok(await rows('#feed .swipe') === 156 && await rows('#feed .more-sentinel') === 0, `all 156 releases should load and the marker go (${await rows('#feed .swipe')} rows)`);
    // a filter change starts over from the first batch
    await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(200);
    // Upcoming
    await page.evaluate("goTab('upcoming')"); await page.waitForTimeout(400);
    ok(await rows('#upcomingFeed .swipe, #upcomingFeed .row') === 40 && await rows('#upcomingFeed .more-sentinel') === 1 && await buttons('#upcomingFeed') === 0, `Upcoming should start with 40 rows and a marker (${await rows('#upcomingFeed .row')})`);
    for (let i = 0; i < 4 && await rows('#upcomingFeed .more-sentinel'); i++) await bottom();
    ok(await rows('#upcomingFeed .row') === 61 && await rows('#upcomingFeed .more-sentinel') === 0, `all 61 upcoming releases should load (${await rows('#upcomingFeed .row')})`);
    // Artists
    await page.evaluate("goTab('artists')"); await page.waitForTimeout(400);
    const lis = () => rows('#following li:not(.artist-group):not(.empty)');
    ok(await lis() === 30 && await rows('#moreArtists .more-sentinel') === 1 && await buttons('#moreArtists') === 0, `Artists should start with 30 entries and a marker (${await lis()})`);
    for (let i = 0; i < 4 && await rows('#moreArtists .more-sentinel'); i++) await bottom();
    ok(await lis() === 72 && await page.evaluate(() => document.querySelector('#moreArtists').hidden), `all 72 followed artists should load and the marker go (${await lis()})`);
    await context.close();
    // no IntersectionObserver: the Show more button comes back and works
    const old = await browser.newContext({ viewport: { width: 390, height: 780 }, reducedMotion: 'reduce' });
    await old.addInitScript(() => { delete window.IntersectionObserver; });
    await old.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());
    const p2 = await old.newPage(); await p2.goto(PAGE);
    await p2.waitForFunction(() => document.querySelector('#count') && document.querySelector('#count').textContent !== 'Loading…');
    await seed(p2);
    await p2.evaluate(async () => {
      const db = await new Promise(r => { const q = indexedDB.open('release-tracker', 3); q.onsuccess = () => r(q.result); });
      const t = db.transaction('releases', 'readwrite');
      for (let i = 0; i < 60; i++) { const nm = 'Old Release ' + i; t.objectStore('releases').put({ collection_id: 5000 + i, artist_id: 1, artist_ids: [1], name: nm, primary_artist_credit: 'Alpha', credited_artist: 'Alpha',
        featured_artists: [], release_date: '2020-01-' + String(1 + i % 28).padStart(2, '0'), artwork_url: '', url: 'https://c/' + i, track_count: 5, detected: 0, first_seen_at: 1, ...Classify.classify(nm, 'Alpha', 'Alpha', 1) }); }
      await new Promise(r => { t.oncomplete = r; }); await load();
    });
    ok(await p2.evaluate(() => typeof IntersectionObserver) === 'undefined', 'the test could not remove IntersectionObserver');
    ok(await p2.evaluate(() => document.querySelectorAll('#feed .swipe').length) === 40 && await p2.evaluate(() => [...document.querySelectorAll('#feed button')].filter(b => /^Show more/.test(b.textContent)).length) === 1, 'without IntersectionObserver the Show more button should come back');
    await p2.evaluate(() => [...document.querySelectorAll('#feed button')].find(b => /^Show more/.test(b.textContent)).click());
    ok(await p2.evaluate(() => document.querySelectorAll('#feed .swipe').length) === 66, 'the fallback Show more button did not load the rest');
    await old.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'scroll') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Last backup date in the Menu (Backups > Export): "No backup yet" until an export finishes, then the date; kept after a reload
  if (want('backup')) {
    const ok = makeCheck('last backup');
    const { context, page } = await openLayout(browser, 'default', 390, { height: 900 });
    await page.evaluate("goTab('menu')"); await page.waitForTimeout(300);
    const read = () => page.evaluate(() => ({ short: document.querySelector('#lastBackup').textContent, full: document.querySelector('#lastBackupFull').textContent,
      meta: null, vis: (() => { const r = document.querySelector('#lastBackup').getBoundingClientRect(), s = document.querySelector('[data-menu=export] summary').getBoundingClientRect(); return { inside: r.left >= s.left && r.right <= s.right + 0.5, w: r.width, h: r.height, sameLine: Math.abs((r.top + r.bottom) / 2 - (s.top + s.bottom) / 2) < 12 }; })() }));
    let v = await read();
    ok(v.short === 'No backup yet' && /not exported/.test(v.full), `before any export it should say so (${JSON.stringify(v.short)})`);
    ok(v.vis.inside && v.vis.sameLine && v.vis.h < 30, `the note does not sit on the Export row's line (${JSON.stringify(v.vis)})`);
    await page.evaluate(() => { document.querySelector('[data-menu=export]').open = false; });   // the date shows with the row closed too
    ok(await page.evaluate(() => document.querySelector('#lastBackup').getBoundingClientRect().width) > 40, 'the backup note is hidden when the Export row is closed');
    await page.evaluate(() => { document.querySelector('[data-menu=export]').open = true; });
    const dl = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    await page.click('#exportBtn'); const d = await dl; await page.waitForTimeout(400);
    v = await read();
    const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    ok(v.short === 'Last backup: ' + today, `after an export the date should be today (${today}), but it says "${v.short}"`);
    ok(/\(today\)\./.test(v.full), `the full line should say today (${v.full})`);
    ok(await page.evaluate(async () => Number(await DB.getMeta('last_export')) > Date.now() - 60000), 'the export time was not saved');
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6); await page.evaluate("goTab('menu')"); await page.waitForTimeout(300);
    ok((await read()).short === 'Last backup: ' + today, 'the last backup date was not remembered after a reload');
    // older dates: yesterday and last year
    for (const [ago, rx, label] of [[1, /\(yesterday\)\./, 'yesterday'], [3, /\(3 days ago\)\./, '3 days ago']]) {
      await page.evaluate(async n => { const t = new Date(); t.setDate(t.getDate() - n); await DB.setMeta('last_export', t.getTime()); await refreshLastBackup(); }, ago);
      ok(rx.test((await read()).full), `a backup ${label} should be described that way (${(await read()).full})`);
    }
    await page.evaluate(async () => { await DB.setMeta('last_export', new Date(2024, 4, 3, 15, 30).getTime()); await refreshLastBackup(); });
    ok((await read()).short === 'Last backup: May 3, 2024', `an older year should show the year (${(await read()).short})`);
    // restoring a backup leaves it alone
    await page.evaluate(async () => { await DB.restoreData({ artists: [], releases: [], meta: [{ key: 'last_export', value: '5' }] }); await refreshLastBackup(); });
    ok((await read()).short === 'Last backup: May 3, 2024', 'a restore changed the last backup date');
    if (process.env.SHOTS) await page.screenshot({ path: 'backup.png', clip: { x: 0, y: 0, width: 390, height: 900 } });
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'backup') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Tab bars for keyboard and VoiceOver: the main bar (Music / Artists / Menu) and the Releases / Upcoming / On this day bar behave the same way.
  // Each is one tab stop (the selected item), Left / Right / Home / End move to and open the neighbour (wrapping), the spoken labels carry the counts,
  // the count chips are hidden from screen readers, a focus ring shows for keyboard focus, and a floating bar does not slim down while it is in use.
  // (Run just this section with:  ONLY=tabkeys node Layout_test.js)
  if (want('tabkeys')) {
    const BARS = [
      { name: 'main', bar: '.tabs', item: '.tab', ids: ['#musicTab', '#artistsTab', '#menuTab'], views: ['tracker', 'artists', 'menu'] },
      { name: 'sub', bar: '#subTabs', item: '.subtab', ids: ['#releasesSub', '#upcomingSub', '#otdSub'], views: ['tracker', 'upcoming', 'otd'] },
    ];
    for (const [style, tabbar] of [['standard', 'attached'], ['standard', 'floating'], ['glass', 'floating']]) {
      const ok = makeCheck(`tab bar keys ${style}/${tabbar}`);
      const { context, page } = await openLayout(browser, 'default', 390, { style, height: 700 });
      await page.evaluate(b => { localStorage.setItem('artistTracker.tabBar', b); }, tabbar); await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6); await page.waitForTimeout(600);
      const items = (bar, item) => page.evaluate(([b, i]) => [...document.querySelectorAll(b + ' ' + i)].map(e => ({ tab: e.tabIndex, sel: e.getAttribute('aria-selected'),
        label: e.getAttribute('aria-label') || e.textContent.trim(), focus: document.activeElement === e })), [bar, item]);
      const view = () => page.evaluate(() => activeView);
      const press = async k => { await page.keyboard.press(k); await page.waitForTimeout(120); };
      // spoken labels: the seeded feed has 3 New releases, 1 announced release and nothing on this day
      let m = await items('.tabs', '.tab'), sb = await items('#subTabs', '.subtab');
      ok(m[0].label === 'Music, 3 new releases', `the Music tab is read as "${m[0].label}"`);
      ok(sb[0].label === 'Releases, 3 new' && sb[1].label === 'Upcoming, 1 announced' && sb[2].label === 'On this day', `the Releases / Upcoming bar is read as ${JSON.stringify(sb.map(x => x.label))}`);
      ok(await page.evaluate(() => ['#newCount', '#subNewCount', '#upCount', '#otdCount'].every(s => document.querySelector(s).getAttribute('aria-hidden') === 'true')), 'a count chip is not hidden from screen readers (its number would be read twice)');
      for (const B of BARS) {
        const tag = B.name + ' bar';
        let it = await items(B.bar, B.item);
        ok(it.filter(x => x.tab === 0).length === 1 && it[0].tab === 0 && it.slice(1).every(x => x.tab === -1), `${tag}: should be one tab stop, on the selected item (${JSON.stringify(it.map(x => x.tab))})`);
        ok(it.filter(x => x.sel === 'true').length === 1 && it[0].sel === 'true', `${tag}: exactly the first item should be selected to begin with`);
        await page.focus(B.ids[0]);
        // Right, Right, Right wraps; Left wraps the other way; End and Home jump
        const walk = [['ArrowRight', 1], ['ArrowRight', 2], ['ArrowRight', 0], ['ArrowLeft', 2], ['Home', 0], ['End', 2], ['Home', 0]];
        for (const [key, want] of walk) {
          await press(key); it = await items(B.bar, B.item);
          ok(it[want].focus && it[want].sel === 'true' && it[want].tab === 0 && it.every((x, i) => i === want || (x.tab === -1 && x.sel === 'false')), `${tag}: ${key} should select and focus item ${want + 1} (${JSON.stringify(it.map(x => [x.tab, x.sel, x.focus]))})`);
          ok(await view() === B.views[want], `${tag}: ${key} should open ${B.views[want]}, but the view is ${await view()}`);
        }
        // the focus ring is drawn for keyboard focus
        const ring = await page.evaluate(sel => { const c = getComputedStyle(document.querySelector(sel)); return { style: c.outlineStyle, width: parseFloat(c.outlineWidth) }; }, B.ids[0]);
        ok(ring.style === 'solid' && ring.width >= 2, `${tag}: no visible focus ring for keyboard focus (${JSON.stringify(ring)})`);
        // a key that is not an arrow does nothing, and the arrows do nothing when focus is elsewhere
        await press('ArrowDown'); ok(await view() === B.views[0], `${tag}: ArrowDown changed the view`);
      }
      // keyboard focus keeps a floating bar at full size while scrolling
      if (tabbar === 'floating') {
        await page.focus('#releasesSub'); await press('ArrowRight'); await press('ArrowLeft');   // focus is now a keyboard focus on Releases
        await page.evaluate(() => window.scrollTo(0, 700)); await page.waitForTimeout(250);
        ok(await page.evaluate(() => !document.querySelector('.tabs').classList.contains('compact')), 'the floating bar slimmed down while a keyboard focus ring was in it');
        await page.evaluate(() => document.activeElement.blur()); await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(100);
        await page.evaluate(() => window.scrollTo(0, 700)); await page.waitForTimeout(250);
        ok(await page.evaluate(() => document.querySelector('.tabs').classList.contains('compact')), 'without keyboard focus the bar should still slim down on scroll');
      }
      // on the artist profile no main tab is selected: the first one must stay reachable, and the sub bar is not reachable at all
      await page.evaluate(() => { window.scrollTo(0, 0); showProfile(1); }); await page.waitForTimeout(300);
      const prof = await items('.tabs', '.tab');
      ok(prof.filter(x => x.tab === 0).length === 1 && prof.every(x => x.sel === 'false'), `the profile page should leave exactly one main tab reachable (${JSON.stringify(prof.map(x => [x.tab, x.sel]))})`);
      ok(await page.evaluate(() => getComputedStyle(document.querySelector('#subTabs')).display === 'none'), 'the Releases / Upcoming bar should not be in the tab order on the profile page');
      await context.close();
      process.stdout.write('.');
    }
  }
  if (process.env.ONLY === 'tabkeys') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Backup reminder: a card that appears only when a backup is out of date (old export AND artists/favorites changed since), can be snoozed, and goes away after an export
  // (Run just this section with:  ONLY=nudge node Layout_test.js)
  if (want('nudge')) {
    const ok = makeCheck('backup reminder'), day = 864e5;
    const { context, page } = await openLayout(browser, 'default', 390, { height: 900 });
    const shown = () => page.evaluate(() => !document.querySelector('#backupNudge').hidden);
    const text = () => page.evaluate(() => document.querySelector('#backupNudgeText').textContent);
    const meta = k => page.evaluate(k => DB.getMeta(k), k);
    const setMeta = (k, v) => page.evaluate(([k, v]) => DB.setMeta(k, v), [k, v]);
    const refresh = () => page.evaluate(() => refreshBackupNudge());
    await refresh();   // the very first time only starts the clock
    ok(!(await shown()) && Number(await meta('first_run')) > Date.now() - 60000, 'the reminder showed on the first day, or the clock did not start');
    await setMeta('first_run', Date.now() - 3 * day); await refresh();
    ok(!(await shown()), 'never exported, but only 3 days of use: it is too early to ask');
    await setMeta('first_run', Date.now() - 8 * day); await refresh();
    ok(await shown() && /haven't exported/.test(await text()), `after a week without any export the reminder should show (${await text()})`);
    ok(await page.evaluate(() => { const r = document.querySelector('#backupNudge').getBoundingClientRect(); return r.width > 200 && r.height > 40; }), 'the reminder is drawn with no size');
    await page.evaluate("goTab('artists')"); ok(await shown(), 'the reminder should also show on the Artists tab');
    await page.evaluate("goTab('menu')"); ok(!(await shown()), 'the reminder should not show on the Menu (the Export row is right there)');
    await page.evaluate("goTab('tracker')"); ok(await shown(), 'the reminder did not come back with the Releases view');
    // Remind me later
    await page.click('#backupNudgeLater'); await page.waitForTimeout(150);
    ok(!(await shown()) && Number(await meta('backup_snooze')) > Date.now() + 6 * day, 'Remind me later should hide it for about a week');
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6); await page.waitForTimeout(1000);
    ok(!(await shown()), 'the snooze was not remembered after a reload');
    await setMeta('backup_snooze', 0); await refresh();
    ok(await shown(), 'the reminder should come back once the snooze is over');
    // Export from the reminder
    const dl = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    await page.click('#backupNudgeExport'); await dl; await page.waitForTimeout(600);
    ok(!(await shown()), 'the reminder is still showing after an export');
    ok(Number(await meta('last_export')) > Date.now() - 60000 && !!(await meta('export_sig')), 'an export should record the time and what the data looked like');
    // old export, nothing changed: no reminder. Then a change: reminder with the age.
    await setMeta('last_export', Date.now() - 40 * day); await refresh();
    ok(!(await shown()), 'a 40 day old backup of unchanged data should not nag');
    await page.evaluate(() => toggleFavorite(2)); await page.waitForTimeout(900);
    ok(await shown() && /40 days ago/.test(await text()), `a changed favorite after an old backup should show the reminder (${await text()})`);
    // a change after a RECENT backup: no reminder
    await setMeta('last_export', Date.now() - 10 * day); await refresh();
    ok(!(await shown()), 'a 10 day old backup is recent enough, changes or not');
    // no artists: nothing to protect
    await page.evaluate(() => { artists = []; artistsChanged(); }); await setMeta('last_export', Date.now() - 90 * day); await refresh();
    ok(!(await shown()), 'with no followed artists there is nothing to back up');
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'nudge') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Share a release link from the detail sheet: navigator.share where it exists, copying the link where it does not
  // (Run just this section with:  ONLY=share node Layout_test.js)
  if (want('share')) {
    const ok = makeCheck('share');
    const { context, page } = await openLayout(browser, 'default', 390);
    const open = async title => { await page.evaluate(t => [...document.querySelectorAll('#feed .swipe')].find(w => w.textContent.includes(t)).querySelector('.row-link').click(), title); await page.waitForTimeout(350); };
    const close = async () => { await page.click('#sheetClose'); await page.waitForTimeout(250); };
    const state = () => page.evaluate(() => { const e = document.querySelector('#sheetShare'); if (!e) return { hidden: true };
      return { hidden: false, text: document.querySelector('#sheetShareText').textContent, label: e.getAttribute('aria-label'), box: (r => ({ w: r.width, h: r.height }))(e.getBoundingClientRect()) }; });
    const stub = (shareImpl) => page.evaluate(impl => { window.__shared = []; window.__copied = [];
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.__copied.push(t); } }, configurable: true });
      Object.defineProperty(navigator, 'canShare', { value: impl === 'none' ? undefined : () => true, configurable: true });
      Object.defineProperty(navigator, 'share', { configurable: true, value: impl === 'none' ? undefined : async d => {
        if (impl === 'abort') throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
        if (impl === 'fail') throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
        window.__shared.push(d); } }); }, shareImpl);
    const got = () => page.evaluate(() => ({ shared: window.__shared, copied: window.__copied }));
    // Web Share available
    await stub('ok'); await open('Fav New Album');
    let s = await state();
    ok(!s.hidden && s.text === 'Share' && /Fav New Album/.test(s.label), `the Share button should show with a Web Share browser: ${JSON.stringify(s)}`);
    ok(s.box.h >= 44 && s.box.w >= 100, `the Share button is cramped: ${JSON.stringify(s.box)}`);
    await page.click('#sheetShare'); await page.waitForTimeout(150);
    let g = await got();
    ok(JSON.stringify(g.shared) === JSON.stringify([{ title: 'Fav New Album', text: 'Fav New Album by Alpha', url: 'https://c/11' }]) && !g.copied.length, `navigator.share got ${JSON.stringify(g)}`);
    await close();
    // cancelled: nothing else happens
    await stub('abort'); await open('Fav New Album'); await page.click('#sheetShare'); await page.waitForTimeout(150);
    g = await got(); s = await state();
    ok(!g.copied.length && s.text === 'Share', `a cancelled share should do nothing (${JSON.stringify(g)}, "${s.text}")`);
    await close();
    // any other failure falls back to copying, says so, and goes back to Share
    await stub('fail'); await open('Fav New Album'); await page.click('#sheetShare'); await page.waitForTimeout(150);
    g = await got(); s = await state();
    ok(g.copied.length === 1 && g.copied[0] === 'https://c/11' && s.text === 'Link copied', `a failed share should copy the link (${JSON.stringify(g)}, "${s.text}")`);
    await page.waitForTimeout(2500); s = await state();
    ok(s.text === 'Share', `the button should go back to Share (it says "${s.text}")`);
    await close();
    // no Web Share at all: the same button copies
    await stub('none'); await open('Fav New Album'); s = await state();
    ok(s.text === 'Copy link', `without Web Share the button should say Copy link ("${s.text}")`);
    await page.click('#sheetShare'); await page.waitForTimeout(150);
    g = await got(); s = await state();
    ok(g.copied[0] === 'https://c/11' && s.text === 'Link copied', `Copy link should copy the link (${JSON.stringify(g)}, "${s.text}")`);
    await close();
    // an upcoming release can be shared too; one without a link cannot
    await stub('ok'); await page.evaluate("goTab('upcoming')"); await page.waitForTimeout(250);
    await page.evaluate(() => document.querySelector('#upcomingFeed .row-link').click()); await page.waitForTimeout(350);
    ok(!(await state()).hidden, 'an announced release should be shareable');
    await close();
    await page.evaluate("goTab('tracker')"); await page.waitForTimeout(250);
    await page.evaluate(() => { releases.find(r => r.collection_id === 14).url = null; });
    await open('Plain Seen Live');
    ok((await state()).hidden, 'a release with no link should have no Share button');
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'share') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- The strip behind the status bar / Dynamic Island follows a theme switched while the app is open (it used to keep the startup theme).
  // Headless Chromium repaints correctly either way, so this guards the logic (the page's own strip layer, <html>, and the theme-color tags), not iOS's painting.
  // (Run just this section with:  ONLY=topswitch node Layout_test.js)
  if (want('topswitch')) {
    for (const style of STYLES) {
      const ok = makeCheck('top strip follows theme ' + style);
      const { context, page } = await openLayout(browser, 'default', 390, { style, scheme: 'light' });
      await page.evaluate(() => localStorage.setItem('artistTracker.holidayPreview', '1')); await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
      const cdp = await context.newCDPSession(page);
      try { await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59 } }); } catch (e) { await context.close(); break; }
      await page.evaluate(() => { document.querySelector('.wrap').style.visibility = 'hidden'; });
      const pixel = async () => {
        await page.waitForTimeout(250);
        const shot = (await page.screenshot({ clip: { x: 0, y: 0, width: 390, height: 120 } })).toString('base64');
        return page.evaluate(async b64 => { const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
          const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
          return [...g.getImageData(40, 30, 1, 1).data].slice(0, 3); }, shot);
      };
      const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const tags = () => page.evaluate(() => [...document.querySelectorAll('meta[name="theme-color"]')].map(m => [m.content, m.media || '']));
      for (const mode of ['dark', 'holiday', 'light', 'system', 'holiday', 'dark', 'light']) {
        await page.evaluate(m => document.querySelector('[data-theme-opt="' + m + '"]').click(), mode);
        const px = await pixel(), tg = await tags();
        const want = mode === 'system' ? 'light' : mode;   // the emulated device is light
        if (want === 'dark') ok(lum(px) < 90, `${mode}: the strip is rgb ${px}, not dark`);
        if (want === 'light') ok(lum(px) > 170, `${mode}: the strip is rgb ${px}, not light`);
        if (want === 'holiday') ok(lum(px) > 130 && px[0] - px[1] > 20, `holiday: the strip is rgb ${px}, not the warm red-tinted holiday color`);
        const inline = await page.evaluate(() => ({ root: document.documentElement.style.backgroundColor, fill: document.querySelector('#topFill').style.backgroundColor,
          css: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() }));
        ok(await page.evaluate(() => !document.documentElement.dataset.stripWake && !document.querySelector('#topFill').style.backgroundColor.includes('0.99')), `${mode}: the strip refresh did not finish (wake flag or the 99% color is still there)`);
        ok(inline.root && inline.root === inline.fill, `${mode}: <html> and the strip layer disagree (${inline.root} / ${inline.fill})`);
        const hex = n => '#' + n.match(/\d+/g).slice(0, 3).map(v => (+v).toString(16).padStart(2, '0')).join('');
        ok(hex(inline.fill).toLowerCase() === inline.css.toLowerCase(), `${mode}: the strip layer is ${inline.fill}, the page color is ${inline.css}`);
        if (mode === 'system') ok(tg.length === 2 && tg.every(x => x[1]), `system: expected one theme-color tag per device mode, got ${JSON.stringify(tg)}`);
        else ok(tg.length === 1 && !tg[0][1] && tg[0][0] === ({ dark: '#0F1218', light: '#ECEFF3', holiday: '#F1EADF' })[mode], `${mode}: theme-color tags are ${JSON.stringify(tg)}`);
      }
      // the device flips light / dark while the theme is System: the strip follows without a reload
      await page.evaluate(() => document.querySelector('[data-theme-opt="system"]').click()); await page.emulateMedia({ colorScheme: 'dark' });
      ok(lum(await pixel()) < 90, 'with System, the strip did not follow the device to dark');
      await page.emulateMedia({ colorScheme: 'light' });
      ok(lum(await pixel()) > 170, 'with System, the strip did not follow the device back to light');
      await context.close();
      process.stdout.write('.');
    }
  }
  if (process.env.ONLY === 'topswitch') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- iPhone: a change of look (light / dark / holiday) reloads the page, because iOS only repaints the strip behind the status bar / Dynamic Island at load.
  // Chromium is not iOS, so the reload is switched on by a flag; this checks the reload happens exactly when the look changes, and that you land where you were.
  // (Run just this section with:  ONLY=lookreload node Layout_test.js)
  if (want('lookreload')) {
    const ok = makeCheck('look reload');
    const { context, page } = await openLayout(browser, 'default', 390, { height: 500, scheme: 'light' });
    await page.evaluate(() => localStorage.setItem('artistTracker.reloadOnLook', '1')); await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
    let loads = 0; page.on('load', () => { loads++; });
    const readyAgain = () => page.waitForFunction(() => document.querySelector('#count') && document.querySelector('#count').textContent !== 'Loading…' && typeof activeView !== 'undefined');
    await page.evaluate("goTab('menu')"); await page.waitForTimeout(300);
    await page.evaluate(() => { document.querySelector('#scroller').scrollTop = 150; }); await page.waitForTimeout(200);
    const where = () => page.evaluate(() => ({ view: activeView, y: Math.round(document.querySelector('#scroller').scrollTop), theme: document.documentElement.dataset.theme || '', key: sessionStorage.getItem('artistTracker.restore') }));
    const pick = async mode => { await page.evaluate(m => document.querySelector('[data-theme-opt="' + m + '"]').click(), mode); };
    // light -> dark: a new look, so the page reloads and returns to the Menu at the same place
    await pick('dark'); await page.waitForEvent('load', { timeout: 5000 }).catch(() => {}); await readyAgain(); await page.waitForTimeout(400);
    let w = await where();
    ok(loads === 1 && w.theme === 'dark', `switching to dark should reload once and apply dark (loads ${loads}, theme "${w.theme}")`);
    ok(w.view === 'menu' && w.y >= 100 && w.y <= 200, `after the reload you should be on the Menu at the same place (${JSON.stringify(w)})`);
    ok(w.key === null, 'the restore note should be used up');
    // dark -> holiday needs the preview flag; dark -> system on a light device is a change too
    await pick('system'); await page.waitForEvent('load', { timeout: 5000 }).catch(() => {}); await readyAgain(); await page.waitForTimeout(400);
    w = await where(); ok(loads === 2 && w.theme === '', `System on a light device is a new look after dark: one more reload (loads ${loads}, theme "${w.theme}")`);
    // light -> System on a light device: same look, so nothing reloads
    await pick('light'); await page.waitForEvent('load', { timeout: 800 }).catch(() => {});
    ok(loads === 2, `System and Light look the same on a light device: switching between them should not reload (loads ${loads})`);
    await pick('system'); await page.waitForTimeout(900);
    ok(loads === 2, `still no reload for the same look (loads ${loads})`);
    // with the flag off (every other browser) nothing reloads
    await page.evaluate(() => localStorage.setItem('artistTracker.reloadOnLook', '0')); 
    await pick('dark'); await page.waitForTimeout(900);
    ok(loads === 2 && (await where()).theme === 'dark', `without the flag the theme should change in place (loads ${loads})`);
    // an iPhone with no flag set no longer reloads: the strip is refreshed in place
    await page.evaluate(() => { localStorage.removeItem('artistTracker.reloadOnLook'); Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', configurable: true }); });
    ok(await page.evaluate(() => lookReloadWanted()) === false, 'an iPhone still reloads on a look change without being asked to');
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'lookreload') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Top strip test (Menu): Diagnose reports which box WebKit would pick at the top edge; Handover / Auto handover keep an invisible strip there and replace it when the theme changes
  // (Run just this section with:  ONLY=topdiag node Layout_test.js)
  if (want('topdiag')) {
    for (const style of STYLES) {
      const ok = makeCheck('top strip diagnose ' + style);
      const { context, page } = await openLayout(browser, 'default', 390, { style, scheme: 'light' });
      const cdp = await context.newCDPSession(page);
      try { await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59 } }); } catch (e) { await context.close(); break; }
      await page.waitForTimeout(300);
      const diag = () => page.evaluate(() => { const r = diagnoseTopEdge(); return { candidate: r.candidate, verdict: r.verdict, text: r.lines.join(' | ') }; });
      let d = await diag();
      ok(/body::after/.test(d.candidate), `without the strip the page's own scrim should be the candidate: ${d.text}`);
      ok(style === 'glass' ? d.verdict === 'falls back' : d.verdict === 'qualifies', `the scrim's verdict in ${style} should be ${style === 'glass' ? 'falls back (backdrop-filter)' : 'qualifies'}, was ${d.verdict}: ${d.text}`);
      await page.evaluate("goTab('menu')"); await page.waitForTimeout(250);
      ok(await page.evaluate(() => document.querySelectorAll('.top-hand').length) === 0, 'a handover strip exists before the test is switched on');
      await page.click('#stripDiag'); await page.waitForTimeout(100);
      ok(/candidate/.test(await page.evaluate(() => document.querySelector('#stripTryNote').textContent)), 'the Diagnose button did not write a report');
      // one-shot handover
      await page.click('[data-strip-try=handover]'); await page.waitForTimeout(100);
      ok(await page.evaluate(() => document.querySelectorAll('.top-hand').length) === 1, 'Handover did not add one strip');
      d = await diag();
      ok(/top-hand/.test(d.candidate) && d.verdict === 'qualifies', `with the strip, it should be the candidate and qualify: ${d.text}`);
      ok(await page.evaluate(() => { const s = getComputedStyle(document.querySelector('.top-hand')); return s.position === 'fixed' && parseFloat(s.height) > 10 && (s.backgroundClip === 'text' || s.webkitBackgroundClip === 'text') && s.pointerEvents === 'none'; }), 'the strip is not a fixed, taller than 10px, invisible, click-through box');
      ok(await page.evaluate(() => { const r = document.querySelector('.top-hand').getBoundingClientRect(); return r.top === 0 && r.width === innerWidth; }), 'the strip is not full width at the very top');
      // auto: a theme change replaces the strip with a new one in the new color
      await page.click('[data-strip-auto-opt=on]'); await page.waitForTimeout(100);
      const gen = () => page.evaluate(() => { const s = [...document.querySelectorAll('.top-hand')]; return { n: s.length, gen: s.map(x => x.dataset.gen).join(), color: s[s.length - 1] && s[s.length - 1].style.backgroundColor }; });
      const g0 = await gen();
      await page.evaluate(() => document.querySelector('[data-theme-opt=dark]').click()); await page.waitForTimeout(600);
      const g1 = await gen();
      const wantColor = await page.evaluate(() => { const p = document.createElement('i'); p.style.color = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); document.body.append(p); const c = getComputedStyle(p).color; p.remove(); return c; });
      ok(g1.n === 1 && g1.gen !== g0.gen && g1.color === wantColor, `a theme change should leave one new strip in the new color (${JSON.stringify(g0)} -> ${JSON.stringify(g1)}, want ${wantColor})`);
      await page.evaluate(() => document.querySelector('[data-theme-opt=light]').click()); await page.waitForTimeout(600);
      const g2 = await gen(); ok(g2.n === 1 && g2.gen !== g1.gen, `the second theme change did not replace the strip (${JSON.stringify(g2)})`);
      ok(await page.evaluate(() => localStorage.getItem('artistTracker.stripHandover')) === 'on', 'Auto was not remembered');
      await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
      ok(await page.evaluate(() => document.querySelectorAll('.top-hand').length) === 1, 'with Auto on, the strip should be there from the start');
      await page.evaluate("goTab('menu')"); await page.click('[data-strip-auto-opt=off]'); await page.waitForTimeout(100);
      ok(await page.evaluate(() => document.querySelectorAll('.top-hand').length) === 0 && await page.evaluate(() => localStorage.getItem('artistTracker.stripHandover')) === null, 'turning Auto off left a strip or the setting behind');
      await context.close();
      process.stdout.write('.');
    }
  }
  if (process.env.ONLY === 'topdiag') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Card outlines (Menu > Card outlines): off by default; on = gold outline for favorite artists' releases, accent outline for New ones; the cards do not change size
  // (Run just this section with:  ONLY=outlines node Layout_test.js)
  if (want('outlines')) {
    for (const style of STYLES) {
      const ok = makeCheck('card outlines ' + style);
      const { context, page } = await openLayout(browser, 'default', 390, { style });
      const info = () => page.evaluate(() => {
        const out = {}, gold = getComputedStyle(document.querySelector('.flag-star')).backgroundColor, accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
        const probe = document.createElement('i'); probe.style.color = accent; document.body.append(probe); const acc = getComputedStyle(probe).color; probe.remove();
        for (const w of document.querySelectorAll('#feed .swipe')) { const r = w.querySelector('.row'), a = getComputedStyle(r, '::after'), b = getComputedStyle(r, '::before');
          out[w.querySelector('.title-text').textContent] = { ring: a.content !== 'none' && a.content !== 'normal', color: a.borderTopColor, inner: b.content !== 'none' && b.content !== 'normal', tint: getComputedStyle(r).backgroundImage !== 'none', h: Math.round(r.getBoundingClientRect().height) }; }
        return { out, gold, acc };
      });
      await page.waitForTimeout(800);   // let the page settle (fonts, first layout) before measuring
      let v = await info();
      ok(Object.values(v.out).every(x => !x.ring), 'the outlines are showing although the setting is off');
      ok(Object.values(v.out).every(x => !x.tint), 'a New tint is showing although the setting is off');
      const heights = JSON.stringify(Object.values(v.out).map(x => x.h));
      await page.evaluate("goTab('menu')"); await page.waitForTimeout(250);
      ok(await page.evaluate(() => document.querySelector('[data-outline-opt=off]').getAttribute('aria-pressed')) === 'true', 'Off should be selected to begin with');
      await page.click('[data-outline-opt=on]');
      await page.evaluate("goTab('tracker')"); await page.waitForTimeout(250);
      v = await info();
      const all = v.out, o = new Proxy({}, { get: (_, k) => Object.entries(all).find(([t]) => t.startsWith(k))[1] }), same = (a, b) => a.replace(/\s/g, '') === b.replace(/\s/g, '');
      ok(o['Fav New Album'].ring && same(o['Fav New Album'].color, v.gold) && !o['Fav New Album'].inner && o['Fav New Album'].tint, `a favorite New release should be one gold ring over an accent tint: ${JSON.stringify(o['Fav New Album'])} (gold ${v.gold}, accent ${v.acc})`);
      ok(o['Fav Seen Single'].ring && same(o['Fav Seen Single'].color, v.gold) && !o['Fav Seen Single'].inner && !o['Fav Seen Single'].tint, `a favorite release should be gold: ${JSON.stringify(o['Fav Seen Single'])}`);
      ok(o['Plain New EP'].ring && same(o['Plain New EP'].color, v.acc) && o['Plain New EP'].tint, `a New release should have the accent outline: ${JSON.stringify(o['Plain New EP'])} (accent ${v.acc})`);
      ok(!o['Plain Seen Live'].ring && !o['Plain Seen Live'].tint, 'a plain seen release should have no outline or tint');
      ok(JSON.stringify(Object.values(all).map(x => x.h)) === heights, `the outlines changed the size of the cards (${heights} -> ${JSON.stringify(Object.values(all).map(x => x.h))})`);
      await page.evaluate("goTab('upcoming')"); await page.waitForTimeout(250);
      ok(await page.evaluate(() => { const a = getComputedStyle(document.querySelector('#upcomingFeed .row'), '::after'); return a.content !== 'none' && a.content !== 'normal'; }), 'a favorite upcoming release has no outline');
      await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
      ok(await page.evaluate(() => document.documentElement.dataset.outlines) === 'on', 'the setting was not remembered after a reload');
      await page.evaluate("goTab('menu')"); await page.click('[data-outline-opt=off]');
      await page.evaluate("goTab('tracker')"); await page.waitForTimeout(250);
      ok(Object.values((await info()).out).every(x => !x.ring) && await page.evaluate(() => !document.documentElement.dataset.outlines && localStorage.getItem('artistTracker.outlines') === null), 'turning the outlines off left something behind');
      await context.close();
      process.stdout.write('.');
    }
  }
  if (process.env.ONLY === 'outlines') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  // ---- Desktop mode: a wide screen with a mouse gets a left sidebar instead of the bottom bars, several columns of releases, and a drawer for the release details.
  // (Run just this section with:  ONLY=desktop node Layout_test.js)
  if (want('desktop')) {
    for (const [style, width, minCols] of [['standard', 1280, 2], ['glass', 1280, 2], ['standard', 1600, 3]]) {
      const ok = makeCheck(`desktop ${style}@${width}`);
      const { context, page } = await openLayout(browser, 'default', width, { style, height: 800 });
      const box = sel => page.evaluate(s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom }; }, sel);
      ok(await page.evaluate(() => document.documentElement.dataset.desktop === '1' && document.documentElement.dataset.tabbar === 'attached'), 'desktop mode is not on');
      const dock = await box('#dock'), m = await box('#musicTab'), a = await box('#artistsTab'), mn = await box('#menuTab'), wrap = await box('.wrap');
      ok(dock.x === 0 && dock.w >= 200 && dock.w <= 260 && Math.abs(dock.h - 800) <= 1, `the sidebar is ${Math.round(dock.w)}x${Math.round(dock.h)} at x ${dock.x}`);
      ok(Math.abs(m.x - a.x) <= 1 && Math.abs(a.x - mn.x) <= 1 && m.y < a.y && a.y < mn.y, 'the main tabs are not stacked in a column');
      ok(m.r <= dock.r + 0.5 && m.h >= 40, `a sidebar tab is ${Math.round(m.w)}x${Math.round(m.h)}`);
      ok(await page.evaluate(() => [...document.querySelectorAll('.tab .tl')].every(e => getComputedStyle(e).opacity === '1' && e.getBoundingClientRect().height > 8)), 'a sidebar tab has no visible label');
      const first = await page.evaluate(() => document.querySelector('#feed .row').getBoundingClientRect().x);
      ok(first >= dock.r, `content starts at ${Math.round(first)}px, under the sidebar (${Math.round(dock.r)}px)`);
      ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'the page scrolls sideways');
      const cols = await page.evaluate(() => new Set([...document.querySelectorAll('#feed .row')].map(r => Math.round(r.getBoundingClientRect().x))).size);
      ok(cols >= minCols, `the feed has ${cols} columns, expected at least ${minCols}`);
      ok(await page.evaluate(() => ['#tabPill', '#subPill'].every(s => getComputedStyle(document.querySelector(s)).display === 'none')), 'a sliding pill is showing in the sidebar');
      ok(await page.evaluate(() => { const t = document.querySelector('.tabs').getBoundingClientRect(); return t.bottom < innerHeight - 150; }), 'the tab bar is still at the bottom of the screen');
      const sub = await box('#subTabs'), rel = await box('#releasesSub'), up = await box('#upcomingSub');
      ok(sub && sub.x < dock.w / 2 && rel.y < up.y && Math.abs(rel.x - up.x) <= 1 && sub.y > mn.b, 'the Releases / Upcoming list is not a column under the main tabs');
      ok(await page.evaluate(() => getComputedStyle(document.querySelector('#musicTab')).backgroundColor !== 'rgba(0, 0, 0, 0)'), 'the active tab has no highlight');
      // navigation by click
      await page.click('#upcomingSub'); await page.waitForTimeout(250);
      ok(await page.evaluate(() => activeView) === 'upcoming', 'Upcoming did not open from the sidebar');
      await page.click('#artistsTab'); await page.waitForTimeout(250);
      ok(await page.evaluate(() => activeView) === 'artists' && await page.evaluate(() => getComputedStyle(document.querySelector('#subTabs')).display === 'none'), 'Artists did not open, or the sections list stayed');
      await page.click('#menuTab'); await page.waitForTimeout(250);
      const cards = await page.evaluate(() => new Set([...document.querySelectorAll('#menuPanel .menu-section')].map(e => Math.round(e.getBoundingClientRect().x))).size);
      ok(cards === 2, `Menu should have two columns (${cards})`);
      ok(await page.evaluate(() => document.querySelector('#tabBarRow').getBoundingClientRect().height === 0), 'the Tab bar setting is shown, but there is no bottom bar to set');
      await page.click('#musicTab'); await page.waitForTimeout(250);
      ok(await page.evaluate(() => activeView) === 'upcoming' || await page.evaluate(() => activeView) === 'tracker', 'Music did not come back');
      await page.click('#releasesSub'); await page.waitForTimeout(250);
      // the drawer
      await page.evaluate(() => document.querySelector('#feed .row-link').click()); await page.waitForTimeout(500);
      const sh = await box('#sheet');
      ok(Math.abs(sh.r - width) <= 1 && sh.w <= 481 && sh.w >= 400 && Math.abs(sh.h - 800) <= 1, `the release sheet is ${Math.round(sh.w)}x${Math.round(sh.h)} ending at ${Math.round(sh.r)}, not a right-hand drawer`);
      ok(await page.evaluate(() => getComputedStyle(document.querySelector('.sheet-grab')).display === 'none'), 'the drag handle shows on desktop');
      await page.mouse.click(dock.r + 100, 400); await page.waitForTimeout(600);
      ok(await page.evaluate(() => document.querySelector('#sheetBack').hidden), 'clicking outside the drawer did not close it');
      await page.evaluate(() => document.querySelector('#feed .row-link').click()); await page.waitForTimeout(500);
      await page.keyboard.press('Escape'); await page.waitForTimeout(600);
      ok(await page.evaluate(() => document.querySelector('#sheetBack').hidden), 'Escape did not close the drawer');
      if (style === 'standard' && width === 1280) {
        // hover button on a card
        const card = page.locator('#feed .swipe', { hasText: 'Plain New EP' }).locator('.row');
        const act = () => page.evaluate(() => { const w = [...document.querySelectorAll('#feed .swipe')].find(w => w.textContent.includes('Plain New EP')), b = w.querySelector('.row-act'), r = b.getBoundingClientRect(), c = w.querySelector('.row').getBoundingClientRect();
          return { text: b.textContent, op: getComputedStyle(b).opacity, inside: r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom }; });
        const newCount = () => page.evaluate(() => document.querySelector('#newCount').textContent);
        let v = await act();
        ok(v.op === '0', `the card button should be hidden until the mouse is over the card (opacity ${v.op})`);
        await card.hover(); await page.waitForTimeout(300); v = await act();
        ok(v.op === '1' && v.inside && v.text === 'Mark as seen', `hovering a New card should show "Mark as seen" inside it: ${JSON.stringify(v)}`);
        const n0 = await newCount();
        await page.locator('#feed .swipe', { hasText: 'Plain New EP' }).locator('.row-act').click(); await page.waitForTimeout(300);
        ok(await newCount() === String(Number(n0) - 1) && !(await page.evaluate(() => document.querySelector('#sheetBack').hidden === false)), `the card button did not mark the release seen without opening it (${n0} -> ${await newCount()})`);
        ok(/Marked as seen/.test(await page.evaluate(() => document.querySelector('#toast').textContent)), 'no Undo toast after the card button');
        await page.click('#toast .btn'); await page.waitForTimeout(300);
        ok(await newCount() === n0, 'Undo did not bring the New flag back');
        // a mouse drag does not swipe
        const rb = await box('#feed .swipe .row');
        await page.mouse.move(rb.x + 150, rb.y + 30); await page.mouse.down(); await page.mouse.move(rb.x + 260, rb.y + 30, { steps: 6 });
        ok(await page.evaluate(() => !document.querySelector('#feed .swiping')), 'a mouse drag swiped a card');
        await page.mouse.up(); await page.waitForTimeout(300);
        if (!(await page.evaluate(() => document.querySelector('#sheetBack').hidden))) { await page.keyboard.press('Escape'); await page.waitForTimeout(500); }
        ok(await newCount() === n0, 'a mouse drag changed the New flags');
        // Filters popover
        const row0 = await box('#feed .row');
        await page.click('#filterBtn'); await page.waitForTimeout(350);
        const fb = await box('#filterBtn'), fp = await box('#filterPanel'), row1 = await box('#feed .row');
        ok(fp.w > 300 && fp.w <= 560 && fp.y >= fb.b && Math.abs(fp.x - fb.x) <= 2, `the filter panel is not a popover under the button: ${JSON.stringify([fb, fp])}`);
        ok(Math.abs(row1.y - row0.y) <= 1, `the open filter panel pushed the list down by ${Math.round(row1.y - row0.y)}px`);
        await page.click('#count'); await page.waitForTimeout(150);
        ok(await page.evaluate(() => document.querySelector('#filterPanel').hidden), 'clicking outside did not close the filter panel');
        await page.click('#filterBtn'); await page.waitForTimeout(250);
        ok(!(await page.evaluate(() => document.querySelector('#filterPanel').hidden)), 'the Filters button did not reopen the panel');
        await page.keyboard.press('Escape'); await page.waitForTimeout(150);
        ok(await page.evaluate(() => document.querySelector('#filterPanel').hidden), 'Escape did not close the filter panel');
        // keyboard shortcuts
        const view = () => page.evaluate(() => activeView);
        await page.evaluate(() => document.activeElement && document.activeElement.blur());
        await page.keyboard.press('3'); await page.waitForTimeout(200); ok(await view() === 'menu', `3 should open Menu (${await view()})`);
        await page.keyboard.press('2'); await page.waitForTimeout(200); ok(await view() === 'artists', `2 should open Artists (${await view()})`);
        await page.keyboard.press('1'); await page.waitForTimeout(200); ok(await view() === 'tracker', `1 should open Music (${await view()})`);
        await page.evaluate(() => document.activeElement && document.activeElement.blur());
        await page.keyboard.press('/'); await page.waitForTimeout(250);
        ok(await view() === 'artists' && await page.evaluate(() => document.activeElement.id) === 'q', '/ should open Artists and focus the search box');
        await page.keyboard.type('3'); await page.waitForTimeout(150);
        ok(await view() === 'artists' && await page.evaluate(() => document.querySelector('#q').value) === '3', 'typing a number in the search box switched tabs');
        ok(await page.evaluate(() => { const h = document.querySelector('.side-hint').getBoundingClientRect(), d = document.querySelector('#dock').getBoundingClientRect(); return h.height > 40 && h.bottom <= d.bottom + 1; }), 'the shortcut hint is not at the bottom of the sidebar');
      }
      await context.close();
      process.stdout.write('.');
    }
    { const ok = makeCheck('desktop off below 1024');
      const { context, page } = await openLayout(browser, 'default', 1000);
      ok(await page.evaluate(() => !document.documentElement.dataset.desktop), 'desktop mode turned on at 1000px');
      ok(await page.evaluate(() => document.querySelector('.tabs').getBoundingClientRect().bottom > innerHeight - 40), 'the bottom bar is gone at 1000px');
      await context.close(); process.stdout.write('.'); }
  }
  if (process.env.ONLY === 'desktop') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }
  for (const style of process.env.ONLY ? [] : STYLES) for (const layout of LAYOUTS) for (const width of WIDTHS) {
    const label = `${style} ${layout}@${width}px`;
    const { context, page } = await openLayout(browser, layout, width, { style });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    checkRows(label, layout, await page.evaluate(MEASURE), { feed: true });
    await page.evaluate("goTab('upcoming')");
    await page.waitForFunction(() => document.querySelectorAll('#upcomingFeed .row').length >= 1);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    checkRows(label + ' upcoming', layout, await page.evaluate(MEASURE), { feed: false });
    await context.close();
    process.stdout.write('.');
  }

  // ---- behavior: Mark all seen can be undone (phone, Default layout)
  if (want('seen')) {
    const { context, page } = await openLayout(browser, 'default', 390);
    const ok = makeCheck('mark all seen');
    const newCount = () => page.evaluate(() => document.querySelectorAll('#feed .badge.new').length);
    const before = await newCount();
    ok(before === 3, `expected 3 New releases to start, found ${before}`);
    const markBtn = () => page.evaluate(() => { const b = document.querySelector('#markSeenBtn'), r = b.getBoundingClientRect(); return { shown: getComputedStyle(b).display !== 'none' && r.width > 0, filterW: document.querySelector('#filterBtn').getBoundingClientRect().width }; });
    let mb = await markBtn();
    ok(mb.shown, 'Mark all seen should show while releases are New');
    const halfW = mb.filterW;
    await page.click('#markSeenBtn');
    await page.waitForFunction(() => document.querySelectorAll('#feed .badge.new').length === 0);
    mb = await markBtn();
    ok(!mb.shown, 'Mark all seen is still showing with no New releases');
    ok(Math.abs(mb.filterW - halfW) <= 1 && mb.filterW < 240, `Filters should stay half the row once Mark all seen is gone (${Math.round(halfW)}px -> ${Math.round(mb.filterW)}px)`);
    const toast = await page.evaluate(() => document.querySelector('#toast').textContent);
    ok(/Marked 3 releases as seen/.test(toast) && /Undo/.test(toast), `toast says "${toast}"`);
    await page.click('#toast .btn');
    await page.waitForFunction(() => document.querySelectorAll('#feed .badge.new').length === 3);
    ok(await newCount() === 3, 'Undo did not bring the New flags back');
    ok((await markBtn()).shown, 'Mark all seen did not come back after Undo');
    ok(await page.evaluate(() => document.querySelector('#newCount').textContent) === '3', 'the Music tab badge did not return to 3');
    await context.close();
    process.stdout.write('.');
  }
  if (process.env.ONLY === 'seen') {
    await browser.close();
    console.log(`\n${checks} checks, ${failures.length} failed`);
    for (const m of failures) console.log('  FAIL ' + m);
    process.exitCode = failures.length ? 1 : 0;
    return;
  }

  // ---- Glass style: the switch works, big surfaces blur, release cards do not, and Standard gets nothing
  {
    const { context, page } = await openLayout(browser, 'default', 390);
    const ok = makeCheck('glass style');
    const look = () => page.evaluate(() => ({ style: document.documentElement.dataset.style || '', saved: localStorage.getItem('artistTracker.style'),
      card: getComputedStyle(document.querySelector('.menu-card')).backdropFilter, row: getComputedStyle(document.querySelector('#feed .row')).backdropFilter,
      glow: getComputedStyle(document.body, '::before').content, pressed: document.querySelector('[data-style-opt=glass]').getAttribute('aria-pressed') }));
    await page.evaluate("goTab('menu')");
    let v = await look();
    ok(v.style === '' && v.card === 'none' && v.glow === 'none' && v.pressed === 'false', `Standard should be flat: ${JSON.stringify(v)}`);
    await page.click('[data-style-opt=glass]');
    v = await look();
    ok(v.style === 'glass' && v.saved === 'glass' && v.pressed === 'true', `switching to Glass did not stick: ${JSON.stringify(v)}`);
    ok(/blur/.test(v.card), `panels should blur in Glass (backdrop-filter is "${v.card}")`);
    ok(v.row === 'none', `release cards must not blur (backdrop-filter is "${v.row}")`);
    ok(v.glow !== 'none', 'Glass has no background glow');
    await page.click('[data-style-opt=standard]');
    v = await look();
    ok(v.style === '' && v.saved === null && v.glow === 'none', `switching back to Standard left Glass behind: ${JSON.stringify(v)}`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Status bar / Dynamic Island strip. On iPhone the page runs under it (translucent status bar), so with a notch
  // (safe-area inset) that strip must be part of the page: it follows light/dark the moment the mode flips, it shows Glass's
  // glow instead of one flat color, content starts below it, and nothing idle (like the pull-to-refresh bar) paints over it.
  for (const style of STYLES) for (const scheme of ['light', 'dark']) {
    const ok = makeCheck(`top strip ${style}/${scheme}`);
    const { context, page } = await openLayout(browser, 'default', 390, { style, scheme });
    const cdp = await context.newCDPSession(page);
    try { await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59 } }); }
    catch (e) { console.log('\n  (skipped: this Chromium cannot emulate a notch)'); await context.close(); break; }
    await page.waitForTimeout(150);
    const layoutInfo = await page.evaluate(() => ({ header: document.querySelector('header').getBoundingClientRect().top,
      sticky: getComputedStyle(document.querySelector('#feed .month')).top, pull: getComputedStyle(document.querySelector('.ptr')).opacity }));
    ok(layoutInfo.header >= 59, `content starts at ${layoutInfo.header}px, inside the status bar area (59px)`);
    ok(layoutInfo.sticky === '59px', `month headers stick at ${layoutInfo.sticky}, not below the status bar`);
    ok(layoutInfo.pull === '0', `the pull-to-refresh bar is visible while idle (opacity ${layoutInfo.pull})`);
    await page.evaluate(() => { document.querySelector('.wrap').style.visibility = 'hidden'; });   // only the background and what is painted over it is left
    const sample = async () => {
      await page.waitForTimeout(150);
      const shot = (await page.screenshot({ clip: { x: 0, y: 0, width: 390, height: 120 } })).toString('base64');
      return page.evaluate(async b64 => {
        const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
        const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
        const at = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
        const hex = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(), bg = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
        return { inside: at(40, 30), below: at(40, 66), bg };
      }, shot);
    };
    const gap = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
    let px = await sample();
    const glow = gap(px.below, px.bg);
    if (style === 'glass') ok(glow >= 15, `Glass's background glow is not visible (rgb ${px.below} vs plain ${px.bg})`);
    else ok(glow <= 2, `Standard should be a flat color (rgb ${px.below} vs ${px.bg})`);
    ok(gap(px.inside, px.below) <= 25, `the status bar strip is a different color from the page below it (rgb ${px.inside} vs ${px.below})`);
    if (style === 'standard') ok(gap(px.inside, px.bg) <= 2, `the status bar strip is not the page color (rgb ${px.inside} vs ${px.bg})`);
    // flip the device's light/dark mode while the page is open: the strip must follow immediately, with no reload
    const other = scheme === 'light' ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme: other });
    const beforeFlip = px.inside;
    px = await sample();
    ok(gap(px.inside, beforeFlip) >= 20, `after switching the device to ${other}, the status bar strip did not change (still rgb ${px.inside})`);
    ok(gap(px.inside, px.below) <= 25, `after switching the device to ${other}, the strip (${px.inside}) no longer matches the page below it (${px.below})`);
    if (style === 'standard') ok(gap(px.below, px.bg) <= 2 && gap(px.inside, px.bg) <= 2, `after switching to ${other}, Standard is not one flat ${other} color (${px.inside} / ${px.below} vs ${px.bg})`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Glass finishing: light edges on panels and cards, and the controls that used to stay flat. Text on them must stay readable.
  for (const scheme of ['light', 'dark']) for (const style of STYLES) {
    const ok = makeCheck(`glass finishing ${style}/${scheme}`);
    const { context, page } = await openLayout(browser, 'default', 390, { style, scheme });
    await page.evaluate(() => status('Checking for new releases…'));
    const r = await page.evaluate(() => {
      const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
      const paint = (c, base) => { g.clearRect(0, 0, 1, 1); if (base) { g.fillStyle = base; g.fillRect(0, 0, 1, 1); } g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data]; };
      const lum = ([r, gg, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b); };
      const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      const cs = sel => getComputedStyle(document.querySelector(sel));
      const measure = sel => { const c = cs(sel); return { alpha: paint(c.backgroundColor)[3] / 255, contrast: contrast(paint(c.color), paint(c.backgroundColor, bg)) }; };
      const seg = [...document.querySelectorAll('[data-style-opt]')].map(b => getComputedStyle(b).backgroundColor);
      return { check: measure('#checkBtn'), newPill: measure('.badge.new'), primary: measure('.btn.primary'), chip: measure('.filters label'), plain: measure('#filterBtn'),
        panel: getComputedStyle(document.querySelector('.menu-card'), '::before').content, status: cs('.status').backdropFilter, pill: cs('.pill').boxShadow, row: cs('#feed .row').boxShadow,
        pressedDiffers: seg[0] !== seg[1] };
    });
    const glass = style === 'glass';
    ok(r.check.contrast >= 4.5 && r.newPill.contrast >= 4.5 && r.primary.contrast >= 4.5, `text on the primary buttons or the New pill is hard to read (Check ${r.check.contrast.toFixed(1)}, New ${r.newPill.contrast.toFixed(1)}, primary ${r.primary.contrast.toFixed(1)})`);
    ok(r.plain.contrast >= 4.5, `text on a plain button is hard to read (${r.plain.contrast.toFixed(1)}:1)`);
    ok(r.chip.contrast >= 4.5, `text on a filter chip is hard to read (${r.chip.contrast.toFixed(1)}:1)`);
    ok(glass ? (r.check.alpha < 0.99 && r.check.alpha > 0.8) : r.check.alpha === 1, `the Check button's fill has alpha ${r.check.alpha.toFixed(2)} in ${style}`);
    ok(glass ? r.chip.alpha < 0.99 : r.chip.alpha === 1, `filter chips have alpha ${r.chip.alpha.toFixed(2)} in ${style}`);
    ok(glass ? r.panel !== 'none' : r.panel === 'none', `panel edge ring is ${r.panel} in ${style}`);
    ok(glass ? /blur/.test(r.status) : r.status === 'none', `the status box has backdrop-filter "${r.status}" in ${style}`);
    ok(glass ? /inset/.test(r.pill) : !/inset/.test(r.pill), `type pill shadow is "${r.pill}" in ${style}`);
    ok(r.pressedDiffers, 'the selected Standard/Glass button looks the same as the unselected one')
    ok(glass ? (r.row.match(/inset/g) || []).length === 2 : !/inset/.test(r.row), `card shadow is "${r.row}" in ${style}`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Glass background: Album cover (the cover-driven glow, unchanged) or Color spots (slowly drifting spots of color)
  {
    const ok = makeCheck('glass background');
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass', art: true, height: 700, motion: true });
    await page.waitForFunction(() => glowState.url, null, { timeout: 4000 }).catch(() => {});
    const look = () => page.evaluate(() => { const r = document.documentElement;
      return { bg: r.dataset.glassBg || '', saved: localStorage.getItem('artistTracker.glassBg'), spots: getComputedStyle(document.querySelector('#glowSpots')).display,
        art: getComputedStyle(document.querySelector('#glowArt')).display, base: getComputedStyle(document.body, '::before').display, row: !document.querySelector('#glassBgRow').hidden,
        cover: glowState.url, on: document.querySelectorAll('#glowArt .glow-layer.on').length,
        pressed: [...document.querySelectorAll('[data-bg-opt]')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.bgOpt).join() }; });
    let v = await look();
    ok(v.row && v.bg === '' && v.pressed === 'album' && v.spots === 'none' && v.art === 'block' && v.base === 'block' && /svg/.test(v.cover) && v.on === 1, `Album cover should be the default, exactly as before: ${JSON.stringify(v)}`);
    await page.evaluate("goTab('menu')"); await page.click('[data-bg-opt=spots]'); await page.waitForTimeout(200);
    v = await look();
    ok(v.bg === 'spots' && v.saved === 'spots' && v.pressed === 'spots' && v.spots === 'block' && v.art === 'none' && v.base === 'none' && v.cover === '' && v.on === 0, `Color spots did not replace the cover glow cleanly: ${JSON.stringify(v)}`);
    // they are slow, they change color, and they only move on the GPU
    const anim = await page.evaluate(() => {
      const a = document.getAnimations().filter(x => x.animationName && document.querySelector('#glowSpots').contains(x.effect.target));
      const dur = n => Math.min(...a.filter(x => x.animationName === n).map(x => x.effect.getTiming().duration));
      const props = [...new Set(a.flatMap(x => x.effect.getKeyframes().flatMap(k => Object.keys(k).filter(p => !['offset', 'easing', 'composite', 'computedOffset'].includes(p)))))].sort().join();
      const pb = a.find(x => x.animationName === 'palB'), pa = a.find(x => x.animationName === 'palA');
      pa.pause(); pb.pause(); pa.currentTime = 0; pb.currentTime = 0;
      const opBefore = [getComputedStyle(document.querySelector('.glow-spots .pa')).opacity, getComputedStyle(document.querySelector('.glow-spots .pb')).opacity];
      pa.currentTime = 40000; pb.currentTime = 40000;   // halfway through the 80 s cycle
      const opMid = [getComputedStyle(document.querySelector('.glow-spots .pa')).opacity, getComputedStyle(document.querySelector('.glow-spots .pb')).opacity];
      pa.play(); pb.play();
      return { count: a.length, palette: dur('palA'), drift: Math.min(dur('drift1'), dur('drift2'), dur('drift3')), props, opBefore, opMid,
        iterations: a.every(x => x.effect.getTiming().iterations === Infinity) };
    });
    ok(anim.count === 8 && anim.iterations, `expected 8 endless animations on the spots, found ${anim.count}`);
    ok(anim.palette >= 60000 && anim.drift >= 40000, `the spots are not slow enough (palette crossfade ${anim.palette / 1000} s, drift ${anim.drift / 1000} s)`);
    ok(anim.props === 'opacity,transform', `the spots animate "${anim.props}": only opacity and transform keep scrolling smooth`);
    ok(anim.opBefore[0] === '1' && anim.opBefore[1] === '0', `the spots should start in the first palette (${anim.opBefore})`);
    ok(anim.opMid[0] === '0' && anim.opMid[1] === '1', `halfway through, the color should have changed to the second palette (${anim.opMid})`);
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
    ok((await look()).bg === 'spots', 'Color spots was not remembered after a reload');
    await page.evaluate("goTab('menu')"); await page.click('[data-bg-opt=album]'); await page.evaluate("goTab('tracker')");
    await page.waitForFunction(() => glowState.url, null, { timeout: 4000 }).catch(() => {});
    v = await look();
    ok(v.bg === '' && v.saved === null && v.spots === 'none' && v.art === 'block' && v.base === 'block' && /svg/.test(v.cover), `going back to Album cover did not restore it: ${JSON.stringify(v)}`);
    await page.evaluate("goTab('menu')"); await page.click('[data-style-opt=standard]');
    ok(await page.evaluate(() => document.querySelector('#glassBgRow').hidden), 'the background setting is still shown in Standard');
    await context.close();
    // reduce motion: the same spots, standing still
    const still = await openLayout(browser, 'default', 390, { style: 'glass' });
    await still.page.evaluate(() => applyGlassBg('spots'));
    ok(await still.page.evaluate(() => getComputedStyle(document.querySelector('.glow-spots .s1')).animationName) === 'none', 'the spots still move under reduce motion');
    await still.context.close();
    process.stdout.write('.');
  }

  // ---- Glass intensity: Subtle / Medium / Strong change the blur and transparency, only exist in Glass, and are remembered
  {
    const ok = makeCheck('glass intensity');
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass' });
    await page.evaluate("goTab('menu')");
    const read = () => page.evaluate(() => { const r = document.documentElement, cs = getComputedStyle(r);
      return { level: r.dataset.glassLevel || '', saved: localStorage.getItem('artistTracker.glassLevel'), alpha: cs.getPropertyValue('--a-glass').trim(), glow: cs.getPropertyValue('--glow-op').trim(),
        blur: getComputedStyle(document.querySelector('.menu-card')).backdropFilter, row: !document.querySelector('#glassLevelRow').hidden,
        pressed: [...document.querySelectorAll('[data-glass-opt]')].filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.dataset.glassOpt).join() }; });
    let v = await read();
    ok(v.row && v.level === '' && v.pressed === 'medium' && v.alpha === '76%', `Medium should be the default: ${JSON.stringify(v)}`);
    await page.click('[data-glass-opt=subtle]'); v = await read();
    ok(v.level === 'subtle' && v.saved === 'subtle' && v.pressed === 'subtle' && v.alpha === '88%' && /blur\(6px\)/.test(v.blur), `Subtle did not apply: ${JSON.stringify(v)}`);
    await page.click('[data-glass-opt=strong]'); v = await read();
    ok(v.level === 'strong' && v.saved === 'strong' && v.pressed === 'strong' && v.alpha === '56%' && /blur\(18px\)/.test(v.blur), `Strong did not apply: ${JSON.stringify(v)}`);
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
    ok((await read()).level === 'strong', 'the chosen intensity was not remembered after a reload');
    await page.evaluate("goTab('menu')");
    await page.click('[data-glass-opt=medium]'); v = await read();
    ok(v.level === '' && v.saved === null && v.alpha === '76%', `Medium did not restore the default: ${JSON.stringify(v)}`);
    await page.click('[data-style-opt=standard]');
    ok(await page.evaluate(() => document.querySelector('#glassLevelRow').hidden), 'the intensity setting is still shown in Standard');
    await context.close();
    process.stdout.write('.');
  }

  // ---- Readability: text on Glass is measured against what is actually drawn behind it (the glass, the glow, the cover color),
  // at every intensity, in light and dark. The text is hidden, the page is photographed, and every sampled background pixel behind each
  // piece of text must keep 4.5:1 against that text's color. The seeded covers are flat saturated colors, a worst case for the glow.
  const FEED_TEXT = ['.title-text', '.meta .credits', '.day .dnum', '.day small', '.month', '.tab .tl', '#count', '#updated', '#filterBtn', '.pill'];
  const MENU_TEXT = ['.menu-card h3', '.menu-card .panel-sub', '.menu-section > h2', '.seg .btn', '.tab .tl', '#count'];
  async function contrastReport(page, selectors) {
    // (text that has scrolled under the tab bar is covered on purpose, so it is skipped)
    const items = await page.evaluate(sels => sels.flatMap(sel => [...document.querySelectorAll(sel)].slice(0, 4).map(el => {
      const r = el.getBoundingClientRect(); return { sel, x: r.x, y: r.y, w: r.width, h: r.height, color: getComputedStyle(el).color,
        vis: r.width > 4 && r.height > 4 && r.top >= 0 && (el.closest('.dock') || r.bottom <= document.querySelector('.dock').getBoundingClientRect().top) && r.left >= 0 && r.right <= innerWidth }; })).filter(i => i.vis), selectors);
    await page.addStyleTag({ content: '*,*::before,*::after{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;text-decoration:none!important}' });
    await page.waitForTimeout(120);
    const shot = (await page.screenshot()).toString('base64');
    return page.evaluate(async ({ b64, items }) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
      const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g1 = cv.getContext('2d', { willReadFrequently: true });
      const rgb = col => { g1.clearRect(0, 0, 1, 1); g1.fillStyle = col; g1.fillRect(0, 0, 1, 1); return [...g1.getImageData(0, 0, 1, 1).data]; };
      const lum = ([r, gg, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b); };
      const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const out = {};
      for (const it of items) {
        const fg = rgb(it.color); let worst = 99;
        for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) {
          const px = g.getImageData(Math.round(it.x + 2 + (it.w - 4) * i / 7), Math.round(it.y + 2 + (it.h - 4) * j / 2), 1, 1).data;
          worst = Math.min(worst, contrast(fg, [px[0], px[1], px[2]]));
        }
        if (!out[it.sel] || worst < out[it.sel]) out[it.sel] = worst;
      }
      return out;
    }, { b64: shot, items });
  }
  // Color spots (the drifting background) is measured in both of its palettes, frozen at each end of the slow crossfade.
  const BG_MODES = [['standard', '', ''], ['glass', 'subtle', ''], ['glass', 'medium', ''], ['glass', 'strong', ''],
    ['glass', 'medium', 'A'], ['glass', 'medium', 'B'], ['glass', 'strong', 'A'], ['glass', 'strong', 'B']];   // last column: '' = album cover, A / B = color spots palette
  for (const scheme of ['light', 'dark']) for (const [style, level, spots] of BG_MODES) for (const [view, cover] of (spots ? [['feed', 'vivid'], ['menu', 'vivid']] : [['feed', 'vivid'], ['feed', 'dark'], ['feed', 'bright'], ['menu', 'vivid']])) {
    const label = `${style}${level ? ' ' + level : ''}${spots ? ' spots ' + spots : ''}/${scheme}/${view}${view === 'feed' && !spots ? '/' + cover + ' top cover' : ''}`;
    const ok = makeCheck('readability ' + label);
    const { context, page } = await openLayout(browser, 'default', 390, { style, scheme, art: cover, height: 780 });
    if (level) await page.evaluate(l => { localStorage.setItem('artistTracker.glassLevel', l); applyGlassLevel(l); }, level);
    if (spots) {
      await page.evaluate(() => applyGlassBg('spots'));
      await page.addStyleTag({ content: `.glow-spots .pal,.glow-spots i{animation:none!important}.glow-spots .pa{opacity:${spots === 'A' ? 1 : 0}!important}.glow-spots .pb{opacity:${spots === 'A' ? 0 : 1}!important}` });
    }
    if (view === 'menu') await page.evaluate("goTab('menu')"); else await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(1500);   // the cover glow fades in over a second
    const rep = await contrastReport(page, view === 'feed' ? FEED_TEXT : MENU_TEXT);
    for (const [sel, c] of Object.entries(rep)) ok(c >= 4.5, `${sel} reaches only ${c.toFixed(2)}:1 against what is drawn behind it`);
    ok(Object.keys(rep).length >= (view === 'feed' ? 8 : 4), `only ${Object.keys(rep).length} kinds of text were measurable`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Glass background under a custom accent: the blobs take hues derived from it, and text on the glass must stay readable in every mode
  for (const scheme of ['light', 'dark']) for (const accent of ['#ffff00', '#00ffff', '#d6372f', '#808080']) for (const spots of ['', 'A', 'B']) {
    const label = `glass strong accent ${accent}${spots ? ' spots ' + spots : ''}/${scheme}`;
    const ok = makeCheck('readability ' + label);
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass', scheme, art: 'vivid', height: 780 });
    await page.evaluate(a => { localStorage.setItem('artistTracker.glassLevel', 'strong'); applyGlassLevel('strong'); applyAccent(a, true); }, accent);
    if (spots) {
      await page.evaluate(() => applyGlassBg('spots'));
      await page.addStyleTag({ content: `.glow-spots .pal,.glow-spots i{animation:none!important}.glow-spots .pa{opacity:${spots === 'A' ? 1 : 0}!important}.glow-spots .pb{opacity:${spots === 'A' ? 0 : 1}!important}` });
    }
    await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(1500);
    const rep = await contrastReport(page, FEED_TEXT.filter(x => x !== '.pill'));   // (the type pill's own colors are checked above)
    for (const [sel, c] of Object.entries(rep)) ok(c >= 4.5, `${sel} reaches only ${c.toFixed(2)}:1 against what is drawn behind it`);
    ok(Object.keys(rep).length >= 7, `only ${Object.keys(rep).length} kinds of text were measurable`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Glass: the glow takes its color from the cover near the top of the feed and changes as you scroll
  {
    const ok = makeCheck('cover glow');
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass', art: true, height: 700, motion: true });
    const shown = () => page.evaluate(() => ({ url: glowState.url, on: document.querySelectorAll('#glowArt .glow-layer.on').length }));
    await page.waitForFunction(() => glowState.url, null, { timeout: 4000 }).catch(() => {});
    const first = await shown();
    ok(/data:image\/svg/.test(first.url) && first.on === 1, `no cover glow at the top of the feed (${JSON.stringify(first).slice(0, 80)})`);
    await page.waitForTimeout(1000);
    const look = await page.evaluate(() => { const on = document.querySelector('#glowArt .glow-layer.on'), cs = getComputedStyle(on), art = getComputedStyle(document.querySelector('#glowArt'));
      return { op: parseFloat(cs.opacity), tag: on.tagName, size: on.width + 'x' + on.height, filter: cs.filter, willChange: cs.willChange, mask: art.maskImage + art.webkitMaskImage }; });
    ok(look.op > 0.15, `the glow is not visible (opacity ${look.op})`);
    const res = await page.evaluate(() => glowRes());
    ok(res >= 80 && look.tag === 'CANVAS' && look.size === res + 'x' + res, `the glow layer is ${look.tag} ${look.size}, not a ${res}px canvas`);
    ok(look.filter === 'none' && !/gradient|url/.test(look.mask), `the glow uses a filter or a mask (filter ${look.filter}, mask ${look.mask}): these are what made scrolling choppy`);
    ok(/opacity/.test(look.willChange), `the glow layers are not promoted for opacity fades (will-change ${look.willChange})`);
    await page.evaluate(() => window.scrollTo(0, 520));
    await page.waitForFunction(first => glowState.url !== first, first.url, { timeout: 3000 })
      .catch(() => failures.push('cover glow: the glow did not change after scrolling to a different cover'));
    checks++;
    await page.evaluate(() => applyStyle('standard')); await page.waitForTimeout(150);
    ok(await page.evaluate(() => document.querySelectorAll('#glowArt .glow-layer.on').length === 0 && getComputedStyle(document.querySelector('#glowArt')).display === 'none'), 'Standard still shows a cover glow');
    await page.evaluate(() => applyStyle('glass')); await page.waitForTimeout(200);
    await page.evaluate("goTab('artists')"); await page.waitForTimeout(200);
    ok(await page.evaluate(() => document.querySelectorAll('#glowArt .glow-layer.on').length === 0), 'the cover glow stays on the Artists tab');
    await context.close();
    process.stdout.write('.');
  }

  // ---- Smooth while scrolling fast: a flick across many covers must not make the glow flicker or do heavy work
  {
    const ok = makeCheck('glow while scrolling fast');
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass', art: true, height: 700, motion: true });
    await page.waitForFunction(() => glowState.url, null, { timeout: 4000 }).catch(() => {});
    await page.waitForTimeout(1000);
    const r = await page.evaluate(() => new Promise(done => {
      const hits = { n: 0 }; const orig = document.elementFromPoint.bind(document);
      document.elementFromPoint = (x, y) => { hits.n++; return orig(x, y); };
      let maxOn = 0; const t0 = performance.now(), swaps0 = glowState.swaps, times0 = glowState.times.length, frames = [];
      const max = document.documentElement.scrollHeight - innerHeight; let last = t0;
      const tick = now => {
        frames.push(now - last); last = now;
        window.scrollTo(0, Math.round((0.5 + 0.5 * Math.sin((now - t0) / 140)) * max));   // sweeps the whole feed about 4 times a second
        maxOn = Math.max(maxOn, document.querySelectorAll('#glowArt .glow-layer.on').length);
        if (now - t0 < 2400) requestAnimationFrame(tick);
        else done({ swaps: glowState.swaps - swaps0, times: glowState.times.slice(times0), probes: hits.n, maxOn, frames: frames.length, worst: Math.max(...frames.slice(1)) });
      };
      requestAnimationFrame(tick);
    }));
    ok(r.swaps <= 3, `the glow changed ${r.swaps} times in 2.4 s of fast scrolling (it should change at most about once every 0.9 s)`);
    for (let i = 1; i < r.times.length; i++) ok(r.times[i] - r.times[i - 1] >= 850, `two glow changes ${Math.round(r.times[i] - r.times[i - 1])} ms apart: the first fade had not finished`);
    ok(r.maxOn <= 1, `${r.maxOn} glow layers were fully on at once during a swap`);
    ok(r.probes <= 12 * (2400 / 120 + 2), `${r.probes} hit tests while scrolling: the card lookup is running on every frame`);
    ok(r.frames > 10, `only ${r.frames} frames ran`);
    console.log(`\n  (fast scroll in headless Chromium: ${r.swaps} glow changes, ${r.probes} hit tests, ${r.frames} frames, slowest frame ${Math.round(r.worst)} ms)`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Glass: the glass pill slides under the active tab (and is absent in Standard)
  {
    const ok = makeCheck('tab pill');
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass', motion: true });
    const where = async tabId => page.evaluate(id => { const p = document.querySelector('#tabPill').getBoundingClientRect(), t = document.querySelector(id).getBoundingClientRect(), nav = document.querySelector('.tabs').getBoundingClientRect();
      const hit = document.elementFromPoint(t.x + t.width / 2, t.y + t.height / 2);
      return { dx: Math.abs((p.x + p.width / 2) - (t.x + t.width / 2)), dw: Math.abs(p.width - (t.width - 12)), inside: p.top >= nav.top && p.bottom <= nav.bottom + 0.5, hitsPill: !!(hit && hit.closest('.tab-pill')),
        opacity: parseFloat(getComputedStyle(document.querySelector('#tabPill')).opacity), shown: getComputedStyle(document.querySelector('#tabPill')).display !== 'none' }; }, tabId);
    for (const [tab, name] of [['#musicTab', 'Music'], ['#artistsTab', 'Artists'], ['#menuTab', 'Menu'], ['#musicTab', 'Music again']]) {
      if (name !== 'Music') await page.click(tab);
      await page.waitForTimeout(750);   // the pill springs for half a second
      const w = await where(tab);
      ok(w.shown && w.opacity === 1, `${name}: the pill is not showing`);
      ok(w.dx <= 1 && w.dw <= 1.5, `${name}: the pill is ${w.dx.toFixed(1)}px off-center and ${w.dw.toFixed(1)}px too wide/narrow for its tab`);
      ok(w.inside, `${name}: the pill sticks out of the tab bar`);
      ok(!w.hitsPill, `${name}: the pill is in front of the tab and would block taps`);
    }
    await page.evaluate("showProfile(1)"); await page.waitForTimeout(350);
    ok(await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#tabPill')).opacity)) === 0, 'the pill is still showing on the artist profile page (no tab is active there)');
    await page.evaluate(() => applyStyle('standard'));
    ok(await page.evaluate(() => getComputedStyle(document.querySelector('#tabPill')).display) === 'none', 'Standard shows the glass pill');
    await context.close();
    process.stdout.write('.');
  }

  // ---- Pull to refresh: while pulling, the indicator is a small pill below the status bar, never a full-width band across it
  for (const scheme of ['light', 'dark']) {
    const ok = makeCheck(`pull indicator ${scheme}`);
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass', scheme });
    const cdp = await context.newCDPSession(page);
    try { await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 59 } }); } catch (e) { await context.close(); break; }
    const touch = (type, y) => page.evaluate(([t, yy]) => {
      const pt = new Touch({ identifier: 1, target: document.body, clientX: 190, clientY: yy });
      window.dispatchEvent(new TouchEvent(t, { touches: t === 'touchend' ? [] : [pt], changedTouches: [pt], bubbles: true, cancelable: true }));
    }, [type, y]);
    const read = () => page.evaluate(() => { const b = document.querySelector('.ptr').getBoundingClientRect(), cs = getComputedStyle(document.querySelector('.ptr'));
      return { top: b.top, w: b.width, opacity: parseFloat(cs.opacity), text: document.querySelector('.ptr').textContent }; });
    await touch('touchstart', 100);
    for (const [dy, label] of [[30, 'a short pull'], [80, 'a medium pull'], [140, 'a full pull']]) {
      await touch('touchmove', 100 + dy); await page.waitForTimeout(60);
      const r = await read();
      ok(r.opacity > 0, `${label}: the indicator is not showing (opacity ${r.opacity})`);
      ok(r.top >= 59 - 0.5, `${label}: the indicator reaches into the status bar area (top ${Math.round(r.top)}px, safe area 59px)`);
      ok(r.w < 300, `${label}: the indicator is a ${Math.round(r.w)}px-wide band, not a small pill`);
      if (dy === 140) ok(/Release/.test(r.text), `a full pull says "${r.text}"`);
    }
    await touch('touchmove', 100); await touch('touchend', 100);
    await page.waitForTimeout(350);
    ok((await read()).opacity === 0, 'the indicator stays visible after letting go');
    await context.close();
    process.stdout.write('.');
  }

  // ---- Opaque status-bar strip (an older Home Screen copy): Glass's glow must fade out at the top edge so no seam shows
  for (const scheme of ['light', 'dark']) {
    const ok = makeCheck(`opaque strip ${scheme}`);
    const { context, page } = await openLayout(browser, 'default', 390, { style: 'glass', scheme });
    await page.evaluate(() => { document.documentElement.dataset.bar = 'solid'; document.querySelector('.wrap').style.visibility = 'hidden'; });
    await page.waitForTimeout(150);
    const shot = (await page.screenshot({ clip: { x: 0, y: 0, width: 390, height: 260 } })).toString('base64');
    const px = await page.evaluate(async b64 => {
      const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const at = (x, y) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
      const hex = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim();
      return { top: at(40, 1), deep: at(40, 230), bg: [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)) };
    }, shot);
    const gap = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
    ok(gap(px.top, px.bg) <= 6, `the top edge is rgb ${px.top}, not the plain page color ${px.bg}: a seam would show against the solid status strip`);
    ok(gap(px.deep, px.bg) >= 12, `the glow never appears below the fade (rgb ${px.deep})`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Density and text size: the same geometry rules hold in every combination
  for (const [density, textSize] of [['compact', ''], ['', 'small'], ['', 'large'], ['compact', 'large']]) for (const layout of ['default', 'grid']) for (const width of [360, 390, 1000]) {
    const label = `${density || 'comfortable'} ${textSize || 'normal text'} ${layout}@${width}px`;
    const { context, page } = await openLayout(browser, layout, width, { density, textSize });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    checkRows(label, layout, await page.evaluate(MEASURE), { feed: true });
    await context.close();
    process.stdout.write('.');
  }

  // ---- Density and text size settings: the buttons work, are remembered, and actually change the size of things
  {
    const ok = makeCheck('density and text size settings');
    const { context, page } = await openLayout(browser, 'default', 390);
    const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const rowH = async () => { await settle(); return page.evaluate(() => Math.round(document.querySelector('#feed .row').getBoundingClientRect().height)); };
    const titleSize = async () => { await settle(); return page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('#feed .title-text')).fontSize)); };
    const press = sel => page.evaluate(s => document.querySelector(s).getAttribute('aria-pressed'), sel);
    const h0 = await rowH();
    await page.evaluate("goTab('menu')");
    ok(await press('[data-density-opt=comfortable]') === 'true' && await press('[data-size-opt=default]') === 'true', 'Comfortable and Default should be selected to begin with');
    await page.click('[data-density-opt=compact]');
    ok(await press('[data-density-opt=compact]') === 'true' && await page.evaluate(() => localStorage.getItem('artistTracker.density')) === 'compact' && await page.evaluate(() => document.documentElement.dataset.density) === 'compact', 'Compact did not apply');
    await page.evaluate("goTab('tracker')");
    const h1 = await rowH();
    const t0 = await titleSize();   // the Compact title size is the baseline for the text-size checks below
    ok(h1 < h0 - 6, `a Compact card is ${h1}px, not clearly shorter than a Comfortable one (${h0}px)`);
    await page.evaluate("goTab('menu')"); await page.click('[data-size-opt=large]'); await page.evaluate("goTab('tracker')");
    ok(await titleSize() > t0 * 1.1, `Large text did not grow the title (${await titleSize()}px vs ${t0}px)`);
    await page.evaluate("goTab('menu')"); await page.click('[data-size-opt=small]'); await page.evaluate("goTab('tracker')");
    ok(await titleSize() < t0 * 0.95, `Small text did not shrink the title (${await titleSize()}px vs ${t0}px)`);
    await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
    ok(await page.evaluate(() => document.documentElement.dataset.density + '/' + document.documentElement.dataset.textSize) === 'compact/small', 'density or text size not remembered after a reload');
    await page.evaluate("goTab('menu')"); await page.click('[data-density-opt=comfortable]'); await page.click('[data-size-opt=default]');
    ok(await page.evaluate(() => !document.documentElement.dataset.density && !document.documentElement.dataset.textSize && localStorage.getItem('artistTracker.density') === null && localStorage.getItem('artistTracker.textSize') === null), 'going back to Comfortable / Default left something behind');
    await context.close();
    process.stdout.write('.');
  }

  // ---- Accent color: presets and a custom color apply in light and dark, keep text readable, and are remembered
  {
    const ok = makeCheck('accent color');
    const read = page => page.evaluate(() => {
      const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
      const rgb = c => { g.clearRect(0, 0, 1, 1); g.fillStyle = c; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data].slice(0, 3); };
      const lum = ([r, gg, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(gg) + 0.0722 * f(b); };
      const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
      const cs = getComputedStyle(document.documentElement), accent = cs.getPropertyValue('--accent').trim(), on = cs.getPropertyValue('--on-accent').trim(), card = cs.getPropertyValue('--card').trim();
      return { accent, on, data: document.documentElement.dataset.accent || '', saved: localStorage.getItem('artistTracker.accent'),
        gb: cs.getPropertyValue('--gb2').trim(), pill: contrast(rgb(accent), rgb(on)), asText: contrast(rgb(accent), rgb(card)),
        checked: [...document.querySelectorAll('#accentPicks .swatch[aria-checked=true]')].map(b => b.dataset.accentOpt).join(),
        customOn: document.querySelector('.swatch-custom').classList.contains('on') };
    });
    for (const scheme of ['light', 'dark']) {
      const { context, page } = await openLayout(browser, 'default', 390, { scheme });
      await page.evaluate("goTab('menu')");
      let v = await read(page);
      ok(v.data === '' && v.checked === 'default' && v.saved === null, `the default accent should be selected to begin with (${scheme}): ${JSON.stringify(v)}`);
      const baseAccent = v.accent, baseGb = v.gb;
      await page.click('#accentPicks [data-accent-opt="#7b4dff"]');
      v = await read(page);
      ok(v.data === 'custom' && v.checked === '#7b4dff' && !!v.saved && v.accent !== baseAccent, `Violet did not apply (${scheme}): ${JSON.stringify(v)}`);
      ok(v.gb !== baseGb && v.gb !== '', `the Glass background colors did not follow the accent (${scheme}): --gb2 is ${v.gb}, was ${baseGb}`);
      ok(v.pill >= 4.5 && v.asText >= 4.5, `Violet is hard to read in ${scheme} (on-accent ${v.pill.toFixed(1)}:1, as text ${v.asText.toFixed(1)}:1)`);
      for (const hex of ['#ffff00', '#00ffff', '#ffffff', '#000000', '#808080', '#ff00ff']) {   // colors that are hard to keep readable
        await page.fill('#accentCustom', hex);
        v = await read(page);
        ok(v.pill >= 4.5 && v.asText >= 4.5, `custom ${hex} is hard to read in ${scheme} (on-accent ${v.pill.toFixed(1)}:1, as text ${v.asText.toFixed(1)}:1)`);
      }
      await page.fill('#accentCustom', '#d35400');
      v = await read(page);
      ok(v.customOn && v.checked === '' && JSON.parse(v.saved).h === '#d35400', `a custom color did not stick (${scheme}): ${JSON.stringify(v)}`);
      await page.reload(); await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
      v = await read(page);
      ok(v.data === 'custom' && v.customOn, `the custom accent was not remembered after a reload (${scheme})`);
      // the New pill and the primary button really use it
      const painted = await page.evaluate(() => { const c = el => getComputedStyle(el).backgroundColor; return [c(document.querySelector('#feed .badge.new')), c(document.querySelector('#checkBtn')), getComputedStyle(document.documentElement).getPropertyValue('--accent').trim()]; });
      ok(painted[0] === painted[1], `the New pill (${painted[0]}) and the Check button (${painted[1]}) do not share the accent`);
      await page.evaluate("goTab('menu')"); await page.click('#accentPicks [data-accent-opt="default"]');
      v = await read(page);
      ok(v.data === '' && v.saved === null && v.accent === baseAccent && v.gb === baseGb && v.checked === 'default', `going back to the default accent left something behind (${scheme}): ${JSON.stringify(v)}`);
      await context.close();
    }
    process.stdout.write('.');
  }

  // ---- Jump controls: the Today / Top button in long feeds, and re-tapping the tab you are on scrolls to the top
  {
    const ok = makeCheck('jump controls');
    const { context, page } = await openLayout(browser, 'default', 390, { height: 400 });
    const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const state = () => page.evaluate(() => { const b = document.querySelector('#jumpBtn'), r = b.getBoundingClientRect(), bar = document.querySelector('#dock').getBoundingClientRect(), cs = getComputedStyle(b);
      return { shown: b.classList.contains('show'), visible: cs.visibility === 'visible' && parseFloat(cs.opacity) > 0.9, text: b.textContent, label: b.getAttribute('aria-label'), y: scrollY, bottom: r.bottom, barTop: bar.top, right: innerWidth - r.right }; });
    const scrollTo = async y => { await page.evaluate(y => window.scrollTo(0, y), y); await page.waitForTimeout(350); };
    ok(await page.evaluate(() => document.documentElement.scrollHeight) > 400 * 1.5 + 400, 'the test page is not long enough to scroll past the threshold');
    let v = await state();
    ok(!v.shown && !v.visible, 'the jump button is showing at the top of the feed');
    await scrollTo(300); v = await state();
    ok(!v.shown, `the jump button shows after only ${Math.round(v.y)}px of scrolling`);
    await scrollTo(900); v = await state();
    ok(v.shown && v.visible && v.text === '\u2191 Today' && v.label === 'Jump to today', `the jump button is not showing in a long feed: ${JSON.stringify(v)}`);
    ok(v.bottom <= v.barTop - 4, `the jump button (bottom ${Math.round(v.bottom)}px) overlaps the tab bars (top ${Math.round(v.barTop)}px)`);
    ok(v.right >= 8, `the jump button is ${Math.round(v.right)}px from the right edge`);
    await page.click('#jumpBtn'); await page.waitForTimeout(300); v = await state();
    ok(v.y === 0 && !v.shown, `the jump button did not take the feed to the top (scrollY ${v.y})`);
    // a different period has no "today": the same button says Top
    await scrollTo(900);
    await page.evaluate(() => { selectedPeriod = 'decade'; updateJump(); }); v = await state();
    ok(v.text === '\u2191 Top' && v.label === 'Back to top', `outside Most Recent the button should say Top: ${JSON.stringify(v)}`);
    await page.evaluate(() => { selectedPeriod = 'recent'; updateJump(); });
    // re-tapping Music (and the Releases sub-tab) scrolls to the top and stays on the same view
    for (const sel of ['#musicTab', '#releasesSub']) {
      await scrollTo(900);
      await page.click(sel); await page.waitForTimeout(300);
      v = await state();
      ok(v.y === 0 && await page.evaluate(() => activeView) === 'tracker', `tapping ${sel} again did not scroll to the top (scrollY ${v.y})`);
    }
    // a tap on a different tab still switches view, and the button is not offered outside the feeds
    await page.click('#menuTab'); await page.waitForTimeout(200);
    ok(await page.evaluate(() => activeView) === 'menu' && !(await state()).shown, 'the Menu tab did not open, or the jump button shows there');
    await scrollTo(600);
    await page.click('#menuTab'); await page.waitForTimeout(300);
    ok((await state()).y === 0 && await page.evaluate(() => activeView) === 'menu', 're-tapping Menu did not scroll it to the top');
    await page.click('#musicTab'); await page.waitForTimeout(200);
    ok(await page.evaluate(() => activeView) === 'tracker', 'the Music tab did not come back from the Menu');
    await context.close();
    // with motion allowed, the scroll is animated rather than instant
    const mo = await openLayout(browser, 'default', 390, { height: 400, motion: true });
    await mo.page.evaluate(() => window.scrollTo(0, 900)); await mo.page.waitForTimeout(350);
    await mo.page.click('#jumpBtn');
    await mo.page.waitForTimeout(40);
    const mid = await mo.page.evaluate(() => scrollY);
    ok(mid > 0, `with motion on the scroll should animate, but it was already at ${mid} after 40 ms`);
    await mo.page.waitForFunction(() => scrollY === 0, null, { timeout: 3000 }).catch(() => failures.push('jump controls: the animated scroll never reached the top'));
    checks++;
    await mo.context.close();
    process.stdout.write('.');
  }

  // ---- Bottom dock: Releases / Upcoming sit directly above the main tab bar (a capsule with its own pill when floating, a stacked full-width bar when attached)
  for (const [style, bar] of [['standard', 'attached'], ['standard', 'floating'], ['glass', 'attached'], ['glass', 'floating']]) for (const width of [360, 390, 1000]) {
    const ok = makeCheck(`dock ${style}/${bar}@${width}`);
    const { context, page } = await openLayout(browser, 'default', width, { style, height: 700, motion: false });
    await page.evaluate(b => { localStorage.setItem('artistTracker.tabBar', b); }, bar); await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.waitForTimeout(700);
    const g = () => page.evaluate(() => { const b = s => { const e = document.querySelector(s); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, b: r.bottom, w: r.width, h: r.height, cx: r.x + r.width / 2 }; };
      const sub = document.querySelector('#subTabs'), pill = document.querySelector('#subPill');
      return { sub: b('#subTabs'), main: b('.tabs'), pill: b('#subPill'), act: b('.subtab.active'), subShown: getComputedStyle(sub).display !== 'none', pillShown: getComputedStyle(pill).display !== 'none' && !pill.classList.contains('off'),
        vw: innerWidth, bodyMusic: document.body.classList.contains('music-view'), scrollW: document.documentElement.scrollWidth,
        r1: (r => r ? r.getBoundingClientRect().bottom : null)(document.querySelector('#feed .row:last-of-type')) }; });
    let v = await g();
    ok(v.subShown && v.bodyMusic, 'the Releases / Upcoming bar is not showing on Music');
    ok(v.scrollW <= v.vw + 1, `the page scrolls sideways (${v.scrollW} > ${v.vw})`);
    ok(v.sub.b <= v.main.y + 1.5, `the sub bar (bottom ${v.sub.b.toFixed(1)}) is not above the main bar (top ${v.main.y.toFixed(1)})`);
    if (bar === 'attached') {
      ok(Math.abs(v.sub.b - v.main.y) <= 1.5, `attached: the two bars should touch (gap ${(v.main.y - v.sub.b).toFixed(1)}px)`);
      ok(v.sub.x <= 0.5 && v.sub.r >= v.vw - 0.5, 'attached: the sub bar does not span the full width');
    } else {
      const gap = v.main.y - v.sub.b;
      ok(gap >= 3 && gap <= 12, `floating: the gap between the capsules is ${gap.toFixed(1)}px`);
      ok(Math.abs(v.sub.x - v.main.x) <= 1 && Math.abs(v.sub.r - v.main.r) <= 1, 'floating: the two capsules are not the same width');
    }
    if (bar === 'floating' || style === 'glass') {
      ok(v.pillShown && Math.abs(v.pill.cx - v.act.cx) <= 1.5 && Math.abs(v.pill.w - (v.act.w - 12)) <= 1.5, `the selection pill is off its item: ${JSON.stringify([v.pill, v.act])}`);
      ok(v.pill.y >= v.sub.y - 0.5 && v.pill.b <= v.sub.b + 0.5, 'the selection pill sticks out of the sub bar');
    } else ok(!v.pillShown, 'attached Standard should mark the active item with a line, not a pill');
    // switching: the pill follows, the content changes, and the bar goes away outside Music
    await page.click('#upcomingSub'); await page.waitForTimeout(700);
    v = await g();
    ok(await page.evaluate(() => activeView) === 'upcoming' && (bar === 'attached' && style === 'standard' || Math.abs(v.pill.cx - v.act.cx) <= 1.5), 'Upcoming did not open, or the pill did not follow');
    await page.click('#artistsTab'); await page.waitForTimeout(550);   // (the floating bar ignores a second tap within 450 ms)
    v = await g(); ok(!v.subShown && !v.bodyMusic, 'the Releases / Upcoming bar is still showing on Artists');
    await page.click('#musicTab'); await page.waitForTimeout(550);
    ok((await g()).subShown && await page.evaluate(() => activeView) === 'upcoming', 'Music did not bring back the Upcoming view and its bar');
    // the end of the feed is not hidden behind the bars
    await page.click('#releasesSub'); await page.waitForTimeout(300);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await page.waitForTimeout(400);
    v = await g();
    ok(v.r1 === null || v.r1 <= v.sub.y + 0.5, `the last release (bottom ${v.r1 && v.r1.toFixed(0)}px) is hidden behind the bars (top ${v.sub.y.toFixed(0)}px)`);
    await context.close();
    process.stdout.write('.');
  }

  // ---- Dragging the selection pill on the Releases / Upcoming bar (a floating bar or Glass), like the main tab bar's pill
  for (const [bar, style, draggable] of [['floating', 'standard', true], ['floating', 'glass', true], ['attached', 'glass', true], ['attached', 'standard', false]]) {
    const ok = makeCheck(`sub bar drag ${bar}/${style}`);
    const { context, page } = await openLayout(browser, 'default', 390, { style, height: 700 });
    await page.evaluate(b => { localStorage.setItem('artistTracker.tabBar', b); }, bar); await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6); await page.waitForTimeout(700);
    const box = sel => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; }, sel);
    const view = () => page.evaluate(() => activeView);
    const dragTo = async (fromSel, toX, { release = true } = {}) => {
      const a = await box(fromSel); await page.mouse.move(a.cx, a.cy); await page.mouse.down();
      for (let i = 1; i <= 8; i++) { await page.mouse.move(a.cx + (toX - a.cx) * i / 8, a.cy); await page.waitForTimeout(16); }
      return { mid: draggable ? await page.evaluate(() => ({ drag: document.querySelector('#subPill').classList.contains('drag'), pill: document.querySelector('#subPill').getBoundingClientRect().x })) : null,
               up: async () => { await page.mouse.up(); await page.waitForTimeout(450); } };
    };
    ok(await view() === 'tracker', 'should start on Releases');
    // drag Releases -> Upcoming
    const up = await box('#upcomingSub');
    let g = await dragTo('#releasesSub', up.cx);
    if (draggable) {
      const pillBox = await box('#subPill');
      ok(g.mid.drag, 'the pill did not lift while being dragged');
      ok(Math.abs((pillBox.x + pillBox.w / 2) - up.cx) <= 6, `the pill did not follow the finger (pill centre ${Math.round(pillBox.x + pillBox.w / 2)}, finger ${Math.round(up.cx)})`);
      ok(await view() === 'tracker', 'it switched before the finger was lifted');
    }
    await g.up();
    ok(await view() === (draggable ? 'upcoming' : 'tracker'), draggable ? 'dragging the pill to Upcoming did not open it' : 'a drag switched views in a bar with no pill');
    if (draggable) {
      let a = await box('#subPill'), t = await box('#upcomingSub');
      ok(Math.abs(a.cx - t.cx) <= 1.5 && !(await page.evaluate(() => document.querySelector('#subPill').classList.contains('drag'))), 'the pill did not settle under Upcoming');
      ok(await page.evaluate(() => !document.querySelector('#upcomingPanel').hidden && document.querySelector('#trackerPanel').hidden), 'the Upcoming list is not showing');
      // a short drag that stays nearer the starting item snaps back and does not switch
      const rel = await box('#releasesSub'); const cur = await box('#upcomingSub');
      g = await dragTo('#upcomingSub', cur.cx - (cur.cx - rel.cx) * 0.3); await g.up();
      ok(await view() === 'upcoming', 'a small drag switched views');
      t = await box('#upcomingSub'); a = await box('#subPill');
      ok(Math.abs(a.cx - t.cx) <= 1.5, 'the pill did not snap back after a small drag');
      // drag back to Releases, then a normal tap on Upcoming still works afterwards (the click that ends a drag is swallowed, later taps are not)
      g = await dragTo('#upcomingSub', rel.cx); await g.up();
      ok(await view() === 'tracker', 'dragging back to Releases did not work');
      await page.waitForTimeout(300);
      await page.click('#upcomingSub'); await page.waitForTimeout(200);
      ok(await view() === 'upcoming', 'a tap on Upcoming after a drag did not open it');
      // a drag cannot be started from the item that is not selected
      const r2 = await box('#releasesSub');
      await page.mouse.move(r2.cx, r2.cy); await page.mouse.down(); await page.mouse.move(r2.cx - 3, r2.cy); await page.mouse.up(); await page.waitForTimeout(120);
      ok(await view() === 'tracker', 'a tap on Releases did not open it');
    }
    if (draggable) {   // the main tab bar's pill: it must stay under the finger too
      await page.evaluate(() => { document.querySelector('#upcomingSub').click(); }); await page.waitForTimeout(400);
      const m0 = await box('#musicTab'), art = await box('#artistsTab');
      await page.mouse.move(m0.cx, m0.cy); await page.mouse.down();
      for (let i = 1; i <= 8; i++) { await page.mouse.move(m0.cx + (art.cx - m0.cx) * i / 8, m0.cy); await page.waitForTimeout(16); }
      const mp = await box('#tabPill');
      ok(Math.abs(mp.cx - art.cx) <= 6, `the main bar's pill is not under the finger while dragging (pill centre ${Math.round(mp.cx)}, finger ${Math.round(art.cx)})`);
      await page.mouse.up(); await page.waitForTimeout(450);
      ok(await view() === 'artists', 'dragging the main bar pill to Artists did not open it');
    }
    await context.close();
    process.stdout.write('.');
  }

  // ---- Floating bar: when the main bar slims down down, the Releases / Upcoming capsule folds away with a transition, and returns with it (attached: never)
  {
    const ok = makeCheck('dock folds with the bar');
    for (const [bar, style] of [['floating', 'standard'], ['floating', 'glass'], ['attached', 'standard']]) {
      const { context, page } = await openLayout(browser, 'default', 390, { style, height: 700, motion: true });
      await page.evaluate(b => { localStorage.setItem('artistTracker.tabBar', b); }, bar); await page.reload();
      await page.waitForFunction(() => document.querySelectorAll('#feed .row').length >= 6); await page.waitForTimeout(600);
      const read = () => page.evaluate(() => { const e = document.querySelector('#subTabs'), cs = getComputedStyle(e), r = e.getBoundingClientRect(), m = document.querySelector('.tabs').getBoundingClientRect();
        return { h: r.height, op: parseFloat(cs.opacity), vis: cs.visibility, ptr: cs.pointerEvents, gap: m.top - r.bottom, compact: document.querySelector('.tabs').classList.contains('compact') }; });
      let v = await read();
      ok(!v.compact && v.h >= 46 && v.op === 1 && v.vis === 'visible', `${bar}/${style}: the sub bar should be showing to begin with: ${JSON.stringify(v)}`);
      const full = v.h;
      await page.evaluate(() => document.querySelector('.tabs').classList.add('compact'));   // what scrolling does
      await page.waitForTimeout(110); v = await read();
      if (bar === 'floating') {
        ok(v.h > 0 && v.h < full - 1 && v.op > 0 && v.op < 1, `${bar}/${style}: the fold is not animated (110 ms in: height ${v.h.toFixed(1)}, opacity ${v.op})`);
        await page.waitForTimeout(500); v = await read();
        ok(v.h === 0 && v.op === 0 && v.vis === 'hidden' && v.ptr === 'none', `${bar}/${style}: the sub bar did not fold away completely: ${JSON.stringify(v)}`);
        ok(v.gap <= 1, `${bar}/${style}: a gap of ${v.gap.toFixed(1)}px is left above the slim bar`);
        await page.evaluate(() => document.querySelector('.tabs').classList.remove('compact'));
        await page.waitForTimeout(110); v = await read();
        ok(v.h > 0 && v.h < full - 1, `${bar}/${style}: the return is not animated (110 ms in: height ${v.h.toFixed(1)}, opacity ${v.op})`);
        await page.waitForTimeout(500); v = await read();
        ok(Math.abs(v.h - full) <= 1 && v.op === 1 && v.vis === 'visible' && v.ptr !== 'none', `${bar}/${style}: the sub bar did not come back: ${JSON.stringify(v)}`);
      } else {
        await page.waitForTimeout(500); v = await read();
        ok(Math.abs(v.h - full) <= 1 && v.op === 1 && v.vis === 'visible', `attached: the sub bar must stay put when the class is set: ${JSON.stringify(v)}`);
      }
      // the real thing: scrolling slims the bar (and the sub bar with it); stopping brings both back
      if (bar === 'floating') {
        await page.evaluate(() => window.scrollTo(0, 700)); await page.waitForTimeout(150);
        ok((await read()).compact, `${bar}/${style}: scrolling did not slim the bar`);
        await page.waitForTimeout(900); v = await read();
        ok(!v.compact && Math.abs(v.h - full) <= 1 && v.op === 1, `${bar}/${style}: the sub bar did not return after scrolling stopped: ${JSON.stringify(v)}`);
      }
      await context.close();
    }
    process.stdout.write('.');
  }

  // ---- Month headers: all of them stick to the top, so only the section you are in may show (they used to pile up, and in Glass the wider one showed through)
  for (const [style, scheme] of [['glass', 'dark'], ['glass', 'light'], ['standard', 'light']]) {
    const ok = makeCheck(`month headers ${style}/${scheme}`);
    const { context, page } = await openLayout(browser, 'default', 390, { style, scheme, height: 700 });
    await page.evaluate(async () => {   // five more months of releases, so there are several headers to scroll through
      const db = await new Promise(r => { const q = indexedDB.open('release-tracker', 3); q.onsuccess = () => r(q.result); });
      const t = db.transaction('releases', 'readwrite'); let id = 200;
      for (const [m, label] of [[45, 'Sept'], [80, 'August'], [110, 'July'], [140, 'June'], [170, 'May']]) for (let k = 0; k < 4; k++) {
        const d = new Date(); d.setDate(d.getDate() - m - k * 2); const nm = label + ' ' + k;
        t.objectStore('releases').put({ collection_id: ++id, artist_id: 1, artist_ids: [1], name: nm, primary_artist_credit: 'Alpha', credited_artist: 'Alpha', featured_artists: [],
          release_date: d.toISOString().slice(0, 10), artwork_url: '', url: 'https://c/' + id, track_count: 5, detected: 0, first_seen_at: 1, ...Classify.classify(nm, 'Alpha', 'Alpha', 1) });
      }
      await new Promise(r => { t.oncomplete = r; }); await load();
    });
    await page.waitForFunction(() => document.querySelectorAll('#feed .month').length >= 6);
    const firstTop = await page.evaluate(() => { const h = document.querySelector('#feed .month'); return h.getBoundingClientRect().top + scrollY - (parseFloat(getComputedStyle(h).top) || 0); });
    const max = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    ok(max > 1500, `the test feed is only ${max}px of scrolling`);
    let overlap = 0, missing = 0, example = '';
    for (let y = 0; y <= max; y += 40) {
      await page.evaluate(y => window.scrollTo(0, y), y); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const p = await page.evaluate(() => { const heads = [...document.querySelectorAll('#feed .month')], stick = parseFloat(getComputedStyle(heads[0]).top) || 0, band = stick + heads[0].getBoundingClientRect().height;
        const inBand = heads.filter(h => getComputedStyle(h).visibility !== 'hidden').filter(h => { const r = h.getBoundingClientRect(); return r.bottom > stick + 0.5 && r.top < band - 0.5; });
        const loose = heads.filter(h => getComputedStyle(h).visibility !== 'hidden').filter(h => { const r = h.getBoundingClientRect(); return r.bottom > stick + 0.5 && r.top < band + 2; });   // (the hand-over happens exactly where one header touches the next: allow a pixel or two)
        return { y: scrollY, n: inBand.length, loose: loose.length, t: inBand.map(h => h.textContent).join(' + ') }; });
      if (p.n > 1) { overlap++; example = `${p.t} at scrollY ${p.y}`; }
      if (p.y > firstTop + 4 && p.loose < 1) missing++;
    }
    ok(!overlap, `${overlap} scroll positions show two month headers on top of each other (e.g. ${example})`);
    ok(!missing, `${missing} scroll positions show no month header at all`);
    await page.evaluate(() => window.scrollTo(0, 0)); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    ok(await page.evaluate(() => document.querySelectorAll('#feed .month.under').length) === 0, 'back at the top, some month headers are still hidden');
    await context.close();
    process.stdout.write('.');
  }

  // ---- Motion: rows new to the screen ease in, rows patched in place never do, and reduce-motion turns it all off
  {
    const { context, page } = await openLayout(browser, 'default', 390, { motion: true });
    const ok = makeCheck('motion');
    const anim = () => page.evaluate(() => { const w = document.querySelector('#feed .swipe'); return { cls: w.classList.contains('enter'), name: getComputedStyle(w).animationName }; });
    await page.evaluate(() => { feedState.ids = new Set(); renderFeed(); });   // as if none of these rows had been on screen
    let a = await anim();
    ok(a.cls && a.name === 'rowIn', `rows new to the screen should ease in (${JSON.stringify(a)})`);
    await page.evaluate(() => renderFeed());                                     // same rows again: they stay put
    a = await anim();
    ok(!a.cls, 'rows that were already on screen animated again on a re-render');
    await page.waitForTimeout(900);
    await page.evaluate(() => document.querySelector('#feed .swipe[data-new="1"] .badge.new').click());   // patched in place
    await page.waitForFunction(() => document.querySelectorAll('#feed .badge.new').length === 2);
    ok(await page.evaluate(() => !document.querySelector('#feed .swipe.enter')), 'a row patched in place animated (it should just change)');
    await context.close();
    const quiet = await openLayout(browser, 'default', 390);   // reduced motion
    ok(await quiet.page.evaluate(() => getComputedStyle(document.querySelector('#feed .swipe')).animationName) === 'none', 'reduce-motion did not stop the animations');
    await quiet.context.close();
    process.stdout.write('.');
  }

  await browser.close();
  console.log(`\n${checks} checks, ${failures.length} failed`);
  for (const m of failures) console.log('  FAIL ' + m);
  process.exitCode = failures.length ? 1 : 0;
})().catch(e => { console.error('FAIL ' + (e && e.stack || e)); process.exitCode = 1; });