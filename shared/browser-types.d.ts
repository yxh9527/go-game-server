import type { PublicEndpoints, GameRuntime } from "./types.ts";
declare global {
  interface Window {
    cc?: any;
    $loading?: any;
    __GOGAME_ENDPOINTS__?: PublicEndpoints & {
      game_server_directory?: boolean;
      game_server_urls?: string[];
    };
    __require?: (name: string) => any;
  }
  const cc: any;
}
export {};
