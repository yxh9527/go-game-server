const stateHandler = /\['prototype'\]\['reflashGameState'\]=function\([^)]*\)\{/g;
const roomStartGate = /!([A-Za-z_$][\w$]*)\['roomStart'\]/g;
const hidePrompt =
  "if(arguments[0]&&arguments[0]!=='NONE'&&arguments[0]!=='WAITING'){var r=cc&&cc.app&&cc.app.gameRoom;if(r){if(r.startGameBtNd)r.startGameBtNd.active=false;if(r.inviteFriendBtNd)r.inviteFriendBtNd.active=false;}}";

export function adaptSeatStartPrompt(source: string): string {
  let adapted = source;
  if (source.includes("checkToShowStartGameAndInviteFriend")) {
    adapted = adapted.replace(
      roomStartGate,
      (_gate, roomInfo: string) =>
        "(!" + roomInfo + "['roomStart']||" + roomInfo + "['roomState']!==2)",
    );
  }
  if (stateHandler.test(source)) {
    stateHandler.lastIndex = 0;
    adapted = adapted.replace(stateHandler, (handler) => handler + hidePrompt);
  }
  return adapted;
}
