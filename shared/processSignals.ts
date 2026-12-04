type CleanupHandler = () => void | Promise<void>;

interface SignalHandlerState {
  cleanupFns: CleanupHandler[];
  handlersRegistered: boolean;
  shutdownPromise: Promise<void> | null;
}

const SIGNAL_HANDLER_STATE_KEY = "__newServerSignalHandlerState";

function getSignalHandlerState(): SignalHandlerState {
  const globalState = globalThis as typeof globalThis & {
    [SIGNAL_HANDLER_STATE_KEY]?: SignalHandlerState;
  };

  if (!globalState[SIGNAL_HANDLER_STATE_KEY]) {
    globalState[SIGNAL_HANDLER_STATE_KEY] = {
      cleanupFns: [],
      handlersRegistered: false,
      shutdownPromise: null,
    };
  }

  return globalState[SIGNAL_HANDLER_STATE_KEY]!;
}

export function setupSignalHandlers(cleanupFns: CleanupHandler[] = []): void {
  const state = getSignalHandlerState();

  for (const cleanupFn of cleanupFns) {
    if (!state.cleanupFns.includes(cleanupFn)) {
      state.cleanupFns.push(cleanupFn);
    }
  }

  const handleSignal = async (signal: string) => {
    if (state.shutdownPromise) {
      await state.shutdownPromise;
      return;
    }

    state.shutdownPromise = (async () => {
      const errors: unknown[] = [];
      for (const cleanupFn of state.cleanupFns) {
        try {
          await cleanupFn();
        } catch (error) {
          errors.push(error);
          console.error({ error, signal }, "process cleanup failed");
        }
      }

      process.exit(errors.length > 0 ? 1 : 0);
    })();

    await state.shutdownPromise;
  };

  if (!state.handlersRegistered) {
    state.handlersRegistered = true;
    process.on("SIGINT", () => {
      void handleSignal("SIGINT");
    });
    process.on("SIGTERM", () => {
      void handleSignal("SIGTERM");
    });
  }
}
