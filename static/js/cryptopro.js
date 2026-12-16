/* ══ CryptoPro ЭЦП Browser plug-in (подпись документов сертификатом) ══
 * Обычный скрипт. _doSign/_getAuthSig/suzLoadCerts используют orders.js,
 * report.js, circulation.js, withdrawal.js — подключается ДО них.
 * Зависит от $/esc/toast/suzCfg из app.js. */
var _certObjs=[];
/* Промис текущей загрузки: параллельный вызов suzLoadCerts() ждёт её,
   а не заполняет _certObjs второй раз. */
var _certsLoading=null;
function _parseDN(dn,key){const m=dn.match(new RegExp(key+'\\s*=\\s*"?([^",]+)'));return m?m[1].trim():''}
function suzLoadCerts(){
  if(_certsLoading)return _certsLoading;
  _certsLoading=_suzLoadCertsRun().finally(function(){_certsLoading=null});
  return _certsLoading;
}
async function _suzLoadCertsRun(){
  if(window._noCades||typeof cadesplugin==='undefined'){
    $('sCertInfo')&&($('sCertInfo').textContent='КриптоПро плагин не загружен');return}
  const sel=$('sCert'),info=$('sCertInfo');
  if(sel)sel.innerHTML='<option value="">Поиск сертификатов...</option>';
  if(info)info.innerHTML='';
  try{
    await cadesplugin;
    const store=await cadesplugin.CreateObjectAsync("CAdESCOM.Store");
    await store.Open(cadesplugin.CAPICOM_CURRENT_USER_STORE,"My",cadesplugin.CAPICOM_STORE_OPEN_MAXIMUM_ALLOWED);
    const certs=await store.Certificates;
    const cnt=await certs.Count;
    if(!cnt){_certObjs=[];if(sel)sel.innerHTML='<option value="">Нет сертификатов</option>';if(info)info.innerHTML='<span style="color:var(--yellow)">Нет сертификатов в хранилище</span>';await store.Close();return}
    /* Собираем в локальный массив и подменяем _certObjs целиком в конце.
       Повторы по отпечатку отсекаем: сертификат может лежать в нескольких
       контейнерах. */
    const found=[];
    const seen={};
    for(let i=1;i<=cnt;i++){
      const cert=await certs.Item(i);
      const subj=await cert.SubjectName;
      const validTo=await cert.ValidToDate;
      const thumb=await cert.Thumbprint;
      if(seen[thumb])continue;
      seen[thumb]=1;
      const sn=_parseDN(subj,'SN');
      const g=_parseDN(subj,'G');
      const cn=_parseDN(subj,'CN');
      const o=_parseDN(subj,'O');
      const fio=sn&&g?`${sn} ${g}`:(cn||o||thumb.substring(0,12));
      const dt=new Date(validTo);
      const dtStr=dt.toLocaleDateString('ru-RU');
      const expired=dt<new Date();
      found.push({cert,thumb,fio,validTo:dtStr,expired,subj});
    }
    _certObjs=found;
    if(sel)sel.innerHTML=_certObjs.map((c,i)=>`<option value="${i}" ${c.expired?'style="color:var(--red)"':''}>${esc(c.fio)} [до ${c.validTo}]${c.expired?' (истёк)':''}</option>`).join('');
    if(info)info.innerHTML=`<span style="color:var(--green)">Найдено: ${_certObjs.length}</span>`;
    await store.Close();
  }catch(e){
    _certObjs=[];
    const msg=String(e.message||e);
    if(info){
      if(msg.includes('cadesplugin')||msg.includes('CreateObject')||msg.includes('not defined'))
        info.innerHTML='<span style="color:var(--red)">Установите <a href="https://www.cryptopro.ru/products/cades/plugin" target="_blank" style="color:var(--accent2)">КриптоПро ЭЦП Browser plug-in</a></span>';
      else info.innerHTML=`<span style="color:var(--red)">${esc(msg)}</span>`;
    }
    if(sel)sel.innerHTML='<option value="">Плагин недоступен</option>';
  }
}
function _utf8ToB64(str){
  const bytes=new TextEncoder().encode(str);
  let bin='';for(let i=0;i<bytes.length;i++)bin+=String.fromCharCode(bytes[i]);
  return btoa(bin);
}
/* Сеанс подписи пачки документов (пакетная отправка): один объект подписанта
   на все документы — КриптоПро спрашивает ПИН/подтверждение только при первой
   подписи, остальные документы подписываются без вопросов. */
