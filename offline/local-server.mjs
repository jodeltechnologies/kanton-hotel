// Loopback-only staging API. Never expose it to the hotel LAN until trusted
// HTTPS, a private network firewall and production enrollment are implemented.
import { createServer } from 'node:http';
import { LocalStore } from './local-store.mjs';
import { createCloudTransport } from './cloud-transport.mjs';
import { syncPending } from './sync-worker.mjs';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const COOKIE='kanton_local_session';
const errorStatus=(error)=> /Authentication required|Invalid login/.test(error.message)?401:
  /Permission denied/.test(error.message)?403:/not found/.test(error.message)?404:400;
function send(res,status,body,headers={}){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',...headers});
  res.end(JSON.stringify(body));
}
function tokenOf(req){
  return (req.headers.cookie??'').split(';').map(s=>s.trim()).find(s=>s.startsWith(COOKIE+'='))?.slice(COOKIE.length+1);
}
async function readJSON(req){
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']??'')) throw Error('JSON required');
  let size=0; const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>16384)throw Error('Request too large');chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
export function createLocalServer(store,status=()=>({mode:"local-staging",cloudSync:false,state:"local-only"})){
  const failures=new Map();
  const server=createServer({requestTimeout:10000,headersTimeout:5000},async(req,res)=>{
    try{
      const address=server.address();
      const host='127.0.0.1:'+address.port;
      if(req.headers.host!==host) return send(res,403,{error:'Invalid host'});
      const url=new URL(req.url,'http://'+host);
      if(req.method==='POST'&&req.headers.origin!=='http://'+host)
        return send(res,403,{error:'Same-origin request required'});
      const assets={'/':['pilot.html','text/html'],'/pilot.css':['pilot.css','text/css'],'/pilot.js':['pilot.js','application/javascript'],'/logo.png':['../public/logo.png','image/png']};
      if(req.method==='GET'&&Object.hasOwn(assets,url.pathname)){
        const [file,type]=assets[url.pathname];
        res.writeHead(200,{'Content-Type':type==='image/png'?type:type+'; charset=utf-8','Cache-Control':'no-store',
          'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
          'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"});
        return res.end(readFileSync(new URL(file,import.meta.url)));
      }
      const token=tokenOf(req);
      if(req.method==='GET'&&url.pathname==='/health')return send(res,200,status());
      if(req.method==='POST'&&url.pathname==='/login'){
        const input=await readJSON(req),key=req.socket.remoteAddress??'loopback',time=Date.now();
        let window=failures.get(key);
        if(!window||time-window.start>=60000){window={start:time,attempts:0};failures.set(key,window);}
        if(window.attempts>=5)return send(res,429,{error:'Try again in one minute'});
        window.attempts++;
        const session=store.login(input.username,input.password);
        return send(res,200,{ok:true},{'Set-Cookie':COOKIE+'='+session+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800'});
      }
      if(req.method==='POST'&&url.pathname==='/logout'){
        store.logout(token);
        return send(res,200,{ok:true},{'Set-Cookie':COOKIE+'=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'});
      }
      if(req.method==='GET'&&url.pathname==='/desk')return send(res,200,store.desk(token));
      if(req.method==='GET'&&url.pathname==='/pending')return send(res,200,store.pending(token));
      if(req.method==='GET'&&url.pathname.startsWith('/receipt/'))return send(res,200,store.receipt(token,url.pathname.slice(9)));
      if(req.method==='POST'&&url.pathname==='/operations'){
        const {id,action,input}=await readJSON(req);
        return send(res,200,store.execute(token,id,action,input));
      }
      return send(res,404,{error:'Not found'});
    }catch(error){
      // Don't send SQLite errors with query/record details to a client.
      const message=error.code?.startsWith('SQLITE')?'Local database operation failed':error.message;
      if(!res.headersSent)send(res,errorStatus(error),{error:message});
    }
  });
  return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(!process.argv[2]){console.error('Usage: node offline/local-server.mjs <staging-database-path>');process.exit(1);}
  const store=new LocalStore(resolve(process.argv[2]));
  let syncState={mode:'local-staging',cloudSync:false,state:'local-only'};
  let timer=null,running=false,stopping=false;
  const config=process.env.KANTON_PILOT_DEVICE_FILE;
  if(config){
    if(!resolve(process.argv[2]).endsWith('kanton-synthetic-pilot.sqlite'))throw Error('Cloud pilot accepts synthetic database only');
    const {token}=JSON.parse(readFileSync(config,'utf8'));
    const transport=createCloudTransport({url:'https://hfpacajltgyemwgsjfcc.supabase.co/functions/v1/kanton-offline-sync',token});
    syncState={mode:'local-staging',cloudSync:true,state:'waiting-for-sync'};
    const run=async()=>{
      if(running||stopping)return;
      running=true;
      try {
        const outcome=await syncPending(store,transport);
        syncState={mode:'local-staging',cloudSync:true,state:outcome.status,lastAttempt:new Date().toISOString(),...(outcome.reason?{reason:outcome.reason}:{})};
      }catch{syncState={mode:'local-staging',cloudSync:true,state:'unreachable'};}
      finally{running=false;}
    };
    timer=setInterval(run,15000);void run();
  }
  const server=createLocalServer(store,()=>syncState);
  server.listen(3840,'127.0.0.1',()=>console.log('KANTON reception pilot: http://127.0.0.1:3840/ (no cloud sync)'));
  const close=()=>{stopping=true;if(timer)clearInterval(timer);server.close(()=>{const finish=()=>{if(running)return setTimeout(finish,100);store.close();process.exit(0);};finish();});};
  process.on('SIGINT',close);process.on('SIGTERM',close);
}
