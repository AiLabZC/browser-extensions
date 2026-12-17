import test from 'node:test';
import assert from 'node:assert/strict';
import { toURL, buildSubmission } from '../extension/search.js';

test('separates URLs from searches and refuses executable schemes', () => {
  for (const [input, expected] of [
    ['example.com', 'https://example.com/'],
    ['https://example.com/a?q=x', 'https://example.com/a?q=x'],
    ['localhost:5713', 'http://localhost:5713/'],
    ['127.0.0.1:3000/a', 'http://127.0.0.1:3000/a'],
    ['[::1]:3000', 'http://[::1]:3000/'],
    ['chrome://settings', 'chrome://settings'],
    ['中文.com', 'https://xn--fiq228c.com/'],
    ['搜索 中文', null],
    ['hello', null], ['javascript:alert(1)', null], ['data:text/html,x', null], ['mailto:a@b.com', null]
  ]) assert.equal(toURL(input), expected, input);
});

test('resolves a single direct action without candidates', () => {
  assert.equal(buildSubmission('example.com').kind, 'url');
  assert.deepEqual(buildSubmission('中文'), { kind: 'search', query: '中文' });
  assert.equal(buildSubmission(''), null);
  assert.equal(buildSubmission('  '), null);
  assert.equal(buildSubmission('docs example').query, 'docs example');
  assert.equal(buildSubmission('c').kind, 'search', 'Tab or a separator is required to confirm a mode');
  assert.equal(buildSubmission('hello', 'unknown'), null);
});

test('site shortcuts encode the full query and require a separator', () => {
  for (const [query, host, parameter, terms] of [
    ['b 数学 & a+b #中文', 'search.bilibili.com', 'keyword', '数学 & a+b #中文'],
    ['  B\t数学 公式  ', 'search.bilibili.com', 'keyword', '数学 公式'],
    ['c 解释 x+y & z#1', 'chatgpt.com', 'q', '解释 x+y & z#1'],
    ['gpt 解释公式', 'chatgpt.com', 'q', '解释公式']
  ]) {
    const item = buildSubmission(query);
    const url = new URL(item.url);
    assert.equal(url.hostname, host);
    assert.equal(url.searchParams.get(parameter), terms);
    assert.equal(url.hash, '');
  }
  assert.equal(buildSubmission('b '), null);
  assert.equal(buildSubmission('gpt \n '), null);
  assert.equal(buildSubmission('bilibili').query, 'bilibili');
  assert.equal(buildSubmission('gh project').query, 'gh project');
  assert.equal(new URL(buildSubmission('b 数学', 'c').url).searchParams.get('q'), 'b 数学');
  assert.equal(new URL(buildSubmission('example.com', 'b').url).searchParams.get('keyword'), 'example.com');
});
