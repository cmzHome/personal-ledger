import { useRef, useState } from 'react';
import { Download, Upload, RotateCcw, Database } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import { backupSchema, parseLegacyLedger, STORAGE_KEY, money, validationMessage, type LedgerBackup } from '@/lib/ledger';
import { request, type Snapshot } from '@/lib/api';

interface Props { snapshot: Snapshot; busy: boolean; run: (operation: () => Promise<unknown>) => Promise<boolean> }
interface ImportPlan { guides: number; trades: number; skipped: number }
export default function DataTools({ snapshot, busy, run }: Props) {
  const [open, setOpen] = useState(false);
  const [backup, setBackup] = useState<LedgerBackup | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [page, setPage] = useState(1);
  const input = useRef<HTMLInputElement>(null);
  async function preview(raw: string) {
    setChecking(true); setError(''); setPlan(null); setBackup(null);
    try {
      const parsed = backupSchema.parse(JSON.parse(raw));
      const result = await request<ImportPlan>('/api/import?dryRun=1', 'POST', parsed);
      setBackup(parsed); setPlan(result);
    } catch (failure) { setError(validationMessage(failure)); }
    finally { setChecking(false); }
  }
  async function download() {
    try {
      const result = await request<LedgerBackup>('/api/export');
      const url = URL.createObjectURL(new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }));
      const anchor = document.createElement('a'); anchor.href = url;
      anchor.download = `ledger-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast.success('备份已导出，包含回收站记录');
    } catch (failure) { setError(failure instanceof Error ? failure.message : '导出失败'); }
  }
  const deleted = [...snapshot.deletedTrades.map(row => ({ row, kind: 'trades', label: '进销记录' })), ...snapshot.deletedGuides.map(row => ({ row, kind: 'price-guides', label: '价格参考' }))];
  const pages = Math.max(1, Math.ceil(deleted.length / 50));
  const currentPage = Math.min(page, pages);
  return <>
    <Button variant="outline" size="sm" onClick={() => setOpen(true)}><Database size={16} />备份与恢复</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy && !checking) setOpen(value); }}>
      <DialogContent showCloseButton={!busy && !checking} className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>备份、迁移与恢复</DialogTitle><DialogDescription>导入前先校验；相同记录跳过，冲突整批拒绝，不覆盖现有账本。</DialogDescription></DialogHeader>
        <div className="data-tools-actions">
          <Button variant="outline" onClick={download} disabled={busy || checking}><Download size={16} />导出完整备份</Button>
          <Button variant="outline" onClick={() => input.current?.click()} disabled={busy || checking}><Upload size={16} />选择 JSON 备份</Button>
          <Button variant="outline" disabled={busy || checking} onClick={() => {
            try {
              const raw = localStorage.getItem(STORAGE_KEY);
              if (!raw) throw new Error('当前浏览器没有旧版账本');
              void preview(JSON.stringify(parseLegacyLedger(raw)));
            } catch (failure) { setError(failure instanceof Error ? failure.message : '旧账本不可读取；原数据未修改'); }
          }}>迁移旧版浏览器账本</Button>
          <input ref={input} type="file" accept="application/json,.json" className="sr-only" aria-label="选择账本备份" onChange={async event => {
            const file = event.target.files?.[0]; event.target.value = '';
            if (!file) return;
            if (file.size > 16 * 1024 * 1024) { setError('备份文件不能超过 16 MB'); return; }
            try { await preview(await file.text()); } catch { setError('文件读取失败'); }
          }} />
        </div>
        {checking && <p role="status">正在校验备份与现有记录…</p>}
        {error && <p role="alert" className="error-note">{error}</p>}
        {plan && backup && <section className="import-preview">
          <h2>导入预检通过</h2><p>新增 {plan.trades} 件货品、{plan.guides} 条参考；跳过 {plan.skipped} 条相同记录。</p>
          <p className="subtle">备份内销售额：{money(backup.trades.reduce((total, row) => total + (row.sellCents ?? 0), 0))}。原浏览器数据不会被清理。</p>
          <Button disabled={busy || checking} onClick={async () => {
            if (await run(() => request('/api/import', 'POST', backup))) { setBackup(null); setPlan(null); toast.success('备份已合并导入'); }
          }}>确认合并导入</Button>
        </section>}
        <section className="recycle-bin"><h2>回收站 <span className="count-pill">{deleted.length} 条</span></h2>
          <p className="subtle">恢复保留原 ID，并递增版本号；已删除记录不计入经营统计。</p>
          {!deleted.length ? <p className="empty">暂无已删除记录。</p> : <>
            <div className="table-scroll"><table><thead><tr><th>记录</th><th>类型</th><th>操作</th></tr></thead><tbody>
              {deleted.slice((currentPage - 1) * 50, currentPage * 50).map(({ row, kind, label }) => <tr key={`${kind}:${row.id}`}>
                <td><strong>{row.name}</strong><small className="subtle"> {row.category}</small></td><td>{label}</td>
                <td><Button variant="outline" size="sm" disabled={busy} onClick={async () => {
                  if (await run(() => request(`/api/${kind}/${row.id}/restore`, 'POST', { version: row.version }))) toast.success('记录已恢复');
                }}><RotateCcw size={14} />恢复</Button></td>
              </tr>)}
            </tbody></table></div>
            {pages > 1 && <div className="pagination-bar"><Button variant="outline" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>上一页</Button><span>{currentPage} / {pages}</span><Button variant="outline" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>下一页</Button></div>}
          </>}
        </section>
      </DialogContent>
    </Dialog>
  </>;
}
