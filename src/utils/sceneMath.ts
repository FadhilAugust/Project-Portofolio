export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Transform2D {
  tx: number;
  ty: number;
  scale: number;
}

export interface PoseResult {
  x: number;
  y: number;
  s: number;
  W: number;
  H: number;
  mobile: boolean;
}

/**
 * Scene frame dimensions (16:9 logical stage coordinates).
 */
export const FRAME_WIDTH = 1440;
export const FRAME_HEIGHT = 810;

/**
 * Hero cutout (.cut) placement in frame coordinates.
 * Image native dimensions: 1355 x 2580 (exact aspect match with 446.4 x 850, centered at x = 718.1).
 */
export const CUT_BOX: Rect = {
  left: 494.9,
  top: 18,
  width: 446.4,
  height: 850,
};

/**
 * Exact inner black display rectangle measured inside sr_hero_front_cutout_hd.webp (1355 x 2580),
 * aligned flush inside the MacBook Pro silver bezel with the real Touch Bar keyboard deck.
 */
export const CUT_IMAGE_W = 1355;
export const CUT_IMAGE_H = 2580;
export const CUT_SCREEN_NORM: Rect = {
  left: 290 / CUT_IMAGE_W,
  top: 1262 / CUT_IMAGE_H,
  width: 793 / CUT_IMAGE_W,
  height: 519 / CUT_IMAGE_H,
};

/**
 * Transform origin percentages on .cut anchored at the exact geometric center of the MacBook Pro screen.
 */
export const CUT_ORIGIN_X_PCT = ((290 + 793 / 2) / CUT_IMAGE_W) * 100; // 50.6642%
export const CUT_ORIGIN_Y_PCT = ((1262 + 519 / 2) / CUT_IMAGE_H) * 100; // 58.9729%

/**
 * HD Page 2 cutout (.hd-case = hd_case_subject_cutout.webp, 1376 x 768) placement in 1440 x 810 frame.
 * Uniform native-aspect fit (scale = 810 / 768 = 1.0546875) with MacBook Pro screen centered at x = 720.0.
 */
export const HD_IMAGE_W = 1376;
export const HD_IMAGE_H = 768;
export const HD_SCALE = FRAME_HEIGHT / HD_IMAGE_H; // 1.0546875
export const HD_SCREEN_PX: Rect = {
  left: 388,
  top: 143,
  width: 612,
  height: 355,
};
export const HD_ORIGIN_X_PCT = ((HD_SCREEN_PX.left + HD_SCREEN_PX.width / 2) / HD_IMAGE_W) * 100; // 50.4360%
export const HD_ORIGIN_Y_PCT = ((HD_SCREEN_PX.top + HD_SCREEN_PX.height / 2) / HD_IMAGE_H) * 100; // 41.7318%

export const HD_BOX: Rect = {
  left: Number((FRAME_WIDTH / 2 - (HD_SCREEN_PX.left + HD_SCREEN_PX.width / 2) * HD_SCALE).toFixed(2)),
  top: 0,
  width: Number((HD_IMAGE_W * HD_SCALE).toFixed(2)),
  height: FRAME_HEIGHT,
};

/**
 * Compute the hero-pose laptop screen rectangle in 1440x810 frame coordinates.
 */
export function getHeroScreenRect(): Rect {
  return {
    left: CUT_BOX.left + CUT_BOX.width * CUT_SCREEN_NORM.left,
    top: CUT_BOX.top + CUT_BOX.height * CUT_SCREEN_NORM.top,
    width: CUT_BOX.width * CUT_SCREEN_NORM.width,
    height: CUT_BOX.height * CUT_SCREEN_NORM.height,
  };
}

export function getRectCenter(r: Rect): Point {
  return {
    x: r.left + r.width / 2,
    y: r.top + r.height / 2,
  };
}

/**
 * Target center of the zoomed laptop screen on Page 2 in 1440x810 frame coordinates.
 */
export const CASE_SCREEN_CENTER: Point = {
  x: FRAME_WIDTH / 2,
  y: 372,
};

/**
 * Scale factor zooming the full uncropped person (.cut) smoothly into the laptop screen on Page 2.
 * Balanced desktop framing with breathing room around the laptop & hands while keeping the neck off-screen.
 */
