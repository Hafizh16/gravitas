// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Transcendental Math functions are not bitwise-identical across JS engines (PHYSICS §6). */
const bannedMath = [
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'exp',
  'expm1',
  'log',
  'log1p',
  'log2',
  'log10',
  'pow',
  'cbrt',
  'hypot',
  'random',
].map((property) => ({
  object: 'Math',
  property,
  message: 'Use physics/dmath.ts (deterministic) or physics/rng.ts inside /physics.',
}));

export default tseslint.config(
  { ignores: ['node_modules', 'dist', 'coverage', '.venv'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { parserOptions: { projectService: false } },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/physics/**/*.ts'],
    rules: {
      'no-restricted-properties': ['error', ...bannedMath],
      'no-restricted-syntax': [
        'error',
        {
          selector: "BinaryExpression[operator='**']",
          message: 'Exponentiation may call pow(); use dmath or explicit products in /physics.',
        },
        {
          selector: "AssignmentExpression[operator='**=']",
          message: 'Exponentiation may call pow(); use dmath or explicit products in /physics.',
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['three', 'three/*'], message: 'Physics must not depend on rendering.' },
            {
              group: ['**/render/**', '**/ui/**', '**/audio/**', '**/app/**'],
              message: 'Physics is a pure module (no rendering, UI, audio or app imports).',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'Date', message: 'Wall-clock time must not influence physics (PHYSICS §6).' },
      ],
    },
  },
);
