let WebIFC = null;
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import maplibregl from 'maplibre-gl';
import { createBIMLayer, BIM_LAYER_ID } from './bim-layer.js';
import { applyStyleToGroup } from './bim-style.js';
import { showToast } from './toast.js';
import { getSession } from './auth.js';
import { BASE } from './env.js';
import { escHtml } from './sanitize.js';

function resolveSrc(s){ if(!s || typeof s!=='string') return s; if(s.startsWith('http')||s.startsWith('blob:')) return s; if(s.startsWith(BASE+'/')) return s; if(s.startsWith('/')) return (BASE||'') + s; return s; }

/**
 * Libera de forma recursiva geometrías, materiales y texturas de un grupo Three.js
 * para evitar fugas de memoria VRAM en WebGL.
 */
export function disposeThreeGroup(group) {
  if (!group) return;
  group.traverse((obj) => {
    if (obj.geometry) {
      obj.geometry.dispose();
    }
    if (obj.material) {
      if (Array.isArray(obj.material)) {
        obj.material.forEach((mat) => {
          if (mat.map) mat.map.dispose();
          mat.dispose();
        });
      } else {
        if (obj.material.map) obj.material.map.dispose();
        obj.material.dispose();
      }
    }
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Pipeline del usuario (probado en campo): parseo en hilo principal con
// COORDINATE_TO_ORIGIN:false — los vértices quedan en coordenadas absolutas y
// el modelo se traslada por su siteOrigin, de modo que cada vértice queda
// exactamente en su posición real. Todos los IFC del proyecto son UTM
// zona 19 Sur (EPSG:32719). Encima se conserva el soporte multi-modelo:
// ancla georref propia por modelo, zoom-to-layer real y avisos de carga.
// ─────────────────────────────────────────────────────────────────────────────

let ifcAPI = null;
let currentBIMPopup = null;

// Exponer en window para el switcher de fotos del popup interactivo
window.switchPopupPhoto = function(src, btn) {
  const img = document.getElementById('popup-hero-img');
  if (img) {
    img.style.opacity = '0';
    setTimeout(() => {
      img.src = src;
      img.style.opacity = '1';
    }, 150);
  }
  const parent = btn?.parentElement;
  if (parent) {
    parent.querySelectorAll('.gallery-pill').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
  }
};

// ── Inicializar web-ifc (singleton promise) ────────────────────────────────
let ifcInitPromise = null;

async function initIFC() {
  if (!ifcInitPromise) {
    ifcInitPromise = (async () => {
      if (!WebIFC) {
        WebIFC = await import('web-ifc');
      }
      ifcAPI = new WebIFC.IfcAPI();
      ifcAPI.SetWasmPath((BASE || '') + '/');
      await ifcAPI.Init();
      return ifcAPI;
    })();
  }
  return ifcInitPromise;
}

// ── Caché local estilo Fragments (ThatOpen) v2: geometrías + metadatos LRU ──
// Separar geometrías ("models") y metadatos ligeros ("meta") evita ejecutar
// getAll() sobre ~380 MB de TypedArrays en cada inserción.
const CACHE_DB = 'bim-ifc-cache';
const CACHE_DB_VERSION = 2;
const CACHE_STORE = 'models';
const CACHE_META_STORE = 'meta';
const CACHE_MAX_ENTRIES = 65;
const CACHE_MAX_BYTES = 380 * 1024 * 1024;
const INITIAL_AUTOLOAD_LIMIT = 6;

let cacheDbPromise = null;

function openCacheDb() {
  if (cacheDbPromise) return cacheDbPromise;
  cacheDbPromise = new Promise((resolve, reject) => {
    const rq = indexedDB.open(CACHE_DB, CACHE_DB_VERSION);
    rq.onupgradeneeded = () => {
      const db = rq.result;
      if (!db.objectStoreNames.contains(CACHE_STORE)) {
        db.createObjectStore(CACHE_STORE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(CACHE_META_STORE)) {
        db.createObjectStore(CACHE_META_STORE, { keyPath: 'key' });
      }
    };
    rq.onsuccess = () => {
      const db = rq.result;
      db.onversionchange = () => {
        db.close();
        cacheDbPromise = null;
      };
      resolve(db);
    };
    rq.onerror = () => {
      cacheDbPromise = null;
      reject(rq.error);
    };
  });
  return cacheDbPromise;
}

async function cacheGet(key) {
  if (!key) return null;
  try {
    const db = await openCacheDb();
    const record = await new Promise((res) => {
      const t = db.transaction(CACHE_STORE).objectStore(CACHE_STORE).get(key);
      t.onsuccess = () => res(t.result || null);
      t.onerror = () => res(null);
    });
    if (record && db.objectStoreNames.contains(CACHE_META_STORE)) {
      try {
        const tx = db.transaction(CACHE_META_STORE, 'readwrite');
        const mStore = tx.objectStore(CACHE_META_STORE);
        const req = mStore.get(key);
        req.onsuccess = () => {
          const prev = req.result;
          if (prev) mStore.put({ ...prev, ts: Date.now() });
        };
      } catch (_) {}
    }
    return record;
  } catch (e) { return null; }
}

function estimateEntryBytes(entry) {
  if (!entry) return 0;
  let bytes = 2048;
  for (const part of (entry.groups || [])) {
    for (const key of ['positions', 'normals', 'indices', 'expressIDs']) {
      const arr = part?.[key];
      if (arr?.byteLength) bytes += arr.byteLength;
    }
  }
  for (const pair of (entry.props || [])) {
    try { bytes += JSON.stringify(pair).length; } catch (_) { bytes += 512; }
  }
  return bytes;
}

async function cachePut(entry) {
  try {
    const bytes = estimateEntryBytes(entry);
    const ts = entry.ts || Date.now();
    const modelRecord = {
      key: entry.key,
      name: entry.name,
      georef: entry.georef || null,
      groups: entry.groups || [],
      props: entry.props || [],
    };
    const metaRecord = {
      key: entry.key,
      name: entry.name,
      ts,
      bytes,
    };

    const db = await openCacheDb();
    await new Promise((res, rej) => {
      const tx = db.transaction([CACHE_STORE, CACHE_META_STORE], 'readwrite');
      tx.objectStore(CACHE_STORE).put(modelRecord);
      tx.objectStore(CACHE_META_STORE).put(metaRecord);
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });

    // Evicción LRU leyendo ÚNICAMENTE metadatos ligeros (~KB en lugar de ~380 MB)
    const tx2 = db.transaction([CACHE_STORE, CACHE_META_STORE], 'readwrite');
    const metaStore = tx2.objectStore(CACHE_META_STORE);
    const modelStore = tx2.objectStore(CACHE_STORE);
    const allMeta = await new Promise((res) => {
      const g = metaStore.getAll();
      g.onsuccess = () => res(g.result || []);
      g.onerror = () => res([]);
    });
    allMeta.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    let totalBytes = 0;
    allMeta.forEach((m, index) => {
      const size = m.bytes || 0;
      const fits = index < CACHE_MAX_ENTRIES && (index === 0 || totalBytes + size <= CACHE_MAX_BYTES);
      if (fits) {
        totalBytes += size;
      } else {
        metaStore.delete(m.key);
        modelStore.delete(m.key);
      }
    });
  } catch (e) { /* sin caché disponible: funciona igual */ }
}

// Material BIM compartido por parseo y reconstrucción desde caché.
// Idéntico al de ThatOpen/Fragments: MeshLambertMaterial + color IFC en
// Tipos IFC que comparten planos con otros elementos y necesitan un sesgo de
// profundidad para evitar z-fighting (puertas/ventanas "temblando").
const IFC_DOOR = 395920057;
const IFC_WINDOW = 3304561284;
const IFC_SLAB = 1529196076;
const IFC_ROOF = 2016517767;
const IFC_STAIR = 331165859;
const IFC_STAIRFLIGHT = 4252922144;

// +1 = se dibuja ligeramente DELANTE (puertas/ventanas)
// -1 = se dibuja ligeramente DETRÁS (losas/techos/escaleras)
function biasForTypeCode(code) {
  if (code === IFC_DOOR || code === IFC_WINDOW) return 2;
  if (code === IFC_SLAB || code === IFC_ROOF || code === IFC_STAIR || code === IFC_STAIRFLIGHT) return -1;
  return 0;
}

// Capas del mismo muro: el IFC suele traer el muro base BLANCO y el revoque
// de color en el MISMO plano. Sin separación, el color "parpadea" en cuñas.
// Regla: blanco/gris muy claro → 0 (detrás) · color → +1 (delante).
function biasForColor(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const colored = (mx - mn) > 0.12 || mx < 0.72;
  return colored ? 1 : 0;
}

// Sesgo final de una geometría (tipo + color de su material).
function biasForElement(code, r, g, b) {
  const t = biasForTypeCode(code);
  if (t !== 0) return t;
  return biasForColor(r, g, b);
}

// sRGB, transparent/opacity según el alfa del IFC.
// El sesgo de profundidad SOLO se aplica a los grupos con bias (puertas,
// ventanas, losas, techos): separa superficies coplanares del IFC sin mover
// nada visible (unos pocos milímetros en el buffer de profundidad).
function makeBIMMaterial(ifcColor, bias = 0) {
  const alpha = ifcColor[3] < 0.999 ? ifcColor[3] : 1;
  const col = new THREE.Color();
  col.setRGB(ifcColor[0], ifcColor[1], ifcColor[2], THREE.SRGBColorSpace);
  const mat = new THREE.MeshLambertMaterial({
    color: col,
    transparent: alpha < 0.99,
    opacity: alpha,
    // Capa base (bias 0): se dibuja primero y NO escribe profundidad, para que
    // el acabado de color (bias>0) gane siempre y no haya z-fighting de capas
    // coplanares. Donde no hay acabado, la base rellena el muro.
    depthWrite: bias !== 0,
    depthTest: true,
    side: THREE.DoubleSide,
    // Normales por cara: evita parches triangulares de luz cuando el IFC trae
    // normales por vértice inconsistentes (se veía como "deformación").
    flatShading: true
  });
  if (bias !== 0) {
    mat.polygonOffset = true;
    // OJO: la proyección de MapLibre usa profundidad invertida; aquí el signo
    // POSITIVO acerca la superficie a la cámara (validado en B1.ifc).
    // ±8 unidades ≈ 6 mm a 50 m: suficiente para separar capas coplanares.
    mat.polygonOffsetFactor = Math.sign(bias) * Math.min(4, Math.abs(bias) * 2);
    mat.polygonOffsetUnits = bias * 8;
  }
  mat.userData.ifcBias = bias;
  mat.userData.baseOpacity = alpha; // usado por el fundido de entrada
  return mat;
}

// Reconstruye el Group Three.js desde una entrada de caché (sin tocar web-ifc)
function rebuildGroupFromCache(entry, edgesOn = true) {
  const group = new THREE.Group();
  group.userData.propsCache = new Map(entry.props || []);
  let edgeBudget = EDGE_BUDGET_TOTAL_PER_MODEL;
  for (const part of (entry.groups || [])) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3));
    if (part.indices && part.indices.length) {
      geo.setIndex(new THREE.BufferAttribute(part.indices, 1));
    }
    geo.setAttribute('expressID', new THREE.BufferAttribute(part.expressIDs, 1));
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    const mesh = new THREE.Mesh(geo, makeBIMMaterial(part.color, part.bias || 0));
    mesh.userData.modelID = -1; // modelo no abierto: inspector usa propsCache
    mesh.userData.ifcColor = part.color.slice();
    mesh.userData.ifcBias = part.bias || 0;
    mesh.renderOrder = (part.bias || 0) === 0 ? -1 : 0;
    group.add(mesh);

    // Aristas también en modelos restaurados desde caché
    const triCount = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
    if (triCount <= EDGE_MAX_TRIS_PER_MESH && edgeBudget > 0) {
      try {
        const edgesGeo = new THREE.EdgesGeometry(geo, EDGE_THRESHOLD_DEG);
        const lines = new THREE.LineSegments(edgesGeo, getEdgeLineMaterial());
        lines.userData.isEdges = true;
        lines.visible = edgesOn;
        mesh.add(lines);
        edgeBudget -= triCount;
      } catch (e) { /* sin aristas aprovechables */ }
    }
  }
  return group;
}

// ── Pool de Workers de parseo (paralelismo real sin bloquear UI) ────────────
const WORKER_POOL_SIZE = Math.min(2, Math.max(1, (navigator.hardwareConcurrency || 2) >= 4 ? 2 : 1));
const workerPool = [];
let workerSeq = 1;

function createWorkerSlot(index) {
  const slot = {
    index,
    worker: null,
    pending: new Map(),
  };
  const w = new Worker(new URL('./ifc-parse.worker.js', import.meta.url), { type: 'module' });
  w.onmessage = (e) => {
    const p = slot.pending.get(e.data.id);
    if (!p) return;
    slot.pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data);
    else p.reject(new Error(e.data.error || 'Error desconocido en el worker'));
  };
  w.onerror = (ev) => {
    slot.pending.forEach(p => p.reject(new Error('Worker caído: ' + (ev.message || ''))));
    slot.pending.clear();
    workerPool[index] = null;
  };
  slot.worker = w;
  workerPool[index] = slot;
  return slot;
}

