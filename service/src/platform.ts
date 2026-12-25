/** The code platforms a person can sign in with. The value is stored in `connections.provider`. */
export type Provider = "github";

/** A user token pair. Expiry and refresh fields are null for tokens that do not expire. */
export interface Tokens {
  access: string;
  accessExpiresAt: number | null;
  refresh: string | null;
  refreshExpiresAt: number | null;
}

/** A person on a code platform. The id is the key; the login can change and is for display only. */
export interface PlatformUser {
  id: string;
  login: string;
  /** Primary verified address that can receive mail. Null: the person has none. Undefined: the platform did not say. */
  email?: string | null;
}

/** What differs between code platforms. */
export interface CodePlatform {
  readonly provider: Provider;
  readonly host: string;
  /** True when this server has the credentials it needs to sign people in. */
  readonly configured: boolean;
  /** The platform page that asks the person to authorize Mental, with a PKCE S256 challenge. */
  startSignIn(state: string, challenge: string): URL;
  /** Trades the code of a finished authorization for tokens and reads who signed in. @throws PlatformError */
  finishSignIn(code: string, verifier: string): Promise<{ user: PlatformUser; tokens: Tokens }>;
  /** Trades a refresh token for a new pair. The old pair stops working. @throws PlatformError */
  refresh(refreshToken: string): Promise<Tokens>;
}

/**
 * A failed platform call. It carries only the operation and the HTTP status (0 when the request did
 * not complete), never a body, URL, header or cause: the global error handler logs whole error
 * objects, and a platform response can echo a code or a token.
 */
export class PlatformError extends Error {
  constructor(
    readonly op: "exchange" | "refresh" | "user" | "emails",
    readonly status: number,
    /** True when the platform said that this refresh token is spent or revoked. Any other failure says nothing about it. */
    readonly tokenRefused = false,
  ) {
    super(`platform ${op} ${status}`);
    this.name = "PlatformError";
  }
}
