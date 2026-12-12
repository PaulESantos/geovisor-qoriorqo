import * as THREE from 'three';
import maplibregl from 'maplibre-gl';
import { showToast } from './toast.js';
import { effectiveOpacity } from './bim-style.js';

export const BIM_LAYER_ID = 'bim-ifc-layer';

//  Altitud del modelo: siempre pegada al suelo real de MapLibre 
// currentModelAltitude: valor que se DIBUJA (suavizado, sin saltos bruscos)
// targetAltitude: último valor de terreno+offset manual muestreado
// El georef (lat/lng) NUNCA se toca aquí  esto solo resuelve el eje
// vertical (Z). La posición horizontal (X/Y) queda intacta pase lo que pase
// con el relieve 3D.
let currentModelAltitude = null;
let targetAltitude = null;
let lastQueryLng = null;
let lastQueryLat = null;
let lastQueryTime = 0;
let lastFrameTime = null;
let forceResample = true; // primer frame siempre muestrea

const QUERY_THROTTLE_MS = 150; // no volver a pedir elevación más de ~6-7 veces/seg
const SMOOTH_SPEED = 6;        // qué tan rápido se ajusta el "salto" de altura (suavizado exponencial)

// ── Bandas muertas antitemblor ───────────────────────────────────────────────
// ALT_SETTLE_M: al acercarse a la altura objetivo a menos de 5 mm se FIJA el
//   valor en vez de seguir corriendo en micro-ajustes → el modelo queda quieto
//   y se corta el bucle de repintado perpetuo (una causa de "temblor").
// DEM_NOISE_M: el DEM cambia ±2-3 cm entre consultas (teselas, exageración);
//   ignorar ruido menor a 5 cm evita que el modelo baile con ese ruido.
const ALT_SETTLE_M = 0.005;
const DEM_NOISE_M = 0.05;

//  Anti-desplazamientos con relieve 3D 
// Con terreno activo, queryTerrainElevation() devuelve altura RELATIVA al centro
// de pantalla (MapLibre desplaza el mundo para precisión float32). Si la tesela
// DEM del ancla aún no cargó, devuelve 0  elevaciónDelCentro 0 miles de metros,
// y al cambiar de zoom las muestras saltan ±cientos de metros (issue #6701 de
// maplibre). Sin protección, el modelo se hunde bajo el terreno y desaparece.
const ALT_JUMP_TOLERANCE_M = 500; // saltos mayores exigen doble confirmación antes de aceptarse
const GROUND_LIFT_M = -0.45; // encaje leve: la base se hunde 45 cm para que nada flote        // pequeño levantamiento para que la base no pelee con el terreno
// v5: queryTerrainElevation devuelve ALTITUD REAL sobre el nivel del mar
// (con exaggeration aplicado). Alturas legítimas en los Andes superan 4000 m;
// solo se considera basura por encima del techo orográfico del planeta.
const SAMPLE_ABS_SANITY_FIRST_M = 12000;

//  Muestreo multi-punto (el modelo SIGUE el terreno, sin flotar) 
// 5 muestras alrededor del ancla y se toma la MÁS BAJA válida: garantiza que
// ninguna parte del modelo quede flotando sobre laderas cercanas; el leve
// enterrado en pendientes queda oculto por los propios muros.
const GROUND_SAMPLE_MIN_VALID = 3;
const GROUND_SAMPLE_ABS_SANITY_M = 12000;

function sampleGroundLowest(map, lng, lat, dxM, dzM) {
  if (!map || typeof map.queryTerrainElevation !== 'function' || !map.getTerrain?.()) return null;
  const latPerM = 1 / 111320;
  const lngPerM = 1 / (111320 * Math.cos(lat * Math.PI / 180) || 1e-9);
  const offs = [[0, 0], [dxM, 0], [-dxM, 0], [0, dzM], [0, -dzM]];
  const vals = [];
  for (const [dx, dz] of offs) {
    try {
      const t = map.queryTerrainElevation([lng + dx * lngPerM, lat + dz * latPerM]);
      if (typeof t === 'number' && Number.isFinite(t) && !isNaN(t) && Math.abs(t) <= GROUND_SAMPLE_ABS_SANITY_M) {
        vals.push(t);
      }
    } catch (e) { /* muestra individual fallida: seguir */ }
  }
  if (vals.length < GROUND_SAMPLE_MIN_VALID) return null;
  return Math.min(...vals);
}

