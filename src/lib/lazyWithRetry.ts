import {
  createElement,
  lazy,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
} from 'react';

export interface RetryableLoaderOptions {
  retries?: number;
  retryDelayMs?: number;
}

const DEFAULT_RETRIES = 1;
const DEFAULT_RETRY_DELAY_MS = 180;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Wraps a dynamic module loader with bounded retry, in-flight deduplication,
 * resolved module caching, and automatic failure eviction so subsequent retries
 * (such as clicking "Try again" in an ErrorBoundary) re-attempt the import.
 */
export function createRetryableLoader<T>(
  loader: () => Promise<T>,
  options: RetryableLoaderOptions = {},
): () => Promise<T> {
  const retries = Math.max(0, Math.floor(options.retries ?? DEFAULT_RETRIES));
  const retryDelayMs = Math.max(0, Math.floor(options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS));

  let resolvedModule: T | undefined;
  let hasResolved = false;
  let inFlight: Promise<T> | null = null;

  return () => {
    if (hasResolved) {
      return Promise.resolve(resolvedModule as T);
    }
    if (inFlight) {
      return inFlight;
    }

    const attemptLoad = async (): Promise<T> => {
      let lastError: unknown;
      for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
          const mod = await loader();
          resolvedModule = mod;
          hasResolved = true;
          return mod;
        } catch (err) {
          lastError = err;
          if (attempt < retries && retryDelayMs > 0) {
            await sleep(retryDelayMs * (attempt + 1));
          }
        }
      }
      throw lastError;
    };

    const promise = attemptLoad().finally(() => {
      if (inFlight === promise) {
        inFlight = null;
      }
    });
    inFlight = promise;
    return promise;
  };
}

// biome-ignore lint/suspicious/noExplicitAny: Generic React component constraint must accept arbitrary props.
export interface RetryableLazyHandle<T extends ComponentType<any>> {
  Component: ComponentType<ComponentProps<T>>;
  preload: () => Promise<{ default: T }>;
  reset: () => void;
}

/**
 * Drop-in React.lazy wrapper that retries transient chunk failures and
 * recreates the underlying lazy exotic component after a rejected load so
 * ErrorBoundary recovery never re-throws a permanently poisoned promise.
 */
// biome-ignore lint/suspicious/noExplicitAny: Generic React component constraint must accept arbitrary props.
export function lazyWithRetry<T extends ComponentType<any>>(
  loader: () => Promise<{ default: T }>,
  options: RetryableLoaderOptions = {},
): RetryableLazyHandle<T> {
  const retryableLoader = createRetryableLoader(loader, options);
  let lazyComp: LazyExoticComponent<T> | null = null;
  let loadFailed = false;

  const getOrCreateLazy = (): LazyExoticComponent<T> => {
    if (!lazyComp || loadFailed) {
      loadFailed = false;
      lazyComp = lazy(() =>
        retryableLoader().catch((err) => {
          loadFailed = true;
          throw err;
        }),
      );
    }
    return lazyComp;
  };

  const Component = (props: ComponentProps<T>) => {
    const Target = getOrCreateLazy();
    return createElement(Target, props);
  };

  return {
    Component,
    preload: retryableLoader,
    reset: () => {
      lazyComp = null;
      loadFailed = false;
    },
  };
}
