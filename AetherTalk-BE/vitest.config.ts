import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    fileParallelism: false, // tests share one Postgres test database
    testTimeout: 15000,
    hookTimeout: 30000,
  },
});
