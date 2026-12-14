import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // In WSL, edits that Windows apps make on /mnt drives (like E:\) fire no file events, so poll there.
  watchOptions: process.cwd().startsWith("/mnt/") ? { pollIntervalMs: 1000 } : undefined,
  // The dev server refuses its dev resources (HMR, chunks) to other origins: let a Cloudflare quick tunnel through.
  allowedDevOrigins: ["*.trycloudflare.com"],
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
