"""
================================================================================
 PERSISTENCIA DEL HISTÓRICO DE TELEMETRÍA (SQLite)  —  módulo OPCIONAL del core
================================================================================

Guarda cada telemetría recibida en una base SQLite para que las gráficas de la
web tengan MEMORIA: sobreviven a reinicios del servidor y del navegador.

- Usa solo `sqlite3` de la biblioteca estándar (sin frameworks ni ORMs): respeta
  la restricción de la cátedra.
- Modo WAL + un único objeto de conexión protegido por un `threading.Lock`:
  el servidor escribe desde el hilo del listener UDP y lee desde los hilos de
  los clientes TCP, así que toda operación pasa por la sección crítica.
- Retención acotada: se purgan las filas más viejas que `retencion_seg` para que
  la base no crezca sin límite.

El archivo .db (y sus -wal/-shm) está en .gitignore: no se versiona.
================================================================================
"""

import os
import sqlite3
import threading
import time

RUTA_DB_POR_DEFECTO = os.path.join(os.path.dirname(os.path.abspath(__file__)), "historial.db")
RETENCION_SEG_DEFECTO = 6 * 3600          # 6 horas de histórico
INTERVALO_PURGA_SEG = 60.0                # cada cuánto, como mucho, se purga


class HistorialStore:
    """Almacén SQLite del histórico de métricas por nodo."""

    def __init__(self, ruta: str = None, retencion_seg: float = RETENCION_SEG_DEFECTO):
        self.ruta = ruta or RUTA_DB_POR_DEFECTO
        self.retencion_seg = retencion_seg
        self._lock = threading.Lock()
        self._ultima_purga = 0.0
        # check_same_thread=False: la conexión la comparten varios hilos, pero
        # el Lock serializa cada acceso, así que es seguro.
        self._con = sqlite3.connect(self.ruta, check_same_thread=False)
        self._con.execute("PRAGMA journal_mode=WAL")
        self._con.execute(
            """CREATE TABLE IF NOT EXISTS historial (
                   node_id TEXT NOT NULL,
                   ts      REAL NOT NULL,
                   cpu     REAL,
                   ram     REAL,
                   disco   REAL,
                   estado  TEXT
               )"""
        )
        self._con.execute("CREATE INDEX IF NOT EXISTS idx_hist_nodo_ts ON historial(node_id, ts)")
        # Registro de eventos: actividad (logins, EXEC, altas/recuperaciones) y
        # riesgos (caídas, métricas altas, accesos denegados). Para la auditoría.
        self._con.execute(
            """CREATE TABLE IF NOT EXISTS eventos (
                   ts        REAL NOT NULL,
                   categoria TEXT,   -- 'actividad' | 'riesgo'
                   nivel     TEXT,   -- 'info' | 'warning' | 'critico'
                   node_id   TEXT,   -- nodo o usuario afectado
                   texto     TEXT
               )"""
        )
        self._con.execute("CREATE INDEX IF NOT EXISTS idx_ev_ts ON eventos(ts)")
        self._con.commit()

    def guardar(self, node_id: str, cpu, ram, disco, estado: str, ts: float = None):
        """Inserta una muestra de telemetría y, cada tanto, purga lo viejo."""
        ts = time.time() if ts is None else ts
        with self._lock:
            self._con.execute(
                "INSERT INTO historial(node_id, ts, cpu, ram, disco, estado) VALUES(?,?,?,?,?,?)",
                (node_id, ts, cpu, ram, disco, estado),
            )
            self._con.commit()
            if ts - self._ultima_purga >= INTERVALO_PURGA_SEG:
                self._ultima_purga = ts
                self._con.execute("DELETE FROM historial WHERE ts < ?", (ts - self.retencion_seg,))
                self._con.commit()

    def historial(self, node_id: str, limite: int = 60) -> list:
        """
        Últimas `limite` muestras de un nodo, ordenadas de la más vieja a la más
        nueva. Cada fila es (cpu, ram, disco).
        """
        with self._lock:
            cur = self._con.execute(
                "SELECT cpu, ram, disco FROM historial WHERE node_id=? ORDER BY ts DESC LIMIT ?",
                (node_id, max(1, int(limite))),
            )
            filas = cur.fetchall()
        filas.reverse()
        return filas

    def registrar_evento(self, categoria: str, nivel: str, node_id: str, texto: str, ts: float = None):
        """Registra un evento de auditoría (actividad o riesgo)."""
        ts = time.time() if ts is None else ts
        # El texto se saneará en el protocolo; acá solo evitamos saltos de línea.
        texto = str(texto).replace("\n", " ").replace("\r", " ")
        try:
            with self._lock:
                self._con.execute(
                    "INSERT INTO eventos(ts, categoria, nivel, node_id, texto) VALUES(?,?,?,?,?)",
                    (ts, categoria, nivel, node_id, texto),
                )
                self._con.commit()
                # Purga: conservar ~24h de eventos (son menos frecuentes que la telemetría).
                self._con.execute("DELETE FROM eventos WHERE ts < ?", (ts - 24 * 3600,))
                self._con.commit()
        except Exception:  # noqa: BLE001
            pass

    def eventos(self, limite: int = 100) -> list:
        """
        Últimos `limite` eventos, del más nuevo al más viejo.
        Cada fila: (ts, categoria, nivel, node_id, texto).
        """
        with self._lock:
            cur = self._con.execute(
                "SELECT ts, categoria, nivel, node_id, texto FROM eventos ORDER BY ts DESC LIMIT ?",
                (max(1, int(limite)),),
            )
            return cur.fetchall()

    def cerrar(self):
        with self._lock:
            try:
                self._con.close()
            except Exception:  # noqa: BLE001
                pass
