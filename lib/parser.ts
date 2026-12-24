import type { Question } from './types';

const makeId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** Split a document at explicit question-number boundaries, keeping compact
 * single-line questions intact for parseQuestion(). */
export function splitQuestionBlocks(text: string): string[] {
  const normalized = text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u3000]/g, ' ')
    .replace(/[\t ]+\n/g, '\n')
    .trim();
  if (!normalized) return [];

  const lines = normalized.split('\n');
  const starts: number[] = [];
  const boundary = /^\s*(?:(?:question|q)\s*\d{1,3}\s*[:.)、．-]?|\d{1,3}\s*[.)、．、])\s*/i;
  lines.forEach((line, index) => {
    if (boundary.test(line) && (index === 0 || line.trim().length > 2)) starts.push(index);
  });

  if (starts.length >= 2) {
    const blocks: string[] = [];
    for (let i = 0; i < starts.length; i++) {
      const part = lines.slice(starts[i], starts[i + 1] ?? lines.length).join('\n').trim();
      if (part) blocks.push(part);
    }
    return blocks;
  }
  return [normalized];
}

export function parseQuestion(block: string, source = '粘贴文本'): Question {
  const normalized = block
    .replace(/\r\n?/g, '\n')
    .replace(/[\u00a0\u3000]/g, ' ')
    .trim();

  // Extract explanation first, regardless of whether it appears on the same
  // line as the answer/options. Support both bracketed and plain labels.
  const explanationLabel = /(?:【\s*(?:答案解析|解析|explanation|rationale)\s*】|(?:答案解析|解析)\s*[:：]|\b(?:explanation|rationale)\b\s*[:：])/i;
  const explanationMatch = explanationLabel.exec(normalized);
  let working = normalized;
  let explanation = '';
  if (explanationMatch && explanationMatch.index >= 0) {
    explanation = normalized.slice(explanationMatch.index + explanationMatch[0].length).trim();
    working = normalized.slice(0, explanationMatch.index).trim();
  }

  // Answer labels may be 【答案】A, 答案：A, Answer: A, etc.
  const answerLabel = /(?:【\s*(?:正确答案|参考答案|答案|answer)\s*】\s*|(?:正确答案|参考答案|答案)\s*(?:(?:is|为|是)\s*)?[:：]?\s*|\b(?:correct\s*answer|answer)\b\s*(?:is\s*)?[:：]?\s*)\(?([ABC])\)?(?![A-Za-z])/i;
  const answerMatch = answerLabel.exec(working);
  const answer = answerMatch?.[1]?.toUpperCase() ?? '';
  if (answerMatch) {
    working = `${working.slice(0, answerMatch.index)} ${working.slice(answerMatch.index + answerMatch[0].length)}`.trim();
  }
  // Remove any empty answer/explanation labels left by unusual punctuation.
  working = working.replace(/【\s*(?:答案|正确答案|参考答案)\s*】\s*/gi, ' ');

  // Find option markers across both separate lines and compact inline text:
  // A. xxx B. yyy C. zzz / A、xxx B、yyy / (A) xxx.
  const optionMarker = /(?:^|[\s\n])(?:\(([A-C])\)|([A-C])\s*[.)、．:：])\s*/gim;
  const markers: { index: number; end: number; key: string }[] = [];
  let match: RegExpExecArray | null;
  while ((match = optionMarker.exec(working)) !== null) {
    const key = (match[1] || match[2] || '').toUpperCase();
    const markerTextStart = match.index + (match[0].length - match[0].trimStart().length);
    markers.push({ index: markerTextStart, end: optionMarker.lastIndex, key });
  }

  const options: Question['options'] = { A: '', B: '', C: '' };
  let stem = working;
  if (markers.length) {
    stem = working.slice(0, markers[0].index).trim();
    for (let i = 0; i < markers.length; i++) {
      const current = markers[i];
      const next = markers[i + 1];
      const value = working.slice(current.end, next?.index ?? working.length).trim();
      if (value && !options[current.key as keyof typeof options]) {
        options[current.key as keyof typeof options] = value.replace(/[\s\n]+/g, ' ').trim();
      }
    }
  }

  stem = stem
    .replace(/【\s*(?:分值|分数)\s*】/g, '')
    .replace(/^\s*\(?\s*\d+(?:\.\d+)?\s*分\s*\)?\s*[-—:：]?\s*/i, '')
    .replace(/^(?:(?:Question|Q)\s*\d+|\d+[.)、．])\s*[:：.)、．-]?\s*/i, '')
    .replace(/[\s\n]+/g, ' ')
    .trim();

  // If the explanation was appended to the answer line without an explicit
  // explanation marker, retain any non-answer tail as explanation.
  const optionCount = Object.values(options).filter(Boolean).length;
  return {
    id: makeId(),
    source,
    rawText: block,
    stem,
    options,
    answer,
    explanation: explanation.replace(/^[\s:：—-]+/, '').replace(/[\s\n]+/g, ' ').trim(),
    questionType: optionCount >= 2 ? '三选一' : '待确认',
    status: 'draft',
  };
}
