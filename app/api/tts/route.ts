import { NextResponse } from 'next/server';
import { z } from 'zod';
import * as tencentcloud from 'tencentcloud-sdk-nodejs-tts';

export const runtime = 'nodejs';
export const maxDuration = 60;

const schema = z.object({
  text: z.string().trim().min(1).max(20_000),
  voice: z.string().trim().min(1).max(100).optional(),
});

// 精品音色智付：普通话女声，适合当前中英混合的中文讲解段落。
const DEFAULT_VOICE_TYPE = 101055;
const MAX_CHUNK_LENGTH = 140;

type WavParts = { format: Buffer; data: Buffer };

function splitText(text: string): string[] {
  const chars = Array.from(text.trim());
  const chunks: string[] = [];
  let start = 0;

  while (start < chars.length) {
    let end = Math.min(start + MAX_CHUNK_LENGTH, chars.length);

    if (end < chars.length) {
      const minBreak = start + Math.floor(MAX_CHUNK_LENGTH * 0.55);
      let breakAt = -1;

      for (let i = end - 1; i >= minBreak; i -= 1) {
        if (/[，。！？；：、,.!?;:\\s]/u.test(chars[i])) {
          breakAt = i + 1;
          break;
        }
      }

      if (breakAt > start) end = breakAt;
    }

    const chunk = chars.slice(start, end).join('').trim();
    if (chunk) chunks.push(chunk);
    start = end;
  }

  return chunks;
}

function readWav(buffer: Buffer): WavParts {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('腾讯云返回的音频不是有效 WAV 文件。');
  }

  let offset = 12;
  let format: Buffer | undefined;
  let data: Buffer | undefined;

  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;

    if (chunkEnd > buffer.length) break;
    if (chunkId === 'fmt ') format = buffer.subarray(chunkStart, chunkEnd);
    if (chunkId === 'data') data = buffer.subarray(chunkStart, chunkEnd);

    offset = chunkEnd + (chunkSize % 2);
  }

  if (!format || !data) {
    throw new Error('腾讯云返回的 WAV 音频缺少必要的数据块。');
  }

  return { format, data };
}

function combineWav(buffers: Buffer[]): Buffer {
  const parts = buffers.map(readWav);
  const format = parts[0].format;
  const formatBytes = Buffer.concat(parts.map((part) => part.format));
  if (parts.some((part) => !part.format.equals(format))) {
    throw new Error('腾讯云分段音频格式不一致，无法合并。');
  }

  const audioData = Buffer.concat(parts.map((part) => part.data));
  const output = Buffer.alloc(12 + 8 + format.length + 8 + audioData.length);
  let offset = 0;

  output.write('RIFF', offset); offset += 4;
  output.writeUInt32LE(output.length - 8, offset); offset += 4;
  output.write('WAVE', offset); offset += 4;
  output.write('fmt ', offset); offset += 4;
  output.writeUInt32LE(format.length, offset); offset += 4;
  format.copy(output, offset); offset += format.length;
  output.write('data', offset); offset += 4;
  output.writeUInt32LE(audioData.length, offset); offset += 4;
  audioData.copy(output, offset);

  return output;
}

function getTtsClient() {
  const secretId = process.env.TENCENTCLOUD_SECRET_ID;
  const secretKey = process.env.TENCENTCLOUD_SECRET_KEY;

  if (!secretId || !secretKey) {
    throw new Error('缺少腾讯云 TTS 密钥配置，请检查 CloudBase 环境变量。');
  }

  const TtsClient = tencentcloud.tts.v20190823.Client;
  return new TtsClient({
    credential: { secretId, secretKey },
    region: process.env.TENCENTCLOUD_REGION || 'ap-shanghai',
    profile: {
      httpProfile: {
        endpoint: 'tts.tencentcloudapi.com',
        reqTimeout: 30,
      },
    },
  });
}

export async function POST(req: Request) {
  try {
    const input = schema.parse(await req.json());
    const voiceType = input.voice ? Number(input.voice) : DEFAULT_VOICE_TYPE;

    if (!Number.isInteger(voiceType) || voiceType <= 0) {
      return NextResponse.json({ error: '音色 ID 无效。' }, { status: 400 });
    }

    const client = getTtsClient();
    const textChunks = splitText(input.text);
    const audioChunks: Buffer[] = [];

    for (const text of textChunks) {
      const result = await client.TextToVoice({
        Text: text,
        SessionId: crypto.randomUUID(),
        VoiceType: voiceType,
        PrimaryLanguage: 1,
        SampleRate: 16000,
        Codec: 'wav',
        Speed: 0,
        Volume: 0,
      });

      if (!result.Audio) {
        throw new Error('腾讯云 TTS 没有返回音频数据。');
      }

      audioChunks.push(Buffer.from(result.Audio, 'base64'));
    }

    const audio = audioChunks.length === 1 ? audioChunks[0] : combineWav(audioChunks);

    return new Response(new Uint8Array(audio), {
      headers: {
        'Content-Type': 'audio/wav',
        'Content-Disposition': 'inline; filename="ket-lesson.wav"',
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    console.error('[TTS] 腾讯云语音合成失败:', error);
    const message = error instanceof Error ? error.message : '腾讯云 TTS 请求失败';
    return NextResponse.json({ error: `腾讯云 TTS 配音失败：${message}` }, { status: 502 });
  }
}
