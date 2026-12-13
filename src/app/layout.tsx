import type { Metadata } from "next";

import { Footer } from "@/components/layout/footer";
import { Navbar } from "@/components/layout/navbar";
import { ExpertStatusProvider } from "@/components/expert/expert-status-provider";
import { AccountRestrictionBanner } from "@/components/auth/account-restriction-banner";
import { AuthProvider } from "@/components/providers/auth-provider";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { cn } from "@/lib/utils";
import { AQUAVEDA_DESCRIPTION, SITE_URL } from "@/lib/seo";

import "./globals.css";

export const metadata: Metadata = {
  metadataBase: SITE_URL,
  title: {
    default: "AquaVeda",
    template: "%s | AquaVeda",
  },
  description: AQUAVEDA_DESCRIPTION,
  openGraph: {
    title: "AquaVeda",
    description: AQUAVEDA_DESCRIPTION,
    url: SITE_URL,
    type: "website",
    siteName: "AquaVeda",
  },
  twitter: {
    card: "summary",
    title: "AquaVeda",
    description: AQUAVEDA_DESCRIPTION,
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={cn(
          "flex min-h-screen flex-col",
        )}
      >
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
        >
          <AuthProvider>
            <ExpertStatusProvider>
              <Navbar />
              <AccountRestrictionBanner />
              <main className="flex-1">{children}</main>
              <Footer />
            </ExpertStatusProvider>
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
