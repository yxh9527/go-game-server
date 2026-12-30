export interface MemberIdentity {
  disconnected?: boolean;
  uid?: number;
  name?: unknown;
  icon?: unknown;
}
export interface SeatDisplayMember extends MemberIdentity {
  pos?: number;
  state?: number;
  point?: number;
  clubId?: number;
  folded?: boolean;
  dealer?: boolean;
  tuoGuanState?: boolean;
  tuoGuanLeftTime?: number;
  carryDeadline?: number;
  carryLeftTime?: number;
  lastOperation?: number;
  totalBet?: number;
  winLostScore?: number;
  totalHands?: number;
  winRate?: number;
}
export interface UserInfo {
  uid?: number;
  name: string;
  icon: string;
  sex: number;
  level: number;
  isOnLine: boolean;
  coin: number;
  isGaming: boolean;
  remarkName: string;
  regionCode: string;
}
// Keep the existing sorted avatar catalogue without requiring image files.
const avatarFiles = [
  "10002.jpg",
  "90007.png",
  "90009.png",
  "90010.png",
  "90011.png",
  "90012.png",
  "90013.png",
  "90014.png",
  "90015.png",
  "90016.png",
  "90017.png",
  "90018.png",
  "90019.png",
  "90020.png",
  "90021.png",
  "90022.png",
  "90023.png",
  "90024.png",
];
const avatarFilesById = new Map<string, string>(
  avatarFiles.map((file) => [file.split(".")[0]!, file]),
);

function avatarFor(uid: unknown): string {
  const value = String(uid ?? "");
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return `/avator/${avatarFiles[hash % avatarFiles.length]}`;
}

function normalizeAvatar(icon: unknown, uid: unknown): string {
  const value = String(icon ?? "").trim();
  const match = value.match(/^(?:\/?avator[\\/])?(\d+)(?:\.(?:png|jpe?g|webp))?$/i);
  if (match) {
    const file = avatarFilesById.get(match[1]);
    return file ? `/avator/${file}` : avatarFor(uid);
  }
  return value || avatarFor(uid);
}

export function userInfoOf(member: MemberIdentity): UserInfo {
  return {
    uid: member.uid,
    name: String(member.name ?? member.uid),
    icon: normalizeAvatar(member.icon, member.uid),
    sex: 0,
    level: 0,
    isOnLine: !member.disconnected,
    coin: 0,
    isGaming: true,
    remarkName: "",
    regionCode: "CN",
  };
}

export function carryLeftTime(member: SeatDisplayMember, now = Date.now()): number {
  if (
    typeof member.carryDeadline === "number" &&
    Number.isFinite(member.carryDeadline) &&
    member.carryDeadline > 0
  ) {
    return Math.max(0, member.carryDeadline - now);
  }
  return Math.max(0, Number(member.carryLeftTime) || 0);
}

export function publicSeat(member: SeatDisplayMember) {
  const userInfo = userInfoOf(member);
  return {
    uid: member.uid,
    name: userInfo.name,
    userInfo,
    pos: member.pos,
    state: member.folded ? 3 : member.state,
    score: 0,
    point: Number(member.point) || 0,
    clubId: member.clubId || 0,
    banker: Boolean(member.dealer),
    tuoGuanState: Boolean(member.tuoGuanState),
    tuoGuanLeftTime: member.tuoGuanLeftTime || 0,
    carryLeftTime: carryLeftTime(member),
    lastOperation: Number(member.lastOperation) || 0,
    xiaZhuData: member.totalBet || 0,
  };
}

export function publicObserver(member: SeatDisplayMember) {
  const userInfo = userInfoOf(member);
  return {
    uid: member.uid,
    name: userInfo.name,
    userInfo,
    userName: userInfo.name,
    userIcon: userInfo.icon,
    winLostScore: Number(member.winLostScore) || 0,
    totalHands: Number(member.totalHands) || 0,
    winRate: Number(member.winRate) || 0,
    point: Number(member.point) || 0,
  };
}

export type EmptySeatView = Partial<ReturnType<typeof publicSeat>> & {
  pos: number;
  state: number;
  score: number;
  point: number;
  banker: boolean;
  lastOperation: number;
  xiaZhuData: number;
};

export function emptySeat(pos: number): EmptySeatView {
  return {
    pos,
    state: 0,
    score: 0,
    point: 0,
    banker: false,
    lastOperation: 0,
    xiaZhuData: 0,
  };
}

export function memberListSeats(
  members: readonly SeatDisplayMember[] | undefined,
  maxPeople: number,
) {
  const byPos = new Map<number | undefined, SeatDisplayMember>(
    (members || []).map((item) => [item.pos, item]),
  );
  const list: (ReturnType<typeof publicSeat> | ReturnType<typeof emptySeat>)[] = [];
  for (let pos = 0; pos < maxPeople; pos += 1) {
    const seated = byPos.get(pos);
    list.push(seated ? publicSeat(seated) : emptySeat(pos));
  }
  return list;
}
