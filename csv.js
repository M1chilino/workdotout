'use strict';
/* Leitura de CSV de dieta/treino/suplementos. Não acessa dados: só converte texto em linhas. */

// Detecta a codificação dos bytes e devolve o texto:
// - BOM UTF-16 (Excel "Texto Unicode"): UTF-16 LE/BE;
// - BOM UTF-8 (Excel "CSV UTF-8"): removido antes de decodificar;
// - UTF-8 válido: UTF-8; com bytes inválidos (Excel "CSV" no Windows): Windows-1252.
function decodeBytes(buffer) {
  return decodeWithEncoding(buffer).text;
}

function decodeWithEncoding(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer
    : ArrayBuffer.isView(buffer) ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
    : new Uint8Array(buffer);
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'utf-16le' };
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'utf-16be' };
  const bom = bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF;
  const body = bom ? bytes.subarray(3) : bytes;
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body), encoding: bom ? 'utf-8-bom' : 'utf-8' };
  } catch (_) {
    return { text: new TextDecoder('windows-1252').decode(body), encoding: 'windows-1252' };
  }
}

// Detecta o separador pelo cabeçalho: ';' se houver mais ';' que ',', senão ','.
function detectSeparator(text) {
  const firstLine = text.split('\n').find(l => l.trim() !== '') || '';
  const semis = (firstLine.match(/;/g) || []).length;
  const commas = (firstLine.match(/,/g) || []).length;
  return semis > commas ? ';' : ',';
}

// Parser CSV com suporte a aspas. Retorna [{ fields, line }], sem linhas vazias.
function parseCSV(text, sep) {
  text = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const rows = [];
  let field = '', fields = [], inQuotes = false, line = 1, rowLine = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else {
        if (c === '\n') line++;
        field += c;
      }
    } else if (c === '"') inQuotes = true;
    else if (c === sep) { fields.push(field); field = ''; }
    else if (c === '\n') {
      fields.push(field);
      rows.push({ fields, line: rowLine });
      fields = []; field = ''; line++; rowLine = line;
    } else field += c;
  }
  if (field !== '' || fields.length) { fields.push(field); rows.push({ fields, line: rowLine }); }
  return rows.filter(r => r.fields.some(f => f.trim() !== ''));
}