function acquireWorkerSlot() {
  for (let i = 0; i < WORKER_POOL_SIZE; i++) {
    if (!workerPool[i]) return createWorkerSlot(i);
  }
  let best = workerPool[0];
  for (let i = 1; i < WORKER_POOL_SIZE; i++) {
    if (workerPool[i].pending.size < best.pending.size) best = workerPool[i];
  }
  return best;
}

function parseInWorker(bytes, name) {
  return new Promise((resolve, reject) => {
    try {
      const slot = acquireWorkerSlot();
      const id = workerSeq++;
      slot.pending.set(id, { resolve, reject });
      // Transferible zero-copy: evita clonar buffers de 10-100 MB en postMessage.
      // Si el worker falla, el llamador recupera los bytes vía retryFetch/sourceFile.
      slot.worker.postMessage({ id, type: 'parse', buffer: bytes, name }, [bytes.buffer]);
    } catch (e) {
      reject(e);
    }
  });
}

// ── Convertir geometría IFC a BufferGeometry de Three.js Ultra Rápido ───────
function ifcGeomToThree(geometry) {
  const vf = geometry.GetVertexData();
  const vfSize = geometry.GetVertexDataSize();
  const idxPtr = geometry.GetIndexData();
  const idxSize = geometry.GetIndexDataSize();

  const vertexData = ifcAPI.GetVertexArray(vf, vfSize);
  const indexData  = ifcAPI.GetIndexArray(idxPtr, idxSize);

  const numVertices = vfSize / 6;
  const positions = new Float32Array(numVertices * 3);
  const normals   = new Float32Array(numVertices * 3);

  for (let i = 0, p = 0; i < vfSize; i += 6, p += 3) {
    positions[p]     = vertexData[i];
    positions[p + 1] = vertexData[i + 1];
    positions[p + 2] = vertexData[i + 2];
    normals[p]       = vertexData[i + 3];
    normals[p + 1]   = vertexData[i + 4];
    normals[p + 2]   = vertexData[i + 5];
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal',   new THREE.BufferAttribute(normals,   3));
  geo.setIndex(new THREE.BufferAttribute(indexData, 1));
  return geo;
}

// ── Textos de anotación ─────────────────────────────────────────────────────
// Se renderizan tal cual vienen en el IFC (sin tratamiento especial).

// ── Aristas arquitectónicas (nitidez/belleza) con presupuesto por modelo ────
const EDGE_THRESHOLD_DEG = 30;
const EDGE_MAX_TRIS_PER_MESH = 220000;
const EDGE_BUDGET_TOTAL_PER_MODEL = 1400000;
let edgeBudgetRemaining = EDGE_BUDGET_TOTAL_PER_MODEL; // se reinicia en cada loadIFC
let _edgeLineMat = null;
function getEdgeLineMaterial() {
  if (!_edgeLineMat) {
    _edgeLineMat = new THREE.LineBasicMaterial({ color: 0x2b3442, transparent: true, opacity: 0.5 });
  }
  return _edgeLineMat;
}

// ── Parsear modelo IFC → Group Three.js Optimizado (Merge por Material) ─────
function loadIFC(buffer, cacheMeta = null) {
  // ── Guardia anti-HTML: si el servidor devolvió el fallback del SPA ────────
  // (archivo IFC inexistente en local/dev), web-ifc revienta con un críptico
  // "memory access out of bounds" al intentar parsear HTML como IFC.
  // Todo IFC real empieza por ISO-10303-21.
  try {
    const view = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const head = view.subarray(0, 24);
    let txt = '';
    for (let i = 0; i < head.length; i++) txt += String.fromCharCode(head[i]);
    if (txt.indexOf('ISO-10303-21') < 0) {
      throw new Error('el contenido no es un IFC (¿el servidor devolvió HTML del SPA? Archivo inexistente)');
    }
  } catch (e) {
    if (String(e?.message || e).indexOf('no es un IFC') >= 0) throw e;
    /* sin vista previa posible: se intenta igual */
  }
  const loaderSettings = { OPTIMIZE_PROFILES: false, COORDINATE_TO_ORIGIN: false, USE_FAST_BOOLS: false };
  let modelID;
  try {
    modelID = ifcAPI.OpenModel(buffer, loaderSettings);
  } catch (e) {
    throw new Error(`OpenModel falló: ${e.message || e}`);
  }
  if (modelID === undefined || modelID === null || modelID < 0) {
    throw new Error('OpenModel devolvió ID inválido');
  }

  // Georref primero: define el punto (siteOrigin) que se restará a CADA VÉRTICE.
  // Así los buffers quedan en magnitudes pequeñas (precisión Float32 milimétrica,
  // geometría nítida) sin alterar NI UNA MILLONÉSIMA el posicionamiento absoluto:
  // es la misma traslación rígida del pipeline original, aplicada antes de subir
  // los vértices a la GPU en lugar de después.
  const georef = extractGeoref(modelID);
  let siteOffset = null;
  if (georef?.siteOrigin) {
    siteOffset = {
      x: -georef.siteOrigin.easting,
      y: -Number(georef.siteOrigin.alt) || 0,
      z:  georef.siteOrigin.northing
    };
  }

  // Reiniciar presupuesto de aristas para este modelo
  edgeBudgetRemaining = EDGE_BUDGET_TOTAL_PER_MODEL;

  // Agrupador de geometrías por clave de color RGBA + sesgo de profundidad
  const geomsByColor = new Map();
  const propsCache = new Map();
  const typeCodeCache = new Map();
  const flatMat4 = new THREE.Matrix4();
  let totalSubGeoms = 0;

  const typeCodeOf = (expressID) => {
    if (!typeCodeCache.has(expressID)) {
      let code = 0;
      try { code = ifcAPI.GetLineType(modelID, expressID); } catch (_) {}
      typeCodeCache.set(expressID, code);
    }
    return typeCodeCache.get(expressID);
  };

  ifcAPI.StreamAllMeshes(modelID, (ifcMesh) => {
    try {
      const placed = ifcMesh.geometries;
      const expressID = ifcMesh.expressID;
      const typeCode = typeCodeOf(expressID);

      // Extraer propiedades básicas del elemento para el inspector 3D
      try {
        if (!propsCache.has(expressID)) {
          const rawProps = ifcAPI.GetLine(modelID, expressID, true);
          if (rawProps) {
            propsCache.set(expressID, {
              type: rawProps.type,
              Name: rawProps.Name,
              LongName: rawProps.LongName,
              GlobalId: rawProps.GlobalId,
              ObjectType: rawProps.ObjectType,
              Tag: rawProps.Tag,
              Description: rawProps.Description
            });
          }
        }
      } catch (e) {}

      for (let i = 0; i < placed.size(); i++) {
        try {
          const pg = placed.get(i);
          const geom = ifcAPI.GetGeometry(modelID, pg.geometryExpressID);
          if (!geom) continue;

          const color = pg.color;
          const colorKey = `${color.x.toFixed(3)},${color.y.toFixed(3)},${color.z.toFixed(3)},${color.w.toFixed(3)}`;
          const bias = biasForElement(typeCode, color.x, color.y, color.z);
          const groupKey = `${colorKey}|${bias}`;

          const threeGeo = ifcGeomToThree(geom);
          threeGeo.applyMatrix4(flatMat4.fromArray(pg.flatTransformation));
          if (siteOffset) threeGeo.translate(siteOffset.x, siteOffset.y, siteOffset.z);

          // Asignar expressID como atributo de buffer para picking instantáneo
          const vertCount = threeGeo.attributes.position.count;
          const expressAttr = new Float32Array(vertCount).fill(expressID);
          threeGeo.setAttribute('expressID', new THREE.BufferAttribute(expressAttr, 1));

          if (!geomsByColor.has(groupKey)) {
            geomsByColor.set(groupKey, {
              color: [color.x, color.y, color.z, color.w],
              bias,
              geoms: []
            });
          }
          geomsByColor.get(groupKey).geoms.push(threeGeo);
          totalSubGeoms++;

          geom.delete();
        } catch (geomErr) {
          // Ignorar geometría no soportada
        }
      }
    } catch (e) {}
  });

  // ── Fusionar geometrías por material (Reduce draw calls en un 95-99%) ──────
  const group = new THREE.Group();
  group.userData.propsCache = propsCache;

  for (const [key, data] of geomsByColor.entries()) {
    if (!data.geoms || data.geoms.length === 0) continue;

    let mergedGeo;
    if (data.geoms.length === 1) {
      mergedGeo = data.geoms[0];
    } else {
      mergedGeo = mergeGeometries(data.geoms, false);
      data.geoms.forEach(g => g.dispose());
    }

    if (!mergedGeo) continue;

    mergedGeo.computeBoundingSphere();
    mergedGeo.computeBoundingBox();

    const mergedMesh = new THREE.Mesh(mergedGeo, makeBIMMaterial(data.color, data.bias || 0));
    // Color IFC original (con alpha) para serializar la caché fiel al archivo
    mergedMesh.userData.ifcColor = data.color.slice();
    mergedMesh.userData.ifcBias = data.bias || 0;
    mergedMesh.renderOrder = (data.bias || 0) === 0 ? -1 : 0;
    mergedMesh.userData.modelID = modelID;
    group.add(mergedMesh);

    // ── Aristas arquitectónicas: marcan bordes vivos y siluetas (belleza) ────
    const triCount = (mergedGeo.index ? mergedGeo.index.count : mergedGeo.attributes.position.count) / 3;
    if (triCount <= EDGE_MAX_TRIS_PER_MESH && edgeBudgetRemaining > 0) {
      try {
        const edgesGeo = new THREE.EdgesGeometry(mergedGeo, EDGE_THRESHOLD_DEG);
        const lines = new THREE.LineSegments(edgesGeo, getEdgeLineMaterial());
        lines.userData.isEdges = true;
        lines.visible = state.edges !== false;
        mergedMesh.add(lines);
        edgeBudgetRemaining -= triCount;
      } catch (e) { /* geometría sin aristas aprovechables */ }
    }
  }

  console.log(`[IFC Ultra-Rápido] Sub-mallas: ${totalSubGeoms} → Mallas fusionadas: ${group.children.length}`);

  // ── Guardar en caché estilo Fragments: procesado UNA sola vez ──────────────
  if (cacheMeta) {
    cachePut({
      key: cacheMeta.key,
      name: cacheMeta.name,
      ts: Date.now(),
      georef,
      groups: group.children
        .filter(m => m.isMesh)
        .map(m => ({
          color: m.userData.ifcColor,
          bias: m.userData.ifcBias || 0,
          positions: m.geometry.attributes.position.array,
          normals: m.geometry.attributes.normal.array,
          indices: m.geometry.index ? m.geometry.index.array : null,
          expressIDs: m.geometry.attributes.expressID.array
        })),
      props: Array.from(propsCache.entries())
    }).catch(() => {});
  }

  return { group, modelID, georef };
}


// ── Convertir coordenadas UTM → WGS84 (Algoritmo Karney) ────────────────────
function utmToWgs84(easting, northing, zone, isSouth) {
  const a  = 6378137.0;
  const f  = 1 / 298.257223563;
  const e2 = 2 * f - f * f;
  const k0 = 0.9996;

  const x = easting - 500000;
  const y = isSouth ? northing - 10000000 : northing;

  const M = y / k0;
  const mu = M / (a * (1 - e2/4 - 3*e2*e2/64 - 5*e2*e2*e2/256));

  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));

  const phi1 = mu
    + (3*e1/2 - 27*e1*e1*e1/32) * Math.sin(2*mu)
    + (21*e1*e1/16 - 55*e1*e1*e1*e1/32) * Math.sin(4*mu)
    + (151*e1*e1*e1/96) * Math.sin(6*mu)
    + (1097*e1*e1*e1*e1/512) * Math.sin(8*mu);

  const N1  = a / Math.sqrt(1 - e2 * Math.sin(phi1)*Math.sin(phi1));
  const T1  = Math.tan(phi1) * Math.tan(phi1);
  const C1  = e2 / (1 - e2) * Math.cos(phi1)*Math.cos(phi1);
  const R1  = a * (1 - e2) / Math.pow(1 - e2*Math.sin(phi1)*Math.sin(phi1), 1.5);
  const D   = x / (N1 * k0);

  const lat = phi1 - (N1 * Math.tan(phi1) / R1) * (
    D*D/2
    - (5 + 3*T1 + 10*C1 - 4*C1*C1 - 9*e2/(1-e2)) * D*D*D*D/24
    + (61 + 90*T1 + 298*C1 + 45*T1*T1 - 252*e2/(1-e2) - 3*C1*C1) * D*D*D*D*D*D/720
  );

  const lon0 = (zone - 1) * 6 - 180 + 3;
  const lon  = (lon0 * Math.PI/180) + (
    D
    - (1 + 2*T1 + C1) * D*D*D/6
    + (5 - 2*C1 + 28*T1 - 3*C1*C1 + 8*e2/(1-e2) + 24*T1*T1) * D*D*D*D*D/120
  ) / Math.cos(phi1);

  return {
    lat: lat * 180 / Math.PI,
    lng: lon * 180 / Math.PI
  };
}

