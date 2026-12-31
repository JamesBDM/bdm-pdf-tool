// What the user sees: is the sheet drawn at the display's real resolution, and
// do markups, snapping and clicks still land where the ink is?
//
// The fixture is an A1 sheet with a 100 x 55 pt box every 115 x 70 pt, first
// box at PDF (60, 80) - so in Datum's top-left page space box n in the bottom
// row has its bottom-left corner at (60 + 115n, 1684 - 80).
import { PDFDocument } from 'pdf-lib';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { openApp, report } from './harness.mjs';

const settle = (page) => page.waitForFunction(() =>
  !zoomDebounceTimer && !pendingZoom && !zoomRendering && !currentRenderTask && !_fillRun && !_detailTimer && !_detailTask
  && currentScale === renderedScale, null, { timeout: 30000 }).then(() => page.waitForTimeout(150));
const zoomTo = async (page, z) => { await page.evaluate(z => scheduleZoom(z, null), z); await page.waitForTimeout(60); await settle(page); };

// Minimal RGB PNG, so the photo fixtures need no image library.
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb(x, y), y * (w * 3 + 1) + 1 + x * 3);
  const crc = b => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; } return ~c >>> 0; };
  const chunk = (type, d) => { const b = Buffer.concat([Buffer.from(type), d]), o = Buffer.alloc(b.length + 8);
    o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc(b), b.length + 4); return o; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
async function photoPdf(dir) {
  const file = path.join(dir, 'photo.pdf');
  const doc = await PDFDocument.create(), pg = doc.addPage([595, 842]);
  // A 300px checker of soft greys at 500pt: well past 1:1 on any screen.
  const img = await doc.embedPng(png(300, 300, (x, y) => ((x >> 1) + (y >> 1)) % 2 ? [90, 90, 90] : [170, 170, 170]));
  pg.drawImage(img, { x: 40, y: 300, width: 500, height: 500 });
  fs.writeFileSync(file, await doc.save());
  return file;
}

export async function sharpView(port, pdfFile, dir) {
  let failed = 0;
  const photo = await photoPdf(dir);
  const runs = await Promise.all([1, 1.5, 2].map(dpr => oneDisplay(port, pdfFile, dpr)).concat([photosAndPrint(port, photo, pdfFile)]));
  for (const [title, checks] of runs) failed += report(title, checks);
  return failed;
}