export const CASE_CUT_SCALE = 2.38;

/**
 * Exact Page 2 (.screen) box in 1440x810 frame coordinates, locked 0.00px to the zoomed .cut laptop bezel
 * so the full uncropped person never gets replaced by a chopped torso cutout.
 */
export function getCaseScreenRect(): Rect {
  const heroScreen = getHeroScreenRect();
  const width = Number((heroScreen.width * CASE_CUT_SCALE).toFixed(2));
  const height = Number((heroScreen.height * CASE_CUT_SCALE).toFixed(2));
  return {
    left: Number((CASE_SCREEN_CENTER.x - width / 2).toFixed(2)),
    top: Number((CASE_SCREEN_CENTER.y - height / 2).toFixed(2)),
    width,
    height,
  };
}

export function getCaseCutTransform(): Transform2D {
  const heroCenter = getRectCenter(getHeroScreenRect());
  const caseCenter = getRectCenter(getCaseScreenRect());
  return {
    tx: Number((caseCenter.x - heroCenter.x).toFixed(3)),
    ty: Number((caseCenter.y - heroCenter.y).toFixed(3)),
    scale: CASE_CUT_SCALE,
  };
}

/**
 * Transform applied to .screen and .hd-case at Hero pose (t = 0) so both lock cleanly
 * to the held laptop screen at every interpolated frame of the Hero <-> Page 2 zoom.
 */
export function getHeroScreenTransform(): Transform2D {
  const heroCenter = getRectCenter(getHeroScreenRect());
  const caseCenter = getRectCenter(getCaseScreenRect());
  return {
    tx: Number((heroCenter.x - caseCenter.x).toFixed(3)),
    ty: Number((heroCenter.y - caseCenter.y).toFixed(3)),
    scale: Number((1 / CASE_CUT_SCALE).toFixed(6)),
  };
}

/**
 * Tall wide seamless deep-green studio wall & left-side desk backdrop (.plate = studio_desk_plate_tall.jpg, 2400 x 1956)
 * placed at left: 0, top: -1073.125 with transform-origin at (720, 1478.125) inside the plate
 * (= (720, 405) in frame coordinates). Features the minimalist white desk, black ribbed leather
 * office chair, ceramic mug, and stacked grey folders on the left (`x <= 600px`), with extra
 * seamless wall above and to the right for zero seams on portrait viewports and Page 2 slides.
 */
export const PLATE_BOX: Rect = {
  left: 0,
  top: -1073.125,
  width: 2400,
  height: 1956.25,
};

export const PLATE_ORIGIN: Point = {
  x: 720,
  y: 405,
};

/**
 * Page 2 background desk & studio wall sideways slide transforms per case study index,
 * sliding the white desk, black chair, mug, and grey folders cleanly off-screen left
 * while maintaining seamless deep-green wall coverage edge-to-edge across all viewports.
 */
export const CASE_PLATE_TRANSFORMS: readonly Transform2D[] = [
  { tx: -760, ty: 150, scale: 1.38 },
  { tx: -840, ty: 160, scale: 1.40 },
  { tx: -720, ty: 140, scale: 1.36 },
];

export function getCasePlateTransform(caseIndex: number): Transform2D {
  const idx = ((caseIndex % CASE_PLATE_TRANSFORMS.length) + CASE_PLATE_TRANSFORMS.length) % CASE_PLATE_TRANSFORMS.length;
  return CASE_PLATE_TRANSFORMS[idx];
}

/**
 * Transform a point in frame coordinates under `translate3d(tx, ty, 0) scale(scale)` around `origin`.
 */
export function applyTransformPoint(pt: Point, t: Transform2D, origin: Point): Point {
  return {
    x: origin.x + t.tx + (pt.x - origin.x) * t.scale,
    y: origin.y + t.ty + (pt.y - origin.y) * t.scale,
  };
}

/**
 * Linearly interpolate between two Transform2D states (matches Web Animations API 2-keyframe interpolation).
 */
export function lerpTransform(a: Transform2D, b: Transform2D, p: number): Transform2D {
  return {
    tx: a.tx + (b.tx - a.tx) * p,
    ty: a.ty + (b.ty - a.ty) * p,
    scale: a.scale + (b.scale - a.scale) * p,
  };
}