var _signSession=null;
function _signSessionStart(certIdx){_signSession={idx:certIdx,signer:null}}
function _signSessionEnd(){_signSession=null}
async function _getSigner(certIdx){
  if(_signSession&&_signSession.idx===certIdx&&_signSession.signer)return _signSession.signer;
  const co=_certObjs[certIdx];if(!co)throw new Error('Сертификат не выбран');
  const signer=await cadesplugin.CreateObjectAsync("CAdESCOM.CPSigner");
  await signer.propset_Certificate(co.cert);
  await signer.propset_Options(0); /* CAPICOM_CERTIFICATE_INCLUDE_CHAIN_EXCEPT_ROOT */
  if(_signSession&&_signSession.idx===certIdx)_signSession.signer=signer;
  return signer;
}
async function _doSign(certIdx,content,contentEnc,cadesType,detached){
  const signer=await _getSigner(certIdx);
  const sd=await cadesplugin.CreateObjectAsync("CAdESCOM.CadesSignedData");
  if(contentEnc!==null) await sd.propset_ContentEncoding(contentEnc);
  await sd.propset_Content(content);
  const sig=await sd.SignCades(signer,cadesType,detached);
  return sig.replace(/\r/g,'').replace(/\n/g,'');
}
async function _getAuthSig(certIdx){
  /* auth/key → подпись → {uuid, sig} */
  const r=await(await fetch('/api/suz/auth-data',{method:'POST'})).json();
  if(!r.ok)throw new Error(r.error);
  const sig=await _doSign(certIdx,_utf8ToB64(r.data.data),1,1,false);
  return {uuid:r.data.uuid, sig};
}
async function suzCheck(){
  const omsId=$('sOms').value.trim(),connId=$('sCon').value.trim(),certIdx=+$('sCert').value;
  const innVal=$('sInn')?$('sInn').value.trim():'';
  if(!omsId){toast('Укажите OMS ID','e');return}
  if(!connId){toast('Укажите Connection ID','e');return}
  if(typeof _validateSuzInn==='function'){
    const innErr=_validateSuzInn(innVal);
    if(innErr){toast(innErr,'e');if($('sInn'))$('sInn').focus();return}
  }
  if(isNaN(certIdx)||!_certObjs.length){toast('Выберите сертификат','e');return}
  $('sCheckBtn').disabled=true;
  try{
    /* 1) Токен True API (без connectionId) — для каталога, product/info */
    $('sTestResult').innerHTML='<span style="color:var(--yellow)">⏳ 1/4 Токен True API (подписание ЭЦП)...</span>';
    const a1=await _getAuthSig(certIdx);
    const r1=await(await fetch('/api/suz/auth-complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuid:a1.uuid,signature:a1.sig,inn:innVal})})).json();
    if(!r1.ok)throw new Error('True API: '+r1.error);

    /* 2) Токен СУЗ (с connectionId) — для заказов КМ */
    $('sTestResult').innerHTML='<span style="color:var(--yellow)">⏳ 2/4 Токен СУЗ (подписание ЭЦП)...</span>';
    const a2=await _getAuthSig(certIdx);
    const r2=await(await fetch('/api/suz/auth-complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({uuid:a2.uuid,signature:a2.sig,connectionId:connId,inn:innVal})})).json();
    if(!r2.ok)throw new Error('СУЗ: '+r2.error);

    /* Токены и их срок сервер уже сохранил — берём настройки с сервера. */
    suzCfg=await(await fetch('/api/suz/config',{cache:'no-store'})).json();
    $('sTok').value=suzCfg.clientToken||'';

    /* 3) Проверка подключения */
    $('sTestResult').innerHTML='<span style="color:var(--yellow)"><i class="ic ic-clock" style="vertical-align:-3px;margin-right:4px"></i>3/4 Проверка СУЗ...</span>';
    const r3=await(await fetch('/api/suz/test',{method:'POST'})).json();

    const f1=r1.tokenFormat?esc(r1.tokenFormat)+', ':'';
    const f2=r2.tokenFormat?esc(r2.tokenFormat)+', ':'';
    let h=`<div style="color:var(--green);margin-bottom:4px"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>True API токен получен (${f1}${esc(r1.lifeTime||'10 ч.')})</div>`;
    h+=`<div style="color:var(--green);margin-bottom:4px"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>СУЗ clientToken получен (${f2}${esc(r2.lifeTime||'10 ч.')})</div>`;
    h+=`<div>${r3.ping?.ok?'<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>СУЗ доступен</span>':'<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>'+esc(r3.ping?.error||'')+'</span>'}</div>`;
    h+=`<div>${r3.orders?.ok?'<span style="color:var(--green)"><i class="ic ic-check" style="vertical-align:-3px;margin-right:4px"></i>Авторизация OK</span>':'<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>'+esc(r3.orders?.error||'')+'</span>'}</div>`;
    $('sTestResult').innerHTML=h;
    suzRenderTokenStatus();
    toast('Подключение успешно','s');
  }catch(e){$('sTestResult').innerHTML=`<span style="color:var(--red)"><i class="ic ic-x-circle" style="vertical-align:-3px;margin-right:4px"></i>${esc(e.message||e)}</span>`}
  $('sCheckBtn').disabled=false;
}

