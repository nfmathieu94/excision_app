// Writes src/theme.generated.css from the token table in src/core/theme.ts.
// Usage: pixi run gen-theme   (a unit test fails when the committed file is out of date)
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { themeCss } from "../src/core/theme";

const OUT = "src/theme.generated.css";
const css = themeCss();
let old = "";
try {
  old = readFileSync(OUT, "utf8");
} catch {
  // First run.
}
if (old === css) {
  console.log(`${OUT} is up to date`);
} else {
  writeFileSync(`${OUT}.tmp`, css);
  renameSync(`${OUT}.tmp`, OUT);
  console.log(`wrote ${OUT} (${css.length} bytes)`);
}
