import datetime as dt, json, math, pathlib, re, statistics, urllib.request, urllib.parse
from html.parser import HTMLParser
from zoneinfo import ZoneInfo
ROOT=pathlib.Path(__file__).parent
FILE=ROOT/'site/data/market.json'
TZ=ZoneInfo('Asia/Taipei')
def fetch(url):
    req=urllib.request.Request(url,headers={'User-Agent':'Mozilla/5.0 BTC Intelligence','Accept':'*/*'})
    with urllib.request.urlopen(req,timeout=20) as r:return r.read(5000000)
def okx(path,**params):
    for host in ('https://www.okx.com','https://app.okx.com'):
        try:
            r=json.loads(fetch(host+'/api/v5/market/'+path+'?'+urllib.parse.urlencode(params)))
            if r['code']=='0' and r['data']:return r['data']
        except Exception as e:print('OKX endpoint:',type(e).__name__)
    raise RuntimeError('OKX unavailable')
def candles(bar,n):
    rows=okx('history-candles',instId='BTC-USDT',bar=bar,limit=min(n,300))
    while len(rows)<n:
        more=okx('history-candles',instId='BTC-USDT',bar=bar,limit=min(n-len(rows),300),after=min(int(x[0]) for x in rows))
        new=[x for x in more if int(x[0])<min(int(y[0]) for y in rows)]
        if not new:break
        rows+=new
    return sorted({int(x[0]):{'t':int(x[0]),'o':float(x[1]),'c':float(x[4]),'closed':x[8]=='1'} for x in rows}.values(),key=lambda x:x['t'])
def pct(p,b):return round((p/b-1)*100,2) if p>0 and b>0 else None
def at_open(rows,target,tolerance=0):
    t=int(target.timestamp()*1000)
    eligible=[r for r in rows if 0<=t-r['t']<=tolerance]
    return eligible[-1]['o'] if eligible else None
def signal(price,rows,target,window,tolerance):
    base=at_open(rows,target,tolerance)
    closed=[r['c'] for r in rows if r['closed']]
    if base is None or len(closed)<window:return {'direction':'資料不足','momentum':None,'ma_gap':None,'ma':window}
    m=pct(price,base);gap=pct(price,statistics.mean(closed[-window:]))
    direction='偏多' if m>0 and gap>0 else '偏空' if m<0 and gap<0 else '中性'
    return dict(direction=direction,momentum=m,ma_gap=gap,ma=window)
def prices():
    tick=okx('ticker',instId='BTC-USDT')[0];p=float(tick['last']);now=dt.datetime.fromtimestamp(int(tick['ts'])/1000,TZ)
    if not math.isfinite(p) or p<=0 or abs((dt.datetime.now(TZ)-now).total_seconds())>1800:raise ValueError('Invalid or stale ticker')
    day=now.replace(hour=0,minute=0,second=0,microsecond=0);week=day-dt.timedelta(days=day.weekday());month=day.replace(day=1);year=day.replace(month=1,day=1)
    daily=candles('1D',380);five=candles('5m',300)
    changes={};base_prices={};delta_prices={}
    for key,target in [('day',day),('week',week),('month',month),('year',year)]:
        b=at_open(daily,target)
        if b is None and key=='day':
            # history may omit the current candle; fetch current bar explicitly.
            current=okx('candles',instId='BTC-USDT',bar='1D',limit=5)
            b=next((float(x[1]) for x in current if int(x[0])==int(target.timestamp()*1000)),None)
        changes[key]=pct(p,b) if b else None
        base_prices[key]=b if b else None
        delta_prices[key]=round(p-b,8) if b else None
    signals={
        '1H':signal(p,five,now-dt.timedelta(hours=1),12,300000),
        '1D':signal(p,five,now-dt.timedelta(days=1),288,300000),
        '1M':signal(p,daily,day-dt.timedelta(days=30),30,0),
        '1Y':signal(p,daily,day-dt.timedelta(days=365),200,0)}
    return dict(price=p,price_history=[dict(t=r['t']+300000,price=r['c']) for r in five if r['closed'] and int(now.timestamp()*1000)-86400000<=r['t']+300000<=int(now.timestamp()*1000)],updated_at=now.isoformat(),symbol='BTC/USDT 現貨',source='OKX',changes=changes,base_prices=base_prices,delta_prices=delta_prices,signals=signals)
