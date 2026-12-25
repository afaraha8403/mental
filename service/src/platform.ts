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

/** What a person may do with a repository. */
export type Permission = "none" | "read" | "push" | "admin";

/** A repository as one person sees it. The id is the key; the name can change. */
export interface PlatformRepo {
  id: string;
  fullName: string;
  ownerId: string;
  installationId: string;
  archived: boolean;
  permission: Permission;
}

/** An installation of the Mental app that the person can see. */
export interface PlatformInstallation {
  id: string;
  ownerId: string;
  ownerLogin: string;
  suspendedAt: number | null;
  /** Set when the organization wants a new single sign-on first: its repositories are missing from the list. */
  signInUrl: string | null;
}

/** Everything a person can reach through the Mental app. */
export interface PlatformList {
  installations: PlatformInstallation[];
  /** Never holds a repository of a suspended installation, whatever the platform answers. */
  repositories: PlatformRepo[];
  /** True when there was more than Mental reads. */
  truncated: boolean;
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
  /** The repositories where the Mental app is installed, with this person's own rights. @throws PlatformError */
  repositories(token: string): Promise<PlatformList>;
  /**
   * The page where the person installs the Mental app. With a repository name that the token can see,
   * the page has only that repository selected.
   */
  installUrl(token: string | null, fullName: string | null): Promise<string>;
}

/**
 * A failed platform call. It carries only the operation and the HTTP status (0 when the request did
 * not complete), never a body, URL, header or cause: the global error handler logs whole error
 * objects, and a platform response can echo a code or a token.
 */
export class PlatformError extends Error {
  constructor(
    readonly op: "exchange" | "refresh" | "user" | "emails" | "installations" | "repositories" | "repository",
    readonly status: number,
    /** True when the platform said that this refresh token is spent or revoked. Any other failure says nothing about it. */
    readonly tokenRefused = false,
  ) {
    super(`platform ${op} ${status}`);
    this.name = "PlatformError";
  }
}
