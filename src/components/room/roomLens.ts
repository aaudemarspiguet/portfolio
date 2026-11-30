import * as THREE from "three";
import { MAX_ROOM_LENSES, ROOM_LENS_TARGETS, radiusPx, type LensOptics } from "@/lib/lens";

/**
 * #lens in room view: real refraction, drawn by the room's own WebGL (see lib/lens.ts).
 *
 * The room renders into a texture instead of the screen. Then one full-screen pass copies it to
 * the screen, and under each glass panel that sits wholly over the room (the bar, the deck, the
 * tour note, sheets, peek cards, menus) it draws the room bent by a lens with a rounded rim,
 * frosted from the texture's mipmaps, with the rim catching the light. Those panels drop their CSS
 * blur while they're lensed (data-lens="room"), or it would smear the bend.
 *
 * It works wherever WebGL does, iPhone Safari included, and it's live: the room moves under the
 * glass. It can't bend the page's own HTML (the hero's words over the room), only the room.
 */
export type RoomLens = {
  /** Where the room renders while the lens is on. */
  target: THREE.WebGLRenderTarget;
  /** Match the texture to the drawing buffer. */
  resize(): void;
  /** Read where the glass is. True when it moved since the last present. */
  scan(): boolean;
  /** Draw the room, bent under the glass, to the screen. */
  present(): void;
  /** Hand every panel back to CSS frost (plain view). */
  release(): void;
  /** One line for the #debug readout. */
  stats(): string;
  dispose(): void;
};

const VERT = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

