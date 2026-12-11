export type UserId = string & { readonly __brand: "UserId" };

export interface AuthenticatedPrincipal {
  readonly userId: UserId;
  readonly subject: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly scopes: ReadonlySet<string>;
}

export interface LichessCredential {
  readonly lichessUserId: string;
  readonly username: string;
  readonly encryptedAccessToken: string;
  readonly grantedScopes: readonly string[];
  readonly connectedAt: Date;
  readonly revokedAt?: Date;
}

export interface OAuthStateRecord {
  readonly stateHash: string;
  readonly userId: UserId;
  readonly encryptedCodeVerifier: string;
  readonly requestedScopes: readonly string[];
  readonly redirectAfterConnect: string;
  readonly expiresAt: Date;
  readonly consumedAt?: Date;
}

export function asUserId(value: string): UserId {
  if (!/^usr_[A-Za-z0-9_-]{20,64}$/.test(value)) throw new TypeError("Invalid internal user ID");
  return value as UserId;
}
