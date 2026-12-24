'use client';

import { useState, useEffect, useRef  } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { UserPlus, Home } from 'lucide-react';
import { API_BASE_URL, authFetch, parseApiResponse } from '@/config/api';
import AuthGuard from '@/components/AuthGuard';

export default function ListaPacientes() {
  const router = useRouter();
  const [pacientes, setPacientes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [buscar, setBuscar] = useState('');
  const [paginaActual, setPaginaActual] = useState(1);
  const [totalPaginas, setTotalPaginas] = useState(1);
  const [totalPacientes, setTotalPacientes] = useState(0);
  const [haBuscado, setHaBuscado] = useState(false);
  const porPagina = 5;
  const busquedaPreviaRef = useRef('');
  const abortControllerRef = useRef(null);

  // Limpieza de peticiones pendientes al desmontar el componente
  useEffect(() => {
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
    };
  }, []);

  // 1. Carga inicial: Se ejecuta solo una vez al entrar a la página
  useEffect(() => {
    cargarUltimosPacientes();
  }, []);

  // 2. Búsqueda automática: Solo se ejecuta si el usuario realmente modifica el texto
  useEffect(() => {
    const textoActual = buscar.trim();
    if (textoActual === busquedaPreviaRef.current) return;

    const delayDebounceFn = setTimeout(() => {
      busquedaPreviaRef.current = textoActual;
      if (textoActual.length >= 3) {
        handleBuscar();
      } else if (textoActual.length === 0) {
        cargarUltimosPacientes();
      }
    }, 400);

    return () => clearTimeout(delayDebounceFn);
  }, [buscar]);

  const cargarUltimosPacientes = async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setHaBuscado(true);
    
    try {
      const url = `${API_BASE_URL}/api/pacientes/?page=1&per_page=${porPagina}`;
      const response = await authFetch(url, { signal: controller.signal });
      const { ok, data } = await parseApiResponse(response);
      
      if (ok && !controller.signal.aborted) {
        setPacientes(data?.pacientes || []);
        setTotalPaginas(data?.total_pages || 1);
        setTotalPacientes(data?.total || 0);
        setPaginaActual(1);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Error cargando pacientes:', err);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setLoading(false);
      }
    }
  };

  const buscarPacientes = async (page = 1) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setLoading(true);
    setHaBuscado(true);
    
    try {
      let url = `${API_BASE_URL}/api/pacientes/?page=${page}&per_page=${porPagina}`;
      const queryLimpia = buscar.trim();
      if (queryLimpia) {
        url += `&search=${encodeURIComponent(queryLimpia)}`;
      }
      
      const response = await authFetch(url, { signal: controller.signal });
      const { ok, data } = await parseApiResponse(response);
      
      if (ok && !controller.signal.aborted) {
        setPacientes(data?.pacientes || []);
        setTotalPaginas(data?.total_pages || 1);
        setTotalPacientes(data?.total || 0);
        setPaginaActual(page);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('Error buscando pacientes:', err);
      }
    } finally {
      if (abortControllerRef.current === controller) {
        setLoading(false);
      }
    }
  };

  const handleBuscar = () => {
    setPaginaActual(1);
    buscarPacientes(1);
  };

  return (
    <AuthGuard>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 text-black">
        {/* Cabecera */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-8">
          <h1 className="text-3xl font-black text-black tracking-tight">Pacientes</h1>
          <div className="flex gap-3">
            <Link href="/dashboard">
              <button 
                type="button"
                aria-label="Ir al inicio"
                className="flex items-center justify-center bg-gray-100 text-gray-600 w-12 h-12 rounded-2xl hover:bg-gray-200 transition-all border border-gray-200 cursor-pointer"
              >
                <Home className="w-6 h-6" />
              </button>
            </Link>
            <Link href="/pacientes/nuevo">
              <button className="flex items-center gap-2 bg-black text-white px-6 py-3 rounded-2xl hover:bg-gray-800 transition-all shadow-lg font-bold">
                <UserPlus className="w-6 h-6" /> 
                <span>Nuevo Paciente</span>
              </button>
            </Link>
          </div>
        </div>

        {/* Buscador Estilo Unificado */}
        <div className="flex gap-3 mb-6">
          <input
            type="text"
            placeholder="Buscar por nombre o documento..."
            value={buscar}
            onChange={(e) => setBuscar(e.target.value)}
            className="flex-1 md:w-96 px-4 py-2.5 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-black/20 text-black transition-all bg-white shadow-sm"
          />
          <button
            onClick={handleBuscar}
            className="hidden md:block px-6 py-2.5 bg-black text-white rounded-xl hover:bg-gray-800 transition font-bold"
          >
            Buscar
          </button>
        </div>

        {/* Contador de resultados estable sin pestañeo */}
        {haBuscado && (
          <div className="mb-4 text-xs font-bold text-gray-400 uppercase tracking-widest flex items-center justify-between">
            <span>Mostrando {pacientes.length} de {totalPacientes} pacientes encontrados</span>
            {loading && <span className="text-blue-500 animate-pulse text-[10px]">Cargando...</span>}
          </div>
        )}

        {/* Tabla */}
        <div className="bg-white rounded-3xl shadow-sm border border-gray-100 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="bg-gray-50 border-b border-gray-100 text-gray-400 text-xs uppercase font-black">
                  <th className="hidden sm:table-cell px-6 py-4">ID</th>
                  <th className="px-6 py-4">Nombre</th>
                  <th className="px-6 py-4">Documento</th>
                  <th className="px-6 py-4">Teléfono</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {pacientes.length === 0 && loading ? (
                  <tr>
                    <td colSpan="4" className="px-6 py-12 text-center text-gray-400 italic">
                      Cargando pacientes...
                    </td>
                  </tr>
                ) : pacientes.length === 0 ? (
                  <tr>
                    <td colSpan="4" className="px-6 py-12 text-center text-gray-400 italic">
                      No hay pacientes registrados
                    </td>
                  </tr>
                ) : (
                  pacientes.map((p) => (
                    <tr 
                      key={p.id} 
                      onClick={() => router.push(`/pacientes/${p.id}`)}
                      className="hover:bg-gray-50/50 transition-colors cursor-pointer group"
                    >
                      <td className="hidden sm:table-cell px-6 py-4 text-sm text-gray-400 font-bold">
                        #{String(p.id || '').substring(0, 8)}
                      </td>

                      {/* SUSTITUYE ESTO (Celda Nombre): */}
                      <td className="px-6 py-3 font-bold text-black group-hover:text-black transition-colors">
                        <div className="flex flex-col leading-tight">
                          {/* Nombres en línea 1 */}
                          <span className="truncate max-w-[150px] sm:max-w-none block">
                            {p.nombres}
                          </span>
                          {/* Apellidos en línea 2 */}
                          <span className="truncate max-w-[180px] sm:max-w-none block text-gray-500">
                            {p.apellidos}
                          </span>
                        </div>
                      </td>

                      {/* ESTO LO DEJAS IGUAL (Documento): */}
                      <td className="px-6 py-4 text-sm text-gray-600">{p.documento || '-'}</td>
                      
                      {/* ESTO LO DEJAS IGUAL (Teléfono): */}
                      <td className="px-6 py-4 text-sm text-gray-600 font-medium">{p.telefono}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {haBuscado && totalPaginas > 1 && (
          <div className="flex justify-center items-center gap-4 mt-8">
            <button
              onClick={() => buscarPacientes(paginaActual - 1)}
              disabled={loading || paginaActual === 1}
              className={`px-5 py-2 rounded-xl font-medium transition-all ${
                loading || paginaActual === 1
                  ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                  : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 shadow-sm cursor-pointer'
              }`}
            >
              ← Anterior
            </button>
            
            <div className="flex items-center gap-2">
              <span className="px-4 py-2 bg-black text-white rounded-xl text-sm font-medium">
                {paginaActual}
              </span>
              <span className="text-gray-500 text-sm">de {totalPaginas}</span>
            </div>
            
            <button
              onClick={() => buscarPacientes(paginaActual + 1)}
              disabled={loading || paginaActual === totalPaginas}
              className={`px-5 py-2 rounded-xl font-medium transition-all ${
                loading || paginaActual === totalPaginas
                  ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                  : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50 shadow-sm cursor-pointer'
              }`}
            >
              Siguiente →
            </button>
          </div>
        )}
      </div>
    </AuthGuard>
  );
}  