/**
 * 离线重置面板账号密码（忘记超管密码时用）。
 *
 * 用法（在面板停止的前提下跑一次性容器，避免与面板的写入互相覆盖）：
 *   docker compose stop panel
 *   docker run --rm -v "$PWD/data-panel:/data" gloridust/woc-panel:latest \
 *     npm run reset-admin -- admin 'NewPassw0rd'
 *   docker compose up -d
 *
 * 也可以 docker exec 到正在运行的面板里跑，但必须紧接着 `docker restart woc-panel`：
 *   docker exec woc-panel npm run reset-admin -- admin 'NewPassw0rd'
 *   docker restart woc-panel
 * （面板运行期间只要它自己写一次 accounts.json，没被消费的标记就会被覆盖掉。）
 *
 * 实现上不直接改 passwordHash，而是写 `resetPassword: <bcrypt 哈希>` 标记，
 * 由面板启动时的 initStore() 消费：装上新密码、解禁账号、清掉标记。
 * 这样即使写错也不会把账号文件搞坏——标记不合法时面板会跳过并留日志。
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import bcrypt from 'bcryptjs';

const FILE = process.env.PANEL_DATA || '/data/panel/accounts.json';
const MIN_LEN = 6;

interface AccountFile {
  users: Array<Record<string, any>>;
  instances?: unknown[];
  settings?: unknown;
}

function usage(): never {
  console.error(`用法：
  npm run reset-admin -- <用户名> <新密码>     重置该账号密码（至少 ${MIN_LEN} 位）
  npm run reset-admin -- --list               列出所有账号

说明：只写一个 "resetPassword" 标记，重启面板后才生效，见 doc/部署与运维.md「重置超管密码」。`);
  process.exit(2);
}

function load(): AccountFile {
  if (!existsSync(FILE)) {
    console.error(`找不到账号文件 ${FILE}（面板还没初始化过？可用 PANEL_DATA 指定路径）`);
    process.exit(1);
  }
  try {
    const d = JSON.parse(readFileSync(FILE, 'utf8')) as AccountFile;
    if (!Array.isArray(d.users)) throw new Error('缺少 users 数组');
    return d;
  } catch (e: any) {
    console.error(`解析 ${FILE} 失败：${e?.message || e}`);
    process.exit(1);
  }
}

function save(d: AccountFile) {
  // 与 store.ts 的 persist() 保持一致：先写临时文件再原子替换，权限 0600
  mkdirSync(dirname(FILE), { recursive: true, mode: 0o700 });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(d, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
  chmodSync(FILE, 0o600);
}

function main() {
  const [name, password] = process.argv.slice(2);

  if (!name) usage();

  const data = load();

  if (name === '--list' || name === '-l') {
    console.log(`账号（${FILE}）：`);
    for (const u of data.users) {
      const flags = [String(u.role), u.disabled ? '已禁用' : '', u.resetPassword ? '待重置' : ''].filter(Boolean).join(' · ');
      console.log(`  ${u.username}  (${flags})`);
    }
    return;
  }

  if (!password) usage();
  if (String(password).length < MIN_LEN) {
    console.error(`密码至少 ${MIN_LEN} 位`);
    process.exit(2);
  }

  const target = data.users.find((u) => String(u.username).toLowerCase() === String(name).toLowerCase());
  if (!target) {
    console.error(`没有名为 '${name}' 的账号。现有账号：${data.users.map((u) => u.username).join(', ')}`);
    process.exit(1);
  }

  target.resetPassword = bcrypt.hashSync(String(password), 10);
  delete target.reset_password;
  save(data);

  console.log(`已为账号 '${target.username}' 写入重置标记（角色 ${target.role}）。`);
  console.log('下一步：重启面板让它生效');
  console.log('  docker compose up -d     # 之前 stop 过的话');
  console.log('  docker restart woc-panel # 面板仍在运行的话');
  if (target.role === 'admin') console.log('重置后请登录面板「修改密码」改成你自己的密码。');
}

main();
