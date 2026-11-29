import type { MetadataRoute } from "next";

import { SITE_URL } from "@/lib/seo";

/**
 * Crawler guidance for public discovery only.
 *
 * Disallow rules reduce crawler traffic; they are not access control. The
 * authenticated route group remains protected by its existing server boundary.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: ["/", "/explore", "/learn", "/act", "/community"],
      disallow: [
        "/auth/",
        "/dashboard",
        "/admin/",
        "/learn/new",
        "/learn/mine",
        "/learn/review",
        "/act/new",
        "/community/discussions/new",
        "/api/",
      ],
    },
    sitemap: new URL("/sitemap.xml", SITE_URL).toString(),
    host: SITE_URL.origin,
  };
}