async function oneDisplay(port, pdfFile, dpr) {
  const { browser, page, errors, dialogs } = await openApp(port, pdfFile, { viewport: { width: 1400, height: 900 }, deviceScaleFactor: dpr });
  const checks = [], ok = (n, c) => checks.push([n, !!c]);
  // Distance from page point (x,y) to the nearest ink in the sharpest canvas there.
  const inkGap = (x, y) => page.evaluate(([x, y]) => {
    const s = _pagePixelsAt({ x, y }), R = Math.ceil(6 * s.k), cx = x * s.k - s.ox, cy = y * s.k - s.oy;
    const x0 = Math.round(cx) - R, y0 = Math.round(cy) - R, n = 2 * R + 1;
    const d = s.canvas.getContext('2d').getImageData(x0, y0, n, n).data;
    let best = Infinity;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (d[(j * n + i) * 4] < 150) best = Math.min(best, Math.hypot(x0 + i + .5 - cx, y0 + j + .5 - cy));
    return best / s.k;
  }, [x, y]);
  // Client position of a page point on the active sheet.
  const at = (x, y) => page.evaluate(([x, y]) => { const r = getActiveAnnotationCanvas().getBoundingClientRect(); return [r.left + x * currentScale, r.top + y * currentScale]; }, [x, y]);
  const showPoint = (x, y) => page.evaluate(([x, y]) => { const w = document.getElementById('canvas-wrapper'), c = getActiveAnnotationCanvas(), r = c.getBoundingClientRect(), b = w.getBoundingClientRect();
    w.scrollLeft += r.left + x * currentScale - b.left - b.width / 2; w.scrollTop += r.top + y * currentScale - b.top - b.height / 2; }, [x, y]);
  const drag = async (tool, a, b) => { await page.evaluate(t => setTool(t), tool); const [x1, y1] = await at(...a), [x2, y2] = await at(...b);
    await page.mouse.move(x1, y1); await page.mouse.down(); await page.mouse.move((x1 + x2) / 2, (y1 + y2) / 2); await page.mouse.move(x2, y2); await page.mouse.up(); };
  try {
    await settle(page);
    await zoomTo(page, 0.55);
    const fit = await page.evaluate(() => { const c = document.getElementById('pdf-canvas'), a = document.getElementById('annotation-canvas'), r = c.getBoundingClientRect(), q = a.getBoundingClientRect();
      return { r: c.width / r.width, a: a.width / q.width, dw: Math.abs(r.width - 2384 * currentScale), dx: Math.abs(r.left - q.left) + Math.abs(r.top - q.top) }; });
    ok('fitted sheet is drawn at twice the pixels of a standard display, or better', fit.r >= Math.max(2, dpr) - 0.01);
    ok('markup layer is at least the display resolution', fit.a >= dpr - 0.01);
    ok('sheet is the right size on screen, layers aligned', fit.dw < 1.01 && fit.dx < 0.01);

    // ---- high zoom: capped page + detail layer ----
    await zoomTo(page, 6);
    const P = [60 + 115 * 9, 1684 - 80];
    await showPoint(...P); await page.waitForTimeout(200); await settle(page);
    const hi = await page.evaluate(() => { const c = document.getElementById('pdf-canvas'), d = c.__detail, a = document.getElementById('annotation-canvas');
      const w = document.getElementById('canvas-wrapper').getBoundingClientRect(), r = d && d.getBoundingClientRect();
      return { px: c.width * c.height, det: d && d.__px / currentScale, ann: a.__detail && a.__detail.__px / currentScale,
        covers: r && r.left <= w.left + 1 && r.top <= w.top + 1 && r.right >= w.right - 20 && r.bottom >= w.bottom - 20 }; });
    ok('A1 at 600%: page canvas stays within its memory cap', hi.px <= 24.1e6);
    ok('…and the visible part is still drawn at full display resolution', hi.det === dpr && hi.ann === dpr);
    ok('…covering everything on screen', hi.covers);
    ok('…with the ink where the page says it is', (await inkGap(...P)) < 0.6);
    const snap = await page.evaluate(([x, y]) => { snapEnabled = true; snapContentEnabled = true; return snapPagePoint({ x: x + 0.7, y: y - 0.5 }); }, P);
    ok('line snap lands on the drawn corner at 600% (within 0.6 pt)', Math.hypot(snap.x - P[0], snap.y - P[1]) < 0.6);
    await page.evaluate(() => { snapEnabled = false; snapContentEnabled = false; });

    await drag('rectangle', [P[0] + 10, P[1] - 40], [P[0] + 60, P[1] - 10]);
    const box = await page.evaluate(() => { const a = annotations[annotations.length - 1]; return a && { t: a.type, p: a.points }; });
    ok('a rectangle dragged at 600% lands where it was drawn', box && box.t === 'rectangle' && Math.abs(box.p[0].x - P[0] - 10) < 0.3 && Math.abs(box.p[1].y - P[1] + 10) < 0.3);
    const inkOn = (x, y) => page.evaluate(([x, y]) => { const b = getActiveAnnotationCanvas(), c = b.__detail || b, X = Math.round(x * c.__px - c.__ox), Y = Math.round(y * c.__px - c.__oy), R = Math.ceil(2 * c.__px);
      const d = c.getContext('2d').getImageData(X - R, Y - R, 2 * R, 2 * R).data; for (let i = 3; i < d.length; i += 4) if (d[i] > 100) return true; return false; }, [x, y]);
    ok('…and is painted there', await inkOn(P[0] + 10, P[1] - 25));
    await page.evaluate(() => { selectedAnnotationId = null; redrawAnnotations(); });

    // Scroll well away and back: the detail must follow.
    const Q = [60 + 115 * 3, 1684 - 80 - 70 * 5];
    await showPoint(...Q); await page.waitForTimeout(250); await settle(page);
    ok('detail follows a scroll', (await inkGap(...Q)) < 0.6 && await page.evaluate(() => _detailCovers(document.getElementById('pdf-canvas').__detail, _visibleRect(document.getElementById('pdf-canvas'), 0))));

    // Zoom commit on the same sheet never blanks it.
    const blank = await page.evaluate(async ([x, y]) => {
      const c = document.getElementById('pdf-canvas'); let worst = 0;
      scheduleZoom(0.8, null);
      for (let i = 0; i < 40; i++) { await new Promise(r => setTimeout(r, 15)); const d = c.getContext('2d').getImageData(0, 0, c.width, Math.min(c.height, 200)).data; let ink = false; for (let k = 0; k < d.length && !ink; k += 4) ink = d[k + 3] > 0; if (!ink) worst++; }
      return worst; }, P);
    ok('re-rendering after a zoom never flashes a blank sheet', blank === 0);
    await settle(page);
    ok('detail layers are gone once the whole sheet fits its cap', await page.evaluate(() => !document.querySelector('.view-detail')));
    ok('the rectangle is still painted after zooming out', await inkOn(P[0] + 10, P[1] - 25));

    // Quick there-and-back zoom, then a page turn mid-render.
    await page.evaluate(async () => { scheduleZoom(3, null); await new Promise(r => setTimeout(r, 170)); scheduleZoom(0.8, null); await new Promise(r => setTimeout(r, 30)); nextPage(); previousPage(); });
    await page.waitForTimeout(300); await settle(page);
    ok('fast zooming and page turning settles on a sharp, drawn sheet', (await inkGap(...P)) < 1.2 && await page.evaluate(() => document.getElementById('pdf-canvas').__px >= currentScale * _displayRatio() * 0.99));

    // ---- snip: print quality regardless of zoom ----
    await zoomTo(page, 0.55);
    await drag('snipregion', [60, 1684 - 140], [180, 1684 - 60]);
    await page.waitForFunction(() => annotations[annotations.length - 1].type === 'image', null, { timeout: 8000 });
    const snip = await page.evaluate(async () => { const a = annotations[annotations.length - 1], i = new Image(); i.src = a.src; await i.decode(); return i.naturalWidth / (a.points[1].x - a.points[0].x); });
    ok('a snip taken zoomed out is captured at 300 dpi', snip > 4.1);

    // ---- continuous ----
    await page.evaluate(() => { annotations = annotations.filter(a => a.type !== 'image'); selectedAnnotationId = null; goToPage(2); });
    await settle(page);
    await page.evaluate(() => setPageView('continuous')); await page.waitForTimeout(100); await settle(page);
    const cont = await page.evaluate(() => { const divs = [...document.querySelectorAll('.continuous-page')]; const w = document.getElementById('canvas-wrapper').getBoundingClientRect();
      return { n: divs.length, drawn: divs.filter(d => d.querySelector('canvas').width > 1).length, cur: currentPage,
        seen: divs.filter(d => { const b = d.getBoundingClientRect(); return b.bottom > w.top && b.top < w.bottom; }).every(d => d.querySelector('canvas').width > 1),
        same: new Set(divs.map(d => Math.round(d.getBoundingClientRect().height))).size === 1 }; });
    ok('continuous view opens on the page you were on', cont.n === 8 && cont.cur === 2);
    ok('…draws everything on screen but not the whole set', cont.seen && cont.drawn < 8);
    ok('…with undrawn pages already at full size', cont.same);
    await page.evaluate(() => nextPage()); await page.waitForTimeout(900); await settle(page);
    ok('Next page scrolls instead of breaking the view', await page.evaluate(() => currentPage === 3 && !!getActiveAnnotationCanvas() && !document.getElementById('pdf-canvas')));
    await showPoint(400, 800); await page.waitForTimeout(150); await settle(page);
    await drag('rectangle', [300, 700], [500, 900]);
    const c2 = await page.evaluate(() => { const a = annotations[annotations.length - 1]; return { page: a.page, x: a.points[0].x, y: a.points[1].y, cur: currentPage }; });
    ok('drawing in continuous view lands on the right page and spot', c2.page === c2.cur && Math.abs(c2.x - 300) < 1.5 && Math.abs(c2.y - 900) < 1.5);
    await page.evaluate(() => { selectedAnnotationId = null; setTool('select'); });
    await zoomTo(page, 5); await showPoint(300, 800); await page.waitForTimeout(250); await settle(page);
    ok('continuous view is sharp at 500% too', await page.evaluate(() => { const p = _activePageCanvases().pdf; return (p.__detail || p).__px >= currentScale * _displayRatio() * 0.99; }));
    ok('…with its markup in place', await inkOn(300, 800));
    await zoomTo(page, 0.3); await page.waitForTimeout(100); await settle(page);
    await page.evaluate(() => { undo(); }); await page.waitForTimeout(150); await settle(page);
    ok('undo in continuous view keeps the view and removes the markup', await page.evaluate(() => document.querySelectorAll('.continuous-page').length === 8 && annotations.filter(a => a.page === 3).length === 0));
    await page.evaluate(() => goToPage(7)); await page.waitForTimeout(300); await settle(page);
    ok('jumping to the last page draws it', await page.evaluate(() => document.querySelector('.continuous-page[data-page-idx="7"] canvas').width > 1));
    await page.evaluate(() => rotatePages([7], 90)); await page.waitForTimeout(500); await settle(page);
    ok('rotating a page in continuous view rebuilds the view', await page.evaluate(() => { const b = document.querySelector('.continuous-page[data-page-idx="7"] canvas'); return document.querySelectorAll('.continuous-page').length === 8 && parseFloat(b.style.height) > parseFloat(b.style.width); }));

    // ---- side by side, and back ----
    await page.evaluate(() => { goToPage(0); setPageView('sidebyside'); }); await page.waitForTimeout(100); await settle(page);
    ok('side by side draws its visible pages sharply', await page.evaluate(() => { const c = document.querySelector('.continuous-page canvas'); return c.width / c.getBoundingClientRect().width >= _displayRatio() * 0.99; }));
    await page.evaluate(() => setPageView('single')); await page.waitForTimeout(100); await settle(page);
    ok('back to single page', await page.evaluate(() => !!document.getElementById('pdf-canvas') && !!getActiveAnnotationCanvas()));

    await page.evaluate(async () => { toggleSplitView(true); await splitFitWidth(); }); await page.waitForTimeout(900);
    ok('split pane is at display resolution', await page.evaluate(() => { const c = document.getElementById('split-pdf-canvas'); return c.width / c.getBoundingClientRect().width >= _displayRatio() * 0.99; }));
    ok('no page errors', errors.length === 0); ok('no unexpected dialogs', dialogs.length === 0);
    if (errors.length) console.log(errors.slice(0, 5)); if (dialogs.length) console.log(dialogs);
  } catch (e) { ok('ran to the end — ' + e.message.split('\n')[0] + ' ' + (e.stack.match(/view\.test\.mjs:\d+/) || ''), false); console.log(errors.slice(0, 5)); }
  await browser.close();
  return ['View at ' + dpr * 100 + '% display scaling', checks];
}

