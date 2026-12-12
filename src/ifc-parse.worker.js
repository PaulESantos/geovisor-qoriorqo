// ── ifc-parse.worker.js ──────────────────────────────────────────────────────
// Patrón ThatOpen/Fragments: el parseo pesado corre en Worker para que la UI
// nunca se congele. La LÓGICA DE GEORREFERENCIACIÓN es una copia literal de
// la del hilo principal (ifc-loader.js) — NO modificar aquí sin replicar allá.
// Convención del proyecto: UTM zona 19 Sur (EPSG:32719).
// Devuelve grupos fusionados crudos (sin materiales): el hilo principal los
// reconstruye con makeBIMMaterial(), igual que la caché IndexedDB.

import * as WebIFC from 'web-ifc';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BASE } from './env.js';

let ifcAPI = null;
let initPromise = null;

// Tipos IFC que comparten planos con otros elementos: sesgo de profundidad
// idéntico al del hilo principal (ifc-loader.js).
const IFC_DOOR = 395920057;
const IFC_WINDOW = 3304561284;
const IFC_SLAB = 1529196076;
const IFC_ROOF = 2016517767;
const IFC_STAIR = 331165859;
const IFC_STAIRFLIGHT = 4252922144;
function biasForTypeCode(code) {
  if (code === IFC_DOOR || code === IFC_WINDOW) return 2;
  if (code === IFC_SLAB || code === IFC_ROOF || code === IFC_STAIR || code === IFC_STAIRFLIGHT) return -1;
  return 0;
}
function biasForColor(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  return ((mx - mn) > 0.12 || mx < 0.72) ? 1 : 0;
}
function biasForElement(code, r, g, b) {
  const t = biasForTypeCode(code);
  return t !== 0 ? t : biasForColor(r, g, b);
}
function typeCodeOf(ifcAPI, modelID, expressID) {
  try { return ifcAPI.GetLineType(modelID, expressID); } catch (_) { return 0; }
}

async function init() {
  if (!initPromise) {
    initPromise = (async () => {
      ifcAPI = new WebIFC.IfcAPI();
      ifcAPI.SetWasmPath((BASE || '') + '/');
      await ifcAPI.Init();
      return ifcAPI;
    })();
  }
  return initPromise;
}

function ifcGeomToArrays(geometry) {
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

  const indices = new Uint32Array(indexData.length);
  indices.set(indexData);

  return { positions, normals, indices };
}

// ══ INICIO BLOQUE GEORREF — COPIA LITERAL DE ifc-loader.js ═══════════════════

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

  return { lat: lat * 180 / Math.PI, lng: lon * 180 / Math.PI };
}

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
    return null;
  }
}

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

    if (siteIDs && siteIDs.size() > 0) {
      const siteFlat = ifcAPI.GetLine(modelID, siteIDs.get(0), true);
      const sitePlacement = getSitePlacementPoint(modelID, siteFlat);

      if (sitePlacement) {
        const easting  = sitePlacement.x + eastings;
        const northing = sitePlacement.y + northings;
        const alt      = sitePlacement.z + orthoHeight;

        let zone = 19;
        let isSouth = true;
        const zoneMatch = crsName.match(/Zone\s*(\d+)/i) || crsName.match(/EPSG:32[67](\d\d)/i);
        if (zoneMatch) zone = parseInt(zoneMatch[1]);
        if (/north/i.test(crsName)) isSouth = false;

        if (zoneMatch || (easting > 100000 && northing > 1000000)) {
          const wgs = utmToWgs84(easting, northing, zone, isSouth);

          if (Number.isFinite(wgs.lat) && Number.isFinite(wgs.lng) && (Math.abs(wgs.lat) > 0.001 || Math.abs(wgs.lng) > 0.001)) {
            return {
              lat: wgs.lat,
              lng: wgs.lng,
              alt: alt,
              rotation: 0,
              siteOrigin: { easting, northing, alt },
              source: `IfcSite UTM ${crsName || `Zona ${zone}${isSouth ? 'S' : 'N'} (EPSG:32719)`}`,
              crs: crsName || 'EPSG:32719'
            };
          }
        }
      }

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
  } catch (err) { /* sin georref */ }
  return null;
}

