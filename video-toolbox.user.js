// ==UserScript==
// @name         视频工具箱
// @name:en      Video Toolbox
// @namespace    arena/video-toolbox
// @version      3.23.2
// @updateURL    https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js
// @downloadURL  https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js
// @description  [同步测试版] 看视频与长网页全家桶：根治 hls 破音/机器人声，播放时屏幕常亮，缩放/旋转/翻转画面，YouTube 强制原声音轨 + 2026-12 全链路去广告，全站悬停自动滚屏与一键回顶/回底；Google 搜索结果无限翻页与 uBlacklist 式站点屏蔽（规则可备份到 Drive）；共青春影院影片黑名单与动漫列表自动翻页。
// @author       Arena
// @match        *://*/*
// @run-at       document-start
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_addValueChangeListener
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @grant        window.close
// @connect      www.googleapis.com
// @sandbox      JavaScript
// @require      https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js#sha256=cfc70cc9e9fc63d071919e087670abc760c8fd1bc889b88588026e4d22193bbe
// @license      MIT
// @grant        GM_removeValueChangeListener
// ==/UserScript==
(function(){
'use strict';
const CORE=(function(){
/* Internal prototype only. No Google APIs, no user data, not integrated in userscript. */

const LIMIT=100000, MAX_CLOCK=Number.MAX_SAFE_INTEGER-1, MAX_STAMP=4102444800000;
function validate(op){
  if(!op || typeof op!=='object' || Array.isArray(op)) throw Error('Invalid operation shape');
  const keys=Object.keys(op).sort().join(',');
  if(keys!=='actor,clock,id,kind,title' && keys!=='actor,at,clock,id,kind,title') throw Error('Invalid operation shape');
  if(typeof op.id!=='string'||!/^\d{1,32}$/.test(op.id))throw Error('Invalid video id');
  if(typeof op.actor!=='string'||!/^[a-f0-9]{32}$/.test(op.actor))throw Error('Invalid device id');
  if(!Number.isSafeInteger(op.clock)||op.clock<1||op.clock>MAX_CLOCK)throw Error('Invalid clock');
  if(!['add','remove'].includes(op.kind))throw Error('Invalid operation kind');
  if(typeof op.title!=='string'||op.title.length>200|| (op.kind==='remove'&&op.title!==''))throw Error('Invalid title');
  const out={actor:op.actor,clock:op.clock,id:op.id,kind:op.kind,title:op.title};
  if(op.at!==undefined){
    if(!Number.isFinite(op.at)||op.at<0||op.at>MAX_STAMP)throw Error('Invalid timestamp');
    out.at=Math.round(op.at);
  }
  return out;
}
/* 同一条操作除时间戳外是否一致（升级补录时间后，新旧副本会同时出现）。 */
function sameOp(a,b){
  const x=Object.assign({},a),y=Object.assign({},b);
  delete x.at;delete y.at;
  return JSON.stringify(x)===JSON.stringify(y);
}
function reconcile(prev,op){
  if(!prev||JSON.stringify(prev)===JSON.stringify(op))return op;
  if(!sameOp(prev,op))throw Error('Operation identity collision');
  // 只是时间戳不同：有时间的优先，都有时间取更早的，各端算出的结果一致。
  if(!Number.isFinite(prev.at))return op;
  if(!Number.isFinite(op.at))return prev;
  return prev.at<=op.at?prev:op;
}
function merge(...logs){
  const map=new Map();let count=0;
  for(const log of logs){
    if(!Array.isArray(log))throw Error('Invalid operation log');
    if(log.length>LIMIT)throw Error('Operation limit exceeded');
    for(const raw of log){
      if(++count>LIMIT*10)throw Error('Input limit exceeded');
      const op=validate(raw),key=op.actor+':'+op.clock,prev=map.get(key),next=reconcile(prev,op);
      map.set(key,next);
      if(map.size>LIMIT)throw Error('Operation limit exceeded');
    }
  }
  return [...map.values()].sort((a,b)=>a.clock-b.clock || (a.actor<b.actor?-1:a.actor>b.actor?1:0));
}
/* 给没有时间戳的旧记录补一个时间（同一次升级内保持稳定）。 */
function stamp(log,base){
  const b=Number.isFinite(base)?Math.round(base):Date.now();
  return merge(log).map(function(op){
    return Number.isFinite(op.at)?op:Object.assign({},op,{at:b});
  });
}
function append(log,actor,id,kind,title,at,floor){
  const safe=merge(log);let max=Number.isSafeInteger(floor)&&floor>0?floor:0;
  for(const op of safe)max=Math.max(max,op.clock);
  if(max>=MAX_CLOCK)throw Error('Clock exhausted');
  const stamp=Number.isFinite(at)?Math.round(at):Date.now();
  let op=validate({actor,clock:max+1,id:String(id),kind,title:kind==='remove'?'':String(title||'影片 #'+id).slice(0,200),at:stamp});
  return merge(safe,[op]);
}
function materialize(log){
  const latest=new Map();
  for(const op of merge(log))latest.set(op.id,op);
  return [...latest.values()].filter(x=>x.kind==='add').map(x=>({id:x.id,title:x.title})).sort((a,b)=>a.id.localeCompare(b.id));
}
/* 同一影片只保留最新一条操作：反复增删不会把日志撑大。 */
function compact(log){
  const latest=new Map();
  for(const op of merge(log))latest.set(op.id,op);
  return merge([...latest.values()]);
}
/* 清理“解除记录”（remove）：cutoff 之前（或 allRemoves 时全部）的解除记录直接丢弃。
   没有时间戳的旧记录一律保留，避免升级后误删不可恢复的冲突依据。 */
function prune(log,cutoff,allRemoves){
  return compact(log).filter(function(op){
    if(op.kind!=='remove')return true;
    if(allRemoves===true)return false;
    return !(Number.isFinite(op.at)&&Number.isFinite(cutoff)&&op.at<=cutoff);
  });
}
function newest(log){const safe=merge(log);return safe.length?safe[safe.length-1].clock:0;}
return {validate,merge,append,materialize,compact,prune,newest,stamp};

})();
const UBL=(function(){
/* Internal prototype for search-result block rules (uBlacklist compatible text).
   Only additive/removal operations over rule lines; no network, no page data. */

const LIMIT=20000, MAX_LINE=300, MAX_CLOCK=Number.MAX_SAFE_INTEGER-1, MAX_STAMP=4102444800000;
const SHAPE='actor,clock,kind,line', SHAPE_AT='actor,at,clock,kind,line';
function validate(op){
  if(!op||typeof op!=='object'||Array.isArray(op))throw Error('Invalid rule operation');
  const keys=Object.keys(op).sort().join(',');
  if(keys!==SHAPE&&keys!==SHAPE_AT)throw Error('Invalid rule operation');
  if(typeof op.actor!=='string'||!/^[a-f0-9]{32}$/.test(op.actor))throw Error('Invalid device id');
  if(!Number.isSafeInteger(op.clock)||op.clock<1||op.clock>MAX_CLOCK)throw Error('Invalid clock');
  if(!['add','remove'].includes(op.kind))throw Error('Invalid operation kind');
  if(typeof op.line!=='string'||!op.line||op.line.length>MAX_LINE)throw Error('Invalid rule line');
  const out={actor:op.actor,clock:op.clock,kind:op.kind,line:op.line};
  if(op.at!==undefined){
    if(!Number.isFinite(op.at)||op.at<0||op.at>MAX_STAMP)throw Error('Invalid timestamp');
    out.at=Math.round(op.at);
  }
  return out;
}
/* 同一条规则操作除时间戳外是否一致（升级补录时间后，新旧副本会同时出现）。 */
function sameOp(a,b){
  const x=Object.assign({},a),y=Object.assign({},b);
  delete x.at;delete y.at;
  return JSON.stringify(x)===JSON.stringify(y);
}
function reconcile(prev,op){
  if(!prev||JSON.stringify(prev)===JSON.stringify(op))return op;
  if(!sameOp(prev,op))throw Error('Rule operation collision');
  if(!Number.isFinite(prev.at))return op;
  if(!Number.isFinite(op.at))return prev;
  return prev.at<=op.at?prev:op;
}
function merge(...logs){
  const map=new Map();let count=0;
  for(const log of logs){
    if(!Array.isArray(log))throw Error('Invalid rule log');
    if(log.length>LIMIT)throw Error('Rule operation limit exceeded');
    for(const raw of log){
      if(++count>LIMIT*10)throw Error('Input limit exceeded');
      const op=validate(raw),key=op.actor+':'+op.clock,prev=map.get(key),next=reconcile(prev,op);
      map.set(key,next);
      if(map.size>LIMIT)throw Error('Rule operation limit exceeded');
    }
  }
  return [...map.values()].sort((a,b)=>a.clock-b.clock||(a.actor<b.actor?-1:a.actor>b.actor?1:0));
}
/* 给没有时间戳的旧规则记录补一个时间（同一次升级内保持稳定）。 */
function stamp(log,base){
  const b=Number.isFinite(base)?Math.round(base):Date.now();
  return merge(log).map(function(op){
    return Number.isFinite(op.at)?op:Object.assign({},op,{at:b});
  });
}
function append(log,actor,kind,line,at){
  const safe=merge(log);let max=0;
  for(const op of safe)max=Math.max(max,op.clock);
  if(max>=MAX_CLOCK)throw Error('Clock exhausted');
  const stamp=Number.isFinite(at)?Math.round(at):Date.now();
  return merge(safe,[validate({actor,clock:max+1,kind,line:String(line),at:stamp})]);
}
function materialize(log){
  const latest=new Map();
  for(const op of merge(log))latest.set(op.line,op);
  return [...latest.values()].filter(x=>x.kind==='add').map(x=>x.line);
}
/* 同一行规则只保留最新一条操作；反复屏蔽/解除不会累积。 */
function compact(log){
  const latest=new Map();
  for(const op of merge(log))latest.set(op.line,op);
  return merge([...latest.values()]);
}
/* 丢弃 cutoff 之前（或全部）的解除记录；没时间戳的旧记录保留。 */
function prune(log,cutoff,allRemoves){
  return compact(log).filter(function(op){
    if(op.kind!=='remove')return true;
    if(allRemoves===true)return false;
    return !(Number.isFinite(op.at)&&Number.isFinite(cutoff)&&op.at<=cutoff);
  });
}
function newest(log){const safe=merge(log);return safe.length?safe[safe.length-1].clock:0;}
return {validate,merge,append,materialize,compact,prune,newest,stamp,LIMIT,MAX_LINE};

})();
const DRIVE=(function(){
/* Internal Drive transport prototype. No network unless a request adapter is supplied. */

const MAX_FILES=500, MAX_BYTES=4*1024*1024;
const API='https://www.googleapis.com/drive/v3/files';
const UPLOAD='https://www.googleapis.com/upload/drive/v3/files';
function safeId(s){if(typeof s!=='string'||!/^[a-zA-Z0-9_-]{1,256}$/.test(s))throw Error('Invalid Drive file ID');return s;}
function validDigest(s){if(typeof s!=='string'||!/^[a-f0-9]{64}$/.test(s))throw Error('Invalid snapshot digest');return s;}
class DriveTransport {
  constructor(request,token){if(typeof request!=='function'||typeof token!=='string'||!token)throw Error('Invalid request adapter');this.request=request;this.token=token;}
  async call(method,url,body,contentType){
    const r=await this.request({method,url,headers:{Authorization:'Bearer '+this.token,...(contentType?{'Content-Type':contentType}:{})},body});
    if(!r||!Number.isInteger(r.status))throw Error('Network request failed');
    if(r.status===401)throw Error('Google authorization expired');
    if(r.status<200||r.status>=300)throw Error('Drive HTTP '+r.status);
    if(typeof r.text!=='string'||r.text.length>MAX_BYTES)throw Error('Drive response too large or invalid');
    if(r.text==='')return null;
    try{return JSON.parse(r.text)}catch(_){throw Error('Invalid Drive response');}
  }
  async listSnapshots(folder,propKey,propValue){
    safeId(folder);
    const key=propKey===undefined?'vtbSnapshot':propKey,value=propValue===undefined?'v1':propValue;
    if(typeof key!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(key))throw Error('Invalid snapshot property');
    if(typeof value!=='string'||!/^[A-Za-z0-9_-]{1,40}$/.test(value))throw Error('Invalid snapshot property value');
    let files=[],page=null,seen=new Set(),pages=0;
    do{
      if(++pages>500)throw Error('Too many listing pages; sync stopped');
      const q="'"+folder+"' in parents and trashed = false and appProperties has { key='"+key+"' and value='"+value+"' }";
      const args=new URLSearchParams({q,fields:'nextPageToken,files(id,name,modifiedTime,appProperties)',pageSize:'100'});if(page)args.set('pageToken',page);
      const data=await this.call('GET',API+'?'+args);
      if(!Array.isArray(data.files))throw Error('Invalid Drive listing');
      for(const file of data.files){safeId(file.id);if(seen.has(file.id))throw Error('Duplicate Drive listing');seen.add(file.id);files.push(file);if(files.length>MAX_FILES)throw Error('Too many snapshots; sync stopped');}
      page=data.nextPageToken||null;if(page!==null && (typeof page!=='string'||page.length>1024))throw Error('Invalid page token');
      if(page && seen.has('page:'+page))throw Error('Pagination cycle');if(page)seen.add('page:'+page);
    }while(page);
    return files;
  }
  async readSnapshot(fileId){safeId(fileId);return this.call('GET',API+'/'+encodeURIComponent(fileId)+'?alt=media');}
  async deleteSnapshot(fileId){safeId(fileId);await this.call('DELETE',API+'/'+encodeURIComponent(fileId)+'?fields=id');return true;}
  async readAll(folder,validate,propKey,propValue){
    if(typeof validate!=='function')throw Error('Missing snapshot validator');
    const files=await this.listSnapshots(folder,propKey,propValue),values=[];
    for(const file of files)values.push(validate(await this.readSnapshot(file.id)));
    return values;
  }
  async createSnapshot(folder,snapshot,digest,options){
    safeId(folder);validDigest(digest);const data=JSON.stringify(snapshot);if(data.length>MAX_BYTES-2048)throw Error('Snapshot too large');
    const opts=options||{},propKey=opts.propKey===undefined?'vtbSnapshot':opts.propKey,propValue=opts.propValue===undefined?'v1':opts.propValue;
    if(typeof propKey!=='string'||!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(propKey)||typeof propValue!=='string'||!/^[A-Za-z0-9_-]{1,40}$/.test(propValue))throw Error('Invalid snapshot property');
    const baseName=typeof opts.name==='string'&&opts.name?opts.name:'视频工具箱备份';
    // Content-derived idempotency key; concurrent creates can duplicate but cannot overwrite.
    const meta={name:baseName+'-'+digest.slice(0,12)+'.json',mimeType:'application/json',parents:[folder],appProperties:{[propKey]:propValue,vtbDigest:digest}};
    const boundary='vtb_'+digest;const body='--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(meta)+'\r\n--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+data+'\r\n--'+boundary+'--\r\n';
    const result=await this.call('POST',UPLOAD+'?uploadType=multipart&fields=id,name',body,'multipart/related; boundary='+boundary);
    if(!result.id)throw Error('Create result unclear');safeId(result.id);return result;
  }
}
return {DriveTransport,MAX_FILES};

})();
const HANDOFF=(function(){
/* Prototype for token handoff between trusted callback and trusted hidden frame.
   GM storage belongs to this userscript, not the page. No token is sent via DOM events. */

const PREFIX='vtb_token_offer_v1_',ACK='vtb_token_ack_v1_';
const validId=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const MAX_TTL=60*60*1000;
function offerToken(gm,worker,session,token,expires){
  if(!validId(worker)||!validId(session)||typeof token!=='string'||!token||token.length>8192||!Number.isSafeInteger(expires)||expires<=Date.now()||expires>Date.now()+MAX_TTL)throw Error('Invalid token offer');
  gm.set(PREFIX+worker,{worker,session,token,expires});
}
function acceptInTrustedFrame(gm,worker,isTrustedFrame,start){
  if(!isTrustedFrame||!validId(worker)||typeof start!=='function')throw Error('Not a trusted worker frame');
  let taken=false;const key=PREFIX+worker;
  async function receive(_k,_old,value){
    if(taken||!value||value.worker!==worker||!validId(value.session)||typeof value.token!=='string'||!value.token||value.token.length>8192||!Number.isSafeInteger(value.expires)||value.expires<=Date.now()||value.expires>Date.now()+MAX_TTL){
      if(value&&value.worker===worker&&value.expires<=Date.now())gm.del(key);return;
    }
    taken=true;gm.del(key);
    try{await start(value.token,value.session,value.expires);gm.set(ACK+worker,{worker,session:value.session,status:'ready',expires:value.expires});}
    catch(_){gm.set(ACK+worker,{worker,session:value.session,status:'error',expires:value.expires});}
  }
  const listener=gm.listen(key,receive);receive(key,null,gm.get(key,null));
  return ()=>gm.removeListener(listener);
}
function offerAndWait(gm,worker,session,token,expires,timeout=15000){
  if(!Number.isSafeInteger(timeout)||timeout<1||timeout>60000)return Promise.reject(Error('Invalid timeout'));
  if(!validId(worker)||!validId(session))return Promise.reject(Error('Invalid token offer'));
  const ackKey=ACK+worker,offerKey=PREFIX+worker;
  return new Promise((resolve,reject)=>{
    let complete=false,listener,timer;
    function finish(error,value){if(complete)return;complete=true;clearTimeout(timer);gm.removeListener(listener);const offer=gm.get(offerKey,null),ack=gm.get(ackKey,null);if(offer&&offer.session===session)gm.del(offerKey);if(ack&&ack.session===session)gm.del(ackKey);if(error)reject(error);else resolve(value);}
    function check(_key,_old,value){if(!value||value.worker!==worker||value.session!==session)return;if(value.status==='ready')finish(null,true);else if(value.status==='error')finish(Error('Trusted worker failed'));}
    listener=gm.listen(ackKey,check);timer=setTimeout(()=>finish(Error('Trusted worker unavailable')),timeout);
    try{gm.del(ackKey);offerToken(gm,worker,session,token,expires);check(ackKey,null,gm.get(ackKey,null));}catch(e){finish(e);}
  });
}
return {offerToken,offerAndWait,acceptInTrustedFrame};

})();
const MAIL=(function(){
/* Internal prototype for same-userscript GM storage messaging. Never sends tokens. */

const SIGNAL='vtb_worker_signal_v1',PREFIX='vtb_worker_request_v1_',RESULT='vtb_worker_result_v1_';
const valid=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
function makeCaller(gm,session,random,timeout=10000){
  if(!valid(session)||typeof random!=='function')throw Error('Invalid worker session');
  return function(command){
    const id=random();if(!valid(id))return Promise.reject(Error('Invalid request id'));
    const reqKey=PREFIX+id,resultKey=RESULT+id;
    return new Promise((resolve,reject)=>{
      let done=false,listener,timer;
      function finish(result){if(done)return;done=true;clearTimeout(timer);gm.removeListener(listener);gm.del(reqKey);gm.del(resultKey);if(!result)reject(Error('后台连接超时或不可用'));else if(result.session!==session||result.id!==id)reject(Error('Invalid worker response'));else if(result.ok)resolve(result.value);else reject(Error(result.error||'Worker error'));}
      listener=gm.listen(resultKey,(_k,_old,val)=>{if(val)finish(val)});
      timer=setTimeout(()=>finish(null),timeout);
      try{
        gm.set(reqKey,{id,session,at:Date.now(),command});
        gm.set(SIGNAL,{id,session,nonce:random()});
        const response=gm.get(resultKey,null);if(response)finish(response);
      }catch(e){if(!done){done=true;clearTimeout(timer);gm.removeListener(listener);gm.del(reqKey);gm.del(resultKey);reject(e);}}
    });
  };
}
function startWorker(gm,session,handler){
  if(!valid(session)||typeof handler!=='function')throw Error('Invalid worker session');
  let processing=new Set(),closed=false;
  const listener=gm.listen(SIGNAL,async(_key,_old,signal)=>{
    if(closed||!signal||signal.session!==session||!valid(signal.id)||processing.has(signal.id))return;
    const id=signal.id,request=gm.get(PREFIX+id,null);if(!request||request.id!==id||request.session!==session||!Number.isFinite(request.at)||Math.abs(Date.now()-request.at)>60000)return;
    processing.add(id);
    try{let value=await handler(request.command);gm.set(RESULT+id,{id,session,ok:true,value});}
    catch(e){gm.set(RESULT+id,{id,session,ok:false,error:String(e&&e.message||'Worker failure').slice(0,300)});}
    finally{processing.delete(id);}
  });
  return ()=>{closed=true;gm.removeListener(listener);};
}
return {makeCaller,startWorker};

})();
const WORKER=(function(){
/* Internal prototype. The worker is instantiated only on the trusted callback origin.
   The token is held in a closure and never returned by a command. */

const {DriveTransport}=DRIVE;
const core=CORE;
const ruleCore=UBL;
const SCHEMA='vtb-sync-snapshot-v1';
const RULE_SCHEMA='vtb-ubl-snapshot-v1';
function buildWorker(request,token,folder,account,sha256){
  if(typeof folder!=='string'||!/^[\w-]{1,256}$/.test(folder))throw Error('Invalid authorized folder');
  if(typeof account!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(account))throw Error('Invalid Google account identifier');
  if(typeof sha256!=='function')throw Error('Hash implementation missing');
  const drive=new DriveTransport(request,token), allowed=new Set(), ruleAllowed=new Set();
  function keys(obj,expected){if(!obj||Array.isArray(obj)||typeof obj!=='object'||Object.keys(obj).sort().join(',')!==expected)throw Error('Invalid worker command');}
  async function validatedSnapshot(doc,digest){
    if(!doc||Array.isArray(doc)||Object.keys(doc).sort().join(',')!=='operations,schema'||doc.schema!==SCHEMA)throw Error('Invalid backup');
    const ops=core.merge(doc.operations);const clean={schema:SCHEMA,operations:ops};
    if(await sha256(JSON.stringify(clean))!==digest)throw Error('Backup checksum mismatch');return clean;
  }
  async function validatedRuleSnapshot(doc,digest){
    if(!doc||Array.isArray(doc)||Object.keys(doc).sort().join(',')!=='operations,schema'||doc.schema!==RULE_SCHEMA)throw Error('Invalid rules backup');
    const ops=ruleCore.merge(doc.operations);const clean={schema:RULE_SCHEMA,operations:ops};
    if(await sha256(JSON.stringify(clean))!==digest)throw Error('Rules checksum mismatch');return clean;
  }
  return async function(command){
    if(!command||typeof command.action!=='string')throw Error('Invalid worker command');
    if(command.action==='identity'){keys(command,'action');return {account,folder};}
    if(command.action==='list'){
      keys(command,'action');const files=await drive.listSnapshots(folder);allowed.clear();
      for(const f of files){if(!f.appProperties||f.appProperties.vtbSnapshot!=='v1'||!/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest||''))throw Error('Invalid backup metadata');allowed.add(f.id);}
      return files.map(f=>({id:f.id,modifiedTime:f.modifiedTime||'',appProperties:{vtbSnapshot:'v1',vtbDigest:f.appProperties.vtbDigest}}));
    }
    if(command.action==='read'){
      keys(command,'action,id');if(!allowed.has(command.id))throw Error('Backup is not in authorized folder');
      const all=await drive.listSnapshots(folder),file=all.find(x=>x.id===command.id);
      if(!file||!file.appProperties||file.appProperties.vtbSnapshot!=='v1')throw Error('Backup no longer in folder');
      return validatedSnapshot(await drive.readSnapshot(command.id),file.appProperties.vtbDigest);
    }
    if(command.action==='create'){
      keys(command,'action,digest,snapshot');const clean=await validatedSnapshot(command.snapshot,command.digest);
      return drive.createSnapshot(folder,clean,command.digest);
    }
    if(command.action==='rulesList'){
      keys(command,'action');const files=await drive.listSnapshots(folder,'vtbUbl','v1');ruleAllowed.clear();
      for(const f of files){
        if(!f.appProperties||f.appProperties.vtbUbl!=='v1'||!/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest||''))throw Error('Invalid rules metadata');
        ruleAllowed.add(f.id);
      }
      return files.map(f=>({id:f.id,modifiedTime:f.modifiedTime||'',appProperties:{vtbUbl:'v1',vtbDigest:f.appProperties.vtbDigest}}));
    }
    if(command.action==='rulesRead'){
      keys(command,'action,id');if(!ruleAllowed.has(command.id))throw Error('Rules backup is not in authorized folder');
      const all=await drive.listSnapshots(folder,'vtbUbl','v1'),file=all.find(x=>x.id===command.id);
      if(!file||!file.appProperties||file.appProperties.vtbUbl!=='v1')throw Error('Rules backup no longer in folder');
      return validatedRuleSnapshot(await drive.readSnapshot(command.id),file.appProperties.vtbDigest);
    }
    if(command.action==='rulesCreate'){
      keys(command,'action,digest,snapshot');const clean=await validatedRuleSnapshot(command.snapshot,command.digest);
      return drive.createSnapshot(folder,clean,command.digest,{name:'视频工具箱-屏蔽规则',propKey:'vtbUbl',propValue:'v1'});
    }
    // 只允许删除本类型、本文件夹内的旧快照（用于清理过期的解除记录）。
    if(command.action==='delete'){
      keys(command,'action,id');if(!allowed.has(command.id))throw Error('Backup is not in authorized folder');
      await drive.deleteSnapshot(command.id);allowed.delete(command.id);return {deleted:true};
    }
    if(command.action==='rulesDelete'){
      keys(command,'action,id');if(!ruleAllowed.has(command.id))throw Error('Rules backup is not in authorized folder');
      await drive.deleteSnapshot(command.id);ruleAllowed.delete(command.id);return {deleted:true};
    }
    throw Error('Unsupported worker command');
  };
}
return {buildWorker};

})();
const FRAME=(function(){
/* Internal prototype: runs only inside a hidden frame on the approved callback origin. */

const {acceptInTrustedFrame}=HANDOFF;
const {startWorker}=MAIL;
const {buildWorker}=WORKER;
function startTrustedFrame({location,isTop,workerId,gm,request,sha256,random,allowTop}){
  if(!location||location.origin!=='https://gt-not-gd.github.io'||location.pathname!=='/video-toolbox/callback.html')throw Error('Refused untrusted frame');
  // A top-level worker runs only in the dedicated background tab this script opened
  // for its own callback origin; the token still never leaves that origin.
  if(isTop&&allowTop!==true)throw Error('Refused untrusted frame');
  // 告诉发起页「这个 worker 已经跑起来了」，它就不用再开后台标签页。
  try{gm.set('vtb_worker_hello_'+workerId,{at:Date.now(),tab:isTop?1:0});}catch(_){}
  let stopWorker=null,expiryTimer=null,closed=false,generation=0;
  async function initialize(token,session,expires){
    if(closed)throw Error('Worker closed'); const epoch=++generation;
    function driveGet(url){return request({method:'GET',url,headers:{Authorization:'Bearer '+token}}).then(r=>{
      if(r.status===401)throw Error('Authorization expired');
      if(r.status!==200||typeof r.text!=='string'||r.text.length>1024*1024)throw Error('Drive request failed');
      return JSON.parse(r.text);
    });}
    const user=await driveGet('https://www.googleapis.com/drive/v3/about?fields=user(permissionId)');
    const account=user&&user.user&&user.user.permissionId;
    if(typeof account!=='string'||!account)throw Error('Cannot verify Google account');
    const q="trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='vtbFolder' and value='v1' }";
    const query=new URLSearchParams({q,fields:'nextPageToken,files(id)',pageSize:'100'});
    const folders=await driveGet('https://www.googleapis.com/drive/v3/files?'+query);
    if(!folders||!Array.isArray(folders.files)||folders.files.length!==1||folders.nextPageToken)throw Error('Cannot uniquely identify backup folder');
    const folder=folders.files[0].id;
    if(Date.now()>=expires||closed||epoch!==generation)throw Error('Authorization expired or worker replaced');
    if(stopWorker)stopWorker();if(expiryTimer)clearTimeout(expiryTimer);
    const handler=buildWorker(request,token,folder,account,sha256);
    stopWorker=startWorker(gm,session,async command=>{if(Date.now()>=expires)throw Error('Authorization expired');return handler(command);});
    expiryTimer=setTimeout(()=>{if(stopWorker)stopWorker();stopWorker=null;const c=gm.get('vtb_token_cache_v1',null);if(c&&c.expires<=Date.now())gm.del('vtb_token_cache_v1');},Math.max(0,expires-Date.now()));
  }
  const stopHandoff=acceptInTrustedFrame(gm,workerId,true,initialize);
  // Only this trusted frame reads the short-lived extension-storage token cache.
  const cached=gm.get('vtb_token_cache_v1',null);
  if(cached&&typeof cached.token==='string'&&cached.token&&Number.isSafeInteger(cached.expires)&&cached.expires>Date.now()&&cached.expires<=Date.now()+3600000&&typeof random==='function'){
    const session=random();
    initialize(cached.token,session,cached.expires).then(()=>gm.set('vtb_token_ack_v1_'+workerId,{worker:workerId,session,status:'ready',expires:cached.expires})).catch(()=>{});
  }else if(cached)gm.del('vtb_token_cache_v1');
  let closeWatch=null,idleTimer=null;
  if(allowTop===true&&isTop){
    // Background worker tab: closes itself when the toolbox asks, or after a short idle life.
    closeWatch=gm.listen('vtb_worker_close_v1_'+workerId,(_k,_old,value)=>{if(value)try{window.close();}catch(_){}});
    idleTimer=setTimeout(()=>{try{window.close();}catch(_){}},180000);
  }
  return ()=>{closed=true;generation++;if(idleTimer)clearTimeout(idleTimer);if(closeWatch!==null)gm.removeListener(closeWatch);stopHandoff();if(stopWorker)stopWorker();if(expiryTimer)clearTimeout(expiryTimer);};
}
return {startTrustedFrame};

})();
const MIGRATION=(function(){
/* Internal prototype; no access to the current userscript's real storage. */

const core=CORE;
class MigrationConflict extends Error {
  constructor(ids){super('Local entries conflict with cloud removals');this.name='MigrationConflict';this.ids=ids.slice();}
}
function localEntries(input){
  if(!Array.isArray(input)||input.length>100000)throw Error('Local blacklist invalid');
  let ids=new Set(),out=[];
  for(const x of input){
    if(!x||typeof x!=='object'||Array.isArray(x)||typeof x.id!=='string'||!/^\d{1,32}$/.test(x.id)||typeof x.title!=='string'||x.title.length>200)throw Error('Local blacklist invalid');
    if(ids.has(x.id))throw Error('Duplicate local film id');ids.add(x.id);out.push({id:x.id,title:x.title});
  }
  return out;
}
function prepare(local,remote,actor,resolution){
  const entries=localEntries(local),history=core.merge(remote),latest=new Map();
  for(const op of history)latest.set(op.id,op);
  const conflicts=entries.filter(x=>latest.get(x.id)?.kind==='remove').map(x=>x.id);
  if(conflicts.length){
    if(!resolution||!['local','cloud'].includes(resolution.mode)||!Array.isArray(resolution.ids)||JSON.stringify(conflicts.slice().sort())!==JSON.stringify(resolution.ids.slice().sort()))throw new MigrationConflict(conflicts);
  }
  let ops=history;
  for(const item of entries){
    const previous=latest.get(item.id);
    if(!previous||(previous.kind==='remove'&&resolution&&resolution.mode==='local'))ops=core.append(ops,actor,item.id,'add',item.title);
  }
  return ops;
}
async function migrate(storage,actor,local,remote){
  // Read-only computation and validation before any persistent update.
  const combined=prepare(local,remote,actor);
  return storage.transaction(state=>{
    if(state.migrated===true)throw Error('Already migrated');
    if(!Array.isArray(state.operations)||state.operations.length!==0)throw Error('Nonempty local ledger: migration stopped');
    state.operations=combined;state.migrated=true;
    return core.materialize(combined);
  });
}
return {prepare,migrate,MigrationConflict};

})();
const COMMIT=(function(){
/* Prototype write-ahead migration across legacy localStorage and IndexedDB.
   Caller MUST hold a shared cross-tab Web Lock for the complete operation,
   and all blacklist edits must use that same lock. */

const {prepare}=MIGRATION;
const core=CORE;
const KEY='vtb_gqc_blacklist_v1';
function parseLegacy(raw){
  if(raw===null)return [];
  let v;try{v=JSON.parse(raw)}catch(_){throw Error('Legacy blacklist is not valid JSON');}
  if(!Array.isArray(v))throw Error('Legacy blacklist is not an array');return v;
}
async function stage(store,legacy,actor,remote,resolution){
  const before=legacy.getItem(KEY), local=parseLegacy(before), ops=prepare(local,remote,actor,resolution);
  const rows=core.materialize(ops),original=new Map(local.map(x=>[x.id,x]));
  const after=JSON.stringify(rows.map(x=>{const old=original.get(x.id);return {id:x.id,title:x.title,addedAt:old&&Number.isFinite(old.addedAt)?old.addedAt:0};}));
  if(legacy.getItem(KEY)!==before)throw Error('Legacy blacklist changed during migration');
  await store.transaction(state=>{
    if(state.pendingMigration||state.migrated||state.operations.length)throw Error('Migration already started or ledger nonempty');
    state.pendingMigration={before,after,operations:ops};
  });
  return finish(store,legacy);
}
async function finish(store,legacy){
  const pending=await store.transaction(s=>s.pendingMigration||null);if(!pending)return false;
  if(!Array.isArray(pending.operations)||typeof pending.after!=='string'||!(pending.before===null||typeof pending.before==='string'))throw Error('Pending migration is corrupt');
  core.merge(pending.operations);parseLegacy(pending.after);
  const current=legacy.getItem(KEY);
  if(current!==pending.before&&current!==pending.after)throw Error('Local blacklist changed; manual recovery required');
  if(current===pending.before&&current!==pending.after){legacy.setItem(KEY,pending.after);if(legacy.getItem(KEY)!==pending.after)throw Error('Could not verify local save');}
  await store.transaction(state=>{
    if(JSON.stringify(state.pendingMigration)!==JSON.stringify(pending))throw Error('Migration changed during commit');
    if(legacy.getItem(KEY)!==pending.after)throw Error('Local blacklist changed during commit');
    state.operations=pending.operations;state.migrated=true;delete state.pendingMigration;
  });
  return true;
}
return {stage,finish,KEY};

})();
const BIND=(function(){
/* Internal account binding prototype; no account switching or reset yet. */

function validate(id){return typeof id==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(id);}
async function bindAccount(store,account,folder){
  if(!validate(account)||!validate(folder))throw Error('Invalid account or folder');
  return store.transaction(state=>{
    if(state.binding!==undefined){
      if(!state.binding||!validate(state.binding.account)||!validate(state.binding.folder))throw Error('Stored account binding invalid');
      if(state.binding.account!==account)throw Error('Google account changed; sync stopped');
      if(state.binding.folder!==folder)throw Error('Backup folder changed; sync stopped');
      return false;
    }
    state.binding={account,folder};return true;
  });
}
return {bindAccount};

})();
const LIVE=(function(){
/* Internal integration prototype. The caller must serialize blacklist writes with
   the same cross-tab lock used here. No token is passed to this module. */

const core=CORE;
const {stage,finish,KEY}=COMMIT;
const {bindAccount}=BIND;
const SCHEMA='vtb-sync-snapshot-v1';
// 解除记录在云端保留 7 天；超过 7 天没同步的设备直接以云端为准。
const GRACE=7*24*60*60*1000;
function parseLegacy(raw){if(raw===null)return [];let list;try{list=JSON.parse(raw);}catch(_){throw Error('Local blacklist unreadable');}if(!Array.isArray(list)||!list.every(x=>x&&typeof x.id==='string'&&/^\d{1,32}$/.test(x.id)&&typeof x.title==='string'&&x.title.length<=200))throw Error('Local blacklist invalid');return list;}
function equivalent(items,ops){return JSON.stringify(items.map(x=>({id:x.id,title:x.title})).sort((a,b)=>a.id.localeCompare(b.id)))===JSON.stringify(core.materialize(ops));}
async function recoverEdit(store,legacy){
 const p=await store.transaction(s=>s.pendingEdit||null);if(!p)return;
 if(!p||!(typeof p.before==='string'||p.before===null)||typeof p.after!=='string'||!Array.isArray(p.operations)||!equivalent(parseLegacy(p.after),p.operations))throw Error('Local pending edit is invalid');
 const current=legacy.getItem(KEY);if(current!==p.before&&current!==p.after)throw Error('Local blacklist changed during recovery');
 if(current===p.before&&current!==p.after)legacy.setItem(KEY,p.after);
 await store.transaction(s=>{if(JSON.stringify(s.pendingEdit)!==JSON.stringify(p)||legacy.getItem(KEY)!==p.after)throw Error('Pending edit changed');s.operations=p.operations;delete s.pendingEdit;});
}
function createSync({send,store,legacy,lock,sha256,actor,getResolution}){
 if(typeof send!=='function'||!store||!legacy||typeof lock!=='function'||typeof sha256!=='function'||!/^[a-f0-9]{32}$/.test(actor))throw Error('Invalid sync setup');
 let inflight=null;
 async function perform(){
  const identity=await send({action:'identity'});if(!identity||typeof identity.account!=='string'||typeof identity.folder!=='string')throw Error('Google identity unavailable');
  const files=await send({action:'list'});if(!Array.isArray(files))throw Error('Cloud listing invalid');
  const logs=[];for(const f of files){
    if(!f||typeof f.id!=='string'||!f.appProperties||!/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest||''))throw Error('Cloud metadata invalid');
    const doc=await send({action:'read',id:f.id});if(!doc||doc.schema!==SCHEMA||!Array.isArray(doc.operations))throw Error('Cloud snapshot invalid');
    const ops=core.merge(doc.operations),canon={schema:SCHEMA,operations:ops};if(await sha256(JSON.stringify(canon))!==f.appProperties.vtbDigest)throw Error('Cloud snapshot checksum mismatch');logs.push(ops);
  }
  const remote=core.merge(...logs);
  let cloudAt=0;for(const f of files)cloudAt=Math.max(cloudAt,Date.parse(f.modifiedTime||'')||0);
  let dropped=0,backfillAt=0;
  const operations=await lock(async()=>{
    await bindAccount(store,identity.account,identity.folder);
    let state=await store.transaction(s=>s);
    if(state.pendingMigration)await finish(store,legacy);
    await recoverEdit(store,legacy);
    state=await store.transaction(s=>s);
    // 旧版本的数据没有时间戳：补一个“升级时刻”，之后照常参与 7 天清理。
    backfillAt=await store.transaction(s=>{
      if(!Array.isArray(s.operations)||!s.operations.length)return 0;
      const missing=s.operations.filter(op=>!Number.isFinite(op.at)).length;
      if(!missing)return 0;
      s.backfillAt=Number(s.backfillAt)||Date.now();
      s.operations=s.operations.map(op=>Number.isFinite(op.at)?op:Object.assign({},op,{at:s.backfillAt}));
      return s.backfillAt;
    });
    if(backfillAt)state=await store.transaction(s=>s);
    if(!state.migrated){
      await stage(store,legacy,actor,remote,typeof getResolution==='function'?getResolution():null);legacy.setItem('vtb_sync_enabled','1');
      return (await store.transaction(s=>s)).operations;
    }
    const before=legacy.getItem(KEY),items=parseLegacy(before);
    if(!equivalent(items,state.operations))throw Error('Local blacklist differs from journal; sync stopped');
    // 本机超过 7 天没同步、且云端更新：以云端为准，已被清理的解除记录不会把影片带回来。
    const lastSync=Number(state.syncAt)||0,now=Date.now();
    const stale=lastSync>0&&now-lastSync>GRACE&&cloudAt>lastSync;
    let merged;
    if(stale){
      merged=core.compact(remote);
      const known=new Set(remote.map(op=>op.actor+':'+op.clock));
      dropped=core.compact(state.operations).filter(op=>!known.has(op.actor+':'+op.clock)).length;
    }else{
      merged=core.compact(core.merge(state.operations,remote));
    }
    const floor=Math.max(Number(state.clockFloor)||0,core.newest(state.operations),core.newest(remote));
    // 刚补录过时间时也要写回，让名单里的 addedAt 一并补齐。
    if(!backfillAt&&JSON.stringify(merged)===JSON.stringify(core.compact(state.operations))){legacy.setItem('vtb_sync_enabled','1');return merged;}
    const old=new Map(items.map(x=>[x.id,x]));
    const stampTime=backfillAt||now;
    const after=JSON.stringify(core.materialize(merged).map(x=>{
      const prev=old.get(x.id),at=prev&&Number.isFinite(prev.addedAt)&&prev.addedAt>0?prev.addedAt:stampTime;
      return {id:x.id,title:x.title,addedAt:at};
    }));
    await store.transaction(s=>{if(s.pendingEdit||s.pendingMigration||JSON.stringify(s.operations)!==JSON.stringify(state.operations)||legacy.getItem(KEY)!==before)throw Error('Local blacklist changed');s.pendingEdit={before,after,operations:merged};s.clockFloor=floor;});
    if(legacy.getItem(KEY)!==before)throw Error('Local blacklist changed');legacy.setItem(KEY,after);await recoverEdit(store,legacy);legacy.setItem('vtb_sync_enabled','1');return merged;
  });
  // 云端只保留 7 天内的解除记录。
  const now=Date.now();
  const snapshot={schema:SCHEMA,operations:core.stamp(core.prune(operations,now-GRACE),backfillAt||now)};
  const digest=await sha256(JSON.stringify(snapshot));
  let created=null;
  if(!files.some(f=>f.appProperties.vtbDigest===digest))created=await send({action:'create',snapshot,digest});
  // 旧快照可能还留着过期的解除记录，成功写入后只保留最新一份，避免它们被重新合并。
  for(const f of files){
    if(created&&f.id===created.id)continue;
    if(f.appProperties.vtbDigest===digest)continue;
    try{await send({action:'delete',id:f.id});}catch(_){}
  }
  // 解除记录已经上传：本地不再保留，同时把时钟下限抬高，避免新操作拿回旧编号。
  await lock(async()=>{
    await store.transaction(s=>{
      const floor=Math.max(Number(s.clockFloor)||0,core.newest(s.operations));
      s.operations=core.prune(s.operations,now,true);
      s.clockFloor=floor;s.syncAt=now;
    });
  });
  const latest=await store.transaction(s=>core.merge(s.operations));
  return {items:core.materialize(latest),pending:JSON.stringify(core.materialize(latest))!==JSON.stringify(core.materialize(operations)),dropped:dropped};
 }
 return function sync(){if(inflight)return inflight;inflight=perform().finally(()=>{inflight=null;});return inflight;};
}
return {createSync,recoverEdit};

})();
const PRIVATE_SYNC={workerId:null,session:null,send:null,onReady:null};


/*
 * ───────── 使用说明 ─────────
 * 看视频与长网页全家桶，一个脚本搞定六件事：
 *   A 破音修复 —— 自动把站内过旧的 hls.js（<1.6.0）换成新版，根治
 *     「机器人声 / 声音发哑」（Chromium bug 428740130）；若替换失败，
 *     「声音守护」会实时监听音频，一跑调就自动重建解码，无需刷新。
 *   B 屏幕常亮 —— 视频播放时自动保持屏幕常亮，暂停/结束自动释放。
 *   C 画面调整 —— 在设置抽屉里调：缩放 / 拉伸 / 位移 / 旋转 / 翻转（含内嵌框视频）。
 *   D YT 原声 —— YouTube 上强制播放创作者原始音轨，关闭 AI 自动配音。
 *   E YT 去广告 —— 同步 2026-12 AdGuard BaseFilter 与 uBlock Origin quick-fixes 最新上游规则：
 *     支持 oAEBogYBLg (oaeb) + eAFgAQ 参数轮转、SABR 0x0 假缓冲秒级恢复（无需强跳 RD 电台）、
 *     XHR/Fetch/PBJ/resolve_url 响应裁剪、SSAP 服务端拼接广告跳过、沙盒 iframe 防绕过与原生 toString 伪装。
 *   F 自动滚屏（Auto Scroll 增强版）—— 全站智能悬浮「↑ 回顶部 / ↓ 回底部」双按钮：
 *     点击平滑直达顶/底（连点秒达）、悬停自动匀速滚屏（2~100 无级调速）、支持现代 SPA 内层滚动容器、
 *     支持无限加载瀑布流持续下滑、全屏看视频自动隐藏、支持预设位置切换与按住自由拖拽。
 *
 * 生效范围：A·B·C·F 全站生效（YouTube 原生流自动跳过 hls 替换）；D·E·M 仅在 YouTube 生效；Q 仅在共青春影院生效。
 *   声音守护默认只在 DEFAULT_HOSTS 名单内的站点运行。
 * YouTube 影院模式 = 网页全屏：打开影院模式后播放器铺满第一屏，继续往下滚就能看到简介和评论区；
 *   新版 full-bleed 布局会把 title/简介叠在画面上，这里统一改回「播放器在上、简介评论在下」的排版；
 *   顶栏隐藏、鼠标移到顶部才出现，Esc 临时退出（再点一次影院模式即恢复）。
 *   配置键：vtb_yt_webfs_off（值为 1 关闭）。
 * 共青春影院影院模式：播放页（/bofang/…）自动铺满第一屏，顶栏藏起来（鼠标靠上才出现），往下滚看简介与剧集；
 *   播放器与顶栏按面积/位置自动识别，Esc 可临时退出。配置键：vtb_gqc_webfs_off（值为 1 关闭）。
 * YouTube 首页过滤：首页/订阅页自动隐藏看过的（缩略图有进度条）和会员专享（标题旁有会员徽章）的影片，
 *   列表上方只留「显示看过的 / 显示会员专享」两个按钮（不再显示统计文字），点一下可临时显示。
 *   配置键：vtb_yt_hide_watched_off、vtb_yt_hide_members_off（值为 1 即不隐藏）。
 *
 * 设置：页面右侧有一个贴边小圆球，点它打开「工具箱设置」，点击各功能图标展开对应面板；
 *   每个功能的开关和详细设置均在对应面板中，运行状态与调试位于「状态调试」。
 *   圆球平时有一半藏在浏览器右边，鼠标靠近时慢慢滑出来（不放大），点一下就展开设置；
 *   按住可上下拖动换位置（每个网站分别记住），「状态调试 → 恢复全部默认」会把它放回右侧中间。
 *   设置按域名分别存储。高级用户仍可用 localStorage 直接改键值：
 *   hlsfix_off / hlsfix_nosleep_off / vt_off / ytorig_off / ytad_off / vtb_sc_off（值为 1 即关闭），
 *   vtb_sc_hover_off / vtb_sc_speed / vtb_sc_pos / vtb_sc_xy（自动滚屏配置），
 *   hlsfix_debug（值为 1 开启日志），hlsfix_hosts（JSON 名单，由守护开关自动维护），
 *   vtb_ball_y（圆球竖直位置，像素）、vtb_yt_webfs_off（值为 1 关闭影院模式网页全屏）。
 *
 * 安装：Tampermonkey → 新建或覆盖原「视频工具箱」脚本 → 粘贴本文件全部内容 → 保存，
 *       请同时禁用独立的 hlsfix / 变压器 / YT 原声 / Ad＄Guard YT 7Shield / Auto Scroll 等旧脚本或扩展。
 *       请保持 Tampermonkey「在 iframe 中也运行」为开启状态。
 * 共青春影院黑名单：列表卡片点「屏蔽」，或在详情/播放页打开「影片黑名单」标记当前影片。
 *   按影片编号屏蔽整部作品，隐藏列表卡片而不阻止直接访问，名单仅保存在当前网站浏览器本地。
 *   「暂时显示已屏蔽影片」可在列表标框预览，点卡片上的解除按钮撤销误屏蔽；刷新后自动恢复隐藏。
 * 共青春影院自动翻页：在 /vodshow/ 影片列表页（电影、连续剧、综艺、动漫、分类/地区/年代筛选）生效，
 *   接近列表末尾时追加下一页，并保留原分页供备用。配置键：vtb_gqc_pager_off（值为 1 即暂停）。
 * Google 无限翻页：在 google 域名的 /search 页面，网页、图片、新闻、视频标签页接近结果底部时追加下一页，
 *   保留页面底部原分页；连续加载 5 页后暂停，可点击「继续加载」。
 *   配置键：vtb_g_pager_off（值为 1 即暂停）。
 * 搜索屏蔽（兼容 uBlacklist）：按规则隐藏 Google 搜索结果，规则支持匹配模式 *://*.example.com/*、
 *   正则 /example\.(net|org)/、表达式 host $= ".example.com"，@ 前缀解除屏蔽、@N 前缀高亮。
 *   规则保存在脚本管理器存储（跨 Google 域名共用），可导出／导入 .txt，并可合并到自己的 Google Drive。
 *   配置键：vtb_ubl_off（值为 1 即暂停）、vtb_ubl_buttons_off（值为 1 隐藏结果上的屏蔽按钮）。
 * ────────────────────────────
 */

/* Trusted OAuth callback and hidden worker. No token enters the site DOM. */
(function(){
 const CLIENT='948903110874-lo5bq1ghngv9sljhbt18f2j2jfpeu1lo.apps.googleusercontent.com';
 const REDIRECT='https://gt-not-gd.github.io/video-toolbox/callback.html';
 const SCOPE='https://www.googleapis.com/auth/drive.file',PENDING='oauth_pending',RESULT='oauth_result';
 const callback=location.origin==='https://gt-not-gd.github.io'&&location.pathname==='/video-toolbox/callback.html';
 const STATE_KEY='vtb_drive_state_v1',LINKED_KEY='vtb_drive_linked_v1';
 let top=false;try{top=window.top===window;}catch(_){}
 // Google 拒绝授权请求时会停在自己的错误页（例如回调地址没登记）：
 // 在那里给出中文说明，而不是把一整页英文 400 丢给用户。
 const OAUTH_ERROR=location.origin==='https://accounts.google.com'&&location.pathname==='/signin/oauth/error';
 function explainOauthError(){
   try{
     if(!document.body){document.addEventListener('DOMContentLoaded',explainOauthError,{once:true});return;}
     var text=String(document.body.textContent||'');
     var reason=/redirect_uri_mismatch/.test(location.href+' '+text)
       ? 'Google 控制台里登记的「重定向 URI」和工具箱发去的地址对不上。\n把脚本更新到最新版；或在 Google Cloud Console → 凭据 → 该 OAuth 客户端里加入 ' + REDIRECT
       : (/invalid_client/.test(text)?'OAuth 客户端 ID 无效或已被删除。':'Google 拒绝了这次授权请求。');
     GM_setValue(RESULT,{status:'error',reason:'授权地址未登记',at:Date.now(),nonce:random()});
     var box=document.createElement('div');
     box.setAttribute('data-vtb-oauth-help','');
     box.style.cssText='position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2147483647;max-width:min(92vw,560px);'+
       'padding:14px 16px;border-radius:14px;background:#132b25;color:#dcebe9;border:1px solid rgba(120,220,190,.35);'+
       'box-shadow:0 10px 30px rgba(0,0,0,.45);font:13px/1.7 -apple-system,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif;';
     box.textContent='视频工具箱：Google 授权没有完成。'+reason;
     document.body.appendChild(box);
   }catch(_){}
 }
 // 授权桥在任意顶层页面待命：一次连接后所有网页共用脚本存储里的同一份授权，
 // 不会每换一个页面就要求重新连接 Google。
 if(!callback&&!top)return;
 const gm={get:(k,d)=>GM_getValue(k,d),set:(k,v)=>GM_setValue(k,v),del:k=>GM_deleteValue(k),listen:(k,f)=>GM_addValueChangeListener(k,f),removeListener:id=>GM_removeValueChangeListener(id)};
 const random=()=>{const a=new Uint8Array(16);crypto.getRandomValues(a);return Array.from(a,x=>x.toString(16).padStart(2,'0')).join('');};
 if(OAUTH_ERROR){explainOauthError();return;}
 // 授权回调页真正的 HTML 放在仓库里；仓库改名后旧 Pages 路径会返回 GitHub 的 404，
 // 而脚本仍会在这个 URL 上运行。这里把 404 换成自己的提示页，避免用户看到 GitHub 404。
 function dressCallbackPage(){
   try{
     if(!document.body){document.addEventListener('DOMContentLoaded',dressCallbackPage,{once:true});return;}
     if(/视频工具箱/.test(document.title||''))return; // 仓库提供的真页面，不覆盖
     var style='<style>html{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;'+
       'background:#f3f8f6;color:#173e35;font-family:system-ui,-apple-system,"Microsoft YaHei",sans-serif}'+
       'main{width:min(100%,480px);padding:30px;border:1px solid #d4e6df;border-radius:18px;background:#fff;box-shadow:0 12px 38px #173e3510}'+
       '.l{margin:0 0 12px;color:#488c79;font-size:12px;font-weight:700;letter-spacing:.12em}'+
       'h1{margin:0 0 14px;font-size:24px;line-height:1.3}p{margin:10px 0;line-height:1.75;color:#47675e}'+
       '@media (prefers-color-scheme:dark){body{background:#0d1b19}main{background:#172a25;border-color:#315348}'+
       'h1{color:#e7f4ed}p{color:#bdd2c8}}</style>';
     document.head.innerHTML='<meta charset="utf-8"><meta name="referrer" content="no-referrer">'+style;
     document.title='视频工具箱 · Google 授权';
     document.body.innerHTML='<main><p class="l">视频工具箱 · GOOGLE DRIVE</p>'+
       '<h1 id="vtb-oauth-h">正在完成 Google 连接</h1>'+
       '<p id="vtb-oauth-p">这个标签页通常会自动关闭；如果没关闭，请确认上面的结果后手动关闭。</p></main>';
   }catch(_){}
 }
 // 既可写工具自己生成的提示页，也能写仓库里 callback.html 的正文。
 function sayCallback(text,note){
   try{
     var h=document.getElementById('vtb-oauth-h')||document.querySelector('main h1')||document.querySelector('h1');
     if(h&&text)h.textContent=text;
     if(note){
       var p=document.getElementById('vtb-oauth-p')||document.querySelector('main p:not(.label)');
       if(p)p.textContent=note;
     }
   }catch(_){}
 }
 let authFailed=false,silentAuth=false;
 const report=(status,reason)=>{
   GM_setValue(RESULT,{status,reason:reason||'',at:Date.now(),nonce:random()});
   if(status==='error'){authFailed=true;sayCallback('授权未完成'+(reason?'：'+reason:''),'请回到工具箱重新点「连接 Google」。（此标签页不会自动关闭）');}
   else sayCallback('连接完成，正在关闭标签页','可以回到工具箱查看同步状态。');
 };
 const sha=async str=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(str))),x=>x.toString(16).padStart(2,'0')).join('');
 const request=o=>new Promise((resolve,reject)=>GM_xmlhttpRequest({method:o.method,url:o.url,headers:o.headers,data:o.body,timeout:20000,onload:r=>resolve({status:r.status,text:r.responseText}),onerror:()=>reject(Error('网络连接失败')),ontimeout:()=>reject(Error('网络超时'))}));
 if(callback&&!top){
   const workerId=new URLSearchParams(location.hash.slice(1)).get('vtb-worker');
   if(!/^[a-f0-9]{32}$/.test(workerId||''))return;
   try{FRAME.startTrustedFrame({location:{origin:location.origin,pathname:location.pathname},isTop:false,workerId,gm,request,sha256:sha,random});}catch(_){}
   return;
 }
 // Background worker tab, used where the hosting page's CSP blocks a cross-origin iframe.
 if(callback&&top){
   const hp=new URLSearchParams(location.hash.slice(1));
   if(hp.get('vtb-tab')==='1'&&/^[a-f0-9]{32}$/.test(hp.get('vtb-worker')||'')){
     document.title='视频工具箱 · 后台同步';
     try{FRAME.startTrustedFrame({location:{origin:location.origin,pathname:location.pathname},isTop:true,allowTop:true,workerId:hp.get('vtb-worker'),gm,request,sha256:sha,random});}catch(_){}
     return;
   }
 }
 async function callbackTop(){
   const p=new URLSearchParams(location.hash.slice(1));history.replaceState(null,'',location.pathname);
   const pending=GM_getValue(PENDING,null),state=p.get('state');
   silentAuth=!!(pending&&pending.silent);
   if(!pending||pending.state!==state||Date.now()-pending.created>600000){
     document.title='视频工具箱 · 授权未完成';
     authFailed=true;
     sayCallback('没有可用的授权信息，请回到工具箱重新点「连接 Google」');
     return;
   }
   GM_deleteValue(PENDING);
   const token=p.get('access_token'),scope=p.get('scope')||'';
   const gerr=p.get('error');
   if(gerr){report('error',gerr==='interaction_required'||gerr==='login_required'?'Google 需要重新授权':('Google 授权未完成：'+gerr));return;}
   if(!token||!scope.split(' ').includes(SCOPE)){report('error','Google 授权未完成');return;}
   try{
     const query=new URLSearchParams({q:"trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='vtbFolder' and value='v1' }",fields:'nextPageToken,files(id,name)',pageSize:'100'});
     let res=await request({method:'GET',url:'https://www.googleapis.com/drive/v3/files?'+query,headers:{Authorization:'Bearer '+token}});
     if(res.status!==200)throw Error('Drive HTTP '+res.status);let data=JSON.parse(res.text);
     if(!Array.isArray(data.files)||data.files.length>1||data.nextPageToken)throw Error('无法确认唯一的工具箱文件夹');
     let state='existing',folderId=(data.files[0]&&data.files[0].id)||'';
     if(!data.files.length){
       res=await request({method:'POST',url:'https://www.googleapis.com/drive/v3/files?fields=id,name',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({name:'视频工具箱',mimeType:'application/vnd.google-apps.folder',appProperties:{vtbFolder:'v1'}})});
       const made=res.status>=200&&res.status<300?JSON.parse(res.text):null;
       if(!made||!made.id)throw Error('创建文件夹失败或结果不明确');
       folderId=made.id;state='created';
     }
     let sec=Number(p.get('expires_in'));if(!Number.isFinite(sec)||sec<1)throw Error('Google 未返回有效令牌时效');
     const expires=Date.now()+Math.min(sec,3590)*1000;
     GM_setValue('vtb_token_cache_v1',{token,expires});
     // 各页面据此直接判定「已连接」，不必等后台页面回报。
     GM_setValue(STATE_KEY,{expires:Math.round(expires),at:Date.now()});
     GM_setValue(LINKED_KEY,true);
     // 记下账号与备份文件夹：之后页面自己就能用 GM 请求直接访问 Drive，不必再开后台页面。
     try{
       const about=await request({method:'GET',url:'https://www.googleapis.com/drive/v3/about?fields=user(permissionId)',headers:{Authorization:'Bearer '+token}});
       const acc=about.status===200?JSON.parse(about.text).user.permissionId:'';
       if(/^[A-Za-z0-9_-]{1,256}$/.test(acc||'')&&/^[A-Za-z0-9_-]{1,256}$/.test(folderId||''))GM_setValue('vtb_drive_scope_v1',{account:acc,folder:folderId});
     }catch(_){}
     report(state);
   }catch(e){report('error',e&&e.message||'连接未完成');}
 }
 // 连接成功后倒数 5 秒再关；用户主动发起的失败留在原地，让用户看清状态。
 function countdownClose(sec,headline,note){
   const done=headline||'连接完成';
   let left=sec;
   (function tick(){
     if(left>0){
       sayCallback(done+'，'+left+' 秒后自动关闭',note||'现在可以回到工具箱查看连接和同步状态。');
       left--;setTimeout(tick,1000);
       return;
     }
     try{window.close();}catch(_){}
     setTimeout(()=>sayCallback(done+'，可以关闭这个标签页','浏览器不允许脚本关闭它，手动关掉即可。'),400);
   })();
 }
 if(callback){
   dressCallbackPage();
   callbackTop().finally(()=>{
     if(authFailed){
       sayCallback('授权未完成',silentAuth?'静默续期没拿到新令牌；这个后台标签页会自行关闭，回到工具箱手动点「连接 Google」即可。':'这个标签页不会自动关闭；处理完再手动关闭即可。');
       // 静默续期是工具箱自己开的页面，失败也别把它留在标签栏里。
       if(silentAuth)countdownClose(5,'授权未完成（静默续期）','静默续期没拿到新令牌，回到工具箱手动点「连接 Google」即可。');
       return;
     }
     countdownClose(5);
   });
   return;
 }
 function emit(v){if(v&&typeof v.status==='string')window.dispatchEvent(new CustomEvent('vtb-google-bridge-status',{detail:JSON.stringify({status:v.status,reason:v.reason||''})}));}
 let activeFrame=null,ackListener=null;
 function resetWorkerSession(){PRIVATE_SYNC.session=null;PRIVATE_SYNC.send=null;PRIVATE_SYNC.expires=null;}
 function notifyReady(){
   const waiters=PRIVATE_SYNC.waiters||[];PRIVATE_SYNC.waiters=[];
   if(typeof PRIVATE_SYNC.onReady==='function')try{PRIVATE_SYNC.onReady();}catch(_){}
   for(const w of waiters){if(w)try{w.resolve(PRIVATE_SYNC.send);}catch(_){}}
 }
 function armAck(wid){
   if(ackListener!==null)gm.removeListener(ackListener);
   ackListener=gm.listen('vtb_token_ack_v1_'+wid,(_key,_old,v,remote)=>{
     if(!remote||!v||v.worker!==wid||v.status!=='ready'||PRIVATE_SYNC.workerId!==wid)return;
     PRIVATE_SYNC.session=v.session;PRIVATE_SYNC.expires=v.expires;PRIVATE_SYNC.send=MAIL.makeCaller(gm,v.session,random,45000);
     cancelFallback();
     try{gm.del('vtb_worker_hello_'+wid);}catch(_){}
     markConnected(v.expires);
     emit({status:'connected',reason:String(v.expires||'')});
     notifyReady();
   });
 }
 function createWorkerFrame(){
   const wid=random();PRIVATE_SYNC.workerId=wid;resetWorkerSession();PRIVATE_SYNC.usedTab=false;
   if(activeFrame)activeFrame.remove();
   const iframe=document.createElement('iframe');iframe.hidden=true;iframe.setAttribute('aria-hidden','true');iframe.src=REDIRECT+'#vtb-worker='+wid;
   (document.body||document.documentElement).appendChild(iframe);activeFrame=iframe;
   armAck(wid);
   return wid;
 }
 function createWorkerTab(wid){
   const id=wid||random();PRIVATE_SYNC.workerId=id;resetWorkerSession();PRIVATE_SYNC.usedTab=true;
   if(activeFrame){activeFrame.remove();activeFrame=null;}
   armAck(id);
   GM_openInTab(REDIRECT+'#vtb-worker='+id+'&vtb-tab=1',{active:false,insert:true,setParent:true});
   return id;
 }
 let workerFallback=null,helloWatch=null;
 function cancelFallback(){
   if(workerFallback){clearTimeout(workerFallback);workerFallback=null;}
   if(helloWatch!==null){try{gm.removeListener(helloWatch);}catch(_){}helloWatch=null;}
 }
 function armWorker(){
   // 只在拿不到本地直连（缺少文件夹信息）时才用：先挂隐藏框架，
   // 框架真的跑起来会写 hello，确认没跑起来才退回一个静默后台标签页。
   const wid=createWorkerFrame();
   cancelFallback();
   const helloKey='vtb_worker_hello_'+wid;
   try{
     if(gm.get(helloKey,null))return wid;
     helloWatch=gm.listen(helloKey,(_k,_old,value,remote)=>{
       if(!remote||!value)return;
       if(value.tab===1)PRIVATE_SYNC.usedTab=true;
       cancelFallback();
     });
   }catch(_){}
   workerFallback=setTimeout(function(){
     workerFallback=null;
     if(PRIVATE_SYNC.send)return;
     try{createWorkerTab(wid);}catch(_){}
   },2500);
   return wid;
 }
 // 页面自己就能用脚本存储里的令牌访问 Drive，所以任何站点都不再预挂隐藏框架：
 // 多一个页面就多一次请求，也更容易和授权标签页抢会话。

 function readDriveState(){
   try{
     const s=GM_getValue(STATE_KEY,null);
     if(!s||typeof s!=='object')return null;
     const expires=Number(s.expires);
     return Number.isFinite(expires)?{expires:expires,at:Number(s.at)||0}:null;
   }catch(_){return null;}
 }
 function markConnected(expires){
   if(!Number.isFinite(expires))return;
   try{GM_setValue(STATE_KEY,{expires:Math.round(expires),at:Date.now()});GM_setValue(LINKED_KEY,true);}catch(_){}
 }
 function markDisconnected(){
   try{GM_deleteValue(STATE_KEY);GM_setValue(LINKED_KEY,false);}catch(_){}
 }
 function linkedOnce(){try{return GM_getValue(LINKED_KEY,false)===true;}catch(_){return false;}}
 function startAuth(silent){
   const state=random();
   // 授权标签页拿到令牌后会写进脚本存储，页面之后直接用 GM 请求访问 Drive，
   // 所以这里不需要预开隐藏框架或后台标签页。
   try{GM_setValue(PENDING,{state:state,created:Date.now(),silent:!!silent});}catch(_){}
   const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
   for(const [k,v] of Object.entries({client_id:CLIENT,redirect_uri:REDIRECT,response_type:'token',scope:SCOPE,state:state,include_granted_scopes:'true'}))url.searchParams.set(k,v);
   // 静默续期：浏览器里已有 Google 登录与授权记录时，不再打扰用户。
   if(silent)url.searchParams.set('prompt','none');
   try{
     GM_openInTab(url.toString(),silent?{active:false,insert:true,setParent:true}:{active:true,insert:true,setParent:true});
     emit({status:silent?'silent':'opened'});
   }catch(_){
     try{GM_deleteValue(PENDING);}catch(e2){}
     if(activeFrame){activeFrame.remove();activeFrame=null;}
     emit({status:'error',reason:'无法打开 Google 授权窗口'});
     return null;
   }
   watchToken();
   return null;
 }
 // 授权标签页只负责把令牌与文件夹写进脚本存储然后自行关闭；
 // 本地页面这边轮询这几项存储，拿到就立刻切成「已连接」。
 let tokenWatch=null;
 function watchToken(){
   if(tokenWatch){clearInterval(tokenWatch);tokenWatch=null;}
   const deadline=Date.now()+180000;
   tokenWatch=setInterval(()=>{
     if(Date.now()>deadline){clearInterval(tokenWatch);tokenWatch=null;return;}
     let ready=false;
     try{
       const c=GM_getValue('vtb_token_cache_v1',null),sc=GM_getValue('vtb_drive_scope_v1',null);
       ready=!!(c&&Number(c.expires)>Date.now()+30000&&sc&&typeof sc.folder==='string'&&sc.folder&&typeof sc.account==='string'&&sc.account);
     }catch(_){ready=false;}
     if(!ready)return;
     clearInterval(tokenWatch);tokenWatch=null;
     // 令牌与文件夹都在：顺手补写连接状态，面板不必等授权页的其它字段。
     try{markConnected(Number(GM_getValue('vtb_token_cache_v1',null).expires));}catch(_){}
     emit({status:'connected'});
   },700);
 }
 PRIVATE_SYNC.waiters=PRIVATE_SYNC.waiters||[];
 PRIVATE_SYNC.authWaiters=PRIVATE_SYNC.authWaiters||[];
 function failAuthWaiters(reason){
   const list=PRIVATE_SYNC.authWaiters||[];
   PRIVATE_SYNC.authWaiters=[];
   for(const w of list){try{w.reject(Error(reason||'Google 授权未完成'));}catch(_){}}
 }
 function waitReady(wait,forAuth){
   return new Promise((resolve,reject)=>{
     let settled=false,timer=null;
     const entry={
       resolve:function(send){finish(null,send);},
       reject:function(err){finish(err||Error('授权未完成'));}
     };
     function cleanup(){
       if(timer)clearTimeout(timer);
       PRIVATE_SYNC.waiters=(PRIVATE_SYNC.waiters||[]).filter(x=>x!==entry);
       PRIVATE_SYNC.authWaiters=(PRIVATE_SYNC.authWaiters||[]).filter(x=>x!==entry);
     }
     function finish(error,value){
       if(settled)return;settled=true;cleanup();
       if(error&&PRIVATE_SYNC.usedTab&&PRIVATE_SYNC.workerId){
         // 连不上时不要把后台标签页留在那里。
         try{GM_setValue('vtb_worker_close_v1_'+PRIVATE_SYNC.workerId,{at:Date.now()});}catch(_){}
       }
       if(error)reject(error);else resolve(value);
     }
     PRIVATE_SYNC.waiters.push(entry);
     if(forAuth)PRIVATE_SYNC.authWaiters.push(entry);
     timer=setTimeout(()=>finish(Error(forAuth?'Google 续期超时，请手动连接':'后台连接超时，请检查脚本管理器是否允许新标签页')),wait);
   });
 }
 GM_addValueChangeListener(RESULT,(_k,_old,v,remote)=>{
   if(!remote)return;
   emit(v);
   if(v&&v.status==='error'){
     // Google 明确要求重新授权时不再反复静默尝试，避免每次同步都弹后台标签页。
     if(/重新授权|interaction_required|login_required/i.test(String(v.reason||'')))markDisconnected();
     failAuthWaiters(v.reason||'Google 授权未完成');
   }
 });
 window.addEventListener('vtb-google-bridge-connect',()=>{startAuth(false);});
 window.addEventListener('vtb-google-bridge-silent',()=>{startAuth(true);});
 window.addEventListener('vtb-google-bridge-cancel',()=>{
   try{GM_deleteValue(PENDING);GM_deleteValue('vtb_token_cache_v1');}catch(_){}
   if(activeFrame){activeFrame.remove();activeFrame=null;}
   resetWorkerSession();cancelFallback();
   if(PRIVATE_SYNC.usedTab&&PRIVATE_SYNC.workerId)try{GM_setValue('vtb_worker_close_v1_'+PRIVATE_SYNC.workerId,{at:Date.now()});}catch(_){}
   PRIVATE_SYNC.usedTab=false;
   markDisconnected();
   emit({status:'cancelled'});
 });

 // 旧版本可能只留下令牌缓存：升级后直接据此显示「已连接」，不要求用户重连。
 (function seedFromTokenCache(){
   try{
     if(readDriveState())return;
     const c=GM_getValue('vtb_token_cache_v1',null);
     const exp=c&&Number(c.expires);
     if(Number.isFinite(exp)&&exp>Date.now()+120000)markConnected(exp);
   }catch(_){}
 })();

 // 令牌与备份文件夹都在脚本存储里：直接用 GM 请求访问 Drive，不必再开任何后台页面。
 // 令牌只在扩展存储与本函数之间流动，不会进入网页 DOM。
 const ID_OK=/^[A-Za-z0-9_-]{1,256}$/;
 function tokenNow(){
   try{
     const c=GM_getValue('vtb_token_cache_v1',null),exp=c&&Number(c.expires);
     if(!c||typeof c.token!=='string'||!c.token)return null;
     if(!Number.isFinite(exp)||exp<Date.now()+60000)return null;
     return {token:c.token,expires:exp};
   }catch(_){return null;}
 }
 function scopeNow(){
   try{
     const sc=GM_getValue('vtb_drive_scope_v1',null);
     if(!sc||typeof sc.account!=='string'||typeof sc.folder!=='string')return null;
     return ID_OK.test(sc.account)&&ID_OK.test(sc.folder)?{account:sc.account,folder:sc.folder}:null;
   }catch(_){return null;}
 }
 function localSend(){
   const t=tokenNow(),sc=scopeNow();
   if(!t||!sc)return null;
   let handler=null;
   return async function(command){
     if(Date.now()>t.expires)throw Error('Authorization expired');
     if(!handler)handler=WORKER.buildWorker(request,t.token,sc.folder,sc.account,sha);
     return handler(command);
   };
 }
 // 旧版本只留了令牌、没留文件夹信息时，页面自己补查一次，仍然不用开后台页面。
 async function repairScope(){
   const t=tokenNow();
   if(!t)return false;
   try{
     const about=await request({method:'GET',url:'https://www.googleapis.com/drive/v3/about?fields=user(permissionId)',headers:{Authorization:'Bearer '+t.token}});
     const acc=about.status===200?JSON.parse(about.text).user.permissionId:'';
     const q="trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='vtbFolder' and value='v1' }";
     const res=await request({method:'GET',url:'https://www.googleapis.com/drive/v3/files?'+new URLSearchParams({q:q,fields:'nextPageToken,files(id)',pageSize:'100'}),headers:{Authorization:'Bearer '+t.token}});
     if(res.status!==200)return false;
     const data=JSON.parse(res.text);
     const files=Array.isArray(data.files)?data.files:[];
     const folder=files.length===1&&!data.nextPageToken&&files[0]?files[0].id:'';
     if(!ID_OK.test(acc||'')||!ID_OK.test(folder||''))return false;
     GM_setValue('vtb_drive_scope_v1',{account:acc,folder:folder});
     return true;
   }catch(_){return false;}
 }
 let repairing=null,repairAt=0;
 function waitForLocal(ms){
   return new Promise((resolve,reject)=>{
     const deadline=Date.now()+ms;
     (function tick(){
       const send=localSend();
       if(send)return resolve(send);
       if(Date.now()>=deadline)return reject(Error('Google 授权未完成或已过期'));
       // 缺文件夹信息时补查一次即可，失败也别每 400 毫秒捶一次 Google。
       if(!scopeNow()&&tokenNow()&&!repairing&&Date.now()-repairAt>4000){
         repairAt=Date.now();
         repairing=repairScope().then(ok=>{repairing=null;return ok;}).catch(()=>{repairing=null;return false;});
       }
       setTimeout(tick,400);
     })();
   });
 }

 /* 会话获取：先用浏览器里留存的授权，过期后自动静默续期。 */
 PRIVATE_SYNC.ensureSession=function(timeout){
   if(PRIVATE_SYNC.send&&PRIVATE_SYNC.session){
     // 直连会话跟着令牌走：令牌快过期或已过期就作废，走下面的续期流程。
     if(PRIVATE_SYNC.session==='local'&&!(tokenNow()&&scopeNow())){PRIVATE_SYNC.send=null;PRIVATE_SYNC.session=null;}
     else return Promise.resolve(PRIVATE_SYNC.send);
   }
   const wait=Number.isSafeInteger(timeout)?Math.min(90000,Math.max(4000,timeout)):25000;
   const direct=localSend();
   if(direct){PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=direct;return Promise.resolve(direct);}
   if(tokenNow()){
     // 有令牌但缺文件夹信息（旧版本留下的数据）：页面自己补齐后再直连。
     return repairScope().then(ok=>{
       const send=ok?localSend():null;
       if(send){PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=send;return send;}
       return legacySession(wait);
     });
   }
   if(linkedOnce()){
     // 授权记录还在浏览器里：开一个静默授权页拿新令牌，回调页会补齐令牌与文件夹信息。
     const ready=waitForLocal(Math.max(wait,20000));
     startAuth(true);
     return ready.then(send=>{PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=send;return send;});
   }
   const st=readDriveState();
   if(st&&st.expires>Date.now()+120000)return legacySession(wait);
   return Promise.reject(Error('尚未连接 Google，请先在「云端备份」里连接一次'));
 };
 // 只有旧数据完全拿不到令牌时才需要后台页面（隐藏框架，必要时退回静默标签页）。
 function legacySession(wait){
   const ready=waitReady(wait,false);
   try{armWorker();}catch(e){cancelFallback();return Promise.reject(e);}
   return ready;
 }
 PRIVATE_SYNC.readState=readDriveState;
 PRIVATE_SYNC.connect=function(silent){return startAuth(!!silent);};
 PRIVATE_SYNC.releaseSession=function(){
   if(PRIVATE_SYNC.usedTab&&PRIVATE_SYNC.workerId){
     try{GM_setValue('vtb_worker_close_v1_'+PRIVATE_SYNC.workerId,{at:Date.now()});}catch(_){}
     PRIVATE_SYNC.workerId=null;resetWorkerSession();PRIVATE_SYNC.usedTab=false;
   }
 };
})();


(function () {
  'use strict';

  if (location.origin === 'https://gt-not-gd.github.io' && location.pathname === '/video-toolbox/callback.html') return;

  var VTB_VERSION = '3.23.2';
  var win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (!win || win.__VTB_BOOTED__) return;
  try {
    Object.defineProperty(win, '__VTB_BOOTED__', {
      value: VTB_VERSION, writable: false, enumerable: false, configurable: true
    });
  } catch (e) {
    try { win.__VTB_BOOTED__ = VTB_VERSION; } catch (e2) {}
  }

  /* ── 在 document-start 预先捕获原生 DOM/CSSOM 与 JS/网络接口（早于页面脚本与扩展代理劫持）── */
  var NATIVE_ATTACH_SHADOW = null;
  var NATIVE_ADOPTED_GET = null;
  var NATIVE_ADOPTED_SET = null;
  var NATIVE_REPLACE_SYNC = null;
  try {
    if (typeof Element !== 'undefined' && Element.prototype.attachShadow) {
      NATIVE_ATTACH_SHADOW = Element.prototype.attachShadow;
    }
  } catch (e) {}
  try {
    if (typeof ShadowRoot !== 'undefined') {
      var _asd = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'adoptedStyleSheets');
      if (_asd) {
        NATIVE_ADOPTED_GET = _asd.get || null;
        NATIVE_ADOPTED_SET = _asd.set || null;
      }
    }
  } catch (e) {}
  try {
    if (typeof CSSStyleSheet === 'function' && CSSStyleSheet.prototype && CSSStyleSheet.prototype.replaceSync) {
      NATIVE_REPLACE_SYNC = CSSStyleSheet.prototype.replaceSync;
    }
  } catch (e) {}

  var NATIVE = {
    fetch: win.fetch,
    Request: win.Request,
    Response: win.Response,
    XMLHttpRequest: win.XMLHttpRequest,
    xhrOpen: win.XMLHttpRequest && win.XMLHttpRequest.prototype ? win.XMLHttpRequest.prototype.open : null,
    xhrSend: win.XMLHttpRequest && win.XMLHttpRequest.prototype ? win.XMLHttpRequest.prototype.send : null,
    xhrResponseTextDesc: win.XMLHttpRequest
      ? Object.getOwnPropertyDescriptor(win.XMLHttpRequest.prototype, 'responseText')
      : null,
    xhrResponseDesc: win.XMLHttpRequest
      ? Object.getOwnPropertyDescriptor(win.XMLHttpRequest.prototype, 'response')
      : null,
    jsonParse: win.JSON && win.JSON.parse,
    jsonStringify: win.JSON && win.JSON.stringify,
    textEncode: win.TextEncoder && win.TextEncoder.prototype ? win.TextEncoder.prototype.encode : null,
    promiseThen: win.Promise && win.Promise.prototype ? win.Promise.prototype.then : null,
    fnCall: win.Function && win.Function.prototype ? win.Function.prototype.call : null,
    fnToString: win.Function && win.Function.prototype ? win.Function.prototype.toString : null,
    arrayPush: win.Array && win.Array.prototype ? win.Array.prototype.push : null,
    mapHas: win.Map && win.Map.prototype ? win.Map.prototype.has : null,
    objAssign: win.Object && win.Object.assign,
    defineProperty: win.Object && win.Object.defineProperty,
    getOwnPropDesc: win.Object && win.Object.getOwnPropertyDescriptor,
    hasOwn: (win.Object && win.Object.hasOwn) || function (obj, prop) {
      return Object.prototype.hasOwnProperty.call(obj, prop);
    },
    setTimeout: win.setTimeout ? win.setTimeout.bind(win) : setTimeout,
    setInterval: win.setInterval ? win.setInterval.bind(win) : setInterval,
    clearTimeout: win.clearTimeout ? win.clearTimeout.bind(win) : clearTimeout,
    clearInterval: win.clearInterval ? win.clearInterval.bind(win) : clearInterval,
    visibilityDesc: (function () {
      try {
        var proto = (win.Document && win.Document.prototype) ||
                    (typeof Document !== 'undefined' && Document.prototype);
        return proto ? Object.getOwnPropertyDescriptor(proto, 'visibilityState') : null;
      } catch (e) { return null; }
    })()
  };

  /* ── 原生函数签名伪装保险箱（防 YouTube Function.prototype.toString 反篡改检测）── */
  var CLOAK_MAP = typeof WeakMap === 'function' ? new WeakMap() : null;
  var rawFnToString = NATIVE.fnToString;
  var toStringCloakInstalled = false;

  function registerCloak(wrappedFn, originalFn, fallbackName) {
    if (!CLOAK_MAP || typeof wrappedFn !== 'function') return wrappedFn;
    var nativeStr;
    try {
      nativeStr = typeof originalFn === 'function'
        ? Reflect.apply(rawFnToString, originalFn, [])
        : 'function ' + (fallbackName || wrappedFn.name || '') + '() { [native code] }';
    } catch (e) {
      nativeStr = 'function ' + (fallbackName || '') + '() { [native code] }';
    }
    CLOAK_MAP.set(wrappedFn, nativeStr);
    return wrappedFn;
  }

  function makeProxy(target, handler, fallbackName) {
    var proxied = new Proxy(target, handler);
    return registerCloak(proxied, target, fallbackName);
  }

  function ensureToStringCloak() {
    if (toStringCloakInstalled || !CLOAK_MAP || typeof rawFnToString !== 'function') return;
    toStringCloakInstalled = true;
    var toStringProxy = new Proxy(rawFnToString, {
      apply: function (target, thisArg, args) {
        if (typeof thisArg === 'function' && CLOAK_MAP.has(thisArg)) {
          return CLOAK_MAP.get(thisArg);
        }
        return Reflect.apply(target, thisArg, args);
      }
    });
    registerCloak(toStringProxy, rawFnToString, 'toString');
    try {
      win.Function.prototype.toString = toStringProxy;
    } catch (e) {}
  }

  /* ── 统一存储（localStorage，键名保持向下兼容）── */
  function lsGet(k, dflt) {
    try {
      var v = localStorage.getItem(k);
      return v === null ? dflt : v;
    } catch (e) { return dflt; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, v); } catch (e) {}
  }
  function lsDel(k) {
    try { localStorage.removeItem(k); } catch (e) {}
  }
  /* ── 脚本管理器存储（跨域名共用；用于搜索屏蔽规则等全局数据）── */
  function gmGet(k, dflt) {
    try { return typeof GM_getValue === 'function' ? GM_getValue(k, dflt) : dflt; } catch (e) { return dflt; }
  }
  function gmSet(k, v) {
    try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (e) {}
  }

  var HLSFIX_OFF = lsGet('hlsfix_off', '0') === '1';
  var VT_OFF = lsGet('vt_off', '0') === '1';
  var YT_OFF = lsGet('ytorig_off', '0') === '1';
  var YTAD_OFF = lsGet('ytad_off', '0') === '1';
  var GLOBAL_DEBUG = lsGet('hlsfix_debug', '0') === '1';

  var host = '';
  try { host = win.location.hostname || ''; } catch (e) {}
  var isYouTubeDomain =
    /(^|\.)youtube\.com$/.test(host) ||
    /(^|\.)youtube-nocookie\.com$/.test(host) ||
    /(^|\.)youtubekids\.com$/.test(host);
  var isYouTubeExcluded = host === 'studio.youtube.com' || host === 'accounts.youtube.com';
  var isYouTube = isYouTubeDomain && !isYouTubeExcluded;

  if (isYouTube && (!YT_OFF || !YTAD_OFF)) {
    ensureToStringCloak();
  }

  /* ── 模块状态上报通道（供设置中心读取，不污染页面）── */
  var VTB = { version: VTB_VERSION, a: {}, b: {}, c: {}, e: {}, f: {} };
  try {
    if (!win.__VTB__) {
      Object.defineProperty(win, '__VTB__', {
        value: VTB, writable: false, enumerable: false, configurable: true
      });
    } else {
      VTB = win.__VTB__;
      VTB.version = VTB_VERSION;
      if (!VTB.e) VTB.e = {};
      if (!VTB.f) VTB.f = {};
    }
  } catch (e) { try { win.__VTB__ = VTB; } catch (e2) {} }

  function vtbSet(mod, patch) {
    try {
      var m = VTB[mod] || (VTB[mod] = {});
      for (var k in patch) {
        if (Object.prototype.hasOwnProperty.call(patch, k)) m[k] = patch[k];
      }
      try {
        document.dispatchEvent(new CustomEvent('__vtb_state__'));
      } catch (e2) {}
    } catch (e) {}
  }

  /* ── Trusted Types 安全 HTML 渲染器（兼容 YouTube 严格 CSP require-trusted-types-for 'script'）── */
  var SVG_TAGS = {
    svg: 1, circle: 1, path: 1, g: 1, line: 1, polyline: 1, polygon: 1, rect: 1, ellipse: 1
  };
  var VOID_TAGS = {
    br: 1, hr: 1, img: 1, input: 1, meta: 1, link: 1
  };
  function decodeHtmlEntities(str) {
    return String(str || '').replace(/&(amp|lt|gt|quot|#39);/g, function (_, ent) {
      switch (ent) {
        case 'amp': return '&';
        case 'lt': return '<';
        case 'gt': return '>';
        case 'quot': return '"';
        case '#39': return "'";
        default: return _;
      }
    });
  }
  function setSafeHTML(container, html) {
    if (!container) return;
    var str = String(html == null ? '' : html);
    if (!win.trustedTypes) {
      try {
        container.innerHTML = str;
        return;
      } catch (e) {}
    }
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    if (!str) return;
    var stack = [container];
    var tokenRe = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|([^<]+)/g;
    var attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    var match;
    while ((match = tokenRe.exec(str)) !== null) {
      if (match[5] !== undefined) {
        stack[stack.length - 1].appendChild(document.createTextNode(decodeHtmlEntities(match[5])));
        continue;
      }
      var isClosing = match[1] === '/';
      var rawTag = match[2];
      if (!rawTag) continue;
      var tagLower = rawTag.toLowerCase();
      if (isClosing) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      var isSvg = !!SVG_TAGS[tagLower] || stack[stack.length - 1].namespaceURI === 'http://www.w3.org/2000/svg';
      var node = isSvg
        ? document.createElementNS('http://www.w3.org/2000/svg', tagLower)
        : document.createElement(tagLower);
      var attrChunk = match[3] || '';
      var attrMatch;
      attrRe.lastIndex = 0;
      while ((attrMatch = attrRe.exec(attrChunk)) !== null) {
        var attrName = attrMatch[1];
        if (/^on/i.test(attrName)) continue;
        var rawVal = attrMatch[2] !== undefined ? attrMatch[2]
          : (attrMatch[3] !== undefined ? attrMatch[3]
          : (attrMatch[4] !== undefined ? attrMatch[4] : ''));
        node.setAttribute(attrName, decodeHtmlEntities(rawVal));
      }
      stack[stack.length - 1].appendChild(node);
      var selfClosing = match[4] === '/' || !!VOID_TAGS[tagLower];
      if (!selfClosing) {
        stack.push(node);
      }
    }
  }

  /* ── UI 挂载 + Dark Reader 防御（v4）：Closed Shadow + DR 源码级白名单 + 全继承阻断 ── */
  var DR_MARKER_CSS = '#__darkreader__vtb{}';
  var DR_HOST_CSS =
    ':host{all:initial!important;display:block!important;position:fixed!important;top:0!important;left:0!important;' +
    'width:0!important;height:0!important;overflow:visible!important;z-index:2147483647!important;' +
    'pointer-events:none!important;color-scheme:dark!important;background:transparent!important;border:0!important;' +
    'filter:none!important;-webkit-filter:none!important;transform:none!important;opacity:1!important;' +
    'visibility:visible!important;font-family:-apple-system,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif!important;' +
    'font-size:16px!important;line-height:normal!important;-webkit-text-stroke:0!important;text-shadow:none!important;}';

  var DR_HOST = null;
  var DR_UIROOT = null;
  var DR_SHEET = null;
  var DR_SHEET_CSS = '';
  var DR_HOST_STYLED = false;
  var DR_COUNTER_SHEET = null;
  var DR_COUNTER_EL = null;
  var DR_COUNTER_ON = false;
  var DR_GUARD_ELS = [];
  var DR_GUARD_STARTED = false;
  var DR_COUNTER_ID = 'vtb-dr-counter';

  function protectCSS(css) {
    try {
      var pre = drInShadow() ? ':host ' : 'html body ';
      css = String(css).split('#vtb-').join(pre + '#vtb-');
      var props = 'background(?:-color|-image)?|color(?:-scheme)?' +
        '|border(?:-(?:top|right|bottom|left))?(?:-color)?' +
        '|box-shadow|text-shadow|outline(?:-color)?|fill|stroke|pointer-events';
      return css.replace(
        new RegExp('((?:' + props + ')\\s*:[^;{}!]+?)\\s*(!important)?\\s*(;|\\})', 'g'),
        '$1!important$3'
      );
    } catch (e) { return css; }
  }

  function drReplaceSheet(sheet, css) {
    if (NATIVE_REPLACE_SYNC) {
      try { NATIVE_REPLACE_SYNC.call(sheet, css); return; } catch (e) {}
    }
    sheet.replaceSync(css);
  }
  function drGetSheets(root) {
    if (drInShadow() && NATIVE_ADOPTED_GET) {
      try { return NATIVE_ADOPTED_GET.call(root); } catch (e) {}
    }
    return root.adoptedStyleSheets;
  }
  function drSetSheets(root, list) {
    if (drInShadow() && NATIVE_ADOPTED_SET) {
      try { NATIVE_ADOPTED_SET.call(root, list); } catch (e) {}
    }
    root.adoptedStyleSheets = list;
  }

  function drEnsureConnected() {
    try {
      if (!DR_HOST) return;
      var target = document.documentElement || document.body;
      if (target && DR_HOST.parentNode !== target) target.appendChild(DR_HOST);
    } catch (e) {}
  }

  function drRoot() {
    if (DR_UIROOT) { drEnsureConnected(); return DR_UIROOT; }
    var parent = document.documentElement || document.body;
    if (!parent) return null;
    try {
      var el = null, sr = null;
      try {
        el = document.createElement('vtb-root');
        sr = NATIVE_ATTACH_SHADOW ? NATIVE_ATTACH_SHADOW.call(el, { mode: 'closed' }) : el.attachShadow({ mode: 'closed' });
      } catch (e) {
        el = document.createElement('div');
        try {
          sr = NATIVE_ATTACH_SHADOW ? NATIVE_ATTACH_SHADOW.call(el, { mode: 'closed' }) : el.attachShadow({ mode: 'closed' });
        } catch (e2) { sr = null; }
      }
      if (sr) {
        el.id = 'vtb-root';
        DR_HOST = el;
        DR_UIROOT = sr;
        parent.appendChild(el);
      } else {
        DR_UIROOT = document;
      }
    } catch (e) {
      try { DR_UIROOT = document; } catch (e2) { return null; }
    }
    return DR_UIROOT;
  }
  function drInShadow() {
    try { return !!DR_UIROOT && DR_UIROOT !== document; } catch (e) { return false; }
  }
  function drById(root, id) {
    try {
      if (!root) return null;
      if (root.getElementById) { try { return root.getElementById(id); } catch (e) {} }
      return root.querySelector('#' + id);
    } catch (e) { return null; }
  }
  function drAppend(el) {
    try {
      var r = drRoot();
      if (!r || !el) return false;
      if (r === document) (document.body || document.documentElement).appendChild(el);
      else r.appendChild(el);
      return true;
    } catch (e) { return false; }
  }
  function drHasInvertFilter(el) {
    if (!el) return false;
    var f = '';
    try { f = getComputedStyle(el).filter || el.style.filter || ''; } catch (e) { return false; }
    if (!f || f === 'none') return false;
    if (f.indexOf('invert(') !== -1) return true;
    if (f.indexOf('dark-reader-filter') !== -1) {
      var drs = document.getElementById('dark-reader-style');
      return !drs || String(drs.textContent || '').indexOf('Reverse rule') !== -1;
    }
    return false;
  }
  function drFilterActive() {
    try {
      if (drHasInvertFilter(document.documentElement)) return true;
      if (DR_HOST && document.body && DR_HOST.parentNode === document.body) {
        if (drHasInvertFilter(document.body)) return true;
      }
      return false;
    } catch (e) { return false; }
  }
  function drCounterSync(force) {
    try {
      var root = DR_UIROOT;
      if (!root) return;
      var want = drFilterActive();
      if (!force && want === DR_COUNTER_ON) return;
      DR_COUNTER_ON = want;
      var pre = drInShadow() ? ':host ' : 'html body ';
      var rule = DR_MARKER_CSS + '\n' +
        pre + '#vtb-fab,' + pre + '#vtb-scroll,' + pre + '#vtb-drawer,' + pre + '#vtb-toast,' + pre + '#vtb-htoast' +
        '{filter:invert(1) hue-rotate(180deg)!important;-webkit-filter:invert(1) hue-rotate(180deg)!important;}';
      if (want) {
        if (drAdoptedSupportedOn(root)) {
          if (!DR_COUNTER_SHEET) DR_COUNTER_SHEET = new CSSStyleSheet();
          drReplaceSheet(DR_COUNTER_SHEET, rule);
          var arr = drGetSheets(root), has = false, i;
          for (i = 0; i < arr.length; i++) if (arr[i] === DR_COUNTER_SHEET) { has = true; break; }
          if (!has) {
            var out = [];
            for (i = 0; i < arr.length; i++) out.push(arr[i]);
            out.push(DR_COUNTER_SHEET);
            drSetSheets(root, out);
          }
        } else if (!DR_COUNTER_EL || !DR_COUNTER_EL.parentNode) {
          var c = document.createElement('style');
          c.id = DR_COUNTER_ID;
          c.className = 'stylus';
          c.textContent = rule;
          if (root !== document) root.appendChild(c);
          else (document.head || document.documentElement).appendChild(c);
          DR_COUNTER_EL = c;
          if (root === document) DR_GUARD_ELS.push({ el: c, css: rule });
        }
      } else {
        if (DR_COUNTER_SHEET && drAdoptedSupportedOn(root)) {
          var a2 = drGetSheets(root), o2 = [], k, had = false;
          for (k = 0; k < a2.length; k++) {
            if (a2[k] === DR_COUNTER_SHEET) { had = true; continue; }
            o2.push(a2[k]);
          }
          if (had) drSetSheets(root, o2);
        }
        if (DR_COUNTER_EL && DR_COUNTER_EL.remove) DR_COUNTER_EL.remove();
        DR_COUNTER_EL = null;
      }
    } catch (e) {}
  }
  function drAdoptedSupportedOn(root) {
    try { return (typeof CSSStyleSheet === 'function') && !!root && ('adoptedStyleSheets' in root); }
    catch (e) { return false; }
  }
  function drAdopt(css) {
    var root = drRoot();
    if (!root || !drAdoptedSupportedOn(root)) return false;
    try {
      if (!DR_SHEET_CSS) {
        DR_SHEET_CSS = drInShadow() ? (DR_MARKER_CSS + '\n' + DR_HOST_CSS) : DR_MARKER_CSS;
      }
      if (DR_SHEET_CSS.indexOf(css) === -1) DR_SHEET_CSS += '\n' + css;
      if (!DR_SHEET) {
        DR_SHEET = new CSSStyleSheet();
        drReplaceSheet(DR_SHEET, DR_SHEET_CSS);
        var arr = drGetSheets(root), out = [], i;
        for (i = 0; i < arr.length; i++) out.push(arr[i]);
        out.push(DR_SHEET);
        drSetSheets(root, out);
      } else {
        drReplaceSheet(DR_SHEET, DR_SHEET_CSS);
      }
      return true;
    } catch (e) { return false; }
  }
  function drInstallCSS(id, css) {
    var root = drRoot();
    if (!root) return null;
    var final = protectCSS(css);
    if (drAdopt(final)) { drGuardPrime(); return 'adopted'; }
    try {
      if (drById(root, id)) return 'existed';
      var prefix = '';
      if (drInShadow() && !DR_HOST_STYLED) {
        DR_HOST_STYLED = true;
        prefix = DR_HOST_CSS + '\n';
      }
      var st = document.createElement('style');
      st.id = id;
      st.className = 'stylus';
      st.textContent = prefix + final;
      if (root === document) {
        (document.head || document.documentElement).appendChild(st);
        guardStyleEl(st, st.textContent);
      } else {
        root.appendChild(st);
        drGuardPrime();
      }
      return 'style';
    } catch (e) { return null; }
  }
  function drGuardTick() {
    try {
      drEnsureConnected();
      if (!drInShadow() && DR_GUARD_ELS.length) {
        for (var i = 0; i < DR_GUARD_ELS.length; i++) {
          var rec = DR_GUARD_ELS[i];
          var st = rec && rec.el;
          if (!st || !st.parentNode) continue;
          try { if (st.textContent !== rec.css) st.textContent = rec.css; } catch (e) {}
          var n = st.nextSibling, found = false;
          while (n) {
            if (n.nodeType === 1 && n.tagName === 'STYLE' && String(n.className || '').indexOf('darkreader') !== -1) {
              found = true; break;
            }
            n = n.nextSibling;
          }
          if (found) { try { st.parentNode.appendChild(st); } catch (e2) {} }
        }
      }
      drCounterSync(false);
    } catch (e) {}
  }
  function drGuardPrime() {
    if (DR_GUARD_STARTED) { drGuardTick(); return; }
    DR_GUARD_STARTED = true;
    try {
      var docEl = document.documentElement;
      if (docEl && typeof MutationObserver !== 'undefined') {
        var mo = new MutationObserver(function () {
          drEnsureConnected();
          drCounterSync(false);
          try { requestAnimationFrame(function () { drCounterSync(false); }); } catch (e) {}
        });
        mo.observe(docEl, {
          childList: true,
          attributes: true,
          attributeFilter: ['style', 'class', 'data-darkreader-mode', 'data-darkreader-scheme']
        });
      }
    } catch (e) {}
    try {
      document.addEventListener('fullscreenchange', function () { drCounterSync(false); });
      document.addEventListener('webkitfullscreenchange', function () { drCounterSync(false); });
    } catch (e) {}
    try { NATIVE.setInterval(drGuardTick, 1500); } catch (e) {}
    drGuardTick();
  }
  function guardStyleEl(st, css) {
    if (!st) return;
    try { if (st.__drGuarded) return; st.__drGuarded = true; } catch (e) {}
    try { DR_GUARD_ELS.push({ el: st, css: css || st.textContent }); } catch (e) {}
    drGuardPrime();
  }

  /* ═══════════ 模块A：破音修复 + 声音守护 + 屏幕常亮（v1.1.2）═══════════ */
  vtbSet('a', { fixOn: !HLSFIX_OFF, skippedYt: isYouTubeDomain });
  (function () {
    'use strict';

    var MIN_VERSION = '1.6.0';
    var NEW_HLS_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js';
    var DEFAULT_HOSTS = [
      'gqc2.top',
      'play.gqc.ink',
      'spcdn.baofeng.la',
      'p.807078.xyz',
      'jx.gqc.ink',
      'jx.202617.xyz',
      'jx.hls.one',
      'json.fongmi.cc'
    ];
    vtbSet('a', { defaultHosts: DEFAULT_HOSTS.slice() });

    var DEBUG = GLOBAL_DEBUG;
    function log() {
      if (!DEBUG) return;
      try { console.log.apply(console, ['[hlsfix]'].concat([].slice.call(arguments))); } catch (e) {}
    }
    function parseVer(v) {
      var m = /(\d+)\.(\d+)\.(\d+)/.exec(String(v || ''));
      return m ? [+m[1], +m[2], +m[3]] : null;
    }
    function verAtLeast(v, min) {
      var a = parseVer(v), b = parseVer(min);
      if (!a || !b) return false;
      return a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] >= b[2])));
    }
    function hostEnabled() {
      if (isYouTubeDomain) return false;
      var list = DEFAULT_HOSTS;
      try {
        var raw = localStorage.getItem('hlsfix_hosts');
        if (raw) {
          var parsed = NATIVE.jsonParse ? NATIVE.jsonParse(raw) : JSON.parse(raw);
          if (parsed && parsed.length) list = parsed;
        }
        if (list.indexOf('*') >= 0) return true;
      } catch (e) {}
      var h = location.hostname;
      for (var i = 0; i < list.length; i++) {
        var d = String(list[i]);
        if (h === d || (h.length > d.length && h.slice(-(d.length + 1)) === '.' + d)) return true;
      }
      return false;
    }

    /* ── 第 1 层：接管 Hls 全局，升级旧版（YouTube 使用自有 DASH/SABR，无需挂载以免污染 createElement）── */
    var NEW_HLS = null;
    if (!HLSFIX_OFF && !isYouTubeDomain) {
      try {
        NEW_HLS = (typeof Hls !== 'undefined' && Hls && Hls.version && verAtLeast(Hls.version, MIN_VERSION)) ? Hls : null;
      } catch (e) {}
    }
    var A = {
      newVer: NEW_HLS ? NEW_HLS.version : null,
      takenOver: false,
      intercepted: 0,
      lastBlocked: null,
      skippedYt: isYouTubeDomain
    };
    vtbSet('a', A);

    var instances = [];
    function makeWrapper(Cls) {
      function Wrapped(config) {
        var inst = new Cls(config);
        instances.push(inst);
        if (instances.length > 8) instances.splice(0, instances.length - 8);
        return inst;
      }
      try { Object.setPrototypeOf(Wrapped, Cls); } catch (e) {}
      Wrapped.prototype = Cls.prototype;
      return Wrapped;
    }

    if (NEW_HLS) {
      try {
        var current = makeWrapper(NEW_HLS);
        Object.defineProperty(win, 'Hls', {
          configurable: true,
          get: function () { return current; },
          set: function (v) {
            if (v && v.version && verAtLeast(v.version, MIN_VERSION)) {
              current = makeWrapper(v);
              log('站点自带新版 hls.js v' + v.version + '，直接接管使用');
              A.siteVer = v.version; vtbSet('a', A);
            } else if (v && v.version) {
              log('已拦截站点旧版 hls.js v' + v.version + '，改用新版 v' + NEW_HLS.version);
              A.intercepted++; A.lastBlocked = v.version; vtbSet('a', A);
            } else {
              current = v;
            }
          }
        });
        log('hls 升级层就绪，预载新版 hls.js v' + NEW_HLS.version);
        A.takenOver = true; vtbSet('a', A);
      } catch (e) {
        log('接管 window.Hls 失败，降级为仅声音守护', e);
        A.takeoverFail = true; vtbSet('a', A);
      }
    }

    var HLS_FILE_RE = /hls(\.light|\.tiny)?(\.min)?\.js(?:[?#].*)?$/i;
    function versionFromUrl(u) {
      var m = /(?:hls\.js)@(\d+\.\d+\.\d+)/i.exec(u) ||
              /[?&]v=(\d+\.\d+\.\d+)/i.exec(u) ||
              /\/(\d+\.\d+\.\d+)\/hls/i.exec(u);
      return m ? m[1] : null;
    }
    function shouldRewrite(u) {
      if (!u || !HLS_FILE_RE.test(u)) return false;
      if (u.indexOf('hls.js@1/') >= 0) return false;
      var ver = versionFromUrl(u);
      if (ver) return !verAtLeast(ver, MIN_VERSION);
      return true;
    }

    if (NEW_HLS) {
      var origCreate = document.createElement.bind(document);
      document.createElement = function (tag) {
        var el = origCreate.apply(null, arguments);
        try {
          if (el && el.tagName === 'SCRIPT' && !el.__hlsfixHooked) {
            el.__hlsfixHooked = true;
            var d = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
            Object.defineProperty(el, 'src', {
              get: function () { return d.get.call(el); },
              set: function (v) { d.set.call(el, (typeof v === 'string' && shouldRewrite(v)) ? NEW_HLS_URL : v); },
              configurable: true
            });
            var origSetAttr = el.setAttribute.bind(el);
            el.setAttribute = function (name, value) {
              if (String(name).toLowerCase() === 'src' && typeof value === 'string' && shouldRewrite(value)) {
                value = NEW_HLS_URL;
              }
              return origSetAttr(name, value);
            };
            var cur = el.getAttribute('src');
            if (cur && shouldRewrite(cur)) origSetAttr('src', NEW_HLS_URL);
          }
        } catch (e) {}
        return el;
      };
      if (typeof MutationObserver !== 'undefined') {
        var mo = new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var added = muts[i].addedNodes;
            for (var j = 0; j < added.length; j++) {
              var n = added[j];
              if (n && n.nodeType === 1 && n.tagName === 'SCRIPT' && !n.__hlsfixHooked) {
                try {
                  var s = n.getAttribute('src');
                  if (s && shouldRewrite(s)) n.setAttribute('src', NEW_HLS_URL);
                } catch (e) {}
              }
            }
          }
        });
        try { mo.observe(document, { childList: true, subtree: true }); } catch (e) {}
      }
    }

    /* ── 第 2 层：声音守护（频谱监测 + 自动修复）── */
    var mseAudioSeen = false;
    var msPatched = false;
    function patchMediaSource() {
      if (msPatched || !win.MediaSource) return;
      msPatched = true;
      try {
        var orig = MediaSource.prototype.addSourceBuffer;
        MediaSource.prototype.addSourceBuffer = function (mime) {
          try { if (/mp4a|aac/i.test(String(mime))) mseAudioSeen = true; } catch (e) {}
          return orig.call(this, mime);
        };
      } catch (e) {}
    }
    var wdStarted = false;
    function startWatchdog() {
      if (wdStarted) return;
      wdStarted = true;
      patchMediaSource();
      log('声音守护已启动');
      vtbSet('a', { watchdog: true });
      NATIVE.setInterval(function () {
        try {
          var vids = document.getElementsByTagName('video');
          for (var i = 0; i < vids.length; i++) ensureVideo(vids[i]);
        } catch (e) {}
      }, 1000);
    }
    var hooked = (typeof WeakMap === 'function') ? new WeakMap() : null;
    var taps = (typeof WeakMap === 'function') ? new WeakMap() : null;
    function ensureVideo(v) {
      if (!hooked || !taps) return;
      var info = hooked.get(v);
      if (!info) {
        info = { attempts: 0 };
        hooked.set(v, info);
        v.addEventListener('playing', function () { setupTap(v); });
      }
      var st = taps.get(v);
      if (!st && st !== 'failed') setupTap(v);
    }
    function setupTap(v) {
      var st = taps.get(v);
      if (st === 'failed' || st) return;
      var info = hooked.get(v);
      if (!info) return;
      if (++info.attempts > 8) { taps.set(v, 'failed'); return; }
      var stream = null;
      try {
        stream = v.captureStream ? v.captureStream() : (v.mozCaptureStream ? v.mozCaptureStream() : null);
      } catch (e) { taps.set(v, 'failed'); return; }
      if (!stream || stream.getAudioTracks().length === 0) return;
      try {
        var Ctx = win.AudioContext || win.webkitAudioContext;
        if (!Ctx) { taps.set(v, 'failed'); return; }
        var ctx = new Ctx();
        var an = ctx.createAnalyser();
        an.fftSize = 2048;
        an.smoothingTimeConstant = 0.5;
        ctx.createMediaStreamSource(stream).connect(an);
        var binHz = ctx.sampleRate / an.fftSize;
        var st2 = {
          ctx: ctx, an: an,
          time: new Float32Array(an.fftSize),
          freq: new Float32Array(an.frequencyBinCount),
          kMax: Math.max(120, Math.min(an.frequencyBinCount - 1, Math.round(8000 / binHz))),
          base: 0, baseN: 0, bad: 0
        };
        taps.set(v, st2);
        v.addEventListener('seeked', function () { st2.bad = 0; });
        var kick = function () { try { if (ctx.state === 'suspended') ctx.resume(); } catch (e) {} };
        v.addEventListener('playing', kick);
        kick();
        NATIVE.setInterval(function () { sample(v, st2); }, 250);
        log('已开始监听该视频的声音');
      } catch (e) {
        taps.set(v, 'failed');
      }
    }
    function sample(v, st) {
      try {
        if (v.paused || v.ended || v.readyState < 2 || !mseAudioSeen) return;
        st.an.getFloatTimeDomainData(st.time);
        var sum = 0, i;
        var t = st.time;
        for (i = 0; i < t.length; i++) sum += t[i] * t[i];
        var rms = Math.sqrt(sum / t.length);
        if (rms < 0.012) return;
        st.an.getFloatFrequencyData(st.freq);
        var num = 0, den = 0;
        for (i = 1; i <= st.kMax; i++) {
          var p = Math.pow(10, st.freq[i] / 10);
          num += i * p; den += p;
        }
        if (den < 1e-9) return;
        var centroid = num / den;
        if (st.baseN < 16) {
          st.base = st.baseN === 0 ? centroid : st.base * 0.85 + centroid * 0.15;
          st.baseN++;
          return;
        }
        var ratio = centroid / st.base;
        if (ratio < 0.5) {
          st.bad++;
          if (st.bad >= 16) { st.bad = 0; heal(v); }
        } else {
          st.bad = 0;
          st.base = st.base * 0.95 + centroid * 0.05;
        }
      } catch (e) {}
    }
    function findInstance(v) {
      for (var i = 0; i < instances.length; i++) {
        var inst = instances[i];
        try {
          if (inst && typeof inst.recoverMediaError === 'function' && (inst.media === v || !inst.media)) return inst;
        } catch (e) {}
      }
      try {
        var w = win;
        var cands = [
          w.hls,
          w.dp && w.dp.plugins && w.dp.plugins.hls,
          w.dp && w.dp.hls,
          w.player && w.player.plugins && w.player.plugins.hls,
          w.player && w.player.hls,
          w.art && w.art.hls,
          w.dplayer && w.dplayer.plugins && w.dplayer.plugins.hls
        ];
        for (var j = 0; j < cands.length; j++) {
          var c = cands[j];
          if (c && typeof c.recoverMediaError === 'function') return c;
        }
      } catch (e) {}
      return null;
    }
    var lastHealAt = 0, healCount = 0, nudged = false;
    function heal(v) {
      var now = Date.now();
      if (now - lastHealAt < 20000 || healCount >= 60) return;
      lastHealAt = now;
      healCount++;
      vtbSet('a', { healCount: healCount });
      var inst = findInstance(v);
      if (inst) {
        log('声音跑调，重建解码器修复');
        toast('🔊 声音跑调了，已自动修复');
        try { inst.recoverMediaError(); } catch (e) {
          try { if (inst.startLoad) inst.startLoad(); } catch (e2) {}
        }
        return;
      }
      if (!nudged) {
        nudged = true;
        log('拿不到 hls 实例，改用暂停→继续尝试修复');
        toast('🔊 声音跑调了，正在尝试修复…');
        try { v.pause(); NATIVE.setTimeout(function () { try { v.play(); } catch (e) {} }, 350); } catch (e) {}
        return;
      }
      toast('🔊 自动修复无效，刷新页面试试');
    }
    var toastCssOn = false;
    function ensureToastStyle() {
      if (toastCssOn) return;
      toastCssOn = true;
      try {
        drInstallCSS('vtb-htoast-css',
          '#vtb-htoast{position:fixed;left:50%;bottom:28px;transform:translateX(-50%);' +
          'z-index:2147483647;background:rgba(20,20,20,.85);color:#fff;font:13px/1.6 system-ui,sans-serif;' +
          'padding:8px 14px;border-radius:8px;pointer-events:none;opacity:0;transition:opacity .3s;' +
          'box-shadow:0 4px 16px rgba(0,0,0,.35);max-width:80vw;}' +
          '#vtb-htoast.show{opacity:1;}'
        );
      } catch (e) {}
    }
    function toast(msg) {
      try {
        ensureToastStyle();
        var root = drRoot();
        if (!root) return;
        var old = drById(root, 'vtb-htoast');
        if (old && old.remove) old.remove();
        var el = document.createElement('div');
        el.id = 'vtb-htoast';
        el.textContent = msg;
        if (!drAppend(el)) return;
        requestAnimationFrame(function () { el.classList.add('show'); });
        NATIVE.setTimeout(function () { el.classList.remove('show'); }, 3500);
        NATIVE.setTimeout(function () { if (el.remove) el.remove(); }, 4200);
      } catch (e) {}
    }

    /* ── 第 3 层：屏幕常亮 v1.1.1（顶层代持 + 补 allow + 隐藏视频兜底）── */
    var wakeLock = null;
    var WAKE_MSG = '__hlsfix_wake__';
    var remotePlaying = {};
    var lastWakeErr = '';
    var fallbackVideo = null;
    var isTop = false;
    try { isTop = win.top === win; } catch (e) { isTop = false; }

    function noSleepEnabled() {
      return lsGet('hlsfix_nosleep_off', '0') !== '1';
    }
    function hasPlayingVideo() {
      var vs = document.getElementsByTagName('video');
      for (var i = 0; i < vs.length; i++) {
        var v = vs[i];
        if (v === fallbackVideo) continue;
        if (!v.paused && !v.ended && v.readyState >= 2 && v.currentTime > 0) return true;
      }
      return false;
    }
    function hasRemotePlaying() {
      var now = Date.now(), k, alive = false;
      for (k in remotePlaying) {
        if (!remotePlaying.hasOwnProperty(k)) continue;
        if (now - remotePlaying[k] < 5000) alive = true;
        else delete remotePlaying[k];
      }
      return alive;
    }
    function wantLock() {
      if (hasPlayingVideo()) return true;
      if (isTop && hasRemotePlaying()) return true;
      return false;
    }
    function broadcastWakeState() {
      if (isTop) return;
      try {
        win.top.postMessage({ type: WAKE_MSG, playing: hasPlayingVideo(), href: String(location.href) }, '*');
      } catch (e) {}
    }
    function patchIframesForWakeLock() {
      function patchOne(f) {
        try {
          var a = f.getAttribute('allow') || '';
          if (a.indexOf('screen-wake-lock') === -1) {
            f.setAttribute('allow', (a ? a.replace(/;?\s*$/, '; ') : '') + 'screen-wake-lock *');
          }
        } catch (e) {}
      }
      try {
        var list = document.getElementsByTagName('iframe');
        for (var i = 0; i < list.length; i++) patchOne(list[i]);
      } catch (e) {}
      try {
        if (typeof MutationObserver !== 'undefined') {
          new MutationObserver(function (muts) {
            for (var i = 0; i < muts.length; i++) {
              var nodes = muts[i].addedNodes;
              for (var j = 0; j < nodes.length; j++) {
                var n = nodes[j];
                if (!n || n.nodeType !== 1) continue;
                try {
                  if (n.tagName === 'IFRAME') patchOne(n);
                  else if (n.getElementsByTagName) {
                    var sub = n.getElementsByTagName('iframe');
                    for (var k = 0; k < sub.length; k++) patchOne(sub[k]);
                  }
                } catch (e) {}
              }
            }
          }).observe(document, { childList: true, subtree: true });
        }
      } catch (e) {}
    }
    function startFallback() {
      try {
        if (fallbackVideo) {
          if (fallbackVideo.paused) { try { var p0 = fallbackVideo.play(); if (p0 && p0.catch) p0.catch(function () {}); } catch (e) {} }
          return;
        }
        var c = document.createElement('canvas');
        c.width = 64; c.height = 64;
        if (!c.captureStream) return;
        var v = document.createElement('video');
        v.muted = true; v.loop = true;
        try { v.playsInline = true; } catch (e) {}
        try { v.setAttribute('muted', 'muted'); v.setAttribute('autoplay', 'autoplay'); } catch (e) {}
        v.style.cssText = 'position:fixed;width:10px;height:10px;bottom:0;right:0;opacity:0.01;pointer-events:none;z-index:-1;';
        try { v.srcObject = c.captureStream(1); } catch (e) { return; }
        v._hlsfixCanvas = c;
        (document.body || document.documentElement).appendChild(v);
        fallbackVideo = v;
        try { var pr = v.play(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
        log('Wake Lock 不可用，已改用隐藏视频保持屏幕常亮');
        vtbSet('a', { wakeLock: true, wakeMode: 'fallback' });
      } catch (e) {}
    }
    function stopFallback() {
      try {
        if (fallbackVideo && !fallbackVideo.paused) {
          fallbackVideo.pause();
          if (!wakeLock) vtbSet('a', { wakeLock: false });
        }
      } catch (e) {}
    }
    function acquireWakeLock() {
      if (wakeLock) return;
      if (!('wakeLock' in navigator) || !navigator.wakeLock) {
        if (lastWakeErr !== 'unsupported') {
          lastWakeErr = 'unsupported';
          try { console.warn('[hlsfix] 当前环境不支持屏幕常亮 API（HTTP 页面或旧浏览器），已改用隐藏视频兜底，仍可防止熄屏'); } catch (e) {}
        }
        startFallback();
        return;
      }
      try {
        navigator.wakeLock.request('screen').then(function (wl) {
          wakeLock = wl;
          lastWakeErr = '';
          stopFallback();
          log('屏幕常亮已开启');
          vtbSet('a', { wakeLock: true, wakeMode: isTop ? 'native' : 'native-iframe' });
          wl.addEventListener('release', function () {
            var wasOurs = (wakeLock === wl);
            wakeLock = null;
            vtbSet('a', { wakeLock: false });
            if (wasOurs && noSleepEnabled() && wantLock() && document.visibilityState === 'visible') {
              NATIVE.setTimeout(refreshNoSleep, 500);
            }
          });
        }).catch(function (e) {
          var msg = (e && (e.name + ': ' + e.message)) || String(e);
          if (msg !== lastWakeErr) {
            lastWakeErr = msg;
            try { console.warn('[hlsfix] 屏幕常亮申请失败，已改用隐藏视频兜底: ' + msg); } catch (e2) {}
            log('wakeLock 获取失败', e);
          }
          startFallback();
          broadcastWakeState();
        });
      } catch (e) {
        log('wakeLock 调用异常', e);
        startFallback();
      }
    }
    function releaseWakeLock() {
      if (wakeLock) { try { wakeLock.release(); } catch (e) {} wakeLock = null; vtbSet('a', { wakeLock: false }); }
    }
    function refreshNoSleep() {
      if (!noSleepEnabled()) { releaseWakeLock(); stopFallback(); return; }
      broadcastWakeState();
      if (wantLock()) {
        acquireWakeLock();
        if (!('wakeLock' in navigator)) startFallback();
      } else {
        releaseWakeLock();
        stopFallback();
      }
    }
    function startNoSleep() {
      if (!noSleepEnabled()) return;
      log('屏幕常亮已就绪' + (isTop ? '（顶层页面）' : '（内嵌播放器，由顶层页面代持）'));
      if (isTop) {
        patchIframesForWakeLock();
        win.addEventListener('message', function (ev) {
          try {
            var d = ev.data;
            if (d && d.type === WAKE_MSG) {
              if (d.playing) remotePlaying[String(d.href || ev.origin)] = Date.now();
              else delete remotePlaying[String(d.href || ev.origin)];
              refreshNoSleep();
            }
          } catch (e) {}
        });
      }
      function onPlayState() {
        NATIVE.setTimeout(refreshNoSleep, 400);
        NATIVE.setTimeout(broadcastWakeState, 400);
      }
      document.addEventListener('play', function (e) {
        if (e.target && e.target.tagName === 'VIDEO') onPlayState();
      }, true);
      document.addEventListener('playing', function (e) {
        if (e.target && e.target.tagName === 'VIDEO') onPlayState();
      }, true);
      document.addEventListener('pause', function (e) {
        if (e.target && e.target.tagName === 'VIDEO') refreshNoSleep();
      }, true);
      document.addEventListener('ended', function (e) {
        if (e.target && e.target.tagName === 'VIDEO') refreshNoSleep();
      }, true);
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') refreshNoSleep();
        else releaseWakeLock();
      });
      win.addEventListener('pagehide', function () { releaseWakeLock(); stopFallback(); });
      NATIVE.setInterval(refreshNoSleep, 2000);
      NATIVE.setTimeout(refreshNoSleep, 500);
    }

    vtbSet('a', { nosleep: noSleepEnabled(), hostMatch: hostEnabled() });
    startNoSleep();
    if (!HLSFIX_OFF && !isYouTubeDomain && hostEnabled()) {
      patchMediaSource();
      startWatchdog();
    }
    if (!NEW_HLS && !HLSFIX_OFF && !isYouTubeDomain) {
      var polls = 0;
      var pollTimer = NATIVE.setInterval(function () {
        polls++;
        var v = null;
        try { v = win.Hls; } catch (e) {}
        if (v && v.version) {
          if (!verAtLeast(v.version, MIN_VERSION)) {
            log('发现旧版 hls.js v' + v.version + '（新版加载失败未替换，改用声音守护兜底）');
            startWatchdog();
          }
          clearInterval(pollTimer);
        } else if (polls > 66) {
          clearInterval(pollTimer);
        }
      }, 300);
    }
  })();

  /* ═══════════ 模块B：画面调整内核（v2.0，无面板，由设置抽屉控制）═══════════ */
  vtbSet('b', { enabled: !VT_OFF });
  if (!VT_OFF) (function () {
    'use strict';

    const STEP = { zoom: 0.1, stretch: 0.1, move: 2, rotate: 5 };
    const ZOOM_MIN = 0.1, ZOOM_MAX = 10;
    const def = () => ({ zoom: 1, stretchX: 1, stretchY: 1, moveX: 0, moveY: 0, rot: 0, flipH: false, flipV: false });
    let T = def();
    let currentVideo = null;
    let isTopB = false;
    try { isTopB = win.top === win; } catch (e) { isTopB = false; }

    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const pct = (v) => Math.round(v * 100);

    function getActiveVideo() {
      const main = document.querySelector('.html5-main-video');
      if (main) return main;
      const vs = Array.from(document.querySelectorAll('video')).filter((v) => !v._hlsfixCanvas);
      if (vs.length === 1) return vs[0];
      return (vs.find((v) => !v.paused && v.videoWidth > 0)) || vs[0] || null;
    }
    function applyTransform() {
      if (!currentVideo) return;
      const sx = (T.zoom * T.stretchX) * (T.flipH ? -1 : 1);
      const sy = (T.zoom * T.stretchY) * (T.flipV ? -1 : 1);
      currentVideo.style.transformOrigin = 'center center';
      currentVideo.style.transform =
        'translate(' + T.moveX + '%, ' + T.moveY + '%) rotate(' + T.rot + 'deg) scale(' + sx + ', ' + sy + ')';
      updateStatus();
    }
    function statusText() {
      let s = '画面 ' + pct(T.zoom) + '%';
      if (T.stretchX !== 1 || T.stretchY !== 1) s += ' · 宽高 ' + pct(T.stretchX) + '% × ' + pct(T.stretchY) + '%';
      if (T.moveX || T.moveY) s += ' · 位置 ' + (T.moveX >= 0 ? '+' : '') + T.moveX + '，' + (T.moveY >= 0 ? '+' : '') + T.moveY;
      if (T.rot) s += ' · 旋转 ' + T.rot + '°';
      if (T.flipH) s += ' · 左右镜像';
      if (T.flipV) s += ' · 上下镜像';
      return s;
    }
    function updateStatus() {
      vtbSet('b', { bound: !!currentVideo, summary: statusText() });
      pushState();
    }
    function pushState() {
      if (isTopB) return;
      try {
        win.top.postMessage({ type: '__vtb_state_push__', summary: statusText(), host: String(location.hostname || '') }, '*');
      } catch (e) {}
    }
    function handleAct(act) {
      switch (act) {
        case 'reset':     T = def(); break;
        case 'zoom-in':   T.zoom = clamp(T.zoom * (1 + STEP.zoom), ZOOM_MIN, ZOOM_MAX); break;
        case 'zoom-out':  T.zoom = clamp(T.zoom / (1 + STEP.zoom), ZOOM_MIN, ZOOM_MAX); break;
        case 'flip-h':    T.flipH = !T.flipH; break;
        case 'flip-v':    T.flipV = !T.flipV; break;
        case 'str-w-in':  T.stretchX = clamp(T.stretchX * (1 + STEP.stretch), ZOOM_MIN, ZOOM_MAX); break;
        case 'str-w-out': T.stretchX = clamp(T.stretchX / (1 + STEP.stretch), ZOOM_MIN, ZOOM_MAX); break;
        case 'str-h-in':  T.stretchY = clamp(T.stretchY * (1 + STEP.stretch), ZOOM_MIN, ZOOM_MAX); break;
        case 'str-h-out': T.stretchY = clamp(T.stretchY / (1 + STEP.stretch), ZOOM_MIN, ZOOM_MAX); break;
        case 'move-up':   T.moveY -= STEP.move; break;
        case 'move-down': T.moveY += STEP.move; break;
        case 'move-left': T.moveX -= STEP.move; break;
        case 'move-right':T.moveX += STEP.move; break;
        case 'rot-ccw':   T.rot -= STEP.rotate; break;
        case 'rot-cw':    T.rot += STEP.rotate; break;
        case 'rot90-ccw': T.rot -= 90; break;
        case 'rot90-cw':  T.rot += 90; break;
        default: return;
      }
      applyTransform();
    }

    const ACTS = { reset: 1, 'zoom-in': 1, 'zoom-out': 1, 'flip-h': 1, 'flip-v': 1,
      'str-w-in': 1, 'str-w-out': 1, 'str-h-in': 1, 'str-h-out': 1,
      'move-up': 1, 'move-down': 1, 'move-left': 1, 'move-right': 1,
      'rot-ccw': 1, 'rot-cw': 1, 'rot90-ccw': 1, 'rot90-cw': 1 };

    function forwardToChildren(msg) {
      try {
        const frs = document.getElementsByTagName('iframe');
        for (let i = 0; i < frs.length; i++) {
          try { frs[i].contentWindow.postMessage(msg, '*'); } catch (e2) {}
        }
      } catch (e) {}
    }

    try {
      document.addEventListener('__vtb_act__', (ev) => {
        try {
          const act = ev && ev.detail && ev.detail.act;
          if (act && ACTS[act] && currentVideo) handleAct(act);
        } catch (e) {}
      });
      win.addEventListener('message', (ev) => {
        try {
          const d = ev.data;
          if (!d || typeof d !== 'object') return;
          if (d.type === '__vtb_act__') {
            if (d.act && ACTS[d.act] && currentVideo) handleAct(d.act);
            forwardToChildren({ type: '__vtb_act__', act: d.act });
          } else if (d.type === '__vtb_state_pull__') {
            pushState();
            forwardToChildren({ type: '__vtb_state_pull__' });
          }
        } catch (e) {}
      });
    } catch (e) {}

    function bindVideo() {
      const v = getActiveVideo();
      if (v === currentVideo) return;
      currentVideo = v;
      T = def();
      if (v) applyTransform(); else updateStatus();
    }
    function tick() { bindVideo(); }
    function initB() {
      try { if (win.__vtbb_init__) return; win.__vtbb_init__ = 1; } catch (e) {}
      try { win.addEventListener('yt-navigate-finish', () => { T = def(); updateStatus(); }); } catch (e) {}
      NATIVE.setInterval(tick, 800);
      tick();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initB);
    else initB();
  })();

  /* ═══════════ YouTube 共享底层管线 + 模块C（YT 原声）+ 模块E（YT 去广告 v8.0 2026-12）═══════════ */
  vtbSet('c', { enabled: isYouTube && !YT_OFF });
  vtbSet('e', { enabled: isYouTube && !YTAD_OFF });

  if (isYouTube && (!YT_OFF || !YTAD_OFF)) (function () {
    'use strict';

    const AD_ON = !YTAD_OFF;
    const ORIG_ON = !YT_OFF;

    const ytLog = (...args) => {
      if (GLOBAL_DEBUG) {
        try { console.info('[视频工具箱·YT引擎]', ...args); } catch (_) {}
      }
    };

    const C_STAT = { enabled: ORIG_ON, stripped: 0, forced: 0, patched: false };
    const E_STAT = {
      enabled: AD_ON,
      premium: false,
      stage: AD_ON ? 'oaeb' : 'off',
      pruned: 0,
      blocked: 0,
      skipped: 0,
      sabrRecovered: 0
    };
    if (ORIG_ON) vtbSet('c', C_STAT);
    if (AD_ON) vtbSet('e', E_STAT);

    let lastStatPushAt = 0;
    function syncEStat(force) {
      if (!AD_ON) return;
      try {
        const m = VTB.e || (VTB.e = {});
        for (const k in E_STAT) {
          if (Object.prototype.hasOwnProperty.call(E_STAT, k)) m[k] = E_STAT[k];
        }
      } catch (_) {}
      const now = Date.now();
      if (!force && now - lastStatPushAt < 300) return;
      lastStatPushAt = now;
      try {
        document.dispatchEvent(new CustomEvent('__vtb_state__'));
      } catch (_) {}
    }

    /* ── 共享导航与环境状态 ── */
    const YT_STATE = {
      navigating: false,
      navFinishedAt: 0,
      currentVideoId: null,
      isPremium: false,
      ssapSegments: [],
      ssapIds: [],
      ssapCollecting: false,
      ssapLastKey: '',
      ssapLastHref: '',
      sabrHoldCandidateAt: 0,
      sabrHoldTimer: null,
      sabrLastRecoveryAt: 0,
      sabrHoldTriggeredForVid: null,
      sabrHoldCount: 0
    };

    const isShortsPath = () => (win.location?.pathname || '').startsWith('/shorts/');
    const isTvPath = () => {
      const href = win.location?.href || '';
      const p = win.location?.pathname || '';
      return p.startsWith('/tv') || href.includes('youtube.com/tv');
    };
    const isEmbedPath = () => (win.location?.pathname || '').startsWith('/embed/');
    const isWatchOrEmbed = () => {
      const p = win.location?.pathname || '';
      return p === '/watch' || p.startsWith('/embed/');
    };

    function checkPremiumStatus() {
      if (YT_STATE.isPremium) return true;
      try {
        const iconType =
          win.ytInitialData?.topbar?.desktopTopbarRenderer?.logo?.topbarLogoRenderer?.iconImage?.iconType;
        const logoAttr = win.document?.getElementById('masthead')?.getAttribute?.('logo-type');
        if (iconType === 'YOUTUBE_PREMIUM_LOGO' || logoAttr === 'YOUTUBE_PREMIUM_LOGO') {
          YT_STATE.isPremium = true;
          E_STAT.premium = true;
          syncEStat(true);
          ytLog('检测到 YouTube Premium 账号，参数轮转自动静默让行');
          return true;
        }
      } catch (_) {}
      return false;
    }

    function extractCurrentVideoId(player) {
      try {
        const params = new URLSearchParams(win.location?.search || '');
        const v = params.get('v');
        if (v) return v;
        if (isEmbedPath()) {
          const seg = (win.location?.pathname || '').split('/')[2];
          if (seg) return seg;
        }
        return player?.getVideoData?.()?.video_id || null;
      } catch (_) {
        return null;
      }
    }

    function extractStartSeconds(player, resp, videoId) {
      try {
        const params = new URLSearchParams(win.location?.search || '');
        const tParam = params.get('t') || params.get('start');
        if (tParam !== null) {
          const parsed = parseInt(tParam, 10);
          if (Number.isFinite(parsed) && parsed >= 0) return parsed;
        }
        const cfgStart = resp?.playerConfig?.playbackStartConfig?.startSeconds;
        if (typeof cfgStart === 'number' && cfgStart > 0) return cfgStart;
        if (player?.getVideoData?.()?.video_id === videoId) {
          const cur = Math.floor(player?.getCurrentTime?.() || 0);
          if (cur > 2) return cur;
        }
      } catch (_) {}
      return 0;
    }

    function isElementActuallyVisible(el) {
      if (!el || !el.isConnected) return false;
      try {
        const style = win.getComputedStyle(el);
        if (!style || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
          return false;
        }
        const rects = el.getClientRects?.();
        return !!(rects && rects.length > 0 && (el.offsetWidth > 0 || el.offsetHeight > 0));
      } catch (_) {
        return false;
      }
    }

    function restorePlaylistPanelIfNeeded(player) {
      try {
        if (!(win.location?.search || '').includes('list=')) return;
        if (player?.getPlaylistId?.()) return;
        const mgr = win.document?.querySelector('yt-playlist-manager');
        const data = mgr?.getPlaylistData?.() || mgr?.playlistData;
        if (mgr && data) {
          mgr.setPlaylistData?.(data);
          mgr.setPlayerPlaybackControlData?.({ playlistPanelRenderer: data });
        }
      } catch (_) {}
    }

    function installSpaNavigationListeners() {
      win.addEventListener('yt-navigate-start', () => {
        YT_STATE.navigating = true;
        YT_STATE.sabrHoldCandidateAt = 0;
      }, true);
      const onFinish = () => {
        YT_STATE.navigating = false;
        YT_STATE.navFinishedAt = Date.now();
        YT_STATE.sabrHoldCandidateAt = 0;
        checkPremiumStatus();
      };
      win.addEventListener('yt-navigate-finish', onFinish, true);
      win.addEventListener('yt-page-data-updated', onFinish, true);
    }

    /* ── 模块C 数据层：剔除 AI 自动配音音轨（与去广告共享单次 JSON 解析管线）── */
    const isAudioFmt = (f) =>
      !!(f && typeof f.mimeType === 'string' && f.mimeType.indexOf('audio/') === 0);

    function stripAutoDubFromTarget(target) {
      if (!ORIG_ON || !target || typeof target !== 'object') return 0;
      let removed = 0;
      const dubIds = new Set();

      const scanFormatsOwner = (owner) => {
        if (!owner || typeof owner !== 'object') return;
        for (const key of ['adaptiveFormats', 'formats']) {
          const arr = owner[key];
          if (!Array.isArray(arr)) continue;
          const audioBefore = arr.filter(isAudioFmt).length;
          const kept = arr.filter((f) => !(f && f.audioTrack && f.audioTrack.isAutoDubbed === true));
          const n = arr.length - kept.length;
          if (n <= 0) continue;
          const audioAfter = kept.filter(isAudioFmt).length;
          if (audioBefore === 0 || audioAfter > 0) {
            for (const f of arr) {
              const at = f && f.audioTrack;
              if (at && at.isAutoDubbed === true && typeof at.id === 'string') dubIds.add(at.id);
            }
            owner[key] = kept;
            removed += n;
            C_STAT.stripped += n;
            vtbSet('c', C_STAT);
          }
        }
      };

      const scanAudioTracksOwner = (owner) => {
        if (!owner || typeof owner !== 'object' || dubIds.size === 0) return;
        const list = owner.audioTracks;
        if (Array.isArray(list) && typeof owner.defaultAudioTrackIndex === 'number') {
          const defId = list[owner.defaultAudioTrackIndex] && list[owner.defaultAudioTrackIndex].audioTrackId;
          const kept = list.filter((t) => !(t && typeof t.audioTrackId === 'string' && dubIds.has(t.audioTrackId)));
          if (kept.length !== list.length && kept.length > 0 && defId) {
            const newIdx = kept.findIndex((t) => t.audioTrackId === defId);
            if (newIdx >= 0) {
              owner.audioTracks = kept;
              owner.defaultAudioTrackIndex = newIdx;
            }
          }
        }
      };

      if (target.streamingData) scanFormatsOwner(target.streamingData);
      if (target.adaptiveFormats || target.formats) scanFormatsOwner(target);
      if (dubIds.size > 0) {
        if (target.streamingData) scanAudioTracksOwner(target.streamingData);
        if (target.captions?.playerCaptionsTracklistRenderer) {
          scanAudioTracksOwner(target.captions.playerCaptionsTracklistRenderer);
        }
        scanAudioTracksOwner(target);
      }
      return removed;
    }

    function stripAutoDubbingDeep(root) {
      if (!ORIG_ON || !root || typeof root !== 'object') return 0;
      let total = 0;
      if (Array.isArray(root)) {
        for (let i = 0; i < root.length; i++) total += stripAutoDubbingDeep(root[i]);
        return total;
      }
      total += stripAutoDubFromTarget(root);
      if (root.playerResponse) total += stripAutoDubFromTarget(root.playerResponse);
      const prefetchPr = root.endpoint?.watchEndpoint?.unserializedPrefetchData?.playerResponse;
      if (prefetchPr) total += stripAutoDubFromTarget(prefetchPr);
      return total;
    }

    /* ── 模块E L2：全通道响应与初始数据裁剪器（PBJ 数组 + resolve_url + Shorts + Feed）── */
    const PRUNE_FEED_AD_KEYS = [
      'adSlotRenderer',
      'displayAdRenderer',
      'promotedSparklesWebRenderer',
      'promotedSparklesTextSearchRenderer',
      'compactPromotedVideoRenderer',
      'adPlacementRenderer',
      'inFeedAdLayoutRenderer',
      'mastheadAdRenderer',
      'statementBannerRenderer',
      'brandVideoSingletonRenderer',
      'brandVideoShelfRenderer',
      'searchPyvRenderer'
    ];

    const PRUNE_TARGET_URL_RE =
      /\/youtubei\/v\d+\/(?:player(?!.*get_drm_license)|next|browse|search|get_watch|reel\/reel_watch|navigation\/resolve_url)|\/watch\?|\/playlist\?list=/;

    function pruneFeedItemsArray(arr) {
      if (!Array.isArray(arr)) return 0;
      let count = 0;
      for (let i = arr.length - 1; i >= 0; i--) {
        const item = arr[i];
        if (!item || typeof item !== 'object') continue;
        let shouldDrop = false;
        for (let k = 0; k < PRUNE_FEED_AD_KEYS.length; k++) {
          const key = PRUNE_FEED_AD_KEYS[k];
          if (item[key] || item.richItemRenderer?.content?.[key] || item.gridVideoRenderer?.[key]) {
            shouldDrop = true;
            break;
          }
        }
        if (item.itemSectionRenderer?.contents && Array.isArray(item.itemSectionRenderer.contents)) {
          count += pruneFeedItemsArray(item.itemSectionRenderer.contents);
        }
        if (shouldDrop) {
          arr.splice(i, 1);
          count++;
        }
      }
      return count;
    }

    function prunePlayerPayload(target) {
      if (!AD_ON || !target || typeof target !== 'object') return 0;
      let hits = 0;
      if ('adPlacements' in target) { delete target.adPlacements; hits++; }
      if ('adSlots' in target) { delete target.adSlots; hits++; }
      if ('playerAds' in target) { delete target.playerAds; hits++; }
      if ('adBreakHeartbeatParams' in target) { delete target.adBreakHeartbeatParams; hits++; }

      if (target.auxiliaryUi?.messageRenderers?.bkaEnforcementMessageViewModel) {
        delete target.auxiliaryUi.messageRenderers.bkaEnforcementMessageViewModel;
        hits++;
      }

      if (Array.isArray(target.messages)) {
        for (let i = target.messages.length - 1; i >= 0; i--) {
          if (target.messages[i]?.youThereRenderer) {
            target.messages.splice(i, 1);
            hits++;
          }
        }
      }

      if (
        ((win.location?.pathname || '').startsWith('/watch') || (target.cards && !target.miniplayer)) &&
        target.playerConfig?.audioConfig?.muteOnStart === true
      ) {
        delete target.playerConfig.audioConfig.muteOnStart;
      }
      return hits;
    }

    function pruneAdObject(root) {
      if (!AD_ON || !root || typeof root !== 'object') return 0;
      let hits = 0;
      try {
        if (Array.isArray(root)) {
          for (let i = 0; i < root.length; i++) {
            hits += pruneAdObject(root[i]);
          }
          if (hits > 0) { E_STAT.pruned += hits; syncEStat(false); }
          return hits;
        }

        hits += prunePlayerPayload(root);
        if (root.playerResponse && typeof root.playerResponse === 'object') {
          hits += prunePlayerPayload(root.playerResponse);
        }

        // uBO Dec 2026: /youtubei/v1/navigation/resolve_url 预取广告裁剪
        const prefetchPr = root.endpoint?.watchEndpoint?.unserializedPrefetchData?.playerResponse;
        if (prefetchPr && typeof prefetchPr === 'object') {
          hits += prunePlayerPayload(prefetchPr);
        }

        // Shorts 广告流裁剪
        if (Array.isArray(root.entries)) {
          for (let i = root.entries.length - 1; i >= 0; i--) {
            const entry = root.entries[i];
            if (
              entry?.command?.reelWatchEndpoint?.adClientParams?.isAd ||
              entry?.reelWatchEndpoint?.adClientParams?.isAd
            ) {
              root.entries.splice(i, 1);
              hits++;
            }
          }
        }

        const browseRoot = root.response && typeof root.response === 'object' ? root.response : root;

        const homeGrid = browseRoot.contents?.twoColumnBrowseResultsRenderer?.tabs?.[0]?.tabRenderer?.content?.richGridRenderer;
        if (homeGrid) {
          if (homeGrid.masthead) { delete homeGrid.masthead; hits++; }
          if (Array.isArray(homeGrid.contents)) hits += pruneFeedItemsArray(homeGrid.contents);
        }

        const searchSections = browseRoot.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents;
        if (Array.isArray(searchSections)) {
          for (const sec of searchSections) {
            if (sec?.itemSectionRenderer?.contents) {
              hits += pruneFeedItemsArray(sec.itemSectionRenderer.contents);
            }
          }
        }

        const watchNextSecondary = browseRoot.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results;
        if (watchNextSecondary) hits += pruneFeedItemsArray(watchNextSecondary);

        const mobileWatchNext = browseRoot.contents?.singleColumnWatchNextResults?.results?.results?.contents;
        if (mobileWatchNext) hits += pruneFeedItemsArray(mobileWatchNext);

        if (Array.isArray(browseRoot.onResponseReceivedActions)) {
          for (const act of browseRoot.onResponseReceivedActions) {
            const items = act?.appendContinuationItemsAction?.continuationItems ||
                          act?.reloadContinuationItemsCommand?.continuationItems;
            if (items) hits += pruneFeedItemsArray(items);
          }
        }
        if (Array.isArray(browseRoot.onResponseReceivedEndpoints)) {
          for (const ep of browseRoot.onResponseReceivedEndpoints) {
            const items = ep?.appendContinuationItemsAction?.continuationItems ||
                          ep?.reloadContinuationItemsCommand?.continuationItems;
            if (items) hits += pruneFeedItemsArray(items);
          }
        }
      } catch (_) {}

      if (hits > 0) {
        E_STAT.pruned += hits;
        syncEStat(false);
      }
      return hits;
    }

    function runCombinedDataPipeline(obj) {
      if (!obj || typeof obj !== 'object') return obj;
      if (AD_ON) pruneAdObject(obj);
      if (ORIG_ON) stripAutoDubbingDeep(obj);
      return obj;
    }

    /* ── 模块E L1：2026-12 参数轮转（oaeb + eAFgAQ）与 SABR 0x0 假缓冲秒恢复引擎 ── */
    const STAGES = [
      'oaeb',          // 2026-11/12 uBO 首选参数: oAEBogYBLg（避免首帧 SABR 15 秒黑屏挂起）
      'param_first',   // AdGuard 参数 1: eAFgAQ
      'param_second',  // AdGuard 参数 2: 8AUB + CHANNEL
      'client_screen', // clientScreen = CHANNEL
      'pyv',           // adPlaybackContext.pyv = true
      'ad_type',       // adPlaybackContext.adType = AD_TYPE_INSTREAM
      'none'           // 兜底透传
    ];

    const TOKENS = {
      OAEB: 'oAEBogYBLg',
      FIRST: 'eAFgAQ',
      SECOND: '8AUB',
      YAHI_PREFIX: 'YAHI',
      SCREEN_CHANNEL: 'CHANNEL'
    };

    const ROTATED_PARAM_SET = new Set([TOKENS.OAEB, TOKENS.FIRST, TOKENS.SECOND]);

    let wallStage = STAGES[0];
    let clientScreenForcedByUs = false;
    let stageAttemptTracker = createAttemptTracker();
    const exhaustedVideos = new Set();

    function createAttemptTracker() {
      let trackedVid = null;
      let trackedStage = null;
      let count = 0;
      return (nextStage, vid) => {
        if (!nextStage || !vid) return false;
        if (trackedVid === vid && trackedStage === nextStage) count++;
        else { trackedVid = vid; trackedStage = nextStage; count = 1; }
        if (count >= 2) { count = 0; return true; }
        return false;
      };
    }

    function setWallStage(next) {
      if (wallStage !== next) {
        ytLog(`参数阶段切换: ${wallStage} -> ${next}`);
        wallStage = next;
        E_STAT.stage = next;
        syncEStat(true);
      }
    }

    function advanceWallStage() {
      const idx = STAGES.indexOf(wallStage);
      const next = idx < 0 ? 'none' : (STAGES[idx + 1] ?? 'none');
      setWallStage(next);
      return next;
    }

    function syncVideoIdReset(vid) {
      if (!vid) return;
      if (YT_STATE.currentVideoId && YT_STATE.currentVideoId !== vid) {
        setWallStage(STAGES[0]);
        clientScreenForcedByUs = false;
        stageAttemptTracker = createAttemptTracker();
        exhaustedVideos.clear();
        if (YT_STATE.sabrHoldTimer) {
          NATIVE.clearTimeout(YT_STATE.sabrHoldTimer);
          YT_STATE.sabrHoldTimer = null;
        }
        YT_STATE.sabrHoldCandidateAt = 0;
        YT_STATE.sabrLastRecoveryAt = 0;
        YT_STATE.sabrHoldTriggeredForVid = null;
        YT_STATE.sabrHoldCount = 0;
      }
      YT_STATE.currentVideoId = vid;
    }

    function spoofVisibilityVisible() {
      try {
        NATIVE.defineProperty(win.document, 'visibilityState', {
          get: () => 'visible',
          configurable: true
        });
      } catch (_) {}
    }

    function restoreVisibilityState() {
      try {
        if (NATIVE.visibilityDesc) {
          NATIVE.defineProperty(win.document, 'visibilityState', NATIVE.visibilityDesc);
        }
      } catch (_) {}
    }

    function tagRefererReloadXhr(pbCtx) {
      try {
        const cpc = pbCtx?.contentPlaybackContext;
        if (cpc && typeof cpc === 'object' && typeof cpc.referer === 'string') {
          if (!cpc.referer.endsWith('#reloadxhr')) {
            cpc.referer += '#reloadxhr';
          }
        }
      } catch (_) {}
    }

    function cleanPreviousRotationArtifacts(payload, pbCtx) {
      const targets = [payload, payload.playerRequest, pbCtx];
      if (
        payload.context?.client?.clientScreen === TOKENS.SCREEN_CHANNEL &&
        targets.some((t) => t && ROTATED_PARAM_SET.has(t.params))
      ) {
        clientScreenForcedByUs = true;
      }
      for (const t of targets) {
        if (t && ROTATED_PARAM_SET.has(t.params)) {
          delete t.params;
        }
      }
      const adPb = pbCtx?.adPlaybackContext;
      if (adPb && typeof adPb === 'object') {
        if (adPb.pyv === true) delete adPb.pyv;
        if (adPb.adType === 'AD_TYPE_INSTREAM') delete adPb.adType;
        if (Object.keys(adPb).length === 0) {
          delete pbCtx.adPlaybackContext;
        }
      }
    }

    function forceClientScreenChannel(payload) {
      if (payload.context?.client && payload.context.client.clientScreen !== TOKENS.SCREEN_CHANNEL) {
        clientScreenForcedByUs = true;
        payload.context.client.clientScreen = TOKENS.SCREEN_CHANNEL;
      }
    }

    function stripAppInstallData(payload) {
      if (payload.playbackContext || payload.playerRequest) {
        delete payload.context?.client?.configInfo?.appInstallData;
      }
    }

    function applyTokenParams(payload, pbCtx, token) {
      payload.params = token;
      pbCtx.params = token;
      if (payload.playerRequest && payload.playerRequest.params !== token) {
        payload.playerRequest.params = token;
      }
      if (payload.playbackContext && payload.playbackContext.params !== token) {
        payload.playbackContext.params = token;
      }
    }

    function mutatePlayerPayload(payload, pbCtx) {
      if (!AD_ON || checkPremiumStatus()) return;
      try {
        if (!payload?.context?.client || !pbCtx || typeof pbCtx !== 'object') return;
        if (isShortsPath() || isTvPath()) return;

        if (payload.createCommentParams) {
          if (typeof payload.context.client.userAgent === 'string') {
            payload.context.client.userAgent = payload.context.client.userAgent.replace(
              /; (?:channel|oaeb|eafg|yaf4)\b/g,
              ''
            );
          }
          return;
        }

        // AdGuard 2026-12: 跳过可见性与心跳统计请求，保持观看历史与续播正常
        if ('vis' in pbCtx || 'lactMilliseconds' in pbCtx) return;

        const clientName = payload.context.client.clientName;
        // YouTube Music (WEB_REMIX) 仅用响应裁剪，不改写桌面端参数
        if (clientName === 'WEB_REMIX') return;
        // 移动端 MWEB 仅注入 lactMilliseconds（对齐 AdGuard m.youtube.com 规则）
        if (clientName === 'MWEB' || host === 'm.youtube.com') {
          if (pbCtx.contentPlaybackContext && typeof pbCtx.contentPlaybackContext === 'object') {
            pbCtx.contentPlaybackContext.lactMilliseconds = String(Date.now());
          }
          stripAppInstallData(payload);
          return;
        }

        const player = win.document?.getElementById('movie_player');
        const status = player?.getPlayerResponse?.()?.playabilityStatus?.status;

        const rco = new URLSearchParams(win.location?.search || '').get('rco');
        if (status === 'CONTENT_CHECK_REQUIRED' || rco === '1') {
          payload.racyCheckOk = true;
          if (payload.playerRequest) payload.playerRequest.racyCheckOk = true;
        }

        const vid = payload.videoId || payload.playerRequest?.videoId;
        if (vid) syncVideoIdReset(vid);

        cleanPreviousRotationArtifacts(payload, pbCtx);

        let activeStage = wallStage;
        if (status === 'LOGIN_REQUIRED' || (status === 'CONTENT_CHECK_REQUIRED' && !payload.racyCheckOk)) {
          activeStage = 'none';
        }

        if (isEmbedPath() || clientName === 'WEB_EMBEDDED_PLAYER') {
          if (activeStage === 'oaeb' || activeStage === 'param_first') {
            applyTokenParams(payload, pbCtx, TOKENS.FIRST);
            tagRefererReloadXhr(pbCtx);
            stripAppInstallData(payload);
            return;
          }
          if (activeStage === 'param_second' || activeStage === 'client_screen') {
            forceClientScreenChannel(payload);
            tagRefererReloadXhr(pbCtx);
            stripAppInstallData(payload);
            return;
          }
        }

        const allowParamStage =
          payload.context.client.clientScreen !== TOKENS.SCREEN_CHANNEL || clientScreenForcedByUs;
        const hasYahi = typeof payload.params === 'string' && payload.params.startsWith(TOKENS.YAHI_PREFIX);

        if (activeStage === 'oaeb' && allowParamStage && !hasYahi) {
          applyTokenParams(payload, pbCtx, TOKENS.OAEB);
          if (pbCtx.contentPlaybackContext && typeof pbCtx.contentPlaybackContext === 'object') {
            pbCtx.contentPlaybackContext.lactMilliseconds = String(Date.now());
          }
          tagRefererReloadXhr(pbCtx);
          spoofVisibilityVisible();
          stripAppInstallData(payload);
          return;
        }

        if (activeStage === 'param_first' && allowParamStage && !hasYahi) {
          applyTokenParams(payload, pbCtx, TOKENS.FIRST);
          if (pbCtx.contentPlaybackContext && typeof pbCtx.contentPlaybackContext === 'object') {
            pbCtx.contentPlaybackContext.lactMilliseconds = String(Date.now());
          }
          tagRefererReloadXhr(pbCtx);
          spoofVisibilityVisible();
          stripAppInstallData(payload);
          return;
        }

        if (activeStage === 'param_second' && allowParamStage && !hasYahi) {
          applyTokenParams(payload, pbCtx, TOKENS.SECOND);
          if (!payload.playlistId) forceClientScreenChannel(payload);
          if (pbCtx.contentPlaybackContext && typeof pbCtx.contentPlaybackContext === 'object') {
            pbCtx.contentPlaybackContext.lactMilliseconds = String(Date.now());
          }
          tagRefererReloadXhr(pbCtx);
          spoofVisibilityVisible();
          stripAppInstallData(payload);
          return;
        }

        if (activeStage === 'client_screen' && clientName === 'WEB') {
          forceClientScreenChannel(payload);
          if (pbCtx.contentPlaybackContext && typeof pbCtx.contentPlaybackContext === 'object') {
            pbCtx.contentPlaybackContext.lactMilliseconds = String(Date.now());
          }
          tagRefererReloadXhr(pbCtx);
          spoofVisibilityVisible();
          stripAppInstallData(payload);
          return;
        }

        if (
          activeStage === 'pyv' &&
          allowParamStage &&
          !pbCtx.params?.startsWith(TOKENS.FIRST) &&
          !pbCtx.params?.startsWith(TOKENS.SECOND) &&
          !pbCtx.params?.startsWith(TOKENS.OAEB)
        ) {
          pbCtx.adPlaybackContext = { ...pbCtx.adPlaybackContext, pyv: true };
          if (pbCtx.contentPlaybackContext && typeof pbCtx.contentPlaybackContext === 'object') {
            pbCtx.contentPlaybackContext.lactMilliseconds = String(Date.now());
          }
          tagRefererReloadXhr(pbCtx);
          spoofVisibilityVisible();
          stripAppInstallData(payload);
          return;
        }

        if (activeStage === 'ad_type') {
          pbCtx.adPlaybackContext = { ...pbCtx.adPlaybackContext, adType: 'AD_TYPE_INSTREAM' };
          if (pbCtx.contentPlaybackContext && typeof pbCtx.contentPlaybackContext === 'object') {
            pbCtx.contentPlaybackContext.lactMilliseconds = String(Date.now());
          }
          tagRefererReloadXhr(pbCtx);
          spoofVisibilityVisible();
          stripAppInstallData(payload);
          return;
        }

        if (activeStage === 'none') {
          restoreVisibilityState();
        }
      } catch (_) {}
    }

    function processOutboundJsonObject(obj) {
      if (!AD_ON || !obj || typeof obj !== 'object') return false;
      let touched = false;

      if (obj.adSignalsInfo?.params) {
        obj.adSignalsInfo.params.length = 0;
        touched = true;
      }

      const pbCtx = obj.playbackContext || obj.playerRequest?.playbackContext;
      if (pbCtx && typeof pbCtx === 'object') {
        const adPb = pbCtx.adPlaybackContext;
        if (!adPb || adPb.pyv === true || adPb.adType === 'AD_TYPE_INSTREAM') {
          mutatePlayerPayload(obj, pbCtx);
          touched = true;
        }
      } else if (obj.serializedThirdPartyEmbedConfig && (wallStage === 'oaeb' || wallStage === 'param_first')) {
        if (typeof obj.params !== 'string' || !obj.params.startsWith(TOKENS.YAHI_PREFIX)) {
          obj.params = TOKENS.FIRST;
        }
        touched = true;
      }
      return touched;
    }

    function rewriteOutboundBodyString(bodyStr) {
      if (
        !AD_ON ||
        typeof bodyStr !== 'string' ||
        (!bodyStr.includes('"contentPlaybackContext"') &&
          !bodyStr.includes('"adSignalsInfo"') &&
          !bodyStr.includes('"serializedThirdPartyEmbedConfig"') &&
          !bodyStr.includes('"createCommentParams"'))
      ) {
        return bodyStr;
      }
      try {
        const parsed = NATIVE.jsonParse(bodyStr);
        if (processOutboundJsonObject(parsed)) {
          return NATIVE.jsonStringify(parsed);
        }
      } catch (_) {}
      return bodyStr;
    }

    function isAntiAdblockUnplayableResponse(obj) {
      if (!obj || typeof obj !== 'object') return false;
      const ps = obj.playabilityStatus || obj.playerResponse?.playabilityStatus;
      if (!ps || ps.status !== 'UNPLAYABLE') return false;
      const errScreen = ps.errorScreen;
      if (errScreen?.playerErrorMessageRenderer?.playerCaptchaViewModel) {
        return false;
      }
      if (errScreen?.playerErrorMessageRenderer) return true;
      try {
        const interstitialRuns =
          errScreen?.playerInterstitialRenderer?.content?.interstitialViewModel?.description?.commandRuns;
        if (interstitialRuns) {
          const s = NATIVE.jsonStringify(interstitialRuns);
          if (s.includes('WEB_PAGE_TYPE_UNKNOWN') || s.includes('youtube/answer/3037019')) {
            return true;
          }
        }
      } catch (_) {}
      return false;
    }

    /* ── JSON.parse / JSON.stringify / TextEncoder / Request 共享钩子 ── */
    function installJsonAndOutboundHooks() {
      let jsonParseWritable = false;
      try {
        const desc = NATIVE.getOwnPropDesc(win.JSON, 'parse');
        jsonParseWritable = !!(desc && (desc.writable || desc.set));
      } catch (_) {}

      if (!jsonParseWritable && AD_ON) {
        win.String.prototype.replace = makeProxy(
          win.String.prototype.replace,
          {
            apply(target, thisArg, args) {
              try {
                if (
                  typeof thisArg === 'string' &&
                  thisArg.includes('"minimumPlaybackRate":100,"maximumPlaybackRate":100')
                ) {
                  thisArg = thisArg.replace(
                    '"minimumPlaybackRate":100,"maximumPlaybackRate":100',
                    '"minimumPlaybackRate":25,"maximumPlaybackRate":200'
                  );
                }
              } catch (_) {}
              return Reflect.apply(target, thisArg, args);
            }
          },
          'replace'
        );
        setWallStage('client_screen');
      }

      if (jsonParseWritable) {
        win.JSON.parse = makeProxy(
          NATIVE.jsonParse,
          {
            apply(target, thisArg, args) {
              const parsed = Reflect.apply(target, thisArg, args);
              if (!parsed || typeof parsed !== 'object') return parsed;
              try {
                if (AD_ON && !isShortsPath() && !isTvPath() && wallStage !== 'none') {
                  if (parsed.responseContext || parsed.playabilityStatus) {
                    if (isAntiAdblockUnplayableResponse(parsed)) {
                      advanceWallStage();
                      return parsed;
                    }
                    if (wallStage === 'ad_type' && parsed.playerConfig?.granularVariableSpeedConfig) {
                      parsed.playerConfig.granularVariableSpeedConfig.maximumPlaybackRate = 200;
                      parsed.playerConfig.granularVariableSpeedConfig.minimumPlaybackRate = 25;
                    }
                  }
                }
                runCombinedDataPipeline(parsed);
              } catch (_) {}
              return parsed;
            }
          },
          'parse'
        );
      }

      if (!AD_ON) return;

      let jsonStringifyWritable = false;
      try {
        const sDesc = NATIVE.getOwnPropDesc(win.JSON, 'stringify');
        jsonStringifyWritable = !!(sDesc && (sDesc.writable || sDesc.set));
      } catch (_) {}

      if (jsonStringifyWritable) {
        win.JSON.stringify = makeProxy(
          NATIVE.jsonStringify,
          {
            apply(target, thisArg, args) {
              try {
                const first = args[0];
                if (first && typeof first === 'object' && !isShortsPath() && !isTvPath()) {
                  processOutboundJsonObject(first);
                }
              } catch (_) {}
              return Reflect.apply(target, thisArg, args);
            }
          },
          'stringify'
        );
      } else if (NATIVE.objAssign) {
        win.Object.assign = makeProxy(
          NATIVE.objAssign,
          {
            apply(target, thisArg, args) {
              const res = Reflect.apply(target, thisArg, args);
              try {
                if (args.length === 3 && res && typeof res.body === 'string') {
                  res.body = rewriteOutboundBodyString(res.body);
                }
              } catch (_) {}
              return res;
            }
          },
          'assign'
        );
      }

      if (NATIVE.textEncode) {
        win.TextEncoder.prototype.encode = makeProxy(
          NATIVE.textEncode,
          {
            apply(target, thisArg, args) {
              try {
                if (!isShortsPath() && !isTvPath() && typeof args[0] === 'string') {
                  args[0] = rewriteOutboundBodyString(args[0]);
                }
              } catch (_) {}
              return Reflect.apply(target, thisArg, args);
            }
          },
          'encode'
        );
      }

      if (NATIVE.Request) {
        win.Request = makeProxy(
          NATIVE.Request,
          {
            construct(target, args, newTarget) {
              try {
                const url = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
                const body = args[1]?.body;
                if (url.includes('youtubei') && !isShortsPath() && !isTvPath() && typeof body === 'string') {
                  args[1] = { ...args[1], body: rewriteOutboundBodyString(body) };
                }
              } catch (_) {}
              return Reflect.construct(target, args, newTarget);
            }
          },
          'Request'
        );
      }
    }

    /* ── SABR 0x0 假缓冲秒恢复 + 错误屏安全恢复 ── */
    function getPlayerSnapshot() {
      const player = win.document?.getElementById('movie_player');
      if (!player) return { player: null };
      return {
        player,
        response: player.getPlayerResponse?.(),
        stats: player.getStatsForNerds?.(),
        progress: player.getProgressState?.(),
        isBuffering: !!player.getPlayerStateObject?.()?.isBuffering
      };
    }

    function isSabrZeroHoldState(isBuffering, stats) {
      return (
        isBuffering &&
        stats?.buffer_health_seconds === '0.00 s' &&
        stats?.resolution === '0x0' &&
        !stats?.debug_info?.startsWith?.('SSAP, AD') &&
        wallStage !== 'none'
      );
    }

    function onSabrSignalDetected() {
      if (!AD_ON || YT_STATE.navigating || checkPremiumStatus()) return;
      const { player, response, stats, isBuffering } = getPlayerSnapshot();
      if (!player || !isWatchOrEmbed()) return;
      if (!isSabrZeroHoldState(isBuffering, stats)) return;

      const vid = extractCurrentVideoId(player);
      if (!vid) return;
      syncVideoIdReset(vid);

      const now = Date.now();
      if (YT_STATE.sabrLastRecoveryAt && now - YT_STATE.sabrLastRecoveryAt < 1500) return;

      if (!YT_STATE.sabrHoldCandidateAt) {
        YT_STATE.sabrHoldCandidateAt = now;
      }
      if (now - YT_STATE.sabrHoldCandidateAt < 750) {
        if (!YT_STATE.sabrHoldTimer) {
          YT_STATE.sabrHoldTimer = NATIVE.setTimeout(() => {
            YT_STATE.sabrHoldTimer = null;
            tryExecuteSabrHoldRecovery(response);
          }, 800);
        }
        return;
      }
      tryExecuteSabrHoldRecovery(response);
    }

    function tryExecuteSabrHoldRecovery(cachedResp) {
      if (YT_STATE.sabrHoldTimer) {
        NATIVE.clearTimeout(YT_STATE.sabrHoldTimer);
        YT_STATE.sabrHoldTimer = null;
      }
      if (!AD_ON || YT_STATE.navigating || checkPremiumStatus()) return;
      const { player, response: liveResp, stats, isBuffering } = getPlayerSnapshot();
      const response = liveResp || cachedResp;
      if (!player || !isWatchOrEmbed()) return;
      if (!isSabrZeroHoldState(isBuffering, stats)) {
        YT_STATE.sabrHoldCandidateAt = 0;
        return;
      }

      const vid = extractCurrentVideoId(player);
      if (!vid || YT_STATE.sabrHoldCount >= 4) return;
      const now = Date.now();
      if (YT_STATE.sabrLastRecoveryAt && now - YT_STATE.sabrLastRecoveryAt < 1500) return;

      const baseUrl = response?.playbackTracking?.videostatsPlaybackUrl?.baseUrl || '';
      if (baseUrl.includes('reloadxhr')) {
        advanceWallStage();
      }

      YT_STATE.sabrHoldCandidateAt = 0;
      YT_STATE.sabrLastRecoveryAt = now;
      YT_STATE.sabrHoldCount++;
      YT_STATE.sabrHoldTriggeredForVid = vid;
      E_STAT.sabrRecovered++;
      syncEStat(true);

      const startSec = extractStartSeconds(player, response, vid);
      ytLog(`检测到 SABR 0x0 假缓冲，秒级恢复 ${vid} @ ${startSec}s [stage=${wallStage}]`);
      try {
        player.loadVideoById?.(vid, startSec);
        NATIVE.setTimeout(() => restorePlaylistPanelIfNeeded(player), 600);
      } catch (_) {}
    }

    function installWallDomRecoveryObserver() {
      if (!AD_ON) return;

      const ERROR_SCREEN_SEL = 'yt-playability-error-supported-renderers#error-screen:has(>*)';
      const MINI_ERROR_SEL = 'yt-playability-error-supported-renderers.ytdMiniplayerPlayerContainerPlayabilityError:has(>*)';
      const UNAVAIL_FLEXY_SEL = 'ytd-watch-flexy[player-unavailable]';
      const YTP_ERROR_SEL = '#movie_player > .ytp-error';
      const AGE_HELP_LINK_SEL = 'yt-playability-error-supported-renderers#error-screen a[href*="//support.google.com/youtube/answer/2802245"]';

      const clearForcedDisplayNone = (el) => {
        if (
          el &&
          el.style?.getPropertyValue('display') === 'none' &&
          el.style?.getPropertyPriority('display') === 'important'
        ) {
          el.style.removeProperty('display');
          if (!el.style.length) el.removeAttribute('style');
        }
      };

      let lastRecoveryAt = 0;

      const inspectErrorState = () => {
        if (YT_STATE.navigating || checkPremiumStatus()) return;
        if (YT_STATE.navFinishedAt && Date.now() - YT_STATE.navFinishedAt < 1200) return;

        const player = win.document?.getElementById('movie_player');
        if (!player) return;
        const vid = extractCurrentVideoId(player);
        if (!vid) return;
        syncVideoIdReset(vid);

        const mainVideo = player.querySelector?.('video.html5-main-video');
        const mediaAlreadyActive =
          mainVideo && !mainVideo.paused && mainVideo.readyState >= 3 && mainVideo.currentTime > 0.5;

        const resp = player.getPlayerResponse?.();
        const status = resp?.playabilityStatus?.status;
        const hasCaptcha = !!resp?.playabilityStatus?.errorScreen?.playerErrorMessageRenderer?.playerCaptchaViewModel;
        const ageLink = win.document.querySelector(AGE_HELP_LINK_SEL);

        const errEl = win.document.querySelector(ERROR_SCREEN_SEL);
        const miniErrEl = win.document.querySelector(MINI_ERROR_SEL);
        const flexyUnavail = win.document.querySelector(UNAVAIL_FLEXY_SEL);

        if (!ageLink && !hasCaptcha) {
          if (status === 'LOGIN_REQUIRED' || status === 'CONTENT_CHECK_REQUIRED') {
            clearForcedDisplayNone(errEl);
            clearForcedDisplayNone(miniErrEl);
            return;
          }
          if (flexyUnavail || miniErrEl) {
            errEl?.style.setProperty('display', 'none', 'important');
            miniErrEl?.style.setProperty('display', 'none', 'important');
            flexyUnavail?.removeAttribute('player-unavailable');
          }
        }

        if (mediaAlreadyActive || ageLink || hasCaptcha) return;
        if (status === 'LOGIN_REQUIRED' || status === 'CONTENT_CHECK_REQUIRED') return;

        const ytpErr = win.document.querySelector(YTP_ERROR_SEL);
        const visibleFailure =
          isElementActuallyVisible(ytpErr) ||
          isElementActuallyVisible(errEl) ||
          !!flexyUnavail ||
          isAntiAdblockUnplayableResponse(resp);

        const errCode = player.getVideoData?.()?.errorCode;
        if (!visibleFailure || (errCode == null && !isAntiAdblockUnplayableResponse(resp))) return;
        if (isEmbedPath() && !resp) return;
        if (Date.now() - lastRecoveryAt < 1500) return;

        lastRecoveryAt = Date.now();
        const startSec = extractStartSeconds(player, resp, vid);

        if (wallStage === 'none') {
          if (exhaustedVideos.has(vid)) return;
          exhaustedVideos.add(vid);
          player.loadVideoById?.(vid, startSec);
          NATIVE.setTimeout(() => restorePlaylistPanelIfNeeded(player), 600);
          return;
        }

        const nextStage = STAGES[STAGES.indexOf(wallStage) + 1] ?? 'none';
        if (stageAttemptTracker(nextStage, vid)) {
          setWallStage(nextStage);
        }
        ytLog(`拦截屏恢复 -> loadVideoById(${vid}, ${startSec}) [stage=${wallStage}]`);
        try {
          player.loadVideoById?.(vid, startSec);
          NATIVE.setTimeout(() => restorePlaylistPanelIfNeeded(player), 600);
        } catch (_) {}
      };

      const startObserver = () => {
        const root = win.document?.documentElement;
        if (!root) {
          NATIVE.setTimeout(startObserver, 25);
          return;
        }
        let scheduled = false;
        new MutationObserver(() => {
          if (scheduled) return;
          scheduled = true;
          NATIVE.setTimeout(() => {
            scheduled = false;
            inspectErrorState();
          }, 120);
        }).observe(root, { attributes: true, childList: true, subtree: true });
      };
      startObserver();
    }

    /* ── 模块E L3 + 模块C 共享初始数据陷阱（ytInitialPlayerResponse / ytInitialData / ytcfg）── */
    function sanitizeExperimentFlags(flags) {
      if (!flags || typeof flags !== 'object') return;
      flags.web_streaming_watch = false;
      flags.all_web_enable_network_machine = false;
      flags.all_web_network_machine_raw_request = false;
      flags.web_enable_network_machine = false;
    }

    function sanitizeYtcfgObject(cfgObj) {
      if (!cfgObj || typeof cfgObj !== 'object') return;
      try {
        if (cfgObj.EXPERIMENT_FLAGS) sanitizeExperimentFlags(cfgObj.EXPERIMENT_FLAGS);
        if (cfgObj.data_?.EXPERIMENT_FLAGS) sanitizeExperimentFlags(cfgObj.data_.EXPERIMENT_FLAGS);
        if (cfgObj.openPopupConfig?.supportedPopups?.adBlockMessageViewModel) {
          delete cfgObj.openPopupConfig.supportedPopups.adBlockMessageViewModel;
        }
      } catch (_) {}
    }

    function hookYtcfgSet(ytcfgInstance) {
      if (!AD_ON || !ytcfgInstance || typeof ytcfgInstance !== 'object') return;
      sanitizeYtcfgObject(ytcfgInstance);
      if (typeof ytcfgInstance.set === 'function' && !ytcfgInstance.set.__vtbHooked) {
        const origSet = ytcfgInstance.set;
        const wrappedSet = makeProxy(
          origSet,
          {
            apply(target, thisArg, args) {
              try {
                if (args[0] && typeof args[0] === 'object') sanitizeYtcfgObject(args[0]);
                if (args[0] === 'EXPERIMENT_FLAGS' && args[1] && typeof args[1] === 'object') {
                  sanitizeExperimentFlags(args[1]);
                }
              } catch (_) {}
              const res = Reflect.apply(target, thisArg, args);
              sanitizeYtcfgObject(thisArg);
              return res;
            }
          },
          'set'
        );
        try {
          NATIVE.defineProperty(wrappedSet, '__vtbHooked', { value: true, enumerable: false });
        } catch (_) {}
        ytcfgInstance.set = wrappedSet;
      }
    }

    function installInitialTraps() {
      const trapGlobalJsonProp = (propName) => {
        try {
          const existing = NATIVE.getOwnPropDesc(win, propName);
          if (existing && !existing.configurable) {
            if (win[propName] && typeof win[propName] === 'object') runCombinedDataPipeline(win[propName]);
            return;
          }
          let internalVal =
            win[propName] && typeof win[propName] === 'object'
              ? runCombinedDataPipeline(win[propName])
              : win[propName];
          let assigned = internalVal !== undefined;

          const getter = registerCloak(() => internalVal, null, `get ${propName}`);
          const setter = registerCloak((val) => {
            assigned = true;
            internalVal = val && typeof val === 'object' ? runCombinedDataPipeline(val) : val;
            if (propName === 'ytInitialData') checkPremiumStatus();
          }, null, `set ${propName}`);

          NATIVE.defineProperty(win, propName, {
            configurable: true,
            enumerable: true,
            get: getter,
            set: setter
          });

          win.addEventListener('DOMContentLoaded', () => {
            if (!assigned) {
              try { delete win[propName]; } catch (_) {}
            }
          }, { once: true });
        } catch (_) {}
      };

      trapGlobalJsonProp('ytInitialPlayerResponse');
      if (AD_ON) {
        trapGlobalJsonProp('ytInitialData');

        try {
          const desc = NATIVE.getOwnPropDesc(win, 'google_ad_status');
          if (!desc || desc.configurable) {
            NATIVE.defineProperty(win, 'google_ad_status', {
              configurable: true,
              enumerable: true,
              get: registerCloak(() => 1, null, 'get google_ad_status'),
              set: registerCloak(() => {}, null, 'set google_ad_status')
            });
          }
        } catch (_) {}

        try {
          if (win.ytcfg) {
            hookYtcfgSet(win.ytcfg);
          } else {
            let ytcfgVal = win.ytcfg;
            NATIVE.defineProperty(win, 'ytcfg', {
              configurable: true,
              enumerable: true,
              get: registerCloak(() => ytcfgVal, null, 'get ytcfg'),
              set: registerCloak((v) => {
                ytcfgVal = v;
                hookYtcfgSet(v);
              }, null, 'set ytcfg')
            });
          }
        } catch (_) {}

        win.addEventListener('DOMContentLoaded', () => {
          if (win.ytcfg) hookYtcfgSet(win.ytcfg);
          checkPremiumStatus();
        }, { once: true });
      }
    }

    /* ── 模块E L4 + L2 + 模块C 共享网络代理（Fetch & XHR 广告拦截 + 单次响应净化）── */
    const BLOCK_URL_RE = new RegExp(
      [
        'doubleclick\\.net',
        'googlesyndication\\.com',
        'googleadservices\\.com',
        'adservice\\.google\\.',
        '2mdn\\.net',
        '\\/youtubei\\/v\\d+\\/player\\/ad_break',
        '\\/pagead\\/(?!lvz)',
        '\\/ptracking',
        '\\/api\\/stats\\/ads',
        '[?&]ad_type=',
        '\\/get_midroll_info',
        '\\/get_video_info\\?[^#]*=adunit&',
        'googlevideo\\.com\\/videoplayback[^#]*(?:[?&]oad=|ctier=L&[^#]*%2Cxpc%2Cctier%2C)',
        'googlevideo\\.com\\/initplayback\\?[^#]*[?&]oad='
      ].join('|'),
      'i'
    );

    const ALLOW_URL_RE = /\/pagead\/lvz|\/api\/stats\/(?:playback|watchtime|atr)/i;

    function shouldBlockRequestUrl(url) {
      if (!AD_ON || !url || typeof url !== 'string') return false;
      if (ALLOW_URL_RE.test(url)) return false;
      return BLOCK_URL_RE.test(url);
    }

    function needsRawSanitize(rawText) {
      if (!rawText || typeof rawText !== 'string') return false;
      if (ORIG_ON && rawText.includes('isAutoDubbed')) return true;
      if (!AD_ON) return false;
      return (
        rawText.includes('adPlacements') ||
        rawText.includes('adSlots') ||
        rawText.includes('playerAds') ||
        rawText.includes('adSlotRenderer') ||
        rawText.includes('bkaEnforcementMessageViewModel') ||
        rawText.includes('unserializedPrefetchData') ||
        rawText.includes('youThereRenderer') ||
        rawText.includes('muteOnStart') ||
        rawText.includes('"isAd"')
      );
    }

    function sanitizeRawJsonText(rawText, url) {
      if (!needsRawSanitize(rawText)) return rawText;

      let prefix = '';
      let jsonBody = rawText;
      if (rawText.startsWith(")]}'")) {
        const nl = rawText.indexOf('\n');
        if (nl !== -1) {
          prefix = rawText.slice(0, nl + 1);
          jsonBody = rawText.slice(nl + 1);
        }
      }

      try {
        const data = NATIVE.jsonParse(jsonBody);
        runCombinedDataPipeline(data);
        return prefix + NATIVE.jsonStringify(data);
      } catch (_) {
        if (AD_ON && !isTvPath() && /\/player|\/get_watch|\/playlist\?list=|\/watch\?/.test(url)) {
          return rawText.replace(/"(adPlacements|adSlots|playerAds)":/g, '"no_ads":');
        }
        return rawText;
      }
    }

    function installUnifiedNetworkHooks() {
      if (NATIVE.fetch) {
        win.fetch = makeProxy(
          NATIVE.fetch,
          {
            async apply(target, thisArg, args) {
              let url = '';
              try {
                const input = args[0];
                url = typeof input === 'string' ? input : (input?.url || String(input || ''));

                if (shouldBlockRequestUrl(url)) {
                  E_STAT.blocked++;
                  syncEStat(false);
                  ytLog('Fetch 已拦截广告请求:', url.slice(0, 100));
                  return new NATIVE.Response('', { status: 204, statusText: 'No Content' });
                }

                if (
                  AD_ON &&
                  url.includes('youtubei') &&
                  !isShortsPath() &&
                  !isTvPath() &&
                  typeof args[1]?.body === 'string'
                ) {
                  args[1] = { ...args[1], body: rewriteOutboundBodyString(args[1].body) };
                }
              } catch (_) {}

              const resp = await Reflect.apply(target, thisArg, args);
              if (!url || !PRUNE_TARGET_URL_RE.test(url)) return resp;

              try {
                const cloned = resp.clone();
                const text = await cloned.text();
                const sanitized = sanitizeRawJsonText(text, url);
                if (sanitized === text) return resp;
                return new NATIVE.Response(sanitized, {
                  status: resp.status,
                  statusText: resp.statusText,
                  headers: resp.headers
                });
              } catch (_) {
                return resp;
              }
            }
          },
          'fetch'
        );
      }

      if (NATIVE.XMLHttpRequest && NATIVE.xhrOpen && NATIVE.xhrSend) {
        const XHR_META = new WeakMap();

        win.XMLHttpRequest.prototype.open = makeProxy(
          NATIVE.xhrOpen,
          {
            apply(target, thisArg, args) {
              const url = typeof args[1] === 'string' ? args[1] : String(args[1] || '');
              const blocked = shouldBlockRequestUrl(url);
              XHR_META.set(thisArg, { url, blocked, prunedText: null, rawCache: null });
              if (blocked) {
                E_STAT.blocked++;
                syncEStat(false);
                ytLog('XHR 已拦截广告请求:', url.slice(0, 100));
                return Reflect.apply(target, thisArg, [args[0] || 'GET', 'data:text/plain,', true]);
              }
              return Reflect.apply(target, thisArg, args);
            }
          },
          'open'
        );

        win.XMLHttpRequest.prototype.send = makeProxy(
          NATIVE.xhrSend,
          {
            apply(target, thisArg, args) {
              const meta = XHR_META.get(thisArg);
              if (meta?.blocked) {
                return Reflect.apply(target, thisArg, []);
              }
              if (AD_ON && !isShortsPath() && !isTvPath() && args[0]) {
                try {
                  const isArr = Array.isArray(args[0]);
                  const raw = isArr ? args[0][0] : args[0];
                  if (typeof raw === 'string') {
                    const rewritten = rewriteOutboundBodyString(raw);
                    if (rewritten !== raw) {
                      if (isArr) args[0][0] = rewritten;
                      else args[0] = rewritten;
                    }
                  }
                } catch (_) {}
              }
              return Reflect.apply(target, thisArg, args);
            }
          },
          'send'
        );

        if (NATIVE.xhrResponseTextDesc?.get) {
          const origGetText = NATIVE.xhrResponseTextDesc.get;
          const wrappedGetText = makeProxy(
            origGetText,
            {
              apply(target, thisArg, args) {
                const raw = Reflect.apply(target, thisArg, args);
                const meta = XHR_META.get(thisArg);
                if (!meta || meta.blocked || !raw || !PRUNE_TARGET_URL_RE.test(meta.url)) {
                  return raw;
                }
                if (thisArg.readyState !== 4) return raw;
                if (meta.rawCache === raw && meta.prunedText !== null) return meta.prunedText;
                meta.rawCache = raw;
                meta.prunedText = sanitizeRawJsonText(raw, meta.url);
                return meta.prunedText;
              }
            },
            'get responseText'
          );
          try {
            NATIVE.defineProperty(win.XMLHttpRequest.prototype, 'responseText', {
              ...NATIVE.xhrResponseTextDesc,
              get: wrappedGetText
            });
          } catch (_) {}
        }

        if (NATIVE.xhrResponseDesc?.get) {
          const origGetResp = NATIVE.xhrResponseDesc.get;
          const wrappedGetResp = makeProxy(
            origGetResp,
            {
              apply(target, thisArg, args) {
                const raw = Reflect.apply(target, thisArg, args);
                const meta = XHR_META.get(thisArg);
                if (!meta || meta.blocked || !raw || !PRUNE_TARGET_URL_RE.test(meta.url)) {
                  return raw;
                }
                if (thisArg.readyState !== 4) return raw;
                const rType = thisArg.responseType;
                if (rType === '' || rType === 'text') {
                  if (typeof raw === 'string') {
                    if (meta.rawCache === raw && meta.prunedText !== null) return meta.prunedText;
                    meta.rawCache = raw;
                    meta.prunedText = sanitizeRawJsonText(raw, meta.url);
                    return meta.prunedText;
                  }
                } else if (rType === 'json' && raw && typeof raw === 'object') {
                  runCombinedDataPipeline(raw);
                }
                return raw;
              }
            },
            'get response'
          );
          try {
            NATIVE.defineProperty(win.XMLHttpRequest.prototype, 'response', {
              ...NATIVE.xhrResponseDesc,
              get: wrappedGetResp
            });
          } catch (_) {}
        }
      }
    }

    /* ── 模块E L5：SSAP 服务端拼接广告跳过 + SABR 信号采集 ── */
    function installSsapAndSabrHooks() {
      if (!AD_ON) return;

      if (NATIVE.arrayPush) {
        win.Array.prototype.push = makeProxy(
          NATIVE.arrayPush,
          {
            apply(target, thisArg, args) {
              const item = args[0];
              if (item && typeof item === 'object' && item !== win) {
                try {
                  if (
                    item.constructor?.name === 'Uint8Array' &&
                    item.buffer?.byteLength === item.length &&
                    (item.length === 104 || item.length === 105)
                  ) {
                    onSabrSignalDetected();
                  }

                  if (
                    win.yt?.config_?.EXPERIMENT_FLAGS?.html5_enable_ssap_entity_id &&
                    typeof item.start === 'number' &&
                    item.end &&
                    item.namespace === 'ssap' &&
                    item.id
                  ) {
                    if (!YT_STATE.ssapCollecting && item.start === 0 && !YT_STATE.ssapIds.includes(item.id)) {
                      YT_STATE.ssapSegments.length = 0;
                      YT_STATE.ssapIds.length = 0;
                      YT_STATE.ssapCollecting = true;
                      Reflect.apply(NATIVE.arrayPush, YT_STATE.ssapSegments, [item]);
                      Reflect.apply(NATIVE.arrayPush, YT_STATE.ssapIds, [item.id]);
                    } else if (
                      YT_STATE.ssapCollecting &&
                      item.start !== 0 &&
                      !YT_STATE.ssapIds.includes(item.id)
                    ) {
                      Reflect.apply(NATIVE.arrayPush, YT_STATE.ssapSegments, [item]);
                      Reflect.apply(NATIVE.arrayPush, YT_STATE.ssapIds, [item.id]);
                    }
                  }
                } catch (_) {}
              }
              return Reflect.apply(target, thisArg, args);
            }
          },
          'push'
        );
      }

      if (NATIVE.mapHas) {
        win.Map.prototype.has = makeProxy(
          NATIVE.mapHas,
          {
            apply(target, thisArg, args) {
              if (args[0] === 'onSnackbarMessage') {
                try { onSabrSignalDetected(); } catch (_) {}
              }
              return Reflect.apply(target, thisArg, args);
            }
          },
          'has'
        );
      }

      win.addEventListener('DOMContentLoaded', () => {
        YT_STATE.ssapLastHref = win.location?.href || '';
        const checkSsapSeek = () => {
          if (!win.yt?.config_?.EXPERIMENT_FLAGS?.html5_enable_ssap_entity_id) return;
          const video = win.document?.querySelector('#movie_player video.html5-main-video, video');
          if (!video || !YT_STATE.ssapSegments.length || !Number.isFinite(video.duration)) return;

          const lastSeg = YT_STATE.ssapSegments[YT_STATE.ssapSegments.length - 1];
          const vidDur = Math.round(video.duration);
          const segEnd = Math.round(lastSeg.end / 1000);
          const key = YT_STATE.ssapIds.join(',');

          if (vidDur && vidDur === segEnd && (video.loop || YT_STATE.ssapLastKey !== key)) {
            const targetSec = lastSeg.start / 1000;
            if (video.currentTime < targetSec) {
              ytLog(`SSAP 拼接广告跳过 -> ${targetSec}s`);
              video.currentTime = targetSec;
              YT_STATE.ssapCollecting = false;
              YT_STATE.ssapLastKey = key;
              E_STAT.skipped++;
              syncEStat(true);
            }
          }
        };

        checkSsapSeek();
        const targetNode = win.document?.getElementById('movie_player') || win.document?.documentElement;
        if (targetNode) {
          new MutationObserver(() => {
            const curHref = win.location?.href || '';
            if (YT_STATE.ssapLastHref !== curHref) {
              YT_STATE.ssapLastHref = curHref;
              YT_STATE.ssapSegments.length = 0;
              YT_STATE.ssapIds.length = 0;
              YT_STATE.ssapCollecting = false;
            }
            checkSsapSeek();
          }).observe(targetNode, { childList: true, subtree: true });
        }
      }, { once: true });
    }

    /* ── 模块E L6：安全校验广告跳过器（防误伤 <10 分钟正片）+ 兜底冷卡死恢复 ── */
    function installAdSkipperAndStallWatchdog() {
      if (!AD_ON) return;

      const SKIP_BTN_SELECTORS = [
        '.ytp-skip-ad-button',
        '.ytp-ad-skip-button',
        '.ytp-ad-skip-button-modern',
        '.ytp-ad-skip-button-slot button',
        '.ytp-ad-overlay-close-button'
      ].join(',');

      const ACTIVE_AD_UI_SELECTORS = [
        '.ytp-ad-player-overlay',
        '.ytp-ad-player-overlay-layout',
        '.ytp-ad-preview-container',
        '.ytp-ad-simple-preview-container',
        '.ytp-skip-ad-button',
        '.ytp-ad-skip-button-modern'
      ].join(',');

      let preAdMuted = null;
      let preAdRate = null;
      let wasHandlingAd = false;

      const isConfirmedAdPlayback = (player) => {
        if (YT_STATE.navigating) return false;
        if (
          !player.classList.contains('ad-showing') &&
          !player.classList.contains('ad-interrupting')
        ) {
          return false;
        }
        try {
          if (typeof player.getAdState === 'function' && player.getAdState() === 1) return true;
          if (player.getVideoStats?.()?.ad_docid) return true;
        } catch (_) {}
        if (player.querySelector(ACTIVE_AD_UI_SELECTORS)) return true;

        const expectedVid = new URLSearchParams(win.location?.search || '').get('v');
        const loadedVid = player.getVideoData?.()?.video_id;
        if (expectedVid && loadedVid && expectedVid !== loadedVid) return true;
        return false;
      };

      const dismissEnforcementModal = () => {
        const enforcement = win.document?.querySelector('ytd-enforcement-message-view-model');
        if (!enforcement) return;
        const dialog = enforcement.closest('tp-yt-paper-dialog');
        if (dialog && isElementActuallyVisible(dialog)) {
          dialog.style.setProperty('display', 'none', 'important');
          dialog.removeAttribute('opened');
        }
        enforcement.remove();
        const backdrop = win.document?.querySelector('tp-yt-iron-backdrop.opened');
        if (backdrop) backdrop.remove();

        const mainVideo = win.document?.querySelector('#movie_player video.html5-main-video');
        if (mainVideo && mainVideo.paused && mainVideo.readyState >= 2 && isWatchOrEmbed()) {
          mainVideo.play().catch(() => {});
        }
      };

      const tick = () => {
        const doc = win.document;
        if (!doc) return;

        dismissEnforcementModal();

        const player = doc.getElementById('movie_player');
        if (!player) return;

        const btns = player.querySelectorAll(SKIP_BTN_SELECTORS);
        for (let i = 0; i < btns.length; i++) {
          try { btns[i].click(); } catch (_) {}
        }

        const video = player.querySelector('video.html5-main-video');
        if (!video) return;

        if (isConfirmedAdPlayback(player)) {
          if (!wasHandlingAd) {
            preAdMuted = video.muted;
            preAdRate = video.playbackRate || 1;
            wasHandlingAd = true;
            E_STAT.skipped++;
            syncEStat(true);
          }
          video.muted = true;
          try { video.playbackRate = 16; } catch (_) {}
          if (Number.isFinite(video.duration) && video.duration > 0.2) {
            try { video.currentTime = Math.max(0, video.duration - 0.05); } catch (_) {}
          }
          try {
            player.skipAd?.();
            player.finishAd?.();
          } catch (_) {}
        } else if (wasHandlingAd) {
          if (preAdMuted !== null) video.muted = preAdMuted;
          if (preAdRate !== null && video.playbackRate === 16) {
            try { video.playbackRate = preAdRate; } catch (_) {}
          }
          wasHandlingAd = false;
          preAdMuted = null;
          preAdRate = null;
        }
      };

      const attach = () => {
        if (!win.document?.documentElement) {
          NATIVE.setTimeout(attach, 50);
          return;
        }
        new MutationObserver(tick).observe(win.document.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'opened']
        });
        NATIVE.setInterval(tick, 600);
      };
      attach();

      // 兜底冷启动卡死守护（尊重暂停与后台标签页）
      let trackedVid = null;
      let stallStartedAt = 0;
      let nudged = false;
      let reloaded = false;

      NATIVE.setInterval(() => {
        try {
          if (YT_STATE.navigating || checkPremiumStatus()) return;
          if (win.document?.visibilityState === 'hidden') return;
          if ((win.location?.pathname || '') !== '/watch') {
            trackedVid = null;
            stallStartedAt = 0;
            return;
          }
          const vid = new URLSearchParams(win.location?.search || '').get('v');
          if (!vid) return;
          if (vid !== trackedVid) {
            trackedVid = vid;
            stallStartedAt = 0;
            nudged = false;
            reloaded = false;
          }
          const player = win.document?.getElementById('movie_player');
          const video = player?.querySelector?.('video.html5-main-video');
          if (!player || !video || player.classList.contains('ad-showing')) return;

          const pState = player.getPlayerState?.();
          if (pState === 2 || video.currentTime > 0.2 || video.readyState >= 3) {
            stallStartedAt = 0;
            return;
          }
          if (pState !== 3 && pState !== -1) {
            stallStartedAt = 0;
            return;
          }
          if (!stallStartedAt) {
            stallStartedAt = Date.now();
            return;
          }
          const elapsed = Date.now() - stallStartedAt;
          if (elapsed >= 5500 && !nudged) {
            nudged = true;
            try {
              video.currentTime = 0.05;
              video.play().catch(() => {});
            } catch (_) {}
          } else if (elapsed >= 11000 && !reloaded && YT_STATE.sabrHoldTriggeredForVid !== vid) {
            reloaded = true;
            const start = extractStartSeconds(player, player.getPlayerResponse?.(), vid);
            player.loadVideoById?.(vid, start);
            NATIVE.setTimeout(() => restorePlaylistPanelIfNeeded(player), 600);
          }
        } catch (_) {}
      }, 1000);
    }

    /* ── 模块E L7：反诱饵静态广告隐藏 CSS（保留 #player-ads 本体以规避检测，带 stylus 白名单）── */
    function installCosmeticStyles() {
      if (!AD_ON) return;

      const HIDE_SELECTORS = [
        '#masthead-ad',
        '#player-ads > ytd-player-legacy-desktop-watch-ads-renderer',
        'ytd-player-legacy-desktop-watch-ads-renderer',
        '#panels ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
        'ytd-ad-slot-renderer',
        'ytd-in-feed-ad-layout-renderer',
        'ytd-banner-promo-renderer',
        'ytd-statement-banner-renderer',
        'ytd-ActionCompanionAdRenderer',
        'ytd-action-companion-ad-renderer',
        'ytd-display-ad-renderer',
        'ytd-MacroMarkersListItemRenderer[is-ad]',
        'ytd-promoted-sparkles-web-renderer',
        'ytd-promoted-sparkles-text-search-renderer',
        'ytd-promoted-video-renderer',
        'ytd-compact-promoted-video-renderer',
        'ytd-search-pyv-renderer',
        'ytd-video-masthead-ad-v3-renderer',
        'ytd-primetime-promo-renderer',
        'ytd-companion-slot-renderer',
        'ytd-merch-shelf-renderer',
        '.ytShoppingTimelyShelfContentViewModelHost',
        'ytm-promoted-sparkles-web-renderer',
        'ytm-companion-ad-renderer',
        '.ytd-watch-next-secondary-results-renderer.sparkles-light-cta',
        '.ytp-ad-overlay-container',
        '.ytp-ad-message-container',
        '.ytp-ad-image-overlay',
        '.ytp-ad-text-overlay',
        '.ytp-featured-product',
        'ytd-rich-item-renderer:has(> #content > ytd-ad-slot-renderer)',
        'yt-mealbar-promo-renderer',
        'ytd-popup-container > tp-yt-paper-dialog:has(ytd-enforcement-message-view-model)'
      ];

      const css = [
        `${HIDE_SELECTORS.join(',\n')} {\n  display: none !important;\n}`,
        `#contents ytd-rich-grid-row:has(> div#contents > ytd-rich-item-renderer:has(> #content > ytd-ad-slot-renderer)) > #contents:first-child { max-width: unset !important; }`
      ].join('\n');

      const inject = () => {
        const root = win.document?.head || win.document?.documentElement;
        if (!root) {
          NATIVE.setTimeout(inject, 15);
          return;
        }
        if (win.document.getElementById('vtb-ytad-css')) return;
        const style = win.document.createElement('style');
        style.id = 'vtb-ytad-css';
        style.className = 'stylus';
        style.textContent = css;
        root.appendChild(style);
      };
      inject();
    }

    /* ── 模块E L8：反检测层（单层 WeakMap 缓存 Promise.then + backoffTimeMs + 空白 iframe 同步）── */
    function installAntiDetectionLayer() {
      if (AD_ON && NATIVE.promiseThen) {
        const FN_KIND_CACHE = new WeakMap();
        const WRAPPED_CB_CACHE = new WeakMap();
        let initialDataReparsed = false;

        const classifyCallback = (fn) => {
          let kind = FN_KIND_CACHE.get(fn);
          if (kind !== undefined) return kind;
          kind = 0;
          try {
            const src = Reflect.apply(rawFnToString, fn, []);
            if (src.includes('onAbnormalityDetected')) kind = 1;
            else if (src.includes('jspbResponseCtor')) kind = 2;
            else if (src.includes('.next(')) kind = 3;
          } catch (_) {}
          FN_KIND_CACHE.set(fn, kind);
          return kind;
        };

        const wrapJspbCallback = (fn) => {
          let cached = WRAPPED_CB_CACHE.get(fn);
          if (cached) return cached;
          cached = makeProxy(
            fn,
            {
              apply(target, thisArg, args) {
                const res = Reflect.apply(target, thisArg, args);
                if (res && typeof res === 'object' && res.responseContext) {
                  runCombinedDataPipeline(res);
                }
                return res;
              }
            },
            fn.name
          );
          WRAPPED_CB_CACHE.set(fn, cached);
          return cached;
        };

        const wrapStreamNextCallback = (fn) => {
          let cached = WRAPPED_CB_CACHE.get(fn);
          if (cached) return cached;
          cached = makeProxy(
            fn,
            {
              apply(target, thisArg, args) {
                const chunk = args[0];
                if (chunk && typeof chunk.value === 'string' && chunk.value.includes('playerResponse')) {
                  try {
                    let s = chunk.value;
                    if (
                      ((win.location?.pathname || '').startsWith('/watch') ||
                        (s.includes('cards') && !s.includes('"miniplayer"'))) &&
                      s.includes('"muteOnStart":true')
                    ) {
                      s = s.replace('"muteOnStart":true', '"muteOnStart":false');
                    }
                    if (s.includes('"youThereRenderer":')) {
                      s = s.replace(/"youThereRenderer":/g, '"no_youThereRenderer":');
                    }
                    if (s.includes('"bkaEnforcementMessageViewModel":')) {
                      s = s.replace(/"bkaEnforcementMessageViewModel":/g, '"no_bkaEnforcementMessageViewModel":');
                    }
                    s = s.replace(/"(adPlacements|adSlots|playerAds)":/g, '"no_ads":');
                    chunk.value = s;
                    args[0] = chunk;
                  } catch (_) {}
                }
                return Reflect.apply(target, thisArg, args);
              }
            },
            fn.name
          );
          WRAPPED_CB_CACHE.set(fn, cached);
          return cached;
        };

        const makeNoopFor = (fn) => {
          let cached = WRAPPED_CB_CACHE.get(fn);
          if (cached) return cached;
          const noop = function () {};
          registerCloak(noop, fn, fn.name);
          WRAPPED_CB_CACHE.set(fn, noop);
          return noop;
        };

        win.Promise.prototype.then = makeProxy(
          NATIVE.promiseThen,
          {
            apply(target, thisArg, args) {
              if (!initialDataReparsed && win.ytInitialData && typeof win.ytInitialData === 'object') {
                initialDataReparsed = true;
                runCombinedDataPipeline(win.ytInitialData);
              }
              const cb = args[0];
              if (typeof cb === 'function') {
                const kind = classifyCallback(cb);
                if (kind === 1) args[0] = makeNoopFor(cb);
                else if (kind === 2) args[0] = wrapJspbCallback(cb);
                else if (kind === 3) args[0] = wrapStreamNextCallback(cb);
              }
              return Reflect.apply(target, thisArg, args);
            }
          },
          'then'
        );
      }

      // 初始冷加载 SABR backoffTimeMs 检测器（DOMContentLoaded 后自动卸载还原 Function.prototype.call）
      if (AD_ON && NATIVE.fnCall) {
        let sawSnapshot = false;
        let hasBackoff = false;
        let undefBackoff = false;

        const scanBackoff = (root, maxDepth = 5) => {
          if (!root || typeof root !== 'object') return false;
          const stack = [{ obj: root, depth: 0 }];
          const seen = new WeakSet();
          while (stack.length > 0 && !undefBackoff) {
            const { obj, depth } = stack.pop();
            if (depth > maxDepth || !obj || typeof obj !== 'object' || seen.has(obj)) continue;
            seen.add(obj);
            let hasOwnBackoff = false;
            try { hasOwnBackoff = NATIVE.hasOwn(obj, 'backoffTimeMs'); } catch (_) {}
            if (hasOwnBackoff) {
              if (obj.backoffTimeMs !== undefined) return true;
              undefBackoff = true;
              return false;
            }
            for (const k in obj) {
              if (NATIVE.hasOwn(obj, k)) {
                let child;
                try { child = obj[k]; } catch (_) {}
                if (child && typeof child === 'object' && !seen.has(child) && stack.length < 1000) {
                  stack.push({ obj: child, depth: depth + 1 });
                }
              }
            }
          }
          return false;
        };

        const restoreFnCall = () => {
          try {
            if (win.Function.prototype.call !== NATIVE.fnCall) {
              win.Function.prototype.call = NATIVE.fnCall;
            }
          } catch (_) {}
        };

        win.Function.prototype.call = makeProxy(
          NATIVE.fnCall,
          {
            apply(target, thisArg, args) {
              const first = args[0];
              if (first?.requestNumber && first?.snapshot) {
                try {
                  hasBackoff = scanBackoff(first);
                  sawSnapshot = true;
                  if (hasBackoff || undefBackoff) restoreFnCall();
                } catch (_) {}
              }
              return Reflect.apply(target, thisArg, args);
            }
          },
          'call'
        );

        win.addEventListener('DOMContentLoaded', async () => {
          restoreFnCall();
          if (!hasBackoff && sawSnapshot) return;
          if (!hasBackoff || checkPremiumStatus()) return;
          const vid = new URLSearchParams(win.location?.search || '').get('v');
          if (!vid) return;

          const player = await new Promise((resolve) => {
            const deadline = Date.now() + 8000;
            const poll = () => {
              const el = win.document?.getElementById('movie_player');
              if (el) resolve(el);
              else if (Date.now() > deadline) resolve(null);
              else NATIVE.setTimeout(poll, 150);
            };
            poll();
          });
          if (!player || typeof player.loadVideoById !== 'function') return;
          const start = extractStartSeconds(player, player.getPlayerResponse?.(), vid);
          try {
            player.loadVideoById(vid, start);
            E_STAT.sabrRecovered++;
            syncEStat(true);
            NATIVE.setTimeout(() => restorePlaylistPanelIfNeeded(player), 600);
          } catch (_) {}
        }, { once: true });
      }

      // 缩短 17000ms 原生定时器等待
      if (AD_ON && win.setTimeout) {
        const baseSetTimeout = win.setTimeout;
        win.setTimeout = makeProxy(
          baseSetTimeout,
          {
            apply(target, thisArg, args) {
              try {
                const fn = args[0];
                const delay = args[1];
                if (delay === 17000 && typeof fn === 'function') {
                  const src = Reflect.apply(rawFnToString, fn, []);
                  if (src.includes('[native code]')) args[1] = 17;
                }
              } catch (_) {}
              return Reflect.apply(target, thisArg, args);
            }
          },
          'setTimeout'
        );
      }

      // 空白与沙盒 iframe 同步防绕过（覆盖空 src "" 与 "about:blank" 及全部插入接口）
      const syncBlankIframeGlobals = (node) => {
        try {
          if (!node || typeof node !== 'object') return;
          const syncOne = (iframe) => {
            const rawSrc = iframe.getAttribute?.('src') || '';
            if (rawSrc && rawSrc !== 'about:blank') return;
            const cw = iframe.contentWindow;
            if (!cw) return;
            cw.fetch = win.fetch;
            cw.Request = win.Request;
            cw.XMLHttpRequest = win.XMLHttpRequest;
            if (cw.JSON) {
              cw.JSON.parse = win.JSON.parse;
              cw.JSON.stringify = win.JSON.stringify;
            }
            if (cw.Function?.prototype) {
              cw.Function.prototype.toString = win.Function.prototype.toString;
            }
          };
          if (node.tagName === 'IFRAME' || (win.HTMLIFrameElement && node instanceof win.HTMLIFrameElement)) {
            syncOne(node);
          } else if (typeof node.querySelectorAll === 'function') {
            const iframes = node.querySelectorAll('iframe');
            for (let i = 0; i < iframes.length; i++) syncOne(iframes[i]);
          }
        } catch (_) {}
      };

      const wrapDomInsertMethod = (proto, methodName, insertedArgIndexes) => {
        const orig = proto?.[methodName];
        if (typeof orig !== 'function') return;
        proto[methodName] = makeProxy(
          orig,
          {
            apply(target, thisArg, args) {
              const result = Reflect.apply(target, thisArg, args);
              if (insertedArgIndexes === 'all') {
                for (let i = 0; i < args.length; i++) syncBlankIframeGlobals(args[i]);
              } else {
                for (let i = 0; i < insertedArgIndexes.length; i++) {
                  syncBlankIframeGlobals(args[insertedArgIndexes[i]]);
                }
              }
              return result;
            }
          },
          methodName
        );
      };

      const NodeProto = win.Node?.prototype;
      const ElemProto = win.Element?.prototype;
      wrapDomInsertMethod(NodeProto, 'appendChild', [0]);
      wrapDomInsertMethod(NodeProto, 'insertBefore', [0]);
      wrapDomInsertMethod(NodeProto, 'replaceChild', [0]);
      wrapDomInsertMethod(ElemProto, 'append', 'all');
      wrapDomInsertMethod(ElemProto, 'prepend', 'all');
      wrapDomInsertMethod(ElemProto, 'insertAdjacentElement', [1]);

      if (AD_ON && win.document?.documentElement) {
        const obs = new MutationObserver((mutations) => {
          for (const m of mutations) {
            for (let i = 0; i < m.addedNodes.length; i++) {
              const n = m.addedNodes[i];
              if (n && n.tagName === 'SCRIPT') {
                if (n.id === 'bc-def' || (n.textContent && n.textContent.includes('window,"fetch"'))) {
                  n.textContent = '';
                  n.remove();
                }
              }
            }
          }
        });
        obs.observe(win.document.documentElement, { childList: true, subtree: true });
        win.addEventListener('DOMContentLoaded', () => obs.disconnect(), { once: true });
      }
    }

    /* ── 模块C 播放器运行期音轨强制器（与去广告协同，跳过广告态并伪装原生签名）── */
    function installOriginalAudioRuntime() {
      if (!ORIG_ON) return;

      const MAX_FORCE_PER_VIDEO = 30;
      const cLog = (...a) => { if (GLOBAL_DEBUG) console.log('[视频工具箱·YT原声]', ...a); };

      const getLangInfo = (t) => {
        try { return (typeof t.getLanguageInfo === 'function') ? t.getLanguageInfo() : null; }
        catch (e) { return null; }
      };
      const trackIdOf = (track) => {
        if (!track) return null;
        if (typeof track.id === 'string') return track.id;
        try {
          const v = Object.values(track).find((p) => p && typeof p === 'object' && typeof p.id === 'string');
          return v ? v.id : null;
        } catch (e) { return null; }
      };
      const trackName = (t) => {
        const i = getLangInfo(t);
        if (i && i.name) return i.name;
        if (typeof t.displayName === 'string' && t.displayName) return t.displayName;
        if (typeof t.name === 'string' && t.name) return t.name;
        return trackIdOf(t) || '(unknown)';
      };
      const findOriginalTrack = (tracks) => {
        if (!tracks || !tracks.length) return null;
        const nonDub = [];
        for (const t of tracks) {
          const i = getLangInfo(t);
          if (i && i.isAutoDubbed === true) continue;
          nonDub.push(t);
        }
        if (nonDub.length) {
          const def = nonDub.find((t) => { const i = getLangInfo(t); return i && i.isDefault; });
          return def || nonDub[0];
        }
        return tracks[0];
      };

      function installPlayerPatch(player) {
        if (!player || player.__ytPatched) return;
        if (typeof player.getAvailableAudioTracks === 'function') {
          const origFn = player.getAvailableAudioTracks;
          const boundOrig = origFn.bind(player);
          player.getAvailableAudioTracks = registerCloak(function () {
            let list = [];
            try { list = boundOrig() || []; } catch (e) { return []; }
            const nonDub = list.filter((t) => { const i = getLangInfo(t); return !(i && i.isAutoDubbed === true); });
            return nonDub.length ? nonDub : list;
          }, origFn, 'getAvailableAudioTracks');
        }
        if (typeof player.setAudioTrack === 'function') {
          const origSetFn = player.setAudioTrack;
          const boundSet = origSetFn.bind(player);
          player.setAudioTrack = registerCloak(function (arg) {
            let list = [];
            try { list = (player.getAvailableAudioTracks && player.getAvailableAudioTracks()) || []; } catch (e) {}
            let target = null;
            if (typeof arg === 'string') {
              target = list.find((x) => trackIdOf(x) === arg || (getLangInfo(x) && getLangInfo(x).id === arg)) || null;
              if (!target) return boundSet(arg);
            } else { target = arg; }
            const i = target && getLangInfo(target);
            if (i && i.isAutoDubbed === true) {
              const orig = findOriginalTrack(list);
              if (orig) { cLog('拦下一次配音切换，已改回原声'); return boundSet(orig); }
              return;
            }
            return boundSet(target);
          }, origSetFn, 'setAudioTrack');
        }
        try {
          NATIVE.defineProperty(player, '__ytPatched', { value: true, enumerable: false, configurable: true });
        } catch (e) { player.__ytPatched = true; }
        C_STAT.patched = true;
        vtbSet('c', C_STAT);
      }

      function observePlayer() {
        const tryPatch = () => {
          const p = document.querySelector('#movie_player') || document.querySelector('#shorts-player');
          if (p) installPlayerPatch(p);
          const ytd = document.querySelector('ytd-player');
          if (ytd && ytd.player_) installPlayerPatch(ytd.player_);
        };
        tryPatch();
        try {
          const mo = new MutationObserver(tryPatch);
          mo.observe(document.documentElement || document, { childList: true, subtree: true });
          NATIVE.setTimeout(() => { try { mo.disconnect(); } catch (e) {} }, 20000);
        } catch (e) {}
      }

      function getPlayer(event) {
        try {
          const t = event && event.target;
          if (t && t.player_ && typeof t.player_.getAvailableAudioTracks === 'function') return t.player_;
        } catch (e) {}
        try {
          return (
            document.querySelector('#movie_player') ||
            document.querySelector('#shorts-player') ||
            document.querySelector('.html5-video-player') ||
            (document.querySelector('ytd-player') && document.querySelector('ytd-player').player_) ||
            null
          );
        } catch (e) { return null; }
      }

      function applyOriginal(player, original) {
        try { player.setAudioTrack(original); return true; }
        catch (e) {
          const cid = trackIdOf(original);
          if (cid) { try { player.setAudioTrack(cid); return true; } catch (e2) {} }
        }
        return false;
      }

      const forceCount = new Map();
      function forceOriginal(event) {
        const player = getPlayer(event);
        if (!player || typeof player.getAvailableAudioTracks !== 'function') return;
        if (player.classList && player.classList.contains('ad-showing')) return;
        installPlayerPatch(player);
        let tracks;
        try { tracks = player.getAvailableAudioTracks() || []; } catch (e) { return; }
        if (tracks.length < 2) return;
        let cur = null;
        try { cur = typeof player.getAudioTrack === 'function' ? player.getAudioTrack() : null; } catch (e) {}
        if (cur == null || String(cur) === 'Default') return;
        const original = findOriginalTrack(tracks);
        if (!original) return;
        let currentTrack = null;
        for (const t of tracks) {
          const tid = trackIdOf(t);
          const i = getLangInfo(t);
          const lid = i && i.id;
          const disp = (typeof t.displayName === 'string' && t.displayName) || (i && i.name);
          if ((tid && String(cur) === tid) || (lid && String(cur) === lid) || (disp && String(cur) === disp)) {
            currentTrack = t;
            break;
          }
        }
        if (currentTrack === original) return;
        let key = location.pathname;
        try { const d = typeof player.getVideoData === 'function' ? player.getVideoData() : null; if (d && d.video_id) key = d.video_id; } catch (e) {}
        const n = forceCount.get(key) || 0;
        if (n >= MAX_FORCE_PER_VIDEO) return;
        if (forceCount.size > 200) forceCount.clear();
        forceCount.set(key, n + 1);
        applyOriginal(player, original);
        C_STAT.forced++;
        C_STAT.lastFrom = String(cur);
        C_STAT.lastTo = trackName(original);
        vtbSet('c', C_STAT);
        cLog('已从「' + String(cur) + '」切回原声「' + trackName(original) + '」');
      }

      function tryHookVideo() {
        const v = document.querySelector('video');
        if (v && !v.__ytAudHook) {
          try { NATIVE.defineProperty(v, '__ytAudHook', { value: true, enumerable: false }); } catch (_) { v.__ytAudHook = true; }
          ['loadeddata', 'canplay', 'playing'].forEach((ev) => v.addEventListener(ev, () => forceOriginal(null), true));
        }
      }

      function schedule() {
        forceOriginal(null);
        [120, 350, 700, 1200, 2000].forEach((d) => NATIVE.setTimeout(() => forceOriginal(null), d));
        tryHookVideo();
      }

      const isMobile = host === 'm.youtube.com';
      win.addEventListener(isMobile ? 'state-navigateend' : 'yt-player-updated', schedule, true);
      win.addEventListener('yt-navigate-finish', schedule, true);
      win.addEventListener('yt-navigate-start', schedule, true);
      win.addEventListener('pageshow', schedule, true);
      document.addEventListener('DOMContentLoaded', schedule, true);
      NATIVE.setInterval(() => { try { forceOriginal(null); } catch (e) {} }, 4000);
      observePlayer();
    }

    /* ── 按严格顺序启动 YouTube 引擎（零钩子覆盖冲突）── */
    installSpaNavigationListeners();
    installInitialTraps();
    installJsonAndOutboundHooks();
    installUnifiedNetworkHooks();
    installSsapAndSabrHooks();
    installAntiDetectionLayer();
    installWallDomRecoveryObserver();
    installCosmeticStyles();
    installAdSkipperAndStallWatchdog();
    installOriginalAudioRuntime();
  })();

  /* ═══════════ 模块F：自动滚屏 Auto Scroll 增强版（点击直达 + 悬停滚屏 + SPA 内层容器 + 自由拖拽）═══════════ */
  (function () {
    'use strict';

    var isTop = false;
    try { isTop = win.top === win; } catch (e) { isTop = false; }
    if (!isTop) return;

    var POS_LABELS = {
      'bottom-right': '右下角',
      'right-center': '右侧居中',
      'left-bottom': '左下角',
      'custom': '自由拖拽'
    };

    var ICON_UP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M18 15l-6-6-6 6"/></svg>';
    var ICON_DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';

    var scEnabled = true;
    var hoverEnabled = true;
    var scrollSpeed = 20;      // 2 ~ 100 (每 60Hz 帧像素步长，对齐原版 Auto Scroll)
    var hoverDelayMs = 320;    // 悬停触发延迟，防鼠标快速划过误触发
    var posMode = 'bottom-right';
    var customRatio = null;    // { rx, ry }

    var wrapEl = null;
    var topBtn = null;
    var botBtn = null;

    var hoveredDir = null;     // 'up' | 'down' | null
    var hoverTimer = null;
    var hoverRaf = 0;
    var glideRaf = 0;
    var glidingDir = null;
    var isAutoMoving = false;
    var subPxCarry = 0;

    var lastActiveInnerScroller = null;
    var lastInnerScanAt = 0;
    var cachedDiscoveredInner = null;
    var lastHref = '';
    var suppressClick = false;

    var rafReq = (win.requestAnimationFrame ? win.requestAnimationFrame.bind(win) : function (fn) {
      return NATIVE.setTimeout(function () { fn(Date.now()); }, 16);
    });
    var rafCancel = (win.cancelAnimationFrame ? win.cancelAnimationFrame.bind(win) : function (id) {
      NATIVE.clearTimeout(id);
    });

    function clampNum(v, lo, hi) {
      return Math.min(hi, Math.max(lo, v));
    }

    function loadConfig() {
      scEnabled = lsGet('vtb_sc_off', '0') !== '1';
      hoverEnabled = lsGet('vtb_sc_hover_off', '0') !== '1';
      var sp = parseInt(lsGet('vtb_sc_speed', '20'), 10);
      scrollSpeed = Number.isFinite(sp) ? clampNum(sp, 2, 100) : 20;
      var pm = lsGet('vtb_sc_pos', 'bottom-right');
      posMode = POS_LABELS[pm] ? pm : 'bottom-right';
      customRatio = null;
      if (posMode === 'custom') {
        try {
          var raw = lsGet('vtb_sc_xy', '');
          var parsed = raw ? (NATIVE.jsonParse ? NATIVE.jsonParse(raw) : JSON.parse(raw)) : null;
          if (parsed && typeof parsed.rx === 'number' && typeof parsed.ry === 'number') {
            customRatio = {
              rx: clampNum(parsed.rx, 0, 1),
              ry: clampNum(parsed.ry, 0, 1)
            };
          } else {
            posMode = 'bottom-right';
          }
        } catch (e) {
          posMode = 'bottom-right';
        }
      }
    }

    function reportState(extra) {
      var patch = {
        enabled: scEnabled,
        hoverOn: hoverEnabled,
        speed: scrollSpeed,
        pos: posMode,
        posLabel: POS_LABELS[posMode] || '右下角'
      };
      if (extra) {
        for (var k in extra) {
          if (Object.prototype.hasOwnProperty.call(extra, k)) patch[k] = extra[k];
        }
      }
      vtbSet('f', patch);
    }

    function isFullscreenNow() {
      try {
        return !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement);
      } catch (e) { return false; }
    }

    function getDocScroller() {
      return document.scrollingElement || document.documentElement || document.body;
    }

    function isRootNode(el) {
      return !el || el === document || el === win ||
             el === document.scrollingElement || el === document.documentElement || el === document.body;
    }

    function rootCanScroll() {
      var docSc = getDocScroller();
      if (!docSc) return false;
      var vh = win.innerHeight || docSc.clientHeight || 0;
      var diff = (docSc.scrollHeight || 0) - vh;
      if (diff <= 40) return false;
      if ((win.pageYOffset || docSc.scrollTop || 0) > 0) return true;
      try {
        var htmlOv = win.getComputedStyle(document.documentElement).overflowY;
        var bodyOv = document.body ? win.getComputedStyle(document.body).overflowY : '';
        if (htmlOv === 'hidden' && (bodyOv === 'hidden' || !document.body)) return false;
      } catch (e) {}
      return true;
    }

    function isValidInnerScroller(el) {
      if (!el || el.nodeType !== 1 || !el.isConnected || isRootNode(el)) return false;
      if (DR_HOST && (el === DR_HOST || DR_HOST.contains(el))) return false;
      try {
        var ch = el.clientHeight || 0;
        var cw = el.clientWidth || 0;
        var minH = Math.min(220, (win.innerHeight || 600) * 0.32);
        var minW = Math.min(220, (win.innerWidth || 800) * 0.25);
        if (ch < minH || cw < minW) return false;
        if ((el.scrollHeight || 0) - ch <= 50) return false;
        var st = win.getComputedStyle(el);
        if (!st || st.display === 'none' || st.visibility === 'hidden') return false;
        var oy = st.overflowY;
        return oy === 'auto' || oy === 'scroll' || oy === 'overlay';
      } catch (e) {
        return false;
      }
    }

    function discoverInnerScroller() {
      var now = Date.now();
      if (cachedDiscoveredInner && isValidInnerScroller(cachedDiscoveredInner)) {
        return cachedDiscoveredInner;
      }
      if (now - lastInnerScanAt < 250) return null;
      lastInnerScanAt = now;
      cachedDiscoveredInner = null;

      try {
        // 1. 从视口中心元素向上回溯查找主滚动容器（适配现代全屏分栏 SPA）
        if (typeof document.elementFromPoint === 'function' && win.innerWidth > 0 && win.innerHeight > 0) {
          var hit = document.elementFromPoint(Math.floor(win.innerWidth * 0.5), Math.floor(win.innerHeight * 0.5));
          var cur = hit;
          while (cur && cur !== document.body && cur !== document.documentElement) {
            if (isValidInnerScroller(cur)) {
              cachedDiscoveredInner = cur;
              return cur;
            }
            cur = cur.parentElement;
          }
        }
        // 2. 常见主内容容器兜底扫描
        var cands = document.querySelectorAll('main, [role="main"], article, #root > *, #app > *, .scroll-container');
        var best = null, bestArea = 0;
        for (var i = 0; i < cands.length; i++) {
          var c = cands[i];
          if (isValidInnerScroller(c)) {
            var area = c.clientWidth * c.clientHeight;
            if (area > bestArea) { bestArea = area; best = c; }
          }
        }
        cachedDiscoveredInner = best;
        return best;
      } catch (e) {
        return null;
      }
    }

    function resolveScrollTarget() {
      try {
        var curHref = String(win.location.href || '');
        if (lastHref !== curHref) {
          lastHref = curHref;
          if (lastActiveInnerScroller && !isValidInnerScroller(lastActiveInnerScroller)) {
            lastActiveInnerScroller = null;
          }
          cachedDiscoveredInner = null;
        }
      } catch (e) {}

      if (lastActiveInnerScroller && isValidInnerScroller(lastActiveInnerScroller)) {
        if (!rootCanScroll() || lastActiveInnerScroller.scrollTop > 0) {
          return lastActiveInnerScroller;
        }
      }
      if (rootCanScroll()) {
        return getDocScroller();
      }
      var inner = discoverInnerScroller();
      if (inner) return inner;
      return getDocScroller();
    }

    function getScrollTop(target) {
      if (!target) return 0;
      if (isRootNode(target)) {
        var docSc = getDocScroller();
        return Math.max(0, win.pageYOffset || (docSc && docSc.scrollTop) || 0);
      }
      return Math.max(0, target.scrollTop || 0);
    }

    function getViewportHeight(target) {
      if (!target || isRootNode(target)) {
        var docSc = getDocScroller();
        return (docSc && docSc.clientHeight) || win.innerHeight || 0;
      }
      return target.clientHeight || 0;
    }

    function getMaxScroll(target) {
      if (!target) return 0;
      var sh = isRootNode(target) ? (getDocScroller()?.scrollHeight || 0) : (target.scrollHeight || 0);
      return Math.max(0, sh - getViewportHeight(target));
    }

    function setScrollTopInstant(target, nextTop) {
      if (!target) return;
      var y = Math.max(0, nextTop);
      isAutoMoving = true;
      try {
        if (isRootNode(target)) {
          try {
            win.scrollTo({ top: y, behavior: 'instant' });
          } catch (e) {
            var docSc = getDocScroller();
            if (docSc) docSc.scrollTop = y;
            win.scrollTo(0, y);
          }
        } else {
          try {
            target.scrollTo({ top: y, behavior: 'instant' });
          } catch (e2) {
            target.scrollTop = y;
          }
        }
      } catch (e3) {}
      NATIVE.setTimeout(function () { isAutoMoving = false; }, 24);
    }

    function stopHoverScroll() {
      if (hoverTimer) {
        NATIVE.clearTimeout(hoverTimer);
        hoverTimer = null;
      }
      if (hoverRaf) {
        rafCancel(hoverRaf);
        hoverRaf = 0;
      }
      subPxCarry = 0;
      if (topBtn) topBtn.classList.remove('vtb-sc-active');
      if (botBtn) botBtn.classList.remove('vtb-sc-active');
    }

    function stopGlide() {
      if (glideRaf) {
        rafCancel(glideRaf);
        glideRaf = 0;
      }
      glidingDir = null;
    }

    function stopAllScroll() {
      stopHoverScroll();
      stopGlide();
    }

    function startHoverScroll(dir) {
      stopAllScroll();
      if (!scEnabled || !hoverEnabled) return;

      var activeBtn = dir === 'up' ? topBtn : botBtn;
      if (activeBtn) activeBtn.classList.add('vtb-sc-active');

      var lastTs = 0;
      subPxCarry = 0;

      function stepFrame(ts) {
        if (!scEnabled || !hoverEnabled || hoveredDir !== dir || isFullscreenNow()) {
          stopHoverScroll();
          syncVisibility();
          return;
        }
        var target = resolveScrollTarget();
        if (!target) {
          stopHoverScroll();
          return;
        }

        var now = ts || Date.now();
        var dtFrames = lastTs ? clampNum((now - lastTs) / (1000 / 60), 0.15, 3.0) : 1.0;
        lastTs = now;

        var curY = getScrollTop(target);
        var maxY = getMaxScroll(target);

        if (dir === 'up') {
          if (curY <= 0) {
            stopHoverScroll();
            syncVisibility();
            return;
          }
          var totalUp = scrollSpeed * dtFrames + subPxCarry;
          var moveUp = Math.floor(totalUp);
          subPxCarry = totalUp - moveUp;
          if (moveUp >= 1) {
            setScrollTopInstant(target, Math.max(0, curY - moveUp));
          }
        } else {
          // 向下悬停：到达底部时保持监听，一旦无限加载页面追加新内容立即继续平滑下滑
          if (curY < maxY) {
            var totalDown = scrollSpeed * dtFrames + subPxCarry;
            var moveDown = Math.floor(totalDown);
            subPxCarry = totalDown - moveDown;
            if (moveDown >= 1) {
              setScrollTopInstant(target, Math.min(maxY, curY + moveDown));
            }
          }
        }

        syncVisibility();
        hoverRaf = rafReq(stepFrame);
      }

      hoverRaf = rafReq(stepFrame);
    }

    function glideToEdge(dir) {
      stopHoverScroll();
      var target = resolveScrollTarget();
      if (!target) return;

      // 连点第二次直接瞬移到位，无需等待动画
      if (glideRaf && glidingDir === dir) {
        stopGlide();
        setScrollTopInstant(target, dir === 'up' ? 0 : getMaxScroll(target));
        syncVisibility();
        return;
      }

      stopGlide();
      var startY = getScrollTop(target);
      var initialGoal = dir === 'up' ? 0 : getMaxScroll(target);
      if (Math.abs(initialGoal - startY) < 2) {
        syncVisibility();
        return;
      }

      glidingDir = dir;
      var duration = 340;
      var startAt = 0;

      function frame(ts) {
        if (!scEnabled || isFullscreenNow()) {
          stopGlide();
          return;
        }
        var now = ts || Date.now();
        if (!startAt) startAt = now;
        var p = clampNum((now - startAt) / duration, 0, 1);
        var ease = 1 - Math.pow(1 - p, 3);
        var goalY = dir === 'up' ? 0 : getMaxScroll(target);
        var nextY = startY + (goalY - startY) * ease;
        setScrollTopInstant(target, nextY);
        syncVisibility();

        if (p < 1) {
          glideRaf = rafReq(frame);
        } else {
          setScrollTopInstant(target, dir === 'up' ? 0 : getMaxScroll(target));
          stopGlide();
          syncVisibility();
        }
      }

      glideRaf = rafReq(frame);
    }

    function applyPosition() {
      if (!wrapEl) return;
      wrapEl.style.top = '';
      wrapEl.style.bottom = '';
      wrapEl.style.left = '';
      wrapEl.style.right = '';
      wrapEl.style.transform = '';

      if (posMode === 'custom' && customRatio) {
        var ww = Math.max(0, (win.innerWidth || 800) - 44);
        var wh = Math.max(0, (win.innerHeight || 600) - 86);
        var x = clampNum(Math.round(customRatio.rx * ww), 8, Math.max(8, (win.innerWidth || 800) - 44));
        var y = clampNum(Math.round(customRatio.ry * wh), 8, Math.max(8, (win.innerHeight || 600) - 86));
        wrapEl.style.left = x + 'px';
        wrapEl.style.top = y + 'px';
      } else if (posMode === 'right-center') {
        wrapEl.style.right = '23px';
        wrapEl.style.top = '50%';
        wrapEl.style.transform = 'translateY(-50%)';
      } else if (posMode === 'left-bottom') {
        wrapEl.style.left = '20px';
        wrapEl.style.bottom = '24px';
      } else {
        // 默认右下角：精准对齐在 46px 设置齿轮按钮正上方，浑然一体不遮挡
        wrapEl.style.right = '23px';
        wrapEl.style.bottom = '76px';
      }
    }

    var lastReportedScrollable = null;
    var lastReportedInner = null;

    function syncVisibility() {
      if (!wrapEl || !topBtn || !botBtn) return;
      if (!scEnabled || isFullscreenNow()) {
        wrapEl.classList.add('vtb-sc-hide');
        if (lastReportedScrollable !== false) {
          lastReportedScrollable = false;
          reportState({ scrollable: false, innerScroller: false });
        }
        return;
      }

      var target = resolveScrollTarget();
      var maxY = getMaxScroll(target);
      var isInner = !!(target && !isRootNode(target));

      if (!target || maxY <= 40) {
        wrapEl.classList.add('vtb-sc-hide');
        if (lastReportedScrollable !== false || lastReportedInner !== isInner) {
          lastReportedScrollable = false;
          lastReportedInner = isInner;
          reportState({ scrollable: false, innerScroller: isInner });
        }
        return;
      }

      wrapEl.classList.remove('vtb-sc-hide');
      var curY = getScrollTop(target);

      var showTop = curY > 16 || hoveredDir === 'up';
      var showBot = curY < maxY - 16 || hoveredDir === 'down';

      topBtn.classList.toggle('vtb-sc-dim', !showTop);
      botBtn.classList.toggle('vtb-sc-dim', !showBot);

      if (lastReportedScrollable !== true || lastReportedInner !== isInner) {
        lastReportedScrollable = true;
        lastReportedInner = isInner;
        reportState({ scrollable: true, innerScroller: isInner });
      }
    }

    function injectScrollCSS() {
      if (drById(drRoot(), 'vtb-scroll-css')) return;
      drInstallCSS('vtb-scroll-css', [
        '#vtb-scroll{color-scheme:dark;pointer-events:none;position:fixed;z-index:2147483645;',
        'display:flex;flex-direction:column;gap:7px;opacity:1;transition:opacity .2s;',
        'touch-action:none;user-select:none;-webkit-user-select:none;}',
        '#vtb-scroll.vtb-sc-hide{opacity:0;pointer-events:none;}',
        '#vtb-scroll.vtb-sc-hide .vtb-sc-btn{pointer-events:none;}',
        '#vtb-scroll.vtb-sc-dragging{transition:none;}',
        '#vtb-scroll .vtb-sc-btn{pointer-events:auto;width:36px;height:36px;padding:0;outline:none;',
        'display:flex;align-items:center;justify-content:center;cursor:pointer;',
        'color:#dceefa;background:linear-gradient(145deg,rgba(35,56,70,.96),rgba(15,26,37,.96));',
        'border:1px solid rgba(132,221,220,.24);border-radius:12px;',
        'box-shadow:0 5px 18px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.1);',
        'backdrop-filter:blur(10px);opacity:.56;',
        'transition:opacity .18s,transform .18s,border-color .18s,box-shadow .18s;}',
        '#vtb-scroll .vtb-sc-btn:hover{opacity:1;transform:scale(1.07);color:#fff;border-color:rgba(98,225,204,.7);}',
        '#vtb-scroll .vtb-sc-btn.vtb-sc-active{opacity:1;color:#83ead6;border-color:#5ddbc8;',
        'box-shadow:0 0 0 2px rgba(93,219,200,.3),0 6px 20px rgba(0,0,0,.5);}',
        '#vtb-scroll .vtb-sc-btn.vtb-sc-dim{opacity:0;pointer-events:none;transform:scale(.72);}',
        '#vtb-scroll.vtb-sc-dragging .vtb-sc-btn{cursor:grabbing;transition:none;}',
        '#vtb-scroll .vtb-sc-btn svg{width:18px;height:18px;pointer-events:none;}'
      ].join('\n'));
    }

    function bindButtonInteractions(btn, dir) {
      btn.addEventListener('mouseenter', function () {
        if (!scEnabled) return;
        hoveredDir = dir;
        if (!hoverEnabled || wrapEl.classList.contains('vtb-sc-dragging')) return;
        if (hoverTimer) NATIVE.clearTimeout(hoverTimer);
        hoverTimer = NATIVE.setTimeout(function () {
          hoverTimer = null;
          if (hoveredDir === dir && !wrapEl.classList.contains('vtb-sc-dragging')) {
            startHoverScroll(dir);
          }
        }, hoverDelayMs);
      });

      btn.addEventListener('mouseleave', function () {
        if (hoveredDir === dir) hoveredDir = null;
        stopHoverScroll();
        syncVisibility();
      });

      btn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (suppressClick) return;
        glideToEdge(dir);
      });
    }

    function bindFreeDrag() {
      var drag = null;

      wrapEl.addEventListener('pointerdown', function (e) {
        if (e.button !== 0) return;
        var rect = wrapEl.getBoundingClientRect();
        drag = {
          id: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          origLeft: rect.left,
          origTop: rect.top,
          w: rect.width || 36,
          h: rect.height || 79,
          moved: false
        };
      });

      wrapEl.addEventListener('pointermove', function (e) {
        if (!drag || e.pointerId !== drag.id) return;
        var dx = e.clientX - drag.startX;
        var dy = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) > 5) {
          drag.moved = true;
          hoveredDir = null;
          stopAllScroll();
          wrapEl.classList.add('vtb-sc-dragging');
          wrapEl.style.right = '';
          wrapEl.style.bottom = '';
          wrapEl.style.transform = '';
          try { wrapEl.setPointerCapture(e.pointerId); } catch (_) {}
        }
        if (!drag.moved) return;

        var maxX = Math.max(8, (win.innerWidth || 800) - drag.w - 8);
        var maxY = Math.max(8, (win.innerHeight || 600) - drag.h - 8);
        var nx = clampNum(Math.round(drag.origLeft + dx), 8, maxX);
        var ny = clampNum(Math.round(drag.origTop + dy), 8, maxY);
        wrapEl.style.left = nx + 'px';
        wrapEl.style.top = ny + 'px';
        drag.curLeft = nx;
        drag.curTop = ny;
        drag.maxW = Math.max(1, (win.innerWidth || 800) - drag.w);
        drag.maxH = Math.max(1, (win.innerHeight || 600) - drag.h);
      });

      function endDrag(e) {
        if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
        var wasMoved = drag.moved;
        if (wasMoved) {
          try { wrapEl.releasePointerCapture(drag.id); } catch (_) {}
          wrapEl.classList.remove('vtb-sc-dragging');
          customRatio = {
            rx: clampNum((drag.curLeft || 8) / (drag.maxW || 1), 0, 1),
            ry: clampNum((drag.curTop || 8) / (drag.maxH || 1), 0, 1)
          };
          posMode = 'custom';
          lsSet('vtb_sc_pos', 'custom');
          lsSet('vtb_sc_xy', JSON.stringify(customRatio));
          reportState();
          suppressClick = true;
          NATIVE.setTimeout(function () { suppressClick = false; }, 80);
        }
        drag = null;
      }

      wrapEl.addEventListener('pointerup', endDrag);
      wrapEl.addEventListener('pointercancel', endDrag);
    }

    function initAutoScroll() {
      loadConfig();
      injectScrollCSS();

      wrapEl = document.createElement('div');
      wrapEl.id = 'vtb-scroll';
      wrapEl.className = 'vtb-sc-hide';

      topBtn = document.createElement('button');
      topBtn.id = 'vtb-sc-top';
      topBtn.className = 'vtb-sc-btn vtb-sc-dim';
      topBtn.type = 'button';
      topBtn.title = '点击回到顶部 · 悬停自动上滚（可按住拖拽）';
      topBtn.setAttribute('aria-label', '回到顶部');
      setSafeHTML(topBtn, ICON_UP);

      botBtn = document.createElement('button');
      botBtn.id = 'vtb-sc-bot';
      botBtn.className = 'vtb-sc-btn vtb-sc-dim';
      botBtn.type = 'button';
      botBtn.title = '点击回到底部 · 悬停自动下滚（可按住拖拽）';
      botBtn.setAttribute('aria-label', '回到底部');
      setSafeHTML(botBtn, ICON_DOWN);

      wrapEl.appendChild(topBtn);
      wrapEl.appendChild(botBtn);
      drAppend(wrapEl);

      bindButtonInteractions(topBtn, 'up');
      bindButtonInteractions(botBtn, 'down');
      bindFreeDrag();
      applyPosition();

      // 被动捕获任意容器滚动：既识别现代 SPA 内层滚动容器，又不覆盖页面自带 window.onscroll
      var scrollTickScheduled = false;
      win.addEventListener('scroll', function (ev) {
        var t = ev && ev.target;
        if (t && t !== document && t !== win && !isRootNode(t)) {
          if (isValidInnerScroller(t)) {
            lastActiveInnerScroller = t;
          }
        }
        if (!scrollTickScheduled) {
          scrollTickScheduled = true;
          rafReq(function () {
            scrollTickScheduled = false;
            syncVisibility();
          });
        }
      }, { capture: true, passive: true });

      // 用户手动滚轮 / 触摸 / 按键 / 点击页面空白处时立即中断自动滚动
      var onManualInterrupt = function (ev) {
        if (DR_HOST && ev && ev.target && (ev.target === DR_HOST || DR_HOST.contains(ev.target))) {
          return;
        }
        if (hoverRaf || glideRaf) {
          hoveredDir = null;
          stopAllScroll();
          syncVisibility();
        }
      };
      win.addEventListener('wheel', onManualInterrupt, { passive: true });
      win.addEventListener('touchstart', onManualInterrupt, { passive: true });
      document.addEventListener('mousedown', onManualInterrupt, { passive: true });
      document.addEventListener('keydown', function (ev) {
        if (!hoverRaf && !glideRaf) return;
        var k = ev && ev.key;
        if (k === 'ArrowUp' || k === 'ArrowDown' || k === 'PageUp' || k === 'PageDown' ||
            k === 'Home' || k === 'End' || k === ' ' || k === 'Escape') {
          hoveredDir = null;
          stopAllScroll();
          syncVisibility();
        }
      }, { passive: true });

      win.addEventListener('resize', function () {
        lastInnerScanAt = 0;
        cachedDiscoveredInner = null;
        applyPosition();
        syncVisibility();
      }, { passive: true });

      document.addEventListener('fullscreenchange', function () {
        if (isFullscreenNow()) stopAllScroll();
        syncVisibility();
      });
      document.addEventListener('webkitfullscreenchange', function () {
        if (isFullscreenNow()) stopAllScroll();
        syncVisibility();
      });
      win.addEventListener('yt-navigate-finish', function () {
        NATIVE.setTimeout(function () {
          lastInnerScanAt = 0;
          cachedDiscoveredInner = null;
          syncVisibility();
        }, 250);
      });
      win.addEventListener('load', function () {
        lastInnerScanAt = 0;
        cachedDiscoveredInner = null;
        syncVisibility();
      });

      // 监听设置抽屉实时配置变更（免刷新即时生效）
      document.addEventListener('__vtb_sc_cfg__', function () {
        loadConfig();
        if (!scEnabled) stopAllScroll();
        if (!hoverEnabled) stopHoverScroll();
        lastInnerScanAt = 0;
        applyPosition();
        reportState();
        syncVisibility();
      });

      // 低频观测异步渲染后页面高度变化（如 SPA 路由懒加载）
      if (typeof MutationObserver !== 'undefined') {
        var domCheckPending = false;
        var mo = new MutationObserver(function () {
          if (domCheckPending) return;
          domCheckPending = true;
          NATIVE.setTimeout(function () {
            domCheckPending = false;
            lastInnerScanAt = 0;
            syncVisibility();
          }, 450);
        });
        try {
          mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
        } catch (e) {}
      }

      reportState();
      syncVisibility();
      NATIVE.setTimeout(syncVisibility, 400);
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initAutoScroll);
    else initAutoScroll();
  })();

  /* ═══════════ 模块G：共青春影院个人影片黑名单 ═══════════ */
  // 只适配用户指定域名；不做内容识别，不跨站传输或共享数据。
  // 影片黑名单直接用顶部的 CORE（以前这里复制了一份，升级时容易漏改）。
  var VTB_SYNC_CORE = CORE;
  var VTB_SYNC_LEDGER = (function(){
/* Single-record transactional local operation store; no token or cloud data. */

class IndexedLedger {
  constructor(indexedDB,dbName='vtb-sync-ledger-v1'){
    if(!indexedDB||typeof indexedDB.open!=='function')throw Error('IndexedDB unavailable');
    this.idb=indexedDB;this.dbName=dbName;this.opening=null;
  }
  async open(){
    if(this.opening)return this.opening;
    this.opening=new Promise((resolve,reject)=>{
      const req=this.idb.open(this.dbName,1);
      req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('state'))req.result.createObjectStore('state');};
      req.onerror=()=>reject(req.error||Error('Database open failed'));
      req.onblocked=()=>reject(Error('Database upgrade blocked'));
      req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();this.opening=null;};resolve(db);};
    }).catch(e=>{this.opening=null;throw e});
    return this.opening;
  }
  async transaction(fn){
    if(typeof fn!=='function')throw Error('Invalid ledger transaction');
    const db=await this.open();
    return new Promise((resolve,reject)=>{
      let tx,ret,internalError;
      try{tx=db.transaction('state','readwrite');}catch(e){reject(e);return;}
      tx.oncomplete=()=>resolve(ret);
      tx.onerror=()=>{};
      tx.onabort=()=>reject(internalError||tx.error||Error('Ledger transaction failed'));
      const store=tx.objectStore('state'),get=store.get('ledger');
      get.onerror=()=>{internalError=get.error||Error('Ledger read failed');};
      get.onsuccess=()=>{
        try{
          const state=get.result===undefined?{operations:[]}:get.result;
          if(!state||typeof state!=='object'||!Array.isArray(state.operations))throw Error('Ledger corrupted');
          ret=fn(state);
          if(ret && typeof ret.then==='function')throw Error('Transaction callback must be synchronous');
          store.put(state,'ledger');
        }catch(e){internalError=e;try{tx.abort()}catch(_){};}
      };
    });
  }
  async close(){if(this.opening){const db=await this.opening;db.close();this.opening=null;}}
}
return IndexedLedger;

})();

  var VTB_BLACKLIST = null;
  (function () {
    var isTop = false;
    try { isTop = win.top === win; } catch (_) {}
    if (!isTop || !/^(?:www\.)?gqc2\.top$/i.test(host)) return;
    var KEY = 'vtb_gqc_blacklist_v1', OFF = 'vtb_gqc_blacklist_off';
    var cards = new Map(), scheduled = 0, preview = false; // 临时预览仅在当前页面有效

    function read() {
      try {
        var raw = localStorage.getItem(KEY);
        if (raw === null) return [];
        var data = JSON.parse(raw);
        if (!Array.isArray(data) || !data.every(function (x) {
          return x && typeof x.id === 'string' && /^\d+$/.test(x.id) && typeof x.title === 'string';
        })) return null;
        return data;
      } catch (_) { return null; }
    }
    function save(items) {
      try { localStorage.setItem(KEY, JSON.stringify(items)); return true; }
      catch (_) { return false; }
    }
    function idFromURL(url, detailOnly) {
      try {
        var u = new URL(url, location.href);
        if (u.origin !== location.origin) return null;
        var m = u.pathname.match(detailOnly ? /^\/neirong\/(\d+)\.html$/ : /^\/(?:neirong\/(\d+)\.html|bofang\/(\d+)-\d+-\d+\.html)$/);
        return m ? (m[1] || m[2]) : null;
      } catch (_) { return null; }
    }
    function enabled() { return lsGet(OFF, '0') !== '1'; }
    function findTitle(card, id) {
      var links = card.querySelectorAll('a[href]'), fallback = '';
      for (var i = 0; i < links.length; i++) {
        var a = links[i];
        if (idFromURL(a.href, true) !== id) continue;
        var img = a.querySelector('img');
        var name = (a.getAttribute('title') || (img && img.getAttribute('alt')) || '').trim();
        if (name) return name.slice(0, 200);
        var t = (a.textContent || '').trim().replace(/\s+/g, ' ');
        if (t && !/^(?:\d{4})?(?:更新|第\d|HD|完结|全\d|\d+集)/i.test(t)) fallback = t;
      }
      return (fallback || '影片 #' + id).slice(0, 200);
    }
    function current() {
      var id = idFromURL(location.href, false);
      if (!id) return null;
      var heading = document.querySelector('h1');
      var title = heading && (heading.textContent || '').trim();
      if (!title) title = (document.title || '').split(/[_|｜]/)[0].trim().replace(/第\d+集$/, '');
      return { id: id, title: (title || '影片 #' + id).slice(0, 200) };
    }
    function tell() { try { document.dispatchEvent(new CustomEvent('__vtb_bl_change__')); } catch (_) {} }
    // In sync mode, all edits and migrations must hold the same cross-tab Web Lock.
    // Journal is written before legacy data; incomplete writes fail closed and can recover.
    var journal = null;
    function sameEntries(list,ops) {
      var x=list.map(function(a){return {id:a.id,title:a.title};}).sort(function(a,b){return a.id.localeCompare(b.id);});
      return JSON.stringify(x)===JSON.stringify(VTB_SYNC_CORE.materialize(ops));
    }
    function editActor() {
      var bytes = new Uint8Array(16); crypto.getRandomValues(bytes);
      return Array.from(bytes,function(x){return x.toString(16).padStart(2,'0');}).join('');
    }
    async function recoverJournal(store) {
      var pending = await store.transaction(function(s){return s.pendingEdit||null;});
      if (!pending) return;
      if (!pending || !(typeof pending.before==='string'||pending.before===null) || typeof pending.after!=='string' || !Array.isArray(pending.operations)) throw Error('同步记录损坏');
      VTB_SYNC_CORE.merge(pending.operations);
      var intended=JSON.parse(pending.after);
      if (!Array.isArray(intended) || !intended.every(function(x){return x && typeof x.id==='string' && /^\d+$/.test(x.id) && typeof x.title==='string';}) || !sameEntries(intended,pending.operations)) throw Error('同步记录损坏');
      var current=localStorage.getItem(KEY);
      if (current!==pending.before && current!==pending.after) throw Error('本地名单发生冲突，已停止同步');
      if (current===pending.before && current!==pending.after) localStorage.setItem(KEY,pending.after);
      await store.transaction(function(s){
        if (JSON.stringify(s.pendingEdit)!==JSON.stringify(pending)||localStorage.getItem(KEY)!==pending.after) throw Error('本地名单发生冲突，已停止同步');
        s.operations=pending.operations;delete s.pendingEdit;
      });
    }
    async function change(id, title, remove) {
      if (!/^\d+$/.test(String(id))) return false;
      // No journal or new browser APIs required until the user enables sync.
      if (localStorage.getItem('vtb_sync_enabled')!=='1') {
        var list = read(); if (!list) return false;
        list=list.filter(function(item){return item.id!==String(id);});
        if (!remove) list.unshift({id:String(id),title:String(title||'影片 #'+id).slice(0,200),addedAt:Date.now()});
        if (!save(list)) return false;
        scan();tell();queueOnlineSync();return true;
      }
      try {
        if (!win.navigator.locks || typeof win.navigator.locks.request!=='function' || !win.indexedDB) throw Error('浏览器不支持安全同步存储');
        if (!journal) journal=new VTB_SYNC_LEDGER(win.indexedDB);
        return await win.navigator.locks.request('vtb-blacklist-write-v1',async function(){
          await recoverJournal(journal);
          var before=localStorage.getItem(KEY), list=read();
          if (!list) throw Error('无法读取本地名单');
          var state=await journal.transaction(function(s){return s;});
          if (!state.migrated || state.pendingMigration || !sameEntries(list,state.operations)) throw Error('本地名单与同步记录不一致');
          var next=list.filter(function(item){return item.id!==String(id);});
          var cleanTitle=String(title||'影片 #'+id).slice(0,200);
          if (!remove) next.unshift({id:String(id),title:cleanTitle,addedAt:Date.now()});
          var after=JSON.stringify(next),ops=VTB_SYNC_CORE.append(state.operations,editActor(),String(id),remove?'remove':'add',cleanTitle,Date.now(),state.clockFloor);
          await journal.transaction(function(s){
            if (s.pendingEdit||s.pendingMigration||!s.migrated||JSON.stringify(s.operations)!==JSON.stringify(state.operations)||localStorage.getItem(KEY)!==before) throw Error('本地名单发生冲突');
            s.pendingEdit={before:before,after:after,operations:ops};
          });
          if (localStorage.getItem(KEY)!==before) throw Error('本地名单发生冲突');
          localStorage.setItem(KEY,after);
          await recoverJournal(journal);
          scan();tell();queueOnlineSync();return true;
        });
      } catch (_) { return false; }
    }
    async function bulkAdd(incoming){
      function build(list){var known=new Set(list.map(function(x){return x.id;})),added=[];for(var i=0;i<incoming.length;i++){var x=incoming[i];if(!known.has(x.id)){known.add(x.id);added.push({id:x.id,title:x.title,addedAt:Date.now()});}}return {items:added.concat(list),added:added};}
      try {
        if(localStorage.getItem('vtb_sync_enabled')!=='1'){
          var local=read();if(!local)return null;var result=build(local);if(!result.added.length)return 0;if(!save(result.items))return null;scan();tell();return result.added.length;
        }
        if(!win.navigator.locks||!win.indexedDB)return null;if(!journal)journal=new VTB_SYNC_LEDGER(win.indexedDB);
        return await win.navigator.locks.request('vtb-blacklist-write-v1',async function(){
          await recoverJournal(journal);var before=localStorage.getItem(KEY),local=read();if(!local)throw Error('名单无法读取');
          var state=await journal.transaction(function(s){return s;});if(!state.migrated||state.pendingMigration||!sameEntries(local,state.operations))throw Error('同步记录不一致');
          var result=build(local);if(!result.added.length)return 0;var previous=VTB_SYNC_CORE.merge(state.operations),clock=Math.max(Number(state.clockFloor)||0,previous.length?previous[previous.length-1].clock:0),actor=editActor(),addOps=[],stamp=Date.now();
          result.added.forEach(function(x){addOps.push({actor:actor,clock:++clock,id:x.id,kind:'add',title:x.title,at:stamp});});
          var ops=VTB_SYNC_CORE.merge(previous,addOps),after=JSON.stringify(result.items);
          await journal.transaction(function(s){if(s.pendingEdit||s.pendingMigration||!s.migrated||JSON.stringify(s.operations)!==JSON.stringify(state.operations)||localStorage.getItem(KEY)!==before)throw Error('名单冲突');s.pendingEdit={before:before,after:after,operations:ops};});
          if(localStorage.getItem(KEY)!==before)throw Error('名单冲突');localStorage.setItem(KEY,after);await recoverJournal(journal);scan();tell();queueOnlineSync();return result.added.length;
        });
      }catch(_){return null;}
    }

    function cardId(card) {
      var links = card.querySelectorAll('a[href]'), id = null, count = 0;
      for (var i = 0; i < links.length; i++) {
        var next = idFromURL(links[i].href, true);
        if (!next) continue;
        if (id && next !== id) return null;
        id = next; count++;
      }
      return count ? id : null;
    }
    function findCard(a) {
      // 仅处理清晰的影片列表项；不把详情正文、播放列表或大容器当成卡片隐藏。
      var c = a.closest('li, .stui-vodlist__box, .myui-vodlist__box, .module-item, .public-list-box');
      if (!c) return null;
      // 卡片盒嵌套在列表项时隐藏整个列表项，避免留下空白网格。
      var li = c.closest('li');
      var linkId = idFromURL(a.href, true);
      if (li && cardId(li) === linkId) c = li;
      if (c.closest('header, nav, footer') || c.querySelector('h1')) return null;
      var id = cardId(c);
      if (!id) return null;
      var parent = c.parentElement;
      var looksLikeCard = !!c.querySelector('img, picture, [data-original], [data-src], [style*="background"]') ||
        c.querySelectorAll('a[href*="/neirong/"]').length > 1 ||
        (parent && parent.querySelectorAll('a[href*="/neirong/"]').length > 1);
      return looksLikeCard ? c : null;
    }
    function clearHighlight(rec) {
      if (!rec.highlight) return;
      ['outline-width', 'outline-style', 'outline-color', 'outline-offset'].forEach(function (prop) {
        var saved = rec.highlight[prop];
        if (rec.el.style.getPropertyValue(prop) === saved.applied && rec.el.style.getPropertyPriority(prop) === 'important') {
          if (saved.value) rec.el.style.setProperty(prop, saved.value, saved.priority);
          else rec.el.style.removeProperty(prop);
        }
      });
      rec.highlight = null;
    }
    function markHighlight(rec) {
      if (rec.highlight) return;
      var styles = { 'outline-width': '2px', 'outline-style': 'solid', 'outline-color': '#ff8d7c', 'outline-offset': '-2px' };
      rec.highlight = {};
      Object.keys(styles).forEach(function (prop) {
        var saved = {value:rec.el.style.getPropertyValue(prop), priority:rec.el.style.getPropertyPriority(prop)};
        rec.el.style.setProperty(prop, styles[prop], 'important');
        saved.applied = rec.el.style.getPropertyValue(prop);
        rec.highlight[prop] = saved;
      });
    }
    function restore(rec) {
      clearHighlight(rec);
      if (rec.hidden) {
        if (rec.el.style.getPropertyValue('display') === 'none' && rec.el.style.getPropertyPriority('display') === 'important') {
          if (rec.oldDisplay) rec.el.style.setProperty('display', rec.oldDisplay, rec.oldDisplayPriority);
          else rec.el.style.removeProperty('display');
        }
        rec.hidden = false;
      }
      if (rec.button && rec.button.parentNode) rec.button.remove();
      rec.button = null;
      if (rec.positioned) {
        if (rec.el.style.getPropertyValue('position') === 'relative') {
          if (rec.oldPosition) rec.el.style.setProperty('position', rec.oldPosition, rec.oldPositionPriority);
          else rec.el.style.removeProperty('position');
        }
        rec.positioned = false;
      }
    }
    function makeButton(rec, marked) {
      rec.marked = marked;
      if (rec.button && rec.button.parentNode === rec.el) {
        if (rec.buttonMode !== marked) updateButton(rec);
        return;
      }
      try {
        if (!getComputedStyle(rec.el).position || getComputedStyle(rec.el).position === 'static') {
          rec.oldPosition = rec.el.style.getPropertyValue('position');
          rec.oldPositionPriority = rec.el.style.getPropertyPriority('position');
          rec.el.style.setProperty('position', 'relative'); rec.positioned = true;
        }
      } catch (_) {}
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-vtb-blacklist-button', '');
      b.style.cssText = 'position:absolute;top:6px;right:6px;z-index:99;padding:4px 7px;border:1px solid rgba(255,255,255,.35);border-radius:7px;background:rgba(20,29,35,.88);color:#fff;font:12px/1.3 sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3);';
      b.addEventListener('click', async function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        if (!await change(rec.id, rec.title, rec.marked)) win.alert('无法保存黑名单；请检查站点存储与同步状态。');
      });
      rec.el.appendChild(b); rec.button = b; updateButton(rec);
    }
    function updateButton(rec) {
      var b = rec.button, marked = !!rec.marked;
      if (!b) return;
      rec.buttonMode = marked;
      b.textContent = marked ? '已屏蔽 · 解除' : '屏蔽';
      b.title = marked ? '点击解除屏蔽' : '将此影片加入个人黑名单';
      b.setAttribute('aria-label', (marked ? '解除屏蔽：' : '屏蔽影片：') + rec.title);
      b.style.background = marked ? 'rgba(137,49,43,.94)' : 'rgba(20,29,35,.88)';
    }
    function scan() {
      scheduled = 0;
      var list = read(), on = enabled();
      var blocked = new Set((list || []).map(function (x) { return x.id; }));
      var seen = new Set();
      if (on) {
        var links = document.querySelectorAll('a[href*="/neirong/"]');
        for (var i = 0; i < links.length; i++) {
          var link = links[i], id = idFromURL(link.href, true);
          if (!id) continue;
          var el = findCard(link);
          if (!el || seen.has(el)) continue;
          seen.add(el);
          var rec = cards.get(el);
          if (rec && rec.id !== id) { restore(rec); cards.delete(el); rec = null; }
          if (!rec) { rec = {el:el, id:id, title:findTitle(el,id), hidden:false, button:null, positioned:false}; cards.set(el,rec); }
          var marked = blocked.has(id);
          if (marked && !preview) {
            clearHighlight(rec);
            if (!rec.hidden) {
              rec.oldDisplay = el.style.getPropertyValue('display'); rec.oldDisplayPriority = el.style.getPropertyPriority('display');
              el.style.setProperty('display', 'none', 'important'); rec.hidden = true;
            }
          } else {
            if (rec.hidden) restore(rec);
            if (marked) markHighlight(rec); else clearHighlight(rec);
            makeButton(rec, marked);
          }
        }
      }
      cards.forEach(function (rec, el) {
        if (!on || !el.isConnected || !seen.has(el)) { restore(rec); cards.delete(el); }
      });
    }
    function schedule() { if (!scheduled) scheduled = NATIVE.setTimeout(scan, 100); }
    VTB_BLACKLIST = { read:read, change:change, bulkAdd:bulkAdd, current:current, enabled:enabled, scan:scan, notify:tell,
      preview:function () { return preview; },
      setPreview:function (value) { preview = !!value; scan(); tell(); },
      syncNow:function () { queueOnlineSync(0); }
    };

    var onlineEngine=null,onlineTimer=null,onlinePoll=null,onlineRun=0,pendingConflicts=null,chosenResolution=null,conflictRetry=0;
    function onlineStatus(status,reason){
      try { window.dispatchEvent(new CustomEvent('vtb-google-bridge-status',{detail:JSON.stringify({status:status,reason:reason||''})})); } catch (_) {}
    }
    function queueOnlineSync(delay){
      if(!onlineEngine)return;
      if(onlineTimer)clearTimeout(onlineTimer);
      onlineTimer=setTimeout(async function(){
        onlineTimer=null;var run=onlineRun,engine=onlineEngine;
        if(!engine)return;
        onlineStatus('syncing');
        try {
          var result=await engine();if(run!==onlineRun)return;
          pendingConflicts=null;chosenResolution=null;conflictRetry=0;scan();tell();
          onlineStatus('synced', result && result.dropped ? '已按云端为准，放弃 ' + result.dropped + ' 条未上传改动' : '');
          if(result.pending)queueOnlineSync(3000);
        }catch(e){
          if(run!==onlineRun)return;
          if(e&&e.name==='MigrationConflict'&&Array.isArray(e.ids)&&e.ids.length&&conflictRetry<2){
            conflictRetry++;
            // 旧数据首次合并的冲突不再弹选择：保留本机名单，改用新的时间戳重新排一次。
            pendingConflicts=e.ids.slice();
            chosenResolution={mode:'local',ids:e.ids.slice()};
            onlineStatus('synced','本机与云端有 '+e.ids.length+' 部影片状态不同，已按本机名单保留');
            queueOnlineSync(400);
            return;
          }
          onlineStatus('sync-error',String(e&&e.message||'同步失败'));
        }
      },delay==null?3000:delay);
    }
    PRIVATE_SYNC.onReady=function(){
      var session=PRIVATE_SYNC.session,send=PRIVATE_SYNC.send;
      if(!session||typeof send!=='function')return;
      if(!win.navigator.locks||!win.indexedDB||!crypto.subtle){onlineStatus('sync-error','浏览器缺少安全同步所需功能');return;}
      if(!journal)journal=new VTB_SYNC_LEDGER(win.indexedDB);
      function check(){if(PRIVATE_SYNC.session!==session||Date.now()>=PRIVATE_SYNC.expires)throw Error('Google 授权已过期，请重新连接');}
      function checkedSend(command){check();return send(command).then(function(result){check();return result;});}
      function locked(fn){return win.navigator.locks.request('vtb-blacklist-write-v1',async function(){check();return fn();});}
      function sha(text){return crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)).then(function(buf){return Array.from(new Uint8Array(buf),function(x){return x.toString(16).padStart(2,'0');}).join('');});}
      onlineRun++;onlineEngine=LIVE.createSync({send:checkedSend,store:journal,legacy:localStorage,lock:locked,sha256:sha,actor:editActor(),getResolution:function(){return chosenResolution;}});
      if(onlinePoll)clearInterval(onlinePoll);onlinePoll=setInterval(function(){queueOnlineSync(0);},60000);
      queueOnlineSync(0);
    };

    function initBlacklist() {
      scan();
      if (typeof MutationObserver !== 'undefined') {
        var observer = new MutationObserver(schedule);
        try { observer.observe(document.body || document.documentElement, {childList:true, subtree:true, attributes:true, attributeFilter:['href']}); } catch (_) {}
      }
      win.addEventListener('storage', function (event) {
        if (event.key === KEY || event.key === OFF || event.key === null) { if (!enabled()) preview = false; scan(); tell(); }
      });
      document.addEventListener('__vtb_bl_cfg__', function () { if (!enabled()) preview = false; scan(); tell(); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initBlacklist);
    else initBlacklist();
  })();

  /* ═══════════ 模块H：共青春影院影片列表自动翻页 ═══════════ */
  var VTB_PAGER = null;
  (function () {
    var top = false;
    try { top = win.top === win; } catch (_) {}
    if (!top || !/^(?:www\.)?gqc2\.top$/i.test(host)) return;
    var OFF = 'vtb_gqc_pager_off';
    // 苹果CMS 的列表页统一在 /vodshow/ 下：类型页、地区/年代筛选页都算，
    // 详情页（/neirong/、/play/）和搜索页不在其中，所以不参与翻页。
    var LIST_PAGE = /^\/vodshow\/[^/]+\.html$/i;
    var NOT_LIST = '仅在共青春影院的影片列表页生效';
    var eligible = LIST_PAGE.test(location.pathname);
    var list = null, marker = null, notice = null, action = null, next = null;
    var phase = eligible ? '正在识别影片列表…' : NOT_LIST;
    var busy = false, ended = false, paused = false, autoChain = 0, generation = 0;
    var requested = new Set(), ids = new Set(), aborter = null, observer = null, checkTimer = null;

    function on() { return lsGet(OFF, '0') !== '1'; }
    function changed() { try { document.dispatchEvent(new CustomEvent('__vtb_pager_change__')); } catch (_) {} }
    function status() { return phase; }
    function update(text, canContinue) {
      phase = text;
      if (notice) notice.textContent = text;
      if (action) { action.hidden = !canContinue; action.textContent = paused ? '继续加载' : '重试加载'; }
      changed();
    }
    function detailId(href, base) {
      try {
        var u = new URL(href, base), m = u.pathname.match(/^\/neirong\/(\d+)\.html$/);
        return u.origin === location.origin && m ? m[1] : null;
      } catch (_) { return null; }
    }
    function cardId(el, base) {
      var found = null, anchors = el.querySelectorAll('a[href]');
      for (var i = 0; i < anchors.length; i++) {
        var id = detailId(anchors[i].getAttribute('href'), base);
        if (!id) continue;
        if (found && found !== id) return null;
        found = id;
      }
      return found;
    }
    function findGroup(doc, base, expected) {
      var groups = new Map(), anchors = doc.querySelectorAll('a[href*="/neirong/"]');
      for (var i = 0; i < anchors.length; i++) {
        var a = anchors[i], id = detailId(a.getAttribute('href'), base);
        if (!id) continue;
        var c = a.closest('li, .stui-vodlist__box, .myui-vodlist__box, .module-item, .public-list-box');
        if (!c) continue;
        var li = c.closest('li');
        if (li && cardId(li, base) === id) c = li;
        if (!c.parentElement || c.closest('header,nav,footer') || c.querySelector('h1') || cardId(c,base) !== id) continue;
        var arr = groups.get(c.parentElement);
        if (!arr) { arr = []; groups.set(c.parentElement, arr); }
        if (!arr.some(function (x) { return x.el === c; })) arr.push({el:c, id:id});
      }
      var best = null;
      groups.forEach(function (arr, parent) {
        // 后续页面必须匹配原列表容器的标识，防止把历史记录或推荐栏误当作结果列表。
        if (expected) {
          if (parent.tagName !== expected.tagName) return;
          if (expected.id && parent.id !== expected.id) return;
          var classes = (expected.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean);
          if (classes.some(function (name) { return !parent.classList.contains(name); })) return;
        }
        if (!best || arr.length > best.cards.length) best = {parent:parent, cards:arr};
      });
      return best;
    }
    function nextUrl(doc, base) {
      var links = doc.querySelectorAll('a[href]');
      for (var i = 0; i < links.length; i++) {
        var text = (links[i].textContent || '').replace(/\s+/g, '').trim();
        if (text !== '下页' && text !== '下一页') continue;
        try {
          var u = new URL(links[i].getAttribute('href'), base);
          if (u.origin !== location.origin || !LIST_PAGE.test(u.pathname)) continue;
          u.hash = '';
          return u.href;
        } catch (_) {}
      }
      return null;
    }
    function cleanCard(el, base) {
      // 解析得到的页面是外部输入：只导入卡片，去掉可执行内容和危险 URL。
      var copy = document.importNode(el, true);
      copy.querySelectorAll('script,style,iframe,object,embed,form,link,meta,base').forEach(function (n) { n.remove(); });
      var all = [copy].concat(Array.prototype.slice.call(copy.querySelectorAll('*')));
      all.forEach(function (n) {
        Array.prototype.slice.call(n.attributes || []).forEach(function (attr) {
          var key = attr.name.toLowerCase();
          if (/^on/.test(key) || key === 'srcdoc' || key === 'srcset') { n.removeAttribute(attr.name); return; }
          if (key === 'style' && /expression\s*\(|javascript\s*:|@import/i.test(attr.value)) { n.removeAttribute(attr.name); return; }
          if (key === 'href' || key === 'src' || key === 'poster') {
            try {
              var u = new URL(attr.value, base);
              if (u.protocol !== 'http:' && u.protocol !== 'https:') n.removeAttribute(attr.name);
              else n.setAttribute(attr.name, u.href);
            } catch (_) { n.removeAttribute(attr.name); }
          }
        });
        // 常见站点懒加载字段：追加后不依赖源页面脚本重新初始化。
        var lazy = n.getAttribute && (n.getAttribute('data-original') || n.getAttribute('data-src') || n.getAttribute('data-lazy-src'));
        if (lazy) {
          try {
            var img = new URL(lazy, base);
            if (img.protocol === 'http:' || img.protocol === 'https:') {
              if (n.tagName === 'IMG') n.setAttribute('src', img.href);
              else if (!n.style.backgroundImage || n.style.backgroundImage === 'none') n.style.backgroundImage = 'url("' + img.href.replace(/["\\\n\r]/g, '') + '")';
            }
          } catch (_) {}
        }
      });
      return copy;
    }
    function nearEnd() {
      if (!marker || !marker.isConnected) return false;
      var r = marker.getBoundingClientRect();
      return r.top <= (win.innerHeight || document.documentElement.clientHeight || 0) + 600 && r.bottom >= -250;
    }
    function queueCheck() {
      if (checkTimer) return;
      checkTimer = NATIVE.setTimeout(function () { checkTimer = null; if (on() && !busy && !ended && !paused && nearEnd()) load(false); }, 200);
    }
    async function load(manual) {
      if (!on() || !eligible || busy || ended || !next || !list || !list.isConnected) return;
      if (paused && !manual) return;
      if (manual) { paused = false; autoChain = 0; }
      if (requested.has(next)) { ended = true; update('没有更多页面了', false); return; }
      var target = next, myGen = generation;
      busy = true; update('正在加载下一页…', false);
      aborter = typeof AbortController === 'function' ? new AbortController() : null;
      var controller = aborter;
      var timer = NATIVE.setTimeout(function () { if (controller) controller.abort(); }, 20000);
      try {
        if (!NATIVE.fetch) throw new Error('浏览器不支持页面请求');
        var opt = {credentials:'same-origin'};
        if (controller) opt.signal = controller.signal;
        var response = await Reflect.apply(NATIVE.fetch, win, [target, opt]);
        if (!response.ok) throw new Error('请求失败（HTTP ' + response.status + '）');
        var finalUrl = new URL(response.url || target, target);
        var expected = new URL(target);
        if (finalUrl.origin !== location.origin || finalUrl.pathname !== expected.pathname || finalUrl.search !== expected.search) throw new Error('页面跳转异常');
        var type = response.headers && response.headers.get && response.headers.get('content-type');
        if (type && !/text\/html|application\/xhtml\+xml/i.test(type)) throw new Error('返回内容不是网页');
        var html = await response.text();
        if (generation !== myGen || !on()) return;
        // 受 Trusted Types 限制时停止并保留原分页，不创建放宽策略。
        var parsed = new DOMParser().parseFromString(html, 'text/html');
        var group = findGroup(parsed, target, list);
        if (!group || !group.cards.length) throw new Error('未识别到影片卡片，可能遇到网站验证或页面结构变化');
        // 单卡片页仅在列表容器与原列表标签一致时允许，避免错认页脚等其他链接。
        if (group.cards.length === 1 && group.parent.tagName !== list.tagName) throw new Error('无法确认影片列表');
        var following = nextUrl(parsed, target);
        var fragment = document.createDocumentFragment(), added = 0, pendingIds = [];
        group.cards.forEach(function (card) {
          if (ids.has(card.id) || pendingIds.indexOf(card.id) !== -1) return;
          fragment.appendChild(cleanCard(card.el, target)); pendingIds.push(card.id); added++;
        });
        if (generation !== myGen || !on() || !list.isConnected) return;
        list.appendChild(fragment);
        pendingIds.forEach(function (id) { ids.add(id); });
        requested.add(target);
        next = following;
        if (VTB_BLACKLIST) VTB_BLACKLIST.scan();
        if (!next || requested.has(next) || next === target) {
          ended = true; update('已加载到最后一页', false);
        } else {
          autoChain++;
          if (autoChain >= 3 && nearEnd()) { paused = true; update('已连续加载 3 页，点击继续', true); }
          else { update('已追加 ' + added + ' 部影片，继续向下滚动', false); }
        }
      } catch (err) {
        if (generation === myGen && on()) {
          paused = true; update('加载未完成：' + ((err && err.name === 'AbortError') ? '请求超时' : (err && err.message || '请检查网络')), true);
        }
      } finally {
        NATIVE.clearTimeout(timer);
        if (generation === myGen) { busy = false; aborter = null; changed(); if (!paused && !ended) queueCheck(); }
      }
    }
    function createMarker() {
      marker = document.createElement('div');
      marker.setAttribute('data-vtb-pager-marker', '');
      marker.style.cssText = 'clear:both;display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;padding:16px 8px;font:13px/1.5 sans-serif;color:#8b9ea4;text-align:center;';
      notice = document.createElement('span'); action = document.createElement('button'); action.type = 'button';
      action.style.cssText = 'padding:6px 12px;border:1px solid rgba(115,205,188,.4);border-radius:8px;background:#1f3c3c;color:#e2fff8;font:12px sans-serif;cursor:pointer;';
      action.hidden = true; action.addEventListener('click', function () { load(true); });
      marker.appendChild(notice); marker.appendChild(action);
      list.parentNode.insertBefore(marker, list.nextSibling);
    }
    function cfg() {
      generation++; if (aborter) aborter.abort(); aborter = null; busy = false; paused = false; autoChain = 0;
      if (marker) { marker.hidden = !on(); marker.style.display = on() ? 'flex' : 'none'; }
      if (!eligible) update(NOT_LIST, false);
      else if (!list) update('未识别到影片列表，可使用网站原分页', false);
      else if (!on()) update('已暂停自动翻页，已加载内容保留', false);
      else if (ended) update('已加载到最后一页', false);
      else { update('自动翻页已开启，接近列表底部时加载', false); queueCheck(); }
    }
    function init() {
      if (!eligible) { update(NOT_LIST, false); return; }
      var group = findGroup(document, location.href);
      if (!group || group.cards.length < 2) { update('未识别到影片列表，可使用网站原分页', false); return; }
      list = group.parent;
      group.cards.forEach(function (card) { ids.add(card.id); });
      requested.add(new URL(location.href).href.split('#')[0]);
      next = nextUrl(document, location.href);
      if (!next || requested.has(next)) ended = true;
      createMarker();
      if (typeof IntersectionObserver === 'function') {
        observer = new IntersectionObserver(function (entries) { if (entries.some(function (e) { return e.isIntersecting; })) queueCheck(); }, {rootMargin:'600px 0px'});
        observer.observe(marker);
      }
      win.addEventListener('scroll', queueCheck, {passive:true});
      win.addEventListener('resize', queueCheck, {passive:true});
      // 页面滚动后若哨兵已经离开触发区，下一次靠近时重新计算连续自动加载次数。
      win.addEventListener('scroll', function () { if (!nearEnd() && !paused) autoChain = 0; }, {passive:true});
      cfg();
    }
    VTB_PAGER = {supported:eligible, status:status, load:function () { load(true); }, canLoad:function () { return !!(on() && eligible && list && list.isConnected && next && !busy && !ended); }, configure:cfg};
    document.addEventListener('__vtb_pager_cfg__', cfg);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  })();

  /* ═══════════ 模块I：Google 搜索页公共工具（无限翻页与搜索屏蔽共用）═══════════ */
  var VTB_GOOGLE = (function () {
    var hostLike = /^(?:www\.)?google\.[a-z]{2,}(?:\.[a-z]{2,})*$/i;
    var active = hostLike.test(host) && location.pathname === '/search';

    function category() {
      var t = '';
      try { t = new URLSearchParams(location.search).get('tbm') || ''; } catch (_) {}
      if (t === 'isch') return 'images';
      if (t === 'nws') return 'news';
      if (t === 'vid' || t === 'video') return 'videos';
      return 'web';
    }

    function root(doc) {
      var d = doc || document;
      if (category() === 'images') {
        return d.querySelector('#islrg') || d.querySelector('#rso') || d.querySelector('#center_col') || null;
      }
      return d.querySelector('#rso') || d.querySelector('#center_col') || null;
    }

    function nextLink(doc, base) {
      var d = doc || document, a = d.querySelector('a#pnnext');
      if (!a) return null;
      var href = a.getAttribute('href');
      if (!href) return null;
      try {
        var u = new URL(href, base || location.href);
        if (u.hostname !== location.hostname) return null;
        if (u.pathname !== '/search') return null;
        if (!/^\d+$/.test(u.searchParams.get('start') || '')) return null;
        return u.href;
      } catch (_) { return null; }
    }

    function external(url) {
      if (typeof url !== 'string' || !url) return null;
      try {
        var u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        if (hostLike.test(u.hostname)) return null;
        return u.href;
      } catch (_) { return null; }
    }

    function anchorUrl(a) {
      var raw = a && a.getAttribute ? a.getAttribute('href') : '';
      if (!raw) return null;
      try {
        var u = new URL(raw, location.href);
        if (u.pathname === '/url') {
          var q = u.searchParams.get('q') || u.searchParams.get('url') || '';
          return external(q);
        }
        if (u.pathname === '/imgres') {
          var page = u.searchParams.get('url') || u.searchParams.get('imgrefurl') || '';
          return external(page);
        }
        return external(u.href);
      } catch (_) { return null; }
    }

    function uniq(list) {
      var out = [], seen = {};
      for (var i = 0; i < list.length; i++) {
        var x = list[i];
        if (x && !seen[x]) { seen[x] = 1; out.push(x); }
      }
      return out;
    }

    function blockOf(rootEl, node) {
      var el = node;
      while (el && el.parentElement && el.parentElement !== rootEl) {
        el = el.parentElement;
        if (!el || el === document.body || el === document.documentElement) return null;
      }
      return el && el !== rootEl && rootEl.contains(el) ? el : null;
    }

    function webItems(rootEl) {
      var out = [], seenEl = new Set(), heads = rootEl.querySelectorAll('h3');
      for (var i = 0; i < heads.length; i++) {
        var h = heads[i];
        var a = h.closest('a') || h.querySelector('a');
        if (!a) continue;
        var url = anchorUrl(a);
        if (!url) continue;
        var block = blockOf(rootEl, a);
        if (!block || seenEl.has(block)) continue;
        // 结果被包在更大的分组容器里时，向内退到单条结果的外框。
        if (block.querySelectorAll('h3').length > 1) {
          var inner = a.closest('div[data-hveid]');
          if (inner && inner !== block && block.contains(inner)) block = inner;
        }
        if (seenEl.has(block)) continue;
        seenEl.add(block);
        out.push({ el: block, urls: [url], title: (h.textContent || '').trim().slice(0, 300) });
      }
      return out;
    }

    function imageItems(rootEl) {
      var items = Array.prototype.slice.call(rootEl.querySelectorAll('[data-ri]'));
      if (!items.length) {
        items = Array.prototype.slice.call(rootEl.querySelectorAll('a[href*="/imgres"]')).map(function (a) {
          return a.closest('[data-ri]') || a.closest('div') || a;
        });
      }
      var out = [], seenEl = new Set();
      for (var i = 0; i < items.length; i++) {
        var el = items[i];
        if (!el || seenEl.has(el) || !rootEl.contains(el)) continue;
        var urls = [], anchors = el.querySelectorAll('a[href]');
        for (var j = 0; j < anchors.length; j++) {
          try {
            var u = new URL(anchors[j].getAttribute('href'), location.href);
            if (u.pathname === '/imgres') {
              ['url', 'imgrefurl', 'imgurl'].forEach(function (k) {
                var v = u.searchParams.get(k);
                if (v && external(v)) urls.push(v);
              });
            } else {
              var direct = anchorUrl(anchors[j]);
              if (direct) urls.push(direct);
            }
          } catch (_) {}
        }
        urls = uniq(urls);
        if (!urls.length) continue;
        seenEl.add(el);
        var titleEl = el.querySelector('h3, [role="heading"]');
        out.push({ el: el, urls: urls, title: ((titleEl && titleEl.textContent) || el.textContent || '').trim().slice(0, 300) });
      }
      return out;
    }

    function results(rootEl) {
      if (!rootEl) return [];
      return category() === 'images' ? imageItems(rootEl) : webItems(rootEl);
    }

    function urlsOf(el) {
      var urls = [], anchors = el.querySelectorAll('a[href]');
      for (var i = 0; i < anchors.length; i++) {
        var u = anchorUrl(anchors[i]);
        if (u) urls.push(u);
      }
      return uniq(urls);
    }

    // 只放行图片类型的 data: URL（图标、占位图），其余 data:/blob: 一律丢弃。
    var SAFE_DATA_URL = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon|svg\+xml)[;,]?[^"'<>]*$/i;
    function sanitize(copy, base) {
      // 追加的页面来自外部请求：只留下展示所需内容，去掉可执行代码与危险 URL。
      copy.querySelectorAll('script,style,iframe,object,embed,form,link,meta,base,noscript,template').forEach(function (n) { n.remove(); });
      var all = [copy].concat(Array.prototype.slice.call(copy.querySelectorAll('*')));
      all.forEach(function (n) {
        if (!n.attributes) return;
        // 有的结果只给 srcset（没有 src），先记下来，剔掉 srcset 后从里面挑一个当 src。
        var rawSrcset = n.getAttribute('srcset') || n.getAttribute('imagesrcset') || '';
        Array.prototype.slice.call(n.attributes).forEach(function (attr) {
          var key = attr.name.toLowerCase();
          if (/^on/.test(key) || key === 'srcdoc') { n.removeAttribute(attr.name); return; }
          if (key === 'srcset' || key === 'imagesrcset') { n.removeAttribute(attr.name); return; }
          if (key === 'style' && /expression\s*\(|javascript\s*:|@import/i.test(attr.value)) { n.removeAttribute(attr.name); return; }
          if (key === 'href' || key === 'src' || key === 'poster' || key === 'action') {
            // Google 把结果站点图标直接内联成 data:image/... 的 base64，剔掉的话第 2 页起图标就空了。
            if (SAFE_DATA_URL.test(attr.value) && (key === 'src' || key === 'poster')) return;
            try {
              var u = new URL(attr.value, base);
              if (u.protocol !== 'http:' && u.protocol !== 'https:') n.removeAttribute(attr.name);
              else n.setAttribute(attr.name, u.href);
            } catch (_) { n.removeAttribute(attr.name); }
          }
        });
        var lazy = n.getAttribute && (n.getAttribute('data-src') || n.getAttribute('data-lazy-src') || n.getAttribute('data-original'));
        if (lazy) {
          try {
            var img = new URL(lazy, base), now = n.getAttribute('src');
            // 图片搜索结果常放一个 data: 占位图 + data-src 真图，占位图要让位给真图。
            if ((img.protocol === 'http:' || img.protocol === 'https:') && n.tagName === 'IMG' && (!now || /^data:/i.test(now))) n.setAttribute('src', img.href);
          } catch (_) {}
        }
        if (n.tagName === 'IMG' && !n.getAttribute('src') && rawSrcset) {
          var first = String(rawSrcset).split(',')[0].trim().split(/\s+/)[0];
          if (SAFE_DATA_URL.test(first)) n.setAttribute('src', first);
          else {
            try {
              var fromSet = new URL(first, base);
              if (fromSet.protocol === 'http:' || fromSet.protocol === 'https:') n.setAttribute('src', fromSet.href);
            } catch (_) {}
          }
        }
      });
    }

    function importChildren(fromRoot, toRoot, base, seenPool) {
      var added = 0, kids = Array.prototype.slice.call(fromRoot.children);
      for (var i = 0; i < kids.length; i++) {
        var kid = kids[i];
        if (!kid || !kid.querySelector) continue;
        if (kid.hasAttribute('data-text-ad') || kid.querySelector('[data-text-ad]')) continue;
        if (category() === 'images' && !kid.hasAttribute('data-ri') && !kid.querySelector('[data-ri]')) continue;
        var urls = urlsOf(kid);
        if (!urls.length) continue;
        var dup = false;
        for (var k = 0; k < urls.length; k++) { if (seenPool[urls[k]]) { dup = true; break; } }
        if (dup) continue;
        var copy = document.importNode(kid, true);
        sanitize(copy, base);
        toRoot.appendChild(copy);
        for (var m = 0; m < urls.length; m++) seenPool[urls[m]] = 1;
        added++;
      }
      return added;
    }

    return {
      active: active, category: category, root: root, nextLink: nextLink, results: results,
      urlsOf: urlsOf, anchorUrl: anchorUrl, external: external, importChildren: importChildren
    };
  })();

  /* ═══════════ 模块J：搜索结果屏蔽（兼容 uBlacklist 规则）═══════════ */
  var VTB_UBL = null;
  (function () {
    var isTop = false;
    try { isTop = win.top === win; } catch (_) {}
    if (!isTop || !VTB_GOOGLE.active) return;

    var OFF = 'vtb_ubl_off', BTN_KEY = 'vtb_ubl_buttons_off';
    var LOG_KEY = 'vtb_ubl_log_v1', ACTOR_KEY = 'vtb_ubl_actor_v1', SCHEMA = 'vtb-ubl-snapshot-v1';
    var SYNC_KEY = 'vtb_ubl_sync_v1', DROPPED_KEY = 'vtb_ubl_dropped_v1', BACKFILL_KEY = 'vtb_ubl_backfill_v1';
    // 解除记录（remove）在云端保留 7 天；超过 7 天没同步的设备直接以云端为准。
    var GRACE = 7 * 24 * 60 * 60 * 1000;
    var compiled = { block: [], unblock: [], highlight: [], invalid: [] };
    var backfilled = 0;
    var rev = 0, scheduled = 0, applying = false, preview = false; // 临时预览仅在当前页面有效
    var recs = new Map();
    var hits = { blocked: 0, highlighted: 0 };

    /* ── 规则存储（脚本管理器存储，跨 Google 域名共用）── */
    function readLog() {
      var raw = gmGet(LOG_KEY, null);
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.operations)) return { operations: [], rev: 0, floor: 0 };
      try {
        return {
          operations: UBL.merge(raw.operations),
          rev: Number.isSafeInteger(raw.rev) ? raw.rev : 0,
          floor: Number.isSafeInteger(raw.floor) ? raw.floor : 0
        };
      } catch (_) { return { operations: [], rev: 0, floor: 0 }; }
    }
    function writeLog(operations) {
      var current = readLog();
      // 只保留每行规则的最新一条操作；旧数据缺时间戳时先补上；解除记录清理后仍用 floor 保持时钟单调。
      var ops = UBL.compact(UBL.stamp(operations, backfillBase()));
      var data = {
        operations: ops,
        rev: current.rev + 1,
        at: Date.now(),
        floor: Math.max(current.floor, UBL.newest(ops))
      };
      gmSet(LOG_KEY, data);
      return data;
    }
    // 旧版本的数据没有时间戳：补一个“升级时刻”，同一次升级内保持稳定，之后照常参与 7 天清理。
    function backfillBase() {
      var v = gmGet(BACKFILL_KEY, 0);
      if (Number.isFinite(v) && v > 0) return v;
      v = Date.now();
      gmSet(BACKFILL_KEY, v);
      return v;
    }
    function migrateLog() {
      var raw = gmGet(LOG_KEY, null);
      if (!raw || !Array.isArray(raw.operations)) return 0;
      var missing = 0;
      for (var i = 0; i < raw.operations.length; i++) {
        var at = raw.operations[i] && raw.operations[i].at;
        if (!Number.isFinite(at)) missing++;
      }
      if (!missing) return 0;
      try { writeLog(raw.operations); } catch (_) { return 0; }
      backfilled = missing;
      return missing;
    }
    function readSyncState() {
      var raw = gmGet(SYNC_KEY, null);
      return raw && typeof raw === 'object' ? { at: Number(raw.at) || 0, cloudAt: Number(raw.cloudAt) || 0 } : { at: 0, cloudAt: 0 };
    }
    function writeSyncState(next) { gmSet(SYNC_KEY, { at: Number(next.at) || 0, cloudAt: Number(next.cloudAt) || 0 }); }
    function deviceActor() {
      var a = gmGet(ACTOR_KEY, '');
      if (typeof a === 'string' && /^[a-f0-9]{32}$/.test(a)) return a;
      var bytes = new Uint8Array(16);
      (win.crypto || crypto).getRandomValues(bytes);
      a = Array.from(bytes, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      gmSet(ACTOR_KEY, a);
      return a;
    }
    function ruleLines() { return UBL.materialize(readLog().operations); }
    function rulesText() { return ruleLines().join('\n'); }

    /* ── 规则解析：匹配模式、正则、表达式，支持 @ 解除与 @N 高亮 ── */
    function escRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

    function patternRegExp(pattern) {
      var m = /^(\*|[A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^]*)$/.exec(pattern);
      if (!m) return null;
      var scheme = m[1] === '*' ? '(?:[a-z][a-z0-9+.-]*)' : escRe(m[1]);
      var hostPart = m[2];
      if (!hostPart) return null;
      var hostRe;
      if (hostPart === '*') hostRe = '[^/?#:]+';
      else if (hostPart.slice(0, 2) === '*.') hostRe = '(?:[^/?#:]+\\.)?' + escRe(hostPart.slice(2));
      else hostRe = escRe(hostPart);
      var pathPart = m[3] || '/*';
      if (pathPart.charAt(0) !== '/') return null;
      var pathRe = pathPart.split('*').map(escRe).join('.*');
      try { return new RegExp('^' + scheme + '://' + hostRe + '(?::\\d+)?' + pathRe + '$', 'i'); }
      catch (_) { return null; }
    }

    function parseExpression(src) {
      var pos = 0, n = src.length;
      function skip() { while (pos < n && /\s/.test(src.charAt(pos))) pos++; }
      function readString() {
        pos++;
        var out = '';
        while (pos < n) {
          var c = src.charAt(pos++);
          if (c === '\\' && pos < n) {
            var e = src.charAt(pos++);
            out += e === 'n' ? '\n' : e === 't' ? '\t' : e;
            continue;
          }
          if (c === '"') return out;
          out += c;
        }
        throw Error('字符串未结束');
      }
      function readRegex() {
        pos++;
        var body = '', inClass = false, closed = false;
        while (pos < n) {
          var c = src.charAt(pos);
          if (c === '\\') { body += c + src.charAt(pos + 1); pos += 2; continue; }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          else if (c === '/' && !inClass) { pos++; closed = true; break; }
          body += c;
          pos++;
        }
        if (!closed) throw Error('正则未结束');
        var flags = '';
        while (pos < n && /[a-z]/i.test(src.charAt(pos))) { flags += src.charAt(pos); pos++; }
        if (!/^[gimsuy]*$/.test(flags)) throw Error('正则标志无效');
        try { return new RegExp(body, flags.replace(/[gy]/g, '')); } catch (_) { throw Error('正则无效'); }
      }
      function parseOr() {
        var a = parseAnd();
        skip();
        while (src.charAt(pos) === '|') { pos++; a = { k: 'or', a: a, b: parseAnd() }; skip(); }
        return a;
      }
      function parseAnd() {
        var a = parseNot();
        skip();
        while (src.charAt(pos) === '&') { pos++; a = { k: 'and', a: a, b: parseNot() }; skip(); }
        return a;
      }
      function parseNot() {
        skip();
        if (src.charAt(pos) === '!' && src.charAt(pos + 1) !== '=') { pos++; return { k: 'not', a: parseNot() }; }
        return parseAtom();
      }
      function parseAtom() {
        skip();
        if (src.charAt(pos) === '(') {
          pos++;
          var e = parseOr();
          skip();
          if (src.charAt(pos) !== ')') throw Error('括号不匹配');
          pos++;
          return e;
        }
        var start = pos;
        while (pos < n && /[A-Za-z0-9_$]/.test(src.charAt(pos))) pos++;
        var name = src.slice(start, pos).toLowerCase();
        skip();
        if (!name) {
          if (src.charAt(pos) === '/') return { k: 'match', v: 'url', op: '=~', val: { re: readRegex() } };
          throw Error('缺少变量');
        }
        if (!/^(url|title|host|path|scheme|\$category)$/.test(name)) throw Error('未知变量 ' + name);
        var om = /^(=~|\^=|\$=|\*=|=)/.exec(src.slice(pos));
        if (!om) {
          if (src.charAt(pos) === '/') return { k: 'match', v: name, op: '=~', val: { re: readRegex() } };
          throw Error('缺少运算符');
        }
        pos += om[1].length;
        skip();
        var val;
        if (src.charAt(pos) === '"') val = { str: readString() };
        else if (src.charAt(pos) === '/') val = { re: readRegex() };
        else {
          var token = /^[^\s&|)]+/.exec(src.slice(pos));
          if (!token) throw Error('缺少取值');
          val = { str: token[0] };
          pos += token[0].length;
        }
        skip();
        if (src.charAt(pos) === 'i' && !/[A-Za-z0-9_$]/.test(src.charAt(pos + 1) || '')) { pos++; if (val.str !== undefined) val.ci = true; }
        return { k: 'match', v: name, op: om[1], val: val };
      }
      var tree = parseOr();
      skip();
      if (pos !== n) throw Error('表达式无法解析');
      return tree;
    }

    function evalTree(node, ctx) {
      if (!node) return false;
      if (node.k === 'or') return evalTree(node.a, ctx) || evalTree(node.b, ctx);
      if (node.k === 'and') return evalTree(node.a, ctx) && evalTree(node.b, ctx);
      if (node.k === 'not') return !evalTree(node.a, ctx);
      if (node.k !== 'match') return false;
      var value = ctx[node.v];
      if (value === undefined || value === null) return false;
      value = String(value);
      var val = node.val || {};
      if (val.re) { val.re.lastIndex = 0; return val.re.test(value); }
      if (val.str === undefined) return false;
      var needle = val.str;
      if (val.ci) { value = value.toLowerCase(); needle = needle.toLowerCase(); }
      if (node.op === '=') return value === needle;
      if (node.op === '^=') return value.indexOf(needle) === 0;
      if (node.op === '$=') return needle.length <= value.length && value.slice(-needle.length) === needle;
      if (node.op === '*=') return value.indexOf(needle) !== -1;
      return false;
    }

    function compile(text) {
      var out = { block: [], unblock: [], highlight: [], invalid: [] };
      var lines = String(text || '').split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var raw = lines[i];
        var body = raw.replace(/\s+#.*$/, '').trim();
        if (!body || body.charAt(0) === '#') continue;
        var action = 'block';
        if (body.charAt(0) === '@') {
          var head = /^@(\d*)/.exec(body);
          action = head && head[1] ? 'highlight' : 'unblock';
          body = body.slice(head[0].length).trim();
          if (!body) { out.invalid.push({ line: i + 1, text: raw }); continue; }
        }
        // 纯域名写成完整匹配模式，方便直接粘贴域名清单。
        if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(body)) body = '*://*.' + body + '/*';
        try {
          if (/^(?:\*|[A-Za-z][A-Za-z0-9+.-]*):\/\//.test(body)) {
            var re = patternRegExp(body);
            if (!re) throw Error('匹配模式无效');
            out[action].push({ re: re, line: body });
          } else {
            out[action].push({ tree: parseExpression(body), line: body });
          }
        } catch (_) { out.invalid.push({ line: i + 1, text: raw }); }
      }
      return out;
    }

    function contextOf(url, title) {
      var ctx = { url: url, title: title || '', host: '', path: '', scheme: '', $category: VTB_GOOGLE.category() };
      try {
        var u = new URL(url);
        ctx.host = u.hostname;
        ctx.path = u.pathname + u.search;
        ctx.scheme = u.protocol.replace(':', '');
      } catch (_) {}
      return ctx;
    }
    var memo = new Map();
    function actionFor(url, title) {
      var key = url + '\u0000' + title;
      var cached = memo.get(key);
      if (cached !== undefined) return cached;
      var ctx = contextOf(url, title), rank = 0, action = '';
      function check(list, act, r) {
        for (var i = 0; i < list.length; i++) {
          var rule = list[i], hit = false;
          if (rule.re) { rule.re.lastIndex = 0; hit = rule.re.test(url); }
          else hit = evalTree(rule.tree, ctx);
          if (hit && r > rank) { rank = r; action = act; }
        }
      }
      check(compiled.block, 'block', 1);
      check(compiled.unblock, 'unblock', 2);
      check(compiled.highlight, 'highlight', 3);
      if (memo.size > 4000) memo.clear();
      memo.set(key, action);
      return action;
    }
    // 命中的屏蔽规则行（用于「解除」时直接删除精确规则，而不是不断加 @ 规则）。
    function matchingBlockLines(url, title) {
      var ctx = contextOf(url, title), out = [];
      for (var i = 0; i < compiled.block.length; i++) {
        var rule = compiled.block[i], hit = false;
        if (rule.re) { rule.re.lastIndex = 0; hit = rule.re.test(url); }
        else hit = evalTree(rule.tree, ctx);
        if (hit && rule.line) out.push(rule.line);
      }
      return out;
    }
    function bestAction(item) {
      var rank = 0, best = '';
      for (var i = 0; i < item.urls.length; i++) {
        var action = actionFor(item.urls[i], item.title);
        var r = action === 'highlight' ? 3 : action === 'unblock' ? 2 : action === 'block' ? 1 : 0;
        if (r > rank) { rank = r; best = action; }
      }
      return best;
    }

    function recompile() {
      compiled = compile(rulesText());
      memo.clear();
      rev++;
      return compiled;
    }

    /* ── 页面应用 ── */
    function enabled() { return lsGet(OFF, '0') !== '1'; }
    function buttonsOn() { return lsGet(BTN_KEY, '0') !== '1'; }
    function tell() { try { document.dispatchEvent(new CustomEvent('__vtb_ubl_change__')); } catch (_) {} }

    function record(el) {
      var rec = recs.get(el);
      if (!rec) {
        rec = { el: el, sig: '', action: '', hidden: false, oldDisplay: '', oldPriority: '', undo: null, btn: null,
          positioned: false, oldPosition: '', oldPositionPriority: '', outlined: false, outlineColor: '',
          oldOutline: '', oldOutlinePriority: '', oldOffset: '', oldOffsetPriority: '' };
        recs.set(el, rec);
      }
      return rec;
    }
    function hide(rec) {
      if (rec.hidden) return;
      rec.oldDisplay = rec.el.style.getPropertyValue('display');
      rec.oldPriority = rec.el.style.getPropertyPriority('display');
      rec.el.style.setProperty('display', 'none', 'important');
      rec.hidden = true;
    }
    function show(rec) {
      if (!rec.hidden) return;
      if (rec.el.style.getPropertyValue('display') === 'none' && rec.el.style.getPropertyPriority('display') === 'important') {
        if (rec.oldDisplay) rec.el.style.setProperty('display', rec.oldDisplay, rec.oldPriority);
        else rec.el.style.removeProperty('display');
      }
      rec.hidden = false;
    }
    function outline(rec, on, color) {
      var want = color || '#6f7bff';
      if (on) {
        if (rec.outlined && rec.outlineColor === want) return;
        if (!rec.outlined) {
          rec.oldOutline = rec.el.style.getPropertyValue('outline');
          rec.oldOutlinePriority = rec.el.style.getPropertyPriority('outline');
          rec.oldOffset = rec.el.style.getPropertyValue('outline-offset');
          rec.oldOffsetPriority = rec.el.style.getPropertyPriority('outline-offset');
          rec.outlined = true;
        }
        rec.el.style.setProperty('outline', '2px solid ' + want, 'important');
        rec.el.style.setProperty('outline-offset', '2px', 'important');
        rec.outlineColor = want;
        return;
      }
      if (!rec.outlined) return;
      rec.outlineColor = '';
      if (rec.el.style.getPropertyPriority('outline') === 'important') {
        if (rec.oldOutline) rec.el.style.setProperty('outline', rec.oldOutline, rec.oldOutlinePriority);
        else rec.el.style.removeProperty('outline');
        if (rec.oldOffset) rec.el.style.setProperty('outline-offset', rec.oldOffset, rec.oldOffsetPriority);
        else rec.el.style.removeProperty('outline-offset');
      }
      rec.outlined = false;
    }
    function hostOf(url) { try { return new URL(url).hostname; } catch (_) { return ''; } }
    function addRule(line) {
      var text = rulesText(), list = text ? text.split('\n') : [];
      if (list.indexOf(line) !== -1) return false;
      list.push(line);
      applyRules(list.join('\n'));
      return true;
    }
    function ensurePositioned(rec) {
      if (rec.positioned) return;
      var cs = null;
      try { cs = getComputedStyle(rec.el).position; } catch (_) {}
      if (!cs || cs === 'static') {
        rec.oldPosition = rec.el.style.getPropertyValue('position');
        rec.oldPositionPriority = rec.el.style.getPropertyPriority('position');
        rec.el.style.setProperty('position', 'relative');
        rec.positioned = true;
      }
    }
    function releasePosition(rec) {
      if (!rec.positioned) return;
      if (rec.el.style.getPropertyValue('position') === 'relative') {
        if (rec.oldPosition) rec.el.style.setProperty('position', rec.oldPosition, rec.oldPositionPriority);
        else rec.el.style.removeProperty('position');
      }
      rec.positioned = false;
    }
    // 预览模式下，被屏蔽条目右上角直接给一个「解除」按钮，不再插入提示条。
    function setUndo(rec, item) {
      if (rec.undo || !item.urls.length) return;
      var host = hostOf(item.urls[0]);
      if (!host) return;
      ensurePositioned(rec);
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = '解除';
      b.title = '解除 ' + host + ' 的屏蔽';
      b.setAttribute('data-vtb-ubl-undo', '');
      b.style.cssText = 'position:absolute;top:6px;right:6px;z-index:61;padding:3px 10px;border-radius:999px;' +
        'border:1px solid rgba(240,138,75,.55);background:rgba(255,249,242,.96);color:#8a4a17;' +
        'font:11px/1.4 -apple-system,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif;cursor:pointer;' +
        'box-shadow:0 1px 4px rgba(0,0,0,.18);';
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var exact = matchingBlockLines(item.urls[0], item.title).filter(function (line) {
          return line === '*://*.' + host + '/*' || line === '*://' + host + '/*';
        });
        if (exact.length) {
          var keep = ruleLines().filter(function (line) { return exact.indexOf(line) === -1; });
          applyRules(keep.join('\n'));
          vtbToastLocal('已解除 ' + host + '，屏蔽规则已删除');
        } else if (addRule('@*://' + host + '/*')) {
          vtbToastLocal('已解除 ' + host + '，规则已加入「解除屏蔽」');
        }
      });
      rec.el.appendChild(b);
      rec.undo = b;
    }
    function clearUndo(rec) {
      if (rec.undo && rec.undo.parentNode) rec.undo.parentNode.removeChild(rec.undo);
      rec.undo = null;
      if (!rec.btn) releasePosition(rec);
    }
    function vtbToastLocal(msg) {
      try { document.dispatchEvent(new CustomEvent('__vtb_ubl_toast__', { detail: String(msg) })); } catch (_) {}
    }
    function setButton(rec, item) {
      if (rec.btn || !item.urls.length) return;
      var host = hostOf(item.urls[0]);
      if (!host) return;
      ensurePositioned(rec);
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = '⊘';
      b.title = '屏蔽 ' + host;
      b.setAttribute('data-vtb-ubl-block', '');
      b.style.cssText = 'position:absolute;top:2px;right:2px;z-index:60;width:20px;height:20px;padding:0;border:1px solid rgba(120,120,120,.45);border-radius:6px;background:rgba(250,250,250,.92);color:#555;font:12px/1 sans-serif;cursor:pointer;opacity:0;transition:opacity .15s;';
      function showBtn() { b.style.opacity = '1'; }
      function hideBtn() { b.style.opacity = '0'; }
      rec.el.addEventListener('mouseenter', showBtn);
      rec.el.addEventListener('mouseleave', hideBtn);
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (addRule('*://*.' + host + '/*')) vtbToastLocal('已屏蔽 ' + host);
      });
      rec.el.appendChild(b);
      rec.btn = b;
    }
    function clearButton(rec) {
      if (rec.btn && rec.btn.parentNode) rec.btn.parentNode.removeChild(rec.btn);
      rec.btn = null;
      if (!rec.undo) releasePosition(rec);
    }

    function applyAction(rec, action, item) {
      var images = VTB_GOOGLE.category() === 'images';
      if (action === 'block') {
        if (preview) {
          // 预览：条目带琥珀描边回来，右上角直接给「解除」，不在页面上另占一行。
          show(rec);
          outline(rec, true, '#f08a4b');
          clearButton(rec);
          if (!images) setUndo(rec, item);
        } else {
          // 平时彻底隐藏：不留下任何「已屏蔽」提示条，需要时用预览开关再看。
          hide(rec);
          outline(rec, false);
          clearButton(rec);
          clearUndo(rec);
        }
      } else {
        show(rec);
        clearUndo(rec);
        outline(rec, action === 'highlight');
        if (buttonsOn()) setButton(rec, item);
        else clearButton(rec);
      }
      rec.action = action;
    }

    function scan() {
      scheduled = 0;
      if (applying) return;
      applying = true;
      try {
        var rootEl = VTB_GOOGLE.root();
        var on = enabled() && rootEl;
        var items = on ? VTB_GOOGLE.results(rootEl) : [];
        var seen = new Set(), blocked = 0, highlighted = 0;
        for (var i = 0; i < items.length; i++) {
          var item = items[i];
          if (!item.el || seen.has(item.el)) continue;
          seen.add(item.el);
          var rec = record(item.el);
          var action = on ? bestAction(item) : '';
          var sig = (on ? '1' : '0') + '|' + (preview ? 'p' : '-') + '|' + rev + '|' + action + '|' + item.urls.join(' ') + '|' + item.title;
          if (rec.sig !== sig) {
            rec.sig = sig;
            applyAction(rec, action, item);
          } else if (rec.action === 'block' && preview && !rec.undo && VTB_GOOGLE.category() !== 'images') {
            setUndo(rec, item);
          } else if (rec.action !== 'block' && buttonsOn() && !rec.btn) {
            setButton(rec, item);
          }
          if (rec.action === 'block') blocked++;
          else if (rec.action === 'highlight') highlighted++;
        }
        recs.forEach(function (rec, el) {
          if (!on || !el.isConnected || !seen.has(el)) {
            show(rec);
            outline(rec, false);
            clearUndo(rec);
            clearButton(rec);
            recs.delete(el);
          }
        });
        hits.blocked = blocked;
        hits.highlighted = highlighted;
      } finally {
        applying = false;
      }
      tell();
    }
    function schedule() { if (!scheduled && !applying) scheduled = NATIVE.setTimeout(scan, 150); }

    function applyRules(text) {
      var next = [], seen = {}, list = String(text || '').split(/\r?\n/);
      for (var i = 0; i < list.length; i++) {
        var line = list[i].trim();
        if (!line || seen[line] || line.length > UBL.MAX_LINE) continue;
        seen[line] = 1;
        next.push(line);
      }
      var current = ruleLines(), currentSet = new Set(current), nextSet = new Set(next);
      var log = readLog(), ops = log.operations.slice(), actor = deviceActor(), clock = Math.max(0, log.floor), now = Date.now();
      for (var o = 0; o < ops.length; o++) clock = Math.max(clock, ops[o].clock);
      var removed = 0, added = 0;
      // 批量追加：一次性排序，导入上千条订阅规则时也不会逐条重排。每条操作都带时间，供合并与清理使用。
      current.forEach(function (line) { if (!nextSet.has(line)) { ops.push({ actor: actor, clock: ++clock, kind: 'remove', line: line, at: now }); removed++; } });
      next.forEach(function (line) { if (!currentSet.has(line)) { ops.push({ actor: actor, clock: ++clock, kind: 'add', line: line, at: now }); added++; } });
      if (added || removed) writeLog(ops);
      recompile();
      scan();
      scheduleCloudSync(1500);
      return { added: added, removed: removed, invalid: compiled.invalid.length };
    }

    /* ── Google Drive：规则备份（与影片黑名单同一文件夹、不同快照类型）── */
    var cloud = { state: 'idle', text: '未连接 Google；规则保存在本地', busy: false, last: 0 };
    function cloudStatus(text, state) {
      cloud.text = text;
      if (state) cloud.state = state;
      tell();
    }
    function sha256hex(text) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
        return Array.from(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      });
    }
    function send(command) {
      if (!PRIVATE_SYNC.send) return Promise.reject(Error('云端连接未就绪'));
      return PRIVATE_SYNC.send(command);
    }

    async function syncCloud() {
      if (cloud.busy) return cloud;
      if (!enabled()) { cloudStatus('搜索屏蔽已关闭，未同步规则', 'off'); return cloud; }
      cloud.busy = true;
      cloud.dropped = 0;
      cloudStatus('正在同步规则…', 'syncing');
      try {
        await PRIVATE_SYNC.ensureSession(30000);
        var files = await send({ action: 'rulesList' });
        if (!Array.isArray(files)) throw Error('云端列表无效');
        if (files.length > 400) throw Error('云端规则快照过多（' + files.length + '），请先整理 Drive 备份');
        var logs = [], digests = {}, cloudAt = 0;
        for (var i = 0; i < files.length; i++) {
          var file = files[i];
          if (!file || typeof file.id !== 'string' || !file.appProperties || !/^[a-f0-9]{64}$/.test(file.appProperties.vtbDigest || '')) throw Error('云端规则信息无效');
          var digest = file.appProperties.vtbDigest;
          cloudAt = Math.max(cloudAt, Date.parse(file.modifiedTime || '') || 0);
          if (digests[digest]) continue;
          var doc = await send({ action: 'rulesRead', id: file.id });
          if (!doc || doc.schema !== SCHEMA || !Array.isArray(doc.operations)) throw Error('云端规则备份无效');
          var ops = UBL.merge(doc.operations);
          var canon = { schema: SCHEMA, operations: ops };
          var check = await sha256hex(JSON.stringify(canon));
          if (check !== digest) throw Error('云端规则校验失败');
          digests[digest] = 1;
          logs.push(ops);
        }
        var remote = UBL.merge.apply(null, [[]].concat(logs));
        var local = readLog();
        var state = readSyncState();
        var now = Date.now();
        // 本机超过 7 天没同步、且云端比本机新：直接以云端为准，避免已被清理的解除记录把规则带回来。
        var stale = state.at > 0 && now - state.at > GRACE && cloudAt > state.at;
        var merged, dropped = 0;
        if (stale) {
          merged = UBL.compact(remote);
          var known = new Set(remote.map(function (op) { return op.actor + ':' + op.clock; }));
          var lost = UBL.compact(local.operations).filter(function (op) { return !known.has(op.actor + ':' + op.clock); });
          dropped = lost.length;
          // 放弃的改动留一份本地副本，万一需要找回。
          if (lost.length) gmSet(DROPPED_KEY, { at: now, operations: lost.slice(-500) });
        } else {
          merged = UBL.compact(UBL.merge(local.operations, remote));
        }
        // 云端只保留 7 天内的解除记录。
        var snapshot = { schema: SCHEMA, operations: UBL.stamp(UBL.prune(merged, now - GRACE), backfillBase()) };
        var snapshotDigest = await sha256hex(JSON.stringify(snapshot));
        var created = null;
        if (!digests[snapshotDigest]) created = await send({ action: 'rulesCreate', snapshot: snapshot, digest: snapshotDigest });
        // 旧快照可能还留着已过期的解除记录，同步成功后只保留最新一份，否则它们会被重新合并回来。
        for (var k = 0; k < files.length; k++) {
          var stale_file = files[k];
          if (created && stale_file.id === created.id) continue;
          if (stale_file.appProperties.vtbDigest === snapshotDigest) continue;
          try { await send({ action: 'rulesDelete', id: stale_file.id }); } catch (_) {}
        }
        // 解除记录已进入云端，本地不再保留；时钟由 floor 继续往上走。
        writeLog(UBL.prune(snapshot.operations, now, true));
        writeSyncState({ at: now, cloudAt: Math.max(cloudAt, now) });
        recompile();
        scan();
        cloud.last = now;
        cloud.dropped = dropped;
        var kept = UBL.materialize(readLog().operations).length;
        cloudStatus('规则已同步（' + kept + ' 条）' +
          (dropped ? '；本机长期未同步，已按云端为准，放弃 ' + dropped + ' 条未上传改动' : ''), 'synced');
      } catch (e) {
        cloudStatus('同步暂停：' + ((e && e.message) || '请重试'), 'error');
      } finally {
        cloud.busy = false;
        try { PRIVATE_SYNC.releaseSession(); } catch (_) {}
        tell();
      }
      return cloud;
    }
    var syncTimer = null;
    function linked() { return gmGet('vtb_drive_linked_v1', false) === true; }
    function scheduleCloudSync(delay) {
      if (!PRIVATE_SYNC.send || !linked()) return;
      if (syncTimer) win.clearTimeout(syncTimer);
      syncTimer = win.setTimeout(function () { syncTimer = null; syncCloud(); }, delay == null ? 2500 : delay);
    }
    function initUbl() {
      try { migrateLog(); } catch (_) {}
      recompile();
      scan();
      if (typeof MutationObserver !== 'undefined') {
        var observer = new MutationObserver(function () { if (!applying) schedule(); });
        try { observer.observe(document.body || document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] }); } catch (_) {}
      }
      win.addEventListener('popstate', function () { recompile(); scan(); });
      win.addEventListener('storage', function (ev) { if (!ev.key || ev.key === OFF || ev.key === BTN_KEY) scan(); });
      try {
        if (typeof GM_addValueChangeListener === 'function') {
          GM_addValueChangeListener(LOG_KEY, function (_k, _old, value, remote) {
            if (!remote) return;
            recompile();
            scan();
            tell();
          });
        }
      } catch (_) {}
      document.addEventListener('__vtb_ubl_cfg__', function () {
        if (!enabled()) preview = false; // 关闭屏蔽后不再保留预览状态
        recompile();
        scan();
        tell();
      });
      PRIVATE_SYNC.onReady = function () { gmSet('vtb_drive_linked_v1', true); scheduleCloudSync(300); };
      win.addEventListener('vtb-google-bridge-status', function (ev) {
        try {
          var d = JSON.parse(ev.detail);
          if (d.status === 'opened') cloudStatus('请在 Google 页面选择账号并授权', 'opening');
          else if (d.status === 'silent') cloudStatus('正在向 Google 静默续期…', 'syncing');
          else if (d.status === 'connected' || d.status === 'created' || d.status === 'existing') cloudStatus('Google 已连接，正在同步规则…', 'syncing');
          else if (d.status === 'error') cloudStatus('操作未完成：' + String(d.reason || '请重试'), 'error');
          else if (d.status === 'cancelled') cloudStatus('已断开本次连接；本地规则保留', 'off');
        } catch (_) {}
      });
    }

    VTB_UBL = {
      enabled: enabled,
      rulesText: rulesText,
      lineCount: function () { return ruleLines().length; },
      // 还没上传到云端的解除记录条数（上传成功后会被清理）。
      backfilledCount: function () { return backfilled; },
      preview: function () { return preview; },
      setPreview: function (value) { preview = !!value; recompile(); scan(); tell(); },
      pendingRemovals: function () {
        var ops = readLog().operations, n = 0;
        for (var i = 0; i < ops.length; i++) if (ops[i].kind === 'remove') n++;
        return n;
      },
      invalidCount: function () { return compiled.invalid.length; },
      applyRules: applyRules,
      addRule: addRule,
      hits: function () { return { blocked: hits.blocked, highlighted: hits.highlighted }; },
      scan: scan,
      syncCloud: syncCloud,
      cloud: function () { return { state: cloud.state, text: cloud.text, busy: cloud.busy, last: cloud.last }; },
      categories: VTB_GOOGLE.category
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initUbl);
    else initUbl();
  })();

  /* ═══════════ 模块K：Google 搜索结果无限翻页 ═══════════ */
  var VTB_GPAGER = null;
  (function () {
    var isTop = false;
    try { isTop = win.top === win; } catch (_) {}
    if (!isTop || !VTB_GOOGLE.active) return;

    var OFF = 'vtb_g_pager_off';
    var container = null, marker = null, notice = null, action = null, next = null;
    var phase = '正在识别搜索结果…';
    var busy = false, ended = false, paused = false, pages = 0, generation = 0, chain = 0;
    var requested = new Set(), seenPool = {}, aborter = null, observer = null, checkTimer = null, startStamp = '';

    function on() { return lsGet(OFF, '0') !== '1'; }
    function changed() { try { document.dispatchEvent(new CustomEvent('__vtb_gpager_change__')); } catch (_) {} }
    function status() { return phase; }
    function update(text, canContinue) {
      phase = text;
      if (notice) notice.textContent = text;
      if (action) { action.hidden = !canContinue; action.textContent = paused ? '继续加载' : '重试加载'; }
      changed();
    }
    function screenStamp() {
      var u = new URL(location.href);
      return u.pathname + '?' + u.search;
    }
    function nearEnd() {
      if (!marker || !marker.isConnected) return false;
      var r = marker.getBoundingClientRect();
      return r.top <= (win.innerHeight || document.documentElement.clientHeight || 0) + 1200 && r.bottom >= -400;
    }
    function queueCheck() {
      if (checkTimer) return;
      checkTimer = NATIVE.setTimeout(function () {
        checkTimer = null;
        if (on() && !busy && !ended && !paused && nearEnd()) load(false);
      }, 250);
    }

    async function load(manual) {
      if (!on() || busy || ended || !next || !container || !container.isConnected) return;
      if (paused && !manual) return;
      if (manual) { paused = false; chain = 0; }
      if (requested.has(next)) { ended = true; update('没有更多页面了', false); return; }
      if (pages >= 40) { paused = true; update('已连续加载 40 页，点击继续', true); return; }
      var target = next, myGen = generation;
      busy = true;
      update('正在加载下一页…', false);
      aborter = typeof AbortController === 'function' ? new AbortController() : null;
      var controller = aborter;
      var timer = NATIVE.setTimeout(function () { if (controller) controller.abort(); }, 20000);
      try {
        if (!NATIVE.fetch) throw new Error('浏览器不支持页面请求');
        var opt = { credentials: 'same-origin' };
        if (controller) opt.signal = controller.signal;
        var response = await Reflect.apply(NATIVE.fetch, win, [target, opt]);
        if (!response.ok) throw new Error('请求失败（HTTP ' + response.status + '）');
        var finalUrl = new URL(response.url || target, target);
        if (finalUrl.hostname !== location.hostname || /\/sorry\//.test(finalUrl.pathname)) throw new Error('Google 要求验证，请完成验证后重试');
        var type = response.headers && response.headers.get && response.headers.get('content-type');
        if (type && !/text\/html|application\/xhtml\+xml/i.test(type)) throw new Error('返回内容不是网页');
        var html = await response.text();
        if (generation !== myGen || !on()) return;
        var parsed = new DOMParser().parseFromString(html, 'text/html');
        var from = VTB_GOOGLE.root(parsed);
        if (!from) throw new Error('未识别到下一页结果，可能遇到网站验证或页面结构变化');
        var added = VTB_GOOGLE.importChildren(from, container, finalUrl.href, seenPool);
        var following = VTB_GOOGLE.nextLink(parsed, finalUrl.href);
        requested.add(target);
        startStamp = screenStamp();
        next = following;
        pages++;
        if (!added && !following) throw new Error('没有取到新的结果');
        if (!next || requested.has(next) || next === target) {
          ended = true;
          update('已加载到最后一页', false);
        } else {
          chain++;
          if (chain >= 5 && nearEnd()) { paused = true; update('已连续加载 5 页，点击继续', true); }
          else update('已追加 ' + added + ' 条结果，继续向下滚动', false);
        }
      } catch (err) {
        if (generation === myGen && on()) {
          paused = true;
          update('加载未完成：' + ((err && err.name === 'AbortError') ? '请求超时' : ((err && err.message) || '请检查网络')), true);
        }
      } finally {
        NATIVE.clearTimeout(timer);
        if (generation === myGen) {
          busy = false;
          aborter = null;
          changed();
          if (!paused && !ended) queueCheck();
        }
      }
    }

    function createMarker() {
      marker = document.createElement('div');
      marker.setAttribute('data-vtb-gpager-marker', '');
      marker.style.cssText = 'clear:both;display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;padding:14px 8px;font:13px/1.5 -apple-system,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif;color:#8a8f98;text-align:center;';
      notice = document.createElement('span');
      action = document.createElement('button');
      action.type = 'button';
      action.style.cssText = 'padding:5px 12px;border:1px solid rgba(120,150,220,.45);border-radius:8px;background:rgba(90,130,220,.12);color:inherit;font:12px sans-serif;cursor:pointer;';
      action.hidden = true;
      action.addEventListener('click', function () { load(true); });
      marker.appendChild(notice);
      marker.appendChild(action);
      if (container.parentNode) container.parentNode.insertBefore(marker, container.nextSibling);
    }

    // 中断进行中的请求并复位计数器（三处共用，避免三份同样的重置代码）。
    function halt() {
      generation++;
      if (aborter) aborter.abort();
      aborter = null;
      busy = false;
      paused = false;
      chain = 0;
    }

    function resetForNewScreen() {
      halt();
      ended = false;
      pages = 0;
      requested = new Set();
      seenPool = {};
      container = null;
      if (marker && marker.parentNode) marker.parentNode.removeChild(marker);
      marker = null;
      notice = null;
      action = null;
    }

    function collectSeen() {
      if (!container) return;
      VTB_GOOGLE.results(container).forEach(function (item) {
        item.urls.forEach(function (u) { seenPool[u] = 1; });
      });
    }

    function init() {
      resetForNewScreen();
      container = VTB_GOOGLE.root();
      if (!container) { update('未识别到搜索结果，可使用页面底部原分页', false); return; }
      collectSeen();
      startStamp = screenStamp();
      requested.add(location.href.split('#')[0]);
      next = VTB_GOOGLE.nextLink(document, location.href);
      if (!next) ended = true;
      createMarker();
      if (typeof IntersectionObserver === 'function') {
        observer = new IntersectionObserver(function (entries) {
          if (entries.some(function (e) { return e.isIntersecting; })) queueCheck();
        }, { rootMargin: '1200px 0px' });
        observer.observe(marker);
      }
      win.addEventListener('scroll', queueCheck, { passive: true });
      win.addEventListener('resize', queueCheck, { passive: true });
      win.addEventListener('scroll', function () { if (!nearEnd() && !paused) chain = 0; }, { passive: true });
      if (!ended) update('无限翻页已开启，接近结果底部时加载下一页', false);
      else update('没有可加载的下一页', false);
      queueCheck();
    }

    function cfg() {
      halt();
      if (marker) { marker.hidden = !on(); marker.style.display = on() ? 'flex' : 'none'; }
      if (!on()) update('已暂停无限翻页，已加载内容保留', false);
      else if (ended) update('已加载到最后一页', false);
      else { update('无限翻页已开启，接近结果底部时加载下一页', false); queueCheck(); }
    }

    // Google 可能在不刷新页面的情况下切换结果（筛选、相关搜索）：检测到变化后重新接管。
    function watchScreen() {
      NATIVE.setInterval(function () {
        if (!on()) return;
        var stamp = screenStamp();
        if (stamp === startStamp) return;
        var current = VTB_GOOGLE.root();
        if (!current) return;
        startStamp = stamp;
        halt();
        ended = false;
        pages = 0;
        requested = new Set([location.href.split('#')[0]]);
        container = current;
        seenPool = {};
        collectSeen();
        next = VTB_GOOGLE.nextLink(document, location.href);
        if (!next) ended = true;
        if (!marker || !marker.isConnected) createMarker();
        if (!ended) update('已切换搜索结果，继续加载新页面', false);
        else update('没有可加载的下一页', false);
        queueCheck();
      }, 1200);
    }

    VTB_GPAGER = {
      supported: true,
      status: status,
      load: function () { load(true); },
      canLoad: function () { return !!(on() && container && container.isConnected && next && !busy && !ended); },
      configure: cfg
    };
    document.addEventListener('__vtb_gpager_cfg__', cfg);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { init(); watchScreen(); });
    else { init(); watchScreen(); }
  })();

  /* ═══════════ 模块L：云端连接（一次授权，整个浏览器复用）═══════════ */
  var VTB_CLOUD = null;
  (function () {
    var isTop = false;
    try { isTop = win.top === win; } catch (_) {}
    if (!isTop) return;

    var STATE_KEY = 'vtb_drive_state_v1', LINKED_KEY = 'vtb_drive_linked_v1';

    function state() {
      var s = gmGet(STATE_KEY, null);
      if (!s || typeof s !== 'object') return null;
      var expires = Number(s.expires);
      return Number.isFinite(expires) ? { expires: expires, at: Number(s.at) || 0 } : null;
    }
    function linked() { return gmGet(LINKED_KEY, false) === true; }
    function connected() { var s = state(); return !!(s && s.expires > Date.now()); }
    function clockOf(ts) {
      try { return new Date(ts).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }); }
      catch (_) { return ''; }
    }
    function text() {
      var s = state();
      if (s && s.expires > Date.now()) {
        return s.expires - Date.now() > 180000
          ? '已连接 Google（本浏览器共用）· 有效至 ' + clockOf(s.expires)
          : '已连接 Google · 即将过期，同步时会自动续期';
      }
      if (linked()) return '上次授权已过期；同步时会先自动向 Google 续期，通常不用再点连接';
      return '未连接 Google；数据保存在本地';
    }
    function changed() { try { document.dispatchEvent(new CustomEvent('__vtb_cloud_change__')); } catch (_) {} }
    function connect(silent) {
      try {
        win.dispatchEvent(new CustomEvent(silent ? 'vtb-google-bridge-silent' : 'vtb-google-bridge-connect'));
        return true;
      } catch (_) { return false; }
    }
    function disconnect() {
      try { win.dispatchEvent(new CustomEvent('vtb-google-bridge-cancel')); } catch (_) {}
    }
    function ensure(timeout) {
      if (!PRIVATE_SYNC || typeof PRIVATE_SYNC.ensureSession !== 'function') {
        return Promise.reject(Error('云端连接不可用'));
      }
      return PRIVATE_SYNC.ensureSession(timeout);
    }

    win.addEventListener('vtb-google-bridge-status', function (ev) {
      try {
        var d = JSON.parse(ev.detail);
        if (d.status === 'connected' || d.status === 'cancelled' || d.status === 'error') changed();
      } catch (_) {}
    });

    VTB_CLOUD = {
      available: true,
      connected: connected,
      linked: linked,
      text: text,
      expires: function () { var s = state(); return s ? s.expires : 0; },
      connect: connect,
      disconnect: disconnect,
      ensure: ensure
    };
  })();

  /* ═══════════ 模块M：YouTube 影院模式 → 网页全屏（顶栏藏起来，鼠标靠上才出现）═══════════ */
  var VTB_WEBFS = null;
  (function () {
    var top = false;
    try { top = win.top === win; } catch (_) {}
    if (!isYouTube || !top) return;

    var OFF = 'vtb_yt_webfs_off';
    var active = false, suppressed = false, barTimer = null, box = null, belowBox = null, painted = [];
    // 尺寸全部交给 CSS（见下面的 CSS）：播放器正好一屏、简介和评论排在它下面。
    // JS 只负责确认播放器外层容器回到了正常文档流；尺寸不再逐个写内联样式，
    // 免得和 YouTube 自己（尤其新版的 full-bleed 布局）互相打架。
    var BOX_PROPS = { position: 'relative', 'border-radius': '0', 'z-index': '0' };
    var PLAYER_CHAIN =
      'html.vtb-webfs ytd-watch-flexy #player-container-outer,' +
      'html.vtb-webfs ytd-watch-flexy #player-theater-container,' +
      'html.vtb-webfs ytd-watch-flexy #player-container-inner,' +
      'html.vtb-webfs ytd-watch-flexy #player,' +
      'html.vtb-webfs ytd-watch-flexy ytd-player';
    var CSS =
      // 页面自己能滚：新 UI 把滚动放在 ytd-app 上，这里让 html 也能滚。
      'html.vtb-webfs{overflow-x:hidden!important;overflow-y:auto!important;}' +
      // 顶栏默认藏起来，鼠标靠上才滑出。
      'html.vtb-webfs #masthead-container{position:fixed!important;top:0!important;left:0!important;right:0!important;' +
        'width:auto!important;z-index:2147482400!important;opacity:0!important;pointer-events:none!important;' +
        'transition:opacity .16s ease!important;}' +
      'html.vtb-webfs.vtb-bar #masthead-container{opacity:1!important;pointer-events:auto!important;}' +
      'html.vtb-webfs ytd-masthead{background:#0f0f0f!important;}' +
      'html.vtb-webfs #page-manager{margin-top:0!important;}' +
      // 播放器整条容器链统一成「宽度铺满、高度正好一屏」，并且留在正常文档流里。
      PLAYER_CHAIN + '{height:100vh!important;min-height:0!important;max-height:100vh!important;' +
        'width:100%!important;max-width:none!important;margin:0!important;' +
        'position:relative!important;top:auto!important;left:auto!important;right:auto!important;bottom:auto!important;}' +
      // 新版 full-bleed 的外层容器自己不占固定高度，交给里面那一屏播放器撑开。
      'html.vtb-webfs ytd-watch-flexy #full-bleed-container{height:auto!important;min-height:100vh!important;' +
        'max-height:none!important;position:relative!important;}' +
      'html.vtb-webfs ytd-watch-flexy #movie_player{position:absolute!important;top:0!important;left:0!important;' +
        'width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;border-radius:0!important;}' +
      // 简介/评论改成纵向排列：排在播放器下面，不再被叠在画面上。
      'html.vtb-webfs ytd-watch-flexy #single-column-container,' +
      'html.vtb-webfs ytd-watch-flexy #columns,' +
      'html.vtb-webfs ytd-watch-flexy #primary,' +
      'html.vtb-webfs ytd-watch-flexy #primary-inner{display:flex!important;flex-direction:column!important;' +
        'align-items:stretch!important;width:100%!important;max-width:100%!important;' +
        'height:auto!important;min-height:0!important;}' +
      'html.vtb-webfs ytd-watch-flexy #below{position:static!important;top:auto!important;left:auto!important;' +
        'right:auto!important;bottom:auto!important;transform:none!important;float:none!important;' +
        'display:block!important;width:100%!important;max-width:1400px!important;height:auto!important;' +
        'max-height:none!important;overflow:visible!important;z-index:auto!important;background:none!important;' +
        'margin:16px auto 32px!important;padding:0 24px!important;box-sizing:border-box!important;}' +
      'html.vtb-webfs ytd-watch-flexy #secondary,' +
      'html.vtb-webfs ytd-watch-flexy #chat,' +
      'html.vtb-webfs ytd-watch-flexy #chat-container,' +
      'html.vtb-webfs ytd-watch-flexy #related{display:none!important;}' +
      // 新 UI 里在播放器上滚动到底会冒出推荐视频网格，网页全屏里关掉它。
      'html.vtb-webfs .ytp-fullscreen-grid{display:none!important;}';

    function on() { return lsGet(OFF, '0') !== '1'; }
    function flexy() { try { return document.querySelector('ytd-watch-flexy'); } catch (_) { return null; } }
    function theaterOn() { var f = flexy(); return !!(f && f.hasAttribute('theater')); }
    function nativeFs() {
      try { return !!(document.fullscreenElement || document.webkitFullscreenElement); } catch (_) { return false; }
    }
    function ensureStyle() {
      try {
        if (document.getElementById('vtb-webfs-css')) return;
        var st = document.createElement('style');
        st.id = 'vtb-webfs-css';
        st.className = 'stylus';
        st.textContent = CSS;
        (document.head || document.documentElement).appendChild(st);
      } catch (_) {}
    }
    // 播放器在普通模式和影院模式下的外层容器不一定相同，按当前结构找最外层那个。
    function playerBox() {
      var m = document.getElementById('movie_player');
      if (!m) return null;
      var chain = ['#player-container-outer', '#player-theater-container', '#player-full-bleed-container', '#player-container'];
      for (var i = 0; i < chain.length; i++) {
        var el = null;
        try { el = m.closest(chain[i]); } catch (_) { el = null; }
        if (el) return el;
      }
      return m.parentElement || m;
    }
    function setProps(el, props) {
      if (!el || !el.style || !el.style.setProperty) return;
      for (var k in props) if (Object.prototype.hasOwnProperty.call(props, k)) el.style.setProperty(k, props[k], 'important');
    }
    function unpaintAll() {
      for (var i = 0; i < painted.length; i++) {
        var rec = painted[i];
        try {
          for (var k in rec.props) if (Object.prototype.hasOwnProperty.call(rec.props, k)) rec.el.style.removeProperty(k);
        } catch (_) {}
      }
      painted = [];
      if (belowBox) {
        try { belowBox.style.removeProperty('margin-top'); } catch (_) {}
        belowBox = null;
      }
    }
    // 兜底：万一 YouTube 还是把简介（#below）叠在画面上，就按实测位置把它推到播放器下面。
    // 正常情况下 CSS 已经把它放回文档流，这里量出来是正的间距，什么都不做。
    function syncBelow() {
      try {
        var f = flexy();
        var below = f && f.querySelector('#below');
        if (!below || !box || !box.getBoundingClientRect) return;
        var pr = box.getBoundingClientRect(), br = below.getBoundingClientRect();
        if (!pr.height || !br.height) return; // jsdom 量不到尺寸，直接跳过
        var gap = br.top - pr.bottom;         // 小于 0 表示被叠在播放器上了
        var cur = parseFloat(below.style.marginTop) || 0;
        if (gap < -2) below.style.setProperty('margin-top', Math.round(cur - gap + 8) + 'px', 'important');
        else if (cur > 0 && gap > 40) below.style.removeProperty('margin-top');
        belowBox = below;
      } catch (_) {}
    }
    // 每 400 毫秒复查一次：YouTube 换了容器就重新记录，简介被叠回去就再推下来。
    function paintPlayer() {
      var found = playerBox();
      if (!found) return;
      if (found !== box) { unpaintAll(); box = found; }
      setProps(box, BOX_PROPS);
      painted = [{ el: box, props: BOX_PROPS }];
      syncBelow();
    }
    function setBar(show) {
      if (barTimer) { NATIVE.clearTimeout(barTimer); barTimer = null; }
      try { document.documentElement.classList.toggle('vtb-bar', !!(active && show)); } catch (_) {}
    }
    function apply() {
      var want = !!(on() && !suppressed && location.pathname === '/watch' && theaterOn() && !nativeFs());
      if (want === active) {
        if (active) paintPlayer();
        return;
      }
      active = want;
      var de = document.documentElement;
      if (active) {
        ensureStyle();
        try { de.classList.add('vtb-webfs'); } catch (_) {}
        paintPlayer();
        // 让 YouTube 按新尺寸重算画面，否则偶尔会留一块黑边。
        try {
          win.dispatchEvent(new Event('resize'));
          NATIVE.setTimeout(function () { try { win.dispatchEvent(new Event('resize')); } catch (_) {} }, 300);
        } catch (_) {}
      } else {
        unpaintAll();
        box = null;
        try { de.classList.remove('vtb-webfs', 'vtb-bar'); } catch (_) {}
        if (barTimer) { NATIVE.clearTimeout(barTimer); barTimer = null; }
      }
    }
    function cfg() { suppressed = false; apply(); }

    try {
      document.addEventListener('mousemove', function (e) {
        if (!active) return;
        var y = Number(e.clientY) || 0;
        var mh = document.getElementById('masthead-container');
        var inside = !!(mh && e.target && mh.contains && mh.contains(e.target));
        if (inside || y <= 8) setBar(true);
        else if (y > 64) setBar(false);
      }, true);
      document.addEventListener('mouseleave', function () { if (active) setBar(false); });
      document.addEventListener('keydown', function (e) {
        if (!active || !e || e.key !== 'Escape') return;
        // 再点一次影院模式即可重新进入网页全屏。
        suppressed = true;
        apply();
      }, true);
      win.addEventListener('yt-navigate-finish', apply);
      win.addEventListener('resize', function () { if (active) paintPlayer(); });
    } catch (_) {}

    try {
      NATIVE.setInterval(function () {
        if (!theaterOn()) suppressed = false;
        apply();
      }, 400);
    } catch (_) {}

    document.addEventListener('__vtb_webfs_cfg__', cfg);
    VTB_WEBFS = {
      supported: true,
      on: on,
      active: function () { return active; },
      apply: apply,
      status: function () { return !on() ? '已关闭：影院模式保持 YouTube 默认布局' : (active ? '网页全屏中（顶栏靠上才出现）' : '影院模式下铺满浏览器窗口'); }
    };
  })();

  /* ═══════════ 模块Q：共青春影院播放页 → 网页全屏（顶栏藏起来，可下滑看简介）═══════════ */
  var VTB_GQCFS = null;
  (function () {
    var top = false;
    try { top = win.top === win; } catch (_) {}
    if (!top) return;
    var host = '';
    try { host = String(location.hostname || '').toLowerCase(); } catch (_) {}
    if (!/^(?:www\.)?gqc2\.top$/.test(host)) return;

    var OFF = 'vtb_gqc_webfs_off', ZOOM_OFF = 'vtb_gqc_zoom_off', CSS_ID = 'vtb-gqcfs-css', HINT_ID = 'vtb-gqcfs-hint';
    var KEY_BOX = 'vtb_gqc_box_sel', KEY_BAR = 'vtb_gqc_bar_sel';
    var PLAY = /^\/bofang\/\d+-\d+-\d+\.html$/i;
    var active = false, suppressed = false, boxEl = null, barEl = null;
    var painted = [], margins = null, recalcAt = 0, pickKind = '', greeted = false, settled = false;
    // CSS 变量(--vtb-ml/--vtb-my)当前替我们挪了多少像素，量位置时要加回去
    var cssApplied = { left: 0, top: 0 };
    var cssZoom = 1, forceInline = false, activateAt = 0, selfChecked = false;
    var zoomedEl = null, zoomScale = 1;

    // 播放器外面那个筐：常见模板写法先猜一遍；猜不到就退回「页面里最大的 iframe / video」。
    var BOX_SELECTORS = [
      // 共青春影院（vfed 模板）：播放器是靠 padding-top:70.25% 撑高的 .fed-play-player，
      // 真正的画面在 <iframe id="fed-play-iframe"> 里。这两个名字最稳，先按它们找。
      '.fed-play-player', '#fed-play-iframe',
      '#playleft', '.stui-player__video', '.myui-player__video', '.embed-responsive',
      '.play-content', '.player-content', '.player-box', '.play-box', '.video-player',
      '.dplayer', '.mx-player', '.ff-player', '.art-video-player', '.player-wrap',
      '#player', '.player', '#video', '.video', 'video', 'iframe'
    ];
    var BAR_SELECTORS = [
      '.fed-head-info', '#fed-head-info',
      'header', '#header', '.header', '.stui-header__top', '.myui-header__top',
      '.mx-header', '.nav-bar', '.topbar', '.head', '.top-bar'
    ];

    var CSS =
      'html.vtb-gqcfs{overflow-x:hidden!important;}' +
      'html.vtb-gqcfs body{overflow-x:hidden!important;}' +
      'html.vtb-gqcfs .vtb-gqc-bar{position:fixed!important;top:0!important;left:0!important;right:0!important;' +
        'width:auto!important;z-index:2147483000!important;transform:translateY(-100%)!important;opacity:0!important;' +
        'pointer-events:none!important;transition:transform .22s ease,opacity .22s ease!important;}' +
      'html.vtb-gqcfs.vtb-gqc-bar-show .vtb-gqc-bar{transform:translateY(0)!important;opacity:1!important;' +
        'pointer-events:auto!important;}' +
      'html.vtb-gqcfs .vtb-gqc-fill{position:absolute!important;top:0!important;left:0!important;right:0!important;' +
        'bottom:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;' +
        'min-width:0!important;min-height:0!important;padding:0!important;margin:0!important;' +
        'border-radius:0!important;border:0!important;}' +
      'html.vtb-gqcfs .vtb-gqc-fill video{width:100%!important;height:100%!important;object-fit:contain!important;}' +
      // ── vfed 模板直连 ──
      // 这一段只靠模板自己的类名/ID 生效，不经过「认出元素 → 写内联样式」这条路：
      // 站点重建播放器、或识别环节出任何问题，页面照样是影院模式。
      'html.vtb-gqc-play:not(.vtb-gqc-selffs) .fed-head-info{position:fixed!important;top:0!important;left:0!important;right:0!important;' +
        'width:auto!important;z-index:2147483000!important;transform:translateY(0)!important;opacity:1!important;' +
        'transition:transform .22s ease,opacity .22s ease!important;}' +
      'html.vtb-gqc-play:not(.vtb-gqc-selffs):not(.vtb-gqc-bar-show) .fed-head-info{transform:translateY(-102%)!important;opacity:0!important;' +
        'pointer-events:none!important;}' +
      'html.vtb-gqc-play:not(.vtb-gqc-selffs) .fed-play-player{width:100vw!important;height:100vh!important;min-width:0!important;' +
        'min-height:0!important;max-width:none!important;max-height:none!important;padding:0!important;' +
        'border-radius:0!important;background:#000!important;overflow:hidden!important;position:relative!important;' +
        'z-index:5!important;box-sizing:border-box!important;margin:0!important;' +
        'margin-left:var(--vtb-ml,0px)!important;margin-top:var(--vtb-my,0px)!important;}' +
      'html.vtb-gqc-play:not(.vtb-gqc-selffs) .fed-play-player iframe{position:absolute!important;right:auto!important;bottom:auto!important;' +
        'left:var(--vtb-lx,0px)!important;top:var(--vtb-ly,0px)!important;' +
        'width:var(--vtb-wf,100%)!important;height:var(--vtb-hf,100vh)!important;' +
        'min-width:0!important;min-height:0!important;max-width:none!important;max-height:none!important;' +
        'padding:0!important;margin:0!important;border:0!important;border-radius:0!important;' +
        'transform:scale(var(--vtb-z,1))!important;' +
        'transform-origin:var(--vtb-ox,50%) var(--vtb-oy,50%)!important;}';

    function on() { return lsGet(OFF, '0') !== '1'; }
    function zoomOn() { return lsGet(ZOOM_OFF, '0') !== '1'; }
    function isPlay() { try { return PLAY.test(location.pathname || ''); } catch (_) { return false; } }
    function vw() { return win.innerWidth || document.documentElement.clientWidth || 0; }
    function vh() { return win.innerHeight || document.documentElement.clientHeight || 0; }

    // 把一整串 CSS 切成一条条规则（认引号和花括号，@media 也能整段切开）
    function splitRules(css) {
      var out = [], depth = 0, start = 0, q = 0;
      for (var i = 0; i < css.length; i++) {
        var c = css.charAt(i);
        if (q) { if (c === '\\') i++; else if (c === q) q = 0; continue; }
        if (c === '"' || c === "'") { q = c; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) { out.push(css.slice(start, i + 1)); start = i + 1; } }
      }
      return out;
    }
    function styleState() {
      var out = { has: false, n: 0, hit: false };
      try {
        var st = document.getElementById(CSS_ID);
        out.has = !!st;
        var sh = st && st.sheet, list = sh && sh.cssRules;
        if (!list) return out;
        out.n = list.length;
        for (var i = 0; i < out.n; i++) {
          var sel = '';
          try { sel = list[i].selectorText || ''; } catch (_) {}
          if (sel.indexOf('vtb-gqc-play') >= 0) { out.hit = true; break; }
        }
      } catch (_) {}
      return out;
    }
    function ensureStyle() {
      var st = null;
      try { st = document.getElementById(CSS_ID); } catch (_) { st = null; }
      if (!st) {
        try {
          st = document.createElement('style');
          st.id = CSS_ID;
          st.className = 'stylus';
          (document.head || document.documentElement).appendChild(st);
        } catch (_) { return; }
      }
      var rules = splitRules(CSS), sh = null;
      try { sh = st.sheet; } catch (_) { sh = null; }
      if (!sh) {
        // 拿不到 sheet（被 CSP 拦、或浏览器怪）：退化成整段文本
        try { if (!st.textContent) st.textContent = CSS; } catch (_) {}
        return;
      }
      var have = 0;
      try { have = sh.cssRules ? sh.cssRules.length : 0; } catch (_) { have = 0; }
      if (have >= rules.length) return;
      for (var i = have; i < rules.length; i++) {
        // 一条一条插：哪条有语法问题只丢那一条，不会把后面的规则整段带走
        try { sh.insertRule(rules[i], sh.cssRules.length); } catch (_) {}
      }
      if (!sh.cssRules || !sh.cssRules.length) {
        try { st.textContent = CSS; } catch (_) {}
      }
    }
    function rectOf(el) {
      try { return el && el.getBoundingClientRect ? el.getBoundingClientRect() : null; } catch (_) { return null; }
    }
    function areaOf(el) {
      var r = rectOf(el);
      if (!r) return 0;
      return Math.max(0, r.width) * Math.max(0, r.height);
    }
    function hasMedia(el) {
      try {
        if (!el) return false;
        if (el.tagName === 'VIDEO' || el.tagName === 'IFRAME') return true;
        return !!el.querySelector('video,iframe');
      } catch (_) { return false; }
    }
    function nameOf(el) {
      if (!el || !el.tagName) return '（无）';
      var id = el.id ? '#' + el.id : '';
      var cls = (typeof el.className === 'string' && el.className.trim()) ? '.' + el.className.trim().split(/\s+/)[0] : '';
      return el.tagName.toLowerCase() + id + cls;
    }
    // 存/取「手动指定」的元素路径
    function pathOf(el) {
      var parts = [], cur = el;
      for (var i = 0; i < 6 && cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement; i++) {
        var tag = String(cur.tagName || '').toLowerCase();
        if (cur.id) { parts.unshift(tag + '#' + cur.id); break; }
        var cls = (typeof cur.className === 'string' && cur.className.trim()) ? cur.className.trim().split(/\s+/).slice(0, 2) : [];
        parts.unshift(tag + (cls.length ? '.' + cls.join('.') : ''));
        cur = cur.parentElement;
      }
      return parts.join('>');
    }
    function stored(key) {
      var sel = lsGet(key, '');
      if (!sel) return null;
      try {
        var el = document.querySelector(sel);
        if (el && el !== document.body) return el;
      } catch (_) {}
      return null;
    }
    function autoBox() {
      var best = null, bestScore = 0;
      for (var i = 0; i < BOX_SELECTORS.length; i++) {
        var list = [];
        try { list = document.querySelectorAll(BOX_SELECTORS[i]); } catch (_) { list = []; }
        for (var j = 0; j < list.length; j++) {
          var el = list[j];
          if (!el || el === document.body || el === document.documentElement) continue;
          if (el.closest && el.closest('#vtb-root, #vtb-fab, #vtb-drawer, #vtb-scroll, #' + HINT_ID)) continue;
          var score = areaOf(el) * (hasMedia(el) ? 2 : 1);
          if (score > bestScore) { bestScore = score; best = el; }
        }
      }
      if (!best) {
        // 完全没认出来：取页面里面积最大的 iframe / video
        var media = [];
        try { media = document.querySelectorAll('video, iframe'); } catch (_) { media = []; }
        for (var k = 0; k < media.length; k++) {
          var a = areaOf(media[k]);
          if (a > bestScore) { bestScore = a; best = media[k]; }
        }
      }
      if (!best) return null;
      // 往上再收一两层：把「只有播放器」的外框一起铺开。
      var cur = best, rc = rectOf(cur);
      for (var n = 0; n < 3 && rc; n++) {
        var p = cur.parentElement;
        if (!p || p === document.body || p === document.documentElement) break;
        var pr = rectOf(p);
        if (!pr) break;
        if (pr.height > rc.height * 1.35 + 24) break;
        if (pr.width < rc.width * 0.9) break;
        cur = p; rc = pr;
      }
      return cur;
    }
    function autoBar() {
      for (var i = 0; i < BAR_SELECTORS.length; i++) {
        var el = null;
        try { el = document.querySelector(BAR_SELECTORS[i]); } catch (_) { el = null; }
        if (!el || el === document.body || el === document.documentElement) continue;
        var r = rectOf(el);
        if (!r || r.width < vw() * 0.5 || r.height > 220 || r.height < 20) continue;
        return el;
      }
      // 兜底：页面最上面那条「横贯整个窗口」的块
      var cands = [];
      try { cands = document.querySelectorAll('body div, body header, body nav, body section'); } catch (_) { cands = []; }
      for (var j = 0; j < cands.length && j < 600; j++) {
        var c = cands[j], cr = rectOf(c);
        if (!cr) continue;
        if (cr.top > 14 || cr.width < vw() * 0.6) continue;
        if (cr.height < 24 || cr.height > 200) continue;
        return c;
      }
      return null;
    }
    // vfed 模板（共青春影院）：名字是死的，直接取，不靠量尺寸。
    function siteBox() {
      var p = null;
      try { p = document.querySelector('.fed-play-player'); } catch (_) { p = null; }
      if (p && p !== document.body && p !== document.documentElement) return p;
      var f = null;
      try { f = document.getElementById('fed-play-iframe'); } catch (_) { f = null; }
      if (f) {
        var up = f.parentElement;
        return (up && up !== document.body && up !== document.documentElement) ? up : f;
      }
      return null;
    }
    function siteBar() {
      var el = null;
      try { el = document.querySelector('.fed-head-info'); } catch (_) { el = null; }
      return (el && el !== document.body && el !== document.documentElement) ? el : null;
    }
    /* ── 画面放大 ──
       播放器在 #fed-play-iframe 里，那个播放页自己也用了 1200px 的居中容器：
       把 iframe 撑到整屏宽，里面的画面还是 1170 宽（左右各留下几百像素黑边）。
       所以铺满之后再把 iframe 缩回内容宽度、整体放大到「16:9 画面高度 = 一屏」，
       画面才真的变大。实测（1920×1080、视口 1889×1000）：画面 1170×658、画面以上留 100px。 */
    var ZF_W = 1200, ZF_PAD = 30, ZF_TOP = 100;
    /* 把这些数字写成 CSS 变量，模板直连那段 CSS 就能自己把画面铺满 / 放大。
       元素找不到、或者被站点重建，都不影响这一段。 */
    function setVar(k, v) { try { document.documentElement.style.setProperty(k, v); } catch (_) {} }
    /* 量播放器的「自然位置」（网站自己排版时它在哪儿）。
       模板直连那段 CSS 会把位置改掉，所以量之前先把变量清零 —— 同一个任务里改回来，
       浏览器只在帧末绘制，用户看不到中间态。这样每秒复查也不会左右横跳。 */
    function naturalPos(box) {
      var de = document.documentElement;
      var sy = win.pageYOffset || de.scrollTop || 0, lx = 0, ty = 0;
      if (cssOwns(box)) {
        setVar('--vtb-ml', '0px');
        setVar('--vtb-my', '0px');
        var r0 = rectOf(box);
        if (r0) { lx = Math.round(r0.left || 0); ty = Math.round((r0.top || 0) + sy); }
      } else {
        var r = rectOf(box), cur = appliedMargin(box);
        if (r) {
          lx = Math.round((r.left || 0) - cur.left);
          ty = Math.round(((r.top || 0) + sy) - cur.top);
        }
      }
      if (!Number.isFinite(lx)) lx = 0;
      if (!Number.isFinite(ty)) ty = 0;
      return { left: lx, top: ty };
    }
    // 网站自己点了「全屏」（它把播放器/iframe 改成 fixed 并加退出按钮）——这时候我们的规则要让位
    function selfFullscreen() {
      try {
        if (document.getElementById('fed-exit-fullscreen')) return true;
        var box = document.querySelector('.fed-play-player');
        if (box && box.classList && box.classList.contains('fed-player-fullscreen')) return true;
        var ifr = box && box.querySelector('iframe');
        if (ifr && win.getComputedStyle && win.getComputedStyle(ifr).position === 'fixed') return true;
      } catch (_) {}
      return false;
    }
    function syncVars() {
      var de = document.documentElement, w = vw(), h = vh();
      // 站点全屏期间保持上一次的数字不动，退出后一秒内自己接上
      try { if (de.classList.contains('vtb-gqc-selffs')) return; } catch (_) {}
      var box = null;
      try { box = document.querySelector('.fed-play-player'); } catch (_) { box = null; }
      var ml = 0, my = 0;
      if (box) {
        var nat = naturalPos(box);
        ml = -nat.left;
        my = -nat.top;
      }
      if (!Number.isFinite(ml)) ml = 0;
      if (!Number.isFinite(my)) my = 0;
      setVar('--vtb-ml', ml + 'px');
      setVar('--vtb-my', my + 'px');
      cssApplied = { left: ml, top: my };
      setVar('--vtb-hf', h + 'px');
      var z = 1, ok = false, Wf = Math.min(w, ZF_W), cw = Wf - ZF_PAD, ch = cw * 9 / 16;
      if (zoomOn() && w >= 760 && h >= 420 && cw > 0 && ch > 0) {
        var sc = Math.min(h / ch, w / cw);
        if (sc > 1.04 && Number.isFinite(sc)) {
          ok = true;
          z = sc;
          setVar('--vtb-wf', Wf + 'px');
          setVar('--vtb-lx', Math.round((w - Wf) / 2) + 'px');
          setVar('--vtb-ly', Math.round(ch * sc / 2 - (ZF_TOP + ch / 2)) + 'px');
          setVar('--vtb-ox', (Wf / 2) + 'px');
          setVar('--vtb-oy', (ZF_TOP + ch / 2) + 'px');
        }
      }
      if (!ok) {
        setVar('--vtb-wf', '100%');
        setVar('--vtb-lx', '0px');
        setVar('--vtb-ly', '0px');
        setVar('--vtb-ox', '50%');
        setVar('--vtb-oy', '50%');
      }
      cssZoom = Math.round(z * 10000) / 10000;
      setVar('--vtb-z', String(cssZoom));
    }
    function picked() {
      try { return !!(lsGet(KEY_BOX, '') || lsGet(KEY_BAR, '')); } catch (_) { return false; }
    }
    function zoomFit(el) {
      if (!el || !zoomOn()) return null;
      var w = vw(), h = vh();
      if (!(w > 0) || !(h > 0)) return null;
      if (w < 760 || h < 420) return null;                     // 窗口太小就别折腾
      var Wf = Math.min(w, ZF_W);                              // iframe 的逻辑宽度
      var cw = Wf - ZF_PAD;                                    // 内层画面宽度
      var ch = cw * 9 / 16;                                    // 16:9 画面高度
      if (!(cw > 0) || !(ch > 0)) return null;
      var sc = Math.min(h / ch, w / cw);
      if (!(sc > 1.04) || !Number.isFinite(sc)) return null;    // 放不大就保持原样
      var ox = Wf / 2, oy = ZF_TOP + ch / 2;                    // 以画面中心为缩放原点
      var ly = Math.round(ch * sc / 2 - oy);                    // 缩放后画面顶端贴住窗口顶
      var lx = Math.round((w - Wf) / 2);
      return {
        scale: sc,
        props: {
          position: 'absolute', top: ly + 'px', left: lx + 'px', right: 'auto', bottom: 'auto',
          width: Wf + 'px', height: h + 'px', margin: '0',
          'min-width': '0', 'min-height': '0', 'max-width': 'none', 'max-height': 'none',
          border: '0', 'border-radius': '0',
          transform: 'scale(' + sc.toFixed(4) + ')',
          'transform-origin': ox + 'px ' + oy + 'px'
        }
      };
    }
    function unzoom(m) {
      try {
        for (var i = painted.length - 1; i >= 0; i--) {
          if (painted[i].el !== m) continue;
          var props = painted[i].props;
          painted.splice(i, 1);
          for (var k in props) if (Object.prototype.hasOwnProperty.call(props, k)) m.style.removeProperty(k);
        }
      } catch (_) {}
      if (zoomedEl === m) { zoomedEl = null; zoomScale = 1; }
    }
    function findBox() { return stored(KEY_BOX) || siteBox() || autoBox(); }
    function findBar() { return stored(KEY_BAR) || siteBar() || autoBar(); }

    function setProps(el, props) {
      if (!el || !el.style || !el.style.setProperty) return;
      for (var k in props) if (Object.prototype.hasOwnProperty.call(props, k)) el.style.setProperty(k, props[k], 'important');
    }
    function unpaint() {
      for (var i = 0; i < painted.length; i++) {
        try {
          var props = painted[i].props;
          for (var k in props) if (Object.prototype.hasOwnProperty.call(props, k)) painted[i].el.style.removeProperty(k);
        } catch (_) {}
      }
      painted = [];
      margins = null;
      recalcAt = 0;
      settled = false;
      zoomedEl = null;
      zoomScale = 1;
      var fills = [];
      try { fills = document.querySelectorAll('.vtb-gqc-fill'); } catch (_) { fills = []; }
      for (var j = 0; j < fills.length; j++) {
        try { fills[j].classList.remove('vtb-gqc-fill'); } catch (_) {}
      }
    }
    // 顶栏先藏起来，再量播放器的位置，把它拉到窗口左上角。
    // 已经写在元素上的负 margin（用来把「量到的位置」还原成自然位置）
    function isDirect() {
      try { return document.documentElement.classList.contains('vtb-gqc-play'); } catch (_) { return false; }
    }
    function isTplBox(el) {
      try { return !!(el && el.classList && el.classList.contains('fed-play-player')); } catch (_) { return false; }
    }
    function isTplPage() {
      try { return !!document.querySelector('.fed-play-player'); } catch (_) { return false; }
    }
    // 几何到底归谁管：模板直连那段 CSS 说了算，除非它没生效（forceInline）
    function cssOwns(el) { return !forceInline && isDirect() && isTplBox(el); }
    function appliedMargin(el) {
      var out = { left: 0, top: 0 };
      // 模板直连那段用了 !important，会把内联 margin 盖掉，所以真正生效的是变量里的值
      if (cssOwns(el)) return { left: cssApplied.left, top: cssApplied.top };
      try {
        out.left = parseFloat(el.style.getPropertyValue('margin-left')) || 0;
        out.top = parseFloat(el.style.getPropertyValue('margin-top')) || 0;
      } catch (_) {}
      return out;
    }
    function computeMargins(el) {
      var r = rectOf(el);
      if (!r) return { 'margin-left': '0', 'margin-top': '0' };
      // ★ 关键：铺满之后元素已经被负 margin 拉走了，再量会把「拉走后的位置」当成自然位置，
      //   于是 margin 从 -330 变 0、又从 0 变回 -330 —— 每秒复查一次就左右横跳。
      //   这里把已经加上的 margin 加回去，得到真正的自然位置，结果才是幂等的。
      var cur = appliedMargin(el);
      var sy = win.pageYOffset || document.documentElement.scrollTop || 0;
      var left = Math.round(-((r.left || 0) - cur.left));
      var up = Math.round(-(((r.top || 0) + sy) - cur.top));
      if (!Number.isFinite(left)) left = 0;
      if (!Number.isFinite(up)) up = 0;
      return { 'margin-left': left + 'px', 'margin-top': up + 'px' };
    }
    function paint() {
      if (!boxEl) return;
      // 模板直连那段 CSS 全权负责外框和里面 iframe 的几何。
      // 这里再写一遍内联样式没有意义（!important 会盖掉内联），而且两套数字会互相踩。
      if (cssOwns(boxEl)) {
        if (painted.length) unpaint();
        return;
      }
      if (!margins) margins = computeMargins(boxEl);
      var isMedia = (boxEl.tagName === 'VIDEO' || boxEl.tagName === 'IFRAME');
      var props = {
        position: 'relative', top: 'auto', left: 'auto', right: 'auto', bottom: 'auto',
        width: '100vw', height: '100vh', 'min-width': '0', 'min-height': '0',
        'max-width': 'none', 'max-height': 'none', padding: '0',
        'border-radius': '0', 'box-sizing': 'border-box', background: '#000',
        'z-index': '5', overflow: 'hidden'
      };
      props['margin-left'] = margins['margin-left'];
      props['margin-top'] = margins['margin-top'];
      props['margin-right'] = '0';
      props['margin-bottom'] = '0';
      setProps(boxEl, props);
      if (!painted.length || painted[0].el !== boxEl) painted.push({ el: boxEl, props: props });
      if (isMedia) return;
      // 外框里的 iframe/video 拉满外框。网站自己点了网页全屏（iframe 是 fixed）时不要碰它，
      // 否则它自己的全屏会被我们按回 absolute。
      var media = [];
      try { media = boxEl.querySelectorAll('iframe, video'); } catch (_) { media = []; }
      for (var i = 0; i < media.length; i++) {
        var m = media[i], cs = null;
        try { cs = getComputedStyle(m); } catch (_) { cs = null; }
        if (cs && cs.position === 'fixed') continue;
        var zf = null;
        try { zf = m.tagName === 'IFRAME' ? zoomFit(m) : null; } catch (e) { noteErr('放大画面', e); zf = null; }
        if (zf) {
          setProps(m, zf.props);
          if (zoomedEl !== m) { painted.push({ el: m, props: zf.props }); zoomedEl = m; }
          zoomScale = zf.scale;
          try { m.classList.remove('vtb-gqc-fill'); } catch (_) {}
          continue;
        }
        if (zoomedEl === m) unzoom(m);       // 开关关掉 / 窗口变小 → 退回普通填充
        try { m.classList.add('vtb-gqc-fill'); } catch (_) {}
      }
    }
    function teardown() {
      active = false;
      // 注意：不清 suppressed，否则每秒的复查会把 Esc 退出又打开。
      unpaint();
      boxEl = null;
      if (barEl) {
        try { barEl.classList.remove('vtb-gqc-bar'); } catch (_) {}
        barEl = null;
      }
      try {
        document.documentElement.classList.remove('vtb-gqcfs', 'vtb-gqc-bar-show', 'vtb-gqc-play', 'vtb-gqc-selffs');
      } catch (_) {}
      cssApplied = { left: 0, top: 0 };
      forceInline = false;
      selfChecked = false;
      hideHint();
    }
    function showBar(show) {
      try { document.documentElement.classList.toggle('vtb-gqc-bar-show', !!(active && show)); } catch (_) {}
    }
    var shownErrs = {};
    function noteErr(where, e) {
      var msg = String((e && e.message) || e);
      if (shownErrs[where]) return;
      shownErrs[where] = 1;
      try { console.warn('[视频工具箱] 影院模式「' + where + '」出错：' + msg); } catch (_) {}
    }
    function apply() {
      // 任何一步失手都不能挡住「铺满」这一步，所以每一步单独兜住
      try { applyInner(); } catch (e) { noteErr('总流程', e); }
    }
    function applyInner() {
      var want = !!(on() && !suppressed && isPlay());
      if (!want) { if (active) teardown(); return; }
      try { ensureStyle(); } catch (e) { noteErr('注入样式', e); }
      if (!active) {
        active = true;
        activateAt = Date.now();
        selfChecked = false;
        unpaint();
        try { document.documentElement.classList.add('vtb-gqcfs'); } catch (_) {}
      }
      // 模板直连：只要是 vfed 模板页就挂上。
      // 旧版「手动指定」存过的选择器一旦失效，会把整页废掉 —— 这里不再让它挡路。
      try { document.documentElement.classList.toggle('vtb-gqc-play', isTplPage()); } catch (_) {}
      try { document.documentElement.classList.toggle('vtb-gqc-selffs', selfFullscreen()); } catch (_) {}
      if (!isDirect()) cssApplied = { left: 0, top: 0 };
      try { syncVars(); } catch (e) { noteErr('算位置', e); }
      if (!barEl) {
        barEl = findBar();
        if (barEl) { try { barEl.classList.add('vtb-gqc-bar'); } catch (_) {} }
      }
      try { verify(); } catch (e) { noteErr('自检兜底', e); }   // 直连 CSS 没吃进去就切内联兜底
      try { selfCheck(); } catch (e) { noteErr('日志', e); }    // 一次性把关键数字打到控制台
      var found = null;
      try { found = findBox(); } catch (e) { noteErr('找播放器', e); }
      if (found && found !== boxEl) { unpaint(); boxEl = found; }
      if (!boxEl) return;
      try { paint(); } catch (e) { noteErr('铺满', e); }
      if (!greeted && (margins || isDirect())) {
        greeted = true;
        flash('影院模式已开启（Esc 退出）');
      }
      // 铺好之后只再校一次（等站点头栏收起、图片懒加载把版式推开），然后就定住。
      if (!settled && boxEl && margins) {
        if (!recalcAt) recalcAt = Date.now() + 900;
        else if (Date.now() >= recalcAt) {
          recalcAt = 0;
          settled = true;
          var fresh = computeMargins(boxEl);
          if (fresh['margin-left'] !== margins['margin-left'] || fresh['margin-top'] !== margins['margin-top']) {
            margins = fresh;
            setProps(boxEl, { 'margin-left': margins['margin-left'], 'margin-top': margins['margin-top'] });
          }
        }
      }
    }

    /* 直连 CSS 真生效了吗？量一把外框：宽度还不到窗口 80% 就说明样式没落到页面上，
       立刻退回内联样式（那条路 3.22.x 就在用），至少不会什么都看不见。 */
    function verify() {
      if (!active || forceInline || !isDirect()) return;
      if (Date.now() - activateAt < 1500) return;      // 等版式稳定
      if (selfFullscreen()) return;                     // 站点自己全屏时不量
      var box = null;
      try { box = document.querySelector('.fed-play-player'); } catch (_) { box = null; }
      if (!box) return;
      var r = rectOf(box);
      if (!r || !r.width || !r.height) return;          // 量不到就不瞎判断
      var w = vw();
      // 优先看浏览器算出来的宽度：真浏览器给的是像素，拿不到像素（jsdom 之类的解析环境）
      // 就退回量矩形，别拿环境差异当失败。
      var cs = null;
      try { cs = win.getComputedStyle ? win.getComputedStyle(box) : null; } catch (_) { cs = null; }
      var cw = cs ? String(cs.width || '') : '';
      var ok;
      if (/^[\d.]+px$/.test(cw)) ok = parseFloat(cw) >= w * 0.8;
      else if (/vw/.test(cw)) ok = true;
      else ok = r.width >= w * 0.8;
      if (ok) return;
      forceInline = true;
      try { document.documentElement.classList.remove('vtb-gqc-play'); } catch (_) {}
      unpaint();
      boxEl = box;
      paint();
      try {
        console.warn('[视频工具箱] 模板直连的 CSS 没落到页面上（外框实测 ' + Math.round(r.width) + 'px／窗口 ' + w +
          'px），已改用内联样式兜底；请把 VTB_GQCFS.diag() 的结果反馈。');
      } catch (_) {}
    }
    function selfCheck() {
      if (selfChecked || !active) return;
      if (Date.now() - activateAt < 2000) return;
      selfChecked = true;
      try {
        var stt = styleState(), box = document.querySelector('.fed-play-player'), r = rectOf(box);
        var st = document.documentElement.style;
        console.log('[视频工具箱] 自检 v' + VTB_VERSION +
          ' 画面=' + (isDirect() ? '模板直连' : (forceInline ? '内联兜底' : '未直连')) +
          ' 样式表=' + (stt.has ? '在' : '没了') + '/' + stt.n + '条' + (stt.hit ? '/含直连规则' : '/缺直连规则') +
          ' 外框=' + (r && r.width ? Math.round(r.width) + '×' + Math.round(r.height) : '量不到') +
          ' 窗口=' + vw() + '×' + vh() +
          ' 变量 ml=' + st.getPropertyValue('--vtb-ml') + ' my=' + st.getPropertyValue('--vtb-my') +
          ' wf=' + st.getPropertyValue('--vtb-wf') + ' z=' + st.getPropertyValue('--vtb-z'));
      } catch (_) {}
    }

    /* ── 手动指定：自动认不出来时，点「指定播放器 / 指定顶栏」后再在页面上点一下 ── */
    function showHint(msg) {
      var el = null;
      try { el = document.getElementById(HINT_ID); } catch (_) { el = null; }
      if (!el) {
        try {
          el = document.createElement('div');
          el.id = HINT_ID;
          el.style.cssText = 'position:fixed;left:50%;bottom:28px;transform:translateX(-50%);z-index:2147483600;' +
            'padding:8px 14px;border-radius:999px;background:rgba(18,22,28,.92);color:#eaf6f2;' +
            'font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.45);' +
            'pointer-events:none;';
          (document.body || document.documentElement).appendChild(el);
        } catch (_) { el = null; }
      }
      if (el) { el.textContent = msg; el.style.display = 'block'; }
    }
    function flash(msg) {
      showHint(msg);
      try { NATIVE.setTimeout(function () { if (!pickKind) hideHint(); }, 1400); } catch (_) {}
    }
    function hideHint() {
      var el = null;
      try { el = document.getElementById(HINT_ID); } catch (_) { el = null; }
      if (el && el.parentNode) el.parentNode.removeChild(el);
      var mask = null;
      try { mask = document.getElementById('vtb-gqcfs-pickmask'); } catch (_) { mask = null; }
      if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
      pickKind = '';
      try { document.documentElement.style.removeProperty('cursor'); } catch (_) {}
    }
    function pick(kind) {
      pickKind = kind === 'bar' ? 'bar' : 'box';
      try { document.documentElement.style.setProperty('cursor', 'crosshair', 'important'); } catch (_) {}
      showHint(pickKind === 'bar' ? '点一下页面最上面那条导航栏（Esc 取消）' : '点一下播放器画面（Esc 取消）');
      var mask = null;
      try { mask = document.createElement('div'); } catch (_) { mask = null; }
      if (!mask) return;
      mask.id = 'vtb-gqcfs-pickmask';
      mask.style.cssText = 'position:fixed;inset:0;z-index:2147483599;background:transparent;cursor:crosshair;';
      mask.addEventListener('click', function (ev) {
        var x = Number(ev && ev.clientX) || 0, y = Number(ev && ev.clientY) || 0;
        var kindNow = pickKind;
        mask.style.display = 'none';
        var el = null;
        try { el = document.elementFromPoint(x, y); } catch (_) { el = null; }
        mask.style.display = '';
        hideHint();
        if (!el || el === document.body || el === document.documentElement) return;
        if (kindNow === 'bar') {
          lsSet(KEY_BAR, pathOf(el));
          if (barEl) { try { barEl.classList.remove('vtb-gqc-bar'); } catch (_) {} }
          barEl = el;
          try { el.classList.add('vtb-gqc-bar'); } catch (_) {}
        } else {
          var media = null;
          try { media = el.closest ? el.closest('video, iframe') : null; } catch (_) { media = null; }
          var box = media || el;
          lsSet(KEY_BOX, pathOf(box));
          unpaint();
          boxEl = box;
        }
        suppressed = false;
        apply();
      }, true);
      try { (document.body || document.documentElement).appendChild(mask); } catch (_) {}
    }
    function reset() {
      lsDel(KEY_BOX);
      lsDel(KEY_BAR);
      forceInline = false;
      selfChecked = false;
      if (barEl) { try { barEl.classList.remove('vtb-gqc-bar'); } catch (_) {} }
      barEl = null;
      unpaint();
      boxEl = null;
      suppressed = false;
      apply();
    }

    try {
      document.addEventListener('mousemove', function (e) {
        if (!active) return;
        var y = Number(e.clientY) || 0;
        var inside = !!(barEl && e.target && barEl.contains && barEl.contains(e.target));
        if (!inside && !barEl && e.target && e.target.closest) {
          try { inside = !!e.target.closest('.fed-head-info'); } catch (_) {}
        }
        if (inside || y <= 8) showBar(true);
        else if (y > 70) showBar(false);
      }, true);
      document.addEventListener('mouseleave', function () { if (active) showBar(false); });
      document.addEventListener('keydown', function (e) {
        if (pickKind) { if (e && e.key === 'Escape') hideHint(); return; }
        if (!active || !e || e.key !== 'Escape') return;
        suppressed = true;
        apply();
      }, true);
      try {
        win.addEventListener('resize', function () {
          if (!active) return;
          syncVars();
          if (!boxEl) return;
          margins = computeMargins(boxEl);
          paint();
        });
      } catch (_) {}
      NATIVE.setInterval(apply, 1000);
      apply();
      NATIVE.setTimeout(apply, 400);
      NATIVE.setTimeout(apply, 1200);
      try {
        console.info('[视频工具箱] 影院模式就绪 v' + VTB_VERSION + '：' + location.pathname +
          '（模板直连 / 顶栏悬停显示 / Esc 退出）');
      } catch (_) {}
    } catch (_) {}

    document.addEventListener('__vtb_gqcfs_cfg__', function () { suppressed = false; unpaint(); apply(); });

    VTB_GQCFS = {
      supported: true,
      on: on,
      isPlay: isPlay,
      active: function () { return active; },
      apply: apply,
      pick: pick,
      reset: reset,
      // 出问题时在控制台敲 VTB_GQCFS.diag() 就能看到全部关键数字
      diag: function () {
        var de = document.documentElement, o = {};
        o.版本 = VTB_VERSION;
        o.路径 = location.pathname;
        o.开启 = on();
        o.生效 = active;
        o.已按Esc退出 = suppressed;
        o.模板直连 = isDirect();
        o.播放器 = nameOf(boxEl);
        o.顶栏 = nameOf(barEl);
        o.视口 = vw() + '×' + vh();
        o.放大倍数 = Math.max(zoomScale, cssZoom);
        try {
          var st = de.style;
          o.CSS变量 = '--vtb-ml=' + st.getPropertyValue('--vtb-ml') +
            ' --vtb-my=' + st.getPropertyValue('--vtb-my') +
            ' --vtb-wf=' + st.getPropertyValue('--vtb-wf') +
            ' --vtb-hf=' + st.getPropertyValue('--vtb-hf') +
            ' --vtb-z=' + st.getPropertyValue('--vtb-z') +
            ' --vtb-lx=' + st.getPropertyValue('--vtb-lx') +
            ' --vtb-ly=' + st.getPropertyValue('--vtb-ly') +
            ' --vtb-ox=' + st.getPropertyValue('--vtb-ox') +
            ' --vtb-oy=' + st.getPropertyValue('--vtb-oy');
        } catch (_) {}
        // 样式表是不是真的吃进去了？（CSS 里少个括号会让后面的规则被整段丢掉）
        try {
          var sht = document.getElementById(CSS_ID), n = 0, hit = false;
          if (sht && sht.sheet && sht.sheet.cssRules) {
            n = sht.sheet.cssRules.length;
            for (var i = 0; i < n; i++) {
              var sel = sht.sheet.cssRules[i].selectorText || '';
              if (sel.indexOf('vtb-gqc-play .fed-play-player') >= 0) hit = true;
            }
          }
          o.样式规则 = n + (hit ? '（直连规则已生效）' : '（直连规则没找到！）');
        } catch (_) { o.样式规则 = '读不到（跨域样式表？）'; }
        try {
          var box = document.querySelector('.fed-play-player'), r = rectOf(box);
          if (r) o.外框位置 = Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
          if (box) {
            var cb = win.getComputedStyle(box);
            o.外框样式 = 'w=' + cb.width + ' h=' + cb.height + ' ml=' + cb.marginLeft +
              ' mt=' + cb.marginTop + ' pt=' + cb.paddingTop + ' pos=' + cb.position;
          }
          var ifr = box && box.querySelector('iframe'), ir = rectOf(ifr);
          if (ir) o.画面位置 = Math.round(ir.left) + ',' + Math.round(ir.top) + ' ' + Math.round(ir.width) + '×' + Math.round(ir.height);
          if (ifr) {
            var ci = win.getComputedStyle(ifr);
            o.画面样式 = 'w=' + ci.width + ' h=' + ci.height + ' pos=' + ci.position +
              ' l=' + ci.left + ' t=' + ci.top + ' transform=' + ci.transform +
              ' origin=' + ci.transformOrigin;
          }
        } catch (_) {}
        o.模板页 = isTplPage();
        o.内联兜底 = forceInline;
        try {
          var stt = styleState();
          o.样式表文件 = stt.has ? ('在，' + stt.n + ' 条规则') : '没了';
          o.直连规则 = stt.hit ? '在' : '缺';
        } catch (_) {}
        try {
          var b2 = document.querySelector('.fed-play-player'), r2 = rectOf(b2);
          if (r2) o.外框实测 = Math.round(r2.width) + '×' + Math.round(r2.height) + ' @' + Math.round(r2.left) + ',' + Math.round(r2.top);
        } catch (_) {}
        try {
          var kv = [];
          for (var kk in o) if (Object.prototype.hasOwnProperty.call(o, kk)) kv.push(kk + '=' + o[kk]);
          console.log('[视频工具箱] 诊断 ' + kv.join(' | '));
        } catch (_) {}
        try { console.log('[视频工具箱] 诊断（对象）', o); } catch (_) {}
        return o;
      },
      status: function () {
        if (!isPlay()) return '仅在播放页（/bofang/…）自动生效';
        if (!on()) return '已关闭：保持网站原本布局';
        if (suppressed) return '已按 Esc 退出；换一集或刷新后自动恢复';
        if (!boxEl) {
          var media = 0;
          try { media = document.querySelectorAll('video, iframe').length; } catch (_) { media = 0; }
          return '没认出播放器（页面上有 ' + media + ' 个 video/iframe）：点下面的「指定播放器」再在画面上点一下';
        }
        var direct = false;
        try { direct = document.documentElement.classList.contains('vtb-gqc-play'); } catch (_) {}
        return (active ? '网页全屏中' : '待命') + (direct ? '（模板直连）' : '') + '｜' + nameOf(boxEl) +
          (Math.max(zoomScale, cssZoom) > 1.04 ? '（画面放大 ' + Math.max(zoomScale, cssZoom).toFixed(2) + '×）' : '') +
          '；顶栏 ' + (barEl ? nameOf(barEl) : '未识别（点「指定顶栏」）');
      }
    };
  })();

  // 出了问题时能在控制台直接敲 VTB_GQCFS.diag() 看数字（脚本本身在闭包里）
  try {
    var expWin = win;
    try { if (win.unsafeWindow) expWin = win.unsafeWindow; } catch (_) {}
    if (expWin && VTB_GQCFS) expWin.VTB_GQCFS = VTB_GQCFS;
  } catch (_) {}

  /* ═══════════ 模块N：YouTube 首页过滤（已看过 / 会员专享）═══════════ */
  var VTB_YTHIDE = null;
  (function () {
    var top = false;
    try { top = win.top === win; } catch (_) {}
    if (!isYouTube || !top) return;

    var WATCH_OFF = 'vtb_yt_hide_watched_off', MEMBER_OFF = 'vtb_yt_hide_members_off';
    var BAR_ID = 'vtb-yth-bar', CSS_ID = 'vtb-yth-css';
    var bar = null, chips = {}, timer = null, lastSig = '';
    var counts = { watched: 0, members: 0 };

    var CSS =
      '.vtb-yth-hidden{display:none!important;}' +
      '#vtb-yth-bar{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;box-sizing:border-box;' +
        'margin:0 0 12px;padding:0;max-width:100%;background:none;' +
        'font:500 13px/1.4 Roboto,Arial,sans-serif;}' +
      '#vtb-yth-bar .vtb-yth-chip{flex:none;padding:5px 11px;border-radius:16px;cursor:pointer;font:inherit;font-weight:600;' +
        'background:var(--yt-spec-badge-chip-background,rgba(255,255,255,.1));color:var(--yt-spec-text-primary,#f1f1f1);' +
        'border:1px solid var(--yt-spec-10-percent-layer,rgba(255,255,255,.16));}' +
      '#vtb-yth-bar .vtb-yth-chip:hover{background:var(--yt-spec-10-percent-layer,rgba(255,255,255,.2));}' +
      '#vtb-yth-bar .vtb-yth-chip.vtb-yth-on{background:rgba(62,166,255,.16);border-color:rgba(62,166,255,.5);color:#8cc8ff;}';

    function hideWatched() { return lsGet(WATCH_OFF, '0') !== '1'; }
    function hideMembers() { return lsGet(MEMBER_OFF, '0') !== '1'; }
    function eligible() { return location.pathname === '/' || /^\/feed\//.test(location.pathname); }

    function ensureStyle() {
      try {
        if (document.getElementById(CSS_ID)) return;
        var st = document.createElement('style');
        st.id = CSS_ID;
        st.className = 'stylus';
        st.textContent = CSS;
        (document.head || document.documentElement).appendChild(st);
      } catch (_) {}
    }

    // 看过：缩略图上的进度条（看过一部分或看完整都会留一条）。
    function hasWatched(it) {
      try {
        return !!it.querySelector(
          'ytd-thumbnail-overlay-resume-playback-renderer,ytd-thumbnail-overlay-progress-bar-view-model,' +
          '.ytThumbnailOverlayProgressBarHostWatchedProgressBar'
        );
      } catch (_) { return false; }
    }
    // 会员专享：标题旁的徽章（中英文都认）。
    function hasMembers(it) {
      try {
        if (it.querySelector('[class*="members-only"]')) return true;
        var nodes = it.querySelectorAll('ytd-badge-supported-renderer,.badge-shape-wiz,.badge-shape-wiz__text,yt-chip-cloud-chip-renderer');
        for (var i = 0; i < nodes.length; i++) {
          var t = (nodes[i].textContent || '').replace(/\s+/g, '');
          if (!t) continue;
          if (/会员|membersonly|memberonly|メンバー|멤버/i.test(t)) return true;
        }
        var labelled = it.querySelector('[aria-label*="会员"],[aria-label*="Members only" i]');
        return !!labelled;
      } catch (_) { return false; }
    }

    function grid() {
      try { return document.querySelector('ytd-rich-grid-renderer'); } catch (_) { return null; }
    }
    function ensureBar() {
      if (bar && bar.isConnected) return bar;
      try {
        var g = grid();
        var host = g ? g.parentNode : document.querySelector('#primary-inner, #primary');
        if (!host) return null;
        bar = document.createElement('div');
        bar.id = BAR_ID;
        [['watched', '看过的'], ['members', '会员专享']].forEach(function (pair) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'vtb-yth-chip';
          b.setAttribute('data-vtb-yth', pair[0]);
          b.addEventListener('click', function () { toggle(pair[0]); });
          chips[pair[0]] = b;
          bar.appendChild(b);
        });
        if (g && g.parentNode) g.parentNode.insertBefore(bar, g);
        else host.insertBefore(bar, host.firstChild || null);
        return bar;
      } catch (_) { return null; }
    }
    function toggle(kind) {
      var key = kind === 'watched' ? WATCH_OFF : MEMBER_OFF;
      var nowHiding = kind === 'watched' ? hideWatched() : hideMembers();
      try { if (nowHiding) localStorage.setItem(key, '1'); else localStorage.removeItem(key); } catch (_) {}
      apply(true);
    }
    // 只留两个按钮，不再显示「已隐藏 N 个…」之类的统计文字。
    function updateBar() {
      if (!bar) return;
      var hw = hideWatched(), hm = hideMembers();
      if (chips.watched) {
        chips.watched.textContent = hw ? '显示看过的' : '隐藏看过的';
        chips.watched.classList.toggle('vtb-yth-on', !hw);
        chips.watched.setAttribute('aria-pressed', hw ? 'false' : 'true');
      }
      if (chips.members) {
        chips.members.textContent = hm ? '显示会员专享' : '隐藏会员专享';
        chips.members.classList.toggle('vtb-yth-on', !hm);
        chips.members.setAttribute('aria-pressed', hm ? 'false' : 'true');
      }
    }
    function apply(force) {
      if (!eligible()) {
        teardown();
        return;
      }
      ensureStyle();
      if (!ensureBar()) return;
      var hw = hideWatched(), hm = hideMembers();
      var items = document.querySelectorAll('ytd-rich-item-renderer,ytd-video-renderer,ytd-grid-video-renderer');
      var cw = 0, cm = 0;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var watched = hasWatched(it), member = hasMembers(it);
        // 计数与当前开关无关：设置面板里要能报告本页各有多少个。
        if (watched) cw++;
        if (member) cm++;
        if ((watched && hw) || (member && hm)) it.classList.add('vtb-yth-hidden');
        else it.classList.remove('vtb-yth-hidden');
      }
      counts.watched = cw;
      counts.members = cm;
      var sig = [hw, hm, counts.watched, counts.members, items.length].join('|');
      if (force || sig !== lastSig) { lastSig = sig; updateBar(); }
    }
    function teardown() {
      if (bar && bar.parentNode) { try { bar.parentNode.removeChild(bar); } catch (_) {} }
      bar = null; chips = {}; lastSig = '';
      try {
        var hidden = document.querySelectorAll('.vtb-yth-hidden');
        for (var i = 0; i < hidden.length; i++) hidden[i].classList.remove('vtb-yth-hidden');
      } catch (_) {}
    }
    function schedule() {
      if (timer) return;
      timer = NATIVE.setTimeout(function () { timer = null; apply(false); }, 220);
    }

    try {
      win.addEventListener('yt-navigate-finish', function () { lastSig = ''; schedule(); });
      win.addEventListener('yt-page-data-updated', schedule);
      win.addEventListener('scroll', schedule, { passive: true });
      win.addEventListener('resize', schedule, { passive: true });
    } catch (_) {}
    try { NATIVE.setInterval(function () { if (!document.hidden) apply(false); }, 1200); } catch (_) {}
    schedule();

    VTB_YTHIDE = {
      supported: true,
      hidingWatched: hideWatched,
      hidingMembers: hideMembers,
      counts: function () { return { watched: counts.watched, members: counts.members }; },
      apply: function () { apply(true); }
    };
  })();

  /* ═══════════ 模块D：设置中心（悬浮按钮 + 设置抽屉，Trusted Types 兼容）═══════════ */
  (function () {
    'use strict';

    var isTop = false;
    try { isTop = win.top === win; } catch (e) { isTop = false; }
    if (!isTop) return;

    var fab = null, drawer = null, drawerOpen = false;
    var BALL_Y = 'vtb_ball_y';
    var lastRemote = { host: '', summary: '' };
    var driveStatus = '未连接 Google；数据保存在本地';
    var driveSync = '';
    try {
      win.addEventListener('message', function (ev) {
        try {
          var d = ev.data;
          if (d && typeof d === 'object' && d.type === '__vtb_state_push__') {
            lastRemote.host = String(d.host || '');
            lastRemote.summary = String(d.summary || '');
            if (drawerOpen) updateAdjStatus();
          }
        } catch (e) {}
      });
    } catch (e) {}

    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }

    function injectStyle() {
      if (drById(drRoot(), 'vtb-style')) return;
      drInstallCSS('vtb-style', [
        // 悬浮球：平时一半藏在浏览器右边，悬停时慢慢滑出来，不放大；外面套一层深色外框。
        // 滑出/收回由 JS 逐帧补间（见 ballSlide），CSS 只留起始位置：
        // 半路重新 hover 时能从当前位置接着走，不会跳帧重播，所以不会一闪一闪。
        '#vtb-fab{color-scheme:dark;pointer-events:auto;position:fixed;right:0;top:50%;z-index:2147483646;width:48px;height:44px;',
        'display:block;cursor:pointer;touch-action:none;user-select:none;',
        'transform:translateY(-50%) translateX(24px);',
        'will-change:transform;backface-visibility:hidden;}',
        '#vtb-fab .vtb-fab-bed{position:absolute;inset:0;border-radius:15px 0 0 15px;',
        'background:linear-gradient(150deg,rgba(38,45,54,.95),rgba(16,19,24,.97));',
        'border:1px solid rgba(255,255,255,.11);border-right:none;',
        'box-shadow:0 8px 22px rgba(0,0,0,.42),inset 0 1px 0 rgba(255,255,255,.09);}',
        '#vtb-fab .vtb-fab-face{position:absolute;left:7px;top:5px;width:34px;height:34px;border-radius:50%;',
        'display:flex;align-items:center;justify-content:center;color:#dff3ee;',
        'background:linear-gradient(140deg,rgba(52,62,72,.96),rgba(22,26,33,.98));',
        'border:1px solid rgba(140,235,215,.26);box-shadow:inset 0 1px 0 rgba(255,255,255,.12);}',
        '#vtb-fab .vtb-fab-face svg{width:14px;height:14px;}',
        '#vtb-fab.vtb-drag{cursor:grabbing;}',
        '#vtb-fab:focus-visible{outline:none;}',
        '#vtb-fab:focus-visible .vtb-fab-bed{box-shadow:0 0 0 2px rgba(124,196,255,.55),0 8px 22px rgba(0,0,0,.42);}',
        '#vtb-mask{position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.35);opacity:0;pointer-events:none;transition:opacity .25s;}',
        '#vtb-mask.vtb-show{opacity:1;pointer-events:auto;}',
        '#vtb-drawer{color-scheme:dark;pointer-events:auto;position:fixed;top:0;right:0;bottom:0;z-index:2147483647;width:340px;max-width:88vw;',
        'display:flex;flex-direction:column;color:#eef1f5;overflow:hidden;',
        'background:linear-gradient(180deg,rgba(26,28,34,.97),rgba(14,15,19,.98));',
        'border-left:1px solid rgba(255,255,255,.1);box-shadow:-14px 0 44px rgba(0,0,0,.5);',
        'backdrop-filter:blur(16px) saturate(140%);',
        'transform:translateX(105%);transition:transform .28s cubic-bezier(.32,.72,.28,1);',
        'font-family:-apple-system,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif;}',
        '#vtb-drawer.vtb-show{transform:translateX(0);}',
        '#vtb-drawer .vtb-head{display:flex;align-items:center;justify-content:space-between;',
        'padding:14px 16px 12px;border-bottom:1px solid rgba(255,255,255,.08);}',
        '#vtb-drawer .vtb-title{display:flex;align-items:center;gap:8px;font-size:14px;font-weight:700;color:#eef1f5;}',
        '#vtb-drawer .vtb-title svg{width:20px;height:20px;color:#7cc4ff;}',
        '#vtb-drawer .vtb-ver{font-size:10px;font-weight:400;color:#8b95a5;background:rgba(255,255,255,.08);',
        'padding:2px 7px;border-radius:20px;}',
        '#vtb-drawer .vtb-x{width:30px;height:30px;display:grid;place-items:center;cursor:pointer;font-family:inherit;',
        'background:rgba(255,255,255,.07);color:#cfd6df;border:none;border-radius:9px;}',
        '#vtb-drawer .vtb-x:hover{background:rgba(255,255,255,.16);}',
        '#vtb-drawer .vtb-x svg{width:16px;height:16px;}',
        '#vtb-drawer .vtb-body{flex:1;overflow-y:auto;padding:12px 16px 16px;display:flex;flex-direction:column;gap:12px;}',
        '#vtb-drawer .vtb-sec{background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07);',
        'border-radius:13px;padding:10px 12px;}',
        '#vtb-drawer .vtb-more{background:rgba(255,255,255,.025);border:1px solid rgba(255,255,255,.07);border-radius:13px;padding:10px 12px;}',
        '#vtb-drawer .vtb-more > summary,#vtb-drawer .vtb-sub > summary{cursor:pointer;list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px;}',
        '#vtb-drawer .vtb-more > summary::-webkit-details-marker,#vtb-drawer .vtb-sub > summary::-webkit-details-marker{display:none;}',
        '#vtb-drawer .vtb-more > summary::after,#vtb-drawer .vtb-sub > summary::after{content:"⌄";font-size:17px;color:#9aa4b2;transition:transform .2s;}',
        '#vtb-drawer .vtb-more[open] > summary::after,#vtb-drawer .vtb-sub[open] > summary::after{transform:rotate(180deg);}',
        '#vtb-drawer .vtb-more > summary{font-size:13px;color:#d6e0ec;font-weight:600;padding:2px 0;}',
        '#vtb-drawer .vtb-sub > summary{font-size:12px;color:#aeb8c6;letter-spacing:.3px;}',
        '#vtb-drawer .vtb-sub[open] > summary{margin-bottom:8px;}',
        '#vtb-drawer summary:focus-visible{outline:2px solid #7cc4ff;outline-offset:3px;border-radius:4px;}',
        '#vtb-drawer .vtb-row{display:flex;align-items:center;justify-content:space-between;gap:10px;',
        'padding:7px 0;font-size:13px;}',
        '#vtb-drawer .vtb-row + .vtb-row{border-top:1px solid rgba(255,255,255,.05);}',
        '#vtb-drawer .vtb-name{flex:1;color:#eef1f5;}',
        '#vtb-drawer .vtb-name small{display:block;font-size:11px;color:#8b95a5;margin-top:1px;}',
        '#vtb-drawer .vtb-kv{font-size:12px;color:#aeb8c6;text-align:right;}',
        '#vtb-drawer .vtb-kv b{color:#e8edf3;font-weight:600;}',
        '#vtb-drawer .vtb-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;vertical-align:1px;}',
        '#vtb-drawer .vtb-ok{background:#3ddc84;box-shadow:0 0 8px rgba(61,220,132,.8);}',
        '#vtb-drawer .vtb-warn{background:#ffb020;box-shadow:0 0 8px rgba(255,176,32,.8);}',
        '#vtb-drawer .vtb-off{background:#5b6470;}',
        '#vtb-drawer .vtb-sw{position:relative;flex:none;width:42px;height:23px;cursor:pointer;',
        'background:#4a5260;border:none;border-radius:20px;transition:background .2s;padding:0;}',
        '#vtb-drawer .vtb-sw::after{content:"";position:absolute;top:3px;left:3px;width:17px;height:17px;',
        'background:#fff;border-radius:50%;transition:left .2s;}',
        '#vtb-drawer .vtb-sw.vtb-on{background:linear-gradient(135deg,#3ea6ff,#6f7bff);}',
        '#vtb-drawer .vtb-sw.vtb-on::after{left:22px;}',
        '#vtb-drawer .vtb-slider{display:flex;align-items:center;gap:10px;padding:6px 0 2px;}',
        '#vtb-drawer input.vtb-range{flex:1;margin:0;cursor:pointer;accent-color:#3ea6ff;height:5px;}',
        '#vtb-drawer .vtb-badge{min-width:44px;text-align:right;font-size:12px;font-weight:600;color:#7cc4ff;font-variant-numeric:tabular-nums;}',
        '#vtb-drawer .vtb-tip{font-size:11px;color:#8b95a5;line-height:1.7;}',
        '#vtb-drawer .vtb-tip b{color:#c6cfda;font-weight:600;}',
        '#vtb-drawer .vtb-reload{display:none;margin:0 16px 12px;padding:8px 10px;font-size:12px;text-align:center;',
        'color:#ffd88a;background:rgba(255,176,32,.1);border:1px solid rgba(255,176,32,.35);border-radius:10px;}',
        '#vtb-drawer .vtb-reload a{color:#ffd88a;text-decoration:underline;}',
        '#vtb-drawer .vtb-reload.vtb-show{display:block;}',
        '#vtb-toast{position:fixed;left:50%;bottom:80px;z-index:2147483647;transform:translateX(-50%);',
        'padding:8px 16px;font-size:13px;line-height:1.5;color:#fff;background:rgba(20,20,20,.88);border-radius:9px;',
        'font-family:-apple-system,"Segoe UI",Roboto,"Microsoft YaHei",sans-serif;',
        'box-shadow:0 4px 16px rgba(0,0,0,.4);opacity:0;pointer-events:none;transition:opacity .25s;}',
        // 视觉层：统一的深海色调、清晰的操作分组与紧凑响应式布局。
        '#vtb-fab .vtb-fab-face{color:#bff4e9;background:linear-gradient(145deg,#203c49,#111e2b);border:1px solid rgba(126,232,215,.3);box-shadow:0 8px 24px rgba(0,0,0,.38),inset 0 1px 0 rgba(255,255,255,.1);}',
        '#vtb-mask{background:rgba(2,7,12,.55);}',
        '#vtb-drawer{width:390px;max-width:calc(100vw - 12px);background:linear-gradient(165deg,#13232e 0%,#0b151e 48%,#0a121a 100%);border-left:1px solid rgba(154,218,213,.13);box-shadow:-20px 0 60px rgba(0,0,0,.42);}',
        '#vtb-drawer .vtb-head{padding:20px 20px 17px;border-bottom:1px solid rgba(170,220,219,.1);}',
        '#vtb-drawer .vtb-brand{display:flex;align-items:center;gap:11px;min-width:0;}',
        '#vtb-drawer .vtb-brand-icon{display:grid;place-items:center;width:40px;height:40px;flex:none;border-radius:13px;color:#86efda;background:linear-gradient(145deg,rgba(88,215,195,.22),rgba(47,143,160,.12));border:1px solid rgba(114,225,207,.25);}',
        '#vtb-drawer .vtb-brand-icon svg{width:20px;height:20px;}',
        '#vtb-drawer .vtb-brand-copy{display:flex;flex-direction:column;gap:4px;}',
        '#vtb-drawer .vtb-eyebrow{font-size:9px;font-weight:700;letter-spacing:2px;color:#76bfba;}',
        '#vtb-drawer .vtb-title{font-size:15px;letter-spacing:.3px;gap:8px;color:#f0fbf8;}',
        '#vtb-drawer .vtb-ver{font-size:10px;color:#9bbab9;background:rgba(130,206,197,.09);border:1px solid rgba(130,206,197,.12);padding:2px 7px;}',
        '#vtb-drawer .vtb-x{width:34px;height:34px;border-radius:11px;color:#a8bfc4;background:rgba(255,255,255,.045);border:1px solid rgba(255,255,255,.07);}',
        '#vtb-drawer .vtb-x:hover{color:#fff;background:rgba(117,220,205,.14);}',
        '#vtb-drawer .vtb-body{padding:18px 16px 24px;gap:12px;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#40565d transparent;}',
        '#vtb-drawer .vtb-intro{padding:1px 4px 6px;}',
        '#vtb-drawer .vtb-intro-title{font-size:19px;font-weight:700;letter-spacing:.5px;color:#f0fbf8;}',
        '#vtb-drawer .vtb-spark{display:inline-block;margin-left:8px;font-size:14px;color:#79dec9;}',
        '#vtb-drawer .vtb-intro-desc{font-size:12px;color:#91a9ac;margin-top:5px;}',
        '#vtb-drawer .vtb-sec{background:rgba(145,199,196,.045);border:1px solid rgba(169,217,210,.1);border-radius:16px;padding:14px;}',
        '#vtb-drawer .vtb-main-sec{background:linear-gradient(145deg,rgba(144,202,199,.09),rgba(145,199,196,.035));box-shadow:inset 0 1px 0 rgba(255,255,255,.025);}',
        '#vtb-drawer .vtb-card-head{display:flex;align-items:center;gap:10px;margin-bottom:12px;}',
        '#vtb-drawer .vtb-card-icon{width:36px;height:36px;display:grid;place-items:center;flex:none;border-radius:11px;font-size:20px;color:#8fead6;background:rgba(85,212,190,.11);border:1px solid rgba(113,225,205,.16);}',
        '#vtb-drawer .vtb-card-copy{display:flex;flex:1;min-width:0;flex-direction:column;gap:3px;}',
        '#vtb-drawer .vtb-card-title{font-size:14px;font-weight:700;color:#eef8f7;}',
        '#vtb-drawer .vtb-card-sub{font-size:11px;color:#91a9ac;}',
        '#vtb-drawer .vtb-live{white-space:nowrap;font-size:10px;color:#83d5c2;background:rgba(94,211,186,.09);border:1px solid rgba(94,211,186,.14);padding:4px 7px;border-radius:20px;}',
        '#vtb-drawer .vtb-status-line{padding:7px 9px;margin-bottom:5px;color:#a9c2bf;background:rgba(0,0,0,.15);border-radius:8px;}',
        '#vtb-drawer .vtb-group-label{font-size:10px;font-weight:600;letter-spacing:.6px;color:#789397;margin:13px 1px 4px;}',
        // 操作按钮：一组成对/成组装进内凹段容器，主操作整块填充，危险操作红字。
        '#vtb-drawer .vtb-btnrow{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:3px;margin-top:8px;padding:3px;',
        'background:rgba(0,0,0,.26);border:1px solid rgba(169,217,210,.1);border-radius:12px;}',
        '#vtb-drawer .vtb-act{min-width:0;min-height:30px;padding:6px 4px;font:inherit;font-size:12px;line-height:1.25;',
        'color:#a9c2bf;background:transparent;border:none;border-radius:9px;cursor:pointer;white-space:normal;',
        'transition:background .16s,color .16s,transform .16s;}',
        '#vtb-drawer .vtb-act:hover{color:#f2fffc;background:rgba(255,255,255,.07);}',
        '#vtb-drawer .vtb-act:active{transform:scale(.97);}',
        '#vtb-drawer .vtb-act:focus-visible{outline:2px solid #7fdfc9;outline-offset:-2px;}',
        '#vtb-drawer .vtb-act.vtb-primary{color:#062a24;font-weight:700;background:linear-gradient(135deg,#7ee6cc,#45bdb4);',
        'box-shadow:0 2px 10px rgba(69,189,180,.26);}',
        '#vtb-drawer .vtb-act.vtb-primary:hover{filter:brightness(1.07);color:#062a24;}',
        '#vtb-drawer .vtb-act.vtb-primary:disabled{color:#7f9498;font-weight:600;background:rgba(255,255,255,.05);box-shadow:none;}',
        '#vtb-drawer .vtb-act.vtb-danger{color:#d99aa6;}',
        '#vtb-drawer .vtb-act.vtb-danger:hover{color:#ffd0da;background:rgba(255,102,140,.13);}',
        '#vtb-drawer .vtb-act.vtb-sel{color:#a5f4df;background:rgba(84,206,183,.16);}',
        '#vtb-drawer .vtb-row{padding:10px 0;}',
        '#vtb-drawer .vtb-name{font-size:12px;font-weight:600;color:#dcebe9;}',
        '#vtb-drawer .vtb-name small{font-size:11px;font-weight:400;color:#8da6a9;line-height:1.45;margin-top:3px;}',
        '#vtb-drawer .vtb-sw{width:40px;height:23px;background:#394c52;}',
        '#vtb-drawer .vtb-sw.vtb-on{background:linear-gradient(135deg,#45cbb2,#40aeb0);}',
        '#vtb-drawer .vtb-sw.vtb-on::after{left:20px;}',
        // 预览是一次性视图，用琥珀色轨道与常态设置区分。
        '#vtb-drawer .vtb-sw.vtb-pv.vtb-on{background:linear-gradient(135deg,#ffb865,#f08a4b);}',
        '#vtb-drawer .vtb-sw:disabled{opacity:.4;cursor:not-allowed;}',
        '#vtb-drawer .vtb-badge{color:#8ee9d1;background:rgba(89,217,194,.09);border:1px solid rgba(89,217,194,.13);border-radius:8px;padding:5px 7px;text-align:center;}',
        '#vtb-drawer .vtb-slider{padding:8px 2px 12px;}',
        '#vtb-drawer input.vtb-range{accent-color:#66dcc3;}',
        '#vtb-drawer .vtb-tip{color:#91a9ac;}',
        '#vtb-drawer .vtb-more{background:rgba(145,199,196,.025);border:1px solid rgba(169,217,210,.1);border-radius:16px;padding:14px;}',
        '#vtb-drawer .vtb-more > summary{padding:0;color:#e1eeec;}',
        '#vtb-drawer .vtb-sub{padding:11px 12px;border-radius:11px;}',
        '#vtb-drawer .vtb-sub > summary{color:#b9cdcd;}',
        '#vtb-drawer button:focus-visible,#vtb-drawer input:focus-visible,#vtb-drawer summary:focus-visible{outline:2px solid #83e5d0;outline-offset:3px;}',
        '@media (prefers-reduced-motion:reduce){#vtb-drawer,#vtb-mask,#vtb-fab,#vtb-drawer .vtb-act{transition:none;}}',
        // 应用启动台：网格入口、单面板展开及各功能专属颜色。
        '#vtb-drawer .vtb-app-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px 3px;margin:0 -3px 1px;}',
        '#vtb-drawer .vtb-app{min-width:0;padding:9px 2px 8px;display:flex;flex-direction:column;align-items:center;gap:0;cursor:pointer;font-family:inherit;color:#dcebe9;background:transparent;border:1px solid transparent;border-radius:14px;transition:background .16s,border-color .16s,transform .16s;}',
        '#vtb-drawer .vtb-app:hover{background:rgba(180,233,224,.06);border-color:rgba(180,233,224,.1);}',
        '#vtb-drawer .vtb-app:active{transform:scale(.96);}',
        '#vtb-drawer .vtb-app.vtb-app-selected{background:rgba(107,223,202,.09);border-color:rgba(107,223,202,.26);}',
        '#vtb-drawer .vtb-app-icon{width:48px;height:48px;display:grid;place-items:center;border-radius:15px;font-size:24px;font-weight:600;line-height:1;box-shadow:inset 0 1px 0 rgba(255,255,255,.14),0 5px 12px rgba(0,0,0,.15);}',
        '#vtb-drawer .vtb-app-name{margin-top:7px;font-size:11px;font-weight:700;white-space:nowrap;color:#e7f2f0;}',
        '#vtb-drawer .vtb-app-hint{margin-top:3px;font-size:10px;line-height:1;color:#829a9d;}',
        '#vtb-drawer .vtb-app.vtb-app-unavailable .vtb-app-icon{color:#aab3b5;background:linear-gradient(145deg,#50595b,#353d3f);border-color:rgba(200,210,210,.15);box-shadow:none;}',
        '#vtb-drawer .vtb-app.vtb-app-unavailable .vtb-app-name,#vtb-drawer .vtb-app.vtb-app-unavailable .vtb-app-hint{color:#9aa5a7;}',
        '#vtb-drawer .vtb-color-mint{color:#a7f7db;background:linear-gradient(145deg,#217c72,#194a55);border:1px solid rgba(172,251,223,.22);}',
        '#vtb-drawer .vtb-color-amber{color:#ffe1a0;background:linear-gradient(145deg,#937344,#514232);border:1px solid rgba(255,226,167,.2);}',
        '#vtb-drawer .vtb-color-blue{color:#c5e5ff;background:linear-gradient(145deg,#3c759a,#284861);border:1px solid rgba(182,225,255,.2);}',
        '#vtb-drawer .vtb-color-purple{color:#e6d3ff;background:linear-gradient(145deg,#715898,#463c65);border:1px solid rgba(226,208,255,.2);}',
        '#vtb-drawer .vtb-color-rose{color:#ffdcdd;background:linear-gradient(145deg,#a25d6a,#623e4f);border:1px solid rgba(255,211,217,.2);}',
        '#vtb-drawer .vtb-color-cyan{color:#b8f3f0;background:linear-gradient(145deg,#347f87,#25535f);border:1px solid rgba(180,245,237,.2);}',
        '#vtb-drawer .vtb-color-slate{color:#d9e9f8;background:linear-gradient(145deg,#647a8d,#384e5f);border:1px solid rgba(218,236,250,.2);}',
        '#vtb-drawer .vtb-color-grey{color:#dde8e8;background:linear-gradient(145deg,#667576,#414f51);border:1px solid rgba(225,240,239,.18);}',
        '#vtb-drawer .vtb-app-empty{display:flex;align-items:center;gap:10px;margin-top:3px;padding:15px;border:1px dashed rgba(161,214,206,.18);border-radius:14px;color:#8fa9a8;font-size:12px;}',
        '#vtb-drawer .vtb-empty-mark{font-size:20px;color:#80d7c5;}',
        '#vtb-drawer .vtb-app-panel[hidden],#vtb-drawer .vtb-app-empty[hidden]{display:none;}',
        '#vtb-drawer .vtb-app-panel{margin-top:3px;}',
        '#vtb-drawer .vtb-app-panel .vtb-card-icon{font-size:19px;}',
        '#vtb-drawer .vtb-debug-sub{margin-top:8px;}',
        '@media (max-width:330px){#vtb-drawer .vtb-app-icon{width:42px;height:42px;border-radius:13px;font-size:21px;}#vtb-drawer .vtb-app-name{font-size:10px;}#vtb-drawer .vtb-app-hint{display:none;}#vtb-drawer .vtb-app-unavailable .vtb-app-hint{display:block;font-size:9px;}}',
        '#vtb-drawer .vtb-bl-note{margin:8px 0 2px;line-height:1.65;}',
        '#vtb-drawer .vtb-act:disabled{opacity:.45;cursor:not-allowed;}',
        '#vtb-toast.vtb-show{opacity:1;}'
      ].join('\n'));
    }

    var ICON_GEAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/>' +
      '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 ' +
      '1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83 ' +
      'l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 ' +
      '1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09 ' +
      'a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    var ICON_CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

    function state() {
      var s = { a: {}, b: {}, c: {}, e: {}, f: {} };
      try { if (win.__VTB__) s = win.__VTB__; } catch (e) {}
      return s;
    }

    function dot(cls) { return '<span class="vtb-dot ' + cls + '"></span>'; }

    function statusHtml() {
      var s = state();
      var a = s.a || {}, b = s.b || {}, c = s.c || {}, e = s.e || {}, f = s.f || {};
      var h = row('脚本版本', dot('vtb-ok') + esc(String((win.VTB && win.VTB.version) || VTB_VERSION)) + '<small>更新后这里会变</small>');

      // A. 破音修复 + 声音守护 + 屏幕常亮
      if (a.fixOn === false) {
        h += row('破音修复', dot('vtb-off') + '已关闭');
      } else if (a.skippedYt) {
        h += row('破音修复', dot('vtb-off') + 'YouTube 原生流（无需此项）');
      } else {
        var hlsInfo;
        if (a.takenOver) {
          hlsInfo = 'hls 新版 v' + esc(a.newVer || '?') + ' 已接管';
          if (a.intercepted > 0) hlsInfo += '，拦截旧版 ×' + a.intercepted;
        } else if (a.newVer) {
          hlsInfo = '新版 v' + esc(a.newVer) + ' 已预载';
        } else {
          hlsInfo = '新版加载失败，守护兜底中';
        }
        h += row('破音修复', dot(a.takenOver || a.newVer ? 'vtb-ok' : 'vtb-warn') + esc(hlsInfo));
      }

      if (a.fixOn === false) {
        h += row('声音守护', dot('vtb-off') + '已关闭');
      } else if (a.skippedYt) {
        h += row('声音守护', dot('vtb-off') + 'YouTube 无需此项');
      } else {
        var wd = a.watchdog
          ? '监听中' + (a.healCount > 0 ? '，已修复 ×' + a.healCount : '')
          : (a.hostMatch === false ? '本域名不在名单' : '待命中（等音频出现）');
        h += row('声音守护', dot(a.watchdog ? 'vtb-ok' : 'vtb-off') + esc(wd));
      }

      if (a.nosleep === false) {
        h += row('屏幕常亮', dot('vtb-off') + '已关闭');
      } else if (a.wakeLock) {
        h += row('屏幕常亮', dot('vtb-ok') + (a.wakeMode === 'fallback' ? '生效中（兼容模式）' : '生效中'));
      } else {
        h += row('屏幕常亮', dot('vtb-off') + '待命中（播放时开启）');
      }

      // B. 画面调整
      if (!b.enabled) {
        h += row('画面调整', dot('vtb-off') + '已关闭');
      } else {
        h += row('画面调整', dot('vtb-ok') + (b.bound ? '已绑定视频' + (b.summary ? '（' + esc(b.summary) + '）' : '') : '待命中（等视频出现）'));
      }

      // C. YT 原声
      if (!c.enabled) {
        h += row('YT 原声', dot('vtb-off') + (isYouTube ? '已关闭' : '仅 YouTube 生效'));
      } else {
        var ytInfo = c.patched ? '播放器已接管' : '守护就绪';
        if (c.stripped > 0) ytInfo += '，剔除配音 ×' + c.stripped;
        if (c.forced > 0) ytInfo += '，切回原声 ×' + c.forced;
        h += row('YT 原声', dot(c.patched || c.stripped > 0 ? 'vtb-ok' : 'vtb-off') + esc(ytInfo));
      }

      // E. YT 去广告
      if (!e.enabled) {
        h += row('YT 去广告', dot('vtb-off') + (isYouTube ? '已关闭' : '仅 YouTube 生效'));
      } else if (e.premium) {
        h += row('YT 去广告', dot('vtb-ok') + 'Premium 免广告（自动让行）');
      } else {
        var adParts = ['守护中（' + esc(e.stage || 'oaeb') + '）'];
        if (e.pruned > 0) adParts.push('净化 ×' + e.pruned);
        if (e.blocked > 0) adParts.push('拦请求 ×' + e.blocked);
        if (e.skipped > 0) adParts.push('跳过 ×' + e.skipped);
        if (e.sabrRecovered > 0) adParts.push('秒恢复 ×' + e.sabrRecovered);
        h += row('YT 去广告', dot('vtb-ok') + adParts.join(' · '));
      }

      // 云端连接
      if (VTB_CLOUD) {
        h += row('云端连接', dot(VTB_CLOUD.connected() ? 'vtb-ok' : 'vtb-off') + esc(VTB_CLOUD.text()));
      }

      // 搜索屏蔽（Google 结果）
      if (VTB_UBL) {
        var uh = VTB_UBL.hits();
        var uline = '规则 ' + VTB_UBL.lineCount() + ' 条';
        if (!VTB_UBL.enabled()) uline = '已关闭，' + uline + '仍保留';
        else uline = '已屏蔽 ' + uh.blocked + ' 条 · ' + uline;
        h += row('搜索屏蔽', dot(VTB_UBL.enabled() ? 'vtb-ok' : 'vtb-off') + esc(uline));
        h += row('规则备份', dot(VTB_UBL.cloud().state === 'synced' ? 'vtb-ok' : VTB_UBL.cloud().state === 'error' ? 'vtb-warn' : 'vtb-off') + esc(VTB_UBL.cloud().text));
      }
      if (VTB_GPAGER) {
        h += row('无限翻页', dot('vtb-ok') + esc(VTB_GPAGER.status()));
      }

      // F. 自动滚屏
      if (f.enabled === false) {
        h += row('自动滚屏', dot('vtb-off') + '已关闭');
      } else {
        var scParts = [];
        if (f.scrollable) {
          scParts.push(f.innerScroller ? '已激活（SPA 内层）' : '已激活');
        } else {
          scParts.push('待命中（无滚动条）');
        }
        scParts.push((f.hoverOn === false ? '仅点击' : '速度 ' + esc(f.speed || 20) + 'px'));
        if (f.posLabel) scParts.push(esc(f.posLabel));
        h += row('自动滚屏', dot(f.scrollable ? 'vtb-ok' : 'vtb-off') + scParts.join(' · '));
      }

      return h;
    }

    function row(name, valHtml) {
      return '<div class="vtb-row"><span class="vtb-name">' + esc(name) + '</span>' +
        '<span class="vtb-kv">' + valHtml + '</span></div>';
    }

    function swRow(key, name, desc, positive, invert) {
      var on = positive ? lsGet(key, '0') === '1' : lsGet(key, '0') !== '1';
      if (invert) on = !on;
      return '<div class="vtb-row"><span class="vtb-name">' + esc(name) +
        '<small>' + esc(desc) + '</small></span>' +
        '<button class="vtb-sw' + (on ? ' vtb-on' : '') + '" data-vtb-sw="' + key + '" aria-label="' + esc(name) + '"></button></div>';
    }

    function normHost(h) { return String(h || '').trim().toLowerCase(); }

    function getCustomHosts() {
      try {
        var raw = lsGet('hlsfix_hosts', null);
        if (!raw) return null;
        var arr = NATIVE.jsonParse ? NATIVE.jsonParse(raw) : JSON.parse(raw);
        if (!Array.isArray(arr)) return null;
        return arr.map(normHost).filter(Boolean);
      } catch (e) { return null; }
    }

    function effectiveWdHosts() {
      var c = getCustomHosts();
      if (c) return c;
      try {
        var d = state().a.defaultHosts;
        if (Array.isArray(d)) return d.map(normHost).filter(Boolean);
      } catch (e) {}
      return [];
    }

    function wdHostMatches(list, h) {
      h = normHost(h);
      if (!h) return false;
      for (var i = 0; i < list.length; i++) {
        var d = normHost(list[i]);
        if (!d) continue;
        if (d === '*') return true;
        if (h === d || (h.length > d.length && h.slice(-(d.length + 1)) === '.' + d)) return true;
      }
      return false;
    }

    function refreshWdUI() {
      if (!drawer) return;
      var h = normHost(location.hostname);
      var mh = drawer.querySelector('#vtb-myhost');
      if (mh) mh.textContent = h || '(未知域名)';
      var eff = effectiveWdHosts();
      var allMode = eff.indexOf('*') !== -1;
      var sw = drawer.querySelector('#vtb-wdsw');
      if (sw) sw.classList.toggle('vtb-on', wdHostMatches(eff, h));
      var lt = drawer.querySelector('#vtb-wdlist');
      if (lt) {
        if (!eff.length) lt.textContent = '当前名单：空（守护全关）';
        else if (allMode) lt.textContent = '当前名单：全站模式（*）';
        else {
          var shown = eff.slice(0, 6).join('、');
          lt.textContent = '当前名单（' + eff.length + '）：' + shown + (eff.length > 6 ? ' …' : '') +
            (getCustomHosts() ? '' : '（内置）');
        }
      }
    }

    function onWdToggle() {
      var h = normHost(location.hostname);
      if (!h) { vtbToast('拿不到当前域名'); return; }
      if (isYouTubeDomain) {
        vtbToast('YouTube 使用原生流，无需开启 hls 声音守护');
        return;
      }
      var eff = effectiveWdHosts();
      if (eff.indexOf('*') !== -1) {
        vtbToast('当前为全站模式，如需逐站控制请先恢复内置名单');
        return;
      }
      if (wdHostMatches(eff, h)) {
        var kept = eff.filter(function (d) {
          d = normHost(d);
          return !(h === d || (h.length > d.length && h.slice(-(d.length + 1)) === '.' + d));
        });
        lsSet('hlsfix_hosts', JSON.stringify(kept));
        vtbToast('已关闭本域名守护（刷新生效）');
      } else {
        eff.push(h);
        var seen = {}, out = [];
        eff.forEach(function (d) {
          d = normHost(d);
          if (d && !seen[d]) { seen[d] = 1; out.push(d); }
        });
        lsSet('hlsfix_hosts', JSON.stringify(out));
        vtbToast('本域名已加入，守护开启（刷新生效）');
      }
      refreshWdUI();
      markReload();
    }

    function adjBtn(act, label) {
      return '<button class="vtb-act" data-vtb-act="adj:' + act + '">' + esc(label) + '</button>';
    }
    function sendAct(act) {
      if (VT_OFF) { vtbToast('画面调整已在功能开关中关闭'); return; }
      try { document.dispatchEvent(new CustomEvent('__vtb_act__', { detail: { act: act } })); } catch (e) {}
      try {
        var frs = document.getElementsByTagName('iframe');
        for (var i = 0; i < frs.length; i++) {
          try { frs[i].contentWindow.postMessage({ type: '__vtb_act__', act: act }, '*'); } catch (e2) {}
        }
      } catch (e3) {}
      NATIVE.setTimeout(updateAdjStatus, 350);
    }
    function pullRemoteState() {
      try {
        var frs = document.getElementsByTagName('iframe');
        for (var i = 0; i < frs.length; i++) {
          try { frs[i].contentWindow.postMessage({ type: '__vtb_state_pull__' }, '*'); } catch (e2) {}
        }
      } catch (e) {}
    }
    function updateAdjStatus() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-adjstat');
      if (!box) return;
      var h = '';
      var bound = false, local = '';
      try { bound = !!(state().b && state().b.bound); local = (state().b && state().b.summary) || ''; } catch (e) {}
      if (VT_OFF) h += '本页：画面调整已关闭';
      else if (bound && local) h += '本页：' + esc(local);
      else h += '本页：未绑定视频';
      if (lastRemote.summary) {
        h += '<br>内嵌框' + (lastRemote.host ? '（' + esc(lastRemote.host) + '）' : '') + '：' + esc(lastRemote.summary);
      }
      setSafeHTML(box, h);
    }

    // App 启动台：每个入口只控制对应面板，不更改任何功能状态。
    function appTile(id, icon, name, hint, color, unavailable) {
      if (unavailable) hint = '不支持此网页';
      return '<button type="button" class="vtb-app' + (unavailable ? ' vtb-app-unavailable' : '') + '" id="vtb-app-' + id + '" data-vtb-app="' + id + '"' +
        ' aria-controls="vtb-panel-' + id + '" aria-expanded="false">' +
        '<span class="vtb-app-icon vtb-color-' + color + '" aria-hidden="true">' + icon + '</span>' +
        '<span class="vtb-app-name">' + esc(name) + '</span><span class="vtb-app-hint">' + esc(hint) + '</span></button>';
    }
    function unsupportedPanel(id, name, reason) {
      return '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-' + id + '" data-vtb-panel="' + id + '" aria-labelledby="vtb-app-' + id + '" hidden>' +
        '<div class="vtb-card-title">' + esc(name) + '</div><div class="vtb-tip vtb-bl-note">不支持此网页。' + esc(reason) + '</div></section>';
    }
    function panelHead(icon, name, description, effect, color) {
      return '<div class="vtb-card-head"><span class="vtb-card-icon vtb-color-' + color + '" aria-hidden="true">' + icon + '</span>' +
        '<span class="vtb-card-copy"><span class="vtb-card-title">' + esc(name) + '</span><span class="vtb-card-sub">' + esc(description) + '</span></span>' +
        (effect ? '<span class="vtb-live">' + esc(effect) + '</span>' : '') + '</div>';
    }

    function pagerApi() { return VTB_GPAGER || VTB_PAGER; }

    function pagerPanelHtml() {
      var api = pagerApi();
      if (!api || !api.supported) {
        return unsupportedPanel('pager', '无限翻页', VTB_GOOGLE.active ? '仅适用于 Google 搜索结果页（/search）。' : '仅在 Google 搜索结果或共青春影院的影片列表页（/vodshow/）生效。');
      }
      var google = !!VTB_GPAGER;
      return '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-pager" data-vtb-panel="pager" aria-labelledby="vtb-app-pager" hidden>' +
        panelHead('⤓', '无限翻页', google ? 'Google 搜索结果' : '共青春影院影片列表', '即时生效', 'blue') +
        swRow(google ? 'vtb_g_pager_off' : 'vtb_gqc_pager_off', '自动加载下一页', google ? '接近结果底部时自动追加下一页' : '接近影片列表底部时自动追加') +
        '<div class="vtb-tip vtb-status-line" id="vtb-pager-status">正在准备…</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-primary" type="button" id="vtb-pager-load" data-vtb-act="pager-load">立即加载下一页</button></div>' +
        '<div class="vtb-tip vtb-bl-note">' + (google
          ? '沿用 Google 的下一页链接，网页、图片、新闻和视频标签页都适用；页面底部原分页保留，加载失败时可重试或改用原分页。'
          : '沿用网站的下一页链接与筛选条件，保留原分页；与影片黑名单联动。加载失败时可重试或使用原分页。') + '</div></section>';
    }

    function buildDrawer() {
      drawer = document.createElement('div');
      drawer.id = 'vtb-drawer';
      var pagerPanel = pagerPanelHtml();
      setSafeHTML(drawer,
        '<div class="vtb-head"><div class="vtb-brand"><span class="vtb-brand-icon">' + ICON_GEAR + '</span>' +
        '<span class="vtb-brand-copy"><span class="vtb-eyebrow">VIDEO TOOLBOX</span>' +
        '<span class="vtb-title">工具箱设置 <span class="vtb-ver">v' + esc(VTB_VERSION) + '</span></span></span></div>' +
        '<button class="vtb-x" type="button" data-vtb-act="close" title="关闭" aria-label="关闭设置">' + ICON_CLOSE + '</button></div>' +
        '<div class="vtb-body">' +
        '<div class="vtb-intro"><div class="vtb-intro-title">你的工具，随心使用<span class="vtb-spark">✳</span></div>' +
        '<div class="vtb-intro-desc">点击图标，展开对应功能的开关与设置。</div></div>' +
        '<div class="vtb-app-grid" aria-label="功能列表">' +
        appTile('fix', '◉', '破音修复', '音频', 'mint', isYouTubeDomain) +
        appTile('awake', '☼', '屏幕常亮', '播放', 'amber') +
        appTile('picture', '▣', '画面调整', '画面', 'blue') +
        appTile('cinema', '▭', '影院模式', '网页全屏', 'mint', !VTB_GQCFS || !VTB_GQCFS.isPlay()) +
        appTile('youtube', '▶', 'YouTube', '原声 · 去广告', 'purple', !isYouTube) +
        appTile('scroll', '↕', '自动滚屏', '浏览', 'cyan') +
        appTile('blacklist', '⊘', '影片黑名单', '个人屏蔽', 'rose', !VTB_BLACKLIST) +
        appTile('ubl', '⛔', '搜索屏蔽', 'Google 结果', 'rose', !VTB_UBL) +
        appTile('pager', '⤓', '无限翻页', '自动加载', 'blue', !pagerApi() || !pagerApi().supported) +
        appTile('drive', '☁', '云端备份', (VTB_CLOUD && VTB_CLOUD.connected()) ? '已连接' : 'Google', 'blue', false) +
        appTile('diagnostics', '⋯', '状态调试', '工具', 'grey') +
        '</div>' +
        '<div class="vtb-app-empty" id="vtb-app-empty"><span class="vtb-empty-mark">✧</span><span>选择上方功能，查看详细设置</span></div>' +

        (isYouTubeDomain ? unsupportedPanel('fix', '破音修复', 'YouTube 使用原生流，无需此项。') : '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-fix" data-vtb-panel="fix" aria-labelledby="vtb-app-fix" hidden>' +
        panelHead('◉', '破音修复', '旧版 HLS 修复与站点声音守护', '刷新生效', 'mint') +
        swRow('hlsfix_off', '破音修复', '升级旧版 hls，并启用声音守护') +
        '<div class="vtb-group-label">声音守护</div>' +
        '<div class="vtb-row"><span class="vtb-name">本域名守护<small id="vtb-myhost"></small></span>' +
        '<button class="vtb-sw" id="vtb-wdsw" aria-label="本域名守护"></button></div>' +
        '<div class="vtb-tip" id="vtb-wdlist" style="margin:2px 0"></div>' +
        '<div class="vtb-btnrow"><button class="vtb-act" data-vtb-act="reset-hosts">恢复内置名单</button></div>' +
        '</section>') +

        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-awake" data-vtb-panel="awake" aria-labelledby="vtb-app-awake" hidden>' +
        panelHead('☼', '屏幕常亮', '播放时保持屏幕唤醒', '刷新生效', 'amber') +
        swRow('hlsfix_nosleep_off', '屏幕常亮', '视频播放时保持屏幕常亮') +
        '</section>' +

        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-picture" data-vtb-panel="picture" aria-labelledby="vtb-app-picture" hidden>' +
        panelHead('▣', '画面调整', '缩放、旋转和位置', '即时操作', 'blue') +
        swRow('vt_off', '画面调整', '功能开关更改后需刷新页面') +
        '<div class="vtb-tip vtb-status-line" id="vtb-adjstat"></div>' +
        '<div class="vtb-group-label">缩放与镜像</div>' +
        '<div class="vtb-btnrow">' + adjBtn('zoom-in', '＋ 放大') + adjBtn('zoom-out', '－ 缩小') + adjBtn('reset', '还原') + '</div>' +
        '<div class="vtb-btnrow">' + adjBtn('flip-h', '左右镜像') + adjBtn('flip-v', '上下镜像') + '</div>' +
        '<div class="vtb-group-label">旋转</div>' +
        '<div class="vtb-btnrow">' + adjBtn('rot90-ccw', '⟲ 90°') + adjBtn('rot90-cw', '⟳ 90°') + adjBtn('rot-ccw', '↺ 5°') + adjBtn('rot-cw', '↻ 5°') + '</div>' +
        '<div class="vtb-group-label">拉伸与移动</div>' +
        '<div class="vtb-btnrow">' + adjBtn('str-w-out', '压扁') + adjBtn('str-w-in', '拉宽') + adjBtn('str-h-out', '压低') + adjBtn('str-h-in', '拉高') + '</div>' +
        '<div class="vtb-btnrow">' + adjBtn('move-up', '↑ 上移') + adjBtn('move-down', '↓ 下移') + adjBtn('move-left', '← 左移') + adjBtn('move-right', '→ 右移') + '</div>' +
        '</section>' +

        (isYouTube ? '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-youtube" data-vtb-panel="youtube" aria-labelledby="vtb-app-youtube" hidden>' +
        panelHead('▶', 'YouTube', '原声音轨与播放页面净化', '刷新生效', 'purple') +
        swRow('ytorig_off', 'YT 原声', '过滤自动配音') +
        swRow('ytad_off', 'YT 去广告', '播放与页面净化，含 SABR 恢复') +
        swRow('vtb_yt_webfs_off', '影院模式 = 网页全屏', '播放器铺满浏览器窗口，顶栏自动隐藏，鼠标靠上才出现（Esc 退出）') +
        '<div class="vtb-tip vtb-status-line" id="vtb-webfs-stat"></div>' +
        '<div class="vtb-tip">首页会自动隐藏看过的和会员专享影片；列表上方那两个按钮可以临时把它们显示出来。</div>' +
        '<div class="vtb-tip vtb-status-line" id="vtb-yth-stat"></div>' +
        '</section>' : unsupportedPanel('youtube', 'YouTube', '原声与去广告功能仅在 YouTube 生效（不包括 Studio 和账号页面）。')) +

        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-scroll" data-vtb-panel="scroll" aria-labelledby="vtb-app-scroll" hidden>' +
        panelHead('↕', '自动滚屏', '让浏览随心而行', '即时生效', 'cyan') +
        swRow('vtb_sc_off', '悬浮滚屏按钮', '页面可滚动时显示 ↑ / ↓（可按住自由拖拽）') +
        swRow('vtb_sc_hover_off', '悬停自动滚动', '鼠标停留在 ↑ / ↓ 上连续平滑滚动') +
        '<div class="vtb-row" style="padding-bottom:2px"><span class="vtb-name">悬停滚动速度<small>无级调节（2 ~ 100 像素/帧）</small></span>' +
        '<span class="vtb-badge" id="vtb-sc-speed-val">' + esc(lsGet('vtb_sc_speed', '20')) + ' px</span></div>' +
        '<div class="vtb-slider"><input type="range" class="vtb-range" id="vtb-sc-speed" aria-label="悬停滚动速度" min="2" max="100" step="1" value="' + esc(lsGet('vtb_sc_speed', '20')) + '"></div>' +
        '<div class="vtb-tip" id="vtb-sc-pos-tip" style="margin-top:4px">按钮位置（支持直接按住按钮拖拽）</div>' +
        '<div class="vtb-btnrow">' +
        '<button class="vtb-act" data-vtb-act="sc-pos:bottom-right">右下角</button>' +
        '<button class="vtb-act" data-vtb-act="sc-pos:right-center">右侧居中</button>' +
        '<button class="vtb-act" data-vtb-act="sc-pos:left-bottom">左下角</button>' +
        '</div></section>' +

        (VTB_BLACKLIST ? '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-blacklist" data-vtb-panel="blacklist" aria-labelledby="vtb-app-blacklist" hidden>' +
        panelHead('⊘', '影片黑名单', '只屏蔽自己标记的影片', '即时生效', 'rose') +
        swRow('vtb_gqc_blacklist_off', '启用黑名单', '关闭后显示所有影片，不删除名单') +
        '<div class="vtb-tip vtb-bl-note">在影片列表卡片点击「屏蔽」，或在详情、播放页标记当前影片。按影片编号隐藏整部作品，不阻止直接访问。</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-primary" type="button" data-vtb-act="bl-current" id="vtb-bl-current">标记当前影片</button></div>' +
        '<div class="vtb-row"><div class="vtb-name">暂时显示已屏蔽影片<small>仅这次浏览，刷新后恢复隐藏</small></div>' +
        '<button class="vtb-sw vtb-pv" type="button" role="switch" aria-checked="false" aria-label="暂时显示已屏蔽影片" data-vtb-act="bl-preview" id="vtb-bl-preview"></button></div>' +
        '<div class="vtb-group-label">已屏蔽 <span id="vtb-bl-count">0</span> 部影片</div>' +
        '<div class="vtb-tip vtb-bl-note" id="vtb-bl-info">名单不在工具箱中展开显示。</div>' +
        '<div class="vtb-tip vtb-bl-note">清除网站数据会丢失本地名单，可先导出副本。</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act" type="button" data-vtb-act="bl-export">导出本地名单副本</button>' +
        '<input type="file" id="vtb-bl-import" accept="application/json,.json" hidden>' +
        '<button class="vtb-act" type="button" data-vtb-act="bl-import">导入副本</button></div></section>' : unsupportedPanel('blacklist', '影片黑名单', '仅在共青春影院生效。')) +

        (VTB_UBL ? '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-ubl" data-vtb-panel="ubl" aria-labelledby="vtb-app-ubl" hidden>' +
        panelHead('⛔', '搜索屏蔽', '兼容 uBlacklist 规则', '即时生效', 'rose') +
        swRow('vtb_ubl_off', '启用搜索屏蔽', '隐藏命中规则的 Google 搜索结果') +
        swRow('vtb_ubl_buttons_off', '结果屏蔽按钮', '悬停时显示「⊘ 屏蔽本站」', false) +
        '<div class="vtb-tip vtb-status-line" id="vtb-ubl-status">正在读取规则…</div>' +
        '<div class="vtb-row"><div class="vtb-name">暂时显示被屏蔽的结果<small>仅这次浏览，刷新后恢复隐藏</small></div>' +
        '<button class="vtb-sw vtb-pv" type="button" role="switch" aria-checked="false" aria-label="暂时显示被屏蔽的结果" data-vtb-act="ubl-preview" id="vtb-ubl-preview"></button></div>' +
        '<div class="vtb-tip vtb-bl-note">规则直接在搜索结果上维护：悬停点「⊘ 屏蔽本站」。被屏蔽的条目平时整条隐藏，想解除时先打开上面的预览，被屏蔽条目的右上角会出现「解除」按钮。规则内容与备份统一放在「云端备份」里。</div>' +
        '</section>' : unsupportedPanel('ubl', '搜索屏蔽', '仅在 Google 搜索结果页生效。')) +

        ('<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-drive" data-vtb-panel="drive" aria-labelledby="vtb-app-drive" hidden>' +
        panelHead('☁', 'Google Drive', '连接一次，整个浏览器复用', '同步测试版', 'blue') +
        '<div class="vtb-tip vtb-status-line" id="vtb-drive-status">' + esc(VTB_CLOUD ? VTB_CLOUD.text() : driveStatus) + '</div>' +
        (VTB_BLACKLIST || VTB_UBL ? '<div class="vtb-tip vtb-status-line" id="vtb-drive-sync">还没有同步动作</div>' : '') +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-primary" type="button" data-vtb-act="drive-connect">连接 Google</button><button class="vtb-act" type="button" data-vtb-act="drive-renew">检查续期</button></div>' +
        ((VTB_BLACKLIST || VTB_UBL) ? '<div class="vtb-btnrow">' +
          (VTB_BLACKLIST ? '<button class="vtb-act" type="button" data-vtb-act="drive-sync-blacklist">同步影片黑名单</button>' : '') +
          (VTB_UBL ? '<button class="vtb-act" type="button" data-vtb-act="drive-sync-rules">同步屏蔽规则</button>' : '') +
          '</div>' : '') +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-danger" type="button" data-vtb-act="drive-disconnect">断开本次连接</button></div>' +

        '<div class="vtb-tip vtb-bl-note">连接只做一次：同一浏览器里的所有网页共用这次授权，令牌到期前工具箱会自动向 Google 静默续期，不用逐页重连。' +
        (VTB_BLACKLIST || VTB_UBL ? '本页有可同步的数据时，也可以在这里手动同步。' : '本页没有可同步的数据时，这里只负责连接与续期，数据仍完整保存在本机。') +
        '</div>' +
        '<div class="vtb-tip vtb-bl-note">合并规则：屏蔽与解除都带时间戳，按时间决定去留。解除记录上传成功后本地不再保留，云端保留 7 天；本机超过 7 天没同步、且云端更新时，直接以云端为准，旧规则不会被带回来。</div>' +
        '</section>') +

        pagerPanel +

        (!VTB_GQCFS || !VTB_GQCFS.isPlay() ? unsupportedPanel('cinema', '影院模式', '仅在共青春影院的播放页（/bofang/…）自动生效。') :
        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-cinema" data-vtb-panel="cinema" aria-labelledby="vtb-app-cinema" hidden>' +
        panelHead('▭', '影院模式', '共青春影院播放页', '自动生效', 'mint') +
        swRow('vtb_gqc_webfs_off', '进入播放页就铺满窗口', '播放器占满第一屏，顶栏藏起来（鼠标移到窗口最上面才出现），往下滚看简介与剧集') +
        swRow('vtb_gqc_zoom_off', '画面放大到整屏', '播放页自己也限宽在 1200px，铺满后画面仍只占中间一块；打开后整体放大到画面高度等于一屏（播放器自己的按钮、字幕会跟着变大）') +
        '<div class="vtb-tip vtb-status-line" id="vtb-gqcfs-stat"></div>' +
        '<div class="vtb-btnrow">' +
        '<button class="vtb-act" type="button" data-vtb-act="gqcfs-pick-box">指定播放器</button>' +
        '<button class="vtb-act" type="button" data-vtb-act="gqcfs-pick-bar">指定顶栏</button>' +
        '<button class="vtb-act" type="button" data-vtb-act="gqcfs-reset">重新识别</button>' +
        '</div>' +
        '<div class="vtb-tip vtb-bl-note">和 YouTube 的网页全屏同一套逻辑：播放器铺满第一屏，简介、剧集、评论排在下面；按 Esc 可以先退出，进入其它集数或刷新后自动恢复。页面结构认不准时，点「指定播放器」再在画面上点一下就行。</div>' +
        '</section>') +

        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-diagnostics" data-vtb-panel="diagnostics" aria-labelledby="vtb-app-diagnostics" hidden>' +
        panelHead('⋯', '状态调试', '查看运行情况与维护工具', '', 'grey') +
        '<details class="vtb-sec vtb-sub"><summary>运行状态 · 本页</summary><div id="vtb-status"></div></details>' +
        '<details class="vtb-sec vtb-sub vtb-debug-sub"><summary>调试与重置</summary>' +
        swRow('hlsfix_debug', '调试日志', '在控制台打印各模块调试日志', true) +
        '<div class="vtb-btnrow"><button class="vtb-act" data-vtb-act="reset-all">恢复全部默认</button></div></details>' +
        '</section>' +
        '</div>' +
        '<div class="vtb-reload" id="vtb-reload">设置已更改，<a href="#" data-vtb-act="reload">点此刷新页面</a>生效</div>'
      );
      drAppend(drawer);

      var mask = document.createElement('div');
      mask.id = 'vtb-mask';
      mask.addEventListener('click', closeDrawer);
      drAppend(mask);

      bindDrawer();
      refreshStatus();
      refreshWdUI();
      refreshScUI();
      refreshBlacklistUI();
      refreshPagerUI();
      refreshUblUI();
      refreshDriveUI();
    }

    function refreshBlacklistUI() {
      if (!drawer || !VTB_BLACKLIST) return;
      var count = drawer.querySelector('#vtb-bl-count');
      var info = drawer.querySelector('#vtb-bl-info');
      var currentBtn = drawer.querySelector('#vtb-bl-current');
      var previewBtn = drawer.querySelector('#vtb-bl-preview');
      if (previewBtn) {
        var showing = VTB_BLACKLIST.preview();
        previewBtn.disabled = !VTB_BLACKLIST.enabled();
        previewBtn.setAttribute('aria-checked', showing ? 'true' : 'false');
        previewBtn.classList.toggle('vtb-on', showing);
      }
      if (!count || !currentBtn) return;
      var items = VTB_BLACKLIST.read();
      count.textContent = items ? String(items.length) : '不可读取';
      if (info) info.textContent = items ? '名单不在工具箱中展开显示；解除在卡片上点「已屏蔽 · 解除」。' : '黑名单无法读取，请检查站点存储；现有数据不会被覆盖。';
      var current = VTB_BLACKLIST.current();
      var already = !!(current && items && items.some(function (x) { return x.id === current.id; }));
      currentBtn.disabled = !current || !items || already;
      currentBtn.textContent = !current ? '请在影片详情或播放页标记' : (already ? '当前影片已在黑名单' : '标记当前影片');
    }

    function refreshDriveUI() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-drive-status');
      if (box) box.textContent = VTB_CLOUD ? VTB_CLOUD.text() : driveStatus;
      var syncBox = drawer.querySelector('#vtb-drive-sync');
      if (syncBox) syncBox.textContent = driveSync || '还没有同步动作';
    }
    function driveDisconnected() {
      driveSync = '已断开本次连接；未撤销 Google 授权，本地数据保留';
      if (VTB_CLOUD) VTB_CLOUD.disconnect();
      else win.dispatchEvent(new CustomEvent('vtb-google-bridge-cancel'));
      refreshDriveUI();
    }
    function openDriveAuth(silent) {
      driveSync = silent ? '正在向 Google 静默续期…' : '正在打开 Google 授权；如无反应，请检查弹窗与脚本权限';
      refreshDriveUI();
      if (VTB_CLOUD) VTB_CLOUD.connect(!!silent);
      else win.dispatchEvent(new CustomEvent('vtb-google-bridge-connect'));
    }
    win.addEventListener('vtb-google-bridge-status', function(ev) {
      try {
        var d = JSON.parse(ev.detail);
        if (d.status === 'opened') driveSync = '请在 Google 页面选择账号并授权';
        else if (d.status === 'silent') driveSync = '正在向 Google 静默续期…';
        else if (d.status === 'connected') driveSync = 'Google 已连接，正在准备同步';
        else if (d.status === 'working') driveSync = '授权成功，正在检查文件夹…';
        else if (d.status === 'created') driveSync = 'Google 已连接，正在准备同步';
        else if (d.status === 'existing') driveSync = 'Google 已连接，正在准备同步';
        else if (d.status === 'syncing') driveSync = '正在同步数据…';
        else if (d.status === 'synced') { driveSync = '同步完成' + (d.reason ? '；' + d.reason : ''); }
        else if (d.status === 'sync-conflict') { driveSync = '同步中有 ' + String(d.reason || '') + ' 项状态不同，已按本机名单保留'; }
        else if (d.status === 'sync-error') driveSync = '同步暂停：' + String(d.reason || '请重试');
        else if (d.status === 'error') driveSync = '操作未完成：' + String(d.reason || '请重试');
        else if (d.status === 'cancelled') driveSync = '已断开本次连接；未撤销 Google 授权，本地数据保留';
        else return;
        refreshDriveUI();
      } catch (_) {}
    });

    function refreshYthUI() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-yth-stat');
      if (!box) return;
      if (!VTB_YTHIDE) { box.textContent = '首页过滤仅在 YouTube 首页与订阅页生效'; return; }
      var c = VTB_YTHIDE.counts() || { watched: 0, members: 0 };
      box.textContent = '本页：看过 ' + c.watched + ' 个 · 会员专享 ' + c.members + ' 个' +
        (VTB_YTHIDE.hidingWatched() ? '（已隐藏看过的）' : '（正在显示看过的）') +
        (VTB_YTHIDE.hidingMembers() ? '（已隐藏会员专享）' : '（正在显示会员专享）');
    }

    function refreshGqcFsUI() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-gqcfs-stat');
      if (box) box.textContent = VTB_GQCFS ? VTB_GQCFS.status() : '仅共青春影院的播放页可用';
    }

    function refreshWebfsUI() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-webfs-stat');
      if (box) box.textContent = VTB_WEBFS ? VTB_WEBFS.status() : '仅 YouTube 播放页可用';
    }

    function refreshPagerUI() {
      var api = pagerApi();
      if (!drawer || !api) return;
      var st = drawer.querySelector('#vtb-pager-status');
      var btn = drawer.querySelector('#vtb-pager-load');
      if (st) st.textContent = api.status();
      if (btn) btn.disabled = !api.canLoad();
    }

    function refreshUblUI() {
      if (!drawer || !VTB_UBL) return;
      var st = drawer.querySelector('#vtb-ubl-status');
      var pv = drawer.querySelector('#vtb-ubl-preview');
      var hits = VTB_UBL.hits();
      if (pv) {
        var on = VTB_UBL.preview();
        pv.disabled = !VTB_UBL.enabled();
        pv.setAttribute('aria-checked', on ? 'true' : 'false');
        pv.classList.toggle('vtb-on', on);
      }
      if (st) {
        var pend = VTB_UBL.pendingRemovals ? VTB_UBL.pendingRemovals() : 0;
        st.textContent = !VTB_UBL.enabled()
          ? '搜索屏蔽已关闭；规则仍保留'
          : '规则 ' + VTB_UBL.lineCount() + ' 条' + (pend ? ' · 解除记录 ' + pend + ' 条待上传' : '') + ' · 本页已屏蔽 ' + hits.blocked + ' 条' +
            (hits.highlighted ? ' · 高亮 ' + hits.highlighted + ' 条' : '') +
            (VTB_UBL.invalidCount() ? ' · ' + VTB_UBL.invalidCount() + ' 条无法识别' : '') +
            (VTB_UBL.backfilledCount && VTB_UBL.backfilledCount() ? ' · 已为 ' + VTB_UBL.backfilledCount() + ' 条旧记录补上时间' : '') +
            (VTB_UBL.preview() ? ' · 预览中：被屏蔽结果暂时显示' : '');
      }
    }

    function notifyAutoScrollCfg() {
      try { document.dispatchEvent(new CustomEvent('__vtb_sc_cfg__')); } catch (e) {}
    }

    function refreshScUI() {
      if (!drawer) return;
      var curPos = lsGet('vtb_sc_pos', 'bottom-right');
      var btns = drawer.querySelectorAll('[data-vtb-act^="sc-pos:"]');
      for (var i = 0; i < btns.length; i++) {
        var p = btns[i].getAttribute('data-vtb-act').slice(7);
        btns[i].classList.toggle('vtb-sel', p === curPos);
      }
      var tip = drawer.querySelector('#vtb-sc-pos-tip');
      if (tip) {
        tip.textContent = curPos === 'custom'
          ? '按钮位置：当前为自由拖拽坐标（点下方可复位预设）'
          : '按钮位置（支持直接按住 ↑ / ↓ 自由拖拽）';
      }
      var sp = parseInt(lsGet('vtb_sc_speed', '20'), 10);
      if (!Number.isFinite(sp)) sp = 20;
      sp = Math.min(100, Math.max(2, sp));
      var rng = drawer.querySelector('#vtb-sc-speed');
      if (rng && document.activeElement !== rng) rng.value = String(sp);
      var badge = drawer.querySelector('#vtb-sc-speed-val');
      if (badge) badge.textContent = sp + ' px';
    }

    function vtbToast(msg) {
      var t = drById(drRoot(), 'vtb-toast');
      if (!t) {
        t = document.createElement('div');
        t.id = 'vtb-toast';
        if (!drAppend(t)) return;
      }
      t.textContent = msg;
      t.classList.add('vtb-show');
      NATIVE.clearTimeout(t._timer);
      t._timer = NATIVE.setTimeout(function () { t.classList.remove('vtb-show'); }, 2200);
    }

    function markReload() {
      var r = drawer ? drawer.querySelector('#vtb-reload') : null;
      if (r) r.classList.add('vtb-show');
    }

    function bindDrawer() {
      var wdsw = drawer.querySelector('#vtb-wdsw');
      if (wdsw) wdsw.addEventListener('click', onWdToggle);
      var scRange = drawer.querySelector('#vtb-sc-speed');
      if (scRange) {
        scRange.addEventListener('input', function () {
          var v = parseInt(scRange.value, 10);
          if (!Number.isFinite(v)) v = 20;
          v = Math.min(100, Math.max(2, v));
          lsSet('vtb_sc_speed', String(v));
          var badge = drawer.querySelector('#vtb-sc-speed-val');
          if (badge) badge.textContent = v + ' px';
          notifyAutoScrollCfg();
        });
      }
      drawer.addEventListener('change', async function(e){
        var target=e.target;
        if(!target||target.id!=='vtb-bl-import'||!VTB_BLACKLIST||!target.files||!target.files[0])return;
        var file=target.files[0];target.value='';
        if(file.size>64*1024*1024){vtbToast('副本过大，未导入');return;}
        var incoming;
        try {incoming=JSON.parse(await file.text());} catch (_) {vtbToast('副本格式无效，未导入');return;}
        if(!Array.isArray(incoming)||incoming.length>100000||!incoming.every(function(x){return x&&typeof x.id==='string'&&/^\d{1,32}$/.test(x.id)&&typeof x.title==='string'&&x.title.length<=200;})){vtbToast('副本内容无效，未导入');return;}
        var added=await VTB_BLACKLIST.bulkAdd(incoming);
        if(added===null){vtbToast('导入未完成，原有名单未被删除');return;}
        vtbToast('已增加 '+added+' 部影片；未删除原有名单');
      });
      drawer.addEventListener('click', async function (e) {
        var app = e.target.closest('[data-vtb-app]');
        if (app && drawer.contains(app)) {
          var chosen = app.getAttribute('data-vtb-app');
          var opening = app.getAttribute('aria-expanded') !== 'true';
          var tiles = drawer.querySelectorAll('[data-vtb-app]');
          var panels = drawer.querySelectorAll('[data-vtb-panel]');
          for (var i = 0; i < tiles.length; i++) {
            var selected = opening && tiles[i] === app;
            tiles[i].setAttribute('aria-expanded', selected ? 'true' : 'false');
            tiles[i].classList.toggle('vtb-app-selected', selected);
          }
          for (var j = 0; j < panels.length; j++) {
            panels[j].hidden = !(opening && panels[j].getAttribute('data-vtb-panel') === chosen);
          }
          var empty = drawer.querySelector('#vtb-app-empty');
          if (empty) empty.hidden = opening;
          return;
        }
        var sw = e.target.closest('[data-vtb-sw]');
        if (sw) {
          var key = sw.getAttribute('data-vtb-sw');
          if (key === 'hlsfix_debug') {
            var on = lsGet(key, '0') !== '1';
            if (on) lsSet(key, '1'); else lsDel(key);
            sw.classList.toggle('vtb-on', on);
            vtbToast(on ? '调试日志已开启（刷新后生效）' : '调试日志已关闭');
          } else if (key === 'vtb_yt_webfs_off') {
            var wfsWasOff = lsGet(key, '0') === '1';
            try {
              if (wfsWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); return; }
            sw.classList.toggle('vtb-on', wfsWasOff);
            document.dispatchEvent(new CustomEvent('__vtb_webfs_cfg__'));
            refreshWebfsUI();
            vtbToast(wfsWasOff ? '影院模式将改为网页全屏' : '影院模式恢复 YouTube 默认布局');
          } else if (key === 'vtb_g_pager_off' && VTB_GPAGER) {
            var gStart = lsGet(key, '0') === '1';
            try {
              if (gStart) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', gStart);
              document.dispatchEvent(new CustomEvent('__vtb_gpager_cfg__'));
              vtbToast(gStart ? '无限翻页已开启' : '无限翻页已暂停');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_ubl_off' && VTB_UBL) {
            var ublWasOff = lsGet(key, '0') === '1';
            try {
              if (ublWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', ublWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_ubl_cfg__'));
              refreshUblUI();
              vtbToast(ublWasOff ? '搜索屏蔽已启用' : '搜索屏蔽已暂停，规则仍保留');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_ubl_buttons_off' && VTB_UBL) {
            var btnWasOff = lsGet(key, '0') === '1';
            try {
              if (btnWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', btnWasOff);
              VTB_UBL.scan();
              vtbToast(btnWasOff ? '已显示结果的屏蔽按钮' : '已隐藏结果的屏蔽按钮');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_gqc_webfs_off' && VTB_GQCFS) {
            var fsWasOff = lsGet(key, '0') === '1';
            try {
              if (fsWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', fsWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_gqcfs_cfg__'));
              refreshGqcFsUI();
              vtbToast(fsWasOff ? '影院模式已开启' : '影院模式已关闭，保持网站原本布局');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_gqc_zoom_off' && VTB_GQCFS) {
            var zmWasOff = lsGet(key, '0') === '1';
            try {
              if (zmWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', zmWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_gqcfs_cfg__'));
              refreshGqcFsUI();
              vtbToast(zmWasOff ? '画面已放大到整屏' : '已恢复原始大小（画面居中）');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_gqc_pager_off' && VTB_PAGER) {
            var pagerWasOff = lsGet(key, '0') === '1';
            try {
              if (pagerWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', pagerWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_pager_cfg__'));
              vtbToast(pagerWasOff ? '自动翻页已开启' : '自动翻页已暂停');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_gqc_blacklist_off' && VTB_BLACKLIST) {
            var blWasOff = lsGet(key, '0') === '1';
            try {
              if (blWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', blWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_bl_cfg__'));
              vtbToast(blWasOff ? '影片黑名单已启用' : '影片黑名单已暂停，名单仍保留');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_sc_off' || key === 'vtb_sc_hover_off') {
            var wasOff = lsGet(key, '0') === '1';
            if (wasOff) { lsDel(key); sw.classList.add('vtb-on'); }
            else { lsSet(key, '1'); sw.classList.remove('vtb-on'); }
            notifyAutoScrollCfg();
            refreshStatus();
            if (key === 'vtb_sc_off') {
              vtbToast(wasOff ? '自动滚屏按钮已开启' : '自动滚屏按钮已隐藏');
            } else {
              vtbToast(wasOff ? '悬停自动滚动已开启' : '已切换为仅点击直达模式');
            }
          } else {
            var off = lsGet(key, '0') === '1';
            if (off) { lsDel(key); sw.classList.add('vtb-on'); }
            else { lsSet(key, '1'); sw.classList.remove('vtb-on'); }
            markReload();
          }
          return;
        }
        var act = e.target.closest('[data-vtb-act]');
        if (!act) return;
        var a = act.getAttribute('data-vtb-act');
        if (a === 'close') closeDrawer();
        else if (a === 'gqcfs-pick-box' || a === 'gqcfs-pick-bar') {
          if (!VTB_GQCFS) return;
          closeDrawer();
          VTB_GQCFS.pick(a === 'gqcfs-pick-box' ? 'box' : 'bar');
        } else if (a === 'gqcfs-reset') {
          if (!VTB_GQCFS) return;
          VTB_GQCFS.reset();
          refreshGqcFsUI();
          vtbToast('已清掉手动指定的元素，改为自动识别');
        }
        else if (a === 'drive-connect') { openDriveAuth(false); refreshUblUI(); }
        else if (a === 'drive-renew') {
          driveSync = '正在检查授权…';
          refreshDriveUI();
          if (!VTB_CLOUD) { vtbToast('云端连接不可用'); return; }
          VTB_CLOUD.ensure(25000).then(function () {
            driveSync = '授权可用（已向 Google 确认）';
            refreshDriveUI(); refreshUblUI();
          }).catch(function (e) {
            driveSync = '续期未完成：' + ((e && e.message) || '请重试');
            refreshDriveUI();
          });
        }
        else if (a === 'drive-disconnect') { driveDisconnected(); refreshUblUI(); }
        else if (a === 'drive-sync-blacklist' && VTB_BLACKLIST) {
          driveSync = '正在同步影片黑名单…';
          refreshDriveUI();
          VTB_BLACKLIST.syncNow();
        }
        else if (a === 'drive-sync-rules' && VTB_UBL) {
          driveSync = '正在同步屏蔽规则…';
          refreshDriveUI();
          VTB_UBL.syncCloud().then(function () {
            driveSync = '屏蔽规则：' + ((VTB_UBL.cloud() || {}).text || '已同步');
            refreshDriveUI(); refreshUblUI();
          }).catch(function (e) {
            driveSync = '屏蔽规则同步失败：' + ((e && e.message) || '请重试');
            refreshDriveUI();
          });
        }
        else if (a === 'pager-load' && pagerApi()) { pagerApi().load(); }
        else if (a === 'bl-preview' && VTB_BLACKLIST) {
          if (!VTB_BLACKLIST.enabled()) { vtbToast('请先启用黑名单'); return; }
          var showingBlocked = !VTB_BLACKLIST.preview();
          VTB_BLACKLIST.setPreview(showingBlocked);
          if (showingBlocked) closeDrawer();
          vtbToast(showingBlocked ? '已显示并标记屏蔽影片，点击卡片上的解除按钮' : '已退出预览，屏蔽影片重新隐藏');
        }
        else if (a === 'bl-import' && VTB_BLACKLIST) { var fileInput=drawer.querySelector('#vtb-bl-import'); if(fileInput)fileInput.click(); }
        else if (a === 'ubl-preview' && VTB_UBL) {
          if (!VTB_UBL.enabled()) { vtbToast('请先启用搜索屏蔽'); return; }
          var showing2 = !VTB_UBL.preview();
          VTB_UBL.setPreview(showing2);
          if (showing2) closeDrawer();
          vtbToast(showing2 ? '已暂时显示被屏蔽的结果，点击条目里的解除可取消屏蔽' : '已退出预览，被屏蔽的结果重新隐藏');
        }
        else if (a === 'bl-export' && VTB_BLACKLIST) {
          var backup=VTB_BLACKLIST.read();
          if(!backup){vtbToast('名单无法读取，未导出');return;}
          try {
            var blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');
            link.href=url;link.download='video-toolbox-blacklist-backup.json';link.style.display='none';document.body.appendChild(link);link.click();link.remove();setTimeout(function(){URL.revokeObjectURL(url);},1000);
            vtbToast('已导出本地名单副本');
          } catch (_) { vtbToast('导出失败，请检查浏览器下载权限'); }
        }
        else if (a === 'bl-current' && VTB_BLACKLIST) {
          var cur = VTB_BLACKLIST.current();
          if (cur && await VTB_BLACKLIST.change(cur.id, cur.title, false)) vtbToast('已标记当前影片，列表中将隐藏');
          else vtbToast('无法标记，请检查站点存储');
        }
        else if (a.indexOf('adj:') === 0) sendAct(a.slice(4));
        else if (a.indexOf('sc-pos:') === 0) {
          var nextPos = a.slice(7);
          lsSet('vtb_sc_pos', nextPos);
          lsDel('vtb_sc_xy');
          notifyAutoScrollCfg();
          refreshScUI();
          refreshStatus();
          var posNames = { 'bottom-right': '右下角', 'right-center': '右侧居中', 'left-bottom': '左下角' };
          vtbToast('滚屏按钮已移至：' + (posNames[nextPos] || nextPos));
        }
        else if (a === 'reload') { e.preventDefault(); location.reload(); }
        else if (a === 'reset-hosts') {
          lsDel('hlsfix_hosts');
          refreshWdUI();
          vtbToast('已恢复内置名单（刷新生效）');
          markReload();
        }
        else if (a === 'reset-all') {
          ['hlsfix_off', 'hlsfix_nosleep_off', 'vt_off', 'ytorig_off', 'ytad_off',
           'hlsfix_hosts', 'hlsfix_debug', 'vtb_ball_y', 'vtb_yt_webfs_off',
           'vtb_sc_off', 'vtb_sc_hover_off', 'vtb_sc_speed', 'vtb_sc_pos', 'vtb_sc_xy', 'vtb_gqc_blacklist_off', 'vtb_gqc_pager_off', 'vtb_gqc_webfs_off', 'vtb_gqc_zoom_off',
           'vtb_g_pager_off', 'vtb_ubl_off', 'vtb_ubl_buttons_off'].forEach(lsDel);
          ballReset();
          ['hlsfix_off', 'hlsfix_nosleep_off', 'vt_off', 'ytorig_off', 'ytad_off', 'vtb_yt_webfs_off',
           'vtb_sc_off', 'vtb_sc_hover_off', 'vtb_gqc_blacklist_off', 'vtb_gqc_pager_off', 'vtb_gqc_webfs_off', 'vtb_gqc_zoom_off', 'vtb_g_pager_off', 'vtb_ubl_off', 'vtb_ubl_buttons_off'].forEach(function (k) {
            var btn = drawer.querySelector('[data-vtb-sw="' + k + '"]');
            if (btn) btn.classList.add('vtb-on');
          });
          var dbg = drawer.querySelector('[data-vtb-sw="hlsfix_debug"]');
          if (dbg) dbg.classList.remove('vtb-on');
          document.dispatchEvent(new CustomEvent('__vtb_webfs_cfg__'));
          document.dispatchEvent(new CustomEvent('__vtb_gqcfs_cfg__'));
          refreshWebfsUI();
          refreshGqcFsUI();
          notifyAutoScrollCfg();
          if (VTB_BLACKLIST) document.dispatchEvent(new CustomEvent('__vtb_bl_cfg__'));
          if (VTB_PAGER) document.dispatchEvent(new CustomEvent('__vtb_pager_cfg__'));
          if (VTB_GPAGER) document.dispatchEvent(new CustomEvent('__vtb_gpager_cfg__'));
          if (VTB_UBL) { document.dispatchEvent(new CustomEvent('__vtb_ubl_cfg__')); refreshUblUI(); }
          refreshWdUI();
          refreshScUI();
          refreshStatus();
          vtbToast('设置已恢复默认；黑名单保留（部分刷新生效）');
          markReload();
        }
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && drawerOpen) closeDrawer();
      });
      document.addEventListener('__vtb_bl_change__', refreshBlacklistUI);
      document.addEventListener('__vtb_pager_change__', refreshPagerUI);
      document.addEventListener('__vtb_gpager_change__', refreshPagerUI);
      document.addEventListener('__vtb_ubl_change__', refreshUblUI);
      document.addEventListener('__vtb_cloud_change__', function () { refreshDriveUI(); refreshUblUI(); });
      document.addEventListener('__vtb_ubl_toast__', function (ev) { vtbToast(String((ev && ev.detail) || '')); });
      document.addEventListener('__vtb_state__', function () {
        if (drawerOpen) { refreshStatus(); updateAdjStatus(); refreshScUI(); }
      });
    }

    function refreshStatus() {
      var box = drawer && drawer.querySelector('#vtb-status');
      if (box) setSafeHTML(box, statusHtml());
    }

    function openDrawer() {
      if (!drawer) buildDrawer();
      refreshStatus();
      refreshScUI();
      refreshBlacklistUI();
      refreshPagerUI();
      refreshUblUI();
      refreshDriveUI();
      refreshWebfsUI();
      refreshGqcFsUI();
      refreshYthUI();
      lastRemote.host = ''; lastRemote.summary = '';
      updateAdjStatus();
      pullRemoteState();
      drawer.classList.add('vtb-show');
      var mask = drById(drRoot(), 'vtb-mask');
      if (mask) mask.classList.add('vtb-show');
      drawerOpen = true;
    }
    function closeDrawer() {
      if (drawer) drawer.classList.remove('vtb-show');
      var mask = drById(drRoot(), 'vtb-mask');
      if (mask) mask.classList.remove('vtb-show');
      drawerOpen = false;
    }

    /* ── 悬浮球：贴在浏览器右边，可上下拖动，位置按域名记住 ── */
    function ballTop(centerY) {
      var vh = win.innerHeight || document.documentElement.clientHeight || 0;
      var half = 17, y = Number(centerY);
      if (!Number.isFinite(y)) y = vh / 2;
      var lo = half + 4, hi = Math.max(lo, vh - half - 4);
      y = Math.min(hi, Math.max(lo, y));
      if (fab) fab.style.top = y + 'px';
      return y;
    }
    function ballSaved() {
      var v = parseInt(lsGet(BALL_Y, ''), 10);
      return Number.isFinite(v) ? v : null;
    }
    function ballRemember(centerY) { lsSet(BALL_Y, String(Math.round(centerY))); }
    function ballReset() {
      var y = ballTop((win.innerHeight || document.documentElement.clientHeight || 0) / 2);
      ballRemember(y);
      return y;
    }
    /* ── 滑出 / 收回：自己用 rAF 补间，半路改变主意也不会跳 ──
       时长参考沉浸式翻译那个圆球（逐帧量过：22px / 约 0.22 秒，起步快、收尾轻）。
       之前 2 秒太慢，慢到看起来像卡住，稍微一动就像在闪。 */
    var BALL_HIDE = 24;        // 平时藏在右边多少像素
    var BALL_OUT_MS = 280;     // 滑出时长
    var BALL_IN_MS = 260;      // 收回时长
    var BALL_LEAVE_MS = 60;    // 离开判定的小缓冲
    var BALL_ZONE_X = 78;      // 鼠标离右边多近就算「靠近」
    var BALL_ZONE_Y = 34;      // 上下各放宽多少
    var ballX = BALL_HIDE, ballGoal = BALL_HIDE, ballRaf = null, ballLeaveTimer = null, ballHovering = false;

    function ballRafReq(fn) {
      if (typeof win.requestAnimationFrame === 'function') {
        try { return win.requestAnimationFrame(fn); } catch (_) {}
      }
      return NATIVE.setTimeout(function () { fn(Date.now()); }, 16);
    }
    function ballRafStop(id) {
      if (id === null || id === undefined) return;
      try {
        if (typeof win.cancelAnimationFrame === 'function') { win.cancelAnimationFrame(id); return; }
      } catch (_) {}
      try { NATIVE.clearTimeout(id); } catch (_) {}
    }
    function ballPaint(x) {
      ballX = x;
      if (!fab) return;
      try { fab.style.setProperty('transform', 'translateY(-50%) translateX(' + (Math.round(x * 100) / 100) + 'px)', 'important'); } catch (_) {}
    }
    // 起步快、收尾轻：和参考动画逐帧的位移节奏一致（4,2,2,2,2,2,1,1…）。
    function ballEase(t) { var u = 1 - t; return 1 - u * u * u; }
    // 从「当前所在位置」补间到目标位置：动画被打断时接着走，不会重头播一遍。
    function ballSlide(target, dur) {
      // 已经在朝同一个方向走了就别重开一遍（pointerenter / mouseenter 会先后各触发一次）。
      if (ballRaf !== null && target === ballGoal) return;
      ballRafStop(ballRaf);
      ballRaf = null;
      ballGoal = target;
      var from = ballX, delta = target - from;
      if (!delta) return;
      if (!(dur > 0)) { ballPaint(target); return; }
      var t0 = 0;
      function step(ts) {
        var now = Number(ts) || Date.now();
        if (!t0) t0 = now;
        var p = (now - t0) / dur;
        if (!(p >= 0)) p = 0;
        if (p > 1) p = 1;
        ballPaint(from + delta * ballEase(p));
        if (p < 1) ballRaf = ballRafReq(step);
        else ballRaf = null;
      }
      ballRaf = ballRafReq(step);
    }
    // 系统开了「减少动态效果」就直接到位，不做动画。
    function ballMotion(ms) {
      try {
        if (win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
      } catch (_) {}
      return ms;
    }
    function ballOut() {
      ballHovering = true;
      if (ballLeaveTimer) { NATIVE.clearTimeout(ballLeaveTimer); ballLeaveTimer = null; }
      ballSlide(0, ballMotion(BALL_OUT_MS));
    }
    function ballIn(delay) {
      ballHovering = false;
      if (ballLeaveTimer) { NATIVE.clearTimeout(ballLeaveTimer); ballLeaveTimer = null; }
      ballLeaveTimer = NATIVE.setTimeout(function () {
        ballLeaveTimer = null;
        if (ballHovering) return;         // 这期间又靠回来了，就别收
        ballSlide(BALL_HIDE, ballMotion(BALL_IN_MS));
      }, delay === undefined ? BALL_LEAVE_MS : delay);
    }

    function bindBall() {
      if (!fab) return;
      var dragging = false, moved = false, startY = 0, startCenter = 0, currentCenter = 0, pointerId = null, pointerEndAt = 0;
      function endDrag(commit) {
        if (!dragging) return;
        dragging = false;
        if (fab) fab.classList.remove('vtb-drag');
        try { if (pointerId !== null && fab && fab.releasePointerCapture) fab.releasePointerCapture(pointerId); } catch (_) {}
        pointerId = null;
        if (moved && commit) ballRemember(currentCenter);
        else if (!moved) {
          if (drawerOpen) closeDrawer(); else openDrawer();
        }
        moved = false;
        if (!ballHovering) ballIn(120);
      }
      fab.addEventListener('pointerdown', function (e) {
        if (e && e.button && e.button !== 0) return;
        dragging = true; moved = false;
        var cur = parseFloat(fab.style.top);
        if (Number.isFinite(cur)) startCenter = cur;
        else {
          try {
            var r = fab.getBoundingClientRect();
            startCenter = r.top + r.height / 2;
          } catch (_) { startCenter = 0; }
        }
        currentCenter = startCenter;
        startY = Number(e.clientY) || 0;
        pointerId = e.pointerId === undefined ? null : e.pointerId;
        try { if (pointerId !== null && fab.setPointerCapture) fab.setPointerCapture(pointerId); } catch (_) {}
        fab.classList.add('vtb-drag');
        try { e.preventDefault(); } catch (_) {}
      });
      fab.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        var dy = (Number(e.clientY) || 0) - startY;
        if (!moved && Math.abs(dy) > 3) moved = true;
        if (moved) currentCenter = ballTop(startCenter + dy);
      });
      fab.addEventListener('pointerup', function () { pointerEndAt = Date.now(); endDrag(true); });
      // 指针事件已经处理过的点击不再重复触发（拖动后浏览器仍会补一个 click）。
      fab.addEventListener('click', function () {
        if (Date.now() - pointerEndAt < 400) return;
        if (drawerOpen) closeDrawer(); else openDrawer();
      });
      fab.addEventListener('pointercancel', function () { endDrag(false); });
      fab.addEventListener('keydown', function (e) {
        if (!e || (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar')) return;
        try { e.preventDefault(); } catch (_) {}
        if (drawerOpen) closeDrawer(); else openDrawer();
      });
      // 靠近就滑出、离开才收回；收回途中又靠近，会从当前位置接着滑出去。
      ['pointerenter', 'mouseenter'].forEach(function (t) { fab.addEventListener(t, function () { ballOut(); }); });
      ['pointerleave', 'mouseleave'].forEach(function (t) {
        fab.addEventListener(t, function () { if (!dragging) ballIn(); });
      });
      // 关键：判定用「屏幕右边一条固定的感应带」，不跟着滑动的球走。
      // 这样球滑出去/缩回来时鼠标不会一会儿在里面、一会儿在外面，也就不会闪。
      document.addEventListener('mousemove', function (e) {
        if (!fab || dragging) return;
        var vw = win.innerWidth || document.documentElement.clientWidth || 0;
        var cy = parseFloat(fab.style.top);
        if (!Number.isFinite(cy)) return;
        var x = Number(e.clientX) || 0, y = Number(e.clientY) || 0;
        var inBand = y >= cy - BALL_ZONE_Y && y <= cy + BALL_ZONE_Y;
        if (inBand && x >= vw - BALL_ZONE_X) { if (!ballHovering) ballOut(); }
        else if (ballHovering || ballLeaveTimer) ballIn();
      }, { passive: true });
      document.addEventListener('mouseleave', function () { if (!dragging) ballIn(); });
      fab.addEventListener('focus', function () { ballOut(); });
      fab.addEventListener('blur', function () { ballIn(); });
      // 拖动时球应该整个露出来。
      fab.addEventListener('pointerdown', function () { ballRafStop(ballRaf); ballRaf = null; ballPaint(0); });
    }

    function init() {
      injectStyle();
      fab = document.createElement('div');
      fab.id = 'vtb-fab';
      fab.setAttribute('role', 'button');
      fab.setAttribute('aria-label', '打开视频工具箱设置');
      fab.tabIndex = 0;
      setSafeHTML(fab, '<span class="vtb-fab-bed"></span><span class="vtb-fab-face">' + ICON_GEAR + '</span>');
      ballX = BALL_HIDE;
      ballPaint(BALL_HIDE);
      bindBall();
      drAppend(fab);
      var saved = ballSaved();
      ballTop(saved === null ? (win.innerHeight || document.documentElement.clientHeight || 0) / 2 : saved);
      try {
        win.addEventListener('resize', function () {
          var cur = fab ? parseFloat(fab.style.top) : NaN;
          ballTop(Number.isFinite(cur) ? cur : (win.innerHeight || 0) / 2);
        });
      } catch (_) {}
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  })();

  try { console.log('[视频工具箱] 已加载 v' + VTB_VERSION + '：点页面右侧的悬浮圆球打开设置'); } catch (e) {}
})();

})();