// ── Parsear formato sexagesimal IFC ─────────────────────────────────────────
function ifcDmsToDecimal(rawVal) {
  if (!rawVal) return null;
  let arr = null;

  if (Array.isArray(rawVal)) {
    arr = rawVal.map(v => typeof v === 'object' && v !== null ? (v.value ?? 0) : Number(v));
  } else if (typeof rawVal === 'object') {
    if (Array.isArray(rawVal.value)) {
      arr = rawVal.value.map(v => typeof v === 'object' && v !== null ? (v.value ?? 0) : Number(v));
    } else if (typeof rawVal.value === 'number') {
      return rawVal.value;
    } else {
      arr = Object.values(rawVal).map(v => typeof v === 'object' && v !== null ? (v.value ?? 0) : Number(v));
    }
  } else if (typeof rawVal === 'number') {
    return rawVal;
  }

  if (!arr || arr.length < 3) return null;
  const [deg, min, sec, millionths = 0] = arr;
  if (isNaN(deg) || isNaN(min) || isNaN(sec)) return null;

  const sign = deg < 0 || (deg === 0 && min < 0) || (deg === 0 && min === 0 && sec < 0) ? -1 : 1;
  return sign * (Math.abs(deg) + Math.abs(min) / 60 + (Math.abs(sec) + Math.abs(millionths || 0) / 1e6) / 3600);
}

