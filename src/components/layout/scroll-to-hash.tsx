"use client";

import { useEffect } from "react";

/**
 * Applies the URL fragment once, after hydration.
 *
 * Why: this page streams. `loading.tsx` is sent first and the real content is
 * emitted inside a hidden Suspense container, then swapped into place. A shared
 * link such as `/explore/<id>#discussion-heading` is therefore resolved by the
 * browser while its target is still hidden or absent, and nothing re-applies the
 * fragment once the content is visible, so the link lands at the top of the page.
 * By the time an effect runs the content is committed and laid out, so
 * `scrollIntoView` honors `scroll-margin-top` (the sticky navbar).
 *
 * Scope: runs once per mount, only when a fragment is present and names an
 * existing element; never scrolls otherwise and never re-applies on later
 * renders (it must not fight the reader). Client-side hash navigations are
 * handled by the browser/router as before. Renders nothing.
 */
export function ScrollToHash() {
  useEffect(() => {
    const raw = window.location.hash.slice(1);
    if (!raw) return;
    let id = raw;
    try {
      id = decodeURIComponent(raw);
    } catch {
      // malformed escape: fall back to the raw fragment
    }
    // After the first paint so the target has its final box.
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView();
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return null;
}
