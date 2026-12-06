const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const code=fs.readFileSync('site/live.js','utf8');
let clock=Date.parse('2026-12-06T00:56:10Z'),price=42000,headline='BTC 第一則新聞',timer,delay,draws=[],renders=[],report={value:'0',replaceChildren(){},append(){}},status={textContent:''};
const RealDate=Date;
class FakeDate extends RealDate{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}}
const context={
  Date:FakeDate,URLSearchParams,AbortSignal,console:{warn(){}},
  window:{OpenCC:{Converter:()=>x=>x},addEventListener(){}},
  document:{hidden:false,addEventListener(){}},location:{hash:''},
  setTimeout(fn,ms){timer=fn;delay=ms;return 1;},clearTimeout(){},
  fetch:async url=>{
    if(url.includes('api.eqn.news'))return {ok:true,json:async()=>({items:[{zh:headline,time:new RealDate(clock).toISOString(),source:'test',url:'https://example.com/'+encodeURIComponent(headline)}]})};
    // Market and whale direct sources are deliberately stalled.
    return new Promise(()=>{});
  },
  read:async path=>path==='market.json'?{market:{price,updated_at:new RealDate(clock).toISOString()},errors:[]}:[],
  make:()=>({}),$:id=>id==='report'?report:status,fmt:x=>x,
  publishedDate:x=>x.sources[0].published,
  current:null,list:[],liveReport:null,lastSnapshot:null,
  draw(){draws.push(context.current.items[0].title);},
  renderMarket(d){renders.push(d.market?.price);}
};
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
(async()=>{
  vm.createContext(context);vm.runInContext(code,context);await settle();
  assert.equal(delay,20000,'first timer aligns to :30');
  assert.equal(renders.at(-1),42000,'initial snapshot renders without waiting for slow sources');
  assert.equal(draws.at(-1),'BTC 第一則新聞','news renders independently');
  clock+=20000;price=42123;headline='BTC 第二則新聞';timer();await settle();
  assert.equal(delay,30000,'next timer aligns to :00');
  assert.equal(renders.at(-1),42123,'new price displayed in place with other sources still pending');
  assert.equal(draws.at(-1),'BTC 第二則新聞','new headline displayed without manual refresh');
  console.log('PASS: aligned schedule, independent requests, automatic price and news updates');
})().catch(e=>{console.error(e);process.exitCode=1;});