// ── Extraer georreferenciación nativa del archivo IFC ────────────────────────
// Convención del proyecto: todos los IFC son UTM zona 19 Sur (EPSG:32719).
function extractGeoref(modelID) {
  try {
    const mapConvIDs = ifcAPI.GetLineIDsWithType(modelID, WebIFC.IFCMAPCONVERSION);
    const crsIDs     = ifcAPI.GetLineIDsWithType(modelID, WebIFC.IFCPROJECTEDCRS);
    const siteIDs    = ifcAPI.GetLineIDsWithType(modelID, WebIFC.IFCSITE);

    let crsName = '';
    let eastings = 0;
    let northings = 0;
    let orthoHeight = 0;

    if (mapConvIDs && mapConvIDs.size() > 0) {
      const mcLine = ifcAPI.GetLine(modelID, mapConvIDs.get(0), true);
      eastings    = mcLine.Eastings?.value    ?? (typeof mcLine.Eastings === 'number' ? mcLine.Eastings : 0);
      northings   = mcLine.Northings?.value   ?? (typeof mcLine.Northings === 'number' ? mcLine.Northings : 0);
      orthoHeight = mcLine.OrthogonalHeight?.value ?? (typeof mcLine.OrthogonalHeight === 'number' ? mcLine.OrthogonalHeight : 0);
    }

    if (crsIDs && crsIDs.size() > 0) {
      const crs = ifcAPI.GetLine(modelID, crsIDs.get(0), true);
      crsName = crs.Name?.value || (typeof crs.Name === 'string' ? crs.Name : '');
    }

    console.log('[IFC Georef] CRS:', crsName, '| Eastings:', eastings, '| Northings:', northings);

    if (siteIDs && siteIDs.size() > 0) {
      const siteFlat = ifcAPI.GetLine(modelID, siteIDs.get(0), true);
      const sitePlacement = getSitePlacementPoint(modelID, siteFlat);

      if (sitePlacement) {
        const easting  = sitePlacement.x + eastings;
        const northing = sitePlacement.y + northings;
        const alt      = sitePlacement.z + orthoHeight;

        console.log('[IFC Georef] Punto de emplazamiento del sitio:', { easting, northing, alt });

        // Zona/hemisferio: se respeta el CRS declarado si se puede parsear;
        // por convención del proyecto, el default es zona 19 Sur (EPSG:32719).
        let zone = 19;
        let isSouth = true;
        const zoneMatch = crsName.match(/Zone\s*(\d+)/i) || crsName.match(/EPSG:32[67](\d\d)/i);
        if (zoneMatch) zone = parseInt(zoneMatch[1]);
        if (/north/i.test(crsName)) isSouth = false;

        if (zoneMatch || (easting > 100000 && northing > 1000000)) {
          const wgs = utmToWgs84(easting, northing, zone, isSouth);
          console.log('[IFC Georef] Coordenadas UTM→WGS84:', wgs.lat, wgs.lng, 'Elevación:', alt);

          if (Number.isFinite(wgs.lat) && Number.isFinite(wgs.lng) && (Math.abs(wgs.lat) > 0.001 || Math.abs(wgs.lng) > 0.001)) {
            return {
              lat: wgs.lat,
              lng: wgs.lng,
              alt: alt,
              rotation: 0, // Orientación nativa original al Norte de cuadrícula
              siteOrigin: { easting, northing, alt },
              source: `IfcSite UTM ${crsName || `Zona ${zone}${isSouth ? 'S' : 'N'} (EPSG:32719)`}`,
              crs: crsName || 'EPSG:32719'
            };
          }
        }
      }

      // Fallback a RefLatitude/RefLongitude
      if (siteFlat.RefLatitude && siteFlat.RefLongitude) {
        const lat = ifcDmsToDecimal(siteFlat.RefLatitude);
        const lon = ifcDmsToDecimal(siteFlat.RefLongitude);
        if (lat !== null && lon !== null && Number.isFinite(lat) && Number.isFinite(lon) && (Math.abs(lat) > 0.001 || Math.abs(lon) > 0.001)) {
          const alt = siteFlat.RefElevation?.value ?? orthoHeight;
          return {
            lat,
            lng: lon,
            alt,
            rotation: 0,
            source: 'IfcSite RefLatitude/RefLongitude',
            crs: 'WGS84'
          };
        }
      }
    }
  } catch (err) {
    console.warn('[IFC Georef] Error extrayendo georreferenciación:', err);
  }
  return null;
}

// ── Obtener punto cartesiano del placement del sitio ───────────────────────────
function getSitePlacementPoint(modelID, site) {
  try {
    if (!site) return null;

    let placement = site.ObjectPlacement;
    if (typeof placement === 'number' || (placement && typeof placement.value === 'number' && !placement.RelativePlacement)) {
      const pid = typeof placement === 'number' ? placement : placement.value;
      placement = ifcAPI.GetLine(modelID, pid, true);
    }

    if (!placement) return null;

    let axis2 = placement.RelativePlacement;
    if (typeof axis2 === 'number' || (axis2 && typeof axis2.value === 'number' && !axis2.Location)) {
      const aid = typeof axis2 === 'number' ? axis2 : axis2.value;
      axis2 = ifcAPI.GetLine(modelID, aid, true);
    }

    if (!axis2) return null;

    let loc = axis2.Location;
    if (typeof loc === 'number' || (loc && typeof loc.value === 'number' && !loc.Coordinates)) {
      const lid = typeof loc === 'number' ? loc : loc.value;
      loc = ifcAPI.GetLine(modelID, lid, true);
    }

    let x = 0, y = 0, z = 0;
    if (loc && loc.Coordinates) {
      const rawCoords = Array.isArray(loc.Coordinates) ? loc.Coordinates : Object.values(loc.Coordinates);
      const coords = rawCoords.map(c => {
        if (typeof c === 'number') return c;
        if (typeof c === 'object' && c !== null) return c.value ?? 0;
        return Number(c) || 0;
      });
      x = coords[0] || 0;
      y = coords[1] || 0;
      z = coords[2] || 0;
    }

    return { x, y, z };
  } catch (e) {
    console.warn('[IFC Georef] getSitePlacementPoint error:', e);
  }
  return null;
}