class Tables(HTMLParser):
    def __init__(self):super().__init__(convert_charrefs=True);self.rows=[];self.row=None;self.cell=None
    def handle_starttag(self,tag,attrs):
        if tag=='tr':self.row=[]
        if tag in ('td','th') and self.row is not None:self.cell=[]
    def handle_data(self,data):
        if self.cell is not None:self.cell.append(data)
    def handle_endtag(self,tag):
        if tag in ('td','th') and self.cell is not None and self.row is not None:
            self.row.append(' '.join(''.join(self.cell).split()));self.cell=None
        if tag=='tr' and self.row is not None:self.rows.append(self.row);self.row=None
def whale():
    url='https://bitinfocharts.com/top-100-richest-bitcoin-addresses.html'
    for url in (url,'https://chainquery.com/reports/distribution'):
        try:
            parser=Tables();parser.feed(fetch(url).decode('utf-8',errors='replace'))
            buckets={}
            for row in parser.rows:
                if len(row)<6:continue
                match=re.fullmatch(r'[\[(]?\s*([\d,]+)\s*[-–—]\s*([\d,]+)\s*[\])]?',row[0])
                if not match:continue
                lo,hi=[int(x.replace(',','')) for x in match.groups()]
                if lo not in (1000,10000,100000,1000000):continue
                if hi!=lo*10:continue
                count=int(row[1].replace(',','').strip())
                value=re.fullmatch(r'([\d,.]+)\s*BTC',row[3],re.I)
                if not value:continue
                btc=float(value.group(1).replace(',',''))
                if not count*lo<=btc<=count*hi:raise ValueError('Invalid bucket')
                share=re.search(r'([\d.]+)%',row[5])
                if not share:continue
                buckets[lo]=dict(count=count,btc=btc,share=float(share.group(1)))
            if not {1000,10000,100000}.issubset(buckets):raise ValueError('Incomplete distribution')
            return dict(btc=sum(x['btc'] for x in buckets.values()),count=sum(x['count'] for x in buckets.values()),share=round(sum(x['share'] for x in buckets.values()),2),threshold=1000,source='BitInfoCharts' if 'bitinfocharts' in url else 'ChainQuery',url=url,fetched_at=dt.datetime.now(TZ).isoformat(),data_time=None)
        except Exception as e:print('Whale source unavailable:',type(e).__name__,str(e))
    raise RuntimeError('Whale distribution unavailable')

HISTORY_URL='https://bitinfocharts.com/bitcoin-distribution-history.html'
class HistoryTables(Tables):
    def __init__(self):
        super().__init__();self.date=None;self.dated=[];self.skip=0
    def handle_starttag(self,tag,attrs):
        if tag in ('script','style'):self.skip+=1
        super().handle_starttag(tag,attrs)
    def handle_data(self,data):
        if not self.skip:
            m=re.fullmatch(r'\s*(20\d\d-\d\d-\d\d)\s*',data)
            if m:self.date=m.group(1)
        super().handle_data(data)
    def handle_endtag(self,tag):
        if tag=='tr' and self.row is not None:
            if self.date:self.dated.append((self.date,list(self.row)))
        super().handle_endtag(tag)
        if tag in ('script','style') and self.skip:self.skip-=1
def historical_whales():
    parser=HistoryTables()
    try:
        raw=fetch(HISTORY_URL)
    except Exception:
        raw=fetch('https://www.bitinfocharts.com/bitcoin-distribution-history.html')
    parser.feed(raw.decode('utf-8',errors='replace'))
    grouped={}
    for date,row in parser.dated:
        if len(row)<6:continue
        try:
            match=re.fullmatch(r'[\[(]?\s*([\d,]+)\s*[-–—]\s*([\d,]+)\s*[\])]?',row[0])
            if not match:continue
            lo,hi=[int(x.replace(',','')) for x in match.groups()]
            if lo not in (1000,10000,100000,1000000) or hi!=lo*10:continue
            count=int(row[1].replace(',','').strip())
            value=re.fullmatch(r'([\d,.]+)\s*BTC',row[3],re.I)
            share=re.search(r'([\d.]+)%',row[5])
            if not value or not share:continue
            btc=float(value.group(1).replace(',',''))
            if not count*lo<=btc<=count*hi:continue
            grouped.setdefault(date,{})[lo]=(btc,count,float(share.group(1)))
        except (ValueError,TypeError):continue
    out=[]
    for date,buckets in grouped.items():
        if not {1000,10000,100000}.issubset(buckets):continue
        out.append(dict(date=date,btc=sum(x[0] for x in buckets.values()),count=sum(x[1] for x in buckets.values()),share=round(sum(x[2] for x in buckets.values()),2),source='BitInfoCharts',threshold=1000,url=HISTORY_URL))
    if not out:raise ValueError('No dated complete distribution tables')
    return sorted(out,key=lambda x:x['date'])
