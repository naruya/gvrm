import { defineConfig } from '@rsbuild/core';

export default defineConfig({ source: { entry: { index: './demo.ts' } }, html: { template: './index.html' }, output: { target: 'web' }, server: { port: 5182, publicDir: { name: 'public' } } });
