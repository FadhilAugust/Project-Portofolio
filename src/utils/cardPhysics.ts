export interface CardPhysicsState {
  /** Swivel collar displacement from hanging rest position in badge local px */
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Subtle secondary pendulum whip of the clasp & card below the swivel (degrees) */
  subAngle: number;
  subVel: number;
  /** Unwrapped 3D Y-axis spin angle at the metal swivel collar (degrees): 0 = front, 180 = back */
  spinY: number;
  spinVelY: number;
  /** 3D X-axis pitch tilt at the swivel collar (degrees) */
  tiltX: number;
  tiltVelX: number;
  /** Pointer interaction state */
  dragging: boolean;
  targetX: number;
  targetY: number;
  grabOffsetX: number;
  grabOffsetY: number;
  dragDistance: number;
  /** Elapsed time for subtle idle breathing sway */
  idleTime: number;
}

export interface CardRenderTransforms {
  /** White fabric lanyard rotation around top ceiling anchor (291, 0) in degrees */
  strapAngleDeg: number;
  /**
   * Elastic vertical stretch ratio applied ONLY to the white fabric strap segment (y = 0..264).
   * Rigid hardware (stitched cuff, silver D-ring, swivel collar, lobster clasp, pouch) NEVER scales.
   */
  fabricScaleY: number;
  /** Rigid stitched cuff + silver D-ring + upper swivel collar translation (px) */
  ringX: number;
  ringY: number;
  /** Rigid D-ring in-plane rotation matching the fabric strap (degrees) */
  ringAngleDeg: number;
  /** Lower swivel barrel + lobster clasp + pouch translation at swivel joint (291, 384) */
  pouchX: number;
  pouchY: number;
  /** Lower clasp + pouch in-plane Z rotation around swivel joint (degrees) */
  pouchAngleDeg: number;
  /** 3D Y rotation around the metal swivel collar seam (degrees) */
  spinYDeg: number;
  /** 3D X pitch tilt around the metal swivel collar seam (degrees) */
  tiltXDeg: number;
  /** Whether the back side is currently facing the viewer */
  isBackFacing: boolean;
  /** Dynamic plastic glare offset (-1..1) and opacity (0..0.45) */
  glareShift: number;
  glareOpacity: number;
}

/** Exact concentric horizontal axis of the metal swivel barrel in 582x1030 badge local coords. */
export const LANYARD_ANCHOR_X = 291;
/** Bottom of the pure white woven fabric strap (above stitched cuff & silver D-ring). */
export const LANYARD_STRAP_END_Y = 264;
/** Exact horizontal seam inside the silver swivel collar where the clasp & card spin in 3D. */
export const LANYARD_SWIVEL_Y = 384;
/** Constant rigid length of the stitched cuff + silver D-ring + upper swivel collar (never stretches). */
export const LANYARD_RIGID_LENGTH = LANYARD_SWIVEL_Y - LANYARD_STRAP_END_Y;
/** Minimum compressed fabric strap length so the lanyard never inverts above the ceiling pin. */
export const LANYARD_MIN_FABRIC_LENGTH = 50;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function isAngleBackFacing(spinYDeg: number): boolean {
  const norm = ((spinYDeg % 360) + 360) % 360;
  return norm > 90 && norm < 270;
}

export function createCardPhysicsState(): CardPhysicsState {
  return {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    subAngle: 0,
    subVel: 0,
    spinY: 0,
    spinVelY: 0,
    tiltX: 0,
    tiltVelX: 0,
    dragging: false,
    targetX: 0,
    targetY: 0,
    grabOffsetX: 0,
    grabOffsetY: 0,
    dragDistance: 0,
    idleTime: 0,
  };
}

export function grabCard(
  state: CardPhysicsState,
  grabOffsetX: number,
  grabOffsetY: number
): void {
  state.dragging = true;
  state.targetX = state.x;
  state.targetY = state.y;
  state.grabOffsetX = clamp(grabOffsetX, -140, 140);
  state.grabOffsetY = clamp(grabOffsetY, -200, 200);
  state.dragDistance = 0;
  state.spinVelY *= 0.25;
}

