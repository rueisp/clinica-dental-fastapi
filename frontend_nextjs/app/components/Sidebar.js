'use client';

import { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { Menu, X, Home, Users, CalendarDays, Trash2, CreditCard, UserCog, LogOut, MessageSquare, Bot, Lock } from 'lucide-react';
import { setAuthToken } from '@/config/api';
import { useUser } from '@/context/UserContext';

export default function Sidebar() {
  const pathname = usePathname();
  
  const { user, loading, logout } = useUser();
  
  const [isOpen, setIsOpen] = useState(false);
  const [isMobile, setIsMobile] = useState(false);

  const planLabel = (() => {
    if (loading || !user) return { nombre: 'Cargando...', color: 'text-gray-400' };
    if (user.is_admin) return { nombre: 'Administrador', color: 'text-purple-600' };
    
    const planNombre = user.plan_info?.nombre?.toLowerCase() || '';
    
    if (planNombre === 'trial') {
      return { nombre: 'Plan Trial', color: 'text-green-600' };
    }
    if (planNombre.includes('basic') || planNombre.includes('basico')) {
      return { nombre: 'Plan Básico', color: 'text-blue-600' };
    }
    if (planNombre.includes('ultra')) {
      return { nombre: 'Plan Ultra', color: 'text-purple-600' }; // <--- AGREGAR ULTRA
    }
    if (planNombre.includes('pro')) {
      return { nombre: 'Plan Pro', color: 'text-purple-600' };
    }
    
    return { nombre: 'Plan Activo', color: 'text-gray-600' };
  })();

  // <--- AQUÍ LO PEGAS:
  const puedeUsarBot = user?.is_admin || user?.permissions?.can_use_bot;

  useEffect(() => {
    const checkScreenSize = () => {
      const mobile = window.innerWidth < 1280;
      setIsMobile(mobile);
      setIsOpen(!mobile);
    };

    checkScreenSize();
    window.addEventListener('resize', checkScreenSize);
    return () => window.removeEventListener('resize', checkScreenSize);
  }, []);

  const toggleSidebar = () => setIsOpen(!isOpen);
  const closeSidebar = () => { if (isMobile) setIsOpen(false); };

  const handleLogout = () => {
    if (logout) {
      logout();
    } else {
      setAuthToken(null);
    }
    localStorage.removeItem('user_nombres');
    localStorage.removeItem('nombre_usuario');
    window.location.href = '/login'; 
  };

  if (loading) return <div className="hidden xl:block fixed inset-y-0 left-0 w-80 bg-white border-r border-gray-200 animate-pulse" />;

  return (
    <>
      {/* Botón Hamburguesa - solo visible en móvil */}
      {isMobile && (
        <button
          onClick={toggleSidebar}
          className="fixed top-4 left-4 z-50 p-2 bg-white rounded-lg shadow-md border border-gray-200"
        >
          <Menu className="w-6 h-6 text-gray-700" />
        </button>
      )}

      {/* Overlay - solo en móvil cuando el sidebar está abierto */}
      {isMobile && isOpen && (
        <div
          className="fixed inset-0 bg-black/60 z-40"
          onClick={closeSidebar}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`
          fixed top-0 left-0 h-full bg-white border-r border-gray-200 z-50
          transition-transform duration-300 ease-in-out
          w-80 flex flex-col overflow-y-auto
          ${isMobile 
            ? (isOpen ? 'translate-x-0' : '-translate-x-full')
            : 'translate-x-0'
          }
        `}
      >
        <div className="p-5 border-b border-gray-200 flex justify-between items-center shrink-0">
          <div>
            <h2 className="text-xl font-black text-black tracking-tighter">CloudentApp</h2>
            <div className="mt-1">
              <p className="text-sm font-bold text-gray-700 capitalize leading-none">
                Dr. {(user?.nombres || 'Doctor').toLowerCase()}
              </p>
              <p className={`text-[10px] font-black uppercase tracking-widest mt-1 ${planLabel.color}`}>
                {planLabel.nombre}
              </p>
            </div>
          </div>
          {isMobile && (
            <button onClick={closeSidebar} className="p-1 rounded-lg hover:bg-gray-100">
              <X className="w-5 h-5 text-gray-700" />
            </button>
          )}
        </div>

        <nav className="p-3 space-y-1">
          <Link
            href="/dashboard"
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/dashboard'
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <Home className="w-5 h-5" />
            <span>Inicio</span>
          </Link>

          <Link
            href="/pacientes"
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/pacientes' || (pathname.startsWith('/pacientes/') && pathname !== '/pacientes/papelera')
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <Users className="w-5 h-5" />
            <span>Pacientes</span>
          </Link>

          {/* 💬 ACCESO: Chat WhatsApp */}
          <Link
            href={puedeUsarBot ? "/chat" : "/planes"}
            className={`flex items-center justify-between px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/chat'
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <div className="flex items-center gap-3">
              <MessageSquare className="w-5 h-5" />
              <span>Chat WhatsApp</span>
            </div>
            {!puedeUsarBot && (
              <span className="flex items-center gap-1 text-[10px] font-black uppercase text-purple-600 bg-purple-50 px-2 py-0.5 rounded-md border border-purple-100">
                <Lock size={10} /> Ultra
              </span>
            )}
          </Link>

          {/* 🤖 ACCESO: Configurar Bot */}
          <Link
            href={puedeUsarBot ? "/bot-config" : "/planes"}
            className={`flex items-center justify-between px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/bot-config'
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <div className="flex items-center gap-3">
              <Bot className="w-5 h-5" />
              <span>Configurar Bot</span>
            </div>
            {!puedeUsarBot && (
              <span className="flex items-center gap-1 text-[10px] font-black uppercase text-purple-600 bg-purple-50 px-2 py-0.5 rounded-md border border-purple-100">
                <Lock size={10} /> Ultra
              </span>
            )}
          </Link>

          <Link
            href="/citas/nueva"
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors ${
              pathname.startsWith('/citas/')
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <CalendarDays className="w-5 h-5" />
            <span>Agendar Cita</span>
          </Link>

          <Link
            href="/pacientes/papelera"
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/pacientes/papelera'
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <Trash2 className="w-5 h-5" />
            <span>Papelera</span>
          </Link>

          <Link
            href="/pagos"
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/pagos' || (pathname.startsWith('/pagos/') && !pathname.includes('/recibo/'))
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <CreditCard className="w-5 h-5" />
            <span>Pagos</span>
          </Link>
        </nav>

        <hr className="my-2 border-gray-200 shrink-0" />

        <nav className="p-3 space-y-1 mt-auto shrink-0">
          <Link
            href="/planes"
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/planes' || pathname.startsWith('/planes/')
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <CreditCard className="w-5 h-5" />
            <span>Planes</span>
          </Link>
          
          <Link
            href="/perfil"
            className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors ${
              pathname === '/perfil'
                ? 'bg-blue-50 text-blue-600 font-bold'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
            onClick={closeSidebar}
          >
            <UserCog className="w-5 h-5" />
            <span>Mi Perfil</span>
          </Link>

          {user?.is_admin && (
            <Link
              href="/admin/pagos"
              className={`flex items-center gap-3 px-4 py-2.5 rounded-lg transition-colors border ${
                pathname === '/admin/pagos' 
                  ? 'text-purple-700 bg-purple-50 border-purple-100' 
                  : 'text-gray-700 hover:bg-gray-100 border-transparent'
              }`}
              onClick={closeSidebar}
            >
              <UserCog className="w-5 h-5" />
              <span className="font-bold text-sm">Validar Pagos</span>
            </Link>
          )}
          
          <button
            onClick={() => {
              closeSidebar();
              handleLogout();
            }}
            className="w-full flex items-center gap-3 px-4 py-2.5 text-gray-700 rounded-lg hover:bg-red-50 hover:text-red-600 transition-colors"
          >
            <LogOut className="w-5 h-5" />
            <span>Salir</span>
          </button>
        </nav>
      </aside>
    </>
  );
}