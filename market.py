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
    changes={}
    for key,target in [('day',day),('week',week),('month',month),('year',year)]:
        b=at_open(daily,target)
        if b is None and key=='day':
            # history may omit the current candle; fetch current bar explicitly.
            current=okx('candles',instId='BTC-USDT',bar='1D',limit=5)
            b=next((float(x[1]) for x in current if int(x[0])==int(target.timestamp()*1000)),None)
        changes[key]=pct(p,b) if b else None
    signals={
        '1H':signal(p,five,now-dt.timedelta(hours=1),12,300000),
        '1D':signal(p,five,now-dt.timedelta(days=1),288,300000),
        '1M':signal(p,daily,day-dt.timedelta(days=30),30,0),
        '1Y':signal(p,daily,day-dt.timedelta(days=365),200,0)}
    return dict(price=p,updated_at=now.isoformat(),symbol='BTC/USDT 現貨',source='OKX',changes=changes,signals=signals)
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

def whale_history(old,current):
    # Same provider and threshold only. Fetch time is observation time, not block time.
    archive=old.get('whale_history',[])
    def add(w):
        if not w or not w.get('fetched_at') or not w.get('btc'):return
        row={k:w[k] for k in ('fetched_at','btc','source','threshold')}
        if not any(x['fetched_at']==row['fetched_at'] and x['source']==row['source'] for x in archive):archive.append(row)
    add(old.get('whale'));add(current)
    archive.sort(key=lambda x:x['fetched_at'])
    if not current:return archive
    now=dt.datetime.fromisoformat(current['fetched_at']).astimezone(TZ)
    day=now.replace(hour=0,minute=0,second=0,microsecond=0)
    starts={'day':day,'week':day-dt.timedelta(days=day.weekday()),'month':day.replace(day=1),'year':day.replace(month=1,day=1)}
    current['changes']={};current['baselines']={}
    for k,start in starts.items():
        eligible=[x for x in archive if x['source']==current['source'] and x['threshold']==current['threshold'] and dt.timedelta(0)<=start-dt.datetime.fromisoformat(x['fetched_at'])<=dt.timedelta(hours=12)]
        base=max(eligible,key=lambda x:x['fetched_at']) if eligible else None
        current['changes'][k]=pct(current['btc'],base['btc']) if base else None
        current['baselines'][k]=base['fetched_at'] if base else None
    return [x for x in archive if dt.datetime.fromisoformat(x['fetched_at'])>=now-dt.timedelta(days=400)]

def run():
    old=json.loads(FILE.read_text()) if FILE.exists() else {}
    result=dict(old);errors=[]
    for key,fn in [('market',prices),('whale',whale)]:
        try:result[key]=fn()
        except Exception as e:errors.append(key);print(key,type(e).__name__,str(e))
    result['whale_history']=whale_history(old,result.get('whale'))
    result['attempted_at']=dt.datetime.now(TZ).isoformat();result['errors']=errors
    FILE.parent.mkdir(parents=True,exist_ok=True)
    FILE.write_text(json.dumps(result,ensure_ascii=False,indent=2,allow_nan=False),encoding='utf-8')
if __name__=='__main__':run()
