import { createRemoteJWKSet } from "jose";
import { buildWorker } from "./worker";

// Module scope so the key set is cached across requests in the same isolate
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export default buildWorker(googleKeys);
