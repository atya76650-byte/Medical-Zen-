import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

const disableHmrWsPlugin = (): Plugin => ({
  name: 'disable-hmr-client-ws',
  transform(code, id) {
    if (id.includes('vite/dist/client/client.mjs')) {
      return code
        .replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled in sandbox */'
        )
        .replace(
          'else throw new SendBeforeConnectError("send was called before connect");',
          'else return;'
        )
        .replace(
          'else throw new SendBeforeConnectError("invoke was called before connect");',
          'else return;'
        );
    }
    return null;
  },
});

export default defineConfig(() => {
  return {
    plugins: [
      disableHmrWsPlugin(),
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'prompt',
        includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png'],
        manifest: {
          id: '/',
          name: 'Medical Zen',
          short_name: 'MZ',
          description: 'Mobile-first PWA for independent medical stores in India.',
          theme_color: '#0F766E',
          background_color: '#FFFFFF',
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/icon-maskable-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          navigateFallbackDenylist: [/^\/i\/.*/, /^\/api\/.*/],
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/(?:.*\.)?(?:googleapis|firebaseio|cloudfunctions)\.com\/.*/i,
              handler: 'NetworkOnly',
            },
            {
              urlPattern: /^\/api\/.*/i,
              handler: 'NetworkOnly',
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
    ],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      hmr: false as const,
      ws: false as const,
      watch: null,
    },
  };
});
