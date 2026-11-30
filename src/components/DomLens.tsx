"use client";

import { useEffect } from "react";
import { buildDisplacementMap, DOM_LENS_TARGETS, radiusPx, type LensOptics } from "@/lib/lens";
import { readPerfFlags } from "@/lib/perfFlags";

/**
 * #lens on the page (plain view and every other route): the top bar bends the page under it.
 *
 * Safari can't bend a backdrop (backdrop-filter: url() is Chromium only, WebKit bug 245510), but
 * it can bend an element with filter: url(). So each bar gets a copy of the page, in a layer just
 * under the header, clipped to the bar's shape and moved every frame to line up with the real page
 * as it scrolls. An SVG feDisplacementMap bends the copy with the same lens as the room
 * (lib/lens.ts), and the bar drops its CSS blur while it's lensed (data-lens="dom").
 *
 * What the copy can't show: anything that changed since it was made (it's made again when what's
 * under the bar changes, and otherwise when the page settles), a playing video (it shows the
 * poster) and the room (in room view the room's own lens takes over). Without #lens nothing here
 * runs.
 */
export function DomLens() {
  useEffect(() => {
    const flags = readPerfFlags(window.location.hash);
    if (!flags.lens) return;
    return startDomLens(flags.debug);
  }, []);
  return null;
}

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
/** A change anywhere on the page is copied over once it has been still this long. */
const SETTLE_MS = 400;
/** And never more often than this, so a running animation can't keep copying the page. */
const RECOPY_MS = 1200;

type Mirror = {
  el: HTMLElement;
  optics: LensOptics;
  box: HTMLDivElement;
  lens: HTMLDivElement;
  page: HTMLDivElement;
  filter: SVGFilterElement;
  feImage: SVGFEImageElement;
  feDisp: SVGFEDisplacementMapElement;
  mapKey: string;
  copied: number;
};

/** The page, ready to sit inside the bar: nothing in it plays, loads lazily or takes focus. */
function copyPage(main: HTMLElement) {
  const copy = main.cloneNode(true) as HTMLElement;
  // The copy comes after the real page, so getElementById and #anchors still find the real one.
  copy.removeAttribute("id");
  copy.querySelectorAll("script, iframe, audio").forEach((n) => n.remove());
  copy.querySelectorAll("video").forEach((v) => {
    v.removeAttribute("autoplay");
    v.removeAttribute("src");
    v.querySelectorAll("source").forEach((s) => s.remove());
    v.preload = "none";
  });
  copy.querySelectorAll("img").forEach((img) => {
    img.loading = "eager";
  });
  return copy;
}

function effectiveOpacity(el: HTMLElement) {
  let o = 1;
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    o *= parseFloat(getComputedStyle(n).opacity) || 0;
    if (o < 0.01) return 0;
  }
  return o;
}

