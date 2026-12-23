import type { Env } from "../src/env";

/** In-memory Durable Object storage with the calls phOS makes */
export function createMemoryStorage() {
  const store = new Map<string, unknown>();
  return {
    store,
    get: async (key: string) => structuredClone(store.get(key)),
    put: async (entries: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(entries)) store.set(key, structuredClone(value));
    },
  };
}

/**
 * A namespace whose `get` returns one live object per name, as Cloudflare does. Arguments and results are cloned, as
 * RPC serialises them, so an object can never share memory with its caller
 */
export function createNamespace<T extends object>(build: (ctx: DurableObjectState, env: Env) => T, env: () => Env) {
  const objects = new Map<string, T>();
  const storages = new Map<string, ReturnType<typeof createMemoryStorage>>();
  const namespace = {
    objects,
    storages,
    idFromName: (name: string) => ({ name }),
    get: ({ name }: { name: string }) => {
      let object = objects.get(name);
      if (!object) {
        const storage = createMemoryStorage();
        const ctx = { storage, blockConcurrencyWhile: <R>(fn: () => Promise<R>) => fn() } as unknown as DurableObjectState;
        object = build(ctx, env());
        objects.set(name, object);
        storages.set(name, storage);
      }
      const target = object;
      return new Proxy(target, {
        get: (_, property) => {
          const value = (target as Record<string | symbol, unknown>)[property];
          if (typeof value !== "function") return value;
          return async (...args: unknown[]) => structuredClone(await (value as (...a: unknown[]) => unknown).apply(target, structuredClone(args)));
        },
      });
    },
  };
  return namespace;
}
