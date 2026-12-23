import * as THREE from 'three';
import cardPhotoUrl from '../assets/images/sr_hero_front_cutout_hd.webp';
import {
  CardRenderTransforms,
  LANYARD_ANCHOR_X,
  LANYARD_STRAP_END_Y,
  LANYARD_SWIVEL_Y,
} from './cardPhysics';

export interface BadgeAnchorMetrics {
  left: number;
  top: number;
  scale: number;
  opacity: number;
  visible: boolean;
}

export interface Badge3DController {
  readonly isSoftwareGl: boolean;
  syncAndRender(tr: CardRenderTransforms, anchor: BadgeAnchorMetrics): void;
  afterDraw(cb: () => void): number;
  resize(width: number, height: number): void;
  dispose(): void;
}

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

/**
 * Moody dark-emerald studio environment for PMREMGenerator.
 * Produces deep gunmetal shadow bands & crisp specular highlights on chrome hardware
 * instead of blowing out metal and white fabric like bright-white RoomEnvironment.
 */
function createMoodyStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x031009);

  const roomGeo = new THREE.BoxGeometry(24, 24, 24);
  const roomMat = new THREE.MeshBasicMaterial({
    color: 0x04130b,
    side: THREE.BackSide,
  });
  envScene.add(new THREE.Mesh(roomGeo, roomMat));

  // Focused warm-silver upper-right softbox (creates sculpted chrome highlights without blowing out flat faces)
  const keyBoxGeo = new THREE.PlaneGeometry(7.5, 13.0);
  const keyBoxMat = new THREE.MeshBasicMaterial({ color: 0xdce8e2, side: THREE.DoubleSide });
  const keyBox = new THREE.Mesh(keyBoxGeo, keyBoxMat);
  keyBox.position.set(8.4, 5.4, 7.2);
  keyBox.lookAt(0, 0, 0);
  envScene.add(keyBox);

  // Secondary brushed-silver front-right strip for smooth tonal gradation across clasp bevels & D-ring
  const frontStripGeo = new THREE.PlaneGeometry(4.2, 10.5);
  const frontStripMat = new THREE.MeshBasicMaterial({ color: 0xbaccc3, side: THREE.DoubleSide });
  const frontStrip = new THREE.Mesh(frontStripGeo, frontStripMat);
  frontStrip.position.set(3.8, 3.8, 10.6);
  frontStrip.lookAt(0, 0, 0);
  envScene.add(frontStrip);

  // Narrow cool-emerald left rim strip (carves metallic edge separation)
  const rimBoxGeo = new THREE.PlaneGeometry(3.2, 12.0);
  const rimBoxMat = new THREE.MeshBasicMaterial({ color: 0x86d6b0, side: THREE.DoubleSide });
  const rimBox = new THREE.Mesh(rimBoxGeo, rimBoxMat);
  rimBox.position.set(-9.4, 2.2, 3.4);
  rimBox.lookAt(0, 0, 0);
  envScene.add(rimBox);

  // Overhead subtle accent strip
  const topBoxGeo = new THREE.PlaneGeometry(7.2, 2.8);
  const topBoxMat = new THREE.MeshBasicMaterial({ color: 0xcbe0d5, side: THREE.DoubleSide });
  const topBox = new THREE.Mesh(topBoxGeo, topBoxMat);
  topBox.position.set(1.5, 10.5, 3.2);
  topBox.lookAt(0, 0, 0);
  envScene.add(topBox);

  // Deep gunmetal-emerald negative-fill cards for rich brushed-steel tonal roll-off (no harsh pitch-black clipping)
  const negFillGeo = new THREE.PlaneGeometry(9.5, 13.5);
  const negFillMat = new THREE.MeshBasicMaterial({ color: 0x15251d, side: THREE.DoubleSide });
  const negFront = new THREE.Mesh(negFillGeo, negFillMat);
  negFront.position.set(-1.8, -1.6, 9.6);
  negFront.lookAt(0, 0, 0);
  envScene.add(negFront);

  const negFloorGeo = new THREE.PlaneGeometry(20, 20);
  const negFloorMat = new THREE.MeshBasicMaterial({ color: 0x0c1812, side: THREE.DoubleSide });
  const negFloor = new THREE.Mesh(negFloorGeo, negFloorMat);
  negFloor.position.set(0, -10.5, 0);
  negFloor.rotation.x = -Math.PI / 2;
  envScene.add(negFloor);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();

  roomGeo.dispose();
  roomMat.dispose();
  keyBoxGeo.dispose();
  keyBoxMat.dispose();
  frontStripGeo.dispose();
  frontStripMat.dispose();
  rimBoxGeo.dispose();
  rimBoxMat.dispose();
  topBoxGeo.dispose();
  topBoxMat.dispose();
  negFillGeo.dispose();
  negFillMat.dispose();
  negFloorGeo.dispose();
  negFloorMat.dispose();

  return rt.texture;
}

function createRoundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const hw = w / 2;
  const hh = h / 2;
  const cr = Math.min(r, hw, hh);
  const s = new THREE.Shape();
  s.moveTo(-hw + cr, -hh);
  s.lineTo(hw - cr, -hh);
  s.quadraticCurveTo(hw, -hh, hw, -hh + cr);
  s.lineTo(hw, hh - cr);
  s.quadraticCurveTo(hw, hh, hw - cr, hh);
  s.lineTo(-hw + cr, hh);
  s.quadraticCurveTo(-hw, hh, -hw, hh - cr);
  s.lineTo(-hw, -hh + cr);
  s.quadraticCurveTo(-hw, -hh, -hw + cr, -hh);
  return s;
}

function createOvalHolePath(cx: number, cy: number, rx: number, ry: number): THREE.Path {
  const p = new THREE.Path();
  const straight = Math.max(0, rx - ry);
  p.moveTo(cx - straight, cy - ry);
  p.lineTo(cx + straight, cy - ry);
  p.absarc(cx + straight, cy, ry, -Math.PI / 2, Math.PI / 2, false);
  p.lineTo(cx - straight, cy + ry);
  p.absarc(cx - straight, cy, ry, Math.PI / 2, (Math.PI * 3) / 2, false);
  return p;
}

function createCircleHolePath(cx: number, cy: number, r: number): THREE.Path {
  const p = new THREE.Path();
  p.absarc(cx, cy, r, 0, Math.PI * 2, false);
  return p;
}

