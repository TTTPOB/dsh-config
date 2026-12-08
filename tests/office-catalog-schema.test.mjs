import test from 'node:test';
import assert from 'node:assert/strict';
import { dedupeOneOfDescriptions, normalizeSchema, qualifyDescriptions } from '../plugins-src/shared/catalog-schema.ts';
import { catalogDefinitions as powerPointCatalogDefinitions } from '../plugins-src/powerpoint/src/catalog-overrides.ts';

test('normalization preserves supported constraints, maps scalar nullable unions, and never mutates the catalog',()=>{
  const input={type:'object',$schema:'synthetic',properties:{
    minimum:{type:'number',minimum:3,maximum:9,default:5},
    label:{type:'string',minLength:2,pattern:'synthetic',enum:['one','two'],description:'Call native_tool, not prefix_native_tool.'},
    values:{type:'array',minItems:1,items:{anyOf:[{type:'number'},{type:'null'}]}},
    mode:{type:'string',const:'fixed'},
    nested:{oneOf:[{type:'string'},{type:'boolean'}]},
  },required:['mode'],additionalProperties:false};
  const before=structuredClone(input),describe=qualifyDescriptions('prefix_',['native_tool']);
  const result=normalizeSchema(input,describe);
  assert.deepEqual(input,before);
  assert.equal(result.properties.minimum.default,input.properties.minimum.default);
  assert.ok(!('minimum' in result.properties.minimum));assert.ok(!('$schema' in result));
  assert.deepEqual(result.properties.label.enum,input.properties.label.enum);
  assert.equal(result.properties.mode.const,input.properties.mode.const);
  assert.deepEqual(result.properties.nested,input.properties.nested);
  assert.deepEqual(result.properties.values.items,{oneOf:input.properties.values.items.anyOf});
  assert.equal(result.properties.label.description,'Call prefix_native_tool, not prefix_native_tool.');
  assert.deepEqual(result.required,input.required);assert.equal(result.additionalProperties,false);
  assert.notEqual(result.properties.label,input.properties.label);
});

test('normalization refuses overlapping anyOf rather than silently changing union semantics',()=>{
  for(const branches of [[{type:'number'},{type:'number'}],[{type:'integer'},{type:'number'}],[{type:'object'},{type:'object'}]])
    assert.throws(()=>normalizeSchema({anyOf:branches},x=>x),/disjoint/);
});

test('dedupeOneOfDescriptions keeps first branch descriptions and strips later identical ones while preserving structure',()=>{
  const shared={type:'object',description:'Shared style',properties:{color:{type:'string',enum:['red','blue'],description:'Color name'}},required:['color'],additionalProperties:false};
  const unique={type:'string',description:'Unique field'};
  const input={type:'object',properties:{spec:{oneOf:[
    {type:'object',properties:{kind:{type:'string',const:'a'},style:structuredClone(shared),aOnly:structuredClone(unique)},required:['kind','style']},
    {type:'object',properties:{kind:{type:'string',const:'b'},style:structuredClone(shared),bOnly:{type:'number',description:'B only'}},required:['kind','style']},
  ]}}};
  const out=dedupeOneOfDescriptions(input);
  const [b0,b1]=out.properties.spec.oneOf;
  assert.equal(b0.properties.style.description,'Shared style');
  assert.equal(b0.properties.style.properties.color.description,'Color name');
  assert.equal('description' in b1.properties.style,false);
  assert.equal('description' in b1.properties.style.properties.color,false);
  assert.deepEqual(b1.properties.style.properties.color.enum,['red','blue']);
  assert.deepEqual(b1.properties.style.required,['color']);
  assert.equal(b1.properties.style.additionalProperties,false);
  assert.equal(b1.properties.bOnly.description,'B only');
});

test('powerpoint edit_built_chart spec is stripped only when equal to create_slide_chart spec',()=>{
  const specSchema={type:'object',description:'Chart spec. Details here.',properties:{kind:{type:'string',description:'Kind'}},required:['kind']};
  const makeTools=(editSpec)=>[
    {clientName:'create_slide_chart',description:'Create chart',inputSchema:{type:'object',properties:{spec:structuredClone(specSchema)}}},
    {clientName:'edit_built_chart',description:'Edit chart',inputSchema:{type:'object',properties:{spec:structuredClone(editSpec)}}},
  ];
  const ownDescription={...specSchema,description:'The full replacement chart. Fields left out are dropped.'};
  const ownTools=makeTools(specSchema);ownTools[1].inputSchema.properties.spec=structuredClone(ownDescription);
  const own=powerPointCatalogDefinitions(ownTools).find(t=>t.clientName==='edit_built_chart').inputSchema.properties.spec;
  assert.equal(own.description,"The full replacement chart. Fields left out are dropped. Same shape and field meanings as powerpoint_create_slide_chart's spec.");
  assert.equal('description' in own.properties.kind,false);

  const same=powerPointCatalogDefinitions(makeTools(specSchema));
  const sameEditSpec=same.find(t=>t.clientName==='edit_built_chart').inputSchema.properties.spec;
  assert.equal(sameEditSpec.description,"Chart spec. Details here. Same shape and field meanings as powerpoint_create_slide_chart's spec.");
  assert.equal('description' in sameEditSpec.properties.kind,false);

  const diffSpec={type:'object',description:'Different spec. Details.',properties:{other:{type:'number',description:'Other'}}};
  const diff=powerPointCatalogDefinitions(makeTools(diffSpec));
  const diffEditSpec=diff.find(t=>t.clientName==='edit_built_chart').inputSchema.properties.spec;
  assert.equal(diffEditSpec.description,'Different spec. Details.');
  assert.equal(diffEditSpec.properties.other.description,'Other');
});
