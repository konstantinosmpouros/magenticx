/**
 * The user's own account: Edit profile, and Delete account (plan 32) —
 * status, request, cancel, and re-authentication.
 *
 * A request needs a recent Microsoft sign-in and the account's email typed
 * back; the server checks both, whatever the UI did. Requesting signs every
 * device out — this one included — so the caller leaves the app afterwards.
 */
import type { AccountDeletionStatus, UserProfile } from "../types";
import { requestJson, requestVoid } from "../http";
import { normalizeUserProfile } from "../utils";
import { AccountDeletionStatusSchema } from "../schemas";
import { ACCOUNT_BASE_PATH, AUTH_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

const deletionUrl = (userId: string) => `${ACCOUNT_BASE_PATH}/${encodeURIComponent(userId)}/deletion`;

// Change the name the app shows; `null` goes back to the name Microsoft sends.
export async function updateProfileName(userId: string, displayName: string | null): Promise<UserProfile> {
  const data = await requestJson(`${ACCOUNT_BASE_PATH}/${encodeURIComponent(userId)}/profile`, {
    method: "PATCH",
    csrf: true,
    body: { displayName },
    errorMessages: {
      422: i18n.t("common:errors.api.nameCanTUsedUse"),
      429: i18n.t("common:errors.api.tooManyChangesPleaseTry"),
    },
    fallbackMessage: i18n.t("common:errors.api.couldNotSaveName"),
  });
  return normalizeUserProfile(asRecord(data));
}

// Keep the welcome's "What brings you here?" answer (plan 49): interest ids,
// in the order picked. A later save replaces the earlier answer.
export async function saveWelcomeInterests(userId: string, interests: string[]): Promise<void> {
  await requestVoid(`${ACCOUNT_BASE_PATH}/${encodeURIComponent(userId)}/interests`, {
    method: "PUT",
    csrf: true,
    body: { interests },
    fallbackMessage: i18n.t("common:errors.api.couldNotSaveAnswer"),
  });
}

const avatarUrl = (userId: string) => `${ACCOUNT_BASE_PATH}/${encodeURIComponent(userId)}/avatar`;

// Set the user's photo. The bridge re-encodes it (a small square WebP, no
// metadata) — the file is never stored as sent.
export async function uploadAvatar(userId: string, photo: File): Promise<UserProfile> {
  const form = new FormData();
  form.append("photo", photo);
  const data = await requestJson(avatarUrl(userId), {
    method: "PUT",
    csrf: true,
    body: form,
    errorMessages: {
      413: i18n.t("common:errors.api.photoTooLargeUseOne"),
      422: i18n.t("common:errors.api.usePngJpegOrWebp"),
      429: i18n.t("common:errors.api.tooManyChangesPleaseTry"),
    },
    fallbackMessage: i18n.t("common:errors.api.couldNotSavePhoto"),
  });
  return normalizeUserProfile(asRecord(data));
}

// Remove the user's photo; the app goes back to initials.
export async function removeAvatar(userId: string): Promise<UserProfile> {
  const data = await requestJson(avatarUrl(userId), {
    method: "DELETE",
    csrf: true,
    errorMessages: { 429: i18n.t("common:errors.api.tooManyChangesPleaseTry") },
    fallbackMessage: i18n.t("common:errors.api.couldNotRemovePhoto"),
  });
  return normalizeUserProfile(asRecord(data));
}

function asRecord(data: unknown): Record<string, unknown> {
  return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {};
}

// Whether a deletion is pending, and whether this session may request one.
export async function getAccountDeletionStatus(userId: string): Promise<AccountDeletionStatus> {
  return requestJson(deletionUrl(userId), {
    schema: AccountDeletionStatusSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotLoadAccountStatus"),
  });
}

// Schedule the account for deletion. The response clears this browser's session.
export async function requestAccountDeletion(userId: string, confirmEmail: string): Promise<AccountDeletionStatus> {
  return requestJson(deletionUrl(userId), {
    method: "POST",
    csrf: true,
    body: { confirmEmail },
    schema: AccountDeletionStatusSchema,
    errorMessages: {
      400: i18n.t("common:errors.api.doesnTMatchAccount"),
      403: i18n.t("common:errors.api.pleaseSignAgainConfirmS"),
      409: i18n.t("common:errors.api.accountAlreadyScheduledDeletion"),
      429: i18n.t("common:errors.api.tooManyAttemptsPleaseTry"),
      503: i18n.t("common:errors.api.accountDeletionTurnedOff"),
    },
    fallbackMessage: i18n.t("common:errors.api.couldNotDeleteAccount"),
  });
}

// Cancel a pending deletion. Refused (409) once the purge has started.
export async function cancelAccountDeletion(userId: string): Promise<AccountDeletionStatus> {
  return requestJson(deletionUrl(userId), {
    method: "DELETE",
    csrf: true,
    schema: AccountDeletionStatusSchema,
    errorMessages: {
      404: i18n.t("common:errors.api.thereNoDeletionCancel"),
      409: i18n.t("common:errors.api.accountAlreadyBeingDeletedCan"),
      429: i18n.t("common:errors.api.tooManyAttemptsPleaseTry"),
    },
    fallbackMessage: i18n.t("common:errors.api.couldNotCancelDeletion"),
  });
}

// Prove it is still you: a full-page trip through Microsoft that asks for the
// password again and returns to `/?reauth=done` (or `failed`). Not a fetch —
// the browser must follow the redirects.
export function beginReauthentication(): void {
  window.location.href = `${AUTH_BASE_PATH}/oidc/login?reauth=true`;
}
