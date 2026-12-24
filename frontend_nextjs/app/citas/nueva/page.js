'use client';

import { useState, useEffect, Suspense, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Home, Calendar, User, Phone, MessageSquare, Search } from 'lucide-react';
import Link from 'next/link';
import { API_BASE_URL, authFetch } from '@/config/api';
import { getFechaHoyLocal, formatearFechaVisual } from '@/app/utils/fechas';
// Ubicación: frontend_nextjs/app/citas/nueva/page.js (cabecera de imports)
import { useUser } from '@/context/UserContext';

function NuevaCitaForm() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { user } = useUser();
  const planVencido = !user?.is_admin && (
    !user?.plan_info || 
    user?.plan_info?.status !== 'active' || 
    user?.plan_info?.dias_restantes <= 0
  );
  
  const fechaParam = searchParams.get('fecha');
  const horaParam = searchParams.get('hora');

  // Máscara automática DD/MM/AAAA idéntica a la ficha de paciente
  const aplicarMascaraFecha = (valor) => {
    const numeros = valor.replace(/\D/g, '');
    const corte = numeros.slice(0, 8);
    if (corte.length <= 2) return corte;
    if (corte.length <= 4) return `${corte.slice(0, 2)}/${corte.slice(2)}`;
    return `${corte.slice(0, 2)}/${corte.slice(2, 4)}/${corte.slice(4)}`;
  };

  const fechaInicial = fechaParam 
    ? formatearFechaVisual(fechaParam) 
    : formatearFechaVisual(getFechaHoyLocal());
  
  const [formData, setFormData] = useState({
    fecha: fechaInicial,
    hora: horaParam || '',
    paciente_id: null,
    paciente_nombre: '',
    paciente_telefono: '',
    motivo: '',
    doctor: ''
  });
  
  const [loading, setLoading] = useState(false);
  const [buscarPaciente, setBuscarPaciente] = useState('');
  const [pacientes, setPacientes] = useState([]);
  const [mostrarResultados, setMostrarResultados] = useState(false);
  const [buscando, setBuscando] = useState(false); // Estado de carga local para el buscador
  const abortControllerRef = useRef(null); // Referencia para abortar peticiones

  useEffect(() => {
    if (buscarPaciente.length >= 3) {
      const delayDebounceFn = setTimeout(() => {
        buscarPacientesAPI(buscarPaciente);
      }, 400);

      return () => {
        clearTimeout(delayDebounceFn);
      };
    } else {
      setPacientes([]);
      setMostrarResultados(false);
      setBuscando(false);
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    }
  }, [buscarPaciente]);

  // Limpieza al desmontar el componente
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  const buscarPacientesAPI = async (termino) => {
    // 1. Cancelar cualquier petición idéntica previa que siga activa
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    // 2. Crear un nuevo controlador para esta petición
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setBuscando(true);
    setMostrarResultados(true);

    try {
      const response = await authFetch(`${API_BASE_URL}/api/pacientes/?search=${termino}`, {
        signal: controller.signal
      });

      // 3. Validar de forma estricta el estado de la respuesta
      if (!response.ok) {
        if (response.status === 401) {
          alert("Tu sesión ha expirado. Por favor, inicia sesión nuevamente.");
          router.replace('/login');
          return;
        }
        throw new Error(`Error del servidor: ${response.status}`);
      }

      const data = await response.json();
      
      // Solo actualizamos el estado si esta petición no fue abortada en el camino
      if (!controller.signal.aborted) {
        setPacientes(data.pacientes || []);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        // Petición cancelada intencionalmente por el usuario al seguir escribiendo, ignorar
        return;
      }
      console.error('Error buscando pacientes:', err);
      setPacientes([]);
    } finally {
      // Solo apagamos el estado de carga si este controlador sigue siendo el último activo
      if (abortControllerRef.current === controller) {
        setBuscando(false);
      }
    }
  };

  const seleccionarPaciente = (paciente) => {
    setFormData({
      ...formData,
      paciente_id: paciente.id,
      paciente_nombre: `${paciente.nombres} ${paciente.apellidos}`,
      paciente_telefono: paciente.telefono
    });
    setBuscarPaciente('');
    setMostrarResultados(false);
  };

  // Ubicación: frontend_nextjs/app/citas/nueva/page.js (reemplazar la función handleSubmit completa)

  const handleSubmit = async (e) => {
    e.preventDefault();

    // 1. Verificación preventiva de plan vencido
    if (planVencido) {
      alert('⚠️ Tu plan ha expirado. Por favor, renueva tu suscripción para continuar agendando citas.');
      router.replace('/planes');
      return;
    }

    // 2. Validación de horario de atención permitido (08:00 AM a 08:30 PM)
    if (!formData.hora) {
      alert("❌ Por favor selecciona una hora válida para la cita.");
      return;
    }

    // Validación numérica en minutos (inmune a formatos sin cero inicial como '9:00')
    const [h, m] = formData.hora.split(':').map(Number);
    const minutos = (h * 60) + (m || 0);
    if (minutos < (8 * 60) || minutos > (20 * 60 + 30)) {
      alert("❌ El horario de atención permitido es de 08:00 AM a 08:30 PM. Por favor, verifica la hora seleccionada (asegúrate de haber elegido PM si es por la tarde).");
      return;
    }

    // Convertir de DD/MM/AAAA a YYYY-MM-DD para el endpoint unificado del backend
    let fechaParaEnviar = formData.fecha;
    if (typeof fechaParaEnviar === 'string' && fechaParaEnviar.includes('/')) {
      const [dia, mes, anio] = fechaParaEnviar.split('/');
      if (dia && mes && anio && anio.length === 4) {
        fechaParaEnviar = `${anio}-${mes.padStart(2, '0')}-${dia.padStart(2, '0')}`;
      } else {
        alert("Por favor ingresa una fecha válida en formato DD/MM/AAAA (ej: 16/10/2026).");
        return;
      }
    }

    setLoading(true);

    const datosLimpios = {
      paciente_id: formData.paciente_id,
      paciente_nombre: formData.paciente_nombre,
      paciente_telefono: formData.paciente_telefono,
      fecha: fechaParaEnviar,
      hora: formData.hora,
      motivo: formData.motivo || "Consulta",
      doctor: formData.doctor?.trim() || null
    };

    try {
      const response = await authFetch(`${API_BASE_URL}/api/citas`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(datosLimpios) 
      });
      
      if (response.ok) {
        router.replace(`/dashboard?fecha=${fechaParaEnviar}`);
      } else {
        const error = await response.json();
        alert("Error: " + (error.detail || "No se pudo agendar"));
      }
    } catch (err) {
      alert('Error de conexión');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 py-8 text-black">
      <div className="flex justify-between items-center mb-8">
        <div>
          <h1 className="text-3xl font-black tracking-tight">Nueva Cita</h1>
          <p className="text-gray-400 font-medium">Agendar cita médica</p>
        </div>
        <Link href="/dashboard">
          <button className="bg-gray-100 text-gray-600 p-3 rounded-2xl hover:bg-gray-200 transition-all">
            <Home className="w-6 h-6" />
          </button>
        </Link>
      </div>

      <div className="bg-white rounded-3xl shadow-sm border border-gray-100 p-8">
        <form onSubmit={handleSubmit} className="space-y-6">
          <div className="relative">
            <label className="block text-xs font-black text-gray-400 uppercase tracking-widest mb-2">
              Buscar Paciente Existente
            </label>
            <div className="relative">
              <Search className="absolute left-4 top-3.5 text-gray-400 w-5 h-5" />
              <input
                type="text"
                value={buscarPaciente}
                onChange={(e) => setBuscarPaciente(e.target.value)}
                placeholder="Escribe nombre o documento..."
                className="w-full pl-12 pr-4 py-3.5 bg-gray-50 border-none rounded-2xl focus:ring-2 focus:ring-black/5 transition-all text-black font-medium"
              />
            </div>
            
            {mostrarResultados && (buscando || pacientes.length > 0 || buscarPaciente.length >= 3) && (
              <div className="absolute z-10 w-full mt-2 bg-white rounded-2xl shadow-xl border border-gray-100 overflow-hidden">
                {buscando ? (
                  <div className="px-5 py-4 text-sm text-gray-400 font-medium flex items-center gap-2">
                    <div className="w-4 h-4 border-2 border-black border-t-transparent rounded-full animate-spin"></div>
                    Buscando pacientes...
                  </div>
                ) : pacientes.length > 0 ? (
                  pacientes.map(p => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => seleccionarPaciente(p)}
                      className="w-full text-left px-5 py-3 hover:bg-gray-50 border-b border-gray-50 last:border-0 transition-colors group"
                    >
                      <div className="font-bold text-black group-hover:text-blue-600">{p.nombres} {p.apellidos}</div>
                      <div className="text-xs text-gray-400 font-medium">Doc: {p.documento || 'N/A'} • Tel: {p.telefono}</div>
                    </button>
                  ))
                ) : (
                  <div className="px-5 py-4 text-gray-400 text-sm font-medium">
                    No se encontraron pacientes
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-4 border-t border-gray-50">
            <div>
              <label className="flex items-center gap-2 text-xs font-black text-gray-400 uppercase tracking-widest mb-2">
                <Calendar className="w-3.5 h-3.5" /> Fecha
              </label>
              <input
                type="text"
                inputMode="numeric"
                placeholder="DD/MM/AAAA"
                maxLength="10"
                value={formData.fecha}
                onChange={(e) => setFormData({ ...formData, fecha: aplicarMascaraFecha(e.target.value) })}
                className="w-full px-4 py-3 bg-gray-50 border-none rounded-xl focus:ring-2 focus:ring-black/5 font-bold text-black"
                required
              />
            </div>

            <div>
              <label className="flex items-center gap-2 text-xs font-black text-gray-400 uppercase tracking-widest mb-2">
                <span className="text-[10px]">⏰</span> Hora
              </label>
              <input
                type="time"
                value={formData.hora}
                onChange={(e) => setFormData({...formData, hora: e.target.value})}
                className="w-full px-4 py-3 bg-gray-50 border-none rounded-xl focus:ring-2 focus:ring-black/5 font-bold"
                required
              />
            </div>
          </div>

          <div className="space-y-4 pt-4">
             <div>
                <label className="flex items-center gap-2 text-xs font-black text-gray-400 uppercase tracking-widest mb-2">
                  <User className="w-3.5 h-3.5" /> Nombre Completo
                </label>
                <input
                  type="text"
                  value={formData.paciente_nombre}
                  onChange={(e) => setFormData({...formData, paciente_nombre: e.target.value})}
                  className="w-full px-4 py-3 border border-gray-100 rounded-xl focus:ring-2 focus:ring-black/5 font-medium"
                  placeholder="Nombre del paciente"
                  required
                />
             </div>
             
             <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div>
                  <label className="flex items-center gap-2 text-xs font-black text-gray-400 uppercase tracking-widest mb-2">
                    <Phone className="w-3.5 h-3.5" /> Teléfono
                  </label>
                  <input
                    type="tel"
                    value={formData.paciente_telefono}
                    onChange={(e) => setFormData({...formData, paciente_telefono: e.target.value})}
                    className="w-full px-4 py-3 border border-gray-100 rounded-xl focus:ring-2 focus:ring-black/5"
                  />
                </div>
                <div>
                  <label className="flex items-center gap-2 text-xs font-black text-gray-400 uppercase tracking-widest mb-2">
                    <MessageSquare className="w-3.5 h-3.5" /> Motivo / Procedimiento
                  </label>
                  <input
                    type="text"
                    value={formData.motivo}
                    onChange={(e) => setFormData({...formData, motivo: e.target.value})}
                    className="w-full px-4 py-3 border border-gray-100 rounded-xl focus:ring-2 focus:ring-black/5"
                    placeholder="Ej: Limpieza dental"
                  />
                </div>
             </div>
          </div>

          <div className="flex gap-4 pt-6">
            {planVencido ? (
              <button 
                type="button"
                onClick={() => router.push('/planes')}
                className="flex-1 bg-red-600 hover:bg-red-700 text-white py-4 rounded-2xl font-bold transition-all shadow-lg flex items-center justify-center gap-2 cursor-pointer"
              >
                🔒 Plan Vencido — Renovar para Agendar
              </button>
            ) : (
              <button 
                type="submit" 
                disabled={loading}
                className="flex-1 bg-black text-white py-4 rounded-2xl font-bold hover:bg-gray-800 transition-all shadow-lg disabled:bg-gray-400 cursor-pointer"
              >
                {loading ? 'Agendando...' : 'Crear Cita'}
              </button>
            )}
            <button 
              type="button"
              onClick={() => router.back()}
              className="px-8 py-4 bg-gray-100 text-gray-600 rounded-2xl font-bold hover:bg-gray-200 transition-all cursor-pointer"
            >
              Cancelar
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function NuevaCita() {
  return (
    <Suspense fallback={<div className="p-8 text-center">Cargando formulario de cita...</div>}>
      <NuevaCitaForm />
    </Suspense>
  );
}