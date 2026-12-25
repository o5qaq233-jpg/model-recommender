import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(__dirname, 'src');
const distDir = path.join(__dirname, 'dist');
const outHtmlPath = path.join(distDir, 'settings.html');

async function build() {
  const result = await esbuild.build({
    entryPoints: [path.join(srcDir, 'main.mjs')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    write: false,
  });

  const bundledJs = result.outputFiles[0].text;
  const css = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8');
  const htmlTemplate = fs.readFileSync(path.join(srcDir, 'index.html'), 'utf8');

  const safeJs = bundledJs.replaceAll('</script>', '<\\/script>');
  const finalHtml = htmlTemplate
    .replace('/*__INLINE_CSS__*/', () => css)
    .replace('/*__INLINE_JS__*/', () => safeJs);

  fs.mkdirSync(distDir, { recursive: true });
  fs.writeFileSync(outHtmlPath, finalHtml, 'utf8');
  console.log(
    `Built single-file UI: ${outHtmlPath} (${(Buffer.byteLength(finalHtml, 'utf8') / 1024).toFixed(1)} KB)`,
  );
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
