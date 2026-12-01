import React, { useEffect, useRef, useState } from 'react'
import { NetmonWS, parseNodes, parseRes } from './lib/netmon.js'
import Topologia from './components/Topologia.jsx'

// El token (DIAGNOSTIC, etc.) es el identificador que viaja por el protocolo
// NETMON hasta el agente; la etiqueta es solo lo que ve el usuario en español.
const EXECS = [
  { token: 'DIAGNOSTIC', label: 'Diagnóstico del equipo', icon: '🩺' },
  { token: 'RESTART_SERVICE', label: 'Reiniciar servicio', icon: '🔄' },
  { token: 'CLEAR_LOGS', label: 'Limpiar registros', icon: '🧹' },
]
const EXEC_LABEL = t => (EXECS.find(c => c.token === t) || {}).label || t

// Panel del resultado de una acción remota: estado visual claro (en curso /
// hecho / error) y el detalle del diagnóstico desglosado en tarjetitas.
function ResultadoExec({ res }) {
  if (!res) return null
  const { estado, nodo, accion, code, detalle, ts } = res
  const hora = new Date(ts).toLocaleTimeString('es-AR')

  if (estado === 'enviando') {
    return (
      <div className="exec-res exec-res-wait">
        <div className="exec-res-h">
          <span className="exec-res-spin" />
          <b>Ejecutando {accion}…</b>
          <span className="exec-res-node">{nodo}</span>
        </div>
      </div>
    )
  }

  const ok = estado === 'ok'
  // Marcador solo-ASCII ("real -> ") para no depender de cómo venga codificada
  // la "ó" de "Diagnóstico" (puede llegar precompuesta o descompuesta).
  const pref = 'real -> '
  let items = null
  let texto = detalle
  if (ok && typeof detalle === 'string') {
    const i = detalle.indexOf(pref)   // el detalle es "[NODO] Diagnóstico real -> a · b · ..."
    if (i >= 0) {
      items = detalle.slice(i + pref.length).split(' · ').map(s => s.trim()).filter(Boolean)
      texto = null
    }
  }
  // Separa "Etiqueta valor" (o "Etiqueta: valor") sin romper los que arrancan con número.
  const partirKV = it => {
    const c = it.indexOf(': ')
    if (c > 0) return { k: it.slice(0, c), v: it.slice(c + 2) }
    const s = it.indexOf(' ')
    if (s > 0 && !/^\d/.test(it)) return { k: it.slice(0, s), v: it.slice(s + 1) }
    return { k: null, v: it }
  }

  return (
    <div className={`exec-res ${ok ? 'exec-res-ok' : 'exec-res-err'}`}>
      <div className="exec-res-h">
        <span className="exec-res-ic">{ok ? '✓' : '✕'}</span>
        <b>{ok ? accion : 'No se pudo completar la acción'}</b>
        <span className="exec-res-node">{nodo}</span>
        <span className="exec-res-hora">{hora}</span>
      </div>
      {items && (
        <div className="exec-grid">
          {items.map((it, i) => {
            const { k, v } = partirKV(it)
            return (
              <div className="exec-stat" key={i}>
                {k && <span className="exec-stat-k">{k}</span>}
                <span className="exec-stat-v">{v}</span>
              </div>
            )
          })}
        </div>
      )}
      {texto && <div className="exec-res-txt">{texto}</div>}
      {!ok && code && <div className="exec-res-code">Código del servidor: {code}</div>}
    </div>
  )
}

function estadoClase(e) {
  e = String(e || '').toUpperCase()
  if (e === 'OK') return 'ok'
  if (e === 'WARNING') return 'warn'
  return 'off'
}

// Color de la barra de una métrica según el valor: verde < 70%, ámbar 70–90%,
// rojo > 90%. Así el ojo detecta el problema sin leer el número.
function nivelBarra(v) {
  const n = Number(v) || 0
  if (n >= 90) return 'lvl-crit'
  if (n >= 70) return 'lvl-warn'
  return 'lvl-ok'
}

// Íconos e inferencia de tipo para la pestaña "Red (extra)". El escaneo ARP no
// dice qué es cada equipo, así que se deduce del fabricante (OUI) y el hostname.
const LAN_ICONOS = { printer: '🖨️', router: '🛜', server: '🖥️', phone: '📱', computer: '💻', unknown: '🔌' }
const LAN_REGLAS = [
  [/printer|epson|canon|brother|kyocera|lexmark|impres|print/i, 'printer'],
  [/router|switch|tp-?link|mikrotik|ubiquiti|cisco|d-?link|netgear|aruba|gateway|zte|mercusys/i, 'router'],
  [/server|srv|nas|synology|qnap|vmware|proxmox|esxi/i, 'server'],
  [/iphone|ipad|android|phone|galaxy|redmi|xiaomi|huawei|oppo|vivo|oneplus|motorola|realme|movil|celular/i, 'phone'],
  [/apple|intel|dell|lenovo|asus|acer|msi|microsoft|\bpc\b|laptop|desktop|notebook/i, 'computer'],
]
function tipoHost(h) {
  const s = `${h.vendor || ''} ${h.hostname || ''}`
  for (const [re, t] of LAN_REGLAS) if (re.test(s)) return t
  return 'unknown'
}
function latClase(ms) {
  if (ms == null) return ''
  if (ms < 30) return 'ok'
  if (ms < 100) return 'warn'
  return 'off'
}

