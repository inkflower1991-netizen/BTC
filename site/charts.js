/* Small, dependency-free charts. All plotted observations come from market data. */
(() => {
  const NS='http://www.w3.org/2000/svg';
  const finite=x=>typeof x==='number'&&Number.isFinite(x);
  const positive=x=>finite(x)&&x>0?x:null;
  const periods=['year','month','week','day'];
  const svgEl=(name,attrs={},value)=>{
    const e=document.createElementNS(NS,name);
    for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));
    if(value!==undefined)e.textContent=String(value);
    return e;
  };
  const compact=(v,unit)=>unit==='%'?v.toFixed(1)+'%':Intl.NumberFormat('zh-TW',{notation:'compact',maximumFractionDigits:2}).format(v);
  const detail=(v,unit)=>v.toLocaleString('en-US',{maximumFractionDigits:2})+' '+unit;
  function priceData(m){
    if(!m)return {labels:[],series:[],title:'現貨價格走勢',note:'資料不足'};
    const end=Date.parse(m.updated_at);
    const history=(Array.isArray(m.price_history)?m.price_history:[]).filter(p=>Number.isFinite(p.t)&&positive(p.price)!==null&&p.t<=end&&p.t>=end-86400000);
    const points=[...new Map([...history,...(positive(m.price)&&Number.isFinite(end)?[{t:end,price:m.price}]:[])].map(p=>[p.t,p])).values()].sort((a,b)=>a.t-b.t);
    if(points.length>=2){
      const tf=t=>new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(t));
      return {title:'現貨價格｜近24小時',note:'OKX 5分K收盤價＋最新價',labels:points.map(p=>tf(p.t)),times:points.map(p=>p.t),series:[{values:points.map(p=>p.price),color:'#f5a623',name:'現貨價格'}],unit:'USDT'};
    }
    return {title:'現貨價格｜各期比較',note:'期初開盤價至最新價；非等距時間',labels:['年初','月初','週初','日初','最新'],series:[{values:[...periods.map(k=>positive(m.base_prices?.[k])),positive(m.price)],color:'#f5a623',name:'現貨價格'}],unit:'USDT'};
  }
  function whaleData(w){
    if(!w)return {labels:[],series:[],title:'巨鯨持有量走勢',note:'資料不足'};
    const rolling=w.change_basis==='provider_period';
    return {title:'巨鯨持有量｜各期比較',note:(w.source||'鏈上資料')+' · 非等距時間',labels:rolling?['1年前','1月前','1週前','1日前','最新']:['年初','月初','週初','日初','最新'],series:[{values:[...periods.map(k=>positive(w.baseline_btc?.[k])),positive(w.btc)],color:'#49cbbf',name:'持有量'}],unit:'BTC'};
  }
  function signalData(m){
    const keys=['1H','1D','1M','1Y'];
    return {title:'多空偵測｜四週期比較',note:'藍：動能　紫：乖離',labels:keys,zero:true,series:[{values:keys.map(k=>finite(m?.signals?.[k]?.momentum)?m.signals[k].momentum:null),color:'#60a5fa',name:'動能'},{values:keys.map(k=>finite(m?.signals?.[k]?.ma_gap)?m.signals[k].ma_gap:null),color:'#c4a0ff',name:'乖離'}],unit:'%'};
  }
  function drawChart(id,data){
    const root=document.getElementById(id);
    if(!root)return;
    root.querySelector('.chart-title').textContent=data.title;
    root.querySelector('.chart-note').textContent=data.note;
    const svg=root.querySelector('svg');svg.replaceChildren();
    const values=data.series.flatMap(s=>s.values).filter(finite);
    const n=data.labels.length;
    if(!values.length||n<2){
      svg.append(svgEl('text',{x:150,y:45,'text-anchor':'middle',fill:'#a4afbe','font-size':12},'資料不足'));return;
    }
    const lo0=Math.min(...values,...(data.zero?[0]:[])),hi0=Math.max(...values,...(data.zero?[0]:[]));
    const pad=(hi0-lo0)*.10||Math.max(Math.abs(hi0)*.005,0.01);
    const lo=lo0-pad,hi=hi0+pad;
    const left=42,right=294,top=8,bottom=68;
    const t0=data.times?.[0],t1=data.times?.at(-1);
    const x=i=>data.times&&t1>t0?left+(right-left)*(data.times[i]-t0)/(t1-t0):left+(right-left)*i/(n-1);
    const y=v=>bottom-(v-lo)/(hi-lo)*(bottom-top);
    for(const v of [lo0,hi0]){
      if(v===hi0&&hi0===lo0&&svg.children.length)continue;
      svg.append(svgEl('line',{x1:left,x2:right,y1:y(v),y2:y(v),stroke:'#394451','stroke-width':.7,'stroke-dasharray':'2 3'}));
      svg.append(svgEl('text',{x:left-4,y:y(v)+3,'text-anchor':'end',fill:'#a4afbe','font-size':9},compact(v,data.unit)));
    }
    if(data.zero&&lo<0&&hi>0)svg.append(svgEl('line',{x1:left,x2:right,y1:y(0),y2:y(0),stroke:'#8190a3','stroke-dasharray':'3 3','stroke-width':.9}));
    const indices=n<=5?Array.from({length:n},(_,i)=>i):[0,Math.floor((n-1)/2),n-1];
    for(const i of indices)svg.append(svgEl('text',{x:x(i),y:86,'text-anchor':i===0?'start':i===n-1?'end':'middle',fill:'#a4afbe','font-size':10},data.labels[i]));
    for(const s of data.series){
      let path='',prev=false;
      s.values.forEach((v,i)=>{if(!finite(v)){prev=false;return;}path+=(prev?' L':' M')+x(i).toFixed(2)+' '+y(v).toFixed(2);prev=true;});
      if(path)svg.append(svgEl('path',{d:path,fill:'none',stroke:s.color,'stroke-width':2,'stroke-linecap':'round','stroke-linejoin':'round','vector-effect':'non-scaling-stroke'}));
      s.values.forEach((v,i)=>{
        if(!finite(v)||n>5&&i!==n-1) return;
        const dot=svgEl('circle',{cx:x(i),cy:y(v),r:2.5,fill:s.color});
        dot.append(svgEl('title',{},data.labels[i]+' '+s.name+' '+detail(v,data.unit)));svg.append(dot);
      });
    }
  }
  function render(d){
    drawChart('chart-price',priceData(d?.market));
    drawChart('chart-whale',whaleData(d?.whale));
    drawChart('chart-signals',signalData(d?.market));
  }
  const api={render,priceData,whaleData,signalData};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(typeof window!=='undefined')window.BTCCharts=api;
})();
