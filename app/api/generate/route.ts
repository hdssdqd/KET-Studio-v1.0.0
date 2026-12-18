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
  cards: z.array(z.object({ kind: z.enum(['考点卡', '易错点卡', '记忆点卡', '拓展卡']), title: z.string(), content: z.string() })).length(4),
  script: z.string(),
  estimatedSeconds: z.number().int().min(20).max(900),
});

export async function POST(req: Request) {
  try {
    const input = inputSchema.parse(await req.json());
    const key = process.env.LLM_API_KEY;
    if (!key) return NextResponse.json({ error: '尚未配置 LLM_API_KEY。请在 Vercel 环境变量中设置后再生成。' }, { status: 503 });

    const base = (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
    const prompt = `你是一名专业的 Cambridge A2 Key（KET）英语教师。请为教师生成准确、自然、适合课堂口头讲解的中文教学内容。\n\n硬性规则：\n1. 先讲题意与考点，再依次辨析 A、B、C、D；在四项辨析全部结束前，不得泄露正确答案。\n2. 已提供答案时必须严格遵循；未提供答案时不得猜测或编造，answerReveal 中明确提示教师补充答案。\n3. 每个选项都必须解释为什么合适或不合适；不能只重复选项。\n4. 不得编造题目未提供的上下文。\n5. cards 必须恰好四张，kind 分别为“考点卡”“易错点卡”“记忆点卡”“拓展卡”。\n6. script 必须按课堂实际讲解顺序组织，先辨析后揭晓答案。\n7. 仅输出 JSON，字段为 intro, explanation, options(A-D), answerReveal, cards[{kind,title,content}], script, estimatedSeconds。\n\n题目：${input.stem}\n选项：${JSON.stringify(input.options)}\n已知答案：${input.answer || '未提供，不得猜测'}\n已有解析：${input.explanation || '无'}`;

    const upstream = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.LLM_MODEL || 'gpt-4o-mini',
        temperature: 0.25,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: '你是严谨的 KET 教学内容生成器。只输出符合要求的 JSON，不得在答案揭晓前泄露答案。' },
          { role: 'user', content: prompt },
        ],
      }),
      signal: AbortSignal.timeout(55_000),
    });
    if (!upstream.ok) {
      const detail = (await upstream.text()).slice(0, 500);
      return NextResponse.json({ error: `LLM 请求失败 (${upstream.status})`, detail }, { status: 502 });
    }
    const data = await upstream.json();
    const raw = data.choices?.[0]?.message?.content;
    if (typeof raw !== 'string') throw new Error('模型没有返回有效内容');
    const content = contentSchema.parse(JSON.parse(raw));
    if (new Set(content.cards.map(card => card.kind)).size !== 4) throw new Error('模型返回的四张知识卡类型重复或缺失，请重试。');

    // The server performs a final leakage sanity check; semantic accuracy still requires teacher review.
    if (!input.answer && /(正确答案是|答案为\s*[ABCD]|(?:the\s+)?correct\s+answer\s+is\s*[ABCD]|the\s+answer\s+is\s*[ABCD])/i.test(`${content.script} ${content.answerReveal}`)) {
      throw new Error('模型在未提供答案时擅自给出了答案，请重试或人工编辑。');
    }
    return NextResponse.json({ content });
  } catch (error) {
    const message = error instanceof Error ? error.message : '生成失败';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
