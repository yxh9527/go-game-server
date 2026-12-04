const { GglGame } = await import("../ggl-core/GglGame");
const { default: config } = await import("./config");

export class GglQueenGame extends GglGame {
  constructor() {
    super(config);
  }
}

export default new GglQueenGame();