/**
 * Subtle brushed-metal micro-grain texture for chrome & satin stainless hardware.
 * All shadow & falloff comes directly from real 3D Three.js lighting + PCF shadow mapping.
 */
function createBrushedMetalTexture(): THREE.CanvasTexture {
  const mCanvas = document.createElement('canvas');
  mCanvas.width = 128;
  mCanvas.height = 128;
  const mctx = mCanvas.getContext('2d')!;
  mctx.fillStyle = '#d8e0dc';
  mctx.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 2) {
    mctx.fillStyle = y % 4 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.07)';
    mctx.fillRect(0, y, 128, 1);
  }
  const metalShadeTex = new THREE.CanvasTexture(mCanvas);
  metalShadeTex.colorSpace = THREE.SRGBColorSpace;
  metalShadeTex.wrapS = THREE.RepeatWrapping;
  metalShadeTex.wrapT = THREE.RepeatWrapping;
  return metalShadeTex;
}

/**
 * Moody studio woven herringbone nylon lanyard textures with rich directional shading,
 * deep weave troughs, bar-tack stitches, and ambient occlusion shadows where the metal D-ring wraps.
 */
function createWovenStrapTextures(maxAniso: number): {
  strapColorMap: THREE.CanvasTexture;
  strapBumpMap: THREE.CanvasTexture;
  cuffColorMap: THREE.CanvasTexture;
  cuffBumpMap: THREE.CanvasTexture;
} {
  const size = 256;

  function paintWeave(
    cctx: CanvasRenderingContext2D,
    bctx: CanvasRenderingContext2D,
    withCuffAO: boolean
  ) {
    // Shaded studio off-white woven textile base (readable weave, deep shadows, never blown-out)
    cctx.fillStyle = '#cdd6d1';
    cctx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#6c6c6c';
    bctx.fillRect(0, 0, size, size);

    const cols = 12;
    const cellW = size / cols;
    const stepY = 12;

    for (let col = 0; col < cols; col++) {
      const x0 = col * cellW;
      const dir = col % 2 === 0 ? 1 : -1;
      const isEdge = col === 0 || col === cols - 1;

      for (let y = -size; y < size * 2; y += stepY) {
        cctx.strokeStyle = isEdge ? 'rgba(202, 212, 207, 0.94)' : 'rgba(238, 244, 240, 0.96)';
        cctx.lineWidth = 4.2;
        cctx.beginPath();
        cctx.moveTo(x0, y);
        cctx.lineTo(x0 + cellW, y + dir * cellW * 0.8);
        cctx.stroke();

        // Deep weave shadow groove for crisp tactile readability
        cctx.strokeStyle = isEdge ? 'rgba(48, 60, 55, 0.78)' : 'rgba(64, 76, 71, 0.68)';
        cctx.lineWidth = 3.2;
        cctx.beginPath();
        cctx.moveTo(x0, y + 5.6);
        cctx.lineTo(x0 + cellW, y + 5.6 + dir * cellW * 0.8);
        cctx.stroke();

        bctx.strokeStyle = '#fafafa';
        bctx.lineWidth = 4.4;
        bctx.beginPath();
        bctx.moveTo(x0, y);
        bctx.lineTo(x0 + cellW, y + dir * cellW * 0.8);
        bctx.stroke();

        bctx.strokeStyle = '#141414';
        bctx.lineWidth = 3.6;
        bctx.beginPath();
        bctx.moveTo(x0, y + 5.6);
        bctx.lineTo(x0 + cellW, y + 5.6 + dir * cellW * 0.8);
        bctx.stroke();
      }
    }

    // Directional studio cross-shadow across strap width (deep shaded left -> lit right + dark selvedge edge)
    const crossGrad = cctx.createLinearGradient(0, 0, size, 0);
    crossGrad.addColorStop(0.0, 'rgba(8, 20, 14, 0.56)');
    crossGrad.addColorStop(0.18, 'rgba(14, 26, 20, 0.24)');
    crossGrad.addColorStop(0.48, 'rgba(18, 30, 24, 0.06)');
    crossGrad.addColorStop(0.78, 'rgba(255, 255, 255, 0.08)');
    crossGrad.addColorStop(0.92, 'rgba(16, 28, 22, 0.16)');
    crossGrad.addColorStop(1.0, 'rgba(8, 18, 13, 0.44)');
    cctx.fillStyle = crossGrad;
    cctx.fillRect(0, 0, size, size);

    if (withCuffAO) {
      // Seamless transition at cuff top -> subtle stitch-groove shading -> deep organic wrap shadow into D-ring
      const aoGrad = cctx.createLinearGradient(0, 0, 0, size);
      aoGrad.addColorStop(0.0, 'rgba(8, 18, 14, 0.04)');
      aoGrad.addColorStop(0.14, 'rgba(8, 18, 14, 0.03)');
      aoGrad.addColorStop(0.24, 'rgba(6, 16, 12, 0.24)');
      aoGrad.addColorStop(0.35, 'rgba(8, 18, 14, 0.05)');
      aoGrad.addColorStop(0.66, 'rgba(8, 18, 14, 0.10)');
      aoGrad.addColorStop(0.88, 'rgba(5, 14, 10, 0.36)');
      aoGrad.addColorStop(1.0, 'rgba(3, 10, 7, 0.64)');
      cctx.fillStyle = aoGrad;
      cctx.fillRect(0, 0, size, size);

      cctx.save();
      cctx.strokeStyle = 'rgba(32, 42, 38, 0.78)';
      cctx.lineWidth = 4.2;
      cctx.setLineDash([12, 8]);
      cctx.beginPath();
      cctx.moveTo(22, 56);
      cctx.lineTo(size - 22, 56);
      cctx.moveTo(22, 68);
      cctx.lineTo(size - 22, 68);
      cctx.stroke();
      cctx.restore();
    }
  }

  const sCol = document.createElement('canvas');
  sCol.width = size;
  sCol.height = size;
  const sBmp = document.createElement('canvas');
  sBmp.width = size;
  sBmp.height = size;
  paintWeave(sCol.getContext('2d')!, sBmp.getContext('2d')!, false);

  const cCol = document.createElement('canvas');
  cCol.width = size;
  cCol.height = size;
  const cBmp = document.createElement('canvas');
  cBmp.width = size;
  cBmp.height = size;
  paintWeave(cCol.getContext('2d')!, cBmp.getContext('2d')!, true);

  const strapColorMap = new THREE.CanvasTexture(sCol);
  strapColorMap.colorSpace = THREE.SRGBColorSpace;
  strapColorMap.wrapS = THREE.RepeatWrapping;
  strapColorMap.wrapT = THREE.RepeatWrapping;
  strapColorMap.repeat.set(1, 2.4);
  strapColorMap.anisotropy = maxAniso;

  const strapBumpMap = new THREE.CanvasTexture(sBmp);
  strapBumpMap.wrapS = THREE.RepeatWrapping;
  strapBumpMap.wrapT = THREE.RepeatWrapping;
  strapBumpMap.repeat.set(1, 2.4);
  strapBumpMap.anisotropy = maxAniso;

  const cuffColorMap = new THREE.CanvasTexture(cCol);
  cuffColorMap.colorSpace = THREE.SRGBColorSpace;
  cuffColorMap.wrapS = THREE.ClampToEdgeWrapping;
  cuffColorMap.wrapT = THREE.ClampToEdgeWrapping;
  cuffColorMap.anisotropy = maxAniso;

  const cuffBumpMap = new THREE.CanvasTexture(cBmp);
  cuffBumpMap.wrapS = THREE.ClampToEdgeWrapping;
  cuffBumpMap.wrapT = THREE.ClampToEdgeWrapping;
  cuffBumpMap.anisotropy = maxAniso;

  return { strapColorMap, strapBumpMap, cuffColorMap, cuffBumpMap };
}

