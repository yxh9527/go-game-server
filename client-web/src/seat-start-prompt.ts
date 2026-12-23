const stateHandler = /\['prototype'\]\['reflashGameState'\]=function\([^)]*\)\{/g;
const hidePrompt =
  "if(arguments[0]&&arguments[0]!=='NONE'&&arguments[0]!=='WAITING'){var r=cc&&cc.app&&cc.app.gameRoom;if(r){if(r.startGameBtNd)r.startGameBtNd.active=false;if(r.inviteFriendBtNd)r.inviteFriendBtNd.active=false;}}";

export function adaptSeatStartPrompt(source: string): string {
  if (!stateHandler.test(source)) return source;
  stateHandler.lastIndex = 0;
  return source.replace(stateHandler, (handler) => handler + hidePrompt);
}
