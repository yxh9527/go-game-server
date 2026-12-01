import { rel } from "../rel.js";

const version = new URL(import.meta.url).searchParams.get("v") || "0";
const lifecycle = await rel(import.meta.url, "./room-lifecycle.js", version);

export function createRoomPool(runtime, gameOf) {
  const registry = runtime.registry;
  // registry.js and the network listener stay resident during hot updates.
  const state = registry.roomPoolState ||= { nextIndexes: new Map(), partition: null };
  state.ranges ||= new Map();
  state.reservations ||= new Map();
  const directory=Boolean(runtime.config?.game_server_directory);
  const slot = directory?0:Number(runtime.config?.game_server_instance_slot ?? 0);
  const count = directory?1:Number(runtime.config?.game_server_instance_count ?? 1);
  const partition = directory?'directory-v2':`${slot}/${count}`;
  if(!Number.isSafeInteger(slot)||!Number.isSafeInteger(count)||slot<0||count<1||slot>=count||count>64)throw new Error('Invalid room index partition');
  if (state.partition && state.partition !== partition && state.nextIndexes.size) {
    throw new Error('game-server room index partition changed while this process was active');
  }
  state.partition = partition;
  const ownsIndex = index => ((Number(index) % count) + count) % count === slot;
  const nextOwnedIndex = index => Number(index) + ((slot - (Number(index) % count) + count) % count);
  const sequenceKeyOf=(agentId,gameId,cfgId)=>JSON.stringify([Number(agentId)||0,gameId,Number(cfgId)]);
  const distributed=directory||count>1;

  // Reserve monotonic index ranges durably before any synchronous table create.
  // A restarted instance skips every previously reserved identity, including
  // unused reserves; it never recreates a lost cash table under its old id.
  async function prepareIndices(agentId,cfg){
    if(!distributed)return;
    const game=gameOf(cfg.room_type),cfgId=Number(cfg.game_room_config_id);
    const sequence=sequenceKeyOf(agentId,game?.id,cfgId);
    const current=state.nextIndexes.get(sequence),range=state.ranges.get(sequence);
    if(range&&current<=range.end)return;
    if(state.reservations.has(sequence))return state.reservations.get(sequence);
    const task=(async()=>{
      const redis=runtime.bus?.redis||runtime.rpc?.bus?.redis;
      if(!redis?.incrby)throw new Error('Distributed room indexes require Redis INCRBY');
      let end;
      if(directory){
        const key=`gogame:room-index:v2:${Number(agentId)}:${game.id}:${cfgId}`;
        const legacyCount=Number(runtime.config.game_server_legacy_index_count||2);
        if(!Number.isSafeInteger(legacyCount)||legacyCount<1||legacyCount>64)throw new Error('Invalid legacy room index partition count');
        const legacy=Array.from({length:legacyCount},(_,index)=>`gogame:room-index:${Number(agentId)}:${game.id}:${cfgId}:${index}:${legacyCount}`);
        const script=`if redis.call('EXISTS',KEYS[1])==0 then local high=0
for i=2,#KEYS do local ordinal=tonumber(redis.call('GET',KEYS[i]) or '0'); if ordinal>0 then local candidate=(ordinal-1)*tonumber(ARGV[2])+(i-2)+1; if candidate>high then high=candidate end end end
redis.call('SET',KEYS[1],high) end
return redis.call('INCRBY',KEYS[1],ARGV[1])`;
        end=Number(await redis.eval(script,legacy.length+1,key,...legacy,128,legacyCount));
      }else end=Number(await redis.incrby(`gogame:room-index:${Number(agentId)}:${game.id}:${cfgId}:${slot}:${count}`,128));
      if(!Number.isSafeInteger(end)||end<128)throw new Error('Invalid room index reservation');
      const start=slot+(end-128)*count;
      if(start>=10000)throw new Error('Room indexes exhausted; configuration identity must be rotated');
      state.ranges.set(sequence,{start,end:Math.min(slot+(end-1)*count,9999)});
      state.nextIndexes.set(sequence,start);
    })();
    state.reservations.set(sequence,task);
    try{await task;}finally{state.reservations.delete(sequence);}
  }
  const eligible = (table) => table.kind === "normal" && Number(table.roomType) !== 101;
  const capacityOf = (table) => gameOf(table.roomType)?.maxPeople?.(table) || 0;

  function track(table) {
    if (!eligible(table)) return;
    const cfgId = Number(table.cfg?.game_room_config_id) || Math.floor(table.roomId / 10000);
    const key = JSON.stringify([Number(table.agentId) || 0, table.gameId, cfgId]);
    const index = Number(table.roomId) - cfgId * 10000;
    if (index >= 0 && index < 10000) state.nextIndexes.set(key, Math.max(nextOwnedIndex(index + 1), state.nextIndexes.get(key) ?? slot));
  }
  for (const table of registry.tables.values()) track(table);

  function wasAllocated(roomId, roomType, agentId, cfg) {
    const game = gameOf(roomType);
    if (!game || game.kind !== "normal" || Number(roomType) === 101) return false;
    const cfgId = Number(cfg?.game_room_config_id) || Math.floor(Number(roomId) / 10000);
    const index = Number(roomId) - cfgId * 10000;
    const key = JSON.stringify([Number(agentId) || 0, game.id, cfgId]);
    return index >= 0 && index < (state.nextIndexes.get(key) || 0);
  }

  function active(now = Date.now()) {
    return [...registry.tables.values()].filter((table) => eligible(table) && !lifecycle.isExpired(table, now));
  }

  function create(roomId, roomType, agentId, cfg, standby = false, now = Date.now()) {
    const game = gameOf(roomType);
    const cfgId=Number(cfg?.game_room_config_id)||Math.floor(Number(roomId)/10000);
    const index=Number(roomId)-cfgId*10000;
    if(distributed){
      const range=state.ranges.get(sequenceKeyOf(agentId,game?.id,cfgId));
      if(!ownsIndex(index)||!range||index<(range.start??0)||index>range.end)throw new Error('Room index was not reserved by this instance');
    }
    if (!game || game.kind !== "normal" || Number(roomType) === 101) throw new Error("Unsupported room pool game");
    if (registry.getTable(roomId, agentId, game.id)) throw new Error("Room already exists");
    const table = game.createTable(roomId, roomType, cfg);
    table.createdAt = now;
    if (Number.isFinite(table.suspendedAt)) table.suspendedAt = now;
    lifecycle.initializeLifetime(table, now);
    if (table.roomFeatures) table.roomFeatures.startedAt = table.createdAt;
    table.agentId = Number(agentId) || 0;
    table.standby = standby;
    registry.setTable(roomId, table, agentId, game.id);
    track(table);
    return table;
  }

  function createNext(template, now = Date.now(), standby = true) {
    const cfgId = Number(template.cfg?.game_room_config_id) || Math.floor(template.roomId / 10000);
    if (!Number.isSafeInteger(cfgId) || cfgId <= 0) throw new Error("Invalid room configuration identity");
    const base = cfgId * 10000;
    const sequenceKey = JSON.stringify([Number(template.agentId) || 0, template.gameId, cfgId]);
    const occupied = registry.listAgentGameRooms(template.agentId, template.gameId);
    let index = state.nextIndexes.get(sequenceKey) ?? slot;
    for (const table of occupied) {
      const roomIndex = Number(table.roomId) - base;
      if (roomIndex >= 0 && roomIndex < 10000 && ownsIndex(roomIndex)) index = Math.max(index, roomIndex + count);
    }
    if (index >= 10000) throw new Error("Room indexes exhausted for this configuration");
    if(distributed&&index>(state.ranges.get(sequenceKey)?.end??-1))throw new Error('Room index reservation exhausted; allocate before expanding');
    state.nextIndexes.set(sequenceKey, index + count);
    return create(base + index, template.roomType, template.agentId,
      { ...template.cfg, game_room_config_id: cfgId, room_index: index }, standby, now);
  }

  function expand(now = Date.now()) {
    if(runtime.gameServerDraining)return[];
    const groups = new Map();
    for (const table of active(now)) {
      const key = lifecycle.capacityGroupKey(table);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(table);
    }
    const created = [];
    for (const tables of groups.values()) {
      const count = lifecycle.expansionCount(tables, capacityOf);
      try {
        for (let n = 0; n < count; n += 1) created.push(createNext(tables[0], now, true));
      } catch (error) {
        // Reserve allocation must not interrupt player actions or settlement.
        runtime.log?.error?.("room reserve expansion failed", error.message);
      }
    }
    return created;
  }

  function allocate(agentId, cfg, requestedIndex, now = Date.now()) {
    const roomType = Number(cfg.room_type);
    const game = gameOf(roomType);
    const cfgId = Number(cfg.game_room_config_id);
    const index = Number(requestedIndex ?? cfg.room_index ?? 0);
    if (!Number.isInteger(index) || index < 0 || index >= 10000) throw new Error("Invalid room index");
    const playMode = game?.extraTableFields?.(cfg)?.playMode ?? cfg.play_mode;
    const template = { agentId, gameId: game?.id, roomType, playMode: Number(playMode) || 0,
      roomId: cfgId * 10000 + index, cfg };
    const key = lifecycle.capacityGroupKey(template);
    const candidates = active(now).filter((table) => lifecycle.capacityGroupKey(table) === key);
    const hasSeat = (table) => lifecycle.capacitySnapshot([table], capacityOf).occupied < capacityOf(table);
    let table = candidates.find((item) => item.roomId === template.roomId && hasSeat(item))
      || candidates.filter(hasSeat).sort((a, b) => (a.members?.length || 0) - (b.members?.length || 0) || a.roomId - b.roomId)[0];
    if (!table) {
      const sequenceKey = JSON.stringify([Number(agentId) || 0, game?.id, cfgId]);
      const canUseRequested = !distributed && ownsIndex(index) && !state.nextIndexes.has(sequenceKey)
        && !registry.getTable(template.roomId, agentId, game?.id);
      table = canUseRequested ? create(template.roomId, roomType, agentId, { ...cfg, room_index: index }, true, now)
        : createNext(template, now, true);
      const next = table.roomId - cfgId * 10000 + count;
      state.nextIndexes.set(sequenceKey, Math.max(next, state.nextIndexes.get(sequenceKey) || 0));
    }
    return describe(table, now);
  }

  function describe(table, now = Date.now()) {
    return {
      roomId: table.roomId, roomType: table.roomType,
      gameRoomConfigId: Number(table.cfg?.game_room_config_id) || Math.floor(table.roomId / 10000),
      roomIndex: table.roomId % 10000, playMode: Number(table.playMode) || 0,
      totalPeople: (table.members || []).length, maxPeople: capacityOf(table),
      gameId: table.gameId,
      createdAt: table.createdAt, expiresAt: table.expiresAt,
      leftTime: lifecycle.remainingSeconds(table, now),
    };
  }

  function list(agentId, now = Date.now()) {
    return active(now).filter((table) => Number(table.agentId || 0) === Number(agentId || 0)).map((table) => describe(table, now));
  }

  return { eligible, create, createNext, expand, allocate, list, describe, track, wasAllocated, prepareIndices };
}
