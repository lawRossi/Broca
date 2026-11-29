import js from '@eslint/js'
import tsParser from '@typescript-eslint/parser'
import tsPlugin from '@typescript-eslint/eslint-plugin'

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', '**/*.d.ts'] },
  ...[
    {
      files: ['packages/**/*.ts'],
      ...js.configs.recommended,
      languageOptions: {
        parser: tsParser,
        parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
      },
      plugins: { '@typescript-eslint': tsPlugin },
      rules: {
        'no-undef': 'off',
        'no-unused-vars': 'off',
        '@typescript-eslint/no-explicit-any': 'error',
      },
    },
  ],
]
