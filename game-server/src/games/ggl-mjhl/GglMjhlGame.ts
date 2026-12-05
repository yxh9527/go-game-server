import { GglGame } from "../ggl-core/GglGame";
import config from "./config";

export class GglMjhlGame extends GglGame {
  constructor() {
    super(config);
  }
}

export default new GglMjhlGame();