// ══ FIN BLOQUE GEORREF ═══════════════════════════════════════════════════════

function parseInternal(bytes) {
  const loaderSettings = { OPTIMIZE_PROFILES: false, COORDINATE_TO_ORIGIN: false, USE_FAST_BOOLS: false };
  const modelID = ifcAPI.OpenModel(bytes, loaderSettings);
  if (modelID === undefined || modelID === null || modelID < 0) {
    throw new Error('OpenModel devolvió ID inválido');
  }

  // Georref primero (idéntico al hilo principal)
  const georef = extractGeoref(modelID);
  let siteOffset = null;
  if (georef?.siteOrigin) {
    siteOffset = {
      x: -georef.siteOrigin.easting,
      y: -Number(georef.siteOrigin.alt) || 0,
      z:  georef.siteOrigin.northing
    };
  }

  const geomsByColor = new Map();
  const propsEntries = [];
  const flatMat4 = new THREE.Matrix4();
  let totalSubGeoms = 0;

  ifcAPI.StreamAllMeshes(modelID, (ifcMesh) => {
    try {
      const placed = ifcMesh.geometries;
      const expressID = ifcMesh.expressID;
      const typeCode = typeCodeOf(ifcAPI, modelID, expressID);

      try {
        const rawProps = ifcAPI.GetLine(modelID, expressID, true);
        if (rawProps) {
          propsEntries.push([expressID, {
            type: rawProps.type,
            Name: rawProps.Name,
            LongName: rawProps.LongName,
            GlobalId: rawProps.GlobalId,
            ObjectType: rawProps.ObjectType,
            Tag: rawProps.Tag,
            Description: rawProps.Description
          }]);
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

          const { positions, normals, indices } = ifcGeomToArrays(geom);
          const geo = new THREE.BufferGeometry();
          geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
          geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
          geo.setIndex(new THREE.BufferAttribute(indices, 1));
          geo.applyMatrix4(flatMat4.fromArray(pg.flatTransformation));
          if (siteOffset) geo.translate(siteOffset.x, siteOffset.y, siteOffset.z);

          const vertCount = geo.attributes.position.count;
          const expressAttr = new Float32Array(vertCount).fill(expressID);
          geo.setAttribute('expressID', new THREE.BufferAttribute(expressAttr, 1));

          if (!geomsByColor.has(groupKey)) {
            geomsByColor.set(groupKey, {
              color: [color.x, color.y, color.z, color.w],
              bias,
              geoms: []
            });
          }
          geomsByColor.get(groupKey).geoms.push(geo);
          totalSubGeoms++;

          geom.delete();
        } catch (geomErr) {}
      }
    } catch (e) {}
  });

  // Fusionar por material → grupos crudos transferibles (sin materiales THREE)
  const groups = [];
  for (const [, data] of geomsByColor.entries()) {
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

    groups.push({
      color: data.color,
      bias: data.bias || 0,
      positions: mergedGeo.attributes.position.array,
      normals: mergedGeo.attributes.normal.array,
      indices: mergedGeo.index ? mergedGeo.index.array : null,
      expressIDs: mergedGeo.attributes.expressID.array
    });
  }

  ifcAPI.CloseModel(modelID);

  return { groups, props: propsEntries, georef, totalSubGeoms };
}

self.onmessage = async (e) => {
  const { id, type, buffer, name } = e.data;
  try {
    if (type !== 'parse') return;
    await init();

    const t0 = Date.now();
    const result = parseInternal(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));

    // Transferibles: cero copias de los buffers grandes
    const transfer = [];
    for (const g of result.groups) {
      transfer.push(g.positions.buffer, g.normals.buffer, g.expressIDs.buffer);
      if (g.indices) transfer.push(g.indices.buffer);
    }

    self.postMessage({
      id, ok: true, name,
      groups: result.groups,
      props: result.props,
      georef: result.georef,
      totalSubGeoms: result.totalSubGeoms,
      ms: Date.now() - t0
    }, transfer);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message || err) });
  }
};
