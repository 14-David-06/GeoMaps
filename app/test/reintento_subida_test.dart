import 'dart:async';
import 'dart:convert';

import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geomaps/core/api_client.dart';
import 'package:geomaps/core/geo.dart';
import 'package:geomaps/data/db/app_database.dart';
import 'package:geomaps/data/db/enums.dart';
import 'package:geomaps/data/trazados_repository.dart';
import 'package:geomaps/data/waypoints_repository.dart';
import 'package:geomaps/state/reintento_subida.dart';
import 'package:geomaps/state/sincronizador.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

/// En el iPhone la subida se reintenta sola cuando no llego al servidor: con
/// esperas cada vez mas largas, y en el acto al volver la app al frente.
void main() {
  group('ReintentoSubida', () {
    late List<_Temporizador> programados;
    late int intentos;
    late DateTime ahora;
    late ReintentoSubida reintento;

    setUp(() {
      programados = [];
      intentos = 0;
      ahora = DateTime(2026, 12, 9, 8);
      reintento = ReintentoSubida(
        () => intentos++,
        temporizador: (espera, alVencer) {
          final t = _Temporizador(espera, alVencer);
          programados.add(t);
          return t;
        },
        reloj: () => ahora,
      );
    });

    test('cada fallo seguido espera mas, hasta el tope', () {
      final esperas = <Duration>[];
      for (var i = 0; i < 6; i++) {
        reintento.alTerminar(reintentable: true);
        esperas.add(programados.last.espera);
        programados.last.vencer();
      }
      expect(esperas, [
        const Duration(seconds: 30),
        const Duration(minutes: 1),
        const Duration(minutes: 2),
        const Duration(minutes: 5),
        const Duration(minutes: 5),
        const Duration(minutes: 5),
      ]);
      expect(intentos, 6);
    });

    test('un intento que sale bien vuelve a empezar las esperas', () {
      reintento.alTerminar(reintentable: true);
      reintento.alTerminar(reintentable: true);
      reintento.alTerminar(reintentable: true);
      expect(reintento.esperaProgramada, const Duration(minutes: 2));

      reintento.alTerminar(reintentable: false);
      expect(reintento.esperaProgramada, isNull);
      expect(programados.every((t) => !t.isActive), isTrue);

      reintento.alTerminar(reintentable: true);
      expect(reintento.esperaProgramada, const Duration(seconds: 30));
    });

    test('lo que reintentar no arregla no programa nada', () {
      reintento.alTerminar(reintentable: false);
      expect(programados, isEmpty);
      expect(reintento.esperaProgramada, isNull);
    });

    test('al volver al frente prueba en el acto y suelta el programado', () {
      reintento.alTerminar(reintentable: true);
      final programado = programados.single;

      reintento.alVolver();
      expect(intentos, 1);
      expect(programado.isActive, isFalse);
      expect(reintento.esperaProgramada, isNull);
    });

    test('volver al frente muchas veces seguidas no prueba cada vez', () {
      reintento.alVolver();
      ahora = ahora.add(const Duration(seconds: 3));
      reintento.alVolver();
      ahora = ahora.add(const Duration(seconds: 5));
      reintento.alVolver();
      expect(intentos, 1);

      ahora = ahora.add(ReintentoSubida.entreVueltas);
      reintento.alVolver();
      expect(intentos, 2);
    });

    test('algo recien guardado se intenta en un momento, sin esperar el '
        'turno', () {
      reintento.alTerminar(reintentable: true);
      reintento.alTerminar(reintentable: true);
      reintento.alTerminar(reintentable: true);
      expect(reintento.esperaProgramada, const Duration(minutes: 2));

      reintento.pronto();
      expect(reintento.esperaProgramada, ReintentoSubida.alGuardar);
      expect(programados.where((t) => t.isActive), hasLength(1));
      programados.last.vencer();
      expect(intentos, 1);

      // Si tampoco llego, sigue la cuenta de esperas donde iba.
      reintento.alTerminar(reintentable: true);
      expect(reintento.esperaProgramada, const Duration(minutes: 5));
    });

    test('cancelar suelta el programado', () {
      reintento.alTerminar(reintentable: true);
      reintento.cancelar();
      expect(programados.single.isActive, isFalse);
      expect(reintento.esperaProgramada, isNull);
    });
  });

  group('El sincronizador dice si vale la pena reintentar', () {
    late AppDatabase db;
    late TrazadosRepository trazados;
    late WaypointsRepository puntos;

    setUp(() async {
      db = AppDatabase(NativeDatabase.memory());
      trazados = TrazadosRepository(db);
      puntos = WaypointsRepository(db);
      await puntos.marcar(
        usuarioCodigo: 'u1',
        nombre: 'Alcantarilla',
        punto: const PuntoGeo(4.45, -72.96),
        simbolo: SimboloWaypoint.fuenteDeAgua,
        precisionM: 6,
        marcadoEn: DateTime.utc(2026, 12, 9, 14),
      );
    });
    tearDown(() => db.close());

    Future<EstadoSincronizacion> subirCon(MockClient cliente) async {
      final api = ApiClient(cliente: cliente)..token = 'jwt';
      final sync = Sincronizador(db, trazados, api, 'u1');
      await sync.sincronizar();
      return sync.state;
    }

    test('sin conexion: reintentable, y el punto sigue pendiente', () async {
      final estado = await subirCon(
        MockClient((_) async => throw http.ClientException('Failed to fetch')),
      );
      expect(estado.reintentable, isTrue);
      expect(estado.error, isNotNull);
      expect(await puntos.pendientes('u1'), hasLength(1));
    });

    test('el servidor caido (5xx): reintentable', () async {
      final estado = await subirCon(
        MockClient((_) async => http.Response('{"detail":"caido"}', 503)),
      );
      expect(estado.reintentable, isTrue);
    });

    test('el servidor rechaza el dato: no se reintenta solo', () async {
      final estado = await subirCon(
        MockClient((_) async => http.Response('{"detail":"no se puede"}', 422)),
      );
      expect(estado.reintentable, isFalse);
      expect(estado.error, isNotNull);
    });

    test('la sesion vencida tampoco se arregla reintentando', () async {
      final estado = await subirCon(
        MockClient((_) async => http.Response('{"detail":"vencida"}', 401)),
      );
      expect(estado.reintentable, isFalse);
    });

    test('si sale bien no hay nada que reintentar', () async {
      final estado = await subirCon(
        MockClient((pedido) async {
          final cuerpo = jsonDecode(pedido.body) as Map<String, dynamic>;
          return http.Response(
            jsonEncode({
              'waypoints': [
                for (final w in (cuerpo['waypoints'] as List? ?? const []))
                  {'codigo': (w as Map)['codigo'], 'ok': true},
              ],
            }),
            200,
          );
        }),
      );
      expect(estado.reintentable, isFalse);
      expect(estado.error, isNull);
      expect(await puntos.pendientes('u1'), isEmpty);
    });
  });
}

class _Temporizador implements Timer {
  _Temporizador(this.espera, this._alVencer);

  final Duration espera;
  final void Function() _alVencer;
  bool _activo = true;

  void vencer() {
    if (!_activo) return;
    _activo = false;
    _alVencer();
  }

  @override
  void cancel() => _activo = false;

  @override
  bool get isActive => _activo;

  @override
  int get tick => 0;
}
