import type { RoundGame, SpinInput, SpinState } from "../core/round";
import { Rounds, type RoundRuntime } from "../session/rounds";
import type { SlotUser } from "../rpc/types";
import { config as config24 } from "../games/www_24/config";
import { Logic as Logic24, type Request as Request24, type State as State24 } from "../games/www_24/logic";
import { config as config48 } from "../games/sxlm_48/config";
import { Logic as Logic48 } from "../games/sxlm_48/logic";
import { config as config54 } from "../games/sjcz_54/config";
import { Logic as Logic54 } from "../games/sjcz_54/logic";
import { config as config60 } from "../games/aeljl_60/config";
import { Logic as Logic60 } from "../games/aeljl_60/logic";
import { config as config65 } from "../games/mjhl_65/config";
import { Logic as Logic65 } from "../games/mjhl_65/logic";
import { config as config67 } from "../games/slzq_67/config";
import { Logic as Logic67 } from "../games/slzq_67/logic";
import { config as config68 } from "../games/ssff_68/config";
import { Logic as Logic68 } from "../games/ssff_68/logic";
import { config as config74 } from "../games/mjhl_74/config";
import { Logic as Logic74 } from "../games/mjhl_74/logic";
import { config as config75 } from "../games/fyxcs_75/config";
import { Logic as Logic75 } from "../games/fyxcs_75/logic";
import { config as config84 } from "../games/sjnw_84/config";
import { Logic as Logic84 } from "../games/sjnw_84/logic";
import { config as config85 } from "../games/aldsd_85/config";
import { Logic as Logic85 } from "../games/aldsd_85/logic";
import { config as config87 } from "../games/xbhjc_87/config";
import { Logic as Logic87 } from "../games/xbhjc_87/logic";
import { config as config89 } from "../games/zcm_89/config";
import { Logic as Logic89 } from "../games/zcm_89/logic";
import { config as config98 } from "../games/sbjn_98/config";
import { Logic as Logic98 } from "../games/sbjn_98/logic";
import { config as config104 } from "../games/wldd_104/config";
import { Logic as Logic104 } from "../games/wldd_104/logic";
import { config as config106 } from "../games/qlsb_106/config";
import { Logic as Logic106 } from "../games/qlsb_106/logic";
import { config as config117 } from "../games/yzjr_117/config";
import { Logic as Logic117 } from "../games/yzjr_117/logic";
import { config as config127 } from "../games/jsyj_127/config";
import { Logic as Logic127 } from "../games/jsyj_127/logic";
import { config as config135 } from "../games/sjddj_135/config";
import { Logic as Logic135 } from "../games/sjddj_135/logic";
import { config as config1312883 } from "../games/hjyqs_1312883/config";
import { Logic as Logic1312883 } from "../games/hjyqs_1312883/logic";
import { config as config1451122 } from "../games/xltb_1451122/config";
import { Logic as Logic1451122 } from "../games/xltb_1451122/logic";
import { config as config1508783 } from "../games/yyz_1508783/config";
import { Logic as Logic1508783 } from "../games/yyz_1508783/logic";
import { config as config1543462 } from "../games/jqt_1543462/config";
import { Logic as Logic1543462 } from "../games/jqt_1543462/logic";
import { config as config1623475 } from "../games/anbs_1623475/config";
import { Logic as Logic1623475 } from "../games/anbs_1623475/logic";
import { config as config1695365 } from "../games/jlsb_1695365/config";
import { Logic as Logic1695365 } from "../games/jlsb_1695365/logic";
import { config as config1879752 } from "../games/jszc_1879752/config";
import { Logic as Logic1879752 } from "../games/jszc_1879752/logic";
import {
  DoubleFortuneBetRequest as Spin48,
  SlotCommonResponse as Response48,
  SlotGameInfoRequest as Info48,
} from "../proto/48";
import {
  CaptainsBountyBetRequest as Spin54,
  SlotCommonResponse as Response54,
  SlotGameInfoRequest as Info54,
} from "../proto/54";
import {
  MahjongWaysBetRequest as Spin65,
  SlotCommonResponse as Response65,
  SlotGameInfoRequest as Info65,
} from "../proto/65";
import {
  ShaolinSoccerBetRequest as Spin67,
  SlotCommonResponse as Response67,
  SlotGameInfoRequest as Info67,
} from "../proto/67";
import {
  HipHopPandaBetRequest as Spin68,
  SlotCommonResponse as Response68,
  SlotGameInfoRequest as Info68,
} from "../proto/68";
import {
  MahjongWays2BetRequest as Spin74,
  SlotCommonResponse as Response74,
  SlotGameInfoRequest as Info74,
} from "../proto/74";
import {
  GaneshaFortuneBetRequest as Spin75,
  SlotCommonResponse as Response75,
  SlotGameInfoRequest as Info75,
} from "../proto/75";
import {
  DragonHatchBetRequest as Spin84,
  SlotGameInfoResponse as Response84,
  SlotGameInfoRequest as Info84,
} from "../proto/84";
import {
  GeniesWishesBetRequest as Spin85,
  SlotCommonResponse as Response85,
  SlotGameInfoRequest as Info85,
} from "../proto/85";
import {
  TreasuresAztecBetRequest as Spin87,
  SlotCommonResponse as Response87,
  SlotGameInfoRequest as Info87,
} from "../proto/87";
import {
  LuckyNekoBetRequest as Spin89,
  SlotCommonResponse as Response89,
  SlotGameInfoRequest as Info89,
} from "../proto/89";
import {
  FortuneOxBetRequest as Spin98,
  SlotCommonResponse as Response98,
  SlotGameInfoRequest as Info98,
} from "../proto/98";
import {
  WildBanditoBetRequest as Spin104,
  SlotCommonResponse as Response104,
  SlotGameInfoRequest as Info104,
} from "../proto/104";
import {
  MiddleReelStickyWildBetRequest as Spin106,
  SlotCommonResponse as Response106,
  SlotGameInfoRequest as Info106,
} from "../proto/106";
import {
  CocktailNiteBetRequest as Spin117,
  SlotCommonResponse as Response117,
  SlotGameInfoRequest as Info117,
} from "../proto/117";
import {
  SpeedWinnerBetRequest as Spin127,
  SlotCommonResponse as Response127,
  SlotGameInfoRequest as Info127,
} from "../proto/127";
import {
  WildBountyShownDownBetRequest as Spin135,
  SlotCommonResponse as Response135,
  SlotGameInfoRequest as Info135,
} from "../proto/135";
import {
  ProsperityFortuneTreeBetRequest as Spin1312883,
  SlotCommonResponse as Response1312883,
  SlotGameInfoRequest as Info1312883,
} from "../proto/1312883";
import {
  GeniesWishesBetRequest as Spin1451122,
  SlotCommonResponse as Response1451122,
  SlotGameInfoRequest as Info1451122,
} from "../proto/1451122";
import {
  WildApe3258BetRequest as Spin1508783,
  SlotCommonResponse as Response1508783,
  SlotGameInfoRequest as Info1508783,
} from "../proto/1508783";
import {
  FortuneRabbitBetRequest as Spin1543462,
  SlotCommonResponse as Response1543462,
  SlotGameInfoRequest as Info1543462,
} from "../proto/1543462";
import {
  AnubisWrathBetRequest as Spin1623475,
  SlotCommonResponse as Response1623475,
  SlotGameInfoRequest as Info1623475,
} from "../proto/1623475";
import {
  FortuneDragonBetRequest as Spin1695365,
  SlotCommonResponse as Response1695365,
  SlotGameInfoRequest as Info1695365,
} from "../proto/1695365";
import {
  FortuneSnakeBetRequest as Spin1879752,
  SlotGameInfoResponse as Response1879752,
  SlotGameInfoRequest as Info1879752,
} from "../proto/1879752";

