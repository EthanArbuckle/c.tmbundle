# Grammar regression tests

Requires Node.js 20 or later and npm. From the repository root:

```sh
npm ci --prefix tests
npm test --prefix tests
```

The suite loads the working tree's `Syntaxes/C.plist` and `Syntaxes/C++.plist`
with `vscode-textmate` and the Oniguruma regex engine. It checks actual token
scopes and boundaries, rather than matching the grammar's regexes directly.

Objective-C message examples are tokenized through the shared C and C++ rules
that Objective-C and Objective-C++ inherit. This reproduces the attribute-scope
regression without vendoring the separate Objective-C bundle. It is a focused
test of the shared rules, not a complete Objective-C integration test or a run
of GitHub's production highlighter.

Coverage includes nested messages, selectors, property/subscript/function
receivers, comments, multiline recovery, balanced attribute arguments, macros,
line continuations, extended identifiers, and existing C++ annotations and
ALL_CAPS scopes.
