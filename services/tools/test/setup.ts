import { beforeEach } from "vitest";
import { clearServerCopy } from "../src/server-copy";

// The server copy lives in module memory; each test starts as a fresh isolate would
beforeEach(() => clearServerCopy());
