/** @type {import('next').NextConfig} */
function resolveBackendOrigin(raw) {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid KAVRAIL_BACKEND_URL protocol: ${parsed.protocol}`);
  }
  return trimmed.replace(/\/+$/, '');
}

const backendOrigin = resolveBackendOrigin(
  process.env.KAVRAIL_BACKEND_URL || process.env.NEXT_PUBLIC_API_BASE_URL,
);

const nextConfig = {
  // Emit standalone bundle on Linux/Docker or when opted in; Windows without Developer Mode blocks pnpm symlinks (EPERM).
  ...(process.env.NEXT_STANDALONE === '1' || process.platform !== 'win32'
    ? { output: 'standalone' }
    : {}),
  reactStrictMode: true,
  async rewrites() {
    if (!backendOrigin) return [];
    return [
      { source: '/api/:path*', destination: `${backendOrigin}/api/:path*` },
      { source: '/v1/:path*', destination: `${backendOrigin}/v1/:path*` },
      { source: '/healthz', destination: `${backendOrigin}/healthz` },
      { source: '/metrics', destination: `${backendOrigin}/metrics` },
    ];
  },
};

export default nextConfig;
