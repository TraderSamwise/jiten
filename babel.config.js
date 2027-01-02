// The website's database worker is a classic script, where import.meta is a syntax error.
const scriptAddress = ({ template }) => ({
  visitor: {
    MetaProperty(path) {
      path.replaceWith(template.expression.ast("({ url: self.location.href })"));
    },
  },
});

module.exports = function (api) {
  api.cache(true);
  return {
    presets: [["babel-preset-expo", { jsxImportSource: "nativewind" }]],
    overrides: [{ test: /@sqlite\.org[\\/]sqlite-wasm/, plugins: [scriptAddress] }],
  };
};
