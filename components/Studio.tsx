'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Question, StoredProject, TeachingContent } from '@/lib/types';
import { parseQuestion, splitQuestionBlocks } from '@/lib/parser';
import { loadProject, saveProject } from '@/lib/db';
import { zipSync, strToU8 } from 'fflate';
import { getContentQualityChecks } from '@/lib/quality';

type FileRow={id?:string;name:string;size:number;status:string};
const fmt=(n:number)=>n<1024*1024?`${(n/1024).toFixed(0)} KB`:`${(n/1024/1024).toFixed(1)} MB`;
async function extractFile(file:File):Promise<string>{
  const ext=file.name.split('.').pop()?.toLowerCase();
  if(ext==='docx'){const mammoth=await import('mammoth');const result=await mammoth.extractRawText({arrayBuffer:await file.arrayBuffer()});return result.value;}
  if(ext==='pdf'){const pdfjs=await import('pdfjs-dist');pdfjs.GlobalWorkerOptions.workerSrc=`https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${(pdfjs as any).version}/pdf.worker.min.mjs`;const doc=await pdfjs.getDocument({data:await file.arrayBuffer()}).promise;let out='';for(let p=1;p<=doc.numPages;p++){const page=await doc.getPage(p);const content=await page.getTextContent();const rows:{y:number;x:number;text:string}[]=[];for(const item of content.items as any[]){if(typeof item.str!=='string'||!item.str.trim())continue;const transform=item.transform||[];rows.push({x:Number(transform[4]||0),y:Number(transform[5]||0),text:item.str.trim()});}rows.sort((a,b)=>b.y-a.y||a.x-b.x);const lines:{y:number;parts:{x:number;text:string}[]}[]=[];for(const item of rows){let line=lines.find(row=>Math.abs(row.y-item.y)<3);if(!line){line={y:item.y,parts:[]};lines.push(line);}line.parts.push({x:item.x,text:item.text});}const pageText=lines.sort((a,b)=>b.y-a.y).map(line=>line.parts.sort((a,b)=>a.x-b.x).map(part=>part.text).join(' ')).join('\n');out+=`\n\n===== PAGE ${p} =====\n${pageText}`;}return out;}
  if(ext==='txt')return file.text();
  throw new Error('暂不支持该格式，请上传 DOCX、PDF 或 TXT。');
}
function downloadBlob(blob:Blob,name:string){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);}
function subtitleCues(script:string,durationSeconds:number){const clean=script.replace(/\s+/g,' ').trim();const sentences=clean.split(/(?<=[。！？.!?])\s*/u).filter(Boolean);const chunks=sentences.flatMap(sentence=>{const chars=Array.from(sentence);const out:string[]=[];for(let i=0;i<chars.length;i+=36)out.push(chars.slice(i,i+36).join(''));return out;}).filter(Boolean);const parts=chunks.length?chunks:[clean||'KET 教学讲解'];const totalWeight=parts.reduce((sum,text)=>sum+Math.max(8,Array.from(text).length),0);let cursor=0;return parts.map(text=>{const start=cursor;cursor+=durationSeconds*Math.max(8,Array.from(text).length)/totalWeight;return {start,end:cursor,text};});}
function srtTime(seconds:number){const ms=Math.max(0,Math.round(seconds*1000));const hh=String(Math.floor(ms/3600000)).padStart(2,'0');const mm=String(Math.floor(ms%3600000/60000)).padStart(2,'0');const ss=String(Math.floor(ms%60000/1000)).padStart(2,'0');const milli=String(ms%1000).padStart(3,'0');return `${hh}:${mm}:${ss},${milli}`;}
export default function Studio(){
  const [questions,setQuestions]=useState<Question[]>([]);const [files,setFiles]=useState<FileRow[]>([]);const [hydrated,setHydrated]=useState(false);const [active,setActive]=useState('');const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');const [raw,setRaw]=useState('');const [tab,setTab]=useState<'questions'|'preview'|'tasks'>('questions');const [filter,setFilter]=useState('all');const [queueRunning,setQueueRunning]=useState(false);const [audioUrl,setAudioUrl]=useState('');const [audioForQuestion,setAudioForQuestion]=useState('');const [audioBusy,setAudioBusy]=useState(false);const [videoFormat,setVideoFormat]=useState<'mp4'|'webm'>('webm');const fileRef=useRef<HTMLInputElement>(null);const stopRef=useRef(false);
  const activeQuestion=questions.find(q=>q.id===active)||questions[0];
  const counts=useMemo(()=>({all:questions.length,ready:questions.filter(q=>q.status==='ready').length,failed:questions.filter(q=>q.status==='failed').length,queued:questions.filter(q=>q.status==='queued'||q.status==='generating').length}),[questions]);
  useEffect(()=>{loadProject().then(p=>{if(p){setQuestions((p.questions||[]).map(q=>q.status==='generating'?{...q,status:'queued'}:q));setFiles(p.files||[]);if(p.questions?.[0])setActive(p.questions[0].id);}}).catch(()=>setNotice('读取本地项目失败，当前将以空白项目启动。')).finally(()=>setHydrated(true));},[]);
  useEffect(()=>{if(!hydrated)return;const project:StoredProject={id:'main',updatedAt:Date.now(),questions,files};saveProject(project).catch(()=>setNotice('本地保存失败，请检查浏览器存储空间。'));},[questions,files,hydrated]);
  const update=(id:string,patch:Partial<Question>)=>setQuestions(prev=>prev.map(q=>q.id===id?{...q,...patch}:q));
  const importFiles=useCallback(async(list:FileList|null)=>{if(!list?.length)return;setBusy(true);setNotice('正在读取文件…');const incoming=Array.from(list);for(const f of incoming){const fileId=globalThis.crypto?.randomUUID?.()??`${Date.now()}-${Math.random()}`;setFiles(prev=>[{id:fileId,name:f.name,size:f.size,status:'解析中'},...prev]);try{const text=await extractFile(f);if(!text.trim())throw new Error('没有提取到可识别的文字。扫描版 PDF 可能需要 OCR。');const blocks=splitQuestionBlocks(text);const parsed=(blocks.length?blocks:[text]).map(b=>parseQuestion(b,f.name));setQuestions(prev=>[...prev,...parsed]);setFiles(prev=>prev.map(x=>x.id===fileId?{...x,status:`完成 · ${parsed.length} 道候选题`}:x));if(parsed[0])setActive(parsed[0].id);setNotice(`${f.name}：提取完成，发现 ${parsed.length} 个候选题。请人工核对分题结果。`);}catch(e){setFiles(prev=>prev.map(x=>x.id===fileId?{...x,status:`失败 · ${e instanceof Error?e.message:'未知错误'}`}:x));setNotice(`${f.name} 解析失败：${e instanceof Error?e.message:'未知错误'}`);}}setBusy(false);if(fileRef.current)fileRef.current.value='';},[]);
  const pasteImport=()=>{const blocks=splitQuestionBlocks(raw);if(!blocks.length)return;const qs=blocks.map(b=>parseQuestion(b,'粘贴文本'));setQuestions(p=>[...p,...qs]);setActive(qs[0].id);setRaw('');setNotice(`已导入 ${qs.length} 道候选题，请核对识别结果。`);};
  const generate=async(q:Question)=>{update(q.id,{status:'generating',error:undefined});try{const r=await fetch('/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({stem:q.stem,options:q.options,answer:q.answer,explanation:q.explanation})});const data=await r.json();if(!r.ok)throw new Error(data.error||'生成失败');update(q.id,{status:'ready',teaching:data.content as TeachingContent});}catch(e){update(q.id,{status:'failed',error:e instanceof Error?e.message:'生成失败'});}};
  const runQueue=async(items:Question[])=>{stopRef.current=false;setQueueRunning(true);for(const q of items){if(stopRef.current)break;await generate(q);}setQueueRunning(false);if(stopRef.current)setNotice('已暂停队列。当前已完成的题目和结果已保存在本地，可稍后继续。');};
  const queueAll=()=>{const pending=questions.filter(q=>q.status!=='ready');if(!pending.length)return;setQuestions(p=>p.map(q=>q.status==='ready'?q:{...q,status:'queued'}));void runQueue(pending);};
  const makeAudio=async(q:Question)=>{if(!q.teaching)return;setAudioBusy(true);setNotice('正在请求语音服务…');try{const response=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:q.teaching.script})});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'配音失败');}const blob=await response.blob();if(!blob.size)throw new Error('TTS 服务返回了空音频');if(audioUrl)URL.revokeObjectURL(audioUrl);const url=URL.createObjectURL(blob);setAudioUrl(url);setAudioForQuestion(q.id);setNotice('配音已生成，可以试听或下载。');}catch(e){setNotice(e instanceof Error?e.message:'配音失败');}finally{setAudioBusy(false);}};
  const buildPptxBlob=async(q:Question):Promise<Blob>=>{if(!q.teaching)throw new Error('该题尚未生成教学内容');const PptxGenJS=(await import('pptxgenjs')).default;const pptx=new PptxGenJS();pptx.layout='LAYOUT_WIDE';pptx.author='KET Studio';pptx.subject='KET English Teaching';pptx.theme={headFontFace:'Aptos Display',bodyFontFace:'Aptos'};const add=(title:string,body:string)=>{const slide=pptx.addSlide();slide.background={color:'FFFAF4'};slide.addText(title,{x:.65,y:.45,w:12,h:.65,fontFace:'Aptos Display',fontSize:26,bold:true,color:'9C5428'});slide.addText(body,{x:.8,y:1.45,w:11.6,h:5.2,fontFace:'Aptos',fontSize:19,color:'3B3028',breakLine:false,paraSpaceAfter:12,fit:'shrink'});slide.addText('KET Studio',{x:10.9,y:7.05,w:1.7,h:.2,fontSize:9,color:'B68C70'});};add('题目与选项',`${q.stem}\n\nA. ${q.options.A}\nB. ${q.options.B}\nC. ${q.options.C}\nD. ${q.options.D}`);add('考点讲解',q.teaching.intro+'\n\n'+q.teaching.explanation);add('选项辨析',Object.entries(q.teaching.options).map(([k,v])=>`${k}. ${v}`).join('\n\n'));add('答案揭晓',q.answer?`正确答案：${q.answer}\n\n${q.teaching.answerReveal}`:q.teaching.answerReveal);for(const card of q.teaching.cards)add(card.title,card.content);const data=await pptx.write({outputType:'blob'} as any);return data instanceof Blob?data:new Blob([data as unknown as BlobPart],{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});};
  const makePptx=async(q:Question)=>{try{const blob=await buildPptxBlob(q);downloadBlob(blob,`KET-${q.id.slice(0,6)}.pptx`);}catch(e){setNotice(e instanceof Error?e.message:'PPTX 生成失败');}};
  const buildHtml=(q:Question)=>{if(!q.teaching)throw new Error('该题尚未生成教学内容');const esc=(s:string)=>s.replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]!));return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>KET Lesson</title><style>body{font:20px/1.7 Arial,sans-serif;background:#fffaf4;color:#3b3028;max-width:900px;margin:50px auto;padding:24px}h1,h2{color:#9c5428}.card{background:white;border:1px solid #f0d9c5;border-radius:16px;padding:22px;margin:18px 0}</style><h1>KET 教学讲解</h1><section class="card"><h2>题目</h2><p>${esc(q.stem)}</p><p>${Object.entries(q.options).map(([k,v])=>`${k}. ${esc(v)}`).join('<br>')}</p></section><section class="card"><h2>讲解</h2><p>${esc(q.teaching.intro)}</p><p>${esc(q.teaching.explanation)}</p></section><section class="card"><h2>选项辨析</h2><p>${Object.entries(q.teaching.options).map(([k,v])=>`${k}. ${esc(v)}`).join('<br>')}</p></section><section class="card"><h2>答案揭晓</h2><p>${esc(q.teaching.answerReveal)}</p></section>${q.teaching.cards.map(card=>`<section class="card"><h2>${esc(card.title)}</h2><p>${esc(card.content)}</p></section>`).join('')}</html>`;};
  const makeHtml=(q:Question)=>{try{downloadBlob(new Blob([buildHtml(q)],{type:'text/html;charset=utf-8'}),`KET-${q.id.slice(0,6)}.html`);}catch(e){setNotice(e instanceof Error?e.message:'HTML 生成失败');}};
  const exportBatch=async()=>{const ready=questions.filter(q=>q.teaching);if(!ready.length){setNotice('目前没有已完成的教学内容可供打包。');return;}setNotice(`正在打包 ${ready.length} 道题的成品…`);try{const files:Record<string,Uint8Array>={};for(let i=0;i<ready.length;i++){const q=ready[i];const folder=`question-${String(i+1).padStart(3,'0')}-${q.id.slice(0,6)}`;files[`${folder}/lesson.html`]=strToU8(buildHtml(q));files[`${folder}/question.json`]=strToU8(JSON.stringify(q,null,2));files[`${folder}/subtitles.srt`]=strToU8('\uFEFF'+makeSrt(q));files[`${folder}/lesson.pptx`]=new Uint8Array(await (await buildPptxBlob(q)).arrayBuffer());}files['README.txt']=strToU8('KET Studio 批量导出\n每道题文件夹包含 HTML、PPTX、SRT 字幕和 question.json。\n请教师在课堂使用前核对题目答案与 AI 生成内容。');const zipped=zipSync(files,{level:3});downloadBlob(new Blob([zipped as unknown as BlobPart],{type:'application/zip'}),`KET-Studio-${new Date().toISOString().slice(0,10)}.zip`);setNotice(`已打包 ${ready.length} 道题。请检查下载的 ZIP 文件。`);}catch(e){setNotice(`批量打包失败：${e instanceof Error?e.message:'未知错误'}`);}};
  const makeSrt=(q:Question)=>{if(!q.teaching)throw new Error('该题尚未生成教学内容');const duration=Math.max(20,q.teaching.estimatedSeconds||60);const cues=subtitleCues(q.teaching.script,duration);return cues.map((cue,index)=>`${index+1}\n${srtTime(cue.start)} --> ${srtTime(cue.end)}\n${cue.text}`).join('\n\n');};
  const downloadSrt=(q:Question)=>{try{downloadBlob(new Blob([`\uFEFF${makeSrt(q)}`],{type:'text/plain;charset=utf-8'}),`KET-${q.id.slice(0,6)}.srt`);setNotice('字幕文件已生成。字幕时间按讲解稿长度估算，建议试听后微调。');}catch(e){setNotice(e instanceof Error?e.message:'字幕生成失败');}};
  const makeVideo=async(q:Question)=>{
    if(!q.teaching)return;
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;
    const ctx=canvas.getContext('2d');
    if(!ctx){setNotice('无法创建视频画布。');return;}
    if(!('MediaRecorder'in window)||!canvas.captureStream){setNotice('当前浏览器不支持视频录制，请使用最新版 Chrome 或 Edge。');return;}
    const mime=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(type=>MediaRecorder.isTypeSupported(type));
    if(!mime){setNotice('当前浏览器没有可用的视频编码格式。');return;}
    const slides=[{title:'题目',body:`${q.stem}\n\nA. ${q.options.A}\nB. ${q.options.B}\nC. ${q.options.C}\nD. ${q.options.D}`},{title:'考点导入',body:q.teaching.intro},{title:'核心讲解',body:q.teaching.explanation},...(['A','B','C','D'] as const).map(key=>({title:`选项 ${key} 辨析`,body:q.teaching!.options[key]})),{title:'答案揭晓',body:`${q.answer?`正确答案：${q.answer}\n`:''}${q.teaching.answerReveal}`},...q.teaching.cards.map(card=>({title:card.title,body:card.content}))];
    const pages=slides.flatMap(slide=>{ctx.font='30px Arial';const lines:string[]=[];let line='';for(const char of slide.body){if(ctx.measureText(line+char).width>1080){lines.push(line);line=char;}else line+=char;}if(line)lines.push(line);const chunks:string[]=[];for(let i=0;i<Math.max(1,lines.length);i+=7)chunks.push(lines.slice(i,i+7).join('\n'));return chunks.map((body,index)=>({title:index?`${slide.title}（续）`:slide.title,body}));});
    let hasAudio=false;let audioDuration=0;
    let audioContext:AudioContext|undefined;
    let audioSource:AudioBufferSourceNode|undefined;
    let audioBuffer:AudioBuffer|undefined;
    try{
      setNotice('正在自动生成配音，请稍候…');
      // Resume the context directly from the user's Generate Video gesture.
      audioContext=new AudioContext();
      await audioContext.resume();
      const ttsResponse=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:q.teaching.script})});
      if(!ttsResponse.ok){
        const data=await ttsResponse.json().catch(()=>({}));
        throw new Error(data.error||'配音服务暂时不可用');
      }
      const audioData=await ttsResponse.arrayBuffer();
      if(!audioData.byteLength)throw new Error('配音服务返回了空音频');
      audioBuffer=await audioContext.decodeAudioData(audioData);
      if(!Number.isFinite(audioBuffer.duration)||audioBuffer.duration<=0)throw new Error('配音音频无法解码或时长无效');
      audioDuration=audioBuffer.duration;
    }catch(error){
      if(audioContext)await audioContext.close().catch(()=>{});
      setNotice(`自动生成配音失败，视频未开始录制：${error instanceof Error?error.message:'未知错误'}。请稍后重试。`);
      return;
    }
    const stream=canvas.captureStream(25);
    if(audioContext&&audioBuffer){
      const destination=audioContext.createMediaStreamDestination();
      audioSource=audioContext.createBufferSource();
      audioSource.buffer=audioBuffer;
      audioSource.connect(destination);
      const tracks=destination.stream.getAudioTracks();
      tracks.forEach(track=>stream.addTrack(track));
      hasAudio=tracks.some(track=>track.readyState==='live');
      if(!hasAudio){
        stream.getTracks().forEach(track=>track.stop());
        audioSource.disconnect();
        await audioContext.close().catch(()=>{});
        setNotice('无法创建视频配音音轨，视频未开始录制。请使用最新版 Chrome 或 Edge 重试。');
        return;
      }
    }
    let recorder:MediaRecorder;try{recorder=new MediaRecorder(stream,{mimeType:mime});}catch{stream.getTracks().forEach(track=>track.stop());setNotice('浏览器无法创建视频编码器，请更新 Chrome/Edge 或改用支持的 WebM 格式。');return;}const chunks:BlobPart[]=[];
    recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
    recorder.onstop=async()=>{
      const webmBlob=new Blob(chunks,{type:mime});
      stream.getTracks().forEach(track=>track.stop());
      audioSource?.disconnect();
      if(audioContext)await audioContext.close().catch(()=>{});
      if(videoFormat==='webm'){
        downloadBlob(webmBlob,`KET-${q.id.slice(0,6)}.webm`);
        setNotice('WebM 视频已生成。字幕已烧录到画面；建议检查成片与配音同步情况。');
        return;
      }
      setNotice('正在将视频转换为 MP4（H.264），首次使用需要下载转码组件，请保持页面打开…');
      try{
        const [{FFmpeg},{toBlobURL}]=await Promise.all([import('@ffmpeg/ffmpeg'),import('@ffmpeg/util')]);
        const ffmpeg=new FFmpeg();
        const baseURL='https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd';
        await ffmpeg.load({
          coreURL:await toBlobURL(`${baseURL}/ffmpeg-core.js`,'text/javascript'),
          wasmURL:await toBlobURL(`${baseURL}/ffmpeg-core.wasm`,'application/wasm')
        });
        await ffmpeg.writeFile('input.webm',new Uint8Array(await webmBlob.arrayBuffer()));
        const hasAudioTrack=webmBlob.size>0&&hasAudio;
        const args=['-i','input.webm','-c:v','libx264','-preset','ultrafast','-crf','23','-pix_fmt','yuv420p'];
        if(hasAudioTrack)args.push('-c:a','aac','-b:a','128k');else args.push('-an');
        args.push('-movflags','+faststart','output.mp4');
        await ffmpeg.exec(args);
        const output=await ffmpeg.readFile('output.mp4');
        if(typeof output==='string'||!output.length)throw new Error('转码没有生成有效 MP4 文件');
        downloadBlob(new Blob([output as BlobPart],{type:'video/mp4'}),`KET-${q.id.slice(0,6)}.mp4`);
        await ffmpeg.deleteFile('input.webm').catch(()=>{});
        await ffmpeg.deleteFile('output.mp4').catch(()=>{});
        ffmpeg.terminate();
        setNotice('MP4 视频已生成（H.264）。建议使用 Windows 播放器检查画面、声音和字幕。');
      }catch(error){
        setNotice(`MP4 转码失败，没有下载错误格式的文件。请重试 MP4，或将格式切换为 WebM。原因：${error instanceof Error?error.message:'未知错误'}`);
      }
    };
    const draw=(slide:{title:string;body:string},caption:string)=>{
      ctx.fillStyle='#fffaf4';ctx.fillRect(0,0,1280,720);
      ctx.fillStyle='#9c5428';ctx.font='bold 42px Arial';ctx.fillText('KET Studio · 教学讲解',72,88);
      ctx.fillStyle='#d8b59a';ctx.fillRect(72,120,1136,3);
      ctx.fillStyle='#9c5428';ctx.font='bold 38px Arial';ctx.fillText(slide.title.slice(0,32),82,190);
      ctx.fillStyle='#3b3028';ctx.font='30px Arial';const lines:string[]=[];let line='';for(const char of slide.body){if(ctx.measureText(line+char).width>1080){lines.push(line);line=char;}else line+=char;}if(line)lines.push(line);lines.slice(0,7).forEach((row,index)=>ctx.fillText(row,84,260+index*54));
      if(caption){ctx.fillStyle='rgba(45,35,28,.88)';ctx.fillRect(56,590,1168,76);ctx.fillStyle='#ffffff';ctx.font='bold 25px Arial';const capLines:string[]=[];let capLine='';for(const char of caption){if(ctx.measureText(capLine+char).width>1100){capLines.push(capLine);capLine=char;}else capLine+=char;}if(capLine)capLines.push(capLine);capLines.slice(0,2).forEach((row,index)=>ctx.fillText(row,84,622+index*30));}
      ctx.fillStyle='#b68c70';ctx.font='18px Arial';ctx.fillText('KET Studio',1080,700);
    };
    setNotice((videoFormat==='mp4'?'配音已就绪，正在录制并转码为 MP4… ':'配音已就绪，正在生成 WebM… ')+'配音和字幕均会自动合入视频，请保持页面打开。');
    recorder.start(500);
    const totalSeconds=Math.max(audioDuration,q.teaching.estimatedSeconds||0,pages.length*2.6)+0.5;
    const cues=subtitleCues(q.teaching.script,totalSeconds);
    // Feed speech into the recorded media stream only; do not play it through the speakers.
    audioSource?.start(0);
    const started=performance.now();
    while(performance.now()-started<totalSeconds*1000){const elapsed=(performance.now()-started)/1000;const pageIndex=Math.min(pages.length-1,Math.floor(elapsed/(totalSeconds/pages.length)));const cue=cues.find(item=>elapsed>=item.start&&elapsed<item.end);draw(pages[pageIndex],cue?.text||'');await new Promise(resolve=>setTimeout(resolve,100));}
    if(recorder.state!=='inactive')recorder.stop();
  };
  const visible=questions.filter(q=>filter==='all'||(filter==='ready'?q.status==='ready':filter==='failed'?q.status==='failed':q.status!=='ready'));
  return <main className="shell"><aside className="sidebar"><div className="brand"><div className="brand-mark">K</div><div><b>KET Studio</b><small>TEACHING WORKSPACE</small></div></div><div className="side-label">工作空间</div><button className="nav active">▦　制作工作台</button><button className="nav" onClick={()=>setTab('tasks')}>◷　任务队列 <span>{counts.queued}</span></button><div className="side-bottom"><div className="help-card"><b>制作小贴士</b><p>先校对题目和答案，再生成教学内容，能显著降低 AI 讲解错误。</p></div><small> KET Studio v1.0 · Preview</small></div></aside>
  <section className="main"><header className="topbar"><div><div className="eyebrow">ENGLISH TEACHING VIDEO MAKER</div><h1>制作工作台</h1></div><div className="top-actions"><span className="local-pill">● 本地项目自动保存</span><button className="btn primary" onClick={()=>fileRef.current?.click()} disabled={busy}>＋ 导入文件</button><input ref={fileRef} type="file" accept=".docx,.pdf,.txt" multiple hidden onChange={e=>importFiles(e.target.files)}/></div></header>
  <div className="welcome"><div><div className="eyebrow">WELCOME BACK</div><h2>把题目变成一堂好课。</h2><p>上传 KET 练习材料，整理题目，再生成教学讲解与课件。</p></div><div className="welcome-icon">✦</div></div>
  <div className="stats"><div><small>题目总数</small><strong>{counts.all}</strong></div><div><small>已完成</small><strong>{counts.ready}</strong></div><div><small>排队中</small><strong>{counts.queued}</strong></div><div><small>失败待处理</small><strong>{counts.failed}</strong></div></div>
  {notice&&<div className="notice" role="status">{notice}<button onClick={()=>setNotice('')}>×</button></div>}
  <div className="tabs"><button className={tab==='questions'?'selected':''} onClick={()=>setTab('questions')}>题目管理</button><button className={tab==='preview'?'selected':''} onClick={()=>setTab('preview')}>教学预览</button><button className={tab==='tasks'?'selected':''} onClick={()=>setTab('tasks')}>任务与文件</button></div>
  {tab==='questions'&&<div className="workspace"><section className="panel list-panel"><div className="panel-head"><div><h3>题目列表</h3><small>{questions.length} 道候选题</small></div><button className="icon-btn" onClick={()=>{const q=parseQuestion('','手动创建');setQuestions(p=>[...p,q]);setActive(q.id)}}>＋</button></div><div className="filter-row">{[['all','全部'],['ready','已完成'],['pending','待制作'],['failed','失败']].map(([k,v])=><button key={k} className={filter===k?'filter active-filter':'filter'} onClick={()=>setFilter(k)}>{v}</button>)}</div><div className="question-list">{visible.map((q,i)=><button key={q.id} className={`question-item ${activeQuestion?.id===q.id?'current':''}`} onClick={()=>setActive(q.id)}><span className="q-num">{i+1}</span><span className="q-copy"><b>{q.stem||'待填写题干'}</b><small>{q.source}</small></span><span className={`status ${q.status}`}>{q.status==='ready'?'完成':q.status==='failed'?'失败':q.status==='generating'?'生成中':q.status==='queued'?'排队':'草稿'}</span></button>)}{!visible.length&&<div className="empty">还没有题目。上传文件或粘贴题目开始制作。</div>}</div><div className="paste-box"><b>快速粘贴题目</b><textarea value={raw} onChange={e=>setRaw(e.target.value)} placeholder={'粘贴题目文本，例如：\n1. What time is it?\nA. ...\nB. ...\nC. ...\nD. ...\n答案：B'} rows={5}/><button className="btn secondary full" onClick={pasteImport} disabled={!raw.trim()}>识别并导入文本</button></div></section>
  <section className="panel editor-panel">{activeQuestion?<><div className="panel-head"><div><h3>题目校对</h3><small>请检查自动识别的题干、选项和答案</small></div><button className="text-btn danger" onClick={()=>{setQuestions(p=>p.filter(q=>q.id!==activeQuestion.id));setActive(questions.find(q=>q.id!==activeQuestion.id)?.id||'')}}>删除题目</button></div><label>题干<textarea rows={3} value={activeQuestion.stem} onChange={e=>update(activeQuestion.id,{stem:e.target.value})}/></label><div className="option-grid">{(['A','B','C','D'] as const).map(k=><label key={k}><span className="option-label">{k}</span><input value={activeQuestion.options[k]} onChange={e=>update(activeQuestion.id,{options:{...activeQuestion.options,[k]:e.target.value}})} placeholder={`选项 ${k}`}/></label>)}</div><div className="two-col"><label>正确答案<select value={activeQuestion.answer} onChange={e=>update(activeQuestion.id,{answer:e.target.value})}><option value="">未确认</option>{['A','B','C','D'].map(k=><option key={k}>{k}</option>)}</select></label><label>题型<input value={activeQuestion.questionType} onChange={e=>update(activeQuestion.id,{questionType:e.target.value})}/></label></div><label>已有解析<textarea rows={3} value={activeQuestion.explanation} onChange={e=>update(activeQuestion.id,{explanation:e.target.value})} placeholder="可填写教材解析或教师备注"/></label><details><summary>查看原始提取文本</summary><pre className="raw-text">{activeQuestion.rawText}</pre></details><div className="editor-actions"><button className="btn secondary" onClick={()=>update(activeQuestion.id,{status:'queued'})}>加入队列</button><button className="btn primary" onClick={()=>generate(activeQuestion)} disabled={!activeQuestion.stem.trim()||activeQuestion.status==='generating'}>✦ 生成教学内容</button></div>{activeQuestion.error&&<div className="error-box">{activeQuestion.error}</div>}</>:<div className="empty large">选择一道题，或导入新的练习材料。</div>}</section></div>}
  {tab==='preview'&&<section className="panel preview-panel">{activeQuestion?.teaching?<><div className="panel-head"><div><h3>教学内容预览</h3><small>生成结果可继续用于课件、HTML 和视频导出</small></div><div className="inline-actions"><button className="btn secondary" onClick={()=>makePptx(activeQuestion)}>下载 PPTX</button><button className="btn secondary" onClick={()=>makeHtml(activeQuestion)}>下载 HTML</button><button className="btn secondary" onClick={()=>makeAudio(activeQuestion)} disabled={audioBusy}>{audioBusy?'试听音频生成中…':'单独生成试听'}</button><button className="btn secondary" onClick={()=>downloadSrt(activeQuestion)}>下载字幕</button><label className="video-format-control"><span>视频导出格式</span><select value={videoFormat} onChange={e=>setVideoFormat(e.target.value as 'mp4'|'webm')}><option value="webm">WebM（快速）</option><option value="mp4">MP4（H.264 转码）</option></select></label><button className="btn primary" onClick={()=>makeVideo(activeQuestion)}>生成视频</button></div></div><h2>{activeQuestion.teaching.intro}</h2><p>{activeQuestion.teaching.explanation}</p><h3>选项辨析</h3>{Object.entries(activeQuestion.teaching.options).map(([k,v])=><p key={k}><b>{k}.</b> {v}</p>)}<h3>答案揭晓</h3><p>{activeQuestion.teaching.answerReveal}</p><div className="card-grid">{activeQuestion.teaching.cards.map((c,i)=><article className="knowledge-card" key={i}><small>{c.kind}</small><h3>{c.title}</h3><p>{c.content}</p></article>)}</div><h3>完整讲解稿</h3><div className="script-box">{activeQuestion.teaching.script}</div><details className="quality-report"><summary>教学内容结构检查（12 项）</summary><ul>{getContentQualityChecks(activeQuestion).map((check,index)=><li key={index}><span className={check.passed?'check-pass':'check-fail'}>{check.passed?'✓':'!'}</span><span><b>{check.label}</b><small>{check.detail}</small></span></li>)}</ul><p>此报告只检查内容完整性，不代表答案、语法或教学解释已通过事实核验，请教师对照教材复核。</p></details>{audioUrl&&audioForQuestion===activeQuestion.id&&<div className="audio-preview"><h3>配音试听</h3><audio controls src={audioUrl}/><a href={audioUrl} download={`KET-${activeQuestion.id.slice(0,6)}.mp3`}>下载 MP3</a></div>}</>:<div className="empty large">请先选择题目并生成教学内容。</div>}</section>}
  {tab==='tasks'&&<div className="task-layout"><section className="panel"><div className="panel-head"><div><h3>任务队列</h3><small>任务保存在当前浏览器 IndexedDB 中</small></div><div className="inline-actions"><button className="btn secondary" onClick={()=>{stopRef.current=true;setNotice('已请求暂停：当前正在处理的题目完成后停止。')}} disabled={!queueRunning}>暂停</button><button className="btn secondary" onClick={exportBatch} disabled={!counts.ready}>打包已完成成品</button><button className="btn primary" onClick={queueAll} disabled={queueRunning||!questions.some(q=>q.status!=='ready')}>开始批量制作</button></div></div><div className="progress-track"><div style={{width:`${counts.all?counts.ready/counts.all*100:0}%`}}/></div><p className="muted">已完成 {counts.ready} / {counts.all} · 失败 {counts.failed} · 排队/处理中 {counts.queued}</p>{questions.map(q=><div className="task-row" key={q.id}><div><b>{q.stem||'未命名题目'}</b><small>{q.status==='ready'?'已完成':q.status==='failed'?`失败：${q.error||''}`:q.status==='generating'?'生成中':q.status==='queued'?'等待处理':'尚未加入队列'}</small></div><button className="text-btn" onClick={()=>{setActive(q.id);setTab('questions')}}>查看</button></div>)}</section><section className="panel"><div className="panel-head"><div><h3>导入文件</h3><small>当前会话的文件处理记录</small></div></div>{files.map((f,i)=><div className="file-row" key={`${f.name}-${i}`}><span className="file-icon">▤</span><div><b>{f.name}</b><small>{fmt(f.size)} · {f.status}</small></div></div>)}{!files.length&&<div className="empty">尚未导入文件。</div>}<p className="hint">支持 DOCX、文字型 PDF 和 TXT。扫描版 PDF 暂不含 OCR。</p></section></div>}
  <footer> KET Studio · 教学内容由 AI 辅助生成，请教师核对答案与讲解准确性。</footer></section></main>
}
