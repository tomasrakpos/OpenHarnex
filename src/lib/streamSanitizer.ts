// Stream Safety Sanitizer: strips leaked Chain-of-Thought / English scratchpad
// deliberations (e.g. "The user says...", "Given the context, I'm supposed to
// use SKILL 1...", "<think>...</think>", and trailing follow-up suggestion
// word-count checks) both during live token streaming and on final completion
// so internal deliberations never reach the user-visible chat message.

import { parseStatusTags } from "@/lib/liveStatus";
import { STITCH_WINDOW, stitchContinuation } from "@/lib/stitch";

const COMPLETE_THOUGHT_TAG_RE =
  /^\s*<(?:think|thinking|thought|scratchpad|internal_thoughts?|internal_monologue)\b[^>]*>[\s\S]*?<\/(?:think|thinking|thought|scratchpad|internal_thoughts?|internal_monologue)\s*>\s*/i;

const UNCLOSED_THOUGHT_TAG_RE =
  /^\s*<(?:think|thinking|thought|scratchpad|internal_thoughts?|internal_monologue)\b[^>]*>[\s\S]*$/i;

const PARTIAL_THOUGHT_TAG_STEMS = [
  "<think>",
  "<thinking>",
  "<thought>",
  "<scratchpad>",
  "<internal_thought",
  "<internal_monologue",
];

/**
 * Canonical lowercase stems used ONLY while `isStreaming === true` on short,
 * single-line opening buffers (< 72 chars) so early tokens like `"The"` or
 * `"Given"` never flash in the UI before the full scratchpad phrase arrives.
 * Non-matching normal English (e.g. `"The useEffect"`, `"The user interface"`)
 * diverges within 1–3 tokens and is released immediately intact.
 */
const SCRATCHPAD_PREFIX_STEMS = [
  "the user says",
  "the user said",
  "the user is ",
  "the user asks",
  "the user asked",
  "the user wants",
  "the user needs",
  "the user wrote",
  "the user typed",
  "the user sent",
  "the user provided",
  "the user requested",
  "the user just ",
  "the user's ",
  "user says:",
  "user wants:",
  "user prompt:",
  "user request:",
  "user's prompt:",
  "user's request:",
  "given the context",
  "given the instructions",
  "given the system",
  "given the active",
  "given the rules",
  "given the conversation",
  "given the current",
  "given that the user",
  "based on the context",
  "based on the system",
  "based on the instructions",
  "based on the active",
  "based on skill",
  "according to skill",
  "according to the system",
  "according to the rules",
  "according to taste-skill",
  "according to impeccable",
  "i'm supposed to ",
  "i am supposed to ",
  "i need to follow",
  "i need to use skill",
  "i should follow",
  "i must follow",
  "let's analyze",
  "let me analyze",
  "let's break down",
  "let me break down",
  "let's check",
  "let me check",
  "let's draft",
  "let me draft",
  "let's think",
  "let me think",
  "let's plan",
  "let me plan",
  "let's review",
  "let me review",
  "let's examine",
  "let me examine",
  "let me translate",
  "let's see what the user",
  "let me see what the user",
  "we need to follow",
  "we need to use skill",
  "first, let's",
  "first, let me",
  "okay, the user",
  "okay, let's",
  "okay, let me",
  "okay, given",
  "alright, the user",
  "alright, let's",
  "alright, let me",
  "hmm, the user",
  "hmm, let's",
  "hmm, let me",
  "so, the user",
  "well, the user",
  "thought:",
  "thinking:",
  "thinking process:",
  "scratchpad:",
  "internal thought",
  "internal scratchpad",
  "**thought:**",
  "**thinking:**",
  "**thinking process:**",
  "**scratchpad:**",
];

/**
 * High-precision detector for leaked English Chain-of-Thought / scratchpad
 * openings at index 0 of an assistant response.
 */
