import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  serverExternalPackages: ['mammoth', 'pptxgenjs', 'node-edge-tts', 'ws'],
};

export default nextConfig;
