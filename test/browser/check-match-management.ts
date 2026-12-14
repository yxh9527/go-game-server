import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

// Exercise the actual admin modules in Chromium with isolated in-page API fixtures.
// No login, running tournament, or financial service is contacted.
const root = "D:/project/gogames/NewAdminclient/src/views/gogame-match";
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="/management.css"></head><body>
<div class="gogame-match" id="app"></div><pre id="result">pending</pre>
<script type="module">
import markup from '/matchManagementMarkup.js';
import * as forms from '/managementForms.js';
import {createAdminRequests} from '/managementRequests.js';
import {createAdminRefresh} from '/managementRefresh.js';
import {createAdminSubmissions} from '/managementSubmissions.js';
const root=document.getElementById('app'); root.innerHTML=markup;
const el=id=>root.querySelector('#'+id);
const row={id:7,championship_name:'周末锦标赛',state:0,start_time:Date.now()+3600000,min_player:2,max_player:100,register_gold:100,service_gold:10,init_point:10000,admin:{locked:false}};
const tickets=[{id:5,name:'周末门票'}], blinds=[{id:2,name:'标准盲注',data:JSON.stringify([{level:1,min:10,max:20,bet:0,interval:300,type:1},{level:2,min:20,max:40,bet:0,interval:0,type:1}])}];
const awards=[{id:3,name:'前三名奖励',detail:JSON.stringify([{rank:1,items:[{kind:'money',currency:'CNY',amount:10000,legacy:'preserved'}],legacy:'rank-preserved'}])}];
const writes=[],checks=[]; let agent='1';
function check(name,ok){checks.push({name,ok:!!ok});if(!ok)throw Error(name)}
const settle=()=>new Promise(resolve=>setTimeout(resolve,40));
const click=(container,label)=>{const b=[...container.querySelectorAll('button')].find(b=>b.textContent===label);check('button '+label,!!b);b.click()};
const set=(container,selector,value)=>{const input=container.querySelector(selector);check('field '+selector,!!input);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))};
const disposers=[];
const page=forms.startAdminPage({
 document:{getElementById:el,createElement:tag=>document.createElement(tag),createTextNode:text=>document.createTextNode(text),hidden:false},
 identity:()=>({token:'fixture-only',agent}),apiBase:'/fixture',crypto:window.crypto,
 fetch:async(url,options)=>{
   const p=url.replace('/fixture','');let data=[];
   if(options.method!=='GET'){writes.push({path:p,method:options.method,body:JSON.parse(options.body)});data={id:99}}
   if(p==='/publications/all-agents'){const payload=JSON.parse(options.body);data={requestId:payload.requestId,total:2,results:[{agentId:1,matchId:101,synchronized:true},{agentId:2,matchId:102,synchronized:true}]}}
   else if(p==='/matches')data=[row];
   else if(p==='/blinds')data=blinds;
   else if(p==='/tickets')data=tickets;
   else if(p==='/awards')data=awards;
   else if(p.endsWith('/runtime'))data={row,state:{registrations:{12:{userId:12,name:'玩家',status:'registered',points:10000,plan:{gold:100,service:10,currency:'CNY'}}},prizes:[],tables:[],clock:{currentBlindLv:2,bigBlind:40},pauseHistory:[]}};
   return {ok:true,json:async()=>({code:0,data})};
 },
 setInterval,clearInterval,addEventListener:(_event,dispose)=>disposers.push(dispose),confirm:()=>true,prompt:()=>null,
 factories:{...forms,createAdminRequests,createAdminRefresh,createAdminSubmissions}
});
(async()=>{
 el('refresh').click(); await settle();
 check('overview',el('matchSummary').textContent.includes('未归档比赛'));
 set(root,'#matchSearch','不存在');check('search empty',el('matchRows').textContent.includes('暂无符合'));
 set(root,'#matchSearch','');
 click(el('matchRows'),'查看 / 编辑');await settle();
 check('match field groups',el('matchFields').querySelectorAll('fieldset').length===5);
 set(el('matchFields'),'[data-field="championship_name"]','运营修改名称');
 el('matchEditor').requestSubmit();await settle();
 check('match form payload',writes.at(-1).body.championship_name==='运营修改名称');
 click(el('matchRows'),'复制到所有代理');await settle();
 check('existing match copy uses all agents',el('publicationScope').value==='all'&&!el('publicationFields').hidden);
 el('matchEditor').requestSubmit();await settle();
 const published=writes.at(-1);check('all-agent publish payload',published.path==='/publications/all-agents'&&!!published.body.requestId&&!('agents' in published.body));
 check('per agent publication results',el('publicationResult').textContent.includes('代理 2 → 比赛 #102'));
 el('matchEditor').requestSubmit();await settle();
 check('retry keeps publication ID',writes.at(-1).body.requestId===published.body.requestId);
 el('blindsTab').click();await settle();el('newBlind').click();
 set(root,'#blindName','运营盲注');
 click(el('blindEditor'),'添加正常级别');
 let levels=el('blindEditor').querySelectorAll('.config-level-row');
 set(levels[1],'select',2);
 check('pause duration disabled',el('blindEditor').querySelectorAll('.config-level-row')[1].querySelector('[aria-label="持续秒数"]').disabled);
 el('blindEditor').requestSubmit();await settle();
 check('visual blind payload',writes.at(-1).path==='/blinds'&&writes.at(-1).body.data.length===3&&writes.at(-1).body.data[1].type===2&&writes.at(-1).body.data[1].interval===0);
 el('operationsTab').click();await settle();set(root,'#operationKind','awards');await settle();
 click(el('operationRows'),'编辑');await settle();
 check('existing string award detail',el('operationFields').querySelectorAll('.award-rank-card').length===1);
 click(el('operationFields'),'添加门票');
 set(el('operationFields'),'[aria-label="门票种类"]',5);
 set(el('operationFields'),'[aria-label="张数"]',2);
 el('operationEditor').requestSubmit();await settle();
 const saved=writes.at(-1);check('visual award payload',saved.path==='/awards/3'&&saved.body.detail[0].items[1].ticketId===5&&saved.body.detail[0].items[1].amount===2);
 check('legacy award properties preserved',saved.body.detail[0].legacy==='rank-preserved'&&saved.body.detail[0].items[0].legacy==='preserved');
 click(el('operationRows'),'编辑');await settle();click(el('operationFields'),'添加获奖名次');
 const rankCards=el('operationFields').querySelectorAll('.award-rank-card');
 set(rankCards[1],'[aria-label="获奖名次"]',1);
 const beforeInvalid=writes.length;el('operationEditor').requestSubmit();await settle();
 check('duplicate rank validation',writes.length===beforeInvalid&&el('notice').textContent.includes('名次不能重复'));
 set(root,'#operationKind','tickets');await settle();el('newOperation').click();await settle();
 set(el('operationFields'),'[data-field="name"]','新门票');el('operationEditor').requestSubmit();await settle();
 check('award reader cleared on kind switch',writes.at(-1).path==='/tickets'&&writes.at(-1).body.detail===undefined);
 set(root,'#operationKind','schedules');await settle();el('newOperation').click();await settle();
 check('daily schedule date hidden',el('operationFields').querySelector('[data-field="start_time"]').parentElement.hidden);
 set(el('operationFields'),'[data-field="schedule_kind"]','once');
 check('once schedule daily time hidden',el('operationFields').querySelector('[data-field="daily_time"]').parentElement.hidden);
 set(el('scheduleMatchFields'),'[data-field="championship_name"]','定时赛');el('operationEditor').requestSubmit();await settle();
 check('schedule structured payload',writes.at(-1).body.match.championship_name==='定时赛'&&writes.at(-1).body.match.start_time===undefined);
 el('blindsTab').click();await settle();el('newBlind').click();set(root,'#blindName','校验盲注');
 set(el('blindEditor').querySelector('.config-level-row'),'select',3);
 const beforeBlind=writes.length;el('blindEditor').requestSubmit();await settle();
 check('blind plan boundary validation',writes.length===beforeBlind&&el('notice').textContent.includes('正常级别开始和结束'));
 el('matchesTab').click();await settle();click(el('matchRows'),'运行详情');await settle();
 check('runtime structured player data',el('runtimeDetails').textContent.includes('参赛玩家')&&el('runtimeDetails').textContent.includes('玩家'));
 row.admin.locked=true;click(el('matchRows'),'查看 / 编辑');await settle();
 check('registered match rule fields remain locked',el('matchFields').querySelector('[data-field="register_gold"]').disabled&&!el('matchFields').querySelector('[data-field="championship_name"]').disabled);
 check('no visible JSON textareas',[...root.querySelectorAll('textarea')].every(e=>getComputedStyle(e).display==='none'));
 agent='2';page.adminRequests.sync();
 check('identity clears details',el('runtimeDetails').classList.contains('hide')&&!el('runtimeDetails').textContent);
 document.getElementById('result').textContent=JSON.stringify({checks,writes:writes.length});
})().catch(error=>document.getElementById('result').textContent=JSON.stringify({checks,error:error.message,notice:el('notice').textContent})).finally(()=>disposers.forEach(f=>f()));
</script></body></html>`;

const server = http.createServer((req, res) => {
  const name = path.basename(new URL(req.url!, "http://localhost").pathname);
  if (!name) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.end(html);
    return;
  }
  const file = path.join(root, name.endsWith(".css") || name.endsWith(".js") ? name : name + ".js");
  if (!fs.existsSync(file)) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.setHeader(
    "Content-Type",
    name.endsWith(".css") ? "text/css" : "text/javascript; charset=utf-8",
  );
  res.end(fs.readFileSync(file));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gogame-admin-ui-"));
try {
  const browser = spawn(
    process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
    [
      "--headless=new",
      "--no-first-run",
      "--disable-gpu",
      "--disable-extensions",
      "--disable-background-networking",
      "--user-data-dir=" + profile,
      "--dump-dom",
      "--virtual-time-budget=10000",
      "--window-size=1440,1000",
      "http://127.0.0.1:" + (server.address() as AddressInfo).port,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "",
    diagnostics = "";
  browser.stdout.on("data", (data) => (output += data));
  browser.stderr.on("data", (data) => (diagnostics += data));
  const timer = setTimeout(() => browser.kill(), 30000);
  try {
    await once(browser, "exit");
  } finally {
    clearTimeout(timer);
  }
  const report = output.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(report && report !== "pending", diagnostics.slice(-1200));
  const result = JSON.parse(report);
  console.log(JSON.stringify(result, null, 2));
  assert.equal(result.error, undefined);
  assert.ok(result.checks.every((check: { ok: boolean }) => check.ok));
} finally {
  server.closeAllConnections();
  server.close();
}
