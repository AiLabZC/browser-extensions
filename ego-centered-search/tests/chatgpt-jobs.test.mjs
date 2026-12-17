import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatGPTJobs } from '../extension/chatgpt-jobs.js';

test('one-use sending is bound to the exact ChatGPT tab, including creation races', async () => {
  const jobs = new ChatGPTJobs();
  jobs.create('测试问题', 'nonce');
  const sender = { url: 'https://chatgpt.com/?q=test', tab: { id: 9 } };
  const request = jobs.handle({ type: 'chatgpt-request', nonce: 'nonce' }, sender);
  jobs.bind('nonce', 9);
  assert.deepEqual(await request, { query: '测试问题' });
  assert.equal(await jobs.handle({ type: 'chatgpt-request', nonce: 'nonce' }, { ...sender, tab: { id: 10 } }), null);
  assert.equal(await jobs.handle({ type: 'chatgpt-claim', nonce: 'nonce' }, { ...sender, url: 'https://evil.example' }), null);
  assert.deepEqual(await jobs.handle({ type: 'chatgpt-claim', nonce: 'nonce' }, sender), { allowed: true });
  assert.equal(await jobs.handle({ type: 'chatgpt-claim', nonce: 'nonce' }, sender), null);
  assert.equal(await jobs.handle({ type: 'chatgpt-request', nonce: 'nonce' }, sender), null);
  assert.deepEqual(await jobs.handle({ type: 'chatgpt-finished', nonce: 'nonce', success: true }, sender), { finished: true, success: true });
  assert.equal(jobs.jobs.size, 0);
});

test('expired and cancelled jobs cannot release a question or send', async () => {
  let now = 0;
  const jobs = new ChatGPTJobs(() => now), sender = { url: 'https://chatgpt.com/', tab: { id: 1 } };
  jobs.create('old', 'expired'); jobs.bind('expired', 1); now = 60001;
  assert.equal(await jobs.handle({ type: 'chatgpt-request', nonce: 'expired' }, sender), null);
  jobs.create('cancelled', 'cancelled');
  const pending = jobs.handle({ type: 'chatgpt-request', nonce: 'cancelled' }, sender);
  jobs.cancel('cancelled');
  assert.equal(await pending, null);
});
