import { showToast } from './toast.js';
import { getSession, isAdmin } from './auth.js';
import { escHtml as esc } from './sanitize.js';
import { cargarApariencia, guardarApariencia } from './apariencia.js';

// ── simbologia.js ────────────────────────────────────────────────────────────
// Motor de estilos y filtros para los puntos de encuesta Survey123.
//
//  • Colorea los puntos 2D (MapLibre) y las balizas 3D (Three.js) por atributo.
//  • Presets listos: Completitud, conservación, materiales, uso, año, multimedia.
//  • Permite pintar cada categoría, elegir rampas y guardar los colores por usuario.
//  • Filtros rápidos + consultas combinadas. Los filtros NO borran datos:
//    solo cambian state.geojsonData (la copia visible); el GeoJSON original
//    permanece intacto en state.cachedFichasGeoJSON.
//  • Persistencia en localStorage por usuario. No toca el backend.

const STORAGE_PREFIX = 'bim_survey_style_v1::';
const DEFAULT_RAMP = ['#fef3c7', '#f59e0b', '#b45309', '#7c2d12'];
const PALETTE = [
  '#2563eb', '#dc2626', '#059669', '#d97706', '#7c3aed', '#0891b2',
  '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#9333ea',
  '#b45309', '#475569', '#be123c', '#0369a1', '#a16207', '#6d28d9'
];
const SIN_DATO = 'Sin dato';

// ── Campos calculados ────────────────────────────────────────────────────────
export function getCompleteness(props) {
  const p = props || {};
  const hasFoto = !!(Array.isArray(p.fotos) && p.fotos.length) || !!p.fotoFachada || !!p.fotoUrl;
  const hasAudio = !!p.audioHistoriaUrl || !!(Array.isArray(p.audios) && p.audios.length);
  const hasPdf = !!(Array.isArray(p.pdfs) && p.pdfs.length) || !!p.pdfUrl || !!p.planosUrl;
  const hasFicha = !!(p.entrevistado || p.apellidosFamilia || p.historiaTexto || p.nombre);
  if (hasFoto && hasAudio && hasPdf && hasFicha) return 'completo';
  if (hasFoto && hasFicha) return 'parcial';
  return 'vacio';
}

export function getCobertura(props) {
  const p = props || {};
  const hasFoto = !!(Array.isArray(p.fotos) && p.fotos.length) || !!p.fotoFachada || !!p.fotoUrl;
  const hasAudio = !!p.audioHistoriaUrl || !!(Array.isArray(p.audios) && p.audios.length);
  const hasPdf = !!(Array.isArray(p.pdfs) && p.pdfs.length) || !!p.pdfUrl || !!p.planosUrl;
  const hasFicha = !!(p.entrevistado || p.apellidosFamilia || p.historiaTexto || p.nombre);
  if (hasFoto && hasAudio && hasPdf && hasFicha) return 'Completa';
  if (hasFoto && hasFicha) return 'Con foto';
  if (hasFicha) return 'Solo ficha';
  return 'Sin datos';
}

export const COMPLETENESS_CATEGORIES = [
  { key: 'completo', label: 'Completo', color: '#10b981' },
  { key: 'parcial', label: 'Parcial', color: '#f59e0b' },
  { key: 'vacio', label: 'Sin datos', color: '#ef4444' }
];

const COBERTURA_CATEGORIES = [
  { key: 'Completa', label: 'Completa (foto + audio + PDF)', color: '#10b981' },
  { key: 'Con foto', label: 'Con foto y ficha', color: '#f59e0b' },
  { key: 'Solo ficha', label: 'Solo ficha', color: '#3b82f6' },
  { key: 'Sin datos', label: 'Sin datos', color: '#ef4444' }
];

// Campos sugeridos. Los atributos extra del GeoJSON se descubren solos.
const CURATED_FIELDS = [
  {
    key: 'completeness', label: 'Completitud', group: 'Calculados', kind: 'categorical',
    computed: true, fixed: COMPLETENESS_CATEGORIES,
    colors: { completo: '#10b981', parcial: '#f59e0b', vacio: '#ef4444' }
  },
  {
    key: '_cobertura', label: 'Cobertura multimedia', group: 'Calculados', kind: 'categorical',
    computed: true, fixed: COBERTURA_CATEGORIES,
    colors: { Completa: '#10b981', 'Con foto': '#f59e0b', 'Solo ficha': '#3b82f6', 'Sin datos': '#ef4444' }
  },
  {
    key: 'estadoConservacion', label: 'Estado de conservación', group: 'Encuesta', kind: 'categorical',
    colors: { Bueno: '#10b981', Regular: '#f59e0b', Malo: '#ef4444', 'Sin dato': '#94a3b8' }
  },
  {
    key: 'materialMuros', label: 'Material de muros', group: 'Encuesta', kind: 'categorical',
    colors: {
      Adobe: '#b45309', Ladrillo: '#dc2626', Piedra: '#64748b', Concreto: '#94a3b8',
      Quincha: '#ca8a04', Madera: '#92400e', 'Sin dato': '#94a3b8'
    }
  },
  {
    key: 'materialTecho', label: 'Material de techo', group: 'Encuesta', kind: 'categorical',
    colors: {
      'Teja artesanal': '#b45309', 'Teja de arcilla': '#c2410c', Calamina: '#64748b',
      Concreto: '#94a3b8', Paja: '#a16207', 'Sin dato': '#94a3b8'
    }
  },
  {
    key: 'usoActual', label: 'Uso actual', group: 'Encuesta', kind: 'categorical',
    colors: {
      Vivienda: '#2563eb', Comercio: '#db2777', Mixto: '#7c3aed',
      Equipamiento: '#0891b2', 'Sin dato': '#94a3b8'
    }
  },
  {
    key: 'alturaEdificacion', label: 'Altura de edificación', group: 'Encuesta', kind: 'categorical',
    colors: { '1 piso': '#93c5fd', '2 pisos': '#3b82f6', '3 pisos': '#1d4ed8', '4 pisos': '#1e3a8a', 'Sin dato': '#94a3b8' }
  },
  {
    key: 'anioConstruccion', label: 'Año de construcción', group: 'Encuesta', kind: 'numeric',
    ramp: DEFAULT_RAMP, classes: 5
  },
  {
    key: 'sectorComunidad', label: 'Sector / comunidad', group: 'Encuesta', kind: 'categorical'
  },
  {
    key: 'tienePatio', label: 'Tiene patio', group: 'Encuesta', kind: 'categorical',
    colors: { 'Sí': '#10b981', 'No': '#ef4444', 'Sin dato': '#94a3b8' }
  },
  {
    key: 'avisoPublicitario', label: 'Aviso publicitario', group: 'Encuesta', kind: 'categorical',
    colors: { 'Sí': '#f59e0b', 'No': '#10b981', 'Sin dato': '#94a3b8' }
  }
];

const FIELD_LABELS = {
  entrevistado: 'Entrevistado', apellidosFamilia: 'Apellidos de familia',
  nombreFamiliaVisible: 'Nombre de familia visible', dni: 'DNI', estudiante: 'Encuestador',
  fechaRecojo: 'Fecha de recojo', codigoRegistro: 'Código de registro',
  idModelo: 'Modelo IFC', anioRegistro: 'Año de registro', materialPuertas: 'Material de puertas',
  materialVentanas: 'Material de ventanas', acabadoFachada: 'Acabado de fachada',
  colorMuros: 'Color de muros', colorPuertas: 'Color de puertas', colorVentanas: 'Color de ventanas',
  danosVisibles: 'Daños visibles', elementosValor: 'Elementos de valor',
  relacionCalle: 'Relación con la calle', antiguedad: 'Antigüedad', tuvoCambios: 'Tuvo cambios'
};