def whale_history(old,current,dated):
    archive=list(old.get('whale_history',[]))
    def add(w):
        if not w or not w.get('fetched_at') or not w.get('btc'):return
        row={k:w[k] for k in ('fetched_at','btc','source','threshold')}
        if w.get('data_time'):row['data_time']=w['data_time']
        if not any(x['fetched_at']==row['fetched_at'] and x['source']==row['source'] for x in archive):archive.append(row)
    add(old.get('whale'));add(current)
    archive.sort(key=lambda x:x['fetched_at'])
    if not current:return archive
    now=dt.datetime.fromisoformat(current['fetched_at']).astimezone(TZ)
    # Dated provider snapshots have no intraday timestamp. Compare to the
    # previous calendar date for each period, and label exact baseline date.
    day=dt.date.fromisoformat(current['data_time']) if current.get('data_time') else now.date()
    starts={'day':day,'week':day-dt.timedelta(days=day.weekday()),'month':day.replace(day=1),'year':day.replace(month=1,day=1)}
    tolerances={'day':1,'week':3,'month':3,'year':7}
    current['changes']={};current['baselines']={};current['baseline_btc']={};current['baseline_method']={}
    for k,start in starts.items():
        target=start-dt.timedelta(days=1)
        # Never mix providers. A dated snapshot is preferred over an undated
        # observation; permit an earlier date only within the stated tolerance.
        options=[x for x in dated if x['source']==current['source'] and x['threshold']==current['threshold'] and 0<=(target-dt.date.fromisoformat(x['date'])).days<=tolerances[k]]
        base=max(options,key=lambda x:x['date']) if options else None
        if base:
            current['changes'][k]=pct(current['btc'],base['btc'])
            current['baselines'][k]=base['date']
            current['baseline_btc'][k]=base['btc']
            current['baseline_method'][k]='歷史日快照'
            continue
        start_time=dt.datetime.combine(start,dt.time.min,TZ)
        eligible=[x for x in archive if x['source']==current['source'] and x['threshold']==current['threshold'] and not x.get('data_time') and dt.timedelta(0)<=start_time-dt.datetime.fromisoformat(x['fetched_at'])<=dt.timedelta(hours=12)]
        obs=max(eligible,key=lambda x:x['fetched_at']) if eligible and not current.get('data_time') else None
        current['changes'][k]=pct(current['btc'],obs['btc']) if obs else None
        current['baselines'][k]=obs['fetched_at'] if obs else None
        current['baseline_btc'][k]=obs['btc'] if obs else None
        current['baseline_method'][k]='站內擷取值' if obs else None
    return [x for x in archive if dt.datetime.fromisoformat(x['fetched_at'])>=now-dt.timedelta(days=400)]

BGE_COINS='https://charts.bgeometrics.com/reports/bitcoin_distribution_coins_tables.html'
BGE_ADDR='https://charts.bgeometrics.com/reports/bitcoin_distribution_addr.html'
def bge_table(url):
    raw=fetch(url).decode('utf-8',errors='replace')
    parser=Tables();parser.feed(raw)
    plain=re.sub(r'<[^>]+>',' ',raw)
    match=re.search(r'\b(\d{1,2})\s+(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(20\d\d)\b',plain,re.I)
    if not match:raise ValueError('BGeometrics missing report date')
    date=dt.datetime.strptime(match[1]+' '+match[2][:3]+' '+match[3],'%d %b %Y').date()
    def num(s):
        s=s.replace(',','').replace('−','-').replace('\u00a0','').strip()
        if not re.fullmatch(r'[+-]?\d+(?:\.\d+)?',s):raise ValueError('Invalid report number')
        return float(s)
    rows={}
    for row in parser.rows:
        if not row:continue
        m=re.search(r'\b(whale|humpback|total)\b',row[0],re.I)
        if not m:continue
        key=m[1].lower()
        # Accept category/description as separate cells or a single merged cell.
        vals=[]
        for cell in row[1:]:
            try:vals.append(num(cell))
            except ValueError:continue
        if key=='total' and vals:rows[key]=vals
        elif len(vals)>=7:rows[key]=vals[:7]
        else:print('Unparsed BGeometrics row:',row[:12])
    print('BGeometrics parsed categories:',list(rows))
    if not {'whale','humpback','total'}.issubset(rows):raise ValueError('Incomplete distribution table')
    return date,rows
