const cleanupHandlers = new Set<() => void>();

/**
 * Registers a store/cache reset callback to invoke when the signed-in session ends
 * without pulling lazy workspace stores into the initial public entry bundle.
 */
export function registerSessionCleanup(handler: () => void): () => void {
  cleanupHandlers.add(handler);
  return () => {
    cleanupHandlers.delete(handler);
  };
}

/**
 * Invokes every registered workspace cache cleanup handler (used on sign-out).
 */
export function runSessionCleanup(): void {
  for (const handler of cleanupHandlers) {
    try {
      handler();
    } catch (err) {
      console.warn('[sessionCleanup] handler failed:', err);
    }
  }
}