function startDomLens(debug: boolean) {
  const root = document.documentElement;
  const layer = document.createElement("div");
  layer.className = "ln-lens-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.inert = true;
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("class", "ln-lens-defs");
  layer.appendChild(svg);
  document.body.appendChild(layer);
  const readout = debug ? document.createElement("div") : null;
  if (readout) {
    readout.className = "ln-lens-perf";
    readout.setAttribute("aria-hidden", "true");
    document.body.appendChild(readout);
  }

  const mirrors = new Map<HTMLElement, Mirror>();
  let filterSeq = 0;
  let pageDirty = false;
  let urgent = false;
  let lastChange = 0;
  let lastCopy = 0;
  const stats = { copies: 0, copyMs: 0, maps: 0, mapMs: 0, frames: 0, syncMs: 0, t0: performance.now(), sync: 0 };

  function makeMirror(el: HTMLElement, optics: LensOptics): Mirror {
    const box = document.createElement("div");
    box.className = "ln-lens-mirror";
    const lens = document.createElement("div");
    lens.className = "ln-lens-mirror__lens";
    const page = document.createElement("div");
    page.className = "ln-lens-mirror__page";
    lens.appendChild(page);
    box.appendChild(lens);
    layer.appendChild(box);
    const filter = document.createElementNS(SVG_NS, "filter");
    filter.setAttribute("filterUnits", "userSpaceOnUse");
    filter.setAttribute("primitiveUnits", "userSpaceOnUse");
    filter.setAttribute("color-interpolation-filters", "sRGB");
    const feImage = document.createElementNS(SVG_NS, "feImage");
    feImage.setAttribute("preserveAspectRatio", "none");
    feImage.setAttribute("result", "map");
    const feDisp = document.createElementNS(SVG_NS, "feDisplacementMap");
    feDisp.setAttribute("in", "SourceGraphic");
    feDisp.setAttribute("in2", "map");
    feDisp.setAttribute("xChannelSelector", "R");
    feDisp.setAttribute("yChannelSelector", "G");
    feDisp.setAttribute("result", "bent");
    const blur = document.createElementNS(SVG_NS, "feGaussianBlur");
    blur.setAttribute("in", "bent");
    blur.setAttribute("stdDeviation", String(optics.frost / 2));
    filter.append(feImage, feDisp, blur);
    svg.appendChild(filter);
    return { el, optics, box, lens, page, filter, feImage, feDisp, mapKey: "", copied: 0 };
  }

  function dropMirror(m: Mirror) {
    m.box.remove();
    m.filter.remove();
    if (m.el.dataset.lens === "dom") delete m.el.dataset.lens;
    mirrors.delete(m.el);
  }

  // A new map (the bar changed size or shape). A new filter id each time: Safari keeps a filter's
  // first picture by id and won't notice the map changed.
  function rebuildMap(m: Mirror, w: number, h: number, radius: number, margin: number) {
    const t0 = performance.now();
    const map = buildDisplacementMap(w, h, radius, m.optics, margin);
    const cv = document.createElement("canvas");
    cv.width = map.width;
    cv.height = map.height;
    cv.getContext("2d")?.putImageData(new ImageData(map.data, map.width, map.height), 0, 0);
    const url = cv.toDataURL("image/png");
    const id = `ln-lens-${++filterSeq}`;
    m.filter.setAttribute("id", id);
    for (const [k, v] of [["x", 0], ["y", 0], ["width", map.width], ["height", map.height]] as const) {
      m.filter.setAttribute(k, String(v));
      m.feImage.setAttribute(k, String(v));
    }
    m.feImage.setAttribute("href", url);
    m.feImage.setAttributeNS(XLINK_NS, "xlink:href", url);
    m.feDisp.setAttribute("scale", String(map.scale));
    m.lens.style.filter = `url(#${id})`;
    stats.maps++;
    stats.mapMs = performance.now() - t0;
  }

  // Changes under a bar are copied soon; changes elsewhere once the page settles.
  const mo = new MutationObserver((records) => {
    if (!mirrors.size) return;
    lastChange = performance.now();
    pageDirty = true;
    if (urgent) return;
    for (const r of records) {
      const node = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement;
      if (!node || layer.contains(node)) continue;
      const nr = node.getBoundingClientRect();
      for (const m of mirrors.values()) {
        const br = m.el.getBoundingClientRect();
        if (nr.bottom >= br.top && nr.top <= br.bottom && nr.right >= br.left && nr.left <= br.right) {
          urgent = true;
          return;
        }
      }
    }
  });
  const main = () => document.getElementById("main");
  let observed: HTMLElement | null = null;

  let raf = 0;
  function frame() {
    raf = requestAnimationFrame(frame);
    const t0 = performance.now();
    const real = main();
    const onHome = window.location.pathname === "/";
    const active = Boolean(real) && (!onHome || root.dataset.view === "plain");
    if (!active || !real) {
      if (mirrors.size) [...mirrors.values()].forEach(dropMirror);
      if (readout) readout.hidden = true;
      return;
    }
    if (observed !== real) {
      mo.disconnect();
      mo.observe(real, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["class", "hidden", "src", "style", "open"] });
      observed = real;
      pageDirty = true;
      urgent = true;
    }

    const mainRect = real.getBoundingClientRect();
    const seen = new Set<HTMLElement>();
    for (const { selector, optics } of DOM_LENS_TARGETS) {
      document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) return;
        seen.add(el);
        const m = mirrors.get(el) ?? makeMirror(el, optics);
        mirrors.set(el, m);
        if (el.dataset.lens !== "dom") el.dataset.lens = "dom";

        const cs = getComputedStyle(el);
        const margin = Math.ceil(optics.bend + optics.frost + 2);
        const radius = radiusPx(cs.borderTopLeftRadius, r.width, r.height);
        const key = `${Math.round(r.width)}x${Math.round(r.height)}r${radius.toFixed(1)}`;
        if (key !== m.mapKey) {
          rebuildMap(m, r.width, r.height, radius, margin);
          m.mapKey = key;
        }
        const bs = m.box.style;
        bs.transform = `translate(${r.left}px, ${r.top}px)`;
        bs.width = `${r.width}px`;
        bs.height = `${r.height}px`;
        bs.borderRadius = `${radius}px`;
        bs.opacity = String(effectiveOpacity(el));
        const ls = m.lens.style;
        ls.left = ls.top = `${-margin}px`;
        ls.width = `${Math.round(r.width) + margin * 2}px`;
        ls.height = `${Math.round(r.height) + margin * 2}px`;
        const ps = m.page.style;
        ps.width = `${mainRect.width}px`;
        ps.transform = `translate(${mainRect.left - r.left + margin}px, ${mainRect.top - r.top + margin}px)`;
      });
    }
    mirrors.forEach((m, el) => {
      if (!seen.has(el)) dropMirror(m);
    });

    // Copy the page again: at once for a new mirror or a change under a bar, otherwise once the
    // page has been still for a moment, and never more than once a second or so.
    const now = performance.now();
    const fresh = [...mirrors.values()].some((m) => !m.copied);
    const due = pageDirty && now - lastCopy > (urgent ? 250 : RECOPY_MS) && (urgent || now - lastChange > SETTLE_MS);
    if (fresh || due) {
      const c0 = performance.now();
      mirrors.forEach((m) => {
        m.page.replaceChildren(copyPage(real));
        m.copied = now;
      });
      stats.copies++;
      stats.copyMs = performance.now() - c0;
      lastCopy = now;
      pageDirty = false;
      urgent = false;
    }

    stats.frames++;
    stats.sync += performance.now() - t0;
    if (readout && now - stats.t0 > 500) {
      readout.hidden = false;
      readout.textContent = [
        `lens (page copy) · ${mirrors.size} bar${mirrors.size === 1 ? "" : "s"} · sync ${(stats.sync / stats.frames).toFixed(2)} ms/frame`,
        `copies ${stats.copies} · last copy ${stats.copyMs.toFixed(1)} ms · maps ${stats.maps} (last ${stats.mapMs.toFixed(1)} ms)`,
        `${document.querySelectorAll(".ln-lens-mirror *").length} copied nodes · dpr ${window.devicePixelRatio}`,
      ].join("\n");
      stats.t0 = now;
      stats.frames = 0;
      stats.sync = 0;
    }
  }
  raf = requestAnimationFrame(frame);

  return () => {
    cancelAnimationFrame(raf);
    mo.disconnect();
    [...mirrors.values()].forEach(dropMirror);
    layer.remove();
    readout?.remove();
  };
}
