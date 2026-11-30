import { expect, test, type Page } from "@playwright/test";
import { bootDone, goSection, openSite, press, settled, switchView } from "./helpers";

// "All inner radii equal outer": anything rounded that sits in a rounded container's corner is
// concentric with it, inner = outer - gap, on the real page, measured from what the browser drew.
// src/styles/radius.test.ts checks the stylesheet; this checks that the result holds on screen, at
// phone and desktop sizes, in the room, in plain view, in menus, peeks and sheets.
//
// A piece is "in a corner" when its own corner is closer to the container's edges than the
// container's radius on both sides, which is where the two curves can be seen side by side. A
// piece further in than that keeps its own shape (the formula would make it square), so it isn't
// checked, and neither is content in a scrolling body, which only reaches a corner mid-scroll. When the gaps above and to the side differ, the inner corner may be anywhere between
// the two answers.

type Miss = { el: string; in: string; corner: string; outer: number; gap: string; inner: number; want: string };

/** Every rounded or filled piece in a rounded container's corner whose radius isn't concentric. */
function misses(page: Page) {
  return page.evaluate(() => {
    const CORNERS = ["TopLeft", "TopRight", "BottomLeft", "BottomRight"] as const;
    const name = (el: Element) =>
      el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + [...el.classList].map((c) => `.${c}`).join("");

    /** A corner's radius as drawn: a percentage is of the box, and no corner is rounder than half the box. */
    const radius = (el: Element, corner: (typeof CORNERS)[number]) => {
      const box = el.getBoundingClientRect();
      const [h] = getComputedStyle(el)[`border${corner}Radius`].split(" ");
      const r = h.endsWith("%") ? (parseFloat(h) / 100) * box.width : parseFloat(h) || 0;
      return Math.min(r, box.width / 2, box.height / 2);
    };
    const rounded = (el: Element) => CORNERS.some((c) => radius(el, c) >= 1);

    /** Draws something of its own: a fill, an outline, a shadow, a picture, or a shape set for hover. */
    const drawn = (el: Element) => {
      const cs = getComputedStyle(el);
      if (/^(IMG|VIDEO|CANVAS|PICTURE)$/.test(el.tagName)) return true;
      if (cs.backgroundColor !== "rgba(0, 0, 0, 0)" || cs.backgroundImage !== "none") return true;
      // An outline all round, not a divider rule along one side.
      if (cs.boxShadow !== "none" || (parseFloat(cs.borderTopWidth) > 0 && parseFloat(cs.borderLeftWidth) > 0)) return true;
      return rounded(el);
    };

    const shown = (el: Element) => {
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) return false;
      // Visually hidden (screen-reader only) until focused.
      if (getComputedStyle(el).clip === "rect(0px, 0px, 0px, 0px)") return false;
      for (let n: Element | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) return false;
      }
      return true;
    };

    const out: Miss[] = [];
    for (const el of document.querySelectorAll("body *")) {
      if (el instanceof SVGElement || !shown(el) || !drawn(el)) continue;
      let box: Element | null = el.parentElement;
      let scrolls = false;
      while (box && !rounded(box)) {
        if (/auto|scroll/.test(getComputedStyle(box).overflowY)) scrolls = true;
        box = box.parentElement;
      }
      // Content in a scrolling body (a sheet's, a peek's) only meets the corner for a moment at the
      // end of a scroll, so it keeps its own shape.
      if (!box || scrolls) continue;

      const E = el.getBoundingClientRect();
      const R = box.getBoundingClientRect();
      // Pokes out of its container, or is scrolled out of it: not sitting in the corner.
      if (E.left < R.left - 0.5 || E.right > R.right + 0.5 || E.top < R.top - 0.5 || E.bottom > R.bottom + 0.5) continue;
      const clips = getComputedStyle(box).overflow !== "visible";

      for (const corner of CORNERS) {
        const outer = radius(box, corner);
        if (outer < 1) continue;
        const dx = corner.endsWith("Left") ? E.left - R.left : R.right - E.right;
        const dy = corner.startsWith("Top") ? E.top - R.top : R.bottom - E.bottom;
        if (dx >= outer - 0.5 || dy >= outer - 0.5) continue; // further in than the curve: its own shape
        // Flush with an edge of a container that clips: the container's own curve trims it.
        if (clips && (dx < 0.5 || dy < 0.5)) continue;
        // Smaller than the corner itself both ways: an icon or a glyph (the drawn iPhone's
        // battery), not a surface nested in the container.
        if (E.width < outer && E.height < outer) continue;
        const inner = radius(el, corner);
        const lo = Math.max(0, outer - Math.max(dx, dy));
        const hi = Math.max(0, outer - Math.min(dx, dy));
        if (inner < lo - 1 || inner > hi + 1) {
          const r = (n: number) => Math.round(n * 10) / 10;
          out.push({
            el: name(el),
            in: name(box),
            corner,
            outer: r(outer),
            gap: dx === dy ? `${r(dx)}` : `${r(dx)} x ${r(dy)}`,
            inner: r(inner),
            want: lo === hi ? `${r(lo)}` : `${r(lo)} to ${r(hi)}`,
          });
        }
      }
    }
    return out;
  }) as Promise<Miss[]>;
}

async function expectConcentric(page: Page, where: string) {
  await settled(page);
  expect(await misses(page), where).toEqual([]);
}

const phone = (name: string) => name === "iphone";

test("room view: the stage, its bar and the tour", async ({ page }) => {
  await openSite(page);
  await expectConcentric(page, "room");
});

for (const section of ["Projects", "Experience", "About"] as const) {
  test(`room view: the ${section} peek`, async ({ page }, info) => {
    await openSite(page);
    await goSection(page, section);
    await expect(page.locator(phone(info.project.name) ? ".ln-gsheet" : ".ln-peek__card, .ln-term").first()).toBeVisible();
    await expectConcentric(page, `${section} ${phone(info.project.name) ? "sheet" : "peek"}`);
  });
}

test("the More menu", async ({ page }) => {
  await openSite(page);
  await press(page, 'button[aria-label="More"]:visible');
  await expect(page.locator(".ln-gmenu")).toBeVisible();
  await expectConcentric(page, "More menu");
});

test("plain view, the whole page", async ({ page }) => {
  await openSite(page);
  await switchView(page);
  await expectConcentric(page, "plain view");
});

for (const path of ["/projects", "/work/find-the-outfit"]) {
  test(`${path}`, async ({ page }) => {
    await page.goto(path);
    await bootDone(page);
    await expectConcentric(page, path);
  });
}