function paintFrontCardCanvas(
  canvas: HTMLCanvasElement,
  portraitImg: HTMLImageElement | null
): void {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d')!;

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#dae1dd');
  bg.addColorStop(0.5, '#cfd8d3');
  bg.addColorStop(1, '#bcc7c1');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Ambient occlusion shadow under top pouch rim & along left bezel
  const topAO = ctx.createLinearGradient(0, 0, 0, 140);
  topAO.addColorStop(0, 'rgba(5, 16, 11, 0.28)');
  topAO.addColorStop(1, 'rgba(5, 16, 11, 0)');
  ctx.fillStyle = topAO;
  ctx.fillRect(0, 0, W, 140);

  const leftAO = ctx.createLinearGradient(0, 0, 110, 0);
  leftAO.addColorStop(0, 'rgba(5, 16, 11, 0.20)');
  leftAO.addColorStop(1, 'rgba(5, 16, 11, 0)');
  ctx.fillStyle = leftAO;
  ctx.fillRect(0, 0, 110, H);

  ctx.strokeStyle = 'rgba(10, 18, 14, 0.20)';
  ctx.lineWidth = 4;
  ctx.strokeRect(26, 26, W - 52, H - 52);

  const padX = 72;

  ctx.fillStyle = '#090c0b';
  ctx.font = '800 126px "Inter Tight", sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText('DESIGNER', padX, 74);
  ctx.fillText('CARD', padX, 192);

  ctx.font = '800 46px "Inter Tight", sans-serif';
  ctx.textAlign = 'right';
  ctx.fillStyle = '#0d1310';
  ctx.fillText('2026', W - padX, 244);

  ctx.fillStyle = '#0e1311';
  ctx.fillRect(padX, 344, W - padX * 2, 5);

  ctx.textAlign = 'left';
  ctx.font = '800 39px "Inter Tight", sans-serif';
  ctx.fillStyle = '#0f1412';
  ctx.fillText('ART DIRECTOR // DESIGNER', padX, 368);

  const phW = 408;
  const phH = 486;
  const phX = (W - phW) / 2;
  const phY = 460;
  const phR = 26;

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(phX, phY, phW, phH, phR);
  ctx.clip();

  ctx.fillStyle = '#e7ece9';
  ctx.fillRect(phX, phY, phW, phH);

  if (portraitImg && portraitImg.complete && portraitImg.naturalWidth > 0) {
    const iw = portraitImg.naturalWidth;
    const ih = portraitImg.naturalHeight;
    const scale = (phW / iw) * 1.32;
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = phX + (phW - dw) / 2;
    const dy = phY + 14;
    ctx.filter = 'contrast(1.12) brightness(0.95) saturate(1.06)';
    ctx.drawImage(portraitImg, dx, dy, dw, dh);
    ctx.filter = 'none';
  } else {
    const phGrad = ctx.createLinearGradient(phX, phY, phX, phY + phH);
    phGrad.addColorStop(0, '#dae1dd');
    phGrad.addColorStop(1, '#c4cec9');
    ctx.fillStyle = phGrad;
    ctx.fillRect(phX, phY, phW, phH);
  }
  ctx.restore();

  ctx.strokeStyle = 'rgba(10, 18, 14, 0.30)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(phX, phY, phW, phH, phR);
  ctx.stroke();

  const rows: [string, string][] = [
    ['NAME', 'F. AUGUSTA'],
    ['FOCUS', 'MOTION DESIGN'],
    ['TG', '@AUGUSTA.MOTION'],
    ['EMAIL', 'HI@AUGUSTA.STUDIO'],
  ];

  let rowY = 1020;
  const rowGap = 112;
  for (const [label, value] of rows) {
    ctx.textAlign = 'left';
    ctx.font = '800 37px "Inter Tight", sans-serif';
    ctx.fillStyle = '#252f2b';
    ctx.fillText(label, padX, rowY);

    ctx.textAlign = 'right';
    ctx.font = '800 39px "Inter Tight", sans-serif';
    ctx.fillStyle = '#080c0a';
    ctx.fillText(value, W - padX, rowY);

    ctx.save();
    ctx.strokeStyle = '#16201c';
    ctx.lineWidth = 5;
    ctx.setLineDash([6, 10]);
    ctx.beginPath();
    ctx.moveTo(padX, rowY + 58);
    ctx.lineTo(W - padX, rowY + 58);
    ctx.stroke();
    ctx.restore();

    rowY += rowGap;
  }

  ctx.fillStyle = '#0a4a2d';
  ctx.fillRect(padX, H - 84, 126, 13);
  ctx.textAlign = 'right';
  ctx.font = '800 30px "Inter Tight", sans-serif';
  ctx.fillStyle = '#2c3833';
  ctx.fillText('ID · AUG-001', W - padX, H - 94);
}