/** 各游戏 Spin 请求共有的业务与信封字段。 */
export interface SpinEnvelope extends SpinInput {
  atk: string;
  btt: number;
  pf: number;
  wk: string;
}

/** 各游戏 GameInfo 请求共有的信封字段。 */
export interface InfoEnvelope {
  atk: string;
  btt: number;
  pf: number;
  wk: string;
}

/** 各游戏响应共有的金额、余额与状态字段。 */
export interface GameResult extends SpinState {
  tb: number;
  tw: number;
  ci?: { bl: number; cc?: string };
}

interface Codec<T> {
  fromBinary(bytes: Uint8Array): T;
  toBinary(value: T): Uint8Array;
}

/** 旧版 JSON 表单协议的 HTTP 编解码适配。 */
export interface LegacyGame<R extends SpinEnvelope = SpinEnvelope> {
  decodeSpin(form: Record<string, unknown>): R;
  decodeInfo(form: Record<string, unknown>): InfoEnvelope;
  encodeInfo(result: GameResult): unknown;
}

/** 通过单一入口按游戏查找并调用的处理器适配。 */
export interface GameEntry {
  id: number;
  slug: string;
  decodeSpin(plain: Uint8Array): SpinEnvelope;
  decodeInfo(plain: Uint8Array): InfoEnvelope;
  spin(user: SlotUser, request: SpinEnvelope): Promise<GameResult>;
  choicePath?: string;
  choose?(user: SlotUser, request: SpinEnvelope): Promise<GameResult>;
  info(user: SlotUser): Promise<GameResult>;
  encode(result: GameResult): Uint8Array;
  decodeResponse?(plain: Uint8Array): GameResult;
  balance(atk: string): Promise<number>;
  sweep(): Promise<void>;
  legacy?: LegacyGame;
}

