import type { Question } from './types';

const makeId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * Split documents only at strong question boundaries. Splitting on every blank
 * line breaks many textbook questions because stems/options are often separated
 * by paragraph marks.
 */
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
  const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
  const options: Question['options'] = { A: '', B: '', C: '', D: '' };
  const stemLines: string[] = [];
  const explanationLines: string[] = [];
  let inExplanation = false;
  let answer = '';

  const optionRe = /^\(?([A-D])\)?\s*[.)、．:：-]\s*(.+)$/i;
  const answerRe = /(?:正确答案|参考答案|答案|answer|correct\s*answer)\s*(?:is|为|是|[:：])?\s*\(?([ABCD])\)?\b/i;
  const explanationRe = /^(?:解析|答案解析|explanation|rationale)\s*[:：]?\s*(.*)$/i;

  for (const original of lines) {
    const line = original.replace(/^\s+/, '');
    const answerMatch = line.match(answerRe);
    if (answerMatch) {
      answer = answerMatch[1].toUpperCase();
      // Preserve any explanatory text following the answer label.
      const tail = line.replace(answerRe, '').replace(/^\s*[-—:：、]*/, '').trim();
      if (tail) explanationLines.push(tail);
      continue;
    }

    const explanationMatch = line.match(explanationRe);
    if (explanationMatch) {
      inExplanation = true;
      if (explanationMatch[1]) explanationLines.push(explanationMatch[1]);
      continue;
    }
    if (inExplanation) {
      explanationLines.push(line);
      continue;
    }

    const optionMatch = line.match(optionRe);
    if (optionMatch) {
      options[optionMatch[1].toUpperCase() as keyof typeof options] = optionMatch[2].trim();
      continue;
    }

    // Some worksheets put A. ... B. ... on one line. Extract those safely.
    const inlineOptions = [...line.matchAll(/(?:^|\s)([A-D])\s*[.)、．:：]\s*([^\n]*?)(?=\s+[A-D]\s*[.)、．:：]|$)/gi)];
    if (inlineOptions.length >= 2) {
      for (const match of inlineOptions) options[match[1].toUpperCase() as keyof typeof options] = match[2].trim();
      continue;
    }
    stemLines.push(line);
  }

  const stem = stemLines.join(' ').replace(/^(?:(?:Question|Q)\s*\d+|\d+[.)、．])\s*[:：.)、．-]?\s*/i, '').trim();
  const optionCount = Object.values(options).filter(Boolean).length;
  return {
    id: makeId(),
    source,
    rawText: block,
    stem,
    options,
    answer,
    explanation: explanationLines.join(' ').trim(),
    questionType: optionCount === 4 ? '四选一' : '待确认',
    status: 'draft',
  };
}
