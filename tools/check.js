#!/usr/bin/env node
/* Light page check: node tools/check.js   (Playwright: run from github/ with run-checks.js, or NODE_PATH=<node_modules with playwright>)
   1. every inline script parses, and the page loads with no script errors (phone and desktop size)
   2. every first-time tour step points at a valid CSS selector that is on the page, or is at least named in the page source (made later)
   3. every fixed question bank found in the page: the answer is one of its choices, and no question repeats a choice
   Banks are found automatically in every top-level const/let/var: items with a choices list (choices, options, opts, c, ...) and an answer
   (answer, ans, a, correct, ...; the choice text, its key or its index), items whose choices carry right/wrong flags, items with an answer
   and a wrong list (a + w), and [question, answer, [wrong ...]] rows. CONFIG.tuples names other row shapes:
   NAME: [answer index, first wrong index, end index]; CONFIG.skip lists names that are not questions. Generated questions are not checked here; this is not a chemistry check. */
const fs = require('fs'), path = require('path'), vm = require('vm'), url = require('url');
let chromium;
try { ({ chromium } = require('playwright')); } catch (e) { console.error('Playwright not found: run from github/ with run-checks.js, or set NODE_PATH to a node_modules that has playwright'); process.exit(2); }
const ROOT = path.join(__dirname, '..'), GH = path.join(ROOT, '..'), FILE = path.join(ROOT, 'index.html');
const CFG = /*CONFIG*/{}/*END*/;
const src = fs.readFileSync(FILE, 'utf8');
let fails = 0, warns = 0; const bad = m => { fails++; console.log('FAIL ' + m); }, warn = m => { warns++; console.log('  note: ' + m); };

console.log('1. Scripts parse');
const scripts = [...src.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)].filter(m => !/\bsrc=/.test(m[1] || '') && !/type="(?!text\/javascript|module)[^"]*"/.test(m[1] || ''));
scripts.forEach((m, i) => { try { new vm.Script(m[2], { filename: 'inline-script-' + (i + 1) }); } catch (e) { bad(`inline script ${i + 1}: ${e.message}`); } });
console.log(`  ${scripts.length} inline scripts`);

