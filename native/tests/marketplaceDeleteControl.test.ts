import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
test('the Social trash asks for confirmation and is disabled for the affected item',()=>{
 let requested=0;
 const exports:any={};
 const source=ts.transpileModule(readFileSync(new URL('../src/social/SocialFeed.tsx',import.meta.url),'utf8')+'\nexports.DeleteControlForTest = DeleteControl;',{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const jsx=(type:any,props:any)=>({type,props});
 vm.runInNewContext(source,{exports,require:(name:string)=>name==='react/jsx-runtime'?{jsx,jsxs:jsx}:name==='react-native'?{Pressable:'Pressable',View:'View'}:{}});
 const control=exports.DeleteControlForTest({busy:false,onRequest:()=>{requested++;}});
 assert.equal(control.props.accessibilityLabel,'Delete item');
 control.props.onPress();
 assert.equal(requested,1);
 assert.equal(exports.DeleteControlForTest({busy:true,onRequest:()=>{requested++;}}).props.disabled,true);
});
