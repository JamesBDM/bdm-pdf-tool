// The agent command API (window.datum, v3.45).
//
// What matters here is less "does each tool work" than "does the API refuse
// to produce a quantity it cannot stand behind": no scale, a borrowed scale,
// an unverified scale, a crossed polygon, a shape straddling two scales.
// And that an agent's changes are atomic, undoable in one step, and marked
// for a person to review.
//
// Fixture: plain-8p.pdf — A1 landscape sheets (2384 × 1684 pt). Rectangle 0
// of the grid sits at x 60–160, y 1549–1604 in page space (top-left origin).
import fs from 'node:fs';
import { openApp, report } from './harness.mjs';

const PPM = n => (72 / 25.4) / n;          // page points per real mm at 1:N
const M = 1000 * PPM(100);                 // one metre at 1:100, in points

export async function agentApi(port, pdfFile, titleBlockFile) {
  const { browser, page, errors, dialogs } = await openApp(port, pdfFile);
  const checks = [];
  const ok = (name, cond) => checks.push([name, !!cond]);
  const call = (tool, args) => page.evaluate(([t, a]) => datum.call(t, a), [tool, args]);
  const batch = steps => page.evaluate(s => datum.batch(s), steps);
  const g = (expr, arg) => page.evaluate(expr, arg);
  const code = r => r && !r.ok && r.error && r.error.code;
  try {
    // ---- the surface itself -----------------------------------------
    const tools = await g(() => datum.tools());
    const names = tools.map(t => t.name);
    ok('datum.tools() lists the tools', tools.length >= 20);
    ok('every tool has a strict JSON schema', tools.every(t => t.inputSchema && t.inputSchema.additionalProperties === false));
    ok('tool names are unique', new Set(names).size === names.length);
    ok('there is no tool for accepting agent work', !names.some(n => /accept|approve|^review/.test(n)));
    ok('only markup_delete is flagged destructive', tools.filter(t => t.destructive).map(t => t.name).join() === 'markup_delete');

    ok('unknown tool is refused', code(await call('do_magic', {})) === 'UNKNOWN_TOOL');
    ok('unknown argument is refused, not ignored', code(await call('scale_get', { page: 1, pgae: 2 })) === 'BAD_ARGS');
    ok('page 0 is refused (pages are 1-based)', code(await call('scale_get', { page: 0 })) === 'BAD_ARGS');
    ok('a page past the end is refused', code(await call('scale_get', { page: 9 })) === 'BAD_ARGS');
    ok('a missing required argument is refused', code(await call('page_text', {})) === 'BAD_ARGS');

    const info = await call('app_info', {});
    ok('app_info reports the open document', info.ok && info.result.document.pages === 8 && info.result.api === 1);

    // ---- reading the drawing ----------------------------------------
    const txt = await call('page_text', { page: 1 });
    const sheet = txt.ok && txt.result.items.find(i => i.text.includes('SHEET A-001'));
    ok('page_text finds the sheet number', !!sheet);
    ok('…at its real position (top-left origin, y down)', sheet && Math.abs(sheet.x - 60) < 1 && Math.abs(sheet.y - 42) < 3);
    const found = await call('text_find', { query: 'a-003' });
    ok('text_find locates a sheet by number, case-insensitive', found.ok && found.result.hits.length === 1 && found.result.hits[0].page === 3);
    const region = await call('page_text', { page: 1, rect: { x: 0, y: 0, w: 400, h: 100 } });
    ok('page_text can read just a region', region.ok && region.result.items.length === 1);

    const di = await call('doc_info', { pages: [1] });
    ok('doc_info gives the A1 page size and paper size', di.ok && Math.round(di.result.pages[0].width) === 2384 && di.result.pages[0].paperMm.w === 841);

    const img = await call('page_render', { page: 1, scale: 0.25 });
    ok('page_render returns a PNG at the asked scale', img.ok && img.result.png.startsWith('data:image/png') && img.result.width === Math.ceil(2384 * 0.25));
    const crop = await call('page_render', { page: 1, scale: 1, rect: { x: 50, y: 1540, w: 120, h: 70 } });
    ok('page_render can crop to a region', crop.ok && crop.result.width === 120 && crop.result.height === 70);

    // ---- guardrails: no scale, borrowed, unverified -----------------
    const rect0 = [{ x: 60, y: 1549 }, { x: 160, y: 1549 }, { x: 160, y: 1604 }, { x: 60, y: 1604 }];
    ok('no scale → NOT_CALIBRATED', code(await call('measure_preview', { page: 1, kind: 'area', points: rect0 })) === 'NOT_CALIBRATED');

    const histBefore = await g(() => historyIndex);
    const set = await call('scale_set', { page: 1, ratio: 100 });
    ok('scale_set by ratio works and is unverified', set.ok && set.result.scale === '1:100' && set.result.verified === false);
    ok('scale_set adds no empty undo step', (await g(() => historyIndex)) === histBefore);
    const sg = await call('scale_get', { page: 1 });
    ok('scale_get says the scale came from an agent and is not trusted', sg.ok && sg.result.origin === 'agent' && sg.result.trusted === false);
    ok('agent-set scale → SCALE_UNVERIFIED', code(await call('measure_preview', { page: 1, kind: 'area', points: rect0 })) === 'SCALE_UNVERIFIED');
    const borrowed = await call('measure_preview', { page: 2, kind: 'area', points: rect0 });
    ok('a page borrowing another page\'s scale is refused', code(borrowed) === 'SCALE_UNVERIFIED' && /borrowing/.test(borrowed.error.message));

    const tenM = [{ x: 100, y: 300 }, { x: 100 + 10 * M, y: 300 }];
    const bad = await call('scale_verify', { page: 1, points: tenM, distanceMm: 10500 });
    ok('scale_verify catches a 4.8% disagreement', bad.ok && bad.result.verified === false && bad.result.errorPct > 4 && bad.result.advice);
    ok('…and still refuses to measure', code(await call('measure_preview', { page: 1, kind: 'area', points: rect0 })) === 'SCALE_UNVERIFIED');
    const good = await call('scale_verify', { page: 1, points: tenM, distanceMm: 10000 });
    ok('scale_verify passes on a matching dimension', good.ok && good.result.verified === true && good.result.errorPct < 0.01);
    ok('scale_verify refuses a page with no scale of its own', code(await call('scale_verify', { page: 2, points: tenM, distanceMm: 10000 })) === 'NOT_CALIBRATED');

    const pv = await call('measure_preview', { page: 1, kind: 'area', points: rect0 });
    const want = 100 * 55 / (PPM(100) ** 2) / 1e6;
    ok('verified scale → area measured exactly', pv.ok && Math.abs(pv.result.area_m2 - want) < 1e-9);
    ok('…with provenance: page scale, agent origin, verified, trusted', pv.ok && pv.result.provenance.calibration.source === 'page'
       && pv.result.provenance.calibration.origin === 'agent' && pv.result.provenance.trusted === true);
    ok('measure_preview draws nothing', (await g(() => annotations.length)) === 0);

    await g(() => { pageCalibrations[3] = { pixelsPerMm: (72 / 25.4) / 100, scale: '1:100' }; });
    const userCal = await call('measure_preview', { page: 4, kind: 'length', points: tenM });
    ok('a scale a person set is trusted without verification', userCal.ok && userCal.result.provenance.calibration.origin === 'user' && Math.abs(userCal.result.length_m - 10) < 1e-9);
    await g(() => { pageCalibrations[4] = { pixelsPerMm: (72 / 25.4) / 100, scale: '1:100', auto: true }; });
    const auto = await call('measure_preview', { page: 5, kind: 'length', points: tenM });
    ok('a scale read off the title block needs verifying', code(auto) === 'SCALE_UNVERIFIED' && /title block/.test(auto.error.message));
    const forced = await call('measure_preview', { page: 5, kind: 'length', points: tenM, allowUnverified: true });
    ok('allowUnverified measures anyway but flags the result', forced.ok && forced.result.provenance.flagged === true && forced.result.provenance.trusted === false);

    // ---- guardrails: geometry ---------------------------------------
    const bow = [{ x: 60, y: 1549 }, { x: 160, y: 1604 }, { x: 160, y: 1549 }, { x: 60, y: 1604 }];
    ok('a self-intersecting polygon is refused', code(await call('measure_preview', { page: 1, kind: 'area', points: bow })) === 'BAD_GEOMETRY');
    ok('a point off the page is refused', code(await call('measure_preview', { page: 1, kind: 'length', points: [{ x: 10, y: 10 }, { x: 3000, y: 10 }] })) === 'OUT_OF_PAGE');
    ok('a "length" with three points is refused', code(await call('measure_preview', { page: 1, kind: 'length', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }] })) === 'BAD_GEOMETRY');
    ok('a zero-area polygon is refused', code(await call('measure_preview', { page: 1, kind: 'area', points: [{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }] })) === 'BAD_GEOMETRY');

    // ---- viewports ----------------------------------------------------
    const vp = await call('viewport_add', { page: 1, rect: { x: 1200, y: 200, w: 600, h: 400 }, ratio: 20 });
    ok('viewport_add creates an unverified viewport', vp.ok && vp.result.verified === false);
    const inVp = [{ x: 1300, y: 300 }, { x: 1300 + 10 * M, y: 300 }];   // 283 pt at 1:20 = 2 m
    ok('a measurement inside an unverified viewport is refused', code(await call('measure_preview', { page: 1, kind: 'length', points: inVp })) === 'SCALE_UNVERIFIED');
    const vv = await call('scale_verify', { page: 1, points: inVp, distanceMm: 2000 });
    ok('scale_verify inside the viewport verifies the viewport', vv.ok && vv.result.verified === true && vv.result.source === 'viewport');
    const inVpM = await call('measure_preview', { page: 1, kind: 'length', points: inVp });
    ok('…then the same line measures 2 m at 1:20', inVpM.ok && Math.abs(inVpM.result.length_m - 2) < 1e-9 && inVpM.result.provenance.calibration.source === 'viewport');
    const straddle = await call('measure_preview', { page: 1, kind: 'length', points: [{ x: 1100, y: 300 }, { x: 1300, y: 300 }] });
    ok('a line straddling the viewport edge is refused', code(straddle) === 'STRADDLES_SCALES');

    // ---- writing: takeoff, tagging, review ---------------------------
    const slab = await call('takeoff_item_add', { name: 'Slab', type: 'area', rate: 50 });
    ok('takeoff_item_add creates an item', slab.ok && slab.result.unit === 'm²');
    ok('a volume item without a depth is refused', code(await call('takeoff_item_add', { name: 'Conc', type: 'volume' })) === 'BAD_ARGS');
    const h0 = await g(() => historyIndex);
    const big = [{ x: 100, y: 1000 }, { x: 100 + 10 * M, y: 1000 }, { x: 100 + 10 * M, y: 1000 + 5 * M }, { x: 100, y: 1000 + 5 * M }];
    const ma = await call('measure_add', { page: 1, kind: 'area', points: big, item: slab.result.id, label: 'Ground slab' });
    ok('measure_add draws a 50 m² area and returns its value', ma.ok && Math.abs(ma.result.area_m2 - 50) < 1e-9);
    ok('…as one undo step', (await g(() => historyIndex)) === h0 + 1);
    const ann = await g(() => annotations[annotations.length - 1]);
    ok('the markup is tagged as agent work awaiting review', ann.agent && ann.agent.review === 'pending' && ann.layer === 'Agent');
    ok('…and linked to the item', ann.takeoffItemId === slab.result.id && ann.measLabel === 'Ground slab');
    const hole = [{ x: 200, y: 1100 }, { x: 200 + 2 * M, y: 1100 }, { x: 200 + 2 * M, y: 1100 + 2 * M }, { x: 200, y: 1100 + 2 * M }];
    await call('measure_add', { page: 1, kind: 'area', points: hole, item: slab.result.id, deduction: true });
    const tl = await call('takeoff_list', { item: slab.result.id });
    const row = tl.ok && tl.result.items[0];
    ok('takeoff_list: 50 − 4 = 46 m², × $50 = $2,300', row && Math.abs(row.qty - 46) < 1e-9 && Math.abs(row.amount - 2300) < 1e-6);
    ok('takeoff_list reports 2 shapes awaiting review', row && row.agentPending === 2 && row.unverifiedScale === 0);
    ok('a length cannot feed an area item', code(await call('measure_add', { page: 1, kind: 'length', points: tenM, item: slab.result.id })) === 'INCOMPATIBLE');

    const lights = await call('takeoff_item_add', { name: 'Downlights', type: 'count', rate: 85 });
    const cnt = await call('count_add', { page: 1, points: [{ x: 500, y: 500 }, { x: 550, y: 500 }, { x: 600, y: 500 }], group: 'DL', item: lights.result.id });
    const cl = await call('takeoff_list', { item: lights.result.id });
    ok('count_add: three markers count 3', cnt.ok && cnt.result.ids.length === 3 && cl.result.items[0].qty === 3);

    // ---- undo / redo --------------------------------------------------
    const nBefore = await g(() => annotations.length);
    await call('markup_add', { page: 1, type: 'cloud', points: [{ x: 300, y: 300 }, { x: 400, y: 300 }, { x: 400, y: 400 }, { x: 300, y: 400 }] });
    ok('markup_add adds a cloud', (await g(() => annotations.length)) === nBefore + 1);
    const u = await call('edit_undo', {});
    ok('edit_undo takes it back', u.ok && u.result.undone && (await g(() => annotations.length)) === nBefore);
    await call('edit_redo', {});
    ok('edit_redo puts it back', (await g(() => annotations.length)) === nBefore + 1);

    // ---- batches: all or nothing, one undo step ----------------------
    const n1 = await g(() => annotations.length), h1 = await g(() => historyIndex);
    const failB = await batch([
      { tool: 'markup_add', args: { page: 1, type: 'text', points: [{ x: 300, y: 600 }], text: 'Check' } },
      { tool: 'measure_add', args: { page: 1, kind: 'length', points: [{ x: 10, y: 10 }, { x: 9999, y: 10 }] } },
    ]);
    ok('a failing batch reports the step that failed', !failB.ok && failB.failedStep === 2 && failB.rolledBack === true && failB.error.code === 'OUT_OF_PAGE');
    ok('…and rolls back the steps before it', (await g(() => annotations.length)) === n1 && (await g(() => historyIndex)) === h1);
    const okB = await batch([
      { tool: 'markup_add', args: { page: 1, type: 'text', points: [{ x: 300, y: 600 }], text: 'Check this' } },
      { tool: 'markup_add', args: { page: 1, type: 'arrow', points: [{ x: 280, y: 640 }, { x: 330, y: 700 }] } },
      { tool: 'measure_add', args: { page: 1, kind: 'length', points: tenM } },
    ]);
    ok('a good batch runs every step', okB.ok && okB.results.length === 3 && (await g(() => annotations.length)) === n1 + 3);
    ok('…as ONE undo step', (await g(() => historyIndex)) === h1 + 1);
    await call('edit_undo', {});
    ok('…so one undo removes the whole batch', (await g(() => annotations.length)) === n1);
    ok('a batch cannot contain undo', code(await batch([{ tool: 'edit_undo', args: {} }])) === 'BAD_ARGS');
    const sc = await g(() => JSON.stringify(pageCalibrations));
    const failCal = await batch([
      { tool: 'scale_set', args: { page: 6, ratio: 50 } },
      { tool: 'markup_add', args: { page: 6, type: 'cloud', points: [{ x: 1, y: 1 }] } },
    ]);
    ok('a failed batch also undoes a scale it set', !failCal.ok && (await g(() => JSON.stringify(pageCalibrations))) === sc);

    // ---- markup validation + update + delete --------------------------
    ok('markup_add refuses an unknown style property', code(await call('markup_add', { page: 1, type: 'rectangle', points: [{ x: 1, y: 1 }, { x: 50, y: 50 }], props: { onclick: 'x' } })) === 'BAD_ARGS');
    ok('markup_add refuses text without text', code(await call('markup_add', { page: 1, type: 'text', points: [{ x: 1, y: 1 }] })) === 'BAD_ARGS');
    const slabId = ma.result.id;
    const upBad = await call('markup_update', { id: slabId, points: bow });
    ok('markup_update re-checks a measured shape (crossed polygon refused)', code(upBad) === 'BAD_GEOMETRY');
    ok('…and leaves it untouched', (await g(id => annotations.find(a => a.id === id).points.length, slabId)) === 4
       && JSON.stringify(await g(() => annotations.find(a => a.measLabel === 'Ground slab').points)) === JSON.stringify(big));
    const del = await call('markup_delete', { ids: [slabId, 'nope'] });
    ok('markup_delete with one bad id deletes nothing', code(del) === 'NOT_FOUND' && (await g(id => !!annotations.find(a => a.id === id), slabId)));

    // ---- a person accepts agent work ---------------------------------
    const pend = await g(() => annotations.filter(a => a.agent && a.agent.review === 'pending').length);
    await g(() => { selectedAnnotationId = annotations.find(a => a.agent).id; openPropertiesPanel(true); });
    const banner = await g(() => document.getElementById('panel-content').innerText);
    ok('the Properties panel shows the agent review banner', /awaiting review/i.test(banner));
    await g(() => agentAcceptMarkups(null));
    const after = await call('markup_list', { agentOnly: true });
    ok('Accept all marks every agent markup accepted', pend > 0 && after.ok && after.result.markups.every(m => m.agent.review === 'accepted'));
    ok('…and moves them off the Agent layer', after.result.markups.every(m => m.layer !== 'Agent'));

    // ---- title block scale detection ---------------------------------
    const op = await page.evaluate(async b64 => datum.call('doc_open', { data: b64, filename: 'titleblock.pdf' }),
      fs.readFileSync(titleBlockFile).toString('base64'));
    ok('doc_open opens a PDF from base64', op.ok && op.result.pages === 2);
    const d1 = await call('scale_detect', { page: 1 });
    ok('scale_detect reads "SCALE 1:100 @ A1" on an A1 sheet', d1.ok && d1.result.ratio === 100 && d1.result.paper === 'A1' && !d1.result.warnings.length);
    const d2 = await call('scale_detect', { page: 2 });
    ok('…and warns the same note on an A3 sheet reads 1:200', d2.ok && d2.result.effectiveRatio === 200 && d2.result.warnings.length === 1);
    // Opening a fresh set runs Datum's own title-block auto-calibration. It must
    // read the A3 sheet as 1:200, and an agent must still treat it as unverified.
    await page.waitForFunction(() => Object.keys(pageCalibrations).length === 2, null, { timeout: 15000 }).catch(() => {});
    const a1 = await call('scale_get', { page: 1 }), a3 = await call('scale_get', { page: 2 });
    ok('auto-calibration reads the A1 sheet as 1:100', a1.ok && a1.result.scale === '1:100' && a1.result.origin === 'title-block');
    ok('auto-calibration reads the same note on the A3 sheet as 1:200', a3.ok && a3.result.scale === '1:200');
    ok('an auto-read scale is not trusted for agent measurement', a3.ok && a3.result.trusted === false);

    ok('no page errors', errors.length === 0);
    ok('no unexpected dialogs', dialogs.length === 0);
  } finally {
    await browser.close();
  }
  return report('agent command API (window.datum)', checks,
    (errors.length || dialogs.length) ? { errors: errors.join(' | '), dialogs: dialogs.join(' | ') } : {});
}