export interface ShellGameMeta {
  id: number;
  slug: string;
  nameZh: string;
  nameEn: string;
  icon: string;
}

/** 由游戏 config、logic 和 proto 编解码构造一个类型擦除后的运行时处理器。 */
function defineGame<R extends SpinEnvelope, I extends InfoEnvelope, S extends GameResult>(
  services: RoundRuntime,
  def: {
    id: number;
    slug: string;
    logic: RoundGame<R, S>;
    Spin: Codec<R>;
    Info: Codec<I>;
    Response: Codec<S>;
    choicePath?: string;
  },
): GameEntry {
  const rounds = new Rounds<R, S>(services, def.logic, def.id, def.Response);
  return {
    id: def.id,
    slug: def.slug,
    decodeSpin: (plain) => def.Spin.fromBinary(plain),
    decodeInfo: (plain) => def.Info.fromBinary(plain),
    spin: (user, request) => rounds.play(user, request as R, def.choicePath ? { choice: false } : undefined),
    choicePath: def.choicePath,
    choose: def.choicePath ? (user, request) => rounds.play(user, request as R, { choice: true }) : undefined,
    info: (user) => rounds.play(user, undefined, { settleActive: true }),
    encode: (result) => def.Response.toBinary(result as S),
    decodeResponse: (plain) => def.Response.fromBinary(plain),
    balance: async (atk) => {
      const user = await services.rpc.getUser(atk, def.id);
      const bl = (await rounds.play(user)).ci?.bl;
      if (bl === undefined) throw new Error("SLOT_GAME_INFO_MISSING_BALANCE");
      return bl;
    },
    sweep: () => rounds.sweep(),
  };
}

/** 由游戏 config、logic 与 legacy JSON 适配构造处理器。 */
function defineLegacyGame<R extends SpinEnvelope, S extends GameResult>(
  services: RoundRuntime,
  def: {
    id: number;
    slug: string;
    logic: RoundGame<R, S>;
    legacy: LegacyGame<R>;
  },
): GameEntry {
  const rounds = new Rounds<R, S>(services, def.logic, def.id);
  return {
    id: def.id,
    slug: def.slug,
    decodeSpin: () => {
      throw new Error("LEGACY_GAME_USES_FORM_DECODE");
    },
    decodeInfo: () => {
      throw new Error("LEGACY_GAME_USES_FORM_DECODE");
    },
    spin: (user, request) => rounds.play(user, request as R),
    // v2 的 24 每把即结；60 由客户端按 nst 接续已展示的消除或免费盘，不在读盘时跨过它。
    info: (user) => rounds.play(user),
    encode: () => {
      throw new Error("LEGACY_GAME_USES_JSON_ENCODE");
    },
    balance: async (atk) => {
      const user = await services.rpc.getUser(atk, def.id);
      const bl = (await rounds.play(user)).ci?.bl;
      if (bl === undefined) throw new Error("SLOT_GAME_INFO_MISSING_BALANCE");
      return bl;
    },
    sweep: () => rounds.sweep(),
    legacy: def.legacy,
  };
}

