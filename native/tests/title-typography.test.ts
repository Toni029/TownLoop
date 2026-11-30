import assert from 'node:assert/strict';
import test from 'node:test';
import vm from "node:vm";
import ts from "typescript";
import { readFileSync } from 'node:fs';
import { titleTypography } from '../src/components/titleTypography.ts';

test('title faces use the correct static Android weight and readable contrast', () => {
  assert.deepEqual(titleTypography(), { fontFamily: 'NunitoExtraBold', fontWeight: 'normal', color: '#000000' });
  assert.deepEqual(titleTypography(true, 'bold'), { fontFamily: 'NunitoBold', fontWeight: 'normal', color: '#f1f5f9' });
});

test('both title faces are loaded from bundled TTFs before navigation', () => {
  const layout = readFileSync(new URL('../src/app/_layout.tsx', import.meta.url), 'utf8');
  for (const [family, file] of [['NunitoBold', 'Nunito_700Bold.ttf'], ['NunitoExtraBold', 'Nunito_800ExtraBold.ttf']]) {
    assert.ok(layout.includes(family + ': require("../../assets/fonts/' + file + '")'));
    assert.equal(readFileSync(new URL('../assets/fonts/' + file, import.meta.url)).readUInt32BE(0), 0x00010000);
  }
  assert.match(layout, /fontsReady=\{fonts \|\| !!error\}/);
});

test('display headings preserve text scaling and line limits while body and buttons keep their existing type', () => {
  let dark = false;
  const exports: Record<string, any> = {};
  const flatten = (style: unknown): any => Array.isArray(style)
    ? Object.assign({}, ...style.map(flatten))
    : style || {};
  const source = readFileSync(new URL('../src/news/ui.tsx', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, { exports, require(name: string) {
    if (name === 'react/jsx-runtime') return { jsx: (_: unknown, props: unknown) => props };
    if (name === 'react-native') return { Text: 'Text', StyleSheet: { create: (s: unknown) => s, flatten } };
    if (name === '../components/titleTypography') return { titleTypography };
    if (name === '../shell/TownLoopShell') return { usePresentation: () => ({ dark }) };
    return {};
  } });
  const copy = exports.Copy;
  const wrapped = copy({ title: true, weight: 'bold', style: { fontSize: 20, lineHeight: 27 } });
  assert.equal(wrapped.accessibilityRole, 'header');
  assert.equal(wrapped.allowFontScaling, undefined);
  assert.equal(wrapped.numberOfLines, undefined);
  assert.equal(flatten(wrapped.style).lineHeight, 27);
  assert.equal(flatten(wrapped.style).color, '#000000');
  const toolbar = copy({ title: true, titleOnDark: true, numberOfLines: 1 });
  assert.equal(toolbar.numberOfLines, 1);
  assert.equal(flatten(toolbar.style).color, '#f1f5f9');
  dark = true;
  assert.equal(flatten(copy({ accessibilityRole: 'header' }).style).color, '#f1f5f9');
  assert.equal(flatten(copy({ weight: 'bold' }).style).fontFamily, 'NewsBold');
  assert.equal(flatten(copy({}).style).fontFamily, 'NewsRegular');
});
