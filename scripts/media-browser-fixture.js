/** Explicit preview-transport fixture; model, crop and inference code are real. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { CDPClient, browserPath, pause, root } = require('./cdp-benchmark');
if (!process.argv.includes('--fixture')) throw new Error('This test intercepts preview transport. Explicitly pass --fixture <pilot-directory>. For live checks use live-browser-test.js --media.');
const corpus = path.resolve(process.argv[process.argv.indexOf('--fixture') + 1]);
const rows = JSON.parse(fs.readFileSync(path.join(corpus, 'manifest.json'), 'utf8'));
const samples = [rows.find(row=>row.label==='ai'), rows.find(row=>row.group==='aigvd-real-human'), rows.find(row=>row.group==='hardreal-screenrec-human')];
const videoId = 'abcdefghijk';

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'noslop-media-browser-'));
  let browser, client;
  const frames = [];
  for (const row of samples) {
    const duration = Number(JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','json',path.join(corpus,row.file)],{encoding:'utf8'})).format.duration);
    frames.push([0.15,0.50,0.85].map(fraction=>execFileSync('ffmpeg',['-v','error','-ss',String(duration*fraction),'-i',path.join(corpus,row.file),'-frames:v','1','-vf','scale=512:288','-f','image2pipe','-vcodec','mjpeg','pipe:1'],{maxBuffer:2000000})));
  }
  const files = new Map([
    ['/vendor/onnxruntime/ort.wasm.min.js','vendor/onnxruntime/ort.wasm.min.js'],
    ['/vendor/onnxruntime/ort-wasm-simd-threaded.mjs','vendor/onnxruntime/ort-wasm-simd-threaded.mjs'],
    ['/vendor/onnxruntime/ort-wasm-simd-threaded.wasm','vendor/onnxruntime/ort-wasm-simd-threaded.wasm'],
    ['/models/community-forensics-int8.onnx','models/community-forensics-int8.onnx'],
  ]);
  const server=http.createServer((request,response)=>{
    const url=new URL(request.url,'http://localhost');
    if(url.pathname==='/') {response.setHeader('Content-Type','text/html');response.end('<!doctype html><title>NoSlop media inference fixture</title>');return;}
    if(url.pathname==='/media/worker.js') {
      const sample=Number(url.searchParams.get('sample'));
      const shim=`const realFetch=self.fetch;self.fetch=(url,options)=>{if(String(url).startsWith('https://i.ytimg.com/')){if(options.credentials!=='omit'||options.redirect!=='error')throw Error('Unsafe preview request');const index=Number(new URL(url).pathname.match(/M(\\d)\\.jpg$/)[1]);return realFetch('/frame/${sample}/'+index,options);}return realFetch(url,options);};\n`;
      response.setHeader('Content-Type','text/javascript');response.end(shim+fs.readFileSync(path.join(root,'media/worker.js'),'utf8'));return;
    }
    const match=url.pathname.match(/^\/frame\/(\d)\/(\d)$/);
    if(match&&frames[Number(match[1])]?.[Number(match[2])]) {response.setHeader('Content-Type','image/jpeg');response.end(frames[Number(match[1])][Number(match[2])]);return;}
    const file=files.get(url.pathname);
    if(!file) {response.writeHead(404);response.end();return;}
    response.setHeader('Content-Type',file.endsWith('.wasm')?'application/wasm':file.endsWith('.js')||file.endsWith('.mjs')?'text/javascript':'application/octet-stream');
    fs.createReadStream(path.join(root,file)).pipe(response);
  });
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const url=`http://127.0.0.1:${server.address().port}`;
    browser=spawn(browserPath,['--headless=new','--disable-extensions','--remote-debugging-port=0',`--user-data-dir=${profile}`,'--no-first-run',url],{windowsHide:true,stdio:'ignore'});
    let port;
    for(let i=0;i<100;i++){try{port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];break;}catch{await pause(100);}}
    assert.ok(port);
    const targets=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    client=new CDPClient(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
    await client.connect();
    const results=[];
    for(let sample=0;sample<samples.length;sample++) {
      const result=await client.evaluate(`new Promise((resolve,reject)=>{const worker=new Worker('/media/worker.js?sample=${sample}');const timer=setTimeout(()=>{worker.terminate();reject(Error('Media worker timeout'));},30000);worker.onmessage=event=>{clearTimeout(timer);worker.terminate();resolve(event.data);};worker.onerror=event=>{clearTimeout(timer);worker.terminate();reject(Error(event.message));};worker.postMessage({videoId:'${videoId}',frames:[0,1,2].map(i=>({url:'https://i.ytimg.com/sb/${videoId}/M'+i+'.jpg',x:0,y:0,width:512,height:288,timeSeconds:[0.15,0.5,0.85][i]}))});})`,35000);
      assert.equal(result.status,'analyzed',result.reason);
      assert.equal(result.authorship,'unknown','Model evidence must not assert authorship');
      assert.equal(result.frameScores.length,3);
      assert.ok(result.frameScores.every(score=>Number.isFinite(score)&&score>=0&&score<=1));
      results.push({group:samples[sample].group,src:samples[sample].src,...result});
    }
    const report={scope:'Browser model/crop inference on actual pilot clips, resized into JPEG preview fixtures. YouTube preview transport intercepted explicitly; no live-media claim.',results};
    fs.writeFileSync(path.join(corpus,'browser-results.json'),JSON.stringify(report,null,2)+'\n','utf8');
    console.log(JSON.stringify(report,null,2));
  } finally {
    client?.close();browser?.kill();server.close();await pause(300);
    try{fs.rmSync(profile,{recursive:true,force:true});}catch{/* Browser may still hold a profile lock. */}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