// Detectar dispositivo móvil/táctil para optimizar GPU
const isMobile = navigator.maxTouchPoints > 0 || /Mobi|Android/i.test(navigator.userAgent);

// Estado del muestreo de elevación
let lastGoodRelAlt = null; // última muestra RELATIVA válida y confirmada (null = sin terreno/muestra)
let pendingSample = null;  // muestra sospechosa esperando confirmación

//  Soporte multi-modelo: ancla georref propia por modelo 
const IFC_TO_MAPLIBRE_ROTATION = new THREE.Matrix4().makeRotationX(Math.PI / 2);
const modelAltStates = new WeakMap(); // modelo -> {lastGood, pending, target, current, lastQ}

// Coloca cada modelo con `userData.anchor` propio en su punto real dentro del
// espacio Mercator compartido del ancla global. Derivación (world=mercG+S·(k·v+p)):
//   k  = sM/sG                           corrige la variación de cos(lat)
//   px = (mM.x  mercG.x)/sG             este
//   py = (mM.z  mercG.z)/sG  k·minY    altura (apoya la base cruda en el terreno)
//   pz = (mM.y  mercG.y)/sG             norte sur (eje z local)
function updateModelPlacements(state, curLng, curLat, manualAlt, now, sG, mercG, biasDyn) {
  for (const model of state.models) {
    // Rotación: la del propio IFC (norte verdadero vía IfcMapConversion) si existe;
    // si no, la rotación global de la UI. Cada modelo gira sobre su propio ancla.
    const ownRotDeg = model.userData?.rotationDeg;
    const rotDeg = Number.isFinite(ownRotDeg) ? ownRotDeg : (state.rotation || 0);
    model.rotation.z = (rotDeg * Math.PI) / 180;

    const anchor = model.userData?.anchor;
    if (!anchor || !Number.isFinite(anchor[0]) || !Number.isFinite(anchor[1])) continue;
    if (Math.abs(anchor[0] - curLng) < 1e-12 && Math.abs(anchor[1] - curLat) < 1e-12) continue;

    let st = modelAltStates.get(model);
    if (!st) {
      st = { lastGood: null, pending: null, target: null, current: null, lastQ: 0 };
      modelAltStates.set(model, st);
    }

    // Muestreo multi-punto en SU ancla (misma cadencia y protecciones que el
    // global): la mediana usa la extensión real del modelo si está disponible.
    if (forceResample || now - st.lastQ > QUERY_THROTTLE_MS) {
      st.lastQ = now;
      const span = model.userData?.groundSpan || {};
      const dxM = Number.isFinite(span.dx) ? span.dx : 25;
      const dzM = Number.isFinite(span.dz) ? span.dz : 25;
      const rel = sampleGroundLowest(state.map, anchor[0], anchor[1], dxM, dzM);
      if (rel === null) {
        st.lastGood = null;
        st.pending = null;
        st.target = manualAlt;
      } else {
        // Primera muestra: solo rechazar lo físicamente imposible
        const plausible =
          st.lastGood === null
            ? Math.abs(rel) <= SAMPLE_ABS_SANITY_FIRST_M
            : Math.abs(rel - st.lastGood) <= ALT_JUMP_TOLERANCE_M;
        if (plausible) {
          // Mismo filtro antirruido que el ancla global: el ruido del DEM
          // (<5 cm) no debe mover el modelo (evita micro-temblores).
          const ruido = st.lastGood !== null && Math.abs(rel - st.lastGood) < DEM_NOISE_M;
          if (!ruido) {
            st.lastGood = rel;
            st.pending = null;
            st.target = manualAlt + rel + GROUND_LIFT_M + biasDyn;
          }
        } else if (st.pending !== null && Math.abs(rel - st.pending) < 1) {
          st.lastGood = rel;
          st.pending = null;
          st.target = manualAlt + rel + GROUND_LIFT_M + biasDyn;
        } else {
          st.pending = rel; // sospechosa: retener último objetivo válido
          if (st.target === null && st.lastGood !== null) {
            st.target = manualAlt + st.lastGood + GROUND_LIFT_M + biasDyn;
          }
        }
      }
    }

    // Suavizado por modelo (con banda muerta: al llegar se FIJA el valor)
    if (st.current === null) {
      st.current = st.target ?? manualAlt;
    } else if (st.target !== null) {
      const diff = st.target - st.current;
      if (Math.abs(diff) <= ALT_SETTLE_M) {
        st.current = st.target; // sin micro-correcciones perpetuas
      } else {
        const dt = lastFrameTime !== null ? Math.min((now - lastFrameTime) / 1000, 0.1) : 0;
        st.current += diff * Math.min(1, SMOOTH_SPEED * dt);
      }
    }

    if (!st.logged) {
      st.logged = true;
      const ifcAlt = Number.isFinite(model.userData?.ifcAlt) ? Math.round(model.userData.ifcAlt) : '';
      const dem = st.lastGood !== null ? Math.round(st.lastGood) : '?';
      console.log(`[BIM] "${model.name}" anclado en ${anchor[1].toFixed(6)}, ${anchor[0].toFixed(6)}`
        + ` · alturaIFC=${ifcAlt} m · apoyo DEM0${dem} m (relativo, con exageración)`);
    }

    const mM = maplibregl.MercatorCoordinate.fromLngLat(
      { lng: anchor[0], lat: anchor[1] },
      st.current
    );
    const sM = mM.meterInMercatorCoordinateUnits() * (state.scale || 1);
    const k = sM / sG;
    // Base cruda del modelo: si el loader no la dejó medida, medirla aquí una vez
    let rawMinY = Number.isFinite(model.userData?.rawMinY) ? model.userData.rawMinY : null;
    if (rawMinY === null) {
      try {
        model.updateMatrixWorld(true);
        const bx = new THREE.Box3().setFromObject(model);
        model.userData.rawMinY = bx.min.y;
        rawMinY = bx.min.y;
      } catch (e) { rawMinY = 0; }
    }
    model.scale.setScalar(k);
    model.position.set(
      (mM.x - mercG.x) / sG,
      (mM.z - mercG.z) / sG - k * rawMinY,
      (mM.y - mercG.y) / sG
    );
  }
}

