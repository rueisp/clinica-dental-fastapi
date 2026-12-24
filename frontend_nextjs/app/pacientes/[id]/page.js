'use client';

import { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import HeaderPaciente from '@/app/components/pacientes/HeaderPaciente';
import TarjetaInfoPaciente from '@/app/components/pacientes/TarjetaInfoPaciente';
import Dentigrama from '@/app/components/pacientes/Dentigrama';
import Evoluciones from '@/app/components/pacientes/Evoluciones';
import ImagenPerfil from '@/app/components/pacientes/ImagenPerfil';
import { API_BASE_URL, authFetch, API_ENDPOINTS } from '@/config/api';
import { ClipboardList, Activity, FileText } from 'lucide-react';
import AuthGuard from '@/components/AuthGuard';
import { useUser } from '@/context/UserContext';

export default function MostrarPaciente() {
  const { id } = useParams();
  const router = useRouter();
  const { user } = useUser();
  const [paciente, setPaciente] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [canExport, setCanExport] = useState(true);

  useEffect(() => {
    if (user?.is_admin) {
      setCanExport(true);
    } else if (user?.permissions?.can_export_history !== undefined) {
      setCanExport(user.permissions.can_export_history);
    } else {
      const perms = JSON.parse(localStorage.getItem('user_permissions') || '{}');
      if (perms.can_export_history !== undefined) {
        setCanExport(perms.can_export_history);
      }
    }
  }, [user]);

  useEffect(() => {
    const fetchPaciente = async () => {
      // 1. Verificación preventiva: Si el ID es nulo o inválido, asignamos error y evitamos el crash
      if (!id || id === 'null' || id === 'undefined') {
          setError('Identificador de paciente no válido o inexistente.');
          setLoading(false);
          return;
      }

      try {
        const response = await authFetch(`${API_BASE_URL}/api/pacientes/${id}`);
        
        if (response.status === 401) {
          router.replace('/login');
          return;
        }
        if (response.status === 403) {
          setError('No tienes autorización para acceder a este expediente clínico.');
          return;
        }
        if (!response.ok) throw new Error('Paciente no encontrado');
        
        const data = await response.json();
        setPaciente(data);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    };

    fetchPaciente();
  }, [id, router]);

  const handleEliminar = async () => {
    const confirmar = confirm('¿Estás seguro de mover este paciente a la papelera?');
    if (!confirmar) return;
    try {
      const response = await authFetch(`${API_BASE_URL}/api/pacientes/${id}`, {
        method: 'DELETE'
      });
      if (response.ok) {
        alert('Paciente movido a la papelera');
        router.push('/pacientes');
      } else {
        const error = await response.json();
        alert(error.detail || 'Error al eliminar');
      }
    } catch (error) {
      alert('Error de conexión');
    }
  };

  const handleExportarWord = async () => {
    if (!canExport) return alert("La descarga de historia clínica en Word es exclusiva del Plan PRO");
    try {
      const response = await authFetch(API_ENDPOINTS.EXPORTAR_PACIENTE_WORD(id));
      if (!response.ok) throw new Error('Error al generar el documento');

      // Manejo de archivo binario (Blob)
      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const apellidoSeguro = (paciente?.apellidos || paciente?.nombres || 'Paciente').trim();
      link.setAttribute('download', `Historia_${apellidoSeguro}.docx`);
      document.body.appendChild(link);
      link.click();
      
      // Limpieza
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (error) {
      console.error(error);
      alert('No se pudo descargar la historia clínica');
    }
  };

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <HeaderPaciente loading={true} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center text-red-600">
          Error: {error}
        </div>
      </div>
    );
  }

  return (
    <AuthGuard>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        
        {/* 2. Header: Sin el botón manual afuera para evitar duplicados */}
        <HeaderPaciente 
          paciente={paciente}
          modo="mostrar"
          onEliminar={handleEliminar}
        />
        
        <TarjetaInfoPaciente 
          paciente={paciente}
          modo="mostrar"
        />
        
        {/* 3. Evoluciones con Icono y Botón de Exportar */}
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2 text-gray-800">
              <ClipboardList size={20} className="text-blue-500" />
              <h2 className="font-bold">Evoluciones Clínicas</h2>
            </div>
            
            <button
              onClick={handleExportarWord}
              disabled={!canExport}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all border ${
                !canExport 
                ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed grayscale' 
                : 'bg-blue-50 text-blue-600 border-blue-100 hover:bg-blue-100 cursor-pointer'
              }`}
            >
              <FileText size={16} />
              {canExport ? 'EXPORTAR HISTORIA' : 'EXPORTAR (PRO) 🔒'}
            </button>
          </div>
          <Evoluciones pacienteId={id} />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
          {/* 4. Dentigrama con Icono */}
          <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6">
            <div className="flex items-center gap-2 mb-4 text-gray-800">
              <Activity size={20} className="text-purple-500" />
              <h2 className="font-bold">Odontograma Digital</h2>
            </div>
            <Dentigrama 
              dentigramaCanvas={paciente.dentigrama_canvas}
              modo="mostrar"
            />
          </div>

          <ImagenPerfil 
            imagenUrl={paciente.imagen_perfil_url}
            nombrePaciente={`${paciente.nombres} ${paciente.apellidos || ''}`.trim()}
          />
        </div>
      </div>
    </AuthGuard>
  );
}