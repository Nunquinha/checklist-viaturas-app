'use strict';

function nonconformityHistory(records) {
  const open = new Map();
  const resolved = [];
  for (const record of [...records].sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id))) {
    const seen = new Set();
    for (const item of record.results) {
      const identity = item.id || String(item.title || '').trim().toLocaleLowerCase('pt-BR');
      if (!identity) continue;
      const key = JSON.stringify([record.prefix,identity]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (item.value==='Conforme' || item.value==='OK') {
        const prior = open.get(key);
        if (prior) resolved.push({...prior,closed:record.at});
        open.delete(key);
      } else if (item.value==='Não Conforme' || item.value==='Problema') {
        const prior = open.get(key);
        open.set(key,{...item,prefix:record.prefix,first:prior?.first ?? record.at,
          last:record.at,count:(prior?.count ?? 0)+1});
      }
    }
  }
  return {pending:[...open.values()].sort((a,b)=>a.first-b.first || a.prefix.localeCompare(b.prefix,'pt-BR')),resolved:resolved.reverse()};
}

const openNonconformities = records => nonconformityHistory(records).pending;
const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
const shortage = item => Number.isFinite(item.expected) && Number.isFinite(item.found) && item.found<item.expected
  ? item.expected-item.found : 0;

function currentChecklistItem(catalog, item, prefix) {
  if (!catalog || item.id==='daily-vehicle-condition' || item.id==='daily-vehicle-cleanliness') return true;
  const scopes=['all','s:'+prefix[5],'v:'+prefix];
  const eligible=entry=>entry.active && (entry.scopes || [entry.scope]).some(scope=>scopes.includes(scope));
  if (item.id) return catalog.has(item.id) && eligible(catalog.get(item.id));
  return [...catalog.values()].some(entry=>eligible(entry) && normalize(entry.title).trim()===normalize(item.title).trim());
}

function materialsToReplace(pending) {
  const materials = new Map();
  for (const item of pending) {
    const amount = shortage(item);
    if (!amount) continue;
    const key = item.id || normalize(item.title).trim();
    const material = materials.get(key) || {id:item.id,title:item.title || 'Item sem nome',total:0,vehicles:[],at:0};
    if (item.last>=material.at) {
      material.title = item.title || material.title;
      material.at = item.last;
    }
    material.total += amount;
    material.vehicles.push({prefix:item.prefix,amount});
    materials.set(key,material);
  }
  return [...materials.values()].sort((a,b)=>b.total-a.total || a.title.localeCompare(b.title,'pt-BR'));
}

function shiftMileage(records, since, replacementAt = () => undefined) {
  const previous = new Map(), totals = new Map();
  let skipped = 0;
  for (const record of [...records].sort((a,b)=>a.at-b.at || a.id.localeCompare(b.id))) {
    if (record.solo || record.prior || ![undefined,'normal','deferred','absent'].includes(record.mode)) continue;
    const before = previous.get(record.prefix);
    const raw = record.mode==='deferred' || record.mode==='absent' ? null : record.km;
    const number = typeof raw==='number' || (typeof raw==='string' && raw.trim()) ? Number(raw) : NaN;
    const valid = Number.isSafeInteger(number) && number>=0;
    previous.set(record.prefix,valid?{km:number,segment:replacementAt(record)}:null);
    if (record.at<since || before===undefined) continue;
    if (!valid || before===null || before.segment!==replacementAt(record) || number<before.km) {
      skipped++;
      continue;
    }
    const summary = totals.get(record.prefix) || {prefix:record.prefix,total:0,count:0};
    const delta = number-before.km;
    totals.set(record.prefix,{...summary,total:summary.total+delta,count:summary.count+1,last:delta});
  }
  return {totals:[...totals.values()].sort((a,b)=>b.total-a.total || a.prefix.localeCompare(b.prefix,'pt-BR')),skipped};
}

function operatorMileage(records,since,base='',replacementAt = () => undefined) {
  const previous=new Map(), totals=new Map();
  const name=value=>String(value??'').trim().replace(/\s+/g,' ');
  const key=value=>name(value).normalize('NFC').toLocaleLowerCase('pt-BR');
  const reading=value=>String(value??'').trim()?Number(value):NaN;
  for (const record of [...records].sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id))) {
    if (base && firstPrefixDigit(record.prefix)!==base) continue;
    const before=previous.get(record.prefix);
    const km=reading(record.km);
    const valid=!record.solo && !record.prior && [undefined,'normal'].includes(record.mode) &&
      Number.isSafeInteger(km) && km>=0 && key(record.incoming) && key(record.outgoing);
    previous.set(record.prefix,valid?record:null);
    const operator=key(record.outgoing);
    const start=reading(before?.km);
    if (!valid || !before || record.at<since || record.at<=before.at || operator!==key(before.incoming) || replacementAt(before)!==replacementAt(record) || km<start) continue;
    const total=totals.get(operator)||{name:name(record.outgoing),km:0,shifts:0};
    total.km+=km-start;
    total.shifts++;
    totals.set(operator,total);
  }
  return [...totals.values()].sort((a,b)=>b.km-a.km||a.name.localeCompare(b.name,'pt-BR'));
}

function demonstrationRecords(now) {
  const cones = found => ({id:'cones',title:'Cones',expected:20,found,value:found===20?'Conforme':'Não Conforme',
    note:found===20?'':'Cones danificados foram retirados da viatura.'});
  const signal = working => ({id:'signal',title:'Barra sinalizadora',critical:true,value:working?'Conforme':'Não Conforme',
    note:working?'':'O módulo do lado esquerdo não acende.'});
  const flashlight = {id:'light',title:'Lanterna de inspeção',value:'Não Conforme',note:'Bateria não mantém carga.'};
  const row = (prefix,hours,km,...results) => {
    const at = now-hours*3600000;
    return {id:prefix+'-'+at,prefix,at,km,mode:'normal',results};
  };
  return [
    row('DEMO-101',96,8100,signal(true),cones(20)), row('DEMO-101',72,8165,signal(false),cones(20)),
    row('DEMO-101',48,8240,signal(false),cones(20)), row('DEMO-101',24,8290,signal(false),cones(20)),
    row('DEMO-101',4,8320,signal(false),cones(20)),
    row('DEMO-204',32,12040,cones(20),signal(true)), row('DEMO-204',2,12110,cones(17),signal(true)),
    row('DEMO-308',31,6350,cones(19)), row('DEMO-308',6,6405,cones(20),flashlight),
    row('DEMO-407',21,9050,cones(20)), row('DEMO-407',1,9120,cones(18))
  ];
}

function derPdf(Pdf, {logo, now, demo, date, source = 'Checklist Diário'}, title, summary) {
  const doc = new Pdf({format:'a4',unit:'mm',compress:true});
  const font = (size, bold=false, color='#26382e')=>{
    doc.setFont('helvetica',bold?'bold':'normal');
    doc.setFontSize(size);
    doc.setTextColor(color);
  };
  const header = () => {
    doc.addImage(logo,'JPEG',15,12,21,16,'der');
    font(9,true,'#52655a');
    doc.text('DER · CGR.02 | CHECKLIST DE VIATURAS',42,16);
    font(18,true);
    doc.text(title,42,25);
    doc.setFillColor('#f4db00');
    doc.rect(15,32,180,1.2,'F');
    font(9,false,'#52655a');
    doc.text('Emitido em '+date(now)+' · Horário de Brasília',15,40);
    doc.text(summary,15,46);
    if (demo) {
      font(9,true,'#8a4b16');
      doc.text('DEMONSTRAÇÃO · REGISTROS FICTÍCIOS',15,52);
    }
  };
  const finish = () => {
    const pages = doc.getNumberOfPages();
    for (let page=1;page<=pages;page++) {
      doc.setPage(page);
      doc.setDrawColor('#dfe5df');
      doc.line(15,283,195,283);
      font(8,false,'#52655a');
      doc.text('Fonte: '+source,15,288);
      doc.text(page+' / '+pages,195,288,{align:'right'});
    }
    return doc;
  };
  return {doc,font,header,finish};
}

