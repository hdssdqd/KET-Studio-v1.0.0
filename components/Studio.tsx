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
export default function Studio(){
  const [questions,setQuestions]=useState<Question[]>([]);const [files,setFiles]=useState<FileRow[]>([]);const [hydrated,setHydrated]=useState(false);const [active,setActive]=useState('');const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');const [raw,setRaw]=useState('');const [tab,setTab]=useState<'questions'|'preview'|'tasks'>('questions');const [filter,setFilter]=useState('all');const [queueRunning,setQueueRunning]=useState(false);const [audioUrl,setAudioUrl]=useState('');const [audioForQuestion,setAudioForQuestion]=useState('');const [audioBusy,setAudioBusy]=useState(false);const [videoFormat,setVideoFormat]=useState<'mp4'|'webm'>('webm');const fileRef=useRef<HTMLInputElement>(null);const stopRef=useRef(false);
  const activeQuestion=questions.find(q=>q.id===active)||questions[0];
  const previewQuestion=activeQuestion?.teaching?activeQuestion:questions.find(q=>q.teaching);
  const counts=useMemo(()=>({all:questions.length,ready:questions.filter(q=>q.status==='ready').length,failed:questions.filter(q=>q.status==='failed').length,queued:questions.filter(q=>q.status==='queued'||q.status==='generating').length}),[questions]);
  useEffect(()=>{loadProject().then(p=>{if(p){setQuestions((p.questions||[]).map(q=>q.status==='generating'?{...q,status:'queued'}:q));setFiles(p.files||[]);if(p.questions?.[0])setActive(p.questions[0].id);}}).catch(()=>setNotice('读取本地项目失败，当前将以空白项目启动。')).finally(()=>setHydrated(true));},[]);
  useEffect(()=>{if(!hydrated)return;const project:StoredProject={id:'main',updatedAt:Date.now(),questions,files};saveProject(project).catch(()=>setNotice('本地保存失败，请检查浏览器存储空间。'));},[questions,files,hydrated]);
  const update=(id:string,patch:Partial<Question>)=>setQuestions(prev=>prev.map(q=>q.id===id?{...q,...patch}:q));
  const importFiles=useCallback(async(list:FileList|null)=>{if(!list?.length)return;setBusy(true);setNotice('正在读取文件…');const incoming=Array.from(list);for(const f of incoming){const fileId=globalThis.crypto?.randomUUID?.()??`${Date.now()}-${Math.random()}`;setFiles(prev=>[{id:fileId,name:f.name,size:f.size,status:'解析中'},...prev]);try{const text=await extractFile(f);if(!text.trim())throw new Error('没有提取到可识别的文字。扫描版 PDF 可能需要 OCR。');const blocks=splitQuestionBlocks(text);const parsed=(blocks.length?blocks:[text]).map(b=>parseQuestion(b,f.name));setQuestions(prev=>[...prev,...parsed]);setFiles(prev=>prev.map(x=>x.id===fileId?{...x,status:`完成 · ${parsed.length} 道候选题`}:x));if(parsed[0])setActive(parsed[0].id);setNotice(`${f.name}：提取完成，发现 ${parsed.length} 个候选题。请人工核对分题结果。`);}catch(e){setFiles(prev=>prev.map(x=>x.id===fileId?{...x,status:`失败 · ${e instanceof Error?e.message:'未知错误'}`}:x));setNotice(`${f.name} 解析失败：${e instanceof Error?e.message:'未知错误'}`);}}setBusy(false);if(fileRef.current)fileRef.current.value='';},[]);
  const pasteImport=()=>{const blocks=splitQuestionBlocks(raw);if(!blocks.length)return;const qs=blocks.map(b=>parseQuestion(b,'粘贴文本'));setQuestions(p=>[...p,...qs]);setActive(qs[0].id);setRaw('');setNotice(`已导入 ${qs.length} 道候选题，请核对识别结果。`);};
  const generate=async(q:Question)=>{update(q.id,{status:'generating',error:undefined});try{const r=await fetch('/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({stem:q.stem,options:q.options,answer:q.answer,explanation:q.explanation})});const data=await r.json();if(!r.ok)throw new Error(data.error||'生成失败');update(q.id,{status:'ready',teaching:data.content as TeachingContent});}catch(e){update(q.id,{status:'failed',error:e instanceof Error?e.message:'生成失败'});}};
  const runQueue=async(items:Question[])=>{stopRef.current=false;setQueueRunning(true);for(const q of items){if(stopRef.current)break;await generate(q);}setQueueRunning(false);if(stopRef.current)setNotice('已暂停队列。当前已完成的题目和结果已保存在本地，可稍后继续。');};
  const queueAll=()=>{const pending=questions.filter(q=>q.status!=='ready');if(!pending.length)return;setQuestions(p=>p.map(q=>q.status==='ready'?q:{...q,status:'queued'}));void runQueue(pending);};
  const makeAudio=async(q:Question)=>{if(!q.teaching)return;setAudioBusy(true);setNotice('正在请求语音服务…');try{const response=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:q.teaching.videoScript||q.teaching.script})});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'配音失败');}const blob=await response.blob();if(!blob.size)throw new Error('TTS 服务返回了空音频');if(audioUrl)URL.revokeObjectURL(audioUrl);const url=URL.createObjectURL(blob);setAudioUrl(url);setAudioForQuestion(q.id);setNotice('配音已生成，可以试听或下载。');}catch(e){setNotice(e instanceof Error?e.message:'配音失败');}finally{setAudioBusy(false);}};
  const buildPptxBlob=async(q:Question):Promise<Blob>=>{if(!q.teaching)throw new Error('该题尚未生成教学内容');const PptxGenJS=(await import('pptxgenjs')).default;const pptx=new PptxGenJS();pptx.layout='LAYOUT_WIDE';pptx.author='KET Studio';pptx.subject='KET English Teaching';pptx.theme={headFontFace:'Aptos Display',bodyFontFace:'Aptos'};const add=(title:string,body:string)=>{const slide=pptx.addSlide();slide.background={color:'FFFAF4'};slide.addText(title,{x:.65,y:.45,w:12,h:.65,fontFace:'Aptos Display',fontSize:26,bold:true,color:'9C5428'});slide.addText(body,{x:.8,y:1.45,w:11.6,h:5.2,fontFace:'Aptos',fontSize:19,color:'3B3028',breakLine:false,paraSpaceAfter:12,fit:'shrink'});slide.addText('KET Studio',{x:10.9,y:7.05,w:1.7,h:.2,fontSize:9,color:'B68C70'});};add('题目与选项',`${q.stem}\n\nA. ${q.options.A}\nB. ${q.options.B}\nC. ${q.options.C}\nD. ${q.options.D}`);add('考点讲解',q.teaching.intro+'\n\n'+q.teaching.explanation);add('选项辨析',Object.entries(q.teaching.options).map(([k,v])=>`${k}. ${v}`).join('\n\n'));add('答案揭晓',q.answer?`正确答案：${q.answer}\n\n${q.teaching.answerReveal}`:q.teaching.answerReveal);for(const card of q.teaching.cards)add(card.title,card.content);const data=await pptx.write({outputType:'blob'} as any);return data instanceof Blob?data:new Blob([data as unknown as BlobPart],{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});};
  const makePptx=async(q:Question)=>{try{const blob=await buildPptxBlob(q);downloadBlob(blob,`KET-${q.id.slice(0,6)}.pptx`);}catch(e){setNotice(e instanceof Error?e.message:'PPTX 生成失败');}};
  const buildHtml=(q:Question)=>{if(!q.teaching)throw new Error('该题尚未生成教学内容');const esc=(s:string)=>s.replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]!));return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>KET Lesson</title><style>body{font:20px/1.7 Arial,sans-serif;background:#fffaf4;color:#3b3028;max-width:900px;margin:50px auto;padding:24px}h1,h2{color:#9c5428}.card{background:white;border:1px solid #f0d9c5;border-radius:16px;padding:22px;margin:18px 0}</style><h1>KET 教学讲解</h1><section class="card"><h2>题目</h2><p>${esc(q.stem)}</p><p>${Object.entries(q.options).map(([k,v])=>`${k}. ${esc(v)}`).join('<br>')}</p></section><section class="card"><h2>讲解</h2><p>${esc(q.teaching.intro)}</p><p>${esc(q.teaching.explanation)}</p></section><section class="card"><h2>选项辨析</h2><p>${Object.entries(q.teaching.options).map(([k,v])=>`${k}. ${esc(v)}`).join('<br>')}</p></section><section class="card"><h2>答案揭晓</h2><p>${esc(q.teaching.answerReveal)}</p></section>${q.teaching.cards.map(card=>`<section class="card"><h2>${esc(card.title)}</h2><p>${esc(card.content)}</p></section>`).join('')}</html>`;};
  const makeHtml=(q:Question)=>{try{downloadBlob(new Blob([buildHtml(q)],{type:'text/html;charset=utf-8'}),`KET-${q.id.slice(0,6)}.html`);}catch(e){setNotice(e instanceof Error?e.message:'HTML 生成失败');}};
  const exportBatch=async()=>{const ready=questions.filter(q=>q.teaching);if(!ready.length){setNotice('目前没有已完成的教学内容可供打包。');return;}setNotice(`正在打包 ${ready.length} 道题的成品…`);try{const files:Record<string,Uint8Array>={};for(let i=0;i<ready.length;i++){const q=ready[i];const folder=`question-${String(i+1).padStart(3,'0')}-${q.id.slice(0,6)}`;files[`${folder}/lesson.html`]=strToU8(buildHtml(q));files[`${folder}/question.json`]=strToU8(JSON.stringify(q,null,2));files[`${folder}/lesson.pptx`]=new Uint8Array(await (await buildPptxBlob(q)).arrayBuffer());}files['README.txt']=strToU8('KET Studio 批量导出\n每道题文件夹包含 HTML、PPTX 和 question.json。\n请教师在课堂使用前核对题目答案与 AI 生成内容。');const zipped=zipSync(files,{level:3});downloadBlob(new Blob([zipped as unknown as BlobPart],{type:'application/zip'}),`KET-Studio-${new Date().toISOString().slice(0,10)}.zip`);setNotice(`已打包 ${ready.length} 道题。请检查下载的 ZIP 文件。`);}catch(e){setNotice(`批量打包失败：${e instanceof Error?e.message:'未知错误'}`);}};
  const makeVideo=async(q:Question)=>{
    if(!q.teaching)return;
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;
    const ctx=canvas.getContext('2d');
    if(!ctx){setNotice('无法创建视频画布。');return;}
    if(!('MediaRecorder'in window)||!canvas.captureStream){setNotice('当前浏览器不支持视频录制，请使用最新版 Chrome 或 Edge。');return;}
    const mime=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(type=>MediaRecorder.isTypeSupported(type));
    if(!mime){setNotice('当前浏览器没有可用的视频编码格式。');return;}

    type Segment={kind:'question'|'intro'|'explanation'|'option'|'answer'|'card';text:string;option?:'A'|'B'|'C'|'D';cardIndex?:number};
    const segments:Segment[]=[
      {kind:'question',text:'我们先读题目。'+q.stem+'。四个选项分别是：A，'+q.options.A+'；B，'+q.options.B+'；C，'+q.options.C+'；D，'+q.options.D+'。'},
      {kind:'intro',text:q.teaching.intro},
      {kind:'explanation',text:q.teaching.explanation}
    ];
    (['A','B','C','D'] as const).forEach(key=>segments.push({kind:'option',option:key,text:'我们来看'+key+'选项。'+q.options[key]+'。'+q.teaching!.options[key]}));
    segments.push({kind:'answer',text:'四个选项分析完了。正确答案是'+(q.answer||'请以教师确认的答案为准')+'。'+q.teaching.answerReveal});
    q.teaching.cards.forEach((card,index)=>segments.push({kind:'card',cardIndex:index,text:'接下来是'+card.title+'。'+card.content}));

    const roundedRect=(x:number,y:number,w:number,h:number,r:number,fill:string,stroke?:string)=>{
      ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=fill;ctx.fill();
      if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=2;ctx.stroke();}
    };
    const wrap=(value:string,font:string,maxWidth:number,maxLines=5)=>{
      ctx.font=font;const rows:string[]=[];let line='';
      for(const char of value){if(char==='\n'){if(line)rows.push(line);line='';continue;}
        if(line&&ctx.measureText(line+char).width>maxWidth){rows.push(line);line=char;}else line+=char;}
      if(line)rows.push(line);
      if(rows.length>maxLines){const visible=rows.slice(0,maxLines);visible[maxLines-1]=visible[maxLines-1].replace(/[，。；：、\s]*$/,'')+'…';return visible;}
      return rows;
    };
    const drawLines=(value:string,x:number,y:number,width:number,font:string,color:string,lineHeight:number,maxLines=5)=>{
      const rows=wrap(value,font,width,maxLines);ctx.font=font;ctx.fillStyle=color;
      rows.forEach((row,index)=>ctx.fillText(row,x,y+index*lineHeight));
    };
    const drawBase=(heading:string)=>{
      ctx.fillStyle='#FFFFFF';ctx.fillRect(0,0,1280,720);
      roundedRect(72,42,188,48,18,'#3468E8');
      ctx.fillStyle='#FFFFFF';ctx.font='bold 22px "Microsoft YaHei","PingFang SC",sans-serif';ctx.fillText('KET 随堂练',94,74);
      ctx.fillStyle='#1F2329';ctx.font='bold 34px "Microsoft YaHei","PingFang SC",sans-serif';ctx.fillText(heading,72,145);
      ctx.fillStyle='#E8EDF5';ctx.fillRect(72,170,1136,2);
      ctx.fillStyle='#6B7280';ctx.font='16px Arial,"Microsoft YaHei",sans-serif';ctx.fillText('KET Studio',1090,686);
    };
    const drawQuestion=(compact=false)=>{
      drawLines(q.stem,82,compact?214:225,1110,compact?'bold 25px "Microsoft YaHei","PingFang SC",sans-serif':'bold 30px "Microsoft YaHei","PingFang SC",sans-serif','#1F2329',compact?34:42,compact?2:3);
    };
    const drawOptions=(active?:'A'|'B'|'C'|'D',revealed=false,compact=false)=>{
      const top=compact?300:365,cardH=compact?88:126,cardW=550;
      (['A','B','C','D'] as const).forEach((key,index)=>{
        const x=72+(index%2)*574,y=top+Math.floor(index/2)*(cardH+16);
        const isActive=active===key,isCorrect=revealed&&q.answer===key,isWrong=revealed&&q.answer!==key;
        roundedRect(x,y,cardW,cardH,14,isCorrect?'#E8F7EE':isWrong?'#F3F4F6':isActive?'#EEF3FF':'#FFFFFF',isCorrect?'#1E8E4E':isActive?'#3468E8':'#D8DEE8');
        ctx.fillStyle=isCorrect?'#1E8E4E':isWrong?'#9CA3AF':isActive?'#3468E8':'#1F2329';
        ctx.font='bold 25px Arial,"Microsoft YaHei",sans-serif';ctx.fillText(key+'.',x+20,y+35);
        drawLines(q.options[key],x+66,y+34,cardW-88,'23px "Microsoft YaHei","PingFang SC",sans-serif',isWrong?'#9CA3AF':'#1F2329',30,compact?2:3);
      });
    };
    const draw=(segment:Segment)=>{
      const heading=segment.kind==='question'?'读题':segment.kind==='intro'?'本题考点':segment.kind==='explanation'?'核心讲解':segment.kind==='option'?'选项 '+segment.option+' 辨析':segment.kind==='answer'?'答案揭晓':q.teaching!.cards[segment.cardIndex||0].title;
      drawBase(heading);
      if(segment.kind==='question'){drawQuestion(false);drawOptions();}
      else if(segment.kind==='intro'||segment.kind==='explanation'){
        drawQuestion(true);drawOptions(undefined,false,true);roundedRect(72,500,1136,132,16,'#F5F8FF','#DCE6FA');
        drawLines(segment.text,100,542,1080,'bold 25px "Microsoft YaHei","PingFang SC",sans-serif','#1F2329',36,3);
      }else if(segment.kind==='option'){
        drawQuestion(true);drawOptions(segment.option,false,true);roundedRect(72,500,1136,132,16,'#F5F8FF','#3468E8');
        drawLines(q.teaching!.options[segment.option!],100,542,1080,'bold 25px "Microsoft YaHei","PingFang SC",sans-serif','#1F2329',36,3);
      }else if(segment.kind==='answer'){
        drawQuestion(true);drawOptions(undefined,true,true);roundedRect(72,500,1136,132,16,'#E8F7EE','#1E8E4E');
        drawLines(q.teaching!.answerReveal,100,542,1080,'bold 25px "Microsoft YaHei","PingFang SC",sans-serif','#1F2329',36,3);
      }else{
        drawLines(q.stem,82,210,1110,'bold 24px "Microsoft YaHei","PingFang SC",sans-serif','#1F2329',32,2);
        q.teaching!.cards.forEach((card,index)=>{
          if(index>(segment.cardIndex??0))return;
          const x=72+(index%2)*576,y=285+Math.floor(index/2)*170,active=index===segment.cardIndex;
          roundedRect(x,y,552,150,14,active?'#EEF3FF':'#F8FAFC',active?'#3468E8':'#D9E0EA');
          roundedRect(x+18,y+15,112,30,9,'#3468E8');
          ctx.fillStyle='#FFFFFF';ctx.font='bold 17px "Microsoft YaHei",sans-serif';ctx.fillText(card.title,x+31,y+37);
          drawLines(card.content,x+20,y+70,510,'23px "Microsoft YaHei","PingFang SC",sans-serif',active?'#1F2329':'#6B7280',31,2);
        });
      }
    };

    let audioContext:AudioContext|undefined;let audioSource:AudioBufferSourceNode|undefined;
    try{
      audioContext=new AudioContext();await audioContext.resume();
      const decoded:AudioBuffer[]=[];
      for(let i=0;i<segments.length;i++){
        setNotice('正在生成第 '+(i+1)+'/'+segments.length+' 段配音…视频会按讲解顺序逐段显示。');
        const response=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:segments[i].text})});
        if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'第 '+(i+1)+' 段配音失败');}
        const bytes=await response.arrayBuffer();if(!bytes.byteLength)throw new Error('第 '+(i+1)+' 段配音为空');
        decoded.push(await audioContext.decodeAudioData(bytes));
      }
      const sampleRate=audioContext.sampleRate,channels=Math.max(...decoded.map(buffer=>buffer.numberOfChannels)),gapSeconds=0.4;
      const totalLength=decoded.reduce((sum,buffer)=>sum+buffer.length,0)+Math.ceil(gapSeconds*sampleRate)*(decoded.length-1);
      const audioBuffer=audioContext.createBuffer(channels,totalLength,sampleRate),starts:number[]=[];let offset=0;
      decoded.forEach(buffer=>{
        starts.push(offset/sampleRate);
        for(let channel=0;channel<channels;channel++)audioBuffer.getChannelData(channel).set(buffer.getChannelData(Math.min(channel,buffer.numberOfChannels-1)),offset);
        offset+=buffer.length+Math.ceil(gapSeconds*sampleRate);
      });
      const durations=decoded.map(buffer=>buffer.duration),stream=canvas.captureStream(25),destination=audioContext.createMediaStreamDestination();
      audioSource=audioContext.createBufferSource();audioSource.buffer=audioBuffer;audioSource.connect(destination);
      destination.stream.getAudioTracks().forEach(track=>stream.addTrack(track));
      if(!destination.stream.getAudioTracks().some(track=>track.readyState==='live'))throw new Error('无法创建视频配音音轨');
      let recorder:MediaRecorder;
      try{recorder=new MediaRecorder(stream,{mimeType:mime});}
      catch{stream.getTracks().forEach(track=>track.stop());throw new Error('浏览器无法创建视频编码器，请更新 Chrome/Edge。');}
      const chunks:BlobPart[]=[];recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
      recorder.onstop=async()=>{
        const webmBlob=new Blob(chunks,{type:mime});stream.getTracks().forEach(track=>track.stop());audioSource?.disconnect();
        if(audioContext)await audioContext.close().catch(()=>{});
        if(videoFormat==='webm'){downloadBlob(webmBlob,'KET-'+q.id.slice(0,6)+'.webm');setNotice('WebM 视频已生成。请试听并检查画面与配音。');return;}
        setNotice('正在将视频转换为 MP4（H.264），首次使用需要下载转码组件，请保持页面打开…');
        try{
          const [{FFmpeg},{toBlobURL}]=await Promise.all([import('@ffmpeg/ffmpeg'),import('@ffmpeg/util')]),ffmpeg=new FFmpeg(),baseURL='https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd';
          await ffmpeg.load({coreURL:await toBlobURL(baseURL+'/ffmpeg-core.js','text/javascript'),wasmURL:await toBlobURL(baseURL+'/ffmpeg-core.wasm','application/wasm')});
          await ffmpeg.writeFile('input.webm',new Uint8Array(await webmBlob.arrayBuffer()));
          await ffmpeg.exec(['-i','input.webm','-c:v','libx264','-preset','ultrafast','-crf','23','-pix_fmt','yuv420p','-c:a','aac','-b:a','128k','-movflags','+faststart','output.mp4']);
          const output=await ffmpeg.readFile('output.mp4');if(typeof output==='string'||!output.length)throw new Error('转码没有生成有效 MP4 文件');
          downloadBlob(new Blob([output as BlobPart],{type:'video/mp4'}),'KET-'+q.id.slice(0,6)+'.mp4');
          await ffmpeg.deleteFile('input.webm').catch(()=>{});await ffmpeg.deleteFile('output.mp4').catch(()=>{});ffmpeg.terminate();
          setNotice('MP4 视频已生成（H.264）。建议使用 Windows 播放器检查画面和声音。');
        }catch(error){setNotice('MP4 转码失败，没有下载错误格式的文件。原因：'+(error instanceof Error?error.message:'未知错误'));}
      };
      setNotice('配音已按正常课堂语速逐段生成，正在录制同步画面…请保持页面打开。');
      recorder.start(500);draw(segments[0]);audioSource.start(0);
      const started=performance.now(),totalSeconds=audioBuffer.duration;
      while(performance.now()-started<totalSeconds*1000){
        const elapsed=(performance.now()-started)/1000;let activeIndex=starts.length-1;
        for(let i=0;i<starts.length;i++){if(elapsed<starts[i]+durations[i]+gapSeconds){activeIndex=i;break;}}
        draw(segments[activeIndex]);await new Promise(resolve=>setTimeout(resolve,80));
      }
      if(recorder.state!=='inactive')recorder.stop();
    }catch(error){
      if(audioSource)audioSource.disconnect();if(audioContext)await audioContext.close().catch(()=>{});
      setNotice('视频生成失败：'+(error instanceof Error?error.message:'未知错误')+'。请稍后重试。');
    }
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
  {tab==='preview'&&<section className="panel preview-panel">{previewQuestion?.teaching?<><div className="panel-head"><div><h3>教学内容预览</h3><small>生成结果可继续用于课件、HTML 和视频导出</small></div><div className="inline-actions"><button className="btn secondary" onClick={()=>makePptx(previewQuestion)}>下载 PPTX</button><button className="btn secondary" onClick={()=>makeHtml(previewQuestion)}>下载 HTML</button><button className="btn secondary" onClick={()=>makeAudio(previewQuestion)} disabled={audioBusy}>{audioBusy?'试听音频生成中…':'单独生成试听'}</button><label className="video-format-control"><span>视频导出格式</span><select value={videoFormat} onChange={e=>setVideoFormat(e.target.value as 'mp4'|'webm')}><option value="webm">WebM（快速）</option><option value="mp4">MP4（H.264 转码）</option></select></label><button className="btn primary" onClick={()=>makeVideo(previewQuestion)}>生成视频</button></div></div><h2>{previewQuestion.teaching.intro}</h2><p>{previewQuestion.teaching.explanation}</p><h3>选项辨析</h3>{Object.entries(previewQuestion.teaching.options).map(([k,v])=><p key={k}><b>{k}.</b> {v}</p>)}<h3>答案揭晓</h3><p>{previewQuestion.teaching.answerReveal}</p><div className="card-grid">{previewQuestion.teaching.cards.map((c,i)=><article className="knowledge-card" key={i}><small>{c.kind}</small><h3>{c.title}</h3><p>{c.content}</p></article>)}</div><h3>完整讲解稿</h3><div className="script-box">{previewQuestion.teaching.script}</div><details className="quality-report"><summary>教学内容结构检查（12 项）</summary><ul>{getContentQualityChecks(previewQuestion).map((check,index)=><li key={index}><span className={check.passed?'check-pass':'check-fail'}>{check.passed?'✓':'!'}</span><span><b>{check.label}</b><small>{check.detail}</small></span></li>)}</ul><p>此报告只检查内容完整性，不代表答案、语法或教学解释已通过事实核验，请教师对照教材复核。</p></details>{audioUrl&&audioForQuestion===previewQuestion.id&&<div className="audio-preview"><h3>配音试听</h3><audio controls src={audioUrl}/><a href={audioUrl} download={`KET-${previewQuestion.id.slice(0,6)}.mp3`}>下载 MP3</a></div>}</>:<div className="empty large">请先选择题目并生成教学内容。</div>}</section>}
  {tab==='tasks'&&<div className="task-layout"><section className="panel"><div className="panel-head"><div><h3>任务队列</h3><small>任务保存在当前浏览器 IndexedDB 中</small></div><div className="inline-actions"><button className="btn secondary" onClick={()=>{stopRef.current=true;setNotice('已请求暂停：当前正在处理的题目完成后停止。')}} disabled={!queueRunning}>暂停</button><button className="btn secondary" onClick={exportBatch} disabled={!counts.ready}>打包已完成成品</button><button className="btn primary" onClick={queueAll} disabled={queueRunning||!questions.some(q=>q.status!=='ready')}>开始批量制作</button></div></div><div className="progress-track"><div style={{width:`${counts.all?counts.ready/counts.all*100:0}%`}}/></div><p className="muted">已完成 {counts.ready} / {counts.all} · 失败 {counts.failed} · 排队/处理中 {counts.queued}</p>{questions.map(q=><div className="task-row" key={q.id}><div><b>{q.stem||'未命名题目'}</b><small>{q.status==='ready'?'已完成':q.status==='failed'?`失败：${q.error||''}`:q.status==='generating'?'生成中':q.status==='queued'?'等待处理':'尚未加入队列'}</small></div><button className="text-btn" onClick={()=>{setActive(q.id);setTab('questions')}}>查看</button></div>)}</section><section className="panel"><div className="panel-head"><div><h3>导入文件</h3><small>当前会话的文件处理记录</small></div></div>{files.map((f,i)=><div className="file-row" key={`${f.name}-${i}`}><span className="file-icon">▤</span><div><b>{f.name}</b><small>{fmt(f.size)} · {f.status}</small></div></div>)}{!files.length&&<div className="empty">尚未导入文件。</div>}<p className="hint">支持 DOCX、文字型 PDF 和 TXT。扫描版 PDF 暂不含 OCR。</p></section></div>}
  <footer> KET Studio · 教学内容由 AI 辅助生成，请教师核对答案与讲解准确性。</footer></section></main>
}
