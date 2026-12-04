// A resident timer may call a handler whose work becomes asynchronous after a
// business update. Observe rejections and never queue another copy while busy.
export function runResidentTick(
  state: ResidentTickState,
  work: () => unknown,
  onError: (error: unknown) => void,
) {
  if (state.task) return state.task;
  const task = Promise.resolve()
    .then(work)
    .catch((error: unknown) => {
      try {
        onError(error);
      } catch {
        /* A failing logger must not create another rejection. */
      }
    })
    .finally(() => {
      if (state.task === task) state.task = null;
    });
  state.task = task;
  return task;
}
export interface ResidentTickState {
  task?: Promise<unknown> | null;
}
