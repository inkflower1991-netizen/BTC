/* Public read-only data; no API keys or trading actions. */
(() => {
  const PERIODS=['day','week','month','year'], SIGNALS=['1H','1D','1M','1Y'];
  const HALFMIN=30000, DAY=86400000, HOUR=3600000, FIVE=300000;
  let previousMarket=null, previousWhale=null;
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
    return {price:p,price_history:five.filter(r=>r.closed&&r.t+FIVE<=now&&r.t+FIVE>=now-DAY).map(r=>({t:r.t+FIVE,price:r.c})),updated_at:new Date(now).toISOString(),symbol:'BTC/USDT 現貨',source:'OKX',changes,base_prices,delta_prices,signals:{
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
  let savedReports=[],archiveReport=null,archivePath=null,liveItems=[],liveFingerprint='';
  function zh(text){
    if(typeof text!=='string')return '';
    if(!window.OpenCC?.Converter)throw Error('Traditional Chinese converter unavailable');
    zh.convert ||= window.OpenCC.Converter({from:'cn',to:'tw'});
    return zh.convert(text.trim());
  }
  function eqnItem(s){
    if(!s||typeof s.zh!=='string'||!s.zh.trim())return null;
    const time=Date.parse(s.time);
    if(!Number.isFinite(time)||time>Date.now()+600000||Date.now()-time>72*HOUR)return null;
    const lines=s.zh.trim().split(/\r?\n/).filter(Boolean);
    const title=zh(lines[0]).slice(0,180);
    if(!title)return null;
    const sourceUrl=[s.source_url,s.url].find(x=>typeof x==='string'&&/^https:\/\//i.test(x));
    if(!sourceUrl)return null;
    const summary=zh(lines.slice(1).join('\n')).slice(0,700)||'公開快訊目前僅提供標題；請參閱來源原文。';
    return {title,event_time:'未確認（下列為快訊發布時間）',summary,impact:'本站尚未完成分析，暫不判斷市場方向。',direction:'未確定',stars:0,horizon:'待確認',confidence:'即時公開快訊｜尚未經本站查證',sources:[{source:String(s.source||'Equation News'),title_zh:title,url:sourceUrl,published:new Date(time).toISOString()}]};
  }
  async function getLiveItems(){
    const res=await get('https://api.eqn.news/public/v1/news?channel=main&coin=BTC&limit=30');
    const body=await res.json();
    if(!Array.isArray(body.items))throw Error('Invalid news response');
    return body.items.map(eqnItem).filter(Boolean);
  }
  const normalizeTitle=s=>String(s||'').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'');
  function combineNews(){
    const candidates=[...(liveItems||[]),...(archiveReport?.items||[])].sort((a,b)=>(Date.parse(publishedDate(b))||0)-(Date.parse(publishedDate(a))||0));
    const items=[],urls=new Set(),titles=new Set();
    for(const x of candidates){
      const keys=(x.sources||[]).map(s=>s.url).filter(Boolean),title=normalizeTitle(x.title);
      if(!title||titles.has(title)||keys.some(k=>urls.has(k)))continue;
      items.push(x);titles.add(title);keys.forEach(k=>urls.add(k));
      if(items.length===10)break;
    }
    return items;
  }
  function publishNews(){
    const items=combineNews();
    if(!items.length)return;
    const fp=JSON.stringify(items);
    if(fp!==liveFingerprint){
      liveFingerprint=fp;
      liveReport={updated_at:new Date().toISOString(),source_count:liveItems.length+(archiveReport?.source_count||0),items,method:'即時公開快訊＋最近AI報告；依發布時間排列，未分析快訊標示待評估。'};
    }
    const next=[{path:'__live__',updated_at:liveReport.updated_at,count:liveReport.items.length},...savedReports];
    if(JSON.stringify(next)!==JSON.stringify(list)){
      list=next;$('report').replaceChildren();
      list.forEach((x,i)=>{const o=make('option',x.path==='__live__'?'即時新聞（30秒）':fmt(x.updated_at));o.value=i;$('report').append(o);});
    }
    $('report').value='0';
    // Freeze the article being read, not the incoming data. Back returns to latest.
    if(!current||(!location.hash.startsWith('#event-')&&current!==liveReport)){
      current=liveReport;draw();
    }
  }
  async function refreshArchive(){
    const next=await read('index.json');
    if(!Array.isArray(next))throw Error('Invalid archive');
    savedReports=next.sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at));
    const preferred=savedReports.find(x=>x.count===10)||savedReports[0];
    if(preferred&&archivePath!==preferred.path){
      archiveReport=await read(preferred.path);archivePath=preferred.path;
    }
    publishNews();
  }
  async function refreshFeed(){liveItems=await getLiveItems();publishNews();}
  // Independently publish each source as soon as its response arrives.
  // A failed or slow request must never delay another panel or the next cycle.
  const active=new Set(),state={snapshot:'pending',market:'pending',whale:'pending',archive:'pending',feed:'pending'};
  let checkedAt=null,scheduledAt=null;
  function paintLatest(){
    const snapshot=lastSnapshot;
    const market=[snapshot?.market,previousMarket].filter(Boolean).sort((a,b)=>Date.parse(b.updated_at)-Date.parse(a.updated_at))[0];
    const whale=[snapshot?.whale,previousWhale].filter(Boolean).sort((a,b)=>Date.parse(b.fetched_at)-Date.parse(a.fetched_at))[0];
    const errors=[];
    if(!market||state.market==='error')errors.push('market');
    if(!whale||state.whale==='error'&&snapshot?.errors?.includes('whale'))errors.push('whale');
    if(market||whale)renderMarket({market,whale,errors,attempted_at:checkedAt,scheduled_at:scheduledAt},market===previousMarket&&!!market);
    else $('marketStatus').textContent='行情讀取中…';
    if(state.whale==='error'&&whale)$('marketStatus').textContent+='｜巨鯨使用最近成功報表';
    if(state.feed==='error')$('marketStatus').textContent+='｜即時新聞來源暫不可用，保留最近有效報告';
  }
  function lane(name,fn,onValue=()=>{}){
    if(active.has(name))return;
    active.add(name);state[name]='pending';
    Promise.resolve().then(fn).then(value=>{
      onValue(value);state[name]='ok';paintLatest();
    }).catch(error=>{
      state[name]='error';paintLatest();
      console.warn('BTC refresh '+name,error);
    }).finally(()=>active.delete(name));
  }
  function refresh(slot=null){
    checkedAt=new Date().toISOString();
    scheduledAt=slot===null?null:new Date(slot).toISOString();
    lane('snapshot',()=>read('market.json'),d=>{lastSnapshot=d;});
    lane('market',directMarket,m=>{previousMarket=m;});
    lane('whale',directWhale,w=>{previousWhale=w;});
    lane('archive',refreshArchive);
    lane('feed',refreshFeed);
  }
  // Align to absolute half-minute boundaries, never to page-open time.
  let timer=null,lastSlot=null;
  function schedule(){
    clearTimeout(timer);
    const next=(Math.floor(Date.now()/HALFMIN)+1)*HALFMIN;
    timer=setTimeout(()=>{
      const slot=Math.floor(Date.now()/HALFMIN)*HALFMIN;
      schedule();
      if(slot!==lastSlot){lastSlot=slot;void refresh(slot);}
    },Math.max(0,next-Date.now()));
  }
  void refresh();schedule();
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden){schedule();void refresh();}
  });
  window.addEventListener('online',()=>{void refresh();schedule();});
})();
