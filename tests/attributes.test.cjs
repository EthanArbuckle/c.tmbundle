const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { before, after, test } = require('node:test');
const textmate = require('vscode-textmate');
const oniguruma = require('vscode-oniguruma');

const ATTRIBUTE = 'constant.other.attribute.c';
const grammarFiles = {
  'source.c': 'C.plist',
  'source.c++': 'C++.plist',
};
const grammars = {};
let registry;

before(async () => {
  const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
  await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
  registry = new textmate.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: patterns => new oniguruma.OnigScanner(patterns),
      createOnigString: source => new oniguruma.OnigString(source),
    }),
    loadGrammar: async scope => {
      assert.ok(grammarFiles[scope], `Unexpected grammar dependency: ${scope}`);
      const filename = path.join(__dirname, '..', 'Syntaxes', grammarFiles[scope]);
      return textmate.parseRawGrammar(fs.readFileSync(filename, 'utf8'), filename);
    },
  });
  for (const scope of Object.keys(grammarFiles)) {
    grammars[scope] = await registry.loadGrammar(scope);
  }
});

after(() => registry?.dispose());

function tokenize(scope, source) {
  let state = textmate.INITIAL;
  let offset = 0;
  const tokens = [];
  for (const line of source.split('\n')) {
    const result = grammars[scope].tokenizeLine(line, state);
    assert.equal(result.stoppedEarly, false, 'Tokenization must finish');
    state = result.ruleStack;
    for (const token of result.tokens) {
      tokens.push({
        start: offset + token.startIndex,
        end: offset + Math.min(token.endIndex, line.length),
        scopes: token.scopes,
      });
    }
    offset += line.length + 1;
  }
  return tokens;
}

// Check every visible character, including delimiters, and reject scope leaks
// on the same line as well as subsequent lines. Nested string/comment scopes
// may coexist with the enclosing attribute scope.
function expectScopedRange(tokens, source, scope, start, end) {
  for (const token of tokens) {
    for (let i = token.start; i < token.end; i++) {
      if (/\s/.test(source[i])) continue;
      assert.equal(token.scopes.includes(scope), start <= i && i < end,
        `${scope} at offset ${i}: ${JSON.stringify(source.slice(token.start, token.end))}`);
    }
  }
}

const messages = [
  ['alloc/init', '[[CRPreferences alloc] init]'],
  ['triple nesting', '[[[Foo alloc] init] copy]'],
  ['selector arguments', '[[Foo alloc] initWithValue:42]'],
  ['property receiver', '[[self.factory alloc] init]'],
  ['subscript receiver', '[[objects[indexes[0]] copy] description]'],
  ['cast receiver', '[[(Foo *)object copy] description]'],
  ['multiline selector', '[[Foo alloc]\n initWithValue:42]'],
];
const ambiguousMessages = [
  ['function receiver', '[[factory(a[0]) copy] description]'],
  ['comment after receiver', '[[Foo /* receiver */ alloc] init]'],
  ['multiline receiver', '[[Foo\n alloc] init]'],
  ['line comment after receiver', '[[Foo // receiver\n alloc] init]'],
];
const attributes = [
  ['nodiscard', '[[nodiscard]]'],
  ['deprecated', '[[deprecated("reason")]]'],
  ['namespace', '[[gnu::unused]]'],
  ['using prefix', '[[using gnu: const]]'],
  ['list', '[[nodiscard, maybe_unused]]'],
  ['pack', '[[attr...]]'],
  ['argument subscript', '[[attr(a[0])]]'],
  ['nested parentheses', '[[attr((x) + a[0])]]'],
  ['nested subscript', '[[attr(a[b[0]])]]'],
  ['function and subscript', '[[attr(foo(a[0])[1])]]'],
  ['brackets in string', '[[deprecated("]] ) [")]]'],
  ['brackets in comment', '[[attr(/* ] ) */ a[0])]]'],
  ['multiline arguments', '[[deprecated(\n "reason"\n)]]'],
  ['line continuation', '[[nodiscard \\\n]]'],
  ['continued arguments', '[[deprecated \\\n("reason")]]'],
  ['macro arguments', '[[deprecated ARGUMENTS]]'],
  ['empty macro', '[[nodiscard NOTHING]]'],
  ['dollar identifier', '[[vendor$attribute]]'],
  ['escaped identifier', '[[a\\u00E9]]'],
];

for (const scope of Object.keys(grammarFiles)) {
  for (const [name, expression] of messages) {
    test(`${scope}: Objective-C ${name} is not an attribute`, () => {
      const source = `void f(void) {\n id obj = ${expression}; int next;\n return;\n}\nint after;`;
      expectScopedRange(tokenize(scope, source), source, ATTRIBUTE, 0, 0);
    });
  }
  for (const [name, expression] of ambiguousMessages) {
    test(`${scope}: Objective-C ${name} recovers before following code`, () => {
      const prefix = 'void f(void) {\n id obj = ';
      const source = `${prefix}${expression}; int next;\n return;\n}\nint after;`;
      const tokens = tokenize(scope, source);
      for (const token of tokens) {
        if (token.end > prefix.length + expression.length) {
          assert.ok(!token.scopes.includes(ATTRIBUTE), 'Attribute scope leaked past message');
        }
      }
    });
  }
  for (const [name, attribute] of attributes) {
    test(`${scope}: preserves attribute ${name} and its boundaries`, () => {
      const source = `${attribute} int value;\nint after;`;
      expectScopedRange(tokenize(scope, source), source, ATTRIBUTE, 0, attribute.length);
    });
  }
  test(`${scope}: brackets in strings and comments are not attributes`, () => {
    const source = 'const char *s = "[[Foo alloc] init]";\n/* [[nodiscard]] */\n// [[Foo\nint after;';
    expectScopedRange(tokenize(scope, source), source, ATTRIBUTE, 0, 0);
  });
  test(`${scope}: preserves ALL_CAPS constants`, () => {
    const source = 'int value = MAX_VALUE;';
    const start = source.indexOf('MAX_VALUE');
    expectScopedRange(tokenize(scope, source), source,
      'constant.other.variable.all-caps.c', start, start + 'MAX_VALUE'.length);
  });
}

for (const annotation of ['[[=Inject]]', '[[=X<1, 2, 3>]]', '[[=Y("abc")]]', '[[=Y{1, 2, 3}]]']) {
  test(`source.c++: preserves annotation ${annotation}`, () => {
    const source = `${annotation} int value;\nint after;`;
    expectScopedRange(tokenize('source.c++', source), source,
      'constant.other.annotation.c++', 0, annotation.length);
  });
}
