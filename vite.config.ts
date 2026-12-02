import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import JavaScriptObfuscator from 'javascript-obfuscator';

function productionObfuscator(): Plugin {
  return {
    name: 'preelock-production-obfuscator',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (!fileName.endsWith('.js') || chunk.type !== 'chunk') continue;
        const result = JavaScriptObfuscator.obfuscate(chunk.code, {
          compact: true,
          controlFlowFlattening: true,
          controlFlowFlatteningThreshold: 0.3,
          deadCodeInjection: false,
          debugProtection: false,
          disableConsoleOutput: false,
          identifierNamesGenerator: 'hexadecimal',
          log: false,
          numbersToExpressions: true,
          renameGlobals: false,
          renameProperties: false,
          reservedStrings: ['^assets/', '^\\.\\/'],
          selfDefending: false,
          simplify: true,
          sourceMap: false,
          splitStrings: false,
          stringArray: true,
          stringArrayCallsTransform: true,
          stringArrayEncoding: ['base64'],
          stringArrayIndexShift: true,
          stringArrayRotate: true,
          stringArrayShuffle: true,
          stringArrayWrappersCount: 2,
          stringArrayWrappersChainedCalls: true,
          stringArrayWrappersType: 'function',
          stringArrayThreshold: 0.75,
          target: 'browser',
          transformObjectKeys: false,
          unicodeEscapeSequence: false,
        });
        chunk.code = result.getObfuscatedCode();
      }
    },
  };
}

export default defineConfig(({ command, mode }) => ({
  plugins: [
    react(),
    tailwindcss(),
    ...(command === 'build' && mode === 'production' && !process.env.VITEST
      ? [productionObfuscator()]
      : []),
  ],
  server: { port: 1420, strictPort: true },
  clearScreen: false,
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'browser-extension/**/*.test.js'],
    environment: 'jsdom',
    setupFiles: './src/tests/setup.ts',
    css: false,
  },
}));
