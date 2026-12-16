(() => {
  const googleBridge = window.google?.script?.run;
  const remoteEndpoint = document.querySelector('meta[name="checklist-endpoint"]')?.content;
  if (!googleBridge && !remoteEndpoint) return;

  const SESSION_KEY = 'checklist-cloud-session-v1';
  const blank = () => ({vehicles:[],items:[],operators:[],records:[],version:0,dirty:false});
  const nav = [...document.querySelectorAll('nav [data-page]')];
  const account = byId('cloud-account');
  const login = byId('cloud-login');
  const requestForm = byId('request-code');
  const verifyForm = byId('verify-code');
  const syncButton = byId('sync-cloud');
  const logoutButton = byId('cloud-logout');
  const accessForm = byId('access-form');
  const accessList = byId('access-list');
  let session, email, syncing = false, scheduled = false, syncRequested = false;
  let retryTimer, retryDelay = 5000;
  let queueRequest = 0;
  let savedNotice = '';
  let dailyReceipt = null;
  let requestedUpdate=0, applyingUpdate=false;
  const updateKey='checklist-der-applied-update-v1';
  const updateBanner=byId('fleet-update-banner'), updateButton=byId('fleet-update-apply');

  function updateWouldInterruptWork() {
    return Boolean(handoverStarted || fortnightStarted || incidentFields.description.value.trim() ||
      incidentFields.operator.value || incidentFields.coverage.checked || incidentFields.photos.files.length || incidentPads.operator?.ink ||
      byId('save-incident').disabled || byId('report-print').hidden===false || document.querySelector('dialog[open]'));
  }

  async function applyFleetUpdate() {
    if (!active() || !requestedUpdate || applyingUpdate || syncing || !navigator.onLine || updateWouldInterruptWork()) return;
    const command=requestedUpdate, accountKey=suffix();
    applyingUpdate=true;
    updateButton.disabled=true;
    try {
      const registration=await navigator.serviceWorker?.getRegistration();
      if (registration) await registration.update();
      if (!active() || suffix()!==accountKey || !navigator.onLine || updateWouldInterruptWork()) return;
      localStorage.setItem(updateKey,String(command));
      location.reload();
    } catch {
      updateButton.disabled=false;
    } finally {
      applyingUpdate=false;
      renderFleetUpdate();
    }
  }
  function renderFleetUpdate() {
    const pending=active() && requestedUpdate>Number(load(updateKey,0));
    updateBanner.hidden=!pending;
    if (!pending) return;
    const busy=updateWouldInterruptWork();
    updateButton.disabled=applyingUpdate || syncing || busy || !navigator.onLine;
    if (busy) byId('fleet-update-message').textContent='Atualização solicitada. Termine o preenchimento antes de atualizar.';
    else if (!navigator.onLine) byId('fleet-update-message').textContent='Atualização solicitada. Aguarde o sinal voltar.';
    else if (!applyingUpdate) byId('fleet-update-message').textContent='Atualização solicitada pela Administração.';
  }
  updateButton.onclick=applyFleetUpdate;
  byId('fleet-update-send').onclick=async event=>{
    if (!active() || !session.user.owner) return;
    if (!confirm('Enviar o comando de atualização para todos os aparelhos do Checklist DER?')) return;
    const button=event.currentTarget, result=byId('fleet-update-result');
    button.disabled=true;
    try {
      const response=await rpc('requestAppUpdate');
      requestedUpdate=response.appUpdateCommand;
      renderFleetUpdate();
      result.textContent='Comando enviado. Os aparelhos recebem quando estiverem online e sincronizarem.';
    } catch (failure) { result.textContent=failure.message; }
    finally { button.disabled=false; }
  };

  function rpc(action,body = {},token = session?.token) {
    const request = {action,body,token:token || null};
    if (!googleBridge) return fetch(remoteEndpoint,{
      method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},
      credentials:'omit',cache:'no-store',redirect:'follow',
      body:JSON.stringify(request),signal:AbortSignal.timeout(40000)
    }).then(response=>{
      if (!response.ok) throw new Error();
      return response.json();
    }).catch(()=>{
      throw new Error('Conexão indisponível. Os registros pendentes continuam neste aparelho.');
    }).then(unwrap);
    return new Promise((resolve,reject) => {
      googleBridge.withSuccessHandler(resolve)
        .withFailureHandler(() => reject(new Error('Conexão indisponível. Os registros pendentes continuam neste aparelho.')))
        .checklistRpc(request);
    }).then(unwrap);
  }
  function unwrap(response) {
    if (response?.ok) return response.data;
    throw new Error(response?.error || 'Resposta inesperada da base central.');
  }

  function error(message = '') {
    byId('cloud-error').hidden = !message;
    byId('cloud-error').textContent = message;
  }

  function load(key,fallback) {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; }
    catch { return fallback; }
  }

  const suffix = () => session ? ':'+session.user.email+':'+(session.user.prefix || '')+':'+session.user.role : '';
  let archivedSuffix = null;
  const write = next => {
    const accountKey = suffix();
    const records = archivedSuffix===accountKey ? next.records.filter(record=>!record.cloudSaved) : next.records;
    localStorage.setItem('checklist-cloud-data-v1'+accountKey,JSON.stringify({...next,records}));
  };

  async function dailyHistory(accountKey,entries) {
    const db = await new Promise((resolve,reject)=>{
      const request = indexedDB.open('der-checklist-daily-history'+accountKey,1);
      request.onupgradeneeded = () => request.result.createObjectStore('records',{keyPath:'id'});
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve,reject)=>{
        const transaction = db.transaction('records','readwrite');
        const records = transaction.objectStore('records');
        for (const entry of entries) records.put(entry);
        const list = archivedSuffix===accountKey ? null : records.getAll();
        transaction.oncomplete = () => resolve(list?.result);
        transaction.onabort = () => reject(transaction.error || Error('Não foi possível guardar o histórico neste navegador.'));
      });
    } finally { db.close(); }
  }

  async function restoreDailyHistory(accountKey) {
    if (archivedSuffix===accountKey) return;
    const retained = isVehicleSession() ? [] : await dailyHistory(accountKey,state.records.filter(record=>record.cloudSaved));
    if (suffix()!==accountKey || !active()) throw Error('A conta mudou durante a sincronização.');
    const records = new Map(retained.map(record=>[record.id,record]));
    for (const record of state.records) {
      if (!isVehicleSession() || !record.cloudSaved) records.set(record.id,record);
    }
    const next = {...state,records:[...records.values()].sort((a,b)=>b.id.localeCompare(a.id))};
    archivedSuffix = accountKey;
    try { write(next); }
    catch (error) { archivedSuffix=null; throw error; }
    state = next;
  }

  const active = () => Boolean(session?.token && (session.expires>Date.now() ||
    (session.user.role==='vehicle' && session.expires===null)));
  const readingOnly = () => ['viewer','engineer'].includes(session?.user.role);
  const isCco = () => session?.user.role==='cco';
  const isVehicleSession = () => session?.user.role==='vehicle';
  const catalogPages = ['viaturas','cadastros','operadores','km-saldo'];
  const canEditCatalog = () => Boolean(session?.user.admin || session?.user.role==='engineer');
  const canOpen = page => {
    if (!active()) return false;
    if (isCco()) return page==='viaturas';
    if (isVehicleSession()) return ['troca','quinzenal','ocorrencias'].includes(page);
    if (page==='acessos') return Boolean(session.user.owner);
    if (readingOnly()) return ['historico','historico-quinzenal'].includes(page) ||
      (session.user.role==='engineer' && (catalogPages.includes(page) || ['troca','ocorrencias','quinzenal'].includes(page))) ||
      (page==='historico-ocorrencias' && session.user.role==='viewer');
    return canEditCatalog() || !catalogPages.includes(page);
  };
  function persist(previous,next) {
    if (!active()) throw new Error('Entre novamente para registrar ou editar.');
    const changed = ['vehicles','items','operators'].some(key=>previous[key]!==next[key]);
    if (changed && !canEditCatalog()) throw new Error('Este perfil não pode atualizar cadastros.');
    next.dirty = Boolean(previous.dirty || changed);
    if (changed && !previous.dirty) next.catalogBase=ChecklistCatalogSync.snapshot(previous);
    write(next);
    if (changed) {
      updateStatus('Cadastros salvos no aparelho · aguardando envio','offline');
      setTimeout(refreshPendingQueue,0);
    }
    schedule();
  }

  function schedule() {
    if (!active()) return;
    if (syncing) { syncRequested=true; return; }
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; sync(); },250);
  }

  async function applyOdometerCorrections(accountKey,corrections) {
    const byId=new Map(corrections.map(correction=>[correction.id,correction]));
    const changed=state.records.flatMap(record=>{
      const correction=byId.get(record.id);
      return record.cloudSaved && correction?.prefix===record.prefix && (!record.odometerCorrectedAt || record.odometerCorrectedAt<correction.at) && Number(record.km)!==correction.km ?
        [{...record,km:correction.km,odometerCorrectedAt:correction.at}] : [];
    });
    if (!changed.length) return;
    await dailyHistory(accountKey,changed);
    if (suffix()!==accountKey || !active()) return;
    const replacements=new Map(changed.map(record=>[record.id,record]));
    const next={...state,records:state.records.map(record=>replacements.get(record.id)??record)};
    write(next);
    state=next;
  }

  const receiptDialog = byId('checklist-notice-dialog');
  const receiptButton = byId('checklist-notice-ack');
  const retryDailyButton = byId('daily-send-retry');
  const dailySendFeedback = byId('daily-send-feedback');
  function updateDailySendFeedback(message='') {
    dailySendFeedback.textContent = message;
    dailySendFeedback.hidden = !message;
  }
  retryDailyButton.onclick = sync;
  receiptDialog.addEventListener('cancel',event=>{
    if (receiptDialog.dataset.awaitingDelivery) event.preventDefault();
  });
  receiptDialog.addEventListener('close',()=>{
    if (!receiptDialog.open && receiptDialog.dataset.dailyReceipt) restorePendingReceipt();
  });

  function restorePendingReceipt() {
    if (!active() || !isVehicleSession()) return;
    const record = state.records.find(record=>!record.cloudSaved);
    if (!record) return;
    dailyReceipt = record.id;
    showDailyReceipt(record,false);
  }

  function showDailyReceipt(record, received) {
    const title = received ? 'Checklist enviado' : 'Checklist salvo no celular';
    const detail = received
      ? 'A base recebeu o checklist. Pode seguir o turno.'
      : 'Aguardando confirmação da base. O app reenvia sozinho quando houver internet. Mesmo se fechar o app, este checklist fica salvo no celular.';
    const protocol = record.prefix+' · '+time(record.inspected)+' · Protocolo '+record.id;
    const dialog = byId('checklist-notice-dialog');
    const ownsDialog = dialog.open && dialog.dataset.dailyReceipt===record.id;
    if (!received || ownsDialog || !updateWouldInterruptWork()) {
      showChecklistNotice(title,detail,protocol);
      dialog.dataset.dailyReceipt = record.id;
      if (!received && isVehicleSession()) dialog.dataset.awaitingDelivery = 'true';
      else delete dialog.dataset.awaitingDelivery;
      receiptButton.disabled = Boolean(dialog.dataset.awaitingDelivery);
      retryDailyButton.hidden = !receiptButton.disabled;
      retryDailyButton.disabled = syncing;
      updateDailySendFeedback();
      receiptButton.textContent = receiptButton.disabled ? 'Aguardando envio…' : 'Entendi';
      if (received && ownsDialog) receiptButton.focus();
    }
    byId('daily-receipt-status').textContent = received ? 'Checklist recebido pela base' : 'Checklist salvo no celular · aguardando envio';
  }

  function recordSaved(label, record) {
    if (record) {
      dailyReceipt = record.id;
      showDailyReceipt(record,false);
      refreshPendingQueue();
      schedule();
      return;
    }
    const message = byId('notice');
    savedNotice = label+' no aparelho. '+(navigator.onLine
      ? 'Aguarde a confirmação do envio.'
      : 'Quando tiver sinal, abra o app neste mesmo aparelho.');
    message.textContent = savedNotice;
    showChecklistNotice(label,navigator.onLine
      ? 'Registro guardado neste aparelho. O envio acontece em segundo plano.'
      : 'Registro guardado neste aparelho. Abra o app com sinal para sincronizar.');
    refreshPendingQueue();
    schedule();
  }

  async function refreshPendingQueue() {
    const request = ++queueRequest, queue = byId('cloud-queue');
    if (!active()) { queue.hidden = true; return; }
    try {
      const [fortnight,incident] = await Promise.all([inspections(),incidents()]);
      if (request!==queueRequest) return;
      const count = [state.records,fortnight,incident].reduce((sum,records)=>
        sum+records.filter(record=>!record.cloudSaved).length,0);
      const parts=[];
      if(state.dirty)parts.push('Cadastros aguardando envio');
      if(count)parts.push(count===1?'1 lançamento salvo no aparelho, aguardando envio':count+' lançamentos salvos no aparelho, aguardando envio');
      syncButton.textContent = count ? 'Enviar pendentes' : 'Sincronizar';
      queue.hidden = !parts.length;
      queue.textContent = parts.join(' · ');
    } catch {
      if (request===queueRequest) queue.hidden = true;
    }
  }

  const deletedFortnightIds = new Set();
  const deletedIncidentIds = new Set();

  window.checklistCloud = {
    enabled:true,canOpen,persist,schedule,showAccess,recordSaved,
    get isCco(){ return active() && isCco(); },
    async saveVehicleReserve(vehicle,plate,change) {
      if (!active() || !isCco()) throw Error('Entre com um acesso CCO.');
      const key=suffix();
      const catalog=await rpc('saveVehicleReserve',{
        prefix:vehicle.prefix,plate,expectedPlate:vehicle.plate||'',expectedAt:vehicle.odometerChanges?.at(-1)?.at??null,
        at:change.at,exitKm:change.exitKm,entryKm:change.entryKm
      });
      if (key!==suffix() || !active()) throw Error('A conta mudou durante a troca.');
      if (catalog.version>=state.version) applyCcoCatalog(catalog);
    },
    get canReport(){ return active() && !isVehicleSession() && !isCco(); },
    get canExportExcel(){ return active() && !isVehicleSession() && !isCco(); },
    get canReadHistory(){ return active() && !isVehicleSession() && !isCco(); },
    get canCorrectOdometer(){ return active() && Boolean(session.user.owner || session.user.odometerEditor); },
    async correctOdometer(record,km,reason) {
      const key=suffix();
      const correction=await rpc('correctOdometer',{id:record.id,prefix:record.prefix,expected:Number(record.km),km,reason});
      if (key!==suffix() || !active()) throw Error('A conta mudou durante a correção.');
      await applyOdometerCorrections(key,[correction]);
      schedule();
    },
    get canDeleteCatalog(){ return active() && Boolean(session.user.owner); },
    get canDeleteFortnight(){ return active() && Boolean(session.user.owner); },
    get canDeleteIncident(){ return active() && Boolean(session.user.owner); },
    async deleteIncident({id,prefix}) {
      const currentSession = session;
      await rpc('deleteIncident',{id,prefix});
      if (session!==currentSession) return;
      deletedIncidentIds.add(id);
      await removeEvidence('incidents',[id]);
    },
    async deleteFortnight({id,prefix}) {
      const currentSession = session;
      await rpc('deleteFortnight',{id,prefix});
      if (session!==currentSession) return;
      deletedFortnightIds.add(id);
      await removeEvidence('inspections',[id]);
    },
    get isEngineerPreview(){ return active() && session.user.role==='engineer'; },
    get canFileIncident(){ return active() && !readingOnly() && !isCco(); },
    get vehicle(){ return active() ? session.user.prefix : null; },
    get storageSuffix(){ return suffix(); }
  };

  function changeSession(next,initialCatalog) {
    if (database) database.then(db=>db.close()).catch(()=>{});
    database = undefined;
    dailyReceipt = null;
    if (receiptDialog.dataset.dailyReceipt) {
      delete receiptDialog.dataset.dailyReceipt;
      delete receiptDialog.dataset.awaitingDelivery;
      receiptButton.disabled = false;
      retryDailyButton.hidden = true;
      updateDailySendFeedback();
      receiptButton.textContent = 'Entendi';
      if (receiptDialog.open) receiptDialog.close();
    }
    byId('daily-receipt-status').textContent = '';
    session = next;
    logoutButton.hidden = isVehicleSession();
    document.body.classList.toggle('cco-session',isCco());
    byId('export-pending-catalog').hidden = !active() || !canEditCatalog();
    requestedUpdate=0;
    updateBanner.hidden=true;
    savedNotice = '';
    syncButton.textContent = 'Sincronizar';
    archivedSuffix = null;
    document.body.classList.toggle('engineer-preview',window.checklistCloud.isEngineerPreview);
    clearTimeout(retryTimer);
    retryTimer = undefined;
    retryDelay = 5000;
    deletedFortnightIds.clear();
    deletedIncidentIds.clear();
    resetIncidentHistoryFilters();
    historyFilters.daily = {};
    historyFilters.fortnight = {};
    state = active() ? load('checklist-cloud-data-v1'+suffix(),blank()) : blank();
    byId('cloud-queue').hidden = true;
    refreshPendingQueue();
    if(initialCatalog&&!state.dirty) {
      state = {...state,...initialCatalog,catalogLoaded:true};
      try { write(state); } catch { /* The active session can still use this catalog in memory. */ }
    }
    login.hidden = active();
    account.hidden = !active();
    nav.forEach(button => button.hidden = !canOpen(button.dataset.page));
    fields.vehicle.disabled = fortnightFields.vehicle.disabled = Boolean(session?.user.prefix);
    // A disabled input is omitted by FormData; the record also uses the locked VTR.
    handover.reset();
    draftStatus('');
    resetIncident();
    handoverStarted = fortnightStarted = null;
    resumed = null;
    shown = [];
    byId('resuming').hidden = true;
    byId('checks').replaceChildren();
    fortnight.reset();
    buildPads([]);
    refreshFortnightPads();
    refresh();
    renderChecks();
    for (const section of document.querySelectorAll('main > section')) section.hidden = true;
    if (active()) {
      const roles = {owner:'Administração',manager:'Gestão',viewer:'Consulta',engineer:'Engenheiro',cco:'CCO'};
      byId('cloud-identity').textContent = [roles[session.user.role],session.user.prefix].filter(Boolean).join(' · ');
      byId('cloud-status').textContent = 'Aguardando sincronização';
      page(isCco()?'viaturas':readingOnly()?'historico':'troca');
      restorePendingReceipt();
      schedule();
    }
  }

  function updateStatus(text,connection='online') {
    byId('cloud-status').textContent = text;
    account.dataset.connection = connection;
    if (text==='Dados sincronizados' && savedNotice) {
      const notice = byId('notice');
      if (notice.textContent===savedNotice) notice.textContent = savedNotice.startsWith('Checklist diário concluído') ? 'Checklist diário concluído e enviado ao Drive.' : 'Lançamento enviado ao Drive.';
      savedNotice = '';
    }
  }

  function showOfflineStatus() {
    updateStatus('Sem internet · você pode preencher e salvar','offline');
  }

  function offerBudgetReview(local,remote,conflicts) {
    const button=byId('review-km-conflicts');
    if (!local.catalogBase || conflicts.some(entry=>entry.field!=='vehicles')) return false;
    const base=ChecklistCatalogSync.snapshot(local.catalogBase);
    const comparisons=[];
    for (const {id} of conflicts) {
      const previous=base.vehicles.find(row=>row.prefix===id);
      const pending=local.vehicles.find(row=>row.prefix===id);
      const central=remote.vehicles.find(row=>row.prefix===id);
      if (!previous || !pending || !central) return false;
      previous.kmBudget=central.kmBudget;
      const describe=budget=>budget
        ? 'Limite '+budget.limit+' km · inicial '+budget.initial+' km · '+budget.start+' a '+(budget.end||'sem data final')
        : 'Sem limite configurado';
      comparisons.push(id+'\nNo Drive: '+describe(central.kmBudget)+'\nNeste aparelho: '+describe(pending.kmBudget));
    }
    if (ChecklistCatalogSync.merge(base,local,remote).conflicts.length) return false;
    const accountKey=suffix();
    button.onclick=()=>{
      if (syncing || suffix()!==accountKey || !active() || state.catalogBase!==local.catalogBase ||
          ['vehicles','items','operators'].some(name=>state[name]!==local[name])) {
        schedule();
        return;
      }
      if (!confirm('Enviar os valores de km deste aparelho para as viaturas abaixo?\n\n'+comparisons.join('\n\n'))) return;
      try {
        const next={...state,catalogBase:base};
        write(next);
        state=next;
        button.hidden=true;
        schedule();
      } catch (failure) { error(failure.message); }
    };
    button.hidden=false;
    return true;
  }

  function applyCcoCatalog(catalog) {
    const next={...blank(),...catalog,catalogLoaded:true};
    write(next);
    state=next;
    refresh();
  }

  async function sync() {
    if (syncing || !active()) return;
    clearTimeout(retryTimer);
    retryTimer = undefined;
    if (!navigator.onLine) {
      showOfflineStatus();
      return;
    }
    syncing = true;
    const syncSuffix=suffix(), syncToken=session.token;
    const rpcSync=async(action,body)=>{
      const result=await rpc(action,body,syncToken);
      if(suffix()!==syncSuffix || !active())throw Error('A conta mudou durante a sincronização.');
      return result;
    };
    let dailyUploadFailure;
    async function sendDailyRecords() {
      for (const record of state.records.filter(record=>!record.cloudSaved)) {
        const {cloudSaved,...body} = record;
        try {
          const receipt = await rpcSync('saveRecord',{kind:'daily',record:body});
          const storageId = 'daily-'+record.prefix+'-'+record.id;
          if (receipt?.id!==record.id && receipt?.id!==storageId)
            throw Error('A base ainda não confirmou este checklist. O envio será tentado novamente.');
        } catch (failure) {
          if (suffix()!==syncSuffix || !active() || !navigator.onLine ||
              /^(Conexão indisponível|Acesso expirado ou removido)/.test(failure.message)) throw failure;
          dailyUploadFailure ??= failure;
          continue;
        }

        if (!isVehicleSession()) await dailyHistory(syncSuffix,[{...record,cloudSaved:true}]);
        if (suffix()!==syncSuffix || !active()) throw Error('A conta mudou durante a sincronização.');
        const next = {...state,records:state.records.map(entry=>entry.id===record.id?{...entry,cloudSaved:true}:entry)};
        write(next);
        state = next;
        if (dailyReceipt===record.id) showDailyReceipt(record,true);
      }
    }
    syncRequested = false;
    syncButton.disabled = logoutButton.disabled = retryDailyButton.disabled = true;
    if (receiptDialog.dataset.awaitingDelivery) updateDailySendFeedback('Enviando à base…');
    updateStatus('Sincronizando com o Drive…');
    error();
    byId('review-km-conflicts').hidden=true;
    let again = false;
    try {
      if (isVehicleSession()) await sendDailyRecords();
      await restoreDailyHistory(syncSuffix);
      const version = state.catalogLoaded?state.version:null;
      const {user,catalog:central,renewedSession,vehicleOdometer,odometerCorrections,appUpdateCommand} = await rpcSync('bootstrap',{
        version,rememberVehicle:true,readVehicleOdometer:isVehicleSession(),readOdometerCorrections:!isVehicleSession()
      });
      if (session.user.role!==user.role || session.user.prefix!==user.prefix) {
        const updated = {...session,user,...renewedSession};
        localStorage.setItem(SESSION_KEY,JSON.stringify(updated));
        changeSession(updated);
        again = true;
        return;
      }
      if (isCco()) {
        if (central && central.version>=state.version) applyCcoCatalog(central);
        updateStatus('Dados sincronizados');
        return;
      }
      if (renewedSession || Boolean(session.user.odometerEditor)!==Boolean(user.odometerEditor)) {
        const updated = {...session,user,...renewedSession};
        localStorage.setItem(SESSION_KEY,JSON.stringify(updated));
        session = updated;
      }
      if (isVehicleSession() && Number.isSafeInteger(vehicleOdometer?.km) && vehicleOdometer.km>=0 && Number.isFinite(vehicleOdometer.at)) {
        const previous=state.centralDailyOdometer;
        if (previous?.prefix!==user.prefix || previous.km!==vehicleOdometer.km || previous.at!==vehicleOdometer.at) {
          const next={...state,centralDailyOdometer:{prefix:user.prefix,km:vehicleOdometer.km,at:vehicleOdometer.at}};
          write(next);
          state=next;
          checkOdometer();
        }
      }
      if (Number.isSafeInteger(appUpdateCommand) && appUpdateCommand>requestedUpdate) requestedUpdate=appUpdateCommand;
      if (!isVehicleSession()) await sendDailyRecords();
      const local = state;
      if (local.dirty) {
        let draft={version:local.version,...ChecklistCatalogSync.snapshot(local)};
        let remote=central, saved;
        for(let attempt=0;attempt<3;attempt++) {
          if(remote && remote.version!==draft.version) {
            const merged=ChecklistCatalogSync.merge(local.catalogBase,local,remote);
            if(merged.conflicts.length) {
              const canReview=offerBudgetReview(local,remote,merged.conflicts);
              throw Error('Cadastros com alterações simultâneas ou pendências antigas: '+
                merged.conflicts.map(row=>row.name).slice(0,4).join(', ')+
                (canReview?'. Use Revisar km pendentes para comparar com o Drive.':
                  '. A cópia deste aparelho foi preservada. Exporte os pendentes para revisão.'));
            }
            draft=merged.catalog;
          }
          try { saved=await rpcSync('saveCatalog',draft); break; }
          catch(failure) {
            if(!failure.message.startsWith('Os cadastros mudaram'))throw failure;
            if(attempt===2)throw Error('A base está recebendo outras alterações. Seus cadastros estão preservados e serão reenviados.');
            remote=await rpcSync('catalog');
          }
        }
        for (const vehicle of draft.vehicles) {
          if (!vehicle.odometerChanges?.length) continue;
          const confirmed=saved.vehicles.find(row=>row.prefix===vehicle.prefix)?.odometerChanges;
          if (confirmed?.length!==vehicle.odometerChanges.length || !vehicle.odometerChanges.every((change,index)=>
            confirmed[index].at===change.at && confirmed[index].exitKm===change.exitKm && confirmed[index].entryKm===change.entryKm &&
            confirmed[index].kind===change.kind && confirmed[index].titularPlate===change.titularPlate)) {
            throw Error('A base não confirmou a troca de veículo. A cópia deste aparelho foi preservada.');
          }
        }
        again = ['vehicles','items','operators'].some(key=>local[key]!==state[key]);
        const during=again?ChecklistCatalogSync.merge(ChecklistCatalogSync.snapshot(local),state,saved):null;
        const next = {...state,...(!again?ChecklistCatalogSync.snapshot(saved):
          during.conflicts.length?{}:ChecklistCatalogSync.snapshot(during.catalog)),
          version:again&&during.conflicts.length?local.version:saved.version,catalogLoaded:true,dirty:again};
        if(again)next.catalogBase=ChecklistCatalogSync.snapshot(during.conflicts.length?local:saved);else delete next.catalogBase;
        write(next);
        state = next;
        if(!again && !handoverStarted && !fortnightStarted)refresh();
      } else {
        if (!state.dirty && central) {
          const catalogChanged = central.version!==state.version || !state.catalogLoaded ||
            ['vehicles','items','operators'].some(key=>central[key]?.length!==state[key]?.length);
          const next = {...state,...central,catalogLoaded:true};
          write(next);
          state = next;
          if (catalogChanged && !handoverStarted && !fortnightStarted) {
            refresh();
            renderChecks();
            restoreDailyDraft();
            refreshFortnightChoices();
            if (!incidentFields.description.value) refreshIncidentChoices();
          }
        } else if(state.dirty) again = true;
      }

      const [localFortnight,localIncident] = await Promise.all([inspections(),incidents()]);
      for (const record of localFortnight.filter(record=>!record.cloudSaved)) {
        const {cloudSaved,...body} = record;
        await rpcSync('saveRecord',{kind:'fortnight',record:body});
        if (!deletedFortnightIds.has(record.id)) await inspections({...record,cloudSaved:true});
      }
      for (const record of localIncident.filter(record=>!record.cloudSaved)) {
        const {cloudSaved,...body} = record;
        await rpcSync('saveRecord',{kind:'incident',record:body});
        if (!deletedIncidentIds.has(record.id)) await incidents({...record,cloudSaved:true});
      }

      if (isVehicleSession()) {
        const daily = state.records.filter(record=>!record.cloudSaved);
        if (daily.length!==state.records.length || state.historyCheckpoint) {
          const next = {...state,records:daily,historyCheckpoint:null};
          write(next);
          state = next;
        }
        await Promise.all([
          removeEvidence('inspections',localFortnight.map(record=>record.id)),
          removeEvidence('incidents',localIncident.map(record=>record.id))
        ]);
        const [pendingFortnight,pendingIncident]=await Promise.all([inspections(),incidents()]);
        if (dailyUploadFailure) throw dailyUploadFailure;
        again=state.dirty || state.records.some(row=>!row.cloudSaved) ||
          pendingFortnight.some(row=>!row.cloudSaved) || pendingIncident.some(row=>!row.cloudSaved);
        updateStatus(again?'Enviando alterações pendentes…':'Dados sincronizados',again?'offline':'online');
        retryDelay = 5000;
        return;
      }

      updateStatus('Atualizando histórico do Drive…');
      refreshPendingQueue();
      let cursor, head, reachedCheckpoint = false, renderedDaily = false;
      const reconcileReadings = state.dailyReadingRevision !== 3;
      const checkpoint = reconcileReadings ? null : state.historyCheckpoint;
      const fortnightIds = new Set(localFortnight.map(record=>record.id));
      const incidentIds = new Set(localIncident.map(record=>record.id));
      do {
        const existingDaily = new Map(state.records.map(record=>[record.id,record]));
        const batch = await rpcSync('listRecords',{cursor:cursor ?? null,checkpoint:checkpoint ?? null});
        if (batch.deletedFortnightIds?.length) {
          batch.deletedFortnightIds.forEach(id=>deletedFortnightIds.add(id));
          await removeEvidence('inspections',batch.deletedFortnightIds);
        }
        if (batch.deletedIncidentIds?.length) {
          batch.deletedIncidentIds.forEach(id=>deletedIncidentIds.add(id));
          await removeEvidence('incidents',batch.deletedIncidentIds);
        }
        head ??= batch.records[0]?.record.id;
        const daily = [];
        for (const {kind,record} of batch.records) {
          if (record.id===checkpoint) { reachedCheckpoint = true; break; }
          if (kind==='daily') {
            const local = existingDaily.get(record.id);
            if (!local || (reconcileReadings && local.cloudSaved && String(local.km)!==String(record.km))) {
              daily.push({...record,cloudSaved:true});
            }
          }

        }
        if (daily.length) {
          await dailyHistory(syncSuffix,daily);
          if (suffix()!==syncSuffix || !active()) return;
          const merged = new Map(state.records.map(record=>[record.id,record]));
          for (const record of daily) {
            const local = merged.get(record.id);
            if (!local || local.cloudSaved) merged.set(record.id,record);
          }
          const next = {...state,records:[...merged.values()].sort((a,b)=>b.id.localeCompare(a.id))};
          write(next);
          state = next;
          if (!renderedDaily && !byId('historico').hidden) {
            historyView();
            renderedDaily = true;
          }
        }
        for (const {kind,record} of batch.records) {
          if (record.id===checkpoint) break;
          if (kind==='fortnight' && !fortnightIds.has(record.id) && !deletedFortnightIds.has(record.id)) {
            await inspections({...record,cloudSaved:true});
            fortnightIds.add(record.id);
          }
          if (kind==='incident' && !incidentIds.has(record.id) && !deletedIncidentIds.has(record.id)) {
            await incidents({...record,cloudSaved:true});
            incidentIds.add(record.id);
          }
        }
        cursor = batch.cursor;
      } while(cursor>0 && !reachedCheckpoint);
      if (reconcileReadings || (head && head!==checkpoint)) {
        const next = {...state,historyCheckpoint:head ?? checkpoint,dailyReadingRevision:3};
        write(next);
        state = next;
      }
      if (Array.isArray(odometerCorrections) && odometerCorrections.length)
        await applyOdometerCorrections(syncSuffix,odometerCorrections);
      const [pendingFortnight,pendingIncident]=await Promise.all([inspections(),incidents()]);
      again ||= state.dirty || state.records.some(record=>!record.cloudSaved) ||
        pendingFortnight.some(record=>!record.cloudSaved) || pendingIncident.some(record=>!record.cloudSaved);
      updateStatus(again?'Enviando alterações pendentes…':'Dados sincronizados',again?'offline':'online');
      retryDelay = 5000;
      window.ChecklistMileageUI?.render();
      if (!byId('historico').hidden) { historyView(); refreshFortnightHistory(); }
      if (!byId('historico-ocorrencias').hidden) refreshIncidentHistory();
      again ||= state.dirty || state.records.some(record=>!record.cloudSaved);
    } catch (failure) {
      if(suffix()!==syncSuffix)return;
      if (!navigator.onLine) {
        showOfflineStatus();
      } else {
        updateStatus('Sincronização pendente','offline');
        if ((failure.message.startsWith('Conexão indisponível') || failure.message.startsWith('A base está recebendo') || failure.message.startsWith('A base ainda não confirmou'))) {
          retryTimer = setTimeout(schedule,retryDelay);
          retryDelay = Math.min(retryDelay*2,60000);
        }
      }
      if (failure.message==='Acesso expirado ou removido.') {
        localStorage.removeItem(SESSION_KEY);
        verifyForm.hidden = true;
        requestForm.hidden = false;
        changeSession(null);
      }
      const queuedDaily = isVehicleSession() && state.records.some(record=>!record.cloudSaved);
      const retryable = /^(Conexão indisponível|A base ainda não confirmou|A base está recebendo)/.test(failure.message);
      if (queuedDaily && receiptDialog.dataset.awaitingDelivery) {
        updateDailySendFeedback(!navigator.onLine ? 'Sem internet. O checklist continua salvo.' :
          failure.message.startsWith('Conexão indisponível') ? 'A base não respondeu. O checklist continua salvo.' : failure.message);
      }
      if (!queuedDaily || !retryable) error(failure.message);
    } finally {
      syncing = false;
      syncButton.disabled = logoutButton.disabled = retryDailyButton.disabled = false;
      renderFleetUpdate();
      if (isVehicleSession() && document.visibilityState==='visible' && !updateBanner.hidden) void applyFleetUpdate();
      refreshPendingQueue();
      if (again || syncRequested) schedule();
    }
  }

  function renderAccess(entries) {
    accessList.replaceChildren();
    if (!entries.length) { accessList.textContent='Nenhum acesso adicional cadastrado.'; return; }
    for (const entry of entries) {
      const row = document.createElement('div');
      const details = document.createElement('p');
      const revoke = document.createElement('button');
      const labels = {manager:'Gestão',viewer:'Consulta e relatórios',engineer:'Engenheiro',cco:'CCO · Viatura reserva'};
      details.textContent = entry.email+' · '+labels[entry.role]+
        (entry.prefix?' · '+entry.prefix:' · Toda a frota')+(entry.odometerEditor?' · Pode corrigir odômetro':'');
      revoke.textContent = 'Revogar';
      revoke.type = 'button';
      revoke.onclick = async () => {
        if (!confirm('Revogar o acesso de '+entry.email+'?')) return;
        revoke.disabled = true;
        try { renderAccess(await rpc('saveAccess',{email:entry.email,remove:true})); }
        catch (failure) { error(failure.message); revoke.disabled = false; }
      };
      row.className = 'split';
      row.append(details,revoke);
      accessList.append(row);
    }
  }
  async function showAccess() {
    if (!canOpen('acessos')) return;
    const select = accessForm.elements.prefix;
    select.replaceChildren(new Option('Toda a frota',''));
    for (const vehicle of state.vehicles) select.add(new Option(vehicle.prefix,vehicle.prefix));
    try { renderAccess(await rpc('listAccess')); }
    catch (failure) { accessList.textContent=failure.message; }
  }
  accessForm.elements.role.onchange = () => {
    const scope = byId('access-scope');
    scope.hidden = ['manager','cco'].includes(accessForm.elements.role.value);
    const odometerEditor=accessForm.elements.odometerEditor;
    odometerEditor.disabled=accessForm.elements.role.value==='cco';
    odometerEditor.closest('label').hidden=odometerEditor.disabled;
    scope.querySelector('select').disabled = scope.hidden;
  };
  accessForm.onsubmit = async event => {
    event.preventDefault();
    const button = accessForm.querySelector('button');
    button.disabled = true;
    error();
    try {
      const entries = await rpc('saveAccess',Object.fromEntries(new FormData(accessForm)));
      renderAccess(entries);
      accessForm.reset();
      accessForm.elements.role.onchange();
    } catch (failure) { error(failure.message); }
    finally { button.disabled = false; }
  };

  requestForm.onsubmit = async event => {
    event.preventDefault();
    error();
    email = requestForm.elements.email.value.trim().toLowerCase();
    const button = requestForm.querySelector('button');
    button.disabled = true;
    try {
      await rpc('requestCode',{email});
      requestForm.hidden = true;
      verifyForm.hidden = false;
      verifyForm.elements.code.focus();
    } catch (failure) { error(failure.message); }
    finally { button.disabled = false; }
  };
  verifyForm.onsubmit = async event => {
    event.preventDefault();
    error();
    const button = verifyForm.querySelector('button');
    button.disabled = true;
    try {
      const {catalog,...next} = await rpc('verifyCode',{email,code:verifyForm.elements.code.value,rememberVehicle:true});
      localStorage.setItem(SESSION_KEY,JSON.stringify(next));
      verifyForm.reset();
      changeSession(next,catalog);
    } catch (failure) { error(failure.message); }
    finally { button.disabled = false; }
  };
  byId('change-email').onclick = () => {
    verifyForm.reset(); verifyForm.hidden = true; requestForm.hidden = false; error();
  };
  logoutButton.onclick = () => {
    localStorage.removeItem(SESSION_KEY);
    verifyForm.hidden = true;
    requestForm.hidden = false;
    error();
    changeSession(null);
  };
  const exportPending=byId('export-pending-catalog');
  exportPending.onclick=()=>{
    if (!active() || !canEditCatalog()) return;
    const payload={format:'checklist-catalog-draft-v1',exportedAt:new Date().toISOString(),
      account:session?.user?.email || '',version:state.version,dirty:state.dirty,
      catalog:ChecklistCatalogSync.snapshot(state),base:state.catalogBase || null};
    const blob=new Blob([JSON.stringify(payload,null,2)],{type:'application/json'});
    const link=document.createElement('a'),url=URL.createObjectURL(blob);
    link.href=url;link.download='Checklist-DER-cadastros-do-aparelho.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  syncButton.onclick = sync;
  window.addEventListener('online',schedule);
  window.addEventListener('pageshow',schedule);
  window.addEventListener('focus',schedule);
  setInterval(()=>{if(document.visibilityState==='visible' && active())schedule()},30000);
  window.addEventListener('offline',()=>{
    if (active()) showOfflineStatus();
  });
  document.addEventListener('visibilitychange',()=>{
    if (document.visibilityState==='visible' && navigator.onLine) schedule();
  });
  byId('cloud-panel').hidden = false;
  byId('local-mode').hidden = true;
  byId('vehicle-email-hint').textContent = 'O código de acesso é enviado ao e-mail vinculado ao prefixo.';
  changeSession(load(SESSION_KEY,null));
})();
