#!/usr/bin/env node
/* Lab embed checks (?embed=1&rx=<key>, used by the CHEM 3B virtual labs), in Chromium in a 375 px phone frame inside a parent page:
   the frame opens straight to Draw the Product for that reaction (no menus, scores, journey or videos; nothing wider than the frame),
   wrong drawings post no done message, Show Answer stays hidden until 3 tries, a correct drawing posts
   {source:'drdan-game',game:'organicreactions',id,done:true}, the drawing survives a reload, and the page posts its height.
   Also: the lab-only reactions (Lucas, round C keys) never appear in normal play, and the plain page still opens normally.
   Needs Playwright: NODE_PATH=/path/to/node_modules node tools/check-embed.js */
const {chromium} = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json'};
const PARENT = `<!DOCTYPE html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"><iframe id="f" title="game" style="width:375px;height:900px;border:0"></iframe>
<script>window.msgs=[];addEventListener('message',e=>{if(e.data&&e.data.source==='drdan-game')msgs.push(e.data)});document.getElementById('f').src='index.html'+location.search;</script>`;
const srv = http.createServer((q, r) => { let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/parent.html') { r.writeHead(200, {'content-type': 'text/html'}); return r.end(PARENT); }
  if (p.endsWith('/')) p += 'index.html'; const f = path.join(ROOT, p); if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); return r.end('nf'); }
  r.writeHead(200, {'content-type': TYPES[path.extname(f)] || 'application/octet-stream'}); fs.createReadStream(f).pipe(r); });
/* [rx key, a wrong answer, the right answer] as SMILES typed into the pad's keyboard box */
const CASES = [['lucas', 'CC(C)(C)O', 'CC(C)(C)Cl'],
  /* round C (2026-12-02): Exp 7 D.1/D.3, Exp 5 A.5/A.7, Exp 6 B.1 */
  ['acetamide', 'CC(=O)O', 'CC(=O)N'], ['acetamideHydrolysis', 'CC(=O)N', 'CC(=O)O'], ['propanalOx', 'CCC=O', 'CCC(=O)O'], ['propanoneRed', 'CC(=O)C', 'CC(O)C'],
  ['methylAcetate', 'CC(=O)O', 'CC(=O)OC'], ['methylAcetateHydrolysis', 'CC(=O)OC', 'CC(=O)O.CO'],
  /* 2026-12-03 */ ['methylamineHCl', 'CN', 'C[NH3+]']];
const LAB_ONLY = CASES.map(c => c[0]);
(async () => { await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const b = await chromium.launch(); let fails = 0, n = 0; const fail = (id, m) => { fails++; console.log('FAIL', id, m); };
  for (const [id, wrong, right] of CASES) { n++;
    const ctx = await b.newContext({viewport: {width: 400, height: 900}}), pg = await ctx.newPage(), errs = [];
    await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, rt => rt.abort());
    pg.on('pageerror', e => errs.push(e.message)); pg.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|ERR_FAILED/.test(m.text())) errs.push(m.text()); });
    await pg.goto(`${base}/parent.html?embed=1&rx=${id}`); await pg.waitForTimeout(1000);
    const fr = () => pg.frame({url: /index\.html/}), msgs = () => pg.evaluate(() => msgs);
    const s = await fr().evaluate(() => ({cls: document.documentElement.className, mode: state.mode, key: state.q && state.q.r.key, hero: getComputedStyle(document.querySelector('.hero')).display,
      grid: getComputedStyle(document.getElementById('modeGrid')).display, pad: !!document.getElementById('ws'), show: getComputedStyle(document.getElementById('showBtn')).display==='none', wide: document.documentElement.scrollWidth}));
    if (s.cls !== 'embed' || s.mode !== 'product' || s.key !== id || !s.pad) fail(id, 'did not open the drawing: ' + JSON.stringify(s));
    if (s.hero !== 'none' || s.grid !== 'none') fail(id, 'menus still show');
    if (!s.show) fail(id, 'Show Answer visible before 3 tries');
    if (s.wide > 376) fail(id, 'frame content wider than 375 px: ' + s.wide);
    let m = await msgs(); if (!m.some(x => x.ready && x.id === id)) fail(id, 'no ready message'); if (!m.some(x => x.height > 200)) fail(id, 'no height message');
    /* a drawn atom survives a reload */
    await fr().evaluate(() => { D.atoms = [{id: 1, el: 'C', x: 120, y: 120}]; D.bonds = []; D.nid = 2; drawWS(); }); await fr().evaluate(() => location.reload()); await pg.waitForTimeout(1000);
    if (await fr().evaluate(() => D.atoms.length) !== 1) fail(id, 'drawing lost on reload');
    for (let i = 0; i < 3; i++) { await fr().evaluate(w => { document.getElementById('padSmiles').value = w; }, wrong); await fr().click('#checkBtn'); }
    if ((await msgs()).some(x => x.done)) fail(id, 'a wrong drawing posted done');
    if (await fr().evaluate(() => getComputedStyle(document.getElementById('showBtn')).display==='none')) fail(id, 'Show Answer still hidden after 3 tries');
    await fr().evaluate(w => { document.getElementById('padSmiles').value = w; }, right); await fr().click('#checkBtn'); await pg.waitForTimeout(100);
    const d = (await msgs()).find(x => x.done); if (!d || d.id !== id || d.game !== 'organicreactions' || d.assisted) fail(id, 'correct drawing did not post done: ' + JSON.stringify(d));
    errs.forEach(e => fail(id, 'console: ' + e)); await ctx.close(); }
  { const ctx = await b.newContext(), pg = await ctx.newPage(); await pg.route(/^https?:\/\/(?!127\.0\.0\.1)/, rt => rt.abort());
    for (const qs of ['', '?rx=lucas', '?embed=1&rx=nonsense']) { n++; await pg.goto(`${base}/index.html${qs}`); await pg.waitForTimeout(700);
      const s = await pg.evaluate(() => ({cls: document.documentElement.className, hero: getComputedStyle(document.querySelector('.hero')).display, grid: getComputedStyle(document.getElementById('modeGrid')).display}));
      if (s.cls === 'embed' || s.hero === 'none' || s.grid === 'none') fail('plain' + qs, JSON.stringify(s)); }
    n++; const seen = await pg.evaluate(lab => { RXQ = null; const hit = {}; for (const set of ['all', 'alcohol', 'acid']) { state.set = set; for (let i = 0; i < 600; i++) { const r = genRxn(); if (r && lab.includes(r.key)) hit[r.key] = (hit[r.key] || 0) + 1; } } return hit; }, LAB_ONLY);
    if (Object.keys(seen).length) fail('normal play', 'lab-only reactions appeared: ' + JSON.stringify(seen));
    /* each lab reaction is pinned to the lab's molecules every time */
    n++; const pin = await pg.evaluate(lab => lab.filter(k => k !== 'lucas').filter(k => { const s = new Set(); for (let i = 0; i < 30; i++) { const r = TPL[k](); s.add(r.reactants.concat(r.products).map(p => p.smi || p.t).join('|')); } return s.size !== 1; }), LAB_ONLY);
    if (pin.length) fail('lab reactions', 'not pinned to one set of molecules: ' + pin.join(', '));
    await ctx.close(); }
  await b.close(); srv.close(); console.log(n + ' embed checks: ' + (fails ? fails + ' FAILED' : 'all passed')); process.exit(fails ? 1 : 0); })();
