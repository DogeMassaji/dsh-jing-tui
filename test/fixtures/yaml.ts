/** Match the host Loader dialect: `!!js` stays a scalar expression object. */
export const jsExpression = {
  tag: 'tag:yaml.org,2002:js',
  resolve: (value: string): { __jsExpr: string } => ({ __jsExpr: value }),
}

/** Parse options for YAML patched with host `!!js` expressions. */
export const jsYaml = { customTags: [jsExpression] }
