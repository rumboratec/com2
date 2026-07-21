const esbuild = require('esbuild');

esbuild.buildSync({
  entryPoints: ['client-src/client.js'],
  bundle: true,
  outfile: 'public/client-bundle.js',
  format: 'iife',
  target: ['chrome90', 'firefox88', 'safari14'],
  platform: 'browser',
});

console.log('Build ok: public/client-bundle.js');