const NAMES = [...new Set(scripts.flatMap(m => [...m[2].matchAll(/^\s{0,2}(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*[\[{]/gm)].map(x => x[1])))];

(async () => {
  const browser = await chromium.launch();
  let tourSteps = null, banks = null;
  for (const [size, opts] of [['phone', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }], ['desktop', { viewport: { width: 1280, height: 900 } }]]) {
    const ctx = await browser.newContext(opts);
    await ctx.route(/^https?:/, r => { const u = new URL(r.request().url());
      if (u.hostname === 'itsdrdan.github.io') { const f = path.join(GH, decodeURIComponent(u.pathname)); if (fs.existsSync(f) && fs.statSync(f).isFile()) return r.fulfill({ path: f }); }
      return r.fulfill({ status: 200, body: '' }); });
    /* catch the tour settings when the game calls ddTour.init */
    await ctx.addInitScript(() => { let T; Object.defineProperty(window, 'ddTour', { configurable: true, get: () => T, set: v => { T = v; if (v && v.init && !v.__wrapped) { const i = v.init; v.init = function (c) { window.__tourCfg = c; return i.apply(this, arguments); }; v.__wrapped = 1; } } }); });
    const page = await ctx.newPage(), errs = [];
    page.on('pageerror', e => errs.push(String(e)));
    await page.goto(url.pathToFileURL(FILE).href + '?mute=1', { waitUntil: 'load' }); await page.waitForTimeout(800);
    if (errs.length) bad(`${size}: script errors on load: ${errs.join(' | ').slice(0, 300)}`);
    if (!tourSteps) tourSteps = await page.evaluate(() => { const c = window.__tourCfg; if (!c) return null; const s = typeof c.steps === 'function' ? c.steps() : c.steps;
      return (s || []).map(x => { const sel = Array.isArray(x) ? x[0] : x && (x.sel || x.el || x.target); let ok = null, valid = true;
        if (typeof sel === 'string') { try { ok = !!document.querySelector(sel); } catch (e) { valid = false; } } return { sel: typeof sel === 'string' ? sel : String(sel), ok, valid }; }); });
    if (!banks) banks = await page.evaluate(([names, cfg]) => {
      const CH = ['choices', 'options', 'opts', 'answers', 'choice', 'ops', 'c'], AN = ['answer', 'ans', 'correct', 'a', 'right', 'correctAnswer', 'key'], WR = ['w', 'wrong', 'wrongs', 'distractors'];
      const txt = v => String(Array.isArray(v) ? v[0] : v && typeof v === 'object' ? (v.t ?? v.text ?? v.label ?? v.html ?? v.name ?? v.key ?? v.id ?? JSON.stringify(v)) : v).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
      const ids = v => v && typeof v === 'object' && !Array.isArray(v) ? ['key', 'id', 'k', 'v', 'value'].filter(k => v[k] != null).map(k => String(v[k])) : [];
      const flag = v => Array.isArray(v) ? (typeof v[1] === 'boolean' ? v[1] : null) : v && typeof v === 'object' ? (typeof v.ok === 'boolean' ? v.ok : typeof v.correct === 'boolean' ? v.correct : null) : null;
      const out = {}; const seen = new WeakSet();
      const rec = (where, kind) => out[where] || (out[where] = { n: 0, bad: [], keys: kind });
      const dups = t => t.filter((x, i) => t.indexOf(x) !== i);
      const checkOne = (B, id, right, wrongs) => { B.n++; const a = txt(right), w = wrongs.map(txt);
        if (!a) B.bad.push(`empty answer: ${id}`);
        if (w.includes(a)) B.bad.push(`answer "${a.slice(0, 40)}" is also listed as a wrong choice: ${id}`);
        if (dups(w).length) B.bad.push(`repeated choice (${dups(w).join(', ').slice(0, 40)}): ${id}`); };
      const look = (o, where, depth) => {
        if (!o || typeof o !== 'object' || seen.has(o) || depth > 6) return; seen.add(o);
        if (o instanceof Node || o === window || o instanceof CSSStyleSheet) return;
        if (Array.isArray(o)) {
          const T = (cfg.tuples || {})[where];
          if (T && o.length > T[2] - 1 && typeof o[T[0]] === 'string' && o.slice(T[1], T[2]).every(x => typeof x === 'string')) { checkOne(rec(where, 'tuple'), txt(o[1]).slice(0, 70), o[T[0]], o.slice(T[1], T[2])); return; }
          if (o.length >= 3 && typeof o[0] === 'string' && typeof o[1] === 'string' && Array.isArray(o[2]) && o[2].length >= 2 && o[2].every(x => typeof x === 'string' || Array.isArray(x))) { checkOne(rec(where, '[q, answer, [wrong]]'), txt(o[0]).slice(0, 70), o[1], o[2]); return; }
          o.forEach(x => look(x, where, depth + 1)); return; }
        const id = txt(o.q ?? o.question ?? o.prompt ?? o.stem ?? o.ask ?? o.id ?? '').slice(0, 70);
        const ck = CH.find(k => Array.isArray(o[k]) && o[k].length >= 2 && o[k].every(c => c != null && typeof c !== 'function'));
        const ak = AN.find(k => k in o && o[k] != null && typeof o[k] !== 'function' && typeof o[k] !== 'object');
        const wk = WR.find(k => Array.isArray(o[k]) && o[k].length >= 1);
        if (ck && o[ck].some(c => flag(c) !== null)) {
          const B = rec(where, ck + ' with right/wrong flags'); B.n++; const t = o[ck].map(txt);
          if (!o[ck].some(c => flag(c) === true)) B.bad.push(`no choice is marked right: ${id}`);
          if (dups(t).length) B.bad.push(`repeated choice (${dups(t).join(', ').slice(0, 40)}): ${id}`);
        } else if (ck && ak) {
          const B = rec(where, ck + '/' + ak); B.n++;
          const ch = o[ck], a = o[ak], t = ch.map(txt);
          const okIdx = typeof a === 'number' && Number.isInteger(a) && a >= 0 && a < ch.length, okTxt = t.includes(txt(a)) || ch.some(c => ids(c).includes(String(a)));
          if (!okIdx && !okTxt) B.bad.push(`answer "${txt(a).slice(0, 40)}" is not one of the choices: ${id}`);
          if (dups(t).length) B.bad.push(`repeated choice (${dups(t).join(', ').slice(0, 40)}): ${id}`);
        } else if (wk && ak && typeof o[ak] === 'string') checkOne(rec(where, ak + ' + ' + wk), id, o[ak], o[wk]);
        for (const k in o) { try { look(o[k], where, depth + 1); } catch (e) {} }
      };
      for (const n of names) { let v; try { v = (0, eval)(`typeof ${n}!=='undefined'?${n}:undefined`); } catch (e) { continue; } try { look(v, n, 0); } catch (e) {} }
      return out; }, [(CFG.names || NAMES).filter(n => !(CFG.skip || []).includes(n)), CFG]);
    await ctx.close();
  }
  await browser.close();

  console.log('2. Tour steps');
  /* also read the steps written in the ddTour.init(...) call, since a steps() function may drop the missing ones itself */
  const ti = src.indexOf('ddTour.init(');
  if (ti >= 0 && tourSteps) { let d = 0, q = null, j = ti + 11; for (; j < src.length; j++) { const ch = src[j];
      if (q) { if (ch === '\\') j++; else if (ch === q) q = null; continue; } if (ch === "'" || ch === '"' || ch === '`') q = ch; else if (ch === '(') d++; else if (ch === ')' && !--d) break; }
    const known = new Set(tourSteps.map(s => s.sel));
    for (const m of src.slice(ti, j).matchAll(/\[\s*(['"])([#.\[][^'"]*)\1\s*,/g)) if (!known.has(m[2])) { known.add(m[2]); tourSteps.push({ sel: m[2], ok: null, valid: true }); } }
  if (!tourSteps) bad('ddTour.init was never called');
  else { for (const s of tourSteps) {
      if (!s.valid) { bad(`tour selector "${s.sel}" is not valid CSS`); continue; }
      if (s.ok) continue;
      const toks = (s.sel.match(/[#.][\w-]+|\[[\w-]+(?:="?[^\]"]+"?)?\]/g) || []).map(t => t[0] === '[' ? t.slice(1, -1).replace(/=.*/, '') : t.slice(1));
      const rest = src.split(`'${s.sel}'`).join('').split(`"${s.sel}"`).join(''), missing = toks.filter(t => !rest.includes(t));   /* named somewhere besides the tour step itself */
      if (missing.length) bad(`tour selector "${s.sel}" is not on the page and ${missing.join(', ')} is never named in index.html`);
      else warn(`tour step "${s.sel}" is not on the start screen (made later; the tour skips it until then)`);
    } console.log(`  ${tourSteps.length} steps`); }

  console.log('3. Question banks');
  const found = Object.entries(banks || {});
  if (!found.length) console.log('  no fixed multiple-choice bank found (questions are generated or use another shape)');
  for (const [n, B] of found) { console.log(`  ${n}: ${B.n} questions (${B.keys})`); B.bad.slice(0, 25).forEach(m => bad(`${n}: ${m}`)); if (B.bad.length > 25) bad(`${n}: ...and ${B.bad.length - 25} more`); }
  console.log(fails ? `\n${fails} problem(s)` : `\nall checks passed${warns ? ` (${warns} note(s))` : ''}`);
  process.exit(fails ? 1 : 0);
})();
