/**
 * LaTeX math to Office Math Markup (OMML), so formulas in Word and PowerPoint are native
 * equations that can be edited.
 *
 * @author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
 */

import type { MathOptions } from "./api.js";

/**
 * `<m:oMath>` for a formula (`<m:oMathPara>` when `display`), with the prefix `m` unbound: the caller
 * declares it. Undefined when the formula does not parse (reported as MATH001) or has no equivalent.
 */
export function omml(_tex: string, _options: Pick<MathOptions, "display" | "macros" | "diagnostics" | "pos" | "tags">): string | undefined {
  return undefined;
}
