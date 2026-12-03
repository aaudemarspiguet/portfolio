import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Every corner on the page follows two rules (see the radius section of tokens.css):
//   1. Each kind of object has one shape, named by a --radius-* token.
//   2. A rounded thing in a rounded container's corner is concentric with it, worked out in CSS:
//        border-radius: max(0px, calc(var(--nest-r) - var(--nest-pad)));
//      where the container sets --nest-r (its radius) and --nest-pad (its gap), and uses both.
// This test reads the stylesheets and fails on any radius that is neither, unless the rule says why
// it keeps its own shape with a "radius-own:" comment. e2e/concentric.spec.ts measures the real page.

// Vitest runs from the repo root (package.json), so the stylesheets are under src/styles.
const read = (name: string) => readFileSync(join(process.cwd(), "src/styles", name), "utf8");
const css = read("components.css");
const tokens = read("tokens.css");

const NESTED = "max(0px, calc(var(--nest-r) - var(--nest-pad)))";

/** The shape tokens, as tokens.css names them. */
const SHAPES = [...tokens.matchAll(/^\s*--radius-([a-z-]+):/gm)].map((m) => m[1]);

const ALLOWED = new Set([
  ...SHAPES.map((s) => `var(--radius-${s})`),
  "var(--nest-r)",
  NESTED,
  "inherit",
  "0",
  "50%",
]);

type Decl = { prop: string; value: string; line: number; context: string };

/** Every declaration of these properties, with the rule's selector and comments around it. */
function declarations(src: string, prop: string): Decl[] {
  const out: Decl[] = [];
  const re = new RegExp(`(^|[\\s;{])${prop.replace(/-/g, "\\-")}\\s*:\\s*([^;]+);`, "g");
  for (const m of src.matchAll(re)) {
    const at = m.index! + m[1].length;
    const open = src.lastIndexOf("{", at);
    const ruleStart = Math.max(src.lastIndexOf("}", open), 0);
    const lineEnd = src.indexOf("\n", at);
    out.push({
      prop,
      value: m[2].replace(/\/\*.*?\*\//g, "").trim(),
      line: src.slice(0, at).split("\n").length,
      context: src.slice(ruleStart, lineEnd < 0 ? undefined : lineEnd),
    });
  }
  return out;
}

const explained = (d: Decl) => /radius-own:\s*\S/.test(d.context);

describe("corner radii", () => {
  it("finds the shape tokens", () => {
    expect(SHAPES).toEqual(expect.arrayContaining(["control", "btn", "block", "card", "panel", "menu", "sheet", "logo"]));
  });

  it("uses a shape token or the concentric formula, or says why not", () => {
    const bad = declarations(css, "border-radius")
      .filter((d) => !ALLOWED.has(d.value) && !explained(d))
      .map((d) => `components.css:${d.line} border-radius: ${d.value}`);
    expect(bad).toEqual([]);
  });

  it("gives each container a shape token for --nest-r, or says why not", () => {
    const bad = declarations(css, "--nest-r")
      .filter((d) => !/^var\(--radius-[a-z-]+\)$/.test(d.value) && d.value !== "0px" && !explained(d))
      .map((d) => `components.css:${d.line} --nest-r: ${d.value}`);
    expect(bad).toEqual([]);
  });

  it("keeps inner radii out of the tokens, so they can't drift from their container", () => {
    // An inner radius worked out once at :root (outer minus a gap) stops following its container
    // the moment the container changes anywhere else. Those belong in the rule, from --nest-r.
    const derived = [...tokens.matchAll(/^\s*(--radius-[a-z-]+):\s*calc\(([^;]+)\);/gm)]
      .filter((m) => m[2].includes(" - "))
      .map((m) => m[1]);
    expect(derived).toEqual([]);
  });

  it("pads every container by its --nest-pad, so its corners and its padding can't drift apart", () => {
    // Containers whose contents are placed by another rule, each with the reason.
    const placedElsewhere: Record<string, string> = {
      ".ln-stage": "the bottom bar sits at the gap (.ln-stage__bar)",
      ".ln-boot__stage": "the screen is inset by the gap (.ln-boot__screen)",
      ".ln-iphone__bat": "the gap is its 1px outline plus 1px padding",
    };
    const bad = [...css.matchAll(/([^{}]+)\{([^{}]*--nest-pad:[^{}]*)\}/g)]
      .map(([, sel, body]) => ({ sel: sel.replace(/\/\*[\s\S]*?\*\//g, "").trim(), body }))
      .filter(({ sel, body }) => {
        if (/--nest-pad:\s*0px/.test(body)) return false; // a phone override that zeroes it
        if (/(padding|inset|top|bottom|left|right)[a-z-]*\s*:[^;]*var\(--nest-pad\)/.test(body)) return false;
        return !(sel in placedElsewhere);
      })
      .map(({ sel }) => sel);
    expect(bad).toEqual([]);
  });

  // The pieces that sit in a rounded container's corner. If one of these stops using the formula,
  // it has stopped following its container.
  const CORNERS = [
    ".ln-stage__bar > .ln-btn",
    ".ln-keys button:focus-visible",
    ".ln-tour .ln-btn",
    ".ln-boot__screen",
    ".ln-peek__actions .ln-btn",
    ".ln-alltile img",
    ".ln-term__screen",
    ".ln-iphone__screen",
    ".ln-gmenu__item",
    ".ln-gsheet__foot .ln-btn",
  ];
  it.each(CORNERS)("%s is concentric with its container", (selector) => {
    const esc = selector.replace(/[.*+?^${}()|[\]\\>]/g, "\\$&");
    const rule = css.match(new RegExp(`(^|\\n)${esc}\\s*\\{([^}]*)\\}`));
    expect(rule, `no rule for ${selector}`).toBeTruthy();
    expect(rule![2]).toContain(`border-radius: ${NESTED}`);
  });
});
