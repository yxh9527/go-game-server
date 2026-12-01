import { rel } from './rel.js';

export async function createTournamentTables(runtime) {
  const {requestControl,controlError}=await rel(import.meta.url,'../../shared/tournament-control.js',runtime.hotVersion);
  const {selectGameServer,normalizeGameServers}=await rel(import.meta.url,'../../shared/game-server-routing.js',runtime.hotVersion);
  const {normalizeTournamentLevels}=await rel(import.meta.url,'../../shared/tournament-blinds.js',runtime.hotVersion);
  const secret=runtime.config?.match_control_secret || (runtime.env==='dev'
    ? (await rel(import.meta.url,'../../cache/match/control.js',runtime.hotVersion)).devControlSecret : '');
  async function request(action,row,more={},instanceId='') {
    const agentId=Number(row.agent_id||(runtime.env==='dev'?1:0)),matchId=Number(row.id);
    const nodes=normalizeGameServers(runtime.config);
    const node=instanceId?nodes.find(item=>item.id===instanceId):selectGameServer({game_servers:nodes},`tournament:${agentId}:${matchId}`);
    if(!node)throw controlError(503,'比赛所属游戏服实例不存在');
    return requestControl(node.address,secret,{action,agentId,matchId,...more});
  }
  async function blindPlan(row) {
    const config=row.blinds_id?(await runtime.store.listBlinds()).find(b=>Number(b.id)===Number(row.blinds_id)):null;
    const list=config?JSON.parse(config.data||'[]'):[];
    const levels=list.length?list:[{min:row.small_blind,max:row.big_blind,bet:0,interval:row.increase_bind_time||0}];
    try{return normalizeTournamentLevels(levels);}catch(error){throw controlError(400,error.message);}
  }
  if(runtime.config?.game_server_directory&&runtime.config?.distributed_tournaments!==false){
    const {createDistributedTournamentTables}=await rel(import.meta.url,'./distributed-tables.js',runtime.hotVersion);
    return createDistributedTournamentTables(runtime,{requestControl,blindPlan});
  }
  return {request,blindPlan,
    async start(row,players,frozenLevels){
      const levels=frozenLevels||await blindPlan(row);
      const result=await request('start',row,{config:{initPoint:Number(row.init_point),forceShowCard:Number(row.force_show_card)!==0,
        currency:row.currency||'CNY',
        name:row.championship_name||'[]',levels,startedAt:Number(row.start_time),rebuyLimit:Number(row.rebuy_time||0),
        lateLevel:Number(row.delay_register_level||0),lateSeconds:Number(row.delay_register_time||0)},players:players.map(p=>({uid:p.userId,name:p.name,icon:p.avatar,point:p.points}))});
      if(Array.isArray(result.tables)){
        const agentId=Number(row.agent_id||(runtime.env==='dev'?1:0)),node=selectGameServer({game_servers:normalizeGameServers(runtime.config)},`tournament:${agentId}:${Number(row.id)}`);
        Object.defineProperties(result.tables,{processId:{value:result.processId},gameServerId:{value:result.gameServerId||node.id}});
      }
      return result.tables;
    },
    status:(row,instanceId)=>request('status',row,{},instanceId),
    pause:(row,command,instanceId)=>request('pause',row,command,instanceId),
    advance:(row,checkpoint,instanceId)=>request('advance',row,checkpoint,instanceId),
    awards:(row,results,instanceId)=>request('awards',row,{results,deliveryVersion:2},instanceId),
    cleanup:(row,instanceId)=>request('cleanup',row,{},instanceId),
    invalidate:(row,instanceId)=>request('invalidate',row,{},instanceId),
  };
}
