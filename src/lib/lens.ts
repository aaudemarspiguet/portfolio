/**
 * Real refraction behind the glass, for testing on a phone with #lens (see lib/perfFlags).
 *
 * Without #lens the glass is CSS frost: backdrop-filter blur and saturate under a tint. With it, a
 * glass element bends what's behind it like a lens with a rounded rim: flat in the middle, and
 * near the edge it pulls in the picture from just outside, more the closer to the edge (a convex
 * bezel). Two routes draw it, because Safari can't bend a backdrop (WebKit bug 245510):
 *
 *   - Room view: the room's own WebGL render bends its picture under each glass panel
 *     (components/room/roomLens.ts).
 *   - Every other page and plain view: the top bar carries a copy of the page that scrolls with
 *     it, bent by an SVG displacement map (components/DomLens.tsx).
 *
 * Both use the same shape and the same bend, from here, so the two views match. Every size here is
 * in CSS pixels. Corner radii are read from each element's computed style, never written here, so
 * the lens always follows the site's radius system.
 */

/** How one kind of glass bends and frosts. */
export type LensOptics = {
  /** Width of the curved rim, from the edge inwards. */
  bezel: number;
  /** How far, at the very edge, the lens reaches outside itself for the picture it shows. */
  bend: number;
  /** Magnification over the whole lens (0.04 = 4%), for small round controls. */
  zoom: number;
  /** Frost: blur radius of the bent picture. */
  frost: number;
  /** Red and blue split this far apart at the rim, as real glass disperses light. */
  aberration: number;
  /** Strength of the light caught by the rim. */
  specular: number;
};

const CONTROL: LensOptics = { bezel: 14, bend: 10, zoom: 0, frost: 2, aberration: 1.2, specular: 1 };
const MENU: LensOptics = { bezel: 18, bend: 12, zoom: 0, frost: 12, aberration: 1.4, specular: 0.9 };
const SHEET: LensOptics = { bezel: 22, bend: 14, zoom: 0, frost: 16, aberration: 1.4, specular: 0.8 };

/** Glass that sits over the room, drawn in its order on the page (later wins where they overlap). */
export const ROOM_LENS_TARGETS: { selector: string; optics: LensOptics }[] = [
  { selector: ".ln-nav", optics: CONTROL },
  { selector: ".ln-mbar__title", optics: CONTROL },
  { selector: ".ln-mbar__end", optics: CONTROL },
  {
    selector: ".ln-stage__bar > .ln-btn:not(.ln-btn--primary):not(.ln-btn--ink):not(.ln-btn--text)",
    optics: { ...CONTROL, zoom: 0.03 },
  },
  { selector: ".ln-deck", optics: CONTROL },
  { selector: ".ln-tour", optics: CONTROL },
  { selector: ".ln-toast span", optics: CONTROL },
  { selector: ".ln-peek__card", optics: SHEET },
  { selector: ".ln-gsheet", optics: SHEET },
  { selector: ".ln-gmenu", optics: MENU },
];

/**
 * Glass that floats over the page in plain view and on the other pages: the top bar. Menus,
 * sheets and toasts stay frosted there, since each would need its own copy of the page, made when
 * it opens (a hitch on the tap that opens it).
 */
export const DOM_LENS_TARGETS: { selector: string; optics: LensOptics }[] = [
  { selector: ".ln-nav", optics: CONTROL },
  { selector: ".ln-mbar__title", optics: CONTROL },
  { selector: ".ln-mbar__end", optics: CONTROL },
];

/** The most lenses the room's shader draws at once. */
export const MAX_ROOM_LENSES = 8;

/** Signed distance from point (px, py), relative to the centre, to a rounded rectangle: < 0 inside. */
export function roundedRectSdf(px: number, py: number, halfW: number, halfH: number, radius: number) {
  const r = Math.min(radius, halfW, halfH);
  const qx = Math.abs(px) - halfW + r;
  const qy = Math.abs(py) - halfH + r;
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  return outside + Math.min(Math.max(qx, qy), 0) - r;
}

/** How much of the rim's full bend applies at a depth `inside` px in from the edge (1 at the edge). */
export function rimBend(inside: number, bezel: number) {
  if (inside <= 0) return 1;
  const t = Math.max(0, 1 - inside / Math.max(1, bezel));
  return t * t;
}

/** A corner radius in px from a computed border-radius value ("999px", "26px", "50%", "26px 26px"). */
export function radiusPx(value: string, w: number, h: number) {
  const first = value.trim().split(/\s+/)[0] ?? "0";
  const n = parseFloat(first);
  if (!Number.isFinite(n)) return 0;
  const px = first.endsWith("%") ? (n / 100) * Math.min(w, h) : n;
  return Math.max(0, Math.min(px, w / 2, h / 2));
}

/**
 * Where a lens shows the picture from, as an offset in px from point (px, py) (relative to the
 * centre). Outward along the rim's normal near the edge, and towards the centre for zoom. The
 * room's shader does the same sum (roomLens.ts); keep them in step.
 */
export function lensOffset(
  px: number,
  py: number,
  halfW: number,
  halfH: number,
  radius: number,
  optics: Pick<LensOptics, "bezel" | "bend" | "zoom">,
): [number, number] {
  const d = roundedRectSdf(px, py, halfW, halfH, radius);
  if (d >= 0) return [0, 0];
  const e = 0.5;
  const nx = roundedRectSdf(px + e, py, halfW, halfH, radius) - roundedRectSdf(px - e, py, halfW, halfH, radius);
  const ny = roundedRectSdf(px, py + e, halfW, halfH, radius) - roundedRectSdf(px, py - e, halfW, halfH, radius);
  const len = Math.hypot(nx, ny) || 1;
  const k = rimBend(-d, optics.bezel) * optics.bend;
  return [(nx / len) * k - px * optics.zoom, (ny / len) * k - py * optics.zoom];
}

/**
 * The displacement map for an SVG feDisplacementMap: an RGBA image of the lens plus `margin` px on
 * every side, red for x and green for y, 128 for no move. The filter moves each pixel by
 * scale × (channel / 255 − 0.5), so `scale` is twice the largest offset.
 */
export function buildDisplacementMap(
  width: number,
  height: number,
  radius: number,
  optics: Pick<LensOptics, "bezel" | "bend" | "zoom">,
  margin: number,
) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const W = w + margin * 2;
  const H = h + margin * 2;
  const halfW = w / 2;
  const halfH = h / 2;
  const maxOffset = optics.bend + optics.zoom * Math.hypot(halfW, halfH) + 1;
  const scale = maxOffset * 2;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const [dx, dy] = lensOffset(x + 0.5 - margin - halfW, y + 0.5 - margin - halfH, halfW, halfH, radius, optics);
      data[i] = Math.round(128 + (dx / scale) * 255);
      data[i + 1] = Math.round(128 + (dy / scale) * 255);
      data[i + 2] = 128;
      data[i + 3] = 255;
    }
  }
  return { data, width: W, height: H, scale };
}
