/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  // @eneris/push-receiver speaks the Firebase MCS protocol over a raw TCP
  // socket using Node's `net`, `tls`, `dns`, `crypto` and a protobuf runtime.
  // None of that can run in Next's edge bundle, so leave it as a Node-only
  // external — the module is only required at runtime via the dynamic
  // import inside src/lib/riot/fcm.ts, so the edge chunks never load it.
  serverExternalPackages: ['@eneris/push-receiver'],
};
export default nextConfig;