async function photosAndPrint(port, photo, pdfFile) {
  const { browser, page, errors, dialogs } = await openApp(port, photo, { viewport: { width: 1400, height: 900 } });
  const checks = [], ok = (n, c) => checks.push([n, !!c]);
  try {
    await settle(page); await zoomTo(page, 3);
    // A smoothed 90/170 checker has plenty of in-between greys; blocks have none.
    const mid = await page.evaluate(() => { const c = document.getElementById('pdf-canvas'), k = c.__px, d = c.getContext('2d').getImageData(200 * k, 200 * k, 300, 300).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 100 && d[i] < 160) n++; return n / 90000; });
    ok('a photo enlarged past its own resolution is smooth, not blocky', mid > 0.3);

    const print = async (opts) => page.evaluate(async (opts) => {
      const real = collectPrintSettings, open = window.open; let win, out;
      collectPrintSettings = () => Object.assign({ pages: 'all', pageList: [0], paper: 'a4', orientation: 'auto', autoRotate: true, scaleMode: 'fit', customPct: 100, tilePaper: 'a4', marginMm: 0, markups: true, greyscale: false, reverse: false }, opts);
      window.open = () => { win = open.call(window, '', '_blank'); win.print = () => { out = [...win.document.images].map(i => ({ w: i.naturalWidth, h: i.naturalHeight, done: i.complete })); }; return win; };
      try { await executePrint(); for (let i = 0; i < 100 && !out; i++) await new Promise(r => setTimeout(r, 100)); } finally { collectPrintSettings = real; window.open = open; if (win) win.close(); }
      return out; }, opts);
    const a4 = await print({});
    ok('an A4 page prints at 300 dpi', a4 && a4[0].w >= 2470 && a4[0].done);

    await page.evaluate(() => { annotations.push({ id: 't1', type: 'text', page: 0, points: [{ x: 60, y: 60 }], text: 'Check', fontSize: 9, color: '#c00', opacity: 100 }); });
    const saved = await page.evaluate(async () => { const b = await _buildSavedPdf(currentPdfBytes.slice(), true); const d = await PDFLib.PDFDocument.load(b); let w = 0; d.context.enumerateIndirectObjects().forEach(([, o]) => { try { const v = o.dict && o.dict.lookup(PDFLib.PDFName.of('Width')); if (v) w = Math.max(w, v.asNumber()); } catch (e) {} }); return w; });
    ok('markups saved into the PDF are at 216 dpi, not 144', saved >= 1780);

    // Files from the datum-markup skill carry the project as one long string.
    const n = await page.evaluate(async () => {
      const d = await PDFLib.PDFDocument.create(); d.addPage();
      const anns = Array.from({ length: 4000 }, (_, i) => ({ id: 'a' + i, type: 'rectangle', page: 0, points: [{ x: i, y: 1 }, { x: i + 9, y: 9 }], color: '#ff0000' }));
      const s = utf8ToB64(JSON.stringify({ version: 4, annotations: anns }));
      d.getInfoDict().set(PDFLib.PDFName.of('BDMMarkupData'), PDFLib.PDFHexString.fromText(s));
      const r = await readBDMDataFromPdfBytes(await d.save()); return [s.length, r && r.project.annotations.length]; });
    ok('a ' + Math.round(n[0] / 1000) + 'k-character embedded project opens with every markup', n[0] > 150000 && n[1] === 4000);

    // Colour overlay compare
    await page.evaluate(async bytes => { compareFile = new File([new Uint8Array(bytes)], 'rev.pdf', { type: 'application/pdf' });
      const s = document.createElement('select'); s.id = 'compare-mode'; s.innerHTML = '<option value="overlay">o</option>'; document.body.appendChild(s); await executeCompare(); s.remove(); }, [...fs.readFileSync(photo)]);
    await page.waitForTimeout(300); await settle(page);
    const ov = await page.evaluate(async () => { const v = (await pdfDoc.getPage(1)).getViewport({ scale: 1 }); return [Math.round(v.width), openDocs.length]; });
    ok('compare overlay opens at the sheet\'s true size', ov[0] === 595 && ov[1] === 2);

    // Second document while in continuous view
    await page.evaluate(() => setPageView('continuous')); await page.waitForTimeout(100); await settle(page);
    await page.setInputFiles('#pdf-input', pdfFile); await page.waitForFunction(() => openDocs.length === 3); await page.waitForTimeout(300); await settle(page);
    ok('opening another drawing in continuous view shows that drawing', await page.evaluate(() => document.querySelectorAll('.continuous-page').length === 8 && !!getActiveAnnotationCanvas()));
    await page.evaluate(() => switchToDoc(0)); await page.waitForTimeout(300); await settle(page);
    ok('switching tabs back shows the first one', await page.evaluate(() => pageViewMode === 'single' && !!document.getElementById('pdf-canvas')));
    ok('no page errors', errors.length === 0); ok('no unexpected dialogs', dialogs.length === 0);
    if (errors.length) console.log(errors.slice(0, 5)); if (dialogs.length) console.log(dialogs);
  } catch (e) { ok('ran to the end — ' + e.message.split('\n')[0] + ' ' + (e.stack.match(/view\.test\.mjs:\d+/) || ''), false); console.log(errors.slice(0, 5)); }
  await browser.close();
  return ['Photos, print, saved overlay, compare', checks];
}
