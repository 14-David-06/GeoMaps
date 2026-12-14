import 'dart:async';
import 'dart:math' as math;

/// Vuelve a intentar la subida cuando el ultimo intento no llego al servidor.
///
/// Hace falta en la app web del iPhone. Ahi la subida automatica solo arrancaba
/// al abrir la app o cuando el navegador avisaba que volvio la red, y en el
/// lote ese aviso casi nunca llega: el telefono sigue enganchado a la antena
/// aunque no pasen datos, y para Safari hay conexion todo el tiempo. Lo que no
/// subio en el primer intento esperaba a que alguien cerrara y volviera a
/// abrir la app, y un punto marcado con senal esperaba lo mismo.
///
/// Entre intento e intento espera cada vez mas (ver [esperas]) para no gastar
/// bateria ni datos en un lote sin senal, y vuelve a empezar apenas uno sale
/// bien o el servidor contesta algo que reintentar no arregla.
class ReintentoSubida {
  ReintentoSubida(
    this._intentar, {
    Timer Function(Duration, void Function())? temporizador,
    DateTime Function()? reloj,
  }) : _temporizador = temporizador ?? Timer.new,
       _reloj = reloj ?? DateTime.now;

  /// Cuanto esperar despues del primer fallo, del segundo... Del ultimo en
  /// adelante se repite.
  static const esperas = [
    Duration(seconds: 30),
    Duration(minutes: 1),
    Duration(minutes: 2),
    Duration(minutes: 5),
  ];

  /// Al volver al frente se prueba en el acto, pero no mas de una vez cada
  /// tanto: en el iPhone la app pasa por "de vuelta al frente" con cosas tan
  /// chicas como cerrar el centro de control.
  static const entreVueltas = Duration(seconds: 15);

  final void Function() _intentar;
  final Timer Function(Duration, void Function()) _temporizador;
  final DateTime Function() _reloj;

  Timer? _proximo;
  int _fallosSeguidos = 0;
  DateTime? _ultimaVuelta;

  /// Cuanto falta para el proximo intento programado, o nulo si no hay.
  Duration? get esperaProgramada => _proximo == null ? null : _esperaActual;
  Duration? _esperaActual;

  /// Termino un intento de subida. [reintentable]: no llego al servidor, o el
  /// servidor no pudo atenderlo.
  void alTerminar({required bool reintentable}) {
    _cancelarProximo();
    if (!reintentable) {
      _fallosSeguidos = 0;
      return;
    }
    final espera = esperas[math.min(_fallosSeguidos, esperas.length - 1)];
    _fallosSeguidos++;
    _esperaActual = espera;
    _proximo = _temporizador(espera, () {
      _proximo = null;
      _intentar();
    });
  }

  /// Cuanto esperar para subir algo recien guardado.
  static const alGuardar = Duration(seconds: 5);

  /// Hay algo nuevo por subir -un punto marcado, un recorrido cerrado-: se
  /// intenta en un momento, sin esperar el turno. Un momento y no ya: quien
  /// marca varios puntos seguidos los manda juntos.
  void pronto() {
    _cancelarProximo();
    _esperaActual = alGuardar;
    _proximo = _temporizador(alGuardar, () {
      _proximo = null;
      _intentar();
    });
  }

  /// La app volvio al frente: puede haber senal donde antes no habia, asi que
  /// se prueba ya, sin esperar el turno.
  void alVolver() {
    final ahora = _reloj();
    final ultima = _ultimaVuelta;
    if (ultima != null && ahora.difference(ultima) < entreVueltas) return;
    _ultimaVuelta = ahora;
    _cancelarProximo();
    _intentar();
  }

  void cancelar() => _cancelarProximo();

  void _cancelarProximo() {
    _proximo?.cancel();
    _proximo = null;
    _esperaActual = null;
  }
}
