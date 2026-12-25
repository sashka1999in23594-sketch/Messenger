// Сборка сервера в один ESM-файл (зависимости из node_modules остаются внешними,
// а workspace-пакеты @omni/* встраиваются — они поставляются исходниками TS).
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {}).filter((d) => !d.startsWith('@omni/'));

await build({
  entryPoints: ['src/index.ts', 'src/db/seed.ts', 'src/db/migrate-cli.ts', 'src/db/maintain.ts'],
  outdir: 'dist',
  outbase: 'src',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: [...external, 'node:*'],
  // __dirname и __filename нужны библиотеке шифрования: без них собранный сервер падает на старте
  banner: {
    js: "import { createRequire } from 'node:module'; import { fileURLToPath as __toPath } from 'node:url'; const require = createRequire(import.meta.url); const __filename = __toPath(import.meta.url); const __dirname = __toPath(new URL('.', import.meta.url));",
  },
  logLevel: 'info',
});