export function moveHeldCard(
  state: CardPhysicsState,
  dx: number,
  dy: number
): void {
  if (!state.dragging) return;
  state.dragDistance += Math.hypot(dx, dy);

  const nextX = state.targetX + dx;
  const nextY = state.targetY + dy;
  const dist = Math.hypot(nextX, nextY);
  const maxReach = 860;
  if (dist > maxReach) {
    const scale = maxReach / dist;
    state.targetX = nextX * scale;
    state.targetY = nextY * scale;
  } else {
    state.targetX = nextX;
    state.targetY = nextY;
  }

  const minSwivelOffsetY = -(LANYARD_STRAP_END_Y - LANYARD_MIN_FABRIC_LENGTH);
  state.targetY = Math.max(state.targetY, minSwivelOffsetY);

  state.spinVelY = clamp(state.spinVelY + dx * 2.15, -960, 960);
}

export function releaseCard(
  state: CardPhysicsState,
  throwVx: number,
  throwVy: number
): void {
  if (!state.dragging) return;
  state.dragging = false;

  if (state.dragDistance < 10) {
    const dir = state.grabOffsetX >= 0 ? 1 : -1;
    state.spinVelY = dir * 680;
    state.vy -= 120;
    state.subVel += dir * 18;
    state.tiltVelX -= 36;
    return;
  }

  const cvx = clamp(throwVx, -3400, 3400);
  const cvy = clamp(throwVy, -2600, 2600);
  state.vx = cvx;
  state.vy = cvy;

  const spinBoost = cvx * 0.58 - state.grabOffsetX * cvy * 0.0018;
  state.spinVelY = clamp(state.spinVelY + spinBoost, -1800, 1800);

  state.subVel = clamp(state.subVel - cvx * 0.042, -140, 140);
  state.tiltVelX = clamp(state.tiltVelX - cvy * 0.075, -190, 190);
}

export function brushCard(state: CardPhysicsState, impulseX: number): void {
  if (state.dragging) return;
  const clamped = clamp(impulseX, -420, 420);
  state.vx += clamped * 0.42;
  state.subVel -= clamped * 0.025;
  state.spinVelY += clamped * 0.24;
}

export function stepCardPhysics(state: CardPhysicsState, dtRaw: number): void {
  const dt = clamp(dtRaw, 0.001, 0.033);
  state.idleTime += dt;

  const minSwivelOffsetY = -(LANYARD_STRAP_END_Y - LANYARD_MIN_FABRIC_LENGTH);

  if (state.dragging) {
    const kHold = 260;
    const cHold = 26;
    const ax = (state.targetX - state.x) * kHold - state.vx * cHold;
    const ay = (state.targetY - state.y) * kHold - state.vy * cHold;
    state.vx += ax * dt;
    state.vy += ay * dt;
    state.x += state.vx * dt;
    state.y += state.vy * dt;

    if (state.y < minSwivelOffsetY) {
      state.y = minSwivelOffsetY;
      if (state.vy < 0) state.vy = 0;
    }

    const targetSub = clamp(-state.vx * 0.008, -10, 10);
    state.subVel += ((targetSub - state.subAngle) * 110 - state.subVel * 14) * dt;
    state.subAngle += state.subVel * dt;

    const targetTilt = clamp(-state.vy * 0.014, -24, 24);
    state.tiltVelX += ((targetTilt - state.tiltX) * 95 - state.tiltVelX * 12) * dt;
    state.tiltX += state.tiltVelX * dt;

    state.spinVelY *= Math.exp(-5.0 * dt);
    const nearest = Math.round(state.spinY / 180) * 180;
    if (Math.abs(state.spinVelY) < 120) {
      state.spinVelY += (nearest - state.spinY) * 14 * dt;
    }
    state.spinY += state.spinVelY * dt;
    return;
  }

  const kX = 28;
  const cX = 2.45;
  const kY = 56;
  const cY = 4.6;

  const arcSagY = Math.min(44, (state.x * state.x) / 15000);
  const ax = -kX * state.x - cX * state.vx;
  const ay = -kY * (state.y - arcSagY) - cY * state.vy;

  state.vx += ax * dt;
  state.vy += ay * dt;
  state.x += state.vx * dt;
  state.y += state.vy * dt;

  if (state.y < minSwivelOffsetY) {
    state.y = minSwivelOffsetY;
    if (state.vy < 0) state.vy *= -0.35;
  }

  const subAccel = -58 * state.subAngle - 6.2 * state.subVel - ax * 0.0065;
  state.subVel += subAccel * dt;
  state.subAngle = clamp(state.subAngle + state.subVel * dt, -18, 18);

  const tiltAccel = -54 * state.tiltX - 6.6 * state.tiltVelX - ay * 0.0075;
  state.tiltVelX += tiltAccel * dt;
  state.tiltX = clamp(state.tiltX + state.tiltVelX * dt, -38, 38);

  state.spinVelY *= Math.exp(-1.85 * dt);
  const nearestFace = Math.round(state.spinY / 180) * 180;
  const faceDelta = nearestFace - state.spinY;
  if (Math.abs(state.spinVelY) < 300) {
    const settleStrength = 1 - Math.abs(state.spinVelY) / 300;
    state.spinVelY += (faceDelta * 26 * settleStrength - state.spinVelY * 3.8 * settleStrength) * dt;
  }
  state.spinY += state.spinVelY * dt;
}