// Parsea el histórico que manda el servidor: "<nodo>;c1,c2,..;r1,r2,..;d1,d2,.."
function parseHistorial(payload) {
  const p = String(payload || '').split(';')
  if (p.length < 4) return null
  const nums = (s) => String(s || '').split(',').filter(Boolean).map(Number).filter(x => !Number.isNaN(x))
  return { cpu: nums(p[1]), ram: nums(p[2]), disco: nums(p[3]) }
}

// Parsea los eventos de auditoría: registros separados por 0x1e, campos por 0x1f.
function parseEventos(code) {
  const out = []
  for (const reg of String(code || '').split('\x1e')) {
    if (!reg) continue
    const f = reg.split('\x1f')
    if (f.length < 5) continue
    out.push({ ts: Number(f[0]) * 1000, cat: f[1], niv: f[2], node: f[3], texto: f[4] })
  }
  return out
}

// Cuántas muestras de historia se guardan por nodo (a ~2s por poll, 30 ≈ 1 min).
const SPARK_MAX = 30

// Mini-gráfico de tendencia (sparkline) de CPU/RAM/Disco a partir del historial
// en memoria. Dibuja tres líneas sobre una grilla; el eje Y es fijo 0–100%.
function MiniGrafico({ hist }) {
  const series = [
    { label: 'CPU', color: '#00E5FF', datos: (hist && hist.cpu) || [] },
    { label: 'RAM', color: '#A78BFA', datos: (hist && hist.ram) || [] },
    { label: 'DISK', color: '#34D399', datos: (hist && hist.disco) || [] },
  ]
  const W = 300, H = 72, pad = 6
  const nmax = Math.max(2, ...series.map(s => s.datos.length))
  const puntos = (datos) => {
    if (!datos || datos.length < 2) return ''
    return datos.map((v, i) => {
      const x = pad + (i / (nmax - 1)) * (W - 2 * pad)
      const vv = Math.max(0, Math.min(100, Number(v) || 0))
      const y = H - pad - (vv / 100) * (H - 2 * pad)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    }).join(' ')
  }
  const hayDatos = series.some(s => (s.datos && s.datos.length) >= 2)
  return (
    <div className="spark-wrap">
      <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none"
           role="img" aria-label="Tendencia de CPU, RAM y Disco en el tiempo">
        {[25, 50, 75].map(p => {
          const y = H - pad - (p / 100) * (H - 2 * pad)
          return <line key={p} className="spark-grid" x1={pad} y1={y} x2={W - pad} y2={y} />
        })}
        {series.map(s => (
          <polyline key={s.label} className="spark-line" points={puntos(s.datos)} style={{ stroke: s.color }} />
        ))}
      </svg>
      <div className="spark-leg">
        {series.map(s => (
          <span key={s.label}><i style={{ background: s.color }} />{s.label}</span>
        ))}
        {!hayDatos && <span className="hint">· juntando datos…</span>}
      </div>
    </div>
  )
}

