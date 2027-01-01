import { defineConfig } from 'vitest/config'
import path from 'path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'

const devProxyTarget = process.env.VITE_DEV_PROXY_TARGET

function figmaAssetResolver() {
  return {
    name: 'figma-asset-resolver',
    resolveId(id: string) {
      if (id.startsWith('figma:asset/')) {
        const filename = id.replace('figma:asset/', '')
        return path.resolve(__dirname, 'src/assets', filename)
      }
    },
  }
}

export default defineConfig({
  plugins: [
    figmaAssetResolver(),
    // The React and Tailwind plugins are both required for Make, even if
    // Tailwind is not being actively used – do not remove them
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      // Alias @ to the src directory
      '@': path.resolve(__dirname, './src'),
    },
  },

  // File types to support raw imports. Never add .css, .tsx, or .ts files to this.
  assetsInclude: ['**/*.svg', '**/*.csv'],

  server: devProxyTarget ? {
    allowedHosts: ['frontend'],
    proxy: {
      '/api': {
        target: devProxyTarget,
        changeOrigin: true,
        // The SignalR hub upgrades to WebSocket; without this the dev proxy leaves the
        // handshake hanging and the live status channel never opens.
        ws: true,
      },
    },
  } : undefined,

  // Vitest configuration
  // Two projects: the React app suite runs in jsdom with the Testing Library setup, while the
  // Node-only scripts under scripts/project-scan run in the node environment with no DOM setup.
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: 'src',
          globals: true,
          environment: 'jsdom',
          setupFiles: ['./src/__tests__/setup.ts'],
          include: ['src/**/*.{test,spec}.{ts,tsx}'],
        },
      },
      {
        extends: true,
        test: {
          name: 'scripts',
          globals: true,
          environment: 'node',
          include: ['scripts/project-scan/**/*.test.*'],
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reportsDirectory: 'coverage',
      reporter: ['text', 'json-summary', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.{test,spec}.{ts,tsx}',
        'src/__tests__/**',
        'src/**/*.d.ts',
        'src/shared/api/v1-contract.ts',
      ],
    },
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
})
