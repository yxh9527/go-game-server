import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createCollectibleEntryLoader } from "../../shared/hot-entry-factory.ts";
import { createHotResolver } from "../../shared/hot-loader.ts";
import { compileCjs } from "../../scripts/compile-cjs.ts";
import type { ServiceConfig, GameServerNode } from "../../shared/types.ts";
import type { GameContext, TableIO } from "../../game-server/src/core/game-types.ts";
import type { LoginProfile } from "../../shared/rpc/types/rpcTypes.ts";
import { decodeFrame, encodeFrame } from "../../game-server/src/codec.ts";
import { isWireObject } from "../../shared/wire-value.ts";
import type { PokerRank } from "../../game-server/src/games/holdem/cards.ts";
import type { NiuRules } from "../../game-server/src/games/niuniu/hand.ts";
import type { MahjongFamily } from "../../game-server/src/games/mahjong/tiles.ts";
import { rel as typedGameRel } from "../../game-server/src/rel.ts";
import type {
  SgayTable,
  SgayPlayer,
  SgayHistoryAdapter,
} from "../../game-server/src/games/sgay/types.ts";
import * as sgayDevelopmentHistory from "../../cache/game-server/sgay-history.ts";
import type {
  NiuniuTable,
  NiuniuPlayer,
  NiuniuAutoRequest,
  NiuniuHistoryAdapter,
} from "../../game-server/src/games/niuniu/types.ts";
import * as niuniuDevelopmentHistory from "../../cache/game-server/niuniu-history.ts";
import type {
  ZjhTable,
  ZjhPlayer,
  ZjhHistoryAdapter,
} from "../../game-server/src/games/zjh/types.ts";
import * as zjhDevelopmentHistory from "../../cache/zjh/history.ts";
import { buildPots } from "../../game-server/src/games/holdem/pots.ts";
import type {
  SssTable,
  SssPlayer,
  SssComparison,
  SssHistoryAdapter,
} from "../../game-server/src/games/sss/types.ts";
import * as sssDevelopmentHistory from "../../cache/game-server/sss-history.ts";
import type {
  BlackjackTable,
  BlackjackBetHand,
  BlackjackHistoryAdapter,
  BlackjackCasinoDisplay,
} from "../../game-server/src/games/blackjack/types.ts";
import * as blackjackDevelopmentHistory from "../../cache/game-server/blackjack-history.ts";
import * as blackjackCasino from "../../game-server/src/games/blackjack/casino.ts";
import type {
  CasinoBankerEntry,
  CasinoRefund,
  CasinoBankerState,
} from "../../game-server/src/games/blackjack/types.ts";
import type { CasinoWalletFacade } from "../../game-server/src/games/blackjack/wallet-contract.ts";
import * as sharedWalletFacade from "../../game-server/src/wallet/index.ts";
import type { WalletSession, CarryRecord } from "../../game-server/src/wallet/types.ts";
import type { RollbackSnapshot } from "../../game-server/src/wallet/transaction-state.ts";
import { walletOperation } from "../../game-server/src/wallet/operations.ts";
import type {
  DevelopmentWalletCommon,
  RpcWallet,
  CoreWallet,
} from "../../game-server/src/wallet/types.ts";
import { OnlineWallet } from "../../game-server/src/wallet/OnlineWallet.ts";
import type {
  FinanceRpc,
  FinanceBet,
  FinanceCarry,
  RoundState,
} from "../../game-server/src/wallet/round-types.ts";
import type {
  CashTransaction,
  CachedCashAccount,
  CashStep,
  AuthorityRuntime,
} from "../../game-server/src/wallet/authority-types.ts";
import type { createAuthoritativeWallet } from "../../game-server/src/wallet/authoritative.ts";
import type {
  DevelopmentWalletModule,
  ResolvedWallet,
} from "../../game-server/src/wallet/types.ts";
import { LocalWallet, sessionOnlyWallet } from "../../cache/wallet/LocalWallet.ts";
import type {
  RoomLifecycle,
  RoomStats,
  RoomClosure,
} from "../../game-server/src/core/room-types.ts";
import type {
  FairProof,
  FairPersistence,
  StoredFairProof,
} from "../../game-server/src/core/fair-types.ts";
import type {
  RoomPanelHand,
  NativePanelRow,
} from "../../game-server/src/core/player-panel-types.ts";
import * as sharedPanel from "../../shared/player-panel.ts";
import type {
  PanelStatistics,
  PanelStatisticsRecord,
  PersistedPanelRecord,
  PlayerNote,
} from "../../shared/player-panel-types.ts";
import type {
  PanelSession,
  PanelServiceTable,
  PanelGateway,
  PanelScope,
  MemoryPlayerNotesExports,
} from "../../game-server/src/core/player-panel-service-types.ts";
import * as developmentPlayerNotes from "../../cache/game-server/player-notes.ts";
import { queryHistory } from "../../shared/history-query.ts";
import type {
  HistoryRuntime,
  NormalizedHistoryQuery,
  HistoryQueryState,
} from "../../shared/history-types.ts";
import type {
  StoredReplayPlayer,
  ClientReplayPlayer,
  ReplayDetail,
  StoredReplayAction,
} from "../../shared/holdem-replay-types.ts";
import { queryHoldemReplay, captureHoldemReplay } from "../../shared/holdem-replay-store.ts";
import type {
  ReplayReadRuntime,
  ReplayAccount,
  ReplayQueryRequest,
  ReplayReadState,
  ReplayCaptureTable,
} from "../../shared/holdem-replay-store-types.ts";
import { projectUserCenter } from "../../shared/user-center.ts";
import type {
  UserCenterRecord,
  UserCenterSource,
  UserCenterQuery,
  UserCenterMatchRow,
} from "../../shared/user-center-types.ts";
import type {
  HallCenterFilter,
  HallCenterGateway,
  UserCenterProjectionState,
  HallCenterProfileResponse,
} from "../../hall/src/user-center-types.ts";
import type {
  UserCenterReportState,
  UserCenterReport,
  ReportResult,
  ReportGateway,
} from "../../game-server/src/core/user-center-report-types.ts";
import type {
  NativeHistoryRow,
  NativeHistoryPlayer,
  NativeHistoryRecords,
  NativeHistorySnapshot,
} from "../../shared/native-history-types.ts";
import { nativeHistorySnapshot } from "../../shared/native-history-snapshot.ts";
import type {
  NativeHistoryDetail,
  HistoryDetailIdentity,
} from "../../shared/game-history-detail-types.ts";
import * as developmentLegacyReports from "../../cache/game-server/user-center.ts";
import * as developmentPanelRecords from "../../cache/game-server/player-panel.ts";
import type {
  LegacyReportExports,
  LegacyUserCenterReport,
} from "../../game-server/src/core/user-center-report-types.ts";
import type {
  DevelopmentPanelExports,
  PanelServiceRecord,
} from "../../game-server/src/core/player-panel-service-types.ts";
import type {
  HoldemTable,
  HoldemPlayer,
  HoldemHand,
  HoldemHistoryAdapter,
} from "../../game-server/src/games/holdem/types.ts";
import * as developmentHoldemHistory from "../../cache/holdem/history.ts";
import type {
  HoldemGameContext,
  HoldemTournamentView,
  HoldemMessage,
  HoldemBlindExports,
  HoldemEntryTable,
  HoldemRoomInfo,
} from "../../game-server/src/games/holdem/entry-types.ts";
import { HoldemGame as TypedHoldemGame } from "../../game-server/src/games/holdem/HoldemGame.ts";
import { ZjhGame as TypedZjhGame } from "../../game-server/src/games/zjh/ZjhGame.ts";
import type { ZjhCreatedTable, ZjhRoomInfo } from "../../game-server/src/games/zjh/types.ts";
import { NiuniuGame as TypedNiuniuGame } from "../../game-server/src/games/niuniu/NiuniuGame.ts";
import type {
  NiuniuCreatedTable,
  NiuniuRoomInfo,
} from "../../game-server/src/games/niuniu/types.ts";
import { SgayGame as TypedSgayGame } from "../../game-server/src/games/sgay/SgayGame.ts";
import type {
  SgayCreatedTable,
  SgayEntryRoomInfo,
} from "../../game-server/src/games/sgay/types.ts";
import { SssGame as TypedSssGame } from "../../game-server/src/games/sss/SssGame.ts";
import type { SssCreatedTable, SssRoomInfo } from "../../game-server/src/games/sss/types.ts";
import { BlackjackGame as TypedBlackjackGame } from "../../game-server/src/games/blackjack/BlackjackGame.ts";
import type {
  BlackjackCreatedTable,
  BlackjackEntryRoomInfo,
} from "../../game-server/src/games/blackjack/types.ts";
import { MahjongGame as TypedMahjongGame } from "../../game-server/src/games/mahjong/MahjongGame.ts";
import type {
  MahjongCreatedTable,
  MahjongRoomInfo,
  MahjongMessage,
} from "../../game-server/src/games/mahjong/entry-types.ts";
import * as legacyMahjongEngine from "../../game-server/src/games/mahjong/engine.ts";
import type {
  MahjongHand,
  MahjongPlayer,
  MahjongOption,
} from "../../game-server/src/games/mahjong/entry-types.ts";
import type {
  MahjongHistoryExports,
  MahjongRobotInput,
  MahjongHistoryRow,
} from "../../game-server/src/games/mahjong/engine-types.ts";
import * as developmentMahjongHistory from "../../cache/game-server/mahjong-history.ts";
import * as mahjongStrategy from "../../game-server/src/games/mahjong/robot.ts";
import { gameOf as typedCatalogGameOf } from "../../game-server/src/games/catalog.ts";
import type { GameCatalog, CatalogEntry } from "../../game-server/src/games/catalog-types.ts";
import type { HundredTable, HundredSettings } from "../../game-server/src/core/hundred-types.ts";
import * as hundredFinanceHelper from "../../game-server/src/core/hundred-finance.ts";
import type {
  CardShoeCreatedTable,
  CardShoeRequest,
  CardShoeEngine,
  CardShoeHistory,
} from "../../game-server/src/core/card-shoe-types.ts";
import type { CardShoeGame as TypedCardShoeGame } from "../../game-server/src/core/CardShoeGame.ts";
import * as cardShoeBaccaratEngine from "../../game-server/src/games/baccarat/engine.ts";
import * as cardShoeDragonTigerEngine from "../../game-server/src/games/dragon-tiger/engine.ts";
import * as cardShoeHistory from "../../game-server/src/core/hundred-card-history.ts";
import * as cardShoeOwners from "../../game-server/src/core/hundred-table-owner.ts";
import * as cardShoeBankers from "../../game-server/src/core/hundred-banker.ts";
import type {
  BaccaratTable,
  BaccaratResult,
  BaccaratPayment,
  BaccaratSettings,
} from "../../game-server/src/games/baccarat/types.ts";
import * as baccaratPayout from "../../game-server/src/core/hundred-card-payout.ts";
import * as baccaratRules from "../../game-server/src/games/baccarat/rules.ts";
import * as baccaratPrices from "../../game-server/src/games/baccarat/odds.ts";
import type {
  DragonTigerTable,
  DragonTigerResult,
  DragonTigerPayment,
  DragonTigerPrices,
  DragonTigerSettings,
} from "../../game-server/src/games/dragon-tiger/types.ts";
import * as dragonTigerRules from "../../game-server/src/games/dragon-tiger/rules.ts";
import * as dragonTigerPrices from "../../game-server/src/games/dragon-tiger/odds.ts";
import baccaratWrappedGame from "../../game-server/src/games/baccarat/index.ts";
import dragonTigerWrappedGame from "../../game-server/src/games/dragon-tiger/index.ts";
import type {
  CardPayoutPayment,
  CardPayoutResult,
  CardPayoutTable,
  CardPayoutIO,
  CardPayoutAdapter,
} from "../../game-server/src/core/hundred-card-payout-types.ts";
import type {
  HundredBankerState,
  HundredBankerEntry,
  HundredBankerRequest,
  HundredBankerHand,
} from "../../game-server/src/core/hundred-banker-types.ts";
import type {
  TableOwnerState,
  TableOwnerSettings,
  TableOwnerRequest,
  TableOwnerConfig,
} from "../../game-server/src/core/hundred-table-owner-types.ts";
import type {
  HundredHistoryRow,
  HundredHistoryResult,
  DevelopmentHundredHistoryExports,
} from "../../game-server/src/core/hundred-history-types.ts";
import * as developmentHundredHistory from "../../cache/game-server/hundred-history.ts";
import type {
  HundredSubscriptionEntry,
  HundredSubscriptionSession,
  HundredSubscriptionRequest,
  HundredSubscriptionRuntime,
} from "../../game-server/src/core/hundred-subscription-types.ts";
import type {
  RoutingRuntime,
  StoredDirectoryNode,
  RoomRouteRequest,
} from "../../shared/game-server-routing-types.ts";
import type {
  BairenTable,
  BairenRules,
  BairenRequest,
  BairenEntryEngine,
} from "../../game-server/src/core/bairen-entry-types.ts";
import * as legacyHundredHoldemEngine from "../../game-server/src/games/hundred-holdem/engine.ts";
import * as legacyHundredBlackjackEngine from "../../game-server/src/games/hundred-blackjack/engine.ts";
import type {
  BairenEngineHand,
  BairenEngineTable,
  BairenAdapter,
  BairenBetRequest,
} from "../../game-server/src/core/bairen-engine-types.ts";
import holdemHundredAdapter from "../../game-server/src/games/hundred-holdem/hand.ts";
import blackjackHundredAdapter from "../../game-server/src/games/hundred-blackjack/hand.ts";
import niuniuHundredAdapter from "../../game-server/src/games/hundred-niuniu/hand.ts";
import zjhHundredAdapter from "../../game-server/src/games/hundred-zjh/hand.ts";
import mahjongHundredAdapter from "../../game-server/src/games/hundred-mahjong/hand.ts";
import hundredHoldemWrappedGame from "../../game-server/src/games/hundred-holdem/index.ts";
import type {
  HundredHoldemHand,
  HundredHoldemRules,
  HundredHoldemRawRoom,
} from "../../game-server/src/games/hundred-holdem/types.ts";
import hundredZjhWrappedGame from "../../game-server/src/games/hundred-zjh/index.ts";
import type {
  HundredZjhHand,
  HundredZjhRules,
  RankedHundredZjhHand,
  AvailableHundredZjhHand,
} from "../../game-server/src/games/hundred-zjh/types.ts";
import hundredNiuWrappedGame from "../../game-server/src/games/hundred-niuniu/index.ts";
import type {
  HundredNiuHand,
  HundredNiuRules,
  HundredNiuVisible,
} from "../../game-server/src/games/hundred-niuniu/types.ts";
import hundredBlackjackWrappedGame from "../../game-server/src/games/hundred-blackjack/index.ts";
import type {
  HundredBlackjackHand,
  HundredBlackjackShoe,
  HundredBlackjackRank,
} from "../../game-server/src/games/hundred-blackjack/types.ts";
import hundredMahjongWrappedGame from "../../game-server/src/games/hundred-mahjong/index.ts";
import type {
  HundredMahjongHand,
  HundredMahjongRank,
  HundredMahjongRawRoom,
} from "../../game-server/src/games/hundred-mahjong/types.ts";
import type {
  TurntableHand,
  TurntableRules,
  TurntablePayload,
} from "../../game-server/src/core/turntable-types.ts";
import bcbmWrappedGame from "../../game-server/src/games/arcade-bcbm/index.ts";
import slwhWrappedGame from "../../game-server/src/games/arcade-slwh/index.ts";
import fqzsWrappedGame from "../../game-server/src/games/arcade-fqzs/index.ts";
import mjzlWrappedGame from "../../game-server/src/games/arcade-mjzl/index.ts";
import qwbyWrappedGame from "../../game-server/src/games/arcade-qwby/index.ts";
import scratchMjhlWrappedGame from "../../game-server/src/games/ggl-mjhl/index.ts";
import scratchQueenWrappedGame from "../../game-server/src/games/ggl-queen/index.ts";
import type {
  ScratchSettings,
  ScratchResponse,
} from "../../game-server/src/games/ggl-core/entry-types.ts";
import * as legacyScratchEngine from "../../game-server/src/games/ggl-core/engine.ts";
import type {
  ReelProfile,
  ReelSpin,
  ReelRandom,
  ReelSampler,
} from "../../game-server/src/core/slots-reels.ts";
import type {
  ScratchDecisionRequest,
  ScratchDecisionResponse,
  ScratchSamplingOptions,
} from "../../game-server/src/games/ggl-core/control-plan.ts";
import type {
  ScratchRpcSnapshot,
  ScratchRpcCandidate,
  ScratchRpcOwner,
  ScratchRpcResponse,
  ScratchRpcGateway,
} from "../../game-server/src/games/ggl-core/rpc-ticket-types.ts";
import { createRpcScratchTickets as typedScratchRpcTickets } from "../../game-server/src/games/ggl-core/rpc-tickets.ts";
import type {
  DevelopmentScratchAccount,
  DevelopmentScratchTicket,
  DevelopmentScratchResident,
  DevelopmentScratchOptions,
} from "../../cache/game-server/scratch-ticket-types.ts";
import type {
  LotteryTransport,
  LotteryResponse,
  LotteryTransportOptions,
  LotteryEndpointConfig,
} from "../../shared/rpc/types/lottery-transport-types.ts";
import type {
  StorageTransport,
  StorageMatchDocument,
  StorageTransportOptions,
} from "../../shared/rpc/types/storage-transport-types.ts";
import { CommonRpcProd as TypedCommonRpcProd } from "../../shared/rpc/implementations/prod/commonRpcProd.ts";
import type { CashCommon } from "../../game-server/src/wallet/authority-types.ts";
import type {
  DataCenterTransport,
  DataCenterTransportOptions,
} from "../../shared/rpc/types/data-center-transport-types.ts";
import type {
  GatewayLoginFields,
  GatewayReportRecord,
  GatewayReportReceipt,
} from "../../shared/rpc/types/gateway-prod-types.ts";
import { GatewayRpcProd as TypedGatewayRpcProd } from "../../shared/rpc/implementations/prod/gatewayRpcProd.ts";
import type {
  DataCenterStore,
  DataCenterStoreResults,
} from "../../shared/rpc/types/data-center-store-types.ts";
import { LobbyRpcProd as TypedLobbyRpcProd } from "../../shared/rpc/implementations/prod/lobbyRpcProd.ts";
import { BusRpcProd as TypedBusRpcProd } from "../../shared/rpc/implementations/prod/busRpcProd.ts";
import type {
  SessionBackend,
  SessionClaimResult,
  CashLeaseRecord,
} from "../../shared/rpc/types/session-store-types.ts";
import type { ProductionDependencies, BusRedisSet } from "../../shared/rpc/types/bus-prod-types.ts";
import { RpcAdapter as TypedRpcAdapter } from "../../shared/rpc/adapters/rpcAdapter.ts";
import type { DevelopmentRpcModules } from "../../shared/rpc/types/rpc-adapter-types.ts";
import * as actualDevelopmentBus from "../../cache/rpc/busRpcDev.ts";
import * as actualDevelopmentCommon from "../../cache/rpc/commonRpcDev.ts";
import * as actualDevelopmentGateway from "../../cache/rpc/gatewayRpcDev.ts";
import * as actualDevelopmentLobby from "../../cache/rpc/lobbyRpcDev.ts";
import { createMemoryStore as typedDevelopmentStore } from "../../cache/rpc/store.ts";
import type {
  DevelopmentTicket,
  DevelopmentIssuance,
  DevelopmentRoomPayload,
  DevelopmentRoom,
} from "../../cache/rpc/store-types.ts";
import type { DevelopmentTournamentMemory } from "../../cache/match/store-types.ts";
import type { DevelopmentRoomConfigRuntime } from "../../cache/rpc/room-config-types.ts";
import type {
  DevelopmentTournamentExports,
  TournamentRepository,
} from "../../shared/rpc/types/tournament-store-types.ts";
import * as actualDevelopmentTournamentStore from "../../cache/match/store.ts";
import type {
  TournamentChargePlan,
  TournamentChargeReceipt,
  TournamentPaymentAuthority,
} from "../../shared/tournament-payment-types.ts";
import type { TournamentDedupState } from "../../shared/tournament-dedup-types.ts";
import { createMatchPayments as typedMatchPayments } from "../../match/src/payments.ts";
import type {
  TournamentTablesService,
  DistributedTournamentPlan,
  DistributedRemoteSnapshot,
  DistributedCheckpoint,
  TournamentClockSnapshot,
} from "../../match/src/table-service-types.ts";
import { createTournamentTables as typedTournamentTables } from "../../match/src/tables.ts";
import type {
  TournamentBlindLevel,
  TournamentClock,
  TournamentClockMatch,
  TournamentRegistrationRow,
} from "../../shared/tournament-blinds-types.ts";
import {
  requestControl as typedRequestControl,
  verifyControl as typedVerifyControl,
} from "../../shared/tournament-control.ts";
import type { SignedTournamentControl } from "../../shared/tournament-control-types.ts";
import type {
  DevelopmentPaymentPlan,
  DevelopmentPaymentResult,
  DevelopmentWalletState,
  RawDevelopmentPaymentPlan,
} from "../../cache/match/payment-types.ts";
import type {
  ScratchHistoryReads,
  ScratchHistoryWin,
  ScratchHistoryRawLog,
  ScratchHistoryStoredRow,
  ScratchHistoryQuery,
} from "../../game-server/src/games/ggl-core/history-types.ts";
import type {
  ScratchEngineTable,
  ScratchRequest,
  ScratchServiceResult,
  ScratchTicketService,
  DevelopmentScratchTicketsExports,
} from "../../game-server/src/games/ggl-core/engine-types.ts";
import * as legacyDevelopmentScratchTickets from "../../cache/game-server/scratch-tickets.ts";
import zjhWrappedGame from "../../game-server/src/games/zjh/index.ts";
import niuniuWrappedGame from "../../game-server/src/games/niuniu/index.ts";
import sssWrappedGame from "../../game-server/src/games/sss/index.ts";
import blackjackWrappedGame from "../../game-server/src/games/blackjack/index.ts";
import sgayWrappedGame from "../../game-server/src/games/sgay/index.ts";
import mahjongWrappedGame from "../../game-server/src/games/mahjong/index.ts";
import * as tournamentBlindFacade from "../../game-server/src/core/tournament-blinds.ts";
import type {
  RoundSeatPayout,
  PartialSeatPayout,
  SeatAdmissionTable,
} from "../../game-server/src/core/seat-admission-types.ts";
import type {
  SeatFundingContext,
  SeatFundingMember,
  SeatCarryPanel,
} from "../../game-server/src/core/seat-funding-types.ts";
import type {
  SeatDepartureContext,
  SeatDepartureHand,
} from "../../game-server/src/core/seat-departure-types.ts";
import type {
  SeatProtocolContext,
  SeatRoomInfo,
  SeatRoomExtras,
} from "../../game-server/src/core/seat-protocol-types.ts";
import type { SeatTickTable } from "../../game-server/src/core/seat-tick-types.ts";
import type { GameTask } from "../../game-server/src/core/game-types.ts";
import * as sharedRoomRobots from "../../game-server/src/core/robot.ts";
import type {
  SeatRoomRow,
  SeatCreatedTable,
  SeatTableExtras,
} from "../../game-server/src/core/seat-config-types.ts";
import { SeatGame as TypedSeatGame } from "../../game-server/src/core/SeatGame.ts";
import type {
  HundredRobotProfile,
  HundredRobotOptions,
  HundredRobotTable,
} from "../../game-server/src/core/robot-types.ts";

