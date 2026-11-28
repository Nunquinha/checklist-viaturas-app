/* Exports the currently filtered km table; no additional account data is fetched. */
window.ChecklistPanelExport=(()=>{
  const headers=['Viatura','Período do limite','Limite (km)','Contrato (km)','Disponíveis (km)','km/dia','Recorte (km)','Situação'];
  function pdf(rows,filters,logo){
    const doc=new window.jspdf.jsPDF({orientation:'landscape',unit:'mm',format:'a4',compress:true});
    const widths=[23,41,24,25,26,25,28,77],left=14;let y=0;
    const emitted=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date());
    doc.setProperties({title:'km disponível por viatura - DER',author:'DER'});
    function heading(){
      if(logo)doc.addImage(logo,'JPEG',14,10,20,16);
      doc.setTextColor(32,61,48);doc.setFont('helvetica','bold');doc.setFontSize(12);
      doc.text('DER / SP - CONTROLE DE QUILOMETRAGEM',40,17);
      doc.setFontSize(17);doc.text('km disponível por viatura',40,26);
      doc.setFont('helvetica','normal');doc.setFontSize(9);
      doc.text('Emitido em '+emitted+' | '+rows.length+' viaturas',14,36);
      doc.text(doc.splitTextToSize(filters,265).slice(0,2),14,42);
      y=53;doc.setFillColor(32,61,48);doc.rect(left,y,269,9,'F');doc.setTextColor(255,255,255);doc.setFont('helvetica','bold');doc.setFontSize(8);
      let x=left;headers.forEach((h,i)=>{doc.text(h,x+2,y+6);x+=widths[i]});y+=9;
    }
    heading();
    rows.forEach((row,index)=>{
      doc.setFont('helvetica','normal');doc.setFontSize(9);
      const lines=row.map((v,i)=>doc.splitTextToSize(String(v),widths[i]-4));
      const height=Math.max(11,...lines.map(v=>v.length*4+5));
      if(y+height>190){doc.addPage();heading()}
      doc.setFillColor(...(index%2?[241,246,243]:[255,255,255]));doc.rect(left,y,269,height,'F');
      doc.setTextColor(32,61,48);let x=left;lines.forEach((v,i)=>{doc.text(v,x+2,y+5);x+=widths[i]});
      doc.setDrawColor(210,223,215);doc.line(left,y+height,283,y+height);y+=height;
    });
    const count=doc.getNumberOfPages();for(let i=1;i<=count;i++){doc.setPage(i);doc.setFontSize(8);doc.setTextColor(86,103,93);doc.text('DER / SP | Saldo contratual de km',14,201);doc.text(i+' / '+count,283,201,{align:'right'})}
    return new Uint8Array(doc.output('arraybuffer'));
  }
  function download(bytes,type,name){const url=URL.createObjectURL(new Blob([bytes],{type})),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000)}
  function mount(){
    const get=id=>document.getElementById(id);
    const app=Boolean(get('km-balance-pdf')),prefix=app?'km-balance':'budget';
    const body=get(prefix+'-rows'),screen=get(app?'km-saldo':'dashboard');
    if(!body || !screen)return;
    const order=app?[0,4,2,3,1,5,6,7]:[0,1,2,3,4,5,6,7];
    const rows=()=>[...body.rows].filter(row=>row.cells.length===headers.length)
      .map(row=>order.map(index=>row.cells[index].innerText.trim()));
    const buttons=app?[['pdf',get('km-balance-pdf')]]:[['pdf',get('budget-pdf')],['excel',get('budget-excel')]];
    const allowed=()=>!screen.hidden && body.dataset.partial!=='true' && rows().length>0;
    const update=()=>{for(const [,button] of buttons)button.disabled=!allowed()};
    const observer=new MutationObserver(update);
    observer.observe(body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-partial']});
    observer.observe(screen,{attributes:true,attributeFilter:['hidden']});update();
    for(const [kind,button] of buttons)button.onclick=async()=>{
      if(!allowed())return;
      button.disabled=true;
      try{
        const selected=rows(),base=get(prefix+'-base'),period=get(prefix+'-period');
        const filter='Base: '+base.selectedOptions[0].text+' | Busca: '+(get(prefix+'-search').value.trim()||'Todas as viaturas')+
          ' | Recorte: '+period.selectedOptions[0].text+' (horário de Brasília)';
        if(kind==='excel'){
          const numeric=selected.map(row=>row.map((v,i)=>i>=2&&i<=6&&/^-?[\d.]+(?:,\d+)? km(?:\/dia)?/.test(v)?Number(v.split(' km')[0].replaceAll('.','').replace(',','.')):v));
          const columns=headers.map((label,i)=>i===6?period.selectedOptions[0].text+' (km)':label);
          download(createWorkbook('km disponível',columns,numeric),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','DER-km-disponivel.xlsx');
        }else{
          const response=await fetch('logo-der.jpg');if(!response.ok)throw Error('Não foi possível carregar o logo DER.');
          download(pdf(selected,filter,new Uint8Array(await response.arrayBuffer())),'application/pdf','DER-km-disponivel.pdf');
        }
      }catch(error){alert('Não foi possível gerar o arquivo: '+error.message)}finally{update()}
    };
  }
  return {pdf,mount};
})();
if(typeof document!=='undefined')ChecklistPanelExport.mount();
