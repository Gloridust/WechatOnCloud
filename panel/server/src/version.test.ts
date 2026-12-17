import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cmpSemver, maxSemver, parseSemver } from './version.js';

const v = (s: string) => {
  const p = parseSemver(s);
  assert.ok(p, `应能解析 ${s}`);
  return p;
};

test('解析正式版与预发布版，拒绝别名标签', () => {
  assert.deepEqual(parseSemver('v1.7.2'), { major: 1, minor: 7, patch: 2, pre: [] });
  assert.deepEqual(parseSemver('1.8.0-beta.1'), { major: 1, minor: 8, patch: 0, pre: ['beta', '1'] });
  for (const bad of ['latest', '1', '1.8', 'dev-abc1234', 'v1.8.0-', '1.8.0-beta..1', '']) assert.equal(parseSemver(bad), null, bad);
});

test('按 semver 优先级比较：预发布版低于同号正式版', () => {
  const order = ['1.7.2', '1.8.0-alpha', '1.8.0-beta.1', '1.8.0-beta.2', '1.8.0-beta.11', '1.8.0-rc.1', '1.8.0', '1.8.1'];
  for (let i = 0; i + 1 < order.length; i++) {
    assert.ok(cmpSemver(v(order[i]), v(order[i + 1])) < 0, `${order[i]} < ${order[i + 1]}`);
    assert.ok(cmpSemver(v(order[i + 1]), v(order[i])) > 0, `${order[i + 1]} > ${order[i]}`);
  }
  assert.equal(cmpSemver(v('v1.8.0-beta.1'), v('1.8.0-beta.1')), 0);
  assert.ok(cmpSemver(v('1.8.0-beta'), v('1.8.0-beta.1')) < 0, '段数少的更低');
  assert.ok(cmpSemver(v('1.8.0-1'), v('1.8.0-beta')) < 0, '数字段低于字母段');
});

test('正式版面板看不到预发布版；预发布版面板能看到更新的预发布版和正式版', () => {
  const tags = ['latest', '1', '1.7', '1.7.2', '1.7.1', '1.8.0-beta.1', '1.8.0-beta.2'];
  assert.equal(maxSemver(tags, false), '1.7.2');
  assert.equal(maxSemver(tags, true), '1.8.0-beta.2');
  assert.equal(maxSemver([...tags, '1.8.0'], true), '1.8.0');
  assert.equal(maxSemver(['latest'], true), null);
});
