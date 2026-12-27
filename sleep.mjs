const minute=60000;
const day=1440*minute;
function median(values) {
  const sorted=[...values].sort((a,b)=>a-b);
  const mid=Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2;
}
export function predict(profile, items, now=Date.now()) {
  if (!profile) return null;
  const age=Math.max(0,(now-new Date(profile.birth+'T12:00:00').getTime())/(30.44*day));
  const baseline=age<2?55:age<4?85:age<6?120:age<9?155:age<12?190:age<16?220:280;
  const recent=items.filter(s=>s.kind==='sleep' && s.start>=now-21*day).sort((a,b)=>a.start-b.start);
  const active=items.find(s=>s.kind==='sleep' && s.end===null);
  const wakes=items.flatMap(s=>s.kind==='wake'?[s.time]:s.kind==='sleep'&&s.end?[s.end]:[]).sort((a,b)=>a-b);
  const anchor=wakes.at(-1);
  if (!active && !anchor) return null;
  const [hours,minutes]=profile.bedtime.split(':').map(Number);
  const bedtime=new Date(anchor||now);
  bedtime.setHours(hours,minutes,0,0);
  const next=anchor+baseline*minute;
  const anchorHour=new Date(anchor).getHours();
  const earlyMorning=anchorHour<5;
  const type=active?.type || (earlyMorning || next>=bedtime.getTime()-30*minute?'night':'nap');
  const gaps=recent.filter(s=>s.type===type).map(s=>{
    const wake=wakes.findLast(w=>w<=s.start);
    return (s.start-wake)/minute;
  }).filter(n=>n>=20 && n<=420);
  const durations=recent.filter(s=>s.type===type && s.end && s.id!==active?.id)
    .map(s=>(s.end-s.start)/minute).filter(n=>type==='nap'?n>=10 && n<=240:n>=20 && n<=840);
  const samples=active?durations:gaps;
  const prior=active?(type==='nap'?50:null):baseline;
  if (prior===null && !samples.length) return {type,target:null,samples:0};
  const weight=Math.min(samples.length/7,1);
  const estimate=prior===null?median(samples):samples.length?prior*(1-weight)+median(samples)*weight:prior;
  const spread=samples.length>=3 ? Math.max(12,Math.min(90,median(samples.map(n=>Math.abs(n-estimate)))*1.5)) : 20;
  const target=active ? active.start+estimate*minute : earlyMorning ? anchor+20*minute : type==='night' ? Math.max(anchor+20*minute, bedtime.getTime()) : anchor+estimate*minute;
  return {type,target,low:target-spread*minute,high:target+spread*minute,samples:samples.length};
}
