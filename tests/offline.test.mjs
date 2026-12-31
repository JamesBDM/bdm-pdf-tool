// Does Datum open and save PDFs with no internet? Uses the unmodified app and
// the real library addresses. "Offline" is a fresh browser start on the same
// profile with the site's server stopped and every other host unresolvable.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { serve, report, CHROMIUM, WORK, HERE } from './harness.mjs';

const APP = 'BDM-PDF-Markup-Tool.html';
const NO_NET = ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'];

export async function worksOffline(pdfFile) {
  const checks = [], ok = (n, c) => checks.push([n, !!c]);
  const profile = path.join(WORK, 'offline-profile-' + process.pid);
  const start = args => chromium.launchPersistentContext(profile, { executablePath: CHROMIUM, args, viewport: { width: 1400, height: 900 } });
  const html = fs.readFileSync(path.join(HERE, '..', APP), 'utf8'), sw = fs.readFileSync(path.join(HERE, '..', 'sw.js'), 'utf8');
  const scripts = [...html.matchAll(/<script src="(https:[^"]+)"/g)].map(m => m[1]);
  ok('every library the app loads is in the offline store', scripts.length === 2 && scripts.every(u => sw.includes("'" + u + "'")));
  ok('the brand fonts match too', sw.includes(html.match(/href="(https:\/\/fonts\.googleapis\.com\/css2[^"]+)"/)[1]));

  let server = await serve(), ctx;
  const port = server.port, url = `http://127.0.0.1:${port}/${APP}`;
  try {
    ctx = await start([]);
    let page = await ctx.newPage();
    await page.goto(url);
    for (let i = 0; i < 90 && !await page.evaluate(() => _offlineReady()); i++) await page.waitForTimeout(500);
    await page.waitForTimeout(1500);   // fonts and icons
    ok('says so when the copy is first stored', /without internet/.test(await page.evaluate(() => document.body.textContent)));
    await page.evaluate(() => showOfflineStatus());
    ok('Help says it is ready', await page.locator('#offline-state').getAttribute('data-ready') === 'true');
    await ctx.close(); await server.close(); server = null;

    ctx = await start(NO_NET);
    page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(String(e)));
    await page.goto(url);
    ok('opens after a restart with no internet', await page.evaluate(() => typeof pdfjsLib === 'object' && typeof PDFLib === 'object'));
    const reach = await page.evaluate(() => fetch('https://unpkg.com/react', { mode: 'no-cors' }).then(() => true, () => false));
    ok('(the internet really is cut off)', !reach);
    await page.setInputFiles('#pdf-input', pdfFile);
    await page.waitForFunction(() => pdfDoc && document.getElementById('pdf-canvas')?.width > 100 && !currentRenderTask && !zoomRendering, null, { timeout: 20000 });
    await page.waitForTimeout(800);
    ok('opens and draws a PDF', await page.evaluate(() => { const c = document.getElementById('pdf-canvas'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < d.length; i += 4) if (d[i] < 120 && d[i + 3]) return true; return false; }));
    ok('the PDF engine runs in its background worker, as it does online', await page.evaluate(async () => { const w = new pdfjsLib.PDFWorker(); await w.promise; return !!w.port && w.port instanceof Worker; }));
    const n = await page.evaluate(async () => { annotations.push({ id: 'o1', type: 'rectangle', page: 0, points: [{ x: 50, y: 50 }, { x: 200, y: 200 }], color: '#ff0000', thickness: 2, opacity: 100 });
      const r = await readBDMDataFromPdfBytes(await _buildSavedPdf(currentPdfBytes.slice(), true)); return r.project.annotations.length; });
    ok('marks it up and saves it', n === 1);
    ok('the brand fonts are there', await page.evaluate(async () => { await document.fonts.load('600 14px Archivo'); return [...document.fonts].some(f => /Archivo/.test(f.family) && f.status === 'loaded'); }));
    ok('no page errors', errors.length === 0); if (errors.length) console.log(errors);
    await ctx.close(); ctx = null;

    // Back online with a newer build on the site: it must win over the copy.
    const real = path.join(WORK, APP);
    fs.writeFileSync(real, html.replace(/const APP_VERSION = '[^']+'/, "const APP_VERSION = 'v99.0'"));
    server = await serve(port); ctx = await start([]);
    page = await ctx.newPage(); await page.goto(url);
    ok('a new release shows on the next online open', await page.evaluate(() => APP_VERSION) === 'v99.0');
    await page.waitForTimeout(1500);   // the copy is written just after the page opens
    await ctx.close(); await server.close(); server = null;
    ctx = await start(NO_NET); page = await ctx.newPage(); await page.goto(url);
    ok('and is the version kept for offline', await page.evaluate(() => APP_VERSION) === 'v99.0');
    await ctx.close();

    // Connected to wifi that goes nowhere: requests hang instead of failing.
    const dead = http.createServer(() => {}); await new Promise(r => dead.listen(port, '127.0.0.1', r));
    ctx = await start(NO_NET); page = await ctx.newPage(); const t0 = Date.now(); await page.goto(url);
    ok('opens within a few seconds on wifi with no internet behind it', await page.evaluate(() => APP_VERSION) === 'v99.0' && Date.now() - t0 < 9000);
    await ctx.close(); ctx = null; dead.closeAllConnections(); dead.close();
  } catch (e) { ok('ran to the end — ' + e.message.split('\n')[0] + ' ' + (e.stack.match(/offline\.test\.mjs:\d+/) || ''), false); }
  if (ctx) await ctx.close(); if (server) await server.close();
  fs.rmSync(path.join(WORK, APP), { force: true });
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return report('Offline', checks);
}
