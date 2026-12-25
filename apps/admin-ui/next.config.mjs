/** @type {import('next').NextConfig} */
const nextConfig = {
  // Emit standalone bundle on Linux/Docker or when opted in; Windows without Developer Mode blocks pnpm symlinks (EPERM).
  ...(process.env.NEXT_STANDALONE === '1' || process.platform !== 'win32'
    ? { output: 'standalone' }
    : {}),
  reactStrictMode: true,
};

export default nextConfig;
