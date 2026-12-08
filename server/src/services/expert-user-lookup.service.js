import { User } from "../models/User.js";
import { buildUserLookupFilter, userLookupPage } from "../domain/expert-user-lookup.js";
import { requireActor, requireRole } from "./authorization.js";

/**
 * Minimal identity read model for remediation grantee selection (#304).
 * Every persisted User is discoverable by an EXPERT, irrespective of role or
 * accountState. ADR-0007 permits any existing User to receive a grant.
 * Existing account-state and contribution middleware still govern recipient
 * activity. No account-state or restriction metadata is disclosed.
 */
export async function searchUsersForExpert(actorContext, { q, page = 1, limit = 10 }) {
  requireActor(actorContext);
  requireRole(actorContext, "EXPERT");

  const filter = buildUserLookupFilter(q);
  const collation = { locale: "en", strength: 2 };
  const [users, total] = await Promise.all([
    User.find(filter)
      .select("_id name role")
      .collation(collation)
      .sort({ name: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    User.countDocuments(filter).collation(collation),
  ]);

  return userLookupPage(
    users.map((user) => ({ id: String(user._id), name: user.name, role: user.role })),
    total,
    page,
    limit,
  );
}
