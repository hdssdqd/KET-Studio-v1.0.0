# KET Studio 1.0.0 — 部署与验收

## 1. GitHub 上传

1. 在 GitHub 新建一个空的 Private Repository，例如 `ket-studio`。
2. 解压本项目 ZIP。
3. 将 `ket-studio-v1` 文件夹内的所有文件和文件夹上传到仓库根目录（不要再套一层目录）。
4. 确认 `.env.local`、任何 API Key 或 Token 均未上传。

## 2. Vercel 部署

1. 在 Vercel 中 Import 这个 GitHub Repository。
2. Framework Preset 选择 Next.js，Build Command 使用 `npm run build`。
3. 在 Project Settings → Environment Variables 配置：
   - `LLM_API_KEY`：LLM 服务密钥
   - `LLM_BASE_URL`：OpenAI-compatible API 根地址，默认 `https://api.openai.com/v1`
   - `LLM_MODEL`：模型名称，默认 `gpt-4o-mini`
   - `TTS_API_KEY`：TTS 服务密钥
   - `TTS_API_URL`：OpenAI-compatible Speech API 地址
   - `TTS_MODEL`：语音模型，默认 `gpt-4o-mini-tts`
   - `TTS_VOICE`：声音名称，默认 `alloy`
4. 保存变量并重新部署。

不要把密钥写入前端文件、GitHub 或聊天消息。若使用其他厂商，需确认其 API 与 OpenAI-compatible Chat Completions / Speech 请求格式兼容。

## 3. 部署后验收顺序

- 打开网页，确认工作台加载正常。
- 导入一个 DOCX，确认段落和题目提取结果。
- 导入一个文字型 PDF，确认题目顺序、选项和分页内容。
- 导入扫描版 PDF，确认系统显示需要 OCR 的提示，而不是伪称识别成功。
- 检查并手动修正题干、选项、答案和解析。
- 配置 LLM Key 后生成教学内容，核对答案是否延迟揭晓、A/B/C/D 是否逐项辨析、四张知识卡是否齐全。
- 配置 TTS Key 后生成配音并试听。
- 导出 PPTX、HTML、SRT 字幕和批量 ZIP（ZIP 内每题含 HTML、PPTX、SRT、JSON）。
- 在目标 Windows Chrome 和 Edge 上测试视频录制，确认实际格式、声音和播放情况。
- 关闭并重新打开网页，确认题目与已生成教学内容从当前浏览器 IndexedDB 恢复。

## 4. 已知限制

- 本交付包在当前生成环境完成了源文件语法转译、题目解析样例测试和 12 项结构检查样例测试；由于当前环境无法连接 npm registry，未能完成依赖安装和 Next.js production build。
- 首次在 Vercel 构建前会安装依赖；若构建失败，先查看 Vercel Build Logs，不要直接修改版本号或删除配置。
- Vercel Functions 的最长执行时间受部署计划限制；若 LLM/TTS 请求超过计划时限，需要调整部署计划或采用异步任务架构。
- 视频导出为浏览器端基础幻灯片视频，字幕会烧录进画面；SRT 与视频字幕时间按讲解稿长度估算，并非语音强制对齐。是否带音频及 MP4/WebM 格式取决于浏览器能力；没有跨浏览器转码。
- IndexedDB 仅保存在当前浏览器和设备。浏览器数据清理、换设备或无痕模式可能导致本地项目丢失。
