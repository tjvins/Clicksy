/**
 * JavaScriptCore on the Mac has no TextEncoder or Web Crypto. studio-core needs both only to hash a header row, so
 * the Mac supplies SHA-256 natively (CryptoKit) as `__clicksySha256Hex` and these stand-ins wrap it
 */
declare const __clicksySha256Hex: (bytes: number[]) => string;

const host = globalThis as Record<string, unknown>;

if (typeof host.TextEncoder === "undefined") {
  host.TextEncoder = class {
    encode(text = ""): Uint8Array {
      // encodeURIComponent writes UTF-8 as %XX escapes; unescape turns each escape into one byte-sized character
      const binary = unescape(encodeURIComponent(text));
      return Uint8Array.from(binary, (char) => char.charCodeAt(0));
    }
  };
}

if (typeof host.crypto === "undefined") {
  host.crypto = {
    subtle: {
      digest: async (algorithm: string, data: ArrayBuffer | Uint8Array): Promise<ArrayBuffer> => {
        if (algorithm !== "SHA-256") throw new Error(`digest ${algorithm} is not available on this Mac`);
        const hex = __clicksySha256Hex([...new Uint8Array(data instanceof Uint8Array ? data : new Uint8Array(data))]);
        return Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16)).buffer;
      },
    },
  };
}