function paintBackCardCanvas(canvas: HTMLCanvasElement): void {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d')!;

  const bg = ctx.createLinearGradient(0, 0, W * 0.85, H);
  bg.addColorStop(0, '#0a2d1d');
  bg.addColorStop(0.52, '#061b11');
  bg.addColorStop(1, '#030d08');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.strokeStyle = 'rgba(207, 238, 224, 0.05)';
  ctx.lineWidth = 2;
  for (let i = -H; i < W + H; i += 64) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i - H * 0.45, H);
    ctx.stroke();
  }
  ctx.restore();

  ctx.strokeStyle = 'rgba(207, 238, 224, 0.24)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.roundRect(28, 28, W - 56, H - 56, 36);
  ctx.stroke();

  const padX = 76;

  ctx.fillStyle = 'rgba(207, 238, 224, 0.78)';
  ctx.font = '700 34px "Inter Tight", sans-serif';
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText('AUGUSTA // PASS', padX, 74);
  ctx.textAlign = 'right';
  ctx.fillText('NO. 001', W - padX, 74);

  const magY = 152;
  const magH = 124;
  const magGrad = ctx.createLinearGradient(0, magY, W, magY + magH);
  magGrad.addColorStop(0, '#050807');
  magGrad.addColorStop(0.45, '#161f1b');
  magGrad.addColorStop(0.55, '#222e29');
  magGrad.addColorStop(1, '#060a08');
  ctx.fillStyle = magGrad;
  ctx.fillRect(0, magY, W, magH);

  ctx.textAlign = 'center';
  ctx.fillStyle = '#e6f3ec';
  ctx.font = '900 220px "Inter Tight", sans-serif';
  ctx.fillText('AUG', W / 2, 430);

  ctx.fillStyle = 'rgba(207, 238, 224, 0.72)';
  ctx.font = '700 36px "Inter Tight", sans-serif';
  ctx.fillText('MOTION STUDIO · 2026', W / 2, 666);

  const rows: [string, string][] = [
    ['DISCIPLINE', 'MOTION & 3D'],
    ['STATUS', 'OPEN FOR WORK'],
    ['BASE', 'INDONESIA · GMT+7'],
  ];
  let rowY = 860;
  for (const [k, v] of rows) {
    ctx.textAlign = 'left';
    ctx.font = '700 34px "Inter Tight", sans-serif';
    ctx.fillStyle = 'rgba(207, 238, 224, 0.66)';
    ctx.fillText(k, padX, rowY);

    ctx.textAlign = 'right';
    ctx.font = '700 36px "Inter Tight", sans-serif';
    ctx.fillStyle = '#eef7f2';
    ctx.fillText(v, W - padX, rowY);

    ctx.save();
    ctx.strokeStyle = 'rgba(207, 238, 224, 0.28)';
    ctx.lineWidth = 3.5;
    ctx.setLineDash([6, 10]);
    ctx.beginPath();
    ctx.moveTo(padX, rowY + 56);
    ctx.lineTo(W - padX, rowY + 56);
    ctx.stroke();
    ctx.restore();

    rowY += 108;
  }

  const barX = padX;
  const barY = 1310;
  const barW = W - padX * 2;
  const barH = 128;
  const pattern = [
    3, 3, 1.5, 2.5, 4, 3, 2, 3, 1.5, 3.5, 5, 3, 2, 3, 3.5, 3.5, 1.5, 3.5, 3, 3,
    5, 3, 2, 4, 1.5, 3.5, 4, 3, 2.5, 3.5, 1.5, 3.5, 5, 3, 2, 4, 3, 3, 1.5, 3.5,
    4.5, 3.5, 2, 4, 3, 3, 1.5, 3.5, 5, 3, 2, 3, 3.5, 3.5, 2, 4, 3, 3, 3,
  ];
  const totalUnits = pattern.reduce((a, b) => a + b, 0);
  const unitPx = barW / totalUnits;
  let curX = barX;
  ctx.fillStyle = 'rgba(232, 245, 238, 0.9)';
  pattern.forEach((u, idx) => {
    const w = u * unitPx;
    if (idx % 2 === 0) {
      ctx.fillRect(curX, barY, w, barH);
    }
    curX += w;
  });

  ctx.textAlign = 'center';
  ctx.font = '700 32px "Inter Tight", sans-serif';
  ctx.fillStyle = 'rgba(207, 238, 224, 0.68)';
  ctx.fillText('HI@AUGUSTA.STUDIO · 2026', W / 2, 1484);
}

