// ==UserScript==
// @name         视频工具箱
// @name:en      Video Toolbox
// @namespace    arena/video-toolbox
// @version      3.35.44

// @updateURL    https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js
// @downloadURL  https://raw.githubusercontent.com/GT-not-GD/video-toolbox/refs/heads/main/video-toolbox.user.js
// @description  看视频与长网页全家桶：根治 hls 破音/机器人声，播放时屏幕常亮，缩放/旋转/翻转画面，YouTube 强制原声音轨 + 2026-12 全链路去广告，全站悬停自动滚屏与一键回顶/回底；Google 搜索结果无限翻页与 uBlacklist 式站点屏蔽（规则可备份到 Drive）；共青春影院、网飞猫（NCAT）、嘀嗒影视与电影人生（dyrs 家族域名）的影片黑名单、跨站观看进度、影片列表自动翻页与页面整理；Arena AI 自动点击「继续工作」（可在工具箱开关）；影片整理库 Pages 版的同站抓取桥与 Google Drive 数据同步（浏览器出口 + 站点 cookie）。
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
// @connect      *
// @sandbox      JavaScript
// @resource     vtb_hls https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js#sha256=cfc70cc9e9fc63d071919e087670abc760c8fd1bc889b88588026e4d22193bbe
// @license      MIT
// @grant        GM_removeValueChangeListener
// @grant        GM_getResourceText
// ==/UserScript==
(function(){
'use strict';
const OPLOG=(function(){
/* 共享操作日志内核。CORE（影片黑名单）与 UBL（搜索屏蔽规则）的校验、合并、
   时间戳调和、压缩与清理逻辑完全一致，只差数据字段、限额与报错文案——
   差异通过 cfg 注入，同一套算法只维护一份。 */
const MAX_CLOCK=Number.MAX_SAFE_INTEGER-1, MAX_STAMP=4102444800000;
function makeOpLog(cfg){
const LIMIT=cfg.limit, err=cfg.err;
function validate(op){
  if(!op || typeof op!=='object' || Array.isArray(op)) throw Error(err.shape);
  const keys=Object.keys(op).sort().join(',');
  if(keys!==cfg.shape && keys!==cfg.shapeAt) throw Error(err.shape);
  if(cfg.head) cfg.head(op);
  if(typeof op.actor!=='string'||!/^[a-f0-9]{32}$/.test(op.actor))throw Error(err.actor);
  if(!Number.isSafeInteger(op.clock)||op.clock<1||op.clock>MAX_CLOCK)throw Error(err.clock);
  if(!['add','remove'].includes(op.kind))throw Error(err.kind);
  if(cfg.tail) cfg.tail(op);
  const out=cfg.out(op);
  if(op.at!==undefined){
    if(!Number.isFinite(op.at)||op.at<0||op.at>MAX_STAMP)throw Error(err.at);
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
  if(!sameOp(prev,op))throw Error(err.collision);
  // 只是时间戳不同：有时间的优先，都有时间取更早的，各端算出的结果一致。
  if(!Number.isFinite(prev.at))return op;
  if(!Number.isFinite(op.at))return prev;
  return prev.at<=op.at?prev:op;
}
function merge(...logs){
  const map=new Map();let count=0;
  for(const log of logs){
    if(!Array.isArray(log))throw Error(err.log);
    if(log.length>LIMIT)throw Error(err.limit);
    for(const raw of log){
      if(++count>LIMIT*10)throw Error(err.input);
      const op=validate(raw),key=op.actor+':'+op.clock,prev=map.get(key),next=reconcile(prev,op);
      map.set(key,next);
      if(map.size>LIMIT)throw Error(err.limit);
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
/* append 公共内核：推进时钟、组装并校验新操作；字段拼装交给各实例的 build。 */
function appendCore(safe,floor,at,build){
  let max=Number.isSafeInteger(floor)&&floor>0?floor:0;
  for(const op of safe)max=Math.max(max,op.clock);
  if(max>=MAX_CLOCK)throw Error(err.exhausted);
  const ts=Number.isFinite(at)?Math.round(at):Date.now();
  return merge(safe,[validate(build(max+1,ts))]);
}
function materialize(log){
  const latest=new Map();
  for(const op of merge(log))latest.set(op[cfg.key],op);
  return cfg.project([...latest.values()].filter(x=>x.kind==='add'));
}
/* 同一条目只保留最新一条操作：反复增删不会把日志撑大。 */
function compact(log){
  const latest=new Map();
  for(const op of merge(log))latest.set(op[cfg.key],op);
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
return {validate,merge,stamp,materialize,compact,prune,newest,appendCore};
}
return makeOpLog;
})();
const CORE=(function(){
/* Internal prototype only. No Google APIs, no user data, not integrated in userscript. */
const api=OPLOG({
  limit:100000,
  shape:'actor,clock,id,kind,title',
  shapeAt:'actor,at,clock,id,kind,title',
  key:'id',
  err:{shape:'Invalid operation shape',actor:'Invalid device id',clock:'Invalid clock',kind:'Invalid operation kind',at:'Invalid timestamp',log:'Invalid operation log',limit:'Operation limit exceeded',input:'Input limit exceeded',collision:'Operation identity collision',exhausted:'Clock exhausted'},
  head:function(op){ if(typeof op.id!=='string'||!/^\d{1,32}$/.test(op.id))throw Error('Invalid video id'); },
  tail:function(op){ if(typeof op.title!=='string'||op.title.length>200|| (op.kind==='remove'&&op.title!==''))throw Error('Invalid title'); },
  out:function(op){ return {actor:op.actor,clock:op.clock,id:op.id,kind:op.kind,title:op.title}; },
  project:function(adds){ return adds.map(x=>({id:x.id,title:x.title})).sort((a,b)=>a.id.localeCompare(b.id)); }
});
api.append=function(log,actor,id,kind,title,at,floor){
  const safe=api.merge(log);
  return api.appendCore(safe,floor,at,function(clock,ts){
    return {actor,clock,id:String(id),kind,title:kind==='remove'?'':String(title||'影片 #'+id).slice(0,200),at:ts};
  });
};
return api;
})();
const UBL=(function(){
/* Internal prototype for search-result block rules (uBlacklist compatible text).
   Only additive/removal operations over rule lines; no network, no page data. */
const MAX_LINE=300;
const api=OPLOG({
  limit:20000,
  shape:'actor,clock,kind,line',
  shapeAt:'actor,at,clock,kind,line',
  key:'line',
  err:{shape:'Invalid rule operation',actor:'Invalid device id',clock:'Invalid clock',kind:'Invalid operation kind',at:'Invalid timestamp',log:'Invalid rule log',limit:'Rule operation limit exceeded',input:'Input limit exceeded',collision:'Rule operation collision',exhausted:'Clock exhausted'},
  tail:function(op){ if(typeof op.line!=='string'||!op.line||op.line.length>MAX_LINE)throw Error('Invalid rule line'); },
  out:function(op){ return {actor:op.actor,clock:op.clock,kind:op.kind,line:op.line}; },
  project:function(adds){ return adds.map(x=>x.line); }
});
api.append=function(log,actor,kind,line,at){
  const safe=api.merge(log);
  return api.appendCore(safe,0,at,function(clock,ts){
    return {actor,clock,kind,line:String(line),at:ts};
  });
};
api.LIMIT=20000; api.MAX_LINE=MAX_LINE;
return api;
})();
const PROG=(function(){
/* 观看进度内核（跨站续看）。与 CORE/UBL 的 add/remove 集合语义不同：进度是
   「同一部片只保留最新一条」的覆盖值，合并按 updatedAt 取新（LWW），
   删除用 cleared 墓碑防止旧快照把已清除的进度带回来。纯逻辑、无网络、无 DOM，
   供模块 P 与 Drive 快照校验共用。 */
const MAX_ENTRIES=2000, MAX_CLEARED=5000, MAX_TITLE=200, MAX_KEY=100;
const MAX_STAMP=4102444800000;
const SITES=['gqc','ncat','didahd','dyrs'];
function cleanTitle(raw){
  let t=String(raw==null?'':raw).replace(/[\u{1D400}-\u{1D7FF}]+/gu,' ');
  t=t.replace(/可可影视\S*|[\w.-]*kekys[\w.-]*/gi,' ');
  t=t.replace(/\s*第\d+[集话季部]$/,'').trim();
  t=t.replace(/(?:\s*[-–—|｜_]\s*(?:嘀嗒影视|网飞猫|共青春影院|电影人生|合集|超清\S*|高清\S*|流畅\S*|独家\S*|蓝光\S*|极速\S*|线路\d*|网盘\S*))+\s*(?:(?:超清|高清|流畅|独家|蓝光|极速)\S*)?\s*$/u,'');
  t=t.replace(/\s*[-–—|｜_]\s*电影人生\s*$/,'');
  t=t.replace(/\s*[-–—]?\s*(?:电影|动漫|电视剧|综艺|短剧)?全集[-–—]未删减高清在线免费观看.*$/,'');
  t=t.replace(/[-_|｜\s]*(?:高清)?免费在线观看.*$/,'');
  t=t.replace(/[-_|｜\s]*(?:未删减)?高清在线.*$/,'');
  t=t.replace(/(?:^|\s)[.．·、,，:：;；~～\-—_]+(?=\s|$)/g,' ');
  t=t.replace(/\s+/g,' ').replace(/[-_|｜\s]+$/,'').trim();
  return t.slice(0,MAX_TITLE);
}
function episodeFromIndex(raw){
  const n=parseInt(raw,10);
  return Number.isFinite(n)?Math.max(1,n+1):1;
}
function makeKey(title){
  let t=cleanTitle(title);
  t=t.replace(/[\uFF01-\uFF5E]/g,function(c){return String.fromCharCode(c.charCodeAt(0)-0xFEE0);});
  t=t.toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  return t.slice(0,MAX_KEY);
}
function validateEntry(e){
  if(!e||typeof e!=='object'||Array.isArray(e))throw Error('Invalid progress entry');
  const keys=Object.keys(e).sort().join(',');
  if(keys!=='dur,ep,key,pos,site,siteId,title,updatedAt')throw Error('Invalid progress entry');
  if(typeof e.key!=='string'||!/^[\p{L}\p{N}]{1,100}$/u.test(e.key))throw Error('Invalid progress key');
  if(typeof e.title!=='string'||!e.title||e.title.length>MAX_TITLE)throw Error('Invalid progress title');
  if(!Number.isSafeInteger(e.ep)||e.ep<1||e.ep>100000)throw Error('Invalid episode');
  if(!Number.isFinite(e.pos)||e.pos<0||e.pos>864000)throw Error('Invalid position');
  if(!Number.isFinite(e.dur)||e.dur<0||e.dur>864000)throw Error('Invalid duration');
  if(!SITES.includes(e.site))throw Error('Invalid site');
  if(typeof e.siteId!=='string'||!/^\d{1,32}$/.test(e.siteId))throw Error('Invalid site id');
  if(!Number.isFinite(e.updatedAt)||e.updatedAt<0||e.updatedAt>MAX_STAMP)throw Error('Invalid timestamp');
  return {key:e.key,title:e.title,ep:e.ep,pos:Math.round(e.pos),dur:Math.round(e.dur),site:e.site,siteId:e.siteId,updatedAt:Math.round(e.updatedAt)};
}
function validateCleared(c){
  if(!c||typeof c!=='object'||Array.isArray(c))throw Error('Invalid cleared entry');
  if(Object.keys(c).sort().join(',')!=='key,updatedAt')throw Error('Invalid cleared entry');
  if(typeof c.key!=='string'||!/^[\p{L}\p{N}]{1,100}$/u.test(c.key))throw Error('Invalid cleared key');
  if(!Number.isFinite(c.updatedAt)||c.updatedAt<0||c.updatedAt>MAX_STAMP)throw Error('Invalid timestamp');
  return {key:c.key,updatedAt:Math.round(c.updatedAt)};
}
function validateSnapshot(doc){
  if(!doc||typeof doc!=='object'||Array.isArray(doc))throw Error('Invalid progress snapshot');
  if(Object.keys(doc).sort().join(',')!=='cleared,entries,schema')throw Error('Invalid progress snapshot');
  if(doc.schema!=='vtb-progress-snapshot-v1')throw Error('Invalid progress snapshot');
  if(!Array.isArray(doc.entries)||doc.entries.length>MAX_ENTRIES)throw Error('Invalid progress entries');
  if(!Array.isArray(doc.cleared)||doc.cleared.length>MAX_CLEARED)throw Error('Invalid cleared entries');
  const entries=doc.entries.map(validateEntry);
  const cleared=doc.cleared.map(validateCleared);
  return mergeSnapshot({schema:'vtb-progress-snapshot-v1',entries,cleared});
}
function better(a,b){
  if(!a)return b;
  if(!b)return a;
  if(a.updatedAt!==b.updatedAt)return a.updatedAt>b.updatedAt?a:b;
  if(a.ep!==b.ep)return a.ep>b.ep?a:b;
  if(a.pos!==b.pos)return a.pos>b.pos?a:b;
  return JSON.stringify(a)>=JSON.stringify(b)?a:b;
}
function mergeSnapshot(){
  const byKey=new Map(), byCleared=new Map();
  for(let i=0;i<arguments.length;i++){
    const doc=arguments[i];
    if(!doc)continue;
    const entries=Array.isArray(doc.entries)?doc.entries:[];
    const cleared=Array.isArray(doc.cleared)?doc.cleared:[];
    if(entries.length>MAX_ENTRIES||cleared.length>MAX_CLEARED)throw Error('Progress snapshot too large');
    for(const raw of entries){
      const e=validateEntry(raw);
      byKey.set(e.key,better(byKey.get(e.key),e));
    }
    for(const raw of cleared){
      const c=validateCleared(raw);
      const prev=byCleared.get(c.key);
      if(!prev||c.updatedAt>prev.updatedAt)byCleared.set(c.key,c);
    }
  }
  const entries=[];
  for(const e of byKey.values()){
    const tomb=byCleared.get(e.key);
    if(tomb&&tomb.updatedAt>=e.updatedAt)continue;
    entries.push(e);
  }
  entries.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  const cleared=[...byCleared.values()].sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  return {schema:'vtb-progress-snapshot-v1',entries,cleared};
}
function upsert(doc,entry){
  return mergeSnapshot(doc,{schema:'vtb-progress-snapshot-v1',entries:[entry],cleared:[]});
}
function removeKey(doc,key,updatedAt){
  const k=makeKey(key)||String(key||'');
  if(!/^[\p{L}\p{N}]{1,100}$/u.test(k))throw Error('Invalid progress key');
  const at=Number.isFinite(updatedAt)?Math.round(updatedAt):Date.now();
  return mergeSnapshot(doc,{schema:'vtb-progress-snapshot-v1',entries:[],cleared:[{key:k,updatedAt:at}]});
}
function find(doc,key){
  const k=makeKey(key);
  if(!k||!doc||!Array.isArray(doc.entries))return null;
  return doc.entries.find(e=>e.key===k)||null;
}
function empty(){return {schema:'vtb-progress-snapshot-v1',entries:[],cleared:[]};}
return {cleanTitle,makeKey,episodeFromIndex,validateEntry,validateSnapshot,mergeSnapshot,upsert,removeKey,find,empty,MAX_ENTRIES,MAX_CLEARED};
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
const progCore=PROG;
const SCHEMA='vtb-sync-snapshot-v1';
const RULE_SCHEMA='vtb-ubl-snapshot-v1';
const PROG_SCHEMA='vtb-progress-snapshot-v1';
const LIB_SCHEMA='vtb-library-snapshot-v1';
const LIB_MAX_BYTES=4*1024*1024;
function libDigest(s){if(typeof s!=='string'||!/^[a-f0-9]{64}$/.test(s))throw Error('Invalid library digest');}
function buildWorker(request,token,folder,account,sha256){
  if(typeof folder!=='string'||!/^[\w-]{1,256}$/.test(folder))throw Error('Invalid authorized folder');
  if(typeof account!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(account))throw Error('Invalid Google account identifier');
  if(typeof sha256!=='function')throw Error('Hash implementation missing');
  const drive=new DriveTransport(request,token), allowed=new Map(), ruleAllowed=new Set(), progAllowed=new Set(), libAllowed=new Set();
  function keys(obj,expected,alt){if(!obj||Array.isArray(obj)||typeof obj!=='object'){throw Error('Invalid worker command');}const shape=Object.keys(obj).sort().join(',');if(shape!==expected&&shape!==alt)throw Error('Invalid worker command');}
  // 影片黑名单快照按站点分池（appProperties 值区分）；旧命令不带池，沿用 v1 池。
  const POOL_DEFAULT='v1';
  function poolOf(cmd){if(cmd.pool===undefined)return POOL_DEFAULT;if(typeof cmd.pool!=='string'||!/^[A-Za-z0-9_-]{1,40}$/.test(cmd.pool))throw Error('Invalid pool');return cmd.pool;}
  // 文件名带站点标签，在 Drive 里一眼能看出是哪站的数据；同步匹配只认 appProperties，改名不影响已有文件与兼容。
  const POOL_LABELS={v1:'共青春影院','ncat-v1':'网飞猫','didahd-v1':'嘀嗒影视','dyrs-v1':'电影人生'};
  function poolLabel(pool){return POOL_LABELS[pool]||pool;}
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
  async function validatedProgressSnapshot(doc,digest){
    const clean=progCore.validateSnapshot(doc);
    if(await sha256(JSON.stringify(clean))!==digest)throw Error('Progress checksum mismatch');return clean;
  }
  // Pages 整理库快照：整库 + 屏蔽名单 + 观看记录。校验只认这一种形状，
  // 避免网页往 Drive 里塞任意 JSON；摘要由页面按 UTF-8 字节算，写盘前重算。
  function validatedLibraryDoc(doc){
    if(!doc||typeof doc!=='object'||Array.isArray(doc)||Object.keys(doc).sort().join(',')!=='blacklist,items,overlays,schema,version')throw Error('Invalid library backup');
    if(doc.schema!==LIB_SCHEMA||doc.version!==1)throw Error('Invalid library backup version');
    if(!Array.isArray(doc.items)||doc.items.length>5000)throw Error('Invalid library items');
    if(!Array.isArray(doc.blacklist)||doc.blacklist.length>20000)throw Error('Invalid library blacklist');
    for(const x of doc.items){if(!x||typeof x!=='object'||Array.isArray(x)||typeof x.id!=='string'||typeof x.title!=='string')throw Error('Invalid library item');}
    for(const x of doc.blacklist){if(typeof x!=='string'||!x||x.length>100)throw Error('Invalid library blacklist key');}
    const ov=doc.overlays;
    if(!ov||typeof ov!=='object'||Array.isArray(ov)||Object.keys(ov).sort().join(',')!=='blacklist,progress')throw Error('Invalid library overlays');
    if(!Array.isArray(ov.blacklist)||ov.blacklist.length>20000||!Array.isArray(ov.progress)||ov.progress.length>2000)throw Error('Invalid library overlays');
    for(const x of ov.blacklist){if(!x||typeof x!=='object'||Array.isArray(x)||typeof x.id!=='string'||!/^\d{1,32}$/.test(x.id)||typeof x.title!=='string'||!Number.isFinite(x.at))throw Error('Invalid library blocked film');}
    for(const x of ov.progress){if(!x||typeof x!=='object'||Array.isArray(x)||typeof x.key!=='string'||typeof x.title!=='string'||!Number.isFinite(x.updatedAt))throw Error('Invalid library progress entry');}
    return doc;
  }
  return async function(command){
    if(!command||typeof command.action!=='string')throw Error('Invalid worker command');
    if(command.action==='identity'){keys(command,'action');return {account,folder};}
    if(command.action==='list'){
      keys(command,'action','action,pool');const pool=poolOf(command);
      const files=await drive.listSnapshots(folder,'vtbSnapshot',pool);
      for(const f of files){if(!f.appProperties||f.appProperties.vtbSnapshot!==pool||!/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest||''))throw Error('Invalid backup metadata');allowed.set(f.id,pool);}
      return files.map(f=>({id:f.id,modifiedTime:f.modifiedTime||'',appProperties:{vtbSnapshot:pool,vtbDigest:f.appProperties.vtbDigest}}));
    }
    if(command.action==='read'){
      keys(command,'action,id','action,id,pool');const pool=poolOf(command);
      if(allowed.get(command.id)!==pool)throw Error('Backup is not in authorized folder');
      const all=await drive.listSnapshots(folder,'vtbSnapshot',pool),file=all.find(x=>x.id===command.id);
      if(!file||!file.appProperties||file.appProperties.vtbSnapshot!==pool)throw Error('Backup no longer in folder');
      return validatedSnapshot(await drive.readSnapshot(command.id),file.appProperties.vtbDigest);
    }
    if(command.action==='create'){
      keys(command,'action,digest,snapshot','action,digest,pool,snapshot');const pool=poolOf(command);
      const clean=await validatedSnapshot(command.snapshot,command.digest);
      return drive.createSnapshot(folder,clean,command.digest,{name:'视频工具箱-屏蔽规则-'+poolLabel(pool),propKey:'vtbSnapshot',propValue:pool});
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
      return drive.createSnapshot(folder,clean,command.digest,{name:'视频工具箱-搜索屏蔽规则-全局',propKey:'vtbUbl',propValue:'v1'});
    }
    // 只允许删除本类型、本文件夹内的旧快照（用于清理过期的解除记录）。
    if(command.action==='delete'){
      keys(command,'action,id','action,id,pool');const pool=poolOf(command);
      if(allowed.get(command.id)!==pool)throw Error('Backup is not in authorized folder');
      await drive.deleteSnapshot(command.id);allowed.delete(command.id);return {deleted:true};
    }
    if(command.action==='rulesDelete'){
      keys(command,'action,id');if(!ruleAllowed.has(command.id))throw Error('Rules backup is not in authorized folder');
      await drive.deleteSnapshot(command.id);ruleAllowed.delete(command.id);return {deleted:true};
    }
    // 观看进度：全局一份（不按站分池），因为它就是为跨站续看设计的；片名归一化键保证各站不串号。
    if(command.action==='progressList'){
      keys(command,'action');const files=await drive.listSnapshots(folder,'vtbProgress','v1');progAllowed.clear();
      for(const f of files){
        if(!f.appProperties||f.appProperties.vtbProgress!=='v1'||!/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest||''))throw Error('Invalid progress metadata');
        progAllowed.add(f.id);
      }
      return files.map(f=>({id:f.id,modifiedTime:f.modifiedTime||'',appProperties:{vtbProgress:'v1',vtbDigest:f.appProperties.vtbDigest}}));
    }
    if(command.action==='progressRead'){
      keys(command,'action,id');if(!progAllowed.has(command.id))throw Error('Progress backup is not in authorized folder');
      const all=await drive.listSnapshots(folder,'vtbProgress','v1'),file=all.find(x=>x.id===command.id);
      if(!file||!file.appProperties||file.appProperties.vtbProgress!=='v1')throw Error('Progress backup no longer in folder');
      return validatedProgressSnapshot(await drive.readSnapshot(command.id),file.appProperties.vtbDigest);
    }
    if(command.action==='progressCreate'){
      keys(command,'action,digest,snapshot');const clean=await validatedProgressSnapshot(command.snapshot,command.digest);
      return drive.createSnapshot(folder,clean,command.digest,{name:'视频工具箱-观看进度-全局',propKey:'vtbProgress',propValue:'v1'});
    }
    if(command.action==='progressDelete'){
      keys(command,'action,id');if(!progAllowed.has(command.id))throw Error('Progress backup is not in authorized folder');
      await drive.deleteSnapshot(command.id);progAllowed.delete(command.id);return {deleted:true};
    }
    // 影片整理库：全局一份，页面自己算摘要，worker 只认已列出的本类型文件。
    if(command.action==='libList'){
      keys(command,'action');const files=await drive.listSnapshots(folder,'vtbLibrary','v1');libAllowed.clear();
      for(const f of files){
        if(!f.appProperties||f.appProperties.vtbLibrary!=='v1'||!/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest||''))throw Error('Invalid library metadata');
        libAllowed.add(f.id);
      }
      return files.map(f=>({id:f.id,modifiedTime:f.modifiedTime||'',appProperties:{vtbLibrary:'v1',vtbDigest:f.appProperties.vtbDigest}}));
    }
    if(command.action==='libRead'){
      keys(command,'action,id');if(!libAllowed.has(command.id))throw Error('Library backup is not in authorized folder');
      const all=await drive.listSnapshots(folder,'vtbLibrary','v1'),file=all.find(x=>x.id===command.id);
      if(!file||!file.appProperties||file.appProperties.vtbLibrary!=='v1')throw Error('Library backup no longer in folder');
      const doc=validatedLibraryDoc(await drive.readSnapshot(command.id));
      if(await sha256(JSON.stringify(doc))!==file.appProperties.vtbDigest)throw Error('Library backup checksum mismatch');
      return doc;
    }
    if(command.action==='libCreate'){
      keys(command,'action,digest,snapshot');libDigest(command.digest);
      if(typeof command.snapshot!=='string'||command.snapshot.length>LIB_MAX_BYTES-2048)throw Error('Invalid library snapshot');
      let clean=null;try{clean=JSON.parse(command.snapshot);}catch(e){throw Error('Invalid library snapshot JSON');}
      clean=validatedLibraryDoc(clean);
      if(JSON.stringify(clean)!==command.snapshot)throw Error('Library backup is not canonical');
      if(await sha256(command.snapshot)!==command.digest)throw Error('Library checksum mismatch');
      return drive.createSnapshot(folder,clean,command.digest,{name:'视频工具箱-影片整理库-全局',propKey:'vtbLibrary',propValue:'v1'});
    }
    if(command.action==='libDelete'){
      keys(command,'action,id');if(!libAllowed.has(command.id))throw Error('Library backup is not in authorized folder');
      await drive.deleteSnapshot(command.id);libAllowed.delete(command.id);return {deleted:true};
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
function createSync({send,store,legacy,lock,sha256,actor,getResolution,pool}){
 if(typeof send!=='function'||!store||!legacy||typeof lock!=='function'||typeof sha256!=='function'||!/^[a-f0-9]{32}$/.test(actor))throw Error('Invalid sync setup');
 if(pool!==undefined&&!(typeof pool==='string'&&/^[A-Za-z0-9_-]{1,40}$/.test(pool)))throw Error('Invalid sync pool');
 // 云端快照按站点分池：只有同池（同网站）的快照会被读取、合并与清理；不带池的旧命令沿用 v1 池。
 const call=(cmd)=>pool===undefined?send(cmd):send(Object.assign({},cmd,{pool}));
 let inflight=null;
 async function perform(){
  const identity=await send({action:'identity'});if(!identity||typeof identity.account!=='string'||typeof identity.folder!=='string')throw Error('Google identity unavailable');
  const files=await call({action:'list'});if(!Array.isArray(files))throw Error('Cloud listing invalid');
  const logs=[];for(const f of files){
    if(!f||typeof f.id!=='string'||!f.appProperties||!/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest||''))throw Error('Cloud metadata invalid');
    const doc=await call({action:'read',id:f.id});if(!doc||doc.schema!==SCHEMA||!Array.isArray(doc.operations))throw Error('Cloud snapshot invalid');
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
  if(!files.some(f=>f.appProperties.vtbDigest===digest))created=await call({action:'create',snapshot,digest});
  // 旧快照可能还留着过期的解除记录，成功写入后只保留最新一份，避免它们被重新合并。
  for(const f of files){
    if(created&&f.id===created.id)continue;
    if(f.appProperties.vtbDigest===digest)continue;
    try{await call({action:'delete',id:f.id});}catch(_){}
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
 * 看视频与长网页全家桶，按代码中的模块编号：
 *   A 破音修复 + 声音守护 + 屏幕常亮 —— 自动把站内过旧的 hls.js（<1.6.0）换成新版，根治
 *     「机器人声 / 声音发哑」（Chromium bug 428740130）；若替换失败，
 *     「声音守护」会实时监听音频，一跑调就自动重建解码，无需刷新；
 *     视频播放时自动保持屏幕常亮，暂停/结束自动释放。
 *     hls.js 存为 @resource 按需求值（白名单视频站启动时、或站点交出旧版 Hls 时），
 *     不再用 @require 在每个页面全量求值 624KB。
 *   B 画面调整 —— 在设置抽屉里调：缩放 / 拉伸 / 位移 / 旋转 / 翻转（含内嵌框视频）。
 *   C YT 原声 —— YouTube 上强制播放创作者原始音轨，关闭 AI 自动配音。
 *   E YT 去广告 —— 同步 2026-12 AdGuard BaseFilter 与 uBlock Origin quick-fixes 最新上游规则：
 *     支持 oAEBogYBLg (oaeb) + eAFgAQ 参数轮转、SABR 0x0 假缓冲秒级恢复（无需强跳 RD 电台）、
 *     XHR/Fetch/PBJ/resolve_url 响应裁剪、SSAP 服务端拼接广告跳过、沙盒 iframe 防绕过与原生 toString 伪装。
 *   F 自动滚屏（Auto Scroll 增强版）—— 全站智能悬浮「↑ 回顶部 / ↓ 回底部」双按钮：
 *     点击平滑直达顶/底（连点秒达）、悬停自动匀速滚屏（2~100 无级调速）、支持现代 SPA 内层滚动容器、
 *     支持无限加载瀑布流持续下滑、全屏看视频自动隐藏、支持预设位置切换与按住自由拖拽。
 *   G 影片黑名单 / H 影片列表自动翻页 —— 共青春影院、网飞猫、嘀嗒影视与电影人生（见下）。
 *   O 电影人生页面整理 —— 左侧导览贴边抽屉（悬停滑出）、右侧二维码、回顶钮与公告喇叭移除（仅电影人生）。
 *   I~K Google 工具 —— 搜索页公共层、uBlacklist 式搜索屏蔽、结果无限翻页（见下）。
 *   L 云端连接 —— Google Drive 一次授权、整个浏览器复用（见下）。
 *   M 影院模式网页全屏 / N 首页过滤 —— 仅 YouTube（见下）。
 *   D 设置中心 —— 悬浮球 + 设置抽屉；另有 Arena AI 组件：自动点「继续工作」与 txt.jpg 输入框（仅 arena.ai）。
 * 生效范围：A·B·F 全站生效（YouTube 原生流自动跳过 hls 替换）；C·E·M·N 仅在 YouTube 生效；
 *   G·H 仅在四个影片站、O 仅在电影人生，I~K 仅在 Google 搜索页，Arena 组件仅在 arena.ai 生效。
 *   声音守护默认只在 DEFAULT_HOSTS 名单内的站点运行。
 * 模块 M · YouTube 影院模式 = 网页全屏：打开影院模式后播放器铺满第一屏，继续往下滚就能看到简介和评论区；
 *   新版 full-bleed 布局会把 title/简介叠在画面上，这里统一改回「播放器在上、简介评论在下」的排版；
 *   顶栏隐藏、鼠标移到顶部才出现，Esc 临时退出（再点一次影院模式即恢复）。
 *   配置键：vtb_yt_webfs_off（值为 1 关闭）。
 * 模块 N · YouTube 首页过滤：首页/订阅页自动隐藏看过的（缩略图有进度条）和会员专享（标题旁有会员徽章）的影片；
 *   「显示看过的 / 显示会员专享」两个切换按钮放在工具箱的 YouTube 面板里（不再占首页列表上方），点一下可临时显示。
 *   同在首页/订阅页生效的还有两个推广搁架（始终隐藏、无开关）：会员福利推广区、以及「游戏大本营」
 *   （YouTube Playables 游戏架，靠 mini-game 卡片 / is-mini-game-card-shelf / /playables 链接识别，标题兜底）；
 *   /playables 专页本身不在 eligible() 的影片过滤范围内，不受影响；左侧栏的「游戏大本营」入口
 *   （展开 / 迷你两种形态）则在所有 YouTube 页面隐藏。
 *   配置键：vtb_yt_hide_watched_off、vtb_yt_hide_members_off（值为 1 即不隐藏）。
 *
 * 模块 D · 设置：页面右侧有一个贴边小圆球，点它打开「工具箱设置」，点击各功能图标展开对应面板；
 *   每个功能的开关和详细设置均在对应面板中。
 *   抽屉顶部「显示全部功能」开关：默认隐藏当前网页不适用的图标，需要时点开即可显示全部。
 *   圆球平时有一半藏在浏览器右边，鼠标靠近时慢慢滑出来（不放大），点一下就展开设置；
 *   按住可上下拖动换位置（每个网站分别记住）。
 *   设置按域名分别存储。高级用户仍可用 localStorage 直接改键值：
 *   hlsfix_off / hlsfix_nosleep_off / vt_off / ytorig_off / ytad_off / vtb_sc_off（值为 1 即关闭），
 *   vtb_sc_hover_off / vtb_sc_speed / vtb_sc_pos / vtb_sc_xy（自动滚屏配置），
 *   hlsfix_debug（值为 1 开启日志），hlsfix_hosts（JSON 名单，由守护开关自动维护），
 *   vtb_ball_y（圆球竖直位置，像素）、vtb_yt_webfs_off（值为 1 关闭影院模式网页全屏）。
 *
 * 安装：Tampermonkey → 新建或覆盖原「视频工具箱」脚本 → 粘贴本文件全部内容 → 保存，
 *       请同时禁用独立的 hlsfix / 变压器 / YT 原声 / Ad＄Guard YT 7Shield / Auto Scroll 等旧脚本或扩展。
 *       请保持 Tampermonkey「在 iframe 中也运行」为开启状态。
 * 影片黑名单（共青春影院 / 网飞猫 / 嘀嗒影视 / 电影人生）：列表卡片点「屏蔽」，或在详情/播放页打开「影片黑名单」标记当前影片。
 *   按影片编号屏蔽整部作品，隐藏列表卡片而不阻止直接访问，名单仅保存在当前网站浏览器本地。
 *   卡片「屏蔽」按钮旁会附带显示看到的集数与目前更新的集数（观看进度有记录、或卡片自带更新信息时才显示）。
 *   「暂时显示已屏蔽影片」可在列表标框预览，点卡片上的解除按钮撤销误屏蔽；刷新后自动恢复隐藏。
 * 影片列表自动翻页（共青春影院 /vodshow/、网飞猫 /show/、嘀嗒影视 /type/ 与 /show/、电影人生 /dianying.html 等频道页）：
 *   接近列表末尾时追加下一页，并保留原分页供备用。配置键：vtb_gqc_pager_off（值为 1 即暂停）。
 * 电影人生页面整理（模块 O）：左侧频道导览默认收起为贴边抽屉，鼠标移到窗口左缘滑出、移开自动收回，
 *   下方内容不再预留 16rem 空位；右下角「扫码访问手机端」二维码、回顶按钮与右侧点击弹公告的蓝色喇叭悬浮钮一并移除。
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
   GM_setValue(RESULT,{status,reason:reason||'',silent:!!silentAuth,at:Date.now(),nonce:random()});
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
       const about=await request({method:'GET',url:'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)',headers:{Authorization:'Bearer '+token}});
       const aboutUser=about.status===200?JSON.parse(about.text).user:{};
       const acc=(aboutUser&&aboutUser.permissionId)||'';
       const em=(aboutUser&&typeof aboutUser.emailAddress==='string'&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(aboutUser.emailAddress)&&aboutUser.emailAddress.length<=254)?aboutUser.emailAddress:'';
       if(/^[A-Za-z0-9_-]{1,256}$/.test(acc||'')&&/^[A-Za-z0-9_-]{1,256}$/.test(folderId||''))GM_setValue('vtb_drive_scope_v1',{account:acc,folder:folderId,email:em});
     }catch(_){}
     report(state);
   }catch(e){report('error',e&&e.message||'连接未完成');}
 }
 // 令牌与结果在 report() 里先写进 GM 存储，连接成功即可关页，不必倒数；
 // 用户主动发起的失败仍留在原地，让人看清状态。
 function closeNow(headline,note){
   try{window.close();}catch(_){}
   setTimeout(()=>sayCallback(headline||'连接完成，可以关闭这个标签页',note||'浏览器不允许脚本关闭它，手动关掉即可。'),400);
 }
 if(callback){
   dressCallbackPage();
   callbackTop().finally(()=>{
     if(authFailed){
       sayCallback('授权未完成',silentAuth?'静默续期没拿到新令牌；这个后台标签页会自行关闭，回到工具箱手动点「连接 Google」即可。':'这个标签页不会自动关闭；处理完再手动关闭即可。');
       // 静默续期是工具箱自己开的页面，失败也别把它留在标签栏里。
       if(silentAuth)closeNow('授权未完成（静默续期）','静默续期没拿到新令牌，回到工具箱手动点「连接 Google」即可。');
       return;
     }
     closeNow();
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
   if(silent){
     url.searchParams.set('prompt','none');
     try{
       const sc=GM_getValue('vtb_drive_scope_v1',null);
       const em=sc&&typeof sc.email==='string'?sc.email:'';
       if(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)&&em.length<=254)url.searchParams.set('login_hint',em);
     }catch(_){}
   }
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
     // Google 明确要求重新授权时不再反复静默尝试，避免每次同步都弹后台标签页；
     // 但静默续期失败不算「断开」：授权记录可能还在（多账号未选中、后台页没跑起来等），
     // 清掉标记只会让面板每次访问都逼用户手动重登，之后再静默试一次就可能成功。
     if(!v.silent&&/重新授权|interaction_required|login_required/i.test(String(v.reason||'')))markDisconnected();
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
     const em=typeof sc.email==='string'&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sc.email)&&sc.email.length<=254?sc.email:'';
     return ID_OK.test(sc.account)&&ID_OK.test(sc.folder)?{account:sc.account,folder:sc.folder,email:em}:null;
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
     const about=await request({method:'GET',url:'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,permissionId)',headers:{Authorization:'Bearer '+t.token}});
     const aboutUser=about.status===200?JSON.parse(about.text).user:{};
     const acc=(aboutUser&&aboutUser.permissionId)||'';
     const em=(aboutUser&&typeof aboutUser.emailAddress==='string'&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(aboutUser.emailAddress)&&aboutUser.emailAddress.length<=254)?aboutUser.emailAddress:(function(){try{const sc0=GM_getValue('vtb_drive_scope_v1',null);return sc0&&typeof sc0.email==='string'?sc0.email:'';}catch(_){return '';}})();
     const q="trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='vtbFolder' and value='v1' }";
     const res=await request({method:'GET',url:'https://www.googleapis.com/drive/v3/files?'+new URLSearchParams({q:q,fields:'nextPageToken,files(id)',pageSize:'100'}),headers:{Authorization:'Bearer '+t.token}});
     if(res.status!==200)return false;
     const data=JSON.parse(res.text);
     const files=Array.isArray(data.files)?data.files:[];
     const folder=files.length===1&&!data.nextPageToken&&files[0]?files[0].id:'';
     if(!ID_OK.test(acc||'')||!ID_OK.test(folder||''))return false;
     GM_setValue('vtb_drive_scope_v1',{account:acc,folder:folder,email:em});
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

 // 静默续期刚失败过就别反复开后台页：同步轮询会每分钟触发一次 ensureSession，
 // 节流后失败只表现为一次明确报错，5 分钟后自动再试，不会刷标签页也不会逼用户立刻手动重登。
 const SILENT_TRY_KEY='vtb_silent_try_v1';
 function silentRecently(){
   try{return Date.now()-Number(GM_getValue(SILENT_TRY_KEY,0))<300000;}catch(_){return false;}
 }
 function markSilentTry(){try{GM_setValue(SILENT_TRY_KEY,Date.now());}catch(_){}}
 function silentSession(wait){
   markSilentTry();
   const ready=waitForLocal(Math.max(wait,20000));
   let listener=null;
   const failed=new Promise((resolve,reject)=>{
     listener=gm.listen(RESULT,(_k,_o,v,remote)=>{
       if(remote&&v&&v.status==='error'&&v.silent)reject(Error('Google 静默续期未完成：'+(v.reason||'')));
     });
   });
   startAuth(true);
   return Promise.race([ready,failed]).finally(()=>{
     if(listener!==null){try{gm.removeListener(listener);}catch(_){}}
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
   if(direct){
     const t=tokenNow();
     // 令牌剩不到 5 分钟就先静默续一发新令牌，免得同步到一半过期；续不上就用旧令牌先顶着。
     if(t&&linkedOnce()&&t.expires-Date.now()<300000&&!silentRecently()){
       return silentSession(wait).then(send=>{PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=send;notifyReady();return send;})
         .catch(()=>{PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=direct;notifyReady();return direct;});
     }
     PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=direct;notifyReady();return Promise.resolve(direct);
   }
   if(tokenNow()){
     // 有令牌但缺文件夹信息（旧版本留下的数据）：页面自己补齐后再直连。
     return repairScope().then(ok=>{
       const send=ok?localSend():null;
       if(send){PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=send;notifyReady();return send;}
       return legacySession(wait);
     });
   }
   if(linkedOnce()){
     // 授权记录还在浏览器里：开一个静默授权页拿新令牌，回调页会补齐令牌与文件夹信息。
     if(silentRecently())return Promise.reject(Error('Google 静默续期刚失败过，请稍等几分钟再试，或在工具箱点「检查续期」'));
     return silentSession(wait).then(send=>{PRIVATE_SYNC.session='local';PRIVATE_SYNC.send=send;notifyReady();return send;});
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

  // 版本号与 @version 联动：优先取脚本管理器报告的已安装版本（即元数据 @version），
  // 兜底字面量由测试断言必须与 @version 一致，防止再出现两处版本各自为政。
  var VTB_VERSION = (typeof GM_info !== 'undefined' && GM_info && GM_info.script && GM_info.script.version)
    ? GM_info.script.version
    : '3.35.44';

  var win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  if (!win || win.__VTB_BOOTED__) return;
  try {
    Object.defineProperty(win, '__VTB_BOOTED__', {
      value: VTB_VERSION, writable: false, enumerable: false, configurable: true
    });
  } catch (e) {
    try { win.__VTB_BOOTED__ = VTB_VERSION; } catch (e2) {}
  }

  // Arena AI：在 arena.ai/agent 等页面监听反馈框，自动点击可见的「继续工作」控件。
  // 同时遍历开放的 Shadow DOM；Tampermonkey 设置开关后需刷新页面以重新挂载/卸载监听。
  (function installArenaContinueTask() {
    var host = '';
    try { host = win.location.hostname.toLowerCase(); } catch (_) {}
    if (host !== 'arena.ai' && !host.endsWith('.arena.ai')) return;
    function report(status) {
      try { win.__VTB_ARENA_STATUS__ = status; } catch (_) {}
      try { document.dispatchEvent(new CustomEvent('__vtb_arena_status__', { detail: status })); } catch (_) {}
    }
    if (lsGet('vtb_arena_continue_off', '0') === '1') {
      report('自动点击已关闭；重新打开后刷新页面生效');
      return;
    }
    report('正在监听页面反馈，等待「继续工作」按钮');

    var clicked = new WeakSet();
    var observedRoots = new WeakSet();
    var observer;
    function visible(el) {
      try {
        if (!el.isConnected || el.disabled || el.getAttribute('aria-disabled') === 'true') return false;
        var style = win.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          style.opacity !== '0' && el.getClientRects().length > 0;
      } catch (_) { return false; }
    }
    function matchesLabel(el) {
      var labels = [];
      try {
        // 不用 innerText：它强制同步布局，流式输出时每个控件都算一遍会把主线程拖垮。
        labels.push(el.textContent, el.value, el.getAttribute('aria-label'), el.title);
      } catch (_) {}
      for (var i = 0; i < labels.length; i++) {
        var normalized = String(labels[i] || '').replace(/[\s\u200b\ufeff]+/g, '').toLowerCase();
        if (normalized.indexOf('继续工作') >= 0 || normalized.indexOf('继续任务') >= 0 ||
          normalized.indexOf('keepworking') >= 0 || normalized.indexOf('continuework') >= 0 || normalized.indexOf('continuetask') >= 0) return true;
      }
      return false;
    }
    function triggerClick(el) {
      if (!el || clicked.has(el)) return;
      clicked.add(el);
      try {
        el.click();
        report('检测到「继续工作」，已触发点击');
      } catch (_) {
        clicked.delete(el);
        report('检测到「继续工作」，但点击失败');
      }
    }
    function observeRoot(root) {
      if (!root || observedRoots.has(root)) return;
      observedRoots.add(root);
      try { observer.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label', 'disabled', 'style', 'class'] }); } catch (_) {}
    }
    var CONTROL_SEL = 'button, [role="button"], input[type="button"], input[type="submit"], [tabindex="0"]';
    function checkControl(control) {
      if (!matchesLabel(control)) return;
      if (!visible(control)) { clicked.delete(control); return; }
      if (!clicked.has(control)) triggerClick(control);
      try { if (control.shadowRoot) scanShadowTree(control.shadowRoot); } catch (_) {}
    }
    function scanRoot(root) {
      var controls = [];
      try {
        // 增量扫描的根节点可能本身就是控件（aria-label / 文案就地变更），querySelectorAll 不含根。
        if (root.nodeType === 1 && root.matches && root.matches(CONTROL_SEL)) controls.push(root);
        var found = root.querySelectorAll(CONTROL_SEL);
        for (var f = 0; f < found.length; f++) controls.push(found[f]);
      } catch (_) { return; }
      for (var i = 0; i < controls.length; i++) checkControl(controls[i]);
      // 捕捉非语义按钮实现：只将精确文案的文本节点交给最近的按钮/可点击祖先。
      try {
        var walker = document.createTreeWalker(root, win.NodeFilter ? win.NodeFilter.SHOW_TEXT : 4);
        var node;
        while ((node = walker.nextNode())) {
          var normalizedNode = String(node.nodeValue || '').replace(/[\s\u200b\ufeff]+/g, '').toLowerCase();
          if (normalizedNode.indexOf('继续工作') < 0 && normalizedNode.indexOf('继续任务') < 0 &&
            normalizedNode.indexOf('keepworking') < 0 && normalizedNode.indexOf('continuework') < 0 && normalizedNode.indexOf('continuetask') < 0) continue;
          var parent = node.parentElement;
          if (!parent) continue;
          var target = parent.closest('button, [role="button"], input[type="button"], input[type="submit"], [tabindex="0"]') || parent;
          if (!visible(target)) { clicked.delete(target); continue; }
          if (!clicked.has(target)) triggerClick(target);
        }
      } catch (_) {}
    }
    function scanShadowTree(root) {
      observeRoot(root);
      scanRoot(root);
      var all;
      try { all = root.querySelectorAll('*'); } catch (_) { return; }
      for (var i = 0; i < all.length; i++) {
        try { if (all[i].shadowRoot) scanShadowTree(all[i].shadowRoot); } catch (_) {}
      }
    }
    function scan() {
      observeRoot(document);
      scanRoot(document);
      var all;
      try { all = document.querySelectorAll('*'); } catch (_) { return; }
      for (var i = 0; i < all.length; i++) {
        try { if (all[i].shadowRoot) scanShadowTree(all[i].shadowRoot); } catch (_) {}
      }
    }
    // 扫描合流：AI 流式输出会连发 mutation，逐条全量扫会把主线程打满。
    // 变更只扫增量子树并按 150ms 节流合并；全量扫描降级为定时兜底。
    var scanTimer = 0, lastScanAt = 0, fullScanQueued = false;
    var scopedRoots = new Set();
    function scheduleScan(root, full) {
      if (full || !root) fullScanQueued = true;
      else if (root.nodeType === 9) fullScanQueued = true;
      else if (root.nodeType === 1) scopedRoots.add(root);
      else return;
      if (scanTimer) return;
      var wait = Math.max(0, 150 - (Date.now() - lastScanAt));
      scanTimer = win.setTimeout(runScan, wait);
    }
    function runScan() {
      scanTimer = 0;
      lastScanAt = Date.now();
      var full = fullScanQueued;
      var roots = Array.prototype.slice.call(scopedRoots);
      fullScanQueued = false;
      scopedRoots.clear();
      if (full) { scan(); return; }
      for (var i = 0; i < roots.length; i++) {
        var root = roots[i];
        try {
          if (!root.isConnected) continue;
          scanRoot(root);
          var all = root.querySelectorAll('*');
          for (var j = 0; j < all.length; j++) {
            try { if (all[j].shadowRoot) scanShadowTree(all[j].shadowRoot); } catch (_) {}
          }
        } catch (_) {}
      }
    }
    try {
      observer = new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var rec = records[i];
          if (rec.type === 'childList') {
            var added = rec.addedNodes;
            for (var j = 0; j < added.length; j++) {
              var n = added[j];
              if (n.nodeType === 1) scheduleScan(n);
              else if (n.nodeType === 3 && n.parentElement) scheduleScan(n.parentElement);
            }
          } else if (rec.type === 'characterData') {
            if (rec.target && rec.target.parentElement) scheduleScan(rec.target.parentElement);
          } else if (rec.type === 'attributes' && rec.target) {
            scheduleScan(rec.target);
          }
        }
      });
    } catch (_) { return; }
    scan();
    // 低频兜底：部分 SPA 在元素插入后才挂开放 ShadowRoot，普通 DOM 观察器收不到该动作。
    try { win.setInterval(function () { if (!document.hidden) scheduleScan(null, true); }, 1200); } catch (_) {}
  })();

  // Arena AI：提供一个独立的复制输入框，将文本装入名为 txt.jpg 的纯文本文件并交给原生附件控件。
  // 用户需要检查附件预览并自行决定是否发送；文件扩展名是 .jpg，但内容不是 JPEG 图片。
  (function installArenaTextFileComposer() {
    var hostName = '';
    try { hostName = win.location.hostname.toLowerCase(); } catch (_) {}
    if (hostName !== 'arena.ai' && !hostName.endsWith('.arena.ai')) return;

    var host = null, input = null, status = null, uploadButton = null, target = null;
    var modeAnchor = null, toggleButton = null, widgetOpen = false;
    var scanTimer = 0, observer = null, scanQueued = false;

    function visible(el) {
      try {
        if (!el || !el.isConnected || el.closest('#vtb-arena-txtjpg')) return false;
        var cs = win.getComputedStyle(el), r = el.getBoundingClientRect();
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) !== 0 &&
          r.width > 80 && r.height > 18 && r.bottom > 0 && r.top < win.innerHeight;
      } catch (_) { return false; }
    }
    function walkRoots(root, callback, visited) {
      if (!root) return;
      visited = visited || new Set();
      if (visited.has(root)) return;
      visited.add(root);
      callback(root);
      var all = [];
      try { all = root.querySelectorAll('*'); } catch (_) { return; }
      for (var i = 0; i < all.length; i++) {
        try { if (all[i].shadowRoot) walkRoots(all[i].shadowRoot, callback, visited); } catch (_) {}
      }
    }
    function findComposer() {
      var candidates = [];
      walkRoots(document, function (root) {
        try {
          var found = root.querySelectorAll('textarea,[contenteditable="true"],[role="textbox"]');
          for (var i = 0; i < found.length; i++) {
            var el = found[i];
            if (!visible(el) || el.id === 'vtb-arena-txtjpg-input') continue;
            var label = [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('data-placeholder')].join(' ').toLowerCase();
            var rect = el.getBoundingClientRect();
            // Prefer prompt/composer fields; if the app changes its wording, use the lowest visible text field.
            var semantic = /prompt|message|ask|chat|发送|提问|输入/.test(label);
            candidates.push({ el: el, score: (semantic ? 100000 : 0) + rect.bottom });
          }
        } catch (_) {}
      });
      candidates.sort(function (a, b) { return b.score - a.score; });
      return candidates.length ? candidates[0].el : null;
    }
    function findModeControl(source) {
      if (!source) return null;
      var sourceRect = source.getBoundingClientRect(), sourceForm = null, best = null, bestScore = Infinity;
      try { sourceForm = source.closest('form'); } catch (_) {}
      walkRoots(document, function (root) {
        try {
          var controls = root.querySelectorAll('button,[role="button"],[role="combobox"],[aria-haspopup]');
          for (var i = 0; i < controls.length; i++) {
            var el = controls[i];
            if (!el || !el.isConnected || (toggleButton && el === toggleButton) || el.closest('#vtb-arena-txtjpg')) continue;
            var cs = win.getComputedStyle(el), rect = el.getBoundingClientRect();
            // Mode selectors are compact (~70px wide), so do not use the composer-field 80px minimum.
            if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0 || rect.width <= 20 || rect.height <= 18) continue;
            var text = String(el.innerText || el.textContent || '').replace(/[▼▾⌄⌃﹀︾]+/g, '').trim().toLowerCase().replace(/ /g, '');
            var exactModeText = /^(chat|agent)(mode)?$/.test(text);
            var isArenaModeControl = el.getAttribute('role') === 'combobox' && String(el.getAttribute('aria-label') || '').toLowerCase() === 'mode';
            // Arena labels this dropdown "Mode" while the selected visible value is Chat or Agent.
            if (!exactModeText) continue;
            var score = Math.abs(rect.top - sourceRect.bottom) - (isArenaModeControl ? 1000 : 0);
            try { if (sourceForm && sourceForm.contains(el)) score -= 300; } catch (_) {}
            if (score < bestScore) { best = el; bestScore = score; }
          }
        } catch (_) {}
      });
      return best;
    }
    function getModeTextRect(mode) {
      var textRect = null;
      try {
        var walker = document.createTreeWalker(mode, win.NodeFilter ? win.NodeFilter.SHOW_TEXT : 4);
        var node;
        while ((node = walker.nextNode())) {
          var raw = String(node.nodeValue || ''), match = raw.match(/chat|agent/i);
          if (!match) continue;
          var start = match.index, end = start + match[0].length;
          var range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, end);
          var rect = range.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) { textRect = rect; break; }
        }
      } catch (_) {}
      if (!textRect) return mode.getBoundingClientRect();
      // Include an adjacent small chevron if the mode dropdown renders it as an SVG.
      var right = textRect.right;
      try {
        var icons = mode.querySelectorAll('svg,[aria-hidden="true"]');
        for (var i = 0; i < icons.length; i++) {
          var iconRect = icons[i].getBoundingClientRect();
          if (iconRect.width > 0 && iconRect.height > 0 && iconRect.width <= 20 &&
            iconRect.left >= textRect.right - 2 && iconRect.left <= textRect.right + 24 &&
            iconRect.top < textRect.bottom + 5 && iconRect.bottom > textRect.top - 5) right = Math.max(right, iconRect.right);
        }
      } catch (_) {}
      return { left: textRect.left, right: right, top: textRect.top, bottom: textRect.bottom, height: textRect.height };
    }
    function copyAppearance(from, clone) {
      try {
        var cs = win.getComputedStyle(from), r = from.getBoundingClientRect();
        var props = ['font','fontFamily','fontSize','fontWeight','lineHeight','letterSpacing','color','backgroundColor',
          'border','borderRadius','boxShadow','padding','textAlign'];
        for (var i = 0; i < props.length; i++) clone.style[props[i]] = cs[props[i]];
        clone.style.boxSizing = 'border-box';
        clone.style.display = 'block';
        clone.style.width = '100%';
        clone.style.height = Math.max(56, Math.min(118, r.height)) + 'px';
        clone.style.minHeight = '56px';
        clone.style.maxHeight = '118px';
        clone.style.resize = 'vertical';
        clone.style.overflow = 'auto';
        clone.style.margin = '0';
        clone.style.outline = 'none';
        clone.style.setProperty('color', '#e5edf5', 'important');
        clone.style.setProperty('background-color', '#17222d', 'important');
        clone.style.setProperty('border-color', 'rgba(170,192,214,.28)', 'important');
        clone.style.setProperty('caret-color', '#8ee9d1', 'important');
        clone.style.setProperty('color-scheme', 'dark', 'important');
      } catch (_) {
        clone.style.cssText += 'box-sizing:border-box;width:100%;min-height:56px;height:72px;';
      }
    }
    function removeToggle() {
      if (toggleButton && toggleButton.parentNode) toggleButton.parentNode.removeChild(toggleButton);
      toggleButton = null;
      modeAnchor = null;
    }
    function ensureToggle(mode, source) {
      if (!toggleButton) {
        toggleButton = document.createElement('button');
        toggleButton.id = 'vtb-arena-txtjpg-toggle';
        toggleButton.type = 'button';
        toggleButton.textContent = '▤';
        toggleButton.title = '打开 txt.jpg 文字附件工具';
        toggleButton.setAttribute('aria-label', '打开或关闭 txt.jpg 文字附件工具');
        toggleButton.setAttribute('aria-expanded', widgetOpen ? 'true' : 'false');
        toggleButton.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;' +
          'width:28px;height:28px;margin:0 0 0 6px;padding:0;border:1px solid rgba(151,176,198,.30);' +
          'border-radius:8px;background:#17222d;color:#c9bcff;font:600 14px/1 sans-serif;cursor:pointer;' +
          'vertical-align:middle;box-shadow:0 2px 8px rgba(0,0,0,.22);';
        toggleButton.addEventListener('click', function (event) {
          event.preventDefault();
          event.stopPropagation();
          widgetOpen = !widgetOpen;
          toggleButton.setAttribute('aria-expanded', widgetOpen ? 'true' : 'false');
          scheduleScan();
          if (widgetOpen) win.setTimeout(function () { try { if (input) input.focus(); } catch (_) {} }, 50);
        });
      }
      if (toggleButton.parentNode !== document.body) document.body.appendChild(toggleButton);
      toggleButton.style.position = 'fixed';
      toggleButton.style.zIndex = '2147483001';
      if (mode) {
        // Position relative to the selector's bounding box instead of inserting into its flex row;
        // this keeps the icon beside the word and vertically centered, regardless of row spacing.
        var modeRect = getModeTextRect(mode);
        var left = modeRect.right + 6;
        if (left + 28 > win.innerWidth - 6) left = modeRect.left - 34;
        toggleButton.style.left = Math.max(6, Math.min(left, win.innerWidth - 34)) + 'px';
        toggleButton.style.top = Math.max(6, Math.min(modeRect.top + (modeRect.height - 28) / 2, win.innerHeight - 34)) + 'px';
        modeAnchor = mode;
      } else if (source) {
        var rect = source.getBoundingClientRect();
        modeAnchor = null;
        toggleButton.style.left = Math.max(8, Math.min(rect.right - 28, win.innerWidth - 36)) + 'px';
        toggleButton.style.top = Math.max(8, Math.min(rect.bottom + 7, win.innerHeight - 36)) + 'px';
      }
      toggleButton.setAttribute('aria-expanded', widgetOpen ? 'true' : 'false');
    }
    function createWidget(source) {
      host = document.createElement('div');
      host.id = 'vtb-arena-txtjpg';
      host.style.cssText = 'position:fixed;z-index:2147483000;display:none;box-sizing:border-box;padding:10px;' +
        'border:1px solid rgba(151,176,198,.22);border-radius:14px;background:rgba(13,20,28,.98);' +
        'box-shadow:0 10px 32px rgba(0,0,0,.48);font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#e5edf5;';
      var title = document.createElement('div');
      title.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 7px;font-size:12px;font-weight:600;color:#c9bcff;';
      var titleText = document.createElement('span');
      titleText.textContent = '文字文件上传 · txt.jpg（纯文本内容，非 JPEG 图片）';
      var closeButton = document.createElement('button');
      closeButton.type = 'button';
      closeButton.textContent = '×';
      closeButton.title = '收起';
      closeButton.setAttribute('aria-label', '收起 txt.jpg 输入框');
      closeButton.style.cssText = 'width:24px;height:24px;flex:none;border:1px solid rgba(151,176,198,.2);border-radius:7px;' +
        'background:#17222d;color:#aab7c5;font:18px/1 sans-serif;cursor:pointer;';
      closeButton.addEventListener('click', function (event) {
        event.preventDefault();
        widgetOpen = false;
        if (toggleButton) toggleButton.setAttribute('aria-expanded', 'false');
        scheduleScan();
      });
      title.appendChild(titleText);
      title.appendChild(closeButton);
      var clone = source.cloneNode(false);
      clone.id = 'vtb-arena-txtjpg-input';
      clone.removeAttribute('name');
      clone.removeAttribute('form');
      clone.removeAttribute('autofocus');
      clone.removeAttribute('required');
      clone.setAttribute('aria-label', '输入文本并制作 txt.jpg 附件');
      clone.setAttribute('placeholder', '在此输入要作为 txt.jpg 附件上传的文字…');
      clone.disabled = false;
      clone.readOnly = false;
      clone.required = false;
      if (clone.matches('textarea,input')) clone.value = '';
      else { clone.textContent = ''; clone.setAttribute('contenteditable', 'true'); clone.setAttribute('role', 'textbox'); }
      copyAppearance(source, clone);
      var row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;margin-top:7px;';
      uploadButton = document.createElement('button');
      uploadButton.type = 'button';
      uploadButton.textContent = '制作 txt.jpg 并上传';
      uploadButton.style.cssText = 'border:1px solid rgba(177,159,244,.34);border-radius:8px;padding:7px 12px;background:#302747;color:#e4dcff;' +
        'font:600 12px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;cursor:pointer;white-space:nowrap;';
      status = document.createElement('span');
      status.setAttribute('role', 'status');
      status.textContent = '上传后不会自动发送，可在 Arena 输入框检查附件。';
      status.style.cssText = 'font-size:11px;color:#aab7c5;';
      row.appendChild(uploadButton);
      row.appendChild(status);
      host.appendChild(title);
      host.appendChild(clone);
      host.appendChild(row);
      document.body.appendChild(host);
      input = clone;
      target = source;
      uploadButton.addEventListener('click', uploadAsAttachment);
    }
    function updateWidget() {
      scanQueued = false;
      if (!document.body) return;
      if (lsGet('vtb_arena_txtjpg_off', '0') === '1') {
        widgetOpen = false;
        if (host) host.style.display = 'none';
        removeToggle();
        return;
      }
      var source = findComposer();
      if (!source) { if (host) host.style.display = 'none'; removeToggle(); return; }
      ensureToggle(findModeControl(source), source);
      if (!host || !host.isConnected || source !== target) {
        if (host && host.parentNode) host.parentNode.removeChild(host);
        createWidget(source);
      }
      if (!widgetOpen) { host.style.display = 'none'; return; }
      try {
        var rect = source.getBoundingClientRect();
        var width = Math.min(Math.max(rect.width, 280), win.innerWidth - 16);
        host.style.width = width + 'px';
        host.style.left = Math.max(8, Math.min(rect.left, win.innerWidth - width - 8)) + 'px';
        host.style.display = 'block';
        var h = host.getBoundingClientRect().height;
        var top = rect.top - h - 9;
        if (top < 8) top = Math.min(win.innerHeight - h - 8, rect.bottom + 9);
        host.style.top = Math.max(8, top) + 'px';
      } catch (_) { host.style.display = 'none'; }
    }
    function scheduleScan() {
      if (scanQueued) return;
      scanQueued = true;
      try { win.requestAnimationFrame(updateWidget); } catch (_) { updateWidget(); }
    }
    function collectFileInputs() {
      var result = [];
      walkRoots(document, function (root) {
        try {
          var found = root.querySelectorAll('input[type="file"]');
          for (var i = 0; i < found.length; i++) if (found[i].isConnected && !found[i].disabled) result.push(found[i]);
        } catch (_) {}
      });
      return result;
    }
    function uploadAsAttachment() {
      var text = input && (input.matches('textarea,input') ? input.value : input.innerText || input.textContent) || '';
      if (!String(text).trim()) { status.textContent = '请先输入要上传的文字。'; return; }
      var files = collectFileInputs();
      if (!files.length) { status.textContent = '暂未找到 Arena 附件控件；请刷新页面后重试。'; return; }
      try {
        var file = new win.File([String(text)], 'txt.jpg', { type: 'text/plain', lastModified: Date.now() });
        var transfer = new win.DataTransfer();
        transfer.items.add(file);
        var chosen = files[0];
        // Prefer an attachment control associated with the composer form when available.
        try {
          var form = target && target.closest('form');
          if (form) for (var i = 0; i < files.length; i++) if (form.contains(files[i])) { chosen = files[i]; break; }
        } catch (_) {}
        chosen.files = transfer.files;
        chosen.dispatchEvent(new win.Event('input', { bubbles: true }));
        chosen.dispatchEvent(new win.Event('change', { bubbles: true }));
        status.textContent = '已交给 Arena 附件控件；请检查附件预览，再手动发送。';
      } catch (err) {
        status.textContent = '上传附件失败：当前页面浏览器不支持程序化附加文件。';
      }
    }
    function initWidget() {
      scheduleScan();
      try { observer = new MutationObserver(scheduleScan); observer.observe(document.documentElement, { childList: true, subtree: true }); } catch (_) {}
      try { win.addEventListener('resize', scheduleScan, { passive: true }); win.addEventListener('scroll', scheduleScan, { passive: true, capture: true }); } catch (_) {}
      try { scanTimer = win.setInterval(function () { if (!document.hidden) scheduleScan(); }, 1600); } catch (_) {}
    }
    try {
      document.addEventListener('__vtb_arena_txtjpg_cfg__', function () {
        if (lsGet('vtb_arena_txtjpg_off', '0') === '1') {
          widgetOpen = false;
          if (host) host.style.display = 'none';
          removeToggle();
        } else scheduleScan();
      });
    } catch (_) {}
    if (document.body) initWidget();
    else {
      try { document.addEventListener('DOMContentLoaded', initWidget, { once: true }); } catch (_) {}
    }
  })();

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
  // 影片黑名单与自动翻页支持的站点：gqc = 共青春影院（gqc2.top）；ncat = 网飞猫（ncat 加数字的 com/app 域名）；didahd = 嘀嗒影视（didahd 各域名）；
  // dyrs = 电影人生（入口域名会轮换：godyrs.cc → kingtv.vip → dyrs.me/dyrs.mov，模板域名按 ?host= 参数回指入口；家族内互链视为同站）。
  var VTB_DYRS_HOST = /^(?:www\.)?(?:godyrs\.cc|kingtv\.vip|dyrs\.me|dyrs\.mov)$/i;
  var VTB_SITE = /^(?:www\.)?gqc2\.top$/i.test(host) ? 'gqc'
    : (/^(?:www\.)?ncat\d*\.(?:com|app)$/i.test(host) ? 'ncat'
    : (/^(?:www\.)?didahd\.[a-z]{2,}$/i.test(host) ? 'didahd'
    : (VTB_DYRS_HOST.test(host) ? 'dyrs' : null)));
  var isYouTubeDomain =
    /(^|\.)youtube\.com$/.test(host) ||
    /(^|\.)youtube-nocookie\.com$/.test(host) ||
    /(^|\.)youtubekids\.com$/.test(host);
  var isYouTubeExcluded = host === 'studio.youtube.com' || host === 'accounts.youtube.com';
  var isYouTube = isYouTubeDomain && !isYouTubeExcluded;
  var isArena = host === 'arena.ai' || host.endsWith('.arena.ai');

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
    // 与 @resource 的 vtb_hls 钉同一版本，避免「重写的站点」与「沙盒里接管的库」版本漂移。
    var NEW_HLS_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1.7.4/dist/hls.min.js';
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
    /* hls.js 不再用 @require 在每个页面无条件求值（约 624KB）：改存为 @resource，
       只在两类时机读取并求值——①白名单视频站启动时；②站点交出旧版 Hls 时。
       读的是脚本管理器本地存储，不产生网络请求；拿不到资源时各层都能安全降级。 */
    var NEW_HLS = null;
    var A = {
      newVer: null,
      takenOver: false,
      intercepted: 0,
      lastBlocked: null,
      skippedYt: isYouTubeDomain
    };
    vtbSet('a', A);
    function ensureNewHls() {
      if (NEW_HLS) return NEW_HLS;
      if (HLSFIX_OFF || isYouTubeDomain) return null;
      try {
        var text = (typeof GM_getResourceText === 'function') ? GM_getResourceText('vtb_hls') : null;
        if (text && text.length > 500000) {
          (0, eval)(text); // UMD 无 module/exports 时把构造器挂到沙盒 globalThis.Hls
          var cls = (typeof Hls !== 'undefined' && Hls && Hls.version && verAtLeast(Hls.version, MIN_VERSION)) ? Hls : null;
          if (cls) {
            NEW_HLS = cls;
            log('按需加载新版 hls.js v' + cls.version);
            A.newVer = cls.version;
            A.resourceMissing = false;
            vtbSet('a', A);
          }
        }
      } catch (e) { log('按需加载 hls.js 失败', e); }
      if (!NEW_HLS && !A.resourceMissing) { A.resourceMissing = true; vtbSet('a', A); }
      return NEW_HLS;
    }
    if (!HLSFIX_OFF && !isYouTubeDomain && hostEnabled()) ensureNewHls();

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

    var canHook = !HLSFIX_OFF && !isYouTubeDomain;
    if (canHook) {
      try {
        var current = NEW_HLS ? makeWrapper(NEW_HLS) : null;
        var siteOwns = false;
        Object.defineProperty(win, 'Hls', {
          configurable: true,
          get: function () {
            // 站点读取时才按需加载（本地存储求值，同步完成），拿到后补上接管包装。
            if (!current && !siteOwns) { ensureNewHls(); if (NEW_HLS) current = makeWrapper(NEW_HLS); }
            return current;
          },
          set: function (v) {
            if (v && v.version && verAtLeast(v.version, MIN_VERSION)) {
              current = makeWrapper(v);
              siteOwns = true;
              log('站点自带新版 hls.js v' + v.version + '，直接接管使用');
              A.siteVer = v.version; vtbSet('a', A);
            } else if (v && v.version) {
              var repl = ensureNewHls();
              if (repl) {
                if (!current) current = makeWrapper(repl);
                siteOwns = true;
                log('已拦截站点旧版 hls.js v' + v.version + '，改用新版 v' + repl.version);
                A.intercepted++; A.lastBlocked = v.version; vtbSet('a', A);
              } else {
                // 新版资源不可用：保留站点自带旧版，至少不把 window.Hls 变成 null 引发崩溃。
                current = v;
                siteOwns = true;
                log('站点旧版 hls.js v' + v.version + '（新版资源不可用，原样保留）');
                A.siteVer = v.version; vtbSet('a', A);
              }
            } else {
              current = v;
              siteOwns = true;
            }
          }
        });
        log('hls 升级层就绪' + (NEW_HLS ? '，预载新版 hls.js v' + NEW_HLS.version : '（新版按需加载）'));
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
      if (/hls\.js@\d/i.test(u)) return false; // 已指向本脚本托管的 @resource 版本
      var ver = versionFromUrl(u);
      if (ver) return !verAtLeast(ver, MIN_VERSION);
      return true;
    }

    if (canHook) {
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
      // 扫描自适应：页面有视频时 1s 一轮，空闲退避到 5s；新视频由 playing 事件即时登记。
      var wdTimer = 0;
      function watchdogScan() {
        wdTimer = 0;
        var count = 0;
        try {
          var vids = document.getElementsByTagName('video');
          for (var i = 0; i < vids.length; i++) { ensureVideo(vids[i]); count++; }
        } catch (e) {}
        wdTimer = NATIVE.setTimeout(watchdogScan, count ? 1000 : 5000);
      }
      try {
        document.addEventListener('playing', function (e) {
          if (e.target && e.target.tagName === 'VIDEO') ensureVideo(e.target);
        }, true);
      } catch (e) {}
      watchdogScan();
    }
    var hooked = (typeof WeakMap === 'function') ? new WeakMap() : null;
    var taps = (typeof WeakMap === 'function') ? new WeakMap() : null;
    // 单一共享采样器：以前每个视频各挂一个 250ms 定时器，视频销毁后定时器与
    // AudioContext 仍被闭包持有，长会话会累积泄漏。现在统一登记、断开即回收。
    var tapTicker = 0;
    var activeTaps = (typeof Set === 'function') ? new Set() : null;
    function startTapTicker() {
      if (!activeTaps || tapTicker) return;
      tapTicker = NATIVE.setInterval(function () {
        activeTaps.forEach(function (entry) {
          var alive = false;
          try { alive = entry.v.isConnected; } catch (e) { alive = false; }
          if (!alive) {
            try { if (entry.st && entry.st.ctx && entry.st.ctx.state !== 'closed') entry.st.ctx.close(); } catch (e2) {}
            activeTaps.delete(entry);
            try { if (taps) taps.delete(entry.v); } catch (e3) {}
            return;
          }
          try { sample(entry.v, entry.st); } catch (e4) {}
        });
        if (!activeTaps.size && tapTicker) {
          NATIVE.clearInterval(tapTicker);
          tapTicker = 0;
        }
      }, 250);
    }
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
        if (activeTaps) { activeTaps.add({ v: v, st: st2 }); startTapTicker(); }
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
    if (!NEW_HLS && !HLSFIX_OFF && !isYouTubeDomain && hostEnabled()) {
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
      // 轮询自适应：找到视频时 800ms 一轮；连续空结果退避到 4s，playing 事件立即拉回快节奏。
      var missTicks = 0, pollTimer = 0;
      function schedulePoll(delay) {
        if (pollTimer) NATIVE.clearTimeout(pollTimer);
        pollTimer = NATIVE.setTimeout(runPoll, delay);
      }
      function runPoll() {
        pollTimer = 0;
        bindVideo();
        if (currentVideo) { missTicks = 0; schedulePoll(800); }
        else { missTicks++; schedulePoll(missTicks >= 3 ? 4000 : 800); }
      }
      try {
        document.addEventListener('playing', function (e) {
          if (e.target && e.target.tagName === 'VIDEO') { missTicks = 0; schedulePoll(0); }
        }, true);
      } catch (e) {}
      tick();
      schedulePoll(800);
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
      // 不设 title：悬停自动滚屏时不弹出文字提示（aria-label 仅供读屏，不显示）
      topBtn.setAttribute('aria-label', '回到顶部');
      setSafeHTML(topBtn, ICON_UP);

      botBtn = document.createElement('button');
      botBtn.id = 'vtb-sc-bot';
      botBtn.className = 'vtb-sc-btn vtb-sc-dim';
      botBtn.type = 'button';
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

  /* ═══════════ 模块G：影片黑名单（共青春影院 / 网飞猫 / 嘀嗒影视 / 电影人生） ═══════════ */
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
    if (!isTop || !VTB_SITE) return;
    var KEY = 'vtb_gqc_blacklist_v1', OFF = 'vtb_gqc_blacklist_off';
    // 云端快照按站点分池：各站影片编号空间不同，合并时不会互相串号（共青春影院沿用旧池 v1）。
    var SYNC_POOL = VTB_SITE === 'gqc' ? undefined : VTB_SITE + '-v1';
    // 各站链接样式：详情页链接用于识别列表卡片；播放页链接只用于「标记当前影片」。
    // 网飞猫与嘀嗒影视同为 MacCMS 风格链接（/detail/、/play/{id}-{线路}-{集}）。
    // 电影人生是 Mongo ObjectId 风格：/tv|movie/{24位hex}-{数字}.html，播放页同形换斜杠（?p= 集数）；
    // 名单编号取链接里的数字尾巴（站内唯一），保持全脚本「编号必须是数字」的同步/存储约束。
    var DETAIL_RE = VTB_SITE === 'gqc' ? /^\/neirong\/(\d+)\.html$/i
      : VTB_SITE === 'dyrs' ? /^\/(?:tv|movie)\/[0-9a-f]{24}-(\d+)\.html$/i
      : /^\/detail\/(\d+)\.html$/i;
    var ANY_RE = VTB_SITE === 'gqc'
      ? /^\/(?:neirong\/(\d+)\.html|bofang\/(\d+)-\d+-\d+\.html)$/i
      : VTB_SITE === 'dyrs'
      ? /^\/(?:tv|movie)\/[0-9a-f]{24}(?:-(\d+)|\/(\d+))\.html$/i
      : /^\/(?:detail\/(\d+)\.html|play\/(\d+)(?:-\d+)*\.html)$/i;
    var TOKEN = VTB_SITE === 'gqc' ? '/neirong/' : VTB_SITE === 'dyrs' ? '/tv/' : '/detail/';
    // 嘀嗒影视模板偶尔输出不带前导斜杠的相对链接，扫描时放宽一档；电影人生同时有 /tv/ 与 /movie/ 两种详情路径。
    var SCAN_SEL = VTB_SITE === 'didahd' ? 'a[href*="detail/"]'
      : VTB_SITE === 'dyrs' ? 'a[href*="/tv/"], a[href*="/movie/"]'
      : 'a[href*="' + TOKEN + '"]';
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
        // 电影人生入口域名轮换，站内详情链接可能落在家族其他域名上；家族内互链视为同站。
        if (u.origin !== location.origin && !(VTB_SITE === 'dyrs' && VTB_DYRS_HOST.test(u.hostname))) return null;
        var m = u.pathname.match(detailOnly ? DETAIL_RE : ANY_RE);
        return m ? (m[1] || m[2]) : null;
      } catch (_) { return null; }
    }
    function enabled() { return lsGet(OFF, '0') !== '1'; }
    // 网飞猫的标题常混入防伪水印（数学字母数字符号）和来源标签；统一清掉再存进名单。
    function cleanTitle(text) {
      var t = String(text || '').replace(/[\u{1D400}-\u{1D7FF}]+/gu, ' ');
      if (VTB_SITE === 'ncat') t = t.replace(/可可影视\S*|[\w.-]*kekys[\w.-]*/gi, ' ');
      if (VTB_SITE === 'didahd') {
        // 播放页标题夹着线路名并以站名收尾（如「FX战士久留美 - 合集 - 嘀嗒影视」）；只剥连着分隔符的尾段。
        t = t.replace(/(?:\s*[-–—|｜_]\s*(?:嘀嗒影视|合集|超清\S*|高清\S*|流畅\S*|独家\S*|蓝光\S*|极速\S*|线路\d*|网盘\S*))+\s*$/u, '');
      }
      if (VTB_SITE === 'dyrs') {
        // 文档标题带模板尾巴与站名（「…动漫全集-未删减高清在线免费观看-电影人生」），标题属性带尾随连字符（「…非法英雄-」）。
        t = t.replace(/\s*[-–—|｜_]\s*电影人生\s*$/, '');
        t = t.replace(/\s*[-–—]?\s*(?:电影|动漫|电视剧|综艺|短剧)?全集[-–—]未删减高清在线免费观看.*$/, '');
        t = t.replace(/\s*[-–—|｜_]+$/, '');
      }
      // 水印删掉后可能只剩标点碎片（如「. 凡人修仙传 .」里的点），一并清掉；夹在字词中间的标点保留。
      t = t.replace(/(?:^|\s)[.．·、,，:：;；~～\-—_]+(?=\s|$)/g, ' ');
      return t.replace(/\s+/g, ' ')
        .replace(/[-_|\s]*(?:高清)?免费在线观看.*$/, '')
        .replace(/\s*第\d+[集话季部]$/, '')
        .trim();
    }
    function findTitle(card, id) {
      var links = card.querySelectorAll('a[href]'), fallback = '';
      if (VTB_SITE === 'ncat') {
        // 网飞猫卡片有专门的标题栏，优先取它；但卡片里第一个 .v-item-title 是隐藏水印
        // （display:none 的「可可影视-kekys.com」），必须跳过隐藏的和清完为空的，取真正的片名，
        // 否则卡片标题会变成兜底的「影片 #编号」，与详情页片名对不上、跨站记录显示不出来。
        var boxes = card.querySelectorAll('.v-item-title');
        for (var bi = 0; bi < boxes.length; bi++) {
          var box = boxes[bi];
          var hidden = false;
          try {
            if (box.style && box.style.display === 'none') hidden = true;
            else if (typeof win !== 'undefined' && win && typeof win.getComputedStyle === 'function' &&
              win.getComputedStyle(box).display === 'none') hidden = true;
          } catch (_) {}
          if (hidden) continue;
          var name = cleanTitle(box.textContent);
          if (name) return name.slice(0, 200);
        }
      }
      for (var i = 0; i < links.length; i++) {
        var a = links[i];
        if (idFromURL(a.href, true) !== id) continue;
        var img = a.querySelector('img');
        var name = (a.getAttribute('title') || (img && img.getAttribute('alt')) || '').trim();
        if (VTB_SITE !== 'gqc') name = cleanTitle(name);
        if (name) return name.slice(0, 200);
        var t = (a.textContent || '').trim().replace(/\s+/g, ' ');
        var noise = VTB_SITE === 'gqc'
          ? /^(?:\d{4})?(?:更新|第\d|HD|完结|全\d|\d+集)/i
          : /^(?:\d{4})?(?:更新|第\d|HD|BT|豆瓣|完结|全\d|\d+集|\d+话|\d+(?:\.\d+)?分)/i;
        if (t && !noise.test(t)) fallback = t;
      }
      var out = VTB_SITE === 'gqc' ? fallback : cleanTitle(fallback);
      return (out || '影片 #' + id).slice(0, 200);
    }
    function current() {
      var id = idFromURL(location.href, false);
      if (!id) return null;
      var heading = document.querySelector('h1');
      var title = heading && (heading.textContent || '').trim();
      if (!title) title = (document.title || '').split(/[_|｜]/)[0].trim().replace(/第\d+集$/, '');
      if (VTB_SITE !== 'gqc') {
        // h1 与标题都可能带水印或站点后缀（网飞猫「-高清免费在线观看-网飞猫」、嘀嗒影视「- 合集 - 嘀嗒影视」），取清理后更完整的一个。
        title = cleanTitle(heading && heading.textContent) || cleanTitle((document.title || '').split(/[_|｜]/)[0]);
      }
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
    // 加入黑名单时顺手删掉这部片的观看进度（多半是已经看完才屏蔽，进度留着也没用）：
    // 走进度模块 clear 写清除墓碑并同步，旧云端快照不会把记录带回来；没有记录就不写墓碑。
    // 点「解除」恢复显示时不删；删失败也不影响屏蔽本身的结果。
    function clearProgressForTitle(title) {
      try {
        if (!VTB_PROGRESS || typeof VTB_PROGRESS.makeKey !== 'function' || typeof VTB_PROGRESS.clear !== 'function') return false;
        var key = VTB_PROGRESS.makeKey(title);
        if (!key) return false;
        var found = false;
        if (typeof VTB_PROGRESS.get === 'function') found = !!VTB_PROGRESS.get(key);
        else if (typeof VTB_PROGRESS.list === 'function') {
          var items = VTB_PROGRESS.list();
          for (var i = 0; i < items.length; i++) { if (items[i] && items[i].key === key) { found = true; break; } }
        }
        if (!found) return false;
        return !!VTB_PROGRESS.clear(key);
      } catch (_) { return false; }
    }
    async function change(id, title, remove) {
      if (!/^\d+$/.test(String(id))) return false;
      // No journal or new browser APIs required until the user enables sync.
      if (localStorage.getItem('vtb_sync_enabled')!=='1') {
        var list = read(); if (!list) return false;
        list=list.filter(function(item){return item.id!==String(id);});
        if (!remove) list.unshift({id:String(id),title:String(title||'影片 #'+id).slice(0,200),addedAt:Date.now()});
        if (!save(list)) return false;
        if (!remove) clearProgressForTitle(title);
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
          if (!remove) clearProgressForTitle(title);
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
    // 电影人生卡片容器没有已知类名：从锚点向上爬，父节点一旦出现多个不同影片链接（网格行），
    // 当前节点就是一张卡片；爬不出网格边界就不动（详情正文、页脚链接因此不会被误伤）。
    function climbCard(a) {
      var n = a;
      for (var depth = 0; depth < 8 && n.parentElement; depth++) {
        var p = n.parentElement, ids = Object.create(null), count = 0;
        var links = p.querySelectorAll(SCAN_SEL);
        for (var i = 0; i < links.length && count < 2; i++) {
          var id = idFromURL(links[i].href, true);
          if (id && !ids[id]) { ids[id] = 1; count++; }
        }
        if (count > 1) return n;
        n = p;
      }
      return null;
    }
    function findCard(a) {
      // 仅处理清晰的影片列表项；不把详情正文、播放列表或大容器当成卡片隐藏。
      var c = a.closest('li, .stui-vodlist__box, .myui-vodlist__box, .module-item, .public-list-box');
      if (!c && VTB_SITE === 'dyrs') c = climbCard(a);
      if (!c) return null;
      // 卡片盒嵌套在列表项时隐藏整个列表项，避免留下空白网格。
      var li = c.closest('li');
      var linkId = idFromURL(a.href, true);
      if (li && cardId(li) === linkId) c = li;
      if (c.closest('header, nav, footer') || c.querySelector('h1')) return null;
      var id = cardId(c);
      if (!id) return null;
      var parent = c.parentElement;
      var looksLikeCard;
      if (VTB_SITE === 'ncat') {
        // 网飞猫卡片必有标题栏或懒加载封面；详情页的「切换线路」等同页链接不算卡片。
        looksLikeCard = !!c.querySelector('.v-item-title, [data-original], [data-src]');
      } else if (VTB_SITE === 'didahd') {
        // 嘀嗒影视卡片必有懒加载封面锚点或图片；线路/剧集区是纯文本锚点（#playlist、/play/），不算卡片。
        looksLikeCard = !!c.querySelector('.myui-vodlist__thumb, img, picture, [data-original], [data-src]');
      } else if (VTB_SITE === 'dyrs') {
        // 电影人生卡片必有封面图；面包屑、下载与选集链接没有图片，不算卡片。
        looksLikeCard = !!c.querySelector('img, picture, [data-original], [data-src]');
      } else {
        looksLikeCard = !!c.querySelector('img, picture, [data-original], [data-src], [style*="background"]') ||
          c.querySelectorAll('a[href*="/neirong/"]').length > 1 ||
          (parent && parent.querySelectorAll('a[href*="/neirong/"]').length > 1);
      }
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
      if (rec.ctrl && rec.ctrl.parentNode) rec.ctrl.parentNode.removeChild(rec.ctrl);
      else if (rec.button && rec.button.parentNode) rec.button.remove();
      rec.ctrl = null; rec.badge = null; rec.button = null;
      if (rec.positioned) {
        if (rec.el.style.getPropertyValue('position') === 'relative') {
          if (rec.oldPosition) rec.el.style.setProperty('position', rec.oldPosition, rec.oldPositionPriority);
          else rec.el.style.removeProperty('position');
        }
        rec.positioned = false;
      }
    }
    // 卡片上站点通常会写「更新至第N集 / 全N集」；直接从卡片文字认最新集数（零请求）。
    // 解析前先剔掉我们自己徽章的文字，避免徽章被当成卡片信息二次读入；必须删最后一处：
    // 徽章在卡片末尾，未看过的剧徽章是「38集」，卡片原文「更新至第38集」也含「38集」，
    // 删第一处会误删正文集数（总数归0→徽章隐藏→下轮又读回，如此反复闪烁）。
    function latestEpFromCard(el, badge) {
      var text = '';
      try { text = String(el.textContent || '').replace(/\s+/g, ' '); } catch (_) { return 0; }
      try {
        if (badge && badge.textContent) {
          var bt = String(badge.textContent), at = text.lastIndexOf(bt);
          if (at >= 0) text = text.slice(0, at) + ' ' + text.slice(at + bt.length);
        }
      } catch (_) {}
      var patterns = [
        /(?:更新至|更新到|更至|更到|更新)\s*第?\s*(\d+)\s*(?:集|话|回)/,
        /(\d+)\s*(?:集|话|回)\s*更新/,
        /(?:全|共)\s*(\d+)\s*(?:集|话|回)/,
        /第(\d+)\s*(?:集|话|回)\s*(?:全|完)/,
        /(\d+)\s*(?:集|话|回)\s*(?:全|完)/
      ];
      for (var i = 0; i < patterns.length; i++) {
        var m = text.match(patterns[i]);
        if (m) return parseInt(m[1], 10) || 0;
      }
      return 0;
    }
    // 徽章文案保持短：两边都有进度写法「172/173集」，只有一边时单边短写；完整说法在徽章 title 里。
    function epBadgeText(watched, total) {
      if (watched > 0 && total > 0) return watched + '/' + total + '集';
      if (watched > 0) return '看' + watched + '集';
      if (total > 0) return total + '集';
      return '';
    }
    var epFetchCache = new Set();
    // 卡片没写更新集数、但这部片有观看记录时，才按需取一次详情页数最高集数（每片每页只取一次）。
    function fetchLatestEp(rec) {
      if (!rec || !rec.url || epFetchCache.has(rec.id)) return;
      if (!VTB_PROGRESS || typeof VTB_PROGRESS.parsePlayHref !== 'function' || !NATIVE.fetch) return;
      var url = rec.url;
      try { if (new URL(url, location.href).origin !== location.origin) return; } catch (_) { return; }
      epFetchCache.add(rec.id);
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = NATIVE.setTimeout(function () { if (controller) controller.abort(); }, 8000);
      (async function () {
        try {
          var opt = { credentials: 'same-origin' };
          if (controller) opt.signal = controller.signal;
          var response = await Reflect.apply(NATIVE.fetch, win, [url, opt]);
          if (!response || !response.ok) return;
          if (new URL(response.url || url, url).origin !== location.origin) return;
          var html = await response.text();
          if (!html || html.length > 2000000) return;
          var parsed = new DOMParser().parseFromString(html, 'text/html');
          var sel = VTB_SITE === 'gqc' ? 'a[href*="/bofang/"]' : VTB_SITE === 'dyrs' ? 'a[href*="/tv/"], a[href*="/movie/"]' : 'a[href*="/play/"]';
          var anchors = parsed.querySelectorAll(sel), max = 0;
          for (var i = 0; i < anchors.length; i++) {
            var raw = anchors[i].getAttribute('href');
            if (!raw) continue;
            var p = null;
            try { p = VTB_PROGRESS.parsePlayHref(new URL(raw, url).href); } catch (_) {}
            if (p && p.ep > max) max = p.ep;
          }
          if (max > 0) { rec.totalEpFetched = max; if (rec.el.isConnected) updateEpBadge(rec); }
        } catch (_) {} finally { NATIVE.clearTimeout(timer); }
      })();
    }
    function updateEpBadge(rec) {
      var badge = rec.badge;
      if (!badge) return;
      var entry = rec._progEntry || null;
      var watched = entry && entry.ep > 0 ? entry.ep : 0;
      var total = Math.max(rec.totalEpFetched || 0, rec._remarkTotal || 0);
      var text = epBadgeText(watched, total);
      if (!text) {
        if (badge.style.display !== 'none') badge.style.display = 'none';
        if (badge.textContent) badge.textContent = '';
        return;
      }
      if (badge.style.display !== '') badge.style.display = '';
      if (badge.textContent !== text) badge.textContent = text;
      var tip = '';
      if (entry) {
        tip = '上次看到第' + entry.ep + '集';
        if (VTB_PROGRESS && VTB_PROGRESS.fmt) tip += ' · ' + VTB_PROGRESS.fmt(entry.pos) + (entry.dur ? ' / ' + VTB_PROGRESS.fmt(entry.dur) : '');
      }
      if (total) tip += (tip ? ' · ' : '') + '更新到第' + total + '集';
      if (badge.title !== tip) badge.title = tip;
      if (watched && !total) fetchLatestEp(rec);
    }
    function makeButton(rec, marked) {
      rec.marked = marked;
      if (rec.button && rec.ctrl && rec.button.parentNode === rec.ctrl) {
        if (rec.buttonMode !== marked) updateButton(rec);
        updateEpBadge(rec);
        return;
      }
      try {
        if (!getComputedStyle(rec.el).position || getComputedStyle(rec.el).position === 'static') {
          rec.oldPosition = rec.el.style.getPropertyValue('position');
          rec.oldPositionPriority = rec.el.style.getPropertyPriority('position');
          rec.el.style.setProperty('position', 'relative'); rec.positioned = true;
        }
      } catch (_) {}
      // 右上角控件：进度徽章在左、「屏蔽」按钮在右，同排显示。
      var wrap = document.createElement('div');
      wrap.setAttribute('data-vtb-ep-wrap', '');
      wrap.style.cssText = 'position:absolute;top:6px;right:6px;z-index:99;display:flex;align-items:flex-start;gap:6px;';
      var badge = document.createElement('span');
      badge.setAttribute('data-vtb-ep-badge', '');
      badge.style.cssText = 'padding:4px 7px;border:1px solid rgba(45,212,191,.45);border-radius:7px;background:rgba(10,32,28,.88);color:#a7f3e7;font:12px/1.3 sans-serif;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,.3);';
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-vtb-blacklist-button', '');
      b.style.cssText = 'padding:4px 7px;border:1px solid rgba(255,255,255,.35);border-radius:7px;background:rgba(20,29,35,.88);color:#fff;font:12px/1.3 sans-serif;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.3);';
      b.addEventListener('click', async function (ev) {
        ev.preventDefault(); ev.stopPropagation();
        if (!await change(rec.id, rec.title, rec.marked)) win.alert('无法保存黑名单；请检查站点存储与同步状态。');
      });
      wrap.appendChild(badge); wrap.appendChild(b);
      rec.el.appendChild(wrap);
      rec.ctrl = wrap; rec.badge = badge; rec.button = b;
      updateButton(rec); updateEpBadge(rec);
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
      var progMap = {};
      try {
        if (VTB_PROGRESS && VTB_PROGRESS.enabled() && typeof VTB_PROGRESS.list === 'function') {
          VTB_PROGRESS.list().forEach(function (e) { if (e && e.key) progMap[e.key] = e; });
        }
      } catch (_) { progMap = {}; }
      var seen = new Set();
      if (on) {
        var links = document.querySelectorAll(SCAN_SEL);
        for (var i = 0; i < links.length; i++) {
          var link = links[i], id = idFromURL(link.href, true);
          if (!id) continue;
          var el = findCard(link);
          if (!el || seen.has(el)) continue;
          seen.add(el);
          var rec = cards.get(el);
          if (rec && rec.id !== id) { restore(rec); cards.delete(el); rec = null; }
          if (!rec) { rec = {el:el, id:id, title:findTitle(el,id), hidden:false, button:null, positioned:false}; cards.set(el,rec); }
          rec.url = link.href;
          try { rec._progEntry = VTB_PROGRESS && VTB_PROGRESS.makeKey ? (progMap[VTB_PROGRESS.makeKey(rec.title)] || null) : null; } catch (_) { rec._progEntry = null; }
          rec._remarkTotal = latestEpFromCard(el, rec.badge);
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
      syncNow:function () {
        // 引擎未启动（如刚连接 Google）时先补会话握手；onReady 会立刻排一轮同步。
        if (!onlineEngine) return Promise.resolve(warmSync(true)).then(function () {
          if (!onlineEngine) throw Error('云端同步尚未就绪');
          queueOnlineSync(0);
          return true;
        });
        queueOnlineSync(0);
        return Promise.resolve(true);
      }
    };

    var onlineEngine=null,onlineTimer=null,onlinePoll=null,onlineRun=0,pendingConflicts=null,chosenResolution=null,conflictRetry=0;
    function onlineStatus(status,reason){
      try { window.dispatchEvent(new CustomEvent('vtb-google-bridge-status',{detail:JSON.stringify({status:status,reason:reason||''})})); } catch (_) {}
    }
    var warmAt = 0;
    function warmSync(force) {
      // 直连会话不经过后台握手：主动 ensureSession 一次，会话建立时 notifyReady 会调 onReady 启动同步引擎。
      var p;
      try {
        if (!PRIVATE_SYNC || typeof PRIVATE_SYNC.ensureSession !== 'function') return Promise.resolve(null);
        if (!force && Date.now() - warmAt < 60000) return Promise.resolve(null);
        warmAt = Date.now();
        p = PRIVATE_SYNC.ensureSession(25000);
      } catch (e) { p = Promise.reject(e); }
      p = Promise.resolve(p);
      p.catch(function () {}); // 调用方各自决定是否观察结果；这里先避免未处理拒绝
      return p;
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
          // 授权过期/会话失效时补一次会话（必要时静默续期），成功后 onReady 会重启同步；限频防弹窗。
          if (/授权|Authorization|expired/i.test(String(e&&e.message||''))) warmSync();
        }
      },delay==null?3000:delay);
    }
    PRIVATE_SYNC.onReady=function(){
      var session=PRIVATE_SYNC.session,send=PRIVATE_SYNC.send;
      if(!session||typeof send!=='function')return;
      if(!win.navigator.locks||!win.indexedDB||!crypto.subtle){onlineStatus('sync-error','浏览器缺少安全同步所需功能');return;}
      if(!journal)journal=new VTB_SYNC_LEDGER(win.indexedDB);
      // 直连会话没有独立过期时间（跟着脚本存储里的令牌走，令牌层会拦过期请求）；只有旧后台会话用 expires 卡点。
      function check(){if(PRIVATE_SYNC.session!==session||(Number.isFinite(PRIVATE_SYNC.expires)&&Date.now()>=PRIVATE_SYNC.expires))throw Error('Google 授权已过期，请重新连接');}
      function checkedSend(command){check();return send(command).then(function(result){check();return result;});}
      function locked(fn){return win.navigator.locks.request('vtb-blacklist-write-v1',async function(){check();return fn();});}
      function sha(text){return crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)).then(function(buf){return Array.from(new Uint8Array(buf),function(x){return x.toString(16).padStart(2,'0');}).join('');});}
      onlineRun++;onlineEngine=LIVE.createSync({send:checkedSend,store:journal,legacy:localStorage,lock:locked,sha256:sha,actor:editActor(),pool:SYNC_POOL,getResolution:function(){return chosenResolution;}});
      if(onlinePoll)clearInterval(onlinePoll);onlinePoll=setInterval(function(){queueOnlineSync(0);},60000);
      queueOnlineSync(0);
    };

    function initBlacklist() {
      scan();
      // 本浏览器已启用同步的站点：启动时自动续上同步（会话建立即触发 onReady）。
      if (lsGet('vtb_sync_enabled', '0') === '1') warmSync();
      try {
        win.addEventListener('vtb-google-bridge-status', function (ev) {
          try {
            var d = JSON.parse(ev.detail);
            if (d.status === 'connected' && lsGet('vtb_sync_enabled', '0') === '1') warmSync();
          } catch (_) {}
        });
      } catch (_) {}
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

  /* ═══════════ 模块P：跨站观看进度（共青春影院 / 网飞猫 / 嘀嗒影视 / 电影人生） ═══════════ */
  // 各站影片编号互不相通（共青春 /neirong/{id}、网飞猫/嘀嗒 /detail/{id}、电影人生 /tv/{hex}-{id}），
  // 所以跨站续看不能按编号同步，必须按「片名归一化键」同步：同一部片在不同站标题略有差异，
  // 先清掉站名/清晰度/集数后缀再比对。编号只用于同站内拼播放链接（续看跳转）。
  var VTB_PROGRESS = null;
  (function () {
    var isTop = false;
    try { isTop = win.top === win; } catch (_) {}
    // 共青春播放器在跨域 iframe（play.gqc.ink）里，顶层页面读不到那里的 <video>：
    // 在播放器页里把播放进度（秒数/时长/状态）回传顶层，由顶层按地址栏集号记账。
    if (!isTop) {
      try { if (/(^|\.)gqc\.ink$/i.test(host)) initPlayerBridge(); } catch (_) {}
      return;
    }
    if (!VTB_SITE) return;
    var OFF = 'vtb_progress_off';
    var GM_KEY = 'vtb_progress_v1';
    var SITE_NAME = { gqc: '共青春影院', ncat: '网飞猫', didahd: '嘀嗒影视', dyrs: '电影人生' };
    function enabled() { return lsGet(OFF, '0') !== '1'; }
    function tell() { try { document.dispatchEvent(new CustomEvent('__vtb_prog_change__')); } catch (_) {} }
    function fmt(sec) {
      sec = Math.max(0, Math.round(Number(sec) || 0));
      var m = Math.floor(sec / 60), s = sec % 60;
      return m + '分' + (s < 10 ? '0' : '') + s + '秒';
    }
    function parsePage() {
      var path = '', search = '';
      try { path = win.location.pathname || ''; search = win.location.search || ''; } catch (_) { return null; }
      var m;
      if (VTB_SITE === 'gqc') {
        m = path.match(/^\/neirong\/(\d+)\.html$/i);
        if (m) return { kind: 'detail', id: m[1], ep: 1, sid: '', hex: '', prefix: '' };
        m = path.match(/^\/bofang\/(\d+)-(\d+)-(\d+)\.html$/i);
        if (m) return { kind: 'play', id: m[1], sid: m[2], ep: parseInt(m[3], 10) || 1, hex: '', prefix: '' };
        return null;
      }
      if (VTB_SITE === 'dyrs') {
        m = path.match(/^\/(tv|movie)\/([0-9a-f]{24})-(\d+)\.html$/i);
        if (m) return { kind: 'detail', id: m[3], ep: 1, sid: '', hex: m[2].toLowerCase(), prefix: m[1].toLowerCase() };
        m = path.match(/^\/(tv|movie)\/([0-9a-f]{24})\/(\d+)\.html$/i);
        if (m) {
          var ep = 1;
          try { ep = PROG.episodeFromIndex(new URLSearchParams(search).get('p')); } catch (_) {}
          return { kind: 'play', id: m[3], ep: ep, sid: '', hex: m[2].toLowerCase(), prefix: m[1].toLowerCase() };
        }
        return null;
      }
      m = path.match(/^\/detail\/(\d+)\.html$/i);
      if (m) return { kind: 'detail', id: m[1], ep: 1, sid: '', hex: '', prefix: '' };
      m = path.match(/^\/play\/(\d+)(?:-(\d+)-(\d+))?\.html$/i);
      if (m) return { kind: 'play', id: m[1], sid: m[2] || '', ep: parseInt(m[3] || '1', 10) || 1, hex: '', prefix: '' };
      return null;
    }
    function parsePlayHref(href) {
      var u;
      try { u = new URL(href, win.location.href); } catch (_) { return null; }
      if (u.origin !== win.location.origin && !(VTB_SITE === 'dyrs' && VTB_DYRS_HOST.test(u.hostname))) return null;
      var m;
      if (VTB_SITE === 'gqc') {
        m = u.pathname.match(/^\/bofang\/(\d+)-(\d+)-(\d+)\.html$/i);
        return m ? { id: m[1], sid: m[2], ep: parseInt(m[3], 10) || 1 } : null;
      }
      if (VTB_SITE === 'dyrs') {
        m = u.pathname.match(/^\/(?:tv|movie)\/[0-9a-f]{24}\/(\d+)\.html$/i);
        if (!m) return null;
        var ep = 1;
        try { ep = PROG.episodeFromIndex(u.searchParams.get('p')); } catch (_) {}
        return { id: m[1], sid: '', ep: ep };
      }
      m = u.pathname.match(/^\/play\/(\d+)(?:-(\d+)-(\d+))?\.html$/i);
      return m ? { id: m[1], sid: m[2] || '', ep: parseInt(m[3] || '1', 10) || 1 } : null;
    }
    function currentTitle() {
      var h1 = document.querySelector('h1');
      var raw = h1 && (h1.textContent || '').trim();
      if (!raw) raw = (document.title || '').split(/[_|｜]/)[0].trim();
      return PROG.cleanTitle(raw);
    }
    function current() {
      var p = parsePage();
      if (!p) return null;
      var title = currentTitle();
      var key = PROG.makeKey(title);
      if (!key) return null;
      return { key: key, title: title, ep: p.ep, site: VTB_SITE, siteId: p.id, kind: p.kind, sid: p.sid || '', hex: p.hex || '', prefix: p.prefix || '' };
    }
    function readDoc() {
      try {
        var raw = gmGet(GM_KEY, null);
        if (raw === null || raw === undefined) return PROG.empty();
        var doc = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return PROG.validateSnapshot(doc);
      } catch (_) { return PROG.empty(); }
    }
    function writeDoc(doc) {
      try { gmSet(GM_KEY, JSON.stringify(doc)); } catch (_) {}
      tell();
    }
    function list() {
      return readDoc().entries.slice().sort(function (a, b) { return b.updatedAt - a.updatedAt; });
    }
    function get(key) { return PROG.find(readDoc(), key); }
    function record(input) {
      if (!enabled()) return false;
      var cur = current();
      if (!cur || cur.kind !== 'play') return false;
      var pos = Number(input && input.pos) || 0;
      if (!Number.isFinite(pos) || pos < 0) return false;
      var e = {
        key: cur.key, title: cur.title, ep: Number(input.ep) || cur.ep,
        pos: Math.round(pos), dur: Math.round(Number(input.dur) || 0),
        site: VTB_SITE, siteId: cur.siteId, updatedAt: Date.now()
      };
      try { writeDoc(PROG.upsert(readDoc(), e)); } catch (_) { return false; }
      scheduleSync();
      return true;
    }
    function clearKey(key) {
      try { writeDoc(PROG.removeKey(readDoc(), key, Date.now())); } catch (_) { return false; }
      scheduleSync();
      return true;
    }
    function clearAll() {
      var doc = readDoc();
      var now = Date.now();
      var cleared = doc.entries.map(function (e) { return { key: e.key, updatedAt: now }; });
      writeDoc(PROG.mergeSnapshot(doc, { schema: 'vtb-progress-snapshot-v1', entries: [], cleared: cleared }));
      scheduleSync();
      return true;
    }
    function exportData() { return JSON.stringify(readDoc(), null, 2); }
    function importData(text) {
      var doc = PROG.validateSnapshot(JSON.parse(text));
      var merged = PROG.mergeSnapshot(readDoc(), doc);
      writeDoc(merged);
      scheduleSync();
      return merged.entries.length;
    }
    /* ── 续看：找本集链接 / 拼本集链接 ── */
    function findEpUrl(ep) {
      var sel = VTB_SITE === 'gqc' ? 'a[href*="/bofang/"]'
        : VTB_SITE === 'dyrs' ? 'a[href*="/tv/"], a[href*="/movie/"]'
        : 'a[href*="/play/"]';
      var links = document.querySelectorAll(sel);
      for (var i = 0; i < links.length; i++) {
        var p = parsePlayHref(links[i].href);
        if (p && p.ep === ep) return links[i].href;
      }
      return null;
    }
    function findSid() {
      var sel = VTB_SITE === 'gqc' ? 'a[href*="/bofang/"]' : 'a[href*="/play/"]';
      var links = document.querySelectorAll(sel);
      for (var i = 0; i < links.length; i++) {
        var p = parsePlayHref(links[i].href);
        if (p && p.sid) return p.sid;
      }
      return '';
    }
    function buildEpUrl(ep) {
      var cur = current();
      if (!cur) return null;
      if (VTB_SITE === 'gqc') return '/bofang/' + cur.siteId + '-' + (cur.sid || findSid() || '1') + '-' + ep + '.html';
      if (VTB_SITE === 'dyrs') {
        var hex = cur.hex;
        if (!hex) {
          var links = document.querySelectorAll('a[href*="/tv/"], a[href*="/movie/"]');
          for (var i = 0; i < links.length; i++) {
            var m = String(links[i].getAttribute('href') || '').match(/\/(?:tv|movie)\/([0-9a-f]{24})/i);
            if (m) { hex = m[1].toLowerCase(); break; }
          }
        }
        if (!hex) return null;
        return '/' + (cur.prefix || 'tv') + '/' + hex + '/' + cur.siteId + '.html?p=' + Math.max(0, ep - 1);
      }
      return '/play/' + cur.siteId + '-' + (cur.sid || findSid() || '1') + '-' + ep + '.html';
    }
    function epUrl(ep) { return findEpUrl(ep) || buildEpUrl(ep); }
    /* ── 续看横幅 ── */
    var dismissed = false;
    function removeBanner() {
      var b = document.getElementById('vtb-progress-banner');
      if (b && b.parentNode) b.parentNode.removeChild(b);
    }
    function showBanner() { removeBanner(); } // 续看横幅已删除：不再在页面顶部弹出，只保留记录与选集高亮
    function ensureEpCurCss() {
      try {
        if (document.getElementById('vtb-ep-cur-css')) return;
        var st = document.createElement('style');
        st.id = 'vtb-ep-cur-css';
        st.textContent = '.vtb-ep-cur{background:#d61313!important;color:#fff!important;font-weight:700!important;outline:2px solid #ffb020!important;outline-offset:1px!important}';
        (document.head || document.documentElement).appendChild(st);
      } catch (_) {}
    }
    function highlightEp() {
      var cur = current();
      if (!cur) return;
      var targetEp = 0;
      if (cur.kind === 'detail') {
        var e0 = get(cur.key);
        if (!e0) return;
        targetEp = Number(e0.ep) || 0;
      } else if (cur.kind === 'play') {
        // 播放页选集不再高亮（按要求删除）：清掉残留高亮后直接返回。
        ensureEpCurCss();
        var prev0 = document.querySelectorAll('.vtb-ep-cur');
        for (var q = 0; q < prev0.length; q++) { try { prev0[q].classList.remove('vtb-ep-cur'); } catch (_) {} }
        return;
      } else return;
      if (!targetEp) return;
      ensureEpCurCss();
      var prev = document.querySelectorAll('.vtb-ep-cur');
      for (var p = 0; p < prev.length; p++) { try { prev[p].classList.remove('vtb-ep-cur'); } catch (_) {} }
      var sel = VTB_SITE === 'gqc' ? 'a[href*="/bofang/"]' : VTB_SITE === 'dyrs' ? 'a[href*="/tv/"], a[href*="/movie/"]' : 'a[href*="/play/"]';
      var links = document.querySelectorAll(sel);
      for (var i = 0; i < links.length; i++) {
        var pp = parsePlayHref(links[i].href);
        if (pp && pp.ep === targetEp) { try { links[i].classList.add('vtb-ep-cur'); } catch (_) {} }
      }
    }
    /* ── 自动记录（不拦截离开）与手动补记 ── */
    var boundVideo = null, lastSavedAt = 0, lastSavedPos = 0, lastSavedId = '';
    var playedOnceId = ''; // 本集真正播过（收到 playing 事件）的标识；没播过不记，防打开页面/慢网误记
    function markPlayed() {
      var cur = current();
      if (cur && cur.kind === 'play') playedOnceId = cur.key + ':' + cur.siteId + ':' + effectiveEp(cur);
    }
    // 站内自动连播不跳页面时（部分站点播放器内部换源、地址栏还停在第 1 集），
    // 靠「播完后播放源更换、或同源换流且时长变化」推断前进到下一集，让记录跟着走，
    // 不再一直记在首集。真实集号以地址栏为准（切换页面/地址变化时偏移清零）。
    var advBaseEp = 0, advOffset = 0, advSrc = '', advEnded = false, advEndDur = 0, advEndSrc = '';
    function effectiveEp(cur) {
      if (!advBaseEp) advBaseEp = cur.ep;
      if (cur.ep !== advBaseEp) { advBaseEp = cur.ep; advOffset = 0; }
      return advBaseEp + advOffset;
    }
    function notePlayback(v) {
      var src = '';
      try { src = (v && (v.currentSrc || v.src)) || ''; } catch (_) {}
      if (advEnded) {
        var jumped = false;
        if (src && advEndSrc && src !== advEndSrc) jumped = true;
        else {
          var dur = Number(v && v.duration) || 0, pos = Number(v && v.currentTime) || 0;
          if (dur > 0 && pos < 10 && advEndDur > 0 && Math.abs(dur - advEndDur) > 2) jumped = true;
        }
        if (jumped) { advOffset += 1; advEnded = false; }
      }
      if (src) advSrc = src;
    }
    function noteEnded(v) {
      advEnded = true;
      try { advEndDur = Number(v.duration) || 0; advEndSrc = v.currentSrc || v.src || advSrc || ''; }
      catch (_) { advEndDur = 0; advEndSrc = advSrc; }
    }
    function notePlaying(v) { notePlayback(v); markPlayed(); }
    // 跨域播放器（共青春 play.gqc.ink）进度桥：播放器页回传秒数/时长/状态，
    // 顶层用一个稳定的伪 video 对象接着记账（连播进位、只记集数兜底都复用同一套逻辑）。
    var bridgeVideo = null, bridgeSeen = false;
    function bridgeState() {
      if (!bridgeVideo) {
        bridgeVideo = {
          duration: NaN, currentTime: 0, currentSrc: '', src: '', paused: true, ended: false, readyState: 0,
          seekable: null,
          addEventListener: function () {}, removeEventListener: function () {}
        };
      }
      return bridgeVideo;
    }
    function onPlayerBridgeMessage(ev) {
      try {
        if (!ev || !ev.data || ev.data.vtb !== 'gqc-player-progress') return;
        var originHost = '';
        try { originHost = new URL(ev.origin).hostname || ''; } catch (_) { return; }
        if (!/(^|\.)gqc\.ink$/i.test(originHost)) return;
        var okSource = false;
        var frames = document.querySelectorAll('iframe');
        for (var i = 0; i < frames.length; i++) {
          try { if (frames[i].contentWindow === ev.source) { okSource = true; break; } } catch (_) {}
        }
        if (!okSource) return;
        var d = ev.data, v = bridgeState();
        bridgeSeen = true;
        if (typeof d.pos === 'number') v.currentTime = d.pos;
        if (typeof d.dur === 'number') v.duration = d.dur;
        if (typeof d.src === 'string') { v.currentSrc = d.src; v.src = d.src; }
        if (d.type === 'playing') { v.paused = false; v.ended = false; v.readyState = Math.max(v.readyState, 2); notePlaying(v); }
        else if (d.type === 'tick') { v.paused = false; notePlayback(v); saveCurrent(false); }
        else if (d.type === 'pause') { v.paused = true; saveCurrent(true); }
        else if (d.type === 'ended') { v.ended = true; v.paused = true; noteEnded(v); saveCurrent(true); }
        else if (d.type === 'loadstart') { notePlayback(v); }
      } catch (_) {}
    }
    function findVideo() {
      try {
        var v = document.querySelector('video');
        if (v) return v;
        // 部分播放页把原生 video 放在同源 iframe；尽量读取，跨域 frame 会安全跳过。
        var frames = document.querySelectorAll('iframe');
        for (var i = 0; i < frames.length; i++) {
          try {
            var doc = frames[i].contentDocument;
            v = doc && doc.querySelector('video');
            if (v) return v;
          } catch (_) {}
        }
      } catch (_) {}
      // 跨域播放器进度已回传时用回传状态当伪 video；还没回传过就当作没有视频。
      if (bridgeSeen && bridgeVideo) return bridgeVideo;
      return null;
    }
    function validVideoPosition(v) {
      if (!v) return null;
      var dur = Number(v.duration);
      if (!Number.isFinite(dur) || dur <= 0) {
        // HLS/MSE 的总时长常报 Infinity（或还没拿到），改用可 seek 范围的末端当总时长，
        // 这样秒数能正常存下来，不再只记 0 秒的集数。
        try {
          var sk = v.seekable;
          if (sk && sk.length) { var end = Number(sk.end(sk.length - 1)); if (Number.isFinite(end) && end > 0) dur = end; }
        } catch (_) {}
      }
      if (!Number.isFinite(dur) || dur <= 0) return null;
      var pos = Number(v.currentTime);
      if (!Number.isFinite(pos) || pos < 5) return null;
      return { pos: pos, dur: dur };
    }
    function saveCurrent(force) {
      if (!enabled()) return false;
      var cur = current();
      if (!cur || cur.kind !== 'play') return false;
      var ep = effectiveEp(cur);
      var id = cur.key + ':' + cur.siteId + ':' + ep;
      // 只在影片实际播过之后才记录：打开播放页还没点播、或网速慢没播起来就离开，
      // 都不产生观看记录，避免误记成看过这一集（或错误的秒数）。
      if (id !== playedOnceId) {
        // playing 事件可能赶在绑定之前就发生了（视频建好时已在播）：正在播就当作已播过。
        var nowVideo = findVideo(), playingNow = false;
        try { playingNow = !!nowVideo && !nowVideo.paused && !nowVideo.ended && Number(nowVideo.readyState) >= 2; } catch (_) {}
        if (!playingNow) return false;
        playedOnceId = id;
      }
      var state = validVideoPosition(findVideo());
      var now = Date.now();
      if (!state) {
        // 跨域播放器无法暴露秒数时，至少保存集数，不因 iframe 限制丢掉观看记录；
        // 但已有秒数进度时，不拿 0 秒覆盖它。
        if (!force || (id === lastSavedId && lastSavedPos === 0 && now - lastSavedAt < 60000)) return false;
        var existing = get(cur.key);
        if (existing && Number(existing.ep) === ep && Number(existing.pos) > 0) return false;
        var episodeOnly = record({ ep: ep, pos: 0, dur: 0 });
        if (episodeOnly) { lastSavedAt = now; lastSavedPos = 0; lastSavedId = id; if (typeof highlightEp === 'function') highlightEp(); }
        return episodeOnly;
      }
      if (id === lastSavedId) {
        if (!force && now - lastSavedAt < 60000 && state.pos - lastSavedPos < 60) return false;
        if (force && Math.abs(state.pos - lastSavedPos) < 5 && now - lastSavedAt < 60000) return false;
      }
      var ok = record({ ep: ep, pos: state.pos, dur: state.dur });
      if (ok) { lastSavedAt = now; lastSavedPos = state.pos; lastSavedId = id; if (typeof highlightEp === 'function') highlightEp(); }
      return ok;
    }
    function recordCurrent() {
      var cur = current();
      if (!cur || cur.kind !== 'play') return { ok: false, reason: 'not-play-page' };
      var v = findVideo();
      notePlayback(v);
      var ep = effectiveEp(cur);
      var state = validVideoPosition(v);
      var pos = state ? state.pos : 0;
      var dur = state ? state.dur : 0;
      var ok = record({ ep: ep, pos: pos, dur: dur });
      if (ok) {
        lastSavedAt = Date.now(); lastSavedPos = pos;
        lastSavedId = cur.key + ':' + cur.siteId + ':' + ep;
      }
      if (ok && typeof highlightEp === 'function') highlightEp();
      return { ok: ok, ep: ep, pos: pos, positionAvailable: !!state };
    }
    // 播放器默认 100% 音量：绑定到主视频时先设好；播放器若在首次播放前按自己记住的
    // 音量回设（loadedmetadata/canplay/volumechange），在首次 playing 前都纠正回来，
    // 首次 playing 时一并取消静音；此后用户自己拖动的音量不再干预。进度开关关着也生效。
    var volumeBoundVideo = null, volumeInitDone = false;
    function applyDefaultVolume(v, unmute) {
      try {
        if (!v || v !== volumeBoundVideo || volumeInitDone) return;
        if (Number(v.volume) !== 1) v.volume = 1;
        if (unmute) { v.muted = false; volumeInitDone = true; }
      } catch (_) {}
    }
    function bindVolume(v) {
      if (!v || v === volumeBoundVideo) return;
      volumeBoundVideo = v;
      volumeInitDone = false;
      applyDefaultVolume(v, false);
      v.addEventListener('loadedmetadata', function () { applyDefaultVolume(v, false); });
      v.addEventListener('canplay', function () { applyDefaultVolume(v, false); });
      v.addEventListener('volumechange', function () { applyDefaultVolume(v, false); });
      v.addEventListener('playing', function () { applyDefaultVolume(v, true); });
    }
    // 播放器 iframe 发端：找到 <video> 后把状态回传顶层（顺带首次播放设满音量，与顶层同一套规则）。
    function initPlayerBridge() {
      var bound = null, volDone = false, lastTickPos = -999, lastTickAt = 0;
      function send(type, v) {
        try {
          win.top.postMessage({
            vtb: 'gqc-player-progress', type: type,
            pos: Number(v.currentTime) || 0,
            dur: typeof v.duration === 'number' ? v.duration : 0,
            src: v.currentSrc || v.src || ''
          }, '*');
        } catch (_) {}
      }
      function fullVolume(v) {
        volDone = true;
        try { v.volume = 1; v.muted = false; } catch (_) {}
      }
      function bindBridge() {
        var v = null;
        try { v = document.querySelector('video'); } catch (_) {}
        if (!v || v === bound) return;
        bound = v;
        try {
          v.addEventListener('loadedmetadata', function () { if (!volDone) { try { v.volume = 1; } catch (_) {} } send('tick', v); });
          v.addEventListener('playing', function () { if (!volDone) fullVolume(v); send('playing', v); });
          v.addEventListener('timeupdate', function () {
            var now = Date.now(), pos = Number(v.currentTime) || 0;
            if (now - lastTickAt < 5000 && Math.abs(pos - lastTickPos) < 20) return;
            lastTickAt = now; lastTickPos = pos; send('tick', v);
          });
          v.addEventListener('pause', function () { send('pause', v); });
          v.addEventListener('ended', function () { send('ended', v); });
          v.addEventListener('loadstart', function () { send('loadstart', v); });
          try {
            if (!v.paused && !v.ended && Number(v.readyState) >= 2) {
              if (!volDone) fullVolume(v);
              send('playing', v);
            }
          } catch (_) {}
        } catch (_) {}
      }
      bindBridge();
      win.setInterval(bindBridge, 2000);
      try {
        if (typeof MutationObserver !== 'undefined') {
          var mo = new MutationObserver(bindBridge);
          mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
        }
      } catch (_) {}
    }
    function bindVideo() {
      var cur = current();
      if (!cur || cur.kind !== 'play') return;
      var v = findVideo();
      if (!v) return;
      bindVolume(v);
      if (!enabled() || v === boundVideo) return;
      boundVideo = v;
      v.addEventListener('playing', function () { notePlaying(v); });
      v.addEventListener('timeupdate', function () { notePlayback(v); saveCurrent(false); });
      v.addEventListener('pause', function () { saveCurrent(true); });
      v.addEventListener('ended', function () { noteEnded(v); saveCurrent(true); });
      v.addEventListener('loadstart', function () { notePlayback(v); });
      try { if (!v.paused && !v.ended && Number(v.readyState) >= 2) notePlaying(v); } catch (_) {}
      v.addEventListener('loadedmetadata', function () { showBanner(); });
    }
    function initRecordingControls() {
      bindVideo();
      // 兜底处理播放器延迟加载或被站点替换；只绑定，不产生额外页面控件。
      win.setInterval(bindVideo, 2000);
      try {
        if (typeof MutationObserver !== 'undefined') {
          var videoObserver = new MutationObserver(bindVideo);
          videoObserver.observe(document.body || document.documentElement, { childList: true, subtree: true });
        }
      } catch (_) {}
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') saveCurrent(true);
      });
      win.addEventListener('pagehide', function () { saveCurrent(true); });
      try { win.addEventListener('message', onPlayerBridgeMessage); } catch (_) {}
    }
    /* ── 云端同步（复用已连接的 Drive 授权；未连接时只存本机） ── */
    var syncTimer = null, syncInflight = null, progressPoll = null;
    function sha256hex(text) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(function (buf) {
        return Array.from(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      });
    }
    function scheduleSync() {
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(function () { syncTimer = null; syncNow().catch(function () {}); }, 5000);
    }
    function syncNow() {
      if (syncInflight) return syncInflight;
      syncInflight = (async function () {
        if (!PRIVATE_SYNC || typeof PRIVATE_SYNC.ensureSession !== 'function') throw Error('云端同步尚未就绪');
        var send = await PRIVATE_SYNC.ensureSession(25000);
        var files = await send({ action: 'progressList' });
        if (!Array.isArray(files)) throw Error('云端进度列表无效');
        var logs = [];
        for (var i = 0; i < files.length; i++) {
          var f = files[i];
          if (!f || typeof f.id !== 'string' || !f.appProperties || !/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest || '')) throw Error('云端进度元数据无效');
          logs.push(PROG.validateSnapshot(await send({ action: 'progressRead', id: f.id })));
        }
        var remote = PROG.mergeSnapshot.apply(null, [PROG.empty()].concat(logs));
        var local = readDoc();
        var merged = PROG.mergeSnapshot(local, remote);
        if (JSON.stringify(merged) !== JSON.stringify(local)) writeDoc(merged);
        var digest = await sha256hex(JSON.stringify(merged));
        var created = null;
        if (!files.some(function (x) { return x.appProperties.vtbDigest === digest; })) {
          created = await send({ action: 'progressCreate', snapshot: merged, digest: digest });
        }
        for (var j = 0; j < files.length; j++) {
          var old = files[j];
          if (created && old.id === created.id) continue;
          if (old.appProperties.vtbDigest === digest) continue;
          try { await send({ action: 'progressDelete', id: old.id }); } catch (_) {}
        }
        try { gmSet('vtb_progress_sync_enabled', '1'); } catch (_) {}
        tell();
        return { count: merged.entries.length };
      })();
      var p = syncInflight;
      p.then(function () { if (syncInflight === p) syncInflight = null; }, function () { if (syncInflight === p) syncInflight = null; });
      return p;
    }
    // 与黑名单共用 PRIVATE_SYNC.onReady：包一层，不覆盖黑名单的引擎启动。
    var prevOnReady = PRIVATE_SYNC.onReady;
    PRIVATE_SYNC.onReady = function () {
      if (typeof prevOnReady === 'function') { try { prevOnReady(); } catch (_) {} }
      if (progressPoll) clearInterval(progressPoll);
      progressPoll = setInterval(scheduleSync, 60000);
      scheduleSync();
    };
    VTB_PROGRESS = {
      read: readDoc, list: list, get: get, current: current, enabled: enabled,
      record: record, recordCurrent: recordCurrent, clear: clearKey, clearAll: clearAll, syncNow: syncNow,
      exportData: exportData, importData: importData, notify: tell, fmt: fmt,
      makeKey: PROG.makeKey, parsePlayHref: parsePlayHref
    };
    function initProgress() {
      document.addEventListener('__vtb_prog_cfg__', function () {
        if (!enabled()) removeBanner();
        else showBanner();
      });
      initRecordingControls();
      showBanner();
      highlightEp();
      try {
        if (typeof MutationObserver !== 'undefined') {
          var ob = new MutationObserver(function () { highlightEp(); });
          ob.observe(document.body || document.documentElement, { childList: true, subtree: true });
        }
      } catch (_) {}
      try {
        if (typeof GM_addValueChangeListener === 'function') {
          GM_addValueChangeListener(GM_KEY, function () { showBanner(); highlightEp(); tell(); });
        }
      } catch (_) {}
      try {
        if (gmGet('vtb_progress_sync_enabled', '0') === '1' && PRIVATE_SYNC.ensureSession) {
          PRIVATE_SYNC.ensureSession(25000).catch(function () {});
        }
      } catch (_) {}
      document.addEventListener('__vtb_prog_cfg__', function () { dismissed = false; showBanner(); highlightEp(); });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initProgress);
    else initProgress();
  })();

  /* ═══════════ 模块H：影片列表自动翻页（共青春影院 / 网飞猫 / 嘀嗒影视 / 电影人生） ═══════════ */
  var VTB_PAGER = null;
  (function () {
    var top = false;
    try { top = win.top === win; } catch (_) {}
    if (!top || !VTB_SITE) return;
    var OFF = 'vtb_gqc_pager_off';
    // 列表页：共青春影院在 /vodshow/ 下，网飞猫在 /show/ 下（频道、分类/地区/语言/年份/排序筛选都算），
    // 嘀嗒影视频道页在 /type/ 下（翻页跳 /show/）；电影人生在 /dianying.html 等五个频道页（0 起算的 ?page= 数字分页）；
    // 详情页（/neirong/、/detail/、/play/、/tv/、/movie/）和搜索页不参与翻页。
    var LIST_PAGE = VTB_SITE === 'didahd' ? /^\/(?:type\/\d+|show\/[^/]+)\.html$/i
      : VTB_SITE === 'ncat' ? /^\/show\/[^/]+\.html$/i
      : VTB_SITE === 'dyrs' ? /^\/(?:dianying|dianshiju|zongyi|dongman|duanju)\.html$/i
      : /^\/vodshow\/[^/]+\.html$/i;
    var DETAIL_RE = VTB_SITE === 'gqc' ? /^\/neirong\/(\d+)\.html$/i
      : VTB_SITE === 'dyrs' ? /^\/(?:tv|movie)\/[0-9a-f]{24}-(\d+)\.html$/i
      : /^\/detail\/(\d+)\.html$/i;
    var TOKEN = VTB_SITE === 'gqc' ? '/neirong/' : VTB_SITE === 'dyrs' ? '/tv/' : '/detail/';
    var LINK_SEL = VTB_SITE === 'didahd' ? 'a[href*="detail/"]'
      : VTB_SITE === 'dyrs' ? 'a[href*="/tv/"], a[href*="/movie/"]'
      : 'a[href*="' + TOKEN + '"]';
    var NOT_LIST = VTB_SITE === 'didahd' ? '仅在嘀嗒影视的影片列表页（/type/、/show/）生效'
      : VTB_SITE === 'ncat' ? '仅在网飞猫的影片列表页（/show/）生效'
      : VTB_SITE === 'dyrs' ? '仅在电影人生的频道列表页（电影/电视剧/综艺/动漫/短剧）生效'
      : '仅在共青春影院的影片列表页生效';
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
        var u = new URL(href, base);
        // 电影人生入口域名轮换，站内详情链接可能落在家族其他域名上；家族内互链视为同站。
        if (u.origin !== location.origin && !(VTB_SITE === 'dyrs' && VTB_DYRS_HOST.test(u.hostname))) return null;
        var m = u.pathname.match(DETAIL_RE);
        return m ? m[1] : null;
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
    // 电影人生卡片容器没有已知类名：从锚点向上爬，父节点一旦出现多个不同影片链接（网格行），
    // 当前节点就是一张卡片；爬不出网格边界就不动（详情正文、页脚链接因此不会被误伤）。
    function climbCard(a, base) {
      var n = a;
      for (var depth = 0; depth < 8 && n.parentElement; depth++) {
        var p = n.parentElement, ids = Object.create(null), count = 0;
        var links = p.querySelectorAll(LINK_SEL);
        for (var i = 0; i < links.length && count < 2; i++) {
          var id = detailId(links[i].getAttribute('href'), base);
          if (id && !ids[id]) { ids[id] = 1; count++; }
        }
        if (count > 1) return n;
        n = p;
      }
      return null;
    }
    function findGroup(doc, base, expected) {
      var groups = new Map(), anchors = doc.querySelectorAll(LINK_SEL);
      for (var i = 0; i < anchors.length; i++) {
        var a = anchors[i], id = detailId(a.getAttribute('href'), base);
        if (!id) continue;
        var c = a.closest('li, .stui-vodlist__box, .myui-vodlist__box, .module-item, .public-list-box');
        if (!c && VTB_SITE === 'dyrs') c = climbCard(a, base);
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
      if (VTB_SITE === 'dyrs') {
        // 数字分页没有「下一页」文字：文案是 1 起算（[1] 对应 ?page=0），参数是 0 起算，
        // 所以直接按参数找页码+1 的锚点（列表页上带该 page 参数的锚点就是分页链接）。
        // 锚点常指向轮换中的入口域名，统一改写到当前源，保证后续 fetch 同源。
        var cur = 0;
        try {
          var pv = new URL(base, location.href).searchParams.get('page');
          var n0 = parseInt(pv, 10);
          if (Number.isFinite(n0) && n0 >= 0) cur = n0;
        } catch (_) {}
        var want = String(cur + 1);
        var all = doc.querySelectorAll('a[href]');
        for (var j = 0; j < all.length; j++) {
          try {
            var u = new URL(all[j].getAttribute('href'), base);
            if (!LIST_PAGE.test(u.pathname) || u.searchParams.get('page') !== want) continue;
            u.hash = '';
            if (u.hostname !== location.hostname && !VTB_DYRS_HOST.test(u.hostname)) continue;
            u.protocol = location.protocol;
            u.host = location.host;
            return u.href;
          } catch (_) {}
        }
        return null;
      }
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
    // 网飞猫的懒加载封面在 data-original 里存的是「图片资源域名」下的路径（/vod1/…），
    // 相对页面地址解析会 404；资源域名还会换，所以从当前页图片现场认：①已加载封面的 src
    // 与 data-original 路径配对；②占位图在 vf.<主域>、封面资源在 vres.<主域>，按主域换算；
    // ③都认不出时用已知的资源域名兜底。
    var imageHost = null;
    function learnImageHost() {
      if (imageHost !== null) return imageHost;
      imageHost = '';
      try {
        var imgs = document.querySelectorAll('img[data-original],img[data-src]');
        for (var i = 0; i < imgs.length; i++) {
          var path = (imgs[i].getAttribute('data-original') || imgs[i].getAttribute('data-src') || '').trim();
          var src = (imgs[i].getAttribute('src') || '').trim();
          if (path.charAt(0) !== '/' || path.charAt(1) === '/' || !src || src.indexOf(path) === -1) continue;
          try { imageHost = new URL(src, location.href).origin; } catch (_) {}
          if (imageHost) return imageHost;
        }
        var probe = document.querySelector('img[src*="vf."]');
        if (probe) {
          try {
            var u = new URL(probe.getAttribute('src'), location.href);
            if (/^vf\./i.test(u.hostname)) { u.hostname = u.hostname.replace(/^vf\./i, 'vres.'); imageHost = u.origin; }
          } catch (_) {}
        }
        if (!imageHost && VTB_SITE === 'ncat') imageHost = 'https://vres.jzxjlj.com';
      } catch (_) {}
      return imageHost;
    }
    function lazyUrl(lazy, base) {
      lazy = String(lazy || '').trim();
      if (!lazy || /^data:/i.test(lazy)) return null;
      try {
        if (lazy.indexOf('//') === 0) return new URL('https:' + lazy).href;
        if (lazy.charAt(0) === '/' && lazy.charAt(1) !== '/') {
          var host = learnImageHost();
          if (host) return host + lazy;
        }
        var u = new URL(lazy, base);
        return (u.protocol === 'http:' || u.protocol === 'https:') ? u.href : null;
      } catch (_) { return null; }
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
          var src = lazyUrl(lazy, base);
          if (src) {
            if (n.tagName === 'IMG') {
              n.setAttribute('src', src);
              // 懒加载样式常把未处理的图藏起来（如 .lazyload{opacity:0}），直接点亮。
              try { n.classList.add('lazyloaded'); } catch (_) {}
            }
            else n.style.backgroundImage = 'url("' + src.replace(/["\\\n\r]/g, '') + '")';
          }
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

  /* ═══════════ 模块O：电影人生页面整理（导览抽屉 / 二维码与公告喇叭移除）═══════════ */
  (function () {
    'use strict';
    if (VTB_SITE !== 'dyrs') return;

    // 右侧悬浮小控件识别：fixed/absolute、小尺寸、贴右缘且在视口内；
    // 排除二维码、回顶钮、工具箱自身（vtb- 前缀）与页头/弹层里的元素（例如通知铃铛）。
    function vtbDyrsBadFloat(el, vw, vh, gcs) {
      try {
        if (!el || el.nodeType !== 1) return false;
        var id = el.id || '';
        if (id === 'qrCodeWidget' || id.indexOf('vtb-') === 0) return false;
        if (el.closest && el.closest('header, nav, #announcementModal, #userModal, #mobile-menu, [id^="vtb-"], [class*="vtb-"]')) return false;
        var cs = gcs(el);
        if (!cs || (cs.position !== 'fixed' && cs.position !== 'absolute')) return false;
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        var r = el.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0)) return false;
        if (r.width > 110 || r.height > 110) return false;
        if (r.right <= vw - 160 || r.left >= vw) return false;  // 必须贴近右缘 160px 内
        if (r.top < 0 || r.bottom > vh) return false;
        return true;
      } catch (_) { return false; }
    }

    var CSS = '' +
      '@media (min-width:768px){' +
      'html body{padding-left:0!important;}' +   // 压过站内 body{padding-left:16rem!important}：特异性更高，与注入顺序无关
      'aside{transform:translateX(-100%);transition:transform .25s ease;will-change:transform;}' +
      'aside:hover{transform:translateX(0);}' +
      '}' +
      '.vtb-dyrs-zone{position:fixed;left:0;top:0;width:16px;height:100vh;z-index:60;}' +  // 贴左缘热区：抽屉展开时盖住它左侧 16px，由它接力 hover 保持展开
      '.vtb-dyrs-zone:hover~aside{transform:translateX(0);}' +
      '@media (max-width:767px){.vtb-dyrs-zone{display:none;}}' +  // 窄屏 aside 本来就是 hidden
      '#qrCodeWidget{display:none!important;}' +
      '#backToTop{display:none!important;}';

    // 首帧前注入样式（document-start 时可能还没有 <head>，轮询到有为止），侧栏一上来就是收起态
    var style = document.createElement('style');
    style.id = 'vtb-dyrs-style';
    style.textContent = CSS;
    (function tryInject(n) {
      var host = document.head || document.documentElement;
      if (host) { host.appendChild(style); return; }
      if ((n || 0) < 1000) setTimeout(function () { tryInject((n || 0) + 1); }, 4);
    })();

    function sweepFloats(root) {
      if (!root || root.nodeType !== 1) return;
      var gcs = function (e) { return getComputedStyle(e); };
      if (vtbDyrsBadFloat(root, window.innerWidth, window.innerHeight, gcs)) {
        if (root.parentNode) root.parentNode.removeChild(root);
        return;
      }
      var all = root.querySelectorAll ? root.querySelectorAll('*') : null;
      if (!all) return;
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (vtbDyrsBadFloat(el, window.innerWidth, window.innerHeight, gcs) && el.parentNode) {
          el.parentNode.removeChild(el);
        }
      }
    }

    function initUi() {
      // ① 左侧导览的贴边热区：与 CSS 联动（aside:hover / zone:hover ~ aside），移开自动收回
      var aside = document.querySelector('aside');
      if (aside && aside.parentNode && !document.querySelector('.vtb-dyrs-zone')) {
        var zone = document.createElement('div');
        zone.className = 'vtb-dyrs-zone';
        zone.setAttribute('aria-hidden', 'true');
        aside.parentNode.insertBefore(zone, aside);
      }
      // ② 二维码与回顶钮：本函数排在页脚 footerfunc（QRCodeWidget / 回顶钮初始化）之后执行，
      //    节点摘掉也不会让页脚脚本报错，之后 resize/scroll 触发的操作落在游离节点上无副作用
      var qr = document.getElementById('qrCodeWidget');
      if (qr && qr.parentNode) qr.parentNode.removeChild(qr);
      var top = document.getElementById('backToTop');
      if (top && top.parentNode) top.parentNode.removeChild(top);
      // ③ 公告喇叭：先清扫已有的，再用观察器接住晚到的注入
      sweepFloats(document.documentElement);
      if (!window.__vtbDyrsFloatMO && typeof MutationObserver === 'function') {
        window.__vtbDyrsFloatMO = new MutationObserver(function (muts) {
          for (var i = 0; i < muts.length; i++) {
            var nodes = muts[i].addedNodes;
            for (var j = 0; j < nodes.length; j++) sweepFloats(nodes[j]);
          }
        });
        window.__vtbDyrsFloatMO.observe(document.documentElement, { childList: true, subtree: true });
      }
    }

    // 排在页脚函数之后：DOMContentLoaded 的全部监听器先跑完，再进这个 setTimeout
    function onReady() { setTimeout(initUi, 0); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady);
    else onReady();
  })();

  /* ═══════════ 共青春影院：移除右下角悬浮按钮与顶部 logo/导航（保留搜索栏），另删地区行、年代只留第一排═══════════ */
  (function () {
    'use strict';
    if (VTB_SITE !== 'gqc') return;

    function removeBottomRightTools(root) {
      if (!root || root.nodeType !== 1) return;
      var candidates = [root];
      if (root.querySelectorAll) {
        var descendants = root.querySelectorAll('button,a,[role="button"], [class], [id]');
        for (var i = 0; i < descendants.length; i++) candidates.push(descendants[i]);
      }
      for (var j = 0; j < candidates.length; j++) {
        var el = candidates[j];
        if (!el || !el.isConnected || el.closest && el.closest('[id^="vtb-"],[class*="vtb-"]')) continue;
        var controls = el.querySelectorAll ? el.querySelectorAll('button,a,[role="button"]') : [];
        if (controls.length < 5 || controls.length > 10) continue;
        var style;
        try { style = getComputedStyle(el); } catch (_) { continue; }
        if (!style || (style.position !== 'fixed' && style.position !== 'absolute')) continue;
        var rect = el.getBoundingClientRect();
        var vw = window.innerWidth || document.documentElement.clientWidth;
        var vh = window.innerHeight || document.documentElement.clientHeight;
        if (rect.width <= 0 || rect.height <= 0 || rect.width > 220 || rect.height > 520) continue;
        if (rect.right < vw - 220 || rect.bottom < vh - 220 || rect.left > vw || rect.top > vh) continue;
        if (el.parentNode) el.parentNode.removeChild(el);
      }
    }

    // 顶部导览栏：删掉 logo 和「首页…导航」整排链接，只留搜索栏（及右侧的看过/登录）。
    // 不写死站内类名（模板结构没把握）：按链接文字 + 位置认顶部导航，找同时含 8 个
    // 导航标签的最小容器整排摘掉；含搜索表单的容器跳过，找不到容器时才逐个摘链接。
    // logo 认顶部带「共青春影院」图片的首页链接，连同它独占的外层小盒子一起摘。
    var GQC_NAV_LABELS = ['首页', '电影', '连续剧', '综艺', '动漫', '短剧', '音乐', '留言'];
    function gqcNavText(el) {
      return String((el && el.textContent) || '').replace(/\s+/g, '').replace(/[▼▾▽∧∨>»›]/g, '');
    }
    function gqcInTopArea(el) {
      try {
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top < 200 && r.bottom > 0;
      } catch (_) { return false; }
    }
    function gqcContainsForm(el) {
      try { return !!(el.querySelector && el.querySelector('form')); } catch (_) { return true; }
    }
    function gqcRemoveNode(el) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    function gqcRemoveSoleWrapper(el) {
      var n = el;
      while (n && n.parentElement && n.parentElement.children.length === 1 &&
        n.parentElement.tagName !== 'BODY' && n.parentElement.tagName !== 'HTML' &&
        !gqcContainsForm(n.parentElement)) n = n.parentElement;
      gqcRemoveNode(n);
    }
    function gqcIsNavAnchor(a) {
      return GQC_NAV_LABELS.indexOf(gqcNavText(a)) >= 0;
    }
    function gqcFindTopNav(doc) {
      var links = doc.querySelectorAll('a[href]'), matched = [];
      for (var i = 0; i < links.length; i++) {
        var a = links[i];
        if (!gqcIsNavAnchor(a)) continue;
        if (a.closest && a.closest('form, footer')) continue;
        if (!gqcInTopArea(a)) continue;
        matched.push(a);
      }
      if (matched.length < 6) return null;
      var node = matched[0].parentElement;
      while (node && node.tagName !== 'BODY' && node.tagName !== 'HTML') {
        if (!gqcContainsForm(node)) {
          var seen = {}, count = 0, inside = node.querySelectorAll('a[href]');
          for (var j = 0; j < inside.length; j++) {
            var t = gqcNavText(inside[j]);
            if (GQC_NAV_LABELS.indexOf(t) >= 0 && !seen[t]) { seen[t] = 1; count++; }
          }
          if (count === GQC_NAV_LABELS.length) return node;
        }
        node = node.parentElement;
      }
      return null;
    }
    function gqcFindChannelPanel(doc) {
      var cands = doc.querySelectorAll('div, section, aside, nav, ul'), best = null, bestLen = Infinity;
      for (var i = 0; i < cands.length; i++) {
        var el = cands[i];
        if (gqcContainsForm(el)) continue;
        var text = String(el.textContent || '');
        if (text.indexOf('选择频道') < 0) continue;
        var labels = 0;
        for (var j = 0; j < GQC_NAV_LABELS.length; j++) if (text.indexOf(GQC_NAV_LABELS[j]) >= 0) labels++;
        if (labels < 5) continue;
        var len = text.replace(/\s+/g, '').length;
        if (len < bestLen) { best = el; bestLen = len; }
      }
      return best;
    }
    function removeTopBrandAndNav(doc) {
      var navDone = false, nav = gqcFindTopNav(doc);
      if (nav) { gqcRemoveNode(nav); navDone = true; }
      else {
        var links = doc.querySelectorAll('a[href]'), removed = 0;
        for (var i = 0; i < links.length; i++) {
          var a = links[i];
          if (!gqcIsNavAnchor(a)) continue;
          if (a.closest && a.closest('form, footer')) continue;
          if (!gqcInTopArea(a)) continue;
          gqcRemoveNode((a.closest && a.closest('li')) || a);
          removed++;
        }
        // 「导航」触发本身不是链接，逐个摘时顺带把它的条目摘掉
        var triggers = doc.querySelectorAll('a[href], button, span, li, div');
        for (var k = 0; k < triggers.length; k++) {
          var t = triggers[k];
          if (!t.isConnected || gqcNavText(t) !== '导航' || !gqcInTopArea(t)) continue;
          if (t.querySelector && t.querySelector('form')) continue;
          gqcRemoveNode((t.closest && t.closest('li')) || t);
          break;
        }
        navDone = removed >= 6;
      }
      var panel = gqcFindChannelPanel(doc);
      if (panel) gqcRemoveNode(panel);
      var anchors = doc.querySelectorAll('a[href]');
      for (var m = 0; m < anchors.length; m++) {
        var link = anchors[m];
        if (link.closest && link.closest('form, footer')) continue;
        if (!gqcInTopArea(link)) continue;
        var img = link.querySelector && link.querySelector('img');
        if (!img) continue;
        var hint = [link.getAttribute('title'), link.className, img.getAttribute('alt'),
          img.getAttribute('title'), img.getAttribute('src'), link.textContent].join(' ');
        if (/共青春|gqcyy|logo/i.test(hint)) { gqcRemoveSoleWrapper(link); break; }
      }
      return navDone;
    }
    var topNavDone = false;
    function tryRemoveTopNav() {
      if (topNavDone) return;
      try { topNavDone = removeTopBrandAndNav(document); } catch (_) {}
    }
    // 列表页筛选栏：「地区」整排删掉；「年代」只留当前宽度下第一行显示的年份，
    // 下面的年份链接全删。筛选行按行首标签文字定位最里层容器（面板整体以「类型」开头，
    // 不会误中）；第一行按链接实际纵向位置判定，不写死年份范围。
    function gqcNormText(el) {
      return String((el && el.textContent) || '').replace(/\s+/g, '');
    }
    function gqcFindFilterRow(doc, label, mustList, mustNot) {
      var cands = doc.querySelectorAll('div, li, ul, section, dl, dd, dt'), best = null, bestLen = Infinity;
      for (var i = 0; i < cands.length; i++) {
        var el = cands[i];
        if (el.closest && el.closest('form, footer')) continue;
        var t = gqcNormText(el);
        if (!t || t.indexOf(label) !== 0) continue;
        var ok = true;
        for (var j = 0; j < mustList.length; j++) if (t.indexOf(mustList[j]) < 0) { ok = false; break; }
        if (!ok) continue;
        if (mustNot && t.indexOf(mustNot) >= 0) continue;
        if (gqcContainsForm(el)) continue;
        if (t.length < bestLen) { best = el; bestLen = t.length; }
      }
      return best;
    }
    function cleanGqcFilterRows(doc) {
      var cleaned = false;
      var regionRow = gqcFindFilterRow(doc, '地区', ['内地', '中国香港', '其它'], '年代');
      if (regionRow) { gqcRemoveNode(regionRow); cleaned = true; }
      var yearRow = gqcFindFilterRow(doc, '年代', ['全部'], '地区');
      if (yearRow) {
        var scope = yearRow.parentElement || yearRow;
        var firstTop = Infinity, rowLinks = yearRow.querySelectorAll('a[href]');
        for (var i = 0; i < rowLinks.length; i++) {
          var first = rowLinks[i], ft = gqcNavText(first);
          if (ft !== '全部' && !/^\d{4}$/.test(ft)) continue;
          try {
            var fr = first.getBoundingClientRect();
            if (fr.width > 0 && fr.top < firstTop) firstTop = fr.top;
          } catch (_) {}
        }
        if (firstTop !== Infinity) {
          var links = scope.querySelectorAll('a[href]');
          for (var k = 0; k < links.length; k++) {
            var a = links[k];
            if (!/^\d{4}$/.test(gqcNavText(a))) continue;
            var rect;
            try { rect = a.getBoundingClientRect(); } catch (_) { continue; }
            if (!rect || rect.width <= 0 || rect.top <= firstTop + 8) continue;
            var wrap = (a.closest && a.closest('li')) || a;
            var host = wrap.parentElement;
            gqcRemoveNode(wrap);
            cleaned = true;
            while (host && host !== scope && host.querySelectorAll('a[href]').length === 0 && gqcNormText(host) === '') {
              var up = host.parentElement;
              gqcRemoveNode(host);
              host = up;
            }
          }
        }
      }
      return cleaned;
    }
    var filterDone = false, filterTries = 0;
    function tryCleanFilterRows() {
      if (filterDone) return;
      filterTries++;
      try { if (cleanGqcFilterRows(document)) filterDone = true; } catch (_) {}
      if (filterTries >= 50) filterDone = true;
    }
    function init() {
      tryRemoveTopNav();
      tryCleanFilterRows();
      removeBottomRightTools(document.documentElement);
      if (!window.__vtbGqcBottomToolsMO && typeof MutationObserver === 'function') {
        window.__vtbGqcBottomToolsMO = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i++) {
            var nodes = mutations[i].addedNodes;
            for (var j = 0; j < nodes.length; j++) removeBottomRightTools(nodes[j]);
          }
          tryRemoveTopNav();
          tryCleanFilterRows();
        });
        window.__vtbGqcBottomToolsMO.observe(document.documentElement, { childList: true, subtree: true });
      }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  })();

  /* ═══════════ 网飞猫：侧栏精简、删频道「首页」页签、频道入口直达「库」、删筛选行「类型/地区」、删右侧悬浮组、删顶栏下载APP/观看记录/头像/安装提示═══════════ */
  (function () {
    'use strict';
    if (VTB_SITE !== 'ncat') return;

    function ncatNormText(el) {
      return String((el && el.textContent) || '').replace(/\s+/g, '');
    }
    function ncatRemoveNode(el) {
      if (el && el.parentNode) el.parentNode.removeChild(el);
    }
    // 桌面左侧栏（.t-p-side）与移动端顶部横滑导航（.nav-swiper）里的入口同样处理；
    // 「今日更新」在桌面栏里带数字徽章（今日更新54），按前缀认。
    var NCAT_SIDE_DELETE = ['首页', '今日更新', '推荐专题', '排行榜', '回家地址', '留言求片', 'APP'];
    var NCAT_CHANNEL_LIBRARY = {
      '电影': '/show/1------.html',
      '连续剧': '/show/2------.html',
      '动漫': '/show/3------.html',
      '综艺纪录': '/show/4------.html',
      '短剧': '/show/6------.html'
    };
    function ncatSideAnchors(doc) {
      var scopes = [], out = [], seen = new Set();
      var side = doc.querySelector('.t-p-side');
      if (side) scopes.push(side);
      var swiper = doc.querySelector('.nav-swiper');
      if (swiper) scopes.push(swiper);
      if (!scopes.length) return out;
      scopes.forEach(function (sc) {
        sc.querySelectorAll('a[href]').forEach(function (a) {
          if (!seen.has(a)) { seen.add(a); out.push(a); }
        });
      });
      return out;
    }
    function cleanNcatSidebar(doc) {
      var anchors = ncatSideAnchors(doc);
      if (!anchors.length) return false;
      anchors.forEach(function (a) {
        var t = ncatNormText(a);
        var del = NCAT_SIDE_DELETE.some(function (x) {
          return t === x || (x === '今日更新' && t.indexOf('今日更新') === 0);
        });
        if (del) {
          ncatRemoveNode(a.closest ? a.closest('li, .swiper-slide') : null);
          if (a.isConnected) ncatRemoveNode(a);
          return;
        }
        if (Object.prototype.hasOwnProperty.call(NCAT_CHANNEL_LIBRARY, t)) {
          if (a.getAttribute('href') !== NCAT_CHANNEL_LIBRARY[t]) a.setAttribute('href', NCAT_CHANNEL_LIBRARY[t]);
        }
      });
      return true;
    }
    // 频道页页签：删「电影首页/剧集首页/动漫首页/综艺纪录首页/短剧首页」，保留「库」页签不动。
    function cleanNcatChannelTabs(doc) {
      var done = false;
      doc.querySelectorAll('.tab-box .tab-item').forEach(function (tab) {
        var label = tab.querySelector('.tab-item-label');
        var t = ncatNormText(label || tab);
        if (t !== '首页' && /首页$/.test(t)) { ncatRemoveNode(tab); done = true; }
      });
      return done;
    }
    // 库页筛选行：删「类型」与「地区」两行，其余（语言/年份/排序）保留。
    // 返回 true 表示已无待删筛选行（供 tryCleanNcat 的结束判定）。
    var NCAT_FILTER_DELETE = ['类型', '地区'];
    function cleanNcatFilters(doc) {
      var satisfied = true;
      doc.querySelectorAll('.filter-row').forEach(function (row) {
        var side = row.querySelector('.filter-row-side');
        if (!side) return;
        var t = ncatNormText(side).replace(/[:：]$/, '');
        if (NCAT_FILTER_DELETE.indexOf(t) < 0) return;
        if (!row.querySelector('a.filter-item')) return;
        ncatRemoveNode(row);
        satisfied = false;
      });
      return satisfied;
    }
    // 右侧悬浮组（猫咪动图 + 下载APP + 留言 + 回到顶部）整组删除。
    function cleanNcatFixedGroup(doc) {
      doc.querySelectorAll('.fixedGroup').forEach(function (g) { ncatRemoveNode(g); });
      return !doc.querySelector('.fixedGroup');
    }
    // 顶栏右上角的推广与个人入口整块删除：「下载APP」（含二维码悬浮卡）、
    // 「观看记录」（含弹窗）、头像（个人菜单弹窗），以及频道页右上角的
    // 「更多精彩内容，请安装APP」链接。返回 true 表示已无残留。
    var NCAT_HEADER_PROMO = '.download-app-button, .history-box, .profile-box, .more-download-link';
    function cleanNcatHeaderPromo(doc) {
      doc.querySelectorAll(NCAT_HEADER_PROMO).forEach(function (el) { ncatRemoveNode(el); });
      return !doc.querySelector(NCAT_HEADER_PROMO);
    }
    var ncatCleanDone = false, ncatTries = 0;
    function tryCleanNcat() {
      if (ncatCleanDone) return;
      ncatTries++;
      try {
        var sideOk = cleanNcatSidebar(document);
        cleanNcatChannelTabs(document);
        var filtersOk = cleanNcatFilters(document);
        var fixedOk = cleanNcatFixedGroup(document);
        var headerOk = cleanNcatHeaderPromo(document);
        if (sideOk && filtersOk && fixedOk && headerOk) ncatCleanDone = true;
      } catch (_) {}
      if (ncatTries >= 50) ncatCleanDone = true;
    }
    function init() {
      tryCleanNcat();
      if (!window.__vtbNcatCleanMO && typeof MutationObserver === 'function') {
        window.__vtbNcatCleanMO = new MutationObserver(function () { tryCleanNcat(); });
        try { window.__vtbNcatCleanMO.observe(document.documentElement, { childList: true, subtree: true }); } catch (_) {}
      }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  })();

  /* ═══════════ 共青春：播放页影院模式（宽屏播放器 + 向下滚动看下方资讯）═══════════ */
  (function () {
    'use strict';
    if (VTB_SITE !== 'gqc') return;
    var PLAY_RE = /^\/bofang\/\d+-\d+-\d+\.html$/i;
    function isPlayPage() {
      try { return PLAY_RE.test(win.location.pathname || ''); } catch (_) { return false; }
    }
    // 播放器本体：页面里的 <video>，或跨域播放器用的大块 <iframe>（共青春是后者）。
    function findTheaterPlayer(doc) {
      try {
        var v = doc.querySelector('video');
        if (v) return v;
        var best = null, bestArea = 0;
        var frames = doc.querySelectorAll('iframe');
        for (var i = 0; i < frames.length; i++) {
          var f = frames[i], r = null;
          try { r = f.getBoundingClientRect(); } catch (_) {}
          var area = r ? Math.max(0, r.width) * Math.max(0, r.height) : 0;
          if (r && r.width > 300 && r.height > 120 && area > bestArea) { best = f; bestArea = area; }
        }
        if (best) return best;
        // 同源框架里的 video：拉宽框架本身即可。
        for (var j = 0; j < frames.length; j++) {
          try {
            var fd = frames[j].contentDocument;
            if (fd && fd.querySelector('video')) return frames[j];
          } catch (_) {}
        }
      } catch (_) {}
      return null;
    }
    function ensureTheaterCss(doc) {
      try {
        if (!doc.getElementById || !doc.getElementById('vtb-theater-css')) {
          var st = doc.createElement('style');
          st.id = 'vtb-theater-css';
          st.textContent = '.vtb-th-wide{width:100%!important;max-width:none!important;margin-left:auto!important;margin-right:auto!important;flex:1 1 100%!important;flex-wrap:wrap!important;float:none!important;box-sizing:border-box!important}.vtb-th-player{height:auto!important;max-height:none!important}.vtb-th-fit{height:auto!important;max-height:none!important;overflow:visible!important;margin-top:0!important;padding-top:0!important}.vtb-th-frame,.vtb-th-video{display:block!important;border:0!important;background:#000!important;width:calc(100vw - var(--vtb-sbw,0px))!important;max-width:none!important;height:100vh!important;height:100dvh!important;max-height:none!important;margin-left:calc(50% - (100vw - var(--vtb-sbw,0px))/2)!important;margin-right:0!important;position:relative!important;z-index:30}.vtb-th-video{object-fit:contain!important}.vtb-th-hd{position:fixed!important;top:0!important;left:0!important;right:0!important;width:100%!important;max-width:none!important;margin-top:0!important;margin-left:0!important;margin-right:0!important;z-index:9998!important;transform:translateY(-105%)!important;transition:transform .25s ease!important;box-shadow:0 6px 24px rgba(0,0,0,.35)!important}html.vtb-th-hd-show .vtb-th-hd{transform:translateY(0)!important}#vtb-th-hd-strip{position:fixed!important;top:0!important;left:0!important;right:0!important;height:24px!important;z-index:9999!important}html.vtb-th-on{overflow-x:clip!important}html.vtb-th-on,html.vtb-th-on body{height:auto!important;overflow-y:auto!important}';
          (doc.head || doc.documentElement).appendChild(st);
        }
        if (doc.documentElement && doc.documentElement.classList) doc.documentElement.classList.add('vtb-th-on');
      } catch (_) {}
    }
    // 顶栏（导览栏）：含搜索表单的那条。平时藏到视口上方，鼠标靠近窗口顶部时滑出。
    function findTheaterHeader(doc, playerTop) {
      try {
        var forms = doc.querySelectorAll ? doc.querySelectorAll('form') : [];
        var form = null, formW = 0;
        for (var i = 0; i < forms.length; i++) {
          var r = null;
          try { r = forms[i].getBoundingClientRect(); } catch (_) {}
          if (r && r.bottom <= playerTop + 4 && r.width > 80) { form = forms[i]; formW = r.width; break; }
        }
        if (!form) return null;
        var el = form, best = null, vw = 0;
        try { vw = doc.documentElement.clientWidth || 0; } catch (_) {}
        while (el && el !== doc.body && el !== doc.documentElement) {
          var er = null;
          try { er = el.getBoundingClientRect(); } catch (_) {}
          if (er && er.height >= 24 && er.height <= 170 && er.width > formW * 1.5 && er.bottom <= playerTop + 24) {
            best = el;
            if (vw && er.width >= vw * 0.9) return el; // 满幅宽的整条顶栏最优先
          }
          el = el.parentElement;
        }
        return best || form.parentElement || null;
      } catch (_) { return null; }
    }
    function applyTheaterHeader(doc, header) {
      if (!header || !header.classList) return false;
      header.classList.add('vtb-th-hd');
      // 行内 !important：站内样式表里限宽容器（ID 选择器）的优先级高于类名 CSS，
      // 不强制的话顶栏固定后只剩中间一截。颜色不设定，按网站原样显示。
      try {
        var hs = header.style;
        if (hs && hs.setProperty) {
          hs.setProperty('position', 'fixed', 'important');
          hs.setProperty('top', '0', 'important');
          hs.setProperty('left', '0', 'important');
          hs.setProperty('right', '0', 'important');
          hs.setProperty('width', '100%', 'important');
          hs.setProperty('max-width', 'none', 'important');
          hs.setProperty('margin-left', '0', 'important');
          hs.setProperty('margin-right', '0', 'important');
          hs.setProperty('z-index', '9998', 'important');
          hs.setProperty('transform', 'translateY(-105%)', 'important');
        }
      } catch (_) {}
      try { if (header.parentElement && header.parentElement.classList) header.parentElement.classList.add('vtb-th-fit'); } catch (_) {}
      var strip = null;
      try {
        strip = (doc.getElementById && doc.getElementById('vtb-th-hd-strip')) || null;
        if (!strip) {
          strip = doc.createElement('div');
          strip.id = 'vtb-th-hd-strip';
          (doc.body || doc.documentElement).appendChild(strip);
        }
      } catch (_) {}
      if (!header._vtbThHdBound && header.addEventListener && doc.addEventListener) {
        header._vtbThHdBound = true;
        var hideTimer = null;
        var rootEl = doc.documentElement;
        function showHd() {
          if (hideTimer) { try { win.clearTimeout(hideTimer); } catch (_) {} hideTimer = null; }
          try { rootEl.classList.add('vtb-th-hd-show'); } catch (_) {}
          try { header.style.setProperty('transform', 'translateY(0)', 'important'); } catch (_) {}
        }
        function scheduleHdHide() {
          if (hideTimer) { try { win.clearTimeout(hideTimer); } catch (_) {} }
          hideTimer = win.setTimeout(function () {
            hideTimer = null;
            try {
              var ae = doc.activeElement;
              if (ae && header.contains && header.contains(ae)) return; // 正在搜索框里输入，别藏
              rootEl.classList.remove('vtb-th-hd-show');
              try { header.style.setProperty('transform', 'translateY(-105%)', 'important'); } catch (_) {}
            } catch (_) {}
          }, 450);
        }
        try { if (strip && strip.addEventListener) { strip.addEventListener('mouseenter', showHd); strip.addEventListener('mouseleave', scheduleHdHide); } } catch (_) {}
        try { header.addEventListener('mouseenter', showHd); header.addEventListener('mouseleave', scheduleHdHide); } catch (_) {}
        try {
          header.addEventListener('focusin', showHd);
          header.addEventListener('focusout', function (ev) {
            try {
              var rt = ev && ev.relatedTarget;
              if (!(rt && header.contains && header.contains(rt))) scheduleHdHide();
            } catch (_) { scheduleHdHide(); }
          });
        } catch (_) {}
        try {
          doc.addEventListener('mousemove', function (ev) {
            if (!ev) return;
            if (ev.clientY <= 24) { showHd(); return; }
            try {
              var hr = header.getBoundingClientRect();
              if (hr && ev.clientY > hr.bottom + 30) scheduleHdHide();
            } catch (_) {}
          });
        } catch (_) {}
      }
      return true;
    }
    // 把播放器及其祖先容器拉满幅（上方含搜索表单的祖先停手，搜索栏所在的顶栏改走自动隐藏）；
    // 播放器本体满幅宽、整屏高贴在最上方；下方资讯仍可向下滚动。
    function applyTheater(doc) {
      var player = findTheaterPlayer(doc);
      if (!player || !player.getBoundingClientRect) return false;
      var chain = [], n = player;
      while (n && n !== doc.body && n !== doc.documentElement) { chain.push(n); n = n.parentElement; }
      if (!chain.length) return false;
      var playerBox = null;
      for (var i = 1; i < chain.length; i++) {
        var r = chain[i].getBoundingClientRect();
        if (r && r.width > 200 && r.height > 100) {
          var ratio = r.width / r.height;
          if (ratio > 1.4 && ratio < 2.1) { playerBox = chain[i]; break; }
        }
      }
      if (!playerBox) playerBox = chain[1] || player.parentElement || player;
      var playerTop = 0;
      try { playerTop = playerBox.getBoundingClientRect().top || 0; } catch (_) {}
      var stopped = false;
      chain.forEach(function (el) {
        if (el === player) { if (el.classList) el.classList.add(el.tagName === 'IFRAME' ? 'vtb-th-frame' : 'vtb-th-video'); return; }
        if (el.classList) el.classList.add('vtb-th-fit');
        if (!stopped) {
          try {
            var f = el.querySelector && el.querySelector('form');
            if (f) { var fr = f.getBoundingClientRect(); if (fr && fr.bottom <= playerTop + 4) stopped = true; }
          } catch (_) {}
        }
        if (!stopped && el.classList) el.classList.add('vtb-th-wide');
      });
      if (playerBox.classList) playerBox.classList.add('vtb-th-player');
      // 记下滚动条宽度：播放器满幅宽时扣掉它，右缘刚好贴到可视区边缘、不出横向滚动。
      try {
        var view = doc.defaultView || win;
        var sbw = 0;
        if (view && doc.documentElement && doc.documentElement.clientWidth) {
          sbw = Math.max(0, Math.min(50, (view.innerWidth || 0) - doc.documentElement.clientWidth));
        }
        if (doc.documentElement && doc.documentElement.style && doc.documentElement.style.setProperty) {
          doc.documentElement.style.setProperty('--vtb-sbw', sbw + 'px');
        }
      } catch (_) {}
      try { var hd = findTheaterHeader(doc, playerTop); if (hd) applyTheaterHeader(doc, hd); } catch (_) {}
      return true;
    }
    var lastPlayer = null, moTimer = null;
    function tryTheater() {
      if (!isPlayPage()) return;
      var p = findTheaterPlayer(document);
      if (!p || !p.classList) return;
      if (p === lastPlayer && (p.classList.contains('vtb-th-frame') || p.classList.contains('vtb-th-video'))) return;
      if (applyTheater(document)) lastPlayer = p;
    }
    function initTheater() {
      if (!isPlayPage()) return;
      ensureTheaterCss(document);
      tryTheater();
      win.setInterval(tryTheater, 1500);
      try { win.addEventListener('resize', function () { lastPlayer = null; tryTheater(); }); } catch (_) {}
      try {
        if (typeof MutationObserver !== 'undefined') {
          var mo = new MutationObserver(function () {
            if (moTimer) return;
            moTimer = win.setTimeout(function () { moTimer = null; tryTheater(); }, 250);
          });
          mo.observe(document.body || document.documentElement, { childList: true, subtree: true });
        }
      } catch (_) {}
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initTheater);
    else initTheater();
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
      var previousSyncReady = PRIVATE_SYNC.onReady;
      PRIVATE_SYNC.onReady = function () {
        if (typeof previousSyncReady === 'function') { try { previousSyncReady(); } catch (_) {} }
        gmSet('vtb_drive_linked_v1', true);
        scheduleCloudSync(300);
      };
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

  /* ═══════════ 模块N：YouTube 首页过滤（已看过 / 会员专享）═══════════ */
  var VTB_YTHIDE = null;
  (function () {
    var top = false;
    try { top = win.top === win; } catch (_) {}
    if (!isYouTube || !top) return;

    var WATCH_OFF = 'vtb_yt_hide_watched_off', MEMBER_OFF = 'vtb_yt_hide_members_off';
    var CSS_ID = 'vtb-yth-css';
    var timer = null;
    var counts = { watched: 0, members: 0 };
    var shelfSections = new Set();
    var guideEntries = new Set();
    // 分类结果缓存：hasMembers 要 innerText + 全子树 shadow 遍历，每 1.2s 对全页卡片重算是首页最贵的热点。
    // 由 MutationObserver 定向失效（只认卡片/推广区/左侧栏游戏入口里的增删），空闲时定时扫描近乎零成本。
    var cardCache = new Map();
    var promoShelfCache = null;
    var playablesCache = null;
    var playablesGuideCache = null;

    var CSS = '.vtb-yth-hidden{display:none!important;}';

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
    function isMemberLabel(value) {
      var text = String(value || '').replace(/[\s\u200b\ufeff]+/g, '').toLowerCase();
      return /会员专享|仅限会员|members?[-_]?only|members?only|channelmembers|メンバー限定|멤버전용/.test(text);
    }

    // YouTube 的新卡片用 yt-badge-shape 展示会员标记；旧版徽章及 Shadow DOM 一并兼容。
    function hasMembers(it) {
      try {
        if (isMemberLabel(it.innerText) || isMemberLabel(it.textContent)) return true;
        var roots = [it], nodes = [], seenRoots = new Set();
        while (roots.length) {
          var root = roots.pop();
          if (!root || seenRoots.has(root)) continue;
          seenRoots.add(root);
          var found = root.querySelectorAll(
            '[class*="members-only" i],[class*="member-only" i],[aria-label],[title],' +
            'ytd-badge-supported-renderer,yt-badge-shape,yt-badge-view-model,' +
            '.badge-shape-wiz,.badge-shape-wiz__text,.ytBadgeShape__text,yt-chip-cloud-chip-renderer'
          );
          for (var i = 0; i < found.length; i++) nodes.push(found[i]);
          var all = root.querySelectorAll('*');
          for (var j = 0; j < all.length; j++) {
            try { if (all[j].shadowRoot) roots.push(all[j].shadowRoot); } catch (_) {}
          }
        }
        for (var k = 0; k < nodes.length; k++) {
          var node = nodes[k];
          if (isMemberLabel(node.innerText) || isMemberLabel(node.textContent) ||
            isMemberLabel(node.getAttribute('aria-label')) || isMemberLabel(node.getAttribute('title'))) return true;
          var cls = String(node.className && node.className.baseVal || node.className || '');
          if (/members?[-_]?only|member-only/i.test(cls)) return true;
        }
      } catch (_) {}
      return false;
    }

    // Hide the standalone membership-benefits upsell shelf (not just member-only video cards).
    function findMembershipPromoSections() {
      var matches = new Set();
      var selector = 'ytd-rich-section-renderer,ytd-rich-shelf-renderer,ytd-shelf-renderer,ytd-item-section-renderer,ytd-rich-grid-row,ytd-brand-video-shelf-renderer';
      var targets;
      try { targets = document.querySelectorAll(selector); } catch (_) { return matches; }
      for (var i = 0; i < targets.length; i++) {
        var section = targets[i], text = '';
        try { text = String(section.innerText || section.textContent || '').replace(/[\s\u200b\ufeff]+/g, '').toLowerCase(); } catch (_) {}
        // 推广架标题措辞随活动换（「订阅会员方案，获得更多福利」→「订阅会员方案，享享更多福利」等），
        // 只锚定稳定前缀「订阅会员方案」，不再依赖中段文案。
        if (/解锁更多会员专属福利|订阅会员方案|unlockmore(?:(?:channel)?members?(?:ship)?)(?:only)?(?:benefits|perks)/i.test(text)) matches.add(section);
      }
      // If nested supported containers both match, hide only the innermost one to avoid
      // accidentally collapsing an entire page section around the promo.
      matches.forEach(function (section) {
        var nested = false;
        matches.forEach(function (other) { if (other !== section && section.contains(other)) nested = true; });
        if (nested) matches.delete(section);
      });
      return matches;
    }
    // Hide the YouTube Playables shelf (「游戏大本营」) on Home/Subscriptions only.
    // Primary signal is structural: mini-game cards, the [is-mini-game-card-shelf]
    // marker, or links into /playables (the shelf heading link and every game card
    // point there), climbed to the nearest shelf/section host. That is independent
    // of UI language (Playables / 游戏大本营 / 遊戲角落 / Jugables ...) and of the
    // shelf title wording. The localized-title pass is only a fallback for the day
    // YouTube renames the card elements but keeps the heading.
    function findPlayablesSections() {
      var matches = new Set();
      var HOST_SEL = 'ytd-rich-section-renderer,ytd-rich-shelf-renderer,ytd-shelf-renderer,' +
        'ytd-item-section-renderer,ytd-rich-grid-row,ytd-brand-video-shelf-renderer,' +
        'ytd-horizontal-card-list-renderer,[is-mini-game-card-shelf]';
      function hostOf(el) {
        try {
          if (!el) return null;
          if (typeof el.closest === 'function') {
            var host = el.closest(HOST_SEL);
            if (host) return host;
          }
          if (typeof el.hasAttribute === 'function' && el.hasAttribute('is-mini-game-card-shelf')) return el;
        } catch (_) {}
        return null;
      }
      try {
        var cards = document.querySelectorAll('ytd-mini-game-card-view-model,mini-game-card-view-model,[is-mini-game-card-shelf]');
        for (var i = 0; i < cards.length; i++) {
          var cardHost = hostOf(cards[i]);
          if (cardHost) matches.add(cardHost);
        }
      } catch (_) {}
      try {
        var links = document.querySelectorAll('a[href^="/playables"]');
        for (var j = 0; j < links.length; j++) {
          var linkHost = hostOf(links[j]);
          if (linkHost) matches.add(linkHost);
        }
      } catch (_) {}
      try {
        var targets = document.querySelectorAll(
          'ytd-rich-section-renderer,ytd-rich-shelf-renderer,ytd-shelf-renderer,' +
          'ytd-item-section-renderer,ytd-rich-grid-row,ytd-brand-video-shelf-renderer,' +
          'ytd-horizontal-card-list-renderer'
        );
        for (var k = 0; k < targets.length; k++) {
          var section = targets[k], text = '';
          try { text = String(section.innerText || section.textContent || '').replace(/[\s\u200b\ufeff]+/g, '').toLowerCase(); } catch (_) {}
          if (/youtube游戏大本营|游戏大本营|遊戲角落|无需下载和安装|即时畅玩游戏|youtubeplayables|jugables|saladejogos|jeuxint|игротека|hazıroyunlar|ゲームルーム|게임룸|chơigame/.test(text)) matches.add(section);
        }
      } catch (_) {}
      // Same innermost-only rule as the membership promo: nested matches keep
      // only the innermost host so a page-level wrapper is never collapsed.
      matches.forEach(function (section) {
        var nested = false;
        matches.forEach(function (other) { if (other !== section && section.contains(other)) nested = true; });
        if (nested) matches.delete(section);
      });
      return matches;
    }
    // Hide the Playables entry from the left guide (expanded and mini forms).
    // Unlike the home shelf, guide navigation is not home-only: this runs on
    // every YouTube page. A /playables href inside the entry is the primary
    // signal; the entry label is the fallback if the href form changes.
    function findPlayablesGuideEntries() {
      var matches = new Set();
      var ENTRY_SEL = 'ytd-guide-entry-renderer,ytd-mini-guide-entry-renderer';
      function entryIsPlayables(entry) {
        try {
          if (entry.querySelector && entry.querySelector('a[href^="/playables"]')) return true;
        } catch (_) {}
        try {
          var anchors = entry.querySelectorAll ? entry.querySelectorAll('a') : [];
          for (var a = 0; a < anchors.length; a++) {
            var href = '';
            try { href = String(anchors[a].getAttribute('href') || ''); } catch (_) {}
            if (/^(?:https?:\/\/[^/]+)?\/playables(?:[/?#]|$)/.test(href)) return true;
          }
        } catch (_) {}
        var text = '';
        try { text = String(entry.innerText || entry.textContent || '').replace(/[\s\u200b\ufeff]+/g, '').toLowerCase(); } catch (_) {}
        return /^(?:youtube)?(?:游戏大本营|遊戲角落|playables|jugables|saladejogos|jeuxint(?:égrés)?|игротека|hazıroyunlar|ゲームルーム|게임룸|chơigame)$/.test(text);
      }
      try {
        var entries = document.querySelectorAll(ENTRY_SEL);
        for (var i = 0; i < entries.length; i++) {
          if (entryIsPlayables(entries[i])) matches.add(entries[i]);
        }
      } catch (_) {}
      try {
        var links = document.querySelectorAll('a[href^="/playables"]');
        for (var j = 0; j < links.length; j++) {
          var hostEntry = null;
          try { hostEntry = links[j].closest && links[j].closest(ENTRY_SEL); } catch (_) {}
          if (hostEntry) matches.add(hostEntry);
        }
      } catch (_) {}
      return matches;
    }
    function applyPlayablesGuideFilter() {
      if (!playablesGuideCache) playablesGuideCache = findPlayablesGuideEntries();
      var next = new Set();
      playablesGuideCache.forEach(function (entry) { next.add(entry); });
      guideEntries.forEach(function (entry) {
        if (!next.has(entry)) { try { entry.classList.remove('vtb-yth-hidden'); } catch (_) {} }
      });
      next.forEach(function (entry) { try { entry.classList.add('vtb-yth-hidden'); } catch (_) {} });
      guideEntries = next;
    }
    // 会员推广架与「游戏大本营」游戏架同为首页推广搁架，与会员专享影片一样始终隐藏（没有开关），
    // 工具箱面板里的两个按钮只切看过的 / 会员专享。游戏架只随首页过滤处理、专页本身不受影响；
    // 左侧栏入口则由 applyPlayablesGuideFilter() 在所有页面处理（见上方）。
    function applyShelfFilters() {
      if (!promoShelfCache) promoShelfCache = findMembershipPromoSections();
      if (!playablesCache) playablesCache = findPlayablesSections();
      var next = new Set();
      promoShelfCache.forEach(function (section) { next.add(section); });
      playablesCache.forEach(function (section) { next.add(section); });
      shelfSections.forEach(function (section) {
        if (!next.has(section)) { try { section.classList.remove('vtb-yth-hidden'); } catch (_) {} }
      });
      next.forEach(function (section) { try { section.classList.add('vtb-yth-hidden'); } catch (_) {} });
      shelfSections = next;
    }
    function toggle(kind) {
      var key = kind === 'watched' ? WATCH_OFF : MEMBER_OFF;
      var nowHiding = kind === 'watched' ? hideWatched() : hideMembers();
      try { if (nowHiding) localStorage.setItem(key, '1'); else localStorage.removeItem(key); } catch (_) {}
      apply(true);
    }
    function apply(force) {
      ensureStyle();
      applyPlayablesGuideFilter();
      if (!eligible()) {
        teardown(true);
        return;
      }
      var hw = hideWatched(), hm = hideMembers();
      var foundItems = document.querySelectorAll(
        'ytd-rich-item-renderer,ytd-video-renderer,ytd-grid-video-renderer,yt-lockup-view-model,yt-lockup-view-model-v2'
      );
      var items = [], seenItems = new Set();
      for (var fi = 0; fi < foundItems.length; fi++) {
        var candidate = foundItems[fi];
        var card = candidate.closest('ytd-rich-item-renderer,ytd-video-renderer,ytd-grid-video-renderer') || candidate;
        if (!seenItems.has(card)) { seenItems.add(card); items.push(card); }
      }
      var cw = 0, cm = 0;
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var cached = cardCache.get(it);
        if (!cached) { cached = { watched: hasWatched(it), member: hasMembers(it) }; cardCache.set(it, cached); }
        var watched = cached.watched, member = cached.member;
        // 计数与当前开关无关：设置面板里要能报告本页各有多少个。
        if (watched) cw++;
        if (member) cm++;
        if ((watched && hw) || (member && hm)) it.classList.add('vtb-yth-hidden');
        else it.classList.remove('vtb-yth-hidden');
      }
      counts.watched = cw;
      counts.members = cm;
      applyShelfFilters();
    }
    // keepGuide=true 只拆首页过滤那部分（影片卡与搁架）；左侧栏游戏入口
    // 在所有页面隐藏，非首页页面上也不能被这里的清理误放出来。
    function teardown(keepGuide) {
      shelfSections.clear();
      cardCache.clear(); promoShelfCache = null; playablesCache = null;
      if (!keepGuide) { guideEntries.clear(); playablesGuideCache = null; }
      try {
        var hidden = document.querySelectorAll('.vtb-yth-hidden');
        for (var i = 0; i < hidden.length; i++) {
          if (keepGuide && guideEntries.has(hidden[i])) continue;
          hidden[i].classList.remove('vtb-yth-hidden');
        }
      } catch (_) {}
    }
    function schedule() {
      if (timer) return;
      timer = NATIVE.setTimeout(function () { timer = null; apply(false); }, 220);
    }

    try {
      win.addEventListener('yt-navigate-finish', function () { schedule(); });
      win.addEventListener('yt-page-data-updated', schedule);
      win.addEventListener('scroll', schedule, { passive: true });
      win.addEventListener('resize', schedule, { passive: true });
    } catch (_) {}
    // 定向失效：只有增删的节点落在卡片、推广区或左侧栏游戏入口里才清缓存并重扫，其余 mutation（悬停层等）一律忽略。
    try {
      var TOUCH_SEL = 'ytd-rich-item-renderer,ytd-video-renderer,ytd-grid-video-renderer,yt-lockup-view-model,' +
        'yt-lockup-view-model-v2,ytd-rich-section-renderer,ytd-rich-shelf-renderer,ytd-shelf-renderer,' +
        'ytd-item-section-renderer,ytd-rich-grid-row,ytd-brand-video-shelf-renderer,' +
        'ytd-horizontal-card-list-renderer,ytd-mini-game-card-view-model,mini-game-card-view-model,' +
        '[is-mini-game-card-shelf],ytd-guide-entry-renderer,ytd-mini-guide-entry-renderer';
      new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var rec = records[i];
          if (rec.type !== 'childList') continue;
          var touched = false;
          for (var L = 0; L < 2 && !touched; L++) {
            var nodes = L === 0 ? rec.addedNodes : rec.removedNodes;
            for (var j = 0; j < nodes.length && !touched; j++) {
              var n = nodes[j];
              if (!n) continue;
              var el = n.nodeType === 1 ? n : (n.nodeType === 3 ? n.parentElement : null);
              if (el && el.closest && el.closest(TOUCH_SEL)) touched = true;
            }
          }
          if (touched) { cardCache.clear(); promoShelfCache = null; playablesCache = null; playablesGuideCache = null; schedule(); }
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (_) {}
    try { NATIVE.setInterval(function () { if (!document.hidden) apply(false); }, 1200); } catch (_) {}
    schedule();

    VTB_YTHIDE = {
      supported: true,
      hidingWatched: hideWatched,
      hidingMembers: hideMembers,
      toggleWatched: function () { toggle('watched'); },
      toggleMembers: function () { toggle('members'); },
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
        // 内容区滚动条不占位、不显示：否则一出现就把面板内容挤窄。
        '#vtb-drawer .vtb-body{padding:18px 16px 24px;gap:12px;overscroll-behavior:contain;scrollbar-width:none;-ms-overflow-style:none;}',
        '#vtb-drawer .vtb-body::-webkit-scrollbar{width:0;height:0;display:none;}',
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
        // 默认隐藏当前网页不适用的图标；顶部开关打开后全部显示（灰色）。
        '#vtb-drawer .vtb-app-grid.vtb-grid-hide-unavailable .vtb-app.vtb-app-unavailable{display:none;}',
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
        return unsupportedPanel('pager', '无限翻页', VTB_GOOGLE.active ? '仅适用于 Google 搜索结果页（/search）。' : '仅影片列表页或 Google 搜索页生效。');
      }
      var google = !!VTB_GPAGER;
      return '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-pager" data-vtb-panel="pager" aria-labelledby="vtb-app-pager" hidden>' +
        panelHead('⤓', '无限翻页', google ? 'Google 搜索结果' : (VTB_SITE === 'dyrs' ? '电影人生影片列表' : VTB_SITE === 'didahd' ? '嘀嗒影视影片列表' : VTB_SITE === 'ncat' ? '网飞猫影片列表' : '共青春影院影片列表'), '即时生效', 'blue') +
        swRow(google ? 'vtb_g_pager_off' : 'vtb_gqc_pager_off', '自动加载下一页', google ? '接近底部自动加载下一页' : '接近底部自动加载下一页') +
        '<div class="vtb-tip vtb-status-line" id="vtb-pager-status">正在准备…</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-primary" type="button" id="vtb-pager-load" data-vtb-act="pager-load">立即加载下一页</button></div>' +
        '<div class="vtb-tip vtb-bl-note">' + (google
          ? '沿用 Google 下一页链接（网页/图片/新闻/视频），原分页保留，失败可重试。'
          : '沿用网站下一页与筛选条件，原分页保留，与黑名单联动；失败可重试。') + '</div></section>';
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
        '<div class="vtb-row" style="padding:6px 2px 8px"><span class="vtb-name">显示全部功能<small>默认只显示当前网页可用的图标；开启后不适用的灰色图标也显示出来</small></span>' +
        '<button class="vtb-sw" id="vtb-showall" type="button" role="switch" aria-checked="false" aria-label="显示全部功能"></button></div>' +
        '<div class="vtb-app-grid" aria-label="功能列表">' +
        appTile('fix', '◉', '破音修复', '音频', 'mint', isYouTubeDomain) +
        appTile('awake', '☼', '屏幕常亮', '播放', 'amber') +
        appTile('picture', '▣', '画面调整', '画面', 'blue') +
        appTile('youtube', '▶', 'YouTube', '原声 · 去广告', 'purple', !isYouTube) +
        appTile('scroll', '↕', '自动滚屏', '浏览', 'cyan') +
        appTile('blacklist', '⊘', '影片黑名单', '个人屏蔽', 'rose', !VTB_BLACKLIST) +
        appTile('progress', '◐', '观看进度', '跨站续看', 'mint', !VTB_PROGRESS) +
        appTile('ubl', '⛔', '搜索屏蔽', 'Google 结果', 'rose', !VTB_UBL) +
        appTile('pager', '⤓', '无限翻页', '自动加载', 'blue', !pagerApi() || !pagerApi().supported) +
        appTile('drive', '☁', '云端备份', (VTB_CLOUD && VTB_CLOUD.connected()) ? '已连接' : 'Google', 'blue', false) +
        appTile('arena', '↻', 'Arena AI', '续作 · 附件', 'purple', !isArena) +
        '</div>' +
        '<div class="vtb-app-empty" id="vtb-app-empty"><span class="vtb-empty-mark">✧</span><span>选择上方功能，查看详细设置</span></div>' +

        (isArena ? '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-arena" data-vtb-panel="arena" aria-labelledby="vtb-app-arena" hidden>' +
        panelHead('↻', 'Arena AI', '继续工作 · 文本附件', 'Arena 工具', 'purple') +
        swRow('vtb_arena_continue_off', '自动点击「继续工作」', '自动继续，关闭后刷新生效') +
        swRow('vtb_arena_txtjpg_off', 'txt.jpg 快捷按钮', 'Chat / Agent 旁按钮，即时生效') +
        '<div class="vtb-tip vtb-status-line" id="vtb-arena-status">正在检查状态…</div>' +
        '<div class="vtb-tip vtb-bl-note">识别可见的「继续工作」/ Keep working 按钮，也兼容「继续任务」/ Continue task 文案；不会点击「是」或「否」。适用于 arena.ai 及其子域名。</div>' +
        '</section>' : unsupportedPanel('arena', 'Arena AI 续作', '仅在 arena.ai 页面生效。')) +

        (isYouTubeDomain ? unsupportedPanel('fix', '破音修复', 'YouTube 使用原生流，无需此项。') : '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-fix" data-vtb-panel="fix" aria-labelledby="vtb-app-fix" hidden>' +
        panelHead('◉', '破音修复', 'HLS 修复与声音守护', '刷新生效', 'mint') +
        swRow('hlsfix_off', '破音修复', '修复旧版 HLS 破音') +
        '<div class="vtb-group-label">声音守护</div>' +
        '<div class="vtb-row"><span class="vtb-name">本域名守护<small id="vtb-myhost"></small></span>' +
        '<button class="vtb-sw" id="vtb-wdsw" aria-label="本域名守护"></button></div>' +
        '<div class="vtb-tip" id="vtb-wdlist" style="margin:2px 0"></div>' +
        '<div class="vtb-btnrow"><button class="vtb-act" data-vtb-act="reset-hosts">恢复内置名单</button></div>' +
        '</section>') +

        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-awake" data-vtb-panel="awake" aria-labelledby="vtb-app-awake" hidden>' +
        panelHead('☼', '屏幕常亮', '播放时保持屏幕唤醒', '刷新生效', 'amber') +
        swRow('hlsfix_nosleep_off', '屏幕常亮', '播放时屏幕常亮') +
        '</section>' +

        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-picture" data-vtb-panel="picture" aria-labelledby="vtb-app-picture" hidden>' +
        panelHead('▣', '画面调整', '缩放、旋转和位置', '即时操作', 'blue') +
        swRow('vt_off', '画面调整', '更改后刷新生效') +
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
        panelHead('▶', 'YouTube', '原声与广告过滤', '刷新生效', 'purple') +
        swRow('ytorig_off', 'YT 原声', '过滤自动配音') +
        swRow('ytad_off', 'YT 去广告', '播放与页面净化') +
        swRow('vtb_yt_webfs_off', '影院模式（网页全屏）', '铺满窗口，顶栏自动隐藏（Esc 退出）') +
        '<div class="vtb-tip vtb-status-line" id="vtb-webfs-stat"></div>' +
        '<div class="vtb-tip">首页自动隐藏：看过的、会员专享/推广、「游戏大本营」（专页除外）。</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act" type="button" id="vtb-yth-watched" data-vtb-act="yth-watched">显示看过的</button>' +
        '<button class="vtb-act" type="button" id="vtb-yth-members" data-vtb-act="yth-members">显示会员专享</button></div>' +
        '<div class="vtb-tip vtb-status-line" id="vtb-yth-stat"></div>' +
        '</section>' : unsupportedPanel('youtube', 'YouTube', '仅 YouTube 网页版生效。')) +

        '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-scroll" data-vtb-panel="scroll" aria-labelledby="vtb-app-scroll" hidden>' +
        panelHead('↕', '自动滚屏', '悬浮按钮与悬停滚动', '即时生效', 'cyan') +
        swRow('vtb_sc_off', '悬浮滚屏按钮', '显示 ↑ / ↓，可拖拽') +
        swRow('vtb_sc_hover_off', '悬停自动滚动', '停在按钮上连续滚动') +
        '<div class="vtb-row" style="padding-bottom:2px"><span class="vtb-name">悬停滚动速度<small>2 ~ 100 像素/帧</small></span>' +
        '<span class="vtb-badge" id="vtb-sc-speed-val">' + esc(lsGet('vtb_sc_speed', '20')) + ' px</span></div>' +
        '<div class="vtb-slider"><input type="range" class="vtb-range" id="vtb-sc-speed" aria-label="悬停滚动速度" min="2" max="100" step="1" value="' + esc(lsGet('vtb_sc_speed', '20')) + '"></div>' +
        '<div class="vtb-tip" id="vtb-sc-pos-tip" style="margin-top:4px">按钮位置</div>' +
        '<div class="vtb-btnrow">' +
        '<button class="vtb-act" data-vtb-act="sc-pos:bottom-right">右下角</button>' +
        '<button class="vtb-act" data-vtb-act="sc-pos:right-center">右侧居中</button>' +
        '<button class="vtb-act" data-vtb-act="sc-pos:left-bottom">左下角</button>' +
        '</div></section>' +

        (VTB_BLACKLIST ? '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-blacklist" data-vtb-panel="blacklist" aria-labelledby="vtb-app-blacklist" hidden>' +
        panelHead('⊘', '影片黑名单', '只屏蔽自己标记的影片', '即时生效', 'rose') +
        swRow('vtb_gqc_blacklist_off', '启用黑名单', '关闭后显示所有影片，不删除名单') +
        '<div class="vtb-tip vtb-bl-note">列表卡片点「屏蔽」，或在详情/播放页标记当前影片；按编号隐藏整部，不阻止直接访问。加入屏蔽时也会同时删除这部片的观看记录（点「解除」恢复时不删）。</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-primary" type="button" data-vtb-act="bl-current" id="vtb-bl-current">标记当前影片</button></div>' +
        '<div class="vtb-row"><div class="vtb-name">暂时显示已屏蔽影片<small>仅这次浏览，刷新后恢复隐藏</small></div>' +
        '<button class="vtb-sw vtb-pv" type="button" role="switch" aria-checked="false" aria-label="暂时显示已屏蔽影片" data-vtb-act="bl-preview" id="vtb-bl-preview"></button></div>' +
        '<div class="vtb-group-label">已屏蔽 <span id="vtb-bl-count">0</span> 部影片</div>' +
        '<div class="vtb-tip vtb-bl-note" id="vtb-bl-info">名单不在此展开。</div>' +
        '<div class="vtb-tip vtb-bl-note">清除网站数据会丢名单，先导出副本。</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act" type="button" data-vtb-act="bl-export">导出副本</button>' +
        '<input type="file" id="vtb-bl-import" accept="application/json,.json" hidden>' +
        '<button class="vtb-act" type="button" data-vtb-act="bl-import">导入副本</button></div></section>' : unsupportedPanel('blacklist', '影片黑名单', '仅影片站点生效。')) +

        (VTB_PROGRESS ? '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-progress" data-vtb-panel="progress" aria-labelledby="vtb-app-progress" hidden>' +
        panelHead('◐', '观看进度', '换站接着看', '即时生效', 'mint') +
        swRow('vtb_progress_off', '启用观看进度', '自动保存，暂停/离开补存') +
        '<div class="vtb-tip vtb-bl-note">播放时自动保存，暂停或离开页面时补存，不拦截离开。跨域播放器读不到时间时只记集数。换站按片名提示续看，同名不同片可在下方清除。云同步统一在「云端备份」。</div>' +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-primary" type="button" data-vtb-act="prog-record-current">记录当前进度</button></div>' +
        '<div class="vtb-group-label">在看 <span id="vtb-prog-count">0</span> 部</div>' +
        '<div id="vtb-prog-list"></div>' +
        '<div class="vtb-btnrow"><button class="vtb-act" type="button" data-vtb-act="prog-export">导出副本</button>' +
        '<input type="file" id="vtb-prog-import" accept="application/json,.json" hidden>' +
        '<button class="vtb-act" type="button" data-vtb-act="prog-import">导入副本</button></div>' +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-danger" type="button" data-vtb-act="prog-clear-all">清除全部进度</button></div></section>' : unsupportedPanel('progress', '观看进度', '仅影片站点生效。')) +

        (VTB_UBL ? '<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-ubl" data-vtb-panel="ubl" aria-labelledby="vtb-app-ubl" hidden>' +
        panelHead('⛔', '搜索屏蔽', '兼容 uBlacklist 规则', '即时生效', 'rose') +
        swRow('vtb_ubl_off', '启用搜索屏蔽', '隐藏命中规则的 Google 搜索结果') +
        swRow('vtb_ubl_buttons_off', '结果屏蔽按钮', '悬停时显示「⊘ 屏蔽本站」', false) +
        '<div class="vtb-tip vtb-status-line" id="vtb-ubl-status">正在读取规则…</div>' +
        '<div class="vtb-row"><div class="vtb-name">暂时显示被屏蔽的结果<small>仅这次浏览，刷新后恢复隐藏</small></div>' +
        '<button class="vtb-sw vtb-pv" type="button" role="switch" aria-checked="false" aria-label="暂时显示被屏蔽的结果" data-vtb-act="ubl-preview" id="vtb-ubl-preview"></button></div>' +
        '<div class="vtb-tip vtb-bl-note">悬停结果点「⊘ 屏蔽本站」；打开预览后，条目右上角有「解除」。备份在「云端备份」。</div>' +
        '</section>' : unsupportedPanel('ubl', '搜索屏蔽', '仅在 Google 搜索结果页生效。')) +

        ('<section class="vtb-sec vtb-main-sec vtb-app-panel" id="vtb-panel-drive" data-vtb-panel="drive" aria-labelledby="vtb-app-drive" hidden>' +
        panelHead('☁', '云端备份', '一次连接，全浏览器共用', '', 'blue') +
        '<div class="vtb-tip vtb-status-line" id="vtb-drive-status">' + esc(VTB_CLOUD ? VTB_CLOUD.text() : driveStatus) + '</div>' +
        (VTB_BLACKLIST || VTB_UBL || VTB_PROGRESS ? '<div class="vtb-tip vtb-status-line" id="vtb-drive-sync" style="display:none"></div>' : '') +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-primary" type="button" data-vtb-act="drive-connect">连接 Google</button><button class="vtb-act" type="button" data-vtb-act="drive-renew">检查续期</button></div>' +
        ((VTB_BLACKLIST || VTB_UBL || VTB_PROGRESS) ? '<div class="vtb-btnrow"><button class="vtb-act" type="button" data-vtb-act="drive-sync-all">同步所有数据</button></div>' : '') +
        '<div class="vtb-btnrow"><button class="vtb-act vtb-danger" type="button" data-vtb-act="drive-disconnect">断开连接</button></div>' +

        '<div class="vtb-tip vtb-bl-note">一次连接全站共用，到期自动静默续期。黑名单按站分开备份；屏蔽/解除按时间戳合并，解除记录云端保留 7 天，超期未同步以云端为准。</div>' +
        '</section>') +

        pagerPanel +

        '</div>' +
        '<div class="vtb-reload" id="vtb-reload">设置已更改，<a href="#" data-vtb-act="reload">点此刷新页面</a>生效</div>'
      );
      drAppend(drawer);

      var mask = document.createElement('div');
      mask.id = 'vtb-mask';
      mask.addEventListener('click', closeDrawer);
      drAppend(mask);

      bindDrawer();
      refreshWdUI();
      refreshScUI();
      applyGridFilter();
      refreshBlacklistUI();
      refreshProgressUI();
      refreshPagerUI();
      refreshUblUI();
      refreshDriveUI();
      refreshArenaUI();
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

    function refreshProgressUI() {
      if (!drawer || !VTB_PROGRESS) return;
      var count = drawer.querySelector('#vtb-prog-count');
      var box = drawer.querySelector('#vtb-prog-list');
      if (!count || !box) return;
      var items = VTB_PROGRESS.list();
      count.textContent = String(items.length);
      if (!items.length) {
        setSafeHTML(box, '<div class="vtb-tip vtb-bl-note">还没有进度。播放任意一集后会自动记下。</div>');
        return;
      }
      var cur = VTB_PROGRESS.current();
      var html = '';
      for (var i = 0; i < items.length; i++) {
        var e = items[i];
        var isCur = !!(cur && cur.key === e.key);
        var when = '';
        try { when = new Date(e.updatedAt).toLocaleString(); } catch (_) {}
        html += '<div class="vtb-row" style="align-items:flex-start;gap:8px">' +
          '<span class="vtb-name" style="flex:1;min-width:0">' + esc(e.title) +
          '<small>第' + e.ep + '集 · ' + esc(VTB_PROGRESS.fmt(e.pos)) + (e.dur ? ' / ' + esc(VTB_PROGRESS.fmt(e.dur)) : '') +
          ' · ' + esc({ gqc: '共青春影院', ncat: '网飞猫', didahd: '嘀嗒影视', dyrs: '电影人生' }[e.site] || e.site) +
          (when ? ' · ' + esc(when) : '') + (isCur ? ' · 当前页' : '') + '</small></span>' +
          '<button class="vtb-act" type="button" data-vtb-act="prog-clear:' + esc(e.key) + '">清除</button></div>';
      }
      setSafeHTML(box, html);
    }

    function refreshDriveUI() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-drive-status');
      if (box) box.textContent = VTB_CLOUD ? VTB_CLOUD.text() : driveStatus;
      var syncBox = drawer.querySelector('#vtb-drive-sync');
      if (syncBox) { syncBox.textContent = driveSync || ''; syncBox.style.display = driveSync ? '' : 'none'; }
    }
    function driveDisconnected() {
      driveSync = '已断开连接（未撤销授权，本地数据保留）';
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
        else if (d.status === 'cancelled') driveSync = '已断开连接（未撤销授权，本地数据保留）';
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
      box.textContent = '本页：看过 ' + c.watched + ' 个 · 会员专享 ' + c.members + ' 个';
      var bw = drawer.querySelector('#vtb-yth-watched');
      if (bw) {
        var hw = VTB_YTHIDE.hidingWatched();
        bw.textContent = hw ? '显示看过的' : '隐藏看过的';
        bw.classList.toggle('vtb-sel', !hw);
        bw.setAttribute('aria-pressed', hw ? 'false' : 'true');
      }
      var bm = drawer.querySelector('#vtb-yth-members');
      if (bm) {
        var hm = VTB_YTHIDE.hidingMembers();
        bm.textContent = hm ? '显示会员专享' : '隐藏会员专享';
        bm.classList.toggle('vtb-sel', !hm);
        bm.setAttribute('aria-pressed', hm ? 'false' : 'true');
      }
    }

    function refreshWebfsUI() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-webfs-stat');
      if (box) box.textContent = VTB_WEBFS ? VTB_WEBFS.status() : '仅 YouTube 播放页可用';
    }

    function refreshArenaUI() {
      if (!drawer) return;
      var box = drawer.querySelector('#vtb-arena-status');
      if (box) box.textContent = win.__VTB_ARENA_STATUS__ || '正在监听页面反馈，等待「继续工作」按钮';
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

    // 功能图标按可用性过滤：默认隐藏当前网页不适用的图标（灰图标），顶部开关可显示全部。
    function applyGridFilter() {
      if (!drawer) return;
      var showAll = gmGet('vtb_ui_show_all', '0') === '1';
      var grid = drawer.querySelector('.vtb-app-grid');
      if (grid) grid.classList.toggle('vtb-grid-hide-unavailable', !showAll);
      var sw = drawer.querySelector('#vtb-showall');
      if (sw) {
        sw.classList.toggle('vtb-on', showAll);
        sw.setAttribute('aria-checked', showAll ? 'true' : 'false');
      }
      if (!showAll) {
        // 隐藏生效时，若当前展开的面板属于被隐藏的图标，退回空态
        var tiles = drawer.querySelectorAll('[data-vtb-app]');
        for (var i = 0; i < tiles.length; i++) {
          if (tiles[i].classList.contains('vtb-app-selected') && tiles[i].classList.contains('vtb-app-unavailable')) {
            tiles[i].setAttribute('aria-expanded', 'false');
            tiles[i].classList.remove('vtb-app-selected');
            var panels = drawer.querySelectorAll('[data-vtb-panel]');
            for (var j = 0; j < panels.length; j++) panels[j].hidden = true;
            var empty = drawer.querySelector('#vtb-app-empty');
            if (empty) empty.hidden = false;
            break;
          }
        }
      }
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
      var showAllSw = drawer.querySelector('#vtb-showall');
      if (showAllSw) showAllSw.addEventListener('click', function () {
        var on = gmGet('vtb_ui_show_all', '0') !== '1';
        gmSet('vtb_ui_show_all', on ? '1' : '0');
        applyGridFilter();
        vtbToast(on ? '已显示全部功能（含当前网页不适用的）' : '已隐藏当前网页不适用的功能');
      });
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
        if(target&&target.id==='vtb-prog-import'&&VTB_PROGRESS&&target.files&&target.files[0]){
          var pfile=target.files[0];target.value='';
          if(pfile.size>16*1024*1024){vtbToast('副本过大，未导入');return;}
          try {
            var n=VTB_PROGRESS.importData(await pfile.text());
            vtbToast('已导入进度，共 '+n+' 部');
          } catch (_) { vtbToast('副本格式无效，未导入'); }
          return;
        }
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
          if (key === 'vtb_arena_txtjpg_off') {
            var textBoxWasOff = lsGet(key, '0') === '1';
            try {
              if (textBoxWasOff) lsDel(key); else lsSet(key, '1');
              sw.classList.toggle('vtb-on', textBoxWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_arena_txtjpg_cfg__'));
              vtbToast(textBoxWasOff ? 'Arena 文本附件输入框已开启' : 'Arena 文本附件输入框已隐藏');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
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
          } else if (key === 'vtb_gqc_pager_off' && VTB_PAGER) {
            var pagerWasOff = lsGet(key, '0') === '1';
            try {
              if (pagerWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', pagerWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_pager_cfg__'));
              vtbToast(pagerWasOff ? '自动翻页已开启' : '自动翻页已暂停');
            } catch (_) { vtbToast('无法保存设置，请检查站点存储'); }
          } else if (key === 'vtb_progress_off' && VTB_PROGRESS) {
            var progWasOff = lsGet(key, '0') === '1';
            try {
              if (progWasOff) localStorage.removeItem(key); else localStorage.setItem(key, '1');
              sw.classList.toggle('vtb-on', progWasOff);
              document.dispatchEvent(new CustomEvent('__vtb_prog_cfg__'));
              vtbToast(progWasOff ? '观看进度已启用' : '观看进度已暂停，进度仍保留');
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
        else if (a === 'drive-sync-all') {
          driveSync = '正在同步所有数据…';
          refreshDriveUI();
          var jobs = [];
          if (VTB_BLACKLIST) jobs.push({name:'影片黑名单', run:function () { return VTB_BLACKLIST.syncNow(); }});
          if (VTB_UBL) jobs.push({name:'屏蔽规则', run:function () { return VTB_UBL.syncCloud(); }});
          if (VTB_PROGRESS) jobs.push({name:'观看进度', run:function () { return VTB_PROGRESS.syncNow(); }});
          Promise.all(jobs.map(function (job) {
            return Promise.resolve().then(job.run).then(function (value) { return {name:job.name, value:value}; }, function (error) { return {name:job.name, error:error}; });
          })).then(function (results) {
            var failed = results.filter(function (result) { return result.error; });
            driveSync = failed.length
              ? '部分同步失败：' + failed.map(function (result) { return result.name + '（' + ((result.error && result.error.message) || '请重试') + '）'; }).join('；')
              : '所有数据同步完成';
            refreshDriveUI();
            if (VTB_UBL) refreshUblUI();
            if (VTB_PROGRESS) refreshProgressUI();
          });
        }
        else if (a === 'prog-record-current' && VTB_PROGRESS) {
          var saved = VTB_PROGRESS.recordCurrent();
          if (saved && saved.ok) vtbToast('已记录第 ' + saved.ep + ' 集' + (saved.positionAvailable ? ' · ' + VTB_PROGRESS.fmt(saved.pos) : '（未读取播放时间）'));
          else vtbToast('请在支持的影片播放页记录进度');
          refreshProgressUI();
        }
        else if (a === 'prog-export' && VTB_PROGRESS) {
          try {
            var blob=new Blob([VTB_PROGRESS.exportData()],{type:'application/json'}),url=URL.createObjectURL(blob),link=document.createElement('a');
            link.href=url;link.download='video-toolbox-progress-backup.json';link.style.display='none';document.body.appendChild(link);link.click();link.remove();setTimeout(function(){URL.revokeObjectURL(url);},1000);
            vtbToast('已导出进度副本');
          } catch (_) { vtbToast('导出失败，请检查浏览器下载权限'); }
        }
        else if (a === 'prog-import' && VTB_PROGRESS) { var pInput=drawer.querySelector('#vtb-prog-import'); if(pInput)pInput.click(); }
        else if (a === 'prog-clear-all' && VTB_PROGRESS) {
          if (VTB_PROGRESS.clearAll()) vtbToast('已清除全部进度');
          refreshProgressUI();
        }
        else if (a.indexOf('prog-clear:') === 0 && VTB_PROGRESS) {
          if (VTB_PROGRESS.clear(a.slice(11))) vtbToast('已清除该部进度');
          refreshProgressUI();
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
        else if (a === 'yth-watched' && VTB_YTHIDE) { VTB_YTHIDE.toggleWatched(); refreshYthUI(); }
        else if (a === 'yth-members' && VTB_YTHIDE) { VTB_YTHIDE.toggleMembers(); refreshYthUI(); }
        else if (a.indexOf('adj:') === 0) sendAct(a.slice(4));
        else if (a.indexOf('sc-pos:') === 0) {
          var nextPos = a.slice(7);
          lsSet('vtb_sc_pos', nextPos);
          lsDel('vtb_sc_xy');
          notifyAutoScrollCfg();
          refreshScUI();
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
      });
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && drawerOpen) closeDrawer();
      });
      document.addEventListener('__vtb_bl_change__', refreshBlacklistUI);
      document.addEventListener('__vtb_prog_change__', refreshProgressUI);
      document.addEventListener('__vtb_pager_change__', refreshPagerUI);
      document.addEventListener('__vtb_gpager_change__', refreshPagerUI);
      document.addEventListener('__vtb_ubl_change__', refreshUblUI);
      document.addEventListener('__vtb_cloud_change__', function () { refreshDriveUI(); refreshUblUI(); });
      document.addEventListener('__vtb_ubl_toast__', function (ev) { vtbToast(String((ev && ev.detail) || '')); });
      document.addEventListener('__vtb_state__', function () {
        if (drawerOpen) { updateAdjStatus(); refreshScUI(); }
      });
      document.addEventListener('__vtb_arena_status__', refreshArenaUI);
    }

    function openDrawer() {
      if (!drawer) buildDrawer();
      refreshScUI();
      applyGridFilter();
      refreshBlacklistUI();
      refreshProgressUI();
      refreshPagerUI();
      refreshUblUI();
      refreshDriveUI();
      refreshWebfsUI();
      refreshYthUI();
      refreshArenaUI();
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
    function ballDefaultY() {
      return (win.innerHeight || document.documentElement.clientHeight || 0) * 0.7;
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
      ballTop(saved === null ? ballDefaultY() : saved);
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

  /* ═══════════ 模块Q：影片整理库 Pages 版抓取桥 + Drive 数据同步 ═══════════ */
  /* 云端代理取不到四个影片站的 HTML（WAF 挡机房 IP），但工具箱本来就跑在这四站和
     Pages 页上：用 GM_xmlhttpRequest 从浏览器出口取；403 时让同站标签页回传已经渲染好的
     DOM 或用它自己的 fetch 接力（带 cf_clearance），都没有就后台开一个真实标签页完成
     浏览器验证。只允许四个影片站的域名，别让页面拿桥打任意地址。
     屏蔽名单以 Drive 的 v1 池操作日志为唯一数据源，两端都追加/读取同一份日志。 */
  (function installLibraryBridge() {
    var TAG = '__vtbBridge';
    var PAGES_HOST = /^(?:www\.)?gt-not-gd\.github\.io$/i;
    var PAGES_PATH = /^\/video-toolbox\/video-library\/pages\//i;
    var SITE_HOSTS = [
      /^(?:www\.)?gqc2\.top$/i,
      /^(?:www\.)?ncat\d*\.(?:com|app)$/i,
      /^(?:www\.)?didahd\.[a-z]{2,}$/i,
      /^(?:www\.)?(?:godyrs\.cc|kingtv\.vip|dyrs\.me|dyrs\.mov)$/i
    ];
    var QUEUE = 'vtb_bridge_jobs_v1';
    var SYNC_NOW = 'vtb_bridge_sync_now_v1';
    var MAX_TEXT = 3 * 1024 * 1024;
    var GM_TIMEOUT = 12000;
    var RELAY_TIMEOUT = 12000;
    var PEER_TTL = 90000;
    var AUTOTAB_GAP = 60000;
    var OP_SCHEMA = 'vtb-sync-snapshot-v1';
    var PROG_SCHEMA = 'vtb-progress-snapshot-v1';
    var MAX_SNAPSHOTS = 20;

    var isTop = false;
    try { isTop = win.top === win; } catch (_) {}
    if (!isTop) return;
    var pathname = '';
    try { pathname = win.location.pathname || ''; } catch (_) {}
    var isPages = PAGES_HOST.test(host) && PAGES_PATH.test(pathname);
    var isSiteTab = !!VTB_SITE;
    if (!isPages && !isSiteTab) return;
    var origin = '';
    try { origin = win.location.origin; } catch (_) {}

    function post(msg) {
      var out = {};
      for (var k in msg) if (Object.prototype.hasOwnProperty.call(msg, k)) out[k] = msg[k];
      out[TAG] = 1;
      try { win.postMessage(out, '*'); } catch (_) {}
    }
    function allowed(raw) {
      try {
        var u = new URL(raw, win.location.href);
        if (!/^https?:$/.test(u.protocol) || raw.length > 2048) return null;
        if (!SITE_HOSTS.some(function (re) { return re.test(u.hostname); })) return null;
        return u;
      } catch (_) { return null; }
    }
    function short(text, status) {
      var t = String(text || '');
      if (t.length < 100) return null;
      return { status: status || 200, text: t.slice(0, MAX_TEXT) };
    }
    // 验证页与被 WAF 拦下的 HTML 不能当目录内容回传，否则页面会解析出空卡片。
    function htmlLike(t) {
      var s = String(t || '');
      return s.length >= 100 && /<html|<!doctype/i.test(s)
        && !/cdn-cgi\/challenge|cf-challenge|checking your browser|just a moment/i.test(s);
    }
    function gmFetch(url, referer) {
      return new Promise(function (resolve, reject) {
        if (typeof GM_xmlhttpRequest !== 'function') return reject(Error('GM_xmlhttpRequest 不可用'));
        var headers = { Accept: 'text/html,application/xhtml+xml,application/vnd.apple.mpegurl,*/*' };
        if (referer) headers.Referer = referer;
        try {
          GM_xmlhttpRequest({
            method: 'GET', url: url, headers: headers, timeout: GM_TIMEOUT,
            onload: function (r) {
              var out = r.status >= 200 && r.status < 300 ? short(r.responseText, r.status) : null;
              if (out) resolve(out);
              else reject(Error('HTTP ' + r.status + (r.responseText && r.responseText.length < 100 ? '：响应过短' : '')));
            },
            onerror: function () { reject(Error('GM 请求失败')); },
            ontimeout: function () { reject(Error('GM 请求超时')); }
          });
        } catch (e) { reject(e); }
      });
    }
    function sha256hex(text) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text))).then(function (buf) {
        return Array.from(new Uint8Array(buf), function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      });
    }
    // 编辑者标识跨标签页稳定，操作日志按 actor:clock 去重。
    function editActor() {
      var key = 'vtb_bridge_actor_v1', a = gmGet(key, null);
      if (typeof a === 'string' && /^[a-f0-9]{32}$/.test(a)) return a;
      var bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      a = Array.from(bytes, function (x) { return x.toString(16).padStart(2, '0'); }).join('');
      gmSet(key, a);
      return a;
    }

    /* GM 通道没带上站点 cookie 时，把任务交给一个已打开的同站标签页。
       用脚本管理器存储做跨标签页队列：结果键按任务 id 监听，超时即清理。 */
    function relayFetch(u) {
      return new Promise(function (resolve, reject) {
        var peer = Number(gmGet('vtb_bridge_peer_' + u.origin, 0)) || 0;
        if (!peer || Date.now() - peer > PEER_TTL) {
          return reject(Error('没有同站标签页接力：打开一个该站页面，并确认工具箱已更新到 v3.35.44'));
        }
        var id = 'j' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        var jobKey = 'vtb_bridge_job_' + id, resKey = 'vtb_bridge_res_' + id;
        var listener = null, timer = null, settled = false;
        function cleanup() {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (listener !== null && typeof GM_removeValueChangeListener === 'function') {
            try { GM_removeValueChangeListener(listener); } catch (_) {}
          }
          try { GM_deleteValue(jobKey); } catch (_) {}
          try { GM_deleteValue(resKey); } catch (_) {}
        }
        try {
          listener = GM_addValueChangeListener(resKey, function (_k, _old, v, remote) {
            if (!remote || !v || typeof v !== 'object' || settled) return;
            var out = v.ok ? short(v.text, v.status) : null;
            cleanup();
            if (out) resolve(out);
            else reject(Error(v.error || '接力返回内容过短'));
          });
        } catch (e) { cleanup(); return reject(e); }
        // 超时器先挂好：站点标签页可能同步回传 DOM，晚挂会留下一个永远清不掉的定时器。
        timer = setTimeout(function () { cleanup(); reject(Error('同站标签页接力超时')); }, RELAY_TIMEOUT);
        if (settled) return;
        gmSet(jobKey, { url: u.href, origin: u.origin, at: Date.now() });
        if (settled) return;
        var ids = gmGet(QUEUE, []);
        if (!Array.isArray(ids)) ids = [];
        ids = ids.filter(function (x) { return typeof x === 'string'; }).slice(-19);
        ids.push(id);
        gmSet(QUEUE, ids);
      });
    }
    /* 没有可用同站标签页时后台开一个真实浏览器标签页：Cloudflare 的托管验证由真实
       浏览器完成，脚本只等心跳就绪后取现成 DOM，不去解挑战、也不点验证控件。 */
    function waitForPeer(u) {
      return new Promise(function (resolve, reject) {
        var n = 0;
        (function tick() {
          var peer = Number(gmGet('vtb_bridge_peer_' + u.origin, 0)) || 0;
          if (peer && Date.now() - peer <= PEER_TTL) return resolve();
          if (++n >= 20) return reject(Error('后台标签页未就绪'));
          setTimeout(tick, 300);
        })();
      });
    }
    function autoTab(u) {
      if (typeof GM_openInTab !== 'function') return Promise.reject(Error('脚本不支持后台标签页'));
      var key = 'vtb_bridge_autotab_' + u.origin, last = Number(gmGet(key, 0)) || 0;
      if (Date.now() - last < AUTOTAB_GAP) return Promise.reject(Error('后台标签页刚开过，稍后再试'));
      gmSet(key, Date.now());
      try { GM_openInTab(u.href, { active: false, insert: true, setParent: true }); }
      catch (e) { return Promise.reject(Error('打开后台标签页失败：' + (e && e.message || e))); }
      return waitForPeer(u).then(function () { return relayFetch(u); });
    }
    function fetchWithFallbacks(u, referer) {
      return gmFetch(u.href, referer)
        .catch(function () { return relayFetch(u); })
        .catch(function (e) {
          return autoTab(u).catch(function (t) {
            throw Error(String(e && e.message || e) + ' → ' + String(t && t.message || t));
          });
        });
    }

    /* Drive 数据同步：复用脚本已有的 drive.file 会话（callback.html + 令牌缓存）。
       网页只发动作、收合并后的数据；令牌、Drive 请求与快照校验全留在脚本里。 */
    function syncSession() {
      if (typeof PRIVATE_SYNC === 'undefined' || !PRIVATE_SYNC || typeof PRIVATE_SYNC.ensureSession !== 'function') {
        return Promise.reject(Error('脚本的 Google Drive 会话不可用'));
      }
      return PRIVATE_SYNC.ensureSession(25000);
    }
    function newest(files) {
      var best = null, at = -1;
      for (var i = 0; i < files.length; i++) {
        var t = Date.parse(files[i] && files[i].modifiedTime || '') || 0;
        if (t >= at) { at = t; best = files[i]; }
      }
      return best;
    }
    async function syncPull(send) {
      var out = { identity: await send({ action: 'identity' }), blacklist: [], progress: PROG.empty(), library: null };
      // 影片黑名单按站点分池，共青春影院是 v1 池：合并操作日志后物化成 {id,title}。
      var files = await send({ action: 'list', pool: 'v1' }), logs = [];
      if (!Array.isArray(files)) throw Error('云端屏蔽名单目录无效');
      for (var i = 0; i < Math.min(files.length, MAX_SNAPSHOTS); i++) {
        var doc = await send({ action: 'read', id: files[i].id, pool: 'v1' });
        if (doc && Array.isArray(doc.operations)) logs.push(doc.operations);
      }
      out.blacklist = CORE.materialize(CORE.merge.apply(null, logs)) || [];
      // 观看进度是全局一份；云端快照与本机 GM 存储按 updatedAt/墓碑合并。
      var pfiles = await send({ action: 'progressList' }), pdocs = [];
      if (Array.isArray(pfiles)) {
        for (var j = 0; j < Math.min(pfiles.length, MAX_SNAPSHOTS); j++) {
          pdocs.push(await send({ action: 'progressRead', id: pfiles[j].id }));
        }
      }
      var local = gmGet('vtb_progress_v1', null);
      if (local) pdocs.push(local);
      try { out.progress = PROG.mergeSnapshot.apply(null, pdocs); }
      catch (e) {
        // 本机旧格式不干净时仍以云端为准，不让一条脏记录挡住整个同步。
        out.progress = PROG.mergeSnapshot.apply(null, pdocs.filter(function (d) { return d !== local; }));
      }
      var lfiles = await send({ action: 'libList' }), best = Array.isArray(lfiles) ? newest(lfiles) : null;
      if (best && best.id) {
        var ldoc = await send({ action: 'libRead', id: best.id });
        out.library = { doc: ldoc, digest: best.appProperties && best.appProperties.vtbDigest || '', modifiedTime: best.modifiedTime || '' };
      }
      return out;
    }
    async function syncPush(send, text, digest) {
      var files = await send({ action: 'libList' });
      var created = await send({ action: 'libCreate', snapshot: text, digest: digest });
      if (!created || !created.id) throw Error('云端写入结果不明确');
      for (var i = 0; i < Math.min(files.length, MAX_SNAPSHOTS); i++) {
        if (files[i].id === created.id) continue;
        try { await send({ action: 'libDelete', id: files[i].id }); } catch (_) {}
      }
      return { id: created.id, digest: digest };
    }
    // 屏蔽名单唯一数据源：读 v1 池全部操作日志 → 追加一条 add/remove → 写回一份干净快照。
    async function blockLogs(send) {
      var files = await send({ action: 'list', pool: 'v1' });
      if (!Array.isArray(files)) throw Error('云端屏蔽名单目录无效');
      var logs = [];
      for (var i = 0; i < Math.min(files.length, MAX_SNAPSHOTS); i++) {
        var f = files[i];
        if (!f || typeof f.id !== 'string' || !f.appProperties || !/^[a-f0-9]{64}$/.test(f.appProperties.vtbDigest || '')) {
          throw Error('云端屏蔽名单元数据无效');
        }
        var doc = await send({ action: 'read', id: f.id, pool: 'v1' });
        if (doc && Array.isArray(doc.operations)) logs.push(doc.operations);
      }
      return { files: files, ops: CORE.merge.apply(null, logs) };
    }
    async function syncBlock(send, siteId, title, remove) {
      if (!/^\d{1,32}$/.test(String(siteId || ''))) throw Error('影片编号无效');
      if (!remove && (typeof title !== 'string' || !title || title.length > 200)) throw Error('片名无效');
      var state = await blockLogs(send);
      var ops = CORE.append(state.ops, editActor(), String(siteId), remove ? 'remove' : 'add', remove ? '' : title, Date.now(), 0);
      // WORKER 的 create 收的是文档对象（不是 JSON 文本），摘要按它规范化后的 JSON 算。
      var clean = { schema: OP_SCHEMA, operations: CORE.merge(ops) };
      var digest = await sha256hex(JSON.stringify(clean)), created = null;
      if (!state.files.some(function (f) { return f.appProperties && f.appProperties.vtbDigest === digest; })) {
        created = await send({ action: 'create', pool: 'v1', snapshot: clean, digest: digest });
        if (!created || !created.id) throw Error('云端屏蔽名单写入结果不明');
      }
      for (var i = 0; i < Math.min(state.files.length, MAX_SNAPSHOTS); i++) {
        var f = state.files[i];
        if (created && f.id === created.id) continue;
        if (f.appProperties && f.appProperties.vtbDigest === digest) continue;
        try { await send({ action: 'delete', id: f.id, pool: 'v1' }); } catch (_) {}
      }
      gmSet(SYNC_NOW, { at: Date.now(), reason: 'block' });
      return { blacklist: CORE.materialize(CORE.merge(ops)), id: String(siteId), removed: !!remove };
    }
    // 网页上的播放进度写回同一份全局进度快照，站点标签页的「播放记录」立刻能看见。
    async function syncProgress(send, entry) {
      var e = PROG.validateEntry(entry);
      var files = await send({ action: 'progressList' });
      if (!Array.isArray(files)) throw Error('云端进度目录无效');
      var docs = [];
      for (var i = 0; i < Math.min(files.length, MAX_SNAPSHOTS); i++) {
        if (!files[i] || typeof files[i].id !== 'string') continue;
        try { docs.push(await send({ action: 'progressRead', id: files[i].id })); } catch (_) {}
      }
      var local = gmGet('vtb_progress_v1', null);
      if (typeof local === 'string') { try { local = JSON.parse(local); } catch (_) { local = null; } }
      if (local) docs.push(local);
      var add = { schema: PROG_SCHEMA, entries: [e], cleared: [] };
      var merged;
      try { merged = PROG.mergeSnapshot.apply(null, docs.concat([add])); }
      catch (err) {
        merged = PROG.mergeSnapshot.apply(null, docs.filter(function (d) { return d !== local; }).concat([add]));
      }
      var digest = await sha256hex(JSON.stringify(merged)), created = null;
      if (!files.some(function (f) { return f.appProperties && f.appProperties.vtbDigest === digest; })) {
        created = await send({ action: 'progressCreate', snapshot: merged, digest: digest });
        if (!created || !created.id) throw Error('云端进度写入结果不明');
      }
      for (var j = 0; j < Math.min(files.length, MAX_SNAPSHOTS); j++) {
        var f = files[j];
        if (created && f.id === created.id) continue;
        if (f.appProperties && f.appProperties.vtbDigest === digest) continue;
        try { await send({ action: 'progressDelete', id: f.id }); } catch (_) {}
      }
      try { gmSet('vtb_progress_v1', JSON.stringify(merged)); } catch (_) {}
      gmSet(SYNC_NOW, { at: Date.now(), reason: 'progress' });
      return { count: merged.entries.length, entry: e };
    }
    function handleSync(d) {
      var id = String(d.id || '');
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
      var done = function (data) { post({ kind: 'syncres', id: id, ok: true, data: data }); };
      var fail = function (e) { post({ kind: 'syncres', id: id, ok: false, error: String(e && e.message || e) }); };
      var action = String(d.action || '');
      if (action === 'connect') {
        try {
          if (typeof PRIVATE_SYNC === 'undefined' || typeof PRIVATE_SYNC.connect !== 'function') throw Error('脚本不支持 Google 连接');
          PRIVATE_SYNC.connect(false); done({ started: true });
        } catch (e) { fail(e); }
        return;
      }
      if (['pull', 'push', 'block', 'unblock', 'progress'].indexOf(action) < 0) return fail(Error('不支持的同步动作'));
      syncSession().then(function (send) {
        if (action === 'pull') return syncPull(send).then(done);
        if (action === 'block' || action === 'unblock') return syncBlock(send, d.siteId, d.title, action === 'unblock').then(done);
        if (action === 'progress') return syncProgress(send, d.entry).then(done);
        if (typeof d.snapshot !== 'string' || d.snapshot.length > 4 * 1024 * 1024) throw Error('整理库快照无效');
        if (typeof d.digest !== 'string' || !/^[a-f0-9]{64}$/.test(d.digest)) throw Error('整理库摘要无效');
        return syncPush(send, d.snapshot, d.digest).then(done);
      }).catch(fail);
    }

    if (isSiteTab) {
      function heartbeat() { gmSet('vtb_bridge_peer_' + origin, Date.now()); }
      heartbeat();
      setInterval(heartbeat, 30000);
      if (typeof GM_addValueChangeListener === 'function') {
        GM_addValueChangeListener(QUEUE, function (_k, _old, ids, remote) {
          if (!remote || !Array.isArray(ids)) return;
          for (var i = 0; i < Math.min(ids.length, 20); i++) {
            var id = ids[i];
            if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) continue;
            var job = gmGet('vtb_bridge_job_' + id, null), resKey = 'vtb_bridge_res_' + id;
            if (!job || job.origin !== origin || gmGet(resKey, null)) continue;
            var u;
            try { u = new URL(job.url); } catch (_) { continue; }
            if (u.origin !== origin || !allowed(job.url)) continue;
            (function (resKey, u) {
              function respond(text, status, via) {
                gmSet(resKey, { ok: true, status: status, text: String(text).slice(0, MAX_TEXT), at: Date.now(), via: via });
              }
              function fail(e) { gmSet(resKey, { ok: false, error: String(e && e.message || e), at: Date.now() }); }
              function gmRetry(prev) {
                if (typeof GM_xmlhttpRequest !== 'function') return fail(prev);
                try {
                  GM_xmlhttpRequest({
                    method: 'GET', url: u.href, timeout: GM_TIMEOUT,
                    onload: function (r) {
                      var t = r.status >= 200 && r.status < 300 ? r.responseText : '';
                      if (t && htmlLike(t)) respond(t, r.status, 'gm');
                      else fail(prev || Error('HTTP ' + r.status));
                    },
                    onerror: function () { fail(prev); },
                    ontimeout: function () { fail(prev); }
                  });
                } catch (e) { fail(e); }
              }
              // 标签页正停在目标页时直接回传 DOM：Cloudflare 验证已在导航时完成，不再发会被 WAF 拦的 XHR。
              try {
                var cur = new URL(win.location.href);
                if (cur.origin === u.origin && cur.pathname === u.pathname && cur.search === u.search) {
                  var dom = document.documentElement.outerHTML;
                  if (htmlLike(dom)) { respond(dom, 200, 'dom'); return; }
                }
              } catch (_) {}
              // 页面上下文的 fetch 带本站 cookie 与 clearance；再不行换 GM 出口试一次。
              win.fetch(u.href, { credentials: 'include' }).then(function (r) {
                if (!r.ok) throw Error('HTTP ' + r.status);
                return r.text();
              }).then(function (t) {
                if (!htmlLike(t)) fail(Error('接力返回内容不是页面'));
                else respond(t, 200, 'fetch');
              }).catch(function (e) { gmRetry(e); });
            })(resKey, u);
          }
        });
        // 网页写进 v1 池/进度快照后立刻唤醒站点同步，不必等 60 秒轮询。
        GM_addValueChangeListener(SYNC_NOW, function (_k, _old, v, remote) {
          if (!remote || !v || typeof v !== 'object') return;
          try { if (VTB_BLACKLIST && typeof VTB_BLACKLIST.syncNow === 'function') VTB_BLACKLIST.syncNow().catch(function () {}); } catch (_) {}
          try { if (VTB_PROGRESS && typeof VTB_PROGRESS.syncNow === 'function') VTB_PROGRESS.syncNow().catch(function () {}); } catch (_) {}
        });
      }
    }

    if (isPages) {
      win.addEventListener('message', function (ev) {
        var d = ev && ev.data;
        if (!d || d[TAG] !== 1 || ev.source !== win) return;
        if (d.kind === 'ping') return post({ kind: 'pong', version: 1, sync: 1 });
        if (d.kind === 'sync') return handleSync(d);
        if (d.kind !== 'req') return;
        var id = String(d.id || '');
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return;
        var u = allowed(String(d.url || ''));
        if (!u) return post({ kind: 'res', id: id, ok: false, error: '目标域名不在四个影片站白名单内' });
        var referer = typeof d.referer === 'string' ? d.referer.slice(0, 2048) : '';
        fetchWithFallbacks(u, referer)
          .then(function (out) { post({ kind: 'res', id: id, ok: true, status: out.status, text: out.text }); })
          .catch(function (e) { post({ kind: 'res', id: id, ok: false, error: String(e && e.message || e) }); });
      });
      post({ kind: 'pong', version: 1, sync: 1 });
    }
  })();

  try { console.log('[视频工具箱] 已加载 v' + VTB_VERSION + '：点页面右侧的悬浮圆球打开设置'); } catch (e) {}
})();

})();
