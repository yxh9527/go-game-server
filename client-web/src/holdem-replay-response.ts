// A spectator of an uncontested, no-show hand has no showdown stage. The
// original model still reads that optional stage while building its summary.
// Keep the optional stage absent and use only the already-public board.
export function adaptHoldemReplayResponse(source: string): string {
  const moduleStart = source.indexOf("'HoldemHistoryModel':[");
  if (moduleStart < 0) return adaptDedicatedReplay(source);
  const start = source.indexOf("z['prototype']['onPushRecordDetail']=", moduleStart);
  const end = source.indexOf(",z['prototype']['checkToShowSendCards']=", start);
  if (start >= moduleStart && end > start) {
    source = source.slice(0, start) + source.slice(start, end).replace(
      "'cardList':I['cardList']",
      "'cardList':I?I['cardList']:[]['concat'](G['length']?G[0]['commonPokerList']||[]:[])",
    ) + source.slice(end);
  }

  // The original getGameId() also supplies the numeric room ID to op=29.
  // Give the replay label and clipboard their own value without changing it.
  for (const [module, prototype] of [["HistoryModelBase", "z"], ["BjkHistoryModel", "q"]]) {
    source = adaptModule(source, module, (code) => {
      if (code.includes("['getReplayRoundId']=")) return code;
      const anchor = prototype + "['prototype']['getGameId']=";
      const method = prototype + "['prototype']['getReplayRoundId']=function(){" +
        "var hand=this['getCurrentPlayBack'](),room=(hand&&hand['gameRoomId'])||this['getGameId']();" +
        "return " + roundIdExpression("room",
          "hand&&(hand['currentInningNum']||hand['currentInning'])") + ";},";
      return code.replace(anchor, method + anchor);
    });
  }
  return source.replace(
    /('game_id_with_number',|\['copyText'\]\()(this\['(?:historyModel|_model)'\])\['getGameId'\]\(\)/g,
    (_match, prefix: string, model: string) =>
      prefix + "(" + model + "['getReplayRoundId']?" + model + "['getReplayRoundId']():" +
      model + "['getGameId']())",
  ).replace(
    /((?:this\['_data'\]|this\['data'\]|this\['_gameInfoReport'\]|U)\['gameRoomId'\])\+'-'\+((?:a5|this\['data'\]|this\['_gameInfoReport'\]|U)\['(?:currentInning|currInning)'\])/g,
    "String($1)+$2",
  ).replaceAll(
    "this['getGameRoomId']()+'-'+this['getCurrInning']()",
    "String(this['getGameRoomId']())+this['getCurrInning']()",
  );
}

function roundIdExpression(room: string, inning: string) {
  return "(function(room,inning){var n=Number(inning);return " +
    "room&&Number.isSafeInteger(n)&&n>0?String(room)+n:room;})(" + room + "," + inning + ")";
}

function adaptModule(source: string, module: string, adapt: (code: string) => string) {
  const start = source.indexOf("'" + module + "':[");
  const end = source.indexOf("cc['_RF']['pop']()", start);
  if (start < 0 || end <= start) return source;
  return source.slice(0, start) + adapt(source.slice(start, end)) + source.slice(end);
}

function adaptDedicatedReplay(source: string) {
  for (const module of [
    "ZjhHistoryPanel", "SgayHistoryPanel", "DzpkHistoryPanel", "kszQznnHistoryPanel",
    "DzjhHistoryPanel", "gameHistory", "GDGameHistory",
  ]) {
    source = adaptModule(source, module, (code) => {
      const label = code.match(/this\['roundIdLb'\]\['string'\]=([^;]+?),this\['roomIdLb'\]/);
      if (!label || code.includes("['replayRoomId']")) return code;
      const room = label[1].match(/\b\w+\['gameRoomId'\]/)?.[0];
      if (!room) return code;
      const selected = /this\['_curInningData'\]=(\w+)(?=,(?:this\['respReportData'\]|\[0x2\]))/;
      if (!selected.test(code)) return code;
      const setup = "this['replayRoomId']=" + room + ",this['roundIdLb']['string']=''";
      return code.replace(label[0], setup + ",this['roomIdLb']")
        .replace(selected, (assignment, hand: string) =>
          assignment + ",this['roundIdLb']['string']=" +
          label[1].replace(room, roundIdExpression(
            hand + "['gameRoomId']||this['replayRoomId']", hand + "['currentInningNum']",
          )));
    });
  }
  return adaptModule(source, "Qznn_History", (code) =>
    code.replace("'game_id_with_number',P['gameRoomId'])",
      "'game_id_with_number'," + roundIdExpression("P['gameRoomId']",
        "P['dataInfo']&&P['dataInfo']['currentInningNum']") + ")"),
  );
}
