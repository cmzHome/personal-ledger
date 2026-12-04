import { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, TrendingUp, Percent } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { money, profit, rate, shift, summary, today, useLedger, validDate } from '@/lib/ledger';
import { request, type FinancialSummary } from '@/lib/api';

export default function HomePage() {
  const {data,revision} = useLedger();
  const [range,setRange] = useState(() => ({start:shift(today(),-13),end:today()}));
  const [singleDay,setSingleDay] = useState<string|null>(null);
  const invalid = !validDate(range.start) || !validDate(range.end) || range.start > range.end || Date.parse(range.end) - Date.parse(range.start) > 3660 * 86400000;
  const key = `${range.start}:${range.end}:${revision}`;
  const [remote, setRemote] = useState<{key:string;data:FinancialSummary|null;error:string}>({key:'',data:null,error:''});
  useEffect(() => {
    if (invalid) return;
    let active = true;
    void request<FinancialSummary>(`/api/summary?start=${range.start}&end=${range.end}`).then(result => {
      if (active) setRemote({key,data:result.revision===revision?result:null,error:result.revision===revision?'':'账本有新变动，请点击顶部刷新以核对最新统计'});
    }).catch(failure => {if(active)setRemote({key,data:null,error:failure instanceof Error?failure.message:'统计读取失败'});});
    return () => {active=false;};
  },[key,invalid,range.start,range.end,revision]);
  const local = summary(data.trades,range.start,range.end);
  const aggregate = remote.key===key?remote.data:null;
  const s = aggregate ? {...local,purchase:aggregate.purchase,revenue:aggregate.revenue,totalProfit:aggregate.totalProfit,ranking:aggregate.ranking} : local;
  const active = singleDay && singleDay >= range.start && singleDay <= range.end ? singleDay : null;
  const detail = summary(data.trades, active ?? range.start, active ?? range.end);
  const days = [...new Set([...s.incoming.map(t=>t.boughtAt),...s.outgoing.map(t=>t.soldAt as string)])].sort().reverse();
  const metrics = [
    {label:'进货投入',value:money(s.purchase),caption:`${s.incoming.length} 件 · 含进货邮费`,icon:ArrowDownLeft},
    {label:'出货销售额',value:money(s.revenue),caption:`${s.outgoing.length} 件 · 不含买家另付运费`,icon:ArrowUpRight},
    {label:'已实现利润',value:money(s.totalProfit),caption:'只计算所选期间已出货的货品',icon:TrendingUp},
    {label:'销售利润率',value:rate(s.totalProfit,s.revenue),caption:'总利润 ÷ 总销售额',icon:Percent},
  ];
  return <div className="page-stack">
    <div className="page-heading"><div><p className="eyebrow">OVERVIEW / 经营总览</p><h1>这段时间，生意怎么样？</h1><p>进货看投入，出货看收入，利润按出货日期归属。</p></div><Button variant="outline" onClick={()=>{setRange({start:shift(today(),-13),end:today()});setSingleDay(null);}}>本双周 · 最近14天</Button></div>
    <section className="range-filter"><span>统计日期</span><label>开始<Input type="date" value={range.start} onChange={e=>{setRange({...range,start:e.target.value});setSingleDay(null);}}/></label><span>至</span><label>结束<Input type="date" value={range.end} onChange={e=>{setRange({...range,end:e.target.value});setSingleDay(null);}}/></label><span className="subtle">包含起止日 · Asia/Shanghai</span></section>
    {invalid ? <p role="alert" className="error-note">请选择有效日期，开始日期不能晚于结束日期；单次范围最多十年。</p> : <>
    {remote.key===key&&remote.error&&<p role="alert" className="error-note">{remote.error}。当前展示最近同步账本的计算结果。</p>}
    <div className="metric-grid">{metrics.map(m=><section className="metric" key={m.label}><div className="metric-label"><span>{m.label}</span><m.icon size={18}/></div><strong className={m.label==='已实现利润' && s.totalProfit<0?'negative':''}>{m.value}</strong><small>{m.caption}</small></section>)}</div>
    <div className="overview-columns">
      <section className="panel"><div className="panel-heading"><div><h2>主要出单货品</h2><p>按出货件数排名；件数相同按销售额排序</p></div><span className="count-pill">{s.outgoing.length} 件出货</span></div>
        {s.ranking.length===0?<div className="empty">期间暂无出货，录入出货日期和售价后即可统计。</div>:s.ranking.map((row,i)=><div className="rank-row" key={JSON.stringify([row.category,row.name])}><span className="rank-index">{i+1}</span><div className="rank-name"><strong>{row.name}</strong><small>{row.category} · {row.count} 件</small><div className="rank-track"><span style={{width:`${row.count/s.outgoing.length*100}%`}}/></div></div><div className="rank-amount"><strong>{money(row.revenue)}</strong><small className={row.profit<0?'negative':'positive'}>利润 {money(row.profit)}</small></div></div>)}
      </section>
      <aside className="panel accounting-note"><p className="eyebrow">口径备忘</p><h2>投入 ≠ 已售成本</h2><p>本期买入的库存不立即计入已实现利润。以前买入、本期售出的货品，其成本会在本期利润中扣除。</p><div className="formula">售价 − 收货价<br/>− 进货邮费 − 出货邮费<br/><strong>＝ 单件利润</strong></div><p>售价为 0 时，利润率显示“—”，而不是 0%。未售货品不预估利润。</p></aside>
    </div>
    <section className="panel"><div className="panel-heading"><div><h2>按日拆账</h2><p>点击日期查看当天明细；无进出货的日期不列出</p></div>{active&&<Button variant="outline" size="sm" onClick={()=>setSingleDay(null)}>返回期间明细</Button>}</div><div className="table-scroll"><table><thead><tr><th>日期</th><th>进货件数</th><th>进货投入</th><th>出货件数</th><th>销售额</th><th>利润</th><th>利润率</th></tr></thead><tbody>{days.map(day=>{const row=summary(data.trades,day,day);return <tr className={active===day?'selected-row':''} key={day}><td><button className="text-button" onClick={()=>setSingleDay(day)}>{day}</button></td><td>{row.incoming.length}</td><td>{money(row.purchase)}</td><td>{row.outgoing.length}</td><td>{money(row.revenue)}</td><td className={row.totalProfit<0?'negative':'positive'}>{money(row.totalProfit)}</td><td>{rate(row.totalProfit,row.revenue)}</td></tr>;})}</tbody></table>{days.length===0&&<div className="empty">期间暂无记录。</div>}</div></section>
    <section className="panel"><div className="panel-heading"><div><h2>{active?`${active} 明细`:'期间出货明细'}</h2><p>{active?'当天进货与出货分别列出，同件货品可出现两次。':'可追溯利润构成，进销记账 Tab 可编辑。'}</p></div></div><div className="table-scroll"><table><thead><tr><th>货品</th><th>类型</th><th>日期</th><th>收货价</th><th>售价</th><th>邮费合计</th><th>利润</th></tr></thead><tbody>{active&&detail.incoming.map(t=><tr key={`in${t.id}`}><td>{t.name}</td><td>进货</td><td>{t.boughtAt}</td><td>{money(t.buyCents)}</td><td>—</td><td>{money(t.inShipCents)}</td><td>未确认</td></tr>)}{detail.outgoing.map(t=><tr key={`out${t.id}`}><td>{t.name}</td><td>出货</td><td>{t.soldAt}</td><td>{money(t.buyCents)}</td><td>{money(t.sellCents??0)}</td><td>{money(t.inShipCents+t.outShipCents)}</td><td className={(profit(t)??0)<0?'negative':'positive'}>{money(profit(t)??0)}</td></tr>)}</tbody></table></div></section>
    </>}
  </div>;
}
