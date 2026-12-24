/**
 * eslint.config.mjs
 * ----------------------------------------------------------------------------
 * Flat ESLint config (ESLint 9+) using the official Next.js 16 rule sets.
 *
 * eslint-config-next v16 ships native flat-config arrays, so they are spread
 * directly - no FlatCompat / .eslintrc shim is needed.
 *
 * Run it with:  npm run lint
 * ----------------------------------------------------------------------------
 */

import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

const eslintConfig = [
  // Never lint build output or dependencies.
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "out/**",
      "next-env.d.ts",
      // The Python backend, including its .venv - which vendors JavaScript of
      // its own (yt-dlp ships a JS interpreter shim). Linting someone else's
      // vendored code produces warnings nobody can act on.
      "backend/**",
    ],
  },
  ...nextCoreWebVitals,
  ...nextTypeScript,
];

export default eslintConfig;
