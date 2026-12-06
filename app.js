'use strict';
/* WorkDotOut — interface. Todo acesso a dados passa por Storage (storage.js). */
(() => {
  const $ = sel => document.querySelector(sel);
  const $$ = sel => [...document.querySelectorAll(sel)];
  const fmt0 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
  const fmt1 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
  const fmtDateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const fmtTime = new Intl.DateTimeFormat('pt-BR', { timeStyle: 'short' });
  const fmtMonth = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' });
  const fmtWeekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'short' });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const round1 = n => Math.round(n * 10) / 10;
  const icon = (name, cls = '') => `<svg class="ic${cls ? ' ' + cls : ''}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const fmtLong = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });

  const MACROS = [
    ['kcal', 'Calorias', 'kcal'],
    ['protein_g', 'Proteína', 'g'],
    ['carb_g', 'Carboidrato', 'g'],
    ['fat_g', 'Gordura', 'g'],
    ['fiber_g', 'Fibra', 'g'],
  ];
  const DAYS = ['A', 'B', 'C', 'D'];

  // Datas "YYYY-MM-DD" no fuso local
  const parseDate = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseDate(s); d.setDate(d.getDate() + n); return Storage.isoDate(d); };
  const weekStart = s => { const d = parseDate(s); const dow = (d.getDay() + 6) % 7; d.setDate(d.getDate() - dow); return Storage.isoDate(d); };
  const dm = s => s.slice(8, 10) + '/' + s.slice(5, 7);

  const state = {
    date: Storage.today(),
    dietPlan: [], dietLog: [], workoutPlan: [], sets: [], allSets: [], days: [],
    settings: { weekly_goal: 4 }, meta: {},
    dia: null, calMonth: null, loadDraft: {},
    sheetMeal: null, selFood: null, foods: null,
    deferredReload: false,
    week: [], pop: null, // UI: últimos 7 dias (gráfico) e item recém-tocado (animação)
    profileName: null, tab: 'hoje',
    choices: [], options: new Map(), // opção escolhida por dia/refeição (7 dias) e opções do plano por refeição
    supplements: [], suppLog: [], // suplementos do plano e os tomados hoje (não contam nas kcal)
  };

  /* ---------------- opções por refeição ---------------- */
  const mealOf = i => i.meal || 'Outros';
  const optOf = i => (i.opcao == null || String(i.opcao).trim() === '' ? '1' : String(i.opcao));
  const byOption = (a, b) => a.localeCompare(b, 'pt-BR', { numeric: true });

  // Map refeição -> [{ opcao, nome }] em ordem numérica
  function mealOptions(items) {
    const map = new Map();
    for (const i of items) {
      const m = mealOf(i), o = optOf(i);
      if (!map.has(m)) map.set(m, []);
      const list = map.get(m);
      let e = list.find(x => x.opcao === o);
      if (!e) list.push(e = { opcao: o, nome: null });
      if (!e.nome && i.opcao_nome && String(i.opcao_nome).trim()) e.nome = String(i.opcao_nome).trim();
    }
    for (const list of map.values()) list.sort((a, b) => byOption(a.opcao, b.opcao));
    return map;
  }

  // Opção em vigor: a escolhida no dia; sem registro (ou opção que não existe mais) = '1'
  function chosenOption(meal, date, choices = state.choices, options = state.options) {
    const list = options.get(meal) || [];
    const c = choices.find(r => r.log_date === date && r.meal === meal);
    const want = c ? String(c.opcao) : '1';
    if (list.some(x => x.opcao === want)) return want;
    if (list.some(x => x.opcao === '1')) return '1';
    return list.length ? list[0].opcao : '1';
  }

  // Itens do plano que valem para a data (uma opção por refeição)
  function planFor(date, choices = state.choices, plan = state.dietPlan) {
    const options = plan === state.dietPlan ? state.options : mealOptions(plan);
    return plan.filter(i => optOf(i) === chosenOption(mealOf(i), date, choices, options));
  }

  /* ---------------- util UI ---------------- */
  function toast(msg, kind = 'ok', ms = 3000) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = `show ${kind}`;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.className = ''; }, ms);
  }

  function emptyState(kind) {
    const diet = kind === 'dieta';
    return `<div class="empty">
      <div class="empty-art">${icon(diet ? 'diet' : 'workout')}</div>
      <h2>${diet ? 'Nenhum plano de dieta' : 'Nenhum plano de treino'}</h2>
      <p>${diet ? 'Importe o CSV com suas refeições para marcar o que comeu e acompanhar os totais do dia.'
                : 'Importe o CSV com os treinos A, B, C e D para marcar séries e registrar cargas.'}</p>
      <button type="button" class="btn btn-primary" data-goto="config">${icon('file')}Importar plano</button>
    </div>`;
  }

  const TITLES = { hoje: 'Hoje', dieta: 'Dieta', treino: 'Treino', config: 'Config' };
  function showTab(name) {
    $$('.tab').forEach(s => { s.hidden = s.id !== `tab-${name}`; });
    $$('.tabbar button').forEach(b => {
      const on = b.dataset.tab === name;
      b.classList.toggle('active', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    $('#title').textContent = TITLES[name];
    state.tab = name;
    updatePartnerButton();
    if (name === 'hoje') renderHoje();
    window.scrollTo(0, 0);
    try { localStorage.setItem('aba', name); } catch (_) {}
  }
  $$('.tabbar button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-goto]');
    if (t) showTab(t.dataset.goto);
  });

  /* ---------------- carga de dados ---------------- */
  async function loadAll() {
    state.date = Storage.today();
    const [dietPlan, dietLog, workoutPlan, sets, allSets, days, settings, metaDiet, metaWorkout, week, profile, choices,
      supplements, suppLog, metaSupp] = await Promise.all([
      Storage.getPlan('diet'), Storage.getDietLog(state.date), Storage.getPlan('workout'),
      Storage.getSets(state.date), Storage.getAllSets(), Storage.getWorkoutDays(),
      Storage.getSettings(), Storage.getPlanMeta('diet'), Storage.getPlanMeta('workout'),
      Storage.getDietLogRange(addDays(state.date, -6), state.date), Storage.getProfile(),
      Storage.getOptionChoices(addDays(state.date, -6), state.date),
      Storage.getPlan('supplements'), Storage.getSupplementLog(state.date), Storage.getPlanMeta('supplements'),
    ]);
    Object.assign(state, { dietPlan, dietLog, workoutPlan, sets, allSets, days, settings,
      meta: { diet: metaDiet, workout: metaWorkout, supplements: metaSupp }, week, profileName: (profile && profile.display_name) || null,
      choices, options: mealOptions(dietPlan), supplements, suppLog });
    renderAll();
  }

  // Não re-renderiza enquanto o usuário digita (o render recria os campos)
  function reloadSoon() {
    const a = document.activeElement;
    if (!$('#sheet').hidden || (a && a.matches('input, textarea') && !a.closest('#login'))) {
      state.deferredReload = true;
      return;
    }
    loadAll();
  }
  document.addEventListener('focusout', () => {
    setTimeout(() => { if (state.deferredReload) { state.deferredReload = false; reloadSoon(); } }, 50);
  });

  function renderAll() {
    renderHoje();
    renderDieta();
    renderTreino();
    renderConfig();
  }

  /* =========================================================
   * DIETA
   * ========================================================= */
  function sum(rows) {
    const t = { kcal: 0, protein_g: 0, carb_g: 0, fat_g: 0, fiber_g: 0 };
    for (const r of rows) for (const [k] of MACROS) t[k] += Number(r[k]) || 0;
    return t;
  }

  function diff(eaten, plan, key, unit) {
    if (!plan) return { cls: 'under', text: '' };
    const d = eaten - plan;
    const tol = key === 'kcal' ? Math.max(15, plan * 0.02) : Math.max(1, plan * 0.03);
    const f = key === 'kcal' ? fmt0 : fmt1;
    if (Math.abs(d) <= tol) return { cls: 'ok', text: 'No alvo', over: false };
    if (d < 0) return { cls: 'under', text: `Faltam ${f.format(-d)} ${unit}` };
    return { cls: 'over', text: `Passou ${f.format(d)} ${unit}`, over: true };
  }

  const bar = (eaten, plan, over, big) =>
    `<div class="bar${over ? ' over' : ''}${big ? ' big' : ''}"><i style="width:${plan ? Math.min(100, (eaten / plan) * 100) : 0}%"></i></div>`;

  const subMacros = r => `<span class="nums"><span>${fmt0.format(r.kcal)} kcal</span>` +
    `<span>P ${fmt1.format(r.protein_g)}</span><span>C ${fmt1.format(r.carb_g)}</span>` +
    `<span>G ${fmt1.format(r.fat_g)}</span><span>F ${fmt1.format(r.fiber_g)}</span></span>`;

  function renderDieta() {
    const el = $('#dieta-content');
    const all = state.dietPlan, log = state.dietLog;
    if (!all.length && !log.length) { el.innerHTML = emptyState('dieta') + supplementsCard(); return; }

    // Só a opção escolhida de cada refeição vale para o dia (itens e total do plano)
    const plan = planFor(state.date);
    const planT = sum(plan), eaten = sum(log);
    const pop = state.pop; state.pop = null;
    const allIds = new Set(all.map(i => i.id)), planIds = new Set(plan.map(i => i.id));
    const checked = new Map(log.filter(r => r.source === 'plan' && r.plan_item_id).map(r => [r.plan_item_id, r]));
    // Extras, checks de um plano anterior e de outra opção (ex.: outro aparelho) aparecem como avulsos
    const loose = log.filter(r => r.source === 'extra' || !planIds.has(r.plan_item_id));
    const looseBadge = r => (r.source === 'extra' ? 'extra' : allIds.has(r.plan_item_id) ? 'outra opção' : 'plano ant.');

    const meals = [];
    for (const r of [...all, ...loose]) {
      const m = r.meal || 'Outros';
      if (!meals.includes(m)) meals.push(m);
    }

    const k = diff(eaten.kcal, planT.kcal, 'kcal', 'kcal');
    let html = `<div class="card progress">
      <div class="kcal-head">
        <div><span class="v">${fmt0.format(eaten.kcal)}</span> <span class="of">de ${fmt0.format(planT.kcal)} kcal</span></div>
        <span class="diff ${k.cls}" id="kcal-diff">${esc(k.text)}</span>
      </div>
      ${bar(eaten.kcal, planT.kcal, k.over, true)}
      ${MACROS.slice(1).map(([key, label, unit]) => {
        const d = diff(eaten[key], planT[key], key, unit);
        return `<div class="macro">
          <div class="macro-top"><b>${label}</b><span class="macro-val"><span><strong>${fmt1.format(eaten[key])}</strong> / ${fmt1.format(planT[key])} ${unit}</span>${d.text ? `<span class="diff ${d.cls}">${esc(d.text)}</span>` : ''}</span></div>
          ${bar(eaten[key], planT[key], d.over)}
        </div>`;
      }).join('')}
    </div>`;

    for (const meal of meals) {
      const items = plan.filter(i => (i.meal || 'Outros') === meal);
      const extras = loose.filter(r => (r.meal || 'Outros') === meal);
      const mealEaten = sum(log.filter(r => (r.meal || 'Outros') === meal));
      const mealPlan = sum(items);
      const opts = state.options.get(meal) || [];
      const cur = chosenOption(meal, state.date);
      html += `<div class="card">
        <div class="group-head"><h2>${esc(meal)}</h2>
          <span class="kcal"><strong>${fmt0.format(mealEaten.kcal)}</strong> de ${fmt0.format(mealPlan.kcal)} kcal</span></div>
        ${opts.length > 1 ? `<div class="opts" role="radiogroup" aria-label="Opções de ${esc(meal)}" style="--n:${Math.min(opts.length, 4)}">
          ${opts.map(o => `<button type="button" role="radio" class="opt${o.opcao === cur ? ' on' : ''}" aria-checked="${o.opcao === cur}"
              data-opt="${esc(o.opcao)}" data-meal="${esc(meal)}" aria-label="Opção ${esc(o.opcao)}${o.nome ? ': ' + esc(o.nome) : ''}">
            <span class="opt-n">${esc(o.opcao)}</span>${o.nome ? `<span class="opt-name">${esc(o.nome)}</span>` : ''}
          </button>`).join('')}
        </div>` : ''}
        ${items.map(i => {
          const on = checked.has(i.id);
          return `<button type="button" class="check-row${on ? ' checked' : ''}${on && i.id === pop ? ' pop' : ''}" data-plan="${esc(i.id)}" aria-pressed="${on}">
            <span class="check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
            <span class="row-body">
              <span class="item-top"><span class="item-name">${esc(i.food)}</span>
                <span class="item-right">${i.qty_g != null ? fmt1.format(i.qty_g) + ' g' : ''}</span></span>
              <span class="item-sub">${subMacros(i)}</span>
            </span>
          </button>`;
        }).join('')}
        ${extras.map(r => `<div class="extra-row">
            <div class="row-body">
              <div class="item-top"><span class="item-name"><span class="badge">${looseBadge(r)}</span>${esc(r.food)}</span>
                <span class="item-right">${r.qty_g != null ? fmt1.format(r.qty_g) + ' g' : ''}</span></div>
              <div class="item-sub">${subMacros(r)}</div>
            </div>
            <button type="button" class="icon-btn" data-del-log="${esc(r.id)}" aria-label="Remover ${esc(r.food)}">${icon('x')}</button>
          </div>`).join('')}
        <button type="button" class="btn btn-add" data-add-extra="${esc(meal)}">${icon('plus')}Adicionar extra</button>
      </div>`;
    }
    el.innerHTML = html + supplementsCard();
  }

  /* ---------- Suplementos (não entram nas kcal) ---------- */
  const suppTaken = id => state.suppLog.some(r => r.supplement_id === id);
  const suppCount = () => state.supplements.filter(s => suppTaken(s.id)).length;

  function supplementsCard() {
    const list = state.supplements;
    if (!list.length) return '';
    const pop = state.suppPop; state.suppPop = null;
    return `<div class="card" id="supp-card">
      <div class="group-head"><h2>Suplementos</h2>
        <span class="kcal" id="supp-count"><strong>${suppCount()}</strong> de ${list.length} tomados</span></div>
      ${list.map(s => {
        const on = suppTaken(s.id);
        const sub = [s.dose, s.notes].filter(Boolean).map(esc).join(' · ');
        return `<button type="button" class="check-row${on ? ' checked' : ''}${on && s.id === pop ? ' pop' : ''}" data-supp="${esc(s.id)}" aria-pressed="${on}" aria-label="Tomei ${esc(s.name)}">
          <span class="check" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>
          <span class="row-body">
            <span class="item-top"><span class="item-name">${esc(s.name)}</span>
              <span class="item-right">${s.time_of_day ? esc(s.time_of_day) : ''}</span></span>
            ${sub ? `<span class="item-sub">${sub}</span>` : ''}
          </span>
        </button>`;
      }).join('')}
      <button type="button" class="btn btn-add" data-export-ics>${icon('download')}Exportar lembretes (.ics)</button>
    </div>`;
  }

  const busy = new Set();
  $('#dieta-content').addEventListener('click', async e => {
    const suppBtn = e.target.closest('[data-supp]');
    if (suppBtn) {
      const id = suppBtn.dataset.supp, key = `supp|${id}`;
      const supp = state.supplements.find(s => s.id === id);
      if (!supp || busy.has(key)) return;
      busy.add(key);
      try {
        const taken = !suppTaken(id);
        const saved = await Storage.setSupplementTaken(state.date, supp, taken);
        state.suppLog = state.suppLog.filter(r => r.supplement_id !== id).concat(saved ? [saved] : []);
        if (taken) state.suppPop = id;
        renderDieta();
        renderHoje();
      } catch (err) { console.error(err); toast('Não foi possível salvar.', 'error'); loadAll(); }
      finally { busy.delete(key); }
      return;
    }
    const optBtn = e.target.closest('[data-opt]');
    if (optBtn) {
      const meal = optBtn.dataset.meal, opcao = optBtn.dataset.opt;
      const key = `opt|${meal}`;
      if (busy.has(key) || opcao === chosenOption(meal, state.date)) return;
      // Checks desta refeição (de qualquer opção) são desfeitos ao trocar
      const mealIds = new Set(state.dietPlan.filter(i => mealOf(i) === meal).map(i => i.id));
      const checks = state.dietLog.filter(r => r.source === 'plan' && mealIds.has(r.plan_item_id));
      if (checks.length && !confirm(`Trocar ${meal} para a opção ${opcao}?\n` +
        `${checks.length === 1 ? 'O item marcado nesta refeição será desmarcado.' : `Os ${checks.length} itens marcados nesta refeição serão desmarcados.`}`)) return;
      busy.add(key);
      try {
        const saved = await Storage.setOptionChoice(state.date, meal, opcao, checks);
        state.choices = state.choices.filter(r => !(r.log_date === state.date && r.meal === meal)).concat(saved);
        state.dietLog = state.dietLog.filter(r => !checks.includes(r));
        renderDieta();
        renderHoje();
        if (checks.length) toast(`Opção ${opcao} em ${meal}. ${checks.length} ${checks.length === 1 ? 'item desmarcado' : 'itens desmarcados'}.`);
      } catch (err) { console.error(err); toast('Não foi possível trocar a opção.', 'error'); loadAll(); }
      finally { busy.delete(key); }
      return;
    }
    const row = e.target.closest('[data-plan]');
    if (row) {
      const id = row.dataset.plan;
      if (busy.has(id)) return;
      busy.add(id);
      try {
        const existing = state.dietLog.find(r => r.source === 'plan' && r.plan_item_id === id);
        if (existing) {
          state.dietLog = state.dietLog.filter(r => r !== existing);
          renderDieta();
          await Storage.removeDietLog(existing);
        } else {
          const it = state.dietPlan.find(i => i.id === id);
          const logged = await Storage.addDietLog({
            log_date: state.date, source: 'plan', plan_item_id: it.id, meal: it.meal, food: it.food, qty_g: it.qty_g,
            kcal: it.kcal, protein_g: it.protein_g, carb_g: it.carb_g, fat_g: it.fat_g, fiber_g: it.fiber_g,
          });
          state.dietLog.push(logged);
          state.pop = id;
          renderDieta();
        }
      } catch (err) { console.error(err); toast('Não foi possível salvar.', 'error'); loadAll(); }
      finally { busy.delete(id); }
      return;
    }
    const del = e.target.closest('[data-del-log]');
    if (del) {
      const r = state.dietLog.find(x => x.id === del.dataset.delLog);
      if (!r || !confirm(`Remover "${r.food}"?`)) return;
      state.dietLog = state.dietLog.filter(x => x !== r);
      renderDieta();
      await Storage.removeDietLog(r);
      return;
    }
    const add = e.target.closest('[data-add-extra]');
    if (add) openSheet(add.dataset.addExtra);
  });

  /* ---------- Adicionar extra ---------- */
  async function loadFoods() {
    if (state.foods) return state.foods;
    const res = await fetch('alimentos.json');
    const json = await res.json();
    state.foods = json.alimentos.map(f => ({ ...f, key: normalizeText(f.n) }));
    return state.foods;
  }

  function setMode(mode) {
    $$('#sheet [data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    $('#mode-busca').hidden = mode !== 'busca';
    $('#mode-manual').hidden = mode !== 'manual';
  }

  function openSheet(meal) {
    state.sheetMeal = meal;
    state.selFood = null;
    $('#sheet-title').textContent = `Extra · ${meal}`;
    $('#busca').value = '';
    $('#busca-results').innerHTML = '';
    $('#busca-sel').hidden = true;
    $('#mode-manual').reset();
    setMode('busca');
    $('#sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    loadFoods().then(renderResults).catch(() => toast('Base de alimentos indisponível.', 'error'));
  }

  function closeSheet() {
    $('#sheet').hidden = true;
    document.body.style.overflow = '';
    if (state.deferredReload) { state.deferredReload = false; loadAll(); }
  }

  function renderResults() {
    const foods = state.foods || [];
    const q = normalizeText($('#busca').value).trim();
    const tokens = q.split(/\s+/).filter(Boolean);
    let list = tokens.length ? foods.filter(f => tokens.every(t => f.key.includes(t))) : foods;
    if (tokens.length) list = [...list].sort((a, b) => (b.key.startsWith(tokens[0]) - a.key.startsWith(tokens[0])) || a.key.localeCompare(b.key));
    list = list.slice(0, 40);
    $('#busca-results').innerHTML = list.length
      ? list.map(f => `<li><button type="button" data-food="${esc(f.n)}"><span>${esc(f.n)}</span><span class="muted">${fmt0.format(f.kcal)} kcal/100 g</span></button></li>`).join('')
      : '<li class="muted small" style="padding:14px 4px">Nada encontrado. Use o modo Manual.</li>';
  }

  function scaled(food, qty) {
    const f = qty / 100;
    return { kcal: round1(food.kcal * f), protein_g: round1(food.p * f), carb_g: round1(food.c * f),
             fat_g: round1(food.g * f), fiber_g: round1(food.f * f) };
  }

  function updatePreview() {
    const food = state.selFood;
    if (!food) return;
    const qty = parseNumber($('#sel-qty').value);
    $('#sel-preview').innerHTML = qty > 0
      ? subMacros(scaled(food, qty))
      : 'Informe a quantidade em gramas.';
  }

  $('#sheet').addEventListener('click', e => {
    if (e.target.closest('[data-close]')) return closeSheet();
    const m = e.target.closest('[data-mode]');
    if (m) return setMode(m.dataset.mode);
    const f = e.target.closest('[data-food]');
    if (f) {
      state.selFood = state.foods.find(x => x.n === f.dataset.food);
      $('#sel-name').textContent = state.selFood.n;
      $('#sel-qty').value = '100';
      $('#busca-sel').hidden = false;
      updatePreview();
      $('#busca-sel').scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  });
  $('#busca').addEventListener('input', () => { $('#busca-sel').hidden = true; renderResults(); });
  $('#sel-qty').addEventListener('input', updatePreview);

  async function addExtra(entry) {
    const row = await Storage.addDietLog({ log_date: state.date, source: 'extra', meal: state.sheetMeal, ...entry });
    state.dietLog.push(row);
    closeSheet();
    renderDieta();
    toast(`Extra adicionado: ${row.food} (${fmt0.format(row.kcal)} kcal)`);
  }

  $('#btn-add-busca').addEventListener('click', () => {
    const qty = parseNumber($('#sel-qty').value);
    if (!(qty > 0)) { toast('Informe a quantidade em gramas.', 'error'); return; }
    addExtra({ food: state.selFood.n, qty_g: qty, ...scaled(state.selFood, qty) });
  });

  $('#mode-manual').addEventListener('submit', e => {
    e.preventDefault();
    const num = id => parseNumber($(id).value);
    const kcal = num('#m-kcal');
    const vals = { qty_g: num('#m-qty'), protein_g: num('#m-p'), carb_g: num('#m-c'), fat_g: num('#m-g'), fiber_g: num('#m-f') };
    if (kcal === null || Number.isNaN(kcal) || kcal < 0) { toast('Informe as kcal.', 'error'); return; }
    if (Object.values(vals).some(v => Number.isNaN(v) || v < 0)) { toast('Valores inválidos.', 'error'); return; }
    addExtra({
      food: $('#m-food').value.trim() || 'Extra', kcal, qty_g: vals.qty_g,
      protein_g: vals.protein_g || 0, carb_g: vals.carb_g || 0, fat_g: vals.fat_g || 0, fiber_g: vals.fiber_g || 0,
    });
  });

  /* =========================================================
   * TREINO
   * ========================================================= */
  const planDays = () => DAYS.filter(d => state.workoutPlan.some(i => i.day === d));
  const trainedDates = () => new Set(state.days.map(r => r.log_date));
  const trainedToday = day => state.days.some(r => r.log_date === state.date && r.day === day);
  const firstInt = s => { const m = String(s ?? '').match(/\d+/); return m ? parseInt(m[0], 10) : null; };

  // Próximo dia da sequência após o último treino registrado
  function suggestDay() {
    const days = planDays();
    if (!days.length) return null;
    const last = [...state.days]
      .filter(r => days.includes(r.day))
      .sort((a, b) => (b.log_date + (b.finished_at || '')).localeCompare(a.log_date + (a.finished_at || '')))[0];
    return last ? days[(days.indexOf(last.day) + 1) % days.length] : days[0];
  }

  function defaultDay() {
    const days = planDays();
    if (state.dia && days.includes(state.dia)) return state.dia;
    const active = state.sets.filter(s => s.done && days.includes(s.day))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
    if (active) return active.day;
    const doneToday = state.days.find(r => r.log_date === state.date && days.includes(r.day));
    if (doneToday) return doneToday.day;
    return suggestDay();
  }

  function weekCounts() {
    const counts = new Map();
    for (const d of trainedDates()) { const w = weekStart(d); counts.set(w, (counts.get(w) || 0) + 1); }
    return counts;
  }

  // Semanas seguidas batendo a meta (a semana atual só conta quando batida; não quebra a sequência)
  function streakWeeks() {
    const goal = state.settings.weekly_goal;
    const counts = weekCounts();
    let w = weekStart(state.date), n = 0;
    if ((counts.get(w) || 0) >= goal) n++;
    w = addDays(w, -7);
    while ((counts.get(w) || 0) >= goal) { n++; w = addDays(w, -7); }
    return n;
  }

  function lastLoad(exercise) {
    let best = null;
    for (const s of state.allSets) {
      if (s.exercise !== exercise || s.load_kg == null || s.log_date >= state.date) continue;
      if (!best || s.log_date > best.log_date) best = s;
    }
    return best;
  }

  function renderStats() {
    const el = $('#treino-stats');
    const goal = state.settings.weekly_goal;
    const dates = trainedDates();
    const cur = state.date.slice(0, 7);
    if (!state.calMonth) state.calMonth = cur;
    const month = state.calMonth;
    const monthCount = [...dates].filter(d => d.startsWith(month)).length;
    const weekCount = weekCounts().get(weekStart(state.date)) || 0;

    const first = parseDate(`${month}-01`);
    const daysIn = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const lead = (first.getDay() + 6) % 7;
    let cells = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'].map(w => `<span class="wd">${w}</span>`).join('');
    for (let i = 0; i < lead; i++) cells += '<span></span>';
    for (let d = 1; d <= daysIn; d++) {
      const iso = `${month}-${String(d).padStart(2, '0')}`;
      const cls = ['d', 'in', dates.has(iso) ? 'done' : '', iso === state.date ? 'today' : ''].join(' ');
      cells += `<span class="${cls}"${dates.has(iso) ? ' aria-label="treinou"' : ''}>${d}</span>`;
    }

    const monthName = fmtMonth.format(first);
    el.innerHTML = `<div class="stats">
        <div class="stat"><div class="v" id="stat-month">${monthCount}</div><div class="l">treinos no mês</div></div>
        <div class="stat"><div class="v" id="stat-week">${weekCount}<small>/${goal}</small></div><div class="l">meta da semana</div>
          <div class="week-bar">${Array.from({ length: goal }, (_, i) => `<i class="${i < weekCount ? 'on' : ''}"></i>`).join('')}</div></div>
        <div class="stat"><div class="v" id="stat-streak">${streakWeeks()}</div><div class="l">${streakWeeks() === 1 ? 'semana seguida' : 'semanas seguidas'} na meta</div></div>
      </div>`;
    $('#treino-cal').innerHTML = `<div class="card">
        <div class="cal-head">
          <button type="button" class="cal-nav" data-cal="-1" aria-label="Mês anterior">${icon('chev-l')}</button>
          <h2>${cap(monthName)}</h2>
          <button type="button" class="cal-nav" data-cal="1" aria-label="Próximo mês" ${month >= cur ? 'disabled' : ''}>${icon('chev-r')}</button>
        </div>
        <div class="cal">${cells}</div>
      </div>`;
  }

  function renderTreino() {
    renderStats();
    const el = $('#treino-content');
    const days = planDays();
    if (!days.length) { el.innerHTML = emptyState('treino'); return; }

    state.dia = defaultDay();
    const sug = suggestDay();
    const dia = state.dia;
    const items = state.workoutPlan.filter(i => i.day === dia);
    const done = trainedToday(dia);
    const pop = state.pop; state.pop = null;

    let html = `<div class="segmented" role="tablist" aria-label="Dia de treino" id="dia-selector">
      ${DAYS.map(d => `<button type="button" role="tab" data-dia="${d}" class="${d === dia ? 'active' : ''}"
         aria-selected="${d === dia}" ${days.includes(d) ? '' : 'disabled'}>${d}${d === sug ? '<span class="sug" aria-label="sugerido"></span>' : ''}</button>`).join('')}
    </div>
    <p class="hint">Sugerido pela sequência: <b>Treino ${esc(sug)}</b></p>`;

    if (done) html += `<div class="done-banner">${icon('check')}Treino ${esc(dia)} concluído hoje</div>`;

    const totalSets = items.reduce((a, i) => a + (i.sets || 0), 0);
    const doneSets = state.sets.filter(s => s.done && items.some(i => i.exercise === s.exercise && s.set_number <= i.sets)).length;

    html += `<div class="card">
      <div class="group-head"><h2>Treino ${esc(dia)}</h2><span class="muted small" id="sets-count">${doneSets}/${totalSets} séries</span></div>
      ${items.map((ex, idx) => {
        const rows = state.sets.filter(s => s.exercise === ex.exercise);
        const todayLoad = rows.find(r => r.load_kg != null);
        const last = lastLoad(ex.exercise);
        const value = state.loadDraft[ex.exercise] !== undefined ? state.loadDraft[ex.exercise]
          : todayLoad ? todayLoad.load_kg : last ? last.load_kg : null;
        const btns = Array.from({ length: ex.sets || 0 }, (_, n) => {
          const on = rows.some(r => r.set_number === n + 1 && r.done);
          return `<button type="button" class="set-btn${on ? ' on' : ''}${on && pop === `${ex.exercise}|${n + 1}` ? ' pop' : ''}" data-set="${n + 1}" aria-pressed="${on}" aria-label="Série ${n + 1}">${n + 1}</button>`;
        }).join('');
        return `<div class="ex" data-ex="${idx}">
          <div class="item-name"><span class="ex-n">${idx + 1}</span><span>${esc(ex.exercise)}</span></div>
          <div class="ex-meta"><span><b>${ex.sets} × ${esc(ex.reps)}</b></span>${ex.rest_s != null ? `<span>descanso ${ex.rest_s}s</span>` : ''}${ex.notes ? `<span>${esc(ex.notes)}</span>` : ''}</div>
          <div class="ex-controls">
            <div class="sets">${btns}</div>
            <label class="load">
              <input type="text" inputmode="decimal" class="input" data-load placeholder="kg" value="${value != null ? esc(fmt1.format(value).replace(/\./g, '')) : ''}" aria-label="Carga em kg de ${esc(ex.exercise)}">
              <span>${last ? `última ${fmt1.format(last.load_kg)} kg` : '&nbsp;'}</span>
            </label>
          </div>
        </div>`;
      }).join('')}
    </div>`;

    html += done
      ? `<div class="center"><button type="button" class="link-btn" id="btn-reabrir">Reabrir treino ${esc(dia)}</button></div>`
      : `<button type="button" class="btn btn-primary" id="btn-finalizar">Finalizar treino ${esc(dia)}</button>`;
    el.innerHTML = html;
  }

  function currentItems() { return state.workoutPlan.filter(i => i.day === state.dia); }

  function readLoad(exEl, exercise) {
    const raw = exEl.querySelector('[data-load]').value;
    const v = parseNumber(raw);
    if (Number.isNaN(v) || (v !== null && v < 0)) return undefined;
    state.loadDraft[exercise] = v;
    return v;
  }

  function mergeSets(saved) {
    for (const row of saved) {
      for (const list of [state.sets, state.allSets]) {
        const i = list.findIndex(s => s.id === row.id);
        if (i >= 0) list[i] = row; else list.push(row);
      }
    }
  }

  async function finishDay(auto) {
    const dia = state.dia;
    const created = await Storage.markDayTrained(state.date, dia);
    if (created) state.days.push(created);
    renderTreino();
    toast(auto ? `Todas as séries feitas. Treino ${dia} concluído.` : `Treino ${dia} concluído.`);
  }

  $('#treino-cal').addEventListener('click', e => {
    const b = e.target.closest('[data-cal]');
    if (!b) return;
    const d = parseDate(`${state.calMonth}-01`);
    d.setMonth(d.getMonth() + Number(b.dataset.cal));
    state.calMonth = Storage.isoDate(d).slice(0, 7);
    renderStats();
  });

  $('#treino-content').addEventListener('click', async e => {
    const diaBtn = e.target.closest('[data-dia]');
    if (diaBtn && !diaBtn.disabled) { state.dia = diaBtn.dataset.dia; renderTreino(); return; }

    const setBtn = e.target.closest('[data-set]');
    if (setBtn) {
      const exEl = setBtn.closest('[data-ex]');
      const ex = currentItems()[Number(exEl.dataset.ex)];
      const n = Number(setBtn.dataset.set);
      const key = `${ex.exercise}|${n}`;
      if (busy.has(key)) return;
      busy.add(key);
      try {
        const load = readLoad(exEl, ex.exercise);
        if (load === undefined) { toast('Carga inválida.', 'error'); return; }
        const prev = state.sets.find(s => s.exercise === ex.exercise && s.set_number === n);
        const saved = await Storage.saveSets([{
          log_date: state.date, day: state.dia, exercise: ex.exercise, set_number: n,
          reps_done: firstInt(ex.reps), load_kg: load, done: !(prev && prev.done),
        }]);
        mergeSets(saved);
        state.pop = key;
        const items = currentItems();
        const allDone = items.every(i => Array.from({ length: i.sets }, (_, k) => k + 1)
          .every(k => state.sets.some(s => s.exercise === i.exercise && s.set_number === k && s.done)));
        if (allDone && !trainedToday(state.dia)) await finishDay(true);
        else renderTreino();
      } finally { busy.delete(key); }
      return;
    }

    if (e.target.closest('#btn-finalizar')) { await finishDay(false); return; }
    if (e.target.closest('#btn-reabrir')) {
      await Storage.unmarkDay(state.date, state.dia);
      state.days = state.days.filter(r => !(r.log_date === state.date && r.day === state.dia));
      renderTreino();
    }
  });

  // Carga alterada: atualiza as séries de hoje deste exercício
  $('#treino-content').addEventListener('change', async e => {
    if (!e.target.matches('[data-load]')) return;
    const exEl = e.target.closest('[data-ex]');
    const ex = currentItems()[Number(exEl.dataset.ex)];
    const load = readLoad(exEl, ex.exercise);
    if (load === undefined) { toast('Carga inválida.', 'error'); return; }
    const rows = state.sets.filter(s => s.exercise === ex.exercise);
    if (rows.length) mergeSets(await Storage.saveSets(rows.map(r => ({ ...r, load_kg: load }))));
  });

  /* =========================================================
   * HOJE (painel) — só leitura do estado já carregado
   * ========================================================= */
  const WEEKDAYS = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'];

  // kcal por dia, dos 6 dias anteriores até hoje (null = sem registro)
  function weekSeries() {
    const out = [];
    for (let i = 6; i >= 0; i--) {
      const date = addDays(state.date, -i);
      const rows = date === state.date ? state.dietLog : state.week.filter(r => r.log_date === date);
      out.push({ date, kcal: rows.length ? sum(rows).kcal : null, plan: sum(planFor(date)).kcal });
    }
    return out;
  }

  function ringSvg(eaten, plan) {
    const size = 164, sw = 14, r = (size - sw) / 2, c = 2 * Math.PI * r;
    const pct = plan ? eaten / plan : 0;
    const fill = c * Math.min(pct, 1), over = c * Math.min(Math.max(pct - 1, 0), 1);
    const circle = (cls, len) =>
      `<circle class="${cls}" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-dasharray="${c}" stroke-dashoffset="${c - len}" style="--c:${c}"/>`;
    return `<svg viewBox="0 0 ${size} ${size}" aria-hidden="true">
      <circle class="track" cx="${size / 2}" cy="${size / 2}" r="${r}"/>
      ${fill > 0 ? circle('fill', fill) : ''}${over > 0 ? circle('over', over) : ''}
    </svg>`;
  }

  function hojeDiet() {
    const planT = sum(planFor(state.date)), eaten = sum(state.dietLog);
    const k = diff(eaten.kcal, planT.kcal, 'kcal', 'kcal');
    return `<section class="today-diet" aria-label="Dieta de hoje">
      <div class="ring" role="img" aria-label="${fmt0.format(eaten.kcal)} de ${fmt0.format(planT.kcal)} kcal consumidas. ${esc(k.text)}">
        ${ringSvg(eaten.kcal, planT.kcal)}
        <div class="ring-label" aria-hidden="true">
          <span class="ring-value" id="hoje-kcal">${fmt0.format(eaten.kcal)}</span>
          <span class="ring-of">de ${fmt0.format(planT.kcal)} kcal</span>
          <span class="ring-diff diff ${k.cls}">${esc(k.text)}</span>
        </div>
      </div>
      <div class="macro-list">
        ${MACROS.slice(1).map(([key, label, unit]) => {
          const d = diff(eaten[key], planT[key], key, unit);
          return `<div>
            <div class="mini-top"><b>${label}</b><span><strong>${fmt0.format(eaten[key])}</strong>/${fmt0.format(planT[key])} ${unit}</span></div>
            <div class="bar thin${d.over ? ' over' : ''}"><i style="width:${planT[key] ? Math.min(100, (eaten[key] / planT[key]) * 100) : 0}%"></i></div>
          </div>`;
        }).join('')}
      </div>
    </section>`;
  }

  function hojeWorkout() {
    const dia = defaultDay();
    const items = state.workoutPlan.filter(i => i.day === dia);
    const total = items.reduce((a, i) => a + (i.sets || 0), 0);
    const done = state.sets.filter(s => s.done && items.some(i => i.exercise === s.exercise && s.set_number <= i.sets)).length;
    const finished = trainedToday(dia);
    const kicker = finished ? `<span class="chip">${icon('check')}Concluído hoje</span>`
      : done ? '<span class="chip warn">Em andamento</span>'
      : dia === suggestDay() ? 'Sugerido pela sequência' : 'Treino de hoje';
    return `<section class="card today-workout" aria-label="Treino de hoje">
      <div class="tw-letter" aria-hidden="true">${esc(dia)}</div>
      <div>
        <div class="tw-kicker">${kicker}</div>
        <h2 class="tw-title">Treino ${esc(dia)}</h2>
        <p class="tw-meta" id="hoje-series">${items.length} exercícios, ${done} de ${total} séries</p>
      </div>
      <div class="bar thin" aria-hidden="true"><i style="width:${total ? (done / total) * 100 : 0}%"></i></div>
      <button type="button" class="btn ${finished ? 'btn-secondary' : 'btn-primary'}" data-open-treino="${esc(dia)}">
        ${icon('workout')}${finished ? 'Ver treino' : done ? 'Continuar treino' : 'Abrir treino'}
      </button>
    </section>`;
  }

  function hojeSupplements() {
    const total = state.supplements.length;
    if (!total) return '';
    const done = suppCount();
    return `<section class="card today-supp" aria-label="Suplementos de hoje">
      <div class="group-head"><h2>Suplementos</h2>
        <span class="kcal" id="hoje-supp"><strong>${done}</strong>/${total} tomados</span></div>
      <div class="bar thin" aria-hidden="true"><i style="width:${(done / total) * 100}%"></i></div>
      <button type="button" class="btn btn-secondary" data-goto="dieta">${icon('check')}${done === total ? 'Ver suplementos' : 'Marcar suplementos'}</button>
    </section>`;
  }

  function hojeTiles(series) {
    const dates = trainedDates();
    const month = state.date.slice(0, 7);
    const monthCount = [...dates].filter(d => d.startsWith(month)).length;
    const goal = state.settings.weekly_goal;
    const ws = weekStart(state.date);
    const week = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
    const weekCount = week.filter(d => dates.has(d)).length;
    const logged = series.filter(p => p.kcal !== null);
    const avg = logged.length ? logged.reduce((a, p) => a + p.kcal, 0) / logged.length : null;
    return `<div class="tiles">
      <div class="tile"><span class="tile-label">Treinos no mês</span>
        <span class="tile-value" id="tile-month">${monthCount}</span>
        <span class="tile-foot">${esc(cap(new Intl.DateTimeFormat('pt-BR', { month: 'long' }).format(parseDate(state.date))))}</span></div>
      <div class="tile"><span class="tile-label">Meta semanal</span>
        <span class="tile-value" id="tile-week">${weekCount}<small>/${goal}</small></span>
        <div class="week-dots" role="img" aria-label="${weekCount} de ${goal} treinos nesta semana">
          ${week.map((d, i) => `<span><i class="${dates.has(d) ? 'on' : ''}${d === state.date ? ' today' : ''}"></i>${WEEKDAYS[i]}</span>`).join('')}
        </div></div>
      <div class="tile"><span class="tile-label">Média de 7 dias</span>
        <span class="tile-value" id="tile-avg">${avg === null ? '–' : fmt0.format(avg)}</span>
        <span class="tile-foot">${avg === null ? 'sem registros' : `kcal em ${logged.length} ${logged.length === 1 ? 'dia' : 'dias'}`}</span></div>
    </div>`;
  }

  // Barras de kcal por dia + linha do plano. Série única: sem legenda (o título diz o que é).
  const dayLabel = d => d === state.date ? 'Hoje' : cap(fmtWeekday.format(parseDate(d)).replace('.', ''));
  function hojeChart(series) {
    // Plano por dia (cada dia usa a opção escolhida nele); sem plano importado = 0
    const plan = state.dietPlan.length ? series[series.length - 1].plan : 0;
    const plans = series.map(p => (state.dietPlan.length ? p.plan : 0));
    const varies = plans.some(v => v !== plans[0]);
    // T reserva uma faixa acima da grade para o balão, que nunca cobre as barras
    const W = 340, H = 200, L = 38, R = 6, T = 46, B = 26;
    const pw = W - L - R, ph = H - T - B;
    const top = Math.max(...plans, ...series.map(p => p.kcal || 0)) * 1.08 || 1000;
    const step = top > 4000 ? 2000 : top > 2000 ? 1000 : 500;
    const yMax = Math.ceil(top / step) * step;
    const y = v => T + ph - (v / yMax) * ph;
    const slot = pw / series.length, bw = Math.min(24, slot * 0.5);
    const ticks = [];
    for (let v = 0; v <= yMax; v += step) ticks.push(v);
    const barPath = (x, yy, w, h) => {
      const r = Math.min(4, h, w / 2);
      return `M${x},${yy + h}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + w - r}Q${x + w},${yy} ${x + w},${yy + r}V${yy + h}Z`;
    };
    const desc = p => `${dayLabel(p.date)} ${dm(p.date)}: ${p.kcal === null ? 'sem registro' : fmt0.format(p.kcal) + ' kcal'}`;

    const bars = series.map((p, i) => {
      const cx = L + slot * i + slot / 2;
      const isToday = p.date === state.date;
      const h = p.kcal ? Math.max(2, (p.kcal / yMax) * ph) : 0;
      return `<g data-i="${i}">
        ${h ? `<path class="b${isToday ? ' today' : ''}" d="${barPath(cx - bw / 2, T + ph - h, bw, h)}"/>` : ''}
        ${isToday && p.kcal ? `<text class="val" x="${cx}" y="${T + ph - h - 6}" text-anchor="middle">${fmt0.format(p.kcal)}</text>` : ''}
        <text class="axis${isToday ? ' today' : ''}" x="${cx}" y="${H - 8}" text-anchor="middle">${dayLabel(p.date)}</text>
        <rect class="hit" x="${L + slot * i}" y="${T}" width="${slot}" height="${ph}" tabindex="0" role="img" aria-label="${esc(desc(p))}"/>
      </g>`;
    }).join('');

    return `<section class="card" aria-labelledby="chart-title">
      <div class="chart-head">
        <h2 id="chart-title">Calorias nos últimos 7 dias</h2>
        <p class="card-sub">${!plan ? 'Sem plano de dieta importado.' : varies
          ? `A linha marca o plano de cada dia, conforme a opção escolhida (hoje ${fmt0.format(plan)} kcal).`
          : `A linha marca o plano de ${fmt0.format(plan)} kcal.`}</p>
      </div>
      <div class="chart-wrap">
        <svg class="chart" viewBox="0 0 ${W} ${H}" role="group" aria-label="Calorias por dia">
          ${ticks.map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>
            <text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${fmt0.format(v)}</text>`).join('')}
          ${bars}
          ${plan && !varies ? `<line class="plan" x1="${L}" x2="${W - R}" y1="${y(plan)}" y2="${y(plan)}"/>
            <text class="plan-label" x="${L + 4}" y="${y(plan) - 6}">Plano</text>` : ''}
          ${plan && varies ? `<path class="plan" fill="none" d="${plans.map((v, i) =>
              `${i ? 'L' : 'M'}${L + slot * i},${y(v)}H${L + slot * (i + 1)}`).join('')}"/>
            <text class="plan-label" x="${L + 4}" y="${y(plans[0]) - 6}">Plano</text>` : ''}
        </svg>
        <div class="tip" id="chart-tip" hidden></div>
      </div>
      <details class="tbl">
        <summary>${icon('chev-r')}Ver em tabela</summary>
        <table>
          <thead><tr><th>Dia</th><th>kcal</th><th>Diferença do plano</th></tr></thead>
          <tbody>${series.map(p => `<tr><td>${dayLabel(p.date)} ${dm(p.date)}</td>
            <td>${p.kcal === null ? '–' : fmt0.format(p.kcal)}</td>
            <td>${p.kcal === null || !p.plan || !state.dietPlan.length ? '–' : (p.kcal >= p.plan ? '+' : '−') + fmt0.format(Math.abs(p.kcal - p.plan))}</td></tr>`).join('')}</tbody>
        </table>
      </details>
    </section>`;
  }

  function renderHoje() {
    const el = $('#hoje-content');
    if (!el) return;
    const hasDiet = state.dietPlan.length > 0, hasWorkout = planDays().length > 0;
    const h = new Date().getHours();
    const greet = h >= 5 && h < 12 ? 'Bom dia' : h >= 12 && h < 18 ? 'Boa tarde' : 'Boa noite';
    const streak = streakWeeks();
    let html = `<header class="hello">
      <div><h2 class="hello-title" id="hello-title">${greet}${state.profileName ? `, ${esc(state.profileName)}` : ''}</h2><p class="hello-date">${esc(cap(fmtLong.format(parseDate(state.date))))}</p></div>
      <div class="streak${streak ? ' on' : ''}" id="hoje-streak">${icon('flame')}<span>${streak
        ? `<b>${streak}</b> ${streak === 1 ? 'semana' : 'semanas'} na meta` : 'Sem sequência ainda'}</span></div>
    </header>`;

    if (!hasDiet && !hasWorkout) {
      el.innerHTML = html + `<div class="empty">
        <div class="empty-art">${icon('today')}</div>
        <h2>Seu dia aparece aqui</h2>
        <p>Importe os planos de dieta e de treino. Depois é só marcar o que comeu e as séries feitas.</p>
        <button type="button" class="btn btn-primary" data-goto="config">${icon('file')}Importar planos</button>
      </div>` + hojeSupplements();
      return;
    }
    const missing = (what, text) => `<div class="card"><h2>${what}</h2><p class="card-sub">${text}</p>
      <button type="button" class="btn btn-secondary" data-goto="config">${icon('file')}Importar plano</button></div>`;
    const series = weekSeries();
    html += hasDiet ? hojeDiet() : missing('Sem plano de dieta', 'Importe o CSV de dieta para ver as calorias e os macros do dia.');
    html += hasWorkout ? hojeWorkout() : missing('Sem plano de treino', 'Importe o CSV de treino para ver o treino sugerido para hoje.');
    html += hojeSupplements();
    html += hojeTiles(series);
    if (hasDiet || series.some(p => p.kcal !== null)) html += hojeChart(series);
    el.innerHTML = html;
  }

  // Tooltip do gráfico: toque, ponteiro ou foco pelo teclado
  function showTip(g) {
    const tip = $('#chart-tip');
    if (!tip) return;
    $$('.chart g.on').forEach(x => x.classList.remove('on'));
    const p = weekSeries()[Number(g.dataset.i)];
    const wrap = g.closest('.chart-wrap').getBoundingClientRect();
    const hit = g.querySelector('.hit').getBoundingClientRect();
    // Balão acima da marca mais alta do gráfico (barras, valor de hoje, linha do plano):
    // nunca cobre uma barra, mesmo a vizinha mais alta.
    const marks = [...g.closest('.chart').querySelectorAll('.b, .val, .plan, .plan-label')];
    const topY = Math.min(hit.top, ...marks.map(m => m.getBoundingClientRect().top)) - wrap.top;
    g.classList.add('on');
    tip.replaceChildren();
    const b = document.createElement('b');
    b.textContent = p.kcal === null ? 'Sem registro' : `${fmt0.format(p.kcal)} kcal`;
    const s = document.createElement('span');
    s.textContent = `${dayLabel(p.date)} ${dm(p.date)}`;
    tip.append(b, s);
    tip.hidden = false;
    const x = hit.left + hit.width / 2 - wrap.left;
    const left = Math.min(Math.max(x, tip.offsetWidth / 2), wrap.width - tip.offsetWidth / 2);
    tip.style.left = `${left}px`;
    tip.style.top = `${topY}px`;
    // Seta aponta para a barra mesmo quando o balão encosta na borda
    tip.style.setProperty('--arrow', `${Math.min(Math.max(x - left + tip.offsetWidth / 2, 12), tip.offsetWidth - 12)}px`);
  }
  function hideTip() {
    const tip = $('#chart-tip');
    if (tip) tip.hidden = true;
    $$('.chart g.on').forEach(x => x.classList.remove('on'));
  }
  const hojeEl = $('#hoje-content');
  hojeEl.addEventListener('pointerover', e => { const g = e.target.closest('.chart g[data-i]'); if (g) showTip(g); });
  hojeEl.addEventListener('pointerleave', hideTip);
  hojeEl.addEventListener('focusin', e => { const g = e.target.closest('.chart g[data-i]'); if (g) showTip(g); });
  hojeEl.addEventListener('focusout', hideTip);
  hojeEl.addEventListener('click', e => {
    const g = e.target.closest('.chart g[data-i]');
    if (g) { showTip(g); return; }
    hideTip();
    const open = e.target.closest('[data-open-treino]');
    if (open) { state.dia = open.dataset.openTreino; showTab('treino'); renderTreino(); }
  });

  /* =========================================================
   * CONFIG
   * ========================================================= */
  function renderConfig() {
    for (const kind of ['diet', 'workout', 'supplements']) {
      const el = $(`#status-${kind}`);
      const plan = kind === 'diet' ? state.dietPlan : kind === 'workout' ? state.workoutPlan : state.supplements;
      const meta = state.meta[kind];
      if (!plan.length) { el.textContent = 'Nenhum plano importado.'; el.className = 'status'; continue; }
      const resumo = kind === 'diet'
        ? `${new Set(plan.map(i => i.meal)).size} refeições, ${plan.length} alimentos` +
          ((n => (n ? `, ${n} com opções` : ''))([...state.options.values()].filter(l => l.length > 1).length))
        : kind === 'workout' ? `${new Set(plan.map(i => i.day)).size} dias, ${plan.length} exercícios`
        : `${plan.length} ${plan.length === 1 ? 'suplemento' : 'suplementos'}, ${plan.filter(i => i.time_of_day).length} com horário`;
      el.innerHTML = `${icon('check')}${esc(resumo)}` +
        (meta ? `<small>${esc(meta.file || '')}, importado em ${esc(fmtDateTime.format(new Date(meta.imported_at)))}</small>` : '');
      el.className = 'status ok';
    }
    $('#goal-value').textContent = state.settings.weekly_goal;
    renderAccount();
  }

  async function handleImport(kind, input) {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    const label = { diet: 'dieta', workout: 'treino', supplements: 'suplementos' }[kind];
    try {
      const text = decodeBytes(await file.arrayBuffer());
      const items = parsePlan(label, text);
      if (kind === 'supplements') {
        // Mesmo nome = mesmo suplemento: mantém o id para os checks de hoje continuarem valendo
        const free = [...state.supplements];
        for (const it of items) {
          const i = free.findIndex(s => normalizeText(s.name).trim() === normalizeText(it.name).trim());
          if (i >= 0) { it.id = free[i].id; free.splice(i, 1); }
        }
      }
      await Storage.replacePlan(kind, items, { file: file.name, imported_at: Date.now() });
      if (kind === 'workout') state.dia = null;
      await loadAll();
      toast(`Plano de ${label} importado: ${items.length} linhas.`);
    } catch (err) {
      console.error(err);
      toast(`Erro ao importar ${label}. Plano anterior mantido.\n${err.message}`, 'error', 8000);
    }
  }
  $('#file-diet').addEventListener('change', e => handleImport('diet', e.target));
  $('#file-workout').addEventListener('change', e => handleImport('workout', e.target));
  $('#file-supplements').addEventListener('change', e => handleImport('supplements', e.target));

  /* ---------- Lembretes (.ics) ---------- */
  // Um evento diário recorrente por suplemento com horário, com alarme na hora.
  // Horário "flutuante" (sem fuso): o calendário usa o horário local do aparelho.
  function buildIcs(list) {
    const icsEsc = v => String(v ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
    // Dobra linhas em 75 octetos (RFC 5545), sem quebrar caracteres UTF-8
    const fold = line => {
      const enc = new TextEncoder();
      if (enc.encode(line).length <= 75) return line;
      const out = []; let cur = '', size = 0, limit = 75;
      for (const ch of line) {
        const n = enc.encode(ch).length;
        if (size + n > limit) { out.push(cur); cur = ' '; size = 1; limit = 75; }
        cur += ch; size += n;
      }
      out.push(cur);
      return out.join('\r\n');
    };
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const day = state.date.replace(/-/g, '');
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//WorkDotOut//Suplementos//PT-BR', 'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH', 'X-WR-CALNAME:Suplementos'];
    for (const s of list) {
      const [h, m] = s.time_of_day.split(':');
      const title = s.dose ? `${s.name} (${s.dose})` : s.name;
      const desc = [s.dose && `Dose: ${s.dose}`, s.notes].filter(Boolean).join('\n');
      L.push('BEGIN:VEVENT', `UID:supl-${s.id}@workdotout`, `DTSTAMP:${stamp}`,
        `DTSTART:${day}T${h}${m}00`, 'DURATION:PT5M', 'RRULE:FREQ=DAILY',
        `SUMMARY:${icsEsc(title)}`);
      if (desc) L.push(`DESCRIPTION:${icsEsc(desc)}`);
      L.push('TRANSP:TRANSPARENT', 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(title)}`,
        'TRIGGER:PT0M', 'END:VALARM', 'END:VEVENT');
    }
    L.push('END:VCALENDAR');
    return L.map(fold).join('\r\n') + '\r\n';
  }

  document.addEventListener('click', e => {
    if (!e.target.closest('[data-export-ics]')) return;
    const list = state.supplements.filter(s => s.time_of_day);
    if (!list.length) { toast('Nenhum suplemento com horário. Preencha a coluna "horario" no CSV.', 'error', 5000); return; }
    const blob = new Blob([buildIcs(list)], { type: 'text/calendar;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'workdotout-suplementos.ics';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    const skipped = state.supplements.length - list.length;
    toast(`Lembretes exportados: ${list.length}${skipped ? ` (${skipped} sem horário ficaram de fora)` : ''}. Abra o arquivo para adicionar ao calendário.`, 'ok', 5000);
  });

  $$('[data-goal]').forEach(b => b.addEventListener('click', async () => {
    const n = Math.min(7, Math.max(1, state.settings.weekly_goal + Number(b.dataset.goal)));
    if (n === state.settings.weekly_goal) return;
    state.settings.weekly_goal = n;
    $('#goal-value').textContent = n;
    renderStats();
    await Storage.setWeeklyGoal(n);
  }));

  /* ---------- Conta / sincronização ---------- */
  let session = null;
  let syncStatus = Storage.getStatus();

  function statusText(s) {
    const pend = (s.pending ? ` · ${s.pending} pendente(s)` : '') + (s.rejected ? ` · ${s.rejected} recusado(s)` : '');
    switch (s.state) {
      case 'syncing': return 'Sincronizando…';
      case 'ok': return `Sincronizado às ${fmtTime.format(new Date(s.lastSync))}${pend}`;
      case 'offline': return `Offline${pend}`;
      case 'error': return `Erro ao sincronizar${pend}`;
      case 'expired': return `Sessão expirada${pend}`;
      case 'signed-out': return 'Não conectado';
      default: return s.pending ? `${s.pending} pendente(s)` : 'Aguardando';
    }
  }

  function renderAccount() {
    const el = $('#card-conta');
    const s = syncStatus;
    const dot = $('#sync-dot');
    dot.className = 'sync-dot ' + (s.state === 'ok' && s.pending ? 'pending' : s.state);
    dot.title = statusText(s);
    if (!session) {
      el.innerHTML = `<h2>Conta</h2><p class="card-sub">Não conectado. Os dados ficam só neste aparelho.</p>
        <button type="button" class="btn btn-primary" id="btn-entrar">Entrar</button>`;
      return;
    }
    el.innerHTML = `<h2>Conta</h2>
      ${state.profileName ? `<p class="account-name" id="account-name">${esc(state.profileName)}</p>` : ''}
      <div class="account-line"><span class="small">${esc(session.user && session.user.email)}</span>
        <span class="small muted" id="sync-text">${esc(statusText(s))}</span></div>
      ${s.state === 'error' && s.error ? `<p class="err small">${esc(s.error)}</p>` : ''}
      ${session.expired || s.state === 'expired'
        ? '<button type="button" class="btn btn-primary" id="btn-entrar">Entrar novamente</button>'
        : `<button type="button" class="btn btn-secondary" id="btn-sync">${icon('sync')}Sincronizar agora</button>`}
      <button type="button" class="btn btn-secondary" id="btn-sair">${icon('logout')}Sair</button>`;
  }

  $('#card-conta').addEventListener('click', async e => {
    if (e.target.closest('#btn-sync')) { Storage.sync({ pull: true }); return; }
    if (e.target.closest('#btn-entrar')) { showLogin(session && session.expired); return; }
    if (e.target.closest('#btn-sair')) {
      const pend = await Storage.pendingCount();
      const msg = pend
        ? `Há ${pend} alteração(ões) ainda não enviada(s) que serão perdidas. Sair mesmo assim?`
        : 'Sair? Os dados deste aparelho serão apagados (continuam salvos na nuvem).';
      if (!confirm(msg)) return;
      await Storage.logout();
    }
  });

  function showLogin(expired) {
    $('#login').hidden = false;
    $('#login-msg').textContent = expired ? 'Sua sessão expirou. Entre novamente.' : 'Entre com sua conta.';
    $('#login-skip').hidden = !expired;
    $('#login-err').textContent = '';
    if (session && session.user) $('#login-email').value = session.user.email || '';
  }

  $('#login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('#login-btn');
    btn.disabled = true;
    btn.textContent = 'Entrando…';
    $('#login-err').textContent = '';
    try {
      session = await Storage.login($('#login-email').value, $('#login-pass').value);
      $('#login-pass').value = '';
      $('#login').hidden = true;
      await loadAll();
      toast('Conectado.');
    } catch (err) {
      $('#login-err').textContent = err.message || 'Falha ao entrar.';
    } finally {
      btn.disabled = false;
      btn.textContent = 'Entrar';
    }
  });
  $('#login-skip').addEventListener('click', () => { $('#login').hidden = true; });

  /* ---------- Parceiro (somente leitura) ---------- */
  // Mostra apenas refeição, alimento e quantidade. Os dados vêm de Storage.fetchPartnerDiet
  // (cache próprio no localStorage) e nunca passam pelo state do plano.
  const partner = { open: false, req: 0 };

  function updatePartnerButton() {
    $('#btn-parceiro').hidden = !(state.tab === 'dieta' && session && session.user);
  }

  const partnerTitle = data => (data && data.name ? `Dieta da ${data.name}` : 'Dieta do parceiro');

  function updatedText(ts) {
    const d = new Date(ts);
    const time = fmtTime.format(d);
    return Storage.isoDate(d) === Storage.today() ? `Atualizado em ${time}` : `Atualizado em ${dm(Storage.isoDate(d))} às ${time}`;
  }

  // phase: loading | refreshing | ok | offline | error
  function renderPartner(data, phase) {
    $('#partner-title').textContent = partnerTitle(data);
    const meta = $('#partner-meta'), el = $('#partner-content');
    const note = phase === 'refreshing' ? 'Atualizando…'
      : phase === 'offline' ? 'Sem conexão, mostrando a última versão'
      : phase === 'error' ? 'Não foi possível atualizar' : '';
    meta.innerHTML = [data ? esc(updatedText(data.fetched_at)) : '',
      note ? `<span class="${phase === 'offline' || phase === 'error' ? 'warn' : ''}">${esc(note)}</span>` : '']
      .filter(Boolean).join(' · ');

    if (!data) {
      el.innerHTML = phase === 'loading' || phase === 'refreshing'
        ? '<p class="muted center" style="padding:32px 0">Carregando…</p>'
        : `<div class="empty"><div class="empty-art">${icon('users')}</div>
            <h2>${phase === 'offline' ? 'Sem conexão' : 'Não foi possível carregar'}</h2>
            <p>${phase === 'offline' ? 'Conecte-se à internet uma vez para ver a dieta do parceiro. Depois ela fica salva para uso offline.'
              : 'Tente de novo em instantes.'}</p></div>`;
      return;
    }
    if (!data.items.length) {
      el.innerHTML = `<div class="empty"><div class="empty-art">${icon('users')}</div>
        <h2>${data.name ? `${esc(data.name)} ainda não importou a dieta` : data.linked ? 'O parceiro ainda não importou a dieta' : 'Nenhum parceiro vinculado'}</h2>
        ${data.linked || data.name ? '' : '<p>Sua conta ainda não tem um parceiro.</p>'}</div>`;
      return;
    }
    // Refeição (ordem de sort) -> opções (ordem numérica) -> alimentos (ordem de sort)
    const meals = [];
    for (const it of data.items) {
      const m = mealOf(it), o = optOf(it);
      let g = meals.find(x => x.meal === m);
      if (!g) meals.push(g = { meal: m, opts: [] });
      let op = g.opts.find(x => x.opcao === o);
      if (!op) g.opts.push(op = { opcao: o, nome: null, items: [] });
      if (!op.nome && it.opcao_nome) op.nome = String(it.opcao_nome).trim() || null;
      op.items.push(it);
    }
    const list = items => `<ul class="p-list">${items.map(it => `<li><div class="item-top">
          <span class="item-name">${esc(it.food)}</span>
          <span class="item-right">${it.qty_g != null && it.qty_g !== '' ? `${fmt1.format(Number(it.qty_g))} g` : ''}</span>
        </div></li>`).join('')}</ul>`;
    el.innerHTML = meals.map(g => {
      g.opts.sort((a, b) => byOption(a.opcao, b.opcao));
      // Cabeçalho de opção quando a refeição tem mais de uma (ou a única tem nome)
      const head = g.opts.length > 1 || g.opts[0].nome;
      return `<section class="card" aria-label="${esc(g.meal)}">
        <div class="group-head"><h2>${esc(g.meal)}</h2></div>
        ${g.opts.map(op => (head ? `<h3 class="p-opt">Opção ${esc(op.opcao)}${op.nome ? ` · ${esc(op.nome)}` : ''}</h3>` : '') + list(op.items)).join('')}
      </section>`;
    }).join('');
  }

  async function openPartner() {
    const req = ++partner.req;
    partner.open = true;
    clearPartnerView();
    $('#partner').hidden = false;
    document.body.style.overflow = 'hidden';
    const cached = await Storage.getPartnerCached();
    if (req !== partner.req) return;
    renderPartner(cached, cached ? 'refreshing' : 'loading');
    try {
      const fresh = await Storage.fetchPartnerDiet();
      if (req === partner.req && partner.open) renderPartner(fresh, 'ok');
    } catch (err) {
      console.warn('Parceiro:', err);
      if (req === partner.req && partner.open) renderPartner(cached, Storage.isNetError(err) ? 'offline' : 'error');
    }
  }

  // Nada da abertura anterior (ou de outra conta) fica na tela
  function clearPartnerView() {
    $('#partner-title').textContent = partnerTitle(null);
    $('#partner-meta').textContent = '';
    $('#partner-content').innerHTML = '';
  }

  function closePartner() {
    partner.open = false;
    partner.req++;
    clearPartnerView();
    $('#partner').hidden = true;
    document.body.style.overflow = '';
    const b = $('#btn-parceiro');
    if (!b.hidden) b.focus();
  }

  $('#btn-parceiro').addEventListener('click', openPartner);
  $('#partner').addEventListener('click', e => { if (e.target.closest('[data-close-partner]')) closePartner(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && partner.open) closePartner(); });

  Storage.on(async (type, detail) => {
    if (type === 'status') { syncStatus = detail; renderAccount(); }
    if (type === 'data') reloadSoon();
    if (type === 'profile') {
      state.profileName = (detail && detail.display_name) || null;
      renderHoje();
      renderAccount();
    }
    if (type === 'auth') {
      session = detail;
      updatePartnerButton();
      if (!detail) { if (partner.open) closePartner(); showLogin(false); }
      else if (detail.expired) { renderAccount(); showLogin(true); }
      else renderAccount();
    }
  });

  /* ---------- Backup ---------- */
  $('#btn-export').addEventListener('click', async () => {
    const data = await Storage.exportBackup();
    const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `workdotout-backup-${state.date}.json`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('Backup exportado.');
  });

  $('#file-backup').addEventListener('change', async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const data = JSON.parse(decodeBytes(await file.arrayBuffer()));
      if (!confirm('Importar backup? Os planos e a meta serão substituídos e o histórico será mesclado.')) return;
      const n = await Storage.importBackup(data);
      state.dia = null;
      await loadAll();
      toast(`Backup importado: ${n.diet_log} registros de dieta, ${n.workout_days} treinos.`);
    } catch (err) {
      console.error(err);
      toast(`Backup inválido.\n${err instanceof SyntaxError ? 'JSON mal formado.' : err.message}`, 'error', 6000);
    }
  });

  /* ---------- Resumo da semana ---------- */
  async function buildSummary() {
    const to = state.date, from = addDays(to, -6);
    const [log, allSets, days, plan, settings, choices] = await Promise.all([
      Storage.getDietLogRange(from, to), Storage.getAllSets(), Storage.getWorkoutDays(),
      Storage.getPlan('diet'), Storage.getSettings(), Storage.getOptionChoices(from, to),
    ]);
    const L = [`WorkDotOut · Resumo da semana (${dm(from)} a ${dm(to)})`, '', 'DIETA'];

    const logDays = new Set(log.map(r => r.log_date));
    if (!logDays.size) L.push('• Nenhum registro de dieta na semana.');
    else {
      const total = sum(log), n = logDays.size;
      // Plano médio dos dias com registro (cada dia com a opção escolhida nele)
      const planT = sum([...logDays].flatMap(d => planFor(d, choices, plan)));
      for (const k in planT) planT[k] /= n;
      L.push(`• Dias com registro: ${n} de 7`);
      for (const [key, label, unit] of MACROS) {
        const avg = total[key] / n;
        const f = key === 'kcal' ? fmt0 : fmt1;
        let line = `• ${label}: média ${f.format(avg)} ${unit}/dia`;
        if (planT[key]) {
          const d = avg - planT[key];
          line += ` · plano ${f.format(planT[key])} ${unit} (${fmt0.format((avg / planT[key]) * 100)}%, ${d >= 0 ? '+' : '−'}${f.format(Math.abs(d))})`;
        }
        L.push(line);
      }
      const extras = log.filter(r => r.source === 'extra');
      if (!extras.length) L.push('• Extras: nenhum');
      else {
        const kc = extras.reduce((a, r) => a + (Number(r.kcal) || 0), 0);
        L.push(`• Extras: ${extras.length} item(ns), ${fmt0.format(kc)} kcal no total (média ${fmt0.format(kc / n)} kcal/dia)`);
        const byFood = new Map();
        extras.forEach(r => byFood.set(r.food, (byFood.get(r.food) || 0) + 1));
        [...byFood].sort((a, b) => b[1] - a[1]).slice(0, 5)
          .forEach(([food, c]) => L.push(`  – ${food}${c > 1 ? ` (${c}x)` : ''}`));
      }
    }

    L.push('', 'TREINO');
    const week = days.filter(r => r.log_date >= from && r.log_date <= to)
      .sort((a, b) => a.log_date.localeCompare(b.log_date));
    const weekDates = new Set(week.map(r => r.log_date));
    L.push(`• Treinos feitos: ${weekDates.size} (meta semanal: ${settings.weekly_goal})`);
    week.forEach(r => L.push(`  – ${fmtWeekday.format(parseDate(r.log_date)).replace('.', '')} ${dm(r.log_date)}: treino ${r.day}`));
    L.push(`• Sequência: ${streakWeeks()} semana(s) seguida(s) na meta`);

    L.push('', 'CARGAS');
    const withLoad = allSets.filter(s => s.load_kg != null && s.done);
    const inWeek = withLoad.filter(s => s.log_date >= from && s.log_date <= to);
    const exercises = [...new Set(inWeek.map(s => s.exercise))];
    if (!exercises.length) L.push('• Sem cargas registradas na semana.');
    for (const ex of exercises) {
      const cur = Math.max(...inWeek.filter(s => s.exercise === ex).map(s => Number(s.load_kg)));
      const before = withLoad.filter(s => s.exercise === ex && s.log_date < from);
      const lastDate = before.reduce((m, s) => (s.log_date > m ? s.log_date : m), '');
      if (!lastDate) { L.push(`• ${ex}: ${fmt1.format(cur)} kg (primeiro registro)`); continue; }
      const prev = Math.max(...before.filter(s => s.log_date === lastDate).map(s => Number(s.load_kg)));
      const d = round1(cur - prev);
      L.push(`• ${ex}: ${fmt1.format(prev)} → ${fmt1.format(cur)} kg (${d > 0 ? '+' + fmt1.format(d) : d < 0 ? '−' + fmt1.format(-d) : '='})`);
    }
    return L.join('\n');
  }

  $('#btn-resumo').addEventListener('click', async () => {
    const ta = $('#resumo-text');
    const textPromise = buildSummary();
    let copied = false;
    try {
      // Safari exige que a escrita comece dentro do toque: ClipboardItem aceita uma Promise
      if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': textPromise.then(t => new Blob([t], { type: 'text/plain' })),
        })]);
      } else {
        await navigator.clipboard.writeText(await textPromise);
      }
      copied = true;
    } catch (err) {
      try { await navigator.clipboard.writeText(await textPromise); copied = true; } catch (_) {}
    }
    ta.value = await textPromise;
    ta.hidden = false;
    ta.style.height = 'auto';
    ta.style.height = ta.scrollHeight + 4 + 'px';
    if (copied) toast('Resumo copiado.');
    else { ta.focus(); ta.select(); toast('Não deu para copiar automaticamente: selecione o texto abaixo.', 'error', 5000); }
  });

  /* =========================================================
   * Início
   * ========================================================= */
  // Virada do dia: recarrega (os checks do dia novo começam vazios)
  function checkDate() { if (Storage.today() !== state.date) { state.calMonth = null; state.loadDraft = {}; state.dia = null; reloadSoon(); } }
  setInterval(checkDate, 30000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkDate(); });

  (async () => {
    try {
      session = await Storage.getSession();
      await loadAll();
    } catch (err) {
      console.error(err);
      toast(`Não foi possível abrir o armazenamento local.\n${err.message}`, 'error', 8000);
    }
    let aba = 'hoje';
    try { aba = localStorage.getItem('aba') || 'hoje'; } catch (_) {}
    showTab(TITLES[aba] ? aba : 'hoje');
    if (!session) showLogin(false);
    else if (session.expired) showLogin(true);
    Storage.sync({ pull: true });
  })();

  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW:', err));
    });
  }
})();