export function createBIMLayer(state) {
  // Exponer para que código externo (carga IFC, toggles) pueda solicitar
  // un re-muestreo inmediato de la elevación (ej: al activar/desactivar
  // el relieve 3D, o al cargar un modelo nuevo).
  state.requestRepaint = () => {
    forceResample = true;
  };

  // Gancho de depuración (CDP): mide la altitud objetivo/actual del ancla
  // global para comprobar que el modelo deja de hacer micro-ajustes (antitemblor).
  state.bimAltDebug = () => ({
    target: targetAltitude,
    current: currentModelAltitude
  });

  return {
    id: BIM_LAYER_ID,
    type: 'custom',
    renderingMode: '3d',

    onAdd(map, gl) {
      state.scene = new THREE.Scene();
      state.camera = new THREE.Camera();

      //  Iluminación de estudio: hemisférica (gradiente cielo/suelo) + sol
      // cálido suave   volumen y profundidad sin lavar los colores del IFC
      // ── Iluminación idéntica a ThatOpen Components (OBC / SimpleScene) ───────
      // El ganador usa SOLO dos luces blancas: AmbientLight(1.5) +
      // DirectionalLight(1.5) en la dirección (5, 10, 3). Eso es lo que hace
      // que sus colores sean fieles al IFC: sin tinte azul del hemisferio ni
      // sol cálido que desvían el color original. Nuestro mundo es Z-up
      // (MapLibre), así que la dirección (5,10,3) se expresa como (5,3,10).
      state.scene.add(new THREE.AmbientLight(0xffffff, 1.5));

      const sunLight = new THREE.DirectionalLight(0xffffff, 1.5);
      sunLight.position.set(5, 3, 10);
      state.scene.add(sunLight);

      state.renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: !isMobile,
        // Igual que el ganador (ThatOpen/OBC usa logarithmicDepthBuffer: true):
        // la profundidad logarítmica elimina el z-fighting (caras que parpadean,
        // se entrelazan o parecen "deformadas") dentro del modelo y contra el
        // mapa. Requiere que camera.far tenga el valor real del planos lejano
        // de MapLibre (se asigna en render() antes de dibujar).
        logarithmicDepthBuffer: true
      });
      state.renderer.autoClear = false;

      // Re-añadir modelos si el layer se recarga
      state.models.forEach((model) => state.scene.add(model));

      // Re-añadir balizas 3D de encuestas al Three.js scene
      if (typeof state.updateBeacons3D === 'function') {
        state.updateBeacons3D();
      }
      // Notificar a otros módulos (puntos.js) que la escena Three.js está lista
      window.dispatchEvent(new CustomEvent('bim-scene-ready', { detail: { state } }));

      //    Re-muestrear elevación cuando el terreno realmente cambia       
      // 1) 'terrain': se dispara con cada map.setTerrain(...)   cubre el
      //    toggle de relieve 3D (encender/apagar/cambiar exageración).
      // 2) 'sourcedata' del source 'terrain-dem': las teselas de elevación
      //    cargan async: la primera consulta justo al activar el relieve
      //    puede caer en una tesela aún no descargada y devolver 0. En
      //    cuanto ese source termina de cargar, forzamos un re-muestreo
      //    para que el modelo "encuentre" su altura real sin quedarse
      //    pegado al valor viejo (cacheado antes de que hubiera datos).
      map.on('terrain', () => { 
        forceResample = true; 
        if (typeof state.updateBeacons3D === 'function') state.updateBeacons3D();
      });
    },

    // v5: render recibe (gl, args) con args.defaultProjectionData.mainMatrix;
    // se mantiene compatibilidad con la firma v4 (gl, matrix) por si acaso.
    render(gl, matrixOrArgs) {
      if (!state.scene || !state.camera || !state.renderer) return;

      let baseMatrix = matrixOrArgs;
      if (matrixOrArgs && matrixOrArgs.defaultProjectionData?.mainMatrix) {
        baseMatrix = matrixOrArgs.defaultProjectionData.mainMatrix;
      }
      const m = new THREE.Matrix4().fromArray(baseMatrix);

      //  Guardia anti-NaN del terreno 
      // Bug conocido de MapLibre v4 (#6563): hasta que cargan las teselas DEM,
      // los raycasts/unprojects devuelven NaN y envenenan la cámara   "failed
      // to invert matrix" incluso en resize. Detectamos el estado corrupto con
      // una SONDA DE INVERSIN (unproject barato por frame): detecta NaN en las
      // matrices AUNQUE centro/zoom parezcan sanos (p.ej. elevación NaN), con
      // reparación escalonada: 1º jumpTo · 2º apagar terreno + saltar.
      try {
        const camNow = state.map.getCenter();
        let okCam =
          Number.isFinite(camNow?.lng) && Number.isFinite(camNow?.lat) &&
          Number.isFinite(state.map.getZoom());

        if (okCam) {
          try {
            const probe = state.map.unproject({ x: 2, y: 2 });
            if (!probe || !Number.isFinite(probe.lng) || !Number.isFinite(probe.lat)) okCam = false;
          } catch (e) { okCam = false; }
        }

        if (okCam) {
          state._badCamFrames = 0;
          state._healthyFrames = (state._healthyFrames || 0) + 1;
          if (state._healthyFrames > 240) state._camRepairCount = 0; // ~4 s estable
          state._lastGoodCamera = {
            center: [camNow.lng, camNow.lat],
            zoom: state.map.getZoom(),
            pitch: state.map.getPitch(),
            bearing: state.map.getBearing()
          };
        } else {
          state._healthyFrames = 0;
          if (++state._badCamFrames > 3 && state._lastGoodCamera) {
            state._badCamFrames = 0;
            state._camRepairCount = (state._camRepairCount || 0) + 1;
            const nukeTerrain = state._camRepairCount >= 3; // veneno persistente
            try {
              state.map.jumpTo(state._lastGoodCamera);
              if (nukeTerrain) {
                state.map.setTerrain(null);
                showToast('a️ Relieve pausado por seguridad  actívalo de nuevo', 'warning');
                state._camRepairCount = 0;
              }
            } catch (e2) {
              // El salto lanzó excepción: el NaN está en la elevación del terreno
              try {
                state.map.setTerrain(null);
                state.map.jumpTo(state._lastGoodCamera);
                showToast('a️ Relieve pausado por seguridad  actívalo de nuevo', 'warning');
                state._camRepairCount = 0;
              } catch (e3) { /* el siguiente frame lo reintenta */ }
            }
          }
        }
      } catch (e) { /* la cámara se repara en el siguiente frame */ }

      const now = performance.now();

      //  Fundido de entrada de los modelos (aparecen, no "saltan") 
      // La opacidad OBJETIVO es la del estilo vigente (X-ray / slider), NO la
      // opacidad nativa del IFC: si se usara la nativa, el fundido terminaría
      // borrando el estilo que el usuario había elegido ("no permanece").
      let fadePending = false;
      for (const model of state.models) {
        const f = model.userData?._fade;
        if (!f || f.done) continue;
        const k = Math.min(1, (now - f.start) / 480);
        const e = 1 - Math.pow(1 - k, 3); // easeOutCubic
        model.traverse(o => {
          if (o.isMesh && o.material) {
            const mats = Array.isArray(o.material) ? o.material : [o.material];
            for (const m of mats) {
              const base = effectiveOpacity(state, m);
              m.transparent = true;
              m.opacity = base * e;
              if (k >= 1) {
                m.opacity = base;
                m.transparent = base < 0.995;
              }
            }
          }
        });
        if (k >= 1) f.done = true; else fadePending = true;
      }

      //    Punto de anclaje horizontal: SIEMPRE lat/lng (georref), nunca UTM ni nada más   
      const biasDyn = 0;
      const curLng = state.origin[0];
      const curLat = state.origin[1];
      const manualAlt = state.origin[2] || 0;

      const positionChanged = lastQueryLng !== curLng || lastQueryLat !== curLat;
      const dueForQuery = forceResample || positionChanged || (now - lastQueryTime) > QUERY_THROTTLE_MS;

      if (dueForQuery) {
        // Con terreno activo la muestra ya viene RELATIVA al centro de pantalla
        // y con exaggeration aplicado  consistente con cómo MapLibre dibuja el
        // terreno desplazado. Mediana de 5 puntos para que el modelo SIGA el
        // terreno real del área (no un solo punto). Sin terreno   null.
        const relSample = sampleGroundLowest(state.map, curLng, curLat, 25, 25);

        if (relSample === null) {
          // Terreno apagado (o sin muestra): el objetivo es solo el offset manual.
          lastGoodRelAlt = null;
          pendingSample = null;
          targetAltitude = manualAlt;
        } else {
          // Primera muestra: solo rechazar lo físicamente imposible (tesela
          // corrupta). Alturas reales andinas (3500-4500 m) deben pasar.
          const plausible =
            lastGoodRelAlt === null
              ? Math.abs(relSample) <= SAMPLE_ABS_SANITY_FIRST_M
              : Math.abs(relSample - lastGoodRelAlt) <= ALT_JUMP_TOLERANCE_M;

          if (plausible) {
            // Ruido del DEM (<5 cm): NO mueve el modelo. Así el modelo no
            // "baila" con los micro-cambios de tesela y se corta el bucle de
            // micro-ajustes que se veía como un temblor permanente.
            const ruido = lastGoodRelAlt !== null &&
              Math.abs(relSample - lastGoodRelAlt) < DEM_NOISE_M;
            if (!ruido) {
              lastGoodRelAlt = relSample;
              pendingSample = null;
              targetAltitude = manualAlt + relSample + GROUND_LIFT_M + biasDyn;
            }
          } else if (
            pendingSample !== null &&
            Math.abs(relSample - pendingSample) < 1
          ) {
            // Dos muestras consecutivas coinciden: el salto era real
            // (p.ej. la cámara se movió a otra elevación de centro).
            lastGoodRelAlt = relSample;
            pendingSample = null;
            targetAltitude = manualAlt + relSample + GROUND_LIFT_M + biasDyn;
          } else {
            // Muestra sospechosa (tesela DEM faltante): se retiene el último
            // objetivo válido y se exige confirmación en la próxima consulta.
            pendingSample = relSample;
            if (lastGoodRelAlt !== null) {
              targetAltitude = manualAlt + lastGoodRelAlt + GROUND_LIFT_M + biasDyn;
            }
            // Si nunca hubo muestra buena, no se toca targetAltitude: el modelo
            // permanece donde estaba en vez de hundirse miles de metros.
          }
        }

        lastQueryLng = curLng;
        lastQueryLat = curLat;
        lastQueryTime = now;
        forceResample = false;
      }

      if (targetAltitude === null) targetAltitude = manualAlt;

      //  Suavizado: si el objetivo cambia de golpe (se activó el relieve,
      // terminaron de cargar teselas DEM, etc.), el modelo se ajusta
      // gradualmente en vez de "saltar" o desaparecer de golpe. Con
      // posición o modelo nuevo (currentModelAltitude === null) se fija
      // directo, sin animación, para que la primera carga no tarde.
      if (currentModelAltitude === null) {
        currentModelAltitude = targetAltitude;
      } else if (Math.abs(targetAltitude - currentModelAltitude) <= ALT_SETTLE_M) {
        currentModelAltitude = targetAltitude; // llegada: se fija, sin micro-correcciones
      } else {
        const dt = lastFrameTime !== null ? Math.min((now - lastFrameTime) / 1000, 0.1) : 0;
        const t = Math.min(1, SMOOTH_SPEED * dt);
        currentModelAltitude += (targetAltitude - currentModelAltitude) * t;
      }
      lastFrameTime = now;

      // Proyección Mercator con la altitud resuelta (terreno real o plano)
      const mercator = maplibregl.MercatorCoordinate.fromLngLat(
        { lng: curLng, lat: curLat },
        currentModelAltitude
      );
      const s = mercator.meterInMercatorCoordinateUnits() * (state.scale || 1);

      // Base compartida: ancla global + escala metros Mercator + eje IFC(Y-up) MapLibre(Z-up).
      // La rotación se aplica POR MODELO (ver updateModelPlacements) para que cada
      // uno gire sobre su propio ancla sin arrastrar a los modelos lejanos.
      const transform = new THREE.Matrix4()
        .makeTranslation(mercator.x, mercator.y, mercator.z)
        .scale(new THREE.Vector3(s, -s, s))
        .multiply(IFC_TO_MAPLIBRE_ROTATION);

      state.camera.projectionMatrix = m.multiply(transform);
      state.camera.projectionMatrixInverse
        .copy(state.camera.projectionMatrix)
        .invert();

      // Con logarithmicDepthBuffer: true, three.js calcula la constante
      // logDepthBufFC con camera.far. Nuestra cámara es una THREE.Camera "pura"
      // (la proyección la pone MapLibre), así que hay que inyectarle los planos
      // reales de MapLibre —en las mismas unidades que su matriz—; si no, far
      // sería undefined → NaN → la geometría desaparece o se deforma.
      // OJO: en render() no existe la variable `map` (solo en onAdd); aquí hay
      // que usar state.map — si no, `map` resuelve al <div id="map"> global y
      // lanza TypeError en cada frame.
      const tf = state.map?.transform;
      if (tf && Number.isFinite(tf.nearZ) && Number.isFinite(tf.farZ)) {
        state.camera.near = tf.nearZ;
        state.camera.far = tf.farZ;
      }

      // Modelos con georref propia: colocarlos en su punto real del mapa
      updateModelPlacements(state, curLng, curLat, manualAlt, now, s, mercator, biasDyn);

      // Configuración de profundidad robusta para evitar techos cortados y z-fighting
      state.renderer.resetState();
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);

      state.renderer.render(state.scene, state.camera);

      // Gancho de diagnóstico: capturar el framebuffer DENTRO del frame
      // (el compositor de Chrome a veces no presenta el canvas en headless).
      if (typeof state.__afterRender === 'function') {
        try { state.__afterRender(); } catch (e) { state.__afterRender = null; }
      }

      // Si el suavizado de altura todavía no llegó al valor objetivo (recién
      // se activó/desactivó el relieve, o cargó una tesela DEM nueva),
      // se pide otro frame para que la transición se complete sola, sin
      // depender de que el usuario mueva la cámara.
      if (Math.abs(targetAltitude - currentModelAltitude) > ALT_SETTLE_M || fadePending) {
        if (state.map && typeof state.map.triggerRepaint === 'function') {
          state.map.triggerRepaint();
        }
      }
    }
  };
}


