'use client';
import { useState, useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { authFetch, API_ENDPOINTS } from '@/config/api';
import { ArrowLeft, Save, User, Phone, X } from 'lucide-react';
import { getFechaHoyLocal } from '@/app/utils/fechas';
import AuthGuard from '@/components/AuthGuard';

function NuevoPagoForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const esRapidoParam = searchParams.get('rapido') === '1';

  const [form, setForm] = useState({
    paciente_id: null,
    paciente_nombre: '',
    fecha: getFechaHoyLocal(),
    concepto: '',
    monto: '',
    metodo_pago: 'Efectivo',
    observacion: '',
    telefono: '',
    es_rapido: esRapidoParam
  });

  const [pacientes, setPacientes] = useState([]);
  const [busqueda, setBusqueda] = useState('');
  const [mostrarSugerencias, setMostrarSugerencias] = useState(false);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    const termino = busqueda.trim();
    if (termino.length > 1 && !form.paciente_id) {
      const controller = new AbortController();
      const timer = setTimeout(async () => {
        try {
          const res = await authFetch(
            `${API_ENDPOINTS.PACIENTES}?search=${encodeURIComponent(termino)}`,
            { signal: controller.signal }
          );
          if (res.ok) {
            const data = await res.json();
            setPacientes(data.pacientes || []);
          }
        } catch (err) {
          if (err.name !== 'AbortError') {
            console.error('Error buscando pacientes:', err);
          }
        }
      }, 300);

      return () => {
        clearTimeout(timer);
        controller.abort();
      };
    } else {
      setPacientes([]);
    }
  }, [busqueda, form.paciente_id]);

  const seleccionarPaciente = (p) => {
    setForm({ 
      ...form, 
      paciente_id: p.id, 
      paciente_nombre: `${p.nombres} ${p.apellidos}`,
      telefono: p.telefono || '',
      es_rapido: false 
    });
    setBusqueda(`${p.nombres} ${p.apellidos}`);
    setMostrarSugerencias(false);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (guardando) return;

    const montoNum = parseFloat(form.monto);
    if (isNaN(montoNum) || montoNum <= 0) {
      alert('Por favor ingresa un monto válido mayor a 0.');
      return;
    }

    setGuardando(true);
    
    const datosParaEnviar = {
      paciente_id: form.paciente_id,
      paciente_nombre: form.paciente_nombre.trim(),
      monto: montoNum,
      metodo_pago: form.metodo_pago,
      concepto: form.concepto.trim(),
      fecha: form.fecha,
      telefono: form.telefono.trim(),
      observacion: form.observacion.trim(),
      es_rapido: form.es_rapido
    };

    try {
      const res = await authFetch(API_ENDPOINTS.NUEVO_PAGO, {
        method: 'POST',
        body: JSON.stringify(datosParaEnviar)
      });

      if (res.ok) {
        const pagoCreado = await res.json();
        if (pagoCreado?.codigo) {
          router.push(`/pagos/recibo/${pagoCreado.codigo}`);
        } else {
          router.push('/pagos');
        }
      } else {
        const errorData = await res.json().catch(() => ({}));
        alert(`Error: ${errorData.detail || 'No se pudo registrar el pago'}`);
        setGuardando(false);
      }
    } catch (err) {
      console.error("Error en el envío:", err);
      alert("No se pudo conectar con el servidor. Verifique la conexión.");
      setGuardando(false);
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4">
      <div className="max-w-md mx-auto">
        <button onClick={() => router.back()} className="flex items-center text-gray-600 mb-6">
          <ArrowLeft size={20} className="mr-2" /> Volver
        </button>

        <h1 className="text-2xl font-bold mb-6 text-black">
          {form.es_rapido ? '⚡ Cobro Rápido' : '💰 Registrar Pago'}
        </h1>

        <form onSubmit={handleSubmit} className="space-y-4 bg-white p-6 rounded-2xl shadow-sm border">
          {/* Autocompletado de Paciente */}
          <div className="relative">
            <label className="text-xs font-bold text-gray-500 uppercase">Paciente</label>
            <div className="relative">
              <User className="absolute left-3 top-3 text-gray-400" size={18} />
              <input
                type="text"
                value={busqueda || form.paciente_nombre}
                onChange={(e) => {
                  setBusqueda(e.target.value);
                  setForm({...form, paciente_nombre: e.target.value, paciente_id: null, es_rapido: true});
                  setMostrarSugerencias(true);
                }}
                className={`w-full pl-10 ${form.paciente_id ? 'pr-10' : 'pr-4'} py-3 bg-gray-50 rounded-xl border-none text-black`}
                placeholder="Nombre del paciente..."
                required
              />
              {(busqueda || form.paciente_nombre) && (
                <button
                  type="button"
                  onClick={() => {
                    setBusqueda('');
                    setPacientes([]);
                    setMostrarSugerencias(false);
                    setForm({
                      ...form,
                      paciente_id: null,
                      paciente_nombre: '',
                      telefono: '',
                      es_rapido: esRapidoParam
                    });
                  }}
                  className="absolute right-3 top-3 text-gray-400 hover:text-black transition-colors"
                >
                  <X size={18} />
                </button>
              )}
            </div>
            {mostrarSugerencias && pacientes.length > 0 && (
              <div className="absolute z-10 w-full bg-white border border-gray-100 rounded-xl shadow-lg mt-1 overflow-hidden">
                {pacientes.map(p => (
                  <div 
                    key={p.id} 
                    onClick={() => seleccionarPaciente(p)}
                    className="p-3 hover:bg-gray-50 cursor-pointer border-b border-gray-100 last:border-b-0 text-black font-medium text-sm transition-colors"
                  >
                    {p.nombres} {p.apellidos}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-bold text-gray-500 uppercase">Monto (COP)</label>
              <input
                type="number"
                value={form.monto}
                onChange={(e) => setForm({...form, monto: e.target.value})}
                className="w-full p-3 bg-gray-50 rounded-xl text-black font-bold"
                placeholder="0"
                required
              />
            </div>
            <div>
              <label className="text-xs font-bold text-gray-500 uppercase">Método</label>
              <select 
                value={form.metodo_pago}
                onChange={(e) => setForm({...form, metodo_pago: e.target.value})}
                className="w-full p-3 bg-gray-50 rounded-xl text-black"
              >
                <option value="Efectivo">Efectivo</option>
                <option value="Transferencia">Transferencia</option>
                <option value="Nequi">Nequi</option>
                <option value="Bancolombia">Bancolombia</option>
                <option value="Bre-B">Bre-B</option>
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-bold text-gray-500 uppercase">Concepto</label>
            <input
              type="text"
              value={form.concepto}
              onChange={(e) => setForm({...form, concepto: e.target.value})}
              className="w-full p-3 bg-gray-50 rounded-xl text-black"
              placeholder="Ej. Limpieza, Resina..."
              required
            />
          </div>

          <div>
            <label className="text-xs font-bold text-gray-500 uppercase">Teléfono (WhatsApp)</label>
            <div className="relative">
              <Phone className="absolute left-3 top-3 text-gray-400" size={18} />
              <input
                type="text"
                value={form.telefono}
                onChange={(e) => setForm({...form, telefono: e.target.value})}
                className="w-full pl-10 pr-4 py-3 bg-gray-50 rounded-xl text-black"
                placeholder="300..."
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-bold text-gray-500 uppercase">Observación (Opcional)</label>
            <textarea
              value={form.observacion}
              onChange={(e) => setForm({...form, observacion: e.target.value})}
              className="w-full p-3 bg-gray-50 rounded-xl text-black resize-none"
              placeholder="Notas adicionales sobre el pago..."
              rows="2"
            />
          </div>

          <button
            type="submit"
            disabled={guardando}
            className="w-full bg-green-500 text-white py-4 rounded-xl font-bold flex items-center justify-center gap-2 mt-4 hover:bg-green-600 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed transition-all cursor-pointer"
          >
            <Save size={20} /> {guardando ? 'Generando Recibo...' : 'Guardar y Generar Recibo'}
          </button>
        </form>
      </div>
    </div>
  );
}

const NuevoPago = () => {
  return (
    <AuthGuard>
      <Suspense fallback={<div className="p-8 text-center text-gray-400 font-medium">Cargando formulario de pago...</div>}>
        <NuevoPagoForm />
      </Suspense>
    </AuthGuard>
  );
};

export default NuevoPago;