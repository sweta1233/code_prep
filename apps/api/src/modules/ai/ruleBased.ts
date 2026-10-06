import type { StructuredProblem } from '@codeprep/shared';

/**
 * Deterministic section parser for CodeVita-style pasted statements.
 * Handles the exact shape users copy from Google Docs / portals:
 *   Problem Description / Input / Output / Constraints /
 *   Difficulty Level / Time Limit (secs) / Examples (Example 1..N)
 * No LLM, no cost, no hallucination — this is the V1 default path.
 */

const HEADINGS = [
  'Problem Description',
  'Input',
  'Output',
  'Constraints',
  'Difficulty Level',
  'Time Limit (secs)',
  'Examples',
] as const;

function findHeading(text: string, heading: string, from = 0) {
  // heading must appear at line start (allow leading spaces / emoji leftovers)
  const re = new RegExp(`^\\s*${heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'im');
  const slice = text.slice(from);
  const m = re.exec(slice);
  return m ? { start: from + m.index, end: from + m.index + m[0].length } : null;
}

function clean(block: string) {
  return block.replace(/\r/g, '').split('\n').map((l) => l.trimEnd()).join('\n').trim();
}

/** Split the "Examples" region into {input, output, explanation} triples. */
function parseExamples(region: string) {
  const examples: { input: string; output: string; explanation?: string }[] = [];
  const parts = region.split(/(?:^|\n)\s*Example\s*\d+\s*(?:\(|$)/im).slice(1);
  const blocks = parts.length > 0 ? parts : [region];

  for (const block of blocks) {
    const inputH = findHeading(block, 'Input');
    const outputH = findHeading(block, 'Output');
    const explH = findHeading(block, 'Explanation');
    if (!inputH || !outputH) continue;

    const input = clean(block.slice(inputH.end, outputH.start));
    const output = clean(block.slice(outputH.end, explH ? explH.start : block.length));
    const explanation = explH ? clean(block.slice(explH.end)) : undefined;
    if (input && output) examples.push({ input, output, explanation });
  }
  return examples;
}

/**
 * Fallback for the far more common free-form layout people actually paste:
 *   Example:
 *   Input: 121
 *   Output: PALINDROME
 * i.e. `Input:` / `Output:` labels with the value on the SAME line (colon
 * form), singular "Example:", possibly several pairs. The CodeVita path above
 * only handles line-alone headings with the value on the next line, so it
 * misses this entirely. Line-scanner, not regex soup — handles multi-line
 * values and stops each pair at a blank line or the next label.
 */
function parseInlineExamples(text: string): { input: string; output: string }[] {
  const lines = text.replace(/\r/g, '').split('\n');
  const examples: { input: string; output: string }[] = [];
  let inputBuf: string[] | null = null;
  let outputBuf: string[] | null = null;

  const flush = () => {
    if (inputBuf && outputBuf) {
      const input = clean(inputBuf.join('\n'));
      const output = clean(outputBuf.join('\n'));
      if (input && output) examples.push({ input, output });
    }
    inputBuf = null;
    outputBuf = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const inM = /^\s*Input\s*:\s*(.*)$/i.exec(line);
    const outM = /^\s*Output\s*:\s*(.*)$/i.exec(line);
    const labelM = /^\s*(?:Example|Sample|Constraints?|Explanation)\b/i.test(line);
    if (inM) {
      flush(); // a prior pair (if any) is complete once a new Input: starts
      inputBuf = [inM[1]];
    } else if (outM && inputBuf) {
      outputBuf = [outM[1]];
    } else if (labelM) {
      flush();
    } else if (line.trim() === '') {
      flush(); // blank line terminates a pair
    } else if (outputBuf) {
      outputBuf.push(line); // continuation line of a multi-line output
    } else if (inputBuf) {
      inputBuf.push(line); // continuation line of a multi-line input
    }
  }
  flush();
  return examples;
}

export function ruleBasedParse(raw: string): StructuredProblem {
  const text = raw.replace(/\r/g, '');

  // Title: a short first line that isn't a known heading (e.g. "Beetle and Honey")
  let title = 'Untitled Problem';
  const firstLine = text.split('\n').find((l) => l.trim().length > 0)?.trim() ?? '';
  if (firstLine && firstLine.length <= 60 && !HEADINGS.some((h) => h.toLowerCase() === firstLine.toLowerCase())) {
    title = firstLine;
  }

  const examplesHeading = findHeading(text, 'Examples');
  const bodyRegion = text.slice(0, examplesHeading?.start ?? text.length);
  const examplesRegion = examplesHeading ? text.slice(examplesHeading.end) : '';

  // Locate main-section headings in order within the body region
  const marks: { heading: string; start: number; end: number }[] = [];
  for (const h of HEADINGS) {
    if (h === 'Examples') continue;
    const pos = findHeading(bodyRegion, h);
    if (pos) marks.push(pos && { heading: h, ...pos });
  }
  marks.sort((a, b) => a.start - b.start);

  const section = (h: string): string => {
    const i = marks.findIndex((m) => m.heading === h);
    if (i === -1) return '';
    const start = marks[i].end;
    const end = i + 1 < marks.length ? marks[i + 1].start : bodyRegion.length;
    return clean(bodyRegion.slice(start, end));
  };

  const description = section('Problem Description') || clean(bodyRegion.slice(0, 2000));
  const constraintsBlock = section('Constraints');
  const constraints = constraintsBlock
    .split('\n')
    .map((l) => l.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean);

  const timeLimitRaw = section('Time Limit (secs)') || section('Time Limit');
  const timeLimitSecs = Math.min(30, Math.max(1, parseInt(timeLimitRaw.replace(/\D/g, ''), 10) || 1));

  let examples = parseExamples(examplesRegion);

  // Fallback: the CodeVita Examples block found nothing → try the common
  // inline "Input: <value>" / "Output: <value>" layout scanned over the WHOLE
  // statement. This is what most people actually paste (singular "Example:",
  // colon labels, value on the same line).
  if (examples.length === 0) {
    for (const ex of parseInlineExamples(text)) examples.push(ex);
  }

  // Last-resort fallback: no Examples section at all → treat any lone
  // numeric-looking input/output pair we can find is impossible; reject clearly.
  if (examples.length === 0) {
    throw new Error(
      'Could not find any worked Example (with Input and Output) in this statement. ' +
        'A judge needs at least one example — paste the Examples section too, or use AI mode.',
    );
  }

  return {
    title,
    description,
    inputFormat: section('Input'),
    outputFormat: section('Output'),
    constraints,
    difficulty: section('Difficulty Level') || undefined,
    timeLimitSecs,
    examples,
  };
}
