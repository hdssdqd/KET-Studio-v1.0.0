import { NextResponse } from 'next/server';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 60;

const schema = z.object({
  text: z.string().trim().min(1).max(20_000),
  voice: z.string().trim().min(1).max(100).optional(),
  format: z.enum(['mp3', 'opus', 'aac', 'flac', 'wav', 'pcm']).optional(),
});

/** OpenAI-compatible Speech API proxy. The API key remains server-side. */
export async function POST(req: Request) {
  const key = process.env.TTS_API_KEY;
  if (!key) return NextResponse.json({ error: '尚未配置 TTS_API_KEY。请在 Vercel 环境变量中设置后再配音。' }, { status: 503 });
  try {
    const input = schema.parse(await req.json());
    const url = process.env.TTS_API_URL || 'https://api.openai.com/v1/audio/speech';
    const upstream = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.TTS_MODEL || 'gpt-4o-mini-tts',
        voice: input.voice || process.env.TTS_VOICE || 'alloy',
        input: input.text,
        response_format: input.format || 'mp3',
      }),
      signal: AbortSignal.timeout(55_000),
    });
    if (!upstream.ok) {
      const detail = (await upstream.text()).slice(0, 400);
      return NextResponse.json({ error: `TTS 服务请求失败 (${upstream.status})`, detail }, { status: 502 });
    }
    const bytes = await upstream.arrayBuffer();
    return new Response(bytes, {
      headers: {
        'Content-Type': upstream.headers.get('content-type') || 'audio/mpeg',
        'Content-Disposition': 'inline; filename="ket-lesson.mp3"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '配音请求失败';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
