import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // In WSL, edits that Windows apps make on /mnt drives (like E:\) fire no file events, so poll there.
  watchOptions: process.cwd().startsWith("/mnt/") ? { pollIntervalMs: 1000 } : undefined,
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
