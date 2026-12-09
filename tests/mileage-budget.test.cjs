const assert=require('node:assert/strict');
const km=require('../mileage-budget.js');
const at=value=>Date.parse(value+'T12:00:00-03:00');
const now=at('2026-11-24');
const vehicle={prefix:'ITG-101',active:true,kmBudget:{limit:1000,initial:10000,start:'2026-11-01',end:'2026-11-30'}};
const reading=(id,day,value,extra={})=>({id,prefix:'ITG-101',inspected:new Date(at(day)).toISOString(),km:value,...extra});
const rows=[reading('a','2026-11-01','10050'),reading('b','2026-11-10','10150'),reading('c','2026-11-24','10200')];
let result=km.summarize(vehicle,rows,now);
assert.equal(result.used,200);assert.equal(result.remaining,800);assert.equal(result.label,'Disponível');
assert.equal(km.summarize(vehicle,[...rows].reverse(),now).remaining,800,'chronology independent of offline arrival');
assert.equal(km.summarize(vehicle,[...rows,rows[1],rows[2]],now).remaining,800,'retries never charge twice');
assert.equal(km.summarize(vehicle,[...rows,reading('prior','2026-11-24','10200',{prior:'deferred'})],now).remaining,800,'same odometer is not a second debit');
assert.equal(km.summarize(vehicle,[...rows,reading('solo','2026-11-24','10230',{solo:true,mode:'absent'})],now).remaining,770,'signed solo checklists count as actual readings');
assert.equal(km.summarize(vehicle,[reading('old','2026-10-31',80000),...rows,reading('future','2026-12-01',20000)],at('2026-12-02')).remaining,800,'configured date limits include only selected period');
const midnight={id:'boundary',prefix:'ITG-101',at:Date.parse('2026-12-01T01:00:00Z'),km:10300};
assert.equal(km.summarize(vehicle,[...rows,midnight],at('2026-12-02')).remaining,700,'end date inclusive in Brasilia, not UTC');
assert.equal(km.summarize(vehicle,[...rows,reading('future','2026-11-25',10800)],now).remaining,800,'future clock readings are not charged early');
result=km.summarize(vehicle,[...rows,reading('bad','2026-11-24',10050)],now);assert.equal(result.status,'review');assert.equal(result.remaining,null);
assert.equal(km.summarize(vehicle,[reading('bad','2026-11-01','')],now).remaining,null,'blank never becomes zero');
assert.equal(km.summarize(vehicle,[reading('bad','2026-11-01',9999)],now).status,'review','first reading below configured baseline is rejected');
assert.equal(km.summarize(vehicle,[reading('over','2026-11-24',11200)],now).remaining,-200,'overrun is visible');
assert.equal(km.summarize(vehicle,[reading('low','2026-11-24',10950)],now).status,'low');
assert.equal(km.summarize(vehicle,[reading('zero','2026-11-24',11000)],now).status,'exhausted');
assert.equal(km.summarize(vehicle,[],now).status,'awaiting');assert.equal(km.summarize(vehicle,[],now).remaining,null);
assert.equal(km.summarize({prefix:'ITG-101'},rows,now).status,'unconfigured');
assert.equal(km.summarize({...vehicle,kmBudget:{...vehicle.kmBudget,start:'2026-12-01',end:''}},rows,now).status,'future');
assert.equal(km.summarize({...vehicle,kmBudget:{...vehicle.kmBudget,start:'2026-02-30'}},rows,now).status,'invalid');
assert.equal(km.summarize({...vehicle,kmBudget:{...vehicle.kmBudget,limit:true}},rows,now).status,'invalid');
assert.equal(km.summarize(vehicle,[...rows,reading('b','2026-11-10',11000)],now).status,'review','conflicting duplicate IDs are not silently accepted');
assert.equal(km.summarize(vehicle,[...rows,{id:'deferred',prefix:'ITG-101',at:now,mode:'deferred',km:''}],now).remaining,800);
assert.equal(km.fleet([vehicle,{...vehicle,prefix:'ITG-121',active:false}],rows,now).length,1);
const original=JSON.stringify(rows);km.summarize(vehicle,rows,now);assert.equal(JSON.stringify(rows),original);
console.log('PASS: exact odometer differences, idempotent resends, offline ordering, solo/completed checklists, Brasilia period boundaries, future dates, invalid/decreasing readings, overruns and missing configuration.');

const daily=km.dailyAllowance(km.summarize(vehicle,rows,now),now);
assert.deepEqual(daily,{days:7,daily:114.28});
assert.deepEqual(km.dailyAllowance(km.summarize(vehicle,rows,now),at('2026-11-30')),{days:1,daily:800});
assert.equal(km.dailyAllowance(km.summarize(vehicle,rows,now),at('2026-12-01')).daily,null);
assert.equal(km.dailyAllowance(km.summarize({...vehicle,kmBudget:{...vehicle.kmBudget,end:''}},rows,now),now).daily,null);
assert.equal(km.dailyAllowance(km.summarize(vehicle,[],now),now).daily,null);
assert.equal(km.dailyAllowance(km.summarize(vehicle,[reading('over','2026-11-24',11200)],now),now).daily,0);
assert.equal(km.dailyAllowance(km.summarize(vehicle,rows,now),Date.parse('2026-11-25T01:00:00Z')).days,7);
console.log('PASS: daily allowance, inclusive Brasilia dates, conservative rounding, no end date, expired and exceeded balances.');

const swapped={...vehicle,odometerChanges:[
  {at:at('2026-11-15'),exitKm:10200,entryKm:4000},
  {at:at('2026-11-23'),exitKm:4100,entryKm:80000}
]};
const afterSwap=[...rows.slice(0,2),reading('new','2026-11-18',4050),reading('third','2026-11-24',80100)];
assert.equal(km.summarize(swapped,afterSwap,now).used,400);
assert.equal(km.summarize(swapped,afterSwap,now).remaining,600);
assert.equal(km.summarize(swapped,afterSwap,at('2026-11-23')).remaining,700);
assert.equal(km.replacementAt(swapped,at('2026-11-14')),undefined);
assert.equal(km.replacementAt(swapped,at('2026-11-23')).entryKm,80000);
assert.equal(km.summarize(swapped,[...afterSwap,reading('lower','2026-11-20',3999)],now).status,'review');
