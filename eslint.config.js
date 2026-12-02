import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

/**
 * Chyme lint configuration.
 *
 * The rules are deliberately small: type-aware correctness comes from
 * `tsc --noEmit`, and linting here only catches the mistakes a type checker
 * cannot see.
 */
export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.wrangler/**',
      'apps/web/src/theme/generated/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: {'react-hooks': reactHooks},
    rules: {
      ...reactHooks.configs.recommended.rules,
      // tsc already proves every name in a type-checked file resolves;
      // no-undef only duplicates it with browser/worker globals mismatched.
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {argsIgnorePattern: '^_', varsIgnorePattern: '^_'},
      ],
      '@typescript-eslint/consistent-type-imports': [
        'error',
        {prefer: 'type-imports', fixStyle: 'inline-type-imports'},
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-console': ['error', {allow: ['warn', 'error']}],
    },
  },
  {
    // An ambient module declaration cannot carry a top-level import without
    // turning into a module augmentation, so the type has to be pulled in
    // with an inline `import()` there.
    files: ['**/*.d.ts'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },
);
