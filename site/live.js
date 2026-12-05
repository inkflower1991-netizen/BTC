/* Public read-only data; no API keys or trading actions. */
(() => {
  const PERIODS=['day','week','month','year'], SIGNALS=['1H','1D','1M','1Y'];
  const HALFMIN=30000, DAY=86400000, HOUR=3600000, FIVE=300000;
  let busy=false, previousMarket=null, previousWhale=null;
  const pct=(p,b)=>Number.isFinite(p)&&Number.isFinite(b)&&b>0?Math.round((p/b-1)*10000)/100:null;
  const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
  async function get(url,timeout=8000){
    const res=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(timeout)});
    if(!res.ok)throw Error('HTTP '+res.status);
    return res;
  }
  async function okx(path,params){
    let last;
    for(const host of ['https://www.okx.com','https://app.okx.com']){
      try{
        const res=await get(host+'/api/v5/market/'+path+'?'+new URLSearchParams(params));
        const data=await res.json();
        if(data.code==='0'&&Array.isArray(data.data)&&data.data.length)return data.data;
        throw Error('Empty OKX response');
      }catch(e){last=e}
    }
    throw last;
  }
  const bars=(rows)=>[...new Map(rows.map(r=>[Number(r[0]),{t:Number(r[0]),o:Number(r[1]),c:Number(r[4]),closed:r[8]==='1'}])).values()].filter(r=>Number.isFinite(r.t)&&r.o>0&&r.c>0).sort((a,b)=>a.t-b.t);
  let dailyCache=null,dailyFetched=0;
  async function dailyBars(){
    if(dailyCache&&Date.now()-dailyFetched<5*60000)return dailyCache;
    const first=await okx('history-candles',{instId:'BTC-USDT',bar:'1D',limit:'300'});
    const oldest=Math.min(...first.map(r=>Number(r[0])));
    const [older,recent]=await Promise.all([
      okx('history-candles',{instId:'BTC-USDT',bar:'1D',limit:'100',after:String(oldest)}),
      okx('candles',{instId:'BTC-USDT',bar:'1D',limit:'5'})
    ]);
    dailyCache=bars([...first,...older,...recent]);dailyFetched=Date.now();return dailyCache;
  }
  function openAt(rows,t,tolerance=0){
    const match=rows.filter(r=>r.t<=t&&t-r.t<=tolerance).at(-1);return match?.o??null;
  }
  function detect(p,rows,target,n,tolerance,now){
    const base=openAt(rows,target,tolerance);
    const closed=rows.filter(r=>r.closed&&r.t<now).map(r=>r.c);
    if(!base||closed.length<n)return {direction:'資料不足',momentum:null,ma_gap:null,ma:n};
    const momentum=pct(p,base),ma_gap=pct(p,mean(closed.slice(-n)));
    return {direction:momentum>0&&ma_gap>0?'偏多':momentum<0&&ma_gap<0?'偏空':'中性',momentum,ma_gap,ma:n};
  }
  async function directMarket(){
    const [ticker,daily,recent]=await Promise.all([
      okx('ticker',{instId:'BTC-USDT'}),dailyBars(),
      okx('candles',{instId:'BTC-USDT',bar:'5m',limit:'300'})
    ]);
    const p=Number(ticker[0].last),now=Number(ticker[0].ts);
    if(!(p>0)||!Number.isFinite(now)||Math.abs(Date.now()-now)>120000)throw Error('Invalid or delayed OKX ticker');
    const local=new Date(now+8*HOUR),y=local.getUTCFullYear(),mo=local.getUTCMonth(),d=local.getUTCDate();
    const day=Date.UTC(y,mo,d)-8*HOUR, week=day-((local.getUTCDay()+6)%7)*DAY;
    const starts={day,week,month:Date.UTC(y,mo,1)-8*HOUR,year:Date.UTC(y,0,1)-8*HOUR};
    const five=bars(recent);const changes={},base_prices={},delta_prices={};
    for(const k of PERIODS){
      let b=openAt(daily,starts[k]);
      if(starts[k]===day&&Number(ticker[0].sodUtc8)>0)b=Number(ticker[0].sodUtc8);
      base_prices[k]=b;changes[k]=pct(p,b);delta_prices[k]=b?Math.round((p-b)*1e8)/1e8:null;
    }
    return {price:p,updated_at:new Date(now).toISOString(),symbol:'BTC/USDT 現貨',source:'OKX',changes,base_prices,delta_prices,signals:{
      '1H':detect(p,five,now-HOUR,12,FIVE,now),
      '1D':detect(p,five,now-DAY,288,FIVE,now),
      '1M':detect(p,daily,day-30*DAY,30,0,now),
      '1Y':detect(p,daily,day-365*DAY,200,0,now)
    }};
  }
  async function directWhale(){
    const url='https://newhedge.io/bitcoin/coin-distribution';
    const html=await (await get(url,7000)).text();
    const doc=new DOMParser().parseFromString(html,'text/html'),rows={};
    for(const row of doc.querySelectorAll('tr')){
      const cells=[...row.querySelectorAll('td,th')].map(x=>x.textContent.trim());
      const key=cells[0]?.match(/\b(whale|humpback|total)\b/i)?.[1].toLowerCase();
      if(!key)continue;
      const nums=cells.slice(1).map(x=>x.replace(/,/g,'').replace(/−/g,'-').trim()).filter(x=>/^[+-]?\d+(?:\.\d+)?$/.test(x)).map(Number);
      if(nums.length>=7)rows[key]=nums.slice(0,7);
    }
    if(!rows.whale||!rows.humpback||!rows.total)throw Error('Incomplete whale report');
    const [btc,yesterday,day,week,month,quarter,year]=rows.whale.map((v,i)=>v+rows.humpback[i]);
    const supply=rows.total[0];
    if(!(btc>0&&btc<=supply&&supply<=21000000)||Math.abs(btc-yesterday-day)>2)throw Error('Invalid whale totals');
    const delta_btc={day,week,month,year},baseline_btc={},changes={};
    for(const k of PERIODS){const b=btc-delta_btc[k];if(!(b>0&&b<=21000000))throw Error('Invalid baseline');baseline_btc[k]=b;changes[k]=pct(btc,b);}
    return {btc,count:null,share:Math.round(btc/supply*10000)/100,threshold:1000,source:'Newhedge',url,fetched_at:new Date().toISOString(),data_time:null,changes,baseline_btc,delta_btc,change_basis:'provider_period',baselines:{},baseline_method:{},collection_method:'公開報表；來源快照時刻未確認'};
  }
  async function refreshNews(){
    // Keep history selections and detail navigation stable. Only switch the
    // latest report on the home view when a genuinely new report is published.
    const next=await read('index.json');
    if(!Array.isArray(next)||!next.length)return;
    next.sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at));
    const complete=next.filter(x=>x.count===10);
    const ordered=complete.length?[...complete,...next.filter(x=>x.count!==10)]:next;
    const oldPath=list[Number($('report').value)]?.path;
    const showingLatest=!oldPath||oldPath===list[0]?.path;
    const detail=location.hash.startsWith('#event-');
    const target=showingLatest&&!detail?ordered[0]?.path:oldPath;
    const idx=Math.max(0,ordered.findIndex(x=>x.path===target));
    const path=ordered[idx]?.path;
    const changed=JSON.stringify(ordered)!==JSON.stringify(list);
    if(changed){
      list=ordered;$('report').replaceChildren();
      list.forEach((x,i)=>{const o=make('option',fmt(x.updated_at)+(x.count!==10?'（歷史未滿十則）':''));o.value=i;$('report').append(o);});
      $('report').value=String(idx);
    }
    if(!current||path!==oldPath)await select();
  }
  async function refresh(){
    if(busy)return;busy=true;
    try{
      const results=await Promise.allSettled([read('market.json'),directMarket(),directWhale(),refreshNews()]);
      const snapshot=results[0].status==='fulfilled'?results[0].value:lastSnapshot;
      if(snapshot)lastSnapshot=snapshot;
      if(results[1].status==='fulfilled')previousMarket=results[1].value;
      if(results[2].status==='fulfilled')previousWhale=results[2].value;
      const market=[snapshot?.market,previousMarket].filter(Boolean).sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at))[0];
      const whale=[snapshot?.whale,previousWhale].filter(Boolean).sort((a,b)=>Date.parse(b.fetched_at)-Date.parse(a.fetched_at))[0];
      const errors=[];
      if(!market||results[1].status!=='fulfilled')errors.push('market');
      if(!whale||results[2].status!=='fulfilled'&&snapshot?.errors?.includes('whale'))errors.push('whale');
      if(market||whale)renderMarket({market,whale,errors,attempted_at:new Date().toISOString()},results[1].status==='fulfilled');
      else $('marketStatus').textContent='行情尚未取得，30秒後重新檢查。';
      if(results[2].status!=='fulfilled')$('marketStatus').textContent+='｜巨鯨使用伺服器最近成功報表';
      if(results[3].status!=='fulfilled')$('marketStatus').textContent+='｜新聞索引讀取失敗，保留原報告';
    }finally{busy=false;}
  }
  refresh();setInterval(refresh,HALFMIN);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
})();