function pdfReferencePhoto(doc,source,x,y,size) {
  if (!source) return;
  try {
    const image=doc.getImageProperties(source);
    const scale=size/Math.max(image.width,image.height);
    const w=image.width*scale,h=image.height*scale;
    doc.addImage(source,image.fileType,x+(size-w)/2,y+(size-h)/2,w,h);
  } catch { /* One unreadable reference image should not prevent the report. */ }
}

function nonconformityPdf(Pdf, pending, options) {
  const {now,date} = options;
  const grouped = new Map();
  for (const item of pending) {
    if (!grouped.has(item.prefix)) grouped.set(item.prefix,[]);
    grouped.get(item.prefix).push(item);
  }
  const {doc,font,header,finish} = derPdf(Pdf,options,'Relatório de não conformidades',
    grouped.size+' viaturas com pendências · '+pending.length+' itens em aberto');
  const vehicle = (prefix,y,continuation=false)=>{
    doc.setFillColor('#e9eee9');
    doc.rect(15,y,180,8,'F');
    font(11,true);
    doc.text(prefix+(continuation?' (continuação)':''),18,y+5.4);
    return y+12;
  };
  let y = 58;
  header();
  for (const [prefix,items] of grouped) {
    let first = true;
    for (const item of items) {
      font(11,true);
      const photo=options.photos?.get(item.id), x=photo?43:19, width=191-x;
      const title = doc.splitTextToSize((item.title || 'Item sem nome'),width);
      font(9);
      const count = item.count===1?'Primeiro registro':item.count+' checklists seguidos';
      const age = elapsedTime(now-item.first);
      const dates = 'Em aberto há '+age+' · Desde '+date(item.first)+' · Último registro '+date(item.last);
      const amount = !item.general && item.found!=null
        ? ' · '+(item.expected==null?item.found+' encontrados':item.found+' de '+item.expected+' exigidos')
        : '';
      const lines=[...doc.splitTextToSize(dates,width),
        ...doc.splitTextToSize(count+amount+(shortage(item)?' · '+shortage(item)+' a repor':''),width),
        ...doc.splitTextToSize('Justificativa: '+(item.note || 'Sem justificativa no registro'),width)];
      const height = Math.max(photo?24:0,8+title.length*4.6+lines.length*4);
      if (y+height+(first?12:0)>278) {
        doc.addPage();
        header();
        y = 58;
        if (!first) y = vehicle(prefix,y,true);
      }
      if (first) { y = vehicle(prefix,y); first = false; }
      font(11,true);
      pdfReferencePhoto(doc,photo,19,y-3,19);
      doc.text(title,x,y);
      font(9);
      doc.text(lines,x,y+title.length*4.6,{lineHeightFactor:1.26});
      y += height;
      doc.setDrawColor('#dfe5df');
      doc.line(19,y-5,191,y-5);
    }
  }
  return finish();
}

const kilometers = totals => totals.reduce((sum,entry)=>sum+entry.total,0);
const bases = [['1','Itapetininga'],['2','Capão Bonito'],['4','Itapeva'],['5','Sorocaba'],['8','Tatuí']];
const firstPrefixDigit = prefix => String(prefix ?? '').match(/\d/)?.[0];

function mileagePdf(Pdf, {totals,skipped,label}, options) {
  const {doc,font,header,finish} = derPdf(Pdf,options,'Resumo de quilometragem da frota',
    'Período: '+label+ (options.base?' · Base: '+options.base:''));
  const number = new Intl.NumberFormat('pt-BR');
  const km = value => number.format(value)+' km';
  const count = totals.reduce((sum,entry)=>sum+entry.count,0);
  const tableHeader = () => {
    doc.setFillColor('#e9eee9');
    doc.rect(15,82,180,9,'F');
    font(9,true);
    doc.text('Viatura',19,88);
    doc.text('Total rodado',98,88,{align:'right'});
    doc.text('Intervalos entre trocas',147,88,{align:'right'});
    doc.text('km desde a troca anterior',191,88,{align:'right'});
  };
  const startPage = () => {
    header();
    doc.setFillColor('#f1f5f1');
    doc.roundedRect(15,57,180,19,2,2,'F');
    font(15,true);
    doc.text(km(kilometers(totals)),19,65);
    font(8,false,'#52655a');
    doc.text('TOTAL RODADO PELA FROTA',19,71);
    font(10,true);
    doc.text(totals.length+' viaturas · '+count+' intervalos entre trocas',191,67,{align:'right'});
    tableHeader();
  };
  let y = 97;
  startPage();
  for (const [index,entry] of totals.entries()) {
    if (y>258) { doc.addPage(); startPage(); y = 97; }
    if (index%2) {
      doc.setFillColor('#f7f9f7');
      doc.rect(15,y-5,180,8,'F');
    }
    font(10,true);
    doc.text(entry.prefix,19,y);
    doc.text(km(entry.total),98,y,{align:'right'});
    font(9);
    doc.text(number.format(entry.count),147,y,{align:'right'});
    doc.text(km(entry.last),191,y,{align:'right'});
    y += 8;
  }
  font(8,false,'#52655a');
  doc.text('Diferenças entre odômetros de trocas consecutivas, atribuídas à data da última leitura.',15,y+4);
  if (skipped) doc.text('Trechos excluídos por leituras ausentes ou inválidas: '+number.format(skipped)+'.',15,y+9);
  return finish();
}

const dailyChecklistIntervalMs = 12 * 60 * 60 * 1000;
function missingDailyChecklists(vehicles,records,now=Date.now(),base='') {
  const last=new Map();
  for (const record of records) {
    if (record.mode==='deferred' || !Number.isFinite(record.at) || record.at>now) continue;
    const previous=last.get(record.prefix);
    if (!previous || record.at>previous.at || (record.at===previous.at && record.id>previous.id))
      last.set(record.prefix,record);
  }
  return vehicles.filter(vehicle=>vehicle.active!==false && (!base || firstPrefixDigit(vehicle.prefix)===base))
    .map(({prefix})=>({prefix,record:last.get(prefix)}))
    .filter(({record})=>!record || now-record.at>dailyChecklistIntervalMs)
    .sort((a,b)=>(a.record?.at??0)-(b.record?.at??0) || a.prefix.localeCompare(b.prefix,'pt-BR',{numeric:true}));
}

function elapsedTime(ms) {
  const minutes = Math.max(0,Math.floor(ms/60000));
  if (minutes<60) return minutes+' min';
  const hours = Math.floor(minutes/60);
  const days = Math.floor(hours/24);
  return days ? days+(days===1?' dia':' dias') : hours+' h';
}

function panelTablePdf(Pdf, report, options) {
  const {doc,font,header,finish} = derPdf(Pdf,options,report.title,report.summary);
  header();
  let y = 60;
  for (const {title,columns,widths,rows,photos} of report.tables) {
    const printHead = () => {
      font(11,true);
      doc.text(title,15,y);
      y += 4;
      doc.setFillColor('#e9eee9');
      doc.rect(15,y,180,8,'F');
      font(8,true);
      let x = 17;
      columns.forEach((label,i)=>{ doc.text(label,x,y+5); x += widths[i]; });
      y += 13;
    };
    if (y>241) { doc.addPage(); header(); y = 60; }
    printHead();
    for (const [index,row] of rows.entries()) {
      font(9);
      const photo=photos?.[index], inset=photo?21:0;
      const cells = row.map((value,i)=>doc.splitTextToSize(String(value),widths[i]-4-(i===0?inset:0)));
      let lines = Math.max(...cells.map(cell=>cell.length));
      let start = 0;
      while (start<lines) {
        if (y+Math.max(!start&&photo?20:0,Math.min(lines-start,3)*4+3)>276) { doc.addPage(); header(); y = 60; printHead(); }
        const take = Math.min(lines-start,Math.floor((273-y)/4)+1);
        const height=Math.max(take*4+4,!start&&photo?21:0);
        if (index%2) {
          doc.setFillColor('#f7f9f7');
          doc.rect(15,y-3.5,180,height,'F');
        }
        font(9);
        let x = 17;
        if (!start) pdfReferencePhoto(doc,photo,x,y-2,17);
        cells.forEach((cell,i)=>{
          const part = cell.slice(start,start+take);
          if (part.length) doc.text(part,x+(i===0?inset:0),y,{lineHeightFactor:1.26});
          x += widths[i];
        });
        y += height;
        start += take;
      }
    }
    y += 7;
  }
  return finish();
}

