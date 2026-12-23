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

type NarrationSegment={kind:'question'|'option'|'answer'|'card';text:string;option?:'A'|'B'|'C';cardIndex?:number};
const cleanNarrationText=(value:string)=>value
  .replace(/^\s*(?:(?:第\s*)?\d+\s*[.、．)）]\s*)/,'')
  .replace(/\s*[（(]\s*\d+(?:\.\d+)?\s*(?:分|分数|points?|marks?)\s*[）)]/ig,'')
  .replace(/\s+\d+(?:\.\d+)?\s*(?:分|points?|marks?)\s*$/ig,'')
  .replace(/[ \t]+/g,' ').trim();
const spokenText=(value:string)=>cleanNarrationText(value).replace(/_+/g,'控');
function getNarrationSegments(q:Question):NarrationSegment[]{
  if(!q.teaching)return [];
  // Preserve every generated knowledge card in its original order; never silently drop the fourth card.
  const cards=q.teaching.cards.map(card=>({title:card.title,card}));
  const segments:NarrationSegment[]=[{kind:'question',text:'我们先读题。'+spokenText(q.stem)+'。选项是：A，'+spokenText(q.options.A)+'；B，'+spokenText(q.options.B)+'；C，'+spokenText(q.options.C)+'。'}];
  (['A','B','C'] as const).forEach(key=>segments.push({kind:'option',option:key,text:key+'选项。'+spokenText(q.teaching!.options[key])}));
  segments.push({kind:'answer',text:q.answer?'所以正确答案是'+q.answer+'。'+spokenText(q.teaching.answerReveal):'请老师根据课堂答案核对本题。'});
  cards.forEach((item,index)=>segments.push({kind:'card',cardIndex:index,text:item.title+'。'+spokenText(item.card!.content)}));
  return segments;
}
async function makeWavBlob(buffers:AudioBuffer[],context:AudioContext):Promise<Blob>{
  const sampleRate=context.sampleRate,channels=Math.max(...buffers.map(buffer=>buffer.numberOfChannels)),gap=Math.ceil(.22*sampleRate);
  const total=buffers.reduce((sum,buffer)=>sum+buffer.length,0)+gap*(buffers.length-1);
  const combined=context.createBuffer(channels,total,sampleRate);let offset=0;
  buffers.forEach(buffer=>{for(let channel=0;channel<channels;channel++)combined.getChannelData(channel).set(buffer.getChannelData(Math.min(channel,buffer.numberOfChannels-1)),offset);offset+=buffer.length+gap;});
  const frames=combined.length,bytesPerSample=2,blockAlign=channels*bytesPerSample;
  const array=new ArrayBuffer(44+frames*blockAlign),view=new DataView(array);
  const write=(offset:number,value:string)=>{for(let i=0;i<value.length;i++)view.setUint8(offset+i,value.charCodeAt(i));};
  write(0,'RIFF');view.setUint32(4,36+frames*blockAlign,true);write(8,'WAVE');write(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*blockAlign,true);view.setUint16(32,blockAlign,true);view.setUint16(34,16,true);write(36,'data');view.setUint32(40,frames*blockAlign,true);
  let pos=44;for(let frame=0;frame<frames;frame++)for(let channel=0;channel<channels;channel++){const sample=Math.max(-1,Math.min(1,combined.getChannelData(channel)[frame]));view.setInt16(pos,sample<0?sample*0x8000:sample*0x7fff,true);pos+=2;}
  return new Blob([array],{type:'audio/wav'});
}
export default function Studio(){
  const [questions,setQuestions]=useState<Question[]>([]);const [files,setFiles]=useState<FileRow[]>([]);const [hydrated,setHydrated]=useState(false);const [active,setActive]=useState('');const [busy,setBusy]=useState(false);const [notice,setNotice]=useState('');const [raw,setRaw]=useState('');const [tab,setTab]=useState<'questions'|'preview'|'tasks'>('questions');const [filter,setFilter]=useState('all');const [queueRunning,setQueueRunning]=useState(false);const [audioUrl,setAudioUrl]=useState('');const [audioForQuestion,setAudioForQuestion]=useState('');const [audioBusy,setAudioBusy]=useState(false);const [videoFormat,setVideoFormat]=useState<'mp4'|'webm'>('webm');const fileRef=useRef<HTMLInputElement>(null);const stopRef=useRef(false);
  const activeQuestion=questions.find(q=>q.id===active)||questions[0];
  const previewQuestion=activeQuestion?.teaching?activeQuestion:questions.find(q=>q.teaching);
  const counts=useMemo(()=>({all:questions.length,ready:questions.filter(q=>q.status==='ready').length,failed:questions.filter(q=>q.status==='failed').length,queued:questions.filter(q=>q.status==='queued'||q.status==='generating').length}),[questions]);
  useEffect(()=>{loadProject().then(p=>{if(p){setQuestions((p.questions||[]).map(q=>({...q,options:{A:q.options?.A||'',B:q.options?.B||'',C:q.options?.C||''},answer:['A','B','C'].includes(q.answer)?q.answer:'',teaching:q.teaching?{...q.teaching,options:{A:q.teaching.options?.A||'',B:q.teaching.options?.B||'',C:q.teaching.options?.C||''}}:undefined,status:q.status==='generating'?'queued':q.status})));setFiles(p.files||[]);if(p.questions?.[0])setActive(p.questions[0].id);}}).catch(()=>setNotice('读取本地项目失败，当前将以空白项目启动。')).finally(()=>setHydrated(true));},[]);
  useEffect(()=>{if(!hydrated)return;const project:StoredProject={id:'main',updatedAt:Date.now(),questions,files};saveProject(project).catch(()=>setNotice('本地保存失败，请检查浏览器存储空间。'));},[questions,files,hydrated]);
  const update=(id:string,patch:Partial<Question>)=>setQuestions(prev=>prev.map(q=>q.id===id?{...q,...patch}:q));
  const updateTeaching=(id:string,patch:Partial<TeachingContent>)=>setQuestions(prev=>prev.map(q=>q.id===id&&q.teaching?{...q,teaching:{...q.teaching,...patch}}:q));
  const importFiles=useCallback(async(list:FileList|null)=>{if(!list?.length)return;setBusy(true);setNotice('正在读取文件…');const incoming=Array.from(list);for(const f of incoming){const fileId=globalThis.crypto?.randomUUID?.()??`${Date.now()}-${Math.random()}`;setFiles(prev=>[{id:fileId,name:f.name,size:f.size,status:'解析中'},...prev]);try{const text=await extractFile(f);if(!text.trim())throw new Error('没有提取到可识别的文字。扫描版 PDF 可能需要 OCR。');const blocks=splitQuestionBlocks(text);const parsed=(blocks.length?blocks:[text]).map(b=>parseQuestion(b,f.name));setQuestions(prev=>[...prev,...parsed]);setFiles(prev=>prev.map(x=>x.id===fileId?{...x,status:`完成 · ${parsed.length} 道候选题`}:x));if(parsed[0])setActive(parsed[0].id);setNotice(`${f.name}：提取完成，发现 ${parsed.length} 个候选题。请人工核对分题结果。`);}catch(e){setFiles(prev=>prev.map(x=>x.id===fileId?{...x,status:`失败 · ${e instanceof Error?e.message:'未知错误'}`}:x));setNotice(`${f.name} 解析失败：${e instanceof Error?e.message:'未知错误'}`);}}setBusy(false);if(fileRef.current)fileRef.current.value='';},[]);
  const pasteImport=()=>{const blocks=splitQuestionBlocks(raw);if(!blocks.length)return;const qs=blocks.map(b=>parseQuestion(b,'粘贴文本'));setQuestions(p=>[...p,...qs]);setActive(qs[0].id);setRaw('');setNotice(`已导入 ${qs.length} 道候选题，请核对识别结果。`);};
  const generate=async(q:Question)=>{update(q.id,{status:'generating',error:undefined});try{const r=await fetch('/api/generate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({stem:q.stem,options:q.options,answer:q.answer,explanation:q.explanation})});const data=await r.json();if(!r.ok)throw new Error(data.error||'生成失败');update(q.id,{status:'ready',teaching:data.content as TeachingContent});}catch(e){update(q.id,{status:'failed',error:e instanceof Error?e.message:'生成失败'});}};
  const runQueue=async(items:Question[])=>{stopRef.current=false;setQueueRunning(true);for(const q of items){if(stopRef.current)break;await generate(q);}setQueueRunning(false);if(stopRef.current)setNotice('已暂停队列。当前已完成的题目和结果已保存在本地，可稍后继续。');};
  const queueAll=()=>{const pending=questions.filter(q=>q.status!=='ready');if(!pending.length)return;setQuestions(p=>p.map(q=>q.status==='ready'?q:{...q,status:'queued'}));void runQueue(pending);};
  const makeAudio=async(q:Question)=>{if(!q.teaching)return;setAudioBusy(true);setNotice('正在按视频相同的分段顺序生成试听音频…');let context:AudioContext|undefined;try{const segments=getNarrationSegments(q);context=new AudioContext();await context.resume();const decoded:AudioBuffer[]=[];for(let i=0;i<segments.length;i++){setNotice('正在生成试听配音 '+(i+1)+'/'+segments.length+'…');const response=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:segments[i].text})});if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'第 '+(i+1)+' 段配音失败');}const bytes=await response.arrayBuffer();if(!bytes.byteLength)throw new Error('第 '+(i+1)+' 段配音为空');decoded.push(await context.decodeAudioData(bytes));}const blob=await makeWavBlob(decoded,context);if(audioUrl)URL.revokeObjectURL(audioUrl);const url=URL.createObjectURL(blob);setAudioUrl(url);setAudioForQuestion(q.id);setNotice('试听音频已生成；内容顺序与视频分段配音一致。');}catch(e){setNotice(e instanceof Error?e.message:'配音失败');}finally{if(context)await context.close().catch(()=>{});setAudioBusy(false);}};
  const buildPptxBlob=async(q:Question):Promise<Blob>=>{if(!q.teaching)throw new Error('该题尚未生成教学内容');const PptxGenJS=(await import('pptxgenjs')).default;const pptx=new PptxGenJS();pptx.layout='LAYOUT_WIDE';pptx.author='KET Studio';pptx.subject='KET English Teaching';pptx.theme={headFontFace:'Aptos Display',bodyFontFace:'Aptos'};const add=(title:string,body:string)=>{const slide=pptx.addSlide();slide.background={color:'FFFAF4'};slide.addText(title,{x:.65,y:.45,w:12,h:.65,fontFace:'Aptos Display',fontSize:26,bold:true,color:'9C5428'});slide.addText(body,{x:.8,y:1.45,w:11.6,h:5.2,fontFace:'Aptos',fontSize:19,color:'3B3028',breakLine:false,paraSpaceAfter:12,fit:'shrink'});slide.addText('KET Studio',{x:10.9,y:7.05,w:1.7,h:.2,fontSize:9,color:'B68C70'});};add('题目与选项',`${q.stem}\n\nA. ${q.options.A}\nB. ${q.options.B}\nC. ${q.options.C}\n`);add('考点讲解',q.teaching.intro+'\n\n'+q.teaching.explanation);add('选项辨析',(['A','B','C'] as const).map(k=>`${k}. ${q.teaching!.options[k]}`).join('\n\n'));add('答案揭晓',q.answer?`正确答案：${q.answer}\n\n${q.teaching.answerReveal}`:q.teaching.answerReveal);for(const card of q.teaching.cards)add(card.title,card.content);const data=await pptx.write({outputType:'blob'} as any);return data instanceof Blob?data:new Blob([data as unknown as BlobPart],{type:'application/vnd.openxmlformats-officedocument.presentationml.presentation'});};
  const makePptx=async(q:Question)=>{try{const blob=await buildPptxBlob(q);downloadBlob(blob,`KET-${q.id.slice(0,6)}.pptx`);}catch(e){setNotice(e instanceof Error?e.message:'PPTX 生成失败');}};
  const buildHtml=(q:Question)=>{if(!q.teaching)throw new Error('该题尚未生成教学内容');const esc=(s:string)=>s.replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]!));return `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>KET Lesson</title><style>body{font:20px/1.7 Arial,sans-serif;background:#fffaf4;color:#3b3028;max-width:900px;margin:50px auto;padding:24px}h1,h2{color:#9c5428}.card{background:white;border:1px solid #f0d9c5;border-radius:16px;padding:22px;margin:18px 0}</style><h1>KET 教学讲解</h1><section class="card"><h2>题目</h2><p>${esc(q.stem)}</p><p>${(['A','B','C'] as const).map(k=>`${k}. ${esc(q.options[k])}`).join('<br>')}</p></section><section class="card"><h2>讲解</h2><p>${esc(q.teaching.intro)}</p><p>${esc(q.teaching.explanation)}</p></section><section class="card"><h2>选项辨析</h2><p>${(['A','B','C'] as const).map(k=>`${k}. ${esc(q.teaching!.options[k])}`).join('<br>')}</p></section><section class="card"><h2>答案揭晓</h2><p>${esc(q.teaching.answerReveal)}</p></section>${q.teaching.cards.map(card=>`<section class="card"><h2>${esc(card.title)}</h2><p>${esc(card.content)}</p></section>`).join('')}</html>`;};
  const makeHtml=(q:Question)=>{try{downloadBlob(new Blob([buildHtml(q)],{type:'text/html;charset=utf-8'}),`KET-${q.id.slice(0,6)}.html`);}catch(e){setNotice(e instanceof Error?e.message:'HTML 生成失败');}};
  const exportBatch=async()=>{const ready=questions.filter(q=>q.teaching);if(!ready.length){setNotice('目前没有已完成的教学内容可供打包。');return;}setNotice(`正在打包 ${ready.length} 道题的成品…`);try{const files:Record<string,Uint8Array>={};for(let i=0;i<ready.length;i++){const q=ready[i];const folder=`question-${String(i+1).padStart(3,'0')}-${q.id.slice(0,6)}`;files[`${folder}/lesson.html`]=strToU8(buildHtml(q));files[`${folder}/question.json`]=strToU8(JSON.stringify(q,null,2));files[`${folder}/lesson.pptx`]=new Uint8Array(await (await buildPptxBlob(q)).arrayBuffer());}files['README.txt']=strToU8('KET Studio 批量导出\n每道题文件夹包含 HTML、PPTX 和 question.json。\n请教师在课堂使用前核对题目答案与 AI 生成内容。');const zipped=zipSync(files,{level:3});downloadBlob(new Blob([zipped as unknown as BlobPart],{type:'application/zip'}),`KET-Studio-${new Date().toISOString().slice(0,10)}.zip`);setNotice(`已打包 ${ready.length} 道题。请检查下载的 ZIP 文件。`);}catch(e){setNotice(`批量打包失败：${e instanceof Error?e.message:'未知错误'}`);}};
  const makeVideo=async(q:Question)=>{
    if(!q.teaching)return;
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;
    const ctx=canvas.getContext('2d');
    if(!ctx){setNotice('无法创建视频画布。');return;}
    if(!('MediaRecorder'in window)||!canvas.captureStream){setNotice('请使用最新版 Chrome 或 Edge 生成视频。');return;}
    const mime=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].find(type=>MediaRecorder.isTypeSupported(type));
    if(!mime){setNotice('当前浏览器没有可用的视频编码格式。');return;}

    const segments=getNarrationSegments(q);
    // Render all cards from the editable teaching data, including 拓展/记忆类第四张卡。
    const cards=q.teaching.cards.map(card=>({title:card.title,card}));

    const rounded=(x:number,y:number,w:number,h:number,r:number,fill:string,stroke?:string)=>{
      ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=fill;ctx.fill();if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=2;ctx.stroke();}
    };
    const palette={orange:'#E98B45',orangeDark:'#A94F20',ink:'#3B3028'};
    const drawBackground=()=>{
      const gradient=ctx.createLinearGradient(0,0,1280,720);gradient.addColorStop(0,'#FFF7EF');gradient.addColorStop(.55,'#FFFCF8');gradient.addColorStop(1,'#FBE9D9');
      ctx.fillStyle=gradient;ctx.fillRect(0,0,1280,720);
      ctx.globalAlpha=.55;ctx.fillStyle='#F6D4B6';ctx.beginPath();ctx.arc(1160,90,190,0,Math.PI*2);ctx.fill();ctx.fillStyle='#FCE4CF';ctx.beginPath();ctx.arc(90,690,170,0,Math.PI*2);ctx.fill();ctx.globalAlpha=1;
      ctx.fillStyle='#EAC7AA';ctx.globalAlpha=.35;for(let x=28;x<1280;x+=32)for(let y=24;y<720;y+=32){ctx.beginPath();ctx.arc(x,y,1.3,0,Math.PI*2);ctx.fill();}ctx.globalAlpha=1;
    };
    const drawHeader=(stage:string,title:string)=>{
      drawBackground();rounded(62,38,194,46,16,palette.orange);
      ctx.fillStyle='#FFFFFF';ctx.font='bold 21px "Microsoft YaHei","PingFang SC",sans-serif';ctx.fillText('KET 随堂练',84,68);
      ctx.fillStyle=palette.orangeDark;ctx.font='bold 17px Arial,sans-serif';ctx.fillText(stage,1000,68);
      ctx.fillStyle=palette.ink;ctx.font='bold 37px "Microsoft YaHei","PingFang SC",sans-serif';ctx.fillText(title,68,145);
      ctx.fillStyle='#DDBA9E';ctx.fillRect(68,170,1144,2);
      ctx.fillStyle='#A98E79';ctx.font='15px Arial,sans-serif';ctx.fillText('KET STUDIO  ·  LEARN WITH CONFIDENCE',790,687);
    };
    const tokensFor=(value:string)=>value.match(/时态|主谓一致|固定搭配|介词|冠词|比较级|最高级|过去式|现在完成时|一般过去时|一般现在时|情态动词|不定式|动名词|从句|连词|词性|语境|搭配|答案|动词|名词|形容词|副词|单数|复数|过去分词|现在分词|\b[A-Za-z][A-Za-z'-]*\b|./gu)||[value];
    const isKey=(token:string)=>/时态|主谓一致|固定搭配|介词|冠词|比较级|最高级|过去式|现在完成时|一般过去时|一般现在时|情态动词|不定式|动名词|从句|连词|词性|语境|搭配|答案|动词|名词|形容词|副词|单数|复数|过去分词|现在分词|^[A-Za-z]/u.test(token);
    const drawRich=(value:string,x:number,y:number,width:number,maxLines:number,lineHeight:number,baseSize=25)=>{
      const tokens=tokensFor(value),lines:string[][]=[[]];let used=0;
      for(const token of tokens){const key=isKey(token);ctx.font=(key?'bold ':'')+(key?baseSize+5:baseSize)+'px "Microsoft YaHei","PingFang SC",Arial,sans-serif';const w=ctx.measureText(token).width;if(used+w>width&&lines[lines.length-1].length){lines.push([]);used=0;}lines[lines.length-1].push(token);used+=w;}
      lines.slice(0,maxLines).forEach((line,row)=>{let cursor=x;line.forEach(token=>{const key=isKey(token);ctx.font=(key?'bold ':'')+(key?baseSize+5:baseSize)+'px "Microsoft YaHei","PingFang SC",Arial,sans-serif';ctx.fillStyle=key?palette.orangeDark:palette.ink;ctx.fillText(token,cursor,y+row*lineHeight);cursor+=ctx.measureText(token).width;});});
      return lines.length<=maxLines;
    };
    const drawPlain=(value:string,x:number,y:number,width:number,maxLines:number,lineHeight:number,size=25)=>{
      const chars=Array.from(value),lines:string[][]=[[]];let used=0;
      ctx.font=size+'px "Microsoft YaHei","PingFang SC",Arial,sans-serif';
      for(const char of chars){const w=ctx.measureText(char).width;if(used+w>width&&lines[lines.length-1].length){lines.push([]);used=0;}lines[lines.length-1].push(char);used+=w;}
      lines.slice(0,maxLines).forEach((line,row)=>{ctx.fillStyle=palette.ink;ctx.font=size+'px "Microsoft YaHei","PingFang SC",Arial,sans-serif';ctx.fillText(line.join(''),x,y+row*lineHeight);});
    };
    const fitPlain=(value:string,x:number,y:number,width:number,maxLines:number,lineHeight:number)=>{
      for(const size of [26,24,22,20]){
        ctx.font=size+'px "Microsoft YaHei","PingFang SC",Arial,sans-serif';
        let lines=1,used=0,overflow=false;
        for(const char of Array.from(value)){const w=ctx.measureText(char).width;if(used+w>width&&used>0){lines++;used=0;}used+=w;if(lines>maxLines){overflow=true;break;}}
        if(!overflow){drawPlain(value,x,y,width,maxLines,lineHeight,size);return;}
      }
      drawPlain(value.slice(0,Math.max(20,Math.floor(width/22)*maxLines-2))+'…',x,y,width,maxLines,lineHeight,20);
    };
    const fitRich=(value:string,x:number,y:number,width:number,maxLines:number,lineHeight:number)=>{
      for(const size of [26,24,22,20]){
        const tokens=tokensFor(value);let lines=1,used=0,overflow=false;
        for(const token of tokens){const key=isKey(token);ctx.font=(key?'bold ':'')+(key?size+4:size)+'px "Microsoft YaHei","PingFang SC",Arial,sans-serif';const w=ctx.measureText(token).width;if(used+w>width&&used>0){lines++;used=0;}used+=w;if(lines>maxLines){overflow=true;break;}}
        if(!overflow){drawRich(value,x,y,width,maxLines,lineHeight,size);return;}
      }
      drawRich(value.slice(0,Math.max(20,Math.floor(width/22)*maxLines-2))+'…',x,y,width,maxLines,lineHeight,20);
    };
    const optionCard=(key:'A'|'B'|'C',x:number,y:number,w:number,h:number,active=false)=>{
      rounded(x,y,w,h,18,active?'#FFF0E2':'#FFFFFF',active?palette.orange:'#EADFD5');
      rounded(x+16,y+13,48,42,13,active?palette.orange:'#F7E9DC');
      ctx.fillStyle=active?'#FFFFFF':palette.orangeDark;ctx.font='bold 23px Arial,sans-serif';ctx.fillText(key,x+32,y+42);
      fitPlain(cleanNarrationText(q.options[key]),x+82,y+42,w-106,2,30);
    };
    const drawQuestionContext=(y:number,height:number)=>{
      rounded(88,y,1104,height,22,'#FFFFFF','#EADFD5');
      rounded(108,y+14,112,30,10,'#FFF0E2');
      ctx.fillStyle=palette.orangeDark;ctx.font='bold 14px Arial,sans-serif';ctx.fillText('QUESTION',126,y+35);
      fitPlain(cleanNarrationText(q.stem),126,y+78,1028,2,31);
      const optionY=y+height-58,optionW=330;
      (['A','B','C'] as const).forEach((key,index)=>{
        const x=112+index*352;
        rounded(x,optionY,optionW,43,11,'#FFF8F1','#F0DDCB');
        ctx.fillStyle=palette.orangeDark;ctx.font='bold 17px Arial,sans-serif';ctx.fillText(key+'.',x+12,optionY+27);
        fitPlain(cleanNarrationText(q.options[key]),x+48,optionY+27,optionW-60,1,22);
      });
    };
    const draw=(segment:typeof segments[number])=>{
      if(segment.kind==='question'){
        drawHeader('01  /  READ','先读题目');rounded(68,200,1144,420,28,'#FFFFFF','#F0DDCB');
        rounded(94,225,112,34,11,'#FFF0E2');ctx.fillStyle=palette.orangeDark;ctx.font='bold 16px "Microsoft YaHei",sans-serif';ctx.fillText('QUESTION',111,248);
        fitPlain(cleanNarrationText(q.stem),102,318,1055,3,48);
        ['A','B','C'].forEach((key,index)=>optionCard(key as 'A'|'B'|'C',102+(index%2)*535,445+Math.floor(index/2)*82,510,68));
      }else if(segment.kind==='option'){
        drawHeader('02  /  THINK','逐项分析');
        drawQuestionContext(190,224);
        rounded(88,432,1104,190,22,'#FFFFFF','#F0DDCB');
        rounded(112,454,1056,48,13,'#FFF0E2');
        ctx.fillStyle=palette.orangeDark;ctx.font='bold 21px "Microsoft YaHei",sans-serif';ctx.fillText('重点辨析 · '+segment.option,134,485);
        fitPlain(q.teaching!.options[segment.option!],132,545,1010,2,31);
      }else if(segment.kind==='answer'){
        drawHeader('03  /  ANSWER','答案揭晓');rounded(68,200,1144,420,28,'#FFFFFF','#F0DDCB');
        rounded(110,250,1060,120,24,'#EAF4EA','#CDE3D0');ctx.fillStyle='#34764A';ctx.font='bold 25px "Microsoft YaHei",sans-serif';ctx.fillText('正确答案',148,298);
        ctx.fillStyle='#245B37';ctx.font='bold 58px Arial,sans-serif';ctx.fillText(q.answer||'—',150,355);
        fitPlain(q.teaching!.answerReveal,150,450,970,3,42);
      }else{
        const item=cards[segment.cardIndex||0];drawHeader('04  /  KEY POINTS',item?.title||'知识小结');
        drawQuestionContext(190,184);
        rounded(88,390,1104,232,24,'#FFFFFF','#F0DDCB');
        rounded(112,410,1056,190,20,'#FFF5EC','#F0D5BD');
        rounded(138,428,126,36,11,palette.orange);ctx.fillStyle='#FFFFFF';ctx.font='bold 16px "Microsoft YaHei",sans-serif';ctx.fillText(String((segment.cardIndex||0)+1).padStart(2,'0')+' / '+String(cards.length).padStart(2,'0'),156,452);
        ctx.fillStyle=palette.ink;ctx.font='bold 30px "Microsoft YaHei","PingFang SC",sans-serif';ctx.fillText(item?.title||'知识点',286,454);
        fitRich(item?.card?.content||segment.text,140,505,990,3,32,21);rounded(140,572,220,5,3,palette.orange);
      }
    };

    let audioContext:AudioContext|undefined;let audioSource:AudioBufferSourceNode|undefined;
    try{
      audioContext=new AudioContext();await audioContext.resume();const decoded:AudioBuffer[]=[];
      for(let i=0;i<segments.length;i++){
        setNotice('正在生成 '+(i+1)+'/'+segments.length+' 段课堂配音…目标时长 1 分钟以内。');
        const response=await fetch('/api/tts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:segments[i].text})});
        if(!response.ok){const data=await response.json().catch(()=>({}));throw new Error(data.error||'第 '+(i+1)+' 段配音失败');}
        const bytes=await response.arrayBuffer();if(!bytes.byteLength)throw new Error('第 '+(i+1)+' 段配音为空');decoded.push(await audioContext.decodeAudioData(bytes));
      }
      const sampleRate=audioContext.sampleRate,channels=Math.max(...decoded.map(buffer=>buffer.numberOfChannels)),gapSeconds=.22;
      const totalLength=decoded.reduce((sum,buffer)=>sum+buffer.length,0)+Math.ceil(gapSeconds*sampleRate)*(decoded.length-1);
      const audioBuffer=audioContext.createBuffer(channels,totalLength,sampleRate),starts:number[]=[];let offset=0;
      decoded.forEach(buffer=>{starts.push(offset/sampleRate);for(let channel=0;channel<channels;channel++)audioBuffer.getChannelData(channel).set(buffer.getChannelData(Math.min(channel,buffer.numberOfChannels-1)),offset);offset+=buffer.length+Math.ceil(gapSeconds*sampleRate);});
      if(audioBuffer.duration>60)throw new Error('题干和选项较长，按正常语速会超过 1 分钟。请精简题干或选项解析后再生成，避免强行加速。');
      const durations=decoded.map(buffer=>buffer.duration),stream=canvas.captureStream(25),destination=audioContext.createMediaStreamDestination();
      audioSource=audioContext.createBufferSource();audioSource.buffer=audioBuffer;audioSource.connect(destination);destination.stream.getAudioTracks().forEach(track=>stream.addTrack(track));
      if(!destination.stream.getAudioTracks().some(track=>track.readyState==='live'))throw new Error('无法创建视频配音音轨');
      let recorder:MediaRecorder;try{recorder=new MediaRecorder(stream,{mimeType:mime});}catch{stream.getTracks().forEach(track=>track.stop());throw new Error('浏览器无法创建视频编码器，请更新 Chrome/Edge。');}
      const chunks:BlobPart[]=[];recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data);};
      recorder.onstop=async()=>{
        const webmBlob=new Blob(chunks,{type:mime});stream.getTracks().forEach(track=>track.stop());audioSource?.disconnect();if(audioContext)await audioContext.close().catch(()=>{});
        if(videoFormat==='webm'){downloadBlob(webmBlob,'KET-'+q.id.slice(0,6)+'.webm');setNotice('视频已生成。请检查画面、配音与时长。');return;}
        setNotice('正在将视频转换为 MP4（H.264），请保持页面打开…');
        try{
          const [{FFmpeg},{toBlobURL}]=await Promise.all([import('@ffmpeg/ffmpeg'),import('@ffmpeg/util')]),ffmpeg=new FFmpeg(),baseURL='https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd';
          await ffmpeg.load({coreURL:await toBlobURL(baseURL+'/ffmpeg-core.js','text/javascript'),wasmURL:await toBlobURL(baseURL+'/ffmpeg-core.wasm','application/wasm')});
          await ffmpeg.writeFile('input.webm',new Uint8Array(await webmBlob.arrayBuffer()));
          await ffmpeg.exec(['-i','input.webm','-c:v','libx264','-preset','ultrafast','-crf','23','-pix_fmt','yuv420p','-c:a','aac','-b:a','128k','-movflags','+faststart','output.mp4']);
          const output=await ffmpeg.readFile('output.mp4');if(typeof output==='string'||!output.length)throw new Error('没有生成有效 MP4 文件');
          downloadBlob(new Blob([output as BlobPart],{type:'video/mp4'}),'KET-'+q.id.slice(0,6)+'.mp4');await ffmpeg.deleteFile('input.webm').catch(()=>{});await ffmpeg.deleteFile('output.mp4').catch(()=>{});ffmpeg.terminate();
          setNotice('MP4 视频已生成。建议用 Windows 播放器检查。');
        }catch(error){setNotice('MP4 转码失败：'+(error instanceof Error?error.message:'未知错误'));}
      };
      setNotice('配音采用正常朗读语速，正在录制同步画面…请保持页面打开。');recorder.start(500);draw(segments[0]);audioSource.start(0);
      const started=performance.now();
      while(performance.now()-started<audioBuffer.duration*1000){const elapsed=(performance.now()-started)/1000;let activeIndex=starts.length-1;for(let i=0;i<starts.length;i++){if(elapsed<starts[i]+durations[i]+gapSeconds){activeIndex=i;break;}}draw(segments[activeIndex]);await new Promise(resolve=>setTimeout(resolve,80));}
      if(recorder.state!=='inactive')recorder.stop();
    }catch(error){if(audioSource)audioSource.disconnect();if(audioContext)await audioContext.close().catch(()=>{});setNotice('视频生成失败：'+(error instanceof Error?error.message:'未知错误')+'。请稍后重试。');}
  };
  const visible=questions.filter(q=>filter==='all'||(filter==='ready'?q.status==='ready':filter==='failed'?q.status==='failed':q.status!=='ready'));
  return <main className="shell"><aside className="sidebar"><div className="brand"><div className="brand-mark">K</div><div><b>KET Studio</b><small>TEACHING WORKSPACE</small></div></div><div className="side-label">工作空间</div><button className="nav active">▦　制作工作台</button><button className="nav" onClick={()=>setTab('tasks')}>◷　任务队列 <span>{counts.queued}</span></button><div className="side-bottom"><div className="help-card"><b>制作小贴士</b><p>先校对题目和答案，再生成教学内容，能显著降低 AI 讲解错误。</p></div><small> KET Studio v1.0 · Preview</small></div></aside>
  <section className="main"><header className="topbar"><div><div className="eyebrow">ENGLISH TEACHING VIDEO MAKER</div><h1>制作工作台</h1></div><div className="top-actions"><span className="local-pill">● 本地项目自动保存</span><button className="btn primary" onClick={()=>fileRef.current?.click()} disabled={busy}>＋ 导入文件</button><input ref={fileRef} type="file" accept=".docx,.pdf,.txt" multiple hidden onChange={e=>importFiles(e.target.files)}/></div></header>
  <div className="welcome"><div><div className="eyebrow">WELCOME BACK</div><h2>把题目变成一堂好课。</h2><p>上传 KET 练习材料，整理题目，再生成教学讲解与课件。</p></div><div className="welcome-icon">✦</div></div>
  <div className="stats"><div><small>题目总数</small><strong>{counts.all}</strong></div><div><small>已完成</small><strong>{counts.ready}</strong></div><div><small>排队中</small><strong>{counts.queued}</strong></div><div><small>失败待处理</small><strong>{counts.failed}</strong></div></div>
  {notice&&<div className="notice" role="status">{notice}<button onClick={()=>setNotice('')}>×</button></div>}
  <div className="tabs"><button className={tab==='questions'?'selected':''} onClick={()=>setTab('questions')}>题目管理</button><button className={tab==='preview'?'selected':''} onClick={()=>setTab('preview')}>教学预览</button><button className={tab==='tasks'?'selected':''} onClick={()=>setTab('tasks')}>任务与文件</button></div>
  {tab==='questions'&&<div className="workspace"><section className="panel list-panel"><div className="panel-head"><div><h3>题目列表</h3><small>{questions.length} 道候选题</small></div><button className="icon-btn" onClick={()=>{const q=parseQuestion('','手动创建');setQuestions(p=>[...p,q]);setActive(q.id)}}>＋</button></div><div className="filter-row">{[['all','全部'],['ready','已完成'],['pending','待制作'],['failed','失败']].map(([k,v])=><button key={k} className={filter===k?'filter active-filter':'filter'} onClick={()=>setFilter(k)}>{v}</button>)}</div><div className="question-list">{visible.map((q,i)=><button key={q.id} className={`question-item ${activeQuestion?.id===q.id?'current':''}`} onClick={()=>setActive(q.id)}><span className="q-num">{i+1}</span><span className="q-copy"><b>{q.stem||'待填写题干'}</b><small>{q.source}</small></span><span className={`status ${q.status}`}>{q.status==='ready'?'完成':q.status==='failed'?'失败':q.status==='generating'?'生成中':q.status==='queued'?'排队':'草稿'}</span></button>)}{!visible.length&&<div className="empty">还没有题目。上传文件或粘贴题目开始制作。</div>}</div><div className="paste-box"><b>快速粘贴题目</b><textarea value={raw} onChange={e=>setRaw(e.target.value)} placeholder={'粘贴题目文本，例如：\n1. What time is it?\nA. ...\nB. ...\nC. ...\n答案：B'} rows={5}/><button className="btn secondary full" onClick={pasteImport} disabled={!raw.trim()}>识别并导入文本</button></div></section>
  <section className="panel editor-panel">{activeQuestion?<><div className="panel-head"><div><h3>题目校对</h3><small>请检查自动识别的题干、选项和答案</small></div><button className="text-btn danger" onClick={()=>{setQuestions(p=>p.filter(q=>q.id!==activeQuestion.id));setActive(questions.find(q=>q.id!==activeQuestion.id)?.id||'')}}>删除题目</button></div><label>题干<textarea rows={3} value={activeQuestion.stem} onChange={e=>update(activeQuestion.id,{stem:e.target.value})}/></label><div className="option-grid">{(['A','B','C'] as const).map(k=><label key={k}><span className="option-label">{k}</span><input value={activeQuestion.options[k]} onChange={e=>update(activeQuestion.id,{options:{...activeQuestion.options,[k]:e.target.value}})} placeholder={`选项 ${k}`}/></label>)}</div><div className="two-col"><label>正确答案<select value={activeQuestion.answer} onChange={e=>update(activeQuestion.id,{answer:e.target.value})}><option value="">未确认</option>{['A','B','C'].map(k=><option key={k}>{k}</option>)}</select></label><label>题型<input value={activeQuestion.questionType} onChange={e=>update(activeQuestion.id,{questionType:e.target.value})}/></label></div><label>已有解析<textarea rows={3} value={activeQuestion.explanation} onChange={e=>update(activeQuestion.id,{explanation:e.target.value})} placeholder="可填写教材解析或教师备注"/></label><details><summary>查看原始提取文本</summary><pre className="raw-text">{activeQuestion.rawText}</pre></details><div className="editor-actions"><button className="btn secondary" onClick={()=>update(activeQuestion.id,{status:'queued'})}>加入队列</button><button className="btn primary" onClick={()=>generate(activeQuestion)} disabled={!activeQuestion.stem.trim()||activeQuestion.status==='generating'}>✦ 生成教学内容</button></div>{activeQuestion.error&&<div className="error-box">{activeQuestion.error}</div>}</>:<div className="empty large">选择一道题，或导入新的练习材料。</div>}</section></div>}
  {tab==='preview'&&<section className="panel preview-panel">{previewQuestion?.teaching?<><div className="panel-head"><div><h3>教学内容预览</h3><small>生成结果可继续用于课件、HTML 和视频导出</small></div><div className="inline-actions"><button className="btn secondary" onClick={()=>makePptx(previewQuestion)}>下载 PPTX</button><button className="btn secondary" onClick={()=>makeHtml(previewQuestion)}>下载 HTML</button><button className="btn secondary" onClick={()=>makeAudio(previewQuestion)} disabled={audioBusy}>{audioBusy?'试听音频生成中…':'单独生成试听'}</button><label className="video-format-control"><span>视频导出格式</span><select value={videoFormat} onChange={e=>setVideoFormat(e.target.value as 'mp4'|'webm')}><option value="webm">WebM（快速）</option><option value="mp4">MP4（H.264 转码）</option></select></label><button className="btn primary" onClick={()=>makeVideo(previewQuestion)}>生成视频</button></div></div><div className="edit-content-panel"><h3>题干与选项（修改后同步用于 PPT、试听和视频）</h3><label>题干<textarea rows={3} value={previewQuestion.stem} onChange={e=>update(previewQuestion.id,{stem:e.target.value})}/></label><div className="option-grid">{(['A','B','C'] as const).map(k=><label key={k}><span className="option-label">{k}</span><input value={previewQuestion.options[k]} onChange={e=>update(previewQuestion.id,{options:{...previewQuestion.options,[k]:e.target.value}})}/></label>)}</div><h3>教学解析（修改后同步用于 PPT、试听和视频）</h3><label>开场说明<textarea rows={2} value={previewQuestion.teaching.intro} onChange={e=>updateTeaching(previewQuestion.id,{intro:e.target.value})}/></label><label>考点总说明<textarea rows={3} value={previewQuestion.teaching.explanation} onChange={e=>updateTeaching(previewQuestion.id,{explanation:e.target.value})}/></label><h3>选项辨析</h3>{(['A','B','C'] as const).map(k=><label key={k}>{k} 选项辨析<textarea rows={2} value={previewQuestion.teaching!.options[k]} onChange={e=>updateTeaching(previewQuestion.id,{options:{...previewQuestion.teaching!.options,[k]:e.target.value}})}/></label>)}<label>答案揭晓<textarea rows={2} value={previewQuestion.teaching.answerReveal} onChange={e=>updateTeaching(previewQuestion.id,{answerReveal:e.target.value})}/></label><h3>知识卡片（四张均可编辑；视频沿用原版的前三张讲解节奏）</h3><div className="card-grid">{previewQuestion.teaching.cards.map((c,i)=><article className="knowledge-card" key={i}><small>{c.kind}</small><label>卡片标题<input value={c.title} onChange={e=>updateTeaching(previewQuestion.id,{cards:previewQuestion.teaching!.cards.map((card,index)=>index===i?{...card,title:e.target.value}:card)})}/></label><label>卡片内容<textarea rows={3} value={c.content} onChange={e=>updateTeaching(previewQuestion.id,{cards:previewQuestion.teaching!.cards.map((card,index)=>index===i?{...card,content:e.target.value}:card)})}/></label></article>)}</div></div><details className="quality-report"><summary>教学内容结构检查（12 项）</summary><ul>{getContentQualityChecks(previewQuestion).map((check,index)=><li key={index}><span className={check.passed?'check-pass':'check-fail'}>{check.passed?'✓':'!'}</span><span><b>{check.label}</b><small>{check.detail}</small></span></li>)}</ul><p>此报告只检查内容完整性，不代表答案、语法或教学解释已通过事实核验，请教师对照教材复核。</p></details>{audioUrl&&audioForQuestion===previewQuestion.id&&<div className="audio-preview"><h3>配音试听</h3><audio controls src={audioUrl}/><a href={audioUrl} download={`KET-${previewQuestion.id.slice(0,6)}.wav`}>下载 MP3</a></div>}</>:<div className="empty large">请先选择题目并生成教学内容。</div>}</section>}
  {tab==='tasks'&&<div className="task-layout"><section className="panel"><div className="panel-head"><div><h3>任务队列</h3><small>任务保存在当前浏览器 IndexedDB 中</small></div><div className="inline-actions"><button className="btn secondary" onClick={()=>{stopRef.current=true;setNotice('已请求暂停：当前正在处理的题目完成后停止。')}} disabled={!queueRunning}>暂停</button><button className="btn secondary" onClick={exportBatch} disabled={!counts.ready}>打包已完成成品</button><button className="btn primary" onClick={queueAll} disabled={queueRunning||!questions.some(q=>q.status!=='ready')}>开始批量制作</button></div></div><div className="progress-track"><div style={{width:`${counts.all?counts.ready/counts.all*100:0}%`}}/></div><p className="muted">已完成 {counts.ready} / {counts.all} · 失败 {counts.failed} · 排队/处理中 {counts.queued}</p>{questions.map(q=><div className="task-row" key={q.id}><div><b>{q.stem||'未命名题目'}</b><small>{q.status==='ready'?'已完成':q.status==='failed'?`失败：${q.error||''}`:q.status==='generating'?'生成中':q.status==='queued'?'等待处理':'尚未加入队列'}</small></div><button className="text-btn" onClick={()=>{setActive(q.id);setTab('questions')}}>查看</button></div>)}</section><section className="panel"><div className="panel-head"><div><h3>导入文件</h3><small>当前会话的文件处理记录</small></div></div>{files.map((f,i)=><div className="file-row" key={`${f.name}-${i}`}><span className="file-icon">▤</span><div><b>{f.name}</b><small>{fmt(f.size)} · {f.status}</small></div></div>)}{!files.length&&<div className="empty">尚未导入文件。</div>}<p className="hint">支持 DOCX、文字型 PDF 和 TXT。扫描版 PDF 暂不含 OCR。</p></section></div>}
  <footer> KET Studio · 教学内容由 AI 辅助生成，请教师核对答案与讲解准确性。</footer></section></main>
}
