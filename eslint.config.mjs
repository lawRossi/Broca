import js from '@eslint/js'
import tsParser from '@typescript-eslint/parser'
import tsPlugin from '@typescript-eslint/eslint-plugin'

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', '**/*.d.ts'] },
  ...[
    {
      // Task 3.1: 内置扩展与共享包同一套规则（显式 any / no-undef 等），
      // 否则 `extensions/` 会成为绕过 strict lint 的通道。
      files: ['packages/**/*.ts', 'extensions/**/*.ts', 'broca-desktop-voice/src/**/*.ts'],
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
