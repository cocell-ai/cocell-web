import { spawnSync } from 'node:child_process';
import { defineConfig } from 'vite';

const revision = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' });
const version = process.env.COCELL_WEB_VERSION || (revision.status === 0 ? revision.stdout.trim() : null);

export default defineConfig({
  define: { __WEB_VERSION__: JSON.stringify(version) },
  plugins: [{
    name: 'web-version',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ version }) });
    },
  }],
  resolve: { dedupe: ['react', 'react-dom'] },
});
