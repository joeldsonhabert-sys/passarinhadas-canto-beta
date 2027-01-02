/* Passarinhadas — Identificar pelo canto (beta)
   Protótipo em cópia separada; nada aqui altera o app publicado.
   Modelo: BirdNET+ V3.0 Global 10K FP16 BNL (Apache 2.0), o mesmo arquivo
   que a PWA oficial do BirdNET serve. Nomes em português da taxonomia
   BirdNET+ (CC BY-SA 4.0 — crédito na tela). Sem BirdBox (AGPL), sem
   geomodel: o filtro é a lista do município do Passarinhadas.
   O áudio é processado no aparelho; nada é enviado. */
(function () {
  'use strict';
  const Core = window.CantoCore;
  if (!Core) return;

  /* Origem do pacote. Para publicar, trocar por hospedagem própria
     (GitHub Release do repositório ou Pages) — ver RELATORIO-BETA.md. */
  const MODEL_BASE = 'https://birdnet-team.github.io/BirdBox-Live/models/';
  const FILES = [
    { key: 'model', path: 'v3/BirdNET+_V3.0_Global_10K_FP16_BNL.onnx', size: 68058418,
      sha256: 'fa5611f56f8f84c0f36d6a40aed1e21e3abcf67340779dca084f4cccab8d1231' },
    { key: 'labels', path: 'v3/labels.json', size: 483348,
      sha256: 'b284451b0d914335e1e0013c01f58a8dbbd2be63e7b7fb07c548c907cde0d317' },
    { key: 'names', path: 'v3/names/pt.json', size: 199338,
      sha256: '8109b1ed4890a291e6c5597ab324b092a228393c1cc6e23b95261b18b6ab8246' },
  ];
  const TOTAL_BYTES = FILES.reduce((s, f) => s + f.size, 0);
  const CACHE_NAME = 'passarinhadas-canto-modelos-v1';
  const SR = 32000, WINDOW_S = 3, KEEP_S = 30;
  let hopS = 1; // adaptativo: ~1 s, espaça até 2 s se o aparelho demora

  const $ = id => document.getElementById(id);
  const esc = s => String(s || '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const mb = n => (n / 1048576).toFixed(1).replace('.', ',') + ' MB';

  let state = 'idle'; // idle | downloading | ready | listening | error
  let worker = null, workerReady = false, runId = 0, busy = false;
  let labels = null, namesPt = null, multipliers = null, avesClass = 0;
  let audioCtx = null, stream = null, workletNode = null, scriptNode = null;
  let ring = null, ringRate = SR, written = 0, nextEnd = 0, startedAt = 0;
  let pooler = null, lastDetections = [];
  let arquivoCancelado = false, analisandoArquivo = false;
  /* Lista acumulada da sessão (estilo Merlin com curadoria, pedido de
     Joeldson em 2026-12-19): as aves ouvidas permanecem na lista e
     nada entra no registro sem tocar em Adicionar; Excluir tira e ela
     não volta nesta sessão. Limpa ao fechar o identificador. */
  let session = new Core.SessionList();
  let showExcluded = false;
  /* Adições feitas sem sair do identificador (pedido de Joeldson,
     2026-12-18): a ave entra direto na passarinhada selecionada e a
     escuta continua. Toque repetido na mesma espécie incrementa a
     quantidade em vez de duplicar a linha. */
  let addedSession = [];   // {nome, pct, tripId, index, tipo:'add'|'inc', criouTrip}
  let sessionTripId = null; // saída pessoal criada nesta abertura do modal
  /* GPS -> município (beta-canto16): pedido uma vez por sessão ao abrir
     o identificador; escolha manual (seletor do modal ou da tela
     principal) bloqueia o GPS pelo resto da sessão. */
  let gpsMunPedido = false;
  let gpsMunStatus = '';
  let lastConfirm = '';

  /* ---------------- pacote: download único + Cache Storage -------------- */
  const cacheUrl = f => MODEL_BASE + f.path + '?v=' + f.sha256.slice(0, 12);

  async function openCache() {
    try { return 'caches' in window ? await caches.open(CACHE_NAME) : null; }
    catch { return null; }
  }

  async function packageCached() {
    const cache = await openCache();
    if (!cache) return false;
    for (const f of FILES) {
      const hit = await cache.match(cacheUrl(f)).catch(() => null);
      if (!hit) return false;
    }
    return true;
  }

  async function sha256Hex(buffer) {
    if (!crypto || !crypto.subtle) return null;
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function fetchFile(f, onProgress) {
    const cache = await openCache();
    if (cache) {
      const hit = await cache.match(cacheUrl(f)).catch(() => null);
      if (hit) {
        const buf = await hit.arrayBuffer();
        if (buf.byteLength === f.size) { onProgress(f.size); return buf; }
        await cache.delete(cacheUrl(f)).catch(() => {});
      }
    }
    const res = await fetch(MODEL_BASE + f.path);
    if (!res.ok) throw new Error('HTTP ' + res.status + ' ao baixar ' + f.path);
    let buffer;
    if (res.body && res.body.getReader) {
      const out = new Uint8Array(f.size);
      const reader = res.body.getReader();
      let loaded = 0, last = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (loaded + value.length > out.length) throw new Error('arquivo maior que o esperado');
        out.set(value, loaded);
        loaded += value.length;
        const now = performance.now();
        if (now - last > 100) { last = now; onProgress(loaded); }
      }
      if (loaded !== f.size) throw new Error('download incompleto (' + mb(loaded) + ' de ' + mb(f.size) + ')');
      buffer = out.buffer;
    } else {
      buffer = await res.arrayBuffer();
    }
    onProgress(buffer.byteLength);
    const hash = await sha256Hex(buffer);
    if (hash && hash !== f.sha256) throw new Error('o arquivo baixado não confere (SHA-256). Tente de novo.');
    if (cache) {
      try {
        await cache.put(cacheUrl(f), new Response(buffer.slice(0),
          { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch { /* cota cheia: segue sem guardar */ }
    }
    return buffer;
  }

  async function downloadPackage() {
    setState('downloading');
    showProgress(0, TOTAL_BYTES);
    try {
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
      const got = {};
      let doneBytes = 0;
      for (const f of FILES) {
        got[f.key] = await fetchFile(f, loaded => showProgress(doneBytes + loaded, TOTAL_BYTES));
        doneBytes += f.size;
        showProgress(doneBytes, TOTAL_BYTES);
      }
      await startWorker(got);
      setState('ready');
    } catch (err) {
      setState('error', navigator.onLine
        ? 'Não consegui baixar o pacote: ' + err.message
        : 'Sem internet e o pacote ainda não foi baixado. Conecte-se uma vez (de preferência no Wi-Fi) para baixar; depois funciona offline.');
    }
  }

  async function loadFromCache() {
    const got = {};
    for (const f of FILES) got[f.key] = await fetchFile(f, () => {});
    await startWorker(got);
  }

  function startWorker(got) {
    const table = JSON.parse(new TextDecoder().decode(got.labels));
    labels = table.species; // [científico, inglês, classe]
    avesClass = table.classes.indexOf('Aves');
    multipliers = new Float32Array(labels.length).fill(1);
    (table.blacklist || []).forEach(([i, factor]) => { multipliers[i] = factor; });
    try { namesPt = JSON.parse(new TextDecoder().decode(got.names)); }
    catch { namesPt = null; }
    return new Promise((resolve, reject) => {
      if (worker) worker.terminate();
      worker = new Worker('canto/canto-worker.js', { type: 'module' });
      workerReady = false;
      const onMsg = e => {
        const m = e.data;
        if (m.type === 'ready') { workerReady = true; worker.removeEventListener('message', onMsg); resolve(); }
        else if (m.type === 'error' && !workerReady) { worker.removeEventListener('message', onMsg); reject(new Error(m.error)); }
      };
      worker.addEventListener('message', onMsg);
      worker.onerror = e => { if (!workerReady) reject(new Error(e.message || 'erro no worker')); };
      worker.postMessage({ type: 'init', model: got.model }, [got.model]);
    });
  }

  /* ---------------- microfone e janelas --------------------------------- */
  async function startListening() {
    if (!workerReady) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
    } catch (err) {
      setState('error', 'Sem acesso ao microfone. Permita o microfone para este site e tente de novo.');
      return;
    }
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
    } catch {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    ringRate = audioCtx.sampleRate;
    ring = new Float32Array(KEEP_S * ringRate);
    written = 0;
    nextEnd = WINDOW_S * ringRate;
    startedAt = performance.now();
    pooler = new Core.Pooler();
    lastDetections = [];
    renderSuggestions();
    const source = audioCtx.createMediaStreamSource(stream);
    const onPcm = pcm => {
      const n = ring.length;
      for (let i = 0, w = written % n; i < pcm.length; i++, w = (w + 1) % n) ring[w] = pcm[i];
      written += pcm.length;
      pump();
    };
    let workletOk = false;
    if (audioCtx.audioWorklet) {
      try {
        const code = `class CantoProcessor extends AudioWorkletProcessor{
          constructor(){super();this.buf=new Float32Array(2048);this.i=0;}
          process(inputs){const ch=inputs[0]&&inputs[0][0];if(ch){for(let k=0;k<ch.length;k++){
            this.buf[this.i++]=ch[k];
            if(this.i>=2048){this.port.postMessage(this.buf,[this.buf.buffer]);this.buf=new Float32Array(2048);this.i=0;}}}
            return true;}}
          registerProcessor('canto-processor',CantoProcessor);`;
        const url = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
        await audioCtx.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        workletNode = new AudioWorkletNode(audioCtx, 'canto-processor');
        workletNode.port.onmessage = e => onPcm(e.data);
        source.connect(workletNode);
        workletOk = true;
      } catch { workletOk = false; }
    }
    if (!workletOk) {
      scriptNode = audioCtx.createScriptProcessor(4096, 1, 1);
      scriptNode.onaudioprocess = e => onPcm(e.inputBuffer.getChannelData(0).slice());
      source.connect(scriptNode);
      scriptNode.connect(audioCtx.destination);
    }
    setState('listening');
  }

  function stopListening() {
    if (stream) stream.getTracks().forEach(t => t.stop());
    stream = null;
    if (workletNode) { try { workletNode.disconnect(); } catch {} workletNode = null; }
    if (scriptNode) { try { scriptNode.disconnect(); } catch {} scriptNode = null; }
    if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
    if (state === 'listening') setState('ready');
  }

  function readWindow(end) {
    const len = WINDOW_S * ringRate, n = ring.length;
    const out = new Float32Array(len);
    const start = ((end - len) % n + n) % n;
    const first = Math.min(len, n - start);
    out.set(ring.subarray(start, start + first), 0);
    if (first < len) out.set(ring.subarray(0, len - first), first);
    return out;
  }

  function to32k(pcm) {
    return Core.resample(pcm, ringRate, SR);
  }

  function pump() {
    if (busy || !workerReady || state !== 'listening') return;
    const hop = hopS * ringRate;
    const oldest = written - ring.length;
    while (nextEnd - WINDOW_S * ringRate < oldest) nextEnd += hop;
    if (written < nextEnd) return;
    /* Nunca enfileirar nem analisar janela velha: se a inferência
       atrasou, pula direto para a janela mais recente já gravada. */
    while (nextEnd + hop <= written) nextEnd += hop;
    const end = nextEnd;
    nextEnd += hop;
    busy = true;
    const t = (end - WINDOW_S * ringRate) / ringRate;
    const audio = to32k(readWindow(end));
    const id = ++runId;
    const onMsg = e => {
      const m = e.data;
      if (m.id !== id) return;
      worker.removeEventListener('message', onMsg);
      busy = false;
      if (m.type === 'result') {
        hopS = Core.adaptiveHopS(m.ms);
        onScores(m.scores, t, m.ms);
        pump();
      } else {
        setState('error', 'Erro na análise: ' + m.error);
        stopListening();
      }
    };
    worker.addEventListener('message', onMsg);
    worker.postMessage({ type: 'run', id, audio }, [audio.buffer]);
  }

  function onScores(scores, t, ms, quandoMs) {
    const threshold = parseFloat($('canto-threshold').value) || 0.35;
    const found = pooler.push(scores, t, { threshold, multipliers, topK: 10 });
    const bySci = Core.buildCatalogIndex(
      typeof catalogItems === 'function' ? catalogItems() : []);
    lastDetections = found
      .filter(d => labels[d.index] && labels[d.index][2] === avesClass)
      .map(d => Core.mapDetection({
        index: d.index,
        sci: labels[d.index][0],
        en: labels[d.index][1],
        pt: (namesPt && namesPt[d.index]) || labels[d.index][1],
        confidence: d.confidence,
      }, bySci));
    session.add(lastDetections, quandoMs || Date.now());
    const el = $('canto-ms');
    if (el) el.textContent = 'Última análise: ' + (ms / 1000).toFixed(1).replace('.', ',') + ' s · nova análise a cada ~' + hopS.toFixed(1).replace('.', ',') + ' s';
    renderSuggestions();
  }

  /* ---------------- analisar gravação ----------------------------------
     Pedido de Joeldson (2026-12-22): gravar o canto (Field Recorder) e
     anexar no identificador. Roda o mesmo modelo, offline, sobre o
     arquivo: janelas de 3 s a cada 1 s, mesma lista acumulada, mesmos
     botões Adicionar/Excluir. A gravação não ensina o modelo — ela é
     analisada como se estivesse cantando agora. Nada é enviado. */
  function runWindow(audio) {
    return new Promise((resolve, reject) => {
      const id = ++runId;
      const onMsg = e => {
        const m = e.data;
        if (m.id !== id) return;
        worker.removeEventListener('message', onMsg);
        if (m.type === 'result') resolve(m);
        else reject(new Error(m.error || 'erro na análise'));
      };
      worker.addEventListener('message', onMsg);
      worker.postMessage({ type: 'run', id, audio }, [audio.buffer]);
    });
  }
  const fmtDur = s => Math.floor(s / 60) + ':' + String(Math.round(s % 60)).padStart(2, '0');

  async function analisarArquivo(file) {
    const txt = $('canto-arquivo-txt');
    const btnCancel = $('canto-arquivo-cancel');
    const dizer = m => { if (txt) txt.textContent = m; };
    if (!file) return;
    if (!workerReady) {
      dizer('Baixe primeiro o pacote de identificação (botão acima); depois escolha a gravação de novo.');
      return;
    }
    if (analisandoArquivo) return;
    if (state === 'listening') stopListening();
    analisandoArquivo = true;
    arquivoCancelado = false;
    if (btnCancel) btnCancel.classList.remove('hide');
    try {
      dizer('Abrindo “' + file.name + '”…');
      const buf = await file.arrayBuffer();
      let ctx;
      try { ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR }); }
      catch { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
      let decoded;
      try { decoded = await ctx.decodeAudioData(buf); }
      finally { ctx.close().catch(() => {}); }
      const dur = decoded.duration;
      if (dur > 600) {
        dizer('Gravação de ' + fmtDur(dur) + ' — longa demais para analisar de uma vez no celular. ' +
          'Recorte o trecho do canto (até 10 minutos) e escolha de novo.');
        return;
      }
      const canais = [];
      for (let c = 0; c < decoded.numberOfChannels; c++) canais.push(decoded.getChannelData(c));
      let mono = Core.mixMono(canais);
      if (decoded.sampleRate !== SR) mono = Core.resample(mono, decoded.sampleRate, SR);
      const starts = Core.janelasArquivo(dur, WINDOW_S, 1);
      pooler = new Core.Pooler();
      lastDetections = [];
      const base = Date.now();
      const winLen = WINDOW_S * SR;
      for (let i = 0; i < starts.length; i++) {
        if (arquivoCancelado) {
          dizer('Análise interrompida em ' + fmtDur(starts[i]) + ' de ' + fmtDur(dur) +
            '. O que já foi ouvido continua na lista abaixo.');
          return;
        }
        dizer('Analisando “' + file.name + '” (' + fmtDur(dur) + '): trecho ' +
          fmtDur(starts[i]) + ' de ' + fmtDur(dur) + ' — ' + (i + 1) + '/' + starts.length + '…');
        const audio = new Float32Array(winLen);
        const ini = Math.floor(starts[i] * SR);
        audio.set(mono.subarray(ini, Math.min(mono.length, ini + winLen)));
        const m = await runWindow(audio);
        /* instante sintético = posição na gravação, para a contagem por
           episódios medir o silêncio do arquivo, não o relógio */
        onScores(m.scores, starts[i], m.ms, base + starts[i] * 1000);
      }
      dizer('Pronto: “' + file.name + '” (' + fmtDur(dur) + ') analisada. ' +
        'As aves ouvidas estão na lista abaixo — nada entra no registro sem tocar em Adicionar.');
    } catch (err) {
      dizer('Não consegui analisar esta gravação: ' + err.message +
        '. Formatos que o celular costuma abrir: WAV, MP3, M4A e OGG.');
    } finally {
      analisandoArquivo = false;
      if (btnCancel) btnCancel.classList.add('hide');
      const input = $('canto-arquivo');
      if (input) input.value = '';
    }
  }
  window.cantoEscolherArquivo = function () {
    const input = $('canto-arquivo');
    if (input) input.click();
  };
  window.cantoArquivoEscolhido = function (input) {
    analisarArquivo(input && input.files && input.files[0]);
  };
  window.cantoPararArquivo = function () { arquivoCancelado = true; };

  /* ---------------- tela ------------------------------------------------- */
  function currentMun() {
    try {
      const mun = typeof activeMun === 'function' ? activeMun() : null;
      return mun && mun.usable ? mun.name : null;
    } catch { return null; }
  }

  /* ---------------- GPS: município automático (beta-canto16) ----------
     Igual ao Merlin: ao abrir o identificador, pede a localização uma
     vez e escolhe o município de Roraima pela malha embutida do app
     (municipioRRnoPonto, offline). A coordenada precisa não é guardada
     nem enviada — só o nome do município entra na seleção de sempre.
     Negado/indisponível/fora de RR: mantém a seleção atual e avisa sem
     bloquear a escuta. Troca manual no seletor abaixo (ou na tela
     principal) vence o GPS pelo resto da sessão. */
  function selecaoAtualTxt() {
    const mun = currentMun();
    return mun ? mun : 'Roraima inteira';
  }
  function mostrarGpsMun() {
    const el = $('canto-gps-mun');
    if (el) el.textContent = gpsMunStatus;
    const sel = $('canto-mun');
    if (sel && typeof RR !== 'undefined') {
      const atual = (typeof cfg !== 'undefined' && cfg.uf === 'RR') ? (cfg.mun || '') : '';
      sel.innerHTML = '<option value="">Roraima inteira</option>' +
        RR.map(m => '<option value="' + esc(m) + '"' +
          (m === atual ? ' selected' : '') + '>' + esc(m) + '</option>').join('');
      sel.value = RR.includes(atual) ? atual : '';
    }
  }
  function pedirMunicipioGPS() {
    mostrarGpsMun();
    if (gpsMunPedido) return;
    gpsMunPedido = true;
    if (typeof munManualSessao !== 'undefined' && munManualSessao) {
      gpsMunStatus = '📍 Município escolhido na mão: ' + selecaoAtualTxt() +
        ' — o GPS não vai trocar nesta sessão.';
      mostrarGpsMun();
      return;
    }
    if (!navigator.geolocation ||
        typeof municipioRRnoPonto !== 'function' ||
        typeof definirMunicipioRR !== 'function') {
      gpsMunStatus = '📍 GPS indisponível — usando a seleção atual (' +
        selecaoAtualTxt() + '). Para trocar, use o seletor abaixo.';
      mostrarGpsMun();
      return;
    }
    gpsMunStatus = '📍 Buscando o município pelo GPS… (pode ouvir normalmente)';
    mostrarGpsMun();
    navigator.geolocation.getCurrentPosition(pos => {
      /* escolha manual feita enquanto o GPS buscava vence */
      if (typeof munManualSessao !== 'undefined' && munManualSessao) {
        gpsMunStatus = '📍 Município escolhido na mão: ' + selecaoAtualTxt() +
          ' — o GPS não vai trocar nesta sessão.';
        mostrarGpsMun();
        return;
      }
      const nome = municipioRRnoPonto(pos.coords.latitude, pos.coords.longitude);
      if (nome) {
        definirMunicipioRR(nome, 'gps');
        gpsMunStatus = '📍 Município pelo GPS: ' + nome +
          ' — para trocar, use o seletor abaixo.';
      } else {
        gpsMunStatus = '📍 GPS fora de Roraima — usando a seleção atual (' +
          selecaoAtualTxt() + '). Para trocar, use o seletor abaixo.';
      }
      mostrarGpsMun();
      atualizarBotaoFotos();
      renderSuggestions();
    }, () => {
      gpsMunStatus = '📍 GPS não definiu o município — usando a seleção atual (' +
        selecaoAtualTxt() + '). Para trocar, use o seletor abaixo.';
      mostrarGpsMun();
    }, { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  }
  window.cantoTrocarMunicipio = function (sel) {
    if (!sel || typeof definirMunicipioRR !== 'function') return;
    definirMunicipioRR(sel.value || '', 'manual');
    gpsMunStatus = '📍 Município escolhido na mão: ' + selecaoAtualTxt() +
      ' — o GPS não vai trocar nesta sessão.';
    mostrarGpsMun();
    atualizarBotaoFotos();
    renderSuggestions();
  };

  const hora = t => {
    const d = new Date(t);
    return String(d.getHours()).padStart(2, '0') + ':' +
      String(d.getMinutes()).padStart(2, '0');
  };
  const metaSessao = d => d.sessao
    ? '<div class="sub">ouvida em ' + d.sessao.count +
      (d.sessao.count === 1 ? ' momento' : ' momentos') + ' · última às ' +
      hora(d.sessao.lastAt) + ' · confiança máxima ' +
      Math.round(d.sessao.maxConfidence * 100) + '%</div>' : '';
  const btnExcluir = d => '<button type="button" data-k="' + esc(d.sessao.key) +
    '" onclick="cantoExcluir(this.dataset.k)">✕ Excluir</button>';
  const nomeDet = d => d.item ? d.item.pt : (d.guiana ? d.guiana.pt : d.pt);

  /* Foto da ave ao lado do nome (beta-canto8): foto de Joeldson (WikiAves)
     primeiro; depois foto livre do Wikimedia Commons com crédito. Baixa sob
     demanda quando a ave aparece e o service worker guarda em cache para o
     offline. Sem internet e sem cache, fica o espaço reservado e a lista
     não quebra. */
  function fotoHtml(sci, nome) {
    const mapa = window.CantoFotos || {};
    let f = mapa[Core.norm(sci)];
    if (!f && Core.SYNONYMS[Core.norm(sci)]) f = mapa[Core.SYNONYMS[Core.norm(sci)]];
    if (!f) return '';
    const credito = f[1] || 'Foto: Joeldson Habert';
    /* Tocar na foto amplia (pedido de Joeldson, 2026-12-25, como no
       Merlin): abre a foto grande por cima da lista, sem parar a
       escuta nem sair do identificador. */
    return '<div style="flex:0 0 96px">' +
      '<button type="button" aria-label="Ampliar foto de ' + esc(nome) + '" ' +
      'data-u="' + esc(f[0]) + '" data-n="' + esc(nome) + '" data-c="' + esc(credito) + '" ' +
      'onclick="cantoFotoAmpliar(this)" ' +
      'style="padding:0;border:0;background:none;cursor:zoom-in;display:block">' +
      '<span style="display:block;width:96px;height:72px;border-radius:8px;background:var(--line,#ddd);overflow:hidden">' +
      '<img src="' + esc(f[0]) + '" alt="' + esc(nome) + '" loading="lazy" ' +
      'style="width:96px;height:72px;object-fit:cover;display:block" ' +
      'onerror="this.style.display=\'none\'"></span></button>' +
      '<div style="font-size:9px;line-height:1.25;opacity:.75;margin-top:2px">' +
      esc(credito) + '</div></div>';
  }
  const abreEntry = (sci, nome) =>
    '<div class="catalog-entry" style="display:flex;gap:10px;align-items:flex-start">' +
    fotoHtml(sci, nome) + '<div style="flex:1;min-width:0">';

  /* Foto ampliada por cima da lista (beta-canto14): nome e crédito
     junto, fechar tocando fora, no ✕ ou no Esc. A escuta continua
     atrás — ampliar não para o identificador nem fecha a sessão.
     Wikimedia: pede a versão de 800px; sem internet, se ela não
     vier, cai para a miniatura já guardada no aparelho. */
  window.cantoFotoAmpliar = function (btn) {
    cantoFotoFechar();
    const url = btn.dataset.u || '';
    const grande = url.replace('/330px-', '/800px-');
    const ov = document.createElement('div');
    ov.id = 'canto-foto-overlay';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-label', 'Foto ampliada de ' + (btn.dataset.n || 'ave'));
    ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.88);' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'padding:16px;box-sizing:border-box';
    ov.innerHTML =
      '<button type="button" aria-label="Fechar foto ampliada" onclick="cantoFotoFechar()" ' +
      'style="position:absolute;top:12px;right:12px;width:44px;height:44px;border-radius:50%;' +
      'border:0;background:rgba(255,255,255,.92);font-size:20px;line-height:1;cursor:pointer">✕</button>' +
      '<img alt="' + esc(btn.dataset.n || '') + '" ' +
      'style="max-width:96vw;max-height:76vh;width:auto;height:auto;object-fit:contain;' +
      'border-radius:10px;background:#111">' +
      '<div style="color:#fff;text-align:center;margin-top:12px;max-width:96vw">' +
      '<b style="font-size:19px">' + esc(btn.dataset.n || '') + '</b>' +
      '<div style="font-size:12px;opacity:.85;margin-top:3px">' + esc(btn.dataset.c || '') + '</div>' +
      '<div style="font-size:12px;opacity:.7;margin-top:6px">Toque fora da foto para voltar à lista — a escuta continua.</div></div>';
    const img = ov.querySelector('img');
    img.onerror = () => { if (img.src !== url) img.src = url; };
    img.src = grande;
    ov.addEventListener('click', e => { if (e.target === ov) cantoFotoFechar(); });
    document.body.appendChild(ov);
  };
  window.cantoFotoFechar = function () {
    const ov = $('canto-foto-overlay');
    if (ov) ov.remove();
  };
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') cantoFotoFechar();
  });

  /* Baixar de uma vez as fotos do município para o offline (beta-canto10,
     pedido após o teste de 2026-12-20: no modo avião só aparecia a foto
     já baixada antes). O que já está no cache de fotos é pulado, então
     interromper e tocar de novo retoma sem recomeçar do zero. */
  /* v2 (beta-canto21): o cache v1 guardava a resposta opaca do fetch
     no-cors sem validar — foto do WikiAves contava como guardada mas
     nao abria offline (retangulo vazio no teste em modo aviao de
     2027-01-02). Cache novo descarta o v1 inteiro (o service worker
     apaga o que nao esta na lista) e forca baixar de novo validando. */
  const FOTOS_CACHE = 'passarinhadas-canto-fotos-v2';
  let fotosBaixando = false, fotosAbort = null;

  function fotoDaEspecie(sci) {
    const mapa = window.CantoFotos || {};
    let f = mapa[Core.norm(sci)];
    if (!f && Core.SYNONYMS[Core.norm(sci)]) f = mapa[Core.SYNONYMS[Core.norm(sci)]];
    return f || null;
  }

  function fotosDoMunicipio() {
    const mun = currentMun();
    const todas = typeof catalogItems === 'function' ? catalogItems() : [];
    const especies = mun ? todas.filter(b => (b.municipios || []).includes(mun)) : todas;
    const porUrl = new Map();
    let semFoto = 0, embutidas = 0;
    for (const b of especies) {
      const f = fotoDaEspecie(b.sci);
      if (!f) { semFoto++; continue; }
      /* Foto embutida em base64 (data:) ja esta no aparelho e funciona
         offline; nao entra no pacote de download (o Cache Storage so
         aceita http/https e contava essas como falha permanente). */
      if (String(f[0]).startsWith('data:')) { embutidas++; continue; }
      if (!porUrl.has(f[0])) porUrl.set(f[0], { url: f[0], bytes: f[2] || 0, nome: b.pt });
    }
    const fotos = [...porUrl.values()];
    return { mun, totalEspecies: especies.length, semFoto, embutidas, fotos,
      totalBytes: fotos.reduce((s, f) => s + f.bytes, 0) };
  }

  async function fotosGuardadas(fotos) {
    const guardadas = new Set();
    if (!('caches' in window)) return guardadas;
    try {
      const cache = await caches.open(FOTOS_CACHE);
      for (const f of fotos) {
        /* ignoreVary: a foto guardada pelo download precisa casar com o
           pedido da <img> na exibicao, mesmo se o servidor responder
           Vary: Origin. Resposta visivel quebrada (nao-ok ou nao-imagem)
           nao conta e sai do cache para baixar de novo. */
        const hit = await cache.match(f.url, { ignoreVary: true }).catch(() => null);
        if (!hit) continue;
        const tipo = hit.headers && hit.headers.get ? (hit.headers.get('content-type') || '') : '';
        if (hit.type !== 'opaque' && (!hit.ok || (tipo && !tipo.startsWith('image/')))) {
          await cache.delete(f.url, { ignoreVary: true }).catch(() => {});
          continue;
        }
        guardadas.add(f.url);
      }
    } catch { /* sem cache: conta zero */ }
    return guardadas;
  }

  async function atualizarBotaoFotos() {
    const btn = $('canto-fotos-btn'), txt = $('canto-fotos-txt');
    if (!btn || fotosBaixando) return;
    const { mun, totalEspecies, semFoto, embutidas, fotos, totalBytes } = fotosDoMunicipio();
    const guardadas = await fotosGuardadas(fotos);
    const faltam = fotos.filter(f => !guardadas.has(f.url));
    const faltamBytes = faltam.reduce((s, f) => s + f.bytes, 0);
    const onde = mun || 'Roraima (catálogo inteiro)';
    if (!fotos.length) {
      btn.textContent = '⬇ Baixar fotos das aves de ' + onde + ' para usar offline';
      btn.disabled = true;
      if (txt) txt.textContent = 'Nenhuma foto mapeada para ' + onde + ' ainda.';
      return;
    }
    btn.disabled = !faltam.length;
    btn.textContent = faltam.length
      ? '⬇ Baixar fotos das aves de ' + onde + ' para usar offline (' +
        faltam.length + ' fotos, ~' + mb(faltamBytes) + ')'
      : '✓ Fotos de ' + onde + ' já baixadas para usar offline';
    if (txt) txt.textContent = (guardadas.size + embutidas) + ' de ' + (fotos.length + embutidas) +
      ' fotos já guardadas neste aparelho' +
      (semFoto ? ' · ' + semFoto + ' das ' + totalEspecies + ' espécies ainda sem foto' : '') +
      (faltam.length ? ' · pacote completo ~' + mb(totalBytes) + ', falta baixar ~' + mb(faltamBytes) : '') + '.';
  }

  window.cantoPararFotos = function () {
    if (fotosAbort) fotosAbort.abort();
  };

  window.cantoBaixarFotos = async function () {
    if (fotosBaixando) return;
    const btn = $('canto-fotos-btn'), cancel = $('canto-fotos-cancel');
    const bar = $('canto-fotos-progress'), txt = $('canto-fotos-txt');
    const { mun, fotos } = fotosDoMunicipio();
    const onde = mun || 'Roraima';
    if (!navigator.onLine) {
      if (txt) txt.textContent = 'Sem internet agora. Conecte-se (de preferência no Wi-Fi) e toque de novo para baixar as fotos de ' + onde + '.';
      return;
    }
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(() => {});
    }
    const guardadas = await fotosGuardadas(fotos);
    const faltam = fotos.filter(f => !guardadas.has(f.url));
    if (!faltam.length) { atualizarBotaoFotos(); return; }
    const totalBytes = faltam.reduce((s, f) => s + f.bytes, 0);
    fotosBaixando = true;
    fotosAbort = new AbortController();
    if (btn) btn.disabled = true;
    if (cancel) cancel.classList.remove('hide');
    if (bar) { bar.classList.remove('hide'); bar.max = faltam.length; bar.value = 0; }
    let feitas = 0, baixados = 0, falhas = 0, proxima = 0;
    const mostrar = () => {
      if (bar) bar.value = feitas;
      if (txt) txt.textContent = 'Baixando fotos de ' + onde + ': ' + feitas + '/' +
        faltam.length + ' · ' + mb(baixados) + ' de ~' + mb(totalBytes) +
        (falhas ? ' · ' + falhas + ' falharam (toque de novo para tentar só as que faltam)' : '');
    };
    mostrar();
    let cache = null;
    try { cache = 'caches' in window ? await caches.open(FOTOS_CACHE) : null; } catch { cache = null; }
    /* Uma foto so conta como guardada se ela realmente abre: primeiro
       tenta fetch com CORS (Wikimedia permite: da para conferir status
       e tipo); sem CORS (WikiAves/S3), valida carregando num <img> de
       verdade — erro de imagem (ex.: 403) nao entra no cache nem conta.
       So depois guarda a resposta no cache v2, na mesma URL exibida. */
    function imagemAbre(url) {
      return new Promise(resolve => {
        const img = new Image();
        const fim = ok => { img.onload = img.onerror = null; resolve(ok); };
        img.onload = () => fim(img.naturalWidth > 0);
        img.onerror = () => fim(false);
        img.src = url;
      });
    }
    async function baixarFoto(f) {
      try {
        const res = await fetch(f.url, { mode: 'cors', signal: fotosAbort.signal });
        const tipo = res.headers.get('content-type') || '';
        if (res.ok && tipo.startsWith('image/')) {
          if (cache) await cache.put(f.url, res.clone());
          return !cache || !!(await cache.match(f.url, { ignoreVary: true }).catch(() => null));
        }
        return false; /* servidor respondeu, mas nao e imagem: nao guarda */
      } catch (err) {
        if (fotosAbort.signal.aborted) throw err;
        /* Sem CORS: valida pela imagem e guarda a resposta opaca. */
        if (!(await imagemAbre(f.url))) return false;
        const res = await fetch(f.url, { mode: 'no-cors', signal: fotosAbort.signal });
        if (cache) await cache.put(f.url, res.clone());
        return !cache || !!(await cache.match(f.url, { ignoreVary: true }).catch(() => null));
      }
    }
    async function trabalhador() {
      while (proxima < faltam.length && !fotosAbort.signal.aborted) {
        const f = faltam[proxima++];
        try {
          if (await baixarFoto(f)) baixados += f.bytes;
          else falhas++;
        } catch (err) {
          if (!fotosAbort.signal.aborted) falhas++;
        }
        feitas++;
        mostrar();
      }
    }
    await Promise.all([trabalhador(), trabalhador(), trabalhador(), trabalhador()]);
    const interrompido = fotosAbort.signal.aborted;
    fotosBaixando = false;
    fotosAbort = null;
    if (cancel) cancel.classList.add('hide');
    if (bar) bar.classList.add('hide');
    if (btn) btn.disabled = false;
    await atualizarBotaoFotos();
    if (txt && (interrompido || falhas)) {
      txt.textContent = (interrompido
        ? 'Download interrompido. ' : 'Download terminou com ' + falhas + ' falhas. ') +
        txt.textContent + ' Toque no botão de novo para continuar de onde parou.';
    } else if (txt) {
      txt.textContent = '✓ Fotos de ' + onde + ' guardadas: ' + txt.textContent;
    }
    renderSuggestions();
  };

  function renderSuggestions() {
    const box = $('canto-results');
    if (!box) return;
    const mun = currentMun();
    const showOutside = $('canto-outside') && $('canto-outside').checked;
    const sortMode = ($('canto-sort') && $('canto-sort').value) || 'confianca';
    const acumuladas = session.detections(sortMode);
    const { visiveis, ocultas, foraDoCatalogo } =
      Core.filterSuggestions(acumuladas, mun, showOutside, sortMode);
    if (!acumuladas.length && !session.excludedList().length) {
      box.innerHTML = '<p class="sub">' + (state === 'listening'
        ? 'Ouvindo… aponte o celular para a ave cantando. As aves ouvidas vão ficando nesta lista.'
        : 'Nenhuma ave ouvida ainda nesta sessão.') + '</p>';
      return;
    }
    let html = '';
    if (mun) {
      html += '<p class="sub">Aves ouvidas nesta sessão — <b>' + esc(mun) + '</b> (' +
        acumuladas.length + '). Nada entra no registro sem você tocar em Adicionar.' +
        (ocultas ? ' · ' + ocultas + ' fora da lista do município (marque a caixa para ver)' : '') + '</p>';
    }
    html += visiveis.map(d => {
      const pct = Math.round(d.confidence * 100);
      const nome = d.item.pt;
      const podeSer = (d.podeSer || []).map(f => f.pt).join(', ');
      return abreEntry(d.item.sci, nome) + '<b>' + esc(nome) + '</b> ' +
        '<span class="status-badge">' + pct + '%</span> ' +
        '<i>' + esc(d.item.sci) + '</i>' +
        (mun && !d.noMunicipio ? '<div class="sub">Fora da lista de ' + esc(mun) + ' — confira com cuidado.</div>' : '') +
        (podeSer ? '<div class="sub">Pode ser também: ' + esc(podeSer) + ' (sem classe própria no modelo).</div>' : '') +
        (d.via === 'confusao_local' && d.confusao ? '<div class="sub">' +
          esc(d.confusao.aviso || ('O modelo ouviu como ' + d.confusao.pt + ' (' +
            d.confusao.sci + '), que não tem registro em RR — aqui provavelmente é ' +
            nome + '. Confira antes de adicionar.')) + '</div>' : '') +
        metaSessao(d) +
        '<div class="acts"><button type="button" data-n="' + esc(nome) + '" data-p="' + pct +
        '" onclick="cantoAdicionar(this.dataset.n,this.dataset.p)">' +
        (addedSession.some(a => a.nome === nome) ? '✓ Adicionada — adicionar mais um' : '＋ Adicionar') +
        '</button>' +
        (d.confusao && d.confusao.guianaPt
          ? '<button type="button" data-n="' + esc(d.confusao.guianaPt) + '" data-p="' + pct +
            '" data-s="' + esc(d.confusao.sci) +
            '" onclick="cantoAdicionar(this.dataset.n,this.dataset.p,this.dataset.s,true)">' +
            '＋ Adicionar como ' + esc(d.confusao.guianaPt) + '</button>' : '') +
        btnExcluir(d) + '</div></div></div>';
    }).join('');
    if (!visiveis.length && acumuladas.length) {
      html += '<p class="sub">Nada da lista de ' + esc(mun || 'Roraima') +
        ' na lista da sessão. Marque “mostrar também fora da lista do município” ou baixe o limiar.</p>';
    }
    if (foraDoCatalogo.length) {
      /* Fora do catálogo também pode ser adicionada (pedido de Joeldson,
         2026-12-18: ainda há muitas aves por aqui sem identificação).
         Entra só no registro da saída, marcada como fora do catálogo;
         nada é cadastrado no catálogo compartilhado automaticamente. */
      html += '<p class="sub" style="margin-top:10px">Ouvido, mas fora do catálogo de Roraima ' +
        '(pode ser espécie ainda sem registro — dá para adicionar e confirmar depois):</p>' +
        foraDoCatalogo.map(d => {
          const pct = Math.round(d.confidence * 100);
          return abreEntry(d.sci, d.pt) + '<b>' + esc(d.pt) + '</b> ' +
            '<span class="status-badge">' + pct + '%</span> ' +
            '<i>' + esc(d.sci) + '</i>' +
            '<div class="sub">Fora do catálogo de Roraima — confira com cuidado.</div>' +
            metaSessao(d) +
            '<div class="acts"><button type="button" data-n="' + esc(d.pt) +
            '" data-p="' + pct + '" data-s="' + esc(d.sci) +
            '" onclick="cantoAdicionar(this.dataset.n,this.dataset.p,this.dataset.s,true)">' +
            (addedSession.some(a => a.nome === d.pt) ? '✓ Adicionada — adicionar mais um' : '＋ Adicionar') +
            '</button>' + btnExcluir(d) + '</div></div></div>';
        }).join('');
    }
    const excluidas = session.excludedList();
    if (excluidas.length) {
      html += '<div class="acts" style="margin-top:10px"><button type="button" ' +
        'onclick="cantoMostrarExcluidas()">' +
        (showExcluded ? 'Esconder excluídas' : 'Mostrar excluídas') +
        ' (' + excluidas.length + ')</button></div>';
      if (showExcluded) {
        html += excluidas.map(e =>
          '<div class="catalog-entry"><b>' + esc(nomeDet(e.det)) + '</b> ' +
          '<span class="status-badge">' + Math.round(e.maxConfidence * 100) + '%</span> ' +
          '<div class="sub">Excluída nesta sessão — não volta mesmo se cantar de novo.</div>' +
          '<div class="acts"><button type="button" data-k="' + esc(e.key) +
          '" onclick="cantoRecuperar(this.dataset.k)">↩ Recuperar</button></div></div>').join('');
      }
    }
    box.innerHTML = html;
  }

  /* Passarinhada de destino: a selecionada no registro rápido; se for
     "criar nova", cria uma saída pessoal (data/hora/local do formulário
     se preenchidos, senão hoje/agora) e reusa a mesma nas próximas
     adições desta abertura do modal. */
  function resolveTrip() {
    const sel = $('q-trip');
    const selected = sel ? sel.value : '__new__';
    if (selected && selected !== '__new__') {
      const t = trips.find(x => x.id === selected);
      if (t) return { trip: t, criou: false };
    }
    if (sessionTripId) {
      const t = trips.find(x => x.id === sessionTripId);
      if (t) return { trip: t, criou: false };
      sessionTripId = null;
    }
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0') + ':' +
      String(now.getMinutes()).padStart(2, '0');
    const trip = {
      id: 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      tipo: 'Pessoal',
      data: ($('q-date') && $('q-date').value) || hoje(),
      hora: ($('q-time') && $('q-time').value) || hh,
      cliente: '', tel: '', pessoas: 1,
      local: ($('q-local') && $('q-local').value.trim()) || 'Local não informado',
      lat: '', lon: '', mun: cfg.mun, uf: cfg.uf,
      alvos: '', status: 'Concluída', notas: '', obs: [],
    };
    trips.unshift(trip);
    sessionTripId = trip.id;
    return { trip, criou: true };
  }

  function renderAdded() {
    const box = $('canto-added');
    if (!box) return;
    if (!addedSession.length && !lastConfirm) { box.innerHTML = ''; return; }
    let html = '';
    if (lastConfirm) {
      html += '<div class="soft-alert" role="status">' + esc(lastConfirm) + '</div>';
    }
    if (addedSession.length) {
      html += '<p class="sub" style="margin-top:8px">Adicionadas nesta sessão (' +
        addedSession.length + '): ' +
        addedSession.map(a => esc(a.nome) + (a.fora ? ' (fora do catálogo)' : '') +
          (a.tipo === 'inc' ? ' (+1)' : '')).join(', ') +
        '</p><div class="acts"><button type="button" onclick="cantoDesfazer()">↩ Desfazer a última</button></div>';
    }
    box.innerHTML = html;
  }

  /* Adiciona sem fechar o modal e sem parar de ouvir. Com fora=true
     (ave fora do catálogo de Roraima), o registro guarda nome comum +
     científico e observação marcada; não cadastra nada no catálogo. */
  window.cantoAdicionar = function (nome, pct, sci, fora, guiana) {
    try {
      const { trip, criou } = resolveTrip();
      trip.obs = trip.obs || [];
      const note = fora
        ? 'Identificado pelo canto (beta), confiança ' + pct + '%. FORA do catálogo de ' +
          'Roraima — possível espécie ainda sem registro, confirmar.'
        : 'Identificado pelo canto (beta), confiança ' + pct + '% — confirmar em campo.';
      const existing = trip.obs.findIndex(o => o.sp === nome);
      let entry;
      if (existing >= 0) {
        trip.obs[existing].n = (parseInt(trip.obs[existing].n, 10) || 1) + 1;
        entry = { nome, pct, tripId: trip.id, index: existing, tipo: 'inc', criouTrip: criou, fora: !!fora, guiana: !!guiana };
        lastConfirm = '✓ ' + nome + ' já estava na lista — quantidade agora ' + trip.obs[existing].n + '.';
      } else {
        const cat = fora ? null
          : (typeof findSpecies === 'function' ? findSpecies(nome) : null);
        trip.obs.push({ sp: nome, scientific: sci || (cat ? cat.sci : ''), n: 1, foto: false,
          photoId: '', lat: '', lon: '', nt: note });
        entry = { nome, pct, tripId: trip.id, index: trip.obs.length - 1, tipo: 'add', criouTrip: criou, fora: !!fora, guiana: !!guiana };
        lastConfirm = '✓ ' + nome + ' adicionado' +
          (fora ? ' (fora do catálogo de Roraima — confirmar depois)' : '') +
          (criou ? ' em uma nova saída pessoal.' : ' à passarinhada selecionada.');
      }
      if (!sv('bd_trips', trips)) {
        // desfaz em memória o que não salvou
        if (entry.tipo === 'inc') trip.obs[entry.index].n -= 1;
        else trip.obs.splice(entry.index, 1);
        if (criou) { trips.splice(trips.indexOf(trip), 1); sessionTripId = null; }
        lastConfirm = 'Não consegui salvar. Libere espaço no navegador ou exporte um backup.';
        renderAdded();
        return;
      }
      addedSession.push(entry);
      if (typeof render === 'function') render();
      const sel = $('q-trip');
      if (sel && sel.value !== trip.id) {
        sel.value = trip.id;
        if (typeof quickTripChange === 'function') quickTripChange();
      }
      renderAdded();
      renderSuggestions();
    } catch (err) {
      lastConfirm = 'Não consegui adicionar: ' + ((err && err.message) || err);
      renderAdded();
    }
  };
  window.cantoUsar = window.cantoAdicionar; // compatibilidade

  window.cantoDesfazer = function () {
    const entry = addedSession[addedSession.length - 1];
    if (!entry) return;
    const trip = trips.find(x => x.id === entry.tripId);
    if (trip && trip.obs) {
      if (entry.tipo === 'inc') {
        const o = trip.obs[entry.index];
        if (o && o.sp === entry.nome) {
          o.n = (parseInt(o.n, 10) || 1) - 1;
          if (o.n < 1) trip.obs.splice(entry.index, 1);
        }
      } else {
        let i = entry.index;
        if (!trip.obs[i] || trip.obs[i].sp !== entry.nome) {
          i = trip.obs.map(o => o.sp).lastIndexOf(entry.nome);
        }
        if (i >= 0) trip.obs.splice(i, 1);
      }
      if (entry.criouTrip && !trip.obs.length) {
        trips.splice(trips.indexOf(trip), 1);
        if (sessionTripId === trip.id) sessionTripId = null;
      }
    }
    if (!sv('bd_trips', trips)) {
      lastConfirm = 'Não consegui salvar o desfazer. Libere espaço no navegador.';
      renderAdded();
      return;
    }
    addedSession.pop();
    lastConfirm = '↩ ' + entry.nome + ' removido.';
    if (typeof render === 'function') render();
    const sel = $('q-trip');
    if (sel && entry.criouTrip && !trips.some(t => t.id === entry.tripId)) {
      sel.value = '__new__';
      if (typeof quickTripChange === 'function') quickTripChange();
    }
    renderAdded();
    renderSuggestions();
  };

  window.cantoExcluir = function (key) {
    if (session.exclude(key)) {
      lastConfirm = '✕ Ave excluída da lista — não volta nesta sessão.';
      renderAdded();
    }
    renderSuggestions();
  };
  window.cantoRecuperar = function (key) {
    if (session.recover(key)) renderSuggestions();
  };
  window.cantoMostrarExcluidas = function () {
    showExcluded = !showExcluded;
    renderSuggestions();
  };
  window.cantoLimparLista = function () {
    session.reset();
    showExcluded = false;
    lastConfirm = 'Lista da sessão limpa. As aves já adicionadas continuam na passarinhada.';
    renderAdded();
    renderSuggestions();
  };

  function showProgress(loaded, total) {
    const bar = $('canto-progress');
    const txt = $('canto-progress-txt');
    if (bar) { bar.max = total; bar.value = loaded; }
    if (txt) txt.textContent = 'Baixando o pacote de identificação: ' + mb(loaded) + ' de ' + mb(total);
  }

  function setState(next, message) {
    state = next;
    const msg = $('canto-msg');
    const btnDownload = $('canto-download');
    const btnListen = $('canto-listen');
    const btnArquivo = $('canto-arquivo-btn');
    if (btnArquivo) btnArquivo.classList.toggle('hide', !(next === 'ready' || next === 'listening'));
    const prog = $('canto-progress-wrap');
    if (!msg) return;
    if (prog) prog.classList.toggle('hide', next !== 'downloading');
    if (btnDownload) btnDownload.classList.toggle('hide', !(next === 'idle' || next === 'error'));
    if (btnListen) {
      btnListen.classList.toggle('hide', !(next === 'ready' || next === 'listening'));
      btnListen.textContent = next === 'listening' ? 'Parar de ouvir' : 'Ouvir o canto';
      btnListen.classList.toggle('pri', next !== 'listening');
    }
    msg.textContent =
      next === 'idle' ? 'Para identificar pelo canto, baixe uma vez o pacote (' + mb(TOTAL_BYTES) +
        ', de preferência no Wi-Fi). Depois funciona sem internet, e o áudio é analisado no próprio aparelho.' :
      next === 'downloading' ? 'Baixando… não feche esta tela.' :
      next === 'ready' ? 'Pacote pronto. Toque em “Ouvir o canto” perto da ave cantando, ou em “Analisar gravação” para anexar um canto gravado (ex.: do Field Recorder).' :
      next === 'listening' ? 'Ouvindo… análise a cada ~1 segundo.' :
      (message || 'Algo deu errado.');
  }

  async function openCanto() {
    const modal = $('canto-modal');
    if (!modal) return;
    modal.classList.remove('hide');
    pedirMunicipioGPS();
    renderAdded();
    atualizarBotaoFotos();
    if (workerReady) { setState(state === 'listening' ? 'listening' : 'ready'); renderSuggestions(); return; }
    if (await packageCached()) {
      setState('downloading');
      const txt = $('canto-progress-txt');
      if (txt) txt.textContent = 'Abrindo o pacote guardado no aparelho…';
      try { await loadFromCache(); setState('ready'); }
      catch (err) { setState('error', 'Não consegui abrir o pacote guardado: ' + err.message); }
    } else {
      setState(navigator.onLine ? 'idle' : 'error',
        navigator.onLine ? '' :
        'Sem internet e o pacote ainda não foi baixado. Conecte-se uma vez (de preferência no Wi-Fi) para baixar; depois funciona offline.');
    }
    renderSuggestions();
  }

  function closeCanto() {
    arquivoCancelado = true;
    sessionTripId = null;
    session.reset();
    showExcluded = false;
    stopListening();
    const modal = $('canto-modal');
    if (modal) modal.classList.add('hide');
  }

  window.openCanto = openCanto;
  window.closeCanto = closeCanto;
  window.cantoDownload = downloadPackage;
  window.cantoToggleListen = function () {
    if (state === 'listening') stopListening();
    else startListening();
  };
  window.cantoRender = renderSuggestions;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state === 'listening') stopListening();
  });
})();
