/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ["better-sqlite3", "playwright", "playwright-core"],
  reactStrictMode: true,
};

export default nextConfig;
