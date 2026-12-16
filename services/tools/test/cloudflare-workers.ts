// Node stand-in for the `cloudflare:workers` module the OAuth provider imports; Clicksy uses no WorkerEntrypoint,
// so only `instanceof` checks ever touch it
export class WorkerEntrypoint {
  readonly isStandIn = true;
}
