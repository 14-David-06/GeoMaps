from functools import lru_cache

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Todo lo que el backend necesita saber y la app nunca puede ver.

    La regla que ordena este archivo: ninguna de estas cadenas puede terminar
    dentro del APK. El telefono conoce la URL del backend y su propia
    APP_API_KEY, y nada mas.
    """

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    app_api_key: str = ""

    # --- Airtable --------------------------------------------------------
    airtable_token: str = ""
    airtable_base_id: str = ""
    airtable_tabla_usuarios: str = "Usuarios"
    airtable_tabla_dispositivos: str = "Dispositivos"
    airtable_tabla_proyectos: str = "Proyectos"
    airtable_tabla_mapas: str = "Mapas"
    airtable_tabla_trazados: str = "Trazados"
    airtable_tabla_waypoints: str = "Waypoints"
    airtable_tabla_archivos: str = "Archivos"
    airtable_tabla_sincronizaciones: str = "Sincronizaciones"
    # El seguimiento de las vueltas de camiones. Si la tabla no existe, las
    # vueltas se toman igual pero sin control: ver services/viajes.py.
    airtable_tabla_vueltas: str = "Vueltas"
    # Los fallos que la app anota en el telefono. Si la tabla no existe, la
    # subida responde 500 y la app los guarda hasta que exista: ver
    # services/errores_app.py y scripts/crear_tabla_errores.py.
    airtable_tabla_errores: str = "Errores"

    # --- Identidad: Google + Airtable ------------------------------------
    # Registro abierto con cuenta de Google. No hay proveedor de identidad de
    # por medio: este backend verifica el ID token contra el JWKS de Google y
    # guarda la persona en Airtable. Ninguna contrasena existe en el sistema.

    # El client id de tipo **Web** del proyecto de Google Cloud. Es el que la
    # app manda como `serverClientId` y el que aparece en el `aud` del token.
    # El gran tropiezo de Android: sin este, `google_sign_in` entrega la sesion
    # pero NO entrega idToken, y el backend se queda sin nada que verificar.
    google_client_id_web: str = ""

    # El client id de tipo Android. No viaja en el token, pero tiene que existir
    # en Google Cloud con la huella SHA-1 de la firma del APK o el login falla
    # en el telefono con un error que no explica nada (ApiException: 10).
    google_client_id_android: str = ""

    # Secreto con el que se firman NUESTROS JWT. No tiene nada que ver con
    # Google. Rotarlo cierra todas las sesiones abiertas, que es justamente lo
    # que se quiere si alguna vez se filtra.
    # Generar con: python -c "import secrets; print(secrets.token_urlsafe(48))"
    jwt_secret: str = ""

    # Cuanto dura nuestro JWT. Largo a proposito: es lo que permite entrar con
    # senal una vez y trabajar un mes en el monte sin volver a ver un login.
    # El de Google vence en una hora y no serviria para eso.
    jwt_ttl_dias: int = 30

    # Techo de almacenamiento por cuenta. Lo mismo: con registro abierto, el
    # limite tiene que existir antes de que exista el primer abuso.
    cuota_mb_por_usuario: int = 2048

    # --- AWS S3 ----------------------------------------------------------
    aws_access_key_id: str = ""
    aws_secret_access_key: str = ""

    # Region real, no "auto": eso era de Cloudflare R2. S3 firma con la region
    # y una equivocada responde SignatureDoesNotMatch, que no dice que el
    # problema sea la region.
    aws_region: str = "us-east-1"
    s3_bucket: str = "sirius-geo-maps"

    # CloudFront, si lo hay. Vacio = todo sale por URL prefirmada, que es lo
    # correcto para un bucket privado.
    s3_cloudfront_url: str = ""

    # Lectura larga porque bajar 400 MB de MBTiles sobre red rural tarda: si la
    # URL vence a mitad, la descarga reanudable reintenta contra una URL
    # muerta y el error que ve el usuario no dice nada util.
    s3_ttl_lectura: int = 86400
    s3_ttl_escritura: int = 3600

    # --- Supabase de SiriusFleet (planilla de vagones) --------------------
    # El modulo de camiones lee de ahi las vueltas pendientes y anota la salida
    # cuando un conductor confirma. Va por el backend y no desde el APK: la
    # llave no puede viajar en el bolsillo de nadie. Basta la anon key (las
    # policies de la planilla dejan leer y actualizar); nunca la service_role.
    supabase_url: str = ""
    supabase_key: str = ""

    # --- Paginas publicas (/privacidad, /eliminar-cuenta) -------------------
    # A donde se escribe para ejercer los derechos sobre los datos o pedir la
    # baja sin la app. Sale publicado en las dos paginas y en la ficha de Play.
    contacto_privacidad: str = "david@siriusregenerative.com"

    # --- Actualizaciones del APK -----------------------------------------
    # El manifiesto de la version vigente. Lo escribe tools/publicar_apk.py y
    # lo lee services/version_app.py. Los dias de gracia viajan adentro del
    # manifiesto, asi que cambiarlos no pide redeploy.
    s3_llave_manifiesto_app: str = "app/version.json"

    # --- App web (iPhone) ---------------------------------------------------
    # Dominios desde donde la PWA puede llamar a este API, separados por coma.
    # La PWA servida en /geomaps/ de este mismo dominio no lo necesita. Esto es
    # para cuando la app se abre en un dominio y el API esta en otro, como la
    # de produccion contra el servidor de pruebas. Con https y sin barra final.
    cors_origenes: str = (
        "https://geo-maps-seven.vercel.app,https://geomaps-pruebas.vercel.app"
    )

    def origenes_cors(self) -> list[str]:
        return [
            o.strip().rstrip("/")
            for o in self.cors_origenes.split(",")
            if o.strip()
        ]

    @field_validator("*", mode="before")
    @classmethod
    def _limpiar(cls, valor):
        """Saca espacios, saltos de linea y comillas de los bordes.

        Un valor pegado en el panel de Vercel con un salto de linea al final, o
        entre comillas, rompe sin explicacion: AWS_REGION asi hacia fallar toda
        lectura del bucket (InvalidRegionError) y las apps nunca se enteraban
        de una version nueva.
        """
        if isinstance(valor, str):
            return valor.strip().strip('"').strip("'").strip()
        return valor


@lru_cache
def get_settings() -> Settings:
    return Settings()
