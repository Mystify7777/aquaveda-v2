import { UserText } from "@/components/content/user-text";
import { isLongDescription } from "@/lib/issues/description";
import { cn } from "@/lib/utils";

/**
 * The reporter's description. Short text renders exactly as `UserText` always
 * has (no control added). Long text (estimate in `lib/issues/description`) is
 * clamped to roughly 12 lines and gets a native `<details>` toggle:
 *
 *  - ONE copy of the text, always in the accessibility tree: the clamp is
 *    visual (`max-height` + overflow + fade), so assistive technology reads the
 *    whole description whether or not it is expanded.
 *  - The `<details>` contains only its `<summary>`; it directly follows the
 *    text, which un-clamps through `has-[+details[open]]`. Native keyboard
 *    behavior (Tab, Enter/Space), no JavaScript, no state, no layout shift.
 *  - Rendering stays `UserText`'s: untrusted text, no HTML, same whitespace.
 * Server Component.
 */
const CLAMPED =
  "max-h-[17rem] overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)]";
const UNCLAMPED = "has-[+details[open]]:max-h-none has-[+details[open]]:[mask-image:none]";

export function IssueDescription({ text }: { text: unknown }) {
  if (!isLongDescription(text)) return <UserText text={text} />;

  return (
    <div data-slot="issue-description">
      <div data-slot="description-clamp" className={cn(CLAMPED, UNCLAMPED)}>
        <UserText text={text} />
      </div>
      <details className="group/description mt-2">
        <summary className="focus-visible:ring-ring w-fit cursor-pointer rounded-sm text-sm font-medium underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:outline-none">
          <span className="group-open/description:hidden">Show full description</span>
          <span className="hidden group-open/description:inline">Show less</span>
        </summary>
      </details>
    </div>
  );
}
