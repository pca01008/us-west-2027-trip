// Real canvas/DOM checks; Storage is an isolated stub and no remote requests are allowed.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import { createBrowserDiagnostics } from './browser-diagnostics.mjs';

const diagnostics = await createBrowserDiagnostics('photos');
const { chromium } = await import(process.argv[2] ? pathToFileURL(process.argv[2]).href : 'playwright');
const source = (await Promise.all(['photo-service.js','photos.js'].map(file=>
  readFile(new URL('../src/app/'+file,import.meta.url),'utf8')))).join('\n');
const server = createServer((req, res) => res.end('<!doctype html><html><body></body></html>'));
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(process.env.PWA_BROWSER_CHANNEL ? {channel:process.env.PWA_BROWSER_CHANNEL} : {}) });
  diagnostics.scenario('canvas encoding, upload and legacy conversion');
  const context = await diagnostics.context(browser);
  await context.route('**/*', route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(origin);
  await page.addScriptTag({ content: `
    const TRIP_ID='us-west-2027',MEDIA_BUCKET='trip-media',OFFLINE_MODE=false,SUPABASE_URL='https://storage.invalid',SUPABASE_PUBLISHABLE_KEY='test-key';
    let operationController=null;
    let operationCancelled=false,operationBusy=false,activeScheduleRow;
    const normalizeState=state=>structuredClone(state),setStatus=()=>{},finishMutation=()=>{},
      updatePhotoMoveButtons=()=>{},decoratePhotoFigure=()=>{},uid=()=>crypto.randomUUID(),
      escapeHtml=value=>String(value).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
    const setOperationBusy=value=>{operationBusy=value;};
    const showChoice=async info=>{throw Error(JSON.stringify(info));};
    const uploads=[];
    const client={auth:{getSession:async()=>({data:{session:{access_token:'test-token'}}})},storage:{from:()=>({getPublicUrl:path=>({data:{publicUrl:'https://storage.invalid/'+path}})})}};
    const fetch=async(url,options)=>{
        if(options.method==='HEAD')return {ok:false,status:404};
        const path=url.split('/object/trip-media/')[1],blob=options.body;
        if(!['image/webp','image/jpeg'].includes(blob.type))throw Error('Unsupported MIME: '+blob.type);
        uploads.push({path,blob,options:{contentType:options.headers['Content-Type']}});return {ok:true,json:async()=>({Key:path})};
    };
    ${source}
    const photoService=createPhotoService({client,TRIP_ID,MEDIA_BUCKET,SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,operationSignal:()=>operationController?.signal});
    const makePhotos=overrides=>createPhotosController({$ : selector=>document.querySelector(selector),OFFLINE_MODE,
      ...photoService,body:document.body,checkpointPendingHistory:()=>{},decorateMapLink:()=>{},decoratePhotoFigure,escapeHtml,finishMutation,
      isOperationBusy:()=>operationBusy,isOperationCancelled:()=>operationCancelled,mapPlaceName:()=>'',
      normalizeState,recordHistory:()=>{},setFieldError:()=>{},setOperationBusy,setStatus,showChoice,showDialog:()=>{},uid,updatePhotoMoveButtons,...overrides});
    const photos=makePhotos();
    window.photoTest={...photoService,...photos,makePhotos,uploads,setRow:photos.selectActiveScheduleRow};
  ` });
  const results = await page.evaluate(async () => {
    const check=(value,message)=>{if(!value)throw Error(message);};
    const api=window.photoTest, nativeToBlob=HTMLCanvasElement.prototype.toBlob;
    const canvas=document.createElement('canvas');canvas.width=2000;canvas.height=1000;
    const ctx=canvas.getContext('2d');ctx.fillStyle='red';ctx.fillRect(1000,0,1000,1000);
    const input=await new Promise(resolve=>nativeToBlob.call(canvas,resolve,'image/png'));
    const oldWebp=await new Promise(resolve=>nativeToBlob.call(canvas,resolve,'image/webp'));
    const oldJpeg=await new Promise(resolve=>nativeToBlob.call(canvas,resolve,'image/jpeg'));
    const summary=[];
    for(const fallback of [false,true]){
      const encodes=[];
      HTMLCanvasElement.prototype.toBlob=function(callback,type,quality){
        encodes.push(type);return nativeToBlob.call(this,callback,fallback&&type==='image/webp'?'image/png':type,quality);
      };
      const expected=fallback?'image/jpeg':'image/webp',extension=fallback?'jpg':'webp';
      const row=document.createElement('div');row.innerHTML='<article class="card"><div class="schedule-media-tools"></div></article>';
      document.body.replaceChildren(row);api.setRow(row);api.uploads.length=0;
      await api.attachPhotos([new File([input],'iphone-photo.png',{type:'image/png'})]);
      const figure=row.querySelector('.schedule-photo'),img=figure?.querySelector('img');
      check(figure?.dataset.staged==='true','Photo must remain staged until save');
      check(img.dataset.fullUrl.startsWith('data:'+expected),'Full photo MIME mismatch');
      check(img.src.startsWith('data:'+expected),'Thumbnail MIME mismatch');
      check(api.uploads.length===0,'Attaching must not upload');
      const state={html:row.innerHTML},before=encodes.length;
      const saved=await api.materializeStagedPhotos(state);
      check(encodes.length===before,'Supported staged images must not be re-encoded');
      check(api.uploads.length===2,'Save must upload full and thumbnail');
      check(!saved.html.includes('data-staged'),'Saved photo should no longer be staged');
      check(state.html.includes('data-staged="true"'),'Saving must preserve input draft');
      for(const [index,item] of api.uploads.entries()){
        check(item.path.endsWith('.'+extension),'Storage extension mismatch');
        check(item.options.contentType===expected,'Upload contentType mismatch');
        const bytes=new Uint8Array(await item.blob.arrayBuffer());
        check(fallback?bytes[0]===255&&bytes[1]===216:new TextDecoder().decode(bytes.slice(8,12))==='WEBP','Encoded bytes mismatch');
        const bitmap=await createImageBitmap(item.blob),size=index===0?1600:480;
        check(bitmap.width===size&&bitmap.height===size/2,'Resize mismatch');
        if(fallback){
          const sample=document.createElement('canvas');sample.width=size;sample.height=size/2;
          const sampleCtx=sample.getContext('2d');sampleCtx.drawImage(bitmap,0,0);
          const pixel=sampleCtx.getImageData(10,10,1,1).data;
          check(pixel[0]>245&&pixel[1]>245&&pixel[2]>245&&pixel[3]===255,'Transparent background should be white in JPEG');
        }
        bitmap.close();
      }
      // Old PNG drafts / embedded offline photos must be converted on save too.
      api.uploads.length=0;
      const pngUrl=await api.blobToDataUrl(input);
      await api.materializeStagedPhotos({html:'<figure class="schedule-photo" data-staged="true"><img src="'+pngUrl+'" data-full-url="'+pngUrl+'"></figure>'});
      check(api.uploads.length===2&&api.uploads.every(item=>item.blob.type===expected),'Old PNG draft conversion failed');
      // Saving existing JPEG/WebP on either browser must preserve their bytes and format.
      for(const blob of [oldWebp,oldJpeg]){
        api.uploads.length=0;
        const url=await api.blobToDataUrl(blob);
        const small=await new Promise(resolve=>nativeToBlob.call(canvas,resolve,blob.type,.4));
        const thumbUrl=await api.blobToDataUrl(small),count=encodes.length;
        await api.materializeStagedPhotos({html:'<figure class="schedule-photo"><img src="'+thumbUrl+'" data-full-url="'+url+'"></figure>'});
        check(encodes.length===count,'Existing supported photos were re-encoded');
        check(api.uploads[0].blob.type===blob.type,'Existing format changed');
        check(await api.blobToDataUrl(api.uploads[0].blob)===url,'Existing full photo bytes changed');
      }
      summary.push({mode:fallback?'simulated iPhone WebP fallback':'native WebP',attachSave:'passed',legacyPng:'passed',existingFormats:'passed',dimensionsAndBytes:'passed'});
    }
    HTMLCanvasElement.prototype.toBlob=nativeToBlob;
    return summary;
  });
  assert.equal(results.length, 2);
  diagnostics.scenario('cancel during photo preparation');
  await page.evaluate(async () => {
    const check=(value,message)=>{if(!value)throw Error(message);};
    const encoded=new Blob(['encoded'],{type:'image/webp'});
    const url=document.createElement('canvas').toDataURL('image/webp');
    const priorFile=new File(['input'],'prior.png',{type:'image/png'});
    const nextFile=new File(['input'],'next.png',{type:'image/png'});
    for (const [boundary,offset] of ['full encode','thumbnail encode','full data URL','thumbnail data URL'].entries()){
      for (const withPrior of [false,true]){
        let calls=0,mutations=0,status='';
        operationCancelled=false;
        const stopAt=boundary+1+(withPrior?4:0);
        const started=Promise.withResolvers(),release=Promise.withResolvers();
        const step=async value=>{
          if(++calls===stopAt){started.resolve();await release.promise;}
          return value;
        };
        const photos=window.photoTest.makePhotos({
          compressImage:()=>step(encoded),blobToDataUrl:()=>step(url),
          finishMutation:()=>{mutations++;},setStatus:value=>{status=value;}
        });
        const row=document.createElement('div');
        row.innerHTML='<article class="card"><div class="schedule-media-tools"></div></article>';
        document.body.replaceChildren(row);photos.selectActiveScheduleRow(row);
        const names=()=>Array.from(row.querySelectorAll('figcaption'),caption=>caption.textContent).join(',');
        const pending=photos.attachPhotos(withPrior?[priorFile,nextFile]:[nextFile]);
        await started.promise;
        check(operationBusy&&names()===(withPrior?'prior':''),'Invalid state before '+offset);
        operationCancelled=true;
        release.resolve();
        await pending;
        check(!operationBusy&&calls===stopAt,'Work did not stop after '+offset);
        check(names()===(withPrior?'prior':''),'Canceled attachment mutated gallery after '+offset);
        check(Boolean(row.querySelector('.schedule-gallery'))===withPrior,'Canceled attachment left an empty gallery');
        check(mutations===Number(withPrior)&&status.startsWith('사진 작업 취소'),'Cancellation did not retain prior attachments');
        operationCancelled=false;
        await photos.attachPhotos([nextFile]);
        check(names()===(withPrior?'prior,next':'next')&&!operationBusy,'Retry did not attach after '+offset);
        check(mutations===Number(withPrior)+1,'Retry did not record attachment');
      }
    }
  });
  await page.evaluate(async () => {
    const check=(value,message)=>{if(!value)throw Error(message);};
    let status='편집 모드',notice=null;
    const photos=window.photoTest.makePhotos({
      compressImage:async()=>{throw new Error('지원하지 않는 형식');},
      setOperationBusy:value=>{operationBusy=value;if(!value)status='편집 모드';},
      setStatus:value=>{status=value;},
      showChoice:async info=>{notice=info;}
    });
    const row=document.createElement('div');
    row.innerHTML='<article class="card"><div class="schedule-media-tools"></div></article>';
    document.body.replaceChildren(row);photos.selectActiveScheduleRow(row);
    operationCancelled=false;
    await photos.attachPhotos([new File(['bad'],'broken.bin',{type:'application/octet-stream'})]);
    check(status==='편집 모드','All-failed photo attach must restore non-busy status, got: '+status);
    check(Boolean(notice)&&notice.message.includes('broken.bin'),'All-failed photo attach must still report failures');
    check(!row.querySelector('.schedule-gallery'),'All-failed photo attach must not create an empty gallery');
  });
  await diagnostics.close(context);
  console.log(JSON.stringify(results, null, 2));
  console.log('Photo cancellation: each preparation boundary stops before attachment, retains completed photos and allows retry.');
} catch (error) {
  await diagnostics.fail(error);
  throw error;
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
