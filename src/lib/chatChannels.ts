/**
 * B3 — Server-side chat channel separation (audit v2 §5.3).
 *
 * The model's raw `content` stream mixes three channels: user-facing prose,
 * internal planning/reasoning prose, and project file fences. The browser
 * extracts files from the same text, so this filter keeps file fences
 * byte-identical and removes ONLY the internal planning channel:
 *
 *   - file fences (``` … ```) pass through untouched, including an unterminated
 *     trailing fence (the client salvages the in-progress file);
 *   - `<think>…</think>`-family blocks are dropped anywhere in the stream,
 *     even when the tag is split across SSE chunks or never closed;
 *   - planning prose ("Let me now write…", "Now write the actual HTML…",
 *     "That's a lot in styles-8; maybe split…", prompt echoes, skill/rule
 *     meta-commentary) is dropped line by line;
 *   - user-facing prose is kept: Persian/Arabic streams immediately; clean
 *     English streams per line (build mode) or incrementally with a short
 *     ambiguous-prefix hold (chat mode);
 *   - `<status>`, `<plan>` and `<openbeni-suggestions>` tags pass through for
 *     the client to render as status/task cards or hide.
 *
 * Dependency-free so Cloudflare Functions and the browser can share it.
 */

export interface ChatChannelFilterOptions {
  /**
   * True for build-intent requests (website/game/element edit). English prose
   * lines are then held until complete so a planning line can never flash a
   * prefix into the bubble. Chat mode streams English incrementally and only
   * holds genuinely ambiguous openings.
   */
  buildMode?: boolean;
  /**
   * True when this response carries on a reply that was cut off inside a code block: the first characters are
   * code, not prose, so they must pass through untouched until the block closes.
   */
  startInFence?: boolean;
}

export interface ChatChannelFilter {
  /** Feed one content delta; returns the filtered text to emit right now. */
  push(delta: string): string;
  /** End of stream: release held legitimate text, drop confirmed planning. */
  flush(): string;
}

const THOUGHT_NAMES = [
  "think",
  "thinking",
  "thought",
  "scratchpad",
  "internal_thought",
  "internal_thoughts",
  "internal_monologue",
] as const;

const THOUGHT_OPEN_RE =
  /<(?:think|thinking|thought|scratchpad|internal_thoughts?|internal_monologue)\b[^>]*>/i;
const THOUGHT_CLOSE_RE =
  /<\/(?:think|thinking|thought|scratchpad|internal_thoughts?|internal_monologue)\s*>/i;

