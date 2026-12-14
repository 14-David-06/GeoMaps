// Service worker de GeoMaps web (la app del iPhone).
//
// Lo escribe tools/compilar_pwa.py a partir de tools/pwa/sw_plantilla.js, con
// la lista real de archivos del build. No se edita el sw.js publicado.
//
// Que hace:
// - Al instalarse guarda la app ENTERA en el telefono. Si un solo archivo
//   falla, la instalacion falla y se reintenta la proxima vez: una app
//   guardada a medias abre en el lote y se cae en la primera pantalla. Lo
//   que alcanzo a bajar queda, y el reintento sigue desde ahi: con senal de
//   una raya, 14 MB de un tiron pueden no salir nunca.
// - Cada archivo que baja se compara con el sha256 del build. Si no es el
//   mismo -un despliegue a medio propagar, una red que corta-, no se guarda:
//   una app con piezas de dos versiones no arranca.
// - Sirve la app desde lo guardado, con o sin senal. Toda pagina de la app es
//   index.html (las pantallas van despues del #), salvo instalar.html.
// - No toca el API (/v1/...) ni las imagenes del mapa de otros dominios: de
//   eso se encarga la app.
// - Cada version guarda en su propia cache y, al activarse, borra las de
//   versiones anteriores. Nunca borra `geomaps-teselas`, donde la app guarda
//   las imagenes del mapa, ni el almacen de la base local.
// - Una version nueva espera a que la persona toque "Actualizar".
'use strict';

const VERSION = '__VERSION__';

// [ruta relativa al alcance, bytes, sha256 del contenido]
const ARCHIVOS = __ARCHIVOS__;

const PREFIJO = 'geomaps-app-';
const CACHE = PREFIJO + VERSION;
const EN_PARALELO = 4;

const ALCANCE = self.registration.scope;
const direccion = (ruta) => new URL(ruta, ALCANCE).href;

async function avisar(mensaje) {
  const ventanas = await self.clients.matchAll({
    includeUncontrolled: true,
    type: 'window',
  });
  for (const v of ventanas) v.postMessage(mensaje);
}

// La copia de [ruta] que ya guardo una version anterior, si tiene el mismo
// contenido. Asi una actualizacion baja solo lo que cambio (main.dart.js) y
// no otra vez los 7 MB de CanvasKit por senal rural. Sirve tambien lo que
// alcanzo a bajar una version que no termino de instalarse.
async function copiaVieja(url, hash) {
  for (const nombre of await caches.keys()) {
    if (!nombre.startsWith(PREFIJO) || nombre === CACHE) continue;
    const vieja = await (await caches.open(nombre)).match(url);
    if (vieja && vieja.headers.get('x-geomaps-sha256') === hash) return vieja;
  }
  return null;
}

async function sha256(datos) {
  const resumen = new Uint8Array(await crypto.subtle.digest('SHA-256', datos));
  return Array.from(resumen, (b) => b.toString(16).padStart(2, '0')).join('');
}

// Lo que no se copia de la respuesta del servidor: describen como viajo el
// archivo (comprimido, de tal largo), y lo guardado ya esta descomprimido.
// Safari corta una respuesta que dice medir menos de lo que trae.
const DEL_VIAJE = ['content-encoding', 'content-length', 'transfer-encoding'];

// Una respuesta lista para guardar: la que se publico (mismo sha256), completa,
// sin redireccion (Safari no acepta servir una respuesta "redirected" a una
// navegacion) y marcada con su hash para la proxima actualizacion.
async function limpia(r, ruta, hash) {
  const datos = await r.arrayBuffer();
  if ((await sha256(datos)) !== hash) {
    throw new Error(`${ruta}: llego distinto de lo publicado`);
  }
  const cabeceras = new Headers(r.headers);
  for (const c of DEL_VIAJE) cabeceras.delete(c);
  cabeceras.set('x-geomaps-sha256', hash);
  return new Response(datos, {
    status: 200,
    statusText: 'OK',
    headers: cabeceras,
  });
}

async function guardarTodo() {
  const cache = await caches.open(CACHE);
  const total = ARCHIVOS.reduce((s, a) => s + a[1], 0);
  let hechos = 0;
  let siguiente = 0;
  let ultimoAviso = 0;

  async function trabajador() {
    while (siguiente < ARCHIVOS.length) {
      const [ruta, bytes, hash] = ARCHIVOS[siguiente++];
      const url = direccion(ruta);
      // Ya estaba: lo bajo un intento anterior de esta misma version.
      const ya = await cache.match(url);
      if (!ya || ya.headers.get('x-geomaps-sha256') !== hash) {
        let r = await copiaVieja(url, hash);
        if (!r) {
          // no-cache: pregunta al servidor si cambio. Si es lo mismo que la
          // app acaba de bajar, contesta 304 y no se vuelve a bajar.
          const red = await fetch(new Request(url, { cache: 'no-cache' }));
          if (!red.ok) throw new Error(`${ruta}: el servidor respondio ${red.status}`);
          r = await limpia(red, ruta, hash);
        }
        await cache.put(url, r);
      }
      hechos += bytes;
      const ahora = Date.now();
      if (ahora - ultimoAviso > 250 || hechos === total) {
        ultimoAviso = ahora;
        await avisar({ tipo: 'progreso', version: VERSION, hechos, total });
      }
    }
  }

  await Promise.all(Array.from({ length: EN_PARALELO }, trabajador));
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    guardarTodo().catch(async (error) => {
      // La instalacion falla y esta version no se usa: nada a medias. Lo que
      // alcanzo a guardar se queda para el reintento, que el navegador hace
      // en la proxima visita con senal. Si antes sale otra version, la que se
      // active borra esta cache con las demas.
      await avisar({ tipo: 'fallo', version: VERSION, mensaje: String(error) });
      throw error;
    })
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const nombre of await caches.keys()) {
        if (nombre.startsWith(PREFIJO) && nombre !== CACHE) {
          await caches.delete(nombre);
        }
      }
      // La primera vez toma la pagina abierta: queda lista para usar sin
      // senal sin tener que recargar.
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.tipo === 'activar') {
    // La persona toco "Actualizar".
    self.skipWaiting();
  } else if (m.tipo === 'version' && e.ports[0]) {
    e.ports[0].postMessage(VERSION);
  }
});

async function responder(req, url) {
  const cache = await caches.open(CACHE);
  if (req.mode === 'navigate') {
    const propia = await cache.match(url.origin + url.pathname);
    if (propia && !url.pathname.endsWith('/')) return propia;
    const indice = await cache.match(direccion('index.html'));
    if (indice) return indice;
    return fetch(req);
  }
  // ignoreSearch: Flutter pide version.json?cachebuster=... y CanvasKit con
  // su hash en la consulta.
  const guardada = await cache.match(req, { ignoreSearch: true });
  return guardada || fetch(req);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(new URL(ALCANCE).pathname)) return;
  e.respondWith(responder(req, url));
});
