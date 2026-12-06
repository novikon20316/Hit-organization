// lib/withTimeout.ts
// Puts an upper bound on a promise that has none of its own (Firebase Auth,
// Firestore, App Check). The underlying work is not cancelled — the caller
// just stops waiting for it, so the UI can recover or retry instead of
// sitting on a spinner forever.

export class TimeoutError extends Error {
  readonly code = 'app/timeout';
  constructor(label: string, ms: number) {
    super(`${label} timed out after ${ms}ms`);
    this.name = 'TimeoutError';
  }
}

export function isTimeoutError(err: unknown): err is TimeoutError {
  return err instanceof TimeoutError;
}

export function withTimeout<T>(promise: Promise<T>, ms: number, label = 'operation'): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError(label, ms)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
