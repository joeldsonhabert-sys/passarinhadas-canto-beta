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
    if (!item && filhas.length === 1) {
      // A mãe não está no catálogo e só há uma filha: a detecção é dela.
      // Ex.: Epinecrophylla haematonota (fora do catálogo desde a 1.5.16)
      // -> choquinha-do-rio-negro.
      item = filhas[0];
      via = 'sensu_lato';
      return { ...det, item, via, podeSer: [] };
    }
    return { ...det, item, via, podeSer: filhas };
  }

  /* Filtra/ordena sugestões pelo município.
     detections: já mapeadas com mapDetection.
     munName: município selecionado (ex. "Normandia") ou null.
     showOutside: mostrar também as fora da lista do município.
     Regras:
       - só aves do catálogo entram na lista principal;
       - com município utilizável e showOutside=false, só quem tem o
         município em item.municipios (ou uma filha sensu lato que tenha);
       - fora do catálogo nunca some em silêncio: vai para `foraDoCatalogo`
         (a UI mostra em seção separada, com o nome do modelo). */
  function filterSuggestions(detections, munName, showOutside) {
    const inMun = d => {
      if (!munName) return true;
      const muns = new Set();
      if (d.item) (d.item.municipios || []).forEach(m => muns.add(m));
      (d.podeSer || []).forEach(f => (f.municipios || []).forEach(m => muns.add(m)));
      return muns.has(munName);
    };
    const doCatalogo = [], foraDoCatalogo = [];
    for (const d of detections || []) {
      if (d.item) doCatalogo.push({ ...d, noMunicipio: inMun(d) });
      else foraDoCatalogo.push(d);
    }
    doCatalogo.sort((a, b) => b.confidence - a.confidence);
    foraDoCatalogo.sort((a, b) => b.confidence - a.confidence);
    const visiveis = (munName && !showOutside)
      ? doCatalogo.filter(d => d.noMunicipio)
      : doCatalogo;
    const ocultas = doCatalogo.length - visiveis.length;
    return { visiveis, ocultas, foraDoCatalogo };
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

  return { norm, SYNONYMS, SENSU_LATO, buildCatalogIndex, mapDetection, filterSuggestions, Pooler, POOLING };
});
