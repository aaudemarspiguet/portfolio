import { expect, test, type Page } from "@playwright/test";
import { openSite, settled, switchView, view } from "./helpers";

// The hero lines up on the left with the page's content column (the nav pill's edge, the cards'
// edge), in both views, at every width, and switching views doesn't move it.

/** Where the hero's text starts, and where the content column starts, in page pixels. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const wrap = document.querySelector("#room")!.parentElement!;
    const ws = getComputedStyle(wrap);
    const column = wrap.getBoundingClientRect().left + parseFloat(ws.paddingLeft);
    const h1 = document.querySelector("#hero h1")!.getBoundingClientRect();
    const screen = document.querySelector("#hero .ln-room-hero__screen")!;
    const hero = document.querySelector("#hero")!;
    const describe = (el: Element) => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return `${el.id || el.className}: display=${s.display} position=${s.position} width=${r.width.toFixed(1)} left=${r.left.toFixed(1)} placeItems=${s.placeItems} justifyItems=${s.justifyItems} margin=${s.margin} padding=${s.padding}`;
    };
    return {
      column: Math.round(column),
      heroLeft: Math.round(h1.left),
      heroTop: Math.round(h1.top + scrollY),
      debug: [describe(wrap), describe(document.querySelector("#room")!), describe(hero), describe(screen), describe(document.querySelector("#hero h1")!)],
    };
  });
}

for (const width of [1440, 1920]) {
  test(`hero lines up with the content column at ${width}px, in both views`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop widths");
    await page.setViewportSize({ width, height: 900 });
    await openSite(page);
    expect(await view(page)).toBe("room");
    await settled(page);
    const room = await measure(page);
    console.log(`[room ${width}]`, JSON.stringify(room, null, 1));
    await info.attach(`room-${width}`, { body: await page.screenshot(), contentType: "image/png" });

    await switchView(page);
    await settled(page);
    const plain = await measure(page);
    console.log(`[plain ${width}]`, JSON.stringify(plain, null, 1));
    await info.attach(`plain-${width}`, { body: await page.screenshot(), contentType: "image/png" });

    expect(Math.abs(room.heroLeft - room.column)).toBeLessThanOrEqual(1);
    expect(Math.abs(plain.heroLeft - plain.column)).toBeLessThanOrEqual(1);
    // Mode-agnostic: the hero is in the same place in both views.
    expect(Math.abs(plain.heroLeft - room.heroLeft)).toBeLessThanOrEqual(1);
    expect(Math.abs(plain.heroTop - room.heroTop)).toBeLessThanOrEqual(1);
  });
}
