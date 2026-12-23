import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from './auth';
import { useUI, PasswordInput } from './ui';
import { api, appProfile, provisionProgressText, type InstanceWithStatus } from './api';
import { InstanceIcon } from './AppIcon';
import { IcShield, IcChevronRight } from './icons';
import { GridName, StateWord, PenMark } from './parts';
import { getThemeMode, applyThemeMode, nextThemeMode, resolveDark, type ThemeMode } from './theme';
import InstanceView from './pages/Desktop';
import Admin from './pages/Admin';

const BUSY = ['downloading', 'extracting', 'installing'];

// ---- 实例数据：侧栏 / 主页 / 实例视图共享，安装中轮询 ----
interface InstancesState {
  instances: InstanceWithStatus[];
  loaded: boolean;
  reload: () => Promise<void>;
}
const InstancesCtx = createContext<InstancesState>({ instances: [], loaded: false, reload: async () => {} });
export const useInstances = () => useContext(InstancesCtx);

function useInstancesLoader(): InstancesState {
  const [instances, setInstances] = useState<InstanceWithStatus[]>([]);
  const [loaded, setLoaded] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  // 每次切页都会刷新列表，快速切换时几个请求同时在路上、回来的先后不定：只认比已采用的更新的结果，旧的别覆盖新的
  const issued = useRef(0);
  const applied = useRef(0);
  const reload = async () => {
    const seq = ++issued.current;
    try {
      const { instances } = await api.listInstances();
      if (seq < applied.current) return;
      applied.current = seq;
      setInstances(instances);
    } catch {
      /* 401 会被 api 层重定向到登录 */
    } finally {
      setLoaded(true);
    }
  };
  useEffect(() => {
    reload();
    return () => window.clearTimeout(timer.current);
  }, []);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (instances.some((i) => BUSY.includes(i.wechat.phase) || i.provision?.state === 'creating')) timer.current = window.setTimeout(reload, 1500);
    return () => window.clearTimeout(timer.current);
  }, [instances]);
  return { instances, loaded, reload };
}

// 实例状态点（颜色 + 文案）
export function statusOf(inst: InstanceWithStatus): { cls: string; text: string } {
  if (inst.provision?.state === 'creating') return { cls: 'st-busy', text: '创建中' };
  if (inst.provision?.state === 'failed') return { cls: 'st-fail', text: '创建失败' }; // 只有真正的失败用红色
  const offline = inst.runtime !== 'running';
  if (offline) return { cls: 'st-off', text: inst.runtime === 'missing' ? '未创建' : '已停止' };
  if (BUSY.includes(inst.wechat.phase)) return { cls: 'st-busy', text: '处理中' };
  if (inst.wechat.installed) {
    // 微信实例按真实登录态显示：已登录=蓝点「登录」，未登录=红点「未登录」
    if ((inst.appType ?? 'wechat') === 'wechat') {
      return inst.loginState === 'logged_in'
        ? { cls: 'st-login', text: '登录' }
        : { cls: 'st-logout', text: '未登录' };
    }
    return { cls: 'st-on', text: '在线' };
  }
  return { cls: 'st-warn', text: '待安装' };
}

// ---- 图标 ----
const Icon = {
  home: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20h14V9.5" /><path d="M9.5 20v-6h5v6" />
    </svg>
  ),
  gear: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {/* 齿轮：原路径是手改过的 feather 变体，H9/V9 这类绝对指令混在相对弧线里，
          导致有两颗齿明显走形（issue #125）。换成 lucide 官方 settings 路径（MIT），12 齿对称。 */}
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" /><circle cx="12" cy="12" r="3" />
    </svg>
  ),
  logout: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="M16 17l5-5-5-5" /><path d="M21 12H9" />
    </svg>
  ),
  collapse: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M9 4v16" />
    </svg>
  ),
  menu: (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M4 6h16M4 12h16M4 18h16" />
    </svg>
  ),
};

