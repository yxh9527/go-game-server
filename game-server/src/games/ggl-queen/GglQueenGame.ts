import { GglGame } from "../../core/scratch/GglGame";
import config from "./config";
import ticketRules from "./rules";

export class GglQueenGame extends GglGame {
  constructor() {
    super(config, ticketRules);
  }
}

export default new GglQueenGame();
