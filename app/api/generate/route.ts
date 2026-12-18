import { NextResponse } from 'next/server';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 60;

const inputSchema = z.object({
  stem: z.string().trim().min(1).max(8000),
  options: z.object({ A: z.string().max(2000), B: z.string().max(2000), C: z.string().max(2000), D: z.string().max(2000) }),
  answer: z.enum(['A', 'B', 'C', 'D']).optional().or(z.literal('')),
  explanation: z.string().max(8000).optional(),
});

const contentSchema = z.object({
  intro: z.string(),
  explanation: z.string(),
  options: z.object({ A: z.string(), B: z.string(), C: z.string(), D: z.string() }),
  answerReveal: z.string(),
  cards: z.array(z.object({
    kind: z.enum(['考点卡', '易错点卡', '记忆点卡', '拓展卡']),
    title: z.string(),
    content: z.string(),
  })).length(4),
  script: z.string(),
  videoScript: z.string().optional(),
  estimatedSeconds: z.number().int().min(20).max(120),
});

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Models sometimes return a useful field as an object or array rather than a string.
// Convert common variants into the stable string shape consumed by the UI.
function toText(value: unknown, preferredKeys: string[] = []): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map(item => toText(item, preferredKeys)).filter(Boolean).join('\n');
  }
  if (isRecord(value)) {
    const keys = [...preferredKeys, 'text', 'content', 'explanation', 'description', 'script', 'value', 'label', 'title', 'lines', 'segments'];
    for (const key of keys) {
      if (key in value) {
        const result = toText(value[key], preferredKeys);
        if (result) return result;
      }
    }
    return Object.entries(value)
      .map(([key, item]) => {
        const text = toText(item, preferredKeys);
        return text ? `${key}：${text}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function normalizeContent(input: unknown): unknown {
  if (!isRecord(input)) return input;
  const rawOptions = input.options;
  const optionEntries: Record<string, unknown> = {};
  if (isRecord(rawOptions)) {
    for (const key of ['A', 'B', 'C', 'D']) optionEntries[key] = rawOptions[key];
  } else if (Array.isArray(rawOptions)) {
    rawOptions.forEach((item, index) => {
      const key = isRecord(item)
        ? String(item.key ?? item.letter ?? item.label ?? item.option ?? '').toUpperCase().replace(/[^A-D]/g, '').slice(0, 1)
        : '';
      const target = ['A', 'B', 'C', 'D'].includes(key) ? key : ['A', 'B', 'C', 'D'][index];
      if (target) optionEntries[target] = isRecord(item)
        ? (item.text ?? item.content ?? item.value ?? item.optionText ?? item.explanation ?? item)
        : item;
    });
  }
  const cards = Array.isArray(input.cards) ? input.cards : [];
  return {
    ...input,
    intro: toText(input.intro, ['text', 'content', 'description']),
    explanation: toText(input.explanation, ['text', 'content', 'description']),
    options: {
      A: toText(optionEntries.A, ['text', 'label', 'value', 'content', 'description', 'explanation', 'option']),
      B: toText(optionEntries.B, ['text', 'label', 'value', 'content', 'description', 'explanation', 'option']),
      C: toText(optionEntries.C, ['text', 'label', 'value', 'content', 'description', 'explanation', 'option']),
      D: toText(optionEntries.D, ['text', 'label', 'value', 'content', 'description', 'explanation', 'option']),
    },
    answerReveal: toText(input.answerReveal, ['text', 'content', 'explanation', 'description']),
    cards: cards.map((card, index) => {
      if (typeof card === 'string') {
        return { kind: ['考点卡', '易错点卡', '记忆点卡', '拓展卡'][index] || '拓展卡', title: '知识补充', content: card };
      }
      if (!isRecord(card)) return card;
      return {
        ...card,
        kind: toText(card.kind),
        title: toText(card.title, ['text', 'content', 'label']),
        content: toText(card.content, ['text', 'explanation', 'description', 'details']),
      };
    }),
    script: toText(input.script, ['text', 'content', 'segments', 'lines', 'sentences']),
    videoScript: toText(input.videoScript, ['text', 'content', 'segments', 'lines', 'sentences']),
    estimatedSeconds: typeof input.estimatedSeconds === 'string'
      ? Number.parseInt(input.estimatedSeconds, 10)
      : (typeof input.estimatedSeconds === 'number' ? input.estimatedSeconds : 90),
  };
}

function extractJson(raw: string): unknown {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  try { return JSON.parse(cleaned); } catch { /* Try to isolate the first complete JSON object. */ }
  const start = cleaned.indexOf('{');
  if (start < 0) throw new Error('模型返回内容中没有找到 JSON 对象');
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const char = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
    }
  }
  throw new Error('模型返回的 JSON 不完整，可能因输出长度不足而被截断，请重试。');
}

function validateContent(raw: string) {
  const parsed = extractJson(raw);
  return contentSchema.parse(normalizeContent(parsed));
}

export async function POST(req: Request) {
  try {
    const input = inputSchema.parse(await req.json());
    const key = process.env.LLM_API_KEY;
    if (!key) return NextResponse.json({ error: '尚未配置 LLM_API_KEY。请在 Vercel 环境变量中设置后再生成。' }, { status: 503 });
    const base = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const model = process.env.LLM_MODEL || 'gpt-4o-mini';
    const prompt = `你是一名专业的 Cambridge A2 Key（KET）英语教师。请为教师生成准确、自然、适合课堂口头讲解的中文教学内容。\n\n硬性规则：\n1. 先讲题意与考点，再依次辨析 A、B、C、D；在四项辨析全部结束前，不得泄露正确答案。\n2. 已提供答案时必须严格遵循；未提供答案时不得猜测或编造，answerReveal 中明确提示教师补充答案。\n3. 每个选项都必须解释为什么合适或不合适；不能只重复选项。\n4. 不得编造题目未提供的上下文。\n5. cards 必须恰好四张，kind 分别为“考点卡”“易错点卡”“记忆点卡”“拓展卡”。\n6. script 是完整详细讲解稿；videoScript 可作为简短摘要，但视频配音会按题目、考点、核心讲解、A-D逐项辨析、答案揭晓、四张知识卡分别合成，因此每一部分都必须独立完整、可直接朗读。intro 与 explanation 应简洁清楚；options.A-D 各用 1-2 句解释选项依据，不要只写“正确/错误”；answerReveal 用 1-2 句说明答案依据；四张 cards 每张 1-2 句完整、通顺的课堂笔记，不堆关键词，不写碎片短语。避免过长句，使用自然标点帮助停顿。两个字段都必须是字符串，不要返回数组；options.A-D 必须各是一个字符串，不要返回对象。\n7. 只输出一个 JSON 对象，不要输出 Markdown 代码围栏、前言或 JSON 之后的补充说明。\n8. estimatedSeconds 请按完整课堂讲解的自然朗读时长估算，不要为了缩短视频而压缩内容；必须是 20 到 120 之间的整数。\n\n请严格按照以下 JSON 结构输出：\n{"intro":"...","explanation":"...","options":{"A":"...","B":"...","C":"...","D":"..."},"answerReveal":"...","cards":[{"kind":"考点卡","title":"...","content":"..."},{"kind":"易错点卡","title":"...","content":"..."},{"kind":"记忆点卡","title":"...","content":"..."},{"kind":"拓展卡","title":"...","content":"..."}],"script":"完整详细讲解稿……","videoScript":"约 130–170 字的精简视频旁白……","estimatedSeconds":60}\n\n题目：${input.stem}\n选项：${JSON.stringify(input.options)}\n已知答案：${input.answer || '未提供，不得猜测'}\n已有解析：${input.explanation || '无'}`;

    let lastError = '生成失败';
    for (let attempt = 0; attempt < 2; attempt++) {
      const upstream = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: 6000,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: '你是严谨的 KET 教学内容生成器。必须输出单个合法 JSON 对象。options.A-D 和 script 最终都必须转换为字符串；选项若以对象或数组给出，请提取其中的 text/label/value/content；讲解稿若以句子数组给出，请按顺序合并。' },
            { role: 'user', content: attempt === 0 ? prompt : `${prompt}\n\n上一次输出未通过数据结构检查。请重新生成完整 JSON，尤其确保 options.A-D 各自包含选项的可读文本，script 是完整讲解稿，videoScript 可作摘要；options.A-D、answerReveal 和四张知识卡必须各自内容完整、适合分段朗读；不要在 JSON 后附加解释文字。` },
          ],
        }),
        signal: AbortSignal.timeout(55_000),
      });
      if (!upstream.ok) {
        const detail = (await upstream.text()).slice(0, 500);
        return NextResponse.json({ error: `LLM 请求失败 (${upstream.status})`, detail }, { status: 502 });
      }
      const data = await upstream.json();
      const choice = data.choices?.[0];
      const raw = choice?.message?.content;
      if (typeof raw !== 'string' || !raw.trim()) {
        lastError = '模型返回内容为空，请重试；如果连续发生，请适当提高 max_tokens。';
        continue;
      }
      if (choice?.finish_reason === 'length') {
        lastError = '模型输出达到长度上限，JSON 可能被截断。请缩短题目解析或稍后重试。';
        continue;
      }
      try {
        const content = validateContent(raw);
        if (new Set(content.cards.map(card => card.kind)).size !== 4) throw new Error('模型返回的四张知识卡类型重复或缺失。');
        if (!input.answer && /(正确答案是|答案为\s*[ABCD]|(?:the\s+)?correct\s+answer\s+is\s*[ABCD]|the\s+answer\s+is\s*[ABCD])/i.test(`${content.script} ${content.answerReveal}`)) {
          throw new Error('模型在未提供答案时擅自给出了答案，请人工补充答案后重试。');
        }
        return NextResponse.json({ content });
      } catch (error) {
        lastError = error instanceof Error ? error.message : '模型输出结构不符合要求';
      }
    }
    return NextResponse.json({ error: `AI 输出格式连续两次未通过检查：${lastError}` }, { status: 422 });
  } catch (error) {
    const message = error instanceof Error ? error.message : '生成失败';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
