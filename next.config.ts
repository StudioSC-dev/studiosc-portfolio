import type { NextConfig } from "next";
import createMDX from "@next/mdx";

const isVercel = !!process.env.VERCEL;

const contentSecurityPolicy = `
  default-src 'self';
  script-src 'self' 'unsafe-inline' 'unsafe-eval' https://plausible.io;
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: https:;
  font-src 'self' data:;
  connect-src 'self' https://plausible.io https://vitals.vercel-insights.com;
  frame-ancestors 'none';
  object-src 'none';
  base-uri 'self';
  form-action 'self';
  ${isVercel ? "upgrade-insecure-requests;" : ""}
`
  .replace(/\s{2,}/g, " ")
  .trim();

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=()",
  },
  ...(isVercel
    ? [
        {
          key: "Strict-Transport-Security",
          value: "max-age=63072000; includeSubDomains; preload",
        },
      ]
    : []),
];

const nextConfig: NextConfig = {
  // Extra hosts that may load the dev server (say, a phone on the LAN), as a
  // comma-separated DEV_ORIGINS. Empty when unset, so no address is committed.
  allowedDevOrigins: (process.env.DEV_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  pageExtensions: ["ts", "tsx", "js", "jsx", "md", "mdx"],
  images: {
    // Every next/image source goes through lib/cloudinary-loader.ts,
    // Cloudinary's own transforms; local photos are resolved on the server by
    // lib/image-loader.ts, so the photo manifest stays out of the client
    // bundle. Vercel's metered optimiser (/_next/image) is never used.
    loader: "custom",
    loaderFile: "./lib/cloudinary-loader.ts",
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
        pathname: "/dg0t8ipwi/**",
      },
    ],
  },
  async redirects() {
    return [
      // The combined list is retired: Writing is two views, and /blog opens the first.
      { source: "/blog", destination: "/blog/work", permanent: true },
      // The two resume PDFs are gone: their old URLs lead to the person pages.
      {
        source: "/resumes/seth-cv.pdf",
        destination: "/seth",
        permanent: true,
      },
      {
        source: "/resumes/christine-cv.pdf",
        destination: "/christine",
        permanent: true,
      },
    ];
  },
  async rewrites() {
    return {
      // Next matches public/ files, dotfiles included, before any route, then
      // answers a dotfile with a 500. Send dot paths under /blog to a slug the
      // post route rejects, so the site's own 404 answers instead.
      beforeFiles: [
        { source: "/blog/:dot(\\..*)", destination: "/blog/_dotfile" },
      ],
    };
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
};

const withMDX = createMDX({
  options: {
    remarkPlugins: [],
    rehypePlugins: [],
  },
});

export default withMDX(nextConfig);
