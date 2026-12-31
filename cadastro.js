/* Passarinhadas — cadastro simples de uso (beta-canto17, 2026-12-31).
   Pedido de Joeldson: saber quantas pessoas e de onde estão usando o
   aplicativo. Sem senha e sem login: na primeira abertura pergunta
   nome, cidade, estado e e-mail, todos obrigatórios, sem botão
   Pular (decisão dele em 2026-12-31: nada opcional, senão tem gente
   que não faz questão de se cadastrar). Fica salvo
   no aparelho e tenta enviar para a coleção "usuarios" do Firestore;
   se estiver sem internet ou o envio falhar (inclusive enquanto a
   regra de criação dessa coleção não for aprovada/publicada), fica
   pendente no aparelho e tenta de novo ao abrir e ao voltar a
   internet. A tela só fecha depois de salvar o cadastro completo;
   quem pulou na versão anterior ou salvou sem e-mail é chamado de
   novo na próxima abertura. */
(function () {
  'use strict';
  var KEY = 'bd_cadastro_usuario';
  var PENDING = 'bd_cadastro_pendente';
  var sending = false;

  function read(k) {
    try { return JSON.parse(localStorage.getItem(k)) || null; } catch (e) { return null; }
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

  function completo(d) {
    return !!(d && !d.pulado && d.nome && d.cidade &&
      /^[A-Z]{2}$/.test(d.estado || '') &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email || ''));
  }

  function trySend() {
    var pending = read(PENDING);
    if (!pending || sending) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (typeof loadFirebase !== 'function') return;
    sending = true;
    loadFirebase().then(function (db) {
      var payload = {
        nome: pending.nome || '',
        cidade: pending.cidade || '',
        estado: pending.estado || '',
        email: pending.email || '',
        versao: pending.versao || version(),
        criadoEm: pending.criadoEm || new Date().toISOString(),
      };
      if (window.firebase && firebase.firestore && firebase.firestore.FieldValue) {
        payload.enviadoEm = firebase.firestore.FieldValue.serverTimestamp();
      }
      return db.collection('usuarios').add(payload);
    }).then(function () {
      write(PENDING, null);
      var saved = read(KEY);
      if (completo(saved)) { saved.enviado = true; write(KEY, saved); }
    }).catch(function () {
      /* Sem internet ou regra ainda não liberada: continua pendente
         no aparelho e tenta de novo depois. Nada trava. */
    }).then(function () { sending = false; });
  }

  function close(overlay) {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
  }

  function field(labelText, id, attrs) {
    var wrap = document.createElement('div');
    var label = document.createElement('label');
    label.setAttribute('for', id);
    label.textContent = labelText;
    var input = document.createElement('input');
    input.id = id;
    Object.keys(attrs || {}).forEach(function (k) { input.setAttribute(k, attrs[k]); });
    wrap.appendChild(label);
    wrap.appendChild(input);
    return wrap;
  }

  function open() {
    if (document.getElementById('cadastro-modal')) return;
    var saved = read(KEY);
    var overlay = document.createElement('div');
    overlay.id = 'cadastro-modal';
    overlay.className = 'report-modal';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'cadastro-titulo');

    var sheet = document.createElement('div');
    sheet.className = 'report-sheet';
    sheet.style.maxWidth = '460px';

    var h = document.createElement('h2');
    h.id = 'cadastro-titulo';
    h.textContent = 'Quem usa o Passarinhadas?';
    sheet.appendChild(h);

    var intro = document.createElement('p');
    intro.className = 'sub';
    intro.textContent = 'Cadastro simples e obrigatório para usar o ' +
      'aplicativo, sem senha: só para sabermos quantas pessoas usam e ' +
      'de onde. Todos os campos são obrigatórios. Seus dados não são ' +
      'expostos nem vendidos.';
    sheet.appendChild(intro);

    sheet.appendChild(field('Nome', 'cadastro-nome',
      { type: 'text', autocomplete: 'name', maxlength: '80', placeholder: 'Seu nome' }));
    var row = document.createElement('div');
    row.className = 'row';
    row.appendChild(field('Cidade', 'cadastro-cidade',
      { type: 'text', autocomplete: 'address-level2', maxlength: '80', placeholder: 'Sua cidade' }));
    row.appendChild(field('Estado (UF)', 'cadastro-estado',
      { type: 'text', autocomplete: 'address-level1', maxlength: '2', placeholder: 'RR' }));
    sheet.appendChild(row);
    sheet.appendChild(field('E-mail', 'cadastro-email',
      { type: 'email', autocomplete: 'email', maxlength: '120', placeholder: 'voce@exemplo.com' }));

    var msg = document.createElement('p');
    msg.id = 'cadastro-msg';
    msg.className = 'sub';
    msg.setAttribute('aria-live', 'polite');
    sheet.appendChild(msg);

    var actions = document.createElement('div');
    actions.className = 'acts';
    var save = document.createElement('button');
    save.type = 'button';
    save.className = 'pri';
    save.textContent = 'Salvar cadastro';
    actions.appendChild(save);
    sheet.appendChild(actions);

    overlay.appendChild(sheet);
    document.body.appendChild(overlay);

    if (saved) {
      document.getElementById('cadastro-nome').value = saved.nome || '';
      document.getElementById('cadastro-cidade').value = saved.cidade || '';
      document.getElementById('cadastro-estado').value = saved.estado || '';
      document.getElementById('cadastro-email').value = saved.email || '';
    }
    document.getElementById('cadastro-nome').focus();

    /* Sem saída sem salvar: Esc não fecha, toque fora não fecha
       (nenhum fechamento por clique no fundo), não há botão fechar. */
    overlay.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); }
    });
    overlay.addEventListener('click', function (ev) {
      if (ev.target === overlay) { ev.preventDefault(); ev.stopPropagation(); }
    });

    save.addEventListener('click', function () {
      var nome = document.getElementById('cadastro-nome').value.trim();
      var cidade = document.getElementById('cadastro-cidade').value.trim();
      var estado = document.getElementById('cadastro-estado').value.trim().toUpperCase();
      var email = document.getElementById('cadastro-email').value.trim();
      if (!nome || !cidade || !estado || !email) {
        msg.textContent = 'Preencha todos os campos: nome, cidade, estado e e-mail.';
        return;
      }
      if (!/^[A-Z]{2}$/.test(estado)) {
        msg.textContent = 'Estado com 2 letras, por exemplo RR.';
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        msg.textContent = 'Confira o e-mail: ele é obrigatório e precisa estar completo.';
        return;
      }
      var data = {
        nome: nome, cidade: cidade, estado: estado, email: email,
        versao: version(), criadoEm: new Date().toISOString(), enviado: false,
      };
      write(KEY, data);
      write(PENDING, data);
      close(overlay);
      trySend();
    });
  }

  window.PassarinhadasCadastro = { abrir: open, tentarEnviar: trySend, completo: completo };

  window.addEventListener('online', trySend);
  document.addEventListener('DOMContentLoaded', function () {
    trySend();
    if (!completo(read(KEY))) open();
  });
  /* Se este script carregar depois do DOMContentLoaded, abre mesmo assim. */
  if (document.readyState !== 'loading') {
    trySend();
    if (!completo(read(KEY))) open();
  }
})();
