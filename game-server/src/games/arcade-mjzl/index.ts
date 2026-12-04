const { TurntableGame } = await import("../../core/TurntableGame");
const { default: config } = await import("./config");
export default new TurntableGame(config);
