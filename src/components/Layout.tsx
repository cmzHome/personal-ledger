import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { BookOpen, LayoutDashboard, ListChecks, Tags, RefreshCw } from 'lucide-react';
import { Toaster, toast } from 'sonner';
import { emptyLedger, guideSchema, tradeSchema, type ITrade, type IPriceGuide, type ILedgerContext } from '@/lib/ledger';
import { ApiError, getSnapshot, request, useAuth, type Snapshot } from '@/lib/api';
import { Button } from './ui/button';
import DataTools from './DataTools';

const navigation = [
  { path: '/', label: '经营总览', icon: LayoutDashboard },
  { path: '/trades', label: '进销记账', icon: ListChecks },
  { path: '/prices', label: '价格参考', icon: Tags },
];
export const Layout = () => {
  const { user, legacy, signOut } = useAuth();
  const [snapshot, setSnapshot] = useState<Snapshot>({ data: emptyLedger(), revision: 0, mode: 'local', deletedGuides: [], deletedTrades: [] });
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [syncedAt, setSyncedAt] = useState('');
  const busyRef = useRef(false);
  const requestId = useRef(0);
  const knownRevision = useRef(-1);
  const channel = useRef<BroadcastChannel | null>(null);
  const mounted = useRef(false);
  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const current = ++requestId.current;
    const next = await getSnapshot();
    if (!mounted.current || current !== requestId.current) return;
    knownRevision.current = next.revision;
    setSnapshot(next); setReady(true); setError('');
    setSyncedAt(new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date()));
  }, []);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    const sync = () => {
      if (!active || busyRef.current) return;
      void request<{revision:number}>('/api/revision').then(result => {
        if (active && !busyRef.current && result.revision !== knownRevision.current) return refresh();
        if (active && !busyRef.current && result.revision === knownRevision.current) setError('');
      }).catch(failure => { if (active) setError(failure instanceof Error ? failure.message : '账本连接失败'); });
    };
    sync();
    const timer = setInterval(() => { if (!document.hidden) sync(); }, 10000);
    window.addEventListener('focus', sync);
    if ('BroadcastChannel' in window) { channel.current = new BroadcastChannel('personal-ledger:changes'); channel.current.onmessage = sync; }
    return () => { active = false; mounted.current = false; requestId.current += 1; clearInterval(timer); window.removeEventListener('focus', sync); channel.current?.close(); channel.current = null; };
  }, [refresh]);
  async function run(operation: () => Promise<unknown>): Promise<boolean> {
    if (!mounted.current || busyRef.current) return false;
    busyRef.current = true; setBusy(true); requestId.current += 1;
    try {
      const result = await operation();
      if (!mounted.current) return false;
      const trade = tradeSchema.safeParse(result);
      const guide = guideSchema.safeParse(result);
      if (trade.success || guide.success) {
        knownRevision.current = -1;
        setSnapshot(previous => {
          if (trade.success) {
            const row = trade.data;
            return { ...previous, revision: -1, data: { ...previous.data, trades: [...previous.data.trades.filter(item => item.id !== row.id), ...(!row.deletedAt ? [row] : [])] }, deletedTrades: [...previous.deletedTrades.filter(item => item.id !== row.id), ...(row.deletedAt ? [row] : [])] };
          }
          const row = guide.data!;
          return { ...previous, revision: -1, data: { ...previous.data, guides: [...previous.data.guides.filter(item => item.id !== row.id), ...(!row.deletedAt ? [row] : [])] }, deletedGuides: [...previous.deletedGuides.filter(item => item.id !== row.id), ...(row.deletedAt ? [row] : [])] };
        });
      }
      channel.current?.postMessage('changed');
      try { await refresh(); } catch { if (mounted.current) setError('操作已成功，但刷新失败；请点击刷新获取最新账本'); }
      return mounted.current;
    } catch (failure) {
      if (!mounted.current || (failure instanceof ApiError && failure.status === 401)) return false;
      toast.error(failure instanceof Error ? failure.message : '操作结果未确认，请刷新后核对');
      if (failure instanceof ApiError && failure.status === 409) await refresh().catch(() => {});
      return false;
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }
  const context: ILedgerContext = {
    data: snapshot.data, revision: snapshot.revision, busy,
    saveTrade: (row: ITrade) => run(() => request(snapshot.data.trades.some(item => item.id === row.id) ? `/api/trades/${row.id}` : '/api/trades', snapshot.data.trades.some(item => item.id === row.id) ? 'PATCH' : 'POST', row)),
    saveGuide: (row: IPriceGuide) => run(() => request(snapshot.data.guides.some(item => item.id === row.id) ? `/api/price-guides/${row.id}` : '/api/price-guides', snapshot.data.guides.some(item => item.id === row.id) ? 'PATCH' : 'POST', row)),
    removeTrade: (row: ITrade) => run(() => request(`/api/trades/${row.id}`, 'DELETE', { version: row.version })),
    removeGuide: (row: IPriceGuide) => run(() => request(`/api/price-guides/${row.id}`, 'DELETE', { version: row.version })),
  };
  return <div className="ledger-app">
    <header className="app-header"><div className="brand"><span className="brand-mark"><BookOpen size={22} /></span><div><strong>小账 · Ledger</strong><small>一件货品，一笔清楚的账</small></div></div>
      <div className="header-actions"><span className="mode-label">{ready ? snapshot.mode === 'local' ? '本地服务 · D1 数据库存储' : '云端账本 · 身份已验证' : '正在连接账本'}</span>
        {user && <><span className="auth-email">{user.email}</span><Button variant="ghost" size="sm" onClick={() => void signOut()}>退出登录</Button></>}
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void refresh().catch(failure => setError(failure instanceof Error ? failure.message : '刷新失败'))}><RefreshCw size={15} />刷新</Button>
        {ready && <DataTools snapshot={snapshot} busy={busy} run={run} />}
      </div>
    </header>
    <nav className="app-nav" aria-label="主导航">{navigation.map(item => <NavLink key={item.path} to={item.path} end={item.path === '/'} className={({ isActive }) => isActive ? 'nav-item active' : 'nav-item'}><item.icon size={18} />{item.label}</NavLink>)}</nav>
    <div className="demo-notice">{ready ? snapshot.mode === 'local' ? '本地 D1 服务已接入：数据保存在项目 .wrangler 目录，不再依赖浏览器存储。' : '记录保存到云端数据库。页面切回时自动同步，并每 10 秒检查更新；金额按人民币分计算。' : '正在连接账本数据库。'} {legacy && '仅本机开发模式免登录。'} {syncedAt && <span>最近同步 {syncedAt}</span>}</div>
    <main className="app-main">
      {error && <div role="alert" className="connection-error">{error}<Button variant="outline" size="sm" onClick={() => void refresh().catch(() => {})}>重试连接</Button></div>}
      {!ready ? <div className="panel empty" role="status">{error ? '暂时无法读取账本，未展示虚假的空账数据。' : '正在读取数据库…'}</div> : <>
        {legacy && snapshot.mode === 'local' && !snapshot.data.trades.length && !snapshot.data.guides.length && !snapshot.deletedTrades.length && !snapshot.deletedGuides.length && <div className="empty-start"><p>账本为空。可以直接新增记录，也可以载入明确标记的示例数据。</p><Button variant="outline" disabled={busy} onClick={() => void run(() => request('/api/demo', 'POST', {}))}>载入示例账本</Button></div>}
        <Outlet context={context} />
      </>}
    </main>
    <footer className="app-footer">单件进销账本 · 人民币 CNY · 上海自然日 · 不包含税费、平台佣金与退款{busy && <span role="status"> · 正在保存…</span>}</footer>
    <Toaster richColors position="top-center" />
  </div>;
};
