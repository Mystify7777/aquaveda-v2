import { Badge } from "@/components/ui/badge";
import { stateLabel, stateTone } from "@/lib/accounts/presentation";

/** State as visible text (never color alone). */
/** `state` is untrusted API data: absent/unknown renders the neutral "Unknown state" badge (see presentation.ts). */
export function AccountStateBadge({ state }: { state: unknown }) {
  return <Badge variant={stateTone(state)}>{stateLabel(state)}</Badge>;
}
