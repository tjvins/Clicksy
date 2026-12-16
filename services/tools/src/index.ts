import { createRemoteJWKSet } from "jose";
import { buildApp } from "./app";

// Module scope so the key set is cached across requests in the same isolate
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export default buildApp(googleKeys);