/** 将表单字段安全转为字符串，忽略数组重复字段。 */
function formString(value: unknown): string {
  return typeof value === "string" ? value : Array.isArray(value) ? String(value[0] ?? "") : "";
}

/** 表单版 GameInfo 与 Spin 共用会话字段。 */
function legacyInfoForm(form: Record<string, unknown>): InfoEnvelope {
  return {
    atk: formString(form.atk), btt: Number(form.btt ?? 2), pf: Number(form.pf ?? 2),
    wk: formString(form.wk) || "0_C",
  };
}

/** Shell 从顶层读取当前钱包和档位；上一笔交易只放在 ls.si，不能用它覆盖当前余额。 */
function legacyInfo({ ci, ...si }: GameResult, config: typeof config24 | typeof config60) {
  if (!ci) throw new Error("SLOT_GAME_INFO_MISSING_BALANCE");
  return {
    bl: ci.bl, cc: ci.cc, cs: config.coinCents.map(c => c / 100), ml: [...config.levels],
    mxl: config.baseBet, fbbm: 0, wt: config.thresholds, ls: { si }, inwe: false,
  };
}

/** 所有接入 HTTP 与 RPC 的游戏在此注册；路由和本地壳按 slug/gid 复用。 */
export function createGameEntries(services: RoundRuntime): GameEntry[] {
  return [
    defineGame(services, {
      id: config48.id,
      slug: config48.slug,
      logic: new Logic48(),
      Spin: Spin48,
      Info: Info48,
      Response: Response48,
    }),
    defineGame(services, {
      id: config54.id,
      slug: config54.slug,
      logic: new Logic54(),
      Spin: Spin54,
      Info: Info54,
      Response: Response54,
    }),
    defineLegacyGame<SpinEnvelope & Request24, State24>(services, {
      id: config24.id,
      slug: config24.slug,
      logic: new Logic24(),
      legacy: {
        decodeSpin: (form) => ({
          ...legacyInfoForm(form), id: typeof form.id === "string" ? form.id : "",
          cs: Number(form.cs), ml: Number(form.ml), bn: Number(form.bn),
        }),
        decodeInfo: legacyInfoForm,
        encodeInfo: result => legacyInfo(result, config24),
      },
    }),
    defineLegacyGame(services, {
      id: config60.id,
      slug: config60.slug,
      logic: new Logic60(),
      legacy: {
        decodeSpin: (form) => ({
          ...legacyInfoForm(form), id: formString(form.id) || "0", cs: Number(form.cs), ml: Number(form.ml),
        }),
        decodeInfo: legacyInfoForm,
        encodeInfo: result => legacyInfo(result, config60),
      },
    }),
    defineGame(services, {
      id: config65.id,
      slug: config65.slug,
      logic: new Logic65(),
      Spin: Spin65,
      Info: Info65,
      Response: Response65,
    }),
    defineGame(services, {
      id: config67.id,
      slug: config67.slug,
      logic: new Logic67(),
      choicePath: config67.endpoints.choice,
      Spin: Spin67,
      Info: Info67,
      Response: Response67,
    }),
    defineGame(services, {
      id: config68.id,
      slug: config68.slug,
      logic: new Logic68(),
      Spin: Spin68,
      Info: Info68,
      Response: Response68,
    }),
    defineGame(services, {
      id: config74.id,
      slug: config74.slug,
      logic: new Logic74(),
      Spin: Spin74,
      Info: Info74,
      Response: Response74,
    }),
    defineGame(services, {
      id: config75.id,
      slug: config75.slug,
      logic: new Logic75(),
      Spin: Spin75,
      Info: Info75,
      Response: Response75,
    }),
    defineGame(services, {
      id: config84.id,
      slug: config84.slug,
      logic: new Logic84(),
      choicePath: config84.endpoints.choice,
      Spin: Spin84,
      Info: Info84,
      Response: Response84,
    }),
    defineGame(services, {
      id: config85.id,
      slug: config85.slug,
      logic: new Logic85(),
      Spin: Spin85,
      Info: Info85,
      Response: Response85,
    }),
    defineGame(services, {
      id: config87.id,
      slug: config87.slug,
      logic: new Logic87(),
      Spin: Spin87,
      Info: Info87,
      Response: Response87,
    }),
    defineGame(services, {
      id: config89.id,
      slug: config89.slug,
      logic: new Logic89(),
      Spin: Spin89,
      Info: Info89,
      Response: Response89,
    }),
    defineGame(services, {
      id: config98.id,
      slug: config98.slug,
      logic: new Logic98(),
      Spin: Spin98,
      Info: Info98,
      Response: Response98,
    }),
    defineGame(services, {
      id: config104.id,
      slug: config104.slug,
      logic: new Logic104(),
      Spin: Spin104,
      Info: Info104,
      Response: Response104,
    }),
    defineGame(services, {
      id: config106.id,
      slug: config106.slug,
      logic: new Logic106(),
      Spin: Spin106,
      Info: Info106,
      Response: Response106,
    }),
    defineGame(services, {
      id: config117.id,
      slug: config117.slug,
      logic: new Logic117(),
      Spin: Spin117,
      Info: Info117,
      Response: Response117,
    }),
    defineGame(services, {
      id: config127.id,
      slug: config127.slug,
      logic: new Logic127(),
      Spin: Spin127,
      Info: Info127,
      Response: Response127,
    }),
    defineGame(services, {
      id: config135.id,
      slug: config135.slug,
      logic: new Logic135(),
      Spin: Spin135,
      Info: Info135,
      Response: Response135,
    }),
    defineGame(services, {
      id: config1312883.id,
      slug: config1312883.slug,
      logic: new Logic1312883(),
      Spin: Spin1312883,
      Info: Info1312883,
      Response: Response1312883,
    }),
    defineGame(services, {
      id: config1451122.id,
      slug: config1451122.slug,
      logic: new Logic1451122(),
      Spin: Spin1451122,
      Info: Info1451122,
      Response: Response1451122,
    }),
    defineGame(services, {
      id: config1508783.id,
      slug: config1508783.slug,
      logic: new Logic1508783(),
      Spin: Spin1508783,
      Info: Info1508783,
      Response: Response1508783,
    }),
    defineGame(services, {
      id: config1543462.id,
      slug: config1543462.slug,
      logic: new Logic1543462(),
      Spin: Spin1543462,
      Info: Info1543462,
      Response: Response1543462,
    }),
    defineGame(services, {
      id: config1623475.id,
      slug: config1623475.slug,
      logic: new Logic1623475(),
      Spin: Spin1623475,
      Info: Info1623475,
      Response: Response1623475,
    }),
    defineGame(services, {
      id: config1695365.id,
      slug: config1695365.slug,
      logic: new Logic1695365(),
      Spin: Spin1695365,
      Info: Info1695365,
      Response: Response1695365,
    }),
    defineGame(services, {
      id: config1879752.id,
      slug: config1879752.slug,
      logic: new Logic1879752(),
      Spin: Spin1879752,
      Info: Info1879752,
      Response: Response1879752,
    }),
  ];
}

