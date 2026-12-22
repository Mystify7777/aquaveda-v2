import type { ReactNode } from "react";

/**
 * In-page skip link: visually hidden until it receives keyboard focus, then a
 * visible, ringed control. Targets an element id on the same page (the target
 * should be focusable, e.g. `tabIndex={-1}`, so focus moves with the scroll).
 * Server Component; same visual contract as Explore's "Skip map to issue list".
 */
export function SkipLink({ href, children }: { href: `#${string}`; children: ReactNode }) {
  return (
    <a
      href={href}
      className="bg-background focus:ring-ring sr-only w-fit rounded-md px-3 py-2 text-sm focus:not-sr-only focus:ring-2"
    >
      {children}
    </a>
  );
}
