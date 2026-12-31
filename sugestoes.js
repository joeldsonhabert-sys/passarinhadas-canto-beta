/* Passarinhadas — reclamação/sugestão (beta-canto17, 2026-12-31).
   Pedido de Joeldson: campo de reclamação/sugestão no aplicativo,
   para a informação chegar, ser processada e virar ajuste.
   Botão "Reclamação ou sugestão" no rodapé abre a tela com tipo
   (Reclamação/Sugestão) e texto obrigatório (até 1000 caracteres);
   nome/cidade/estado/e-mail vêm do cadastro obrigatório já salvo.
   Esta tela PODE fechar sem enviar (Cancelar, Esc ou toque fora).
   Ao enviar, guarda numa fila no aparelho e tenta mandar para a
   coleção "sugestoes" do Firestore; sem internet ou enquanto a
   regra de criação dessa coleção não for aprovada/publicada, fica
   pendente e tenta de novo ao abrir e ao voltar a internet.
   Nunca bloqueia o uso do aplicativo. */
(function () {
  'use strict';
  var KEY = 'bd_cadastro_usuario';
  var QUEUE = 'bd_sugestoes_pendentes';
  var MAX_TEXTO = 1000;
  var sending = false;

  function read(k, fallback) {
    try { return JSON.parse(localStorage.getItem(k)) || fallback; } catch (e) { return fallback; }
  }
  function write(k, v) {
    try {
      if (v == null) localStorage.removeItem(k);
      else localStorage.setItem(k, JSON.stringify(v));
    } catch (e) { /* aparelho sem espaço: o app segue normal */ }
  }
  function version() {
    try { return typeof APP_VERSION === 'string' ? APP_VERSION : ''; } catch (e) { return ''; }
  }
  function cadastro() { return read(KEY, null); }
  function cadastroCompleto(d) {
    if (window.PassarinhadasCadastro && window.PassarinhadasCadastro.completo) {
      return window.PassarinhadasCadastro.completo(d);
    }
    return !!(d && !d.pulado && d.nome && d.cidade &&
      /^[A-Z]{2}$/.test(d.estado || '') &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email || ''));
  }

  function validar(tipo, texto, cad) {
    if (tipo !== 'reclamacao' && tipo !== 'sugestao') {
      return 'Escolha se é reclamação ou sugestão.';
    }
    texto = String(texto || '').trim();
    if (!texto) return 'Escreva a sua reclamação ou sugestão.';
    if (texto.length > MAX_TEXTO) {
      return 'Texto muito longo: no máximo ' + MAX_TEXTO + ' caracteres.';
    }
    if (!cadastroCompleto(cad)) {
      return 'Complete primeiro o cadastro de uso para enviar.';
    }
    return '';
  }

  function montar(tipo, texto, cad) {
    return {
      tipo: tipo,
      texto: String(texto || '').trim(),
      nome: cad.nome || '',
      cidade: cad.cidade || '',
      estado: cad.estado || '',
      email: cad.email || '',
      versao: version(),
      criadoEm: new Date().toISOString(),
    };
  }

  function pendentes() {
    var q = read(QUEUE, []);
    return Array.isArray(q) ? q : [];
  }
  function enfileirar(item) {
    var q = pendentes();
    q.push(item);
    write(QUEUE, q);
    return q.length;
  }

  /* Tenta enviar a fila inteira, um por um. Resolve true se a fila
     esvaziou, false se algo continua pendente. Nunca rejeita. */
  function trySend() {
    if (sending) return Promise.resolve(false);
    if (!pendentes().length) return Promise.resolve(true);
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return Promise.resolve(false);
    }
    if (typeof loadFirebase !== 'function') return Promise.resolve(false);
    sending = true;
    return loadFirebase().then(function (db) {
      var chain = Promise.resolve();
      pendentes().forEach(function (item) {
        chain = chain.then(function () {
          var payload = {
            tipo: item.tipo, texto: item.texto, nome: item.nome,
            cidade: item.cidade, estado: item.estado, email: item.email,
            versao: item.versao || version(), criadoEm: item.criadoEm,
          };
          if (window.firebase && firebase.firestore && firebase.firestore.FieldValue) {
            payload.enviadoEm = firebase.firestore.FieldValue.serverTimestamp();
          }
          return db.collection('sugestoes').add(payload).then(function () {
            var q = pendentes().filter(function (x) { return x.criadoEm !== item.criadoEm; });
            write(QUEUE, q.length ? q : null);
          });
        });
      });
      return chain;
    }).then(function () {
      sending = false;
      return !pendentes().length;
    }).catch(function () {
      /* Sem internet ou regra ainda não liberada: continua pendente
         no aparelho e tenta de novo depois. Nada trava. */
      sending = false;
      return false;
    });
  }

  function close(overlay) {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }

  function open() {
    if (document.getElementById('sugestao-modal')) return;
    var cad = cadastro();
    if (!cadastroCompleto(cad)) {
      /* Cadastro é obrigatório e vem primeiro. */
      if (window.PassarinhadasCadastro) window.PassarinhadasCadastro.abrir();
      return;
    }
    var overlay = document.createElement('div');
    overlay.id = 'sugestao-modal';
    overlay.className = 'report-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'sugestao-titulo');

    var sheet = document.createElement('div');
    sheet.className = 'report-sheet';
    sheet.style.maxWidth = '460px';

    var h = document.createElement('h2');
    h.id = 'sugestao-titulo';
    h.textContent = 'Reclamação ou sugestão';
    sheet.appendChild(h);

    var intro = document.createElement('p');
    intro.className = 'sub';
    intro.textContent = 'Conte o que não funcionou ou o que pode melhorar. ' +
      'A informação chega para a gente processar e fazer os ajustes.';
    sheet.appendChild(intro);

    var quem = document.createElement('p');
    quem.className = 'sub';
    quem.id = 'sugestao-quem';
    quem.textContent = 'Enviando como ' + cad.nome + ' — ' + cad.cidade + '/' +
      cad.estado + ' — ' + cad.email;
    sheet.appendChild(quem);

    var tipoLabel = document.createElement('label');
    tipoLabel.setAttribute('for', 'sugestao-tipo');
    tipoLabel.textContent = 'Tipo';
    sheet.appendChild(tipoLabel);
    var tipo = document.createElement('select');
    tipo.id = 'sugestao-tipo';
    [['sugestao', 'Sugestão'], ['reclamacao', 'Reclamação']].forEach(function (o) {
      var opt = document.createElement('option');
      opt.value = o[0];
      opt.textContent = o[1];
      tipo.appendChild(opt);
    });
    sheet.appendChild(tipo);

    var textoLabel = document.createElement('label');
    textoLabel.setAttribute('for', 'sugestao-texto');
    textoLabel.textContent = 'Sua mensagem';
    sheet.appendChild(textoLabel);
    var texto = document.createElement('textarea');
    texto.id = 'sugestao-texto';
    texto.setAttribute('maxlength', String(MAX_TEXTO));
    texto.setAttribute('rows', '5');
    texto.setAttribute('placeholder', 'Escreva aqui a sua reclamação ou sugestão');
    sheet.appendChild(texto);

    var msg = document.createElement('p');
    msg.id = 'sugestao-msg';
    msg.className = 'sub';
    msg.setAttribute('aria-live', 'polite');
    sheet.appendChild(msg);

    var actions = document.createElement('div');
    actions.className = 'acts';
    var enviar = document.createElement('button');
    enviar.type = 'button';
    enviar.className = 'pri';
    enviar.textContent = 'Enviar';
    var cancelar = document.createElement('button');
    cancelar.type = 'button';
    cancelar.textContent = 'Cancelar';
    actions.appendChild(enviar);
    actions.appendChild(cancelar);
    sheet.appendChild(actions);

    overlay.appendChild(sheet);
    document.body.appendChild(overlay);
    texto.focus();

    /* Esta tela pode fechar sem enviar: Cancelar, Esc ou toque fora. */
    cancelar.addEventListener('click', function () { close(overlay); });
    overlay.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') close(overlay);
    });
    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) close(overlay);
    });

    enviar.addEventListener('click', function () {
      var erro = validar(tipo.value, texto.value, cadastro());
      if (erro) { msg.textContent = erro; return; }
      enfileirar(montar(tipo.value, texto.value, cadastro()));
      enviar.disabled = true;
      tipo.disabled = true;
      texto.disabled = true;
      msg.textContent = 'Enviando…';
      trySend().then(function (enviado) {
        msg.textContent = enviado
          ? 'Enviado. Obrigado por ajudar a melhorar o Passarinhadas!'
          : 'Guardado no aparelho — será enviado quando houver internet. Obrigado!';
        cancelar.textContent = 'Fechar';
      });
    });
  }

  window.PassarinhadasSugestoes = {
    abrir: open, tentarEnviar: trySend, validar: validar,
    montar: montar, pendentes: pendentes, enfileirar: enfileirar,
  };

  window.addEventListener('online', trySend);
  document.addEventListener('DOMContentLoaded', function () { trySend(); });
  if (document.readyState !== 'loading') trySend();
})();