test("typed configuration rejects invalid production mode and instance identity at compile time", () => {
  const config: ServiceConfig = { env: "prod", wallet: { mode: "online" } };
  // @ts-expect-error A misspelled environment must fail type checking.
  const invalid: ServiceConfig = { env: "production" };
  // @ts-expect-error An instance slot must be numeric.
  const node: GameServerNode = { id: "one", slot: "0", address: "one:11041" };
  assert.equal(config.env, "prod");
  void invalid;
  void node;
});

test("game and RPC contracts reject invalid identities and require narrowing frame payloads", () => {
  const checkContracts = (context: GameContext, io: TableIO): void => {
    // @ts-expect-error A game room identity is numeric.
    context.table.roomId = "room-one";
    // @ts-expect-error Sending to a user requires a numeric identity.
    io.sendUser("player-one", 100, {});
    // @ts-expect-error Carry-in actions contain numeric amounts after decoding.
    context.body = { carryIn: "100" };
    // @ts-expect-error An authenticated RPC profile requires a numeric identity.
    const profile: LoginProfile = { userId: "one" };
    void profile;
  };
  void checkContracts;
  const frame = decodeFrame(encodeFrame(100, { point: 7 }));
  assert.ok(frame);
  const unsafeRead = (): void => {
    // @ts-expect-error A JSON payload can also be null, a primitive or an array.
    const point: number = frame.payload.point;
    void point;
  };
  void unsafeRead;
  assert.ok(isWireObject(frame.payload));
  assert.equal(frame.payload.point, 7);
});

