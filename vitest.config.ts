import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts', 'src/**/*.test.ts'],
    // Adresse volontairement inexistante : les tests ne peuvent pas atteindre la base réelle
    env: { VITE_SUPABASE_URL: 'http://supabase.invalid', VITE_SUPABASE_PUBLISHABLE_KEY: 'test' },
    testTimeout: 60000,
  },
});
