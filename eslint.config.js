import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * Flat config for the frontend; `npm run lint` covers `src/`, `e2e/` and `scripts/`.
 *
 * Every rule below that reports only pre-existing violations stays at `warn`, so this gate fails
 * on new errors without turning the whole tree red in the pull request that adds it. Each downgrade
 * carries its reason; a downgrade with no reason is a mistake.
 */
export default tseslint.config(
  {
    ignores: [
      "artifacts/",
      "coverage/",
      "dist/",
      "node_modules/",
      "playwright-report/",
      "test-results/",
      // Generated from the pinned OpenAPI document; `npm run sync-api:check` owns this file.
      "src/shared/api/v1-contract.ts",
      // Standalone MCP tooling with its own package, configuration and test suite.
      "tools/",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    rules: {
      // `console.error` and `console.warn` report real failures; the rest is debug output.
      "no-console": ["warn", { allow: ["error", "warn"] }],

      // 128 existing uses of `any`, most of them in the React Flow props. Tightening them is a
      // separate change; as an error it would block every pull request until that lands.
      "@typescript-eslint/no-explicit-any": "warn",
      // 47 existing unused variables and arguments, several kept deliberately for a handler's
      // signature. Reported, not enforced, until they are cleaned up.
      "@typescript-eslint/no-unused-vars": "warn",
      // One empty interface that extends a React Flow type; the alias form has to wait for a
      // change that can re-check every consumer.
      "@typescript-eslint/no-empty-object-type": "warn",

      // React Compiler rules: the source predates the compiler, so these report patterns the
      // code already ships. Enabled as warnings, which is what surfaces them without a freeze.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/incompatible-library": "warn",
      "react-hooks/exhaustive-deps": "warn",

      // The edge-label sanitizer strips control characters on purpose, so `\x00-\x1f` in its
      // regular expression is what the code means.
      "no-control-regex": "warn",
      // `prefer-const` and `preserve-caught-error` each report once in `e2e/`, which this change
      // deliberately leaves untouched.
      "prefer-const": "warn",
      "preserve-caught-error": "warn",
    },
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ["e2e/**/*.{ts,mjs}", "scripts/**/*.mjs", "*.config.{js,mjs,ts}", "vite.config.ts"],
    languageOptions: { globals: globals.node },
  },
);
