import test from 'node:test'
import assert from 'node:assert/strict'
import { validateGuide } from './contract.mjs'
const guide=()=>({mode:'visual',title:'Any topic',answer:'An explanation',nodes:[],scenes:[{id:'one',title:'Region',detail:'Details',x:0,y:0,width:100,height:100}]})
test('accepts source coordinates and rejects out-of-bounds targets',()=>{assert.equal(validateGuide(guide(),200,200).scenes.length,1);assert.throws(()=>validateGuide(guide(),50,50),/bounds/)})
test('rejects duplicate identities and executable drawing types',()=>{const g=guide();g.scenes.push({...g.scenes[0]});assert.throws(()=>validateGuide(g),/unique/);g.scenes.pop();g.nodes=[{id:'script',kind:'script',x:0,y:0,width:10,height:10,text:'',color:'#ffffff'}];assert.throws(()=>validateGuide(g),/drawing/)})
test('allows appropriate text-only answers without scenes',()=>assert.equal(validateGuide({mode:'text',title:'Answer',answer:'Yes',nodes:[],scenes:[]}).mode,'text'))
test('rejects nonfinite and negative coordinates',()=>{for(const x of [NaN,Infinity,-1]){const g=guide();g.scenes[0].x=x;assert.throws(()=>validateGuide(g),/bounds/)}})
