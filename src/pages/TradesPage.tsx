import { useState } from 'react';
import { Plus, Pencil, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import TradeForm from '@/components/TradeForm';
import { money, profit, rate, useLedger, validDate, type ITrade } from '@/lib/ledger';

export default function TradesPage() {
  const { data, busy, saveTrade, removeTrade } = useLedger();
  const [query, setQuery] = useState(''); const [status, setStatus] = useState('all');
  const [dateType, setDateType] = useState('boughtAt'); const [start, setStart] = useState(''); const [end, setEnd] = useState('');
  const [editing, setEditing] = useState<ITrade | null>(null); const [open, setOpen] = useState(false); const [page, setPage] = useState(1);
  const invalid = start && !validDate(start) || end && !validDate(end) || start && end && start > end;
  const rows = data.trades.filter(row => {
    const day = dateType === 'boughtAt' ? row.boughtAt : row.soldAt;
    return `${row.name} ${row.category} ${row.note}`.toLowerCase().includes(query.toLowerCase())
      && (status === 'all' || (status === 'sold' ? !!row.soldAt : !row.soldAt))
      && (!start || !!day && day >= start) && (!end || !!day && day <= end);
  }).sort((first, second) => second.boughtAt.localeCompare(first.boughtAt));
  const pages = Math.max(1, Math.ceil(rows.length / 50)); const currentPage = Math.min(page, pages);
  async function onSave(row: ITrade) { const success = await saveTrade(row); if (success) toast.success('进销记录已保存到数据库'); return success; }
  return <div className="page-stack">
    <div className="page-heading"><div><p className="eyebrow">TRADES / 进销记账</p><h1>每件货，从收到卖。</h1><p>记录收货价、两段邮费与售价，自动算清利润。</p></div><Button disabled={busy} onClick={() => { setEditing(null); setOpen(true); }}><Plus size={16} />新增货品</Button></div>
    <div className="search-toolbar"><div className="search-field"><Search size={18} /><Input aria-label="搜索记账记录" placeholder="搜索货品、品类、备注…" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} /></div>
      <select aria-label="筛选出货状态" value={status} onChange={event => { setStatus(event.target.value); setPage(1); }}><option value="all">所有状态</option><option value="stock">在库待售</option><option value="sold">已出货</option></select><span className="subtle">{rows.length} 件货品</span></div>
    <div className="range-filter"><select aria-label="日期筛选口径" value={dateType} onChange={event => { setDateType(event.target.value); setPage(1); }}><option value="boughtAt">按进货日期</option><option value="soldAt">按出货日期</option></select>
      <Input aria-label="开始日期" type="date" value={start} onChange={event => { setStart(event.target.value); setPage(1); }} /><span>至</span><Input aria-label="结束日期" type="date" value={end} onChange={event => { setEnd(event.target.value); setPage(1); }} />
      <Button variant="ghost" onClick={() => { setQuery(''); setStatus('all'); setStart(''); setEnd(''); setDateType('boughtAt'); setPage(1); }}>清除筛选</Button></div>
    {invalid ? <p role="alert" className="error-note">请选择有效日期，开始日期不能晚于结束日期。</p> : <section className="panel"><div className="table-scroll"><table className="trade-table">
      <thead><tr><th>货品 / 品类</th><th>进货日期</th><th>出货日期</th><th>收货价</th><th>进货邮费</th><th>售价</th><th>出货邮费</th><th>邮费合计</th><th>利润</th><th>利润率</th><th>操作</th></tr></thead>
      <tbody>{rows.slice((currentPage - 1) * 50, currentPage * 50).map(row => { const value = profit(row); return <tr key={row.id}>
        <td><strong className="cell-name">{row.name}</strong><small>{row.category} · {row.soldAt ? '已出货' : '在库待售'}</small>{row.note && <small className="cell-note" title={row.note}>{row.note}</small>}</td>
        <td>{row.boughtAt}</td><td>{row.soldAt ?? '—'}</td><td>{money(row.buyCents)}</td><td>{money(row.inShipCents)}</td><td>{row.sellCents === null ? '—' : money(row.sellCents)}</td>
        <td>{row.soldAt ? money(row.outShipCents) : '—'}</td><td>{money(row.inShipCents + row.outShipCents)}</td><td className={value === null ? '' : value < 0 ? 'negative' : 'positive'}>{value === null ? '未确认' : money(value)}</td><td>{value === null ? '—' : rate(value, row.sellCents ?? 0)}</td>
        <td><div className="row-actions"><Button aria-label={`编辑${row.name}`} disabled={busy} variant="ghost" size="icon" onClick={() => { setEditing(row); setOpen(true); }}><Pencil size={16} /></Button>
          <Button aria-label={`删除${row.name}`} disabled={busy} variant="ghost" size="icon" onClick={async () => {
            if (window.confirm(`将“${row.name}”移入回收站？可在“备份与恢复”中恢复。`) && await removeTrade(row)) toast.success('记录已移入回收站');
          }}><Trash2 size={16} /></Button></div></td>
      </tr>; })}</tbody>
    </table>{!rows.length && <div className="empty">没有匹配记录。调整筛选条件或新增货品。</div>}</div></section>}
    {pages > 1 && !invalid && <div className="pagination-bar"><Button variant="outline" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>上一页</Button><span>第 {currentPage} / {pages} 页 · 每页 50 条</span><Button variant="outline" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>下一页</Button></div>}
    <p className="subtle">邮费合计＝进货邮费＋出货邮费；在库货品暂不确认利润。删除记录进入回收站，不计入经营统计。</p>
    {open && <TradeForm key={editing?.id ?? 'new'} row={editing} onSave={onSave} onClose={() => setOpen(false)} />}
  </div>;
}
