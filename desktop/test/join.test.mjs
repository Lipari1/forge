import assert from 'node:assert/strict';
import { test } from 'node:test';
import { friendLink } from '../app/join.mjs';

test('a table link and a list of tables are opened', () => {
  assert.equal(friendLink('https://some-four-words-here.trycloudflare.com/t/pSp3U91D'), 'https://some-four-words-here.trycloudflare.com/t/pSp3U91D');
  assert.equal(friendLink(' my-pc.tail1234.ts.net '), 'https://my-pc.tail1234.ts.net/');
  assert.equal(friendLink('come play! https://my-pc.tail1234.ts.net/t/ab-1. code ABCD'), 'https://my-pc.tail1234.ts.net/t/ab-1');
  assert.equal(friendLink('https://my-pc.tail1234.ts.net/api/x?y=1'), 'https://my-pc.tail1234.ts.net/');
});

test('other addresses are not', () => {
  for (const text of ['', null, 'hello', 'https://example.com/t/abc', 'http://a.ts.net/', 'https://ts.net/', 'https://a.ts.net.evil.com/', 'https://evil.com/?a.ts.net',
    'https://me:pw@a.ts.net/', 'https://a.ts.net:8443/', 'https://a.ts.net@evil.com/', 'javascript:alert(1)', 'file:///c:/x']) {
    assert.equal(friendLink(text), null, String(text));
  }
});