const LEADING_SCRATCHPAD_RE = new RegExp(
  "^(?:" +
    "[*_#\\s]*(?:thought|thinking(?:\\s+process)?|scratchpad|internal\\s+(?:thoughts?|scratchpad|monologue))[*_]*\\s*:\\s*\\S|" +
    "(?:[*_#\\s]*(?:analysis|reasoning)[*_]*\\s*:\\s*)?" +
      "(?:(?:okay|ok|alright|well|hmm+|so|right|wait)[,!.:\\s]+)?" +
      "(?:" +
        "the\\s+user(?:'s)?\\s+(?:says|said|is\\s+asking|asks|asked|wants|is\\s+requesting|requested|needs|wrote|typed|sent|provided|just\\s+(?:said|asked|wrote)|prompt|request|message|input|query)\\b|" +
        "user(?:'s)?\\s+(?:says|said|wants|asked|prompt|request|message|input|query)\\s*[:\\-\"«]|" +
        "given\\s+(?:the\\s+(?:context|instructions?|system\\s+prompt|rules?|active\\s+skills?|skills?|conversation|current\\s+code|above|user(?:'s)?)|that\\s+the\\s+user)\\b|" +
        "based\\s+on\\s+(?:the\\s+(?:context|system\\s+prompt|instructions?|active\\s+skills?|injected\\s+skills?|continuity\\s+rules?)|skill\\s*\\d+)\\b|" +
        "according\\s+to\\s+(?:skill\\s*\\d+|the\\s+(?:system\\s+prompt|rules?|instructions?|injected\\s+skills?)|taste-skill|impeccable)\\b|" +
        "i(?:'m|\\s+am)\\s+supposed\\s+to\\s+(?:use|follow|apply|output|write|respond|build|start)\\b|" +
        "i\\s+(?:need|have)\\s+to\\s+(?:follow|use\\s+skill|apply\\s+skill|check\\s+the\\s+rules|remember\\s+the\\s+rules|respond\\s+in\\s+persian|avoid\\s+greeting)\\b|" +
        "i\\s+(?:should|must)\\s+(?:follow\\s+(?:the|skill)|use\\s+skill|not\\s+(?:greet|output|reveal)|start\\s+(?:immediately|directly)\\s+(?:in|with))\\b|" +
        "(?:first[,\\s]+)?let(?:'s|\\s+me)\\s+(?:analyze|think|break\\s+down|examine|check\\s+(?:the|what)|review\\s+(?:the|what)|translate|draft|plan|look\\s+at\\s+what\\s+the\\s+user|see\\s+what\\s+the\\s+user|carefully\\s+read)\\b|" +
        "we\\s+(?:need|are\\s+supposed|have)\\s+to\\s+(?:follow|use\\s+skill|apply\\s+skill|build\\s+this\\s+according\\s+to)\\b|" +
        "active\\s+skill\\s+category\\s*:" +
      ")" +
  ")",
  "i",
);

/**
 * Detects continuation lines/paragraphs that still belong to an active
 * scratchpad preamble once line 0 triggered `LEADING_SCRATCHPAD_RE`.
 */
const STRONG_SCRATCHPAD_CONTINUATION_RE = new RegExp(
  "^(?:" +
    "(?:okay|ok|alright|well|hmm+|so|wait|actually|also|now)[,!.:\\s]+(?:the\\s+user|given\\s+the|let(?:'s|\\s+me)|i(?:'m|\\s+am|\\s+need|\\s+should|\\s+must|\\s+will|'ll)|we\\s+(?:need|should|must))\\b|" +
    "given\\s+(?:the|that)\\b|" +
    "the\\s+user(?:'s)?\\s+(?:says|said|wants|asked|is|needs|wrote|requested|prompt|request)\\b|" +
    "let(?:'s|\\s+me)\\s+(?:analyze|think|break|examine|check|review|translate|draft|plan|write|build|start|make\\s+sure|craft|create|design|implement)\\b|" +
    "i(?:'m|\\s+am)\\s+(?:supposed\\s+to|going\\s+to)\\b|" +
    "i\\s+(?:need|should|must|will|'ll)\\s+(?:follow|use|apply|write|draft|respond|reply|start|keep|avoid|make\\s+sure|ensure|include|output)\\b|" +
    "we\\s+(?:need|should|must|will|'ll)\\s+(?:follow|use|apply|write|draft|respond|start|keep|avoid|make\\s+sure|ensure)\\b|" +
    "(?:rules?|constraints?|checklist|requirements?|translation|plan|notes?)\\s*(?:to\\s+(?:follow|remember|check))?\\s*:|" +
    "(?:remember|make\\s+sure|don't\\s+forget|do\\s+not|never)\\s+(?:to\\b|start\\b|greet\\b|say\\b|output\\b|use\\b|mention\\b)" +
  ")",
  "i",
);