export default function AppShell() {
  const state = useInstancesLoader();
  const { refresh } = useAuth();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('woc_sb_collapsed') === '1');
  const [drawer, setDrawer] = useState(false);
  const [showPw, setShowPw] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia('(min-width: 768px)').matches);
  const loc = useLocation();

  useEffect(() => {
    const m = window.matchMedia('(min-width: 768px)');
    const h = () => setIsDesktop(m.matches);
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, []);

  useEffect(() => setDrawer(false), [loc.pathname]); // 路由变化关抽屉

  // 路由切换时刷新共享实例列表：管理页用的是独立列表，新建/安装实例后不会动到这个共享 context，
  // 否则进入实例页 / 回主页都读到陈旧列表（实例缺失），需手动刷新整页才出现。导航即拉一次最新即可。
  // 不清空旧数据，拉取期间沿用旧列表，无闪烁。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => void state.reload(), [loc.pathname]);

  // 移动端不收成窄栏（改用抽屉）；折叠仅桌面生效
  const railed = collapsed && isDesktop;

  const toggleCollapsed = () =>
    setCollapsed((c) => {
      localStorage.setItem('woc_sb_collapsed', c ? '0' : '1');
      return !c;
    });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleCollapsed();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openMenu = () => setDrawer(true);
  const openChangePassword = () => setShowPw(true);

  return (
    <InstancesCtx.Provider value={state}>
      <div className={'shell' + (railed ? ' collapsed' : '') + (drawer ? ' drawer-open' : '')}>
        <Sidebar collapsed={railed} onToggleCollapsed={toggleCollapsed} />
        <div className="shell-backdrop" onClick={() => setDrawer(false)} />
        <main className="workspace">
          <Routes>
            <Route path="/" element={<HomeView onOpenMenu={openMenu} onChangePassword={openChangePassword} />} />
            <Route path="/admin" element={<Admin onOpenMenu={openMenu} onChangePassword={openChangePassword} />} />
            <Route path="/i/:id" element={<InstanceView onOpenMenu={openMenu} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
      {showPw && <ChangePassword onClose={() => setShowPw(false)} onSaved={() => refresh()} />}
    </InstancesCtx.Provider>
  );
}

function Sidebar({ collapsed, onToggleCollapsed }: { collapsed: boolean; onToggleCollapsed: () => void }) {
  const { user, logout } = useAuth();
  const { confirm } = useUI();
  const { instances } = useInstances();
  const nav = useNavigate();
  const loc = useLocation();
  const isAdmin = user?.role === 'admin';
  const go = (p: string) => nav(p);

  // 有新版时在「管理」入口点个红点（仅管理员，因为升级面板需管理员在宿主操作）。
  // 依赖 loc.pathname：导航时复查一次（服务端有缓存、开销极小），保证刚启动时首检完成后红点能及时出现。
  const [hasUpdate, setHasUpdate] = useState(false);
  useEffect(() => {
    if (!isAdmin) return;
    api
      .getVersion()
      .then((v) => setHasUpdate(!!v.hasUpdate))
      .catch(() => {});
  }, [isAdmin, loc.pathname]);

  return (
    <aside className="sidebar">
      <div className="sb-top">
        <div className="sb-brand">
          <img src="/favicon.svg" className="sb-logo" alt="" />
          {!collapsed && <span className="sb-name">云微</span>}
        </div>
        <button className="sb-collapse" title="折叠侧栏 (⌘B)" onClick={onToggleCollapsed}>
          {Icon.collapse}
        </button>
      </div>

      <nav className="sb-nav">
        <button className={'sb-item' + (loc.pathname === '/' ? ' on' : '')} onClick={() => go('/')} title="主页">
          <span className="sb-ic">{Icon.home}</span>
          {!collapsed && <span className="sb-label">主页</span>}
        </button>
      </nav>

      {!collapsed && <div className="sb-section">实例</div>}
      <div className="sb-list">
        {instances.length === 0 && !collapsed && <div className="sb-empty">暂无可用实例</div>}
        {instances.map((inst) => {
          const on = loc.pathname === `/i/${inst.id}`;
          const st = statusOf(inst);
          return (
            <button key={inst.id} className={'sb-item sb-inst' + (on ? ' on' : '')} onClick={() => go(`/i/${inst.id}`)} title={`${inst.name} · ${st.text}`}>
              <span className="sb-avatar">
                <InstanceIcon icon={inst.icon} appType={inst.appType} size={34} radius={10} />
                <span className={'sb-dot ' + st.cls} />
              </span>
              {!collapsed && <span className="sb-label">{inst.name}</span>}
              {!collapsed && <span className={'sb-stxt ' + st.cls}>{st.text}</span>}
              <span className="sr-only">{st.text}</span>
            </button>
          );
        })}
      </div>

      <div className="sb-footer">
        <button
          className={'sb-item' + (loc.pathname === '/admin' ? ' on' : '')}
          onClick={() => go('/admin')}
          title={isAdmin && hasUpdate ? '管理 · 有新版本可用' : isAdmin ? '管理' : '设置'}
        >
          <span className="sb-ic">
            {Icon.gear}
            {isAdmin && hasUpdate && <span className="sb-updot" />}
          </span>
          {!collapsed && <span className="sb-label">{isAdmin ? '管理' : '设置'}</span>}
          {!collapsed && isAdmin && hasUpdate && <span className="sb-updot-text">新版</span>}
        </button>
        <button
          className="sb-item"
          title="退出"
          onClick={async () => {
            if (await confirm({ title: '退出登录？', confirmText: '退出' })) logout();
          }}
        >
          <span className="sb-ic">{Icon.logout}</span>
          {!collapsed && <span className="sb-label">退出</span>}
        </button>
        {!collapsed && (
          <div className="sb-user">
            {user?.username}
            {isAdmin && ' · 管理员'}
          </div>
        )}
      </div>
    </aside>
  );
}

// 主题切换图标（跟随系统 / 亮色 / 深色 循环）。
const themeIcon: Record<ThemeMode, JSX.Element> = {
  auto: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none" />
    </svg>
  ),
  light: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.4 1.4M17.6 17.6L19 19M19 5l-1.4 1.4M6.4 17.6L5 19" />
    </svg>
  ),
  dark: (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
      <path d="M20 14.5A8 8 0 0 1 9.5 4a7 7 0 1 0 10.5 10.5z" />
    </svg>
  ),
};
// 主题开关：统一控制「面板」+「实例桌面」深色。面板部分立即生效（本地 CSS）；实例部分仅管理员可改
// （服务端持久化 + 对运行中实例 docker exec 实时切换；非管理员只切自己的面板观感，不动实例）。
function ThemeToggle() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [mode, setMode] = useState<ThemeMode>(() => getThemeMode());

  // 让实例桌面跟随面板主题。dark = 该模式解析后的实际明暗（auto 按系统）。best-effort，失败忽略。
  const pushDesktop = (dark: boolean) => {
    if (!isAdmin) return;
    api.setDesktopTheme(dark).catch(() => {});
  };

  // 登录/进入主页时对齐一次：仅当实例当前明暗与面板主题不一致才下发，避免无谓的 exec。
  useEffect(() => {
    if (!isAdmin) return;
    let alive = true;
    (async () => {
      try {
        const want = resolveDark(getThemeMode());
        const { dark } = await api.getDesktopTheme();
        if (alive && dark !== want) await api.setDesktopTheme(want);
      } catch {
        /* ignore */
      }
    })();
    return () => {
      alive = false;
    };
  }, [isAdmin]);

  // 跟随系统时，系统亮暗变化也要带动实例。
  useEffect(() => {
    if (!isAdmin || mode !== 'auto') return;
    let mq: MediaQueryList;
    try {
      mq = window.matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return;
    }
    const on = () => pushDesktop(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAdmin, mode]);

  const cycle = () => {
    const m = nextThemeMode(mode);
    applyThemeMode(m);
    setMode(m);
    pushDesktop(resolveDark(m));
  };
  const label = mode === 'auto' ? '跟随系统' : mode === 'light' ? '亮色' : '深色';
  const hint = isAdmin
    ? `主题：${label}（面板即时换肤；浏览器实例重启后跟随。点击循环：跟随系统 / 亮色 / 深色）`
    : `主题：${label}（点击切换：跟随系统 / 亮色 / 深色）`;
  return (
    <button className="theme-toggle" onClick={cycle} title={hint} aria-label={`主题：${label}`}>
      {themeIcon[mode]}
    </button>
  );
}