function normalizeText(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
function normalizeHeader(h) { return normalizeText(h).trim().replace(/\s+/g, '_'); }

// Aceita "4.5", "4,5", "1.234,5", "1,234.5". Vazio -> null. Inválido -> NaN.
function parseNumber(raw) {
  let s = String(raw ?? '').trim().replace(/\s/g, '');
  if (s === '') return null;
  const lastDot = s.lastIndexOf('.'), lastComma = s.lastIndexOf(',');
  if (lastDot !== -1 && lastComma !== -1) {
    if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.');
    else s = s.replace(/,/g, '');
  } else if (lastComma !== -1) s = s.replace(',', '.');
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
  return Number(s);
}

// Coluna do CSV (português) -> campo interno (igual ao Supabase)
const SCHEMAS = {
  dieta: {
    cols: { refeicao: 'meal', opcao: 'opcao', opcao_nome: 'opcao_nome', alimento: 'food', quantidade_g: 'qty_g',
            kcal: 'kcal', proteina_g: 'protein_g', carbo_g: 'carb_g', gordura_g: 'fat_g', fibra_g: 'fiber_g' },
    text: ['refeicao', 'opcao', 'opcao_nome', 'alimento'],
    required: ['refeicao', 'alimento'],
    optional: ['opcao', 'opcao_nome'], // CSV antigo (sem opções) continua válido: opcao = '1'
    integer: [],
  },
  treino: {
    cols: { dia: 'day', exercicio: 'exercise', series: 'sets', repeticoes: 'reps',
            descanso_s: 'rest_s', observacao: 'notes' },
    text: ['dia', 'exercicio', 'repeticoes', 'observacao'],
    required: ['dia', 'exercicio', 'series'],
    optional: [],
    integer: ['series', 'descanso_s'],
  },
  suplementos: {
    cols: { suplemento: 'name', dose: 'dose', horario: 'time_of_day', observacao: 'notes' },
    text: ['suplemento', 'dose', 'horario', 'observacao'],
    required: ['suplemento'],
    optional: ['observacao'],
    integer: [],
  },
};

// "8", "8:00", "08:00", "8h", "8h30", "08H30", "8.30" -> "08:00"/"08:30". Vazio -> null. Inválido -> undefined.
function normalizeTime(raw) {
  const s = String(raw ?? '').trim();
  if (s === '') return null;
  const m = s.match(/^(\d{1,2})\s*(?:[:hH.]\s*(\d{2})?)?\s*(?:min)?$/);
  if (!m) return undefined;
  const h = Number(m[1]), min = m[2] === undefined ? 0 : Number(m[2]);
  if (h > 23 || min > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

// "2", "Opção 2", "opcao 2" -> "2"; vazio -> "1"
function normalizeOption(raw) {
  const s = String(raw ?? '').trim().replace(/^op[cç][aã]o\s*/i, '').trim();
  return s === '' ? '1' : s;
}

const MAX_ERRORS_SHOWN = 5;

// Texto CSV -> linhas validadas com campos internos. Lança Error com mensagem amigável.
function parsePlan(tipo, text) {
  const schema = SCHEMAS[tipo];
  const columns = Object.keys(schema.cols);
  const sep = detectSeparator(text.replace(/^﻿/, ''));
  const rows = parseCSV(text, sep);
  if (rows.length === 0) throw new Error('Arquivo vazio.');

  const header = rows[0].fields.map(normalizeHeader);
  const missing = columns.filter(c => !header.includes(c) && !schema.optional.includes(c));
  if (missing.length) {
    const opt = schema.optional.length ? `\n(${schema.optional.join(' e ')}: opcionais)` : '';
    throw new Error(`Colunas ausentes: ${missing.join(', ')}.\nEsperado: ${columns.join(sep)}${opt}`);
  }
  const idx = Object.fromEntries(columns.map(c => [c, header.indexOf(c)]));

  const items = [], errors = [];
  for (const { fields, line } of rows.slice(1)) {
    const errs = [];
    if (fields.length > header.length) {
      const hint = sep === ',' ? ' (decimal com vírgula exige separador ;)' : '';
      errs.push(`${fields.length} colunas, esperado ${header.length}${hint}`);
    } else {
      const item = {};
      for (const col of columns) {
        const key = schema.cols[col];
        const raw = (fields[idx[col]] ?? '').trim();
        if (schema.text.includes(col)) {
          item[key] = raw;
          if (schema.required.includes(col) && raw === '') errs.push(`"${col}" vazio`);
          continue;
        }
        const n = parseNumber(raw);
        if (Number.isNaN(n)) errs.push(`"${col}" não é número ("${raw}")`);
        else if (n === null && schema.required.includes(col)) errs.push(`"${col}" vazio`);
        else if (n !== null && n < 0) errs.push(`"${col}" negativo`);
        else if (n !== null && schema.integer.includes(col) && !Number.isInteger(n)) errs.push(`"${col}" deve ser inteiro`);
        // Dieta: vazio = 0 (quantidade vazia = null). Treino: vazio = null.
        item[key] = n === null ? (tipo === 'dieta' && col !== 'quantidade_g' ? 0 : null) : n;
      }
      if (tipo === 'dieta') {
        item.opcao = normalizeOption(item.opcao);
        item.opcao_nome = item.opcao_nome || null;
      }
      if (tipo === 'treino' && item.day) {
        item.day = item.day.toUpperCase();
        if (!['A', 'B', 'C', 'D'].includes(item.day)) errs.push(`dia "${item.day}" inválido (use A, B, C ou D)`);
      }
      if (tipo === 'treino' && item.sets === 0) errs.push('"series" deve ser maior que zero');
      if (tipo === 'suplementos') {
        const t = normalizeTime(item.time_of_day);
        if (t === undefined) errs.push(`horário "${item.time_of_day}" inválido (use HH:MM, ex.: 08:00)`);
        item.time_of_day = t ?? null;
        item.dose = item.dose || null;
        item.notes = item.notes || null;
      }
      if (!errs.length) items.push(item);
    }
    if (errs.length) errors.push(`Linha ${line}: ${errs.join('; ')}`);
  }
  if (errors.length) {
    const more = errors.length > MAX_ERRORS_SHOWN ? `\n… e mais ${errors.length - MAX_ERRORS_SHOWN} erro(s).` : '';
    throw new Error(errors.slice(0, MAX_ERRORS_SHOWN).join('\n') + more);
  }
  if (!items.length) throw new Error('Nenhuma linha de dados encontrada.');
  return items;
}

if (typeof module !== 'undefined') {
  module.exports = { parsePlan, normalizeTime, parseCSV, parseNumber, detectSeparator, decodeBytes, decodeWithEncoding, normalizeText };
}
