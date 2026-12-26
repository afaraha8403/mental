/** Types for fake-github-core.mjs, so the TypeScript Worker tests can import it. */
export interface FakeGitHubRepo {
  id: number;
  name: string;
  full_name: string;
  private: boolean;
  archived: boolean;
  owner: { id: number; login: string; type: "Organization" | "User" };
}

export interface FakeGitHub {
  handle(req: Request): Promise<Response>;
  requests: { method: string; path: string; api: boolean }[];
  addUser(o: { login: string; email?: string; verified?: boolean; emails?: { email: string; primary: boolean; verified: boolean; visibility?: string }[] }): {
    id: number;
    login: string;
  };
  user(login: string): { id: number; login: string } | undefined;
  renameUser(id: number, login: string): void;
  setEmails(id: number, emails: { email: string; primary: boolean; verified: boolean }[]): void;
  addRepo(o: { owner: string; name: string; ownerType?: "Organization" | "User"; private?: boolean }): FakeGitHubRepo;
  install(owner: string): { id: number };
  /** A new installation of the app, last in the list of installations. */
  reinstall(owner: string): void;
  /** Puts a repository last in the lists. */
  moveToEnd(fullName: string): void;
  /** Leaves the app on these repositories only. */
  selectRepos(owner: string, names: string[]): void;
  suspend(owner: string, on?: boolean): void;
  requireSso(owner: string, on?: boolean): void;
  renameRepo(fullName: string, name: string): void;
  transferRepo(fullName: string, newOwner: string, ownerType?: "Organization" | "User"): void;
  uninstall(owner: string): void;
  setPermission(fullName: string, login: string, level: "none" | "read" | "triage" | "write" | "maintain" | "admin"): void;
  autoApprove(login: string | null): void;
  approve(authorizeUrl: string, login: string): string;
  failNext(path: string, status?: number): void;
  holdNext(path: string): { reached: Promise<void>; release: () => void };
  /** Every API request fails with this answer until it is called with null. */
  setOutage(answer: { status: number; headers?: Record<string, string> } | null): void;
  setAccessTtl(seconds: number): void;
  expireAccessTokens(): void;
  tokens(): string[];
}

export function createFakeGitHub(o: { webBase: string; apiBase: string; clientId: string; clientSecret: string; callbackUrl: string }): FakeGitHub;
