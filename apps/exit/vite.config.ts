import { defineConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/*
 * One self-contained file, so it runs saved to a phone or a laptop and opened from there, with
 * no server and nothing fetched but the networks' own answers. The policy below is tightened by
 * scripts/hash.mjs after the build: the inline script and style are pinned by their hashes.
 */
const CSP = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'font-src data:', 'img-src data:',
  'connect-src https: http://localhost:* http://127.0.0.1:*', "base-uri 'none'", "form-action 'none'",
].join('; ');

function policy(): Plugin {
  return {
    name: 'exit-csp',
    apply: 'build',
    transformIndexHtml: (html) => html.replace('<meta charset="utf-8" />', `<meta charset="utf-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  };
}

export default defineConfig({
  base: './',
  plugins: [policy(), viteSingleFile()],
  build: {
    target: 'es2022',
    cssTarget: ['chrome111', 'edge111', 'firefox115', 'safari16.4', 'ios16.4'],
    assetsInlineLimit: () => true,
  },
  server: { port: 5188, strictPort: true },
});
