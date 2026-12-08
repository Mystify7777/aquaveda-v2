import { apiRequest } from "./client";
import { buildApiUrl } from "./config";

export interface ExpertUserIdentity {
  id: string;
  name: string;
  role: "USER" | "EXPERT" | "ADMIN";
}

export interface ExpertUserLookupPage {
  items: ExpertUserIdentity[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export function searchUsersForExpert(q: string, init?: { signal?: AbortSignal }) {
  return apiRequest<ExpertUserLookupPage>(
    buildApiUrl("/api/v1/identity/users", { q, page: 1, limit: 10 }),
    { cache: "no-store", signal: init?.signal },
  );
}
