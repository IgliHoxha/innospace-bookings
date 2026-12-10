// Set only by the pipeline's image build: its release waits for the same lint in the checks.
const lintedInCi = process.env.SKIP_BUILD_CHECKS === "1";

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Never skipped: only the build's type pass holds a page's props to Next's signature.
  typescript: { ignoreBuildErrors: false },
  eslint: { ignoreDuringBuilds: lintedInCi },
  // Self-contained server bundle for a small Docker image.
  output: "standalone",
  // Don't bundle the native sqlite module: keep it external so its .node binary loads.
  serverExternalPackages: ["better-sqlite3"],

  // Every image is a plain <img>, so the optimiser never runs and the excludes below can drop sharp (34 MB).
  images: { unoptimized: true },
  // Traced into the standalone output but never loaded at runtime: sharp, and TypeScript (only `next dev` uses it).
  outputFileTracingExcludes: {
    "*": [
      "node_modules/@img/**",
      "node_modules/sharp/**",
      "node_modules/typescript/**",
    ],
  },

  // Cache-Control for the Cloudflare edge (`s-maxage`) and the visitor's disk (`max-age`). Only static files may be kept.
  async headers() {
    const noStore = [{ key: "Cache-Control", value: "no-store" }];
    const unversionedAsset = [
      {
        key: "Cache-Control",
        value:
          "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
      },
    ];
    return [
      {
        // Gmail's proxy refetches this per recipient; the URL carries `?v=N` (LOGO_VERSION in email.ts), so a year is safe.
        source: "/logo-mark.svg",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, s-maxage=31536000, immutable",
          },
        ],
      },
      // The email footer's credit mark, versioned the same way (CREDIT_MARK_VERSION).
      {
        source: "/stackrover-mark.png",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400, s-maxage=31536000, immutable",
          },
        ],
      },
      // Unversioned, so a day at the edge and a background refresh after it.
      { source: "/logo.svg", headers: unversionedAsset },
      { source: "/favicon.png", headers: unversionedAsset },
      // Stated explicitly so a broad "cache everything" rule at Cloudflare can't serve one admin's dashboard to another.
      { source: "/", headers: noStore },
      { source: "/dashboard/:path*", headers: noStore },
      { source: "/login", headers: noStore },
      // Shows a booking to whoever holds the link, so no cache may keep it.
      { source: "/cancel/:path*", headers: noStore },
      { source: "/api/:path*", headers: noStore },
    ];
  },
};

export default nextConfig;
