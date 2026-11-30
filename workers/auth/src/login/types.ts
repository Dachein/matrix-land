import type { AuthLoginCandidate, AuthLoginResolution } from "../repositories/users/login.ts";
import type { WorkspaceUser } from "../types.ts";

// Login provider and confirmation payload types.
export type EmailOtpRequestBody = {
  email?: string;
  redirect?: string;
  returnTo?: string;
};

export type EmailOtpVerifyBody = {
  challengeId?: string;
  code?: string;
  redirect?: string;
};

export type OAuthStatePayload = {
  providerRevision?: number;
  linkUserId?: string;
  typ?: string;
  state?: string;
  nonce?: string;
  verifier?: string;
  redirectPath?: string;
  returnTo?: string;
  exp?: number;
};

export type LoginConfirmationPayload = {
  typ?: string;
  candidates?: AuthLoginCandidate[];
  identity?: {
    avatarUrl?: string;
    objectId?: string;
    principalName?: string;
    provider?: string;
    tenantId?: string;
  };
  reason?: AuthLoginResolution extends { reason: infer Reason } ? Reason : string;
  redirectPath?: string;
  requestId?: string;
  returnTo?: string;
  runtimeUser?: WorkspaceUser;
  exp?: number;
};
