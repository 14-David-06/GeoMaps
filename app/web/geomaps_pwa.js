// GeoMaps como app web instalada en el iPhone (PWA).
//
// Lo que solo se puede hacer en JavaScript y la app de Flutter usa a traves de
// `window.geomapsPwa` (ver lib/platform/pwa_web.dart):
//
// - Registrar el service worker (`sw.js`, lo escribe tools/compilar_pwa.py),
//   que guarda la app entera en el telefono para que abra sin senal.
// - Avisar cuando hay una version nueva. Nunca recarga sola: se aplica cuando
//   la persona toca "Actualizar", no en mitad de un recorrido.
// - Guardar las imagenes del mapa base en la Cache API (`geomaps-teselas`),
//   que el service worker no borra al actualizar, con un tope para que no
//   se coman el lugar de la app.
// - Pedir que el navegador no borre lo guardado y mantener la pantalla
//   encendida mientras se mira el mapa.
// - Habilitar la voz de las indicaciones con el primer toque (Safari no deja
//   hablar antes).
//
// Nada de esto pide a otro dominio: la app tiene que arrancar en modo avion.
(function () {
  'use strict';

  var CACHE_TESELAS = 'geomaps-teselas';
  var LLAVE_GUARDADA = 'geomaps.guardadaEl';
  var LLAVE_VERSION = 'geomaps.version';

  var oyentes = [];
  var registro = null;
  var pidioActualizar = false;
  var bloqueo = null;
  var quiereEncendida = false;

  var estado = {
    listaSinSenal: false,
    guardando: false,
    hechos: 0,
    total: 0,
    actualizacion: false,
    error: null,
    guardadaEl: leerFecha(),
  };

  function leerFecha() {
    try {
      var v = localStorage.getItem(LLAVE_GUARDADA);
      return v ? Number(v) : null;
    } catch (_) {
      return null;
    }
  }

  function avisar() {
    for (var i = 0; i < oyentes.length; i++) {
      try {
        oyentes[i]();
      } catch (_) {}
    }
  }

  function base() {
    return document.baseURI;
  }

  function instalada() {
    return (
      navigator.standalone === true ||
      (!!window.matchMedia &&
        window.matchMedia('(display-mode: standalone)').matches)
    );
  }

  function esIphone() {
    return (
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      // iPadOS se presenta como un Mac de escritorio.
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    );
  }

  // ---- Service worker -------------------------------------------------------

  // La app quedo guardada. La fecha es la de la primera vez que esta pagina
  // ve correr cada version: es lo que dice el aviso de "sin senal".
  function listo() {
    estado.listaSinSenal = true;
    estado.guardando = false;
    estado.error = null;
    avisar();
    versionSw().then(function (v) {
      try {
        if (v && localStorage.getItem(LLAVE_VERSION) !== v) {
          localStorage.setItem(LLAVE_VERSION, v);
          localStorage.setItem(LLAVE_GUARDADA, String(Date.now()));
        }
      } catch (_) {}
      estado.guardadaEl = leerFecha() || Date.now();
      avisar();
    });
  }

  function vigilar(reg) {
    if (reg.waiting && navigator.serviceWorker.controller) {
      estado.actualizacion = true;
      avisar();
    }
    reg.addEventListener('updatefound', function () {
      var nuevo = reg.installing;
      if (!nuevo) return;
      nuevo.addEventListener('statechange', function () {
        if (nuevo.state === 'installed' && navigator.serviceWorker.controller) {
          // Una version nueva bajo completa y espera a que la acepten.
          estado.actualizacion = true;
          avisar();
        } else if (nuevo.state === 'redundant' && !estado.listaSinSenal) {
          estado.guardando = false;
          estado.error =
            'No se pudo guardar la app completa en el telefono. Sigue sola ' +
            'desde donde quedo, en un rato o la proxima vez que se abra con ' +
            'senal.';
          avisar();
          reintentarInstalacion();
        }
      });
    });
  }

  // La primera instalacion fallo (se corto la senal a mitad): con la app
  // abierta se vuelve a probar cada tanto, sin esperar a que la cierren. Lo
  // ya bajado no se repite (ver tools/pwa/sw_plantilla.js).
  var ESPERA_REINSTALAR = 2 * 60 * 1000;
  var reinstalar = null;

  function reintentarInstalacion() {
    if (reinstalar) return;
    reinstalar = setTimeout(function () {
      reinstalar = null;
      if (estado.listaSinSenal) return;
      if (navigator.onLine === false) {
        reintentarInstalacion();
        return;
      }
      inscribir()
        .then(function (reg) {
          // Si ya habia una version andando, register() no busca otra: hay
          // que pedirlo. Sin ninguna, register() ya empezo a instalar.
          if (reg.active) return reg.update();
        })
        .catch(function () {
          reintentarInstalacion();
        });
    }, ESPERA_REINSTALAR);
  }

  function inscribir() {
    return navigator.serviceWorker
      .register(new URL('sw.js', base()).href, {
        scope: new URL('./', base()).pathname,
        updateViaCache: 'none',
      })
      .then(function (reg) {
        if (reg !== registro) {
          registro = reg;
          vigilar(reg);
        }
        return reg;
      });
  }

  function alMensaje(e) {
    var m = e.data || {};
    if (m.tipo === 'progreso' && !estado.listaSinSenal) {
      estado.guardando = true;
      estado.hechos = m.hechos;
      estado.total = m.total;
      estado.error = null;
      avisar();
    }
  }

  function buscarVersion() {
    if (registro && navigator.onLine !== false) {
      registro.update().catch(function () {});
    }
  }

  function registrar() {
    if (!('serviceWorker' in navigator)) return;
    var sw = navigator.serviceWorker;
    sw.addEventListener('message', alMensaje);
    sw.addEventListener('controllerchange', function () {
      if (pidioActualizar) {
        window.location.reload();
      } else {
        // Primera instalacion: el service worker tomo esta pagina.
        listo();
      }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') buscarVersion();
    });
    setInterval(buscarVersion, 30 * 60 * 1000);
    inscribir()
      .then(function (reg) {
        if (sw.controller && reg.active) listo();
      })
      .catch(function () {
        // No se pudo ni pedir sw.js: sin senal en la primera visita, o una
        // app sin sw.js (un `flutter run`). La app abre igual, y se vuelve a
        // probar en un rato.
        reintentarInstalacion();
      });
  }

  // Se registra despues del primer cuadro: la app ya bajo lo suyo y lo que
  // el service worker pide vuelve del cache del navegador sin gastar datos.
  var registrado = false;
  function registrarUnaVez() {
    if (registrado) return;
    registrado = true;
    registrar();
  }
  window.addEventListener('flutter-first-frame', registrarUnaVez);
  window.addEventListener('load', function () {
    setTimeout(registrarUnaVez, 8000);
  });

  // Que el navegador no borre lo guardado cuando le falte espacio. Safari lo
  // concede a las apps instaladas en la pantalla de inicio.
  try {
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(function () {});
    }
  } catch (_) {}

  function actualizar() {
    if (!registro) return Promise.resolve(false);
    return registro
      .update()
      .catch(function () {})
      .then(function () {
        var esperando = registro.waiting;
        if (!esperando) return false;
        pidioActualizar = true;
        esperando.postMessage({ tipo: 'activar' });
        return true;
      });
  }

  function versionSw() {
    var c = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (!c) return Promise.resolve(null);
    return new Promise(function (ok) {
      var canal = new MessageChannel();
      var espera = setTimeout(function () {
        ok(null);
      }, 3000);
      canal.port1.onmessage = function (e) {
        clearTimeout(espera);
        ok(e.data || null);
      };
      c.postMessage({ tipo: 'version' }, [canal.port2]);
    });
  }

  function espacio() {
    if (!navigator.storage || !navigator.storage.estimate) {
      return Promise.resolve(null);
    }
    var protegido = navigator.storage.persisted
      ? navigator.storage.persisted().catch(function () {
          return null;
        })
      : Promise.resolve(null);
    return Promise.all([navigator.storage.estimate(), protegido]).then(
      function (r) {
        return {
          usado: r[0].usage || 0,
          cuota: r[0].quota || 0,
          protegido: typeof r[1] === 'boolean' ? r[1] : null,
        };
      }
    );
  }

  // ---- Imagenes del mapa ----------------------------------------------------

  function leerTesela(url) {
    if (!('caches' in window)) return Promise.resolve(null);
    return caches
      .open(CACHE_TESELAS)
      .then(function (c) {
        return c.match(url);
      })
      .then(function (r) {
        if (!r) return null;
        var h = r.headers;
        return r.arrayBuffer().then(function (b) {
          var modificada = h.get('x-geomaps-modificada');
          return {
            bytes: new Uint8Array(b),
            vence: Number(h.get('x-geomaps-vence')) || 0,
            modificada: modificada ? Number(modificada) : null,
            etag: h.get('x-geomaps-etag'),
          };
        });
      });
  }

  function guardarTesela(url, bytes, vence, modificada, etag) {
    if (!('caches' in window)) return Promise.resolve();
    return caches.open(CACHE_TESELAS).then(function (c) {
      var cuerpo = bytes
        ? Promise.resolve(bytes)
        : c.match(url).then(function (vieja) {
            // Sin imagen nueva solo se corre el vencimiento; si no habia
            // copia no hay nada que correr.
            return vieja ? vieja.arrayBuffer() : null;
          });
      return cuerpo.then(function (b) {
        if (!b) return;
        var h = new Headers({
          'content-type': 'application/octet-stream',
          'x-geomaps-vence': String(vence),
        });
        if (modificada != null) h.set('x-geomaps-modificada', String(modificada));
        if (etag) h.set('x-geomaps-etag', etag);
        var poner = function () {
          return c.put(url, new Response(b, { headers: h }));
        };
        return poner().then(
          function () {
            if (++guardadasDesdePoda >= PODAR_CADA) {
              guardadasDesdePoda = 0;
              podarTeselas(MAX_TESELAS);
            }
          },
          function (error) {
            if (!error || error.name !== 'QuotaExceededError') throw error;
            // Se lleno lo que el navegador le da a la app: se sueltan las
            // imagenes mas viejas y se prueba una vez mas. Si la app no
            // tiene lugar, tampoco lo tiene la proxima actualizacion.
            return contarTeselas()
              .then(function (n) {
                return podarTeselas(Math.floor(n * 0.75));
              })
              .then(poner);
          }
        );
      });
    });
  }

  // Cuantas imagenes del mapa se guardan como mucho: unas 8000 son entre 150
  // y 250 MB, bastante mas que todo un predio a nivel 18. Pasado eso se van
  // las que se guardaron hace mas tiempo; la Cache API las devuelve en el
  // orden en que entraron, y una imagen que se renueva vuelve a entrar al
  // final.
  var MAX_TESELAS = 8000;
  var PODAR_CADA = 200;
  var guardadasDesdePoda = 0;
  var podando = null;

  function podarTeselas(maximo) {
    if (!('caches' in window)) return Promise.resolve(0);
    if (podando) return podando;
    podando = caches
      .open(CACHE_TESELAS)
      .then(function (c) {
        return c.keys().then(function (llaves) {
          var sobran = llaves.length - maximo;
          if (sobran <= 0) return 0;
          // Un poco mas que lo justo, para no volver a podar enseguida.
          var viejas = llaves.slice(0, sobran + Math.floor(maximo / 20));
          return Promise.all(
            viejas.map(function (r) {
              return c.delete(r);
            })
          ).then(function () {
            return viejas.length;
          });
        });
      })
      .catch(function () {
        return 0;
      })
      .then(function (n) {
        podando = null;
        return n;
      });
    return podando;
  }

  // Una vez por visita, con la app ya andando: alguien que miro mucho mapa
  // antes de que existiera el tope queda dentro de el.
  window.addEventListener('load', function () {
    setTimeout(function () {
      podarTeselas(MAX_TESELAS);
    }, 30000);
  });

  function contarTeselas() {
    if (!('caches' in window)) return Promise.resolve(0);
    return caches
      .open(CACHE_TESELAS)
      .then(function (c) {
        return c.keys();
      })
      .then(function (k) {
        return k.length;
      });
  }

  // ---- Pantalla encendida ---------------------------------------------------

  function pantallaEncendida(si) {
    quiereEncendida = si;
    if (!('wakeLock' in navigator)) return Promise.resolve();
    if (!si) {
      var b = bloqueo;
      bloqueo = null;
      return b ? b.release().catch(function () {}) : Promise.resolve();
    }
    if (bloqueo) return Promise.resolve();
    return navigator.wakeLock
      .request('screen')
      .then(function (b) {
        bloqueo = b;
        b.addEventListener('release', function () {
          if (bloqueo === b) bloqueo = null;
        });
      })
      .catch(function () {});
  }

  // El navegador suelta el bloqueo al esconder la app; al volver se pide de
  // nuevo si el mapa sigue abierto.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && quiereEncendida && !bloqueo) {
      pantallaEncendida(true);
    }
  });

  // ---- Voz ------------------------------------------------------------------

  // Safari no deja hablar a una pagina hasta que la persona la toque, y en una
  // ruta las indicaciones salen de lo que hace el GPS, no de un toque: la
  // primera podia quedar muda. Al primer toque se "dice" algo en silencio, y
  // con eso la voz queda habilitada el resto de la visita.
  function habilitarVoz() {
    document.removeEventListener('touchend', habilitarVoz, true);
    document.removeEventListener('click', habilitarVoz, true);
    try {
      if (!('speechSynthesis' in window)) return;
      var nada = new SpeechSynthesisUtterance(' ');
      nada.volume = 0;
      window.speechSynthesis.speak(nada);
    } catch (_) {}
  }
  if (esIphone()) {
    document.addEventListener('touchend', habilitarVoz, true);
    document.addEventListener('click', habilitarVoz, true);
  }

  window.geomapsPwa = {
    base: base,
    instalada: instalada,
    esIphone: esIphone,
    navegador: function () {
      return navigator.userAgent;
    },
    estado: function () {
      return estado;
    },
    alCambiar: function (f) {
      oyentes.push(f);
    },
    actualizar: actualizar,
    espacio: espacio,
    versionSw: versionSw,
    leerTesela: leerTesela,
    guardarTesela: guardarTesela,
    contarTeselas: contarTeselas,
    podarTeselas: podarTeselas,
    pantallaEncendida: pantallaEncendida,
  };
})();