export function createBadge3DController(container: HTMLElement): Badge3DController {
  const isSoftwareGl = detectSoftwareWebGL();
  const FOV_DEG = 34;

  const renderer = new THREE.WebGLRenderer({
    alpha: true,
    antialias: !isSoftwareGl,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
  });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.94;
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = false;

  const canvas = renderer.domElement;
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  canvas.style.pointerEvents = 'none';
  container.innerHTML = '';
  container.appendChild(canvas);

  const scene = new THREE.Scene();

  // Moody dark-emerald studio environment map
  const envTex = createMoodyStudioEnvironment(renderer);
  scene.environment = envTex;

  // Clean 3-point studio lighting rig (no cast shadows on lanyard)
  const hemiLight = new THREE.HemisphereLight(0xd4eee1, 0x03110a, 0.48);
  scene.add(hemiLight);

  const keyLight = new THREE.DirectionalLight(0xfff4e0, 1.85);
  keyLight.castShadow = false;
  keyLight.position.set(360, 260, 820);
  scene.add(keyLight);
  scene.add(keyLight.target);

  const fillLight = new THREE.DirectionalLight(0x4f9978, 0.24);
  fillLight.position.set(-660, -140, 240);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0x92ecbf, 1.85);
  rimLight.position.set(-340, 320, -680);
  scene.add(rimLight);

  const camera = new THREE.PerspectiveCamera(FOV_DEG, 16 / 9, 10, 9000);
  let vpW = Math.max(1, window.innerWidth);
  let vpH = Math.max(1, window.innerHeight);

  function updateCamera(w: number, h: number) {
    vpW = Math.max(1, w);
    vpH = Math.max(1, h);
    camera.aspect = vpW / vpH;
    const camZ = (vpH / 2) / Math.tan(THREE.MathUtils.degToRad(FOV_DEG / 2));
    camera.position.set(0, 0, camZ);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    renderer.setSize(vpW, vpH, false);
  }
  updateCamera(vpW, vpH);

  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  const { strapColorMap, strapBumpMap, cuffColorMap, cuffBumpMap } = createWovenStrapTextures(maxAniso);
  const metalShadeTex = createBrushedMetalTexture();

  const strapMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: strapColorMap,
    bumpMap: strapBumpMap,
    bumpScale: 3.6,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.3,
  });

  const cuffMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: cuffColorMap,
    bumpMap: cuffBumpMap,
    bumpScale: 3.8,
    roughness: 0.9,
    metalness: 0.0,
    envMapIntensity: 0.3,
  });

  const stitchMat = new THREE.MeshStandardMaterial({
    color: 0x626d68,
    roughness: 0.95,
    metalness: 0.0,
  });

  // High-contrast satin-brushed chrome steel
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xc2cdc8,
    map: metalShadeTex,
    metalness: 0.92,
    roughness: 0.26,
    envMapIntensity: 1.55,
  });

  // Satin brushed stainless steel for trigger, clasp gate, rivet & grommets
  const satinSteelMat = new THREE.MeshStandardMaterial({
    color: 0x9aa6a0,
    map: metalShadeTex,
    metalness: 0.88,
    roughness: 0.34,
    envMapIntensity: 1.4,
  });

  // Deep recessed gunmetal shadow metal for swivel bearing axle & recessed creases
  const swivelAxleMat = new THREE.MeshStandardMaterial({
    color: 0x101714,
    metalness: 0.88,
    roughness: 0.38,
    envMapIntensity: 0.65,
  });

  // Thick PVC card side-edge & bevel material (sculpted anodized silver-slate edge + emerald core)
  const cardEdgeMat = new THREE.MeshStandardMaterial({
    color: 0xbac7c1,
    roughness: 0.26,
    metalness: 0.34,
    envMapIntensity: 1.35,
  });

  const cardCoreBandMat = new THREE.MeshStandardMaterial({
    color: 0x138a55,
    roughness: 0.28,
    metalness: 0.34,
    envMapIntensity: 1.2,
  });

  // Sculpted frosted-clear polycarbonate outer badge holder casing (crisp crystal highlights + solid bevels)
  const pouchHeaderMat = new THREE.MeshPhysicalMaterial({
    color: 0xc8dad1,
    roughness: 0.16,
    metalness: 0.1,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    envMapIntensity: 1.55,
  });

  const pouchRimMat = new THREE.MeshPhysicalMaterial({
    color: 0xd2e2da,
    roughness: 0.14,
    metalness: 0.12,
    clearcoat: 1.0,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.68,
    depthWrite: false,
    envMapIntensity: 1.65,
  });

  const pouchWindowMat = new THREE.MeshPhysicalMaterial({
    color: 0xd0e4da,
    roughness: 0.05,
    metalness: 0.04,
    clearcoat: 0.9,
    clearcoatRoughness: 0.05,
    transparent: true,
    opacity: 0.04,
    depthWrite: false,
    envMapIntensity: 1.05,
  });

  const frontCanvas = document.createElement('canvas');
  frontCanvas.width = 1024;
  frontCanvas.height = 1660;
  paintFrontCardCanvas(frontCanvas, null);
  const frontTex = new THREE.CanvasTexture(frontCanvas);
  frontTex.colorSpace = THREE.SRGBColorSpace;
  frontTex.anisotropy = maxAniso;

  const backCanvas = document.createElement('canvas');
  backCanvas.width = 1024;
  backCanvas.height = 1660;
  paintBackCardCanvas(backCanvas);
  const backTex = new THREE.CanvasTexture(backCanvas);
  backTex.colorSpace = THREE.SRGBColorSpace;
  backTex.anisotropy = maxAniso;

  const frontFaceMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: frontTex,
    roughness: 0.65,
    metalness: 0.02,
    envMapIntensity: 0.26,
  });

  const backFaceMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: backTex,
    roughness: 0.44,
    metalness: 0.1,
    envMapIntensity: 0.72,
  });

  const portraitImg = new Image();
  portraitImg.decoding = 'async';
  portraitImg.onload = () => {
    paintFrontCardCanvas(frontCanvas, portraitImg);
    frontTex.needsUpdate = true;
  };
  portraitImg.src = cardPhotoUrl;

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready
      .then(() => {
        paintFrontCardCanvas(frontCanvas, portraitImg);
        frontTex.needsUpdate = true;
        paintBackCardCanvas(backCanvas);
        backTex.needsUpdate = true;
      })
      .catch(() => {});
  }

  const rootGroup = new THREE.Group();
  scene.add(rootGroup);

  // =========================================================================
  // PART 1: Elastic 3D Woven Lanyard Strap (y = +40 .. -264)
  // =========================================================================
  const fabricGroup = new THREE.Group();
  rootGroup.add(fabricGroup);

  const strapOverhang = 40;
  const strapLen = LANYARD_STRAP_END_Y + 4 + strapOverhang;
  const strapGeo = new THREE.BoxGeometry(74, strapLen, 6.0, 1, 1, 1);
  strapGeo.translate(0, strapOverhang - strapLen / 2, 0);
  const strapMesh = new THREE.Mesh(strapGeo, strapMat);
  fabricGroup.add(strapMesh);

  const selvedgeGeo = new THREE.CylinderGeometry(3.0, 3.0, strapLen, 10);
  selvedgeGeo.translate(0, strapOverhang - strapLen / 2, 0);
  const leftSelvedge = new THREE.Mesh(selvedgeGeo, strapMat);
  leftSelvedge.position.x = -37;
  const rightSelvedge = new THREE.Mesh(selvedgeGeo, strapMat);
  rightSelvedge.position.x = 37;
  fabricGroup.add(leftSelvedge, rightSelvedge);

  // =========================================================================
  // PART 2: Rigid Stitched Cuff + Curved Chrome D-Ring + Upper Swivel Collar
  // =========================================================================
  const ringGroup = new THREE.Group();
  rootGroup.add(ringGroup);

  const cuffTopY = LANYARD_SWIVEL_Y - LANYARD_STRAP_END_Y;
  const cuffH = 74;
  const cuffGeo = new THREE.BoxGeometry(75.5, cuffH, 11.0);
  const cuffMesh = new THREE.Mesh(cuffGeo, cuffMat);
  cuffMesh.position.y = cuffTopY - cuffH / 2;
  ringGroup.add(cuffMesh);

  const foldWrapGeo = new THREE.CylinderGeometry(5.9, 5.9, 75.5, 16);
  foldWrapGeo.rotateZ(Math.PI / 2);
  const foldWrapMesh = new THREE.Mesh(foldWrapGeo, cuffMat);
  foldWrapMesh.position.y = cuffTopY - cuffH;
  ringGroup.add(foldWrapMesh);

  const stitchGeo = new THREE.BoxGeometry(62, 3.0, 12.0);
  const stitchBar1 = new THREE.Mesh(stitchGeo, stitchMat);
  stitchBar1.position.y = cuffTopY - 14;
  const stitchBar2 = new THREE.Mesh(stitchGeo, stitchMat);
  stitchBar2.position.y = cuffTopY - 21;
  ringGroup.add(stitchBar1, stitchBar2);

  // Recessed solid dark fold-underside sleeve inside the fabric wrap (zero floating translucent smudge!)
  const foldShadowGeo = new THREE.CylinderGeometry(5.6, 5.6, 74.5, 14);
  foldShadowGeo.rotateZ(Math.PI / 2);
  const foldShadowMesh = new THREE.Mesh(foldShadowGeo, swivelAxleMat);
  foldShadowMesh.position.set(0, cuffTopY - cuffH - 1.6, -1.2);
  ringGroup.add(foldShadowMesh);

  const dRingCurve = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(-14, 14, 0),
      new THREE.Vector3(-34, 24, 0),
      new THREE.Vector3(-42.5, 42, 0),
      new THREE.Vector3(-41, 56, 0),
      new THREE.Vector3(-24, 59, 0),
      new THREE.Vector3(24, 59, 0),
      new THREE.Vector3(41, 56, 0),
      new THREE.Vector3(42.5, 42, 0),
      new THREE.Vector3(34, 24, 0),
      new THREE.Vector3(14, 14, 0),
    ],
    false,
    'catmullrom',
    0.4
  );
  const dRingGeo = new THREE.TubeGeometry(dRingCurve, 44, 5.4, 16, false);
  const dRingMesh = new THREE.Mesh(dRingGeo, chromeMat);
  ringGroup.add(dRingMesh);

  const upperCollarProfile = [
    new THREE.Vector2(0.01, 27.5),
    new THREE.Vector2(9.5, 27.5),
    new THREE.Vector2(11.6, 25.5),
    new THREE.Vector2(11.6, 21.8),
    new THREE.Vector2(18.8, 21.2),
    new THREE.Vector2(20.8, 18.5),
    new THREE.Vector2(20.8, 6.2),
    new THREE.Vector2(18.0, 2.2),
    new THREE.Vector2(14.5, 1.5),
    new THREE.Vector2(0.01, 1.5),
  ];
  const upperCollarGeo = new THREE.LatheGeometry(upperCollarProfile, 32);
  const upperCollarMesh = new THREE.Mesh(upperCollarGeo, chromeMat);
  ringGroup.add(upperCollarMesh);

  const rivetGrooveGeo = new THREE.CylinderGeometry(12.2, 12.2, 2.2, 24);
  const rivetGroove = new THREE.Mesh(rivetGrooveGeo, swivelAxleMat);
  rivetGroove.position.y = 21.4;
  ringGroup.add(rivetGroove);

  // Dark recessed swivel bearing axle RIGHT at local y = 0 (exact seam shown in user reference!)
  const axleGeo = new THREE.CylinderGeometry(12.6, 12.6, 7.6, 24);
  const axleMesh = new THREE.Mesh(axleGeo, swivelAxleMat);
  axleMesh.position.y = 0;
  ringGroup.add(axleMesh);

  // =========================================================================
  // PART 3: 3D Spinning Lower Swivel Collar + Solid 3D Silver Lobster Clasp +
  //         Thick 3D Clear Protective Pouch + Thick 3D Double-Sided Card
  // =========================================================================
  const pouchGroup = new THREE.Group();
  pouchGroup.rotation.order = 'ZXY';
  rootGroup.add(pouchGroup);

  const lowerCollarProfile = [
    new THREE.Vector2(0.01, -1.6),
    new THREE.Vector2(15.4, -1.6),
    new THREE.Vector2(17.8, -3.6),
    new THREE.Vector2(17.8, -9.2),
    new THREE.Vector2(15.2, -12.0),
    new THREE.Vector2(13.2, -13.5),
    new THREE.Vector2(0.01, -13.5),
  ];
  const lowerCollarGeo = new THREE.LatheGeometry(lowerCollarProfile, 32);
  const lowerCollarMesh = new THREE.Mesh(lowerCollarGeo, chromeMat);
  pouchGroup.add(lowerCollarMesh);

  const neckGrooveGeo = new THREE.CylinderGeometry(13.8, 13.8, 2.4, 24);
  const neckGroove = new THREE.Mesh(neckGrooveGeo, swivelAxleMat);
  neckGroove.position.y = -12.8;
  pouchGroup.add(neckGroove);

  const claspBodyShape = new THREE.Shape();
  claspBodyShape.moveTo(-12.5, -12);
  claspBodyShape.lineTo(12.5, -12);
  claspBodyShape.quadraticCurveTo(18.5, -30, 21.5, -52);
  claspBodyShape.quadraticCurveTo(14.0, -56, 8.0, -52);
  claspBodyShape.lineTo(-9.0, -52);
  claspBodyShape.quadraticCurveTo(-18.5, -56, -20.5, -48);
  claspBodyShape.quadraticCurveTo(-16.5, -28, -12.5, -12);

  const claspBodyGeo = new THREE.ExtrudeGeometry(claspBodyShape, {
    depth: 11.5,
    bevelEnabled: true,
    bevelThickness: 4.8,
    bevelSize: 3.4,
    bevelSegments: 5,
    curveSegments: 18,
  });
  claspBodyGeo.translate(0, 0, -5.75);
  const claspBodyMesh = new THREE.Mesh(claspBodyGeo, chromeMat);
  pouchGroup.add(claspBodyMesh);

  const triggerShape = new THREE.Shape();
  triggerShape.moveTo(15, -35);
  triggerShape.lineTo(36, -39);
  triggerShape.quadraticCurveTo(42, -44, 38, -51);
  triggerShape.lineTo(16, -50);
  triggerShape.closePath();

  const triggerGeo = new THREE.ExtrudeGeometry(triggerShape, {
    depth: 7.5,
    bevelEnabled: true,
    bevelThickness: 2.6,
    bevelSize: 2.0,
    bevelSegments: 4,
  });
  triggerGeo.translate(0, 0, -3.75);
  const triggerMesh = new THREE.Mesh(triggerGeo, satinSteelMat);
  pouchGroup.add(triggerMesh);

  const rivetOuterGeo = new THREE.CylinderGeometry(7.2, 7.2, 21.6, 20);
  rivetOuterGeo.rotateX(Math.PI / 2);
  const rivetOuterMesh = new THREE.Mesh(rivetOuterGeo, satinSteelMat);
  rivetOuterMesh.position.set(1, -38, 0);
  pouchGroup.add(rivetOuterMesh);

  const rivetCenterGeo = new THREE.CylinderGeometry(4.0, 4.0, 22.6, 16);
  rivetCenterGeo.rotateX(Math.PI / 2);
  const rivetCenterMesh = new THREE.Mesh(rivetCenterGeo, swivelAxleMat);
  rivetCenterMesh.position.set(1, -38, 0);
  pouchGroup.add(rivetCenterMesh);

  const hookCurve = new THREE.CatmullRomCurve3(
    [
      new THREE.Vector3(12, -46, 0),
      new THREE.Vector3(23, -68, 0),
      new THREE.Vector3(23, -88, 0),
      new THREE.Vector3(12, -101, 0),
      new THREE.Vector3(-4, -102.5, 0),
      new THREE.Vector3(-20, -93, 0),
      new THREE.Vector3(-24, -77, 0),
      new THREE.Vector3(-20, -64, 0),
    ],
    false,
    'catmullrom',
    0.45
  );
  const hookGeo = new THREE.TubeGeometry(hookCurve, 36, 5.5, 16, false);
  const hookMesh = new THREE.Mesh(hookGeo, chromeMat);
  pouchGroup.add(hookMesh);

  const gateCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-12, -48, 0),
    new THREE.Vector3(-19.5, -62, 0),
    new THREE.Vector3(-21, -72, 0),
  ]);
  const gateGeo = new THREE.TubeGeometry(gateCurve, 12, 4.5, 12, false);
  const gateMesh = new THREE.Mesh(gateGeo, satinSteelMat);
  pouchGroup.add(gateMesh);

  // =========================================================================
  // 3c. Thick 3D Smoked-Clear Protective Badge Holder
  // =========================================================================
  const pouchW = 296;
  const headerH = 54;
  const headerCenterY = -115;

  const headerShape = createRoundedRectShape(pouchW, headerH, 16);
  headerShape.holes.push(createOvalHolePath(0, 6, 36, 11));
  headerShape.holes.push(createCircleHolePath(-96, 4, 13.5));
  headerShape.holes.push(createCircleHolePath(96, 4, 13.5));

  const headerGeo = new THREE.ExtrudeGeometry(headerShape, {
    depth: 12.0,
    bevelEnabled: true,
    bevelThickness: 3.0,
    bevelSize: 2.6,
    bevelSegments: 4,
    curveSegments: 16,
  });
  headerGeo.translate(0, headerCenterY, -6.0);
  const headerMesh = new THREE.Mesh(headerGeo, pouchHeaderMat);
  headerMesh.renderOrder = 3;
  pouchGroup.add(headerMesh);

  const grommetGeo = new THREE.TorusGeometry(14.0, 2.8, 12, 24);
  const grommetLeft = new THREE.Mesh(grommetGeo, satinSteelMat);
  grommetLeft.position.set(-96, headerCenterY + 4, 0);
  grommetLeft.scale.z = 2.6;
  const grommetRight = new THREE.Mesh(grommetGeo, satinSteelMat);
  grommetRight.position.set(96, headerCenterY + 4, 0);
  grommetRight.scale.z = 2.6;
  pouchGroup.add(grommetLeft, grommetRight);

  const weldGeo = new THREE.BoxGeometry(pouchW - 8, 6, 20);
  const weldMesh = new THREE.Mesh(weldGeo, pouchRimMat);
  weldMesh.position.set(0, -142, 0);
  weldMesh.renderOrder = 4;
  pouchGroup.add(weldMesh);

  const sleeveH = 440;
  const sleeveCenterY = -360;
  const outerRimShape = createRoundedRectShape(pouchW, sleeveH, 24);
  const innerWindowCut = createRoundedRectShape(pouchW - 22, sleeveH - 22, 16);
  outerRimShape.holes.push(innerWindowCut);

  const outerRimGeo = new THREE.ExtrudeGeometry(outerRimShape, {
    depth: 22.0,
    bevelEnabled: true,
    bevelThickness: 3.4,
    bevelSize: 2.6,
    bevelSegments: 4,
    curveSegments: 18,
  });
  outerRimGeo.translate(0, sleeveCenterY, -11.0);
  const outerRimMesh = new THREE.Mesh(outerRimGeo, pouchRimMat);
  outerRimMesh.renderOrder = 5;
  pouchGroup.add(outerRimMesh);

  const windowShape = createRoundedRectShape(pouchW - 14, sleeveH - 14, 18);
  const windowGeo = new THREE.ShapeGeometry(windowShape, 12);
  const frontWindow = new THREE.Mesh(windowGeo, pouchWindowMat);
  frontWindow.position.set(0, sleeveCenterY, 13.6);
  frontWindow.renderOrder = 6;
  const backWindow = new THREE.Mesh(windowGeo, pouchWindowMat);
  backWindow.rotation.y = Math.PI;
  backWindow.position.set(0, sleeveCenterY, -13.6);
  backWindow.renderOrder = 6;
  pouchGroup.add(frontWindow, backWindow);

  // =========================================================================
  // 3d. SUBSTANTIAL THICK 3D Solid Laminated PVC Designer Card (18.8 units thick!)
  // =========================================================================
  const cardW = 258;
  const cardH = 416;
  const cardCoreDepth = 14.4;
  const cardBevel = 2.2;
  const cardCenterY = sleeveCenterY;

  const cardShape = createRoundedRectShape(cardW - cardBevel * 2, cardH - cardBevel * 2, 14);
  const cardBodyGeo = new THREE.ExtrudeGeometry(cardShape, {
    depth: cardCoreDepth,
    bevelEnabled: true,
    bevelThickness: cardBevel,
    bevelSize: cardBevel,
    bevelSegments: 5,
    curveSegments: 18,
  });
  cardBodyGeo.translate(0, cardCenterY, -cardCoreDepth / 2);
  const cardBodyMesh = new THREE.Mesh(cardBodyGeo, cardEdgeMat);
  cardBodyMesh.renderOrder = 1;
  pouchGroup.add(cardBodyMesh);

  const coreBandOuter = createRoundedRectShape(cardW + 0.6, cardH + 0.6, 15.5);
  const coreBandInner = createRoundedRectShape(cardW - 4.0, cardH - 4.0, 13.5);
  coreBandOuter.holes.push(coreBandInner);
  const coreBandGeo = new THREE.ExtrudeGeometry(coreBandOuter, {
    depth: 5.0,
    bevelEnabled: false,
    curveSegments: 18,
  });
  coreBandGeo.translate(0, cardCenterY, -2.5);
  const coreBandMesh = new THREE.Mesh(coreBandGeo, cardCoreBandMat);
  coreBandMesh.renderOrder = 1;
  pouchGroup.add(coreBandMesh);

  const faceW = cardW - 5;
  const faceH = cardH - 5;
  const faceShape = createRoundedRectShape(faceW, faceH, 13);
  const faceGeo = new THREE.ShapeGeometry(faceShape, 14);
  const posAttr = faceGeo.attributes.position;
  const uvArr = new Float32Array(posAttr.count * 2);
  for (let i = 0; i < posAttr.count; i++) {
    const px = posAttr.getX(i);
    const py = posAttr.getY(i);
    uvArr[i * 2] = (px + faceW / 2) / faceW;
    uvArr[i * 2 + 1] = (py + faceH / 2) / faceH;
  }
  faceGeo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));

  const faceZ = cardCoreDepth / 2 + cardBevel + 0.25;

  const frontFaceMesh = new THREE.Mesh(faceGeo, frontFaceMat);
  frontFaceMesh.position.set(0, cardCenterY, faceZ);
  frontFaceMesh.renderOrder = 2;
  pouchGroup.add(frontFaceMesh);

  const backFaceMesh = new THREE.Mesh(faceGeo, backFaceMat);
  backFaceMesh.rotation.y = Math.PI;
  backFaceMesh.position.set(0, cardCenterY, -faceZ);
  backFaceMesh.renderOrder = 2;
  pouchGroup.add(backFaceMesh);

  if (!isSoftwareGl) {
    renderer.compile(scene, camera);
  }

  let syncTimer = 0;

  return {
    isSoftwareGl,

    syncAndRender(tr: CardRenderTransforms, anchor: BadgeAnchorMetrics) {
      if (!anchor.visible || anchor.opacity <= 0.01 || anchor.scale <= 0.01) {
        container.style.opacity = '0';
        return;
      }

      container.style.opacity = String(anchor.opacity);

      const pinScreenX = anchor.left + LANYARD_ANCHOR_X * anchor.scale;
      const pinScreenY = anchor.top;
      const rootX = pinScreenX - vpW / 2;
      const rootY = vpH / 2 - pinScreenY;
      const s = anchor.scale;
      rootGroup.position.set(rootX, rootY, 0);
      rootGroup.scale.setScalar(s);

      // Keep studio keyLight aimed smoothly at the badge across drag/scale (no shadows cast)
      const targetX = rootX + tr.pouchX * 0.45 * s;
      const targetY = rootY - (480 + tr.pouchY * 0.45) * s;
      keyLight.target.position.set(targetX, targetY, 0);
      keyLight.position.set(targetX + 360 * s, targetY + 260 * s, 820 * s);

      const strapRotZ = -THREE.MathUtils.degToRad(tr.strapAngleDeg);
      const ringRotZ = -THREE.MathUtils.degToRad(tr.ringAngleDeg);
      const pouchRotZ = -THREE.MathUtils.degToRad(tr.pouchAngleDeg);
      const pouchRotX = THREE.MathUtils.degToRad(tr.tiltXDeg);
      const pouchRotY = THREE.MathUtils.degToRad(tr.spinYDeg);

      fabricGroup.rotation.z = strapRotZ;
      fabricGroup.scale.set(1, tr.fabricScaleY, 1);
      strapColorMap.repeat.y = 2.75 * tr.fabricScaleY;
      strapBumpMap.repeat.y = 2.75 * tr.fabricScaleY;

      ringGroup.position.set(tr.ringX, -(LANYARD_SWIVEL_Y + tr.ringY), 0);
      ringGroup.rotation.z = ringRotZ;

      pouchGroup.position.set(tr.pouchX, -(LANYARD_SWIVEL_Y + tr.pouchY), 0);
      pouchGroup.rotation.set(pouchRotX, pouchRotY, pouchRotZ, 'ZXY');

      renderer.render(scene, camera);
    },

    afterDraw(cb: () => void): number {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (gl && typeof gl.fenceSync === 'function') {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            syncTimer = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            syncTimer = window.setTimeout(cb, 80);
          }
        };
        syncTimer = window.setTimeout(poll, 5);
        return syncTimer;
      }
      syncTimer = window.setTimeout(cb, 80);
      return syncTimer;
    },

    resize(width: number, height: number) {
      updateCamera(width, height);
    },

    dispose() {
      window.clearTimeout(syncTimer);
      envTex.dispose();
      strapColorMap.dispose();
      strapBumpMap.dispose();
      cuffColorMap.dispose();
      cuffBumpMap.dispose();
      metalShadeTex.dispose();
      frontTex.dispose();
      backTex.dispose();
      scene.traverse(obj => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
          else obj.material.dispose();
        }
      });
      renderer.dispose();
    },
  };
}
