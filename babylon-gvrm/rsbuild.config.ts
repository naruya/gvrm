import { defineConfig } from '@rsbuild/core';

export default defineConfig({
  source: { entry: { index: './src/demo.ts' } },
  html: { template: './index.html' },
  output: { overrideBrowserslist: ['chrome >= 113', 'firefox >= 141', 'safari >= 26'] },
  server: { port: 5180, publicDir: { copyOnBuild: false } },
});
