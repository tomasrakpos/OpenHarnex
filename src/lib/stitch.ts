import { endsInsideCodeFence } from "@/lib/codeCompleteness";

/** How much of a continuation is held back to compare against the end of what was already written. */
export const STITCH_WINDOW = 200;

/** A repeat shorter than this is more likely a coincidence ("</div>\n") than the model restating its last line. */
const MIN_OVERLAP = 20;

/**
 * Joins the start of a continuation onto the reply it continues. Models told "carry on from here" often restate
 * the last line, or open the code block again even though the file is still open. Both would corrupt the file
 * (a duplicated line, a stray fence that splits it in two), so they are removed from the start of the new text.
 */
export function stitchContinuation(seed: string, head: string): string {
  let out = head;
  if (endsInsideCodeFence(seed)) out = out.replace(/^[ \t]*\r?\n?[ \t]*```[^\n`]*\r?\n/, "");
  const longest = Math.min(seed.length, out.length, 400);
  for (let length = longest; length >= MIN_OVERLAP; length -= 1) {
    if (seed.endsWith(out.slice(0, length))) {
      out = out.slice(length);
      break;
    }
  }
  return out;
}
