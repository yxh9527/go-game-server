import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

/** Install the production selection boundary on a private marker, not a live release directory. */
export async function httpReleases(
  t: TestContext,
  load: NonNullable<typeof globalThis.loadServiceRelease>,
) {
  const directory = await mkdtemp(path.join(tmpdir(), "gogame-http-release-"));
  const previous = process.env.GOGAME_GAME_RELEASES, previousLoad = globalThis.loadServiceRelease;
  process.env.GOGAME_GAME_RELEASES = directory;
  globalThis.loadServiceRelease = load;
  t.after(async () => {
    if (previous === undefined) delete process.env.GOGAME_GAME_RELEASES;
    else process.env.GOGAME_GAME_RELEASES = previous;
    globalThis.loadServiceRelease = previousLoad;
    await rm(directory, { recursive: true, force: true });
  });
  return async (id: string) => {
    await writeFile(path.join(directory, "next"), id);
    await rename(path.join(directory, "next"), path.join(directory, "active"));
  };
}