function HomeView({ onOpenMenu, onChangePassword }: { onOpenMenu: () => void; onChangePassword: () => void }) {
  const { user } = useAuth();
  const { instances, loaded } = useInstances();
  const nav = useNavigate();
  const isAdmin = user?.role === 'admin';
  const online = instances.filter((i) => ['st-on', 'st-login'].includes(statusOf(i).cls)).length;

  return (
    <div className="ws-page">
      <header className="ws-head">
        <button className="ws-menu" onClick={onOpenMenu} aria-label="菜单">
          {Icon.menu}
        </button>
        <span className="ws-title">主页</span>
        <ThemeToggle />
      </header>

      <div className="content">
        <h1 className="hello">
          你好，<b>{user?.username}</b>
          {isAdmin && <span className="tag">管理员</span>}
        </h1>
        <p className="sheet-sub">
          {loaded
            ? instances.length
              ? `${instances.length} 个实例，${online} 个在线。点一个进入。`
              : '还没有可用的实例。'
            : '正在读取实例…'}
        </p>

        {user?.mustChangePassword && (
          <button className="warn-banner" onClick={onChangePassword}>
            <span className="warn-icon">
              <IcShield size={20} />
            </span>
            <span className="warn-text">
              <b>你还在使用默认密码</b>
              <span>这个面板登录着你的微信，任何知道默认密码的人都能进来。</span>
            </span>
            <span className="btn warn-cta">立即修改</span>
          </button>
        )}

        <div className="section-row">
          <h2 className="section-title">我的实例</h2>
          {isAdmin && (
            <button className="btn-text btn-text-icon" onClick={() => nav('/admin')}>
              管理
              <IcChevronRight size={16} />
            </button>
          )}
        </div>

        {loaded && instances.length === 0 ? (
          <div className="empty-state">
            <div className="empty-blob">
              <img src="/favicon.svg" alt="" />
            </div>
            <div className="empty-title">还没有实例</div>
            <div className="empty-sub">{isAdmin ? '去「管理」新建一个实例' : '请联系管理员为你分配实例'}</div>
          </div>
        ) : (
          <ul className="entry-table" aria-label="我的实例">
            {instances.map((inst, i) => (
              <HomeEntry key={inst.id} no={i + 1} inst={inst} isAdmin={isAdmin} />
            ))}
          </ul>
        )}

      </div>
    </div>
  );
}

