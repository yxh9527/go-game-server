import { TurntableGame } from "../../core/hundred/turntable/TurntableGame";
import { createBairenEngine } from "../../core/hundred/bairen/engine";
import { drawWheelHand, outcome, resultFields, updateRoads, validateBet, wheelProtocol } from "../../core/hundred/turntable/engine";
import { AREA_IDS, betNet, lobbyWays, roomRules, winningAreas } from "../../core/hundred/turntable/rules";
import config from "./config";

const engine = createBairenEngine({
  ...wheelProtocol,
  areaIds: AREA_IDS,
  createHand: (table, rng) => drawWheelHand(table, rng, winningAreas),
  outcome,
  resultFields,
  updateRoads,
  validateBet,
  betNet,
});

export default new TurntableGame(config, engine, roomRules, lobbyWays);
