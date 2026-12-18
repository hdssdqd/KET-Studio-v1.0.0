# KET Studio 1.0.0

KET Studio is a browser-based workspace for turning KET practice questions into teacher-reviewed lesson materials.

## Included in this project

- Next.js App Router application with a warm orange teaching-workspace UI.
- Multi-file DOCX, text-based PDF, and TXT import. There is no fixed question-count cap in the interface; practical limits depend on browser memory, individual file size, and provider quotas.
- PDF text extraction attempts to preserve line order using text coordinates. Scan-only PDFs require OCR and are not supported in this build.
- Heuristic question splitting and A/B/C/D/answer/explanation parsing, followed by manual editing.
- IndexedDB local persistence for question records, teaching content, and import status. Original uploaded files and generated audio/video blobs are not persisted.
- Server-side OpenAI-compatible Chat Completions proxy with schema validation for lesson content and exactly four knowledge cards.
- OpenAI-compatible Speech API proxy. API keys remain on the server.
- PPTX generation, standalone HTML export, and ZIP export containing each completed question's PPTX, HTML, and JSON data.
- Sequential browser-side task queue, pause-after-current-item, retry by rerunning unfinished/failed questions, and per-question status.
- Browser MediaRecorder export with simple burned-in subtitles. The app also exports an estimated-timing SRT file and includes it in batch ZIPs. It attempts to include generated TTS audio when the browser supports audio capture; otherwise the video is silent. Output format is whichever supported MIME type the browser reports (MP4 or WebM); no transcoding is performed.

## Important limitations — not production-certified

- The parser is heuristic. Teachers must verify question boundaries, options, answer keys, and explanations before generation.
- AI output must be reviewed by a teacher. The server validates the response shape, not factual correctness.
- LLM and TTS calls require valid provider credentials and may incur usage charges.
- The TTS adapter follows the OpenAI-compatible `/audio/speech` request contract. Other vendors may require an adapter change.
- The browser queue runs while the page remains open. It is not a cloud worker and cannot guarantee completion after the tab/browser closes.
- IndexedDB persistence is local to the browser and device. The original source files, audio blobs, and video files are not retained for recovery.
- ZIP export and PPTX generation can use substantial memory for very large projects. No artificial question-count cap is imposed, but browser/device capacity remains a practical limit.
- Video rendering is a basic slide-based renderer. Subtitle timing is estimated from script length and estimated speaking duration, not forced-aligned to speech. Audio capture and MP4 availability vary by browser. Test on the target Windows Chrome/Edge versions before classroom use.
- The UI includes 12 structural content-completeness checks. It does not yet provide semantic answer verification or a full cross-media quality gate for subtitle/audio/video synchronization. OCR, cloud project sync, authentication, and cross-device recovery are not included.

## Requirements

- Node.js 20.9 or newer.
- A supported modern browser. Recommended: current Chrome or Edge.

## Local development

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open http://localhost:3000.

## Environment variables

- `LLM_API_KEY`: required for lesson generation.
- `LLM_BASE_URL`: defaults to `https://api.openai.com/v1`.
- `LLM_MODEL`: defaults to `gpt-4o-mini`.
- `TTS_API_KEY`: required for speech generation.
- `TTS_API_URL`: defaults to `https://api.openai.com/v1/audio/speech`.
- `TTS_MODEL`: defaults to `gpt-4o-mini-tts`.
- `TTS_VOICE`: defaults to `alloy`.

Never put API keys in client-side code or commit `.env.local`.

## Deploy to Vercel

Import the GitHub repository into Vercel, set the environment variables in Project Settings → Environment Variables, and deploy. Keep secrets out of GitHub. Confirm that the selected Vercel plan's function duration and provider API limits are suitable for your expected use.
