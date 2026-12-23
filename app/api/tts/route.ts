import { NextResponse } from 'next/server';
import { z } from 'zod';
import { EdgeTTS } from 'node-edge-tts';

export const runtime = 'nodejs';
export const maxDuration = 60;

const schema = z.object({
  text: z.string().trim().min(1).max(20_000),
  voice: z.string().trim().min(1).max(100).optional(),
});

/**
 * Generate speech with Microsoft Edge's online TTS service.
 * No API key or paid speech-provider account is required.
 */
export async function POST(req: Request) {
  try {
    const input = schema.parse(await req.json());
    const voice = input.voice || 'zh-CN-XiaoyiNeural';
    const lang = voice.split('-').slice(0, 2).join('-') || 'zh-CN';
    const tts = new EdgeTTS({
      voice,
      lang,
      outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
      rate: '+0%',
      timeout: 55_000,
    });

    const chunks: Buffer[] = [];
    for await (const chunk of tts.streamAudio(input.text)) {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    }

    if (!chunks.length) {
      return NextResponse.json({ error: 'Edge TTS 没有返回音频数据，请稍后重试。' }, { status: 502 });
    }

    const audio = Buffer.concat(chunks);
    return new Response(new Uint8Array(audio), {
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Disposition': 'inline; filename="ket-lesson.mp3"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('[TTS] Edge TTS 配音失败:', error);
    const message = error instanceof Error ? error.message : 'Edge TTS 配音失败';
    return NextResponse.json({ error: `Edge TTS 配音失败：${message}` }, { status: 502 });
  }
}
