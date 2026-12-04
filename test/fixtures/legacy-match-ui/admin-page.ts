import {
  managementMarkup,
  startAdminPage,
  createAdminUi,
  createAdminLists,
  createAdminNavigation,
  createAdminMatchEvents,
  createAdminFields,
  createAdminMatchEditor,
  createAdminOperationEditor,
  createAdminOperationSubmissions,
  installAdminPolling,
} from "./admin-forms.ts";
import { createAdminRequests } from "./admin-requests.ts";
import { createAdminSubmissions } from "./admin-submissions.ts";
import { createAdminRefresh } from "./admin-refresh.ts";
export const adminPage = String.raw`<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>比赛管理</title><style>
body{font:15px system-ui,sans-serif;background:#f5f6f8;color:#202737;margin:0}main{max-width:1100px;margin:32px auto;padding:0 20px}h1{font-size:25px}section{background:white;padding:20px;border-radius:12px;margin:18px 0}label{display:inline-block;margin:6px 14px 6px 0}input,select,button,textarea{font:inherit;border:1px solid #cdd3dd;border-radius:5px;padding:8px}button{cursor:pointer;background:#fff;margin:3px}button:hover{background:#edf3ff}button:disabled{opacity:.5}textarea{box-sizing:border-box;width:100%;min-height:200px;font:14px monospace}table{border-collapse:collapse;width:100%;margin-top:16px}td,th{padding:10px;text-align:left;border-bottom:1px solid #e8ebf0}small{color:#647084}#notice{white-space:pre-wrap;min-height:24px}#notice[data-error="true"]{color:#b42318}.scroll{overflow:auto}.hide{display:none}
</style><main><h1>比赛管理</h1>
<section><label>管理凭证 <input id="token" type="password" autocomplete="off"></label><label>代理 ID <input id="agent" type="number" min="1" step="1"></label><small>平台管理员需选择代理。凭证仅在本页使用。</small><p><button id="matchesTab">比赛列表</button><button id="blindsTab">盲注模板</button><button id="operationsTab">排期与模板</button><button id="refresh">刷新</button></p><div id="notice" role="status" aria-live="polite"></div></section>
<section id="matches"><label>比赛状态 <select id="stateFilter"><option value="">全部</option><option value="0">草稿</option><option value="1">报名中</option><option value="late">延迟报名中</option><option value="2">进行中</option><option value="paused">暂停／等待暂停</option><option value="3">已结束</option><option value="4">已取消／作废</option></select></label><label><input type="checkbox" id="showArchived">包含已归档</label><label><input type="checkbox" id="pendingOnly">只看待退款／派奖</label><button id="newMatch">新建比赛</button><div class="scroll"><table><thead><tr><th>ID</th><th>比赛名称</th><th>状态</th><th>延迟报名</th><th>开赛时间</th><th>人数</th><th>资金处理</th><th>操作</th></tr></thead><tbody id="matchRows"></tbody></table></div><p><small>比赛自动开赛与结束。人工暂停等待当前手牌和结算动画完成，暂停期间冻结盲注、延迟报名及复活窗口。终止比赛将作废并全退。</small></p>
<form id="matchEditor" class="hide"><h2 id="matchTitle">比赛配置</h2><div id="matchFields"></div><details><summary>高级配置 JSON</summary><small>金额为最小积分单位，开赛时间为毫秒时间戳。规则在报名后受保护。</small><textarea id="matchData" aria-label="比赛配置 JSON" required></textarea></details><button type="submit">保存</button><button type="button" id="closeMatch">关闭</button></form><div id="financeDetails"></div></section>
<section id="blinds" class="hide"><p><small>平台管理员可管理盲注。已被比赛或排期引用的模板不能删除。</small></p><button id="newBlind">新建模板</button><div class="scroll"><table><thead><tr><th>ID</th><th>名称</th><th>级别数</th><th>操作</th></tr></thead><tbody id="blindRows"></tbody></table></div>
<form id="blindEditor" class="hide"><h2>盲注模板</h2><label>名称 <input id="blindName" required maxlength="128"></label><p><small>min 小盲、max 大盲、bet 底注，均为比赛积分；interval 为秒。type=1 正常级别，type=2 自动暂停点（管理员恢复后进入下一正常级别，interval 自动为 0），type=3 定时休息。须以正常级别开始和结束。</small></p><textarea id="blindData" aria-label="盲注级别 JSON" required></textarea><button type="submit">保存模板</button><button type="button" id="closeBlind">关闭</button></form></section>${managementMarkup}</main>
<script>
'use strict';
(${startAdminPage.toString()})({document,location,fetch:(...args)=>fetch(...args),crypto,setInterval:(...args)=>setInterval(...args),clearInterval:timer=>clearInterval(timer),addEventListener:(...args)=>addEventListener(...args),confirm:message=>confirm(message),prompt:message=>prompt(message),factories:{createAdminRequests:(${createAdminRequests.toString()}),createAdminSubmissions:(${createAdminSubmissions.toString()}),createAdminRefresh:(${createAdminRefresh.toString()}),createAdminUi:(${createAdminUi.toString()}),createAdminLists:(${createAdminLists.toString()}),createAdminNavigation:(${createAdminNavigation.toString()}),createAdminMatchEvents:(${createAdminMatchEvents.toString()}),createAdminFields:(${createAdminFields.toString()}),createAdminMatchEditor:(${createAdminMatchEditor.toString()}),createAdminOperationEditor:(${createAdminOperationEditor.toString()}),createAdminOperationSubmissions:(${createAdminOperationSubmissions.toString()}),installAdminPolling:(${installAdminPolling.toString()})}});
</script></html>`;
