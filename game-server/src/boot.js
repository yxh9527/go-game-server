import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { closeRpc, env, initRpc, loadServiceConfig } from "../../shared/rpc/index.js";
import { watchHot } from "./hot.js";
import { createRegistry, findConfig } from "./registry.js";
import { createRpcWallet } from "./wallet/rpcWallet.js";
import { MAX_FRAME_BYTES } from './codec.js';
import {runResidentTick} from '../../shared/resident-tick.js';
import {validateProductionFinance} from '../../shared/finance-policy.js';
import {acquireGameServerLease,gameServerSlot,logGameServerFault} from '../../shared/game-server-routing.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function loadConfig() {
  return loadServiceConfig('game-server');
}

async function main() {
  const config = loadConfig();
  const log = console;
  const rpc = await initRpc(config, log);
  let handlerReady=false;
  if(!env.isDev)validateProductionFinance(config);
  let lease=null,leaseTimer;
  if(config.game_servers?.length>1||config.game_server_directory){
    gameServerSlot(config);
    if(!env.isDev){
      lease=await acquireGameServerLease(config,rpc.bus?.redis);
      let renewing=false;
      leaseTimer=setInterval(async()=>{
        if(renewing)return;
        renewing=true;
        try{await lease.renew(metrics());runtime.gameServerDraining=lease.draining;}
        catch(error){logGameServerFault(runtime,error,{event:'game-server-lease-failed',fatal:true});process.exit(1);}
        finally{renewing=false;}
      },8000);
      leaseTimer.unref();
    }
  }
  const registry = createRegistry();
  const runtime = {
    config,
    log,
    registry,
    findConfig,
    configs: [],
    hotVersion: 0,
    rpc,
    wallet: createRpcWallet(rpc),
    store: rpc.lobby,
    bus: rpc.bus,
    gateway: rpc.gateway,
    env: env.isDev ? "dev" : "prod",
  };
  function metrics(){return {ready:handlerReady,tables:registry.tables.size,
    normalTables:[...registry.tables.values()].filter(table=>table.kind==='normal'&&!table.mtt).length,
    hundredRooms:[...registry.tables.values()].filter(table=>table.kind==='hundred').length,
    matches:runtime.tournamentRooms?.matches?.size||0,connections:registry.sessions.size,
    pid:process.pid,uptime:Math.floor(process.uptime())};}
  process.on('uncaughtException',error=>{logGameServerFault(runtime,error,{event:'uncaughtException',fatal:true});process.exit(1);});
  process.on('unhandledRejection',error=>{logGameServerFault(runtime,error,{event:'unhandledRejection',fatal:true});process.exit(1);});

  try {
    runtime.configs = await rpc.lobby.listRooms();
  } catch (err) {
    log.error("load room config failed", err.message);
  }

  let handler = {
    async onMessage() {},
    tick() {},
  };

  async function apply(mod, version, reason) {
    runtime.hotVersion = version;
    try {
      runtime.configs = await rpc.lobby.listRooms();
    } catch (err) {
      log.error("reload room config failed", err.message);
    }
    handler = await mod.createHandler(runtime);
    handlerReady=true;
    runtime.getDevHoldemRecordDetail = handler.getDevHoldemRecordDetail;
    log.info(`[game-server] hot loaded v=${version} reason=${reason || "boot"}`);
  }

  const reload = watchHot({
    dir: here,
    extraDirs: [path.resolve(here,'../../shared'),...(env.isDev ? [path.resolve(here, "../../cache/holdem"), path.resolve(here, "../../cache/zjh"), path.resolve(here, "../../cache/game-server"), path.resolve(here, "../../cache/rpc")] : [])],
    entry: path.join(here, "create-handler.js"),
    skip: (rel) => rel.endsWith("boot.js") || rel.endsWith(".test.js") || rel.endsWith("hot.js") || rel.endsWith("registry.js"),
    onReload: apply,
    log,
  });
  await reload("boot");

  const server = http.createServer((req, res) => {
    if(!handlerReady||lease&&!lease.isValid()){res.statusCode=503;res.end('game-server unavailable');return;}
    if (handler.handleLocalRequest?.(req, res)) return;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      code: 0,
      msg: "ok",
      data: {
        service: "game-server",
        env: runtime.env,
        hotVersion: runtime.hotVersion,
        tables: runtime.registry.tables.size,
        wallet: runtime.wallet.mode,
      },
    }));
  });
  const wss = new WebSocketServer({ server, maxPayload: MAX_FRAME_BYTES });
  wss.on("connection", (ws) => {
    ws.on('error', error => log.warn?.('[game-server] websocket error', error.message));
    ws.on("message", (data) => {
      if(!handlerReady||lease&&!lease.isValid()){ws.close(1013,'game-server unavailable');return;}
      Promise.resolve(handler.onMessage(ws, data)).catch(error=>{
        const session=registry.session(ws),table=session&&registry.getTable(session.roomId,session.agentId,session.gameId);
        logGameServerFault(runtime,error,{event:'game-message-failed',session,table});
      });
    });
    ws.on("close", () => {
      const session=registry.session(ws),table=session&&registry.getTable(session.roomId,session.agentId,session.gameId);
      Promise.resolve(handler.onClose?.(ws)).catch(error=>logGameServerFault(runtime,error,{event:'game-disconnect-failed',session,table}));
    });
  });

  const tickLoop=runtime.residentTick||={task:null};
  const tickTimer=setInterval(() => {
    if(!handlerReady||lease&&!lease.isValid())return;
    void runResidentTick(tickLoop,()=>handler.tick(),error=>logGameServerFault(runtime,error,{event:'game-tick-failed',table:error.gameTable,fatal:!error.gameTable}));
  }, 1000);

  const port = config.server_port || 11041;
  const host = config.server_ip || "0.0.0.0";
  await new Promise((resolve) => server.listen(port, host, resolve));
  if(lease){await lease.renew(metrics());runtime.gameServerDraining=lease.draining;}
  log.info(`[game-server] listening ws://${host}:${port} env=${runtime.env}`);

  const shutdown = async () => {
    clearInterval(leaseTimer);
    clearInterval(tickTimer);
    wss.close();
    server.close();
    if(lease)await lease.release().catch(error=>log.error(error));
    await closeRpc();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
