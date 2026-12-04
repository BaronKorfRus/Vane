import path from 'node:path';
import pkg from './package.json' with { type: 'json' };

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  images: {
    remotePatterns: [
      {
        hostname: 's2.googleusercontent.com',
      },
    ],
  },
  serverExternalPackages: [
    'pdf-parse',
    'playwright',
    'officeparser',
    'file-type',
    // Нативная библиотека распознавания речи: koffi грузит .so через dlopen,
    // поэтому пакет должен остаться внешним и попасть в standalone как есть.
    'transcribe-cpp',
    'koffi',
  ],
  outputFileTracingIncludes: {
    '/api/**': [
      './node_modules/@napi-rs/canvas/**',
      './node_modules/@napi-rs/canvas-linux-x64-gnu/**',
      './node_modules/@napi-rs/canvas-linux-x64-musl/**',
      // koffi грузит .node по вычисляемому пути: без явного glob нативная
      // библиотека не попадает в standalone, и распознавание падает в 503.
      './node_modules/koffi/**',
      './node_modules/@koromix/**',
    ],
    // Ключ маршрута: то же самое, чтобы standalone точно захватил
    // распознавание речи даже при изменении правила /api/**.
    '/api/transcribe': [
      './node_modules/transcribe-cpp/**',
      './node_modules/@transcribe-cpp/**',
      './node_modules/koffi/**',
      './node_modules/@koromix/**',
    ],
  },
  env: {
    NEXT_PUBLIC_VERSION: pkg.version,
  },
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
