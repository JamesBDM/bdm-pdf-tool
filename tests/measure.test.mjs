// Measurement and take-off maths — the numbers a BOQ rests on.
//
// These call Datum's own geometry, calibration and take-off functions with
// shapes whose answers are known by hand, so a change that shifts a quantity
// by a millimetre shows up here before it shows up in an estimate.
//
// Page space is PDF points (72 per inch). At 1:N on a true-size sheet one
// real millimetre is (72 / 25.4) / N points — so at 1:100 a 10 m line is
// 283.46 pt long.
import { openApp, report } from './harness.mjs';

const close = (a, b, tol = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

export async function measurementMaths(port, pdfFile) {
  const { browser, page, errors } = await openApp(port, pdfFile);
  const checks = [];
  const ok = (name, cond) => checks.push([name, !!cond]);
  try {
    // ---- pure geometry ------------------------------------------------
    const g = await page.evaluate(() => {
      const rect = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
      const L = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 100 }, { x: 0, y: 100 }];
      return {
        rect: getPolygonArea(rect), rectRev: getPolygonArea(rect.slice().reverse()), L: getPolygonArea(L),
        open: _polyPerimeterPx(rect, false), closed: _polyPerimeterPx(rect, true), perim: getPerimeter(rect),
        centroid: getCentroid(rect)
      };
    });
    ok('rectangle area 100 × 50 = 5000', g.rect === 5000);
    ok('area is the same either way round', g.rectRev === 5000);
    ok('concave L-shape area = 6400 (shoelace, not bounding box)', g.L === 6400);
    ok('open run of a rectangle = 250 (no closing edge)', g.open === 250);
    ok('closed perimeter = 300', g.closed === 300 && g.perim === 300);
    ok('centroid of the rectangle is its middle', g.centroid.x === 50 && g.centroid.y === 25);

    // ---- calibration formula + scale guessing -------------------------
    const c = await page.evaluate(() => {
      const ppm100 = (72 / 25.4) / 100;
      return {
        tenMetres: 10000 * ppm100,
        g100: guessScale(10000 * ppm100, 10000),
        g75: guessScale(10000 * (72 / 25.4) / 75, 10000),
        gNear: guessScale(10000 * ppm100 * 1.02, 10000),     // 2% long → still 1:100... reads ~1:98
        gFar: guessScale(10000 * ppm100 * 1.10, 10000),      // 10% long → not snapped
      };
    });
    ok('10 m at 1:100 is 283.46 pt', close(c.tenMetres, 283.4645669, 1e-9));
    ok('guessScale recognises 1:100', c.g100 === '1:100');
    ok('guessScale keeps 1:75 (not rounded to a neighbour)', c.g75 === '1:75');
    ok('guessScale snaps within 3%', c.gNear === '1:100');
    ok('guessScale does not snap at 10% off', c.gFar !== '1:100' && c.gFar !== '1:90');

    // ---- scale resolution: viewport → page → borrowed default ----------
    const r = await page.evaluate(() => {
      const ppm = n => (72 / 25.4) / n;
      pageCalibrations = { 0: { pixelsPerMm: ppm(100), scale: '1:100' } };
      defaultCalibration = { pixelsPerMm: ppm(50), scale: '1:50' };
      viewports = [{ id: 'vp1', page: 0, rect: { x: 100, y: 100, w: 200, h: 200 }, pixelsPerMm: ppm(20), scale: '1:20' }];
      const out = {
        inVp: _calFor(0, { x: 150, y: 150 }).scale,
        edgeVp: _calFor(0, { x: 300, y: 300 }).scale,
        outVp: _calFor(0, { x: 400, y: 150 }).scale,
        noPt: _calFor(0, null).scale,
        otherPage: _calFor(1, { x: 150, y: 150 }).scale,
      };
      defaultCalibration = null;
      out.none = _calFor(1, null);
      out.label10m = (pageCalibrations[0] = { pixelsPerMm: ppm(100), scale: '1:100' }, getCalibratedLabel(10000 * ppm(100), 0, null));
      out.label1m = getCalibratedLabel(1000 * ppm(100), 0, null);
      out.label999 = getCalibratedLabel(999 * ppm(100), 0, null);
      out.labelNone = getCalibratedLabel(100, 1, null);
      out.area100 = getCalibratedArea(Math.pow(10000 * ppm(100), 2), 0, null);
      out.areaNone = getCalibratedArea(100, 1, null);
      viewports = []; pageCalibrations = {};
      return out;
    });
    ok('a point inside a viewport uses the viewport scale', r.inVp === '1:20');
    ok('a point on the viewport edge counts as inside', r.edgeVp === '1:20');
    ok('outside the viewport the page scale applies', r.outVp === '1:100' && r.noPt === '1:100');
    ok('a page with no scale borrows the last scale set', r.otherPage === '1:50');
    ok('with nothing set there is no scale at all', r.none === null || r.none === undefined);
    ok('labels: 10 m → "10.00m"', r.label10m === '10.00m');
    ok('labels: 1000 mm → "1.00m"', r.label1m === '1.00m');
    ok('labels: 999 mm → "999mm"', r.label999 === '999mm');
    ok('labels: uncalibrated reads "Not calibrated", never px', r.labelNone === 'Not calibrated' && r.areaNone === 'Not calibrated');
    ok('areas: 10 m × 10 m → "100.00m²"', r.area100 === '100.00m²');

    // ---- title-block scale reader --------------------------------------
    const d = await page.evaluate(() => ({
      explicit: _detectScaleFromText('GROUND FLOOR PLAN   SCALE 1:100 @ A1   DRG A-101'),
      equals: _detectScaleFromText('Scale = 1:200'),
      freq: _detectScaleFromText('DETAIL 1:20   SECTION 1:50   PLAN 1:50'),
      odd: _detectScaleFromText('ratio 1:33 and 1:7'),
      none: _detectScaleFromText('no scale here'),
      onA1: _detectScaleFromText('SCALE 1:100 @ A1', 841),
      onA3: _detectScaleFromText('SCALE 1:100 @ A1', 420),
      onA3b: _detectScaleFromText('SCALE 1:50 @ A1', 420.2),
    }));
    ok('reads "SCALE 1:100" explicitly', d.explicit && d.explicit.ratio === 100 && d.explicit.method === 'explicit');
    ok('reads "Scale = 1:200"', d.equals && d.equals.ratio === 200);
    ok('without a SCALE label, takes the most frequent common 1:N', d.freq && d.freq.ratio === 50 && d.freq.method === 'frequency');
    ok('ignores uncommon ratios', d.odd === null);
    ok('returns nothing when there is no scale', d.none === null);
    ok('"1:100 @ A1" on an A1 sheet stays 1:100', d.onA1.ratio === 100 && d.onA1.paper === 'A1' && !d.onA1.effectiveRatio);
    ok('"1:100 @ A1" on an A3 sheet reads 1:200', d.onA3.effectiveRatio === 200);
    ok('"1:50 @ A1" on an A3 sheet reads 1:100', d.onA3b.effectiveRatio === 100);

    // ---- take-off quantities --------------------------------------------
    const t = await page.evaluate(() => {
      const ppm = n => (72 / 25.4) / n;
      const P = 1000 * ppm(100);          // one metre on the sheet, at 1:100
      const sq = (x, y, m) => [{ x, y }, { x: x + m * P, y }, { x: x + m * P, y: y + m * P }, { x, y: y + m * P }];
      pageCalibrations = { 0: { pixelsPerMm: ppm(100), scale: '1:100' } };
      defaultCalibration = null;
      viewports = [{ id: 'vp', page: 0, rect: { x: 1500, y: 100, w: 600, h: 600 }, pixelsPerMm: ppm(20), scale: '1:20' }];
      takeoffItems = [
        { id: 'len', name: 'Skirting', resultType: 'length', rate: 20, markup: 10, factor: 0 },
        { id: 'area', name: 'Slab', resultType: 'area', rate: 0, factor: 0,
          subItems: [{ id: 's1', name: 'Mesh', basis: 'area', rate: 10 }, { id: 's2', name: 'Edge form', basis: 'perimeter', rate: 5 }] },
        { id: 'vert', name: 'Wall lining', resultType: 'vertical', rate: 0, factor: 2700 },
        { id: 'vol', name: 'Concrete', resultType: 'volume', rate: 0, factor: 200 },
        { id: 'cnt', name: 'Downlights', resultType: 'count', rate: 0, factor: 0 },
        { id: 'nofac', name: 'Render', resultType: 'vertical', rate: 0, factor: 0 },
        { id: 'man', name: 'Site sign', manual: true, manualQty: 3, unit: 'item', rate: 100, markup: 10 },
        { id: 'vpi', name: 'Detail kerb', resultType: 'length', rate: 0, factor: 0 },
        { id: 'unc', name: 'Uncal', resultType: 'length', rate: 0, factor: 0 },
      ];
      annotations = [
        { id: 'l1', type: 'measure', page: 0, points: [{ x: 0, y: 900 }, { x: 10 * P, y: 900 }], takeoffItemId: 'len' },
        { id: 'l2', type: 'polyline', page: 0, points: [{ x: 0, y: 950 }, { x: 3 * P, y: 950 }, { x: 3 * P, y: 950 + 2 * P }], takeoffItemId: 'len' },
        { id: 'a1', type: 'area', page: 0, points: sq(0, 0, 10), takeoffItemId: 'area', takeoffExtraIds: ['vol'] },
        { id: 'a2', type: 'area', page: 0, points: sq(P, P, 2), takeoffItemId: 'area', isDeduction: true },
        { id: 'v1', type: 'polyline', page: 0, points: [{ x: 0, y: 980 }, { x: 10 * P, y: 980 }], takeoffItemId: 'vert' },
        { id: 'v2', type: 'measure', page: 0, points: [{ x: 0, y: 990 }, { x: 5 * P, y: 990 }], takeoffItemId: 'vert', takeoffFactor: 3000 },
        { id: 'c1', type: 'count', page: 0, points: [{ x: 5, y: 5 }], takeoffItemId: 'cnt' },
        { id: 'c2', type: 'count', page: 0, points: [{ x: 6, y: 5 }], takeoffItemId: 'cnt' },
        { id: 'c3', type: 'count', page: 0, points: [{ x: 7, y: 5 }], takeoffItemId: 'cnt' },
        { id: 'c4', type: 'count', page: 0, points: [{ x: 8, y: 5 }], takeoffItemId: 'cnt', isDeduction: true },
        { id: 'n1', type: 'polyline', page: 0, points: [{ x: 0, y: 995 }, { x: P, y: 995 }], takeoffItemId: 'nofac' },
        // 283.46 pt inside the 1:20 viewport is 2 m, not 10 m
        { id: 'vp1', type: 'measure', page: 0, points: [{ x: 1600, y: 200 }, { x: 1600 + 10 * P, y: 200 }], takeoffItemId: 'vpi' },
        { id: 'u1', type: 'measure', page: 3, points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], takeoffItemId: 'unc' },
      ];
      const q = id => computeTakeoffQty(takeoffItems.find(i => i.id === id));
      const res = {
        len: q('len'), area: q('area'), vert: q('vert'), vol: q('vol'), cnt: q('cnt'), nofac: q('nofac'),
        man: q('man'), manZone: computeTakeoffQty(takeoffItems.find(i => i.id === 'man'), () => true),
        vpi: q('vpi'), unc: q('unc'),
        filtered: computeTakeoffQty(takeoffItems.find(i => i.id === 'len'), a => a.id === 'l1'),
      };
      annotations = []; takeoffItems = []; viewports = []; pageCalibrations = {};
      return res;
    });
    const near = (a, b) => close(a, b, 1e-9);
    ok('length: 10 m + (3 m + 2 m polyline) = 15 m', near(t.len.qty, 15));
    ok('length amount: 15 m × $20 × 1.10 markup = $330', near(t.len.amount, 330));
    ok('area: 100 m² − 4 m² deduction = 96 m²', near(t.area.qty, 96));
    ok('area perimeter counts the opening too (40 + 8 = 48 m)', near(t.area.perimM, 48));
    ok('assembly: 96 m² × $10 + 48 m × $5 = $1,200', near(t.area.amount, 1200));
    ok('vertical: 10 m × 2.7 m + 5 m × 3.0 m (shape override) = 42 m²', near(t.vert.qty, 42));
    ok('volume via a second link: 100 m² × 0.2 m = 20 m³', near(t.vol.qty, 20));
    ok('count: 3 − 1 deduction = 2', t.cnt.qty === 2);
    ok('a vertical item with no height is flagged, not zeroed silently', t.nofac.needsFactor === true && t.nofac.uncal === true);
    ok('manual item: 3 × $100 × 1.10 = $330', near(t.man.qty, 3) && near(t.man.amount, 330));
    ok('manual items drop out of zone/page subtotals', t.manZone.qty === 0);
    ok('a shape inside a 1:20 viewport measures at 1:20 (2 m)', near(t.vpi.qty, 2));
    ok('a shape on an uncalibrated page is flagged uncalibrated', t.unc.uncal === true && t.unc.qty === 0);
    ok('a shape filter narrows the quantity (10 m of 15 m)', near(t.filtered.qty, 10));

    ok('no page errors', errors.length === 0);
  } finally {
    await browser.close();
  }
  return report('measurement + take-off maths', checks, errors.length ? { errors: errors.join(' | ') } : {});
}