test("typed hot modules preserve old exports, strip type-only imports and reject unsupported runtime type syntax", async () => {
  const root = fs.mkdtempSync(
    fileURLToPath(new URL("../../cache/hot-typescript-", import.meta.url)),
  );
  const file = path.join(root, "entry.ts"),
    url = pathToFileURL(file).href;
  try {
    const resolver = createHotResolver({
        directories: [root],
        residentFiles: [],
        mode: () => "test",
      }),
      loader = createCollectibleEntryLoader({ entries: [file], resolver });
    const source = (revision: number) =>
      `import type {Absent} from './not-a-runtime-module.ts';interface Item {value:number} export class Holder {declare marker:string; constructor(value:number){this.value=value} value:number} export const item:Item={value:${revision}};export const read=():number=>item.value;`;
    fs.writeFileSync(file, source(1));
    const first = await loader.load(
      resolver.resolve(url + "?v=first", {}, (value) => ({ url: value })).url,
    );
    fs.writeFileSync(file, source(2));
    const second = await loader.load(
      resolver.resolve(url + "?v=second", {}, (value) => ({ url: value })).url,
    );
    assert.equal(first.read(), 1);
    assert.equal(second.read(), 2);
    assert.equal(new second.Holder(5).value, 5);
    const compiled = compileCjs(source(3), file, { root, files: new Set([file]) });
    assert.ok(!compiled.includes("Absent"));
    assert.ok(!compiled.includes("interface Item"));
    fs.writeFileSync(file, "enum RuntimeValue {One} export const value=RuntimeValue.One;");
    await assert.rejects(
      loader.load(resolver.resolve(url + "?v=bad", {}, (value) => ({ url: value })).url),
    );
    assert.equal(second.read(), 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("typed hot rule imports preserve card and result contracts", async () => {
  const cards = await typedGameRel<typeof import("../../game-server/src/games/holdem/cards.ts")>(
    import.meta.url,
    "../../game-server/src/games/holdem/cards.ts",
    "typed-rules",
  );
  const verifyRejectedInputs = (): void => {
    // @ts-expect-error A card identifier is numeric.
    cards.evaluate7(["ACE"]);
    const rank: PokerRank = {
      cardTypeId: 1,
      name: "HIGH",
      // @ts-expect-error A rank key contains numeric values.
      key: ["ACE"],
      best5: [],
      pokerEnumList: [],
    };
    const niu: NiuRules = {
      playMode: 7,
      // @ts-expect-error Optional Niu special codes contain numeric IDs.
      specialCode: ["all"],
      specialQiLaiCode: [],
      doubleRule: 1,
    };
    // @ts-expect-error Unknown Mahjong families cannot enter the hand evaluator.
    const family: MahjongFamily = "unknown";
    void rank;
    void niu;
    void family;
  };
  void verifyRejectedInputs;
  assert.equal(cards.evaluate7([0, 9, 10, 11, 12, 13, 14])?.name, "ROYAL_FLUSH");
});

test("Sgay engine state and history contracts reject invalid fields at compile time", () => {
  const verify = (table: SgayTable, player: SgayPlayer): void => {
    if (table.hand) {
      // @ts-expect-error The engine has three explicit live-hand phases.
      table.hand.stage = "unknown-stage";
      // @ts-expect-error The table state has no arbitrary extension index signature.
      table.hand.players[0].unknownStack = 100;
    }
    // @ts-expect-error A committed wager is numeric; null means not yet wagered.
    player.bet = "500";
    // @ts-expect-error Mutable member balances contain integer score units.
    player.member.point = "500";
  };
  void verify;
  const history: SgayHistoryAdapter = sgayDevelopmentHistory;
  assert.equal(typeof history.record, "function");
});

test("Niuniu engine state and automatic strategy contracts reject invalid fields", () => {
  const verify = (table: NiuniuTable, player: NiuniuPlayer, policy: NiuniuAutoRequest): void => {
    if (table.hand) {
      // @ts-expect-error The live hand only uses grab/banker/bet/show phases.
      table.hand.stage = "settled";
      // @ts-expect-error Banker identity is numeric.
      table.hand.bankerUid = "banker";
    }
    // @ts-expect-error A pending grab is null, a completed grab is numeric.
    player.grab = "four";
    // @ts-expect-error The player has no arbitrary extension index.
    player.unknownBalance = 100;
    // @ts-expect-error Validated automatic strategies use numeric multiples.
    policy.specialMultiple = "five";
  };
  void verify;
  const history: NiuniuHistoryAdapter = niuniuDevelopmentHistory;
  assert.equal(typeof history.query, "function");
});

test("Zjh resident state, comparison pause and contribution contracts reject invalid fields", () => {
  const verify = (table: ZjhTable, player: ZjhPlayer): void => {
    if (table.hand) {
      // @ts-expect-error Comparison pauses retain a numeric participant identity.
      table.hand.comparisonPause = { fromUid: "one", until: Date.now() };
      // @ts-expect-error Action tracking contains player IDs, not labels.
      table.hand.acted = new Set(["one"]);
    }
    // @ts-expect-error Selected public cards use numeric physical card IDs.
    player.selectedShow = ["ACE"];
    // @ts-expect-error A live participant has no arbitrary extension index.
    player.unknownStack = 100;
    // @ts-expect-error Pot layers use numeric score contributions.
    buildPots([{ totalBet: "100" }]);
  };
  void verify;
  const history: ZjhHistoryAdapter = zjhDevelopmentHistory;
  assert.equal(typeof history.historyDetail, "function");
});

test("Sss arrangement, comparison and replay contracts reject invalid state", () => {
  const verify = (table: SssTable, player: SssPlayer, comparison: SssComparison): void => {
    if (table.hand) {
      // @ts-expect-error Arrangement deadlines use epoch milliseconds.
      table.hand.deadline = "tomorrow";
    }
    // @ts-expect-error Accepted front piles contain numeric physical card IDs.
    player.front = ["JOKER"];
    // @ts-expect-error Extension counts are numeric, not protocol strings.
    player.extensionsLeft = "two";
    // @ts-expect-error Scores cannot escape into an arbitrary untyped object.
    comparison.scoreMap[1] = "100";
    // @ts-expect-error Engine state has no legacy any extension index.
    player.unknownWater = 10;
  };
  void verify;
  const history: SssHistoryAdapter = sssDevelopmentHistory;
  assert.equal(typeof history.record, "function");
});

test("Blackjack split, insurance, phase and replay contracts reject invalid state", () => {
  const verify = (table: BlackjackTable, hand: BlackjackBetHand): void => {
    if (table.hand) {
      // @ts-expect-error Native round states are limited to 0 through 9.
      table.hand.state = 99;
      // @ts-expect-error Insurance liabilities use numeric score units.
      table.hand.players[0].insuranceAmount = "100";
      // @ts-expect-error Split-hand selection uses a numeric index.
      table.hand.players[0].currentHandIndex = "second";
    }
    // @ts-expect-error Additional bets cannot use unvalidated string amounts.
    hand.betAmount = "100";
    // @ts-expect-error Hand state has no arbitrary any extension index.
    hand.unknownPayout = 500;
  };
  void verify;
  const history: BlackjackHistoryAdapter = blackjackDevelopmentHistory;
  const display: BlackjackCasinoDisplay = blackjackCasino;
  assert.equal(typeof history.query, "function");
  assert.equal(display.displaySeat(3), 5);
});

test("casino funding, banker and refund contracts reject invalid financial state", () => {
  const verify = (
    entry: CasinoBankerEntry,
    refund: CasinoRefund,
    state: CasinoBankerState,
  ): void => {
    // @ts-expect-error Only the ordinary and special banker areas exist.
    entry.bankerType = 3;
    // @ts-expect-error Banker collateral is a numeric score amount.
    entry.amount = "20000";
    // @ts-expect-error A refund records confirmation as a boolean.
    refund.credited = "yes";
    // @ts-expect-error Refund purpose is one of down/reduce/seat.
    refund.purpose = "replay";
    // @ts-expect-error Resident funding tasks are promises, not request IDs.
    state.task = "task-one";
  };
  void verify;
  // This checks the facade's existing exports, not its internal strictness.
  const facade: CasinoWalletFacade = sharedWalletFacade;
  assert.equal(typeof facade.walletOf, "function");
});

test("wallet account, carry and mixed receipt result contracts reject untyped use", () => {
  const verify = (session: WalletSession, carry: CarryRecord, snapshot: RollbackSnapshot): void => {
    // @ts-expect-error Wallet balances contain numeric score units.
    session.wallet = "1000";
    // @ts-expect-error A carry expiry is an absolute numeric timestamp.
    carry.expiresAt = "tomorrow";
    // @ts-expect-error Snapshot cleanup is a callable operation.
    snapshot.discard = true;
    const receipt = walletOperation({}, session, 100, "debit", { key: "one" }, () => ({
      ok: true,
      balance: 100,
    }));
    // @ts-expect-error A duplicate may replay a pending asynchronous receipt.
    const directBalance: number = receipt.balance;
    // @ts-expect-error WalletSession has no arbitrary legacy any index.
    session.unknownBalance = 100;
    void directBalance;
  };
  void verify;
  assert.equal(typeof walletOperation, "function");
});

test("RPC and online wallet contracts preserve balance and asynchronous result boundaries", () => {
  const verify = (
    common: DevelopmentWalletCommon,
    wallet: RpcWallet,
    session: WalletSession,
  ): void => {
    // @ts-expect-error A development money RPC must return a numeric balance.
    common.credit = () => ({ ok: true, balance: "1000" });
    const result = wallet.credit(session, 100);
    // @ts-expect-error A facade result may replay an asynchronous receipt.
    const confirmed: boolean = result.ok;
    const ownership = wallet.assertCashEntry(session, {});
    if (ownership) {
      // @ts-expect-error Authoritative credentials do not expose a local owner session.
      const localOwner: WalletSession = ownership.session;
      void localOwner;
    }
    void confirmed;
  };
  void verify;
  const online: CoreWallet = new OnlineWallet();
  assert.equal(online.mode, "online");
});

test("round finance RPC, wager and resident state contracts reject invalid commands", () => {
  const verify = (rpc: FinanceRpc, state: RoundState, carry: FinanceCarry): void => {
    // @ts-expect-error Financial method names must match the protocol exactly.
    void rpc.finance("getRoundState", { roundId: "one" }, 7);
    // @ts-expect-error Numeric score units are required before serialization.
    const bet: FinanceBet = { amount: "100" };
    state.reservation = {
      id: "one",
      // @ts-expect-error A reservation owns a numeric seconds deadline.
      expiresAt: "tomorrow",
      outcomeHash: "hash",
      signature: "signature",
    };
    // @ts-expect-error Carry revision is a numeric authority revision.
    carry.revision = "one";
    // @ts-expect-error Queue state has no arbitrary legacy any extension.
    state.unknownAccount = 100;
    void bet;
  };
  void verify;
  assert.equal(typeof walletOperation, "function");
});

test("authoritative accounts, transactions and generic execution reject invalid state", () => {
  const verify = (
    wallet: ReturnType<typeof createAuthoritativeWallet>,
    runtime: AuthorityRuntime,
    account: CachedCashAccount,
    transaction: CashTransaction,
  ): void => {
    // The real implementation must satisfy the public RPC wallet contract.
    const facade: RpcWallet = wallet;
    // @ts-expect-error Confirmed account balances are numeric score amounts.
    account.balance = "1000";
    // @ts-expect-error Cash steps use the existing finite operation vocabulary.
    const step: CashStep = { id: "one", account: 1, kind: "replay", amount: 100 };
    // @ts-expect-error A staged account must have an identity, revision and carry state.
    transaction.accounts.set("one", { balance: 1000 });
    const result: Promise<number> = wallet.run(() => 42, runtime);
    // @ts-expect-error Managed execution preserves the action's result type.
    const incorrect: Promise<string> = wallet.run(() => 42, runtime);
    // @ts-expect-error Transaction state has no arbitrary legacy any extension.
    transaction.unknownSteps = [];
    void facade;
    void step;
    void result;
    void incorrect;
  };
  void verify;
  assert.equal(typeof walletOperation, "function");
});

test("wallet entry exposes checked outcomes and provider capabilities without an any index", () => {
  const verify = (session: WalletSession, wallet: ResolvedWallet): void => {
    const outcome = sharedWalletFacade.debit(session, 100, { wallet });
    // @ts-expect-error Money entry results can be pending or absent, not a direct confirmation.
    const confirmed: boolean = outcome.ok;
    // @ts-expect-error Resolved providers have no arbitrary extension index.
    const arbitrary: number = wallet.unknownProviderBalance;
    // @ts-expect-error Creation dependencies expect a RPC common owner object.
    sharedWalletFacade.createWallet({}, { rpc: { common: 100 } });
    void confirmed;
    void arbitrary;
  };
  void verify;
  const development: DevelopmentWalletModule = { LocalWallet, sessionOnlyWallet };
  assert.equal(typeof development.LocalWallet, "function");
});

test("resident room clocks, ranking and refund progress reject invalid state", () => {
  const verify = (room: RoomLifecycle, stats: RoomStats, closure: RoomClosure): void => {
    // @ts-expect-error Lifetime clocks use numeric epoch milliseconds.
    room.expiresAt = "tomorrow";
    // @ts-expect-error A ranking score is a numeric amount.
    stats.players.get(7)!.winLostScore = "100";
    // @ts-expect-error Refund confirmations use booleans.
    closure.payouts.get(7)!.credited = "yes";
    // @ts-expect-error Room lifecycle has no arbitrary legacy extension index.
    room.unknownClock = 100;
  };
  void verify;
  assert.equal(typeof sharedWalletFacade.walletOf, "function");
});

test("proof state distinguishes resident sets, stored arrays and deferred delivery callbacks", () => {
  const verify = (
    proof: FairProof,
    stored: StoredFairProof,
    persistence: FairPersistence,
  ): void => {
    // @ts-expect-error Resident visibility is a numeric Set, not a JSON array.
    proof.viewers.push(7);
    // @ts-expect-error Persisted visibility uses arrays, not resident Sets.
    stored.viewers = new Set([7]);
    // @ts-expect-error Queued messages are callable deliveries, not message IDs.
    persistence.messages.push(100);
    // @ts-expect-error The proof has no arbitrary extension index.
    proof.unknownPrivateKey = "secret";
  };
  void verify;
  assert.equal(typeof sharedPanel.parseList, "function");
});

test("panel snapshots and native display rows expose checked fields through the shared adapter", () => {
  const verify = (hand: RoomPanelHand, row: NativePanelRow): void => {
    // @ts-expect-error A settled player's score is a numeric amount.
    hand.players[0].score = "100";
    // @ts-expect-error The native client's serialized player list is a string.
    row.firstGameList = [];
    // @ts-expect-error Private or wallet state cannot be added to the room snapshot.
    hand.walletAmount = 100;
  };
  void verify;
  const adapter: Pick<typeof sharedPanel, "parseList" | "publicPlayerHand"> = sharedPanel;
  assert.equal(typeof adapter.publicPlayerHand, "function");
});

test("shared panel statistics preserve unavailable metrics and exclude private persistence fields", () => {
  const verify = (
    stats: PanelStatistics,
    row: PanelStatisticsRecord,
    persisted: PersistedPanelRecord,
  ): void => {
    // @ts-expect-error A missing behavior counter remains unavailable, not a numeric zero.
    const hands: number = stats.totalHands;
    // @ts-expect-error Settled cash totals use numeric amounts.
    row.net = "100";
    // @ts-expect-error Persistence DTOs do not expose original private hand details.
    void persisted.detail;
    const parsed = sharedPanel.parseList('[{"score":100}]');
    // @ts-expect-error Parsing a JSON list does not validate its element fields.
    void parsed[0].score;
    void hands;
  };
  void verify;
  assert.equal(typeof sharedPanel.playerPanelStatistics, "function");
});

test("viewer note projections widen replaced names and preserve unrelated protocol fields", () => {
  const notes = new Map<number, PlayerNote>([[7, { remarkName: "viewer name" }]]);
  const projected = sharedPanel.projectPlayerNotes(
    { uid: 7, userName: "original" as const, state: 2 },
    notes,
  );
  const state: number = projected.state;
  // @ts-expect-error Projection may replace the original literal name.
  const oldName: "original" = projected.userName;
  assert.equal(projected.userName, "viewer name");
  assert.equal(state, 2);
  void oldName;
});

test("panel service RPC outcomes, viewer notes and resident room state retain their actual types", () => {
  const verify = async (
    session: PanelSession,
    table: PanelServiceTable,
    gateway: PanelGateway,
    scope: PanelScope,
  ): Promise<void> => {
    const read = await gateway.playerPanel("read", scope);
    // @ts-expect-error Remote aggregate values require validation before arithmetic.
    const count: number = read.statistics!.totalHands;
    const quota = await gateway.playerPanel("quota", scope);
    // @ts-expect-error A quota reply contains a remaining count, not a note.
    void quota.remarkName;
    // @ts-expect-error A note cache cannot contain a numeric amount.
    session.playerPanelNotes?.set(7, 100);
    // @ts-expect-error The panel table has no arbitrary legacy extension index.
    table.unknownWallet = 100;
    // @ts-expect-error A saved note patch uses textual remarks.
    await gateway.playerPanel("noteSet", { ...scope, patch: { remarkName: 100 } });
    void count;
  };
  void verify;
  const development: MemoryPlayerNotesExports = developmentPlayerNotes;
  assert.equal(typeof development.createMemoryPlayerNotes, "function");
});

test("history contracts distinguish normalized filters, query containers and opaque record contents", () => {
  const verify = async (
    runtime: HistoryRuntime,
    normalized: NormalizedHistoryQuery,
    state: HistoryQueryState,
  ): Promise<void> => {
    // @ts-expect-error Normalized identities are numeric even when raw filters allow strings.
    normalized.userId = "42";
    // @ts-expect-error Only supported history kinds reach the cache key.
    normalized.kind = "arbitrary";
    // @ts-expect-error Pending state owns result promises, not serialized cache values.
    state.pending.set("one", "cached");
    const hands = await queryHistory(runtime, { kind: "hands", userId: 42 });
    // @ts-expect-error Container validation does not prove a record's score type.
    const score: number = hands.records[0].score;
    const funds = await queryHistory(runtime, { kind: "funds", userId: 42 });
    const logs: unknown[] = funds.logs;
    // @ts-expect-error Result metadata remains unknown until its owner validates it.
    const totalScore: number = funds.totalScore;
    void score;
    void logs;
    void totalScore;
  };
  void verify;
  assert.equal(typeof queryHistory, "function");
});

test("replay types distinguish legacy disclosure, interpreted client fields and serialized detail", () => {
  const verify = (
    stored: StoredReplayPlayer,
    client: ClientReplayPlayer,
    action: StoredReplayAction,
    detail: ReplayDetail,
  ): void => {
    stored.showCards = true;
    stored.showCards = [1, -1];
    // @ts-expect-error Client display holes always use an array, not the legacy boolean flag.
    client.showCards = true;
    // @ts-expect-error Client scores are numeric after conversion.
    client.score = "100";
    // @ts-expect-error Stored operation metadata requires interpretation before arithmetic.
    const state: number = action.gameState;
    // @ts-expect-error Detail player results remain serialized for the native client.
    detail.exploitsInfoMsgs[0].inningResults = [];
    // @ts-expect-error Extra stored fields stay opaque instead of inheriting any.
    const amount: number = stored.unknownWallet;
    void state;
    void amount;
  };
  void verify;
  assert.equal(typeof queryHistory, "function");
});

test("replay storage contracts distinguish list requests, detail requests and resident pending work", () => {
  const verify = async (
    runtime: ReplayReadRuntime,
    account: ReplayAccount,
    request: ReplayQueryRequest,
    state: ReplayReadState,
    table: ReplayCaptureTable,
  ): Promise<void> => {
    const list = await queryHoldemReplay(runtime, account, request);
    // @ts-expect-error A list request does not return the detail envelope.
    void list.exploitsInfoMsgs;
    const detail = await queryHoldemReplay(runtime, account, request, true);
    // @ts-expect-error A detail request does not return a playback list.
    void detail.playBackList;
    // @ts-expect-error Resident work stores result promises, not serialized records.
    state.pending.set("one", Promise.resolve("serialized"));
    // @ts-expect-error Accepted capture scores are numeric amounts.
    captureHoldemReplay(table, { board: [] }, [{ uid: 42, score: "100" }], 42);
  };
  void verify;
  assert.equal(typeof captureHoldemReplay, "function");
});

test("user-center projection types distinguish response kinds, checked scores and opaque legacy detail", () => {
  const verify = (
    record: UserCenterRecord,
    source: UserCenterSource,
    query: UserCenterQuery,
    match: UserCenterMatchRow,
  ): void => {
    // @ts-expect-error Settled net amounts are numeric score units.
    record.net = "100";
    const hands = projectUserCenter(source, { ...query, kind: "hands" });
    // @ts-expect-error Hand history uses totalInning, not the battle-list totalSize.
    void hands.totalSize;
    const funds = projectUserCenter(source, { ...query, kind: "funds" });
    // @ts-expect-error Fund history has logs, not a hand list.
    void funds.infoList;
    // @ts-expect-error Competition reward totals are numeric.
    match.rewardAmount = "200";
    // @ts-expect-error Extra legacy detail fields remain opaque.
    const amount: number = record.detail!.unknownWallet;
    void amount;
  };
  void verify;
  assert.equal(typeof projectUserCenter, "function");
});

test("hall center contracts require normalized filters and preserve resident projector task types", () => {
  const verify = async (
    filter: HallCenterFilter,
    gateway: HallCenterGateway,
    state: UserCenterProjectionState,
    reply: HallCenterProfileResponse,
  ): Promise<void> => {
    // @ts-expect-error Normalized page values are numeric.
    filter.page = "2";
    // @ts-expect-error A projector reload stores a promise, not a version string.
    state.loading = "revision";
    // @ts-expect-error Successful profile names are normalized strings.
    reply.data!.name = 100;
    const auth = await gateway.authenticate?.("token", 42);
    // @ts-expect-error The external account identity is unknown until checked.
    const uid: number = auth!.userId;
    void uid;
  };
  void verify;
  assert.equal(typeof projectUserCenter, "function");
});

test("report contracts preserve typed queues, numeric settlement and unconfirmed receipt fields", () => {
  const verify = async (
    state: UserCenterReportState,
    report: UserCenterReport,
    result: ReportResult,
    gateway: ReportGateway,
  ): Promise<void> => {
    // @ts-expect-error Resident outgoing work contains original reports, not IDs.
    state.outgoing.set("one", "record-id");
    // @ts-expect-error A write task represents completion, not the write receipt.
    state.writeTask = Promise.resolve({ durable: true });
    // @ts-expect-error Validated report balances are numeric amounts.
    report.balance = "100";
    // @ts-expect-error Settlement scores use numeric units before projection.
    result.score = "10";
    const receipt = await gateway.writeUserCenter?.([report]);
    // @ts-expect-error A provider receipt requires explicit confirmation checks.
    const durable: boolean = receipt!.durable;
    void durable;
  };
  void verify;
  assert.equal(typeof projectUserCenter, "function");
});

test("native history contracts retain numeric public identity and opaque game-specific settlement fields", () => {
  const verify = (
    row: NativeHistoryRow,
    player: NativeHistoryPlayer,
    records: NativeHistoryRecords,
    snapshot: NativeHistorySnapshot,
  ): void => {
    // @ts-expect-error Accepted snapshot player identities are numeric.
    player.uid = "42";
    // @ts-expect-error Native replay player rows remain arrays.
    row.firstGameList = "serialized";
    // @ts-expect-error Latest inning metadata is numeric.
    records.totalInning = "20";
    // @ts-expect-error An extra game field is not automatically a checked payout.
    const amount: number = player.unknownPayout;
    // @ts-expect-error Legacy snapshot ante metadata requires owner interpretation.
    const ante: number = snapshot.ante;
    void amount;
    void ante;
  };
  void verify;
  assert.equal(typeof projectUserCenter, "function");
});

test("legacy snapshot and detail contracts require narrowing stored metadata and preserve serialized envelopes", () => {
  const verify = (record: HistoryDetailIdentity, detail: NativeHistoryDetail): void => {
    const snapshot = nativeHistorySnapshot(record);
    if (snapshot) {
      // @ts-expect-error Extra old settlement fields are opaque until interpreted.
      const nestedCards: number[] = snapshot.row.firstGameList[0].unknownHand;
      void nestedCards;
    }
    // @ts-expect-error Native detail embeds serialized player results.
    detail.exploitsInfoMsgs[0].inningResults = [];
    // @ts-expect-error External account identities have not been normalized here.
    const userId: number = record.userId;
    void userId;
  };
  void verify;
  assert.equal(typeof nativeHistorySnapshot, "function");
});

test("development record adapters satisfy production contracts and expose absent legacy metadata", () => {
  const reports: LegacyReportExports = developmentLegacyReports;
  const panel: DevelopmentPanelExports = developmentPanelRecords;
  const verify = (legacy: LegacyUserCenterReport, row: PanelServiceRecord): void => {
    // @ts-expect-error A legacy query may omit currency.
    const report: UserCenterReport = legacy;
    // @ts-expect-error Old room histories may have no settlement timestamp.
    const dated: { endedAt: number } = row;
    // @ts-expect-error Local settled scores remain numeric.
    row.net = "100";
    void report;
    void dated;
  };
  void verify;
  assert.equal(typeof reports.legacyUserCenterRecords, "function");
  assert.equal(typeof panel.localPlayerPanelRecords, "function");
});

test("holdem state contracts constrain betting, physical cards and hand-owned sets without a legacy extension index", () => {
  const verify = (table: HoldemTable, player: HoldemPlayer, hand: HoldemHand): void => {
    // @ts-expect-error Street names use the existing betting phases.
    hand.street = "flop";
    // @ts-expect-error A settled contribution uses numeric score units.
    player.totalBet = "100";
    // @ts-expect-error Hole cards contain physical numeric card IDs.
    player.hole = ["ACE"];
    // @ts-expect-error Acting identities are numeric and live in a resident Set.
    hand.acted.add("42");
    // @ts-expect-error Concrete tables do not inherit an arbitrary any index.
    table.unknownBankroll = 100;
    // @ts-expect-error The current hand cannot be replaced with incomplete state.
    table.hand = { currentBet: 20 };
  };
  void verify;
  const history: HoldemHistoryAdapter = developmentHoldemHistory;
  assert.equal(typeof history.recordHand, "function");
});

test("holdem entry types retain concrete table state, tournament metadata and unvalidated message amounts", () => {
  const verify = (
    ctx: HoldemGameContext,
    tournament: HoldemTournamentView,
    message: HoldemMessage,
  ): void => {
    // @ts-expect-error The entry uses a concrete holdem table.
    ctx.table.unknownStack = 100;
    // @ts-expect-error Reentry usage is a numeric count.
    tournament.reentries?.set(42, "one");
    // @ts-expect-error Accepted blind plans contain numeric score units.
    tournament.config.levels[0].max = "200";
    // @ts-expect-error Raw message amounts require the engine's existing checks.
    const wager: number = message.operationData;
    void wager;
  };
  void verify;
  // This verifies the facade's exports, not the internal match orchestrator.
  const blinds: HoldemBlindExports = tournamentBlindFacade;
  assert.equal(typeof blinds.blindAt, "function");
});

test("seat cash-out contracts constrain confirmation progress, original member balances and resident tasks", () => {
  const verify = (
    round: RoundSeatPayout,
    partial: PartialSeatPayout,
    table: SeatAdmissionTable,
  ): void => {
    // @ts-expect-error Credit confirmation is a boolean, not a transport message.
    round.credited = "confirmed";
    // @ts-expect-error A partial payout retains numeric score units.
    partial.amount = "100";
    // @ts-expect-error A resident task represents completion, not a wallet balance.
    table.admissionTask = Promise.resolve(100);
    // @ts-expect-error Original seated balances are numeric amounts.
    round.member.point = "100";
    // @ts-expect-error Admission state does not inherit arbitrary legacy extensions.
    table.unknownCredit = 100;
  };
  void verify;
  assert.equal(typeof projectUserCenter, "function");
});

test("seat funding contracts distinguish raw requests from authenticated players and numeric balances", () => {
  const verify = (
    ctx: SeatFundingContext,
    member: SeatFundingMember,
    panel: SeatCarryPanel,
  ): void => {
    // @ts-expect-error Client values must pass the existing amount validation.
    const amount: number = ctx.body?.carryIn;
    // @ts-expect-error A seat deadline is a numeric timestamp.
    member.carryDeadline = "later";
    // @ts-expect-error A carry panel exposes numeric score units.
    panel.carryBalance = "100";
    // @ts-expect-error Seating requires an authenticated numeric player ID.
    ctx.session.userId = "42";
    // @ts-expect-error Concrete funding tables do not inherit arbitrary extensions.
    ctx.table.unknownBankroll = 100;
    void amount;
  };
  void verify;
});

test("seat departure contracts constrain raw carry-out requests and the hand-owned settlement responsibility", () => {
  const verify = (ctx: SeatDepartureContext, hand: SeatDepartureHand): void => {
    // @ts-expect-error Raw carry-out values must pass the existing integer checks.
    const amount: number = ctx.body?.carryOutAmount;
    // @ts-expect-error A settlement flag is boolean.
    hand.settled = "yes";
    // @ts-expect-error Nested participants retain numeric seat identities.
    hand.players?.push({ member: { uid: "42" } });
    // @ts-expect-error A departing player's saved balance remains numeric.
    ctx.table.members[0].departureSession = { userId: 42, wallet: "100" };
    // @ts-expect-error Departure state does not inherit arbitrary legacy fields.
    ctx.table.unknownRefund = 100;
    void amount;
  };
  void verify;
});

test("seat protocol contracts retain raw message fields, numeric public seats and unknown snapshot payloads", () => {
  const verify = (ctx: SeatProtocolContext, info: SeatRoomInfo): void => {
    // @ts-expect-error A decoded request still needs per-action validation.
    const amount: number = ctx.body?.carryIn;
    // @ts-expect-error Shared room balances remain numeric.
    info.memberList[0].point = "100";
    // @ts-expect-error Public room DTOs do not expose raw private cards.
    info.memberList[0].hole = [1, 2];
    // @ts-expect-error Game additions cannot redefine numeric shared fields as strings.
    const extras: SeatRoomExtras = { roomId: "700000" };
    ctx.io.send?.(ctx.session.ws, 3260, { cards: [] });
    const send: NonNullable<typeof ctx.io.send> = (_socket, _id, payload) => {
      // @ts-expect-error Connection callbacks cannot assume an unchecked payload shape.
      const cards: number[] = payload.cards;
      void cards;
    };
    void amount;
    void extras;
    void send;
  };
  void verify;
});

test("seat tick contracts preserve boolean engine results, typed tournament clocks and original robot profiles", () => {
  const verify = (table: SeatTickTable): void => {
    // @ts-expect-error Rest boundaries use a numeric level index.
    table.mtt!.clock = { waitingIndex: "one" };
    // @ts-expect-error The next game start is a numeric timestamp.
    table.startAt = "later";
    // @ts-expect-error Resident robot profiles retain a numeric bankroll.
    table.robotTraffic!.profiles.get(42)!.session.wallet = "100";
    // @ts-expect-error A tick result is not a textual engine status.
    const task: GameTask = "started";
    const synchronous: GameTask = true;
    void task;
    void synchronous;
  };
  void verify;
  assert.equal(typeof sharedRoomRobots.tickRoom, "function");
});

test("seat creation contracts distinguish raw room input, concrete defaults and typed constructor settings", () => {
  const verify = (row: SeatRoomRow, table: SeatCreatedTable): void => {
    // @ts-expect-error The original configuration minimum still needs conversion.
    const amount: number = row.carry_min;
    // @ts-expect-error Shared capacity settings use numeric counts.
    new TypedSeatGame({ id: "demo", kind: "normal", roomTypes: [19], maxPeople: "seven" });
    // @ts-expect-error Game additions cannot redefine the shared balance as text.
    const extras: SeatTableExtras = { carryMin: "100" };
    // @ts-expect-error Created room state does not inherit arbitrary any extensions.
    table.unknownWallet = 100;
    // @ts-expect-error Room creation retains numeric countdown timestamps.
    table.startAt = "later";
    void amount;
    void extras;
  };
  void verify;
});

test("shared robot contracts constrain resident profiles, raw configuration and simulated-wallet substitution", () => {
  const verify = (
    profile: HundredRobotProfile,
    options: HundredRobotOptions,
    table: HundredRobotTable,
  ): void => {
    // @ts-expect-error Simulated bankrolls retain numeric balances.
    profile.session.wallet = "100";
    // @ts-expect-error A betting budget is a numeric score amount.
    options.maxBet = "1000";
    // @ts-expect-error Raw behavior configuration has not been interpreted yet.
    const count: number = table.cfg?.robot_behavior;
    const human = sharedRoomRobots.hundredWalletContext(
      { wallet: { remote: true } },
      { bot: false },
    );
    const remote: boolean = human.wallet.remote;
    const bot = sharedRoomRobots.hundredWalletContext({ wallet: { remote: true } }, { bot: true });
    // @ts-expect-error A simulated wallet replaces the human provider in this view.
    bot.wallet.remote;
    void count;
    void remote;
  };
  void verify;
});

test("holdem inherited methods preserve the concrete creation and room response types instead of a dynamic base", () => {
  const verify = (game: TypedHoldemGame): void => {
    const table: HoldemEntryTable = game.createTable(700000, 19, { carry_min: 500 });
    const info: HoldemRoomInfo = game.roomInfo(table);
    // @ts-expect-error Creation preserves the concrete table without an any index.
    table.unknownWallet = 100;
    // @ts-expect-error The entry retains numeric holdem room parameters.
    info.dzpk.bigBlind = "20";
    // @ts-expect-error Inherited hooks require their actual IO context.
    game.onSitDown({ table, session: { userId: 42 }, send() {}, io: { broadcast() {} } });
    // @ts-expect-error Inherited expiry results are not arbitrary dynamic values.
    const expired: string = game.expirePendingCarry({
      table,
      io: { broadcast() {}, send() {}, sendUser() {}, forEachPlayer() {} },
    });
    void expired;
  };
  void verify;
});

test("generic seat inheritance preserves independent zjh tables and rejects another game context", () => {
  const verify = (game: TypedZjhGame, holdem: HoldemGameContext): void => {
    const table: ZjhCreatedTable = game.createTable(700000, 25, { ante: 10 });
    const info: ZjhRoomInfo = game.roomInfo(table);
    // @ts-expect-error The entry retains a concrete table without an any index.
    table.unknownWallet = 100;
    // @ts-expect-error Public zjh parameters retain numeric score values.
    info.ctjh.ante = "10";
    // @ts-expect-error Inherited hooks carry the zjh table through the base.
    game.onSitDown(holdem);
    // @ts-expect-error The shared initialized start clock is numeric.
    table.startAt = "later";
  };
  void verify;
});

test("niuniu inherited hooks retain concrete rooms, banker rules and typed request contexts", () => {
  const verify = (game: TypedNiuniuGame, holdem: HoldemGameContext): void => {
    const table: NiuniuCreatedTable = game.createTable(700000, 24, { ante: 10 });
    const info: NiuniuRoomInfo = game.roomInfo(table);
    // @ts-expect-error A concrete niuniu table has no arbitrary any extension.
    table.unknownBanker = 42;
    // @ts-expect-error Public banker rules keep numeric score units.
    info.qznn.ante = "10";
    // @ts-expect-error Inherited seat hooks require the niuniu table context.
    game.onStandUp(holdem);
    // @ts-expect-error Shared room clocks remain numeric.
    table.startAt = "later";
  };
  void verify;
});

test("sgay inheritance retains concrete creation, projected room parameters and typed table hooks", () => {
  const verify = (game: TypedSgayGame, holdem: HoldemGameContext): void => {
    const table: SgayCreatedTable = game.createTable(700000, 32, { ante: 500 });
    const info: SgayEntryRoomInfo = game.roomInfo(table);
    // @ts-expect-error Concrete sgay state has no arbitrary any index.
    table.unknownPot = 100;
    // @ts-expect-error Public sgay parameters retain numeric amounts.
    info.sgya.ante = "500";
    // @ts-expect-error Inherited hooks keep their sgay table context.
    game.onCarryScore(holdem);
    // @ts-expect-error Shared initialization keeps a numeric deadline.
    table.startAt = "later";
  };
  void verify;
});

test("sss inherited hooks retain arrangement state, room rules and concrete creation types", () => {
  const verify = (game: TypedSssGame, holdem: HoldemGameContext): void => {
    const table: SssCreatedTable = game.createTable(700000, 27, { ante: 10 });
    const info: SssRoomInfo = game.roomInfo(table);
    // @ts-expect-error Concrete sss state has no arbitrary any index.
    table.unknownPile = [];
    // @ts-expect-error Public room rules keep numeric arrange durations.
    info.sss.arrangeTime = "90";
    // @ts-expect-error Inherited hooks retain the sss table context.
    game.onCarryIn(holdem);
    // @ts-expect-error Submitted pile values are numeric cards.
    table.hand!.players[0].front = ["ace"];
  };
  void verify;
});

test("blackjack inherited methods preserve concrete room, public seat and asynchronous cleanup contracts", () => {
  const verify = (game: TypedBlackjackGame, holdem: HoldemGameContext): void => {
    const table: BlackjackCreatedTable = game.createTable(700000, 31, { ante: 100 });
    const info: BlackjackEntryRoomInfo = game.roomInfo(table);
    // @ts-expect-error Concrete blackjack rooms have no arbitrary any extension.
    table.unknownInsurance = 100;
    // @ts-expect-error Blackjack response rules keep numeric wager values.
    info.bj21.ante = "100";
    // @ts-expect-error Inherited hooks carry the blackjack table context.
    game.onCarryIn(holdem);
    const result = game.publicMember({ uid: 42, pos: 0, point: 100 });
    const name: string = result.userInfo.name;
    // @ts-expect-error Confirmed cleanup is a completion task, not a balance result.
    const cleanup: Promise<number> = game.afterRound({
      table,
      io: { broadcast() {}, send() {}, sendUser() {}, forEachPlayer() {} },
    })!;
    void name;
    void cleanup;
  };
  void verify;
});

test("mahjong entry contracts retain concrete walls, raw actions and family-specific room parameters", () => {
  const verify = (
    game: TypedMahjongGame,
    holdem: HoldemGameContext,
    message: MahjongMessage,
  ): void => {
    const table: MahjongCreatedTable = game.createTable(700000, 26, {
      room_type: 26,
      play_mode: 1,
    });
    const info: MahjongRoomInfo = game.roomInfo(table);
    // @ts-expect-error Entry tables do not inherit an arbitrary any index.
    table.unknownWall = [];
    // @ts-expect-error Raw message values require the existing engine validation.
    const tile: number = message.card;
    // @ts-expect-error Physical wall tiles retain numeric values.
    table.hand!.deck.push("one");
    // @ts-expect-error Family-specific response rules keep numeric durations.
    info.jsmj!.opTime = "10";
    // @ts-expect-error Inherited hooks retain their concrete Mahjong table.
    game.onSitDown(holdem);
    void tile;
  };
  void verify;
  assert.equal(typeof legacyMahjongEngine.action, "function");
});

test("mahjong engine contracts constrain response progress, tile ownership and remaining strategy/history boundaries", () => {
  const verify = (hand: MahjongHand, player: MahjongPlayer): void => {
    // @ts-expect-error Response IDs preserve numeric operation codes.
    hand.responses["42"] = { type: "hu" };
    // @ts-expect-error Physical tile indices remain numeric.
    player.indices.push("0");
    // @ts-expect-error Internal group state is not an arbitrary extension.
    player.groupCards.push({ type: 4, card: 1, cards: [1, 1, 1, 1], unknownMoney: 100 });
    // @ts-expect-error A wall visibility set cannot store a face string.
    hand.publicIndices.add("bamboo");
  };
  void verify;
  // The dev adapter satisfies the production caller contract while remaining
  // loaded only from the original dev branch.
  const history: MahjongHistoryExports = developmentMahjongHistory;
  assert.equal(typeof mahjongStrategy.chooseAction, "function");
  assert.equal(typeof history.record, "function");
});

test("mahjong strategy and development history implementations retain typed decisions and saved records", () => {
  const verify = (input: MahjongRobotInput, row: MahjongHistoryRow): void => {
    const choice: MahjongOption = mahjongStrategy.chooseAction(input);
    const strength: number = mahjongStrategy.shapeValue(input.cards, input.family);
    // @ts-expect-error The decision cache/input cannot hold textual tile faces.
    input.cards.push("bamboo");
    // @ts-expect-error Stored history authorizations are numeric identities.
    row.viewers.push("42");
    // @ts-expect-error Saved history rules retain numeric stakes.
    row.rules.diFen = "10";
    // @ts-expect-error Concrete record events do not accept arbitrary state.
    row.events[0].unknownBalance = 100;
    void choice;
    void strength;
  };
  void verify;
});

test("catalog and seat wrappers retain known instance types and a typed numeric routing map", () => {
  const verify = (catalog: GameCatalog, entry: CatalogEntry): void => {
    // @ts-expect-error Room type keys are numeric after the existing conversion.
    catalog.byRoomType.set("25", entry);
    // @ts-expect-error A catalog entry no longer accepts arbitrary lifecycle fields.
    entry.unknownPayout = 100;
    // @ts-expect-error Catalog lookup returns an instance or null, never a string.
    const text: string = typedCatalogGameOf(catalog, "25");
    if (entry.kind === "hundred") {
      const min: number = entry.betOptions({}).minBet;
      void min;
    } else {
      // @ts-expect-error Hundred betting requires the family to be narrowed.
      entry.placeBet;
    }
    // @ts-expect-error A wrapper exposes the real concrete table, without an any index.
    niuniuWrappedGame.createTable(700000, 24, {}).unknownWallet = 100;
    // @ts-expect-error Wrapped zjh returns numeric public game parameters.
    zjhWrappedGame.roomInfo(zjhWrappedGame.createTable(700000, 25, {})).ctjh.ante = "10";
    // @ts-expect-error Wrapped sss retains its numeric shared deadline.
    sssWrappedGame.createTable(700000, 27, {}).startAt = "later";
    // @ts-expect-error Wrapped blackjack exposes numeric account display fields.
    blackjackWrappedGame.createTable(700000, 31, {}).carryMin = "500";
    // @ts-expect-error Wrapped sgay retains numeric bets.
    sgayWrappedGame.createTable(700000, 32, {}).hand!.players[0].bet = "100";
    // @ts-expect-error Wrapped mahjong retains the numeric physical wall.
    mahjongWrappedGame.createTable(700000, 26, { room_type: 26 }).hand!.deck.push("tile");
    void text;
  };
  void verify;
});

test("shared hundred contracts constrain wagers, phase clocks and original resident cycle tasks", () => {
  const verify = (table: HundredTable, config: HundredSettings): void => {
    // @ts-expect-error Wager owners are numeric player identities.
    table.playerBets.set("42", []);
    // @ts-expect-error Accepted wagers retain numeric score amounts.
    table.playerBets.set(42, [{ areaId: 1, total: "100" }]);
    // @ts-expect-error A pending cycle represents completion, not a balance.
    table.hundredCycleTask = Promise.resolve(100);
    // @ts-expect-error Configured phase durations are numeric seconds.
    config.timedPhases = [{ state: 2, cycle: 0, seconds: "25" }];
    // @ts-expect-error Internal table state has no arbitrary any index.
    table.unknownReservation = 100;
  };
  void verify;
  assert.equal(typeof hundredFinanceHelper.wagerFinance, "function");
});

test("card-shoe entry contracts constrain shoe cards, quoted prices and unvalidated request fields", () => {
  const verify = (
    game: TypedCardShoeGame,
    table: CardShoeCreatedTable,
    body: CardShoeRequest,
    detail: NonNullable<Awaited<ReturnType<CardShoeHistory["detail"]>>>,
  ): void => {
    // @ts-expect-error Physical cards remain numeric faces.
    table.deck.push("ace");
    // @ts-expect-error Published odds use numeric hundredths.
    table.totalBetsByArea[0].oddsList.push("95");
    // @ts-expect-error The created room no longer exposes arbitrary any fields.
    table.unknownBankerFunds = 100;
    // @ts-expect-error Dynamic client fields require the original validation.
    const bets: { total: number }[] = body.params;
    // @ts-expect-error Current engine prices have numeric odds arrays.
    game.engine.currentOdds(table)[1].oddsList.push("100");
    // @ts-expect-error The typed factory retains the concrete shoe.
    game.createTable(700000, 58, {}).deckPos = "0";
    // @ts-expect-error Awaited history detail preserves numeric innings.
    const inning: string = detail.currInning;
    void bets;
    void inning;
  };
  void verify;
  // Compare trusted caller contracts with actual legacy implementations. These
  // checks do not claim the dependencies themselves are already strict.
  const baccaratEngine: CardShoeEngine<BaccaratSettings, BaccaratTable> = cardShoeBaccaratEngine;
  const dragonTigerEngine: CardShoeEngine<DragonTigerSettings, DragonTigerTable> =
    cardShoeDragonTigerEngine;
  const engines = [baccaratEngine, dragonTigerEngine];
  const history: CardShoeHistory = cardShoeHistory;
  assert.equal(engines.length, 2);
  assert.equal(typeof history.detail, "function");
  assert.equal(typeof cardShoeOwners.canBet, "function");
  assert.equal(typeof cardShoeBankers.boundary, "function");
});

test("baccarat implementation contracts constrain prepared cards, payout progress and probability inputs", () => {
  const verify = (
    table: BaccaratTable,
    result: BaccaratResult,
    payment: BaccaratPayment,
    config: BaccaratSettings,
  ): void => {
    // @ts-expect-error Prepared baccarat hands retain physical numeric cards.
    table.preparedHand!.player.push("ace");
    // @ts-expect-error Tier prices retain integer score units.
    table.preparedHand!.areaOdds[6].oddsList.push("1200");
    // @ts-expect-error Player settlement keys remain numeric identities.
    result.settlements!.set("42", payment);
    // @ts-expect-error A pending settlement records completion, not another balance.
    result.settlementTask = Promise.resolve(100);
    // @ts-expect-error Credited progress is boolean.
    payment.credited = 100;
    // @ts-expect-error Engine tables have no arbitrary extension index.
    table.unknownRefund = 100;
    // @ts-expect-error Dynamic configuration metadata requires interpretation.
    const unknownSetting: number = config.unknownAmount;
    // @ts-expect-error The recursive probability engine accepts physical cards.
    baccaratPrices.outcomeProbabilities(["ace"]);
    // @ts-expect-error Supplementary-card rules retain numeric input.
    baccaratRules.baccaratValue("ace");
    void unknownSetting;
  };
  void verify;
  assert.equal(typeof baccaratPayout.settleCardBets, "function");
  assert.equal(typeof cardShoeOwners.privilege, "function");
  assert.equal(typeof cardShoeBankers.lock, "function");
  assert.equal(typeof cardShoeHistory.record, "function");
});

test("dragon-tiger implementation contracts constrain frozen prices, results and resident payout progress", () => {
  const verify = (
    table: DragonTigerTable,
    result: DragonTigerResult,
    payment: DragonTigerPayment,
    prices: DragonTigerPrices,
  ): void => {
    // @ts-expect-error A prepared dragon is a physical numeric card.
    table.preparedHand!.dragon = "ace";
    // @ts-expect-error Integer protocol prices remain numeric.
    prices[1].oddsList.push("100");
    // @ts-expect-error Decimal odds retain a numeric projection.
    prices[1].odds = "1.0";
    // @ts-expect-error The outcome is dragon, tiger or tie.
    result.result = 3;
    // @ts-expect-error A settlement task represents completion, not a score.
    result.settlementTask = Promise.resolve(100);
    // @ts-expect-error Credited progress cannot contain a score.
    payment.credited = 100;
    // @ts-expect-error The actual engine table has no arbitrary any index.
    table.unknownRefund = 100;
    // @ts-expect-error Bright pricing accepts numeric physical cards.
    dragonTigerPrices.brightOdds(["ace"], 0);
  };
  void verify;
  assert.equal(typeof baccaratPayout.settleCardBets, "function");
  assert.equal(typeof cardShoeOwners.privilege, "function");
  assert.equal(typeof cardShoeBankers.lock, "function");
  assert.equal(typeof cardShoeHistory.record, "function");
  assert.throws(() => dragonTigerRules.point("ace"), /Invalid/);
  assert.throws(
    () => dragonTigerRules.netScore({ areaId: 1, total: 100 }, { areas: [1] }, "100"),
    /Invalid/,
  );
});

test("card-shoe class wrappers expose actual engines, concrete tables and game-specific snapshots", () => {
  const verify = (): void => {
    const baccarat = baccaratWrappedGame.createTable(700000, 58, {});
    const dragonTiger = dragonTigerWrappedGame.createTable(700000, 59, {});
    // @ts-expect-error Baccarat prepared hands contain banker cards, not a dragon.
    baccarat.preparedHand!.dragon = 1;
    // @ts-expect-error Dragon-tiger hands contain one dragon, not banker arrays.
    dragonTiger.preparedHand!.banker = [];
    // @ts-expect-error The actual engine no longer exposes arbitrary any helpers.
    baccaratWrappedGame.engine.unknownPayout();
    // @ts-expect-error The actual engine retains numeric cycle codes.
    dragonTigerWrappedGame.engine.applyCycle({} as TableIO, dragonTiger, "6");
    // @ts-expect-error A concrete wrapper does not add an arbitrary room index.
    dragonTiger.unknownReservation = 100;
    // @ts-expect-error Baccarat configuration keeps bonus tiers numeric.
    baccaratWrappedGame.config.sideOdds[6].push("1200");
    // @ts-expect-error Game-specific room parameters retain numeric maximum stakes.
    baccaratWrappedGame.buildConf(baccarat).brbjlParams.maxBet = "100";
    // @ts-expect-error Dragon-tiger room parameters retain numeric maximum stakes.
    dragonTigerWrappedGame.buildConf(dragonTiger).brlhdParams.maxBet = "100";
    // @ts-expect-error The projected multi-room snapshot deliberately omits showdownPoints.
    dragonTigerWrappedGame.multiRoomSnapshot(dragonTiger, { userId: 42 }).showdownPoints;
  };
  void verify;
  assert.equal(typeof baccaratWrappedGame.engine.makeShoe, "function");
  assert.equal(typeof dragonTigerWrappedGame.engine.prepareHand, "function");
});

test("shared card payout implementation constrains resident progress, banker results and financial metadata", () => {
  const verify = (
    table: CardPayoutTable,
    result: CardPayoutResult,
    payment: CardPayoutPayment,
    wallet: ResolvedWallet,
    io: CardPayoutIO,
    adapter: CardPayoutAdapter<CardPayoutTable, CardPayoutResult>,
  ): void => {
    // @ts-expect-error Settlements retain numeric player identities.
    result.settlements!.set("42", payment);
    // @ts-expect-error Completed credit is a boolean flag, not a score.
    payment.credited = 100;
    // @ts-expect-error Shared payout tasks represent completion.
    result.cardPayoutTask = Promise.resolve(100);
    // @ts-expect-error Banker regional scores remain numeric.
    result.bankerSettlements!.get(42)!.areas[0].score = "100";
    // @ts-expect-error The concrete settlement view has no arbitrary any index.
    table.unknownPayout = 100;
    // @ts-expect-error Wager metadata consumes numeric amounts.
    hundredFinanceHelper.wagerFinance(wallet, table, [{ areaId: 1, total: "100" }]);
    // @ts-expect-error Credit metadata uses a concrete kind string.
    hundredFinanceHelper.creditFinance(wallet, table, 100);
    const task: Promise<void> | undefined = baccaratPayout.settleCardBets(io, table, adapter);
    void task;
  };
  void verify;
  assert.equal(typeof cardShoeBankers.financeResults, "function");
});

test("shared banker implementation constrains queued changes, collateral, refunds and hand allocations", () => {
  const verify = (
    state: HundredBankerState,
    entry: HundredBankerEntry,
    request: HundredBankerRequest,
    hand: HundredBankerHand,
  ): void => {
    // @ts-expect-error Refund completion remains boolean.
    state.refunds[0].credited = 100;
    // @ts-expect-error The shared boundary task represents completion.
    state.task = Promise.resolve(100);
    // @ts-expect-error Collateral owners use numeric player identities.
    state.collaterals!.set("42", { uid: 42, point: 100 });
    // @ts-expect-error A pending amount is an already validated numeric value.
    entry.pendingChange = { amount: "10000" };
    // @ts-expect-error The banker region is normal or special.
    entry.bankerType = 3;
    // @ts-expect-error The table responsibility cap retains score units.
    hand.bankers![0].cap = "10000";
    // @ts-expect-error Raw request amounts must pass the existing checks.
    const amount: number = request.amount;
    // @ts-expect-error Banker state has no arbitrary any index.
    state.unknownRefund = 100;
    void amount;
  };
  void verify;
});

test("shared table owner contracts constrain deferred settings, handover and raw requests", () => {
  const verify = (
    state: TableOwnerState,
    settings: TableOwnerSettings,
    request: TableOwnerRequest,
    config: TableOwnerConfig,
  ): void => {
    // @ts-expect-error Deferred bet times retain validated numeric seconds.
    state.baccaratOwnerPending = { betTime: "30" };
    // @ts-expect-error Handover progress remains boolean.
    state.baccaratOwner!.releasePending = 100;
    // @ts-expect-error Background identifiers remain numeric.
    settings.bg = "5";
    // @ts-expect-error Range bounds are numeric, even in trusted configuration.
    config.ownerAppearance = { dealerRanges: [["1", 30]] };
    // @ts-expect-error Raw client settings require the existing runtime checks.
    const seconds: number = request.betTime;
    // @ts-expect-error Owner state has no arbitrary any index.
    state.unknownRefund = 100;
    // @ts-expect-error Real helper projections preserve numeric active settings.
    cardShoeOwners.privilege({}).activeBetTime = "30";
    void seconds;
  };
  void verify;
});

test("hundred history contracts constrain saved visibility, scores and banker projections", () => {
  const verify = (row: HundredHistoryRow, result: HundredHistoryResult): void => {
    // @ts-expect-error Stored record authorization uses numeric player identities.
    row.viewers.push("42");
    // @ts-expect-error Saved timestamps retain milliseconds.
    row.createdAt = "now";
    // @ts-expect-error Personal net scores retain numeric score units.
    row.personal[42][1].realScore = "100";
    // @ts-expect-error Banker projections retain numeric region scores.
    row.extras[42].bankerInningData!.bankerInningInfoMap[42].dataMap[1].score = "100";
    // @ts-expect-error Raw public legacy fields require interpretation.
    const cards: number[] = row.result.showdownPokers;
    // @ts-expect-error Actual player settlement keys are numeric.
    result.settlements!.set("42", { payout: 100, realScore: 0, areaWinningScores: {} });
    // @ts-expect-error The stored row has no arbitrary any extension.
    row.unknownRefund = 100;
    void cards;
  };
  void verify;
  const development: DevelopmentHundredHistoryExports = developmentHundredHistory;
  assert.equal(typeof development.record, "function");
});

test("subscription and routing contracts constrain panel contexts, resident maps and directory projections", () => {
  const verify = (
    entry: HundredSubscriptionEntry,
    session: HundredSubscriptionSession,
    request: HundredSubscriptionRequest,
    runtime: HundredSubscriptionRuntime,
    routing: RoutingRuntime,
    node: StoredDirectoryNode,
    room: RoomRouteRequest,
  ): void => {
    // @ts-expect-error Panel contexts remain numeric protocol identifiers.
    entry.contexts.add("2");
    // @ts-expect-error Subscription room keys remain numeric identities.
    session.hundredSubscriptions!.set("700000", entry);
    // @ts-expect-error Registry lookup uses numeric room IDs.
    runtime.registry.getTable("700000", 7, "baccarat");
    // @ts-expect-error Redis lease tokens retain strings.
    node.token = 100;
    // @ts-expect-error Routing state has no arbitrary any index.
    routing.unknownOwner = "gs-1";
    // @ts-expect-error Raw room requests require the existing numeric interpretation.
    const roomId: number = room.roomId;
    // @ts-expect-error Raw panel request IDs require the existing interpretation.
    const type: number = request.roomType;
    void roomId;
    void type;
  };
  void verify;
});

test("bairen entry contracts constrain rules, viewer ownership and original async progress", () => {
  const verify = (table: BairenTable, rules: BairenRules, body: BairenRequest): void => {
    // @ts-expect-error Accepted bets retain numeric score amounts.
    table.playerBets.set(42, [{ areaId: 1, total: "100" }]);
    // @ts-expect-error Room rule stakes remain numeric.
    rules.maxBet = "10000";
    // @ts-expect-error Viewer identities remain numeric.
    table.visitors.add("42");
    // @ts-expect-error An original hand reserve factor is numeric.
    table.hand!.betReserveFactor = "2";
    // @ts-expect-error The resident scheduler task represents completion.
    table.hundredCycleTask = Promise.resolve(100);
    // @ts-expect-error Raw request values require existing interpretation.
    const inning: number = body.currInning;
    // @ts-expect-error Entry tables have no arbitrary any extension.
    table.unknownFunds = 100;
    void inning;
  };
  void verify;
  const engines: BairenEntryEngine[] = [legacyHundredHoldemEngine, legacyHundredBlackjackEngine];
  assert.equal(engines.length, 2);
  assert.equal(typeof engines[0].acceptBet, "function");
});

test("shared bairen engine contracts constrain cancellation and settlement responsibility on the resident hand", () => {
  const verify = (
    hand: BairenEngineHand,
    table: BairenEngineTable,
    request: BairenBetRequest,
  ): void => {
    // @ts-expect-error Canceled area IDs remain numeric.
    hand.pendingCancel!.request.areaIds.push("1");
    // @ts-expect-error A cancel task represents completion, not a refund total.
    hand.cancelTask = Promise.resolve(100);
    // @ts-expect-error Settled player identities remain numeric.
    hand.settlements!.set("42", { areaWinningScores: {}, realScore: 0 });
    // @ts-expect-error Frozen accepted balance factors remain numeric.
    hand.betReserveFactor = "10";
    // @ts-expect-error Engine tables have no arbitrary any extension.
    table.unknownRefund = 100;
    // @ts-expect-error Protocol fields still require the existing runtime validation.
    const params: { areaId: number; total: number }[] = request.params;
    void params;
  };
  void verify;
  const adapters: BairenAdapter[] = [
    holdemHundredAdapter,
    blackjackHundredAdapter,
    niuniuHundredAdapter,
    zjhHundredAdapter,
    mahjongHundredAdapter,
  ];
  assert.equal(adapters.length, 5);
});

test("hundred holdem implementation and wrapper expose concrete physical hands, modes and room state", () => {
  const verify = (
    hand: HundredHoldemHand,
    rules: HundredHoldemRules,
    row: HundredHoldemRawRoom,
  ): void => {
    // @ts-expect-error Physical dealt cards remain numeric.
    hand.dealt.push("ace");
    // @ts-expect-error Ranked poker keys remain numeric.
    hand.bankerRank.key.push("ace");
    // @ts-expect-error Showdown winners use the four original branches.
    hand.winner = "dragon";
    // @ts-expect-error Visible board counts remain numeric.
    rules.boardCards = "3";
    // @ts-expect-error Raw configuration odds require existing parsing.
    const odds: Record<number, number> = row.bet_area_odds;
    const table = hundredHoldemWrappedGame.createTable(700000, 50, { play_mode: 1 });
    // @ts-expect-error A concrete table does not expose arbitrary any fields.
    table.unknownFunds = 100;
    // @ts-expect-error The wrapper preserves actual typed physical board cards.
    table.hand!.board.push("ace");
    // @ts-expect-error The real shared engine preserves numeric betting IDs.
    hundredHoldemWrappedGame.engine.PHASE.BETTING = "2";
    void odds;
  };
  void verify;
  assert.equal(typeof hundredHoldemWrappedGame.engine.acceptBet, "function");
});

test("hundred zjh implementation constrains candidate hands, visibility and concrete wrapper state", () => {
  const verify = (
    hand: HundredZjhHand,
    rules: HundredZjhRules,
    candidate: RankedHundredZjhHand,
    available: AvailableHundredZjhHand,
  ): void => {
    // @ts-expect-error Dealt physical cards retain numeric faces.
    hand.dealt.push("ace");
    // @ts-expect-error The red/black winner uses the original two branches.
    hand.winner = "banker";
    // @ts-expect-error Exact candidate ranks retain numeric ordering values.
    candidate.strength = "100";
    // @ts-expect-error Conditional unknown-card sets retain physical numeric cards.
    available.unknown.push("ace");
    // @ts-expect-error Visible card counts remain numeric.
    rules.redCards = "2";
    const table = hundredZjhWrappedGame.createTable(700000, 51, { play_mode: 1 });
    // @ts-expect-error The concrete wrapper retains numeric rank keys.
    table.hand!.blackRank.key.push("ace");
    // @ts-expect-error Concrete table state has no arbitrary any index.
    table.unknownFunds = 100;
    // @ts-expect-error Road result types preserve boolean red/black outcomes.
    table.ways[1].ways.push({ heiHong: "red", paiXing: 1 });
  };
  void verify;
  assert.equal(typeof hundredZjhWrappedGame.engine.acceptBet, "function");
});

test("hundred niuniu contracts constrain reserved risk, special payouts and physical hands", () => {
  const verify = (
    hand: HundredNiuHand,
    rules: HundredNiuRules,
    visible: HundredNiuVisible,
  ): void => {
    // @ts-expect-error Frozen reserve factors retain numeric stake multipliers.
    hand.betReserveFactor = "10";
    // @ts-expect-error Accepted special payout multipliers remain numeric.
    hand.specialPayoutMultiple = "10";
    // @ts-expect-error Ranked hands expose numeric niu values.
    hand.ranks.a.niuType = "10";
    // @ts-expect-error Visible cards retain numeric faces or the original -1 mask.
    visible.a.push("ace");
    // @ts-expect-error Card counts remain numeric.
    rules.visibleCount = "3";
    const table = hundredNiuWrappedGame.createTable(700000, 52, { play_mode: 1 });
    // @ts-expect-error The wrapper retains concrete physical banker cards.
    table.hand!.cards.banker.push("ace");
    // @ts-expect-error The specific table has no arbitrary any extension.
    table.unknownFunds = 100;
    // @ts-expect-error Road results retain numeric outcomes.
    table.ways[2].ways.push(["win"]);
  };
  void verify;
  assert.equal(typeof hundredNiuWrappedGame.engine.acceptBet, "function");
});

test("hundred blackjack implementation constrains shoe progress, supply steps and concrete room state", () => {
  const verify = (
    hand: HundredBlackjackHand,
    shoe: HundredBlackjackShoe,
    rank: HundredBlackjackRank,
  ): void => {
    // @ts-expect-error Physical shoe cards retain numeric values.
    shoe.cards.push("ace");
    // @ts-expect-error The resident shoe cursor remains numeric.
    shoe.cursor = "8";
    // @ts-expect-error Supplement animation points remain numeric.
    hand.blackJackAreaInfos[0].supplySteps[0].point = "17";
    // @ts-expect-error Blackjack ranks have four original card type IDs.
    rank.cardType = 5;
    // @ts-expect-error A completed hand records numeric end progress.
    hand.shoeEnd = "12";
    const table = hundredBlackjackWrappedGame.createTable(700000, 60, { play_mode: 0 });
    // @ts-expect-error Concrete wrappers preserve physical banker cards.
    table.hand!.cards.banker.push("ace");
    // @ts-expect-error Concrete table state has no arbitrary any extension.
    table.unknownFunds = 100;
  };
  void verify;
  assert.equal(typeof hundredBlackjackWrappedGame.engine.acceptBet, "function");
});

test("hundred mahjong contracts constrain physical tiles, exact quote state and concrete room results", () => {
  const verify = (
    hand: HundredMahjongHand,
    rank: HundredMahjongRank,
    row: HundredMahjongRawRoom,
  ): void => {
    // @ts-expect-error Physical player tiles remain numeric faces.
    hand.player.push("white");
    // @ts-expect-error Pair classification remains boolean.
    rank.pair = 1;
    // @ts-expect-error Ranked point totals remain numeric.
    rank.points = "9.5";
    // @ts-expect-error Frozen odds remain numeric.
    hand.areaOdds = { 1: "1.5" };
    // @ts-expect-error Configuration payloads require existing interpretation.
    const name: string = row.payload;
    const table = hundredMahjongWrappedGame.createTable(700000, 62, { play_mode: 0 });
    // @ts-expect-error A concrete room preserves numeric banker tiles.
    table.hand!.banker.push("white");
    // @ts-expect-error Concrete table state has no arbitrary any index.
    table.unknownFunds = 100;
    // @ts-expect-error Road results retain numeric area IDs.
    table.ways[1].ways.push({ winArea: ["1"], isLiPai: false });
    void name;
  };
  void verify;
  assert.equal(typeof hundredMahjongWrappedGame.engine.acceptBet, "function");
});

test("turntable implementations constrain wheel outcomes, frozen odds and concrete wrappers", () => {
  const verify = (hand: TurntableHand, rules: TurntableRules, payload: TurntablePayload): void => {
    // @ts-expect-error Frozen wheel results retain numeric symbols.
    hand.outerValue = "car";
    // @ts-expect-error Frozen odds retain numeric multipliers.
    hand.areaOdds = { 1: "35" };
    // @ts-expect-error Tracks retain numeric symbols.
    rules.defaultOuter.push("car");
    // @ts-expect-error Trusted profile keys preserve the five original identities.
    rules.key = "poker";
    // @ts-expect-error Original raw track configuration requires validation.
    const track: number[] = payload.defaultInner;
    const table = bcbmWrappedGame.createTable(700000, 53, {});
    // @ts-expect-error Concrete room state has no arbitrary any extension.
    table.unknownRefund = 100;
    // @ts-expect-error Other wrappers preserve their frozen hand type too.
    slwhWrappedGame.createTable(700000, 54, {}).hand!.innerIndex = "1";
    void track;
  };
  void verify;
  assert.deepEqual(
    [bcbmWrappedGame, slwhWrappedGame, fqzsWrappedGame, mjzlWrappedGame, qwbyWrappedGame].map(
      (game) => game.roomTypes[0],
    ),
    [53, 54, 55, 56, 57],
  );
});

test("scratch entries preserve concrete room configuration and unknown service payload fields", () => {
  const verify = (config: ScratchSettings, response: ScratchResponse): void => {
    // @ts-expect-error Authoritative strips are read-only configuration.
    config.reelProfile.strips[0].push(1);
    // @ts-expect-error Declared denominations are read-only score amounts.
    config.denominations.push(100);
    // @ts-expect-error Service fields require interpretation until the service is migrated.
    const serial: string = response.serialFull;
    const table = scratchMjhlWrappedGame.createTable(700000, 61, {});
    // @ts-expect-error Scratch room identities remain numeric.
    table.gameRoomId = "1700000";
    // @ts-expect-error Concrete scratch tables have no arbitrary any index.
    table.unknownTicket = 100;
    // @ts-expect-error Both wrappers preserve actual typed reel dimensions.
    scratchQueenWrappedGame.config.reelProfile.rows = "4";
    void serial;
  };
  void verify;
  assert.equal(typeof legacyScratchEngine.scratchRequest, "function");
});

test("scratch history implementation distinguishes raw ES fields from validated results and original query tasks", () => {
  const verify = (
    state: ScratchHistoryReads,
    win: ScratchHistoryWin,
    log: ScratchHistoryRawLog,
    row: ScratchHistoryStoredRow,
    query: ScratchHistoryQuery,
  ): void => {
    // @ts-expect-error Original read tasks produce the typed history result.
    state.pending.set("account", Promise.resolve(100));
    // @ts-expect-error Accepted result amounts retain numeric score units.
    win.amount = "100";
    // @ts-expect-error Copied winning symbols remain numeric.
    win.huMask.push("hu");
    // @ts-expect-error Raw ES metadata requires the existing identity validation.
    const userId: number = row.userId;
    // @ts-expect-error Parsed log amounts require the original validation.
    const amount: number = log.faceValue;
    // @ts-expect-error Server-owned time windows use millisecond values.
    query.endTime = "now";
    // @ts-expect-error Resident query state has no arbitrary any index.
    state.unknownBalance = 100;
    void userId;
    void amount;
  };
  void verify;
});

test("scratch engine contracts constrain service methods, reports and uninterpreted ticket values", () => {
  const verify = (
    table: ScratchEngineTable,
    request: ScratchRequest,
    result: ScratchServiceResult,
    service: ScratchTicketService,
  ): void => {
    // @ts-expect-error Raw denominations require the original validation.
    const amount: number = request.faceValue;
    // @ts-expect-error Unchecked service amounts cannot be used directly as money.
    const prize: number = result.winAmount;
    // @ts-expect-error Result codes remain numeric.
    result.code = "0";
    // @ts-expect-error The concrete table has no arbitrary any extension.
    table.unknownTicket = 100;
    // @ts-expect-error The service exposes only the original request methods.
    service.refundAll;
    // @ts-expect-error Reports require a numeric final net amount.
    table.recordUserCenter!([{ uid: 42, score: "100", xiaZhuData: 100 }], {});
    void amount;
    void prize;
  };
  void verify;
  const local: DevelopmentScratchTicketsExports = legacyDevelopmentScratchTickets;
  assert.equal(typeof local.createScratchTickets, "function");
});

test("reel sampling and scratch decisions constrain exact weights and untrusted response fields", () => {
  const verify = (
    profile: ReelProfile,
    spin: ReelSpin,
    sampler: ReelSampler,
    request: ScratchDecisionRequest,
    response: ScratchDecisionResponse,
    options: ScratchSamplingOptions,
  ): void => {
    // @ts-expect-error Frozen strips cannot be mutated through their public type.
    profile.strips[0].push(1);
    // @ts-expect-error Revealed symbols retain numeric read-only elements.
    spin.symbols[0] = "hu";
    // @ts-expect-error Exact probability weights are bigint values.
    sampler.distribution().set(1, 100);
    // @ts-expect-error A random source returns bigint in the requested bound.
    options.rng = () => 0;
    // @ts-expect-error Pool-control amounts use decimal money strings.
    request.candidates[0].payout = 100;
    // @ts-expect-error Candidate modes are the three original choices.
    request.candidates[0].mode = "PAY";
    // @ts-expect-error The remote decision ID has only the original truthiness check.
    const decision: string = response.decisionId;
    const random: ReelRandom = (limit) => limit - 1n;
    void decision;
    void random;
  };
  void verify;
});

test("scratch RPC contracts constrain immutable requests, resident tasks and unvalidated authority values", () => {
  const verify = (
    request: ScratchRpcSnapshot,
    candidate: ScratchRpcCandidate,
    owner: ScratchRpcOwner,
    response: ScratchRpcResponse,
    gateway: ScratchRpcGateway,
  ): void => {
    // @ts-expect-error Admission captures a read-only request.
    request.faceValue = 100;
    // @ts-expect-error Caller serial arrays cannot mutate admitted selections.
    request.serialFulls!.push("foreign");
    // @ts-expect-error Candidate symbols retain numeric score-independent values.
    candidate.tickets[0].huMask = ["hu"];
    // @ts-expect-error Resident tails remain promises, not wallet balances.
    owner.tasks.set("7:42:CNY", 100);
    // @ts-expect-error Admission counters retain numeric quantities.
    owner.pendingCounts.set("7:42:CNY", "8");
    // @ts-expect-error Raw authority prizes require the original validation.
    const prize: number = response.winAmount;
    // @ts-expect-error Only the original scratch operations are available.
    gateway.scratch("refundAll", {});
    void prize;
  };
  void verify;
  const checkService = (...args: Parameters<typeof typedScratchRpcTickets>): ScratchTicketService =>
    typedScratchRpcTickets(...args);
  void checkService;
});

test("development scratch inventory constrains original ownership maps and financial completion flags", () => {
  const verify = (
    account: DevelopmentScratchAccount,
    ticket: DevelopmentScratchTicket,
    resident: DevelopmentScratchResident,
    options: DevelopmentScratchOptions,
  ): void => {
    // @ts-expect-error Actual pending entries require complete ticket state.
    account.pending.set("serial", { serialFull: "serial" });
    // @ts-expect-error Accepted prizes retain numeric score units.
    ticket.winAmount = "100";
    // @ts-expect-error Completion markers remain boolean values.
    ticket.credited = "yes";
    // @ts-expect-error Both games' accumulated winnings retain numeric amounts.
    account.accumulated.GGL2 = "100";
    // @ts-expect-error Resident financial queues hold original promises.
    resident.tasks!.set("7:42", 100);
    // @ts-expect-error Sold serials retain an account owner and numeric timestamp.
    resident.markets!.get("7:ggl1")!.set("serial", { owner: 42, at: "now" });
    // @ts-expect-error Test symbol generators produce numeric symbols.
    options.draw = () => ["hu"];
  };
  void verify;
});

test("lottery transport contracts distinguish validated codes from opaque economic fields", () => {
  const verify = (
    transport: LotteryTransport,
    response: LotteryResponse,
    options: LotteryTransportOptions,
    routing: LotteryEndpointConfig,
  ): void => {
    // @ts-expect-error Only the original nine transport methods are exposed.
    transport.refundAll({});
    // @ts-expect-error The original code guard establishes a numeric code.
    response.code = "0";
    // @ts-expect-error Economic fields require facade/game interpretation.
    const amount: number = response.currency;
    // @ts-expect-error RPC deadlines use numeric milliseconds.
    options.timeoutMs = "3000";
    // @ts-expect-error Metadata uses the actual gRPC metadata object.
    options.metadata = "token";
    // @ts-expect-error Owner mappings retain property-key node identities.
    routing.agents = { 7: { address: "node-a" } };
    void amount;
  };
  void verify;
});

test("production common facade matches actual finance/cash/ticket contracts while storage fields remain uninterpreted", () => {
  const common = new TypedCommonRpcProd();
  const cash: CashCommon = common,
    finance: FinanceRpc = common,
    tickets: ScratchRpcGateway = common;
  const legacy: import("../../shared/rpc/types/rpcTypes.ts").CommonRpcService = common;
  const verify = (
    transport: StorageTransport,
    document: StorageMatchDocument,
    options: StorageTransportOptions,
  ): void => {
    // @ts-expect-error Snapshot identity fields retain the original validation boundary.
    const id: number = document.row.id;
    // @ts-expect-error Registrations are not decoded into full tournament state here.
    const registrations: Record<string, object> = document.state.registrations;
    // @ts-expect-error Transaction deadlines are numeric milliseconds.
    options.transactionTimeoutMs = "60000";
    // @ts-expect-error Arbitrary finance operation names are rejected by the typed facade.
    common.finance("creditAll", { roundId: "one" });
    common.cashApply({
      id: "one",
      accounts: [],
      // @ts-expect-error Cash commits preserve numeric score amounts.
      steps: [{ id: "step", account: 0, kind: "credit", amount: "100" }],
    });
    // @ts-expect-error Scratch requests require their original trusted scope.
    common.scratch("reveal", { serialFull: "owned" });
    const saved: Promise<string | null> = transport.withMatch(9, () => "saved");
    void id;
    void registrations;
    void saved;
  };
  void verify;
  void cash;
  void finance;
  void tickets;
  void legacy;
  assert.equal(typeof common.cashApply, "function");
});

test("data-center transport and gateway constrain actual auth/report capabilities while raw metadata remains unknown", () => {
  const gateway: import("../../shared/rpc/types/rpcTypes.ts").GatewayRpcService =
    new TypedGatewayRpcProd();
  const history: import("../../game-server/src/games/ggl-core/history-types.ts").ScratchHistoryGateway =
    new TypedGatewayRpcProd();
  const verify = (
    transport: DataCenterTransport,
    options: DataCenterTransportOptions,
    profile: GatewayLoginFields,
    record: GatewayReportRecord,
    receipt: GatewayReportReceipt,
  ): void => {
    // @ts-expect-error Keep the original protocol spelling GetSesson.
    transport.getSession({});
    // @ts-expect-error Deadlines use numeric milliseconds.
    options.timeoutMs = "3000";
    // @ts-expect-error Remote identities require the original gateway checks.
    const uid: number = profile.userId;
    // @ts-expect-error Report totals retain numeric score units.
    record.net = "100";
    // @ts-expect-error Indexing acknowledgements require the original strict true check.
    const indexed: boolean = receipt.indexed;
    void uid;
    void indexed;
  };
  void verify;
  void gateway;
  void history;
});

test("production lobby and repository expose finite operations and preserve transaction result types", () => {
  const lobby: import("../../shared/rpc/types/rpcTypes.ts").LobbyRpcService =
    new TypedLobbyRpcProd();
  const verify = (store: DataCenterStore, results: DataCenterStoreResults): void => {
    // @ts-expect-error Arbitrary SQL/operation names are not repository capabilities.
    store.executeSql("anything");
    // @ts-expect-error Match configuration is returned as wire metadata, not any.
    const id: number = results.listMatches[0].id;
    // @ts-expect-error Room identity fields retain their existing numeric contract.
    results.listRooms[0].room_type = "19";
    // @ts-expect-error Finance mappings retain the mapped numeric identity.
    results.listFinanceGames[0].number = "91001";
    // @ts-expect-error An update patch must be a row object.
    store.updateMatch(9, "patch");
    const committed: Promise<{ saved: true } | null> = store.withMatch(9, () => ({
      saved: true as const,
    }));
    void committed;
    void id;
  };
  void verify;
  void lobby;
});

test("production bus and session state constrain subscription, original lease ownership and queued work", () => {
  const verify = (
    bus: TypedBusRpcProd,
    backend: SessionBackend,
    claim: SessionClaimResult,
    lease: CashLeaseRecord,
    deps: ProductionDependencies,
    set: BusRedisSet,
  ): void => {
    const contract: import("../../shared/rpc/types/rpcTypes.ts").BusRpcService = bus;
    // @ts-expect-error Bus callbacks receive the original string payload.
    bus.subscribe("match", (message: number) => {});
    // @ts-expect-error Resident account tails remain promises.
    backend.tails.set("7:42", 100);
    // @ts-expect-error Session identities retain string login tokens.
    claim.loginId = 42;
    // @ts-expect-error Carry amounts retain numeric score units.
    lease.amount = "100";
    // @ts-expect-error Production dependency slots expose a concrete Redis capability.
    deps.redis = {};
    // @ts-expect-error The original operation lock uses a numeric PX duration.
    set("key", "token", "PX", "30000", "NX");
    const task: Promise<string> = bus.gameSessions.serialize(
      { userId: 42, agentId: 7 },
      () => "accepted",
    );
    void contract;
    void task;
  };
  void verify;
});

test("RPC adapters preserve service-specific capabilities and development module contracts", () => {
  const bus: DevelopmentRpcModules["bus"] = actualDevelopmentBus,
    common: DevelopmentRpcModules["common"] = actualDevelopmentCommon;
  const gateway: DevelopmentRpcModules["gateway"] = actualDevelopmentGateway,
    lobby: DevelopmentRpcModules["lobby"] = actualDevelopmentLobby;
  const verify = (rpc: TypedRpcAdapter): void => {
    const auth: Promise<import("../../shared/rpc/types/rpcTypes.ts").AuthResult> = rpc
      .getService("gateway")
      .authenticate("token", 42);
    // @ts-expect-error Bus access retains its own service type.
    rpc.getService("bus").authenticate("token", 42);
    // @ts-expect-error Service selection accepts the four original names.
    rpc.getService("wallet");
    // @ts-expect-error Arbitrary service fields are no longer any extensions.
    rpc.common.unknownWallet = 100;
    // @ts-expect-error Cached values retain their real string/missing result.
    const cache: Promise<number> = rpc.bus.getCache("key");
    // @ts-expect-error Gateway capabilities cannot replace the concrete bus.
    rpc.busService = rpc.gatewayService;
    void auth;
    void cache;
  };
  void verify;
  void bus;
  void common;
  void gateway;
  void lobby;
});

test("development configuration and ticket inventory implementations retain concrete numeric fields and unknown extensions", () => {
  const verify = (
    ticket: DevelopmentTicket,
    request: DevelopmentIssuance,
    payload: DevelopmentRoomPayload,
    room: DevelopmentRoom,
  ): void => {
    // @ts-expect-error Available inventory is a numeric count.
    ticket.remain = "10";
    // @ts-expect-error Issuance accounts retain the original numeric identity.
    request.userId = "42";
    // @ts-expect-error Room payload IDs remain numeric.
    payload.gameRoomConfigId = "70";
    // @ts-expect-error Seed payloads preserve the original JSON string format.
    room.payload = {};
    // @ts-expect-error Uninterpreted configuration metadata is not any.
    const extra: number = room.unknownFunds;
    void extra;
  };
  void verify;
  const store = typedDevelopmentStore();
  const missing: Promise<import("../../shared/wire-value.ts").WireObject | null> =
    store.updateMatch(999999, {});
  void missing;
  const actual: DevelopmentRpcModules["lobby"] = actualDevelopmentLobby;
  void actual;
});

test("development transaction and config watcher state retain concrete queues, maps and unknown tournament contents", () => {
  const actual: DevelopmentTournamentExports = actualDevelopmentTournamentStore;
  const verify = (
    memory: DevelopmentTournamentMemory,
    runtime: DevelopmentRoomConfigRuntime,
    repo: TournamentRepository,
  ): void => {
    // @ts-expect-error Resident queues retain actual promises.
    memory.queue = 100;
    // @ts-expect-error Occurrence identities map to numeric match IDs.
    memory.occurrences.set("schedule:slot", "9");
    // @ts-expect-error State containers require the original outbox array.
    memory.docs.set(9, { registrations: {}, outbox: {} });
    // @ts-expect-error A watcher is a concrete filesystem watcher.
    runtime.devRoomConfigWatcher = 100;
    const committed: Promise<{ saved: true } | null> = repo.withMatch(9, (document) => {
      // @ts-expect-error Full tournament registrations still require interpretation.
      const entries: Record<string, object> = document.state.registrations;
      void entries;
      return { saved: true as const };
    });
    void committed;
  };
  void verify;
  void actual;
});

test("tournament payment and dedup implementations constrain money plans and keep unvalidated receipts unknown", () => {
  const authority: TournamentPaymentAuthority = new TypedCommonRpcProd();
  const verify = (
    plan: TournamentChargePlan,
    receipt: TournamentChargeReceipt,
    state: TournamentDedupState,
  ): void => {
    // @ts-expect-error Accepted entry amounts retain numeric score units.
    plan.gold = "100";
    // @ts-expect-error Original ticket counts remain numeric.
    plan.ticketCount = "1";
    // @ts-expect-error Raw paid amounts require the original receipt checks.
    const paid: number = receipt.paidGold;
    // @ts-expect-error Pending dedup entries retain actual promises.
    state.pending.set("request", 100);
    // @ts-expect-error Completed request expiry is a millisecond number.
    state.entries.set("request", { value: {}, expiresAt: "later" });
    // @ts-expect-error The payment wrapper does not validate remote receipts.
    const result: Promise<{ key: string }> = typedMatchPayments(authority).charge({ key: "one" });
    void paid;
    void result;
  };
  void verify;
});

test("signed control and development payment state constrain decoded fields, record amounts and original account queues", () => {
  const verify = (
    packet: SignedTournamentControl,
    plan: DevelopmentPaymentPlan,
    result: DevelopmentPaymentResult,
    state: DevelopmentWalletState,
    raw: RawDevelopmentPaymentPlan,
  ): void => {
    // @ts-expect-error Serialized signature material remains a string.
    packet.signature = 100;
    // @ts-expect-error Development account identities retain numeric IDs.
    plan.agentId = "7";
    // @ts-expect-error Simulated paid amounts retain numeric score units.
    result.paidGold = "100";
    // @ts-expect-error Original per-account tails remain promises.
    state.queues.set(42, 100);
    // @ts-expect-error Raw plan amounts require the wallet's existing guards.
    const amount: number = raw.total;
    const pending = typedRequestControl("ws://invalid", "secret", {});
    // @ts-expect-error Transport success does not validate arbitrary response fields.
    const response: Promise<{ confirmed: true }> = pending;
    // @ts-expect-error Signature verification does not validate the payload identity.
    const uid: number = typedVerifyControl("secret", packet).userId;
    void amount;
    void response;
    void uid;
  };
  void verify;
});

test("tournament table routing constrains signed identities and checkpoints while remote extra fields stay unknown", () => {
  const service: ReturnType<typeof typedTournamentTables> extends Promise<infer T> ? T : never =
    null as never;
  const verify = (
    service: Awaited<ReturnType<typeof typedTournamentTables>>,
    plan: DistributedTournamentPlan,
    snapshot: DistributedRemoteSnapshot,
    checkpoint: DistributedCheckpoint,
    clock: TournamentClockSnapshot,
  ): void => {
    // @ts-expect-error A persisted process identity is a string.
    plan.nodes["node-a"].processId = 7;
    // @ts-expect-error Checkpoints retain numeric revisions.
    checkpoint.revision = "1";
    // @ts-expect-error Remote flags follow the original boolean provider schema.
    snapshot.checkpointReady = "yes";
    // @ts-expect-error Clock pause instants remain millisecond numbers.
    clock.pauseAt = "now";
    // @ts-expect-error A per-match control reply needs its original checkpoint contract.
    service.advance({ id: 9 }, { revision: "1" });
    const extra: number = snapshot.remoteReason as number;
    void extra;
  };
  void verify;
});

test("tournament blind plans distinguish validated numeric levels, shared clocks and raw registration metadata", () => {
  const verify = (
    level: TournamentBlindLevel,
    clock: TournamentClock,
    match: TournamentClockMatch,
    row: TournamentRegistrationRow,
  ): void => {
    // @ts-expect-error Validated blind levels have numeric small blinds.
    level.min = "5";
    // @ts-expect-error Clock pause instants use milliseconds.
    clock.pauseAt = "now";
    // @ts-expect-error Tables share a typed checkpoint clock.
    match.tables[0].mtt.clock = "clock";
    // @ts-expect-error Raw registration state still needs its existing numeric comparison.
    const state: number = row.state;
    const accepted: TournamentBlindLevel = { type: 1, min: 5, max: 10, bet: 0, interval: 60 };
    void state;
    void accepted;
  };
  void verify;
});
