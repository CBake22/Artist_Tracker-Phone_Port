#!/usr/bin/env node
// Sets the service worker cache name from a hash of the app shell, so it changes exactly when a shell file does.
//   node stamp-sw.js           rewrite `const V = '...'` in sw.js (run before every deploy)
//   node stamp-sw.js --check   exit 1 if sw.js is stale (use in CI or a pre-commit hook)
// The shell is whatever sw.js lists in SHELL, so adding a file there is all it takes to cover it.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const dir = __dirname, swPath = path.join(dir, 'sw.js');
const sw = fs.readFileSync(swPath, 'utf8');

const list = /const SHELL\s*=\s*\[([^\]]*)\]/.exec(sw);
if (!list) { console.error('stamp-sw: could not find the SHELL list in sw.js'); process.exit(2); }
const files = [...list[1].matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1])
  .filter(f => !f.endsWith('/') && f !== 'sw.js')          // './' is the page itself (index.html); sw.js holds the stamp
  .filter(f => fs.existsSync(path.join(dir, f))).sort();   // optional files (icons) may be absent

const hash = crypto.createHash('sha256');
for (const f of files) hash.update(f + '\0').update(fs.readFileSync(path.join(dir, f))).update('\0');
const next = 'tracker-' + hash.digest('hex').slice(0, 8);

const cur = /const V\s*=\s*'([^']*)'/.exec(sw);
if (!cur) { console.error("stamp-sw: could not find `const V = '...'` in sw.js"); process.exit(2); }
if (process.argv.includes('--check')) {
  if (cur[1] === next) { console.log(`sw.js is current (${next}, ${files.length} files)`); process.exit(0); }
  console.error(`sw.js is stale: has ${cur[1]}, files hash to ${next}. Run: node stamp-sw.js`); process.exit(1);
}
if (cur[1] === next) { console.log(`already ${next} (${files.length} files)`); process.exit(0); }
fs.writeFileSync(swPath, sw.replace(cur[0], `const V = '${next}'`));
console.log(`${cur[1]} -> ${next} (${files.length} files: ${files.join(', ')})`);