def bge_whale():
    date,rows=bge_table(BGE_COINS)
    today=dt.datetime.now(TZ).date()
    if not 0<=(today-date).days<=3:raise ValueError('Stale or future BGeometrics report: '+str(date))
    combined=[a+b for a,b in zip(rows['whale'],rows['humpback'])]
    total,yesterday,delta_day,delta_week,delta_month,delta_3m,delta_year=combined
    supply=rows['total'][0]
    if not 0<total<=supply or abs(total-yesterday-delta_day)>2:raise ValueError('BGeometrics totals inconsistent')
    changes={};baselines={};base_btc={};methods={};deltas={}
    for key,delta,period in [('day',delta_day,'日'),('week',delta_week,'週'),('month',delta_month,'月'),('year',delta_year,'年')]:
        base=total-delta
        if not 0<base<=21000000:raise ValueError('Invalid historical base')
        changes[key]=pct(total,base);base_btc[key]=base;deltas[key]=delta
        baselines[key]=None;methods[key]='來源'+period+'變動'
    count=None
    try:
        adate,arows=bge_table(BGE_ADDR)
        if adate==date:count=int(arows['whale'][0]+arows['humpback'][0])
    except Exception as e:print('BGeometrics address count unavailable:',str(e))
    return dict(btc=total,count=count,share=round(total/supply*100,2),threshold=1000,source='BGeometrics',url=BGE_COINS,fetched_at=dt.datetime.now(TZ).isoformat(),data_time=date.isoformat(),changes=changes,baselines=baselines,baseline_btc=base_btc,baseline_method=methods,delta_btc=deltas,change_basis='provider_period')


NEWHEDGE='https://newhedge.io/bitcoin/coin-distribution'
def newhedge_whale():
    raw=fetch(NEWHEDGE).decode('utf-8',errors='replace')
    parser=Tables();parser.feed(raw)
    rows={}
    for row in parser.rows:
        if not row:continue
        match=re.search(r'\b(whale|humpback|total)\b',row[0],re.I)
        if not match:continue
        key=match[1].lower()
        nums=[]
        for cell in row[1:]:
            s=cell.replace(',','').replace('−','-').strip()
            if re.fullmatch(r'[+-]?\d+(?:\.\d+)?',s):nums.append(float(s))
        if len(nums)>=7:rows[key]=nums[:7]
    if not {'whale','humpback','total'}.issubset(rows):raise ValueError('Incomplete Newhedge HTML table')
    total,yesterday,day,week,month,quarter,year=[a+b for a,b in zip(rows['whale'],rows['humpback'])]
    supply=rows['total'][0]
    if not 0<total<=supply<=21000000 or abs(total-yesterday-day)>2:raise ValueError('Invalid Newhedge totals')
    deltas=dict(day=day,week=week,month=month,year=year)
    base={k:total-v for k,v in deltas.items()}
    if any(not 0<v<=21000000 for v in base.values()):raise ValueError('Invalid Newhedge base')
    return dict(btc=total,count=None,share=round(total/supply*100,2),threshold=1000,source='Newhedge',url=NEWHEDGE,fetched_at=dt.datetime.now(TZ).isoformat(),data_time=None,changes={k:pct(total,v) for k,v in base.items()},baselines={k:None for k in base},baseline_btc=base,baseline_method=dict(day='來源1日變動',week='來源1週變動',month='來源1月變動',year='來源1年變動'),delta_btc=deltas,change_basis='provider_period',collection_method='公開網頁表格；原始快照時刻未確認')
def public_whale():
    for fn in (bge_whale,newhedge_whale):
        try:return fn()
        except Exception as e:print(fn.__name__,type(e).__name__,str(e))
    raise RuntimeError('Public whale HTML sources unavailable')

def run():
    old=json.loads(FILE.read_text()) if FILE.exists() else {}
    result=dict(old);errors=[]
    for key,fn in [('market',prices),('whale',public_whale)]:
        try:result[key]=fn()
        except Exception as e:errors.append(key);print(key,type(e).__name__,str(e))
    # Keep the last same-provider complete report if a refresh fails.
    if 'whale' in errors and not result.get('whale'):
        try:result['whale']=whale()
        except Exception:pass
    if result.get('whale',{}).get('change_basis')!='provider_period':
        result['whale_history']=whale_history(old,result.get('whale'),old.get('whale_daily_history',[]))
    result['attempted_at']=dt.datetime.now(TZ).isoformat();result['errors']=errors
    FILE.parent.mkdir(parents=True,exist_ok=True)
    FILE.write_text(json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False),encoding='utf-8')
if __name__=='__main__':run()
