// The screens' tests (`npm run test:ui`), in Chromium like the overlay's.
// vitest.config.ts is the pinned contract suite and runs only tests/overlay.
import { defineBrowserCommand, playwright } from '@vitest/browser-playwright';
import type { Page } from 'playwright';
import { defineConfig, mergeConfig } from 'vitest/config';
import app from './vite.config';

export default mergeConfig(
  app,
  defineConfig({
    test: {
      include: ['tests/ui/**/*.test.ts', 'tests/ui/**/*.test.svelte.ts'],
      testTimeout: 30_000,
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        instances: [{ browser: process.env.VTO_TEST_WEBKIT === '1' ? 'webkit' : 'chromium' }],
        commands: {
          // The visual checks emulate a reading preference Playwright only
          // exposes on the page (there is no in-page API for it).
          emulateMedia: defineBrowserCommand(async (context, media: { reducedMotion?: 'reduce' | 'no-preference' }) => {
            const page = (context.provider.getCommandsContext(context.sessionId) as { page: Page }).page;
            await page.emulateMedia(media);
          }),
        },
      },
    },
  }),
);
