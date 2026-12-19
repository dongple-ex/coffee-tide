const locks = new Map<string, Promise<void>>();

export async function withSyncLock<T>(scope: string, resource: string, task: () => Promise<T>): Promise<T> {
  const key = JSON.stringify(["ct-workspace", scope, resource]);
  if (typeof navigator !== "undefined" && navigator.locks) {
    return navigator.locks.request(key, task);
  }

  const previous = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>(resolve => { release = resolve; });
  locks.set(key, next);
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (locks.get(key) === next) { locks.delete(key); }
  }
}
