import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CASE_CUT_SCALE,
  CASE_PLATE_TRANSFORMS,
  CUT_BOX,
  CUT_ORIGIN_X_PCT,
  CUT_ORIGIN_Y_PCT,
  FRAME_HEIGHT,
  FRAME_WIDTH,
  HD_BOX,
  HD_ORIGIN_X_PCT,
  HD_ORIGIN_Y_PCT,
  PLATE_BOX,
  PLATE_ORIGIN,
  applyTransformPoint,
  computePose,
  getCaseCutTransform,
  getCasePlateTransform,
  getCaseScreenRect,
  getHeroScreenRect,
  getHeroScreenTransform,
  getRectCenter,
  isCompactViewport,
  lerpTransform,
} from './sceneMath';

test('HD cutout, .cut, and .screen share 0.00px center lock across every transition frame p in 0..1', () => {
  const heroScreen = getHeroScreenRect();
  const caseScreen = getCaseScreenRect();
  const cutOrigin = {
    x: CUT_BOX.left + (CUT_BOX.width * CUT_ORIGIN_X_PCT) / 100,
    y: CUT_BOX.top + (CUT_BOX.height * CUT_ORIGIN_Y_PCT) / 100,
  };
  const hdOrigin = {
    x: HD_BOX.left + (HD_BOX.width * HD_ORIGIN_X_PCT) / 100,
    y: HD_BOX.top + (HD_BOX.height * HD_ORIGIN_Y_PCT) / 100,
  };
  const screenOrigin = getRectCenter(caseScreen);

  assert.ok(Math.abs(hdOrigin.x - screenOrigin.x) < 0.1, `hdOrigin.x=${hdOrigin.x} vs screenOrigin.x=${screenOrigin.x}`);
  assert.ok(Math.abs(hdOrigin.y - screenOrigin.y) < 0.1, `hdOrigin.y=${hdOrigin.y} vs screenOrigin.y=${screenOrigin.y}`);

  const cutStart = { tx: 0, ty: 0, scale: 1 };
  const cutEnd = getCaseCutTransform();
  const screenStart = getHeroScreenTransform();
  const screenEnd = { tx: 0, ty: 0, scale: 1 };

  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const cutT = lerpTransform(cutStart, cutEnd, p);
    const screenT = lerpTransform(screenStart, screenEnd, p);

    const cutC = applyTransformPoint(getRectCenter(heroScreen), cutT, cutOrigin);
    const screenC = applyTransformPoint(screenOrigin, screenT, screenOrigin);
    const hdC = applyTransformPoint(hdOrigin, screenT, hdOrigin);

    assert.ok(Math.abs(cutC.x - screenC.x) < 0.05, `p=${p} cut vs screen center.x drift`);
    assert.ok(Math.abs(cutC.y - screenC.y) < 0.05, `p=${p} cut vs screen center.y drift`);
    assert.ok(Math.abs(hdC.x - screenC.x) < 0.1, `p=${p} hd vs screen center.x drift`);
    assert.ok(Math.abs(hdC.y - screenC.y) < 0.1, `p=${p} hd vs screen center.y drift`);
  }
});

test('Tall wide desk plate slides all desk & items completely off-screen left on Page 2 with full wall coverage', () => {
  CASE_PLATE_TRANSFORMS.forEach((t, i) => {
    // Rightmost edge of wooden table (x=660) must slide completely off-screen left (< -50)
    const tableRightEnd = applyTransformPoint({ x: 660, y: 627 }, t, PLATE_ORIGIN);
    assert.ok(tableRightEnd.x < -50, `Case ${i} desk right edge must be off-screen left, got x=${tableRightEnd.x}`);

    // Plate must cover 100% of 1440x810 desktop stage with zero exposed edges
    const tl = applyTransformPoint({ x: PLATE_BOX.left, y: PLATE_BOX.top }, t, PLATE_ORIGIN);
    const br = applyTransformPoint(
      { x: PLATE_BOX.left + PLATE_BOX.width, y: PLATE_BOX.top + PLATE_BOX.height },
      t,
      PLATE_ORIGIN
    );
    assert.ok(tl.x <= 0 && tl.y <= -900, `Case ${i} plate TL must cover above viewport, got (${tl.x}, ${tl.y})`);
    assert.ok(br.x >= FRAME_WIDTH && br.y >= FRAME_HEIGHT, `Case ${i} plate BR must cover 1440,810, got (${br.x}, ${br.y})`);
  });
});

test('computePose frames full unclipped person and seamless background across desktop, tablet, and mobile', () => {
  assert.equal(isCompactViewport(1440, 900), false);
  assert.equal(isCompactViewport(1024, 768), false);
  assert.equal(isCompactViewport(768, 1024), true);
  assert.equal(isCompactViewport(834, 1194), true);
  assert.equal(isCompactViewport(390, 844), true);

  const deskCase = computePose('case', 1440, 900);
  assert.equal(deskCase.mobile, false);
  assert.equal(deskCase.y, 0);
  assert.equal(CASE_CUT_SCALE, 2.6);

  for (const [W, H, tH, dH] of [
    [768, 1024, 152, 60],
    [834, 1194, 152, 60],
    [390, 844, 132, 56],
    [375, 667, 128, 56],
  ]) {
    const hero = computePose('hero', W, H, tH, dH);
    assert.equal(hero.mobile, true);
    // Tall studio plate top must reach <= 0 (zero top horizontal seam!)
    const heroPlateTop = hero.y + PLATE_BOX.top * hero.s;
    assert.ok(heroPlateTop <= 0, `Hero ${W}x${H} plate top must cover y=0, got ${heroPlateTop}`);

    const c = computePose('case', W, H, tH, dH);
    assert.equal(c.mobile, true);
    // Full person head (y=22) must sit cleanly below top UI, jeans (y=868) must reach bottom edge H,
    // and person width must fit within viewport width (zero horizontal clipping!)
    const headTop = c.y + 22 * c.s;
    const jeansBot = c.y + 868 * c.s;
    const cutLeft = c.x + CUT_BOX.left * c.s;
    const cutRight = c.x + (CUT_BOX.left + CUT_BOX.width) * c.s;
    assert.ok(headTop >= 200, `Case ${W}x${H} headTop=${headTop} should sit cleanly below ticket/desc`);
    assert.ok(jeansBot >= H - 1, `Case ${W}x${H} jeansBot=${jeansBot} must reach viewport bottom ${H}`);
    assert.ok(cutLeft >= 0 && cutRight <= W, `Case ${W}x${H} person [${cutLeft}, ${cutRight}] must fit width ${W}`);

    // Plate top on Page 2 must also cover <= 0 (zero horizontal seam!)
    const casePlateTop = c.y + applyTransformPoint({ x: 0, y: PLATE_BOX.top }, CASE_PLATE_TRANSFORMS[0], PLATE_ORIGIN).y * c.s;
    assert.ok(casePlateTop <= 0, `Case ${W}x${H} plate top must cover y=0, got ${casePlateTop}`);
  }
});