function Login({ onOk }) {
  const [gw, setGw] = useState('ws://127.0.0.1:5003')
  const [user, setUser] = useState('admin')
  const [pass, setPass] = useState('admin123')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  // Autocompleta ws:// con la IP LAN actual si viene de hotspot
  useEffect(() => {
    const host = window.location.hostname
    if (host && host !== 'localhost' && host !== '127.0.0.1') setGw(`ws://${host}:5003`)
  }, [])

  async function entrar(e) {
    e && e.preventDefault()
    setErr(''); setBusy(true)
    const cli = new NetmonWS(gw.trim())
    cli.onLog = () => {}
    try {
      await cli.connect()
      const ping = await cli.cmd('PING')
      const rp = parseRes(ping)
      if (rp.status !== 'OK') throw new Error('Gateway no responde PING')
      const auth = await cli.cmd('AUTH', user.trim(), pass)
      const ra = parseRes(auth)
      if (ra.status !== 'OK') { cli.close(); throw new Error(`[${ra.code}] ${ra.detail}`) }
      // El servidor responde "Bienvenido admin (rol: admin)": de ahí sacamos el rol.
      const mr = /rol:\s*(\w+)/i.exec(ra.detail || '')
      const rol = mr ? mr[1].toLowerCase() : 'operador'
      onOk(cli, { gw: gw.trim(), user: user.trim(), rol })
    } catch (ex) {
      try { cli.close() } catch {}
      setErr(String(ex.message || ex))
    } finally { setBusy(false) }
  }

  return (
    <div className="login-wrap">
      <div className="phone">
        <div className="phone-art">
          <div style={{ fontSize: 28, fontWeight: 900 }}>SDMR 📡</div>
          <div style={{ opacity: .95 }}>Sistema Distribuido de Monitoreo en Red</div>
          <div className="hint" style={{ color: '#E2E8F0', opacity: .9 }}>
            Mismo protocolo <b>NETMON/1.0</b> que la consola Python, con estética NOC
            (centro de operaciones de red). Panel de nodos, topología interactiva y tráfico en vivo.
          </div>
          <div className="hint" style={{ color: '#94A3B8', opacity: .95 }}>
            Hotspot del celu: poné la IP LAN del servidor, ej. ws://192.168.43.10:5003
          </div>
        </div>
        <form className="phone-form" onSubmit={entrar}>
          <h2 style={{ margin: '0 0 4px' }}>Iniciar sesión</h2>
          <div className="hint">Gateway WS → TCP 5001 · UDP 5000 sigue en el servidor Python</div>
          <div className="field"><label>Gateway (editable para hotspot)</label>
            <input value={gw} onChange={e => setGw(e.target.value)} placeholder="ws://192.168.43.10:5003" />
          </div>
          <div className="field"><label>Usuario</label>
            <input value={user} onChange={e => setUser(e.target.value)} />
          </div>
          <div className="field"><label>Contraseña</label>
            <input type="password" value={pass} onChange={e => setPass(e.target.value)} />
          </div>
          <button className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>
            {busy ? 'Conectando…' : 'Entrar'}
          </button>
          {err && <div className="err">{err}</div>}
          <div className="hint" style={{ marginTop: 10 }}>admin / admin123 · operador / operador123</div>
        </form>
      </div>
    </div>
  )
}

