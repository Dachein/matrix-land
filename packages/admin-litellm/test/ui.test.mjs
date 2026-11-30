import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { messages, translator } from '../src/ui/messages.ts';

const require = createRequire(import.meta.url);
let ui, directory;
test.before(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'litellm-ui-isolated-')));
  await cp(new URL('../src/', import.meta.url), join(directory, 'src'), { recursive: true });
  // Resolve ONLY declared peers from this test runner, not application imports.
  await writeFile(join(directory, 'entry.ts'), `export * from './src/ui/index';export * from './src/ui/host';export * from './src/ui/panels';export * from './src/ui/dialogs';`);
  const result = await build({ entryPoints: [join(directory, 'entry.ts')], bundle: true, metafile: true,
    outfile: join(directory, 'ui.mjs'), format: 'esm', platform: 'node', jsx: 'automatic',
    plugins: [{ name: 'peer-dependencies', setup(b) {
      b.onResolve({ filter: /^(react(?:\/.*)?|lucide-react)$/ }, args => ({ path: require.resolve(args.path), external: true }));
    } }] });
  const files = Object.keys(result.metafile.inputs).map(p => resolve(p));
  assert.ok(files.length > 5);
  assert.ok(files.every(p => p.startsWith(directory + '/')), 'UI bundle must not import repository application files');
  ui = await import(pathToFileURL(join(directory, 'ui.mjs')).href);
});
test.after(async () => { await rm(directory, { recursive: true, force: true }); });

// A deliberately separate host: no Portal components or providers.
function host() {
  let calls = 0;
  const element = tag => ({children, ...props}) => React.createElement(tag, {}, children);
  const components = Object.fromEntries(['Button','ButtonLink','TextInput','FormField','FeedbackNotice','PageHeading','SegmentedControl','WorkspaceListbox','ModalShell','Loading'].map(k => [k, element('div')]));
  components.Button = ({children, ...props}) => React.createElement('button', {disabled: props.disabled}, children);
  components.TextInput = props => React.createElement('input', props);
  components.ModalShell = ({children, header, ariaLabel}) => React.createElement('section', {'aria-label':ariaLabel}, header, children);
  components.Loading = () => React.createElement('p', null, 'Host loading');
  return { components, fetcher: async () => { calls++; throw new Error('unexpected request'); },
    cache: { load: options => options.load(), invalidate() {} }, download() {}, usageHref: '#/independent/usage', get calls(){return calls;} };
}
const token = {id:'key-1', name:'Research token', externalUserId:'user-1', status:'active', monthlyBudgetUsd:25, requestLimitPerMinute:30, tokensPerMinute:1000, allowedModels:['model-a']};
const allocations = {source:{provider:'litellm',fetchedAt:'2026-11-30T00:00:00Z'},tokens:[token],userLimits:[],usage:[],modelOptions:[{id:'model-a',displayName:'Model A'}]};
function renderPanel(Component, props, locale='en') {
  return renderToStaticMarkup(React.createElement(ui.LiteLlmUiProvider,{host:host(),locale},React.createElement(Component,props)));
}
test('independently bundled UI refuses non-admin identities before mounting its loading or data component', () => {
  const h=host();const html=renderToStaticMarkup(React.createElement(ui.LiteLlmAdminPage,{host:h,locale:'en',role:'member',sessionKey:'member',section:'tokens',onSectionChange(){}}));
  assert.ok(html.includes(messages.en['portal.admin.accessDenied']));assert.ok(!html.includes('Host loading'));assert.equal(h.calls,0);
});
test('independent admin UI mounts the supplied loading component', () => {
  const h=host();const html=renderToStaticMarkup(React.createElement(ui.LiteLlmAdminPage,{host:h,locale:'en',role:'admin',sessionKey:'admin',section:'tokens',onSectionChange(){}}));
  assert.match(html,/Host loading/);
});
test('token inventory renders both locales without the Portal catalog, router or i18n provider', () => {
  for(const locale of ['en','zh-CN']) {
    const html=renderPanel(ui.PortalAdminTokenRegistry,{allocations,onOpen(){}},locale);
    assert.match(html,/Research token/);assert.ok(html.includes(messages[locale]['portal.admin.tokenRegistry']));
    assert.ok(!html.includes('portal.admin.tokenRegistry'));
  }
});
test('token editor keeps fixed model selection and editable budget in the independent UI', () => {
  const html=renderPanel(ui.PortalAdminTokenDialog,{token,modelOptions:allocations.modelOptions,busy:false,onClose(){},onDelete(){},onSave:async()=>true,onStatusChange:async()=>true});
  assert.match(html,/value="25"/);assert.match(html,/type="checkbox" checked=""/);assert.match(html,/Model A/);
});
test('usage and allocation empty states render in either locale without loading inventory as analytics', () => {
  for(const locale of ['en','zh-CN']) {
    const html=renderPanel(ui.PortalAdminAllocations,{allocations,onOpen(){}},locale);
    assert.ok(html.includes(messages[locale]['portal.admin.noUsers']));
    const usage=renderPanel(ui.PortalAdminUsage,{usage:{source:{provider:'litellm'},series:[],usage:[],requests:[],tokens:[],requestTotal:0},busy:false,groupBy:'model',range:{from:'2026-11-01',to:'2026-11-30'},onExport(){},onGroupByChange(){},onRangeChange(){}},locale);
    assert.ok(usage.includes(messages[locale]['admin.usage.emptyUsage']));
  }
});
test('packaged translations have matching placeholders and preserve substitution text as text', () => {
  assert.deepEqual(Object.keys(messages.en),Object.keys(messages['zh-CN']));
  for(const key of Object.keys(messages.en)) assert.deepEqual(messages.en[key].match(/\{\w+\}/g)?.sort(),messages['zh-CN'][key].match(/\{\w+\}/g)?.sort(),key);
  assert.ok(translator('en')('portal.admin.manageTokenAria',{name:'<script>example</script>'}).includes('<script>example</script>'));
});