/**
 * Format a Transform2D into a GPU-composited CSS transform string.
 */
export function toCssTransform(t: Transform2D): string {
  return `translate3d(${t.tx}px, ${t.ty}px, 0px) scale(${t.scale})`;
}

/**
 * Compact portrait layout applies to mobile phones and portrait tablets (<= 820px or portrait <= 1024px).
 */
export function isCompactViewport(W: number, H: number): boolean {
  return W <= 820 || (W <= 1024 && H > W);
}

/**
 * Compute stage frame pose for desktop landscape vs mobile & portrait tablet viewports.
 * - Desktop Hero: fits full 810px vertical frame height so head and jeans stay consistently visible
 *   without clipping the pants on wider/shorter desktop browser windows.
 * - Desktop Case: covers viewport with comfortable laptop framing while keeping neck/face off-screen.
 * - Compact Hero: larger commanding portrait scale on mobile and tablet.
 * - Compact Case: zooms closely into the laptop screen so the neck and face stay strictly above y = 0.
 */
export function computePose(
  mode: 'hero' | 'case',
  W: number,
  H: number,
  ticketHeight = 150,
  descHeight = 64
): PoseResult {
  const compact = isCompactViewport(W, H);
  if (!compact) {
    if (mode === 'hero') {
      const s = H / FRAME_HEIGHT;
      const x = (W - FRAME_WIDTH * s) / 2;
      return { x, y: 0, s, W, H, mobile: false };
    }
    const cover = Math.max(W / FRAME_WIDTH, H / FRAME_HEIGHT);
    const x = (W - FRAME_WIDTH * cover) / 2;
    const y = (H - FRAME_HEIGHT * cover) / 2;
    return { x, y, s: cover, W, H, mobile: false };
  }

  if (mode === 'hero') {
    const s =
      W >= 640
        ? Math.min(W / 460, (0.77 * H) / FRAME_HEIGHT)
        : Math.min(W / 440, (0.78 * H) / FRAME_HEIGHT);
    const x = W / 2 - 720 * s;
    const y = H - 810 * s;
    return { x, y, s, W, H, mobile: true };
  }

  // Page 2 (Case) on mobile & portrait tablet:
  // Zoom in deeply enough that the neck & collar (hero y <= 315) stay completely off-screen above (y <= 0),
  // anchoring the laptop screen right below the top ticket/description with crisp spacing above bottom controls.
  const caseScreen = getCaseScreenRect();
  const caseCenter = getRectCenter(caseScreen);
  const isTablet = W >= 640;
  const topMargin = isTablet ? 64 : 52;
  const uiTop = topMargin + ticketHeight + 12 + Math.max(44, descHeight) + (isTablet ? 14 : 10);
  const bottomReserve = isTablet ? 96 : 82;
  const availH = Math.max(220, H - uiTop - bottomReserve);

  if (isTablet) {
    const sHoriz = (W * 0.96) / caseScreen.width;
    const sVert = (availH * 0.84) / caseScreen.height;
    const s = Math.max(0.55, Math.min(sHoriz, sVert));
    const screenH = caseScreen.height * s;
    const screenTop = uiTop + Math.min(28, Math.max(8, (availH - screenH) * 0.16));
    const screenCenterY = screenTop + screenH / 2;
    return {
      x: W / 2 - caseCenter.x * s,
      y: screenCenterY - caseCenter.y * s,
      s,
      W,
      H,
      mobile: true,
    };
  }

  // Mobile (< 640px): fit the ENTIRE laptop bezel, keyboard, and hands uncropped inside viewport width
  // (screenW ~82% of W => full laptop + hands ~96% of W). CSS studio top-fade hides the neck/face cleanly above.
  const sHoriz = (W * 0.82) / caseScreen.width;
  const sVert = (availH * 0.68) / caseScreen.height;
  const s = Math.max(0.42, Math.min(sHoriz, sVert));
  const screenH = caseScreen.height * s;
  const screenTop = uiTop + Math.max(12, (availH - screenH) * 0.34);
  const screenCenterY = screenTop + screenH / 2;
  return {
    x: W / 2 - caseCenter.x * s,
    y: screenCenterY - caseCenter.y * s,
    s,
    W,
    H,
    mobile: true,
  };
}
