const path = require('path');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');

// El modo llega por `--mode` desde los scripts de npm. `npm run dist` usa
// production: antes el instalador se armaba con un bundle de desarrollo, sin
// minificar y con las advertencias de React activas.
module.exports = (env, argv) => ({
  mode: argv && argv.mode ? argv.mode : 'development',
  devtool: argv && argv.mode === 'production' ? false : 'source-map',
  entry: './src/index.js',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'bundle.js',
    publicPath: 'dist/',
  },
  module: {
    rules: [
      {
        test: /\.(js|jsx)$/,
        exclude: /node_modules/,
        use: {
          loader: 'babel-loader',
        },
      },
      {
        test: /\.css$/,
        use: [MiniCssExtractPlugin.loader, 'css-loader', 'postcss-loader'],
      },
      {
        test: /\.(png|jpe?g|gif|svg)$/i,
        type: 'asset/resource',
      },
    ],
  },
  plugins: [
    new MiniCssExtractPlugin({
      filename: 'main.css',
    }),
  ],
  resolve: {
    extensions: ['.js', '.jsx'],
  },
});
