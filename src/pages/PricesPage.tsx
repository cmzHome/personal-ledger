import { useRef, useState, type FormEvent } from 'react';
import { Plus, Pencil, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { cents, guideSchema, money, useLedger, validationMessage, yuan, type IPriceGuide } from '@/lib/ledger';

export default function PricesPage() {
  const { data, busy, saveGuide, removeGuide } = useLedger();
  const [query, setQuery] = useState(''); const [category, setCategory] = useState('');
  const [editing, setEditing] = useState<IPriceGuide | null>(null); const [open, setOpen] = useState(false);
  const [error, setError] = useState(''); const [id, setId] = useState(''); const [page, setPage] = useState(1);
  const pending = useRef(false);
  const rows = data.guides.filter(row => (!category || row.category === category) && `${row.name} ${row.category} ${row.note}`.toLowerCase().includes(query.toLowerCase()));
  const pages = Math.max(1, Math.ceil(rows.length / 50)); const currentPage = Math.min(page, pages);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending.current) return;
    const form = new FormData(event.currentTarget); setError('');
    try {
      const row = guideSchema.parse({ id, version: editing?.version ?? 1, deletedAt: null, name: String(form.get('name')), category: String(form.get('category')), minCents: cents(String(form.get('min'))), maxCents: cents(String(form.get('max'))), note: String(form.get('note')) });
      pending.current = true;
      if (await saveGuide(row)) { setOpen(false); toast.success('价格参考已保存到数据库'); }
    } catch (failure) { setError(validationMessage(failure)); }
    finally { pending.current = false; }
  }
  return <div className="page-stack">
    <div className="page-heading"><div><p className="eyebrow">PRICE GUIDE / 价格参考</p><h1>好价格，留一份参考。</h1><p>按货品与成色维护自己的收货区间，不是自动行情。</p></div><Button disabled={busy} onClick={() => { setEditing(null); setId(crypto.randomUUID()); setError(''); setOpen(true); }}><Plus size={16} />新增价格参考</Button></div>
    <div className="search-toolbar"><div className="search-field"><Search size={18} /><Input aria-label="搜索价格参考" placeholder="搜索货品、品类、备注…" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} /></div>
      <select aria-label="筛选品类" value={category} onChange={event => { setCategory(event.target.value); setPage(1); }}><option value="">所有品类</option>{[...new Set(data.guides.map(row => row.category))].map(value => <option key={value}>{value}</option>)}</select><span className="subtle">{rows.length} 条参考</span></div>
    <div className="guide-grid">{rows.slice((currentPage - 1) * 50, currentPage * 50).map(row => <section className="guide-card" key={row.id}>
      <span className="count-pill">{row.category}</span><h2>{row.name}</h2><div className="guide-price">{money(row.minCents)}<span>—</span>{money(row.maxCents)}</div><small>合适的收货价格区间</small><p>{row.note || '暂无备注'}</p>
      <div className="card-actions"><Button disabled={busy} variant="outline" size="sm" onClick={() => { setEditing(row); setId(row.id); setError(''); setOpen(true); }}><Pencil size={14} />编辑</Button>
        <Button disabled={busy} variant="ghost" size="sm" onClick={async () => { if (window.confirm(`将“${row.name}”价格参考移入回收站？不会影响进销记录。`) && await removeGuide(row)) toast.success('价格参考已移入回收站'); }}><Trash2 size={14} />删除</Button></div>
    </section>)}</div>
    {!rows.length && <div className="panel empty">没有匹配记录。可以调整搜索条件，或新增价格参考。</div>}
    {pages > 1 && <div className="pagination-bar"><Button variant="outline" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}>上一页</Button><span>{currentPage} / {pages}</span><Button variant="outline" disabled={currentPage === pages} onClick={() => setPage(currentPage + 1)}>下一页</Button></div>}
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}><DialogContent showCloseButton={!busy} className="max-h-[90vh] overflow-y-auto"><DialogHeader><DialogTitle>{editing ? '编辑' : '新增'}价格参考</DialogTitle><DialogDescription>单位为元，最多两位小数。按品类、型号或成色分别记录。</DialogDescription></DialogHeader>
      <form key={id} onSubmit={submit}><fieldset disabled={busy} className="form-stack">
        <Label>货品名称<Input name="name" required maxLength={80} defaultValue={editing?.name} placeholder="例如 Switch OLED" /></Label><Label>品类<Input name="category" required maxLength={40} defaultValue={editing?.category} placeholder="例如 游戏机" /></Label>
        <div className="form-grid"><Label>最低价（元）<Input name="min" inputMode="decimal" required defaultValue={editing ? yuan(editing.minCents) : ''} /></Label><Label>最高价（元）<Input name="max" inputMode="decimal" required defaultValue={editing ? yuan(editing.maxCents) : ''} /></Label></div>
        <Label>成色 / 备注<Textarea name="note" maxLength={500} defaultValue={editing?.note} /></Label>{error && <p role="alert" className="error-note">{error}</p>}
        <div className="form-actions"><Button variant="outline" type="button" onClick={() => setOpen(false)}>取消</Button><Button type="submit">{busy ? '正在保存…' : '保存价格参考'}</Button></div>
      </fieldset></form>
    </DialogContent></Dialog>
  </div>;
}