/** 本地试玩壳展示用的游戏元数据；48 仍作为默认入口。 */
export const SHELL_GAMES: ShellGameMeta[] = [
  { id: config48.id, slug: config48.slug, nameZh: "双囍临门", nameEn: "Double Fortune", icon: "/48/4bb4a4526f.0f160.png" },
  { id: config24.id, slug: config24.slug, nameZh: "旺旺旺", nameEn: "Win Win Won", icon: "/24/3cecb28a38.c051a.png" },
  { id: config54.id, slug: config54.slug, nameZh: "赏金船长", nameEn: "Captain's Bounty", icon: "/54/067d911ed3.588fa.png" },
  { id: config60.id, slug: config60.slug, nameZh: "爱尔兰精灵", nameEn: "Leprechaun Riches", icon: "/60/002a753797.de1dc.png" },
  { id: config65.id, slug: config65.slug, nameZh: "麻将胡了", nameEn: "Mahjong Ways", icon: "/65/11dc780f99.da82b.png" },
  { id: config67.id, slug: config67.slug, nameZh: "少林足球", nameEn: "Shaolin Soccer", icon: "/67/009dacbcef.34e83.png" },
  { id: config68.id, slug: config68.slug, nameZh: "鼠鼠福福", nameEn: "Fortune Mouse", icon: "/68/033129c198.b78bd.png" },
  { id: config74.id, slug: config74.slug, nameZh: "麻将胡了2", nameEn: "Mahjong Ways 2", icon: "/74/00116b8b72.fb640.png" },
  { id: config75.id, slug: config75.slug, nameZh: "福运象财神", nameEn: "Ganesha Fortune", icon: "/75/05dcdf4bed.baa9f.png" },
  { id: config84.id, slug: config84.slug, nameZh: "赏金女王", nameEn: "Queen of Bounty", icon: "/84/026bebd682.c3ef5.png" },
  { id: config85.id, slug: config85.slug, nameZh: "阿拉丁神灯", nameEn: "Genie's 3 Wishes", icon: "/85/009dacbcef.720ed.png" },
  { id: config87.id, slug: config87.slug, nameZh: "寻宝黄金城", nameEn: "Treasures of Aztec", icon: "/87/009dacbcef.93415.png" },
  { id: config89.id, slug: config89.slug, nameZh: "招财喵", nameEn: "Lucky Neko", icon: "/89/0047a491ec.36107.png" },
  { id: config98.id, slug: config98.slug, nameZh: "十倍金牛", nameEn: "Fortune Ox", icon: "/98/009dacbcef.56bb7.png" },
  { id: config104.id, slug: config104.slug, nameZh: "亡灵大盗", nameEn: "Wild Bandito", icon: "/104/024a39e35c.05040.png" },
  { id: config106.id, slug: config106.slug, nameZh: "麒麟送宝", nameEn: "Ways of the Qilin", icon: "/106/2b0899bb58.9e00f.png" },
  { id: config117.id, slug: config117.slug, nameZh: "夜醉佳人", nameEn: "Cocktail Nights", icon: "/117/040357a065.6b6e1.png" },
  { id: config127.id, slug: config127.slug, nameZh: "极速赢家", nameEn: "Speed Winner", icon: "/127/05630c9ec5.515a6.png" },
  { id: config135.id, slug: config135.slug, nameZh: "赏金大对决", nameEn: "Wild Bounty Showdown", icon: "/135/0fc28bea83.b9586.png" },
  { id: config1312883.id, slug: config1312883.slug, nameZh: "黄金摇钱树", nameEn: "Prosperity Fortune Tree", icon: "/1312883/009dacbcef.4e60c.png" },
  { id: config1451122.id, slug: config1451122.slug, nameZh: "寻龙探宝 2", nameEn: "Dragon Hatch 2", icon: "/1451122/009dacbcef.5c139.png" },
  { id: config1508783.id, slug: config1508783.slug, nameZh: "猿宇宙#3258", nameEn: "Wild Ape #3258", icon: "/1508783/013fb5ed70.dbeaf.png" },
  { id: config1543462.id, slug: config1543462.slug, nameZh: "金钱兔", nameEn: "Fortune Rabbit", icon: "/1543462/009dacbcef.7e591.png" },
  { id: config1623475.id, slug: config1623475.slug, nameZh: "阿努比斯", nameEn: "Anubis Wrath", icon: "/1623475/07801b27ab.b6947.png" },
  { id: config1695365.id, slug: config1695365.slug, nameZh: "金龙送宝", nameEn: "Fortune Dragon", icon: "/1695365/04666d975f.2faa3.png" },
  { id: config1879752.id, slug: config1879752.slug, nameZh: "金蛇招财", nameEn: "Fortune Snake", icon: "/1879752/009dacbcef.0843d.png" },
];