const TEXT_STOPWORDS = new Set([
  'codigoRegistro', 'entrevistado', 'apellidosFamilia', 'nombreFamiliaVisible', 'dni',
  'estudiante', 'fechaRecojo', 'historiaTexto', 'observacionesAdicionales',
  'observacionesDanos', 'cambiosDetalle', 'historiaFutura', 'nombre', 'descripcion'
]);

const EXCLUDED_ATTRS = new Set([
  'fotos', 'videos', 'audios', 'pdfs', 'geometry', '_lng', '_lat', '_stylecat',
  '_stylecolor', '_stylelabel', '_stylefield', '_stylecolorsoft', '_stylecolorstroke',
  'completeness', '_cobertura', 'actualizadoen', 'vinculoaactualizado'
]);

// ── Estado del módulo ────────────────────────────────────────────────────────
let stateRef = null;
let currentStyle = null;
let fieldDefs = CURATED_FIELDS.slice();
let appliedContext = null;
let lastVisibleSignature = null;
let saveTimer = null;
let applyTimer = null;
let panelOpen = false;
let els = null;

const filters = {
  quick: 'todas',
  conditions: [],
  categories: new Set(),
  categoriesField: null,
  logic: 'AND'
};

// ── Utilidades de color ──────────────────────────────────────────────────────
function normalizeColor(value, fallback = '#94a3b8') {
  const s = String(value || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex) {
  const h = normalizeColor(hex).slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function rgbToHex(r, g, b) {
  const c = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function mixColor(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}

function rampColor(ramp, t) {
  const colors = (Array.isArray(ramp) && ramp.length ? ramp : DEFAULT_RAMP).map(c => normalizeColor(c));
  if (colors.length === 1) return colors[0];
  const x = Math.max(0, Math.min(1, t)) * (colors.length - 1);
  const i = Math.min(colors.length - 2, Math.floor(x));
  return mixColor(colors[i], colors[i + 1], x - i);
}

function hexToRgba(hex, alpha) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${alpha})`;
}

// ── Utilidades de datos ──────────────────────────────────────────────────────
function camelToSnake(s) {
  return String(s).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function snakeToCamel(s) {
  return String(s).replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function propValue(props, key) {
  if (!props || !key) return undefined;
  if (key === 'completeness') return getCompleteness(props);
  if (key === '_cobertura') return getCobertura(props);
  if (Object.prototype.hasOwnProperty.call(props, key)) return props[key];
  const snake = camelToSnake(key);
  if (Object.prototype.hasOwnProperty.call(props, snake)) return props[snake];
  const camel = snakeToCamel(key);
  if (Object.prototype.hasOwnProperty.call(props, camel)) return props[camel];
  const target = String(key).replace(/_/g, '').toLowerCase();
  for (const k of Object.keys(props)) {
    if (k.replace(/_/g, '').toLowerCase() === target) return props[k];
  }
  return undefined;
}

function isEmptyValue(v) {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

function categoryKeyOf(v) {
  if (isEmptyValue(v)) return SIN_DATO;
  if (typeof v === 'boolean') return v ? 'Sí' : 'No';
  if (Array.isArray(v)) return v.filter(x => !isEmptyValue(x)).join(', ') || SIN_DATO;
  return String(v).trim() || SIN_DATO;
}

function labelCategory(key, def) {
  if (key === SIN_DATO) return 'Sin dato';
  const fixed = def?.fixed?.find(c => c.key === key);
  return fixed?.label || key;
}

function humanizeKey(key) {
  if (FIELD_LABELS[key]) return FIELD_LABELS[key];
  const raw = String(key).replace(/_/g, ' ');
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

function numericValue(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.replace(',', '.'));
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function formatNumber(n) {
  if (!Number.isFinite(n)) return '';
  if (Math.abs(n) >= 1000) return String(Math.round(n));
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace('.0', '');
}

// ── Descubrimiento de campos ─────────────────────────────────────────────────
function discoverFields(fc) {
  const out = CURATED_FIELDS.map(f => ({ ...f }));
  const known = new Set(out.map(f => f.key.toLowerCase()));
  const extras = new Map();

  const addValue = (key, value) => {
    const lower = key.toLowerCase();
    if (EXCLUDED_ATTRS.has(lower) || key.startsWith('_')) return;
    if (TEXT_STOPWORDS.has(key)) return;
    if (value === null || value === undefined) return;
    if (Array.isArray(value) || (typeof value === 'object')) return;
    if (known.has(lower)) return;

    let item = extras.get(key);
    if (!item) {
      item = { key, label: humanizeKey(key), group: 'Otros atributos', values: [], numbers: 0, total: 0 };
      extras.set(key, item);
    }
    item.total++;
    if (isEmptyValue(value)) return;
    if (typeof value === 'number' || (typeof value === 'string' && Number.isFinite(Number(value)))) item.numbers++;
    if (item.values.length < 400) item.values.push(value);
  };

  for (const feature of (fc?.features || [])) {
    const props = feature?.properties || {};
    for (const key of Object.keys(props)) addValue(key, props[key]);
    if (extras.size > 80) break;
  }

  for (const item of extras.values()) {
    if (item.values.length === 0) continue;
    const numericRatio = item.total ? item.numbers / item.total : 0;
    const unique = new Set(item.values.map(v => categoryKeyOf(v)));
    let kind = 'text';
    if (numericRatio >= 0.8 && unique.size > 3) kind = 'numeric';
    else if (unique.size <= 40) kind = 'categorical';
    if (kind === 'text') continue; // demasiados valores libres: no aporta como color
    out.push({
      key: item.key,
      label: item.label,
      group: 'Otros atributos',
      kind,
      discovered: true
    });
  }

  const groupOrder = { 'Calculados': 0, 'Encuesta': 1, 'Otros atributos': 2 };
  out.sort((a, b) => {
    const ga = groupOrder[a.group] ?? 3, gb = groupOrder[b.group] ?? 3;
    if (ga !== gb) return ga - gb;
    return a.label.localeCompare(b.label, 'es');
  });
  return out;
}

function fieldsForState() {
  return fieldDefs?.length ? fieldDefs : CURATED_FIELDS;
}

function fieldByKey(key) {
  return fieldsForState().find(f => f.key === key)
    || CURATED_FIELDS.find(f => f.key === key)
    || null;
}

function uniqueValuesFor(field) {
  const fc = stateRef?.cachedFichasGeoJSON;
  const map = new Map();
  for (const feature of (fc?.features || [])) {
    const key = categoryKeyOf(propValue(feature.properties || {}, field.key));
    map.set(key, (map.get(key) || 0) + 1);
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1]).map(([value, count]) => ({ value, count }));
}

// ── Persistencia ─────────────────────────────────────────────────────────────
function userKey() {
  try {
    return String(getSession()?.username || 'invitado').toLowerCase().replace(/[^\w.-]+/g, '_');
  } catch (_) {
    return 'invitado';
  }
}

function storageKey() {
  return STORAGE_PREFIX + userKey();
}

// El panel de Estilo solo está disponible con sesión iniciada.
function isAuthed() {
  try {
    return !!getSession();
  } catch (_) {
    return false;
  }
}

function defaultStyle() {
  return {
    version: 1,
    field: 'completeness',
    singleColor: '#c0392b',
    showLegend: true,
    fieldStyles: {
      completeness: { mode: 'categorical', colors: { completo: '#10b981', parcial: '#f59e0b', vacio: '#ef4444' }, ramp: DEFAULT_RAMP.slice(), classes: 5 },
      _cobertura: { mode: 'categorical', colors: { Completa: '#10b981', 'Con foto': '#f59e0b', 'Solo ficha': '#3b82f6', 'Sin datos': '#ef4444' }, ramp: DEFAULT_RAMP.slice(), classes: 5 },
      estadoConservacion: { mode: 'categorical', colors: { Bueno: '#10b981', Regular: '#f59e0b', Malo: '#ef4444', 'Sin dato': '#94a3b8' }, ramp: DEFAULT_RAMP.slice(), classes: 5 },
      materialMuros: { mode: 'categorical', colors: { Adobe: '#b45309', Ladrillo: '#dc2626', Piedra: '#64748b', Concreto: '#94a3b8', Quincha: '#ca8a04', Madera: '#92400e', 'Sin dato': '#94a3b8' }, ramp: DEFAULT_RAMP.slice(), classes: 5 },
      usoActual: { mode: 'categorical', colors: { Vivienda: '#2563eb', Comercio: '#db2777', Mixto: '#7c3aed', Equipamiento: '#0891b2', 'Sin dato': '#94a3b8' }, ramp: DEFAULT_RAMP.slice(), classes: 5 },
      anioConstruccion: { mode: 'graduated', colors: {}, ramp: DEFAULT_RAMP.slice(), classes: 5 }
    }
  };
}

function sanitizeStyle(raw) {
  const base = defaultStyle();
  if (!raw || typeof raw !== 'object') return base;

  const out = { ...base };
  if (typeof raw.field === 'string') out.field = raw.field;
  out.singleColor = normalizeColor(raw.singleColor, base.singleColor);
  out.showLegend = raw.showLegend !== false;
  out.fieldStyles = { ...base.fieldStyles };

  if (raw.fieldStyles && typeof raw.fieldStyles === 'object') {
    for (const [key, value] of Object.entries(raw.fieldStyles)) {
      if (!value || typeof value !== 'object') continue;
      const prev = out.fieldStyles[key] || {};
      const mode = ['categorical', 'graduated', 'single'].includes(value.mode) ? value.mode : (prev.mode || 'categorical');
      const colors = {};
      if (value.colors && typeof value.colors === 'object') {
        for (const [cat, color] of Object.entries(value.colors)) colors[cat] = normalizeColor(color);
      }
      const ramp = Array.isArray(value.ramp) && value.ramp.length
        ? value.ramp.map(c => normalizeColor(c)).slice(0, 6)
        : (prev.ramp || DEFAULT_RAMP.slice());
      const classes = Math.max(3, Math.min(7, Number(value.classes) || prev.classes || 5));
      out.fieldStyles[key] = { ...prev, mode, colors: { ...(prev.colors || {}), ...colors }, ramp, classes };
    }
  }
  if (!out.fieldStyles[out.field]) {
    out.fieldStyles[out.field] = { mode: 'categorical', colors: {}, ramp: DEFAULT_RAMP.slice(), classes: 5 };
  }
  return out;
}

function loadStyle() {
  try {
    const raw = localStorage.getItem(storageKey());
    if (!raw) return defaultStyle();
    return sanitizeStyle(JSON.parse(raw));
  } catch (_) {
    return defaultStyle();
  }
}

function saveStyleNow() {
  try {
    localStorage.setItem(storageKey(), JSON.stringify(currentStyle));
  } catch (e) {
    console.warn('[Simbología] No se pudo guardar el estilo:', e?.message);
  }
  // El estilo del administrador se publica para TODO el público (servidor)
  if (isAdmin()) {
    guardarApariencia({ surveyStyle: currentStyle }).catch(() => {});
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveStyleNow, 250);
}

function fieldStyle(field) {
  if (!currentStyle.fieldStyles[field.key]) {
    currentStyle.fieldStyles[field.key] = {
      mode: field.kind === 'numeric' ? 'graduated' : 'categorical',
      colors: {},
      ramp: DEFAULT_RAMP.slice(),
      classes: 5
    };
  }
  const fs = currentStyle.fieldStyles[field.key];
  fs.colors = fs.colors || {};
  fs.ramp = Array.isArray(fs.ramp) && fs.ramp.length ? fs.ramp : DEFAULT_RAMP.slice();
  fs.classes = Math.max(3, Math.min(7, Number(fs.classes) || 5));
  if (!['categorical', 'graduated', 'single'].includes(fs.mode)) fs.mode = 'categorical';
  if (fs.mode === 'graduated' && field.kind !== 'numeric') fs.mode = 'categorical';
  return fs;
}

function defaultColorFor(field, key, index) {
  const curated = CURATED_FIELDS.find(f => f.key === field.key);
  const fixed = curated?.fixed?.find(c => c.key === key);
  if (fixed?.color) return fixed.color;
  if (curated?.colors?.[key]) return curated.colors[key];
  if (key === SIN_DATO) return '#94a3b8';
  return PALETTE[index % PALETTE.length];
}

// ── Construcción del contexto de estilo ──────────────────────────────────────
function buildContext(fc, style) {
  let field = fieldByKey(style.field) || CURATED_FIELDS[0];
  style.field = field.key;
  const fs = fieldStyle(field);
  const mode = fs.mode === 'single'
    ? 'single'
    : (field.kind === 'numeric' && fs.mode === 'graduated' ? 'graduated' : 'categorical');

  const context = {
    field,
    mode,
    categories: [],
    categoryByKey: new Map(),
    categoryFor: () => ({ key: SIN_DATO, label: 'Sin dato', color: '#94a3b8' }),
    values: [],
    breaks: []
  };

  if (mode === 'single') {
    const color = normalizeColor(fs.singleColor || style.singleColor, style.singleColor);
    const cat = { key: '__all__', label: 'Todas las encuestas', color, count: fc.features?.length || 0 };
    context.categories = [cat];
    context.categoryByKey.set(cat.key, cat);
    context.categoryFor = () => cat;
    return context;
  }

  if (mode === 'graduated') {
    const values = [];
    for (const feature of (fc.features || [])) {
      const n = numericValue(propValue(feature.properties || {}, field.key));
      if (Number.isFinite(n)) values.push(n);
    }
    values.sort((a, b) => a - b);

    if (!values.length) {
      const cat = { key: 'sd', label: 'Sin dato numérico', color: '#94a3b8', count: 0 };
      context.categories = [cat];
      context.categoryByKey.set(cat.key, cat);
      context.categoryFor = () => cat;
      return context;
    }

    const classes = Math.max(3, Math.min(7, fs.classes || 5));
    const min = values[0], max = values[values.length - 1];
    let edges;
    if (min === max) {
      edges = [min, max + 1];
    } else {
      edges = [min];
      for (let i = 1; i < classes; i++) {
        const q = values[Math.min(values.length - 1, Math.floor((i * values.length) / classes))];
        const prev = edges[edges.length - 1];
        edges.push(q > prev ? q : prev + (max - min) / (classes * 100));
      }
      edges.push(max);
    }

    const actualClasses = edges.length - 1;
    const cats = [];
    for (let i = 0; i < actualClasses; i++) {
      const from = edges[i], to = edges[i + 1];
      const label = actualClasses === 1 || min === max
        ? formatNumber(min)
        : `${formatNumber(from)} – ${formatNumber(to)}`;
      const color = rampColor(fs.ramp, actualClasses <= 1 ? 0 : i / (actualClasses - 1));
      const cat = { key: `g${i}`, label, color, count: 0, from, to };
      cats.push(cat);
    }

    const countByKey = new Map(cats.map(c => [c.key, 0]));
    const categoryFor = (raw) => {
      const n = numericValue(raw);
      if (!Number.isFinite(n)) {
        return context.categoryByKey.get('sd') || { key: 'sd', label: 'Sin dato', color: '#94a3b8' };
      }
      let idx = 0;
      while (idx < cats.length - 1 && n >= cats[idx].to) idx++;
      return cats[idx];
    };

    // Contar sobre el conjunto completo (sin filtros) para el panel.
    for (const feature of (fc.features || [])) {
      const n = numericValue(propValue(feature.properties || {}, field.key));
      if (!Number.isFinite(n)) continue;
      let idx = 0;
      while (idx < cats.length - 1 && n >= cats[idx].to) idx++;
      const key = cats[idx].key;
      countByKey.set(key, (countByKey.get(key) || 0) + 1);
    }

    for (const cat of cats) {
      cat.count = countByKey.get(cat.key) || 0;
      context.categoryByKey.set(cat.key, cat);
    }
    context.categories = cats;
    context.categoryFor = categoryFor;
    context.values = values;
    context.breaks = edges;
    return context;
  }

  // Categórico
  const counts = new Map();
  for (const feature of (fc.features || [])) {
    const key = categoryKeyOf(propValue(feature.properties || {}, field.key));
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  let keys = [...counts.keys()];
  if (field.fixed?.length) {
    // En los campos calculados mostramos siempre todas sus categorías.
    keys = field.fixed.map(c => c.key);
    for (const key of counts.keys()) if (!keys.includes(key)) keys.push(key);
  } else {
    keys.sort((a, b) => {
      if (a === SIN_DATO) return 1;
      if (b === SIN_DATO) return -1;
      return (counts.get(b) || 0) - (counts.get(a) || 0) || a.localeCompare(b, 'es');
    });
  }

  let extraKeys = [];
  if (keys.length > 20) {
    extraKeys = keys.slice(19);
    keys = keys.slice(0, 19).concat('Otros');
  }

  const cats = [];
  const catMap = new Map();
  let paletteIndex = 0;
  for (const key of keys) {
    const label = key === 'Otros' ? `Otros (${extraKeys.length})` : labelCategory(key, field);
    let color = fs.colors[key];
    if (!color) color = defaultColorFor(field, key, paletteIndex);
    fs.colors[key] = normalizeColor(color);
    const cat = {
      key,
      label,
      color: fs.colors[key],
      count: key === 'Otros'
        ? extraKeys.reduce((sum, k) => sum + (counts.get(k) || 0), 0)
        : (counts.get(key) || 0)
    };
    cats.push(cat);
    catMap.set(key, cat);
    paletteIndex++;
  }
  if (counts.has(SIN_DATO) && !catMap.has(SIN_DATO)) {
    const cat = {
      key: SIN_DATO,
      label: 'Sin dato',
      color: fs.colors[SIN_DATO] || '#94a3b8',
      count: counts.get(SIN_DATO) || 0
    };
    cats.push(cat);
    catMap.set(SIN_DATO, cat);
  }

  const extraSet = new Set(extraKeys);
  context.categories = cats;
  context.categoryByKey = catMap;
  context.categoryFor = (raw) => {
    const key = categoryKeyOf(raw);
    return catMap.get(key) || catMap.get('Otros') || catMap.get(SIN_DATO)
      || { key: SIN_DATO, label: 'Sin dato', color: '#94a3b8' };
  };
  context.extraSet = extraSet;
  return context;
}

function stampFeature(feature, ctx) {
  const props = feature.properties || (feature.properties = {});
  const cat = ctx.categoryFor(propValue(props, ctx.field.key));
  props._styleField = ctx.field.key;
  props._styleCat = cat.key;
  props._styleLabel = cat.label;
  props._styleColor = cat.color;
  props._styleColorSoft = hexToRgba(cat.color, 0.22);
  props._styleColorStroke = hexToRgba(cat.color, 0.82);
  if (ctx.field.key === 'completeness') props.completeness = cat.key;
  return cat;
}

// ── Filtros ──────────────────────────────────────────────────────────────────
function defaultFilters() {
  return {
    quick: 'todas',
    conditions: [],
    categories: new Set(),
    categoriesField: null,
    logic: 'AND'
  };
}

function hasFoto(p) {
  return !!(Array.isArray(p.fotos) && p.fotos.length) || !!p.fotoFachada || !!p.fotoUrl;
}
function hasAudio(p) {
  return !!p.audioHistoriaUrl || !!(Array.isArray(p.audios) && p.audios.length);
}
function hasPdf(p) {
  return !!(Array.isArray(p.pdfs) && p.pdfs.length) || !!p.pdfUrl || !!p.planosUrl;
}

function matchesQuick(props, quick) {
  const c = getCompleteness(props);
  switch (quick) {
    case 'completo': return c === 'completo';
    case 'parcial': return c === 'parcial';
    case 'vacio': return c === 'vacio';
    case 'foto': return hasFoto(props);
    case 'audio': return hasAudio(props);
    case 'pdf': return hasPdf(props);
    case 'sinfoto': return !hasFoto(props);
    case 'todas':
    default: return true;
  }
}

function conditionValueText(condition) {
  if (['empty', 'notempty'].includes(condition.op)) return '';
  if (condition.op === 'between') return `${condition.value} y ${condition.value2}`;
  return String(condition.value ?? '');
}

function evaluateCondition(props, condition) {
  const field = fieldByKey(condition.field) || { key: condition.field, kind: 'text' };
  const raw = propValue(props, condition.field);
  const op = condition.op;

  if (op === 'empty') return isEmptyValue(raw);
  if (op === 'notempty') return !isEmptyValue(raw);

  if (field.kind === 'numeric' || op === 'gt' || op === 'lt' || op === 'between') {
    const n = numericValue(raw);
    const v = numericValue(condition.value);
    const v2 = numericValue(condition.value2);
    if (!Number.isFinite(n)) return false;
    if (op === 'gt') return Number.isFinite(v) && n > v;
    if (op === 'lt') return Number.isFinite(v) && n < v;
    if (op === 'between') return Number.isFinite(v) && Number.isFinite(v2) && n >= Math.min(v, v2) && n <= Math.max(v, v2);
    if (op === 'neq') return Number.isFinite(v) && n !== v;
    return Number.isFinite(v) && n === v;
  }

  const value = categoryKeyOf(raw).toLowerCase();
  const target = String(condition.value ?? '').toLowerCase();
  if (op === 'contains') return value.includes(target);
  if (op === 'neq') return value !== target;
  return value === target;
}

function passesBaseFilters(props, ctx) {
  if (!matchesQuick(props, filters.quick)) return false;
  if (filters.conditions.length) {
    const results = filters.conditions.map(c => evaluateCondition(props, c));
    const ok = filters.logic === 'OR' ? results.some(Boolean) : results.every(Boolean);
    if (!ok) return false;
  }
  return true;
}

function activeCategorySet(ctx) {
  if (filters.categoriesField !== ctx.field.key) {
    filters.categories.clear();
    filters.categoriesField = ctx.field.key;
  }
  return filters.categories;
}

// ── Pintura MapLibre ─────────────────────────────────────────────────────────
function paintSurveyLayers(state) {
  const map = state?.map;
  if (!map) return;
  try {
    if (map.getLayer('pt-cluster')) {
      map.setPaintProperty('pt-cluster', 'circle-color', '#1f2937');
      map.setPaintProperty('pt-cluster', 'circle-stroke-color', 'rgba(255,255,255,0.92)');
    }
    if (map.getLayer('pt-ground-pulse')) {
      map.setPaintProperty('pt-ground-pulse', 'circle-color', ['coalesce', ['get', '_styleColorSoft'], 'rgba(239,68,68,0.20)']);
      map.setPaintProperty('pt-ground-pulse', 'circle-stroke-color', ['coalesce', ['get', '_styleColorStroke'], 'rgba(239,68,68,0.75)']);
    }
    if (map.getLayer('pt-ground-target')) {
      map.setPaintProperty('pt-ground-target', 'circle-stroke-color', ['coalesce', ['get', '_styleColor'], '#ef4444']);
    }
  } catch (e) {
    console.warn('[Simbología] No se pudo pintar la capa:', e?.message);
  }
}

// ── Aplicación global ────────────────────────────────────────────────────────
export function applySurveyStyle(state = stateRef, opts = {}) {
  if (!state) return;
  const fc = state.cachedFichasGeoJSON;
  if (!fc || !Array.isArray(fc.features)) return;

  refreshFields(state, false);
  const ctx = buildContext(fc, currentStyle);
  appliedContext = ctx;

  for (const feature of fc.features) stampFeature(feature, ctx);

  const base = fc.features.filter(f => passesBaseFilters(f.properties || {}, ctx));
  const selected = activeCategorySet(ctx);
  const visible = selected.size
    ? base.filter(f => selected.has(f.properties?._styleCat))
    : base;

  const filteredFC = { ...fc, features: visible };
  state.geojsonData = filteredFC;

  const source = state.map?.getSource?.('encuestas');
  if (source) {
    try { source.setData(filteredFC); } catch (e) { console.warn('[Simbología] setData:', e?.message); }
  }

  paintSurveyLayers(state);

  const visibleSignature = visible.map((f, i) =>
    f.properties?.codigoRegistro || f.id || f.properties?._styleCat || i
  ).join('|');
  if (visibleSignature !== lastVisibleSignature) {
    lastVisibleSignature = visibleSignature;
    if (typeof state.updateBeacons3D === 'function') {
      try { state.updateBeacons3D(); } catch (_) {}
    }
  } else if (typeof state.recolorBeacons3D === 'function') {
    try { state.recolorBeacons3D(); } catch (_) {}
  } else if (typeof state.updateBeacons3D === 'function') {
    try { state.updateBeacons3D(); } catch (_) {}
  }

  const counts = new Map();
  for (const feature of base) {
    const key = feature.properties?._styleCat;
    counts.set(key, (counts.get(key) || 0) + 1);
  }

  if (typeof state.refreshEncStats === 'function') {
    try { state.refreshEncStats(); } catch (_) {}
  }

  updateLegend(ctx, counts, visible.length, fc.features.length);
  syncFilterSummary(ctx, visible.length, fc.features.length);
  syncQuickPills();
  if (!opts.light && els) {
    renderModeControl();
    renderCategories();
  }
  return { visible: visible.length, total: fc.features.length, ctx };
}

function scheduleApply() {
  clearTimeout(applyTimer);
  applyTimer = setTimeout(() => applySurveyStyle(stateRef), 60);
}

// ── Panel: referencias DOM ───────────────────────────────────────────────────
function cacheEls() {
  if (els) return els;
  els = {
    panel: document.getElementById('simbologia-panel'),
    close: document.getElementById('btn-sp-close'),
    openers: [...document.querySelectorAll('[data-open-simbologia]')],
    tabs: [...document.querySelectorAll('.sp-tab')],
    panes: {
      estilo: document.getElementById('sp-panel-estilo'),
      filtros: document.getElementById('sp-panel-filtros')
    },
    presets: document.getElementById('sp-presets'),
    field: document.getElementById('sp-field'),
    mode: document.getElementById('sp-mode'),
    singleRow: document.getElementById('sp-single-row'),
    singleColor: document.getElementById('sp-single-color'),
    graduated: document.getElementById('sp-graduated-config'),
    classes: document.getElementById('sp-classes'),
    classesVal: document.getElementById('sp-classes-val'),
    ramp: document.getElementById('sp-ramp'),
    categories: document.getElementById('sp-categories'),
    catHead: document.getElementById('sp-cat-head'),
    showLegend: document.getElementById('sp-show-legend'),
    reset: document.getElementById('sp-reset'),
    exportBtn: document.getElementById('sp-export'),
    importBtn: document.getElementById('sp-import'),
    importFile: document.getElementById('sp-import-file'),
    quick: document.getElementById('sp-quick-pills'),
    filterSummary: document.getElementById('sp-filter-summary'),
    qField: document.getElementById('sp-q-field'),
    qOp: document.getElementById('sp-q-op'),
    qValueWrap: document.getElementById('sp-q-value-wrap'),
    addCond: document.getElementById('sp-add-cond'),
    qLogic: document.getElementById('sp-q-logic'),
    conditions: document.getElementById('sp-conditions'),
    clearFilters: document.getElementById('sp-clear-filters'),
    legend: document.getElementById('simbolo-legend'),
    legendTitle: document.getElementById('sl-title'),
    legendSub: document.getElementById('sl-sub'),
    legendItems: document.getElementById('sl-items'),
    legendClear: document.getElementById('sl-clear'),
    legendCollapse: document.getElementById('sl-collapse')
  };
  return els;
}

// ── Panel: render ────────────────────────────────────────────────────────────
function renderPresets() {
  const e = cacheEls();
  if (!e.presets) return;
  e.presets.querySelectorAll('[data-preset]').forEach(btn => {
    const preset = PRESETS[btn.dataset.preset];
    btn.classList.toggle('active', !!preset && preset.field === currentStyle.field);
  });
}

function renderFieldSelect() {
  const e = cacheEls();
  if (!e.field) return;
  const fields = fieldsForState();
  const groups = new Map();
  for (const field of fields) {
    if (!groups.has(field.group)) groups.set(field.group, []);
    groups.get(field.group).push(field);
  }
  e.field.innerHTML = '';
  for (const [group, list] of groups) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group;
    for (const field of list) {
      const option = document.createElement('option');
      option.value = field.key;
      option.textContent = field.label;
      optgroup.appendChild(option);
    }
    e.field.appendChild(optgroup);
  }
  if (!fields.some(f => f.key === currentStyle.field)) {
    currentStyle.field = fields[0]?.key || 'completeness';
  }
  e.field.value = currentStyle.field;
}

function renderModeControl() {
  const e = cacheEls();
  if (!e.mode) return;
  const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
  const fs = fieldStyle(field);
  e.mode.value = fs.mode;
  const gradOpt = e.mode.querySelector('option[value="graduated"]');
  if (gradOpt) gradOpt.disabled = field.kind !== 'numeric';
  e.singleRow?.classList.toggle('hidden', fs.mode !== 'single');
  e.graduated?.classList.toggle('hidden', fs.mode !== 'graduated');
  if (e.singleColor) e.singleColor.value = normalizeColor(fs.singleColor || currentStyle.singleColor, currentStyle.singleColor);
}

function renderGraduatedConfig() {
  const e = cacheEls();
  if (!e.graduated) return;
  const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
  const fs = fieldStyle(field);
  if (e.classes) e.classes.value = String(fs.classes || 5);
  if (e.classesVal) e.classesVal.textContent = String(fs.classes || 5);
  if (!e.ramp) return;
  e.ramp.innerHTML = fs.ramp.map((color, i) => `
    <label class="sp-ramp-stop" title="Color ${i + 1} de la rampa">
      <input type="color" data-ramp-index="${i}" value="${normalizeColor(color)}" />
    </label>
  `).join('');
}

function renderCategories() {
  const e = cacheEls();
  if (!e.categories) return;
  const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
  const fs = fieldStyle(field);
  const isSingle = fs.mode === 'single';
  const isCategorical = fs.mode === 'categorical' || field.kind !== 'numeric';
  e.catHead?.classList.toggle('hidden', isSingle);
  e.categories.classList.toggle('hidden', isSingle);

  const ctx = appliedContext;
  const categories = ctx && ctx.field.key === currentStyle.field
    ? ctx.categories
    : (field.fixed || []).map(c => ({ ...c, count: 0 }));

  if (isSingle) {
    e.categories.innerHTML = '';
    return;
  }
  if (!categories.length) {
    e.categories.innerHTML = '<div class="sp-empty">Este campo no tiene valores para clasificar.</div>';
    return;
  }

  if (!isCategorical) {
    e.categories.innerHTML = categories.map(cat => `
      <div class="sp-cat-row sp-cat-readonly">
        <span class="sp-cat-swatch" style="background:${esc(cat.color)}"></span>
        <span class="sp-cat-label">${esc(cat.label)}</span>
        <span class="sp-cat-count">${cat.count ?? 0}</span>
      </div>
    `).join('');
    return;
  }

  e.categories.innerHTML = categories.map(cat => `
    <div class="sp-cat-row">
      <input type="color" class="sp-cat-color" data-cat-key="${esc(cat.key)}" value="${esc(normalizeColor(cat.color))}" title="Cambiar color de ${esc(cat.label)}" />
      <span class="sp-cat-label">${esc(cat.label)}</span>
      <span class="sp-cat-count">${cat.count ?? 0}</span>
    </div>
  `).join('');
}

function renderAll() {
  renderPresets();
  renderFieldSelect();
  renderModeControl();
  renderGraduatedConfig();
  renderCategories();
  renderQuickPills();
  renderQueryFieldOptions();
  renderQueryOperators();
  renderQueryValueControl();
  renderConditions();
  const e = cacheEls();
  if (e.showLegend) e.showLegend.checked = currentStyle.showLegend !== false;
  if (e.qLogic) e.qLogic.value = filters.logic;
  syncFilterSummary(appliedContext, stateRef?.geojsonData?.features?.length || 0, stateRef?.cachedFichasGeoJSON?.features?.length || 0);
}

function renderQuickPills() {
  const e = cacheEls();
  if (!e.quick) return;
  e.quick.querySelectorAll('[data-quick]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.quick === filters.quick);
  });
}

function syncQuickPills() {
  const e = cacheEls();
  if (!e.quick) return;
  e.quick.querySelectorAll('[data-quick]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.quick === filters.quick);
  });
}

// ── Leyenda ──────────────────────────────────────────────────────────────────
function updateLegend(ctx, counts, visible, total) {
  const e = cacheEls();
  if (!e.legend) return;
  // La leyenda es parte del Estilo: solo se muestra con sesión iniciada.
  const show = isAuthed() && currentStyle.showLegend !== false && total > 0;
  e.legend.classList.toggle('hidden', !show);
  if (!show) return;

  if (e.legendTitle) e.legendTitle.textContent = ctx.field.label;
  if (e.legendSub) {
    const filterBits = [];
    if (filters.quick !== 'todas') filterBits.push('filtro rápido');
    if (filters.conditions.length) filterBits.push(`${filters.conditions.length} condición(es)`);
    if (filters.categories.size) filterBits.push(`${filters.categories.size} categoría(s)`);
    e.legendSub.textContent = `${visible} de ${total} encuestas${filterBits.length ? ' · ' + filterBits.join(' · ') : ''}`;
  }

  if (e.legendItems) {
    const selected = filters.categories;
    e.legendItems.innerHTML = ctx.categories.map(cat => {
      const active = selected.size === 0 || selected.has(cat.key);
      const dim = selected.size > 0 && !selected.has(cat.key);
      return `
        <button type="button" class="sl-item ${active ? '' : 'is-dim'} ${selected.has(cat.key) ? 'is-selected' : ''}" data-cat="${esc(cat.key)}" title="Clic para filtrar por ${esc(cat.label)}">
          <span class="sl-dot" style="background:${esc(cat.color)}"></span>
          <span class="sl-label">${esc(cat.label)}</span>
          <span class="sl-count">${counts.get(cat.key) || 0}</span>
        </button>
      `;
    }).join('');
  }

  if (e.legendClear) {
    const active = filters.quick !== 'todas' || filters.conditions.length || filters.categories.size;
    e.legendClear.classList.toggle('hidden', !active);
  }
}

function syncFilterSummary(ctx, visible, total) {
  const e = cacheEls();
  if (!e.filterSummary) return;
  const bits = [];
  if (filters.quick !== 'todas') bits.push(`Rápido: ${filters.quick}`);
  if (filters.conditions.length) bits.push(`${filters.conditions.length} condición(es) ${filters.logic === 'OR' ? 'O' : 'Y'}`);
  if (filters.categories.size) bits.push(`${filters.categories.size} categoría(s)`);
  e.filterSummary.textContent = `Mostrando ${visible} de ${total} encuestas${bits.length ? ' · ' + bits.join(' · ') : ''}`;
}

// ── Constructor de consultas ─────────────────────────────────────────────────
function currentQueryField() {
  const e = cacheEls();
  return fieldByKey(e.qField?.value) || fieldsForState()[0] || CURATED_FIELDS[0];
}

function renderQueryFieldOptions() {
  const e = cacheEls();
  if (!e.qField) return;
  const previous = e.qField.value || 'estadoConservacion';
  e.qField.innerHTML = fieldsForState().map(f =>
    `<option value="${esc(f.key)}">${esc(f.label)}</option>`
  ).join('');
  if (fieldsForState().some(f => f.key === previous)) e.qField.value = previous;
  else e.qField.value = fieldsForState()[0]?.key || 'completeness';
}

function renderQueryOperators() {
  const e = cacheEls();
  if (!e.qOp) return;
  const field = currentQueryField();
  const previous = e.qOp.value;
  const ops = field.kind === 'numeric'
    ? [['eq', 'Igual a'], ['neq', 'Distinto de'], ['gt', 'Mayor que'], ['lt', 'Menor que'], ['between', 'Entre'], ['empty', 'Vacío'], ['notempty', 'Con dato']]
    : field.kind === 'categorical'
      ? [['eq', 'Es igual a'], ['neq', 'No es'], ['contains', 'Contiene'], ['empty', 'Vacío'], ['notempty', 'Con dato']]
      : [['contains', 'Contiene'], ['eq', 'Es igual a'], ['neq', 'No es'], ['empty', 'Vacío'], ['notempty', 'Con dato']];
  e.qOp.innerHTML = ops.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  if (ops.some(([value]) => value === previous)) e.qOp.value = previous;
}

function renderQueryValueControl() {
  const e = cacheEls();
  if (!e.qValueWrap) return;
  const field = currentQueryField();
  const op = e.qOp?.value || 'eq';

  if (op === 'empty' || op === 'notempty') {
    e.qValueWrap.innerHTML = '<span class="sp-q-hint">No requiere valor</span>';
    return;
  }
  if (op === 'between') {
    e.qValueWrap.innerHTML = `
      <input type="number" id="sp-q-value" class="sp-input" placeholder="Desde" />
      <input type="number" id="sp-q-value2" class="sp-input" placeholder="Hasta" />
    `;
    return;
  }
  if (field.kind === 'numeric') {
    e.qValueWrap.innerHTML = '<input type="number" id="sp-q-value" class="sp-input" placeholder="Valor numérico" />';
    return;
  }
  if (field.kind === 'categorical') {
    const values = uniqueValuesFor(field).slice(0, 80);
    e.qValueWrap.innerHTML = `<select id="sp-q-value" class="sp-input">${values.map(v => `<option value="${esc(v.value)}">${esc(v.value)} (${v.count})</option>`).join('')}</select>`;
    return;
  }
  e.qValueWrap.innerHTML = '<input type="text" id="sp-q-value" class="sp-input" placeholder="Texto a buscar" />';
}

function conditionDescription(condition) {
  const field = fieldByKey(condition.field);
  const labels = {
    eq: 'es igual a', neq: 'no es', contains: 'contiene', gt: 'mayor que',
    lt: 'menor que', between: 'entre', empty: 'está vacío', notempty: 'tiene dato'
  };
  const value = conditionValueText(condition);
  return `${field?.label || condition.field} ${labels[condition.op] || condition.op}${value ? ' ' + value : ''}`;
}

function renderConditions() {
  const e = cacheEls();
  if (!e.conditions) return;
  if (!filters.conditions.length) {
    e.conditions.innerHTML = '<div class="sp-empty">Sin condiciones adicionales.</div>';
    return;
  }
  e.conditions.innerHTML = filters.conditions.map((condition, index) => `
    <div class="sp-cond-row">
      <span class="sp-cond-text">${esc(conditionDescription(condition))}</span>
      <button type="button" class="sp-cond-del" data-cond-index="${index}" title="Quitar condición">✕</button>
    </div>
  `).join('');
}

function addCondition() {
  const e = cacheEls();
  const field = currentQueryField();
  const op = e.qOp?.value || 'eq';
  const input = document.getElementById('sp-q-value');
  const input2 = document.getElementById('sp-q-value2');
  let value = input?.value ?? '';
  let value2 = input2?.value ?? '';

  if (!['empty', 'notempty'].includes(op)) {
    if (op === 'between') {
      if (value === '' || value2 === '' || !Number.isFinite(Number(value)) || !Number.isFinite(Number(value2))) {
        showToast('⚠️ Completa los dos valores del rango', 'warning');
        return;
      }
    } else if (String(value).trim() === '') {
      showToast('⚠️ Escribe o selecciona un valor para la condición', 'warning');
      return;
    }
  }

  filters.conditions.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    field: field.key,
    op,
    value,
    value2
  });
  renderConditions();
  applySurveyStyle(stateRef);
  showToast('🔎 Condición añadida', 'success');
}

// ── Acciones del panel ──────────────────────────────────────────────────────
function togglePanel(force) {
  const e = cacheEls();
  if (!e.panel) return;
  const abrir = typeof force === 'boolean' ? force : !panelOpen;
  // Solo con sesión: sin login ni se abre el panel ni se pinta la leyenda.
  if (abrir && !isAuthed()) {
    showToast('🔐 Inicia sesión para usar el Estilo de encuestas', 'info');
    return;
  }
  panelOpen = abrir;
  e.panel.classList.toggle('hidden', !panelOpen);
  if (panelOpen) renderAll();
}

function resetAll() {
  // "Por defecto" = NO guardar nada: se borra lo que hubiera en localStorage
  // (y cualquier guardado pendiente a 250 ms) para que al recargar cargue
  // Completitud limpio, en vez de persistir el estilo por defecto.
  clearTimeout(saveTimer);
  saveTimer = null;
  currentStyle = defaultStyle();
  Object.assign(filters, defaultFilters());
  try {
    localStorage.removeItem(storageKey());
  } catch (_) { /* sin storage disponible */ }
  applySurveyStyle(stateRef);
  renderAll();
  showToast('↺ Estilo restablecido a Completitud (estilo guardado eliminado)', 'success');
}

function applyPreset(name) {
  const preset = PRESETS[name];
  if (!preset) return;
  const field = fieldByKey(preset.field) || CURATED_FIELDS.find(f => f.key === preset.field);
  if (!field) {
    showToast('⚠️ Ese atributo no existe en los datos cargados', 'warning');
    return;
  }
  currentStyle.field = preset.field;
  const fs = fieldStyle(field);
  fs.mode = preset.mode || (field.kind === 'numeric' ? 'graduated' : 'categorical');
  if (preset.colors) fs.colors = { ...preset.colors };
  if (preset.ramp) fs.ramp = preset.ramp.slice();
  if (preset.classes) fs.classes = preset.classes;
  filters.categories.clear();
  filters.categoriesField = null;
  scheduleSave();
  applySurveyStyle(stateRef);
  renderAll();
  showToast(`🎨 Estilo aplicado: ${preset.label}`, 'success');
}

function exportStyle() {
  const payload = {
    app: 'GeoVisor Qori Orqo',
    tipo: 'estilo_encuestas',
    version: 1,
    exportadoEn: new Date().toISOString(),
    usuario: userKey(),
    style: currentStyle
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `estilo_encuestas_${userKey()}_${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('⬇ Estilo exportado', 'success');
}

async function importStyleFile(file) {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const rawStyle = parsed?.style || parsed;
    currentStyle = sanitizeStyle(rawStyle);
    Object.assign(filters, defaultFilters());
    saveStyleNow();
    applySurveyStyle(stateRef);
    renderAll();
    showToast('⬆ Estilo importado y guardado', 'success');
  } catch (error) {
    console.error('[Simbología] Error importando estilo:', error);
    showToast('❌ El archivo no es un estilo válido', 'error');
  }
}

function setField(key) {
  const field = fieldByKey(key);
  if (!field) return;
  currentStyle.field = field.key;
  filters.categories.clear();
  filters.categoriesField = null;
  const fs = fieldStyle(field);
  if (field.kind !== 'numeric' && fs.mode === 'graduated') fs.mode = 'categorical';
  scheduleSave();
  applySurveyStyle(stateRef);
  renderAll();
}

function setMode(mode) {
  const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
  const fs = fieldStyle(field);
  if (mode === 'graduated' && field.kind !== 'numeric') {
    showToast('⚠️ El modo graduado requiere un campo numérico', 'warning');
    return;
  }
  fs.mode = mode;
  scheduleSave();
  applySurveyStyle(stateRef);
  renderAll();
}

// ── Presets ──────────────────────────────────────────────────────────────────
const PRESETS = {
  completeness: {
    field: 'completeness', label: 'Completitud', mode: 'categorical',
    colors: { completo: '#10b981', parcial: '#f59e0b', vacio: '#ef4444' }
  },
  conservacion: {
    field: 'estadoConservacion', label: 'Estado de conservación', mode: 'categorical',
    colors: { Bueno: '#10b981', Regular: '#f59e0b', Malo: '#ef4444', 'Sin dato': '#94a3b8' }
  },
  material: {
    field: 'materialMuros', label: 'Material de muros', mode: 'categorical',
    colors: {
      Adobe: '#b45309', Ladrillo: '#dc2626', Piedra: '#64748b', Concreto: '#94a3b8',
      Quincha: '#ca8a04', Madera: '#92400e', Otro: '#6b7280', 'Sin dato': '#94a3b8'
    }
  },
  uso: {
    field: 'usoActual', label: 'Uso actual', mode: 'categorical',
    colors: { Vivienda: '#2563eb', Comercio: '#db2777', Mixto: '#7c3aed', Equipamiento: '#0891b2', 'Sin dato': '#94a3b8' }
  },
  anio: {
    field: 'anioConstruccion', label: 'Año de construcción', mode: 'graduated',
    classes: 5, ramp: ['#fef3c7', '#f59e0b', '#b45309', '#7c2d12']
  },
  cobertura: {
    field: '_cobertura', label: 'Cobertura multimedia', mode: 'categorical',
    colors: { Completa: '#10b981', 'Con foto': '#f59e0b', 'Solo ficha': '#3b82f6', 'Sin datos': '#ef4444' }
  }
};

// ── Refresco de campos desde los datos ──────────────────────────────────────
export function refreshFields(state = stateRef, rerender = true) {
  const fc = state?.cachedFichasGeoJSON;
  if (fc?.features?.length) {
    const discovered = discoverFields(fc);
    if (discovered.length) fieldDefs = discovered;
  }
  if (rerender && els) {
    renderFieldSelect();
    renderQueryFieldOptions();
  }
}

// ── Setup e interacción ──────────────────────────────────────────────────────
export function setupSimbologia(state) {
  stateRef = state;
  // Sin sesión no se carga estilo guardado: los puntos usan Completitud.
  currentStyle = isAuthed() ? loadStyle() : defaultStyle();
  fieldDefs = discoverFields(state.cachedFichasGeoJSON);
  cacheEls();

  const openers = [...document.querySelectorAll('[data-open-simbologia]')];
  for (const opener of openers) {
    opener.addEventListener('click', (e) => {
      e.preventDefault();
      togglePanel();
    });
  }
  els.close?.addEventListener('click', () => togglePanel(false));

  els.tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      els.tabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.spTab;
      for (const [key, pane] of Object.entries(els.panes)) {
        pane?.classList.toggle('active', key === target);
      }
    });
  });

  els.presets?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-preset]');
    if (btn) applyPreset(btn.dataset.preset);
  });

  els.field?.addEventListener('change', () => setField(els.field.value));
  els.mode?.addEventListener('change', () => setMode(els.mode.value));

  els.singleColor?.addEventListener('input', () => {
    const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
    const fs = fieldStyle(field);
    fs.singleColor = normalizeColor(els.singleColor.value);
    currentStyle.singleColor = fs.singleColor;
    scheduleSave();
    applySurveyStyle(stateRef, { light: true });
  });

  els.classes?.addEventListener('input', () => {
    const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
    const fs = fieldStyle(field);
    fs.classes = Number(els.classes.value) || 5;
    if (els.classesVal) els.classesVal.textContent = String(fs.classes);
    scheduleSave();
    renderGraduatedConfig();
    renderCategories();
    applySurveyStyle(stateRef);
  });

  els.ramp?.addEventListener('input', (e) => {
    const input = e.target.closest('input[data-ramp-index]');
    if (!input) return;
    const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
    const fs = fieldStyle(field);
    const index = Number(input.dataset.rampIndex);
    fs.ramp[index] = normalizeColor(input.value);
    scheduleSave();
    applySurveyStyle(stateRef);
  });

  els.categories?.addEventListener('input', (e) => {
    const input = e.target.closest('input[data-cat-key]');
    if (!input) return;
    const field = fieldByKey(currentStyle.field) || CURATED_FIELDS[0];
    const fs = fieldStyle(field);
    fs.colors[input.dataset.catKey] = normalizeColor(input.value);
    scheduleSave();
    applySurveyStyle(stateRef, { light: true });
  });

  els.showLegend?.addEventListener('change', () => {
    currentStyle.showLegend = !!els.showLegend.checked;
    scheduleSave();
    applySurveyStyle(stateRef);
  });

  els.reset?.addEventListener('click', resetAll);

  els.exportBtn?.addEventListener('click', exportStyle);

  els.importBtn?.addEventListener('click', () => els.importFile?.click());
  els.importFile?.addEventListener('change', async () => {
    const file = els.importFile.files?.[0];
    if (file) await importStyleFile(file);
    els.importFile.value = '';
  });

  els.quick?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quick]');
    if (!btn) return;
    filters.quick = btn.dataset.quick || 'todas';
    syncQuickPills();
    applySurveyStyle(stateRef);
  });

  els.qField?.addEventListener('change', () => {
    renderQueryOperators();
    renderQueryValueControl();
  });
  els.qOp?.addEventListener('change', renderQueryValueControl);
  els.addCond?.addEventListener('click', addCondition);
  els.qLogic?.addEventListener('change', () => {
    filters.logic = els.qLogic.value === 'OR' ? 'OR' : 'AND';
    applySurveyStyle(stateRef);
    renderConditions();
  });

  els.conditions?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cond-index]');
    if (!btn) return;
    const index = Number(btn.dataset.condIndex);
    filters.conditions.splice(index, 1);
    renderConditions();
    applySurveyStyle(stateRef);
  });

  els.clearFilters?.addEventListener('click', clearFilters);

  els.legendItems?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cat]');
    if (!btn || !appliedContext) return;
    const key = btn.dataset.cat;
    if (filters.categoriesField !== appliedContext.field.key) {
      filters.categories.clear();
      filters.categoriesField = appliedContext.field.key;
    }
    if (filters.categories.has(key)) filters.categories.delete(key);
    else filters.categories.add(key);
    applySurveyStyle(stateRef);
  });

  els.legendClear?.addEventListener('click', clearFilters);
  els.legendCollapse?.addEventListener('click', () => {
    currentStyle.showLegend = false;
    if (els.showLegend) els.showLegend.checked = false;
    scheduleSave();
    applySurveyStyle(stateRef);
  });

  window.addEventListener('bim-auth-changed', () => {
    // Al entrar se carga el estilo del usuario; al salir vuelve a Completitud
    // y se cierra el panel/leyenda (el Estilo requiere sesión).
    currentStyle = isAuthed() ? loadStyle() : defaultStyle();
    Object.assign(filters, defaultFilters());
    if (!isAuthed()) togglePanel(false);
    renderAll();
    applySurveyStyle(stateRef);
  });

  // API pública para otros módulos
  state.applySurveyStyle = () => applySurveyStyle(state);
  state.refreshSurveyFields = () => refreshFields(state);
  state.openSimbologia = () => togglePanel(true);
  state.clearSurveyFilters = clearFilters;

  renderAll();
  applySurveyStyle(state);
  renderAll();

  // Estilo publicado por el administrador: se aplica a todos (público incluido)
  cargarApariencia().then(cfg => {
    if (cfg && cfg.surveyStyle) {
      currentStyle = sanitizeStyle(cfg.surveyStyle);
      renderAll();
      applySurveyStyle(state);
    }
  }).catch(() => {});
}

function clearFilters() {
  Object.assign(filters, defaultFilters());
  renderQuickPills();
  renderConditions();
  applySurveyStyle(stateRef);
  showToast('🧹 Filtros de encuestas limpiados', 'info');
}
