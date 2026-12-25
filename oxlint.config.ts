import { defineConfig } from 'oxlint'
import { tanstackConfig } from '@tanstack/oxlint-config'

export default defineConfig({
  extends: [tanstackConfig],
  ignorePatterns: [
    '.output/**',
    '.vercel/**',
    'dist/**',
    'public/**',
    'prettier.config.js',
    'oxlint.config.ts',
    'src/routeTree.gen.ts',
  ],
  rules: {
    'import/no-cycle': 'off',
    'sort-imports': 'off',
    'typescript/array-type': 'off',
    'typescript/require-await': 'off',
  },
})
