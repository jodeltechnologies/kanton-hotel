/** @type {import('next').NextConfig} */
const desktop = process.env.KANTON_DESKTOP_BUILD === "1";
const nextConfig = {
  ...(desktop ? { output: "standalone", env: { NEXT_PUBLIC_KANTON_DESKTOP: "1" } } : {}),
  async headers() {
    return [{ source: "/sw.js", headers: [
      { key: "Content-Type", value: "application/javascript; charset=utf-8" },
      { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
      { key: "Service-Worker-Allowed", value: "/" },
    ] }];
  },
  experimental: { serverActions: { bodySizeLimit: "2mb" } },
};
export default nextConfig;
