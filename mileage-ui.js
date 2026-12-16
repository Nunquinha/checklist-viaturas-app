/* Vehicle limits and the authenticated fleet balance view. */
window.ChecklistMileageUI=(()=>{
  const names=['kmLimit','kmStart','kmEnd','kmInitial'];
  const form=byId('fleet'),enabled=byId('km-budget-enabled'),inputs=Object.fromEntries(names.map(name=>[name,form.elements[name]]));
  const replacing=byId('vehicle-replacement-enabled');
  const replacementInputs=['replacementAt','replacementExit','replacementEntry'].map(name=>form.elements[name]);
  const replacementTitle=byId('vehicle-replacement-title');
  let reserveAction=null;
  function toggleReplacement(){
    byId('vehicle-replacement-fields').hidden=!replacing.checked;
    for(const input of replacementInputs) input.disabled=!(input.required=replacing.checked);
  }
  replacing.onchange=toggleReplacement;
  const number=new Intl.NumberFormat('pt-BR');
  const display=value=>value===null?'—':number.format(value)+' km';
  const day=value=>value?value.split('-').reverse().join('/'):'Sem data final';
  function toggle(){
    byId('km-budget-fields').hidden=!enabled.checked;
    for(const [name,input] of Object.entries(inputs)){input.disabled=!enabled.checked;input.required=enabled.checked&&name!=='kmEnd'}
  }
  function fill(vehicle){
    byId('vehicle-replacement').hidden=!vehicle;
    const activeReserve=vehicle?.odometerChanges?.at(-1)?.kind==='reserve';
    reserveAction=null;
    replacementTitle.textContent='Troca de veículo no mesmo prefixo';
    replacing.closest('label').hidden=!!activeReserve;
    replacing.checked=false;
    for(const input of replacementInputs) input.value='';
    toggleReplacement();
    const lastChange=vehicle?.odometerChanges?.at(-1);
    const last=byId('vehicle-replacement-last');
    last.hidden=!lastChange;
    last.textContent=lastChange ? 'Última troca: '+time(lastChange.at)+' · Entrada '+display(lastChange.entryKm) : '';
    const value=vehicle?.kmBudget;enabled.checked=!!value;
    inputs.kmLimit.value=value?.limit??'';inputs.kmInitial.value=value?.initial??'';
    inputs.kmStart.value=value?.start||'';inputs.kmEnd.value=value?.end||'';toggle();
  }
  function openReserve(vehicle){
    const lastChange=vehicle.odometerChanges?.at(-1);
    const returning=lastChange?.kind==='reserve';
    reserveAction=returning?'return':'reserve';
    replacementTitle.textContent=returning?'Retorno da titular · '+vehicle.prefix:'Entrada da viatura reserva · '+vehicle.prefix;
    replacing.closest('label').hidden=true;
    replacing.checked=true;
    form.elements.plate.value=returning?lastChange.titularPlate||'':'';
    toggleReplacement();
    form.elements.plate.focus();
  }
  function read(){
    if(!enabled.checked)return null;
    const value={limit:inputs.kmLimit.value,initial:inputs.kmInitial.value,start:inputs.kmStart.value,end:inputs.kmEnd.value};
    const checked=ChecklistMileage.config(value);
    return {limit:checked.limit,initial:checked.initial,start:checked.start,end:checked.end};
  }
  function readReplacement(vehicle,plate){
    const changes=vehicle?.odometerChanges;
    if(changes?.at(-1)?.kind==='reserve' && !reserveAction && plate!==(vehicle.plate||''))
      throw Error('Use Retorno da titular para substituir a placa enquanto a reserva estiver em uso.');
    if(!replacing.checked) return changes;
    const [when,exit,entry]=replacementInputs.map(input=>input.value);
    const at=Date.parse(when+'-03:00'), exitKm=ChecklistMileage.whole(exit), entryKm=ChecklistMileage.whole(entry);
    if(!vehicle || !Number.isFinite(at) || at>Date.now() || at<=(changes?.at(-1)?.at??0) || exitKm===null || entryKm===null)
      throw Error('Confira a data da troca e os odômetros de saída e entrada. A troca deve ser posterior à última registrada e já ter ocorrido.');
    const before=latestOdometer(vehicle.prefix,at-1);
    if(before && exitKm<before.km) throw Error('O odômetro de saída deve ser igual ou maior que a última leitura do veículo anterior.');
    const change={at,exitKm,entryKm};
    if(reserveAction){
      if(!plate || plate===(vehicle.plate||'')) throw Error('Informe a placa do veículo que está entrando.');
      change.kind=reserveAction;
      if(reserveAction==='reserve') change.titularPlate=vehicle.plate||'';
    }
    return [...(changes||[]),change];
  }
  function dailyDisplay(row){
    const value=ChecklistMileage.dailyAllowance(row);
    return value.daily===null?'—':number.format(value.daily)+' km/dia<small>'+value.days+' dias restantes, incluindo hoje</small>';
  }
  function render(){
    const target=byId('km-balance-rows');if(!target)return;
    const source=window.checklistCloud?.enabled?(state.records||[]).filter(row=>row.cloudSaved===true):(state.records||[]);
    const scope=window.checklistCloud?.vehicle;
    const vehicles=(state.vehicles||[]).filter(row=>!scope||row.prefix===scope);
    const rows=ChecklistMileage.fleet(vehicles,source),query=byId('km-balance-search').value.trim().toUpperCase();
    const base=byId('km-balance-base').value;
    const visible=rows.filter(row=>(!base||ChecklistFleet.base(row.prefix)===base) && (row.prefix+' '+row.plate).toUpperCase().includes(query));
    target.innerHTML=visible.map(row=>'<tr><td><strong>'+escape(row.prefix)+'</strong><small>'+escape(row.plate)+'</small></td>'+
      '<td class="km-balance-value"><strong>'+display(row.remaining)+'</strong></td>'+
      '<td>'+display(row.budget?.limit??null)+'</td><td>'+display(row.used)+'</td>'+
      '<td>'+escape(row.budget?day(row.budget.start)+' a '+day(row.budget.end):'—')+'</td><td>'+dailyDisplay(row)+'</td><td><span class="km-status km-'+row.status+'">'+escape(row.label)+'</span>'+
      (row.closed?'<small>Período encerrado</small>':'')+(row.issues.length?'<small>'+escape(row.issues[0])+'</small>':'')+
      (row.lastKm!==null?'<small>Última leitura: '+display(row.lastKm)+'</small>':'')+'</td></tr>').join('')||'<tr><td colspan="7">Nenhuma viatura encontrada.</td></tr>';
    byId('km-balance-summary').innerHTML=[
      ['Viaturas na lista',visible.length],
      ['Com limite configurado',visible.filter(row=>row.budget).length],
      ['Limite atingido ou excedido',visible.filter(row=>row.remaining!==null&&row.remaining<=0).length]
    ].map(([label,value])=>'<div><strong>'+number.format(value)+'</strong><span>'+label+'</span></div>').join('');
  }
  enabled.onchange=toggle;byId('km-balance-search').oninput=render;byId('km-balance-base').onchange=render;fill();render();
  return {fill,openReserve,read,readReplacement,render,reset:()=>fill()};
})();
