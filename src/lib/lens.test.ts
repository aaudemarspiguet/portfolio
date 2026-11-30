import { describe, expect, it } from "vitest";
import { buildDisplacementMap, lensOffset, radiusPx, rimBend, roundedRectSdf } from "./lens";

const optics = { bezel: 14, bend: 10, zoom: 0 };

describe("roundedRectSdf", () => {
  it("is negative inside, zero on the edge and positive outside", () => {
    expect(roundedRectSdf(0, 0, 50, 20, 20)).toBeLessThan(0);
    expect(roundedRectSdf(50, 0, 50, 20, 20)).toBeCloseTo(0);
    expect(roundedRectSdf(60, 0, 50, 20, 20)).toBeCloseTo(10);
  });

  it("rounds the corners by the radius", () => {
    // A square corner would put (48, 18) inside; a 20px radius cuts it off.
    expect(roundedRectSdf(48, 18, 50, 20, 0)).toBeLessThan(0);
    expect(roundedRectSdf(48, 18, 50, 20, 20)).toBeGreaterThan(0);
  });
});

describe("rimBend", () => {
  it("is full at the edge, eases off across the bezel and is flat past it", () => {
    expect(rimBend(0, 14)).toBe(1);
    expect(rimBend(7, 14)).toBeCloseTo(0.25);
    expect(rimBend(14, 14)).toBe(0);
    expect(rimBend(40, 14)).toBe(0);
  });
});

describe("lensOffset", () => {
  it("leaves the flat middle and everything outside alone", () => {
    expect(lensOffset(0, 0, 100, 22, 22, optics)).toEqual([0, 0]);
    expect(lensOffset(120, 0, 100, 22, 22, optics)).toEqual([0, 0]);
  });

  it("reaches outwards near the rim, along the edge's normal", () => {
    const [dx, dy] = lensOffset(99, 0, 100, 22, 22, optics);
    expect(dx).toBeGreaterThan(8);
    expect(Math.abs(dy)).toBeLessThan(0.01);
    const [tx, ty] = lensOffset(0, -21, 100, 22, 22, optics);
    expect(ty).toBeLessThan(-7);
    expect(Math.abs(tx)).toBeLessThan(0.01);
  });

  it("zooms towards the centre", () => {
    const [dx] = lensOffset(-10, 0, 100, 100, 50, { bezel: 1, bend: 0, zoom: 0.1 });
    expect(dx).toBeCloseTo(1);
  });
});

describe("radiusPx", () => {
  it("reads px and % radii and caps them at half the short side", () => {
    expect(radiusPx("999px", 300, 44)).toBe(22);
    expect(radiusPx("26px", 300, 400)).toBe(26);
    expect(radiusPx("50%", 40, 40)).toBe(20);
    expect(radiusPx("18px 18px", 300, 300)).toBe(18);
    expect(radiusPx("", 300, 300)).toBe(0);
  });
});

describe("buildDisplacementMap", () => {
  it("is neutral in the margin and the flat middle, and bends at the rim", () => {
    const m = buildDisplacementMap(200, 44, 22, optics, 12);
    expect([m.width, m.height]).toEqual([224, 68]);
    const px = (x: number, y: number) => Array.from(m.data.slice((y * m.width + x) * 4, (y * m.width + x) * 4 + 2));
    expect(px(2, 2)).toEqual([128, 128]); // margin
    expect(px(112, 34)).toEqual([128, 128]); // middle
    const [r] = px(12 + 199, 34); // right rim
    expect(r).toBeGreaterThan(200);
    const [l] = px(12, 34); // left rim
    expect(l).toBeLessThan(56);
  });
});
