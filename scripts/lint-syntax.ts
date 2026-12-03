// Selectors for no-restricted-syntax that eslint.config.mjs applies; plain data, kept here for its 400-line cap.
export const NO_MODULE_STATE = [
  {
    selector:
      "Program > VariableDeclaration[kind='let'], Program > ExportNamedDeclaration > VariableDeclaration[kind='let']",
    message:
      'No module-level `let`: module state leaks between callers and between tests. Pass the value in as a ' +
      'parameter, or keep it inside the function that owns it.',
  },
  {
    selector:
      'ExportNamedDeclaration > FunctionDeclaration[id.name=/^set[A-Z]/], ' +
      'ExportNamedDeclaration > VariableDeclaration > VariableDeclarator[id.name=/^set[A-Z]/], ' +
      'ExportSpecifier[exported.name=/^set[A-Z]/]',
    message:
      'No exported set* function: a setter swaps module state for every caller. Take the dependency as a ' +
      'parameter from the caller instead.',
  },
];
// A case takes the suite's one limit (scripts/run-suite.ts), never its own timeout (#600, D5 A).
const CASE_CALL = '/^(test|it|describe|suite|before|after|beforeEach|afterEach|skip|todo|only)$/';
export const OWN_TIMEOUT = ['name', 'property.name'].map((callee) => ({
  selector:
    `CallExpression[callee.${callee}=${CASE_CALL}] > ObjectExpression > ` +
    "Property:matches([key.name='timeout'], [key.value='timeout'])",
  message: 'A case takes the suite limit (--test-timeout in scripts/run-suite.ts), never its own (#600).',
}));
