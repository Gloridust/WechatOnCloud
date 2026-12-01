import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import zlib from 'node:zlib';
import Docker from 'dockerode';

const GiB = 1024 * 1024 * 1024;

const dir = mkdtempSync(join(tmpdir(), 'woc-mem-swap-tests-'));
process.env.PANEL_DATA = join(dir, 'accounts.json');
process.env.WOC_DOCKER_NETWORK = 'isolated-test-network';
process.env.WOC_WECHAT_IMAGE = 'example.invalid/wechat:fixed-test';
after(() => rmSync(dir, { recursive: true, force: true }));

const { runInstance, resolveInstanceMemoryLimits, buildDiagnostics } = await import('../src/docker.js');

const inst: any = {
  id: 'swap01',
  name: 'swap-test',
  containerName: 'woc-wx-swap01',
  volumeName: 'woc-data-swap01',
  kasmUser: 'test',
  kasmPassword: 'test',
  createdAt: new Date().toISOString(),
};

function fakeDocker(t: any) {
  let created: any;
  t.mock.method(Docker.prototype, 'getContainer', () => ({
    inspect: async () => ({ Image: 'sha256:test-image', State: {}, HostConfig: {} }),
    logs: async () => Buffer.from(''),
    exec: async () => { throw new Error('unexpected exec in test'); },
    remove: async () => {},
  }));
  t.mock.method(Docker.prototype, 'getImage', (image: string) => ({
    inspect: async () => ({ Id: image, Created: '2026-01-01T00:00:00Z' }),
  }));
  t.mock.method(Docker.prototype, 'createContainer', async (config: any) => {
    created = config;
    return { start: async () => {}, remove: async () => {} };
  });
  return { get created() { return created; } };
}

function withEnv(overrides: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(overrides)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return res;
  } catch (e) {
    restore();
    throw e;
  }
}

test('WOC_INSTANCE_MEM_GB=2 with WOC_INSTANCE_MEM_SWAP_GB unset or 0 preserves MemorySwap === Memory (2 GiB)', async (t) => {
  const fake = fakeDocker(t);

  await withEnv({ WOC_INSTANCE_MEM_GB: '2', WOC_INSTANCE_MEM_SWAP_GB: undefined }, async () => {
    await runInstance(inst, { keepImage: true });
    assert.equal(fake.created.HostConfig.Memory, 2 * GiB);
    assert.equal(fake.created.HostConfig.MemorySwap, 2 * GiB);
  });

  await withEnv({ WOC_INSTANCE_MEM_GB: '2', WOC_INSTANCE_MEM_SWAP_GB: '0' }, async () => {
    await runInstance(inst, { keepImage: true });
    assert.equal(fake.created.HostConfig.Memory, 2 * GiB);
    assert.equal(fake.created.HostConfig.MemorySwap, 2 * GiB);
  });
});

test('WOC_INSTANCE_MEM_GB=2 with WOC_INSTANCE_MEM_SWAP_GB=1.5 sets Memory=2GiB and MemorySwap=3.5GiB', async (t) => {
  const fake = fakeDocker(t);

  await withEnv({ WOC_INSTANCE_MEM_GB: '2', WOC_INSTANCE_MEM_SWAP_GB: '1.5' }, async () => {
    await runInstance(inst, { keepImage: true });
    assert.equal(fake.created.HostConfig.Memory, 2 * GiB);
    assert.equal(fake.created.HostConfig.MemorySwap, Math.floor(3.5 * GiB));
  });
});

test('invalid or negative WOC_INSTANCE_MEM_SWAP_GB clamps safely to 0', async (t) => {
  const fake = fakeDocker(t);

  for (const bad of ['-1', '-0.5', 'abc', 'NaN', 'Infinity', '-Infinity', '']) {
    await withEnv({ WOC_INSTANCE_MEM_GB: '2', WOC_INSTANCE_MEM_SWAP_GB: bad }, async () => {
      const limits = resolveInstanceMemoryLimits();
      assert.equal(limits.instanceMemSwapGB, 0, `expected 0 for ${JSON.stringify(bad)}`);
      assert.equal(limits.memory, 2 * GiB);
      assert.equal(limits.memorySwap, 2 * GiB);

      await runInstance(inst, { keepImage: true });
      assert.equal(fake.created.HostConfig.Memory, 2 * GiB);
      assert.equal(fake.created.HostConfig.MemorySwap, 2 * GiB);
    });
  }
});

test('WOC_INSTANCE_MEM_GB unset/0 leaves HostConfig Memory and MemorySwap unset even if swap is configured', async (t) => {
  const fake = fakeDocker(t);

  await withEnv({ WOC_INSTANCE_MEM_GB: undefined, WOC_INSTANCE_MEM_SWAP_GB: '1.5' }, async () => {
    const limits = resolveInstanceMemoryLimits();
    assert.equal(limits.memory, 0);
    assert.equal(limits.memorySwap, 0);
    assert.equal(limits.instanceMemSwapGB, 1.5);

    await runInstance(inst, { keepImage: true });
    assert.equal(fake.created.HostConfig.Memory, undefined);
    assert.equal(fake.created.HostConfig.MemorySwap, undefined);
  });
});

test('buildDiagnostics includes configured swap allowance and MemorySwap', async (t) => {
  t.mock.method(Docker.prototype, 'info', async () => ({
    ServerVersion: '29.6.2',
    KernelVersion: '6.12.0',
    OperatingSystem: 'Linux',
    Architecture: 'aarch64',
    NCPU: 4,
    MemTotal: 8 * GiB,
    MemoryLimit: true,
    SwapLimit: true,
    CgroupVersion: '2',
    CgroupDriver: 'systemd',
    Driver: 'overlay2',
  }));
  t.mock.method(Docker.prototype, 'getImage', (image: string) => ({
    inspect: async () => ({ Id: image, Created: '2026-01-01T00:00:00Z' }),
  }));
  t.mock.method(Docker.prototype, 'listContainers', async () => []);

  await withEnv({ WOC_INSTANCE_MEM_GB: '2', WOC_INSTANCE_MEM_SWAP_GB: '1.5' }, async () => {
    const tgz = await buildDiagnostics([], Date.now() - 3600_000, { version: 'test', range: '1h' });
    const tarText = zlib.gunzipSync(tgz).toString('utf8');
    assert.match(tarText, /docker Swap额外额度=\+1\.5GiB\(总MemorySwap=3\.5GiB\)/);
  });
});
