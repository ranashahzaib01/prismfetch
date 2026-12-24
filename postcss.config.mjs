/**
 * postcss.config.mjs
 * ----------------------------------------------------------------------------
 * Tailwind CSS v4 is wired in through its dedicated PostCSS plugin.
 * There is no tailwind.config.js in v4 - theme tokens live in app/globals.css.
 * ----------------------------------------------------------------------------
 */
const config = {
  plugins: ["@tailwindcss/postcss"],
};

export default config;