// ── Mostrar propiedades IFC reales en el panel ─────────────────────────────
async function showPropertiesForMesh(mesh, expressIDOverride = null) {
  let expressID = expressIDOverride ?? mesh.userData.expressID;
  const { modelID } = mesh.userData;

  // Intentar obtener de la cache del grupo (modelo fusionado)
  const propsCache = mesh.parent?.userData?.propsCache;
  let props = null;

  if (propsCache && expressID !== undefined && propsCache.has(expressID)) {
    props = propsCache.get(expressID);
  } else if (ifcAPI && modelID !== undefined && expressID !== undefined) {
    try {
      if (typeof ifcAPI.GetLine === 'function') {
        props = ifcAPI.GetLine(modelID, expressID, true);
      }
    } catch (err) {}
  }

  if (!props && expressID) {
    props = { type: 'Elemento IFC', Name: { value: `Elemento #${expressID}` }, expressID };
  }

  if (!props) return null;

  try {
    const panel = document.getElementById('props-panel');
    const empty = document.getElementById('props-empty');
    const body  = document.getElementById('props-body');

    if (empty) empty.classList.add('hidden');
    if (panel) panel.classList.remove('hidden');

    let typeStr = 'Elemento IFC';
    if (props.type) {
      typeStr = typeof props.type === 'number' ? `IFC_TYPE_${props.type}` : String(props.type);
    }
    const badgeEl = document.getElementById('props-type-badge');
    const nameEl  = document.getElementById('props-name');
    const guidEl  = document.getElementById('props-guid');

    if (badgeEl) badgeEl.innerText = typeStr;
    if (nameEl)  nameEl.innerText  = props.Name?.value || props.LongName?.value || props.Name || 'Sin nombre';
    if (guidEl)  guidEl.innerText  = props.GlobalId?.value || props.GlobalId || `ID: #${expressID || '—'}`;

    if (body) {
      body.innerHTML = '';
      const skipKeys = new Set(['type', 'expressID', 'GlobalId']);
      for (const [key, val] of Object.entries(props)) {
        if (skipKeys.has(key) || val === null || val === undefined) continue;
        let display = '';
        if (typeof val === 'object') {
          display = val.value !== undefined ? String(val.value) : JSON.stringify(val);
        } else {
          display = String(val);
        }
        if (display.length > 80) display = display.substring(0, 77) + '…';
        const row = document.createElement('div');
        row.className = 'prop-row';
        row.innerHTML = `<span class="prop-key">${escHtml(key)}</span><span class="prop-val">${escHtml(display)}</span>`;
        body.appendChild(row);
      }
    }

    return props;
  } catch (err) {
    console.warn('No se pudieron mostrar propiedades:', err);
    return null;
  }
}

// ── Mostrar Popup Interactivo con imágenes de la vivienda ───────────────────
function showBIMPopup(state, mesh, lngLat, props) {
  if (currentBIMPopup) {
    currentBIMPopup.remove();
    currentBIMPopup = null;
  }

  const { expressID } = mesh.userData;
  const rawType = props?.type ? (typeof props.type === 'number' ? `IFC_TYPE_${props.type}` : String(props.type)) : 'Elemento IFC';
  const elementName = props?.Name?.value || props?.LongName?.value || props?.Name || `Elemento #${expressID || '3D'}`;

  // Buscar nombre del modelo contenedor
  let modelName = 'Vivienda Andina Modelo';
  let parent = mesh.parent;
  while (parent) {
    if (parent.name) { modelName = parent.name; break; }
    parent = parent.parent;
  }

  const container = document.createElement('div');
  container.className = 'bim-popup-card';
  container.innerHTML = `
    <div class="bim-popup-media">
      <img id="popup-hero-img" src="${BASE}/images/vivienda_andahuaylillas.jpg" alt="Vivienda Andahuaylillas" class="bim-popup-img" />
      <div class="bim-popup-badge-overlay">
        <span class="bim-popup-tag">BIM 3D</span>
        <span class="bim-popup-status">Concluido</span>
      </div>
      <div class="bim-popup-gallery-nav">
        <button type="button" class="gallery-pill active" onclick="window.switchPopupPhoto('${BASE}/images/vivienda_andahuaylillas.jpg', this)">Exterior</button>
        <button type="button" class="gallery-pill" onclick="window.switchPopupPhoto('${BASE}/images/vivienda_interior.jpg', this)">Interior</button>
      </div>
    </div>
    <div class="bim-popup-body">
      <div class="bim-popup-header">
        <span class="bim-popup-type">${escHtml(rawType)}</span>
        <h3 class="bim-popup-title">${escHtml(elementName)}</h3>
        <p class="bim-popup-sub">${escHtml(modelName)}</p>
      </div>
      <div class="bim-popup-chips">
        <span class="chip">📍 Andahuaylillas</span>
        <span class="chip">⛰️ 3,150 msnm</span>
        <span class="chip">📐 Escala 1:1</span>
      </div>
      <div class="bim-popup-actions">
        <button type="button" class="btn btn-primary btn-sm" id="btn-popup-inspect">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/></svg>
          Ficha Técnica
        </button>
        <button type="button" class="btn btn-outline btn-sm" id="btn-popup-focus">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13"><circle cx="12" cy="12" r="10"/><line x1="22" y1="12" x2="18" y2="12"/><line x1="6" y1="12" x2="2" y2="12"/><line x1="12" y1="6" x2="12" y2="2"/><line x1="12" y1="22" x2="12" y2="18"/></svg>
          Enfocar
        </button>
      </div>
    </div>
  `;

  // Attach handlers
  const btnInspect = container.querySelector('#btn-popup-inspect');
  if (btnInspect) {
    btnInspect.addEventListener('click', () => {
      const sidebar = document.getElementById('sidebar');
      if (sidebar && sidebar.classList.contains('collapsed')) {
        sidebar.classList.remove('collapsed');
      }
    });
  }

  const btnFocus = container.querySelector('#btn-popup-focus');
  if (btnFocus) {
    btnFocus.addEventListener('click', () => {
      state.map.easeTo({
        center: [lngLat.lng, lngLat.lat],
        zoom: 19.5,
        pitch: 68,
        bearing: -15,
        duration: 1400
      });
    });
  }

  currentBIMPopup = new maplibregl.Popup({
    closeButton: true,
    closeOnClick: false,
    offset: 15
  })
    .setLngLat([lngLat.lng, lngLat.lat])
    .setDOMContent(container)
    .addTo(state.map);
}

// ── Actualizar panel de georef con valores automáticos ────────────────────────
function applyGeorefToUI(georef) {
  const latInput = document.getElementById('input-lat');
  const lngInput = document.getElementById('input-lng');
  const altInput = document.getElementById('input-alt');
  const rotInput = document.getElementById('input-rotation');
  const rotSlider = document.getElementById('slider-rotation');
  const scaleInput = document.getElementById('input-scale');
  const scaleSlider = document.getElementById('slider-scale');

  if (latInput && Number.isFinite(georef.lat)) latInput.value = georef.lat.toFixed(6);
  if (lngInput && Number.isFinite(georef.lng)) lngInput.value = georef.lng.toFixed(6);
  if (altInput) altInput.value = '0';
  if (rotInput) rotInput.value = '0';
  if (rotSlider) rotSlider.value = '0';
  if (scaleInput) scaleInput.value = '1';
  if (scaleSlider) scaleSlider.value = '1';

  // Badge "Georref IFC detectada" eliminado — los campos del formulario se siguen
  // rellenando automáticamente (lat, lng), solo se omite el aviso visual.
}

