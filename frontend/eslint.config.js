import eslint from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['dist/**', 'coverage/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ...reactHooks.configs.flat.recommended,
    files: ['**/*.{ts,tsx}'],
    rules: { ...reactHooks.configs.flat.recommended.rules, 'no-undef': 'off' },
  },
  { files: ['jest.config.cjs'], languageOptions: { globals: { module: 'readonly' } } },
);
