"""CORS para la app web del iPhone.

Safari manda un OPTIONS antes de cada llamada de la PWA desde otro dominio,
porque la app agrega X-API-Key y X-App-Version. Si ese OPTIONS no sale bien,
la app solo ve "ClientException: Load failed".
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from app import main
from app.config import Settings

PRUEBAS = "https://geomaps-pruebas.vercel.app"

cliente = TestClient(main.app)


def _preflight(origen: str):
    return cliente.options(
        "/v1/registro",
        headers={
            "Origin": origen,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-api-key,x-app-version",
        },
    )


def test_el_preflight_del_registro_pasa_desde_un_dominio_permitido():
    r = _preflight(PRUEBAS)
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == PRUEBAS
    permitidas = r.headers["access-control-allow-headers"].lower()
    for cabecera in ("x-api-key", "x-app-version", "content-type"):
        assert cabecera in permitidas


def test_un_dominio_desconocido_no_recibe_permiso():
    r = _preflight("https://otro-sitio.example")
    assert "access-control-allow-origin" not in r.headers


def test_las_respuestas_normales_llevan_la_cabecera():
    r = cliente.get("/health", headers={"Origin": PRUEBAS})
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == PRUEBAS


def test_la_lista_de_dominios_se_limpia():
    s = Settings(cors_origenes=' "https://a.vercel.app/ , https://b.vercel.app,,"')
    assert s.origenes_cors() == ["https://a.vercel.app", "https://b.vercel.app"]
