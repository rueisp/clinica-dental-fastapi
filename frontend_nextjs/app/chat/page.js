'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { supabase } from '@/config/supabase';
import { authFetch, API_ENDPOINTS } from '@/config/api';
import AuthGuard from '@/components/AuthGuard';
import { useUser } from '@/context/UserContext';
import { 
  Send, Bot, User, Phone, Search, ArrowLeft, ExternalLink, 
  MessageSquare, CheckCheck, RefreshCw, Bell, Smartphone,
  ChevronLeft, ChevronRight, Lock, Clock, FileText, X, AlertCircle, CalendarCheck
} from 'lucide-react';
import Link from 'next/link';
import ModalConexionWhatsapp from '@/components/whatsapp/ModalConexionWhatsapp';

function ChatContent() {
  const { user, loading: userLoading } = useUser();
  const searchParams = useSearchParams();
  const router = useRouter();

  useEffect(() => {
    // Esperar a que la autenticación termine de validar antes de evaluar
    if (userLoading) return;

    const planInvalido = user && !user?.is_admin && (
      !user?.plan_info || 
      user?.plan_info?.status !== 'active' || 
      user?.plan_info?.dias_restantes <= 0 ||
      !user?.permissions?.can_use_bot
    );

    if (planInvalido) {
      alert('⚠️ La bandeja de WhatsApp requiere una suscripción activa con módulo Ultra.');
      router.replace('/planes');
    }
  }, [user, userLoading, router]);
  
  const numeroUrlParam = searchParams.get('numero');
  useEffect(() => {
    if (typeof window === 'undefined' || !window.opener) return;
    const params = new URLSearchParams(window.location.search);
    const metaCode = params.get('code');
    const metaError = params.get('error_description') || params.get('error');

    if (metaCode) {
      window.opener.postMessage(
        { type: 'CLOUDENT_META_OAUTH_CODE', code: metaCode },
        window.location.origin
      );
      window.close();
    } else if (metaError) {
      window.opener.postMessage(
        { type: 'CLOUDENT_META_OAUTH_ERROR', error: metaError },
        window.location.origin
      );
      window.close();
    }
  }, []);

  // 🆔 Instancia única de este doctor
  const miInstancia = user?.id ? `doctor_${user.id.replace(/-/g, '_')}` : null;

  const [conversaciones, setConversaciones] = useState({});
  const [pacientesMap, setPacientesMap] = useState({});
  const [chatActivo, setChatActivo] = useState(numeroUrlParam || null);
  const [nuevoMensaje, setNuevoMensaje] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [busqueda, setBusqueda] = useState('');
  const [cargando, setCargando] = useState(true);
  const [modalConexionAbierto, setModalConexionAbierto] = useState(false);
  const [permisoNotificacion, setPermisoNotificacion] = useState('default');
  const [modoNotaInterna, setModoNotaInterna] = useState(false);
  const [soloNotasInternas, setSoloNotasInternas] = useState(false);

  const [motorWhatsapp, setMotorWhatsapp] = useState(null); // 'meta' | null
  const [ventanaApi, setVentanaApi] = useState(null);
  const [cargandoVentana, setCargandoVentana] = useState(false);
  const [ahoraMs, setAhoraMs] = useState(() => Date.now());

  const [modalPlantillasAbierto, setModalPlantillasAbierto] = useState(false);
  const [plantillasMeta, setPlantillasMeta] = useState([]);
  const [cargandoPlantillas, setCargandoPlantillas] = useState(false);
  const [plantillaSeleccionada, setPlantillaSeleccionada] = useState(null);
  const [valoresVariables, setValoresVariables] = useState({});
  const [enviandoPlantilla, setEnviandoPlantilla] = useState(false);
  const [errorPlantilla, setErrorPlantilla] = useState(null);
  
  // 📄 Paginación (7 chats por página)
  const [paginaActual, setPaginaActual] = useState(1);
  const ITEMS_POR_PAGINA = 7;

  const finMensajesRef = useRef(null);
  const pacientesMapRef = useRef({});

  const esBsuidOLid = (valor) => {
    const v = String(valor || '').trim();
    return /^[A-Za-z]{2}\./.test(v) || v.includes('@');
  };

  const formatearIdentificadorChat = (valor) => {
    const v = String(valor || '').trim();
    if (!v) return '';
    return esBsuidOLid(v) ? v : `+${v}`;
  };

  // 1. Permisos de notificación
  const solicitarPermisoNotificaciones = async () => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      const permiso = await Notification.requestPermission();
      setPermisoNotificacion(permiso);
    }
  };

  const lanzarNotificacionNativa = async (numero, texto, nombrePaciente) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    if (Notification.permission !== 'granted') return;

    const titulo = nombrePaciente ? `🔔 ${nombrePaciente}` : `🔔 WhatsApp: ${formatearIdentificadorChat(numero)}`;
    const opciones = {
      body: texto,
      icon: '/apple-touch-icon.png',
      badge: '/apple-touch-icon.png',
      vibrate: [200, 100, 200],
      tag: `msg-${numero}`,
      renotify: true,
      data: { url: `/chat?numero=${numero}` }
    };

    if ('serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.getRegistration();
        if (reg && reg.showNotification) {
          await reg.showNotification(titulo, opciones);
          return;
        }
      } catch (e) {
        console.warn('[Notificación SW Fallback]:', e);
      }
    }
    
    // Respaldo inmediato si el Service Worker no está activo
    new Notification(titulo, opciones);
  };

  // 2. Directorio de pacientes del doctor
  const cargarDirectorioPacientes = async () => {
    try {
      const res = await authFetch(`${API_ENDPOINTS.PACIENTES}?per_page=500`);
      if (res.ok) {
        const data = await res.json();
        const mapa = {};
        (data.pacientes || []).forEach(p => {
          if (p.telefono) {
            const telLimpio = p.telefono.replace(/\D/g, '');
            mapa[telLimpio] = p;
            if (telLimpio.length === 10) {
              mapa[`57${telLimpio}`] = p;
            }
          }
        });
        setPacientesMap(mapa);
        pacientesMapRef.current = mapa;
      }
    } catch (err) {
      console.error('Error al cargar directorio de pacientes:', err);
    }
  };

  // 3. Cargar historial reciente filtrado por la instancia del doctor (Límite operativo: 250 mensajes)
  const cargarHistorial = async () => {
    if (!miInstancia) return;
    try {
      // Traemos únicamente los últimos 250 mensajes para máxima velocidad
      const { data, error } = await supabase
        .from('historial')
        .select('*')
        .eq('instance', miInstancia)
        .order('created_at', { ascending: false })
        .limit(250);

      if (error) throw error;

      // Invertimos el orden para que dentro de cada chat se lean de arriba hacia abajo (cronológico)
      const mensajesOrdenados = (data || []).reverse();

      const agrupados = {};
      mensajesOrdenados.forEach(row => {
        const num = row.numero;
        if (!agrupados[num]) {
          agrupados[num] = [];
        }
        agrupados[num].push(row);
      });

      setConversaciones(agrupados);

      if (numeroUrlParam && agrupados[numeroUrlParam]) {
        setChatActivo(numeroUrlParam);
      } else if (!chatActivo) {
        const numeros = Object.keys(agrupados);
        if (numeros.length > 0) {
          setChatActivo(numeros[numeros.length - 1]);
        } else {
          setChatActivo(null);
        }
      }
    } catch (err) {
      console.error('Error cargando historial de Supabase:', err);
    } finally {
      setCargando(false);
    }
  };

  // 4. Inicialización y suscripción en tiempo real aislada con filtro de servidor
  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setPermisoNotificacion(Notification.permission);
    }

    cargarDirectorioPacientes();

    // Solo inicializamos el historial y el canal si ya tenemos la instancia del doctor cargada
    if (!miInstancia) return;

    cargarHistorial();

    // Escuchar únicamente mensajes de la instancia de este doctor filtrados en el servidor de Supabase
    const canal = supabase
      .channel(`chat-realtime-${miInstancia}`)
      .on(
        'postgres_changes',
        { 
          event: 'INSERT', 
          schema: 'public', 
          table: 'historial',
          filter: `instance=eq.${miInstancia}`
        },
        (payload) => {
          const nuevaFila = payload.new;

          // 🛡️ Filtro defensivo adicional
          if (nuevaFila.instance && nuevaFila.instance !== miInstancia) {
            return;
          }

          const num = nuevaFila.numero;

          setConversaciones(prev => {
            const chatExistente = prev[num] ? [...prev[num], nuevaFila] : [nuevaFila];
            return {
              ...prev,
              [num]: chatExistente
            };
          });

          const esNotaInterna = Boolean(nuevaFila.is_internal) ||
                                nuevaFila.mensaje_paciente === '[Nota Interna]';
          const esRecordatorioAuto = nuevaFila.mensaje_paciente === '[Recordatorio Automático]';
          const esMensajePaciente = nuevaFila.mensaje_paciente && 
                                    nuevaFila.mensaje_paciente !== '[Intervención Doctor/Humano]' &&
                                    !esRecordatorioAuto &&
                                    !esNotaInterna;

          if (esMensajePaciente) {
            const pacienteInfo = pacientesMapRef.current[num] || pacientesMapRef.current[num.replace(/^57/, '')];
            const nombreMostrar = pacienteInfo
              ? `${pacienteInfo.nombres} ${pacienteInfo.apellidos || ''}`.trim()
              : (nuevaFila.contacto_nombre || (nuevaFila.contacto_username ? `@${nuevaFila.contacto_username}` : null));
            lanzarNotificacionNativa(num, nuevaFila.mensaje_paciente, nombreMostrar);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(canal);
    };
  }, [miInstancia]);

  useEffect(() => {
    if (numeroUrlParam) {
      setChatActivo(numeroUrlParam);
    }
  }, [numeroUrlParam]);

  useEffect(() => {
    finMensajesRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [conversaciones, chatActivo]);

  useEffect(() => {
    setPaginaActual(1);
  }, [busqueda]);

const consultarVentanaChat = async (numero) => {
    if (!numero) {
      setVentanaApi(null);
      return;
    }
    setCargandoVentana(true);
    try {
      const res = await authFetch(API_ENDPOINTS.WHATSAPP_META_VENTANA(numero));
      if (res.ok) {
        const data = await res.json();
        setMotorWhatsapp(data.motor || null);
        setVentanaApi(data);
      }
    } catch (err) {
      console.error('Error consultando ventana 24h:', err);
    } finally {
      setCargandoVentana(false);
    }
  };

  useEffect(() => {
    setSoloNotasInternas(false);
    if (!miInstancia || !chatActivo) {
      setVentanaApi(null);
      return;
    }
    consultarVentanaChat(chatActivo);
  }, [miInstancia, chatActivo]);

  useEffect(() => {
    const intervalo = setInterval(() => setAhoraMs(Date.now()), 30000);
    return () => clearInterval(intervalo);
  }, []);

  const cargarPlantillasMeta = async (refrescar = false) => {
    setCargandoPlantillas(true);
    setErrorPlantilla(null);
    try {
      const url = refrescar
        ? `${API_ENDPOINTS.WHATSAPP_META_PLANTILLAS}?refrescar=true`
        : API_ENDPOINTS.WHATSAPP_META_PLANTILLAS;
      const res = await authFetch(url);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || 'No se pudieron consultar las plantillas en Meta.');
      }
      const lista = data.plantillas || [];
      setPlantillasMeta(lista);
      if (lista.length > 0 && !plantillaSeleccionada) {
        seleccionarPlantilla(lista[0]);
      }
    } catch (err) {
      setErrorPlantilla(err.message || 'Error consultando plantillas aprobadas.');
    } finally {
      setCargandoPlantillas(false);
    }
  };

  const seleccionarPlantilla = (tpl) => {
    setPlantillaSeleccionada(tpl);
    setErrorPlantilla(null);
    const infoPac = chatActivo ? (pacientesMap[chatActivo] || pacientesMap[chatActivo.replace(/^57/, '')]) : null;
    const msgsChat = chatActivo ? (conversaciones[chatActivo] || []) : [];
    const waNombreFallback = [...msgsChat].reverse().find((m) => m.contacto_nombre)?.contacto_nombre || '';
    const nombrePac = infoPac ? `${infoPac.nombres} ${infoPac.apellidos || ''}`.trim() : waNombreFallback;
    const consultorio = (user?.nombre_consultorio || '').trim();

    const iniciales = {};
    (tpl?.variables || []).forEach((numVar) => {
      if (numVar === 1 && nombrePac) {
        iniciales[numVar] = nombrePac;
      } else if (numVar === 2 && consultorio) {
        iniciales[numVar] = consultorio;
      } else {
        iniciales[numVar] = '';
      }
    });
    setValoresVariables(iniciales);
  };

  const abrirModalPlantillas = () => {
    setModalPlantillasAbierto(true);
    setErrorPlantilla(null);
    cargarPlantillasMeta(false);
  };

  const renderizarTextoPlantilla = (tpl, valores) => {
    if (!tpl) return '';
    let texto = tpl.body_text || '';
    (tpl.variables || []).forEach((numVar) => {
      const val = (valores[numVar] || '').trim();
      if (val) {
        texto = texto.replaceAll(`{{${numVar}}}`, val);
      }
    });
    return texto;
  };

  const handleEnviarPlantilla = async (e) => {
    e.preventDefault();
    if (!plantillaSeleccionada || !chatActivo || enviandoPlantilla) return;

    const varsRequeridas = plantillaSeleccionada.variables || [];
    const faltante = varsRequeridas.find((v) => !(valoresVariables[v] || '').trim());
    if (faltante !== undefined) {
      setErrorPlantilla(`Completa el campo para la variable {{${faltante}}} antes de enviar.`);
      return;
    }

    const parametrosBody = varsRequeridas.map((v) => (valoresVariables[v] || '').trim());
    const textoRenderizado = renderizarTextoPlantilla(plantillaSeleccionada, valoresVariables);

    setEnviandoPlantilla(true);
    setErrorPlantilla(null);
    try {
      const res = await authFetch(API_ENDPOINTS.WHATSAPP_META_ENVIAR_PLANTILLA, {
        method: 'POST',
        body: JSON.stringify({
          numero: chatActivo,
          nombre_plantilla: plantillaSeleccionada.name,
          idioma: plantillaSeleccionada.language || 'es',
          parametros_body: parametrosBody,
          texto_renderizado: textoRenderizado
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || 'No se pudo enviar la plantilla por Meta Cloud API.');
      }
      setModalPlantillasAbierto(false);
      setPlantillaSeleccionada(null);
      setValoresVariables({});
    } catch (err) {
      setErrorPlantilla(err.message || 'Error al despachar la plantilla.');
    } finally {
      setEnviandoPlantilla(false);
    }
  };  

// 5. Enviar mensaje manual o guardar nota interna privada
  const handleEnviarMensaje = async (e) => {
    e.preventDefault();
    if (!nuevoMensaje.trim() || !chatActivo || enviando) return;

    const textoAEnviar = nuevoMensaje.trim();
    setEnviando(true);

    try {
      const endpoint = modoNotaInterna
        ? API_ENDPOINTS.WHATSAPP_NOTA_INTERNA
        : API_ENDPOINTS.WHATSAPP_ENVIAR;

      const payload = modoNotaInterna
        ? {
            numero: chatActivo,
            texto: textoAEnviar
          }
        : {
            numero: chatActivo,
            texto: textoAEnviar,
            imagen: null
          };

      const response = await authFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      if (!response.ok) {
        const errData = await response.json().catch(() => ({}));
        throw new Error(
          errData.detail ||
          (modoNotaInterna
            ? 'Error al guardar la nota interna'
            : 'Error al despachar el mensaje por WhatsApp')
        );
      }

      setNuevoMensaje('');
    } catch (err) {
      alert(`⚠️ ${err.message || 'No se pudo completar la acción'}`);
    } finally {
      setEnviando(false);
    }
  };

  const listaChats = Object.entries(conversaciones).map(([numero, msgs]) => {
    const ultimoMensaje = msgs[msgs.length - 1] || {};
    const infoPaciente = pacientesMap[numero] || pacientesMap[numero.replace(/^57/, '')];
    const esUltimoInterno = Boolean(ultimoMensaje.is_internal) || ultimoMensaje.mensaje_paciente === '[Nota Interna]';
    const esUltimoRecordatorio = ultimoMensaje.mensaje_paciente === '[Recordatorio Automático]';
    const textoBase = ultimoMensaje.respuesta_enviada || ultimoMensaje.mensaje_paciente || 'Mensaje';
    const cantidadNotas = msgs.filter(
      (m) => Boolean(m.is_internal) || m.mensaje_paciente === '[Nota Interna]'
    ).length;
    let whatsappNombre = '';
    let whatsappUsername = '';
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (!whatsappNombre && msgs[i].contacto_nombre) {
        whatsappNombre = String(msgs[i].contacto_nombre).trim();
      }
      if (!whatsappUsername && msgs[i].contacto_username) {
        whatsappUsername = String(msgs[i].contacto_username).trim().replace(/^@/, '');
      }
      if (whatsappNombre && whatsappUsername) break;
    }
    const ultimoTextoFormateado = esUltimoInterno
      ? `🔒 Nota interna: ${textoBase}`
      : esUltimoRecordatorio
        ? `📅 Recordatorio: ${textoBase}`
        : textoBase;

    return {
      numero,
      mensajes: msgs,
      ultimoTexto: ultimoTextoFormateado,
      fechaUltimo: ultimoMensaje.created_at,
      paciente: infoPaciente,
      whatsappNombre,
      whatsappUsername,
      cantidadNotas
    };
  }).sort((a, b) => new Date(b.fechaUltimo) - new Date(a.fechaUltimo));

  const chatsFiltrados = listaChats.filter(c => {
    const term = (busqueda || '').toLowerCase().trim();
    const nombres = c.paciente?.nombres || '';
    const apellidos = c.paciente?.apellidos || '';
    const nombreCompleto = `${nombres} ${apellidos}`.toLowerCase();
    const waNombre = (c.whatsappNombre || '').toLowerCase();
    const waUser = (c.whatsappUsername || '').toLowerCase();
    return (
      c.numero.toLowerCase().includes(term) ||
      nombreCompleto.includes(term) ||
      waNombre.includes(term) ||
      waUser.includes(term)
    );
  });

  const totalPaginas = Math.max(1, Math.ceil(chatsFiltrados.length / ITEMS_POR_PAGINA));
  const inicio = (paginaActual - 1) * ITEMS_POR_PAGINA;
  const chatsPaginados = chatsFiltrados.slice(inicio, inicio + ITEMS_POR_PAGINA);

  const chatActivoInfo = listaChats.find(c => c.numero === chatActivo);
  const mensajesActivos = conversaciones[chatActivo] || [];
  const notasInternasActivas = mensajesActivos.filter(
    (m) => Boolean(m.is_internal) || m.mensaje_paciente === '[Nota Interna]'
  );
  const mensajesMostrados = soloNotasInternas ? notasInternasActivas : mensajesActivos;

  const ultimoMensajeLocalMs = (() => {
    for (let i = mensajesActivos.length - 1; i >= 0; i--) {
      const m = mensajesActivos[i];
      const esNota = Boolean(m.is_internal) || m.mensaje_paciente === '[Nota Interna]';
      const txt = (m.mensaje_paciente || '').trim();
      if (
        !esNota &&
        txt &&
        txt !== '[Intervención Doctor/Humano]' &&
        txt !== '[Recordatorio Automático]'
      ) {
        const ts = new Date(m.created_at).getTime();
        if (!Number.isNaN(ts)) return ts;
      }
    }
    return null;
  })();

  const ultimoMensajeBackendMs = ventanaApi?.ultimo_mensaje_paciente_at
    ? new Date(ventanaApi.ultimo_mensaje_paciente_at).getTime()
    : null;

  const ultimoMensajePacienteMs =
    ultimoMensajeLocalMs && ultimoMensajeBackendMs
      ? Math.max(ultimoMensajeLocalMs, ultimoMensajeBackendMs)
      : ultimoMensajeLocalMs || ultimoMensajeBackendMs || null;

  const esMotorMeta = motorWhatsapp === 'meta';
  const restanteVentanaMs = ultimoMensajePacienteMs
    ? (ultimoMensajePacienteMs + 24 * 60 * 60 * 1000) - ahoraMs
    : 0;
  const ventanaAbiertaMeta = !esMotorMeta || restanteVentanaMs > 0;
  const ventanaCerradaMeta = esMotorMeta && !cargandoVentana && !ventanaAbiertaMeta;

  const textoVentanaRestante = (() => {
    if (!esMotorMeta) return null;
    if (cargandoVentana && !ultimoMensajePacienteMs) return 'Verificando ventana 24h...';
    if (!ventanaAbiertaMeta) return 'Ventana 24h cerrada';
    const horas = Math.floor(restanteVentanaMs / 3600000);
    const minutos = Math.floor((restanteVentanaMs % 3600000) / 60000);
    return `Ventana 24h abierta · restan ${horas}h ${minutos}m`;
  })();

  return (
    <AuthGuard>
      <div className="max-w-7xl mx-auto h-[calc(100vh-5.5rem)] flex flex-col p-2 sm:p-4 text-black">
        
        {/* Cabecera */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3 px-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 bg-green-500 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-green-100 shrink-0">
              <MessageSquare size={20} />
            </div>
            <div className="min-w-0">
              <h1 className="text-xl sm:text-2xl font-black tracking-tight leading-none">Bandeja de WhatsApp</h1>
              <p className="text-xs text-gray-400 font-bold uppercase tracking-widest mt-1">
                Atención híbrida: Bot 24/7 + Intervención Doctor
              </p>
            </div>
          </div>
          
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/bot-config"
              className="p-2.5 bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 rounded-xl transition-all flex items-center gap-2 text-xs font-bold shadow-sm"
              title="Personalizar Precios, Horarios y Afiches del Bot"
            >
              <Bot size={14} />
              <span className="hidden sm:inline">Configurar Bot</span>
            </Link>

            <button
              onClick={() => setModalConexionAbierto(true)}
              className="p-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl transition-all flex items-center gap-2 text-xs font-bold shadow-sm shadow-green-100 cursor-pointer"
              title="Estado / Vincular WhatsApp"
            >
              <Smartphone size={14} />
              <span className="hidden sm:inline">Vincular WhatsApp</span>
            </button>

            {permisoNotificacion !== 'granted' && (
              <button 
                onClick={solicitarPermisoNotificaciones}
                className="p-2.5 bg-yellow-50 border border-yellow-200 text-yellow-700 rounded-xl hover:bg-yellow-100 transition-all flex items-center gap-1.5 text-xs font-bold shadow-sm"
                title="Activar alertas sonoras"
              >
                <Bell size={14} />
                <span className="hidden sm:inline">Activar Notificaciones</span>
              </button>
            )}

            <button 
              onClick={cargarHistorial} 
              className="p-2.5 bg-white border border-gray-200 text-gray-600 rounded-xl hover:bg-gray-50 transition-all flex items-center gap-2 text-xs font-bold shadow-sm"
              title="Refrescar bandeja"
            >
              <RefreshCw size={14} className={cargando ? 'animate-spin' : ''} />
              <span className="hidden sm:inline">Actualizar</span>
            </button>
          </div>
        </div>

        {/* Contenedor del Chat */}
        <div className="flex-1 min-h-0 bg-white rounded-3xl shadow-sm border border-gray-200 overflow-hidden flex">
          
          {/* Columna Izquierda (Lista de Chats del Doctor) */}
          <div className={`w-full md:w-72 lg:w-80 xl:w-96 shrink-0 border-r border-gray-100 flex flex-col bg-gray-50/50 ${chatActivo ? 'hidden md:flex' : 'flex'}`}>
            
            <div className="p-4 border-b border-gray-100 bg-white">
              <div className="relative">
                <Search size={16} className="absolute left-3.5 top-3.5 text-gray-400" />
                <input 
                  type="text"
                  placeholder="Buscar paciente o número..."
                  value={busqueda}
                  onChange={(e) => setBusqueda(e.target.value)}
                  className="w-full pl-10 pr-4 py-2.5 bg-gray-50 border-none rounded-xl text-sm font-medium focus:ring-2 focus:ring-black/10 outline-none"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-gray-100">
              {cargando ? (
                <div className="p-8 text-center text-gray-400 text-sm animate-pulse">
                  Cargando conversaciones...
                </div>
              ) : chatsPaginados.length === 0 ? (
                <div className="p-8 text-center text-gray-400 text-sm">
                  No hay conversaciones activas
                </div>
              ) : (
                chatsPaginados.map((item) => {
                  const esActivo = item.numero === chatActivo;
                  const nombreMostrar = item.paciente
                    ? `${item.paciente.nombres} ${item.paciente.apellidos || ''}`.toLowerCase()
                    : (item.whatsappNombre || (item.whatsappUsername ? `@${item.whatsappUsername}` : formatearIdentificadorChat(item.numero)));

                  return (
                    <div
                      key={item.numero}
                      onClick={() => setChatActivo(item.numero)}
                      className={`p-3.5 cursor-pointer transition-all flex items-start gap-3 hover:bg-white ${
                        esActivo ? 'bg-white border-l-4 border-black shadow-sm' : ''
                      }`}
                    >
                      <div className={`w-10 h-10 rounded-2xl flex items-center justify-center font-bold text-sm shrink-0 shadow-sm ${
                        item.paciente ? 'bg-blue-100 text-blue-700' : 'bg-gray-200 text-gray-700'
                      }`}>
                        {item.paciente ? <User size={16} /> : <Phone size={15} />}
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between items-baseline mb-0.5 gap-2">
                          <h4 className={`font-bold text-sm text-gray-900 truncate ${item.paciente ? 'capitalize' : ''}`}>
                            {nombreMostrar}
                          </h4>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {item.cantidadNotas > 0 && (
                              <span
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-black"
                                title={`${item.cantidadNotas} nota(s) interna(s) en este chat`}
                              >
                                <Lock size={9} />
                                {item.cantidadNotas}
                              </span>
                            )}
                            <span className="text-[10px] text-gray-400 font-bold">
                              {item.fechaUltimo ? new Date(item.fechaUltimo).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}
                            </span>
                          </div>
                        </div>
                        <p className="text-xs text-gray-500 truncate leading-snug">
                          {item.ultimoTexto}
                        </p>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {totalPaginas > 1 && (
              <div className="p-3 bg-white border-t border-gray-100 flex items-center justify-between">
                <span className="text-[11px] font-bold text-gray-400 uppercase tracking-tight">
                  Pág. {paginaActual} de {totalPaginas} ({chatsFiltrados.length} chats)
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPaginaActual(p => Math.max(1, p - 1))}
                    disabled={paginaActual === 1}
                    className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    onClick={() => setPaginaActual(p => Math.min(totalPaginas, p + 1))}
                    disabled={paginaActual === totalPaginas}
                    className="p-1.5 rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50 disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                  >
                    <ChevronRight size={16} />
                  </button>
                </div>
              </div>
            )}

          </div>

          {/* Columna Derecha (Chat Activo) */}
          <div className={`flex-1 min-w-0 flex flex-col bg-white ${!chatActivo ? 'hidden md:flex' : 'flex'}`}>
            {chatActivo ? (
              <>
                <div className="p-4 border-b border-gray-100 flex flex-wrap items-center justify-between gap-2.5 bg-white/80 backdrop-blur-md">
                  <div className="flex items-center gap-3 min-w-0">
                    <button 
                      onClick={() => setChatActivo(null)} 
                      className="md:hidden p-2 text-gray-500 hover:bg-gray-100 rounded-xl shrink-0"
                    >
                      <ArrowLeft size={18} />
                    </button>

                    <div className="w-10 h-10 bg-black text-white rounded-2xl flex items-center justify-center font-bold text-sm shadow-md shrink-0">
                      {chatActivoInfo?.paciente ? <User size={18} /> : <Phone size={18} />}
                    </div>

                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h3 className={`font-black text-base text-gray-900 truncate ${chatActivoInfo?.paciente ? 'capitalize' : ''}`}>
                          {chatActivoInfo?.paciente
                            ? `${chatActivoInfo.paciente.nombres} ${chatActivoInfo.paciente.apellidos || ''}`.toLowerCase()
                            : (chatActivoInfo?.whatsappNombre || (chatActivoInfo?.whatsappUsername ? `@${chatActivoInfo.whatsappUsername}` : formatearIdentificadorChat(chatActivo)))}
                        </h3>
                        <span className="w-2 h-2 rounded-full bg-green-500 shrink-0"></span>
                      </div>
                      <p className="text-xs text-gray-400 font-mono font-bold truncate">
                        {formatearIdentificadorChat(chatActivo)}
                        {chatActivoInfo?.whatsappUsername ? ` · @${chatActivoInfo.whatsappUsername}` : ''}
                        {!chatActivoInfo?.paciente && chatActivoInfo?.whatsappNombre ? ' · Sin ficha clínica' : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {notasInternasActivas.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSoloNotasInternas((prev) => !prev)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold outline-none transition-all cursor-pointer border whitespace-nowrap ${
                          soloNotasInternas
                            ? 'bg-amber-500 text-white border-amber-500 shadow-sm'
                            : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                        }`}
                        title={soloNotasInternas ? 'Volver a toda la conversación' : 'Ver solo las notas internas de este paciente'}
                      >
                        <Lock size={12} />
                        <span>
                          {soloNotasInternas
                            ? 'Ver todo el chat'
                            : `${notasInternasActivas.length} ${notasInternasActivas.length === 1 ? 'nota' : 'notas'}`}
                        </span>
                      </button>
                    )}

                    {chatActivoInfo?.paciente && (
                      <Link
                        href={`/pacientes/${chatActivoInfo.paciente.id}`}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-blue-50 text-blue-600 hover:bg-blue-100 rounded-xl text-xs font-bold transition-colors whitespace-nowrap"
                      >
                        <span>Ver Ficha</span>
                        <ExternalLink size={12} />
                      </Link>
                    )}
                  </div>
                </div>

                <div className="flex-1 p-4 sm:p-6 overflow-y-auto overflow-x-hidden space-y-4 bg-gray-50/40">
                  {soloNotasInternas && (
                    <div className="flex items-center justify-between gap-2 px-3.5 py-2 bg-amber-50 border border-amber-200 rounded-2xl text-xs font-bold text-amber-900">
                      <span className="flex items-center gap-1.5">
                        <Lock size={12} /> Mostrando solo las notas internas privadas de este chat
                      </span>
                      <button
                        type="button"
                        onClick={() => setSoloNotasInternas(false)}
                        className="underline hover:text-amber-700 cursor-pointer shrink-0"
                      >
                        Ver todo
                      </button>
                    </div>
                  )}

                  {mensajesMostrados.map((m) => {
                    const esIntervencionHumana = m.mensaje_paciente === '[Intervención Doctor/Humano]';
                    const esRecordatorioAuto = m.mensaje_paciente === '[Recordatorio Automático]';
                    const esNotaInterna = Boolean(m.is_internal) || m.mensaje_paciente === '[Nota Interna]';
                    const tieneMensajePaciente = m.mensaje_paciente && !esIntervencionHumana && !esRecordatorioAuto && !esNotaInterna;
                    const tieneRespuesta = m.respuesta_enviada && m.respuesta_enviada.trim() !== '';

                    return (
                      <div key={m.id} className="space-y-3 min-w-0">
                        {tieneMensajePaciente && (
                          <div className="flex justify-start min-w-0">
                            <div className="max-w-[85%] sm:max-w-md min-w-0 bg-white border border-gray-200 text-gray-900 rounded-2xl rounded-tl-sm p-3.5 shadow-sm">
                              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest mb-1">Paciente</p>
                              <p className="text-sm font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
                                {m.mensaje_paciente}
                              </p>
                              <span className="block text-[10px] text-gray-400 text-right mt-1 font-mono">
                                {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>
                            </div>
                          </div>
                        )}

                        {tieneRespuesta && (
                          <div className="flex justify-end min-w-0">
                            {esNotaInterna ? (
                              <div className="max-w-[85%] sm:max-w-md min-w-0 bg-amber-50 border border-amber-200 text-amber-950 rounded-2xl rounded-tr-sm p-3.5 shadow-sm">
                                <div className="flex items-center justify-between gap-2 mb-1 border-b border-amber-200/80 pb-1">
                                  <span className="text-[10px] font-black uppercase tracking-widest flex items-center gap-1 text-amber-800">
                                    <Lock size={12} /> Nota Interna (Privada)
                                  </span>
                                </div>

                                <p className="text-sm font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
                                  {m.respuesta_enviada}
                                </p>

                                <span className="block text-[10px] text-amber-700/70 text-right mt-1 font-mono">
                                  {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                              </div>
                            ) : (
                              <div className={`max-w-[85%] sm:max-w-md min-w-0 text-white rounded-2xl rounded-tr-sm p-3.5 shadow-md ${
                                esIntervencionHumana
                                  ? 'bg-blue-600 shadow-blue-100'
                                  : esRecordatorioAuto
                                    ? 'bg-emerald-700 shadow-emerald-100'
                                    : 'bg-zinc-950 shadow-gray-200'
                              }`}>
                                <div className="flex items-center justify-between gap-2 mb-1 border-b border-white/10 pb-1">
                                  <span className="text-[10px] font-black uppercase tracking-widest flex items-center gap-1 opacity-90">
                                    {esIntervencionHumana ? (
                                      <>👨‍⚕️ Dr. (Respuesta Manual)</>
                                    ) : esRecordatorioAuto ? (
                                      <><CalendarCheck size={12} /> Recordatorio Automático</>
                                    ) : (
                                      <><Bot size={12} /> Asistente Virtual (Bot)</>
                                    )}
                                  </span>
                                  <CheckCheck size={12} className="text-green-300 shrink-0" />
                                </div>

                                <p className="text-sm font-medium whitespace-pre-wrap break-words [overflow-wrap:anywhere] leading-relaxed">
                                  {m.respuesta_enviada}
                                </p>

                                <span className="block text-[10px] text-white/60 text-right mt-1 font-mono">
                                  {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                </span>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <div ref={finMensajesRef} />
                </div>

                <div className={`border-t transition-colors ${modoNotaInterna ? 'border-amber-200 bg-amber-50/40' : 'border-gray-100 bg-white'}`}>
                  <div className="px-3 sm:px-4 pt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex rounded-xl bg-gray-100 p-0.5">
                      <button
                        type="button"
                        onClick={() => setModoNotaInterna(false)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold outline-none transition-all cursor-pointer ${
                          !modoNotaInterna
                            ? 'bg-white text-black shadow-sm'
                            : 'text-gray-500 hover:text-gray-800'
                        }`}
                      >
                        Responder al paciente
                      </button>
                      <button
                        type="button"
                        onClick={() => setModoNotaInterna(true)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold outline-none flex items-center gap-1.5 transition-all cursor-pointer ${
                          modoNotaInterna
                            ? 'bg-amber-500 text-white shadow-sm'
                            : 'text-gray-500 hover:text-gray-800'
                        }`}
                      >
                        <Lock size={12} />
                        <span>Nota interna (privada)</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {modoNotaInterna && (
                        <span className="text-[11px] font-bold text-amber-800 flex items-center gap-1">
                          <Lock size={11} /> Solo visible para tu consultorio (no se envía a WhatsApp)
                        </span>
                      )}

                      {esMotorMeta && textoVentanaRestante && (
                        <span
                          className={`text-[11px] font-bold px-2.5 py-1 rounded-lg flex items-center gap-1 ${
                            ventanaAbiertaMeta
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-red-50 text-red-700 border border-red-200'
                          }`}
                        >
                          <Clock size={11} />
                          <span>{textoVentanaRestante}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  {!modoNotaInterna && ventanaCerradaMeta ? (
                    <div className="p-3 sm:p-4 pt-2.5">
                      <div className="bg-amber-50/80 border border-amber-200 rounded-2xl p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                        <div className="flex items-start gap-2.5 text-left min-w-0">
                          <AlertCircle size={18} className="text-amber-700 shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="text-xs font-black text-amber-950">
                              Han pasado más de 24 horas desde el último mensaje del paciente
                            </p>
                            <p className="text-[11px] text-amber-800 mt-0.5 leading-relaxed">
                              Meta bloquea los mensajes libres fuera de ventana. Usa una plantilla aprobada para reabrir la conversación o cambia arriba a <strong>Nota interna</strong>.
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={abrirModalPlantillas}
                          className="w-full lg:w-auto px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md shadow-blue-100 transition-all flex items-center justify-center gap-1.5 shrink-0 cursor-pointer whitespace-nowrap"
                        >
                          <FileText size={14} />
                          <span>Enviar plantilla aprobada</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleEnviarMensaje} className="p-3 sm:p-4 pt-2 flex items-center gap-2">
                      <input
                        type="text"
                        placeholder={
                          modoNotaInterna
                            ? 'Escribe una nota interna privada sobre este paciente...'
                            : 'Escribe una respuesta como Doctor...'
                        }
                        value={nuevoMensaje}
                        onChange={(e) => setNuevoMensaje(e.target.value)}
                        disabled={enviando}
                        className={`flex-1 rounded-2xl px-4 py-3 text-sm font-medium outline-none transition-all disabled:opacity-50 ${
                          modoNotaInterna
                            ? 'bg-white border border-amber-300 text-amber-950 placeholder:text-amber-600/70 focus:ring-2 focus:ring-amber-400/30'
                            : 'bg-gray-50 border border-gray-200 focus:ring-2 focus:ring-black/10'
                        }`}
                      />
                      <button
                        type="submit"
                        disabled={enviando || !nuevoMensaje.trim()}
                        className={`p-3 text-white rounded-2xl transition-all shadow-lg disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center shrink-0 cursor-pointer ${
                          modoNotaInterna
                            ? 'bg-amber-500 hover:bg-amber-600 shadow-amber-100'
                            : 'bg-black hover:bg-gray-800 shadow-gray-200'
                        }`}
                        title={modoNotaInterna ? 'Guardar nota interna' : 'Enviar mensaje al paciente'}
                      >
                        {enviando ? (
                          <RefreshCw size={18} className="animate-spin" />
                        ) : modoNotaInterna ? (
                          <Lock size={18} />
                        ) : (
                          <Send size={18} />
                        )}
                      </button>
                    </form>
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-gray-400">
                <MessageSquare size={48} className="text-gray-200 mb-4" />
                <h3 className="text-lg font-bold text-gray-700">Selecciona una conversación</h3>
                <p className="text-xs text-gray-400 max-w-sm mt-1">
                  Aquí podrás ver el historial de WhatsApp y responder directamente a tus pacientes en vivo.
                </p>
              </div>
            )}
          </div>

        </div>
      </div>

      <ModalConexionWhatsapp
        abierto={modalConexionAbierto}
        onCerrar={() => {
          setModalConexionAbierto(false);
          if (chatActivo) {
            consultarVentanaChat(chatActivo);
          }
        }}
      />

      {modalPlantillasAbierto && (
        <div
          onClick={() => !enviandoPlantilla && setModalPlantillasAbierto(false)}
          className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cursor-pointer"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white w-full max-w-lg rounded-3xl shadow-2xl border border-gray-100 overflow-hidden text-black cursor-default"
          >
            <div className="p-5 border-b border-gray-100 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-blue-50 text-blue-600 rounded-2xl flex items-center justify-center">
                  <FileText size={20} />
                </div>
                <div>
                  <h3 className="text-base font-black tracking-tight">Enviar Plantilla Aprobada (Meta)</h3>
                  <p className="text-[11px] text-gray-400 font-bold tracking-wider">
                    DESTINATARIO: {formatearIdentificadorChat(chatActivo)}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => cargarPlantillasMeta(true)}
                  disabled={cargandoPlantillas}
                  className="p-2 text-gray-400 hover:text-black rounded-xl hover:bg-gray-100 transition-colors cursor-pointer"
                  title="Actualizar plantillas desde Meta"
                >
                  <RefreshCw size={16} className={cargandoPlantillas ? 'animate-spin' : ''} />
                </button>
                <button
                  type="button"
                  onClick={() => !enviandoPlantilla && setModalPlantillasAbierto(false)}
                  className="p-2 text-gray-400 hover:text-black rounded-xl hover:bg-gray-100 transition-colors cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <form onSubmit={handleEnviarPlantilla} className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              {errorPlantilla && (
                <div className="p-3 bg-red-50 text-red-700 border border-red-200 rounded-2xl text-xs font-bold flex items-start gap-2">
                  <AlertCircle size={16} className="shrink-0 mt-0.5" />
                  <span>{errorPlantilla}</span>
                </div>
              )}

              {cargandoPlantillas ? (
                <div className="py-10 text-center space-y-2">
                  <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto"></div>
                  <p className="text-xs font-bold text-gray-400 uppercase tracking-widest">
                    Consultando plantillas aprobadas en Meta...
                  </p>
                </div>
              ) : plantillasMeta.length === 0 ? (
                <div className="p-5 bg-gray-50 border border-gray-200 rounded-2xl text-center space-y-2">
                  <p className="text-sm font-bold text-gray-800">No hay plantillas aprobadas disponibles</p>
                  <p className="text-xs text-gray-500 leading-relaxed">
                    Si acabas de crear <strong>recordatorio_cita_dental</strong> en Meta, espera unos minutos a que cambie a estado <strong>Aprobada</strong> y pulsa el botón de refrescar arriba a la derecha.
                  </p>
                </div>
              ) : (
                <>
                  <div className="space-y-2">
                    <label className="text-xs font-black text-gray-500 uppercase tracking-wider">
                      Selecciona una plantilla
                    </label>
                    <div className="grid gap-2">
                      {plantillasMeta.map((tpl) => {
                        const activa = plantillaSeleccionada?.name === tpl.name && plantillaSeleccionada?.language === tpl.language;
                        return (
                          <button
                            key={`${tpl.name}-${tpl.language}`}
                            type="button"
                            onClick={() => seleccionarPlantilla(tpl)}
                            className={`w-full text-left p-3 rounded-2xl border transition-all cursor-pointer ${
                              activa
                                ? 'border-blue-500 bg-blue-50/60 shadow-sm'
                                : 'border-gray-200 bg-white hover:bg-gray-50'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-black text-gray-900">{tpl.name}</span>
                              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-gray-100 text-gray-600 uppercase">
                                {tpl.category} · {tpl.language}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {plantillaSeleccionada && (
                    <>
                      {(plantillaSeleccionada.variables || []).length > 0 && (
                        <div className="space-y-2.5">
                          <label className="text-xs font-black text-gray-500 uppercase tracking-wider">
                            Completa los datos del mensaje
                          </label>
                          <div className="grid gap-2.5">
                            {plantillaSeleccionada.variables.map((numVar, idx) => (
                              <div key={numVar} className="space-y-1">
                                <label className="text-[11px] font-bold text-gray-600">
                                  Variable {'{{'}{numVar}{'}}'}
                                </label>
                                <input
                                  type="text"
                                  value={valoresVariables[numVar] || ''}
                                  onChange={(e) =>
                                    setValoresVariables((prev) => ({ ...prev, [numVar]: e.target.value }))
                                  }
                                  placeholder={
                                    plantillaSeleccionada.ejemplos?.[idx]
                                      ? `Ej: ${plantillaSeleccionada.ejemplos[idx]}`
                                      : `Valor para {{${numVar}}}`
                                  }
                                  className="w-full px-3.5 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-medium focus:ring-2 focus:ring-blue-500/20 outline-none"
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <label className="text-xs font-black text-gray-500 uppercase tracking-wider">
                          Vista previa del WhatsApp
                        </label>
                        <div className="p-3.5 bg-emerald-50/60 border border-emerald-200 rounded-2xl text-xs font-medium text-gray-800 whitespace-pre-wrap leading-relaxed">
                          {renderizarTextoPlantilla(plantillaSeleccionada, valoresVariables)}
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-gray-100">
                <button
                  type="button"
                  onClick={() => setModalPlantillasAbierto(false)}
                  disabled={enviandoPlantilla}
                  className="px-4 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-700 rounded-xl text-xs font-bold transition-all cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={enviandoPlantilla || !plantillaSeleccionada || cargandoPlantillas}
                  className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-md shadow-blue-100 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  {enviandoPlantilla ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
                  <span>{enviandoPlantilla ? 'Enviando...' : 'Enviar plantilla por WhatsApp'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AuthGuard>
  );
}

export default function ChatPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-gray-400 font-bold">Cargando bandeja de WhatsApp...</div>}>
      <ChatContent />
    </Suspense>
  );
}