/** Strip markdown decoration so classification sees the real first words. */
function withoutMarkdown(line: string): string {
  return line.trim().replace(/^(?:#{1,6}\s+|\*{1,3}|_{1,3}|>\s+|[-*•]\s+)+/, "").trim();
}

const PERSIAN_ARABIC_START_RE = /^[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF«]/;

function isPersianProse(line: string): boolean {
  return PERSIAN_ARABIC_START_RE.test(withoutMarkdown(line));
}

const TAG_LINE_RE = /^<(?:status|plan|\/plan|openbeni-suggestions|\/openbeni-suggestions)\b/i;

// Confident planning openings: first-person self-instruction.
const SELF_INSTRUCTION_RE =
  /^(?:let(?:'s|\s+me)|i(?:'ll|\s+will|\s+need\s+to|\s+should|\s+must|'m\s+going\s+to|\s+am\s+going\s+to)|we(?:'ll|\s+will|\s+need\s+to|\s+should|\s+must)|time\s+to|now\s+i|first[,\s]+(?:let|i)|next[,\s]+(?:let|i)|then[,\s]+(?:let|i)|finally[,\s]+(?:let|i))\b/i;

// Imperative self-talk: "Now write the actual HTML content…".
const IMPERATIVE_SELF_TALK_RE =
  /^(?:now|next|then|finally|okay|ok|alright|so|wait|hmm+)[,:.\s]+(?:write|add|create|update|implement|let\s+me|let's|i'll|i\s+will|i\s+need|i\s+should|the\s+actual|the\s+real|for\s+the|keep|split|move|rename)\b/i;

// Prompt echoes / rule meta-commentary.
const PROMPT_ECHO_RE =
  /^(?:the\s+user(?:'s)?\s+(?:says|said|is|asks|asked|wants|needs|wrote|typed|sent|provided|requested|prompt|request|message|input|query)|user(?:'s)?\s+(?:says|said|wants|asked|prompt|request)|given\s+(?:the|that)|based\s+on\s+(?:the|skill)|according\s+to\s+(?:skill|the)|i(?:'m|\s+am)\s+supposed\s+to)\b/i;

const META_TERMS_RE =
  /\b(?:SKILL\s*\d+|taste-skill|impeccable|awesome-design-md|openbeni-suggestions|OPENBENI_SKILLS|OPENBENI_CONTINUITY|system\s+prompt|continuity\s+rules?|anti-greeting|scratchpad|read_skill)\b/i;

const LABEL_LINE_RE =
  /^(?:thought|thinking|thinking\s+process|scratchpad|analysis|reasoning|internal\s+thoughts?)\s*:/i;

// Deliberation about project files (build mode only): a filename plus a
// planning verb. "That's a lot in styles-8; maybe split: keep styles-8…".
const PROJECT_FILE_RE = /(?:styles?(?:-\d+)?\.css|index\.html|script\.js|styles?-\d+)\b/i;
const DELIBERATION_VERB_RE =
  /\b(?:maybe|split|keep|rename|move|should|could|might|let\s+me|i'll|too\s+much|a\s+lot|add\s+new|instead|actually)\b/i;

// Continuation of an already-suppressed planning run (bullets, rule lists).
const CONTINUATION_RE =
  /^(?:[-*•]|\d+[.)])\s|^(?:and|but|or|also|then|keep|add|use|make|ensure|remember|note)\b/i;

/** Short ambiguous openings held in chat mode until they disambiguate. */
const AMBIGUOUS_STEMS = [
  "the user",
  "given",
  "based on",
  "according to",
  "let me",
  "let's",
  "i'll",
  "i need to",
  "i should",
  "i must",
  "we need",
  "we should",
  "now ",
  "okay,",
  "ok,",
  "alright,",
  "hmm",
  "wait,",
  "so,",
  "first,",
  "next,",
  "then,",
  "finally,",
  "thought:",
  "thinking:",
  "scratchpad:",
  "analysis:",
];

/** Build-mode English lines longer than this without a planning match stream. */
const BUILD_RELEASE_CHARS = 160;

function matchesPlanningStart(line: string): boolean {
  const t = withoutMarkdown(line);
  return (
    SELF_INSTRUCTION_RE.test(t) ||
    IMPERATIVE_SELF_TALK_RE.test(t) ||
    PROMPT_ECHO_RE.test(t) ||
    LABEL_LINE_RE.test(t)
  );
}

function isPlanningLine(line: string, buildMode: boolean, prevSuppressed: boolean): boolean {
  const t = withoutMarkdown(line);
  if (!t) return false;
  if (isPersianProse(t)) return false;
  if (TAG_LINE_RE.test(t)) return false;
  if (matchesPlanningStart(t)) return true;
  if (META_TERMS_RE.test(t)) return true;
  if (buildMode && PROJECT_FILE_RE.test(t) && DELIBERATION_VERB_RE.test(t)) return true;
  if (buildMode && /^plan\s*:/i.test(t)) return true;
  if (prevSuppressed && CONTINUATION_RE.test(t)) return true;
  return false;
}

/** Could the trailing text still grow into a `<think…>` opening tag? */
function thinkOpenPrefixLen(buf: string): number {
  const lt = buf.lastIndexOf("<");
  if (lt < 0) return 0;
  const suffix = buf.slice(lt);
  if (suffix.length > 48) return 0;
  const lower = suffix.toLowerCase();
  const namePart = lower.slice(1);
  for (const name of THOUGHT_NAMES) {
    if (name.startsWith(namePart)) return suffix.length;
  }
  if (/^<(?:think|thinking|thought|scratchpad|internal_thoughts?|internal_monologue)\b[^>]*$/.test(lower)) {
    return suffix.length;
  }
  return 0;
}

/** Could the trailing text still grow into a `</think>` closing tag? */
function thinkClosePrefixLen(buf: string): number {
  const lt = buf.lastIndexOf("<");
  if (lt < 0) return 0;
  const suffix = buf.slice(lt).toLowerCase();
  if (suffix.length > 48) return 0;
  for (const name of THOUGHT_NAMES) {
    const closing = `</${name}>`;
    if (closing.startsWith(suffix)) return suffix.length;
    if (new RegExp(`^</${name}\\s*$`).test(suffix)) return suffix.length;
  }
  return 0;
}

function trailingBackticksLen(buf: string): number {
  let n = 0;
  while (n < buf.length && n < 2 && buf[buf.length - 1 - n] === "`") n += 1;
  return n;
}

/** One-shot filter for a complete (non-streamed) reply body. */
export function filterChatText(text: string, options: ChatChannelFilterOptions = {}): string {
  const filter = createChatChannelFilter(options);
  return filter.push(text) + filter.flush();
}

export function createChatChannelFilter(options: ChatChannelFilterOptions = {}): ChatChannelFilter {
  const buildMode = Boolean(options.buildMode);
  let buf = "";
  let inFence = Boolean(options.startInFence);
  let inThink = false;
  let lineBuf = "";
  let lineReleased = false;
  let lineSuppressed = false;
  let prevSuppressed = false;
  let flushed = false;

  const classifyLine = (line: string): string => {
    if (!line.trim()) return line; // preserve paragraph structure
    if (isPlanningLine(line, buildMode, prevSuppressed)) {
      prevSuppressed = true;
      return "";
    }
    prevSuppressed = false;
    return line;
  };

  /** Process prose text (no markers). `terminated` = a fence/think tag follows. */
  const processProse = (text: string, terminated: boolean): string => {
    let out = "";
    const combined = lineBuf + text;
    lineBuf = "";
    const lines = combined.split("\n");
    const last = lines.pop() ?? "";
    for (const line of lines) {
      if (lineSuppressed) {
        // Rest of a confirmed planning line: drop silently.
      } else if (lineReleased) {
        out += line + "\n";
        prevSuppressed = false;
      } else {
        out += classifyLine(line + "\n");
      }
      lineReleased = false;
      lineSuppressed = false;
    }
    if (terminated) {
      if (last) {
        if (!lineSuppressed && !lineReleased) out += classifyLine(last);
        else if (lineReleased) {
          out += last;
          prevSuppressed = false;
        }
      }
      lineReleased = false;
      lineSuppressed = false;
      return out;
    }
    // Incomplete trailing line. Once a line is released or suppressed its
    // earlier chars are already handled, so lineBuf stays empty and only NEW
    // chars flow through (never re-emit what was already sent).
    if (!last) {
      lineReleased = false;
      lineSuppressed = false;
      return out;
    }
    if (lineSuppressed) return out;
    if (lineReleased) {
      out += last;
      return out;
    }
    const t = withoutMarkdown(last);
    // Confirmed planning start: suppress the rest of the line immediately.
    if (t && matchesPlanningStart(t)) {
      lineSuppressed = true;
      prevSuppressed = true;
      return out;
    }
    const persian = isPersianProse(last);
    const tag = TAG_LINE_RE.test(t);
    if (persian || tag) {
      out += last;
      lineBuf = "";
      lineReleased = true;
      return out;
    }
    if (buildMode) {
      if (last.length > BUILD_RELEASE_CHARS) {
        out += last;
        lineBuf = "";
        lineReleased = true;
      } else {
        lineBuf = last;
      }
      return out;
    }
    // Chat mode: hold only genuinely ambiguous openings.
    const lower = t.toLowerCase();
    const ambiguous =
      lower.length > 0 &&
      AMBIGUOUS_STEMS.some((stem) => stem.startsWith(lower) || lower.startsWith(stem));
    if (ambiguous && last.length < 72) {
      lineBuf = last;
      return out;
    }
    out += last;
    lineBuf = "";
    lineReleased = true;
    return out;
  };

  return {
    push(delta: string): string {
      if (flushed || !delta) return "";
      buf += delta;
      let out = "";
      for (;;) {
        if (inThink) {
          const close = THOUGHT_CLOSE_RE.exec(buf);
          if (close) {
            buf = buf.slice(close.index + close[0].length);
            inThink = false;
            continue;
          }
          const keep = thinkClosePrefixLen(buf);
          buf = keep ? buf.slice(buf.length - keep) : "";
          break;
        }
        if (inFence) {
          const idx = buf.indexOf("```");
          if (idx >= 0) {
            out += buf.slice(0, idx + 3);
            buf = buf.slice(idx + 3);
            inFence = false;
            prevSuppressed = false;
            continue;
          }
          const keep = trailingBackticksLen(buf);
          out += buf.slice(0, buf.length - keep);
          buf = keep ? buf.slice(buf.length - keep) : "";
          break;
        }
        // Prose: find the earliest complete marker.
        const fenceIdx = buf.indexOf("```");
        const think = THOUGHT_OPEN_RE.exec(buf);
        if (think && (fenceIdx < 0 || think.index < fenceIdx)) {
          out += processProse(buf.slice(0, think.index), true);
          buf = buf.slice(think.index + think[0].length);
          inThink = true;
          continue;
        }
        if (fenceIdx >= 0) {
          out += processProse(buf.slice(0, fenceIdx), true);
          out += "```";
          buf = buf.slice(fenceIdx + 3);
          inFence = true;
          lineBuf = "";
          lineReleased = false;
          lineSuppressed = false;
          continue;
        }
        // No complete marker: hold back a partial one at the tail.
        let keep = trailingBackticksLen(buf);
        const thinkKeep = thinkOpenPrefixLen(buf);
        if (thinkKeep > keep) keep = thinkKeep;
        const prose = buf.slice(0, buf.length - keep);
        out += processProse(prose, false);
        buf = keep ? buf.slice(buf.length - keep) : "";
        break;
      }
      return out;
    },
    flush(): string {
      if (flushed) return "";
      flushed = true;
      let out = "";
      if (inThink) {
        // Unclosed reasoning block: never leak its contents.
        buf = "";
        lineBuf = "";
        return "";
      }
      if (lineBuf) {
        if (lineReleased) out += "";
        else if (!lineSuppressed) out += classifyLine(lineBuf);
        lineBuf = "";
      }
      // Any held partial marker at EOF is legitimate content (e.g. a stray
      // backtick inside an unterminated fence).
      out += buf;
      buf = "";
      return out;
    },
  };
}