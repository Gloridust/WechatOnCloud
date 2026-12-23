import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Cropper from 'react-easy-crop';
import { api, APP_LABELS, appProfile, fmtUploadSize, provisionProgressText, type PanelUser, type InstanceWithStatus, type VolEntry, type AppType, type VersionInfo } from '../api';
import { InstanceIcon, ICON_CHOICES } from '../AppIcon';
import { useUI, PasswordInput } from '../ui';
import { useAuth } from '../auth';
import { IcPlus, IcChevronRight, IcAlert, IcMonitor, IcUsers, IcCheck } from '../icons';
import { GridName, StateWord, PenMark, RowMenu, type RowMenuItem } from '../parts';

const BUSY_PHASES = ['downloading', 'extracting', 'installing'];

function fmtBytes(n: number): string {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`;
}
function fmtDate(ms: number): string {
  const d = new Date(ms);
  const p = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const MenuIcon = (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M4 6h16M4 12h16M4 18h16" />
  </svg>
);

// 折叠菜单的展开箭头
const CaretIcon = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
  </svg>
);

// 数据卷文件浏览器用的小图标（线性 SVG，统一描边风格，替代渲染不一致的 emoji）
const svgIcon = (children: JSX.Element, size = 16) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);
const FolderIcon = svgIcon(<path d="M3 7a2 2 0 0 1 2-2h3.5l2 2H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />, 18);
const FileIcon = svgIcon(
  <>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </>,
  18,
);
const DownloadIcon = svgIcon(
  <>
    <path d="M12 3v12" />
    <path d="M7 11l5 5 5-5" />
    <path d="M5 21h14" />
  </>,
);
const EditIcon = svgIcon(
  <>
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
  </>,
);
const TrashIcon = svgIcon(
  <>
    <path d="M3 6h18" />
    <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
    <path d="M6 6l1 14a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-14" />
  </>,
);

// 友好空状态：圆形图标 + 标题 + 说明 + 可选引导按钮（沿用首页 .empty-state 样式）
function EmptyState({ icon, title, sub, action }: { icon: JSX.Element; title: string; sub?: string; action?: JSX.Element }) {
  return (
    <div className="empty-state">
      <div className="empty-blob">{icon}</div>
      <div className="empty-title">{title}</div>
      {sub && <div className="empty-sub">{sub}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

const RELEASES_URL = 'https://github.com/Gloridust/WechatOnCloud/releases';

const DIAG_RANGE_OPTIONS = [
  { key: '24h', label: '24 小时' },
  { key: '7d', label: '7 天' },
  { key: '30d', label: '30 天' },
  { key: '1y', label: '1 年' },
];

// 「诊断与日志」（仅管理员）：单实例「日志」只记录该实例日志；这里一键打包全局——系统信息 +
// 面板运维日志 + 全部实例容器状态/日志 + 容器清单，便于排查部署/创建卡死/黑屏不可用等问题。
function DiagnosticsSection() {
  const [range, setRange] = useState('24h');
  const exportBundle = () => {
    // tar.gz 带 content-disposition: attachment，用隐藏 <a> 触发下载（带同源 cookie），不离开页面。
    const a = document.createElement('a');
    a.href = api.diagnosticsUrl(range);
    document.body.appendChild(a);
    a.click();
    a.remove();
  };
  return (
    <>
      <div className="section-row" style={{ marginTop: 22 }}>
        <span className="section-title">诊断与日志</span>
      </div>
      <div className="group">
        <div className="g-row">
          <span className="g-label">时间范围</span>
          <div className="seg-tabs seg-inline" role="radiogroup" aria-label="时间范围">
            {DIAG_RANGE_OPTIONS.map((r) => (
              <button
                key={r.key}
                role="radio"
                aria-checked={range === r.key}
                className={'seg-tab' + (range === r.key ? ' active' : '')}
                onClick={() => setRange(r.key)}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>
        <div className="g-row">
          <span className="g-label">
            诊断包
            <small>系统 / Docker 信息、面板日志、各实例容器状态与日志（.tar.gz）</small>
          </span>
          <button className="btn btn-primary entry-btn" onClick={exportBundle}>
            导出
          </button>
        </div>
        <a className="g-row g-link" href={api.panelLogUrl(range)} target="_blank" rel="noreferrer">
          <span className="g-label">查看面板日志</span>
          <IcChevronRight size={16} />
        </a>
      </div>
      <p className="group-foot">用于排查部署、创建卡死、黑屏、升级失败等问题。超过一年的日志自动清理；诊断包不含密码 / 密钥等敏感信息。</p>
    </>
  );
}

// 「关于」：显示真实构建版本号 + 检测新版（后台已每 6h 查 Docker Hub/GHCR；这里读缓存并可手动重查）。
function AboutSection({ isAdmin }: { isAdmin: boolean }) {
  const { toast, confirm } = useUI();
  const [info, setInfo] = useState<VersionInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [outdatedInst, setOutdatedInst] = useState(0); // 镜像落后的实例数（提示"更新面板≠更新实例"）
  const [remoteNewer, setRemoteNewer] = useState(false); // 远端有新实例镜像（本地还没拉）

  useEffect(() => {
    api.getVersion().then(setInfo).catch(() => {});
    if (isAdmin)
      api
        .upgradeStatus()
        .then((s) => {
          setOutdatedInst(s.outdatedCount);
          // 没有任何实例时不提示"实例镜像有新版"（全新安装的噪音）
          setRemoteNewer(s.remoteNewer === true && s.instances.length > 0);
        })
        .catch(() => {});
  }, [isAdmin]);

  // 一键更新面板：拉新镜像 + 派生 helper 容器重建 woc-panel（数据保留，带失败回滚）。
  // 触发后面板会被重建、本连接短暂中断，约 20s 后自动刷新到新版本。
  const selfUpdate = async () => {
    const ok = await confirm({
      title: info?.isDev ? '升级到正式版？' : '一键更新面板？',
      body: `将拉取最新${info?.isDev ? '正式发布' : ''}镜像并重建面板容器（数据/登录保留），约十几秒、期间面板会短暂重启，完成后自动刷新。${info?.latest ? `\n目标版本：${info.latest}` : ''}`,
      confirmText: info?.isDev ? '升级' : '更新',
    });
    if (!ok) return;
    setUpdating(true);
    try {
      const r = await api.selfUpdatePanel();
      toast(r.message || '已开始更新，面板将重启，请稍候…', 'ok');
      window.setTimeout(() => window.location.reload(), 25000); // 等新面板起来后自动刷新
    } catch (e: any) {
      toast(e.message || '更新失败', 'error');
      setUpdating(false);
    }
  };
  // 是否开发版由后端 info.isDev 给出（非正式 vX.Y.Z）。开发版允许一键「升级到正式版」。

  const check = async () => {
    setChecking(true);
    try {
      const r = await api.checkUpdate();
      setInfo(r);
      const rel = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(r.current);
      if (r.error) toast('检查失败：' + r.error, 'error');
      else if (r.hasUpdate) toast(`发现新版本 ${r.latest}`, 'ok');
      else if (!rel) toast(`最新发布 ${r.latest ?? '未知'}（当前为开发版）`, 'ok');
      else toast('已是最新版本', 'ok');
    } catch (e: any) {
      toast(e.message || '检查失败', 'error');
    } finally {
      setChecking(false);
    }
  };

  const updateNote = !info?.hasUpdate
    ? ''
    : !isAdmin
      ? '面板有新版本，请联系管理员更新。'
      : info.isDev
        ? '当前为开发版（本地 / 自构建）。「升级到正式版」会拉取最新正式发布镜像并重建面板，数据与登录保留，约十几秒内会短暂重启，完成后自动刷新。'
        : '「一键更新面板」会拉取新镜像并重建面板，数据与登录保留，约十几秒内会短暂重启，完成后自动刷新。';
  return (
    <>
      <div className="section-row" style={{ marginTop: 22 }}>
        <span className="section-title">关于</span>
      </div>
      <div className="group">
        <div className="g-row">
          <span className="g-label">云微 · WechatOnCloud</span>
          {info?.isDev ? <span className="tag">开发版</span> : info?.hasUpdate ? <span className="tag tag-warn">有新版</span> : null}
        </div>
        <div className="g-row">
          <span className="g-label">当前版本</span>
          <span className="g-value">{info?.current ?? '…'}</span>
        </div>
        {info?.latest && !info.error && (
          <div className="g-row">
            <span className="g-label">最新{info.isDev ? '发布' : '版本'}</span>
            <span className="g-value">{info.hasUpdate || info.isDev ? info.latest : `${info.latest}（已是最新）`}</span>
          </div>
        )}
        {info?.hasUpdate && isAdmin && (
          <div className="g-row">
            <span className="g-label">面板更新</span>
            <button className="btn btn-primary entry-btn" disabled={updating} onClick={selfUpdate}>
              {updating ? '更新中…' : info.isDev ? '升级到正式版' : '一键更新面板'}
            </button>
          </div>
        )}
        {isAdmin && (
          <button className="g-row g-link" disabled={checking || updating} onClick={check}>
            <span className="g-label">{checking ? '检查中…' : '检查更新'}</span>
            <span className="g-value">{info ? (info.checkedAt ? `上次 ${fmtDate(info.checkedAt)}` : '尚未检查') : ''}</span>
          </button>
        )}
        <a className="g-row g-link" href={info?.hasUpdate ? RELEASES_URL + '/latest' : RELEASES_URL} target="_blank" rel="noreferrer">
          <span className="g-label">{info?.hasUpdate ? '查看新版说明' : '发布日志'}</span>
          <IcChevronRight size={16} />
        </a>
      </div>
      {(updateNote || (isAdmin && (outdatedInst > 0 || remoteNewer)) || info?.error || info?.source) && (
        <p className="group-foot">
          {updateNote}
          {isAdmin && (outdatedInst > 0 || remoteNewer) && (
            <>
              {outdatedInst > 0 ? `另有 ${outdatedInst} 个实例的镜像可升级。` : '实例镜像检测到新版本。'}
              更新面板不会自动升级实例（二者是不同镜像），请在「实例」页用「全部升级」。
            </>
          )}
          {info?.source && `来源 ${info.source}。`}
          {info?.error && ` 检查失败：${info.error}`}
        </p>
      )}
    </>
  );
}

export default function Admin({ onOpenMenu, onChangePassword }: { onOpenMenu: () => void; onChangePassword: () => void }) {
  const nav = useNavigate();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const { toast, confirm } = useUI();
  const [users, setUsers] = useState<PanelUser[]>([]);
  const [instances, setInstances] = useState<InstanceWithStatus[]>([]);
  const [err, setErr] = useState('');
  const [creatingUser, setCreatingUser] = useState(false);
  const [creatingInst, setCreatingInst] = useState(false);
  const [assignInst, setAssignInst] = useState<InstanceWithStatus | null>(null); // 给实例选账户
  const [assignUser, setAssignUser] = useState<PanelUser | null>(null); // 给账户选实例
  const [resetTarget, setResetTarget] = useState<PanelUser | null>(null); // 重置密码弹窗
  const [renameUserTarget, setRenameUserTarget] = useState<PanelUser | null>(null); // 改用户名弹窗
  const [deleteInst, setDeleteInst] = useState<InstanceWithStatus | null>(null); // 删除实例弹窗
  const [renameInst, setRenameInst] = useState<InstanceWithStatus | null>(null); // 重命名实例弹窗
  const [securityInst, setSecurityInst] = useState<InstanceWithStatus | null>(null); // 安全（内存阈值）弹窗
  const [volumeInst, setVolumeInst] = useState<InstanceWithStatus | null>(null); // 数据卷管理弹窗
  const [iconInst, setIconInst] = useState<InstanceWithStatus | null>(null); // 图标编辑弹窗
  const [autoFriendInst, setAutoFriendInst] = useState<InstanceWithStatus | null>(null); // 自动通过好友配置弹窗
  const [acting, setActing] = useState<Record<string, string>>({}); // 实例 id → 进行中的动作文案（启动中/升级中…）
  // 管理页信息架构：实例 / 用户 / 系统 三个 Tab（此前 7 个区块一条长滚动，找东西全靠翻）。
  // 记住上次停留的 Tab（sessionStorage），升级轮询等跨 Tab 状态不受影响——Tab 只控制渲染。
  const [tab, setTabRaw] = useState<'inst' | 'users' | 'system'>(() => {
    const t = sessionStorage.getItem('woc_admin_tab');
    return t === 'users' || t === 'system' ? t : 'inst';
  });
  const setTab = (t: 'inst' | 'users' | 'system') => {
    setTabRaw(t);
    try {
      sessionStorage.setItem('woc_admin_tab', t);
    } catch {
      /* ignore */
    }
  };
  const [upg, setUpg] = useState<{ outdatedCount: number; outdatedIds: string[]; remoteNewer: boolean } | null>(null); // 镜像落后的实例 + 远端有新版
  const [upgradingAll, setUpgradingAll] = useState(false);
  const [upgProgress, setUpgProgress] = useState(''); // 一键升级进度文案（"2/5 · 升级「xxx」…"）
  const pollingRef = useRef(false); // 防止 load() 恢复轮询与手动发起的轮询并存
  // 未使用的旧数据卷（来自之前删实例时未勾选"彻底清除"）：允许复用以继承聊天记录，或显式删除。
  const [orphanVols, setOrphanVols] = useState<{ name: string; createdAt?: string; sizeBytes?: number }[]>([]);
  // 残留 woc-wx-* 容器（runInstance 启动失败遗留的 Created 容器等）：占着卷名让删卷报 409。
  const [orphanConts, setOrphanConts] = useState<{ id: string; name: string; status: string; volumeName?: string }[]>([]);
  const setAct = (id: string, label: string | null) =>
    setActing((a) => {
      const n = { ...a };
      if (label) n[id] = label;
      else delete n[id];
      return n;
    });

  const subs = users.filter((u) => u.role !== 'admin');
  const timer = useRef<number | undefined>(undefined);

  const load = async () => {
    if (!isAdmin) return; // 子账号无管理数据权限，管理页只给改密
    try {
      const [{ users }, { instances }] = await Promise.all([api.listUsers(), api.listInstances()]);
      setUsers(users);
      setInstances(instances);
    } catch (e: any) {
      setErr(e.message);
    }
    // 孤儿卷 / 残留容器独立 catch：docker 接口失败不应阻塞用户/实例视图
    try {
      const { volumes } = await api.listOrphanVolumes();
      setOrphanVols(volumes);
    } catch {
      /* ignore */
    }
    try {
      const s = await api.upgradeStatus();
      setUpg({ outdatedCount: s.outdatedCount, outdatedIds: s.outdatedIds, remoteNewer: s.remoteNewer === true });
      // 刷新页面/重进管理页时发现后台一键升级还在跑 → 恢复进度条与轮询
      if (s.upgradeAll.running && !pollingRef.current) void pollUpgradeAll();
    } catch {
      /* ignore：更新检测失败不影响管理页 */
    }
    try {
      const { containers } = await api.listOrphanContainers();
      setOrphanConts(containers);
    } catch {
      /* ignore */
    }
  };

  const removeOrphanCont = async (c: { id: string; name: string }) => {
    const ok = await confirm({
      title: `删除残留容器「${c.name}」？`,
      body: '此容器不属于任何登记实例（多为创建失败遗留）。删除不会动数据卷，删后才能继续清理同名旧数据卷。',
      danger: true,
      confirmText: '删除容器',
    });
    if (!ok) return;
    try {
      await api.deleteOrphanContainer(c.id);
      toast('已删除残留容器，可继续清理数据卷', 'ok');
      setOrphanConts((cs) => cs.filter((x) => x.id !== c.id));
      // 容器走了之后，原本被它占着的卷可能从"被引用"翻成"孤儿"，刷新一次
      try {
        const { volumes } = await api.listOrphanVolumes();
        setOrphanVols(volumes);
      } catch {
        /* ignore */
      }
    } catch (e: any) {
      toast(e.message || '删除失败', 'error');
    }
  };

  const removeOrphanVol = async (name: string) => {
    const ok = await confirm({
      title: `彻底删除数据卷「${name}」？`,
      body: '该卷里保存的微信本地数据（聊天记录缓存等）将永久消失，无法恢复。',
      danger: true,
      confirmText: '彻底删除',
    });
    if (!ok) return;
    try {
      await api.deleteOrphanVolume(name);
      toast('已删除数据卷', 'ok');
      setOrphanVols((vs) => vs.filter((v) => v.name !== name));
    } catch (e: any) {
      toast(e.message || '删除失败', 'error');
    }
  };

  useEffect(() => {
    load();
    return () => window.clearTimeout(timer.current);
  }, []);

  // 安装/更新、后台创建（拉镜像）进行中时轮询进度
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (instances.some((i) => BUSY_PHASES.includes(i.wechat.phase) || i.provision?.state === 'creating')) timer.current = window.setTimeout(load, 1500);
    return () => window.clearTimeout(timer.current);
  }, [instances]);

  const trigger = async (inst: InstanceWithStatus, kind: 'install' | 'update') => {
    try {
      await (kind === 'install' ? api.instanceWechatInstall(inst.id) : api.instanceWechatUpdate(inst.id));
      setInstances((list) =>
        list.map((i) =>
          i.id === inst.id ? { ...i, wechat: { ...i.wechat, phase: 'downloading', percent: -1, message: '正在准备…' } } : i,
        ),
      );
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(load, 1000);
      toast(kind === 'install' ? '已开始下载微信' : '已开始更新', 'ok');
    } catch (e: any) {
      toast(e.message || '操作失败', 'error');
    }
  };

  const start = async (inst: InstanceWithStatus) => {
    setAct(inst.id, '启动中…');
    try {
      const r = await api.instanceStart(inst.id);
      // 容器不存在时服务端转为后台重新创建（可能要拉镜像），进度和结果显示在实例行上
      if (r?.started) toast('已开始创建容器，进度见实例列表', 'info');
      else toast('实例已启动', 'ok');
      await load();
    } catch (e: any) {
      toast(e.message || '启动失败', 'error');
    } finally {
      setAct(inst.id, null);
    }
  };

  const lifecycle = async (inst: InstanceWithStatus, kind: 'stop' | 'restart' | 'upgrade') => {
    const label = kind === 'stop' ? '停止中…' : kind === 'upgrade' ? '升级中…' : '重启中…';
    setAct(inst.id, label);
    try {
      if (kind === 'upgrade') {
        // 升级是后端异步任务（拉镜像可能数分钟）：发起后轮询 upgradingIds 直到完成，
        // 避免同步等待被反代掐断而误报失败（旧版实况）。
        await api.instanceUpgrade(inst.id);
        toast('已开始升级：拉取最新镜像并重建（后台进行）…', 'info');
        for (let i = 0; i < 400; i++) {
          await new Promise((res) => setTimeout(res, 3000));
          try {
            const s = await api.upgradeStatus();
            if (!s.upgradingIds.includes(inst.id)) {
              // 完成后据"是否仍落后"给结论（失败详情在面板日志）
              if (s.outdatedIds.includes(inst.id)) toast('升级未完成，请查看「面板日志」', 'error');
              else toast('已升级到最新镜像并重启', 'ok');
              break;
            }
          } catch {
            /* 面板短暂不可达，继续轮询 */
          }
        }
      } else {
        await (kind === 'stop' ? api.instanceStop(inst.id) : api.instanceRestart(inst.id));
        toast(kind === 'stop' ? '已停止' : '已重启', 'ok');
      }
      await load();
    } catch (e: any) {
      toast(e.message || '操作失败', 'error');
    } finally {
      setAct(inst.id, null);
    }
  };

  // 轮询一键升级进度直到完成（3s 一次；异常网络下最多轮 30 分钟兜底退出）。
  // 发起升级与"刷新页面后发现后台还在跑"（load 里检测）都走这里。
  const pollUpgradeAll = async () => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    setUpgradingAll(true);
    try {
      for (let i = 0; i < 600; i++) {
        await new Promise((res) => setTimeout(res, 3000));
        try {
          const s = await api.upgradeStatus();
          const p = s.upgradeAll;
          if (p.running) {
            // 拉取阶段 total=0，只显示 phase；进入逐个升级后显示 n/total
            setUpgProgress(p.total ? `${p.done}/${p.total}${p.phase ? ` · ${p.phase}` : ''}` : p.phase || '…');
            continue;
          }
          if (p.total === 0) toast('所有实例已是最新镜像', 'ok');
          else
            toast(
              `升级完成：成功 ${p.total - p.failed}${p.failed ? `、失败 ${p.failed}（看面板日志）` : ''}`,
              p.failed ? 'error' : 'ok',
            );
          break;
        } catch {
          /* 面板短暂不可达（不影响后台任务），继续轮询 */
        }
      }
      await load();
    } finally {
      pollingRef.current = false;
      setUpgradingAll(false);
      setUpgProgress('');
    }
  };

  // 一键升级全部"镜像落后"的实例。后端异步执行（先统一拉镜像、再逐个重建，可能数分钟），
  // 这里发起后轮询 upgrade-status 里的进度，避免单个请求悬死（旧版同步等待被反馈"一直卡死"）。
  const upgradeAll = async () => {
    const n = upg?.outdatedCount || 0;
    const ok = await confirm({
      title: n ? `升级全部 ${n} 个可升级实例？` : '拉取新版镜像并升级全部实例？',
      body: '后台先拉取最新实例镜像，再逐个重建（数据保留）；期间这些实例会短暂重连，可离开本页。',
      confirmText: '全部升级',
    });
    if (!ok) return;
    setUpgradingAll(true);
    try {
      await api.upgradeAllInstances();
      toast('已开始升级（后台进行，可离开本页）…', 'info');
      await pollUpgradeAll();
    } catch (e: any) {
      toast(e.message || '升级失败', 'error');
      setUpgradingAll(false);
      setUpgProgress('');
    }
  };

  const instName = (id: string) => instances.find((i) => i.id === id)?.name || id;
  const usersForInstance = (id: string) => subs.filter((u) => u.allowedInstances.includes(id));

  const toggle = async (u: PanelUser) => {
    try {
      await api.setDisabled(u.id, !u.disabled);
      toast(u.disabled ? '已启用' : '已禁用', 'ok');
    } catch (e: any) {
      toast(e.message, 'error');
    }
    load();
  };
  const removeUser = async (u: PanelUser) => {
    const ok = await confirm({ title: `删除子账号「${u.username}」？`, body: '该账户将无法再登录。', danger: true, confirmText: '删除' });
    if (!ok) return;
    try {
      await api.deleteUser(u.id);
      toast('已删除', 'ok');
    } catch (e: any) {
      toast(e.message, 'error');
    }
    load();
  };

  return (
    <div className="ws-page">
      <header className="ws-head">
        <button className="ws-menu" onClick={onOpenMenu} aria-label="菜单">
          {MenuIcon}
        </button>
        <span className="ws-title">{isAdmin ? '管理' : '设置'}</span>
      </header>

      <div className="content">
        {err && <div className="error">{err}</div>}

        {/* 三 Tab 信息架构：实例（日常） / 用户（账号权限） / 系统（维护+诊断+关于）。
            牛奶布艺分段选择器：凹槽 + 浮起的选中胶囊；角标点提示"该 Tab 里有事要处理"。 */}
        {isAdmin && (
          <div className="seg-tabs" role="tablist">
            {(
              [
                { key: 'inst', label: '实例', dot: !!(upg?.outdatedCount || upg?.remoteNewer) && instances.length > 0 },
                { key: 'users', label: '用户', dot: false },
                { key: 'system', label: '系统', dot: orphanConts.length + orphanVols.length > 0 },
              ] as const
            ).map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                className={'seg-tab' + (tab === t.key ? ' active' : '')}
                onClick={() => setTab(t.key)}
              >
                {t.label}
                {t.dot && <span className="seg-dot" />}
              </button>
            ))}
          </div>
        )}

        {isAdmin && tab === 'inst' && (
          <>
            <div className="section-row">
              <span className="section-count">共 {instances.length} 个实例</span>
              <button className="btn-text btn-text-icon" onClick={() => setCreatingInst(true)}>
                <IcPlus size={16} />
                新建实例
              </button>
            </div>
            {!!(upg?.outdatedCount || upg?.remoteNewer) && instances.length > 0 && (
              <div className="upgrade-banner">
                <span className="upgrade-banner-ic">
                  <IcAlert size={18} />
                </span>
                <span className="upgrade-banner-text">
                  <b>
                    {upg.outdatedCount ? `有 ${upg.outdatedCount} 个实例的镜像可升级` : '实例镜像有新版本可拉取'}
                  </b>
                  <span>更新面板不会顺带升级实例，二者是不同镜像。升级会保留聊天记录。</span>
                </span>
                <button className="btn btn-primary s-btn" disabled={upgradingAll} onClick={upgradeAll}>
                  {upgradingAll ? `升级中 ${upgProgress || '…'}` : '全部升级'}
                </button>
              </div>
            )}
            {instances.length === 0 ? (
              <EmptyState
                icon={<IcMonitor size={44} />}
                title="还没有实例"
                sub="新建一个实例（微信 / Chromium 浏览器），进入后即可在浏览器里使用"
                action={
                  <button className="btn btn-primary" onClick={() => setCreatingInst(true)}>
                    <IcPlus size={18} />
                    新建实例
                  </button>
                }
              />
            ) : (
              <ul className="entry-table" aria-label="实例">
                {instances.map((inst, i) => (
                  <InstanceAdminCard
                    key={inst.id}
                    no={i + 1}
                    inst={inst}
                    outdated={!!upg?.outdatedIds.includes(inst.id)}
                    userCount={usersForInstance(inst.id).length}
                    acting={acting[inst.id]}
                    onEnter={() => nav(`/i/${inst.id}`)}
                    onTrigger={trigger}
                    onStart={() => start(inst)}
                    onStop={() => lifecycle(inst, 'stop')}
                    onRestart={() => lifecycle(inst, 'restart')}
                    onUpgrade={() => lifecycle(inst, 'upgrade')}
                    onRename={() => setRenameInst(inst)}
                    onAssign={() => setAssignInst(inst)}
                    onDelete={() => setDeleteInst(inst)}
                    onSecurity={() => setSecurityInst(inst)}
                    onVolume={() => setVolumeInst(inst)}
                    onIcon={() => setIconInst(inst)}
                    onAutoFriend={() => setAutoFriendInst(inst)}
                  />
                ))}
              </ul>
            )}

          </>
        )}

        {isAdmin && tab === 'users' && (
          <>
            <div className="section-row">
              <span className="section-title">子账号</span>
              <button className="btn-text btn-text-icon" onClick={() => setCreatingUser(true)}>
                <IcPlus size={16} />
                新建子账号
              </button>
            </div>
            {subs.length === 0 ? (
              <EmptyState
                icon={<IcUsers size={44} />}
                title="还没有子账号"
                sub="子账号是登录这套面板的身份，可按账号分配能访问哪些实例"
                action={
                  <button className="btn btn-primary" onClick={() => setCreatingUser(true)}>
                    <IcPlus size={18} />
                    新建子账号
                  </button>
                }
              />
            ) : (
              <ul className="entry-table no-av" aria-label="子账号">
                {subs.map((u) => (
                  <li key={u.id} className="entry">
                    <div className="entry-main">
                      <div className="entry-body">
                        <GridName name={u.username} className="entry-name" />
                        <div className="entry-meta">
                          {u.allowedInstances.length > 0 ? (
                            u.allowedInstances.map((id) => (
                              <span key={id} className="chip chip-static">
                                {instName(id)}
                              </span>
                            ))
                          ) : (
                            <span>未分配实例，登录后看不到任何实例</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="entry-state">
                      {u.disabled ? <span className="tag tag-off">已禁用</span> : <span className="tag tag-on">正常</span>}
                    </div>
                    <div className="entry-act">
                      <button className="btn entry-btn" onClick={() => setAssignUser(u)}>
                        可访问实例
                      </button>
                      <RowMenu
                        items={[
                          { label: '改名', onClick: () => setRenameUserTarget(u) },
                          { label: u.disabled ? '启用' : '禁用', onClick: () => toggle(u) },
                          { label: '重置密码', onClick: () => setResetTarget(u) },
                          { sep: true },
                          { label: '删除子账号', danger: true, onClick: () => removeUser(u) },
                        ]}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        {isAdmin && tab === 'system' && (
          <>
            {orphanConts.length > 0 && (
              <>
                <div className="section-row">
                  <span className="section-title">残留容器</span>
                </div>
                <p className="section-desc">不属于任何登记实例，多为创建失败遗留。它们占着数据卷名，先删掉它们才能删除同名数据卷。</p>
                <ul className="entry-table no-av" aria-label="残留容器">
                  {orphanConts.map((c) => (
                    <li key={c.id} className="entry">
                      <div className="entry-main">
                        <div className="entry-body">
                          <span className="entry-name mono">{c.name}</span>
                          {c.volumeName && <div className="entry-meta mono">占用卷 {c.volumeName}</div>}
                        </div>
                      </div>
                      <div className="entry-state">
                        <span className="tag tag-muted" title={`容器状态：${c.status || 'unknown'}`}>
                          残留
                        </span>
                      </div>
                      <div className="entry-act">
                        <button className="btn btn-danger-outline entry-btn" onClick={() => removeOrphanCont(c)}>
                          删除容器
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {orphanVols.length > 0 && (
              <>
                <div className="section-row" style={{ marginTop: 22 }}>
                  <span className="section-title">未使用的数据卷</span>
                </div>
                <p className="section-desc">删除实例时没勾选「同时永久删除聊天记录」就会留下来。新建实例时可以复用，继承原来的聊天记录。</p>
                <ul className="entry-table no-av" aria-label="未使用的数据卷">
                  {orphanVols.map((v) => (
                    <li key={v.name} className="entry">
                      <div className="entry-main">
                        <div className="entry-body">
                          <span className="entry-name mono">{v.name}</span>
                          <div className="entry-meta">
                            {v.createdAt ? `创建于 ${v.createdAt.slice(0, 10)}` : '创建时间未知'}
                            {typeof v.sizeBytes === 'number' && <span>{(v.sizeBytes / 1024 / 1024).toFixed(1)} MB</span>}
                          </div>
                        </div>
                      </div>
                      <div className="entry-state">
                        <span className="tag tag-muted">未挂载</span>
                      </div>
                      <div className="entry-act">
                        <button className="btn entry-btn" onClick={() => setCreatingInst(true)} title="去「新建实例」，在「数据卷」下拉里选择复用此卷">
                          复用
                        </button>
                        <RowMenu items={[{ label: '彻底删除', danger: true, onClick: () => removeOrphanVol(v.name) }]} />
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}

        {/* 账号：所有人（含子账号）都能在此改密。管理员放「用户」Tab，子账号无 Tab 直接显示 */}
        {(!isAdmin || tab === 'users') && (
          <>
            <div className="section-row" style={{ marginTop: isAdmin ? 22 : 0 }}>
              <span className="section-title">账号</span>
            </div>
            <ul className="entry-table no-av" aria-label="我的账号">
              <li className="entry">
                <div className="entry-main">
                  <div className="entry-body">
                    <GridName name={user?.username || ''} className="entry-name" />
                    <div className="entry-meta">{isAdmin ? '可访问全部实例' : `可访问 ${user?.allowedInstances.length ?? 0} 个实例`}</div>
                  </div>
                </div>
                <div className="entry-state">{isAdmin ? <span className="tag">管理员</span> : <span className="tag tag-on">子账号</span>}</div>
                <div className="entry-act">
                  <button className="btn entry-btn" onClick={onChangePassword}>
                    修改密码
                  </button>
                </div>
              </li>
            </ul>
          </>
        )}

        {isAdmin && tab === 'system' && <DiagnosticsSection />}
        {(!isAdmin || tab === 'system') && <AboutSection isAdmin={isAdmin} />}
      </div>

      {creatingUser && (
        <CreateUser
          instances={instances}
          onClose={() => setCreatingUser(false)}
          onDone={() => {
            setCreatingUser(false);
            load();
          }}
        />
      )}
      {creatingInst && (
        <CreateInstance
          subs={subs}
          onClose={() => setCreatingInst(false)}
          onDone={() => {
            setCreatingInst(false);
            load();
          }}
        />
      )}
      {assignInst && (
        <AssignUsers
          inst={assignInst}
          subs={subs}
          onClose={() => setAssignInst(null)}
          onDone={() => {
            setAssignInst(null);
            load();
          }}
        />
      )}
      {assignUser && (
        <AssignInstances
          user={assignUser}
          instances={instances}
          onClose={() => setAssignUser(null)}
          onDone={() => {
            setAssignUser(null);
            load();
          }}
        />
      )}
      {resetTarget && (
        <ResetPassword
          user={resetTarget}
          onClose={() => setResetTarget(null)}
          onDone={() => {
            setResetTarget(null);
            toast('密码已重置', 'ok');
          }}
        />
      )}
      {renameUserTarget && (
        <RenameUser
          user={renameUserTarget}
          onClose={() => setRenameUserTarget(null)}
          onDone={() => {
            setRenameUserTarget(null);
            toast('用户名已修改', 'ok');
            load();
          }}
        />
      )}
      {deleteInst && (
        <DeleteInstance
          inst={deleteInst}
          onClose={() => setDeleteInst(null)}
          onDone={() => {
            setDeleteInst(null);
            toast('实例已删除', 'ok');
            load();
          }}
        />
      )}
      {renameInst && (
        <RenameInstance
          inst={renameInst}
          onClose={() => setRenameInst(null)}
          onDone={() => {
            setRenameInst(null);
            toast('已重命名', 'ok');
            load();
          }}
        />
      )}
      {autoFriendInst && (
        <InstanceAutoFriend
          inst={autoFriendInst}
          onClose={() => setAutoFriendInst(null)}
          onDone={() => {
            toast('自动通过好友配置已保存', 'ok');
            load();
          }}
        />
      )}
      {securityInst && (
        <InstanceSecurity
          inst={securityInst}
          onClose={() => setSecurityInst(null)}
          onDone={() => {
            toast('已保存安全阈值', 'ok');
            load();
          }}
        />
      )}
      {volumeInst && (
        <VolumeManager inst={volumeInst} onClose={() => setVolumeInst(null)} onChanged={load} />
      )}
      {iconInst && (
        <InstanceIconEditor
          inst={iconInst}
          onClose={() => setIconInst(null)}
          onDone={() => {
            toast('已更新图标', 'ok');
            load();
          }}
        />
      )}
    </div>
  );
}

function RenameInstance({ inst, onClose, onDone }: { inst: InstanceWithStatus; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(inst.name);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api.renameInstance(inst.id, name.trim());
      onDone();
    } catch (e: any) {
      setErr(e.message || '重命名失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>重命名实例</h2>
        <input className="input" placeholder="实例名称" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy || !name.trim() || name.trim() === inst.name}>
            保存
          </button>
        </div>
      </form>
    </div>
  );
}

function RenameUser({ user, onClose, onDone }: { user: PanelUser; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(user.username);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api.renameUser(user.id, name.trim());
      onDone();
    } catch (e: any) {
      setErr(e.message || '改名失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>修改用户名</h2>
        <input className="input" placeholder="新用户名（3-20 位字母/数字/下划线）" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
        <div className="muted small" style={{ marginTop: 6 }}>改的是登录用户名；改后保持登录，下次用新用户名登录。</div>
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy || !name.trim() || name.trim() === user.username}>
            保存
          </button>
        </div>
      </form>
    </div>
  );
}

function ResetPassword({ user, onClose, onDone }: { user: PanelUser; onClose: () => void; onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [confirm, setConfirm] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && pw !== confirm;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    if (pw !== confirm) {
      setErr('两次输入的新密码不一致');
      return;
    }
    setBusy(true);
    try {
      await api.resetUser(user.id, pw);
      onDone();
    } catch (e: any) {
      setErr(e.message || '重置失败');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>重置「{user.username}」的密码</h2>
        <PasswordInput placeholder="新密码（至少 6 位）" autoComplete="new-password" value={pw} onChange={setPw} />
        <PasswordInput placeholder="再次输入新密码" autoComplete="new-password" value={confirm} onChange={setConfirm} />
        {(mismatch || err) && <div className="error">{mismatch ? '两次输入的新密码不一致' : err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy || pw.length < 6 || pw !== confirm}>
            重置
          </button>
        </div>
      </form>
    </div>
  );
}

// 「安全」弹窗：编辑某实例的内存安全阀（soft / hard）。
// soft：超过且无人在远程会话时主动重启（柔和自愈，不打扰）
// hard：超过即强制重启（无视会话，防止 OOM）
// 留空 = 使用面板全局默认（来自 env）。
function InstanceSecurity({ inst, onClose, onDone }: { inst: InstanceWithStatus; onClose: () => void; onDone: () => void }) {
  const { toast, confirm } = useUI();
  const [data, setData] = useState<import('../api').MemLimits | null>(null);
  // 输入字段：空串 = "使用默认"（→ 提交时映射为 null）
  const [softStr, setSoftStr] = useState('');
  const [hardStr, setHardStr] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [regenBusy, setRegenBusy] = useState(false);

  const regenMachineId = async () => {
    const ok = await confirm({
      title: '重置该实例的设备 ID？',
      body: '会生成一个全新的设备标识（machine-id）并重启实例，相当于"换一台新设备"。微信需要重新扫码登录。适用于该账号被微信判定设备风险、登录即被强制退出的情况。',
      danger: true,
      confirmText: '重置并重启',
    });
    if (!ok) return;
    setRegenBusy(true);
    try {
      await api.regenMachineId(inst.id);
      toast('已重置设备 ID，实例正在重启，请稍后重新扫码登录', 'ok');
      onClose();
      onDone();
    } catch (e: any) {
      toast(e.message || '重置失败', 'error');
    } finally {
      setRegenBusy(false);
    }
  };

  // 首次加载 + 每 5s 刷新 currentMB（运行实例的实时内存）
  useEffect(() => {
    let alive = true;
    const fetchOnce = async (initial: boolean) => {
      try {
        const d = await api.getInstanceMemLimits(inst.id);
        if (!alive) return;
        setData(d);
        if (initial) {
          setSoftStr(d.soft == null ? '' : String(d.soft));
          setHardStr(d.hard == null ? '' : String(d.hard));
          setLoaded(true);
        }
      } catch (e: any) {
        if (alive && initial) {
          setErr(e?.message || '读取失败');
          setLoaded(true);
        }
      }
    };
    fetchOnce(true);
    const t = window.setInterval(() => fetchOnce(false), 5000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [inst.id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const parse = (s: string): number | null => {
      const t = s.trim();
      if (t === '') return null;
      const n = Number(t);
      if (!Number.isInteger(n)) throw new Error('阈值需为整数（MiB）');
      return n;
    };
    let s: number | null;
    let h: number | null;
    try {
      s = parse(softStr);
      h = parse(hardStr);
    } catch (e: any) {
      setErr(e.message);
      return;
    }
    if (s != null && h != null && s >= h) {
      setErr('soft 阈值需小于 hard 阈值');
      return;
    }
    setBusy(true);
    try {
      await api.setInstanceMemLimits(inst.id, s, h);
      onDone();
      onClose();
    } catch (e: any) {
      setErr(e.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  const resetToDefault = () => {
    setSoftStr('');
    setHardStr('');
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit} style={{ maxWidth: 460 }}>
        <h2>内存安全阈值 · {inst.name}</h2>
        {!loaded ? (
          <div className="muted small" style={{ padding: '14px 0' }}>读取中…</div>
        ) : !data ? (
          <div className="error">{err || '读取失败'}</div>
        ) : (
          <>
            <div className="muted small" style={{ lineHeight: 1.6 }}>
              当 KasmVNC/Xvnc 长跑泄漏内存时，面板的 watchdog 会自动重启实例。两档阈值（单位 MiB）：
              <br />
              <b>soft</b>：超过且<b>无人在远程会话</b>时柔和重启（不打扰使用者）。
              <br />
              <b>hard</b>：超过即<b>强制重启</b>，无视会话，防止 OOM 拖垮宿主。
            </div>

            <div className="security-status">
              <div className="security-row">
                <span>当前内存</span>
                <b>{data.currentMB > 0 ? `${data.currentMB} MiB` : '—'}</b>
              </div>
              <div className="security-row">
                <span>面板默认</span>
                <span className="muted">soft {data.defaultSoft} · hard {data.defaultHard}</span>
              </div>
              <div className="security-row">
                <span>巡检间隔</span>
                <span className="muted">
                  {data.watchdogEnabled ? `每 ${data.intervalSec}s` : 'watchdog 已关闭'}
                </span>
              </div>
            </div>

            <div className="field-label" style={{ marginTop: 12 }}>soft 阈值（留空 = 用默认 {data.defaultSoft}）</div>
            <input
              className="input"
              inputMode="numeric"
              placeholder={`${data.defaultSoft}`}
              value={softStr}
              onChange={(e) => setSoftStr(e.target.value.replace(/[^0-9]/g, ''))}
            />
            <div className="field-label" style={{ marginTop: 8 }}>hard 阈值（留空 = 用默认 {data.defaultHard}）</div>
            <input
              className="input"
              inputMode="numeric"
              placeholder={`${data.defaultHard}`}
              value={hardStr}
              onChange={(e) => setHardStr(e.target.value.replace(/[^0-9]/g, ''))}
            />
            <div className="muted small" style={{ marginTop: 6 }}>
              提示：日常活跃内存约 1500 MiB；soft 建议略高于此（如 2000），hard 建议远低于宿主可用内存（如 3000~4000）。
            </div>

            <div className="field-label" style={{ marginTop: 16 }}>设备身份（machine-id）</div>
            <div className="muted small" style={{ lineHeight: 1.6 }}>
              微信会用设备标识做风控。若该账号被判定<b>设备风险</b>、登录后被强制退出且反复循环，
              可重置为一个全新的唯一设备 ID（相当于换台新设备），再重新扫码登录。会重启该实例。
            </div>
            <button
              type="button"
              className="btn"
              style={{ marginTop: 8, alignSelf: 'flex-start' }}
              onClick={regenMachineId}
              disabled={regenBusy || busy}
            >
              {regenBusy ? '重置中…' : '↻ 重置设备 ID 并重启'}
            </button>

            {err && <div className="error">{err}</div>}
          </>
        )}
        <div className="modal-actions">
          <button type="button" className="btn-text" onClick={resetToDefault} disabled={busy}>
            ↺ 恢复默认
          </button>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy || !loaded || !data}>
            保存
          </button>
        </div>
      </form>
    </div>
  );
}

// 「自动通过好友」弹窗：实例级开关 + 通过间隔 + 自定义欢迎语 + 关键词(完全等于)→群 映射 + 执行日志。
const EMPTY_AUTO_FRIEND: import('../api').AutoFriendConfig = {
  enabled: false,
  intervalSec: 60,
  welcomeText: '',
  ambiguousReply: '关键词匹配到多个群，请只发送一个关键词',
  keywordGroups: [],
  dailyLimit: 50,
};

function InstanceAutoFriend({ inst, onClose, onDone }: { inst: InstanceWithStatus; onClose: () => void; onDone: () => void }) {
  const [cfg, setCfg] = useState<import('../api').AutoFriendConfig>(inst.autoFriend || EMPTY_AUTO_FRIEND);
  const [available, setAvailable] = useState(false);
  const [log, setLog] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api.getInstanceAutoFriend(inst.id).then((v) => {
      if (!alive) return;
      setCfg(v.config || EMPTY_AUTO_FRIEND);
      setAvailable(!!v.available);
      setLog(v.log || '');
      setLoaded(true);
    }).catch((e: any) => {
      if (!alive) return;
      setErr(e.message || '读取配置失败');
      setLoaded(true);
    });
    return () => { alive = false; };
  }, [inst.id]);

  const refreshLog = async () => {
    try {
      const r = await api.getInstanceAutoFriendLog(inst.id);
      setLog(r.log || '');
    } catch { /* ignore */ }
  };

  const setRule = (i: number, field: 'keyword' | 'group', value: string) => {
    setCfg((c) => ({
      ...c,
      keywordGroups: c.keywordGroups.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)),
    }));
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api.setInstanceAutoFriend(inst.id, cfg);
      onDone();
      onClose();
    } catch (e: any) {
      setErr(e.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit} style={{ maxWidth: 620 }}>
        <h2>自动通过好友 · {inst.name}</h2>
        {loaded && !available && (
          <div className="error">当前实例镜像不支持此功能，请先在实例菜单点「升级实例」更新镜像。</div>
        )}
        <label className="field-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <input type="checkbox" checked={cfg.enabled} onChange={(e) => setCfg((c) => ({ ...c, enabled: e.target.checked }))} />
          启用自动通过好友（仅本实例生效，其他实例不受影响）
        </label>
        <div style={{ display: 'flex', gap: 12 }}>
          <label className="s-field" style={{ flex: 1 }}>
            <span className="field-label">通过间隔（秒 / 人）</span>
            <input className="input" type="number" min={10} max={3600} value={cfg.intervalSec}
              onChange={(e) => setCfg((c) => ({ ...c, intervalSec: Number(e.target.value) }))} />
          </label>
          <label className="s-field" style={{ flex: 1 }}>
            <span className="field-label">每日动作上限</span>
            <input className="input" type="number" min={1} max={500} value={cfg.dailyLimit}
              onChange={(e) => setCfg((c) => ({ ...c, dailyLimit: Number(e.target.value) }))} />
          </label>
        </div>
        <label className="field-label" htmlFor="af-welcome">通过后自动回复（欢迎语，可留空）</label>
        <textarea id="af-welcome" className="input" maxLength={500} rows={3} style={{ resize: 'vertical' }}
          placeholder="例如：你好，请发送关键词获取对应的群"
          value={cfg.welcomeText} onChange={(e) => setCfg((c) => ({ ...c, welcomeText: e.target.value }))} />
        <label className="field-label" htmlFor="af-ambiguous">一条消息命中多个关键词时自动回复</label>
        <input id="af-ambiguous" className="input" maxLength={200} value={cfg.ambiguousReply}
          onChange={(e) => setCfg((c) => ({ ...c, ambiguousReply: e.target.value }))} />
        <div className="field-label">关键词 → 群（完全等于匹配；一个关键词对应一个群）</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {cfg.keywordGroups.map((r, i) => (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input className="input" style={{ flex: 1 }} placeholder="关键词" maxLength={60} value={r.keyword}
                onChange={(e) => setRule(i, 'keyword', e.target.value)} />
              <span className="muted">→</span>
              <input className="input" style={{ flex: 2 }} placeholder="群名（精确）" maxLength={80} value={r.group}
                onChange={(e) => setRule(i, 'group', e.target.value)} />
              <button type="button" className="btn" onClick={() => setCfg((c) => ({
                ...c, keywordGroups: c.keywordGroups.filter((_, idx) => idx !== i),
              }))}>删</button>
            </div>
          ))}
          <button type="button" className="btn" onClick={() => setCfg((c) => ({
            ...c, keywordGroups: [...c.keywordGroups, { keyword: '', group: '' }],
          }))}>+ 添加规则</button>
        </div>
        <div className="muted small" style={{ marginTop: 8 }}>
          任意时间内任意消息参与匹配；命中多条规则按上面填写的内容回复错误提示。拉群要求该账号对目标群有邀请权限，若群开启「群聊邀请确认」需群主确认。有人正在查看/操作该实例桌面时自动化会自动暂停。
        </div>
        <div className="field-label" style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>执行日志（最近 200 行）</span>
          <button type="button" className="btn-text" onClick={refreshLog}>刷新</button>
        </div>
        <pre style={{ maxHeight: 140, overflow: 'auto', fontSize: 11, whiteSpace: 'pre-wrap', margin: 0 }}>
          {log || '暂无日志'}
        </pre>
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
          <button className="btn btn-primary" disabled={busy || !loaded}>保存</button>
        </div>
      </form>
    </div>
  );
}

function DeleteInstance({ inst, onClose, onDone }: { inst: InstanceWithStatus; onClose: () => void; onDone: () => void }) {
  const [purge, setPurge] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setErr('');
    setBusy(true);
    try {
      await api.deleteInstance(inst.id, purge);
      onDone();
    } catch (e: any) {
      setErr(e.message || '删除失败');
      setBusy(false);
    }
  };
  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 360 }}>
        <h2>删除实例「{inst.name}」？</h2>
        <div className="muted" style={{ fontSize: 14, lineHeight: 1.5 }}>
          容器会被移除。默认保留聊天记录（数据卷），之后可重建同名实例恢复。
        </div>
        <button
          type="button"
          role="checkbox"
          aria-checked={purge}
          className={'purge-opt' + (purge ? ' on' : '')}
          onClick={() => setPurge((v) => !v)}
        >
          <span className="purge-check">{purge && <IcCheck size={14} />}</span>
          <span>
            同时永久删除聊天记录（数据卷）
            <span className="muted small" style={{ display: 'block' }}>不可恢复，请谨慎勾选</span>
          </span>
        </button>
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-danger" disabled={busy} onClick={submit}>
            {purge ? '连数据一起删除' : '删除实例'}
          </button>
        </div>
      </div>
    </div>
  );
}

// 管理页的实例行：含微信版本管理（下载/更新）+ 重命名/分配/删除
function InstanceAdminCard({
  inst,
  no,
  outdated,
  userCount,
  acting,
  onEnter,
  onTrigger,
  onStart,
  onStop,
  onRestart,
  onUpgrade,
  onRename,
  onAssign,
  onDelete,
  onSecurity,
  onVolume,
  onIcon,
  onAutoFriend,
}: {
  inst: InstanceWithStatus;
  no: number;
  outdated?: boolean;
  userCount: number;
  acting?: string;
  onEnter: () => void;
  onTrigger: (inst: InstanceWithStatus, kind: 'install' | 'update') => void;
  onStart: () => void;
  onStop: () => void;
  onRestart: () => void;
  onUpgrade: () => void;
  onRename: () => void;
  onAssign: () => void;
  onDelete: () => void;
  onSecurity: () => void;
  onVolume: () => void;
  onIcon: () => void;
  onAutoFriend: () => void;
}) {
  const wx = inst.wechat;
  const busy = BUSY_PHASES.includes(wx.phase);
  const installed = wx.installed && wx.phase !== 'downloading';
  const offline = inst.runtime !== 'running';
  // 容器还没建成（#129）：创建中锁住该行显示进度；失败则显示原因 + 怎么办 + 「重试创建」
  const prov = inst.provision;
  const creating = prov?.state === 'creating';
  const createFailed = prov?.state === 'failed';
  const working = !!acting || busy || creating; // 生命周期操作中 / 微信下载更新中 / 后台创建中 → 锁住该行
  const profile = appProfile(inst.appType);

  let badge: { text: string; cls: string };
  if (acting) badge = { text: '处理中', cls: 'tag-busy' };
  else if (creating) badge = { text: '创建中', cls: 'tag-busy' };
  else if (createFailed) badge = { text: '创建失败', cls: 'tag-off' };
  else if (offline) badge = { text: inst.runtime === 'missing' ? '未创建' : '已停止', cls: 'tag-muted' }; // 停止不是错误：灰色
  else if (busy) badge = { text: '处理中', cls: 'tag-busy' };
  else if (installed && inst.appType === 'wechat') {
    badge = inst.loginState === 'logged_in'
      ? { text: '登录', cls: 'tag-busy' }
      : { text: '未登录', cls: 'tag-off' };
  } else if (installed) badge = { text: '在线', cls: 'tag-on' };
  else badge = { text: '待安装', cls: 'tag-warn' };

  let sub: string;
  if (acting) sub = acting;
  else if (prov && creating) sub = provisionProgressText(prov);
  else if (createFailed) sub = prov?.error || '创建失败';
  else if (busy) sub = wx.percent >= 0 ? `${wx.message || '处理中'} ${wx.percent}%` : wx.message || '请稍候…';
  else if (wx.phase === 'error') sub = wx.message || '操作失败，可重试';
  else if (offline) sub = inst.runtime === 'missing' ? '容器尚未创建' : '容器已停止';
  else if (installed) sub = wx.version ? `版本 ${wx.version}` : '已就绪';
  else sub = '还没安装';

  const isImgRelease = !!inst.imageVersion && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(inst.imageVersion);
  const menuItems: RowMenuItem[] = [
    { group: '运维' },
    ...(!offline && profile.needsInstall
      ? [{ label: installed ? profile.updateLabel : '下载安装', onClick: () => onTrigger(inst, installed ? 'update' : 'install') }]
      : []),
    {
      label: '升级实例',
      title: '拉取最新镜像并重建（保留聊天记录）',
      onClick: onUpgrade,
      badge: outdated ? <span className="tag tag-warn">可升级</span> : undefined,
    },
    ...(!offline ? [{ label: '重启', onClick: onRestart }, { label: '停止', onClick: onStop }] : []),
    { label: '日志', title: '实例日志（含重启原因与上一容器日志快照）', onClick: () => window.open(api.instanceLogsUrl(inst.id), '_blank') },
    { group: '设置' },
    { label: '重命名', onClick: onRename },
    { label: '分配账户', onClick: onAssign },
    { label: '图标', title: '内置图标 / 上传图片裁剪', onClick: onIcon },
    ...(inst.appType === 'wechat'
      ? [{ label: '自动通过好友', title: '自动通过、自动欢迎、关键词拉群', onClick: onAutoFriend }]
      : []),
    { label: '内存安全阈值', title: '内存阈值自愈', onClick: onSecurity },
    { label: '数据卷', title: '备份/恢复、上传 PC 微信数据、文件管理', onClick: onVolume },
    { sep: true },
    { label: '删除实例', danger: true, onClick: onDelete },
  ];

  return (
    <li className="entry">
      <div className="entry-main">
        <span className="entry-av">
          <InstanceIcon icon={inst.icon} appType={inst.appType} size={36} radius={10} />
        </span>
        <div className="entry-body">
          <GridName name={inst.name} className="entry-name" />
          <div className="entry-meta">
            <span>{profile.label}</span>
            {inst.imageVersion && (
              <span className="tag tag-muted" title={isImgRelease ? '该实例当前运行的镜像版本' : '本地自构建镜像（无发布版本号，显示镜像短 id）'}>
                镜像 {isImgRelease ? `v${inst.imageVersion}` : inst.imageVersion.slice(0, 8)}
              </span>
            )}
            {outdated && !acting && (
              <span className="tag tag-warn" title="该实例的镜像落后于最新版，在「管理 → 升级实例」更新">
                可升级
              </span>
            )}
            {!createFailed && <span>可访问 {userCount} 人</span>}
          </div>
          <span className={'entry-note' + (createFailed && !acting ? ' is-fail' : '')}>{sub}</span>
          {createFailed && !acting && prov?.hint && <span className="entry-hint">{prov.hint}</span>}
          {working && (
            <div className="wx-progress entry-progress">
              <div
                className={'wx-progress-bar' + (acting || creating || wx.percent < 0 ? ' indeterminate' : '')}
                style={!acting && !creating && wx.percent >= 0 ? { width: `${wx.percent}%` } : undefined}
              />
            </div>
          )}
        </div>
      </div>
      <div className="entry-state">
        {createFailed && !acting ? (
          <PenMark>
            <StateWord text={badge.text} />
          </PenMark>
        ) : (
          <span className={'tag ' + badge.cls}>
            <StateWord text={badge.text} />
          </span>
        )}
      </div>
      {/* 进行中（升级/重启/停止/下载）时不给操作，避免重复点击 */}
      <div className="entry-act">
        {!working &&
          (offline ? (
            <button className="btn btn-primary entry-btn" onClick={onStart}>
              {createFailed ? '重试创建' : inst.runtime === 'missing' ? '创建并启动' : '启动'}
            </button>
          ) : !installed && profile.needsInstall ? (
            // 容器建好但应用还没装：主按钮直接是「下载安装」（#129：安装入口藏在菜单里会让人以为实例没建好）
            <button className="btn btn-primary entry-btn" onClick={() => onTrigger(inst, 'install')}>
              {wx.phase === 'error' ? '重新安装' : '下载安装'}
            </button>
          ) : (
            <button className="btn btn-primary entry-btn" onClick={onEnter}>
              进入
            </button>
          ))}
        <RowMenu items={menuItems} disabled={working} />
      </div>
    </li>
  );
}

// 把裁剪区域画到 128px 画布并导出 PNG dataURL（存进 inst.icon）
async function cropToDataUrl(src: string, area: { x: number; y: number; width: number; height: number }): Promise<string> {
  const img = await new Promise<HTMLImageElement>((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = src;
  });
  const SIZE = 128;
  const c = document.createElement('canvas');
  c.width = SIZE;
  c.height = SIZE;
  c.getContext('2d')!.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, SIZE, SIZE);
  return c.toDataURL('image/png');
}

// 实例图标编辑：选内置图标 / 上传图片裁剪 / 恢复默认。
function InstanceIconEditor({ inst, onClose, onDone }: { inst: InstanceWithStatus; onClose: () => void; onDone: () => void }) {
  const { toast } = useUI();
  const [sel, setSel] = useState<string>(inst.icon || ''); // '' = 按应用默认
  const [busy, setBusy] = useState(false);
  const [cropSrc, setCropSrc] = useState(''); // 非空 = 裁剪态
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [area, setArea] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const onPickFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!f.type.startsWith('image/')) return toast('请选择图片文件', 'error');
    if (f.size > 8 * 1024 * 1024) return toast('图片过大（>8MB）', 'error');
    const r = new FileReader();
    r.onload = () => {
      setCropSrc(String(r.result));
      setCrop({ x: 0, y: 0 });
      setZoom(1);
    };
    r.readAsDataURL(f);
  };

  const confirmCrop = async () => {
    if (!cropSrc || !area) return;
    try {
      setSel(await cropToDataUrl(cropSrc, area));
      setCropSrc('');
    } catch {
      toast('裁剪失败', 'error');
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      await api.setInstanceIcon(inst.id, sel || null);
      onDone();
      onClose();
    } catch (e: any) {
      toast(e?.message || '保存失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 460 }}>
        <h2>图标 · {inst.name}</h2>
        {cropSrc ? (
          <>
            <div className="icon-crop">
              <Cropper
                image={cropSrc}
                crop={crop}
                zoom={zoom}
                aspect={1}
                showGrid={false}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={(_, a) => setArea(a)}
              />
            </div>
            <input type="range" min={1} max={3} step={0.01} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setCropSrc('')}>返回</button>
              <button type="button" className="btn btn-primary" onClick={confirmCrop}>裁剪并使用</button>
            </div>
          </>
        ) : (
          <>
            <div className="icon-edit-top">
              <InstanceIcon icon={sel || undefined} appType={inst.appType} size={56} radius={14} />
              <div className="muted small">预览（{sel.startsWith('data:') ? '自定义图片' : sel.startsWith('builtin:') ? '内置图标' : '按应用默认'}）</div>
            </div>
            <div className="field-label">内置图标</div>
            <div className="icon-grid">
              <button type="button" className={'icon-pick' + (sel === '' ? ' sel' : '')} onClick={() => setSel('')}>
                <InstanceIcon appType={inst.appType} size={38} radius={11} />
                <span>默认</span>
              </button>
              {ICON_CHOICES.map((c) => (
                <button
                  type="button"
                  key={c.key}
                  className={'icon-pick' + (sel === `builtin:${c.key}` ? ' sel' : '')}
                  onClick={() => setSel(`builtin:${c.key}`)}
                >
                  <InstanceIcon icon={`builtin:${c.key}`} size={38} radius={11} />
                  <span>{c.label}</span>
                </button>
              ))}
            </div>
            <button type="button" className="btn" onClick={() => fileRef.current?.click()}>上传图片并裁剪…</button>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={onPickFile} />
            <div className="modal-actions">
              <button type="button" className="btn" onClick={onClose} disabled={busy}>取消</button>
              <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>保存</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// 数据卷管理（仅管理员）：整卷备份/恢复 + 文件浏览器（浏览/上传/解压/下载/改名/移动/删除）。
// 主要场景：把 PC 微信数据迁移上来、跨实例迁移、离线备份。文件浏览在「运行中」的实例上操作
// （浏览/改名/删除靠 docker exec，需容器运行）。整卷恢复会覆盖数据，强提示；服务端校验通过后自动停止→写入→启动实例。
function VolumeManager({ inst, onClose, onChanged }: { inst: InstanceWithStatus; onClose: () => void; onChanged: () => void }) {
  const { toast, confirm } = useUI();
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<VolEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(''); // 进行中操作文案；非空即禁用界面
  const [mkdirOpen, setMkdirOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const uploadRef = useRef<HTMLInputElement>(null);
  const extractRef = useRef<HTMLInputElement>(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const offline = inst.runtime !== 'running'; // 文件浏览需实例运行中

  const join = (a: string, b: string) => (a ? a + '/' + b : b);

  const load = async (p = path) => {
    setLoading(true);
    setErr('');
    try {
      const r = await api.volumeList(inst.id, p);
      setEntries(r.entries);
      setPath(r.path);
    } catch (e: any) {
      setErr(e?.message || '读取失败');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (offline) {
      setLoading(false);
      return;
    }
    load('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inst.id]);

  const sorted = [...entries].sort((a, b) => {
    if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh');
  });
  const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const segs = path ? path.split('/') : [];

  const run = async (label: string, fn: () => Promise<any>, okMsg?: string, skipReload = false) => {
    setBusy(label);
    try {
      await fn();
      if (okMsg) toast(okMsg, 'ok');
      if (!skipReload) await load();
    } catch (e: any) {
      toast(e?.message || '操作失败', 'error');
    } finally {
      setBusy('');
    }
  };

  const doMkdir = async () => {
    const name = mkdirName.trim();
    if (!name) return;
    await run('新建中…', () => api.volumeMkdir(inst.id, join(path, name)), '已新建文件夹');
    setMkdirName('');
    setMkdirOpen(false);
  };

  const doRename = async (oldName: string) => {
    const nv = renameVal.trim();
    setRenaming(null);
    if (!nv || nv === oldName) return;
    // 含 / → 视为相对 /config 的目标路径（移动到子目录）；否则同目录改名
    const to = nv.includes('/') ? nv.replace(/^\/+/, '') : join(path, nv);
    await run('处理中…', () => api.volumeMove(inst.id, join(path, oldName), to), '已重命名 / 移动');
  };

  const doDelete = async (en: VolEntry) => {
    const ok = await confirm({
      title: `删除「${en.name}」？`,
      body: en.type === 'dir' ? '将递归删除该文件夹下所有内容，不可恢复。' : '删除后不可恢复。',
      danger: true,
      confirmText: '删除',
    });
    if (!ok) return;
    await run('删除中…', () => api.volumeDelete(inst.id, join(path, en.name)), '已删除');
  };

  // 上传进度 → 进行中文案；传完后服务端还要处理（改名 / 校验 / 写入），文案随阶段更新
  const progress = (name: string) => (loaded: number, total: number) =>
    setBusy(
      loaded < total
        ? `上传 ${name}：${Math.floor((loaded / total) * 100)}%（${fmtUploadSize(loaded)} / ${fmtUploadSize(total)}）`
        : `已上传 ${name}，正在处理…`,
    );
  const stage = (s: string) => setBusy(`${s}…`);

  const onPick = (kind: 'upload' | 'extract' | 'restore') => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (kind === 'restore') {
      const running = inst.runtime === 'running';
      const ok = await confirm({
        title: '恢复整卷备份？',
        body: `该实例的 /config 将还原成「${file.name}」里的内容：现有数据（含登录态、聊天库）会被替换，备份里没有的文件也会删掉，不可撤销。只接受本系统导出的整卷备份；恢复失败会自动退回恢复前的数据。${
          running ? '实例正在运行，写入前会自动停止、写完自动启动。' : ''
        }`,
        danger: true,
        confirmText: '恢复',
      });
      if (!ok) return;
      await run(
        `上传 ${file.name}…`,
        () => api.volumeRestore(inst.id, file, progress(file.name), stage),
        running ? '恢复完成，实例已重新启动' : '恢复完成（实例保持停止，启动后生效）',
        true,
      );
      onChanged();
      return;
    }
    if (kind === 'upload') await run(`上传 ${file.name}…`, () => api.volumeUpload(inst.id, path, file, progress(file.name)), '上传完成');
    else await run(`上传 ${file.name}…`, () => api.volumeExtract(inst.id, path, file, progress(file.name), stage), '解压完成');
  };

  const disabled = !!busy;
  const icon = (en: VolEntry) => (en.type === 'dir' ? FolderIcon : FileIcon);

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="card modal vol-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h2>数据卷 · {inst.name}</h2>

        {/* 整卷备份 / 恢复（运行/停止均可用） */}
        <div className="vol-sec">
          <div className="vol-section-label">整卷备份 / 恢复</div>
          <div className="vol-topbar">
            <a className="btn" href={api.volumeBackupUrl(inst.id)} target="_blank" rel="noreferrer">下载整卷备份</a>
            <button className="btn" disabled={disabled} onClick={() => restoreRef.current?.click()}>恢复备份…</button>
            <input ref={restoreRef} type="file" accept=".gz,.tgz,.tar" hidden onChange={onPick('restore')} />
          </div>
          <div className="vol-hint">整卷含聊天记录，用于跨实例迁移 / 离线备份。</div>
        </div>

        {busy && <div className="vol-busy">{busy}</div>}

        {offline ? (
          <div className="vol-warn">
            实例未运行，文件浏览不可用。可执行上方的整卷备份 / 恢复；要浏览或上传单个文件，请先在实例列表里启动实例。
          </div>
        ) : (
          <div className="vol-sec">
            <div className="vol-section-label">文件浏览</div>
            {/* 面包屑 */}
            <div className="vol-crumbs">
              <button className="vol-crumb" disabled={disabled} onClick={() => load('')}>/config</button>
              {segs.map((s, i) => (
                <span key={i}>
                  <span className="vol-sep">/</span>
                  <button className="vol-crumb" disabled={disabled} onClick={() => load(segs.slice(0, i + 1).join('/'))}>
                    {s}
                  </button>
                </span>
              ))}
            </div>

            {/* 工具条 */}
            <div className="vol-tools">
              <button className="btn-text" disabled={disabled} onClick={() => uploadRef.current?.click()}>上传文件</button>
              <button className="btn-text" disabled={disabled} onClick={() => extractRef.current?.click()}>上传并解压</button>
              <button className="btn-text" disabled={disabled} onClick={() => setMkdirOpen((v) => !v)}>新建文件夹</button>
              <button className="btn-text" disabled={disabled} onClick={() => load()}>刷新</button>
              <input ref={uploadRef} type="file" hidden onChange={onPick('upload')} />
              <input ref={extractRef} type="file" accept=".gz,.tgz,.tar" hidden onChange={onPick('extract')} />
            </div>
            {mkdirOpen && (
              <div className="vol-mkdir">
                <input
                  className="input"
                  placeholder="文件夹名"
                  value={mkdirName}
                  autoFocus
                  onChange={(e) => setMkdirName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && doMkdir()}
                />
                <button className="btn btn-primary" disabled={disabled || !mkdirName.trim()} onClick={doMkdir}>创建</button>
              </div>
            )}

            {/* 文件列表 */}
            <div className="vol-list">
              {loading ? (
                <div className="muted small" style={{ padding: 16 }}>读取中…</div>
              ) : err ? (
                <div className="error">{err}</div>
              ) : sorted.length === 0 ? (
                <div className="muted small" style={{ padding: 16 }}>{path ? '空目录' : '（无内容）'}</div>
              ) : (
                <>
                  {path && (
                    <button className="vol-row vol-main vol-up" disabled={disabled} onClick={() => load(parent)}>
                      <span className="vol-ic">{FolderIcon}</span>
                      <span className="vol-nm">返回上一级</span>
                    </button>
                  )}
                  {sorted.map((en) => (
                    <div className="vol-row" key={en.name}>
                      {renaming === en.name ? (
                        <input
                          className="input vol-rename"
                          autoFocus
                          value={renameVal}
                          onChange={(e) => setRenameVal(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') doRename(en.name);
                            if (e.key === 'Escape') setRenaming(null);
                          }}
                          onBlur={() => doRename(en.name)}
                        />
                      ) : (
                        <button
                          className="vol-main"
                          disabled={disabled}
                          onClick={() => (en.type === 'dir' ? load(join(path, en.name)) : undefined)}
                          style={{ cursor: en.type === 'dir' ? 'pointer' : 'default' }}
                        >
                          <span className={'vol-ic' + (en.type === 'dir' ? ' dir' : '')}>{icon(en)}</span>
                          <span className="vol-nm">{en.name}</span>
                          <span className="vol-meta">
                            {en.type === 'dir' ? '' : fmtBytes(en.size)}
                            {en.mtime ? ` · ${fmtDate(en.mtime)}` : ''}
                          </span>
                        </button>
                      )}
                      <div className="vol-acts">
                        {en.type === 'file' && (
                          <a
                            className="vol-act"
                            title="下载"
                            href={api.volumeDownloadUrl(inst.id, join(path, en.name))}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {DownloadIcon}
                          </a>
                        )}
                        <button
                          className="vol-act"
                          title="重命名 / 移动"
                          disabled={disabled}
                          onClick={() => {
                            setRenameVal(en.name);
                            setRenaming(en.name);
                          }}
                        >
                          {EditIcon}
                        </button>
                        <button className="vol-act danger" title="删除" disabled={disabled} onClick={() => doDelete(en)}>
                          {TrashIcon}
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}

        <div className="muted small" style={{ marginTop: 10, lineHeight: 1.6 }}>
          PC 微信数据迁移：把数据文件夹打包成 <b>.tar.gz</b>，用「上传并解压」放到对应目录；改动微信正在使用的数据后，重启实例方可生效。能否解密取决于微信版本与设备绑定，请自行测试。
        </div>

        <div className="modal-actions">
          <button className="btn btn-primary" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}

// 通用 chip 多选
function ChipMultiSelect({
  options,
  selected,
  onToggle,
  empty,
}: {
  options: { id: string; label: string }[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  empty: string;
}) {
  if (options.length === 0) return <div className="muted small">{empty}</div>;
  return (
    <div className="chip-row chip-row-pick">
      {options.map((o) => (
        <button
          type="button"
          key={o.id}
          className={'chip chip-toggle' + (selected.has(o.id) ? ' on' : '')}
          aria-pressed={selected.has(o.id)}
          onClick={() => onToggle(o.id)}
        >
          <span className="chip-box" aria-hidden="true">
            {selected.has(o.id) && <IcCheck size={12} />}
          </span>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function CreateUser({ instances, onClose, onDone }: { instances: InstanceWithStatus[]; onClose: () => void; onDone: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api.createUser(username.trim(), password, [...sel]);
      onDone();
    } catch (e: any) {
      setErr(e.message || '创建失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>新建子账号</h2>
        <input
          className="input"
          placeholder="用户名（3-20 位字母/数字/下划线）"
          autoCapitalize="off"
          autoCorrect="off"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
        />
        <PasswordInput placeholder="初始密码（至少 6 位）" autoComplete="new-password" value={password} onChange={setPassword} />
        <div className="field-label">可访问的微信实例</div>
        <ChipMultiSelect
          options={instances.map((i) => ({ id: i.id, label: i.name }))}
          selected={sel}
          onToggle={(id) => setSel((s) => toggleSet(s, id))}
          empty="暂无实例，可稍后在账户里分配"
        />
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy || !username || !password}>
            创建
          </button>
        </div>
      </form>
    </div>
  );
}

// 可创建的应用类型。ready=false 的暂时禁用（即将支持）。Telegram（仅 x86_64）与其它应用暂缓。
const APP_OPTIONS: { type: AppType; desc: string; ready: boolean }[] = [
  { type: 'wechat', desc: '默认', ready: true },
  { type: 'chromium', desc: '浏览器', ready: true },
  { type: 'qq', desc: '腾讯 QQ', ready: true },
  { type: 'custom', desc: '即将支持', ready: false },
];

function CreateInstance({ subs, onClose, onDone }: { subs: PanelUser[]; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState('');
  const [appType, setAppType] = useState<AppType>('wechat');
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [enableAutoFriend, setEnableAutoFriend] = useState(false);
  const { toast } = useUI();
  // 未使用的旧数据卷（之前删除实例但未勾选「彻底清除」时保留下来的），允许在此复用以继承聊天记录。
  const [orphans, setOrphans] = useState<{ name: string; createdAt?: string }[]>([]);
  const [reuse, setReuse] = useState<string>(''); // '' = 不复用，新建空卷

  useEffect(() => {
    let alive = true;
    api
      .listOrphanVolumes()
      .then(({ volumes }) => alive && setOrphans(volumes))
      .catch(() => {
        /* 读取失败时不阻塞创建：列表为空即可，照常新建空卷 */
      });
    return () => {
      alive = false;
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    setBusy(true);
    try {
      // 服务端登记后立即返回、后台建容器（可能要先拉镜像）：关掉弹窗，进度和结果看实例列表（#129）
      await api.createInstance(
        name.trim(), [...sel], reuse || undefined, appType,
        appType === 'wechat' && enableAutoFriend ? { enabled: true } : undefined,
      );
      toast('实例已登记，正在后台创建，进度见实例列表', 'info');
      onDone();
    } catch (e: any) {
      setErr(e.message || '创建失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>新建实例</h2>
        <div className="field-label">应用类型</div>
        <div className="app-picker">
          {APP_OPTIONS.map((o) => (
            <button
              key={o.type}
              type="button"
              className={'app-pick' + (appType === o.type ? ' sel' : '')}
              disabled={!o.ready}
              title={o.ready ? '' : '即将支持'}
              onClick={() => o.ready && setAppType(o.type)}
            >
              <span className="app-pick-name">{APP_LABELS[o.type]}</span>
              <span className="app-pick-desc">{o.desc}</span>
            </button>
          ))}
        </div>
        <label className="field-label" htmlFor="ci-name">
          实例名称
        </label>
        <input id="ci-name" className="input" placeholder="留空自动命名" maxLength={30} value={name} onChange={(e) => setName(e.target.value)} />
        {appType === 'chromium' && (
          <div className="muted small">Chromium 浏览器随镜像就绪，创建后直接「进入实例」即可（无需下载安装）。</div>
        )}
        {appType === 'qq' && (
          <div className="muted small">QQ 为腾讯官方 Linux 版，安装包从腾讯官方下载（约 180MB）。</div>
        )}
        {appType === 'wechat' && (
          <label className="field-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={enableAutoFriend} onChange={(e) => setEnableAutoFriend(e.target.checked)} />
            创建后启用「自动通过好友」（可随时在实例菜单里关闭或配置欢迎语与关键词拉群）
          </label>
        )}
        <div className="field-label">允许访问的子账号（管理员默认可访问全部）</div>
        <ChipMultiSelect
          options={subs.map((u) => ({ id: u.id, label: u.username }))}
          selected={sel}
          onToggle={(id) => setSel((s) => toggleSet(s, id))}
          empty="暂无子账号"
        />
        {orphans.length > 0 && (
          <>
            <label className="field-label" htmlFor="ci-volume" style={{ marginTop: 12 }}>
              数据卷（可选）
            </label>
            <select id="ci-volume" className="input" value={reuse} onChange={(e) => setReuse(e.target.value)}>
              <option value="">新建空卷（全新登录）</option>
              {orphans.map((v) => (
                <option key={v.name} value={v.name}>
                  复用 · {v.name}
                  {v.createdAt ? `（${v.createdAt.slice(0, 10)} 创建）` : ''}
                </option>
              ))}
            </select>
            <div className="muted small" style={{ marginTop: 4 }}>
              复用旧卷需<b>用原微信号扫码登录</b>才能解密历史消息；用别的号登录将看不到旧记录。
            </div>
          </>
        )}
        {err && <div className="error">{err}</div>}
        <div className="muted small" style={{ marginTop: 4 }}>
          {`创建后在后台拉起一个新的${APP_LABELS[appType]}容器（本地没有实例镜像时先自动拉取，首次可能要几分钟，进度见实例列表）`}
          {appProfile(appType).needsInstall ? '；建好后点该行的「下载安装」，再进入实例登录。' : '。'}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy}>
            创建
          </button>
        </div>
      </form>
    </div>
  );
}

function AssignUsers({
  inst,
  subs,
  onClose,
  onDone,
}: {
  inst: InstanceWithStatus;
  subs: PanelUser[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [sel, setSel] = useState<Set<string>>(new Set(subs.filter((u) => u.allowedInstances.includes(inst.id)).map((u) => u.id)));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api.setInstanceUsers(inst.id, [...sel]);
      onDone();
    } catch (e: any) {
      setErr(e.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h2>「{inst.name}」可访问账户</h2>
        <ChipMultiSelect
          options={subs.map((u) => ({ id: u.id, label: u.username }))}
          selected={sel}
          onToggle={(id) => setSel((s) => toggleSet(s, id))}
          empty="暂无子账号"
        />
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

function AssignInstances({
  user,
  instances,
  onClose,
  onDone,
}: {
  user: PanelUser;
  instances: InstanceWithStatus[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [sel, setSel] = useState<Set<string>>(new Set(user.allowedInstances));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api.setUserInstances(user.id, [...sel]);
      onDone();
    } catch (e: any) {
      setErr(e.message || '保存失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h2>{user.username} 可访问实例</h2>
        <ChipMultiSelect
          options={instances.map((i) => ({ id: i.id, label: i.name }))}
          selected={sel}
          onToggle={(id) => setSel((s) => toggleSet(s, id))}
          empty="暂无实例"
        />
        {err && <div className="error">{err}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={busy} onClick={save}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

function toggleSet(s: Set<string>, id: string): Set<string> {
  const next = new Set(s);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}
