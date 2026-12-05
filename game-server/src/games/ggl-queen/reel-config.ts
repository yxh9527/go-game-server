import { scratchReelProfile } from "../../core/scratch/reel-profile";
export default scratchReelProfile({
  rows: 4,
  length: 72,
  prefix: [1, 1, 1, 1],
  cycle: [2, 3, 4, 5, 6, 7, 8, 9, 10],
  offsets: [3, 11, 19, 29, 41],
});
