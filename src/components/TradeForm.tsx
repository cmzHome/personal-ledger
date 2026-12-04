import { useRef, useState, type FormEvent } from 'react';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { cents, money, rate, today, tradeSchema, validationMessage, yuan, type ITrade } from '@/lib/ledger';

interface Props { row: ITrade | null; onSave: (row: ITrade) => Promise<boolean>; onClose: () => void }
export default function TradeForm({ row, onSave, onClose }: Props) {
  const [id] = useState(() => row?.id ?? crypto.randomUUID());
  const [sold, setSold] = useState(!!row?.soldAt);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const [values, setValues] = useState(() => ({ buy: row ? yuan(row.buyCents) : '', inShip: row ? yuan(row.inShipCents) : '0', sell: row ? yuan(row.sellCents) : '', outShip: row ? yuan(row.outShipCents) : '0' }));
  let estimate: number | null = null;
  let estimatedRate = '—';
  try {
    if (sold) { estimate = cents(values.sell) - cents(values.buy) - cents(values.inShip) - cents(values.outShip); estimatedRate = rate(estimate, cents(values.sell)); }
  } catch { estimate = null; }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending.current) return;
    const form = new FormData(event.currentTarget); setError('');
    try {
      const next = tradeSchema.parse({
        id, version: row?.version ?? 1, deletedAt: null,
        name: String(form.get('name')), category: String(form.get('category')), note: String(form.get('note')),
        boughtAt: String(form.get('boughtAt')), buyCents: cents(values.buy), inShipCents: cents(values.inShip),
        soldAt: sold ? String(form.get('soldAt')) : null, sellCents: sold ? cents(values.sell) : null, outShipCents: sold ? cents(values.outShip) : 0,
      });
      pending.current = true; setSaving(true);
      if (await onSave(next)) onClose();
    } catch (failure) { setError(validationMessage(failure)); }
    finally { pending.current = false; setSaving(false); }
  }
  return <Dialog open onOpenChange={value => { if (!value && !saving) onClose(); }}><DialogContent showCloseButton={!saving} className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
    <DialogHeader><DialogTitle>{row ? '编辑进销记录' : '新增单件货品'}</DialogTitle><DialogDescription>一件货品对应一笔进货与最多一次出货。邮费记录自己实际承担的金额。</DialogDescription></DialogHeader>
    <form onSubmit={submit}><fieldset disabled={saving} className="form-stack">
      <div className="form-grid"><Label>货品名称<Input name="name" defaultValue={row?.name} required maxLength={80} placeholder="例如 Switch OLED" /></Label><Label>品类<Input name="category" defaultValue={row?.category} required maxLength={40} placeholder="例如 游戏机" /></Label></div>
      <Label>进货日期<Input name="boughtAt" type="date" defaultValue={row?.boughtAt ?? today()} max={today()} required /></Label>
      <div className="form-grid"><Label>收货价（元）<Input inputMode="decimal" required value={values.buy} onChange={event => setValues({ ...values, buy: event.target.value })} /></Label><Label>进货邮费（元）<Input inputMode="decimal" required value={values.inShip} onChange={event => setValues({ ...values, inShip: event.target.value })} /></Label></div>
      <label className="checkbox-label"><input type="checkbox" checked={sold} onChange={event => setSold(event.target.checked)} />已出货（取消勾选会清空出货日期、售价和出货邮费）</label>
      {sold && <><Label>出货日期<Input name="soldAt" type="date" defaultValue={row?.soldAt ?? today()} max={today()} required /></Label>
        <div className="form-grid"><Label>售价（元）<Input inputMode="decimal" required value={values.sell} onChange={event => setValues({ ...values, sell: event.target.value })} /></Label><Label>出货邮费（元）<Input inputMode="decimal" required value={values.outShip} onChange={event => setValues({ ...values, outShip: event.target.value })} /></Label></div></>}
      <div className="preview-profit"><span>单件利润预览</span><strong className={(estimate ?? 0) < 0 ? 'negative' : 'positive'}>{estimate === null ? '—' : money(estimate)}</strong><small>{estimate === null ? '待填写完整售价与成本；未售不确认利润' : `销售利润率 ${estimatedRate}`}</small></div>
      <Label>备注<Textarea name="note" maxLength={500} defaultValue={row?.note} /></Label>
      {error && <p role="alert" className="error-note">{error}</p>}
      <div className="form-actions"><Button type="button" variant="outline" onClick={onClose}>取消</Button><Button type="submit">{saving ? '正在保存…' : '保存进销记录'}</Button></div>
    </fieldset></form>
  </DialogContent></Dialog>;
}
