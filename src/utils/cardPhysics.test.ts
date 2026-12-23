import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LANYARD_ANCHOR_X,
  LANYARD_RIGID_LENGTH,
  LANYARD_STRAP_END_Y,
  LANYARD_SWIVEL_Y,
  computeCardTransforms,
  createCardPhysicsState,
  grabCard,
  isAngleBackFacing,
  moveHeldCard,
  releaseCard,
  stepCardPhysics,
} from './cardPhysics';

test('Pulling card stretches ONLY the white fabric strap while keeping rigid D-ring locked to 0.00px', () => {
  const s = createCardPhysicsState();
  grabCard(s, 20, 10);
  moveHeldCard(s, -240, 180);

  for (let i = 0; i < 45; i++) {
    stepCardPhysics(s, 1 / 60);
  }

  assert.ok(s.x < -210, `Expected card pulled left toward -240, got x=${s.x}`);
  assert.ok(s.y > 150, `Expected card pulled down toward 180, got y=${s.y}`);

  const tr = computeCardTransforms(s);
  assert.ok(tr.strapAngleDeg > 15, `Expected clockwise strap angle > 15deg, got ${tr.strapAngleDeg}`);
  assert.equal(tr.ringAngleDeg, tr.strapAngleDeg, 'Rigid D-ring must stay aligned with fabric strap');
  assert.equal(tr.ringX, tr.pouchX, 'Swivel upper and lower collars must share exact X');
  assert.equal(tr.ringY, tr.pouchY, 'Swivel upper and lower collars must share exact Y');

  const rad = (tr.strapAngleDeg * Math.PI) / 180;
  const fabricBottomLen = LANYARD_STRAP_END_Y * tr.fabricScaleY;
  const fabricEndX = LANYARD_ANCHOR_X - fabricBottomLen * Math.sin(rad);
  const fabricEndY = fabricBottomLen * Math.cos(rad);

  const ringTopX = LANYARD_ANCHOR_X + tr.ringX + LANYARD_RIGID_LENGTH * Math.sin(rad);
  const ringTopY = LANYARD_SWIVEL_Y + tr.ringY - LANYARD_RIGID_LENGTH * Math.cos(rad);

  assert.ok(
    Math.hypot(fabricEndX - ringTopX, fabricEndY - ringTopY) < 0.001,
    `Fabric bottom (${fabricEndX.toFixed(3)}, ${fabricEndY.toFixed(3)}) must lock to rigid D-ring top (${ringTopX.toFixed(3)}, ${ringTopY.toFixed(3)})`
  );

  assert.ok(tr.fabricScaleY > 1.4, `Expected fabric strap to stretch > 1.4x, got ${tr.fabricScaleY}`);
  const rigidMeasuredLen = Math.hypot(
    LANYARD_ANCHOR_X + tr.ringX - ringTopX,
    LANYARD_SWIVEL_Y + tr.ringY - ringTopY
  );
  assert.ok(Math.abs(rigidMeasuredLen - LANYARD_RIGID_LENGTH) < 0.001);
});

test('Idle breathing sway keeps fabric strap unstretched (scaleY === 1) and all joints locked', () => {
  const s = createCardPhysicsState();
  for (let i = 0; i < 40; i++) stepCardPhysics(s, 1 / 60);
  const tr = computeCardTransforms(s);

  assert.ok(Math.abs(tr.fabricScaleY - 1) < 0.0001, `Idle sway must not stretch strap, got ${tr.fabricScaleY}`);
  assert.ok(Math.abs(tr.strapAngleDeg) > 0.1, 'Idle sway should gently animate angle');
  assert.equal(tr.ringX, tr.pouchX);
  assert.equal(tr.ringY, tr.pouchY);
});

test('Quick tap/click spins the clasp & card 180 deg around the metal swivel collar', () => {
  const s = createCardPhysicsState();
  assert.equal(isAngleBackFacing(s.spinY), false);

  grabCard(s, 15, 0);
  releaseCard(s, 0, 0);
  for (let i = 0; i < 180; i++) {
    stepCardPhysics(s, 1 / 60);
  }

  assert.equal(isAngleBackFacing(s.spinY), true, `Expected back-facing after tap flip, spinY=${s.spinY}`);
  const norm1 = ((s.spinY % 360) + 360) % 360;
  assert.ok(Math.abs(norm1 - 180) < 6, `Expected settled flat near 180deg, got ${norm1}`);

  grabCard(s, 15, 0);
  releaseCard(s, 0, 0);
  for (let i = 0; i < 180; i++) {
    stepCardPhysics(s, 1 / 60);
  }
  assert.equal(isAngleBackFacing(s.spinY), false, `Expected front-facing after second tap, spinY=${s.spinY}`);
});

test('Throwing card sideways launches velocity, flips in 3D at swivel, and settles flat on front or back', () => {
  const s = createCardPhysicsState();
  grabCard(s, 40, -10);
  moveHeldCard(s, -160, 40);
  for (let i = 0; i < 8; i++) stepCardPhysics(s, 1 / 60);

  releaseCard(s, 1450, -320);

  let sawBack = false;
  let maxRight = -Infinity;
  for (let i = 0; i < 360; i++) {
    stepCardPhysics(s, 1 / 60);
    if (isAngleBackFacing(s.spinY)) sawBack = true;
    if (s.x > maxRight) maxRight = s.x;
  }

  assert.ok(sawBack, 'Strong sideways throw must flip the card onto its back side');
  assert.ok(maxRight > 120, `Throw should launch card across to right, maxRight=${maxRight}`);
  assert.ok(Math.abs(s.x) < 12 && Math.abs(s.y) < 12, `Expected settled near origin, got (${s.x}, ${s.y})`);
  const mod180 = Math.abs(((s.spinY % 180) + 180) % 180);
  const distFromFlat = Math.min(mod180, 180 - mod180);
  assert.ok(distFromFlat < 6, `Card must settle flat on front or back, distFromFlat=${distFromFlat}`);
});
