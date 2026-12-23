// Node stand-in for the `cloudflare:workers` module the OAuth provider imports; phOS uses no WorkerEntrypoint,
// so only `instanceof` checks ever touch it
export class WorkerEntrypoint {
  readonly isStandIn = true;
}

/** The base class phOS's Durable Objects extend; `test/durable.ts` builds them with in-memory storage */
export class DurableObject<Env = unknown> {
  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: Env,
  ) {}
}