// The same lens as lib/lens.ts (roundedRectSdf, rimBend, lensOffset), in buffer pixels with y up.
const FRAG = /* glsl */ `
  #define MAX_LENSES ${MAX_ROOM_LENSES}
  uniform sampler2D tScene;
  uniform vec2 uRes;
  uniform float uPx;
  uniform int uCount;
  uniform vec4 uBox[MAX_LENSES];   // centre x, y and half width, height
  uniform vec4 uShape[MAX_LENSES]; // corner radius, bezel, bend, zoom
  uniform vec4 uLook[MAX_LENSES];  // frost (mip level), aberration, specular, opacity
  varying vec2 vUv;

  float sdRound(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  // Frost: a blurrier mip level, with four taps half a blur apart to hide its blocks.
  vec3 frosted(vec2 px, float lod) {
    vec2 uv = px / uRes;
    if (lod < 0.5) return texture2D(tScene, uv).rgb;
    vec2 o = exp2(lod) * 0.5 / uRes;
    return 0.25 * (
      texture2D(tScene, uv + vec2(o.x, o.y), lod).rgb +
      texture2D(tScene, uv + vec2(-o.x, o.y), lod).rgb +
      texture2D(tScene, uv + vec2(o.x, -o.y), lod).rgb +
      texture2D(tScene, uv - o, lod).rgb
    );
  }

  void main() {
    vec2 frag = gl_FragCoord.xy;
    vec3 col = texture2D(tScene, vUv).rgb;
    for (int i = 0; i < MAX_LENSES; i++) {
      if (i >= uCount) break;
      vec2 hs = uBox[i].zw;
      vec2 p = frag - uBox[i].xy;
      if (abs(p.x) > hs.x || abs(p.y) > hs.y) continue;
      float r = min(uShape[i].x, min(hs.x, hs.y));
      float d = sdRound(p, hs, r);
      if (d >= 0.0) continue;
      vec2 n = vec2(
        sdRound(p + vec2(0.5, 0.0), hs, r) - sdRound(p - vec2(0.5, 0.0), hs, r),
        sdRound(p + vec2(0.0, 0.5), hs, r) - sdRound(p - vec2(0.0, 0.5), hs, r)
      );
      n /= max(length(n), 1e-4);
      float t = clamp(1.0 + d / max(uShape[i].y, 1.0), 0.0, 1.0);
      float rim = t * t;
      vec2 src = frag + n * rim * uShape[i].z - p * uShape[i].w;
      float lod = uLook[i].x;
      float ab = uLook[i].y * rim;
      vec3 g = ab > 0.25
        ? vec3(frosted(src + n * ab, lod).r, frosted(src, lod).g, frosted(src - n * ab, lod).b)
        : frosted(src, lod);
      // Light caught by the rim: a hairline, brightest where the edge faces up and to the left,
      // fainter opposite, and a soft glow across the bezel on the lit side.
      float facing = dot(n, normalize(vec2(-0.55, 0.85)));
      float line = 1.0 - smoothstep(0.0, 1.5 * uPx, -d);
      float spec = line * (0.5 + 0.5 * max(facing, 0.0) + 0.25 * max(-facing, 0.0)) + rim * 0.3 * max(facing, 0.0);
      g += spec * 0.3 * uLook[i].z;
      col = mix(col, g, uLook[i].w);
    }
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

type Slot = { el: HTMLElement; optics: LensOptics };

/** The element's opacity times its ancestors', so a fading panel fades its lens too. */
function effectiveOpacity(el: HTMLElement) {
  let o = 1;
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    o *= parseFloat(getComputedStyle(n).opacity) || 0;
    if (o < 0.01) return 0;
  }
  return o;
}

export function createRoomLens(renderer: THREE.WebGLRenderer, canvas: HTMLCanvasElement, samples: number): RoomLens {
  // Half-float keeps dark corners of the room smooth through the copy. A phone that can't draw
  // into half-float gets 8-bit (the #debug line says which).
  const half = renderer.extensions.has("EXT_color_buffer_float") || renderer.extensions.has("EXT_color_buffer_half_float");
  const target = new THREE.WebGLRenderTarget(1, 1, {
    type: half ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
  });
  const box = Array.from({ length: MAX_ROOM_LENSES }, () => new THREE.Vector4());
  const shape = Array.from({ length: MAX_ROOM_LENSES }, () => new THREE.Vector4());
  const look = Array.from({ length: MAX_ROOM_LENSES }, () => new THREE.Vector4());
  const material = new THREE.ShaderMaterial({
    uniforms: {
      tScene: { value: target.texture },
      uRes: { value: new THREE.Vector2(1, 1) },
      uPx: { value: 1 },
      uCount: { value: 0 },
      uBox: { value: box },
      uShape: { value: shape },
      uLook: { value: look },
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    depthTest: false,
    depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(quad);
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const size = new THREE.Vector2(1, 1);

  let marked = new Set<HTMLElement>();
  let lastKey = "";
  let count = 0;
  const timing = { scans: 0, ms: 0, avg: 0 };

  function resize() {
    renderer.getDrawingBufferSize(size);
    target.setSize(Math.max(1, size.x), Math.max(1, size.y));
    material.uniforms.uRes.value.copy(size);
  }

  function collect(): Slot[] {
    const slots: Slot[] = [];
    for (const { selector, optics } of ROOM_LENS_TARGETS) {
      document.querySelectorAll<HTMLElement>(selector).forEach((el) => slots.push({ el, optics }));
    }
    // Page order, so a menu over the bar is drawn after (over) the bar.
    slots.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return slots;
  }

  function scan() {
    const t0 = performance.now();
    const cr = canvas.getBoundingClientRect();
    renderer.getDrawingBufferSize(size);
    const sx = cr.width ? size.x / cr.width : 1;
    const sy = cr.height ? size.y / cr.height : 1;
    const next = new Set<HTMLElement>();
    let n = 0;
    const key: number[] = [];
    for (const { el, optics } of collect()) {
      if (n >= MAX_ROOM_LENSES) break;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      // Only glass wholly over the room. Glass over the page keeps its CSS frost.
      const over = r.left >= cr.left - 1 && r.right <= cr.right + 1 && r.top >= cr.top - 1 && r.bottom <= cr.bottom + 1;
      if (!over) continue;
      const alpha = effectiveOpacity(el);
      if (alpha <= 0) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden") continue;
      next.add(el);
      const cx = (r.left + r.width / 2 - cr.left) * sx;
      const cy = size.y - (r.top + r.height / 2 - cr.top) * sy;
      const radius = radiusPx(cs.borderTopLeftRadius, r.width, r.height) * sx;
      box[n].set(cx, cy, (r.width / 2) * sx, (r.height / 2) * sy);
      shape[n].set(radius, optics.bezel * sx, optics.bend * sx, optics.zoom);
      look[n].set(Math.log2(Math.max(1, optics.frost * sx)), optics.aberration * sx, optics.specular, alpha);
      key.push(cx, cy, r.width, r.height, radius, alpha);
      n++;
    }
    // Lensed panels drop their CSS blur; the rest get it back.
    marked.forEach((el) => {
      if (!next.has(el) && el.dataset.lens === "room") delete el.dataset.lens;
    });
    next.forEach((el) => {
      if (el.dataset.lens !== "room") el.dataset.lens = "room";
    });
    marked = next;
    count = n;
    material.uniforms.uCount.value = n;
    material.uniforms.uPx.value = sx;
    const k = key.map((v) => v.toFixed(1)).join(",");
    const changed = k !== lastKey;
    lastKey = k;
    timing.scans++;
    timing.ms += performance.now() - t0;
    if (timing.scans >= 30) {
      timing.avg = timing.ms / timing.scans;
      timing.scans = 0;
      timing.ms = 0;
    }
    return changed;
  }

  function present() {
    renderer.setRenderTarget(null);
    renderer.render(quadScene, quadCam);
  }

  function release() {
    if (!marked.size) return;
    marked.forEach((el) => {
      if (el.dataset.lens === "room") delete el.dataset.lens;
    });
    marked = new Set();
    lastKey = "";
  }

  function stats() {
    return `lens ${count} panel${count === 1 ? "" : "s"} · room ${target.width}×${target.height} ${half ? "half-float" : "8-bit"}${
      samples ? ` · ${samples}x aa` : " · no aa"
    } · scan ${timing.avg.toFixed(2)} ms`;
  }

  function dispose() {
    release();
    target.dispose();
    material.dispose();
    quad.geometry.dispose();
  }

  resize();
  return { target, resize, scan, present, release, stats, dispose };
}