const INTERNAL_META_TERMS_RE =
  /\b(?:SKILL\s*\d+|taste-skill|impeccable|natural-chat|deep-thinking|awesome-design-md|openbeni-suggestions|OPENBENI_SKILLS|OPENBENI_CONTINUITY|system\s+prompt|continuity\s+rules?|anti-greeting|user's\s+(?:prompt|request|message)|in\s+Persian|Persian\s+conversational|scratchpad|read_skill|at\s+most\s+8\s+words)\b/i;

const PROMPT_ECHO_HEADER_RE =
  /(?:user(?:'s)?\s+(?:says|said|wrote|typed|asked|prompt|request|message|input|query)|original\s+prompt|prompt|input)\s*:\s*$/i;

const PERSIAN_ARABIC_START_RE = /^[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
const PERSIAN_WITH_GUILLEMET_RE = /^«[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;

const DELIVERABLE_START_RE = /^(?:```|<plan(?:\s|>)|<!doctype\s+html\b|<html[\s>]|<openbeni-suggestions\b)/i;

/**
 * Matches trailing English meta-deliberation about follow-up suggestions
 * (word-count checks, numbered drafts, rule commentary) right before
 * `<openbeni-suggestions>` or at the live tail of the stream outside code blocks.
 */
const TRAILING_SUGGESTION_SCRATCHPAD_RE = new RegExp(
  "\\n+(?:---\\s*\\n+)?" +
    "(?:[*_#\\s]*(?:now[,\\s]+|finally[,\\s]+|next[,\\s]+|lastly[,\\s]+)?(?:" +
      "let(?:'s|\\s+me)\\s+(?:generate|create|craft|write|add|check|prepare|produce|formulate|draft|think\\s+of)\\s+(?:the\\s+)?(?:3\\s+|three\\s+)?(?:follow[-\\s]?up\\s+)?suggestions?\\b|" +
      "(?:for\\s+the\\s+|generating\\s+|preparing\\s+|drafting\\s+|checking\\s+the\\s+)(?:3\\s+|three\\s+)?follow[-\\s]?up\\s+suggestions?\\b|" +
      "follow[-\\s]?up\\s+suggestions?\\s*(?:check|draft|calculation|rules?|in\\s+persian)\\s*[:\\(]|" +
      "now\\s+for\\s+(?:the\\s+)?(?:`?<openbeni-suggestions>`?|follow[-\\s]?up\\s+suggestions?)\\b" +
    ")[\\s\\S]*?)" +
    "(?=\\s*(?:<openbeni-suggestions\\b|$))",
  "i",
);

export interface SanitizeScratchpadOptions {
  /** True while tokens are still arriving; holds ambiguous opening prefixes. */
  isStreaming?: boolean;
}

function isDeliverableLine(line: string): boolean {
  return DELIVERABLE_START_RE.test(line.trimStart());
}

function isPersianProseStart(line: string, prevNonEmptyLine: string): boolean {
  const trimmed = line.trimStart();
  if (!trimmed) return false;
  // Never treat a quoted line immediately under `The user says:` as the real answer.
  if (PROMPT_ECHO_HEADER_RE.test(prevNonEmptyLine.trim())) {
    return false;
  }
  // Strip markdown structural prefixes (# headings, * bold, - bullets) — NOT quotes `"..."`.
  const withoutMd = trimmed.replace(/^(?:#{1,6}\s+|\*{1,3}|_{1,3}|>\s+|[-*•]\s+)+/, "");
  return (
    PERSIAN_ARABIC_START_RE.test(withoutMd) ||
    PERSIAN_WITH_GUILLEMET_RE.test(withoutMd)
  );
}

function isExplicitScratchpadLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  return (
    LEADING_SCRATCHPAD_RE.test(trimmed) ||
    STRONG_SCRATCHPAD_CONTINUATION_RE.test(trimmed) ||
    INTERNAL_META_TERMS_RE.test(trimmed)
  );
}

function isScratchpadParagraph(paragraph: string): boolean {
  const trimmed = paragraph.trim();
  if (!trimmed) return true;
  if (isExplicitScratchpadLine(trimmed)) return true;
  // Bullet/numbered rule checklists inside an active scratchpad block
  if (/^(?:[-*•]|\d{1,2}[.)])\s+[A-Za-z]/.test(trimmed)) {
    return true;
  }
  return false;
}

function countCodeFences(text: string): number {
  const matches = text.match(/```/g);
  return matches ? matches.length : 0;
}

function stripTrailingSuggestionScratchpad(text: string): string {
  if (!text) return text;
  const match = TRAILING_SUGGESTION_SCRATCHPAD_RE.exec(text);
  if (!match || match.index === undefined) return text;
  const before = text.slice(0, match.index);
  // Only strip outside fenced code blocks (even number of ``` fences before match).
  if (countCodeFences(before) % 2 !== 0) return text;
  const after = text.slice(match.index + match[0].length);
  if (!after.trim()) return before.trimEnd();
  return `${before.trimEnd()}\n\n${after.trimStart()}`;
}

/**
 * Strips leading Chain-of-Thought / English scratchpad deliberations, explicit
 * `<think>`/`<scratchpad>` blocks, and trailing suggestion word-count checks
 * from assistant output while keeping real prose, `<plan>`, code blocks, and
 * `<openbeni-suggestions>` intact.
 */
export function sanitizeScratchpadLeakage(
  raw: string,
  options: SanitizeScratchpadOptions = {},
): string {
  if (!raw) return "";
  const isStreaming = Boolean(options.isStreaming);
  let text = raw;

  // 1. Strip complete `<think>...</think>` / `<scratchpad>...</scratchpad>` blocks at the start.
  while (COMPLETE_THOUGHT_TAG_RE.test(text)) {
    text = text.replace(COMPLETE_THOUGHT_TAG_RE, "");
  }
  if (!text) return "";

  const trimmed = text.trimStart();
  if (!trimmed) return isStreaming ? "" : text;

  // Hold or hide unclosed `<think>` / `<scratchpad>` blocks while streaming (or unclosed on abort).
  if (UNCLOSED_THOUGHT_TAG_RE.test(trimmed)) {
    return "";
  }
  if (isStreaming && trimmed.startsWith("<") && trimmed.length < 22) {
    const lowerTag = trimmed.toLowerCase();
    if (PARTIAL_THOUGHT_TAG_STEMS.some((stem) => stem.startsWith(lowerTag))) {
      return "";
    }
  }

  // 2. If not yet matching `LEADING_SCRATCHPAD_RE`, hold short ambiguous streaming
  //    prefixes (e.g. `"The"`, `"The user"`, `"Given"`) so they never flash on screen.
  if (!LEADING_SCRATCHPAD_RE.test(trimmed)) {
    if (isStreaming && trimmed.length < 72 && !trimmed.includes("\n")) {
      const lower = trimmed.toLowerCase();
      if (SCRATCHPAD_PREFIX_STEMS.some((stem) => stem.startsWith(lower))) {
        return "";
      }
    }
    return stripTrailingSuggestionScratchpad(text);
  }

  // 3. Confirmed leading English scratchpad! Scan forward to find where the
  //    real user-facing answer begins.
  const lines = trimmed.split("\n");
  let deliverableLineIdx = lines.length;
  for (let i = 0; i < lines.length; i += 1) {
    if (isDeliverableLine(lines[i]!)) {
      deliverableLineIdx = i;
      break;
    }
  }

  // 3a. Look for the first genuine Persian/Arabic answer line before any code/plan block.
  let prevNonEmpty = "";
  for (let i = 0; i < deliverableLineIdx; i += 1) {
    const line = lines[i]!;
    if (i > 0 && isPersianProseStart(line, prevNonEmpty)) {
      // Ensure no later line in the pre-code preamble resumes explicit English scratchpad.
      let hasLaterScratchpad = false;
      for (let j = i + 1; j < deliverableLineIdx; j += 1) {
        if (isExplicitScratchpadLine(lines[j]!)) {
          hasLaterScratchpad = true;
          break;
        }
      }
      if (!hasLaterScratchpad) {
        const sliced = lines.slice(i).join("\n").trimStart();
        return stripTrailingSuggestionScratchpad(sliced);
      }
    }
    if (line.trim()) prevNonEmpty = line;
  }

  // 3b. Check for a clean non-scratchpad English user-facing paragraph after a
  //     blank-line / horizontal-rule boundary (e.g. when the user asked in English).
  const preambleText = lines.slice(0, deliverableLineIdx).join("\n");
  const paragraphs = preambleText.split(/\n\s*(?:---\s*\n\s*)?\n+/);
  if (paragraphs.length > 1) {
    for (let p = 1; p < paragraphs.length; p += 1) {
      const candidate = paragraphs[p]!.trim();
      if (!candidate) continue;
      if (!isScratchpadParagraph(candidate)) {
        const laterHasScratchpad = paragraphs
          .slice(p + 1)
          .some((later) => later.trim().length > 0 && isExplicitScratchpadLine(later));
        if (!laterHasScratchpad) {
          const restPreamble = paragraphs.slice(p).join("\n\n").trimStart();
          const deliverableTail =
            deliverableLineIdx < lines.length
              ? `\n\n${lines.slice(deliverableLineIdx).join("\n")}`
              : "";
          return stripTrailingSuggestionScratchpad(`${restPreamble}${deliverableTail}`);
        }
      }
    }
  }

  // 3c. Inline transition at the tail of the last scratchpad line before deliverable
  //     (e.g. `Let me answer directly in Persian: این قابلیت به این شکل کار می‌کند...`).
  if (deliverableLineIdx > 0) {
    const lastPreambleLine = lines[deliverableLineIdx - 1] ?? "";
    const inlineMatch = /:\s*([\u0600-\u06FF][^\n]*)$/.exec(lastPreambleLine);
    if (
      inlineMatch &&
      inlineMatch[1] &&
      !/[A-Za-z]/.test(inlineMatch[1]) &&
      !PROMPT_ECHO_HEADER_RE.test(lastPreambleLine.slice(0, inlineMatch.index + 1))
    ) {
      const tailLines = [inlineMatch[1].trimStart(), ...lines.slice(deliverableLineIdx)];
      return stripTrailingSuggestionScratchpad(tailLines.join("\n"));
    }
  }

  // 3d. If a deliverable (`<plan>`, ```code```, `<!DOCTYPE html>`) has started,
  //     start directly at that deliverable.
  if (deliverableLineIdx < lines.length) {
    const fromDeliverable = lines.slice(deliverableLineIdx).join("\n").trimStart();
    return stripTrailingSuggestionScratchpad(fromDeliverable);
  }

  // Still inside leading scratchpad (or model emitted nothing except scratchpad).
  //
  // FINAL SAFETY NET (only for a COMPLETED stream, `isStreaming: false`): a real
  // reply must never come back empty. Everything the stripper classified as
  // "scratchpad" here was never followed by a line it recognises as the answer,
  // so the raw text is all the model produced. Returning "" would make the chat
  // store treat a finished reply as a failed one — the bubble stayed on the
  // "response interrupted" error while the server had already generated (and
  // billed) a perfectly good answer.
  if (!isStreaming) return text.trim() ? stripTrailingSuggestionScratchpad(text) : "";
  return "";
}

export interface StreamSafetySanitizer {
  /** Append a streamed text delta and return the full sanitized visible text so far. */
  push: (deltaText?: string) => string;
  /** Reset accumulated buffer (e.g. when failing over to a new route before any delta emitted). */
  reset: () => void;
  /** Finalize at stream completion using `finalText` (if non-empty) or accumulated buffer. */
  finalize: (finalText?: string) => string;
  /** Raw unsanitized buffer accumulated so far. */
  getRaw: () => string;
  /** Latest `<status>` the model announced in this stream (hidden from the visible text). */
  getLiveStatus: () => string | null;
}

/**
 * Stateful streaming wrapper around `sanitizeScratchpadLeakage` for `chats.ts`.
 * Preserves existing `seedContent` untouched when continuing a message mid-stream.
 * `<status>…</status>` live-status tags are removed from the visible text
 * (before scratchpad detection) and exposed through `getLiveStatus()`.
 */
export function createStreamSafetySanitizer(seedContent = ""): StreamSafetySanitizer {
  const hasSeed = seedContent.length > 0;
  let rawBuffer = seedContent;
  let liveStatus: string | null = null;
  // When carrying on a cut-off reply, the first characters of the new text are compared with the end of the old
  // text before they are added (a restated last line, a repeated code fence opener).
  let headBuffer = "";
  let stitched = !hasSeed;
  const flushHead = () => {
    if (stitched) return;
    stitched = true;
    rawBuffer += stitchContinuation(seedContent, headBuffer);
    headBuffer = "";
  };
  const visible = (full: string, streaming: boolean) => {
    const parsed = parseStatusTags(full, { streaming });
    if (parsed.status) liveStatus = parsed.status;
    return parsed.text;
  };

  return {
    push(deltaText = "") {
      if (deltaText) {
        if (stitched) rawBuffer += deltaText;
        else {
          headBuffer += deltaText;
          if (headBuffer.length >= STITCH_WINDOW) flushHead();
        }
      }
      const text = visible(rawBuffer, true);
      if (hasSeed) return stripTrailingSuggestionScratchpad(text);
      return sanitizeScratchpadLeakage(text, { isStreaming: true });
    },
    reset() {
      rawBuffer = seedContent;
      liveStatus = null;
      headBuffer = "";
      stitched = !hasSeed;
    },
    finalize(finalText?: string) {
      flushHead();
      const full = finalText && finalText.length >= rawBuffer.length ? finalText : rawBuffer || finalText || "";
      if (!full) return "";
      const text = visible(full, false);
      if (hasSeed) return stripTrailingSuggestionScratchpad(text);
      return sanitizeScratchpadLeakage(text, { isStreaming: false });
    },
    getRaw() {
      return rawBuffer;
    },
    getLiveStatus() {
      return liveStatus;
    },
  };
}
