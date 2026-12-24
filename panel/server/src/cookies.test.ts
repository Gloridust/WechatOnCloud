import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCookies } from './cookies.js';

test('解析 Cookie 头并做百分号解码', () => {
  assert.deepEqual(parseCookies(undefined), {});
  assert.deepEqual(parseCookies('woc_sess=abc; woc_viewer=v%201; noeq'), { woc_sess: 'abc', woc_viewer: 'v 1' });
});

test('同域其它服务种的 Cookie 含裸 % 时不抛错，保留原值，也不影响会话 cookie（#215）', () => {
  assert.deepEqual(parseCookies('authelia_session=a%zz%; x=%; woc_sess=abc'), {
    authelia_session: 'a%zz%',
    x: '%',
    woc_sess: 'abc',
  });
});
