import { GglGame } from "../ggl-core/GglGame";
import config from "./config";

export class GglQueenGame extends GglGame {
  constructor() {
    super(config);
  }
}

export default new GglQueenGame();