// ── Setup IFC Loader ────────────────────────────────────────────────────────
// ifcCatalog: array de { file, name, src, category, group, sizeMB, autoLoad }
export function setupIFCLoader(state, updateUIStats, ifcCatalog = []) {
  const fileInput      = document.getElementById('file-input');
  const btnSelect      = document.getElementById('btn-select-file');
  const uploadZone     = document.getElementById('upload-zone');
  const loadingOverlay = document.getElementById('loading-overlay');
  const loadingMsg     = document.getElementById('loading-msg');
  const progressBar    = document.getElementById('progress-bar');

  let isBatchLoading = false;
  let cancelBatchRequested = false;
  let pendingLoads = [];              // { entry, opts }
  // Contadores que atraviesan relanzados de la cola (ver final de runQueue):
  // así no se pierden toasts ni el "Ajustar vista" si el usuario reactiva el
  // Conjunto 3D mientras aún cargaba un modelo.
  let acumulado = { loaded: 0, errors: 0 };
  let fitPendiente = false;
  const activeKeys = new Set();       // modelos que se están cargando ahora
  const failedKeys = new Set();       // modelos que fallaron (404, parseo, etc.)
  const prefetchMap = new Map();
  let progressState = {
    running: false, total: 0, done: 0, loaded: 0, errors: 0,
    current: null, cancelled: false, failed: []
  };

  state.ifcLoadingKeys = activeKeys;
  state.ifcFailedKeys = failedKeys;
  state.ifcProgress = progressState;
  state.conjuntoAutoloadCancelled = false;

  // ── La zona de subida SOLO se muestra con sesión iniciada ────────────────
  // (los visitantes pueden explorar capas y catálogo, pero no subir IFC)
  const updateUploadVisibility = () => {
    const authed = !!getSession();
    uploadZone.classList.toggle('hidden', !authed);
  };
  updateUploadVisibility();
  window.addEventListener('bim-auth-changed', updateUploadVisibility);

  const ensureAuthForUpload = () => {
    if (getSession()) return true;
    showToast('🔒 Inicia sesión para cargar IFC', 'warning');
    document.getElementById('auth-chip-btn')?.click();
    return false;
  };

  // ── Identidad estable de un modelo del catálogo ───────────────────────────
  // No comparar por nombre: "A2.ifc" ≠ "Manzana A". Usamos código de registro,
  // src o archivo, que no cambian aunque el nombre visible se edite.
  function entryKey(entry) {
    return String(entry?.codigoRegistro || entry?.src || entry?.file || entry?.name || '').trim();
  }

  function isInvalidEntry(entry) {
    if (!entry?.src) return true;
    if (String(entry.src).includes('undefined')) return true;
    if (String(entry.file || '').includes('undefined')) return true;
    return false;
  }

  function isEntryLoaded(entry) {
    const key = entryKey(entry);
    if (!key) return false;
    return state.models.some(g =>
      g.userData?.srcKey === key ||
      (entry.codigoRegistro && g.userData?.codigoRegistro === entry.codigoRegistro) ||
      (entry.file && g.userData?.file === entry.file) ||
      (entry.src && g.userData?.src === entry.src)
    );
  }

  function entryCacheKey(entry) {
    if (!entry?.versionHash) return null;
    return `${entry.file || entry.name}|${entry.versionHash}|pv5`;
  }

  function sortForAutoload(entries) {
    const order = { manzanas: 1, modulos: 2, zonas: 3, general: 4 };
    return entries.slice().sort((a, b) => {
      const ga = order[a.group] || 9, gb = order[b.group] || 9;
      if (ga !== gb) return ga - gb;
      return (Number(a.sizeMB) || 0) - (Number(b.sizeMB) || 0);
    });
  }

  function selectInitialAutoloadEntries(catalog) {
    const valid = (Array.isArray(catalog) ? catalog : []).filter(
      e => e && e.estado !== 'archivado' && !isInvalidEntry(e)
    );
    if (!valid.length) return [];
    const explicit = valid.filter(e => e.autoLoad === true);
    if (explicit.length) return sortForAutoload(explicit);
    const manzanas = valid.filter(e => e.group === 'manzanas');
    const pool = manzanas.length ? manzanas : valid;
    return sortForAutoload(pool).slice(0, INITIAL_AUTOLOAD_LIMIT);
  }
  state.selectInitialAutoloadEntries = selectInitialAutoloadEntries;

  function emitProgress(extra = {}) {
    Object.assign(progressState, extra);
    progressState.failed = [...failedKeys];
    state.ifcProgress = progressState;
    window.dispatchEvent(new CustomEvent('bim-ifc-progress', {
      detail: {
        ...progressState,
        loadedModels: state.models.length,
        catalogTotal: ifcCatalog.length
      }
    }));
  }

  function prefetchEntry(entry) {
    const key = entryKey(entry);
    if (!key || prefetchMap.has(key) || isEntryLoaded(entry)) return;
    const p = fetch(resolveSrc(entry.src))
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        // Fallback del SPA: si el IFC no existe, Apache/Vite devuelven el
        // index.html con 200 → web-ifc crashea con "memory access out of bounds".
        const ct = (r.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) {
          throw new Error(`el servidor devolvió HTML (archivo inexistente): ${entry.file || entry.name}`);
        }
        return r.arrayBuffer();
      })
      .catch(err => {
        console.warn(`[IFC] Error descargando ${entry.name}:`, err?.message || err);
        throw err;
      });
    // Marca el rechazo como consumido: si nadie llega a hacer await (p.ej.
    // la cola se detiene), el navegador no lo reporta como excepción.
    p.catch(() => {});
    prefetchMap.set(key, p);
  }

  async function fetchEntryBuffer(entry) {
    const key = entryKey(entry);
    prefetchEntry(entry);
    const promise = prefetchMap.get(key);
    try {
      return await promise;
    } finally {
      prefetchMap.delete(key);
    }
  }

  function fitToConjunto() {
    const coords = state.models
      .map(g => g.userData?.geoCenter || g.userData?.anchor)
      .filter(c => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]));
    if (!coords.length) {
      showToast('Todavía no hay modelos cargados para encuadrar', 'info');
      return false;
    }
    if (coords.length === 1) {
      state.map.flyTo({ center: coords[0], zoom: 18.4, pitch: 60, duration: 1200 });
      return true;
    }
    const bounds = coords.reduce(
      (b, c) => b.extend(c),
      new maplibregl.LngLatBounds(coords[0], coords[0])
    );
    state.map.fitBounds(bounds, {
      padding: { top: 70, bottom: 60, left: 60, right: 60 },
      maxZoom: 18.2,
      pitch: 55,
      duration: 1400
    });
    return true;
  }

  function setConjuntoVisible(visible) {
    state.conjuntoVisible = !!visible;
    for (const group of state.models) group.visible = !!visible;
    if (state.map) state.map.triggerRepaint();
    if (typeof updateUIStats === 'function') updateUIStats();
  }

  // ── Encolar modelos: sin duplicados, sin bloquear la interfaz ─────────────
  function enqueueLoad(items, opts = {}) {
    const unique = [];
    const seen = new Set();
    const queuedKeys = new Set(pendingLoads.map(p => entryKey(p.entry)));
    for (const entry of (Array.isArray(items) ? items : [])) {
      if (!entry || isInvalidEntry(entry)) continue;
      const key = entryKey(entry);
      if (!key || seen.has(key) || queuedKeys.has(key) || activeKeys.has(key) || isEntryLoaded(entry)) continue;
      seen.add(key);
      unique.push(entry);
    }
    if (!unique.length) {
      if (opts.fit) fitToConjunto();
      return 0;
    }
    pendingLoads.push(...unique.map(entry => ({ entry, opts })));
    // Si la cola se estaba DETENIENDO (cancelación en curso) y el usuario vuelve
    // a encolar —p. ej. reactiva el Conjunto 3D mientras aún cargaba un modelo—
    // se anula la detención: si no, la ronda en curso saldría del bucle dejando
    // los recién encolados sin procesar (la cola quedaba muerta).
    if (isBatchLoading && cancelBatchRequested) cancelBatchRequested = false;
    if (!isBatchLoading) {
      runQueue();
    } else {
      emitProgress({ total: progressState.done + activeKeys.size + pendingLoads.length });
    }
    return unique.length;
  }

  const CONCURRENCY = WORKER_POOL_SIZE;

  async function runQueue() {
    isBatchLoading = true;
    cancelBatchRequested = false;
    // El progreso es GLOBAL del catálogo (no solo de esta tanda): si el usuario
    // detiene y luego reanuda, el contador sigue en "13/61" y no vuelve a "1/49".
    const catalogSource = (typeof state.getActiveCatalog === 'function' && state.getActiveCatalog()) || ifcCatalog;
    const alreadyLoaded = catalogSource.filter(e => !isInvalidEntry(e) && isEntryLoaded(e)).length;
    progressState = {
      running: true, total: alreadyLoaded + pendingLoads.length, done: alreadyLoaded,
      loaded: 0,
      errors: 0, current: null, cancelled: false, failed: []
    };
    state.ifcProgress = progressState;
    emitProgress();

    let wantsFit = false;

    async function processItem({ entry, opts }) {
      if (opts?.fit) wantsFit = true;

      if (isEntryLoaded(entry)) {
        progressState.done++;
        emitProgress();
        return;
      }

      const key = entryKey(entry);
      activeKeys.add(key);
      failedKeys.delete(key);
      progressState.current = entry.name;
      progressState.total = progressState.done + activeKeys.size + pendingLoads.length;
      emitProgress();

      try {
        const preKey = entryCacheKey(entry);
        const cached = preKey ? await cacheGet(preKey) : null;
        if (cached && cached.groups?.length) {
          const group = rebuildGroupFromCache(cached, state.edges !== false);
          mountModelGroup({
            group,
            modelID: -1,
            georef: cached.georef || null,
            name: entry.name,
            isBatch: true,
            codigoRegistro: entry.codigoRegistro || null,
            file: entry.file || null,
            srcKey: key,
          });
          console.log(`[IFC Caché pre-descarga] "${entry.name}" restaurado sin HTTP`);
          progressState.loaded++;
        } else {
          const buffer = await fetchEntryBuffer(entry);
          await processBuffer(
            buffer,
            entry.name,
            true,                       // lote: sin overlay y sin avisos por modelo
            entry.codigoRegistro || null,
            entry.file || null,
            key,
            { preCacheKey: preKey, retryFetch: () => fetchEntryBuffer(entry) }
          );
          progressState.loaded++;
        }
      } catch (err) {
        console.warn(`[IFC] No se pudo cargar ${entry.name}:`, err?.message || err);
        progressState.errors++;
        failedKeys.add(key);
      } finally {
        activeKeys.delete(key);
        progressState.done++;
        if (activeKeys.size === 0) progressState.current = null;
        emitProgress();
      }
    }

    async function workerLoop() {
      while (pendingLoads.length && !cancelBatchRequested) {
        const nextItem = pendingLoads.shift();
        if (!nextItem) break;
        // Pre-descargar los siguientes en cola mientras se procesa el lote concurrente
        for (let i = 0; i < Math.min(4, pendingLoads.length); i++) {
          prefetchEntry(pendingLoads[i].entry);
        }
        await processItem(nextItem);
        await new Promise(r => requestAnimationFrame(r));
      }
    }

    const workers = Array.from({ length: CONCURRENCY }, () => workerLoop());
    await Promise.all(workers);

    const cancelled = cancelBatchRequested;
    const loaded = acumulado.loaded + progressState.loaded;
    const errors = acumulado.errors + progressState.errors;

    isBatchLoading = false;
    cancelBatchRequested = false;

    // Si mientras terminaba esta ronda se encolaron más modelos (el usuario
    // reactivó el Conjunto 3D), se relanza la cola en vez de darla por cerrada:
    // si no, esos modelos quedarían pendientes para siempre.
    if (pendingLoads.length) {
      acumulado = { loaded, errors };
      if (wantsFit) fitPendiente = true;
      runQueue();
      return;
    }

    acumulado = { loaded: 0, errors: 0 };
    emitProgress({ running: false, current: null, cancelled });

    if (loaded || errors) {
      if (cancelled) {
        showToast(`⏹ Carga detenida · ${loaded} modelos cargados`, 'info');
      } else {
        const suffix = errors ? ` · ${errors} no disponibles` : '';
        showToast(`⚡ Conjunto 3D: ${loaded} modelos cargados${suffix}`, loaded ? 'success' : 'warning');
      }
    }

    if (wantsFit || fitPendiente) {
      fitPendiente = false;
      if (!state._userMovedMap) {
        fitToConjunto();
      } else if (loaded) {
        showToast('⛶ Usa “Ajustar vista” para encuadrar el conjunto', 'info');
      }
    }
  }

  window.cancelBatchLoad = function () {
    cancelBatchRequested = true;
    state.conjuntoAutoloadCancelled = true;
    pendingLoads.length = 0;
    emitProgress({ total: progressState.done + activeKeys.size });
    showToast('Deteniendo la carga del conjunto…', 'info');
  };

  state.stopBatchLoad = window.cancelBatchLoad;
  state.fitToConjunto = fitToConjunto;
  state.setConjuntoVisible = setConjuntoVisible;
  state.isIfcEntryLoaded = isEntryLoaded;

  // ── Arranque rápido sin bloquear el hilo principal con WASM ───────────────
  // El WASM en hilo principal se inicializa de forma perezosa solo si el Worker
  // falla o no está disponible; la caché IndexedDB y los Workers arrancan directo.
  (async () => {
    const sb = document.getElementById('sb-status');
    if (sb) sb.innerText = 'Visor listo';

    try { await navigator.storage?.persist?.(); } catch (_) {}

    try {
      await Promise.race([
        Promise.resolve(state.catalogReady),
        new Promise(r => setTimeout(r, 1500))
      ]);
    } catch (_) {}

    if (state.conjuntoAutoloadCancelled) {
      console.log('[IFC] Carga automática cancelada por el usuario');
      return;
    }

    const live = typeof state.getActiveCatalog === 'function' ? state.getActiveCatalog() : null;
    const sourceCatalog = Array.isArray(live) && live.length
      ? live
      : ifcCatalog.filter(e => e?.estado !== 'archivado');
    const autoEntries = selectInitialAutoloadEntries(sourceCatalog);
    if (autoEntries.length) {
      const queued = enqueueLoad(autoEntries, { fit: true, autoload: true });
      if (queued && sb) {
        sb.innerText = `Conjunto 3D: 0/${queued}`;
      }
    }
  })().catch(err => {
    console.error('Error iniciando carga IFC:', err);
    const sb = document.getElementById('sb-status');
    if (sb) sb.innerText = 'Error IFC';
  });

  // Si el usuario mueve la cámara durante la carga, no se la movemos al final.
  ['dragstart', 'wheel', 'touchstart'].forEach(ev => {
    state.map.on(ev, () => { state._userMovedMap = true; });
  });

  // ── Parseo resiliente ante OOM del WASM ("memory access out of bounds") ──
  // Si OpenModel agota la memoria: se destruye el motor web-ifc por completo,
  // se recrea limpio y se reintenta UNA vez. Si vuelve a fallar, error claro.
  async function loadIFCResiliente(bytes, cacheMeta) {
    await initIFC();
    try {
      return loadIFC(bytes, cacheMeta);
    } catch (e1) {
      if (!/memory/i.test(String(e1?.message || e1))) throw e1;
      showToast('🧠 Memoria llena: reiniciando el motor IFC…', 'warning');
      console.warn('[IFC] OOM detectado → reiniciando web-ifc y reintentando');
      try { ifcAPI.Dispose?.(); } catch (_) {}
      ifcAPI = null;
      ifcInitPromise = null;
      await initIFC();
      return loadIFC(new Uint8Array(bytes), cacheMeta); // copia fresca
    }
  }

  function mountModelGroup({
    group,
    modelID,
    georef,
    name,
    isBatch = false,
    codigoRegistro = null,
    file = null,
    srcKey = null,
  }) {
    group.name = name;
    group.userData.modelID = modelID;
    group.userData.codigoRegistro = codigoRegistro;
    group.userData.file = file || null;
    group.userData.srcKey = srcKey || file || name;
    group.userData.src = srcKey || null;

    if (georef && Number.isFinite(georef.lat) && Number.isFinite(georef.lng)) {
      group.userData.anchor = [georef.lng, georef.lat];
      group.userData.rotationDeg = Number.isFinite(georef.rotation) ? georef.rotation : 0;
      group.userData.ifcAlt = Number(georef.alt) || 0;

      if (state.models.length === 0) {
        state.origin = [georef.lng, georef.lat, 0];
        state.rotation = 0;
        state.scale = 1;
        applyGeorefToUI(georef);
        if (!isBatch) {
          showToast(`📡 Georref: ${georef.lat.toFixed(5)}°, ${georef.lng.toFixed(5)}°`, 'success');
        }
      } else if (!isBatch) {
        showToast(`📡 ${name}: georref propia ${georef.lat.toFixed(5)}°, ${georef.lng.toFixed(5)}°`, 'success');
      }

      group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(group);
      group.userData.rawMinY = box.min.y;
      group.userData.groundSpan = {
        dx: Math.min(400, Math.max(20, (box.max.x - box.min.x) / 4)),
        dz: Math.min(400, Math.max(20, (box.max.z - box.min.z) / 4))
      };

      try {
        const boxCenter = new THREE.Vector3();
        box.getCenter(boxCenter);
        if (Math.abs(boxCenter.x) > 2 || Math.abs(boxCenter.z) > 2) {
          const anchorMerc = maplibregl.MercatorCoordinate.fromLngLat(
            { lng: georef.lng, lat: georef.lat }, 0
          );
          const sM = anchorMerc.meterInMercatorCoordinateUnits();
          const centerMerc = new maplibregl.MercatorCoordinate(
            anchorMerc.x + sM * boxCenter.x,
            anchorMerc.y + sM * boxCenter.z,
            anchorMerc.z
          );
          const cl = centerMerc.toLngLat();
          group.userData.geoCenter = [cl.lng, cl.lat];
        }
      } catch (_) {}

      group.position.set(0, -box.min.y, 0);
    } else {
      if (!isBatch) {
        showToast(`⚠️ ${name}: sin georref IFC — ubicado en el ancla global`, 'warning');
      } else {
        console.warn(`[IFC] "${name}" sin georref; ubicado en el ancla global`);
      }
      group.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(group);
      group.userData.rawMinY = box.min.y;
      group.userData.groundSpan = {
        dx: Math.min(400, Math.max(20, (box.max.x - box.min.x) / 4)),
        dz: Math.min(400, Math.max(20, (box.max.z - box.min.z) / 4))
      };
      group.position.set(0, -box.min.y, 0);
    }

    applyStyleToGroup(state, group);
    if (state.conjuntoVisible === false) group.visible = false;

    state.models.push(group);

    if (!state.map.getLayer(BIM_LAYER_ID)) {
      state.map.addLayer(createBIMLayer(state));
    }
    if (state.scene) state.scene.add(group);

    if (state.requestRepaint) state.requestRepaint();
    state.map.triggerRepaint();
    updateUIStats();

    group.userData._fade = { start: performance.now() + 60, done: false };
    const _fc = group.userData.geoCenter || group.userData.anchor;
    if (_fc) state.focusAnchor = _fc;

    if (!isBatch) {
      progressBar.style.width = '100%';
      const gc = group.userData.geoCenter;
      const a  = group.userData.anchor;
      const flyLng = (gc && Number.isFinite(gc[0])) ? gc[0]
                   : (a  && Number.isFinite(a[0]))  ? a[0]
                   : state.origin[0];
      const flyLat = (gc && Number.isFinite(gc[1])) ? gc[1]
                   : (a  && Number.isFinite(a[1]))  ? a[1]
                   : state.origin[1];
      if (Number.isFinite(flyLng) && Number.isFinite(flyLat)) {
        state.map.flyTo({
          center: [flyLng, flyLat],
          zoom: 18.5, pitch: 65, duration: 1400
        });
      }
      showToast(`✅ ${name} cargado`, 'success');
      setTimeout(() => {
        loadingOverlay.classList.add('hidden');
        progressBar.style.width = '0%';
      }, 600);
    }

    return group;
  }

  // ── Proceso de carga de un buffer IFC ─────────────────────────────────────
  async function processBuffer(buffer, name, isBatch = false, codigoRegistro = null, file = null, srcKey = null, extraOpts = {}) {
    if (!isBatch) {
      loadingOverlay.classList.remove('hidden');
      loadingMsg.innerText = `Procesando ${name}…`;
      progressBar.style.width = '30%';
    }

    try {
      await new Promise(r => requestAnimationFrame(r));

      if (!isBatch) {
        progressBar.style.width = '50%';
      }

      const bufferByteLength = buffer.byteLength;
      const cacheKey = extraOpts.preCacheKey || `${file || name}|${bufferByteLength}|pv5`;
      const cachedEntry = await cacheGet(cacheKey);

      let group, modelID, georef;
      if (cachedEntry && cachedEntry.groups?.length) {
        group = rebuildGroupFromCache(cachedEntry, state.edges !== false);
        georef = cachedEntry.georef || null;
        modelID = -1;
        console.log(`[IFC Caché] "${name}" restaurado al instante (${cachedEntry.groups.length} mallas fusionadas)`);
        if (!isBatch) loadingMsg.innerText = `Desde caché…`;
      } else {
        if (!isBatch) loadingMsg.innerText = `Convirtiendo geometría…`;

        // 1º: Worker con buffer transferible (zero-copy). 2º: fallback hilo principal.
        let parsed = null;
        try {
          parsed = await parseInWorker(new Uint8Array(buffer), name);
          console.log(`[IFC Worker] "${name}" parseado en ${parsed.ms}ms · subGeoms:${parsed.totalSubGeoms}`);
        } catch (werr) {
          console.warn('[IFC] Worker no disponible; parseando en hilo principal:', werr?.message || werr);
        }

        if (parsed) {
          group = rebuildGroupFromCache({ groups: parsed.groups, props: parsed.props }, state.edges !== false);
          georef = parsed.georef || null;
          modelID = -1;
          cachePut({
            key: cacheKey, name, ts: Date.now(), georef,
            groups: parsed.groups, props: parsed.props
          }).catch(() => {});
        } else {
          if (!isBatch) loadingMsg.innerText = `Reiniciando motor…`;
          let fallbackBuf = buffer;
          if (fallbackBuf.byteLength === 0) {
            if (extraOpts.sourceFile) {
              fallbackBuf = await extraOpts.sourceFile.arrayBuffer();
            } else if (typeof extraOpts.retryFetch === 'function') {
              fallbackBuf = await extraOpts.retryFetch();
            } else {
              throw new Error('Buffer transferido no recuperable para fallback');
            }
          }
          ({ group, modelID, georef } = await loadIFCResiliente(new Uint8Array(fallbackBuf), { key: cacheKey, name }));
        }
      }

      return mountModelGroup({
        group,
        modelID,
        georef,
        name,
        isBatch,
        codigoRegistro,
        file,
        srcKey,
      });
    } catch (err) {
      console.error(`Error cargando IFC "${name}"${file ? ' (' + file + ')' : ''}:`, err);
      if (!isBatch) {
        loadingMsg.innerText = '❌ Error al cargar modelo.';
        showToast('Error al cargar ' + name, 'error');
        setTimeout(() => loadingOverlay.classList.add('hidden'), 2000);
      }
      throw err;
    }
  }

  // Exponer la cola de carga a ui.js
  state.loadBatch = (items, opts = {}) => {
    const queued = enqueueLoad(items, { fit: opts.fit !== false, ...opts });
    if (!queued && !opts.silent) {
      showToast(
        state.ifcProgress?.running
          ? '⏳ La carga del conjunto ya está en curso'
          : '✅ Esos modelos ya están cargados',
        'info'
      );
    }
    return queued;
  };

  // El catálogo del servidor es la fuente de verdad. Si la cola arrancó con el
  // catálogo empaquetado (o con datos previos) y luego llega la lista real del
  // servidor, se descartan de la cola los modelos que allí no existen: evita
  // 404 y "modelos no disponibles" fantasma en el progreso del Conjunto 3D.
  state.prunePendingToCatalog = (serverList) => {
    if (!Array.isArray(serverList) || !serverList.length) return 0;
    const validKeys = new Set(
      serverList.filter(e => !isInvalidEntry(e)).map(entryKey)
    );
    if (!validKeys.size) return 0;
    const antes = pendingLoads.length;
    pendingLoads = pendingLoads.filter(p => validKeys.has(entryKey(p.entry)));
    const quitados = antes - pendingLoads.length;
    if (quitados) {
      emitProgress({ total: progressState.done + activeKeys.size + pendingLoads.length });
    }
    return quitados;
  };
  state.loadSingle = async (url, name, codigoRegistro = null) => {
    loadingOverlay.classList.remove('hidden');
    loadingMsg.innerText = `Descargando ${name}…`;
    progressBar.style.width = '20%';
    try {
      const res = await fetch(resolveSrc(url));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buffer = await res.arrayBuffer();
      await processBuffer(buffer, name, false, codigoRegistro, null, url, {
        retryFetch: async () => {
          const r2 = await fetch(resolveSrc(url));
          if (!r2.ok) throw new Error(`HTTP ${r2.status}`);
          return r2.arrayBuffer();
        }
      });
    } catch (e) {
      console.error('Fetch error:', e);
      loadingMsg.innerText = '❌ Error descargando archivo.';
      showToast('Error: ' + e.message, 'error');
      setTimeout(() => loadingOverlay.classList.add('hidden'), 2500);
    }
  };

  // ── File input (Carga manual) ──────────────────────────────────────────────
  // Con sesión iniciada, los archivos van al Gestor IFC: se publican con
  // histórico, respaldos y control de vínculos (ver ifc-manager.js).
  btnSelect.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async (e) => {
    if (!ensureAuthForUpload()) { e.target.value = ''; return; }
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    e.target.value = '';
    if (typeof window.__bimIfcManagerOpen === 'function') {
      window.__bimIfcManagerOpen(files);
      return;
    }
    // Respaldo local: solo visualización sin guardar
    showToast('⚠ Gestor no disponible: los archivos se abren solo para visualizar (no se guardan)', 'warning');
    if (files.length === 1) {
      const buffer = await files[0].arrayBuffer();
      await processBuffer(buffer, files[0].name, false, null, null, null, { sourceFile: files[0] });
    } else {
      // Carga múltiple desde selector
      const items = files.map(f => ({ name: f.name, file: f }));
      loadingOverlay.classList.remove('hidden');
      for (let i = 0; i < items.length; i++) {
        const f = items[i].file;
        progressBar.style.width = `${Math.round((i / items.length) * 100)}%`;
        loadingMsg.innerText = `Cargando ${f.name} (${i + 1}/${items.length})…`;
        const buf = await f.arrayBuffer();
        await processBuffer(buf, f.name, true, null, null, null, { sourceFile: f });
      }
      loadingOverlay.classList.add('hidden');
      showToast(`✅ ${items.length} archivos cargados (solo vista previa)`, 'success');
    }
  });

  // ── Drag & Drop ───────────────────────────────────────────────────────────
  uploadZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    uploadZone.classList.add('drag-over');
  });
  uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('drag-over'));
  uploadZone.addEventListener('drop', async (e) => {
    e.preventDefault();
    uploadZone.classList.remove('drag-over');
    if (!ensureAuthForUpload()) return;
    const files = Array.from(e.dataTransfer.files || []).filter(f => f.name.toLowerCase().endsWith('.ifc'));
    if (!files.length) return;
    if (typeof window.__bimIfcManagerOpen === 'function') {
      window.__bimIfcManagerOpen(files);
      return;
    }
    // Respaldo local: solo visualización sin guardar
    showToast('⚠ Gestor no disponible: los archivos se abren solo para visualizar (no se guardan)', 'warning');
    if (files.length === 1) {
      const buffer = await files[0].arrayBuffer();
      await processBuffer(buffer, files[0].name, false, null, null, null, { sourceFile: files[0] });
    } else {
      loadingOverlay.classList.remove('hidden');
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        progressBar.style.width = `${Math.round((i / files.length) * 100)}%`;
        loadingMsg.innerText = `Cargando ${f.name} (${i + 1}/${files.length})…`;
        const buf = await f.arrayBuffer();
        await processBuffer(buf, f.name, true, null, null, null, { sourceFile: f });
      }
      loadingOverlay.classList.add('hidden');
      showToast(`✅ ${files.length} archivos cargados`, 'success');
    }
  });

}
