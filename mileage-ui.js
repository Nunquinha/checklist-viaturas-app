/* Vehicle limits and the authenticated fleet balance view. */
window.ChecklistMileageUI=(()=>{
  const names=['kmLimit','kmStart','kmEnd','kmInitial'];
  const form=byId('fleet'),enabled=byId('km-budget-enabled'),inputs=Object.fromEntries(names.map(name=>[name,form.elements[name]]));
  const replacing=byId('vehicle-replacement-enabled');
  const replacementInputs=['replacementAt','replacementExit','replacementEntry'].map(name=>form.elements[name]);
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
  const reserveDialog=byId('reserve-dialog'), reserveForm=byId('reserve-form'), reserveError=byId('reserve-error');
  let reserveVehicle;
  byId('reserve-cancel').onclick=()=>reserveDialog.close();

  function openReserve(vehicle){
    reserveVehicle=vehicle;
    reserveForm.reset();
    reserveError.hidden=true;
    const lastChange=vehicle.odometerChanges?.at(-1);
    const returning=lastChange?.kind==='reserve';
    byId('reserve-dialog-title').textContent=(returning?'Retorno da titular':'Viatura reserva')+' · '+vehicle.prefix;
    byId('reserve-exitKm-help').textContent=returning
      ? 'Leitura no painel da reserva ao sair de operação.'
      : 'Leitura no painel da titular ao sair de operação.';
    byId('reserve-entryKm-help').textContent=returning
      ? 'Leitura no painel da titular ao voltar à operação.'
      : 'Leitura no painel da reserva ao entrar em operação.';
    reserveForm.elements.plate.value=returning?lastChange.titularPlate||'':'';
    reserveDialog.showModal();
  }

  reserveForm.onsubmit=async event=>{
    event.preventDefault();
    const vehicle=state.vehicles.find(row=>row.prefix===reserveVehicle?.prefix);
    const {plate,when,exitKm,entryKm}=Object.fromEntries(new FormData(reserveForm));
    const submit=event.submitter||reserveForm.querySelector('button[type=submit]');
    if(submit.disabled) return;
    submit.disabled=true;
    try{
      if(!vehicle?.active || vehicle.plate!==reserveVehicle.plate ||
        vehicle.odometerChanges?.at(-1)?.at!==reserveVehicle.odometerChanges?.at(-1)?.at)
        throw Error('O cadastro mudou. Feche esta janela e abra a viatura novamente.');
      const nextPlate=plate.trim().toUpperCase();
      if(!nextPlate || nextPlate===(vehicle.plate||'')) throw Error('Informe a placa do veículo que está entrando.');
      const change=validateReplacement(vehicle,when,exitKm,entryKm);
      change.kind=vehicle.odometerChanges?.at(-1)?.kind==='reserve'?'return':'reserve';
      if(change.kind==='reserve') change.titularPlate=vehicle.plate||'';
      const vehicles=state.vehicles.map(row=>row===vehicle?
        {...row,plate:nextPlate,odometerChanges:[...(row.odometerChanges||[]),change]}:row);
      const cco=window.checklistCloud?.isCco;
      if(cco) await window.checklistCloud.saveVehicleReserve(vehicle,nextPlate,change);
      else if(!save({...state,vehicles})) return;
      reserveDialog.close();
      if(editingVehicle===vehicle.prefix) resetFleet();
      refresh();
      byId('notice').textContent=cco?'Troca confirmada pela base.':'Troca salva no aparelho. Aguarde a confirmação de sincronização.';
    }catch(error){
      reserveError.textContent=error.message;
      reserveError.hidden=false;
    }finally{submit.disabled=false;}
  };

  function read(){
    if(!enabled.checked)return null;
    const value={limit:inputs.kmLimit.value,initial:inputs.kmInitial.value,start:inputs.kmStart.value,end:inputs.kmEnd.value};
    const checked=ChecklistMileage.config(value);
    return {limit:checked.limit,initial:checked.initial,start:checked.start,end:checked.end};
  }
  function readReplacement(vehicle,plate){
    const changes=vehicle?.odometerChanges;
    if(changes?.at(-1)?.kind==='reserve' && plate!==(vehicle.plate||''))
      throw Error('Use Retorno da titular para substituir a placa enquanto a reserva estiver em uso.');
    if(!replacing.checked) return changes;
    return [...(changes||[]),validateReplacement(vehicle,...replacementInputs.map(input=>input.value))];
  }
  function validateReplacement(vehicle,when,exit,entry){
    const changes=vehicle?.odometerChanges;
    const at=Date.parse(when+'-03:00'), exitKm=ChecklistMileage.whole(exit), entryKm=ChecklistMileage.whole(entry);
    if(!vehicle || !Number.isFinite(at) || at>Date.now() || at<=(changes?.at(-1)?.at??0) || exitKm===null || entryKm===null)
      throw Error('Confira a data da troca e os odômetros de saída e entrada. A troca deve ser posterior à última registrada e já ter ocorrido.');
    const before=latestOdometer(vehicle.prefix,at-1);
    if(before && exitKm<before.km) throw Error('O odômetro de saída deve ser igual ou maior que a última leitura do veículo anterior.');
    return {at,exitKm,entryKm};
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
