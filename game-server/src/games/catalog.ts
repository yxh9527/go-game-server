import type { GameCatalog, CatalogEntry } from "./catalog-types";
import holdem from "./holdem/index";
import baccarat from "./baccarat/index";
import dragonTiger from "./dragon-tiger/index";
import gglMjhl from "./ggl-mjhl/index";
import gglQueen from "./ggl-queen/index";
import zjh from "./zjh/index";
import niuniu from "./niuniu/index";
import sss from "./sss/index";
import blackjack from "./blackjack/index";
import sgay from "./sgay/index";
import mahjong from "./mahjong/index";
import hundredHoldem from "./hundred-holdem/index";
import hundredZjh from "./hundred-zjh/index";
import hundredNiuniu from "./hundred-niuniu/index";
import hundredBlackjack from "./hundred-blackjack/index";
import hundredMahjong from "./hundred-mahjong/index";
import bcbm from "./arcade-bcbm/index";
import slwh from "./arcade-slwh/index";
import fqzs from "./arcade-fqzs/index";
import mjzl from "./arcade-mjzl/index";
import qwby from "./arcade-qwby/index";

// 每个目录实例只引用本批绑定的玩法；业务请求不再解析模块。
export function loadGames(): GameCatalog {
  const list = [
    holdem, baccarat, dragonTiger, gglMjhl, gglQueen, zjh, niuniu, sss, blackjack, sgay, mahjong,
    hundredHoldem, hundredZjh, hundredNiuniu, hundredBlackjack, hundredMahjong,
    bcbm, slwh, fqzs, mjzl, qwby,
  ] as CatalogEntry[];
  const byRoomType = new Map<number, CatalogEntry>();
  for (const game of list) {
    for (const roomType of game.roomTypes) {
      byRoomType.set(Number(roomType), game);
    }
  }
  return { list, byRoomType };
}

export function gameOf(games: GameCatalog, roomType: unknown): CatalogEntry | null {
  return games.byRoomType.get(Number(roomType)) || null;
}
