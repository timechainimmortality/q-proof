// The Q-Proof engine for the Chrome extension, built from the same source as the phone engine
// (companion-ios/engine/src/engine.ts), with LavaMoat: every npm package runs in its own SES
// compartment and gets only the globals and packages listed in lavamoat/webpack/policy.json.
const path = require('path');
const webpack = require('webpack');
const LavaMoatPlugin = require('@lavamoat/webpack');

const root = path.resolve(__dirname, '../..');
module.exports = {
  mode: 'production',
  target: 'web',
  devtool: false,
  entry: path.join(root, 'companion-ios/engine/src/engine.ts'),
  output: {
    path: path.join(__dirname, 'dist'),
    filename: 'qproof-engine.js',
    library: { name: 'QProofEngine', type: 'var' },
    clean: true,
  },
  resolve: {
    extensions: ['.ts', '.js', '.mjs', '.json'],
    extensionAlias: { '.js': ['.ts', '.js'] },
    modules: [
      path.join(root, 'core/node_modules'),
      path.join(root, 'companion-ios/engine/node_modules'),
      path.join(root, 'companion/node_modules'),
      'node_modules',
    ],
    mainFields: ['browser', 'module', 'main'],
    conditionNames: ['browser', 'import', 'default'],
    fallback: { buffer: require.resolve('buffer/') },
    // All @noble cryptography comes from one local package (crypto-block), so LavaMoat puts it in one compartment.
    alias: Object.fromEntries(require('fs').readFileSync(path.join(__dirname, 'crypto-block/src/entries.txt'), 'utf8')
      .trim().split('\n').flatMap(line => {
        const [name, spec] = line.split(' ');
        const target = path.join(__dirname, 'node_modules/qproof-crypto-block', name + '.js');
        const bare = spec.replace(/\.js$/, '');
        return [[bare + '$', target], [bare + '.js$', target]];
      })),
  },
  module: {
    rules: [
      { test: /\.ts$/, loader: 'esbuild-loader', options: { target: 'es2020' } },
    ],
  },
  plugins: [
    new webpack.ProvidePlugin({ Buffer: ['buffer', 'Buffer'] }),
    new LavaMoatPlugin({
      generatePolicy: process.env.LAVAMOAT_GENERATE === '1',
      inlineLockdown: /qproof-engine\.js/,
      readableResourceIds: process.env.LAVAMOAT_DEBUG === '1',
      debugRuntime: process.env.LAVAMOAT_DEBUG === '1',
    }),
  ],
  optimization: { minimize: false },
  performance: { hints: false },
};
