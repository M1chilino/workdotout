'use strict';
/*
 * storage.js — TODO o acesso a dados do WorkDotOut.
 *
 * Local-first: toda escrita vai primeiro para o IndexedDB e, na mesma transação,
 * entra numa fila (outbox). A fila é enviada ao Supabase em segundo plano quando há
 * rede e sessão. Depois de esvaziar a fila, o app baixa o estado do servidor
 * (pull) e substitui a cópia local — só se nada novo tiver entrado na fila.
 *
 * Campos locais = colunas do Supabase (user_id é preenchido pelo servidor).
 */
const Storage = (() => {
  const SUPABASE_URL = 'https://yjadgcsbyjsjkebyzmtl.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_YqgUORN7oXxYUXqqIM0KDg_ra_aEeU1'; // chave pública (RLS protege os dados)

  const DB_NAME = 'workdotout';
  const DB_VERSION = 4;
  const DI = 'diet_items', WI = 'workout_items', DL = 'diet_log', WS = 'workout_sets', WD = 'workout_days';
  const OC = 'diet_option_choice'; // opção escolhida por data + refeição (sem registro = '1')
  const SP = 'supplements', SL = 'supplement_log'; // log: linha existe = tomado no dia
  const KV = 'kv', OUTBOX = 'outbox';
  const DATA_TABLES = [DI, WI, DL, WS, WD, OC, SP, SL];
  const ALL_STORES = [...DATA_TABLES, KV, OUTBOX];

  // Colunas enviadas ao servidor, por tabela (todas as linhas de um lote precisam ter as mesmas chaves)
  const COLS = {
    diet_items: ['id', 'meal', 'opcao', 'opcao_nome', 'food', 'qty_g', 'kcal', 'protein_g', 'carb_g', 'fat_g', 'fiber_g', 'sort', 'updated_at'],
    workout_items: ['id', 'day', 'exercise', 'sets', 'reps', 'rest_s', 'notes', 'sort', 'updated_at'],
    diet_log: ['id', 'log_date', 'source', 'plan_item_id', 'meal', 'food', 'qty_g', 'kcal', 'protein_g', 'carb_g', 'fat_g', 'fiber_g', 'updated_at'],
    workout_sets: ['id', 'log_date', 'day', 'exercise', 'set_number', 'reps_done', 'load_kg', 'done', 'updated_at'],
    workout_days: ['id', 'log_date', 'day', 'finished_at', 'updated_at'],
    diet_option_choice: ['id', 'log_date', 'meal', 'opcao', 'updated_at'],
    supplements: ['id', 'name', 'dose', 'time_of_day', 'notes', 'sort', 'updated_at'],
    supplement_log: ['id', 'log_date', 'supplement_id', 'name', 'updated_at'],
    settings: ['weekly_goal', 'updated_at'],
  };
  const ON_CONFLICT = {
    diet_items: 'id',
    workout_items: 'id',
    diet_log: 'id',
    workout_sets: 'user_id,log_date,exercise,set_number',
    workout_days: 'user_id,log_date,day',
    diet_option_choice: 'user_id,log_date,meal',
    supplements: 'id',
    supplement_log: 'user_id,log_date,supplement_id',
    settings: 'user_id',
  };
  const DEFAULT_SETTINGS = { weekly_goal: 4 };
  const BATCH = 500;

  /* ---------------- utilidades ---------------- */
  const pad = n => String(n).padStart(2, '0');
  const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => isoDate(new Date());
  const nowIso = () => new Date().toISOString();
  const uuid = () => {
    if (self.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  };
  // Valor padrão de colunas NOT NULL que linhas antigas (anteriores às opções) não têm
  const COL_DEFAULTS = { diet_items: { opcao: '1' } };
  const pick = (table, row) => Object.fromEntries(COLS[table].map(c => {
    const v = row[c] === undefined ? null : row[c];
    const d = COL_DEFAULTS[table] && COL_DEFAULTS[table][c];
    return [c, v === null && d !== undefined ? d : v];
  }));
  const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

  const listeners = new Set();
  const emit = (type, detail) => listeners.forEach(f => { try { f(type, detail); } catch (e) { console.error(e); } });

  /* ---------------- IndexedDB ---------------- */
  let dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = e => {
        const db = req.result, tx = req.transaction;
        const mk = (name, opts, indexes = []) => {
          if (db.objectStoreNames.contains(name)) return;
          const s = db.createObjectStore(name, opts);
          indexes.forEach(([n, k]) => s.createIndex(n, k));
        };
        mk(DI, { keyPath: 'id' });
        mk(WI, { keyPath: 'id' });
        mk(DL, { keyPath: 'id' }, [['log_date', 'log_date']]);
        mk(WS, { keyPath: 'id' }, [['log_date', 'log_date'], ['k', ['log_date', 'exercise', 'set_number']]]);
        mk(WD, { keyPath: 'id' }, [['log_date', 'log_date']]);
        mk(OC, { keyPath: 'id' }, [['log_date', 'log_date'], ['k', ['log_date', 'meal']]]);
        mk(SP, { keyPath: 'id' });
        mk(SL, { keyPath: 'id' }, [['log_date', 'log_date'], ['k', ['log_date', 'supplement_id']]]);
        mk(KV, { keyPath: 'k' });
        mk(OUTBOX, { keyPath: 'seq', autoIncrement: true });

        // Migração da v1 (store "planos" com campos em português)
        if (e.oldVersion === 1 && db.objectStoreNames.contains('planos')) {
          tx.objectStore('planos').getAll().onsuccess = ev => {
            for (const p of ev.target.result || []) {
              const kind = p.tipo === 'dieta' ? 'diet' : 'workout';
              const table = kind === 'diet' ? DI : WI;
              const rows = (p.itens || []).map((i, n) => kind === 'diet'
                ? { id: uuid(), meal: i.refeicao, food: i.alimento, qty_g: i.quantidade_g, kcal: i.kcal || 0,
                    protein_g: i.proteina_g || 0, carb_g: i.carbo_g || 0, fat_g: i.gordura_g || 0, fiber_g: i.fibra_g || 0,
                    sort: n, updated_at: nowIso() }
                : { id: uuid(), day: i.dia, exercise: i.exercicio, sets: i.series ?? 3, reps: i.repeticoes ?? '',
                    rest_s: i.descanso_s ?? null, notes: i.observacao || null, sort: n, updated_at: nowIso() });
              rows.forEach(r => tx.objectStore(table).put(r));
              tx.objectStore(KV).put({ k: `meta_${kind}`, file: p.arquivo, imported_at: p.importadoEm });
              tx.objectStore(OUTBOX).add({ table, op: 'replace', rows: rows.map(r => pick(table, r)) });
            }
            db.deleteObjectStore('planos');
          };
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); location.reload(); };
        resolve(db);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('Feche outras abas do WorkDotOut e tente de novo.'));
    });
    return dbPromise;
  }

  // Executa fn(tx) numa transação; fn faz as requisições de forma síncrona e pode
  // devolver uma função que lê o resultado após o commit.
  async function run(stores, mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      let out;
      t.oncomplete = () => resolve(typeof out === 'function' ? out() : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('Transação abortada'));
      try { out = fn(t); } catch (err) { try { t.abort(); } catch (_) {} reject(err); }
    });
  }
  const result = req => () => req.result;
  const getAll = store => run([store], 'readonly', t => result(t.objectStore(store).getAll()));
  const kvGet = async k => (await run([KV], 'readonly', t => result(t.objectStore(KV).get(k)))) || null;
  const kvPut = obj => run([KV], 'readwrite', t => { t.objectStore(KV).put(obj); });
  const queue = (t, op) => t.objectStore(OUTBOX).add(op);
  const bySort = (a, b) => (a.sort ?? 0) - (b.sort ?? 0);

  /* ---------------- Planos ---------------- */
  // kind: 'diet' | 'workout' | 'supplements'
  const planTable = kind => ({ diet: DI, workout: WI, supplements: SP }[kind]);

  async function getPlan(kind) {
    return (await getAll(planTable(kind))).sort(bySort);
  }
  const getPlanMeta = kind => kvGet(`meta_${kind}`);

  // Substitui o plano inteiro (local + servidor). O histórico não é tocado.
  async function replacePlan(kind, items, meta) {
    const table = planTable(kind);
    const ts = nowIso();
    // id informado (ex.: suplemento reimportado com o mesmo nome) é mantido: os checks do dia continuam valendo
    const rows = items.map((r, i) => ({ ...r, id: r.id || uuid(), sort: i, updated_at: ts }));
    await run([table, KV, OUTBOX], 'readwrite', t => {
      const s = t.objectStore(table);
      s.clear();
      rows.forEach(r => s.put(r));
      t.objectStore(KV).put({ k: `meta_${kind}`, ...meta });
      // Operações pendentes antigas deste plano ficam obsoletas
      const ob = t.objectStore(OUTBOX);
      ob.openCursor().onsuccess = e => {
        const c = e.target.result;
        if (!c) { queue(t, { table, op: 'replace', rows: rows.map(r => pick(table, r)) }); return; }
        if (c.value.table === table) c.delete();
        c.continue();
      };
    });
    kick();
    return rows;
  }

  /* ---------------- Diário de dieta ---------------- */
  const getDietLog = date => run([DL], 'readonly', t => result(t.objectStore(DL).index('log_date').getAll(date)));
  const getDietLogRange = (from, to) =>
    run([DL], 'readonly', t => result(t.objectStore(DL).index('log_date').getAll(IDBKeyRange.bound(from, to))));

  async function addDietLog(entry) {
    const row = {
      id: uuid(), log_date: entry.log_date || today(), source: entry.source,
      plan_item_id: entry.plan_item_id || null, meal: entry.meal ?? null, food: entry.food,
      qty_g: entry.qty_g ?? null, kcal: entry.kcal || 0, protein_g: entry.protein_g || 0,
      carb_g: entry.carb_g || 0, fat_g: entry.fat_g || 0, fiber_g: entry.fiber_g || 0, updated_at: nowIso(),
    };
    await run([DL, OUTBOX], 'readwrite', t => {
      t.objectStore(DL).put(row);
      queue(t, { table: DL, op: 'upsert', rows: [pick(DL, row)] });
    });
    kick();
    return row;
  }

  async function removeDietLog(row) {
    // Item do plano: apaga pela chave natural (data + item) para cobrir o mesmo check feito em outro aparelho
    const filter = row.source === 'plan' && row.plan_item_id
      ? `log_date=eq.${row.log_date}&plan_item_id=eq.${row.plan_item_id}`
      : `id=eq.${row.id}`;
    await run([DL, OUTBOX], 'readwrite', t => {
      t.objectStore(DL).delete(row.id);
      queue(t, { table: DL, op: 'delete', filter });
    });
    kick();
  }

  /* ---------------- Treino ---------------- */
  const getSets = date => run([WS], 'readonly', t => result(t.objectStore(WS).index('log_date').getAll(date)));
  const getAllSets = () => getAll(WS);
  const getSetsRange = (from, to) =>
    run([WS], 'readonly', t => result(t.objectStore(WS).index('log_date').getAll(IDBKeyRange.bound(from, to))));

  // Grava uma ou mais séries (único por data+exercício+série).
  async function saveSets(list) {
    const ts = nowIso();
    const saved = [];
    await run([WS, OUTBOX], 'readwrite', t => {
      const s = t.objectStore(WS);
      for (const input of list) {
        s.index('k').get([input.log_date, input.exercise, input.set_number]).onsuccess = e => {
          const prev = e.target.result;
          const row = { ...prev, ...input, id: prev ? prev.id : uuid(), updated_at: ts };
          s.put(row);
          saved.push(row);
          if (saved.length === list.length) queue(t, { table: WS, op: 'upsert', rows: saved.map(r => pick(WS, r)) });
        };
      }
    });
    kick();
    return saved;
  }

  const getWorkoutDays = () => getAll(WD);

  async function markDayTrained(date, day) {
    const ts = nowIso();
    let created = null;
    await run([WD, OUTBOX], 'readwrite', t => {
      const s = t.objectStore(WD);
      s.index('log_date').getAll(date).onsuccess = e => {
        if (e.target.result.some(r => r.day === day)) return;
        created = { id: uuid(), log_date: date, day, finished_at: ts, updated_at: ts };
        s.put(created);
        queue(t, { table: WD, op: 'upsert', rows: [pick(WD, created)] });
      };
    });
    kick();
    return created;
  }

  async function unmarkDay(date, day) {
    await run([WD, OUTBOX], 'readwrite', t => {
      const s = t.objectStore(WD);
      s.index('log_date').getAll(date).onsuccess = e => {
        e.target.result.filter(r => r.day === day).forEach(r => s.delete(r.id));
        queue(t, { table: WD, op: 'delete', filter: `log_date=eq.${date}&day=eq.${day}` });
      };
    });
    kick();
  }

  /* ---------------- Opções por refeição ---------------- */
  const getOptionChoices = (from, to) =>
    run([OC], 'readonly', t => result(t.objectStore(OC).index('log_date').getAll(IDBKeyRange.bound(from, to))));

  // Grava a opção da refeição no dia. Na mesma transação desfaz os checks informados
  // (itens do plano dessa refeição), para o total nunca misturar duas opções.
  async function setOptionChoice(date, meal, opcao, undoChecks = []) {
    const ts = nowIso();
    let saved = null;
    await run([OC, DL, OUTBOX], 'readwrite', t => {
      for (const row of undoChecks) {
        t.objectStore(DL).delete(row.id);
        queue(t, { table: DL, op: 'delete', filter: row.plan_item_id
          ? `log_date=eq.${row.log_date}&plan_item_id=eq.${row.plan_item_id}` : `id=eq.${row.id}` });
      }
      const s = t.objectStore(OC);
      s.index('k').get([date, meal]).onsuccess = e => {
        const prev = e.target.result;
        saved = { id: prev ? prev.id : uuid(), log_date: date, meal, opcao: String(opcao), updated_at: ts };
        s.put(saved);
        queue(t, { table: OC, op: 'upsert', rows: [pick(OC, saved)] });
      };
    });
    kick();
    return saved;
  }

  /* ---------------- Suplementos ---------------- */
  const getSupplementLog = (from, to = from) =>
    run([SL], 'readonly', t => result(t.objectStore(SL).index('log_date').getAll(IDBKeyRange.bound(from, to))));

  // Marca/desmarca "tomei" (único por data + suplemento). Desmarcar apaga a linha.
  async function setSupplementTaken(date, supplement, taken) {
    let saved = null;
    await run([SL, OUTBOX], 'readwrite', t => {
      const s = t.objectStore(SL);
      s.index('k').getAll([date, supplement.id]).onsuccess = e => {
        const prev = e.target.result;
        if (taken) {
          saved = { id: prev[0] ? prev[0].id : uuid(), log_date: date, supplement_id: supplement.id,
                    name: supplement.name, updated_at: nowIso() };
          s.put(saved);
          queue(t, { table: SL, op: 'upsert', rows: [pick(SL, saved)] });
        } else {
          prev.forEach(r => s.delete(r.id));
          queue(t, { table: SL, op: 'delete', filter: `log_date=eq.${date}&supplement_id=eq.${supplement.id}` });
        }
      };
    });
    kick();
    return saved;
  }

  /* ---------------- Configurações ---------------- */
  async function getSettings() {
    const s = await kvGet('settings');
    return { ...DEFAULT_SETTINGS, ...(s || {}) };
  }

  async function setWeeklyGoal(n) {
    const row = { weekly_goal: n, updated_at: nowIso() };
    await run([KV, OUTBOX], 'readwrite', t => {
      t.objectStore(KV).put({ k: 'settings', ...row });
      const ob = t.objectStore(OUTBOX);
      ob.openCursor().onsuccess = e => {
        const c = e.target.result;
        if (!c) { queue(t, { table: 'settings', op: 'upsert', rows: [pick('settings', row)] }); return; }
        if (c.value.table === 'settings') c.delete();
        c.continue();
      };
    });
    kick();
  }

  /* ---------------- Backup ---------------- */
  async function derivedId(ns, id) {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${ns}:${id}`))).slice(0, 16);
    hash[6] = (hash[6] & 0x0f) | 0x40; hash[8] = (hash[8] & 0x3f) | 0x80;
    const h = [...hash].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  async function exportBackup() {
    const [diet_items, workout_items, diet_log, workout_sets, workout_days, diet_option_choice, settings, meta_diet, meta_workout,
      supplements, supplement_log, meta_supplements] =
      await Promise.all([getAll(DI), getAll(WI), getAll(DL), getAll(WS), getAll(WD), getAll(OC), getSettings(),
        getPlanMeta('diet'), getPlanMeta('workout'), getAll(SP), getAll(SL), getPlanMeta('supplements')]);
    const strip = m => (m ? { file: m.file, imported_at: m.imported_at } : null);
    const owner = await kvGet('owner');
    return {
      app: 'WorkDotOut', version: 1, exported_at: nowIso(), user_id: owner ? owner.user_id : null,
      settings: { weekly_goal: settings.weekly_goal },
      plan_meta: { diet: strip(meta_diet), workout: strip(meta_workout), supplements: strip(meta_supplements) },
      diet_items: diet_items.sort(bySort), workout_items: workout_items.sort(bySort),
      diet_log, workout_sets, workout_days, diet_option_choice,
      supplements: supplements.sort(bySort), supplement_log,
    };
  }

  // Restaura: planos e meta semanal são substituídos; o histórico é mesclado (por id).
  async function importBackup(data) {
    if (!data || data.app !== 'WorkDotOut' || !Array.isArray(data.diet_log)) {
      throw new Error('Arquivo não é um backup do WorkDotOut.');
    }
    const clean = (table, rows) => (Array.isArray(rows) ? rows : [])
      .filter(r => r && typeof r === 'object')
      .map(r => ({ ...pick(table, r), id: r.id || uuid(), updated_at: r.updated_at || nowIso() }));
    const di = clean(DI, data.diet_items), wi = clean(WI, data.workout_items);
    const dl = clean(DL, data.diet_log), ws = clean(WS, data.workout_sets), wd = clean(WD, data.workout_days);
    const oc = clean(OC, data.diet_option_choice); // ausente em backups antigos
    // Suplementos: ausentes em backups antigos -> os atuais são mantidos
    const hasSupp = Array.isArray(data.supplements);
    const sp = clean(SP, data.supplements), sl = clean(SL, data.supplement_log);

    // Backup de outra conta: os ids (chave primária global no servidor) já pertencem a ela.
    // Gera ids novos e determinísticos (conta + id original): reimportar não duplica.
    const owner = await kvGet('owner');
    if (owner && data.user_id && data.user_id !== owner.user_id) {
      const map = new Map();
      const all = [...di, ...wi, ...dl, ...ws, ...wd, ...oc, ...sp, ...sl];
      for (const r of all) map.set(r.id, await derivedId(owner.user_id, r.id));
      for (const r of all) r.id = map.get(r.id);
      for (const r of dl) if (r.plan_item_id && map.has(r.plan_item_id)) r.plan_item_id = map.get(r.plan_item_id);
      for (const r of sl) r.supplement_id = map.get(r.supplement_id) || await derivedId(owner.user_id, r.supplement_id);
    }
    if (dl.some(r => !r.log_date || !r.food) || ws.some(r => !r.log_date || !r.exercise) || wd.some(r => !r.log_date)
        || oc.some(r => !r.log_date || !r.meal || !r.opcao)
        || sp.some(r => !r.name) || sl.some(r => !r.log_date || !r.supplement_id || !r.name)) {
      throw new Error('Backup com registros incompletos.');
    }

    // Linhas locais que colidem com a chave natural de outra linha do backup são trocadas
    const [localWS, localWD, localOC, localSL] = await Promise.all([getAll(WS), getAll(WD), getAll(OC), getAll(SL)]);
    const slKey = r => `${r.log_date}|${r.supplement_id}`;
    const slKeys = new Set(sl.map(slKey));
    const wsKey = r => `${r.log_date}|${r.exercise}|${r.set_number}`;
    const wdKey = r => `${r.log_date}|${r.day}`;
    const ocKey = r => `${r.log_date}|${r.meal}`;
    const wsKeys = new Set(ws.map(wsKey)), wdKeys = new Set(wd.map(wdKey)), ocKeys = new Set(oc.map(ocKey));

    await run(ALL_STORES, 'readwrite', t => {
      const os = n => t.objectStore(n);
      os(DI).clear(); di.forEach(r => os(DI).put(r));
      os(WI).clear(); wi.forEach(r => os(WI).put(r));
      localWS.filter(r => wsKeys.has(wsKey(r))).forEach(r => os(WS).delete(r.id));
      localWD.filter(r => wdKeys.has(wdKey(r))).forEach(r => os(WD).delete(r.id));
      localOC.filter(r => ocKeys.has(ocKey(r))).forEach(r => os(OC).delete(r.id));
      localSL.filter(r => slKeys.has(slKey(r))).forEach(r => os(SL).delete(r.id));
      if (hasSupp) { os(SP).clear(); sp.forEach(r => os(SP).put(r)); }
      sl.forEach(r => os(SL).put(r));
      oc.forEach(r => os(OC).put(r));
      dl.forEach(r => os(DL).put(r));
      ws.forEach(r => os(WS).put(r));
      wd.forEach(r => os(WD).put(r));
      const goal = parseInt(data.settings && data.settings.weekly_goal, 10);
      const meta = data.plan_meta || {};
      if (meta.diet) os(KV).put({ k: 'meta_diet', ...meta.diet });
      if (meta.workout) os(KV).put({ k: 'meta_workout', ...meta.workout });
      if (hasSupp && meta.supplements) os(KV).put({ k: 'meta_supplements', ...meta.supplements });

      // Remove pendências obsoletas de planos/settings e enfileira a restauração
      os(OUTBOX).openCursor().onsuccess = e => {
        const c = e.target.result;
        if (c) {
          if ([DI, WI, 'settings', ...(hasSupp ? [SP] : [])].includes(c.value.table)) c.delete();
          c.continue();
          return;
        }
        queue(t, { table: DI, op: 'replace', rows: di });
        queue(t, { table: WI, op: 'replace', rows: wi });
        chunks(dl, BATCH).forEach(rows => queue(t, { table: DL, op: 'upsert', rows }));
        chunks(ws, BATCH).forEach(rows => queue(t, { table: WS, op: 'upsert', rows }));
        chunks(wd, BATCH).forEach(rows => queue(t, { table: WD, op: 'upsert', rows }));
        chunks(oc, BATCH).forEach(rows => queue(t, { table: OC, op: 'upsert', rows }));
        if (hasSupp) queue(t, { table: SP, op: 'replace', rows: sp });
        chunks(sl, BATCH).forEach(rows => queue(t, { table: SL, op: 'upsert', rows }));
        if (goal > 0) {
          const s = { weekly_goal: goal, updated_at: nowIso() };
          os(KV).put({ k: 'settings', ...s });
          queue(t, { table: 'settings', op: 'upsert', rows: [s] });
        }
      };
    });
    kick();
    return { diet_items: di.length, workout_items: wi.length, diet_log: dl.length, workout_sets: ws.length, workout_days: wd.length, diet_option_choice: oc.length, supplements: sp.length, supplement_log: sl.length };
  }

  /* ---------------- Autenticação (Supabase GoTrue via REST) ---------------- */
  class AuthError extends Error {}
  class NetError extends Error {}

  async function getSession() { return kvGet('session'); }

  async function authRequest(grant, body) {
    let res;
    try {
      res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (_) { throw new NetError('Sem conexão com o servidor.'); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = json.error_code === 'invalid_credentials' || json.error === 'invalid_grant'
        ? 'E-mail ou senha incorretos.'
        : (json.msg || json.error_description || json.message || `Erro ${res.status}`);
      throw res.status >= 500 ? new NetError(msg) : new AuthError(msg);
    }
    return {
      k: 'session',
      access_token: json.access_token,
      refresh_token: json.refresh_token,
      expires_at: json.expires_at || Math.floor(Date.now() / 1000) + (json.expires_in || 3600),
      user: { id: json.user && json.user.id, email: json.user && json.user.email },
    };
  }

  async function login(email, password) {
    const session = await authRequest('password', { email: email.trim(), password });
    const owner = await kvGet('owner');
    if (owner && owner.user_id !== session.user.id) await wipeLocal(); // outro usuário: não mistura dados
    await run([KV], 'readwrite', t => {
      t.objectStore(KV).put(session);
      t.objectStore(KV).put({ k: 'owner', user_id: session.user.id });
    });
    emit('auth', session);
    await sync({ pull: true });
    return session;
  }

  async function logout() {
    const s = await getSession();
    if (s && navigator.onLine) {
      fetch(`${SUPABASE_URL}/auth/v1/logout`, {
        method: 'POST', headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${s.access_token}` },
      }).catch(() => {});
    }
    await wipeLocal();
    emit('auth', null);
    emit('data');
  }

  async function wipeLocal() {
    clearPartnerCache();
    await run(ALL_STORES, 'readwrite', t => { ALL_STORES.forEach(n => t.objectStore(n).clear()); });
  }

  let refreshing = null; // uma renovação por vez (o refresh token é rotativo)
  function refreshSession() {
    if (!refreshing) {
      refreshing = (async () => {
        const s = await getSession();
        if (!s) throw new AuthError('Sem sessão.');
        try {
          const ns = await authRequest('refresh_token', { refresh_token: s.refresh_token });
          await kvPut(ns);
          return ns;
        } catch (err) {
          if (err instanceof AuthError) {
            await kvPut({ ...s, expired: true });
            emit('auth', { ...s, expired: true });
          }
          throw err;
        }
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function api(path, opts = {}, retried = false) {
    let s = await getSession();
    if (!s || s.expired) throw new AuthError('Sessão expirada.');
    if (s.expires_at * 1000 - 60000 < Date.now()) s = await refreshSession();
    let res;
    try {
      res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        ...opts,
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${s.access_token}`,
                   'Content-Type': 'application/json', ...(opts.headers || {}) },
      });
    } catch (_) { throw new NetError('Sem conexão.'); }
    if (res.status === 401 && !retried) { await refreshSession(); return api(path, opts, true); }
    if (res.status === 401) throw new AuthError('Sessão expirada.');
    return res;
  }

  /* ---------------- Perfil (nome de exibição) ---------------- */
  const getProfile = () => kvGet('profile');

  // Lê o display_name da conta e guarda no KV (fica disponível offline).
  async function refreshProfile() {
    const s = await getSession();
    if (!s || !s.user || !s.user.id) return null;
    const res = await api(`profiles?select=display_name&user_id=eq.${encodeURIComponent(s.user.id)}`);
    if (!res.ok) throw new NetError(await errText(res));
    const [row] = await res.json();
    const name = row && typeof row.display_name === 'string' ? row.display_name.trim() : '';
    const owner = await kvGet('owner');
    if (!owner || owner.user_id !== s.user.id) return null; // conta trocou durante a requisição
    const prev = await getProfile();
    const profile = { k: 'profile', display_name: name || null };
    await kvPut(profile);
    if (!prev || prev.display_name !== profile.display_name) emit('profile', profile);
    return profile;
  }

  /* ---------------- Parceiro (somente leitura) ----------------
   * Os dados do parceiro NUNCA entram no IndexedDB nem nas tabelas do usuário:
   * o último resultado fica só no localStorage, ligado à conta, e é apagado ao sair. */
  const PARTNER_KEY = 'wdo_partner_diet';

  function clearPartnerCache() {
    try { localStorage.removeItem(PARTNER_KEY); } catch (_) {}
  }

  async function getPartnerCached() {
    let c = null;
    try { c = JSON.parse(localStorage.getItem(PARTNER_KEY) || 'null'); } catch (_) {}
    const owner = await kvGet('owner');
    if (!c || !owner || c.owner !== owner.user_id || !Array.isArray(c.items)) return null;
    return c;
  }

  async function fetchPartnerDiet() {
    const s = await getSession();
    if (!s || !s.user || !s.user.id) throw new AuthError('Sem sessão.');
    if (!navigator.onLine) throw new NetError('Sem conexão.');
    const [pr, dr] = await Promise.all([
      api(`profiles?select=display_name&user_id=neq.${encodeURIComponent(s.user.id)}&limit=1`),
      api('rpc/get_partner_diet', { method: 'POST', body: '{}' }),
    ]);
    if (!pr.ok) throw new Error(await errText(pr));
    if (!dr.ok) throw new Error(await errText(dr));
    const [profile] = await pr.json();
    const rows = await dr.json();
    const list = Array.isArray(rows) ? rows : [];
    // Só os campos exibidos: nada de kcal/macros, mesmo que o servidor mande
    const items = list
      .map(r => ({ meal: r.meal ?? null, opcao: r.opcao == null || r.opcao === '' ? '1' : String(r.opcao),
        opcao_nome: r.opcao_nome || null, food: r.food ?? '', qty_g: r.qty_g ?? null, sort: r.sort ?? 0 }))
      .sort(bySort);
    const name = (profile && profile.display_name && String(profile.display_name).trim())
      || (list[0] && list[0].partner_name && String(list[0].partner_name).trim()) || null;
    const data = { owner: s.user.id, name, linked: !!(profile || list.length), items, fetched_at: Date.now() };
    const owner = await kvGet('owner');
    if (owner && owner.user_id === s.user.id) {
      try { localStorage.setItem(PARTNER_KEY, JSON.stringify(data)); } catch (_) {}
    }
    return data;
  }

  /* ---------------- Sincronização ---------------- */
  const status ={ state: 'idle', pending: 0, lastSync: null, error: null, rejected: 0 };
  const rejectOp = (...args) => { console.warn('Sync: recusado pelo servidor', ...args); status.rejected++; };
  const setStatus = patch => { Object.assign(status, patch); emit('status', { ...status }); };
  const pendingCount = () => run([OUTBOX], 'readonly', t => result(t.objectStore(OUTBOX).count()));
  const errText = async res => { const j = await res.json().catch(() => ({})); return `${res.status} ${j.message || j.code || ''}`.trim(); };

  async function postRows(table, rows) {
    const res = await api(`${table}?on_conflict=${ON_CONFLICT[table]}`, {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify(rows.map(r => pick(table, r))),
    });
    return res;
  }

  // Executa uma operação da fila. true = concluída (ou descartável); lança em erro temporário.
  async function execOp(op) {
    const transient = res => res.status >= 500 || res.status === 408 || res.status === 429;
    if (op.op === 'delete') {
      const res = await api(`${op.table}?${op.filter}`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      if (transient(res)) throw new NetError(await errText(res));
      if (!res.ok) rejectOp(op.table, await errText(res));
      return;
    }
    if (op.op === 'replace') {
      const del = await api(`${op.table}?id=not.is.null`, { method: 'DELETE', headers: { Prefer: 'return=minimal' } });
      if (!del.ok) {
        if (transient(del)) throw new NetError(await errText(del));
        rejectOp(op.table, await errText(del));
        return;
      }
      for (const part of chunks(op.rows, BATCH)) {
        const res = await postRows(op.table, part);
        if (transient(res)) throw new NetError(await errText(res));
        if (!res.ok) rejectOp(op.table, await errText(res));
      }
      return;
    }
    if (op.op === 'upsert') {
      const res = await postRows(op.table, op.rows);
      if (res.ok) return;
      if (transient(res)) throw new NetError(await errText(res));
      if (res.status === 409 && op.rows.length > 1) {
        // Algum registro já existe com outra chave (ex.: check feito em outro aparelho): envia um a um
        for (const row of op.rows) {
          const r = await postRows(op.table, [row]);
          if (transient(r)) throw new NetError(await errText(r));
        }
        return;
      }
      if (res.status !== 409) rejectOp(op.table, await errText(res));
    }
  }

  async function flush() {
    for (;;) {
      const op = await run([OUTBOX], 'readonly', t => {
        const r = t.objectStore(OUTBOX).openCursor();
        return () => (r.result ? r.result.value : null);
      });
      if (!op) return;
      await execOp(op);
      await run([OUTBOX], 'readwrite', t => { t.objectStore(OUTBOX).delete(op.seq); });
      setStatus({ pending: await pendingCount() });
    }
  }

  async function fetchAll(table) {
    const rows = [];
    for (let offset = 0; ; offset += 1000) {
      const res = await api(`${table}?select=*&order=id&limit=1000&offset=${offset}`);
      if (!res.ok) throw new NetError(await errText(res));
      const page = await res.json();
      rows.push(...page);
      if (page.length < 1000) return rows;
    }
  }

  async function pull() {
    const tables = {};
    for (const t of DATA_TABLES) {
      tables[t] = (await fetchAll(t)).map(r => { const { user_id, ...rest } = r; return rest; });
    }
    const settingsRes = await api('settings?select=weekly_goal,updated_at');
    if (!settingsRes.ok) throw new NetError(await errText(settingsRes));
    const [serverSettings] = await settingsRes.json();

    // Aplica só se nada novo entrou na fila durante o download
    const applied = await run(ALL_STORES, 'readwrite', t => {
      let ok = false;
      t.objectStore(OUTBOX).count().onsuccess = e => {
        if (e.target.result > 0) return;
        ok = true;
        for (const name of DATA_TABLES) {
          const s = t.objectStore(name);
          s.clear();
          tables[name].forEach(r => s.put(r));
        }
        const kv = t.objectStore(KV);
        if (serverSettings) kv.put({ k: 'settings', ...serverSettings });
        // Plano veio da nuvem e não há metadados locais (ex.: aparelho novo)
        for (const [kind, table] of [['diet', DI], ['workout', WI], ['supplements', SP]]) {
          kv.get(`meta_${kind}`).onsuccess = ev => {
            const rows = tables[table];
            if (!rows.length) { kv.delete(`meta_${kind}`); return; }
            if (!ev.target.result) {
              const latest = rows.map(r => r.updated_at).sort().pop();
              kv.put({ k: `meta_${kind}`, file: 'sincronizado da nuvem', imported_at: Date.parse(latest) || Date.now() });
            }
          };
        }
      };
      return () => ok;
    });
    if (applied) emit('data');
    return applied;
  }

  let syncPromise = null, again = null, lastPull = 0;
  function sync({ pull: wantPull = false } = {}) {
    if (syncPromise) { again = { pull: wantPull || (again && again.pull) }; return syncPromise; }
    syncPromise = (async () => {
      setStatus({ pending: await pendingCount() });
      const s = await getSession();
      if (!s) { setStatus({ state: 'signed-out' }); return; }
      if (s.expired) { setStatus({ state: 'expired' }); return; }
      if (!navigator.onLine) { setStatus({ state: 'offline' }); return; }
      setStatus({ state: 'syncing', error: null });
      try {
        await flush();
        if (wantPull) {
          // Perfil é opcional: uma falha aqui não interrompe a sincronização
          await refreshProfile().catch(err => console.warn('Perfil:', err));
          await pull();
          lastPull = Date.now();
        }
        setStatus({ state: 'ok', lastSync: Date.now(), pending: await pendingCount() });
      } catch (err) {
        console.warn('Sync:', err);
        const state = err instanceof AuthError ? 'expired' : (navigator.onLine ? 'error' : 'offline');
        setStatus({ state, error: err.message, pending: await pendingCount() });
      }
    })().finally(() => {
      syncPromise = null;
      if (again) { const a = again; again = null; sync(a); }
    });
    return syncPromise;
  }

  let kickTimer = null;
  function kick() {
    clearTimeout(kickTimer);
    kickTimer = setTimeout(() => sync(), 400);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => sync({ pull: true }));
    window.addEventListener('offline', () => setStatus({ state: 'offline' }));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') sync({ pull: Date.now() - lastPull > 60000 });
    });
  }

  return {
    today, isoDate, uuid,
    on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    // planos
    getPlan, getPlanMeta, replacePlan,
    // dieta
    getDietLog, getDietLogRange, addDietLog, removeDietLog, getOptionChoices, setOptionChoice,
    // suplementos (plano via getPlan/replacePlan('supplements'))
    getSupplementLog, setSupplementTaken,
    // treino
    getSets, getAllSets, getSetsRange, saveSets, getWorkoutDays, markDayTrained, unmarkDay,
    // config / backup
    getSettings, setWeeklyGoal, exportBackup, importBackup,
    // conta / sync
    getSession, login, logout, sync, getStatus: () => ({ ...status }), pendingCount,
    // perfil / parceiro
    getProfile, getPartnerCached, fetchPartnerDiet,
    isNetError: err => err instanceof NetError, isAuthError: err => err instanceof AuthError,
  };
})();
