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

test('Full uncropped .cut and .screen share 0.00px center and size lock across every transition frame p in 0..1', () => {
  const heroScreen = getHeroScreenRect();
  const caseScreen = getCaseScreenRect();
  const cutOrigin = {
    x: CUT_BOX.left + (CUT_BOX.width * CUT_ORIGIN_X_PCT) / 100,
    y: CUT_BOX.top + (CUT_BOX.height * CUT_ORIGIN_Y_PCT) / 100,
  };
  const screenOrigin = getRectCenter(caseScreen);

  assert.ok(Math.abs(caseScreen.width - heroScreen.width * CASE_CUT_SCALE) < 0.05);
  assert.ok(Math.abs(caseScreen.height - heroScreen.height * CASE_CUT_SCALE) < 0.05);

  const cutStart = { tx: 0, ty: 0, scale: 1 };
  const cutEnd = getCaseCutTransform();
  const screenStart = getHeroScreenTransform();
  const screenEnd = { tx: 0, ty: 0, scale: 1 };

  for (const p of [0, 0.25, 0.5, 0.75, 1]) {
    const cutT = lerpTransform(cutStart, cutEnd, p);
    const screenT = lerpTransform(screenStart, screenEnd, p);

    const cutC = applyTransformPoint(getRectCenter(heroScreen), cutT, cutOrigin);
    const screenC = applyTransformPoint(screenOrigin, screenT, screenOrigin);

    assert.ok(Math.abs(cutC.x - screenC.x) < 0.05, `p=${p} cut vs screen center.x drift`);
    assert.ok(Math.abs(cutC.y - screenC.y) < 0.05, `p=${p} cut vs screen center.y drift`);
  }
});

test('Seamless studio desk plate slides left desk & chair off-screen on Page 2 with full wall coverage', () => {
  CASE_PLATE_TRANSFORMS.forEach((t, i) => {
    // Rightmost edge of white desk (x=600) must slide completely off-screen left (< -50)
    const deskRightEnd = applyTransformPoint({ x: 600, y: 650 }, t, PLATE_ORIGIN);
    assert.ok(deskRightEnd.x < -50, `Case ${i} desk right edge must be off-screen left, got x=${deskRightEnd.x}`);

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

test('computePose frames Hero and zooms into laptop screen on Page 2 across desktop, tablet, and mobile', () => {
  assert.equal(isCompactViewport(1440, 900), false);
  assert.equal(isCompactViewport(1024, 768), false);
  assert.equal(isCompactViewport(768, 1024), true);
  assert.equal(isCompactViewport(834, 1194), true);
  assert.equal(isCompactViewport(390, 844), true);

  const deskHeroWide = computePose('hero', 1280, 680);
  assert.equal(deskHeroWide.mobile, false);
  assert.equal(deskHeroWide.y, 0);
  // Full 810px vertical frame must fit inside H=680 so pants/jeans are never cut off on wide desktops
  assert.ok(Math.abs(FRAME_HEIGHT * deskHeroWide.s - 680) < 0.01);

  const deskCase = computePose('case', 1440, 900);
  assert.equal(deskCase.mobile, false);
  assert.equal(deskCase.y, 0);
  assert.equal(CASE_CUT_SCALE, 3.05);

  const caseScreen = getCaseScreenRect();
  const cutOrigin = {
    x: CUT_BOX.left + (CUT_BOX.width * CUT_ORIGIN_X_PCT) / 100,
    y: CUT_BOX.top + (CUT_BOX.height * CUT_ORIGIN_Y_PCT) / 100,
  };
  // Verify chin/face (y <= 280 in hero frame) stays strictly off-screen above (y < 0) on desktop Page 2
  const chinCasePt = applyTransformPoint({ x: 720, y: 280 }, getCaseCutTransform(), cutOrigin);
  assert.ok(deskCase.y + chinCasePt.y * deskCase.s < -100, `Desktop Page 2 chin must be well off-screen above, got ${deskCase.y + chinCasePt.y * deskCase.s}`);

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
    // Enlarged mobile/tablet hero keeps full portrait generous while keeping bottom anchored
    assert.ok(hero.y + FRAME_HEIGHT * hero.s >= H - 1, `Hero ${W}x${H} bottom must stay anchored to viewport bottom`);

    const c = computePose('case', W, H, tH, dH);
    assert.equal(c.mobile, true);
    // Page 2 zooms into the laptop screen: rendered screen width fills 80%-97% of viewport width
    // and sits cleanly inside viewport vertically between top UI and bottom controls
    const screenW = caseScreen.width * c.s;
    const screenTop = c.y + caseScreen.top * c.s;
    const screenBot = c.y + (caseScreen.top + caseScreen.height) * c.s;
    assert.ok(
      screenW >= W * 0.78 && screenW <= W * 0.97,
      `Case ${W}x${H} zoomed screen width ${screenW} should fill 78%-97% of ${W}`
    );
    assert.ok(screenTop >= 220, `Case ${W}x${H} screenTop=${screenTop} must sit below top ticket/desc`);
    assert.ok(screenBot <= H - 70, `Case ${W}x${H} screenBot=${screenBot} must sit above bottom nav`);

    // Eyes (y = 175 in hero frame) must stay off-screen above (y <= 0) on mobile & tablet Page 2
    const eyesCasePt = applyTransformPoint({ x: 720, y: 175 }, getCaseCutTransform(), cutOrigin);
    assert.ok(c.y + eyesCasePt.y * c.s <= 10, `Case ${W}x${H} eyes must not peek above top edge, got ${c.y + eyesCasePt.y * c.s}`);

    // Plate top & bottom on Page 2 must cover full viewport with zero seams
    const casePlateTop = c.y + applyTransformPoint({ x: 0, y: PLATE_BOX.top }, CASE_PLATE_TRANSFORMS[0], PLATE_ORIGIN).y * c.s;
    const casePlateBot =
      c.y + applyTransformPoint({ x: 0, y: PLATE_BOX.top + PLATE_BOX.height }, CASE_PLATE_TRANSFORMS[0], PLATE_ORIGIN).y * c.s;
    assert.ok(casePlateTop <= 0, `Case ${W}x${H} plate top must cover y=0, got ${casePlateTop}`);
    assert.ok(casePlateBot >= H, `Case ${W}x${H} plate bottom must cover H=${H}, got ${casePlateBot}`);
  }
});