if (typeof module!=='undefined') module.exports = {openNonconformities,nonconformityHistory,materialsToReplace,
  shiftMileage,missingDailyChecklists,demonstrationRecords,nonconformityPdf,mileagePdf,panelTablePdf};
if (typeof document!=='undefined' && document.getElementById('sections')) startPanel();

function startPanel() {
  const get = id => document.getElementById(id);
  const sessionKey = 'checklist-cloud-session-v1';
  const endpoint = document.querySelector('meta[name="checklist-endpoint"]').content;
  const view = new URLSearchParams(location.search);
  const demo = view.get('demo')==='1';
  const kmView = view.get('view')==='km';
  document.body.classList.toggle('km-only',kmView);
  const switchView=get('switch-panel-view');
  switchView.href='./painel-tv/'+(kmView?(demo?'?demo=1':''):(demo?'?demo=1&view=km':'?view=km'));
    switchView.hidden=!kmView;
  switchView.textContent=kmView?'Painel completo':'Painel de km';
  if (kmView) {
    get('panel-heading').textContent='Quilometragem da frota';
    document.title='Checklist DER | Quilometragem da frota';
  }
  const zone = 'America/Sao_Paulo';
  const date = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:zone});
  const clock = new Intl.DateTimeFormat('pt-BR',{timeStyle:'medium',timeZone:zone});
  const number = new Intl.NumberFormat('pt-BR');
  const pageSize = 12;
  let sessionToken, accessScope, checkpoint, refreshing = false, syncedAt = null;
  let budgetVehicles=[],budgetVersion=null,budgetAllowed=false;
  let materialPhotos=new Map(), currentCatalog=null;
  let records = new Map(), latest = new Map(), pending = [], resolved = [], page = 0;
  const reports = {};
  const requestForm = get('request-code'), verifyForm = get('verify-code');
  const permitted = user => ['owner','manager','engineer'].includes(user?.role);
  const search = get('search'), filter = get('filter'), vehicleDialog = get('vehicle-dialog');
  const operatorBase=get('operator-km-base');
  const kmBase = get('km-base'), budgetBase=get('budget-base'), budgetCategory=get('budget-category');
  const serviceCategory = prefix => String(prefix).match(/-(\d)(\d)\d$/)?.[2];
  const pendingCategory = get('pending-category');
  const pendingBase = get('pending-base'), trendBase = get('trend-base');
  const attendanceBase = get('attendance-base');
  for (const select of [kmBase,operatorBase,pendingBase,trendBase,budgetBase,attendanceBase]) {
    for (const [code,name] of bases) {
      const option = document.createElement('option');
      option.value = code;
      option.textContent = name;
      select.append(option);
    }
  }
  let email;

  function session() {
    try {
      const value = JSON.parse(localStorage.getItem(sessionKey));
      return value?.expires>Date.now() && value.token ? value : null;
    } catch {
      return null;
    }
  }

  async function rpc(token, action, body = {}) {
    const response = await fetch(endpoint,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},
      credentials:'omit',cache:'no-store',body:JSON.stringify({action,body,token}),signal:AbortSignal.timeout(40000)});
    if (!response.ok) throw Error('Serviço temporariamente indisponível.');
    const result = await response.json();
    if (!result.ok) throw Error(result.error || 'Resposta inválida.');
    return result.data;
  }

  function hideData(message, action) {
    records = new Map();
    budgetVehicles=[];budgetVersion=null;budgetAllowed=false;
    materialPhotos.clear();
    currentCatalog=null;
    const photoDialog=get('material-photo-dialog');
    if (photoDialog.open) photoDialog.close();
    get('material-photo-full').removeAttribute('src');
    latest = new Map();
    pending = [];
    resolved = [];
    for (const key of ['materials','resolved','overview','attendance','operator-km']) delete reports[key];
    checkpoint = null;
    historyPartial = false;
    attendanceSnapshot = null;
    attendanceRefreshFailed = false;
    mileageProgress('');
    syncedAt = null;
    page = 0;
    get('rows').replaceChildren();
    get('material-rows').replaceChildren();
    get('resolved-rows').replaceChildren();
    get('vehicle-results').replaceChildren();
    get('vehicle-title').textContent = '';
    get('vehicle-summary').textContent = '';
    if (vehicleDialog.open) vehicleDialog.close();
    get('refresh-now').hidden = true;
    ['affected','pending'].forEach(id=>get(id).textContent='');
    get('dashboard').hidden = true;
    get('gate-message').textContent = message;
    get('gate').hidden = false;
    requestForm.hidden = action!=='login' || Boolean(email);
    verifyForm.hidden = action!=='login' || !email;
    get('retry').hidden = action!=='retry';
  }

  const elapsed = elapsedTime;

  function addText(parent, tag, value, className) {
    const element = document.createElement(tag);
    element.textContent = value;
    if (className) element.className = className;
    parent.append(element);
  }

  function vehicleButton(prefix) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'vehicle-link';
    button.textContent = prefix;
    button.setAttribute('aria-label','Abrir último checklist da viatura '+prefix);
    button.onclick = () => showVehicle(prefix);
    return button;
  }

  function referenceThumbnail(id,title) {
      const source=materialPhotos.get(id);
      if (source) {
        const button=document.createElement('button');
        button.type='button';
        button.className='material-thumbnail';
        button.setAttribute('aria-label','Ampliar foto de '+title);
        const img=button.appendChild(document.createElement('img'));
        img.loading='lazy';img.decoding='async';img.alt='';img.src=source;
        button.onclick=()=>{
          const full=get('material-photo-full');
          get('material-photo-title').textContent=title;
          full.alt='Foto de referência de '+title;
          full.src=source;
          get('material-photo-dialog').showModal();
        };
        return button;
      }
      return null;
  }

  function renderMaterials() {
    const searchText = get('material-search').value.trim();
    const query = normalize(searchText);
    const materials = materialsToReplace(pending).filter(item=>!query || normalize(item.title).includes(query) ||
      item.vehicles.some(vehicle=>normalize(vehicle.prefix).includes(query)));
    const rows = document.createDocumentFragment();
    for (const material of materials) {
      const row = rows.appendChild(document.createElement('tr'));
      const cell=row.insertCell();
      const label=cell.appendChild(document.createElement('div'));
      label.className='material-label';
      const photo=referenceThumbnail(material.id,material.title);
      if (photo) label.append(photo);
      addText(label,'strong',material.title);
      addText(row.insertCell(),'strong',number.format(material.total),'age');
      const vehicles = row.insertCell();
      vehicles.className = 'material-vehicles';
      for (const {prefix,amount} of material.vehicles) {
        const button = vehicleButton(prefix);
        button.textContent = prefix+' · '+number.format(amount);
        button.setAttribute('aria-label',prefix+', '+amount+' a repor. Abrir último checklist.');
        vehicles.append(button);
      }
    }
    get('material-rows').replaceChildren(rows);
    get('material-table').hidden = !materials.length;
    get('material-summary').textContent = materials.length
      ? materials.length+(materials.length===1?' material com reposição pendente':' materiais com reposição pendente')
      : 'Nenhum material a repor para essa busca.';
    reports.materials = materials.length ? {title:'Relatório de reposição',
      summary:'Materiais: '+materials.length+(searchText?' · Busca: '+searchText.slice(0,80):''),
      tables:[{title:'Materiais a repor',columns:['Material','Total a repor','Viaturas e quantidade'],widths:[63,27,90],photos:materials.map(item=>materialPhotos.get(item.id)),
        rows:materials.map(item=>[item.title,number.format(item.total),
          item.vehicles.map(vehicle=>vehicle.prefix+' ('+number.format(vehicle.amount)+')').join(' · ')])}]} : null;
    get('download-materials-pdf').disabled = !reports.materials;
  }

  function renderResolved() {
    const days = Number(get('resolved-period').value);
    const cutoff = days ? Date.now()-days*86400000 : 0;
    const query = normalize(get('resolved-search').value.trim());
    const matches = resolved.filter(item=>item.closed>=cutoff && (!query ||
      [item.prefix,item.title].some(value=>normalize(value).includes(query))));
    const durations = matches.map(item=>item.closed-item.first).sort((a,b)=>a-b);
    const middle = Math.floor(durations.length/2);
    const median = durations.length%2 ? durations[middle] : (durations[middle-1]+durations[middle])/2;
    const rows = document.createDocumentFragment();
    for (const item of matches.slice(0,12)) {
      const row = rows.appendChild(document.createElement('tr'));
      row.insertCell().append(vehicleButton(item.prefix));
      addText(row.insertCell(),'strong',item.title || 'Item sem nome');
      addText(row.insertCell(),'time',date.format(item.closed));
      addText(row.insertCell(),'span',elapsed(item.closed-item.first));
    }
    get('resolved-rows').replaceChildren(rows);
    get('resolved-table').hidden = !matches.length;
    get('resolved-summary').textContent = matches.length
      ? matches.length+(matches.length===1?' resolvida':' resolvidas')+' · Tempo mediano: '+elapsed(median)+
        (matches.length>12?' · 12 mais recentes abaixo':'')
      : 'Nenhuma resolução para estes filtros.';
    const label = days?'Últimos '+days+' dias':'Todo o histórico';
    reports.resolved = matches.length ? {title:'Relatório de pendências resolvidas',
      summary:label+' · Resolvidas: '+matches.length+' · Tempo mediano: '+elapsed(median),
      tables:[{title:'Pendências resolvidas',columns:['Viatura','Item','Conforme em','Tempo em aberto'],widths:[24,68,48,40],
        rows:matches.map(item=>[item.prefix,item.title || 'Item sem nome',date.format(item.closed),elapsed(item.closed-item.first)])}]} : null;
    get('download-resolved-pdf').disabled = !reports.resolved;
  }

  function mileageStart(period,now) {
    const month = new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(now).slice(0,7);
    const days = Number(period);
    return period==='month'?Date.parse(month+'-01T00:00:00-03:00'):days?now-days*86400000:0;
  }

  const odometerSegment = record => window.ChecklistMileage.replacementAt(budgetVehicles.find(vehicle=>vehicle.prefix===record.prefix),record.at)?.at;
  function mileagePeriod(period, now, base = kmBase.value) {
    const since=mileageStart(period,now);
    const calendar = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeZone:zone});
    const label = since?calendar.format(since)+' a '+calendar.format(now):'Todo o histórico até '+calendar.format(now);
    const selected = base ? [...records.values()].filter(record=>firstPrefixDigit(record.prefix)===base) : records.values();
    return {...shiftMileage(selected,since,odometerSegment),since,label};
  }

  function renderOperatorMileage() {
    if (get('operator-mileage').hidden) return;
    const now=Date.now(), since=mileageStart(get('operator-km-period').value,now);
    const operatorRows=get('km-operator-rows'), operatorNote=get('km-operator-note');
    const byOperator=operatorMileage(records.values(),since,operatorBase.value,odometerSegment);
    const operatorFragment=document.createDocumentFragment();
    for (const entry of byOperator) {
      const row=operatorFragment.appendChild(document.createElement('tr'));
      addText(row.insertCell(),'strong',entry.name);
      addText(row.insertCell(),'span',number.format(entry.km)+' km');
      addText(row.insertCell(),'span',number.format(entry.shifts));
    }
    operatorRows.replaceChildren(operatorFragment);
    const calendar = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeZone:zone});
    const baseLabel = bases.find(([code])=>code===operatorBase.value)?.[1] || 'Todas as bases';
    const reportRows=byOperator.map(entry=>[entry.name,number.format(entry.km)+' km',number.format(entry.shifts)]);
    const totalKm=byOperator.reduce((sum,entry)=>sum+entry.km,0);
    const totalShifts=byOperator.reduce((sum,entry)=>sum+entry.shifts,0);
    reports['operator-km']=reportRows.length && !historyPartial ? {
      title:'Quilometragem por operador',
      summary:baseLabel+' · '+(since?calendar.format(since)+' a '+calendar.format(now):'Todo o histórico até '+calendar.format(now)),
      tables:[{title:'Turnos apurados por operador',columns:['Operador','km rodados','Turnos'],widths:[105,45,30],
        rows:[...reportRows,['Total do período',number.format(totalKm)+' km',number.format(totalShifts)]]}]
    } : null;
    get('download-operator-km-pdf').disabled=!reports['operator-km'];
    operatorNote.textContent=byOperator.length?'':'Nenhum turno com as duas trocas confirmadas no recorte.';
  }

  function renderMileage() {
    const period = get('km-period').value;
    const now = Date.now();
    const monthly = mileagePeriod('month',now,'');
    get('km-month').textContent = monthly.totals.length ? number.format(kilometers(monthly.totals))+' km' : '—';
    const {totals,skipped} = period==='month' && !kmBase.value ? monthly : mileagePeriod(period,now);
    get('download-km-pdf').disabled = totals.length===0;
    const rows = document.createDocumentFragment();
    for (const entry of totals) {
      const row = rows.appendChild(document.createElement('tr'));
      const prefixCell=row.insertCell();
      if (kmView) addText(prefixCell,'strong',entry.prefix);
      else prefixCell.append(vehicleButton(entry.prefix));
      addText(row.insertCell(),'strong',number.format(entry.total)+' km');
      addText(row.insertCell(),'span',entry.count);
      addText(row.insertCell(),'span',number.format(entry.last)+' km');
    }
    get('km-rows').replaceChildren(rows);
    get('km-table').hidden = totals.length===0;
    get('km-total').textContent = totals.length ? number.format(kilometers(totals))+' km no período'
      : 'Sem trechos calculáveis no período';
    get('km-filtered-metric').textContent=totals.length?number.format(kilometers(totals))+' km':'—';
    get('km-vehicles-metric').textContent=number.format(totals.length);
    if (historyPartial || (kmView && !get('km-loading').hidden)) get('download-km-pdf').disabled=true;
    get('km-note').textContent = 'Diferença entre odômetros consecutivos da mesma viatura, atribuída à data da última leitura.'+
      (skipped?' '+skipped+' '+(skipped===1?'trecho sem leituras válidas':'trechos sem leituras válidas')+'.':'');
  }

  function renderBudget() {
    const target=get('budget-rows');target.replaceChildren();
    if(!budgetAllowed){
      const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=8;
      cell.textContent='As metas de km não estão disponíveis neste perfil. Consulte com Administração, Gestão ou Engenheiro.';row.append(cell);target.append(row);
      get('budget-summary').textContent='Acesso conforme o perfil da conta.';return;
    }
    const all=window.ChecklistMileage.fleet(budgetVehicles,[...records.values()]);
    const query=normalize(get('budget-search').value.trim()),base=budgetBase.value;
    const selected=all.filter(row=>(!base||firstPrefixDigit(row.prefix)===base)&&
      (!budgetCategory.value||serviceCategory(row.prefix)===budgetCategory.value)&&normalize(row.prefix+' '+row.plate).includes(query));
    const km=value=>value===null?'—':number.format(value)+' km';
    const percent=new Intl.NumberFormat('pt-BR',{style:'percent',maximumFractionDigits:1});
    const day=value=>value?value.split('-').reverse().join('/'):'Sem data final';
    for(const item of selected){
      const row=document.createElement('tr');
      for(const value of [item.prefix,item.budget?day(item.budget.start)+' a '+day(item.budget.end):'—',
        km(item.budget?.limit??null),km(item.used),
        Number.isFinite(item.used)&&item.budget?.limit>0?percent.format(item.used/item.budget.limit):'—',km(item.remaining)])addText(row,'td',value);
      const allowance=window.ChecklistMileage.dailyAllowance(item),dailyCell=document.createElement('td');
      dailyCell.textContent=allowance.daily===null?'—':number.format(allowance.daily)+' km/dia';
      if(allowance.days!==null)addText(dailyCell,'small',allowance.days+' dias restantes, incluindo hoje');
      else if(item.budget&&!item.budget.end)addText(dailyCell,'small','Informe a data final');
      row.append(dailyCell);
      const statusCell=document.createElement('td');addText(statusCell,'span',item.label,'km-budget-status km-budget-'+item.status);
      if(item.closed)addText(statusCell,'small','Período encerrado');
      if(item.issues.length)addText(statusCell,'small',item.issues[0]);
      if(item.lastKm!==null)addText(statusCell,'small','Última leitura: '+number.format(item.lastKm)+' km');
      row.append(statusCell);target.append(row);
    }
    if(!selected.length){const row=document.createElement('tr'),cell=document.createElement('td');cell.colSpan=8;cell.textContent='Nenhuma viatura disponível para os filtros selecionados.';row.append(cell);target.append(row)}
    get('budget-summary').textContent=selected.filter(row=>row.budget).length+' metas configuradas · '+selected.filter(row=>row.remaining!==null&&row.remaining<=0).length+' limites atingidos ou excedidos.';
  }

  function filteredPending() {
    const query = normalize(search.value.trim());
    return pending.filter(item=>{
      if (pendingBase.value && firstPrefixDigit(item.prefix)!==pendingBase.value) return false;
      const category = serviceCategory(item.prefix);
      if (pendingCategory?.value && category!==pendingCategory.value) return false;
      if (filter.value==='repeated' && item.count<2) return false;
      if (filter.value==='shortage' && !shortage(item)) return false;
      return !query || [item.prefix,item.title,item.note].some(value=>normalize(value).includes(query));
    });
  }

  function renderRows() {
    const visible = filteredPending();
    const report = get('download-pdf');
    report.disabled = visible.length===0;
    report.textContent = search.value.trim() || filter.value!=='all' || pendingBase.value || pendingCategory?.value
      ? 'Baixar PDF das viaturas filtradas' : 'Baixar PDF de todas as viaturas';
    const groups = new Map();
    for (const item of visible) {
      if (!groups.has(item.prefix)) groups.set(item.prefix,[]);
      groups.get(item.prefix).push(item);
    }
    const vehicles = [...groups].sort(([a],[b])=>a.localeCompare(b,'pt-BR',{numeric:true}));
    const pages = Math.max(1,Math.ceil(vehicles.length/pageSize));
    page = (page%pages+pages)%pages;
    const target = get('rows');
    const open = new Set([...target.querySelectorAll('details[open]')].map(group=>group.dataset.prefix));
    const focused = document.activeElement?.closest('#rows > details > summary')?.parentElement.dataset.prefix;
    const rows = document.createDocumentFragment();
    const now = Date.now();
    const age = at => now-at<60000 ? 'Agora' : 'Há '+elapsed(now-at);

    for (const [prefix,items] of vehicles.slice(page*pageSize,(page+1)*pageSize)) {
      const vehicle = rows.appendChild(document.createElement('details'));
      vehicle.dataset.prefix = prefix;
      vehicle.open = open.has(prefix);
      const summary = vehicle.appendChild(document.createElement('summary'));
      addText(summary,'strong',prefix,'pending-prefix');
      addText(summary,'span',items.length+(items.length===1?' pendência':' pendências'));
      addText(summary,'span','Mais antiga: '+age(Math.min(...items.map(item=>item.first))),'pending-age');
      const body = vehicle.appendChild(document.createElement('div'));
      body.className = 'pending-body';
      const checks = body.appendChild(document.createElement('ul'));
      checks.className = 'pending-checks';
      const ordered = [...items].sort((a,b)=>a.first-b.first);

      for (const item of ordered) {
        const detail = checks.appendChild(document.createElement('li'));
        const header = detail.appendChild(document.createElement('div'));
        header.className = 'material-label';
        const photo = referenceThumbnail(item.id,item.title || 'Item sem nome');
        if (photo) header.append(photo);
        const title = header.appendChild(document.createElement('div'));
        addText(title,'strong',item.title || 'Item sem nome');
        if (!item.general && item.found!=null) addText(detail,'span',item.expected==null
          ? 'Quantidade encontrada: '+item.found
          : item.found+' de '+item.expected+' exigidos','line');
        const missing = shortage(item);
        if (missing) addText(detail,'span',missing+' a repor','line age');
        if (item.note) addText(detail,'span',item.note,'line');
        addText(detail,'span','Desde '+date.format(item.first)+' · '+(item.count>1
          ? item.count+' checklists seguidos · Último: '+date.format(item.last)
          : 'Primeiro registro'),'line');
      }
      const lastChecklist = vehicleButton(prefix);
      lastChecklist.textContent = 'Ver último checklist';
      body.append(lastChecklist);
    }
    target.replaceChildren(rows);
    if (focused) [...target.children].find(group=>group.dataset.prefix===focused)
      ?.querySelector('summary')?.focus({preventScroll:true});
    get('pagination').hidden = pages===1;
    get('pager').textContent = (page+1)+' / '+pages;
    get('result-count').textContent = vehicles.length ? '· '+vehicles.length+(vehicles.length===1?' viatura':' viaturas') : '';
    target.hidden = vehicles.length===0;
    get('empty').hidden = visible.length>0;
    get('empty').textContent = pending.length ? 'Nenhuma pendência corresponde aos filtros.'
      : records.size ? 'Nenhuma não conformidade em aberto.' : 'Nenhum checklist diário disponível para este acesso.';
  }

  function renderOverview() {
    const baseRows = document.createDocumentFragment();
    const baseData = [], trendData = [];
    for (const [code,name] of bases) {
      const open = pending.filter(item=>firstPrefixDigit(item.prefix)===code);
      const row = baseRows.appendChild(document.createElement('tr'));
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'vehicle-link';
      button.textContent = name;
      button.onclick = () => {
        pendingBase.value = code;
        search.value = '';
        filter.value = 'all';
        updateFilters();
        const tab = get('tab-pending-section');
        activateTab(tab);
        tab.focus();
      };
      row.insertCell().append(button);
      addText(row.insertCell(),'strong',open.length);
      baseData.push([name,open.length]);
    }
    get('base-rows').replaceChildren(baseRows);
    const week = 7*86400000, offset = 3*3600000;
    const today = new Date(Date.now()-offset);
    const monday = Date.UTC(today.getUTCFullYear(),today.getUTCMonth(),today.getUTCDate()-(today.getUTCDay()+6)%7)+offset;
    const calendar = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeZone:zone});
    const rows = document.createDocumentFragment();
    const inBase = item => !trendBase.value || firstPrefixDigit(item.prefix)===trendBase.value;
    const opened = [...pending,...resolved].filter(inBase);
    const closed = resolved.filter(inBase);
    for (let index=0;index<4;index++) {
      const from = monday-index*week, to = from+week;
      const added = opened.filter(item=>item.first>=from && item.first<to).length;
      const done = closed.filter(item=>item.closed>=from && item.closed<to).length;
      const row = rows.appendChild(document.createElement('tr'));
      addText(row.insertCell(),'span',calendar.format(from)+(index===0?' · Semana atual':''));
      addText(row.insertCell(),'strong',added);
      addText(row.insertCell(),'strong',done);
      const balance = (added>done?'+':'')+(added-done);
      addText(row.insertCell(),'strong',balance);
      trendData.push([calendar.format(from),added,done,balance]);
    }
    get('trend-rows').replaceChildren(rows);
    const base = bases.find(([code])=>code===trendBase.value)?.[1] || 'Todas as bases';
    reports.overview = records.size ? {title:'Relatório de pendências por base',summary:'Comparativo da frota e evolução das últimas quatro semanas',
      tables:[
        {title:'Pendências em aberto por base',columns:['Base','Em aberto'],widths:[125,55],rows:baseData},
        {title:'Evolução semanal · '+base,columns:['Semana iniciada em','Novas pendências','Resolvidas','Saldo'],widths:[60,50,40,30],rows:trendData}
      ]} : null;
    get('download-overview-pdf').disabled = !reports.overview;
  }

  function showVehicle(prefix) {
    const record = latest.get(prefix);
    if (!record) return;
    const failed = item => ['Não Conforme','Problema'].includes(item.value);
    get('vehicle-title').textContent = prefix;
    const results = record.results.filter(item=>currentChecklistItem(currentCatalog,item,prefix));
    const failures = results.filter(failed).length;
    get('vehicle-summary').textContent = date.format(record.at)+' · '+results.length+' itens conferidos · '+
      failures+' '+(failures===1?'não conformidade':'não conformidades')+
      (String(record.km ?? '').trim() && Number.isSafeInteger(Number(record.km)) ? ' · Odômetro '+number.format(Number(record.km))+' km' : '');
    const rows = document.createDocumentFragment();
    for (const item of results.sort((a,b)=>Number(failed(b))-Number(failed(a)))) {
      const entry = rows.appendChild(document.createElement('li'));
      addText(entry,'strong',item.title || 'Item sem nome');
      const value = failed(item)?'Não conforme':item.value==='OK'?'Conforme':item.value;
      addText(entry,'span',value || 'Sem resultado',failed(item)?'line critical':'line');
      if (!item.general && item.found!=null) addText(entry,'span',item.expected==null ? 'Quantidade encontrada: '+item.found
        : item.found+' de '+item.expected+' exigidos','line');
      if (shortage(item)) addText(entry,'span',shortage(item)+' a repor','line age');
      if (item.note) addText(entry,'span',item.note,'line');
    }
    get('vehicle-results').replaceChildren(rows);
    if (!vehicleDialog.open) vehicleDialog.showModal();
  }

  let historyPartial = false, attendanceSnapshot = null, attendanceRefreshFailed = false;
  function renderMissingChecklists() {
    if (kmView || get('attendance').hidden) return;
    const target=get('attendance-rows'), table=get('attendance-table'), summary=get('attendance-summary');
    const download=get('download-attendance-pdf');
    download.disabled=true;
    delete reports.attendance;
    target.replaceChildren();
    if (historyPartial) {
      table.hidden=true;
      summary.textContent='Aguarde a leitura do histórico para identificar as viaturas sem checklist.';
      return;
    }
    const now=attendanceSnapshot?.at ?? Date.now(), cities=new Map(bases);
    if (!demo && !attendanceSnapshot) {
      table.hidden=true;
      summary.textContent=refreshing?'Conferindo os checklists na base…':'Não foi possível confirmar a lista. Use Atualizar agora para consultar a base.';
      return;
    }
    const missing=demo ? missingDailyChecklists(budgetVehicles,records.values(),now,attendanceBase.value) :
      attendanceSnapshot.rows.filter(({prefix})=>!attendanceBase.value||firstPrefixDigit(prefix)===attendanceBase.value);
    const rows=document.createDocumentFragment(), reportRows=[];
    for (const {prefix,record} of missing) {
      const row=rows.appendChild(document.createElement('tr'));
      const prefixCell=row.insertCell();
      if (record) prefixCell.append(vehicleButton(prefix));
      else addText(prefixCell,'strong',prefix);
      const city=cities.get(firstPrefixDigit(prefix))||'Base não identificada';
      const last=record?date.format(record.at):'Sem checklist recebido';
      const age=record?elapsedTime(now-record.at):'—';
      const incoming=record?.incoming && !record.solo && record.mode!=='absent'?record.incoming:'—';
      addText(row.insertCell(),'span',city);
      addText(row.insertCell(),'span',last);
      addText(row.insertCell(),'strong',age,'age');
      addText(row.insertCell(),'span',incoming);
      reportRows.push([prefix,city,last,age,incoming]);
    }
    target.replaceChildren(rows);
    table.hidden=!missing.length;
    if (reportRows.length) {
      reports.attendance={title:'Viaturas sem checklist diário',
        summary:'Base: '+(cities.get(attendanceBase.value)||'Todas')+' · '+reportRows.length+' na lista · Prazo: 12 h · Consulta: '+date.format(now),
        tables:[{title:'Registros sincronizados',columns:['Viatura','Base','Última conferência','Tempo','Recebeu na última troca'],
          widths:[23,32,42,23,60],rows:reportRows}]};
      download.disabled=false;
    }
    summary.textContent=missing.length===1?'1 viatura na lista':missing.length?
      number.format(missing.length)+' viaturas na lista':'Nenhuma viatura sem checklist para esta base.';
    if (!demo && (refreshing || attendanceRefreshFailed)) {
      summary.textContent += ' · Consulta de '+clock.format(now)+(refreshing?' · Atualizando…':' · Atualização indisponível');
    }
  }

  function render() {

    get('affected').textContent = new Set(pending.map(item=>item.prefix)).size;
    get('pending').textContent = pending.length;
    get('dashboard').hidden = false;
    get('gate').hidden = true;
    get('refresh-now').hidden = demo;
    if (!vehicleDialog.open) {
      renderMileage();
      renderOperatorMileage();
      renderBudget();
      if (kmView && !get('km-loading').hidden) { get('budget-pdf').disabled=true; get('budget-excel').disabled=true; }
      if (!kmView) {
        renderRows();
        renderMaterials();
        renderResolved();
        renderOverview();
        renderMissingChecklists();
      }
    }
  }

  function status(message,stale = false) {
    get('sync-state').textContent = message;
    get('sync-state').classList.toggle('stale',stale);
  }

  function loadRecords(nextRecords) {
    const history=nonconformityHistory(nextRecords.values());
    const applicable=item=>currentChecklistItem(currentCatalog,item,item.prefix);
    pending=history.pending.filter(applicable);
    resolved=history.resolved.filter(applicable);
    latest = new Map();
    for (const record of nextRecords.values()) {
      const prior = latest.get(record.prefix);
      if (record.mode!=='deferred' && (!prior || record.at>prior.at || (record.at===prior.at && record.id>prior.id))) latest.set(record.prefix,record);
    }
    records = nextRecords;
  }

  const dashboardCacheKey=kmView?'checklist-der-km-v5':'checklist-der-panel-v6';
  function mileageProgress(message) {
    const notice=get('km-loading');
    notice.textContent=message||'';
    notice.hidden=!message;
    if (message) {
      for (const id of ['download-km-pdf','budget-pdf','budget-excel']) get(id).disabled=true;
    }
  }
  function restoreMileage(scope) {
    try {
      const stored=JSON.parse(sessionStorage.getItem(dashboardCacheKey));
      if (stored?.scope!==scope || !Array.isArray(stored.records) || !Number.isFinite(stored.syncedAt)) return false;
      const cached=new Map(stored.records.map(record=>[record.id,{...record,results:kmView?[]:record.results||[]}]));
      loadRecords(cached);
      checkpoint=stored.checkpoint;
      syncedAt=stored.syncedAt;
      return true;
    } catch { return false; }
  }
  function cacheMileage(scope) {
    try {
      const rows=[...records.values()].map(({id,prefix,at,mode,solo,prior,km,results,incoming,outgoing})=>({id,prefix,at,mode,solo,prior,km,incoming,outgoing,...(kmView?{}:{results})}));
      sessionStorage.setItem(dashboardCacheKey,JSON.stringify({scope,syncedAt,checkpoint,records:rows}));
    } catch { /* The panel remains usable without a browser cache. */ }
  }

  function panelRecord(record) {
    const raw=record.inspected || record.exchange || record.at;
    const at=typeof raw==='number'?raw:Date.parse(raw);
    if (!Number.isFinite(at)) return null;
    const results=(kmView?[]:Array.isArray(record.results)?record.results:[]).map(
      ({id,title,critical,value,expected,found,note})=>({id,title,critical,value,expected,found,note}));
    return {id:record.id,prefix:record.prefix,at,results,mode:record.mode,solo:record.solo,prior:record.prior,km:record.km,incoming:record.incoming,outgoing:record.outgoing};
  }

  async function readChecklistArchive(user) {
    if (!user.email) return null;
    const key=':'+user.email+':'+(user.prefix||'')+':'+user.role;
    try {
      const saved=JSON.parse(localStorage.getItem('checklist-cloud-data-v1'+key));
      const head=saved?.dailyReadingRevision===3 ? saved.historyCheckpoint : null;
      if (!head) return null;
      const rows=await new Promise((resolve,reject)=>{
        const opening=indexedDB.open('der-checklist-daily-history'+key);
        opening.onupgradeneeded=()=>opening.transaction.abort();
        opening.onerror=()=>reject(opening.error);
        opening.onsuccess=()=>{
          const db=opening.result;
          if (!db.objectStoreNames.contains('records')) { db.close(); resolve([]); return; }
          const tx=db.transaction('records','readonly');
          const request=tx.objectStore('records').getAll();
          tx.oncomplete=()=>{db.close();resolve(request.result);};
          tx.onabort=()=>{db.close();reject(tx.error);};
        };
      });
      const valid=rows.filter(record=>record.cloudSaved && (!user.prefix||record.prefix===user.prefix)).map(panelRecord).filter(Boolean);
      return valid.length ? {head,records:new Map(valid.map(record=>[record.id,record]))} : null;
    } catch { return null; }
  }

  async function refresh() {
    if (refreshing) return;
    const active = session();
    if (!active) {
      status('Painel com acesso restrito');
      hideData('Entre com seu e-mail autorizado para ver a situação da frota.','login');
      return;
    }
    refreshing = true;
    attendanceRefreshFailed = false;
    renderMissingChecklists();
    get('refresh-now').disabled = true;
    let step='acesso e catálogo';
    try {
      if (sessionToken!==active.token) {
        hideData('Validando a sessão do Checklist DER.');
        sessionToken = active.token;
        accessScope = null;
      }
      const savedCheckpoint=checkpoint;
      // Start the incremental read while access and catalog are checked.
      const incremental=savedCheckpoint ? rpc(active.token,'listRecords',{cursor:null,checkpoint:savedCheckpoint})
        .then(data=>({data}),error=>({error})) : null;
      const bootstrap=await rpc(active.token,'bootstrap',{version:budgetVersion,readOdometerCorrections:true});
      if(session()?.token!==active.token)return;
      const user=bootstrap.user;
      if (!permitted(user)) {
        status('Painel com acesso restrito');
        hideData('Entre com uma conta de Administração, Gestão ou Engenharia.','login');
        return;
      }
      const scope = JSON.stringify([user.role,user.prefix]);
      if (accessScope!==scope) {
        hideData('Carregando os registros disponíveis para este acesso.');
        accessScope = scope;
      }
      budgetAllowed=permitted(user);
      switchView.hidden=!kmView;
      if (bootstrap.catalog && !kmView) {
        currentCatalog=new Map((bootstrap.catalog.items||[]).map(item=>[item.id,item]));
        materialPhotos=new Map((bootstrap.catalog.items||[]).filter(item=>
          typeof item.photo==='string' && /^data:image\/(jpeg|png|webp);base64,/i.test(item.photo))
          .map(item=>[item.id,item.photo]));
      }
      if(bootstrap.catalog){budgetVehicles=(bootstrap.catalog.vehicles||[]).filter(vehicle=>!user.prefix||vehicle.prefix===user.prefix).map(({prefix,plate,active,kmBudget,odometerChanges})=>({prefix,plate,active,kmBudget,odometerChanges}));budgetVersion=bootstrap.catalog.version}
      const mileageScope=user.email ? JSON.stringify([user.email,scope]) : null;
      if (mileageScope && !syncedAt && restoreMileage(mileageScope)) {
        render();
        if (kmView) mileageProgress('Últimos dados recebidos às '+clock.format(syncedAt)+'. Buscando atualizações.');
        status('Atualizando · últimos dados de '+clock.format(syncedAt));
      }
      if (!checkpoint) {
        const archived=await readChecklistArchive(user);
        if(session()?.token!==active.token)return;
        if (archived) {
          loadRecords(archived.records);
          checkpoint=archived.head;
          render();
          status('Exibindo histórico salvo neste navegador · atualizando pelo Drive.');
        }
      }
      if (!syncedAt && !checkpoint) status('Lendo o histórico do Checklist Diário…');
      let batches=0;
      let cursor = null, head;
      const nextRecords = historyPartial ? new Map() : new Map(records);
      do {
        step='histórico';
        const prefetched=cursor===null && incremental && checkpoint===savedCheckpoint ? await incremental : null;
        if (prefetched?.error) throw prefetched.error;
        const batch = prefetched?.data ?? await rpc(active.token,'listRecords',{cursor,checkpoint:checkpoint ?? null});
        if (session()?.token!==active.token) return;
        head ??= batch.records[0]?.record.id;
        for (const {kind,record} of batch.records) {
          if (kind!=='daily') continue;
          const row=panelRecord(record);
          if (row) nextRecords.set(row.id,row);
        }
        cursor = batch.cursor;
        if (!kmView && !checkpoint && cursor>0) get('gate-message').textContent='Lendo o histórico · '+nextRecords.size+' checklists recebidos.';
        if (!syncedAt && !checkpoint && cursor>0 && nextRecords.size && (++batches===1 || batches%8===0)) {
          historyPartial = true;
          mileageProgress('Dados parciais · '+nextRecords.size+' checklists recebidos. Carregando o restante em segundo plano.');
          loadRecords(new Map(nextRecords));
          render();
        }
      } while (cursor>0);
      for(const correction of bootstrap.odometerCorrections||[]){
        const record=nextRecords.get(correction.id);
        if(record?.prefix===correction.prefix)nextRecords.set(record.id,{...record,km:correction.km});
      }
      loadRecords(nextRecords);
      checkpoint = head ?? checkpoint;
      syncedAt = Date.now();
      if (mileageScope) cacheMileage(mileageScope);
      historyPartial = false;
      mileageProgress('');
      attendanceSnapshot = {at:syncedAt,rows:missingDailyChecklists(budgetVehicles,records.values(),syncedAt)};
      status('Atualizado às '+clock.format(syncedAt)+' · atualização automática a cada 60 s');
      render();
    } catch (error) {
      attendanceRefreshFailed = true;
      console.warn('Painel DER · etapa '+step,error);
      if (/acesso|sessão|token|entre novamente/i.test(error.message)) {
        status('Sessão indisponível',true);
        hideData('Entre novamente para acessar o painel.','login');
      } else {
        status(syncedAt?'Sem atualização · últimos dados recebidos às '+clock.format(syncedAt):'Não foi possível consultar a base.',true);
        if (historyPartial) mileageProgress('Dados parciais. Use o botão de atualização para retomar a leitura.');
        else if (!syncedAt) hideData('Confira a conexão e tente atualizar o painel.','retry');
        else if (kmView) mileageProgress('Exibindo os últimos dados recebidos. Não foi possível atualizar agora.');
      }
    } finally {
      refreshing = false;
      get('refresh-now').disabled = false;
      renderMissingChecklists();
    }
  }

  function submit(form, action) {
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('[type=submit]');
      button.disabled = true;
      try { await action(new FormData(form)); }
      catch (error) { get('gate-message').textContent = error.message || 'Não foi possível entrar.'; }
      finally { button.disabled = false; }
    };
  }
  submit(requestForm,async data=>{
    const address = data.get('email').trim().toLowerCase();
    await rpc(null,'requestCode',{email:address});
    email = address;
    hideData('Se o endereço estiver autorizado, você receberá um código por e-mail.','login');
    verifyForm.elements.code.focus();
  });
  submit(verifyForm,async data=>{
    const access = await rpc(null,'verifyCode',{email,code:data.get('code')});
    verifyForm.reset();
    email = null;
    if (!permitted(access.user)) {
      hideData('Esta conta não tem acesso ao painel. Use um e-mail autorizado.','login');
      return;
    }
    const {user,token,expires} = access;
    localStorage.setItem(sessionKey,JSON.stringify({user,token,expires}));
    await refresh();
  });
  get('change-email').onclick = () => {
    email = null;
    verifyForm.reset();
    hideData('Informe o e-mail autorizado para o painel.','login');
    requestForm.elements.email.focus();
  };
  get('retry').onclick = refresh;
  async function downloadReport(button, error, filename, create, hasData) {
    const activeToken = sessionToken;
    if (historyPartial) {
      error.textContent = 'Aguarde a leitura completa do histórico para baixar o relatório.';
      error.hidden = false;
      return;
    }
    button.disabled = true;
    error.hidden = true;
    try {
      const Pdf = window.jspdf?.jsPDF;
      if (!Pdf) throw Error('O gerador de PDF não carregou. Atualize a página e tente novamente.');
      const logo = document.querySelector('.brand img');
      await logo.decode();
      if (get('dashboard').hidden || sessionToken!==activeToken) return;
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 152;
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0,0,200,152);
      const scale = Math.min(200/logo.naturalWidth,152/logo.naturalHeight);
      const width = logo.naturalWidth*scale, height = logo.naturalHeight*scale;
      context.drawImage(logo,(200-width)/2,(152-height)/2,width,height);
      const now = Date.now();
      const pdf = create(Pdf,{logo:canvas.toDataURL('image/jpeg',0.94),now,demo,date:value=>date.format(value)});
      const day = new Intl.DateTimeFormat('sv-SE',{timeZone:zone}).format(now);
      pdf.save((demo?'DEMO-':'')+'DER-'+filename+'-'+day+'.pdf');
    } catch (cause) {
      error.textContent = cause.message || 'Não foi possível gerar o PDF.';
      error.hidden = false;
    } finally {
      button.disabled = !hasData();
    }
  }
  get('download-pdf').onclick = () => {
    const items = filteredPending();
    return downloadReport(get('download-pdf'),get('pdf-error'),'nao-conformidades',
      (Pdf,options)=>nonconformityPdf(Pdf,items,{...options,photos:materialPhotos}),()=>filteredPending().length);
  };
  get('download-km-pdf').onclick = () => {
    const data = mileagePeriod(get('km-period').value,Date.now());
    const base = bases.find(([code])=>code===kmBase.value)?.[1] || 'Todas as bases';
    return downloadReport(get('download-km-pdf'),get('km-pdf-error'),'quilometragem-da-frota',
      (Pdf,options)=>mileagePdf(Pdf,data,{...options,base}),()=>mileagePeriod(get('km-period').value,Date.now()).totals.length);
  };
  for (const [key,filename] of [['materials','reposicao'],['resolved','resolucoes'],['overview','visao-por-base'],['attendance','viaturas-sem-checklist'],['operator-km','quilometragem-por-operador']]) {
    const button = get('download-'+key+'-pdf'), error = get(key+'-pdf-error');
    button.onclick = () => {
      const report = reports[key];
      if (report) return downloadReport(button,error,filename,(Pdf,options)=>panelTablePdf(Pdf,report,options),()=>reports[key]);
    };
  }
  get('refresh-now').onclick = refresh;
  get('previous').onclick = () => { page--; renderRows(); };
  get('next').onclick = () => { page++; renderRows(); };
  const updateFilters = () => { page = 0; renderRows(); };
  search.oninput = updateFilters;
  filter.onchange = updateFilters;
  pendingBase.onchange = updateFilters;
  if (pendingCategory) pendingCategory.onchange = updateFilters;
  trendBase.onchange = renderOverview;
  attendanceBase.onchange = renderMissingChecklists;
  get('km-period').onchange = renderMileage;
  kmBase.onchange = renderMileage;
  operatorBase.onchange=get('operator-km-period').onchange=renderOperatorMileage;
  get('budget-search').oninput=renderBudget;budgetBase.onchange=budgetCategory.onchange=renderBudget;
  get('open-km-month').onclick = () => {
    get('km-period').value = 'month';
    kmBase.value = '';
    renderMileage();
    const mileage = get('mileage');
    activateTab(get('tab-mileage'));
    mileage.scrollIntoView({block:'start'});
    get('km-period').focus({preventScroll:true});
  };
  get('material-search').oninput = renderMaterials;
  get('resolved-period').onchange = renderResolved;
  get('resolved-search').oninput = renderResolved;
  const allTabs = [...get('sections').querySelectorAll('[role="tab"]')];
  const tabs = kmView ? allTabs.filter(tab=>['tab-mileage','tab-operator-mileage','tab-km-balance'].includes(tab.id)) : allTabs;
  if (kmView) {
    for (const tab of allTabs) {
      if (tabs.includes(tab)) continue;
      tab.hidden = true;
      tab.setAttribute('aria-selected','false');
      tab.tabIndex = -1;
      get(tab.getAttribute('aria-controls')).hidden = true;
    }
    activateTab(get('tab-mileage'));
  }
  function activateTab(selected) {
    for (const tab of tabs) {
      const active = tab===selected;
      tab.setAttribute('aria-selected',String(active));
      tab.tabIndex = active?0:-1;
      get(tab.getAttribute('aria-controls')).hidden = !active;
    }
    if (selected.id==='tab-attendance') renderMissingChecklists();
    if (selected.id==='tab-operator-mileage') renderOperatorMileage();
  }
  for (const [index,tab] of tabs.entries()) {
    tab.onclick = () => activateTab(tab);
    tab.onkeydown = event => {
      const positions = {ArrowLeft:(index+tabs.length-1)%tabs.length,ArrowRight:(index+1)%tabs.length,Home:0,End:tabs.length-1};
      if (!Object.hasOwn(positions,event.key)) return;
      event.preventDefault();
      const target = tabs[positions[event.key]];
      activateTab(target);
      target.focus();
    };
  }
  get('clear-filters').onclick = () => { search.value = ''; filter.value = 'all'; pendingBase.value = ''; if (pendingCategory) pendingCategory.value = ''; updateFilters(); search.focus(); };
  vehicleDialog.addEventListener('close',()=>{
    if (!get('dashboard').hidden) {
      renderRows();
      renderMaterials();
      renderResolved();
      renderMileage();
      renderBudget();
      renderOverview();
    }
  });
  if (demo) {
    get('demo-notice').hidden = false;
    const demoRecords=demonstrationRecords(Date.now());
    loadRecords(new Map(demoRecords.map(record=>[record.id,record])));
    budgetAllowed=true;budgetVehicles=[...new Set(demoRecords.map(row=>row.prefix))].map(prefix=>({prefix,active:true}));
    budgetVehicles.push({prefix:'DEMO-501',active:true});
    status('Fonte da demonstração: registros fictícios.');
    render();
    return;
  }
  window.addEventListener('storage',event=>{
    if (event.key!==null && event.key!==sessionKey) return;
    if (session()?.token!==sessionToken) hideData('A sessão mudou. Atualizando acesso…');
    refresh();
  });
  setInterval(refresh,60000);
  refresh();
}