// 主页的一行：编号 · 图标 + 方格名字 · 状态（含下一步）· 主操作。
// 每个状态都给出能做的事：在线 → 进入；停止 / 失败 / 待安装 → 管理员直接点，子账号看到「请联系管理员」。
function HomeEntry({ no, inst, isAdmin }: { no: number; inst: InstanceWithStatus; isAdmin: boolean }) {
  const nav = useNavigate();
  const { reload } = useInstances();
  const { toast } = useUI();
  const [busy, setBusy] = useState(false);
  const st = statusOf(inst);
  const prof = appProfile(inst.appType);
  const failed = inst.provision?.state === 'failed';
  const open = () => nav(`/i/${inst.id}`);
  const wx = inst.wechat;
  const installing = ['downloading', 'extracting', 'installing'].includes(wx.phase);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast(ok, 'ok');
      await reload();
    } catch (e: any) {
      toast(e.message || '操作失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  // 一行副标题（「应用 · 当前情况」），与示意图一致；第三行只留给失败原因。
  let detail = '';
  let failNote = '';
  let action: JSX.Element | null = null;
  if (st.cls === 'st-on' || st.cls === 'st-login' || st.cls === 'st-logout') {
    detail = wx.version ? `版本 ${wx.version}` : '';
    action = (
      <button className="btn btn-primary entry-btn" onClick={open}>
        进入
      </button>
    );
  } else if (st.cls === 'st-busy') {
    detail =
      inst.provision?.state === 'creating'
        ? provisionProgressText(inst.provision)
        : installing
          ? `${wx.message || '正在下载'}${wx.percent >= 0 ? ` ${wx.percent}%` : ''}`
          : '正在处理';
    action = (
      <button className="btn entry-btn" onClick={open}>
        查看进度
      </button>
    );
  } else if (st.cls === 'st-warn') {
    detail = isAdmin ? '还没安装' : '还没安装，请联系管理员';
    action = isAdmin ? (
      <button className="btn btn-primary entry-btn" disabled={busy} onClick={() => run(() => api.instanceWechatInstall(inst.id), `已开始下载${prof.label}`)}>
        下载安装
      </button>
    ) : null;
  } else if (failed) {
    failNote = (inst.provision?.error || '创建失败') + (isAdmin ? '' : '，请联系管理员');
    action = isAdmin ? (
      <button className="btn btn-primary entry-btn" disabled={busy} onClick={() => run(() => api.instanceStart(inst.id), '已重新开始创建')}>
        {busy ? '处理中…' : '重试创建'}
      </button>
    ) : null;
  } else {
    // 停止 / 未创建不是错误：灰字，不用红色
    detail = isAdmin ? (inst.runtime === 'missing' ? '还没创建' : '') : '请联系管理员启动';
    action = isAdmin ? (
      <button className="btn btn-primary entry-btn" disabled={busy} onClick={() => run(() => api.instanceStart(inst.id), '已启动')}>
        {busy ? '处理中…' : '启动'}
      </button>
    ) : null;
  }
  const stamp: Record<string, string> = {
    'st-on': 'tag-on', 'st-login': 'tag-busy', 'st-logout': 'tag-off',
    'st-busy': 'tag-busy', 'st-warn': 'tag-warn', 'st-off': 'tag-muted', 'st-fail': 'tag-warn',
  };

  return (
    <li className="entry">
      <div className="entry-main">
        <span className="entry-av">
          <InstanceIcon icon={inst.icon} appType={inst.appType} size={36} radius={10} />
        </span>
        <div className="entry-body">
          <button className="entry-open" onClick={open} aria-label={`打开 ${inst.name}`}>
            <GridName name={inst.name} className="entry-name" />
          </button>
          <div className="entry-meta">
            <span>
              {prof.label}
              {detail && ` · ${detail}`}
              {/* 失败原因并进副标题（红字），与其它行同为「应用 · 状态」一行 */}
              {failNote && (
                <>
                  {' · '}
                  <span className="is-fail-text">{failNote}</span>
                </>
              )}
            </span>
          </div>
          {installing && wx.percent >= 0 && (
            <div className="wx-progress entry-progress">
              <div className="wx-progress-bar" style={{ width: `${wx.percent}%` }} />
            </div>
          )}
          {/* 管理员看到「怎么办」，重试不再是盲点 */}
          {failed && isAdmin && inst.provision?.hint && <span className="entry-hint">{inst.provision.hint}</span>}
        </div>
      </div>
      <div className="entry-state">
        {failed ? (
          <PenMark>
            <StateWord text={st.text} />
          </PenMark>
        ) : (
          <span className={'tag ' + (stamp[st.cls] || 'tag-muted')}>
            <StateWord text={st.text} />
          </span>
        )}
      </div>
      <div className="entry-act">{action}</div>
    </li>
  );
}

export function ChangePassword({ onClose, onSaved }: { onClose: () => void; onSaved?: () => void }) {
  const [oldPassword, setOld] = useState('');
  const [newPassword, setNew] = useState('');
  const [confirm, setConfirm] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const mismatch = confirm.length > 0 && newPassword !== confirm;
  const canSubmit = !busy && !!oldPassword && newPassword.length >= 6 && newPassword === confirm;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    if (newPassword !== confirm) {
      setMsg('两次输入的新密码不一致');
      return;
    }
    setBusy(true);
    try {
      await api.changePassword(oldPassword, newPassword);
      setMsg('修改成功');
      onSaved?.();
      setTimeout(onClose, 800);
    } catch (e: any) {
      setMsg(e.message || '修改失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onClick={onClose}>
      <form className="card modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>修改密码</h2>
        <PasswordInput placeholder="原密码" autoComplete="current-password" value={oldPassword} onChange={setOld} />
        <PasswordInput placeholder="新密码（至少 6 位）" autoComplete="new-password" value={newPassword} onChange={setNew} />
        <PasswordInput placeholder="再次输入新密码" autoComplete="new-password" value={confirm} onChange={setConfirm} />
        {mismatch && <div className="error">两次输入的新密码不一致</div>}
        {msg && <div className={msg === '修改成功' ? 'ok' : 'error'}>{msg}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" disabled={!canSubmit}>
            确定
          </button>
        </div>
      </form>
    </div>
  );
}
