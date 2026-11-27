import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * A software WebAuthn authenticator for tests: it builds the exact bytes a
 * browser would send (CBOR attestation, authenticator data, client data JSON)
 * and signs with a real key, so the server's verification runs unmocked.
 */

type Cbor = number | Uint8Array | string | Map<number | string, Cbor>;

const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64url");
const sha256 = (data: Uint8Array | string): Buffer => createHash("sha256").update(data).digest();

function head(major: number, value: number): number[] {
  if (value < 24) return [(major << 5) | value];
  if (value < 256) return [(major << 5) | 24, value];
  return [(major << 5) | 25, value >> 8, value & 255];
}

/** Minimal CBOR encoder: unsigned and negative integers, byte strings, text and maps. */
function cbor(value: Cbor): Buffer {
  if (typeof value === "number") return Buffer.from(value >= 0 ? head(0, value) : head(1, -1 - value));
  if (typeof value === "string") {
    const text = Buffer.from(value);
    return Buffer.concat([Buffer.from(head(3, text.length)), text]);
  }
  if (value instanceof Uint8Array) return Buffer.concat([Buffer.from(head(2, value.length)), value]);
  const parts: Buffer[] = [Buffer.from(head(5, value.size))];
  for (const [k, v] of value) parts.push(cbor(k), cbor(v));
  return Buffer.concat(parts);
}

export type Alg = "ES256" | "EdDSA" | "RS256";

export interface AuthenticatorOptions {
  alg?: Alg;
  /** RP ID the authenticator hashes into authenticator data. */
  rpID?: string;
  /** Origin the authenticator writes into client data. */
  origin?: string;
}

export interface Creation {
  challenge: string;
  user: { id: string };
}

export interface Request {
  challenge: string;
}

/** A passkey held by one software authenticator. */
export class SoftAuthenticator {
  readonly credentialId = randomBytes(16);
  /** The counter value reported by the next assertion (incremented per assertion unless overridden). */
  counter = 0;
  private readonly privateKey: KeyObject;
  private readonly cose: Map<number, Cbor>;
  private userHandle = "";

  constructor(private readonly o: AuthenticatorOptions = {}) {
    const alg = o.alg ?? "ES256";
    if (alg === "ES256") {
      const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const jwk = publicKey.export({ format: "jwk" });
      this.privateKey = privateKey;
      this.cose = new Map<number, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]);
    } else if (alg === "EdDSA") {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      this.privateKey = privateKey;
      this.cose = new Map<number, Cbor>([[1, 1], [3, -8], [-1, 6], [-2, Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url")]]);
    } else {
      const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const jwk = publicKey.export({ format: "jwk" });
      this.privateKey = privateKey;
      this.cose = new Map<number, Cbor>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n!, "base64url")], [-2, Buffer.from(jwk.e!, "base64url")]]);
    }
  }

  get id(): string {
    return b64u(this.credentialId);
  }

  /** Makes the same key hash another RP ID, as a phishing page that relays a real credential would. */
  rpIDOverride?: string;

  private get rpID(): string {
    return this.rpIDOverride ?? this.o.rpID ?? "getmental.dev";
  }

  private clientData(type: string, challenge: string, origin?: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin: origin ?? this.o.origin ?? "https://app.getmental.dev", crossOrigin: false }));
  }

  /** Answers `navigator.credentials.create` with a `none` attestation. */
  register(options: Creation, over: { origin?: string } = {}) {
    this.userHandle = options.user.id;
    const coseBytes = cbor(this.cose);
    const credLen = Buffer.alloc(2);
    credLen.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([sha256(this.rpID), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), credLen, this.credentialId, coseBytes]);
    const attestation = cbor(new Map<string, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: b64u(this.clientData("webauthn.create", options.challenge, over.origin)),
        attestationObject: b64u(attestation),
        transports: ["internal"],
      },
    };
  }

  /** Answers `navigator.credentials.get`. `counter` overrides the reported sign count. */
  assert(options: Request, over: { origin?: string; counter?: number } = {}) {
    this.counter = over.counter ?? this.counter + 1;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.counter);
    const authData = Buffer.concat([sha256(this.rpID), Buffer.from([0x05]), count]);
    const clientData = this.clientData("webauthn.get", options.challenge, over.origin);
    const data = Buffer.concat([authData, sha256(clientData)]);
    const signature = this.o.alg === "EdDSA" ? sign(null, data, this.privateKey) : sign("sha256", data, this.privateKey);
    return {
      id: this.id,
      rawId: this.id,
      type: "public-key",
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: b64u(clientData),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
        userHandle: this.userHandle,
      },
    };
  }
}
