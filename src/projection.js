// Taft Rush: 2.5D perspective projection shared by every renderer. Owned by the lead.
import { CAMERA, VIEW } from './config.js';
import { state } from './state.js';

export const view = { w: 390, h: 844, dpr: 1, cx: 195, horizonY: 304, focal: 420 };

/** CSS pixel size. The canvas transform is already scaled by dpr, so draw in CSS px. */
export function setView(w, h, dpr) {
  view.w = w; view.h = h; view.dpr = dpr;
  view.cx = w / 2;
  view.horizonY = h * CAMERA.horizon;
  // px per unit at the player: fits three lanes across, player feet near 80% height
  const perUnit = Math.min(w * 0.155, (h * 0.44) / CAMERA.height);
  view.focal = perUnit * CAMERA.back;
}

/** px per world unit at depth z */
export function scaleAt(z) {
  return view.focal / (Math.max(z, VIEW.nearClip) + CAMERA.back);
}
export function projectX(x, z) {
  return view.cx + (x - state.camera.x) * scaleAt(z);
}
export function projectY(y, z) {
  return view.horizonY + (CAMERA.height - y) * scaleAt(z);
}