export default function App() {
  const [sesion, setSesion] = useState(null) // {cli, gw, user}
  const [tab, setTab] = useState('feed')
  const [nodos, setNodos] = useState([])
  const [conteo, setConteo] = useState('')
  // Estado del enlace con el gateway (WebSocket): ok | reconectando | caido.
  const [conexion, setConexion] = useState('ok')
  const [logs, setLogs] = useState([])
  const [craft, setCraft] = useState('CMD|ACCION_DESCONOCIDA')
  const [execNodo, setExecNodo] = useState('NODO_01')
  const [execCmd, setExecCmd] = useState('DIAGNOSTIC')
  const [execRes, setExecRes] = useState(null)
  const timer = useRef(null)
  // Historial en memoria por nodo para las mini-gráficas: { id: {cpu:[], ram:[], disco:[]} }
  const histRef = useRef({})
  // Alertas en vivo: estado previo por nodo + lista de avisos (toasts) visibles.
  const prevRef = useRef({})
  const [alertas, setAlertas] = useState([])
  // Nodos a los que ya les pedimos el histórico al servidor (una sola vez c/u).
  const seededRef = useRef(new Set())
  // Auditoría (solo admin): eventos de actividad y riesgos guardados en la base.
  const [eventos, setEventos] = useState([])
  // --- Red (extra): servicio HTTP auxiliar (NO usa NETMON/1.0) ---
  const [redServiceUrl, setRedServiceUrl] = useState(() => {
    const h = window.location.hostname
    const host = (!h || h === 'localhost') ? '127.0.0.1' : h
    return `http://${host}:8090`
  })
  const [redSubnet, setRedSubnet] = useState('')
  const [redHosts, setRedHosts] = useState([])
  const [redMetodo, setRedMetodo] = useState('')
  const [redCargando, setRedCargando] = useState(false)
  const [redError, setRedError] = useState('')

  function pushLog(dir, texto) {
    setLogs(prev => [...prev.slice(-199), { h: new Date().toLocaleTimeString(), dir, texto }])
  }

  // Beep corto con Web Audio (sin archivo de sonido). Requiere un gesto previo
  // del usuario (el login ya cuenta); si el navegador lo bloquea, falla en silencio.
  function beep() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext
      const ctx = new AC()
      const o = ctx.createOscillator(), g = ctx.createGain()
      o.connect(g); g.connect(ctx.destination)
      o.type = 'sine'; o.frequency.value = 880
      g.gain.setValueAtTime(0.0001, ctx.currentTime)
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.02)
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.45)
      o.start(); o.stop(ctx.currentTime + 0.47)
      o.onended = () => { try { ctx.close() } catch {} }
    } catch {}
  }

  // Agrega un aviso (toast) que se autodescarta a los 9s.
  function pushAlerta(tipo, titulo, texto) {
    const id = Date.now() + Math.random()
    const item = { id, tipo, titulo, texto, h: new Date().toLocaleTimeString() }
    setAlertas(prev => [...prev.slice(-5), item])
    setTimeout(() => setAlertas(prev => prev.filter(x => x.id !== id)), 9000)
  }

  function conectar(cli, meta) {
    cli.onLog = (dir, texto) => pushLog(dir, texto)
    // Si el WebSocket se cierra, marcamos el enlace como caído en la cabecera.
    cli.onClose = () => setConexion('caido')
    setConexion('ok')
    setSesion({ cli, ...meta })
  }

  // Pide el histórico de un nodo al servidor (SQLite) y lo antepone a su buffer,
  // así la gráfica arranca con memoria (sobrevive recargas y reinicios del server).
  async function seedHistorial(id) {
    try {
      const raw = await sesion.cli.cmd('GET_HISTORY', id)
      const r = parseRes(raw)
      if (r.status !== 'OK') return
      const h = parseHistorial(r.code)
      if (!h || !h.cpu.length) return
      const cur = histRef.current[id] || (histRef.current[id] = { cpu: [], ram: [], disco: [] })
      cur.cpu = [...h.cpu, ...cur.cpu].slice(-SPARK_MAX)
      cur.ram = [...h.ram, ...cur.ram].slice(-SPARK_MAX)
      cur.disco = [...h.disco, ...cur.disco].slice(-SPARK_MAX)
    } catch { /* servidor viejo sin GET_HISTORY: se ignora */ }
  }

  // Pide el registro de eventos de auditoría (solo admin; el server lo exige).
  async function cargarEventos() {
    if (!sesion || sesion.rol !== 'admin') return
    try {
      const raw = await sesion.cli.cmd('GET_EVENTS')
      const r = parseRes(raw)
      if (r.status === 'OK') setEventos(parseEventos(r.code))
    } catch { /* ignorar */ }
  }

  async function refrescar() {
    if (!sesion) return
    try {
      const raw = await sesion.cli.cmd('GET_NODES', 'ALL')
      const r = parseRes(raw)
      if (r.status === 'OK') {
        const lista = parseNodes(r.code)
        setNodos(lista)
        // Acumular historia para las mini-gráficas (buffer corto en memoria).
        const H = histRef.current
        const vivos = new Set(lista.map(n => n.id))
        for (const n of lista) {
          // La primera vez que vemos un nodo, le pedimos su histórico al servidor.
          if (!seededRef.current.has(n.id)) { seededRef.current.add(n.id); seedHistorial(n.id) }
          const h = H[n.id] || (H[n.id] = { cpu: [], ram: [], disco: [] })
          h.cpu.push(Number(n.cpu) || 0)
          h.ram.push(Number(n.ram) || 0)
          h.disco.push(Number(n.disco) || 0)
          if (h.cpu.length > SPARK_MAX) { h.cpu.shift(); h.ram.shift(); h.disco.shift() }
        }
        // Olvidar nodos que ya no están en el registro (purgados por el watchdog).
        for (const id of Object.keys(H)) if (!vivos.has(id)) delete H[id]

        // Alertas en vivo: comparar el estado de cada nodo con el poll anterior.
        const prev = prevRef.current
        let huboCaida = false
        for (const n of lista) {
          const p = prev[n.id]
          const est = String(n.estado).toUpperCase()
          const pest = p ? String(p.estado).toUpperCase() : null
          if (pest && est !== pest) {
            if (est === 'OFFLINE') { pushAlerta('off', `${n.id} se cayó`, `Sin heartbeat · ${n.ip}`); huboCaida = true }
            else if (pest === 'OFFLINE') pushAlerta('ok', `${n.id} se recuperó`, 'Volvió a responder')
            else if (est === 'WARNING') pushAlerta('warn', `${n.id} en WARNING`, `CPU ${n.cpu}% · RAM ${n.ram}%`)
          }
        }
        if (huboCaida) beep()
        const np = {}
        for (const n of lista) np[n.id] = { estado: n.estado }
        prevRef.current = np

        const on = lista.filter(n => n.estado !== 'OFFLINE').length
        setConteo(`${lista.length} nodo(s) · ${on} en línea · ${new Date().toLocaleTimeString()}`)
        setConexion('ok')   // el poll respondió: el enlace está sano
      } else setConteo(`Error: ${r.code}`)
    } catch (e) {
      setConteo('Sin conexión: ' + e.message)
      // Si el socket sigue abierto es un bache puntual; si no, el enlace cayó.
      const abierto = sesion.cli.ws && sesion.cli.ws.readyState === 1
      setConexion(abierto ? 'reconectando' : 'caido')
    }
  }

  useEffect(() => {
    if (!sesion) return
    refrescar()
    timer.current = setInterval(refrescar, 2000)
    return () => clearInterval(timer.current)
  }, [sesion])

  // Auditoría: refrescar los eventos mientras la pestaña esté abierta (solo admin).
  useEffect(() => {
    if (tab !== 'auditoria' || !sesion || sesion.rol !== 'admin') return
    cargarEventos()
    const t = setInterval(cargarEventos, 5000)
    return () => clearInterval(t)
  }, [tab, sesion])

  async function escanearRed() {
    setRedCargando(true); setRedError(''); setRedHosts([])
    try {
      const base = redServiceUrl.replace(/\/$/, '')
      const url = `${base}/scan?subnet=${encodeURIComponent(redSubnet || '192.168.1.0/24')}`
      const res = await fetch(url)
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const data = await res.json()
      setRedHosts(data.hosts || [])
      setRedMetodo(`${data.method || ''} · scapy ${data.scapy_installed ? 'instalado' : 'no instalado'}`)
      if (data.subnet && !redSubnet) setRedSubnet(data.subnet)
    } catch (e) {
      setRedError('No se pudo contactar al servicio HTTP extra (' + redServiceUrl + '): ' + (e.message || e) + '. ¿Está corriendo extras/lan_scan_service.py?')
    } finally { setRedCargando(false) }
  }

  useEffect(() => {
    if (tab !== 'redextra') return
    if (redSubnet) return
    ;(async () => {
      try {
        const base = redServiceUrl.replace(/\/$/, '')
        const res = await fetch(base + '/')
        const data = await res.json()
        if (data && data.suggested_subnet) setRedSubnet(data.suggested_subnet)
        else setRedSubnet('192.168.1.0/24')
      } catch {
        setRedSubnet('192.168.1.0/24')
      }
    })()
  }, [tab, redServiceUrl, redSubnet])

  async function ejecutar() {
    const nodo = execNodo.trim()
    const accion = EXEC_LABEL(execCmd)
    if (!nodo) {
      setExecRes({ estado: 'error', nodo: '—', accion, code: 'FALTA_NODO', detalle: 'Indicá a qué nodo mandar la acción (por ejemplo NODO_01).', ts: Date.now() })
      return
    }
    setExecRes({ estado: 'enviando', nodo, accion, ts: Date.now() })
    try {
      const raw = await sesion.cli.cmd('EXEC', nodo, execCmd)
      const r = parseRes(raw)
      const ok = String(r.status).toUpperCase() === 'OK'
      setExecRes({ estado: ok ? 'ok' : 'error', nodo, accion, code: r.code, detalle: r.detail, ts: Date.now() })
    } catch (e) {
      setExecRes({ estado: 'error', nodo, accion, code: 'SIN_RESPUESTA', detalle: e.message || 'No se pudo contactar al nodo.', ts: Date.now() })
    }
  }

  async function enviarCraft() {
    try {
      const raw = await sesion.cli.sendRaw(craft.trim())
      pushLog('SYS', 'Servidor respondió sin cerrar (RF07 OK): ' + raw)
    } catch (e) { pushLog('SYS', 'Error craft: ' + e.message) }
  }

  function salir() {
    try { sesion.cli.close() } catch {}
    clearInterval(timer.current)
    histRef.current = {}
    prevRef.current = {}
    seededRef.current = new Set()
    setAlertas([]); setEventos([])
    setSesion(null); setNodos([]); setLogs([]); setTab('feed')
  }

  if (!sesion) return <Login onOk={conectar} />

  const total = nodos.length
  const on = nodos.filter(n => n.estado === 'OK').length
  const warn = nodos.filter(n => String(n.estado).toUpperCase() === 'WARNING').length
  const off = nodos.filter(n => String(n.estado).toUpperCase() === 'OFFLINE').length
  const cpuProm = total ? (nodos.reduce((a, n) => a + (n.cpu || 0), 0) / total).toFixed(1) : '0.0'

  return (
    <div>
      <div className="toast-stack">
        {alertas.map(a => (
          <div key={a.id} className={`toast toast-${a.tipo}`} role="alert">
            <span className="toast-ico">{a.tipo === 'off' ? '🔴' : a.tipo === 'warn' ? '⚠️' : '✅'}</span>
            <div className="toast-body"><b>{a.titulo}</b><div className="toast-sub">{a.texto} · {a.h}</div></div>
            <button className="toast-x" onClick={() => setAlertas(prev => prev.filter(x => x.id !== a.id))} aria-label="Cerrar">×</button>
          </div>
        ))}
      </div>

      <div className="topbar"><div className="topbar-inner">
        <div className="logo logo-grad">SDMR</div>
        <span className="pill">{sesion.user} · {sesion.gw}</span>
        <span className={`pill conx conx-${conexion}`} title="Estado del enlace con el gateway (WebSocket)">
          <span className={`dot ${conexion === 'ok' ? 'ok' : conexion === 'reconectando' ? 'warn' : 'bad'}`} />
          {conexion === 'ok' ? 'Conectado' : conexion === 'reconectando' ? 'Reconectando…' : 'Sin conexión'}
        </span>
        <span className="pill">{conteo || 'conectando…'}</span>
        <span style={{ flex: 1 }} />
        <button className="btn btn-ghost" onClick={refrescar}>⟳</button>
        <button className="btn btn-dark" onClick={salir}>Salir</button>
      </div></div>

      <div className="layout">
        <div className="sidebar">
          {[
            ['feed', '◉ En vivo'], ['nodos', '▦ Nodos'], ['topo', '◈ Topología'],
            ['trafico', '⇄ Tráfico'], ['redextra', '🌐 Red (extra)'],
            ...(sesion.rol === 'admin' ? [['auditoria', '🛡️ Auditoría']] : []),
            ['ayuda', '? Ayuda'],
          ].map(([k, l]) => (
            <button key={k} className={'navbtn' + (tab === k ? ' active' : '')} onClick={() => setTab(k)}>{l}</button>
          ))}
          <div className="hint" style={{ padding: '8px 12px' }}>NETMON/1.0<br />UDP 5000 · TCP 5001<br />WS 5003 (gateway)</div>
        </div>

        <div className="feed">
          {tab === 'feed' && (<>
            <div className="card"><div className="card-h">
              <div className="avatar"><div>SD</div></div>
              <div><b>servidor_central</b><div className="hint">Panel en vivo · consulta GET_NODES cada 2s</div></div>
            </div>
            <div className="card-b">
              <div className="kpis">
                <div className="kpi"><b>{total}</b><span>nodos</span></div>
                <div className="kpi"><b style={{ color: 'var(--ok)' }}>{on}</b><span>en línea</span></div>
                <div className="kpi"><b style={{ color: 'var(--warn)' }}>{warn}</b><span>en alerta</span></div>
                <div className="kpi"><b style={{ color: 'var(--off)' }}>{off}</b><span>caídos</span></div>
              </div>
              <div className="hint" style={{ marginTop: 8 }}>CPU promedio red: <b>{cpuProm}%</b> · Wireshark: <b>udp.port==5000</b> telemetría, <b>tcp.port==5001</b> comandos</div>
              <div className="leyenda">
                <span><span className="dot ok" />OK</span>
                <span><span className="dot warn" />alerta (CPU/RAM alto)</span>
                <span><span className="dot bad" />crítico / caído</span>
              </div>
            </div></div>

            <div className="card"><div className="card-h"><b>Historias de nodos</b></div>
              <div className="stories">
                {nodos.length === 0 && <span className="hint">Sin nodos. Levantá agentes UDP en las laptops.</span>}
                {nodos.map(n => (
                  <div key={n.id} className="story" onClick={() => { setExecNodo(n.id); setTab('nodos') }} style={{ cursor: 'pointer' }}>
                    <div className={`ring ${estadoClase(n.estado) === 'ok' ? '' : estadoClase(n.estado)}`}><div>{n.id.slice(-2)}</div></div>
                    <span>{n.id}</span>
                    <span className={`badge ${estadoClase(n.estado)}`}>{n.estado}</span>
                  </div>
                ))}
              </div></div>

            {nodos.length === 0 && (
              <div className="card"><div className="card-b">
                <div className="vacio">
                  <div className="vacio-ico">📡</div>
                  <b>Esperando nodos…</b>
                  <span className="hint">Arrancá un agente para verlo aparecer acá en vivo.</span>
                </div>
              </div></div>
            )}
            {nodos.map(n => (
              <div className={'card' + (String(n.estado).toUpperCase() === 'OFFLINE' ? ' card-off' : '')} key={n.id}><div className="card-h">
                <div className="avatar"><div>{n.id.slice(0, 2)}</div></div>
                <div><b>{n.id}</b> · {n.ip}<div className="hint">❤ {n.cpu}% · 💬 {n.ram}% · 💾 {n.disco}%</div></div>
                <span style={{ flex: 1 }} />
                {n.last != null && String(n.estado).toUpperCase() !== 'OFFLINE' && (
                  <span className={`senal${n.last >= 10 ? ' senal-warn' : ''}`} title="Segundos desde el último heartbeat UDP">hace {Math.round(n.last)}s</span>
                )}
                <span className={`badge ${estadoClase(n.estado)}`}>{n.estado}</span>
              </div>
              <div className="card-b">
                <div className="row">
                  <span className="hint">CPU</span><div className="bar" style={{ flex: 1 }}><i className={nivelBarra(n.cpu)} style={{ width: `${n.cpu}%` }} /></div><b>{n.cpu}%</b>
                </div>
                <div className="row" style={{ marginTop: 6 }}>
                  <span className="hint">RAM</span><div className="bar" style={{ flex: 1 }}><i className={nivelBarra(n.ram)} style={{ width: `${n.ram}%` }} /></div><b>{n.ram}%</b>
                </div>
                <div className="row" style={{ marginTop: 6 }}>
                  <span className="hint">DISK</span><div className="bar" style={{ flex: 1 }}><i className={nivelBarra(n.disco)} style={{ width: `${n.disco}%` }} /></div><b>{n.disco}%</b>
                </div>
                <MiniGrafico hist={histRef.current[n.id]} />
              </div></div>
            ))}
          </>)}

          {tab === 'nodos' && (
            <div className="card"><div className="card-h"><b>Nodos y acciones remotas</b></div>
              <div className="card-b">
                <div className="row">
                  <input value={execNodo} onChange={e => setExecNodo(e.target.value)} style={{ width: 110 }} placeholder="NODO_01" />
                  <select value={execCmd} onChange={e => setExecCmd(e.target.value)}>
                    {EXECS.map(c => <option key={c.token} value={c.token}>{c.icon} {c.label}</option>)}
                  </select>
                  <button className="btn btn-primary" onClick={ejecutar}>Ejecutar acción</button>
                </div>
                <ResultadoExec res={execRes} />
                <div style={{ marginTop: 10, overflow: 'auto' }}>
                  <table><thead><tr><th>Nodo</th><th>IP</th><th>Estado</th><th>CPU</th><th>RAM</th><th>Disco</th></tr></thead>
                    <tbody>{nodos.map(n => (
                      <tr key={n.id} onClick={() => setExecNodo(n.id)} style={{ cursor: 'pointer' }}>
                        <td><b>{n.id}</b></td><td>{n.ip}</td>
                        <td><span className={`badge ${estadoClase(n.estado)}`}>{n.estado}</span></td>
                        <td>{n.cpu}%</td><td>{n.ram}%</td><td>{n.disco}%</td>
                      </tr>))}</tbody></table>
                </div>
              </div></div>
          )}

          {tab === 'topo' && (<Topologia nodos={nodos} />)}

          {tab === 'trafico' && (
            <div className="card"><div className="card-h"><b>Tráfico NETMON/1.0 (prueba RF07)</b></div>
              <div className="card-b">
                <div className="row">
                  <input value={craft} onChange={e => setCraft(e.target.value)} style={{ flex: 1 }} />
                  <button className="btn btn-dark" onClick={enviarCraft}>Enviar trama</button>
                </div>
                <div className="hint" style={{ margin: '6px 0' }}>Probá: DATOS_BASURA_SIN_CMD (ERR_100) · CMD|ACCION_DESCONOCIDA (ERR_103) · CMD|AUTH (ERR_100)</div>
                <div className="log">{logs.map((l, i) => (
                  <div key={i} className={l.dir.toLowerCase()}>{l.h} {l.dir} {l.texto}</div>
                ))}</div>
              </div></div>
          )}

          {tab === 'redextra' && (() => {
            const vivos = redHosts.filter(h => h.alive !== false).length
            return (
            <div className="card">
              <div className="card-h">
                <span className="lan-ico-h">🌐</span>
                <div><b>Red (extra) — descubrimiento de hosts</b><div className="hint">Escaneo ARP + fabricante (OUI) + ping · NO usa NETMON/1.0</div></div>
              </div>
              <div className="card-b">
                <div className="lan-toolbar">
                  <label className="lan-field">
                    <span>Servicio HTTP extra</span>
                    <input value={redServiceUrl} onChange={e => setRedServiceUrl(e.target.value)} placeholder="http://127.0.0.1:8090" />
                  </label>
                  <label className="lan-field" style={{ flex: '0 0 170px' }}>
                    <span>Subred (CIDR)</span>
                    <input value={redSubnet} onChange={e => setRedSubnet(e.target.value)} placeholder="192.168.1.0/24" />
                  </label>
                  <button className="btn btn-primary" onClick={escanearRed} disabled={redCargando}>
                    {redCargando ? '⏳ Escaneando…' : '🔍 Escanear LAN'}
                  </button>
                </div>

                {(redHosts.length > 0 || (redMetodo && !redCargando)) && (
                  <div className="lan-stats">
                    <div className="lan-stat"><b>{redHosts.length}</b><span>hosts</span></div>
                    <div className="lan-stat"><b style={{ color: 'var(--ok)' }}>{vivos}</b><span>responden</span></div>
                    <div className="lan-stat lan-stat-wide"><b className="lan-metodo">{redMetodo || '—'}</b><span>método</span></div>
                  </div>
                )}

                {redError && <div className="err" style={{ marginTop: 12 }}>{redError}</div>}

                {redCargando && redHosts.length === 0 && <div className="lan-skeleton" />}

                {redHosts.length > 0 && (
                  <div className="lan-grid">
                    {redHosts.map(h => {
                      const t = tipoHost(h)
                      const vivo = h.alive !== false
                      const lat = h.latency_ms
                      return (
                        <div className={'lan-host' + (vivo ? '' : ' lan-host-off')} key={h.ip + h.mac}>
                          <div className="lan-host-top">
                            <span className="lan-ico" title={t}>{LAN_ICONOS[t]}</span>
                            <div className="lan-host-id">
                              <b>{h.ip}</b>
                              <span className="lan-vendor" title={h.vendor || ''}>{h.vendor || 'Fabricante desconocido'}</span>
                            </div>
                            <span className={'lan-dot ' + (vivo ? 'on' : 'off')} title={vivo ? 'Responde al ping' : 'Sin respuesta'} />
                          </div>
                          <div className="lan-rows">
                            <div className="lan-r"><span>MAC</span><code>{h.mac}</code></div>
                            <div className="lan-r"><span>Host</span><b title={h.hostname || ''}>{h.hostname || '—'}</b></div>
                            <div className="lan-r"><span>Ping</span>
                              {vivo
                                ? <span className={'lan-lat ' + latClase(lat)}>{lat == null ? 'OK' : lat + ' ms'}</span>
                                : <span className="lan-lat off">sin respuesta</span>}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {redHosts.length === 0 && !redCargando && !redError && (
                  <div className="lan-empty">
                    <div className="lan-empty-ico">📡</div>
                    <b>Sin hosts todavía</b>
                    <span className="hint">Ejecutá <code>extras/lan_scan_service.py</code> y pulsá <b>"Escanear LAN"</b>.</span>
                  </div>
                )}

                <details className="lan-nota">
                  <summary>⚠️ Explicación para la defensa</summary>
                  <div>
                    <b>Formal:</b> Esta sección NO utiliza el protocolo NETMON/1.0 ni los puertos UDP 5000 / TCP 5001 / WS 5003 del SDMR. Es un servicio HTTP auxiliar independiente (puerto 8090) para diagnóstico de red, aislado del monitoreo. El monitoreo de nodos sigue usando exclusivamente NETMON/1.0 sobre UDP/TCP/WebSocket. Si se solicita retirar esta funcionalidad extra, basta con eliminar la carpeta <code>extras/</code> y esta sección: el SDMR queda intacto.<br /><br />
                    <b>Por qué solo muestra IP/MAC/fabricante/ping y no CPU/RAM/Disco:</b> esas métricas son internas del sistema operativo de cada equipo y no se pueden observar desde la red sin un proceso corriendo EN el equipo (el agente SDMR). El descubrimiento solo ve lo que el host expone hacia afuera: su presencia (ARP), su fabricante (OUI de la MAC) y si responde (ping). Por eso descubrimiento y monitoreo son capas complementarias, no una sustituto de la otra.
                  </div>
                </details>
              </div>
            </div>
            )
          })()}

          {tab === 'auditoria' && (() => {
            const riesgos = eventos.filter(e => e.cat === 'riesgo')
            return (<>
              <div className="card"><div className="card-h">
                <span className="lan-ico-h">🛡️</span>
                <div><b>Auditoría — historial de nodos</b><div className="hint">Solo visible para el administrador · actividad y riesgos guardados en la base</div></div>
              </div>
              <div className="card-b">
                <div className="kpis">
                  <div className="kpi"><b>{eventos.length}</b><span>eventos</span></div>
                  <div className="kpi"><b style={{ color: 'var(--off)' }}>{riesgos.length}</b><span>riesgos</span></div>
                  <div className="kpi"><b style={{ color: 'var(--ok)' }}>{eventos.length - riesgos.length}</b><span>actividad</span></div>
                  <div className="kpi"><b>{nodos.length}</b><span>nodos</span></div>
                </div>
              </div></div>

              <div className="card"><div className="card-h"><b>Registro de eventos</b><span style={{ flex: 1 }} /><span className="hint">últimos 100</span></div>
                <div className="card-b">
                  {eventos.length === 0 && <span className="hint">Sin eventos registrados todavía.</span>}
                  <div className="audit-log">
                    {eventos.map((e, i) => (
                      <div key={i} className={`audit-ev audit-${e.niv}`}>
                        <span className="audit-ev-t">{new Date(e.ts).toLocaleTimeString()}</span>
                        <span className={`audit-tag audit-tag-${e.cat}`}>{e.cat}</span>
                        <span className="audit-ev-node">{e.node}</span>
                        <span className="audit-ev-tx">{e.texto}</span>
                      </div>
                    ))}
                  </div>
                </div></div>
            </>)
          })()}

          {tab === 'ayuda' && (
            <div className="card"><div className="card-h"><b>Ayuda hotspot 📱</b></div>
              <div className="card-b hint">
                1) Celular con hotspot → conectar laptop1, laptop2 y tablet a ese WiFi.<br />
                2) Laptop1: <b>python server/server.py</b> + <b>python server/gateway.py 5003 127.0.0.1 5001 --serve-web</b>.<br />
                3) Ver IP con <b>ipconfig</b> (ej. 192.168.43.10) y usarla en agentes y en este Login (ws://...:5003).<br />
                4) Laptop2: <b>python agent/agent.py NODO_02 192.168.43.10 5000 5002</b>.<br />
                5) Web: <b>http://192.168.43.10:5173</b> · Móvil Expo Go: QR de <b>npx expo start --lan</b>.<br />
                6) Firewall: abrir UDP 5000, TCP 5001/5002/5003.
              </div></div>
          )}
        </div>
      </div>
    </div>
  )
}
