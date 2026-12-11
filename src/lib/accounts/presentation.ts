import type { AdminAccountEntry, AdminAccountRestriction } from "@/lib/api/types/accounts";
import { formatDate, formatDateTime } from "@/lib/format-date";

/** Plain-language labels for the account governance surface. Text, never color alone. */
const STATE_LABELS: Readonly<Record<string, string>> = {
  ACTIVE: "Active",
  MUTED: "Muted",
  HARD_SUSPENDED: "Suspended",
  DELETION_PENDING: "Deletion pending",
  PERMANENTLY_DELETED: "Permanently deleted",
};

const ROLE_LABELS: Readonly<Record<string, string>> = { USER: "User", EXPERT: "Expert", ADMIN: "Admin" };

const ACTION_LABELS: Readonly<Record<string, string>> = {
  MUTE: "Muted",
  MUTE_LIFTED: "Mute lifted",
  HARD_SUSPEND: "Suspended",
  SUSPENSION_LIFTED: "Suspension lifted",
  APPEAL_SUBMITTED: "Appeal submitted",
  APPEAL_RESOLVED: "Appeal resolved",
  ACCOUNT_DELETION_REQUESTED: "Deletion requested",
  ACCOUNT_RECOVERED: "Account recovered",
  ACCOUNT_PERMANENTLY_DELETED: "Permanently deleted",
  EXPERT_REVOKED: "Expert status revoked",
  EXPERT_RESTORED: "Expert status restored",
};

const own = (table: Readonly<Record<string, string>>, key: string) =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/**
 * The values these helpers receive come from an API response and from persisted records, so they are UNTRUSTED at
 * runtime whatever the TypeScript interfaces say (a legacy record can lack a field; a newer backend can send a value
 * this build does not know). Every helper therefore accepts `unknown`:
 *
 *  - absent, null, empty, whitespace-only or non-string  -> an explicit neutral label ("Unknown state", ...)
 *  - a non-empty string this build does not know          -> humanized, as before (a future state still reads sensibly)
 *
 * Never an invented role/state and never the literal text "undefined" / "null".
 */
const present = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const humanize = (raw: string) => {
  const text = raw.toLowerCase().replace(/_/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export const UNKNOWN_ROLE_LABEL = "Unknown role";
export const UNKNOWN_STATE_LABEL = "Unknown state";
export const UNKNOWN_ACTION_LABEL = "Unknown action";

export const roleLabel = (role: unknown): string => {
  const key = present(role);
  return key === null ? UNKNOWN_ROLE_LABEL : (own(ROLE_LABELS, key) ?? humanize(key));
};
export const stateLabel = (state: unknown): string => {
  const key = present(state);
  return key === null ? UNKNOWN_STATE_LABEL : (own(STATE_LABELS, key) ?? humanize(key));
};
export const actionLabel = (action: unknown): string => {
  const key = present(action);
  return key === null ? UNKNOWN_ACTION_LABEL : (own(ACTION_LABELS, key) ?? humanize(key));
};

/** History states are account states, or roles for Expert actions. */
export const transitionStateLabel = (value: unknown): string => {
  const key = present(value);
  return key === null ? UNKNOWN_STATE_LABEL : (own(STATE_LABELS, key) ?? own(ROLE_LABELS, key) ?? humanize(key));
};

export type BadgeTone = "outline" | "verified" | "warning" | "critical";

/** An unknown, absent or malformed state gets the NEUTRAL tone: colour is never implied for a value we cannot interpret. */
export function stateTone(state: unknown): BadgeTone {
  switch (present(state)) {
    case "ACTIVE":
      return "verified";
    case "MUTED":
    case "DELETION_PENDING":
      return "warning";
    case "HARD_SUSPENDED":
      return "critical";
    default:
      return "outline";
  }
}

/** One-line restriction status, or null when the account has none. */
export function restrictionSummary(restriction: AdminAccountRestriction | null): string | null {
  if (!restriction) return null;
  if (restriction.kind === "INDEFINITE") return "No end date";
  const when = restriction.expiresAt ? formatDateTime(restriction.expiresAt) : "";
  if (restriction.lapsed) {
    return when ? `Expired ${when}; not yet lifted` : "Expired; not yet lifted";
  }
  return when ? `Until ${when}` : "Temporary";
}

export function deletionSummary(entry: Pick<AdminAccountEntry, "deletionPending" | "deletionRequestedAt">) {
  if (!entry.deletionPending) return null;
  return entry.deletionRequestedAt ? `Deletion requested ${formatDate(entry.deletionRequestedAt)}` : "Deletion pending";
}
