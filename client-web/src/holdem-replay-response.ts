// A spectator of an uncontested, no-show hand has no showdown stage. The
// original model still reads that optional stage while building its summary.
// Keep the optional stage absent and use only the already-public board.
export function adaptHoldemReplayResponse(source: string): string {
  const moduleStart = source.indexOf("'HoldemHistoryModel':[");
  if (moduleStart < 0) return source;
  const start = source.indexOf("z['prototype']['onPushRecordDetail']=", moduleStart);
  const end = source.indexOf(",z['prototype']['checkToShowSendCards']=", start);
  if (start < moduleStart || end < start) return source;
  const method = source.slice(start, end);
  const adapted = method.replace(
    "'cardList':I['cardList']",
    "'cardList':I?I['cardList']:[]['concat'](G['length']?G[0]['commonPokerList']||[]:[])",
  );
  const roundIdMethod = "z['prototype']['getReplayRoundId']=function(){" +
    "var hand=this['getCurrentPlayBack'](),room=Number(hand&&hand['gameRoomId'])," +
    "inning=Number(hand&&hand['currentInningNum']);" +
    "return Number.isSafeInteger(room)&&room>0&&Number.isSafeInteger(inning)&&inning>0" +
    "?room+'-'+inning:this['getGameId']();},";
  const patched = source.slice(0, start) +
    (source.includes("z['prototype']['getReplayRoundId']=") ? "" : roundIdMethod) +
    adapted + source.slice(end);

  // The original getGameId() also supplies the numeric room ID to op=29.
  // Give the replay label and clipboard their own value without changing it.
  const display = "(this['historyModel']['getReplayRoundId']" +
    "?this['historyModel']['getReplayRoundId']():this['historyModel']['getGameId']())";
  return patched
    .replaceAll("['gamblingLb']['setString']('common','game_id_with_number',this['historyModel']['getGameId']())",
      "['gamblingLb']['setString']('common','game_id_with_number'," + display + ")")
    .replaceAll("['copyText'](this['historyModel']['getGameId']())",
      "['copyText'](" + display + ")");
}
