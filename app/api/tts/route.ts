import { NextResponse } from 'next/server';
import { z } from 'zod';
import { EdgeTTS } from 'node-edge-tts';

export const runtime = 'nodejs';
export const maxDuration = 60;

const schema = z.object({
  text: z.string().trim().min(1).max(20_000),
  voice: z.string().trim().min(1).max(100).optional(),
});

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000];
const RATE_LIMIT_GAP_MS = 3_500;
const RATE_LIMIT_COOLDOWN_MS = 60_000;

// Serialize TTS work within this server process so simultaneous users do not
// create a burst of Edge TTS WebSocket handshakes.
let ttsQueue: Promise<void> = Promise.resolve();
let rateLimitModeUntil = 0;
let lastTtsStartedAt = 0;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimitError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /(?:unexpected server response|handshake rejected).*\\b429\\b/i.test(message)
    || /\\b429\\b/.test(message);
}

async function generateAudio(text: string, voice: string, lang: string) {
  const chunks: Buffer[] = [];

  const tts = new EdgeTTS({
    voice,
    lang,
    outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
    rate: '+0%',
    timeout: 55_000,
  });

  for await (const chunk of tts.streamAudio(text)) {
    if (Buffer.isBuffer(chunk)) chunks.push(chunk);
  }

  if (!chunks.length) {
    throw new Error('Edge TTS 没有返回音频数据，请稍后重试。');
  }

  return Buffer.concat(chunks);
}

function enqueueTts<T>(work: () => Promise<T>): Promise<T> {
  const result = ttsQueue.then(work, work);
  ttsQueue = result.then(() => undefined, () => undefined);
  return result;
}

/**
 * Generate speech with Microsoft Edge's online TTS service.
 * Requests are serialized per server process. If Edge TTS returns HTTP 429,
 * back off and retry; after the first 429, pace subsequent requests for a
 * short cooldown period instead of slowing every request from the start.
 */
export async function POST(req: Request) {
  try {
    const input = schema.parse(await req.json());
    const voice = input.voice || 'zh-CN-XiaoyiNeural';
    const lang = voice.split('-').slice(0, 2).join('-') || 'zh-CN';

    const audio = await enqueueTts(async () => {
      for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
        if (Date.now() < rateLimitModeUntil && lastTtsStartedAt > 0) {
          const waitMs = lastTtsStartedAt + RATE_LIMIT_GAP_MS - Date.now();
          if (waitMs > 0) await sleep(waitMs);
        }

        lastTtsStartedAt = Date.now();

        try {
          const result = await generateAudio(input.text, voice, lang);
          if (Date.now() < rateLimitModeUntil) {
            // Keep the adaptive pacing active while a batch is being generated.
            rateLimitModeUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          }
          return result;
        } catch (error) {
          const retryDelay = RETRY_DELAYS_MS[attempt];
          if (!isRateLimitError(error) || retryDelay === undefined) {
            throw error;
          }

          rateLimitModeUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
          console.warn(
            `[TTS] Edge TTS returned 429; retrying in ${retryDelay / 1000}s (attempt ${attempt + 1}/3).`,
          );
          await sleep(retryDelay);
        }
      }

      throw new Error('Edge TTS 请求过于频繁，自动重试后仍未恢复，请稍后再试。');
    });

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