export function computeCardTransforms(state: CardPhysicsState): CardRenderTransforms {
  const energy =
    Math.abs(state.x) +
    Math.abs(state.y) +
    Math.abs(state.vx) * 0.05 +
    Math.abs(state.vy) * 0.05;
  const idleFactor = state.dragging ? 0 : clamp(1 - energy / 45, 0, 1);
  const idleRad = (Math.sin(state.idleTime * 1.15) * 1.2 * idleFactor * Math.PI) / 180;

  const effX = state.x - LANYARD_SWIVEL_Y * Math.sin(idleRad);
  const effY = state.y + LANYARD_SWIVEL_Y * (Math.cos(idleRad) - 1);

  const dx = effX;
  const dy = Math.max(LANYARD_RIGID_LENGTH + LANYARD_MIN_FABRIC_LENGTH, LANYARD_SWIVEL_Y + effY);
  const totalLength = Math.hypot(dx, dy);

  const strapAngleDeg = (-Math.atan2(dx, dy) * 180) / Math.PI;
  const fabricLength = Math.max(LANYARD_MIN_FABRIC_LENGTH, totalLength - LANYARD_RIGID_LENGTH);
  const fabricScaleY = fabricLength / LANYARD_STRAP_END_Y;

  // Subtle gentle studio breeze swivel twist (±6.5 deg) at rest so 3D thickness & chrome shadows gleam naturally
  const idleSpinDeg = Math.sin(state.idleTime * 0.85 + 0.65) * 6.5 * idleFactor;
  const spinYDeg = state.spinY + idleSpinDeg;

  const pouchAngleDeg = strapAngleDeg + state.subAngle;
  const isBackFacing = isAngleBackFacing(spinYDeg);

  const sinSpin = Math.sin((spinYDeg * Math.PI) / 180);
  const cosTilt = Math.sin((state.tiltX * Math.PI) / 180);
  const glareShift = clamp(sinSpin * 0.9 + cosTilt * 0.4, -1, 1);
  const glareOpacity = clamp(Math.abs(sinSpin) * 0.36 + Math.abs(cosTilt) * 0.16, 0.04, 0.44);

  return {
    strapAngleDeg,
    fabricScaleY,
    ringX: effX,
    ringY: effY,
    ringAngleDeg: strapAngleDeg,
    pouchX: effX,
    pouchY: effY,
    pouchAngleDeg,
    spinYDeg,
    tiltXDeg: state.tiltX,
    isBackFacing,
    glareShift,
    glareOpacity,
  };
}
