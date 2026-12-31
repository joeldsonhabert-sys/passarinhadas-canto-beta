/* Passarinhadas — Identificar pelo canto (beta): lógica pura.
   Sem DOM, sem rede: roda no navegador (window.CantoCore) e nos testes em Node.
   O pós-processamento segue o padrão da PWA oficial do BirdNET (código MIT,
   birdnet-team/real-time-pwa, public/js/birdnet/post-process.js): pooling
   log-mean-exp das últimas janelas, multiplicadores de falsos positivos,
   support gate e limiar. O filtro geográfico aqui NÃO é o geomodel: é a
   lista municipal do Passarinhadas (MUN_RR / catalogItems().municipios). */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CantoCore = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  /* Nome científico do modelo -> nome científico do catálogo, quando é a
     MESMA espécie com nome antigo no modelo (sinônimo verdadeiro).
     Levantado em birdnet-cobertura.json (2026-12-13). */
  const SYNONYMS = {
    'antiurus maculicaudus': 'hydropsalis maculicaudus', // bacurau-de-rabo-maculado
    'neochen jubata': 'oressochen jubatus',              // pato-corredor
  };

  /* Espécies do catálogo SEM classe própria no modelo (sensu lato): o modelo
     só conhece a espécie-mãe pré-desmembramento. Quando a mãe é detectada,
     a sugestão mostra a mãe (se ela também está no catálogo) e avisa que
     pode ser a filha. Chave: científico da mãe no modelo.
     Fonte: birdnet-cobertura.json, status sensu_lato (19 casos). */
  const SENSU_LATO = {
    'automolus infuscatus': ['Automolus cervicalis'],
    'bubo virginianus': ['Bubo nacurutu'],
    'camptostoma obsoletum': ['Camptostoma napaeum'],
    'elaenia albiceps': ['Elaenia chilensis'],
    'epinecrophylla haematonota': ['Epinecrophylla pyrrhonota'],
    'icterus cayanensis': ['Icterus chrysocephalus'],
    'myiothlypis rivularis': ['Myiothlypis mesoleuca'],
    'myrmoborus myotherinus': ['Myrmoborus stictopterus'],
    'percnostola rufifrons': ['Percnostola subcristata'],
    'piculus chrysochloros': ['Piculus capistratus'],
    'picumnus exilis': ['Picumnus buffonii', 'Picumnus undulatus'],
    'piranga flava': ['Piranga lutea'],
    'pteroglossus azara': ['Pteroglossus flavirostris'],
    'saucerottia viridigaster': ['Saucerottia cupreicauda'],
    'turdus ignobilis': ['Turdus murinus'],
    'turdus albicollis': ['Turdus phaeopygus'],
    'tyrannus savana': ['Tyrannus monachus'],
    'clibanornis rubiginosus': ['Clibanornis obscurus'],
  };

  /* Confusões locais conhecidas em RR (veredito de campo de Joeldson):
     espécie fora do catálogo que o modelo sugere no lugar de uma daqui.
     Fim-fim (Euphonia chlorotica) não tem registro em RR; em Normandia,
     em 2026-12-19, o modelo o sugeriu a 91% — o canto era, pela decisão
     dele, do gaturamo-capim (Euphonia finschi). A sugestão passa a ser
     o gaturamo-capim, com aviso do nome que o modelo ouviu, em vez de
     entrar como fim-fim no registro. */
  const CONFUSOES_LOCAIS = {
    'euphonia chlorotica': { alvo: 'euphonia finschi' },
    /* Corrupião-venezuelano (Icterus icterus, lista da Guiana): em
       2026-12-19 o modelo chamou assim o joão-pinto de Normandia.
       Veredito de Joeldson (2026-12-22): o corrupião-venezuelano é
       diferente — quando o identificador marcar, a tela já põe como
       joão-pinto (título, foto e adicionar principal), com aviso curto
       e discreto, sem destacar o nome do corrupião. A possibilidade
       Guiana NÃO é apagada — botão secundário oferece adicionar como
       corrupião-venezuelano se ele julgar que é (sem bandeira desde a beta-canto14). */
    'icterus icterus': { alvo: 'icterus croconotus', alternativaGuiana: true,
      aviso: 'Confira antes de adicionar — se for mesmo a espécie de fora, ' +
        'use o botão abaixo.' },
    /* Jandaia-amarela (Aratinga solstitialis): em 2026-12-25, numa
       gravação que Joeldson confirmou ser dela, o modelo sugeriu
       Aratinga nenday a 86% e jandaia-de-testa-vermelha
       (A. auricapillus) a 70% em 3 momentos. As duas sugestões
       passam a entrar direto como jandaia-amarela, com aviso do
       nome que o modelo ouviu para ele conferir antes de adicionar. */
    'aratinga nenday': { alvo: 'aratinga solstitialis' },
    'aratinga auricapillus': { alvo: 'aratinga solstitialis' },
    /* Casaca-de-couro-amarelo (Furnarius leucopus): em outra
       gravação analisada em 2026-12-25, o modelo sugeriu joão-de-barro
       (F. rufus) a 74%. Veredito de Joeldson: aqui ele está
       confundindo o casaca-de-couro-amarelo com o joão-de-barro.
       A sugestão entra como casaca-de-couro-amarelo, com aviso. */
    'furnarius rufus': { alvo: 'furnarius leucopus' },
    /* Sabiá-barranco (Turdus leucomelas): em 2026-12-25 Joeldson
       relatou que o identificador acerta o sabiá-barranco, mas
       também o sugere como tordo-pardo (T. grayi, América Central
       ao norte da Colômbia, fora do catálogo de RR). Veredito dele:
       é o sabiá-barranco. A sugestão de tordo-pardo entra direto
       como sabiá-barranco, com aviso; se o modelo também acertar
       o nome exato na mesma sessão, as duas linhas se fundem na
       maior confiança, sem duplicar. */
    'turdus grayi': { alvo: 'turdus leucomelas' },
  };

  /* Fronteira Guiana (levantamento 2026-12-18, aprovado por Joeldson):
     espécies do Rupununi/Karasabai/Lethem e da mata do Maú/Ireng que NÃO
     estão no catálogo de RR, mas o modelo reconhece. Ganham selo próprio
     no identificador, sem entrar no catálogo oficial. Fim-fim fica fora
     do destaque por decisão dele (confusão com gaturamo-capim). As 8
     últimas foram conferidas nas labels do modelo em 2026-12-18.
     Fonte: guiana-fronteira-2026-12-18.json (Avibase GYut x catálogo). */
  const GUIANA = {
    'chrysuronia leucogaster': 'beija-flor-de-barriga-branca',
    'pseudocolopteryx sclateri': 'tricolino-crestudo',
    'gallinago undulata': 'narcejão',
    'dendrocygna bicolor': 'marreca-caneleira',
    'laterallus flaviventer': 'sanã-amarela',
    'botaurus involucris': 'socó-boi-baio',
    'himantopus mexicanus': 'pernilongo-de-costas-negras',
    'melanerpes candidus': 'pica-pau-branco',
    'sublegatus arenarum': 'guaracava-modesta-do-norte',
    'icterus icterus': 'corrupião-venezuelano',
    'quiscalus lugubris': 'graúna-caribenha',
    'spiza americana': 'dickcissel',
    'anhima cornuta': 'anhuma',
    'crypturellus brevirostris': 'inhambu-ferrugíneo',
    'geotrygon violacea': 'juriti-vermelha',
    'phaethornis longuemareus': 'rabo-branco-pequeno',
    'anthracothorax viridigula': 'beija-flor-de-veste-verde',
    'avocettula recurvirostris': 'beija-flor-de-bico-virado',
    'aramides axillaris': 'saracura-de-pescoço-ruivo',
    'accipiter poliogaster': 'gavião-pombo-pequeno',
    'astur bicolor': 'gavião-bombachinha-grande',
    'veniliornis sanguineus': 'pica-pau-sanguíneo',
    'touit batavicus': 'periquito-de-asa-azul',
    'forpus modestus': 'periquito-de-bico-escuro',
    'euchrepomis callinota': 'choquinha-de-sobre-ruivo',
    'thamnophilus melanothorax': 'choca-de-cauda-pintada',
    'malacoptila fusca': 'barbudo-de-peito-branco',
    'nonnula rubecula': 'macuru',
    'herpsilochmus sticturus': 'chorozinho-de-cauda-pintada',
    'herpsilochmus stictocephalus': 'chorozinho-de-todd',
    'myrmornis torquata': 'formigueiro-de-banda-branca',
    'conopophaga aurita': 'chupa-dente-de-cinta',
    'hylopezus macularius': 'torom-pintado',
    'certhiasomus stictolaemus': 'arapaçu-de-garganta-pintada',
    'deconychura pallida': 'arapaçu-rabudo-pálido',
    'xenops mexicanus': 'bico-virado-miúdo-do-norte',
    'microxenops milleri': 'bico-virado-de-cauda-ruiva',
    'neophilydor erythrocercum': 'limpa-folha-de-sobre-ruivo',
    'neopelma pallescens': 'fruxu-do-cerradão',
    'lepidothrix serena': 'uirapuru-de-testa-branca',
    'pipra aureola': 'uirapuru-vermelho',
    'pyroderus scutatus': 'pavó',
    'pachyramphus viridis': 'caneleiro-verde',
    'hemitriccus josephinae': 'maria-de-bico-chato',
    'phylloscartes virescens': 'borboletinha-do-mato',
    'lophotriccus vitiosus': 'maria-fiteira',
    'contopus bogotensis': 'piuí-tropical-do-norte',
    'knipolegus poecilurus': 'maria-preta-de-cauda-ruiva',
    'ramphotrigon megacephalum': 'maria-cabeçuda',
    'coccyzus minor': 'papa-lagarta-do-mangue',
    'eudocimus ruber': 'guará',
    'nyctanassa violacea': 'savacu-de-coroa',
    'butorides virescens': 'socozinho-verde',
    'buteogallus aequinoctialis': 'gavião-caranguejeiro-ruivo',
    'buteogallus anthracinus': 'gavião-preto-comum',
    'vireo altiloquus': 'juruviara-de-bigode',
    'chlorophonia cyanocephala': 'gaturamo-de-sobre-dourado',
    'contopus nigrescens': 'piuí-preto',
    'empidonomus aurantioatrocristatus': 'peitica-de-chapéu-preto',
    'polioptila guianensis': 'balança-rabo-guianense',
    'cistothorus platensis': 'corruíra-do-campo',
    'periporphyrus erythromelas': 'bicudo-encarnado',
    'cyanicterus cyanicterus': 'pipira-azul',
    'sporophila ruficollis': 'caboclinho-de-papo-escuro',
    'asemospiza fuliginosa': 'cigarra-preta',
  };

  function guianaInfo(sci) {
    const pt = GUIANA[norm(sci)];
    return pt ? { sci, pt } : null;
  }

  /* Fora do catálogo só aparece se for plausível na fronteira
     (lista interna acima). Decisão de Joeldson em 2026-12-31, depois
     de o modelo sugerir em Normandia cimitarra-da-formosa
     (Pomatorhinus musicus, Taiwan) a 74% e tordo-grande
     (Turdus fuscater, México) a 52%, com sabiá-barranco, bem-te-vi,
     sanhaço-da-amazônia e provavelmente curruíra cantando:
     "Não mapeia o tordo, só filtra os absurdos". Ou seja, NENHUMA
     correção nova de confusão aqui — espécie de outro continente
     simplesmente não entra na lista acumulada nem na seção
     "Fora do catálogo de Roraima". Ave do catálogo, correção de
     confusão já aprovada pelo ouvido dele e filha sensu lato
     continuam passando normalmente. */
  function foraDoCatalogoPlausivel(det) {
    if (!det) return false;
    if (det.item) return true;
    if (det.podeSer && det.podeSer.length) return true;
    return !!(det.guiana || guianaInfo(det.sci));
  }

  /* Índice do catálogo por nome científico normalizado.
     items: catalogItems() do app — {pt, en, sci, municipios:[...]} */
  function buildCatalogIndex(items) {
    const bySci = new Map();
    for (const b of items || []) {
      if (b && b.sci) bySci.set(norm(b.sci), b);
    }
    return bySci;
  }

  /* Uma detecção do modelo -> entrada do catálogo (ou null) + notas.
     det: {sci, pt, en, confidence}; bySci: buildCatalogIndex() */
  function mapDetection(det, bySci) {
    const key = norm(det.sci);
    let item = bySci.get(key) || null;
    let via = item ? 'exata' : null;
    if (!item && SYNONYMS[key]) {
      item = bySci.get(SYNONYMS[key]) || null;
      if (item) via = 'sinonimo';
    }
    const filhas = (SENSU_LATO[key] || [])
      .map(sci => bySci.get(norm(sci)))
      .filter(Boolean)
      .filter(f => !item || norm(f.sci) !== norm(item.sci));
    if (!item && CONFUSOES_LOCAIS[key]) {
      const conf = CONFUSOES_LOCAIS[key];
      const local = bySci.get(conf.alvo) || null;
      if (local) {
        const g = conf.alternativaGuiana ? guianaInfo(det.sci) : null;
        return { ...det, item: local, via: 'confusao_local', podeSer: [],
          guiana: null,
          confusao: { pt: g ? g.pt : det.pt, sci: det.sci,
            aviso: conf.aviso || null, guianaPt: g ? g.pt : null } };
      }
    }
    if (!item && filhas.length === 1) {
      // A mãe não está no catálogo e só há uma filha: a detecção é dela.
      // Ex.: Epinecrophylla haematonota (fora do catálogo desde a 1.5.16)
      // -> choquinha-do-rio-negro.
      item = filhas[0];
      via = 'sensu_lato';
      return { ...det, item, via, podeSer: [], guiana: null };
    }
    return { ...det, item, via, podeSer: filhas,
      guiana: item ? null : guianaInfo(det.sci) };
  }

  /* Filtra/ordena sugestões pelo município.
     detections: já mapeadas com mapDetection.
     munName: município selecionado (ex. "Normandia") ou null.
     showOutside: mostrar também as fora da lista do município.
     Regras:
       - só aves do catálogo entram na lista principal;
       - com município utilizável e showOutside=false, só quem tem o
         município em item.municipios (ou uma filha sensu lato que tenha);
       - fora do catálogo só vai para `foraDoCatalogo` se for plausível
         na fronteira (lista interna, sem selo nem nome de país na tela);
         chute absurdo de outro continente é descartado (2026-12-31). */
  function filterSuggestions(detections, munName, showOutside, sortMode) {
    const inMun = d => {
      if (!munName) return true;
      const muns = new Set();
      if (d.item) (d.item.municipios || []).forEach(m => muns.add(m));
      (d.podeSer || []).forEach(f => (f.municipios || []).forEach(m => muns.add(m)));
      return muns.has(munName);
    };
    const doCatalogo = [], foraDoCatalogo = [], foraGuiana = [];
    let descartadas = 0;
    for (const d of detections || []) {
      if (d.item) doCatalogo.push({ ...d, noMunicipio: inMun(d) });
      else if (!foraDoCatalogoPlausivel(d)) descartadas++;
      else if (d.guiana || guianaInfo(d.sci)) {
        /* A lista de fronteira segue valendo só para dar nome em
           português (e foto) à ave de fora. Na tela não há mais selo
           nem seção da Guiana (decisão de Joeldson, 2026-12-25): ave
           fora do catálogo pode vir da Guiana, da Venezuela ou de
           outro lugar, então cai tudo em "fora do catálogo de
           Roraima", sem cravar origem. */
        const g = d.guiana || guianaInfo(d.sci);
        foraDoCatalogo.push({ ...d, guiana: g, pt: g.pt });
      } else foraDoCatalogo.push(d);
    }
    const ordenar = arr => sortMode === 'chegada'
      ? arr.sort((a, b) => ((a.sessao && a.sessao.order) || 0) - ((b.sessao && b.sessao.order) || 0))
      : arr.sort((a, b) => b.confidence - a.confidence);
    ordenar(doCatalogo);
    // Mesma espécie duas vezes (ex.: gaturamo-capim exato e via fim-fim):
    // fica só a detecção de maior confiança.
    const vistos = new Set();
    for (let i = 0; i < doCatalogo.length; i++) {
      const k = norm(doCatalogo[i].item.sci);
      if (vistos.has(k)) { doCatalogo.splice(i, 1); i--; } else vistos.add(k);
    }
    ordenar(foraGuiana);
    ordenar(foraDoCatalogo);
    const visiveis = (munName && !showOutside)
      ? doCatalogo.filter(d => d.noMunicipio)
      : doCatalogo;
    const ocultas = doCatalogo.length - visiveis.length;
    return { visiveis, ocultas, foraGuiana, foraDoCatalogo, descartadas };
  }

  /* ---------------- lista acumulada da sessão (estilo Merlin) ----------
     Pedido de Joeldson (2026-12-19): a lista das aves ouvidas PERMANECE
     enquanto identifica, e cada ave tem Adicionar ou Excluir — nada
     entra no registro sem ele tocar em Adicionar (curadoria, diferente
     do Merlin/eBird). Detecção repetida não duplica: atualiza confiança
     máxima e horário da última. Excluída não volta nesta sessão, mesmo
     detectada de novo; dá para recuperar.

     "Ouvida em N momentos" conta EPISÓDIOS de canto, não análises
     (correção beta-canto11, relato de Joeldson em 2026-12-20: o pássaro
     cantava uma vez, parava, e a contagem seguia 5×, 6×, 7×...).
     Cada análise roda a cada ~1,1 s sobre janela de 3 s, e o pooling
     segura o canto por várias análises — contar análise infla. Então
     count só sobe quando a espécie volta a ser detectada depois de
     EPISODE_GAP_MS sem nenhuma detecção dela: canto único ou contínuo
     = 1 momento; cantos separados por silêncio = vários momentos. */
  const EPISODE_GAP_MS = 6000;
  function identityKey(det) {
    if (det.item) return 'cat:' + norm(det.item.sci);
    return 'fora:' + norm(det.sci);
  }

  class SessionList {
    constructor() { this.reset(); }
    reset() { this.entries = new Map(); this.seq = 0; }
    add(detections, now) {
      const t = now || Date.now();
      for (const det of detections || []) {
        /* Absurdo fora do catálogo nem acumula: não polui a lista,
           a contagem de momentos nem a de excluídas (2026-12-31). */
        if (!foraDoCatalogoPlausivel(det)) continue;
        const key = identityKey(det);
        const e = this.entries.get(key);
        if (!e) {
          this.entries.set(key, { key, det, maxConfidence: det.confidence,
            lastConfidence: det.confidence, count: 1, firstAt: t, lastAt: t,
            order: this.seq++, excluded: false });
        } else {
          /* Novo episódio só após silêncio de verdade sem a espécie;
             detecção contínua (janelas sobrepostas/pooling do mesmo
             canto) atualiza confiança e horário sem inflar a contagem. */
          if (t - e.lastAt >= EPISODE_GAP_MS) e.count++;
          e.lastAt = t;
          e.lastConfidence = det.confidence;
          if (det.confidence >= e.maxConfidence) {
            e.maxConfidence = det.confidence;
            const confusao = det.confusao || e.det.confusao;
            e.det = { ...det, confusao };
          } else if (det.confusao && !e.det.confusao) {
            e.det = { ...e.det, confusao: det.confusao };
          }
          /* excluída continua excluída: não volta nesta sessão */
        }
      }
      return this.list();
    }
    exclude(key) {
      const e = this.entries.get(key);
      if (e) e.excluded = true;
      return !!e;
    }
    recover(key) {
      const e = this.entries.get(key);
      if (e) e.excluded = false;
      return !!e;
    }
    list(sortMode) {
      const arr = [...this.entries.values()].filter(e => !e.excluded);
      return sortMode === 'chegada'
        ? arr.sort((a, b) => a.order - b.order)
        : arr.sort((a, b) => b.maxConfidence - a.maxConfidence);
    }
    excludedList() {
      return [...this.entries.values()].filter(e => e.excluded)
        .sort((a, b) => a.order - b.order);
    }
    /* Detecções prontas para filterSuggestions, com a confiança máxima
       da sessão e os metadados (vezes ouvida, última, ordem). */
    detections(sortMode) {
      return this.list(sortMode).map(e => ({ ...e.det,
        confidence: e.maxConfidence, sessao: e }));
    }
  }

  /* ---------------- pooling (padrão BirdNET Live / PWA oficial) -------- */
  const POOLING = {
    maxWindows: 5, alpha: 5.0, maxAgeSeconds: 10.0,
    minSupportWindows: 2, supportThresholdFraction: 0.6,
    supportThresholdFloor: 0.25, veryHighImmediateThreshold: 0.98,
  };

  function logMeanExp(windows, alpha) {
    if (!windows.length) return new Float32Array(0);
    if (windows.length === 1) return Float32Array.from(windows[0]);
    const n = windows[0].length, out = new Float32Array(n);
    for (let c = 0; c < n; c++) {
      let sum = 0;
      for (const w of windows) sum += Math.exp(alpha * w[c]);
      out[c] = Math.log(sum / windows.length) / alpha;
    }
    return out;
  }

  class Pooler {
    constructor(params) {
      this.p = params || POOLING;
      this.recent = [];
      this.confirmed = new Set();
    }
    reset() { this.recent = []; this.confirmed.clear(); }
    /* raw: Float32Array com o score de cada classe do modelo.
       Retorna [{index, confidence}] acima do limiar, melhor primeiro. */
    push(raw, t, opts) {
      const threshold = opts.threshold;
      const multipliers = opts.multipliers || null;
      const topK = opts.topK || 10;
      const p = this.p;
      this.recent.push({ t, scores: raw });
      while (this.recent.length > p.maxWindows) this.recent.shift();
      const windows = this.recent
        .filter(w => t - w.t >= 0 && t - w.t <= p.maxAgeSeconds)
        .map(w => w.scores);
      const pooled = logMeanExp(windows, p.alpha);
      if (multipliers) for (let i = 0; i < pooled.length; i++) pooled[i] *= multipliers[i];
      const support = Math.min(1, Math.max(p.supportThresholdFloor, threshold * p.supportThresholdFraction));
      const latest = windows[windows.length - 1];
      const passes = i => {
        if (p.minSupportWindows <= 1 || this.confirmed.has(i)) return true;
        if (latest[i] >= p.veryHighImmediateThreshold) return true;
        let n = 0;
        for (const w of windows) if (w[i] >= support && ++n >= p.minSupportWindows) return true;
        return false;
      };
      let found = [];
      for (let i = 0; i < pooled.length; i++) {
        if (pooled[i] >= threshold && passes(i)) found.push({ index: i, confidence: pooled[i] });
      }
      found.sort((a, b) => b.confidence - a.confidence);
      found = found.slice(0, topK);
      for (const d of found) {
        let peak = d.confidence;
        for (const w of windows) {
          const s = w[d.index] * (multipliers ? multipliers[d.index] : 1);
          if (s > peak) peak = s;
        }
        d.confidence = Math.min(1, Math.max(0, peak));
      }
      found.sort((a, b) => b.confidence - a.confidence);
      this.confirmed = new Set(found.map(d => d.index));
      return found;
    }
  }

  /* Ritmo de análise (2026-12-19, Joeldson achou lento vs Merlin):
     hop adaptativo — mira analisar a cada ~1 s quando a inferência é
     rápida e espaça até 2 s se o aparelho demora, para não esquentar
     nem drenar a bateria. Período alvo ≈ 1,35× a inferência (folga de
     ~26% de descanso), limitado a [1 s, 2 s]. */
  function adaptiveHopS(inferenceMs) {
    if (!inferenceMs || inferenceMs <= 0) return 1;
    return Math.min(2, Math.max(1, inferenceMs * 1.35 / 1000));
  }

  /* Reamostragem rápida com média por trecho (box filter): evita criar um
     OfflineAudioContext a cada janela quando o celular grava a 48 kHz.
     Para 48→32 kHz cada amostra de saída é a média de 1,5 de entrada,
     o que também atenua um pouco o aliasing. */
  function resample(pcm, fromRate, toRate) {
    if (fromRate === toRate) return pcm;
    const ratio = fromRate / toRate;
    const outLen = Math.floor(pcm.length / ratio);
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const start = i * ratio, end = start + ratio;
      let sum = 0, wsum = 0;
      for (let j = Math.floor(start); j < end && j < pcm.length; j++) {
        const w = Math.min(end, j + 1) - Math.max(start, j);
        if (w > 0) { sum += pcm[j] * w; wsum += w; }
      }
      out[i] = wsum ? sum / wsum : 0;
    }
    return out;
  }

  /* Analisar gravação (pedido de Joeldson, 2026-12-22: gravar o
     joão-pinto no Field Recorder e anexar no identificador). Janelas
     de 3 s a cada 1 s, igual à escuta ao vivo, para o pooling e a
     contagem por episódios se comportarem do mesmo jeito. Gravação
     mais curta que 3 s vira uma janela só (completada com silêncio
     na hora de montar o áudio). */
  function janelasArquivo(duracaoS, janelaS, passoS) {
    const janela = janelaS || 3, passo = passoS || 1;
    if (!duracaoS || duracaoS <= janela) return [0];
    const starts = [];
    for (let t = 0; t + janela <= duracaoS + 1e-9; t += passo) starts.push(Math.round(t * 1000) / 1000);
    /* garante a cauda: se sobrou trecho sem janela, ancora a última no fim */
    const fim = duracaoS - janela;
    if (starts[starts.length - 1] < fim - 1e-9) starts.push(Math.round(fim * 1000) / 1000);
    return starts;
  }
  /* Mistura os canais para mono (Field Recorder pode gravar estéreo):
     média dos canais, sem estourar. */
  function mixMono(canais) {
    if (!canais || !canais.length) return new Float32Array(0);
    if (canais.length === 1) return canais[0];
    const n = Math.min(...canais.map(c => c.length));
    const out = new Float32Array(n);
    for (const c of canais) for (let i = 0; i < n; i++) out[i] += c[i] / canais.length;
    return out;
  }

  return { norm, adaptiveHopS, resample, janelasArquivo, mixMono, SYNONYMS, SENSU_LATO, GUIANA, CONFUSOES_LOCAIS, guianaInfo, foraDoCatalogoPlausivel, buildCatalogIndex, mapDetection, filterSuggestions, identityKey, SessionList, EPISODE_GAP_MS, Pooler, POOLING };
});
