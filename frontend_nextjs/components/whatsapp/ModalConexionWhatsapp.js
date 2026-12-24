'use client';

import { useState, useEffect, useRef } from 'react';
import { authFetch, API_ENDPOINTS } from '@/config/api';
import {
  QrCode, CheckCircle2, RefreshCw, Smartphone,
  LogOut, X, AlertCircle, ShieldCheck
} from 'lucide-react';

const META_APP_ID = '951501900670517';
const META_CONFIG_ID = '2179111506301483';
const META_GRAPH_VERSION = 'v27.0';

export default function ModalConexionWhatsapp({ abierto, onCerrar }) {
  const [estado, setEstado] = useState('cargando'); // 'cargando', 'conectado_meta', 'conectado', 'desconectado', 'esperando_qr'
  const [metaInfo, setMetaInfo] = useState(null);
  const [qrCode, setQrCode] = useState(null);
  const [pairingCode, setPairingCode] = useState(null);
  const [cargandoAccion, setCargandoAccion] = useState(false);
  const [cargandoMeta, setCargandoMeta] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);

  const intervalPollingRef = useRef(null);
  const contadorPollingRef = useRef(0);
  const metaSignupRef = useRef({ waba_id: null, phone_number_id: null });
  const esCoexistenciaRef = useRef(false);

  // 1. Escuchar evento WA_EMBEDDED_SIGNUP y el código OAuth devuelto por /chat
  useEffect(() => {
    if (!abierto || typeof window === 'undefined') return;

    const handleMetaMessage = (event) => {
      if (
        event.origin === 'https://www.facebook.com' ||
        event.origin === 'https://web.facebook.com'
      ) {
        try {
          const data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
          if (data?.type === 'WA_EMBEDDED_SIGNUP') {
            if (
              data.event === 'FINISH' ||
              data.event === 'FINISH_ONLY_WABA' ||
              data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING'
            ) {
              if (data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
                esCoexistenciaRef.current = true;
              }
              const payload = data.data || {};
              metaSignupRef.current = {
                waba_id: payload.waba_id || null,
                phone_number_id: payload.phone_number_id || null,
              };
            } else if (data.event === 'CANCEL') {
              setCargandoMeta(false);
            }
          }
        } catch (_) {}
        return;
      }

      if (event.origin === window.location.origin) {
        if (event.data?.type === 'CLOUDENT_META_OAUTH_CODE' && event.data?.code) {
          finalizarConexionMeta(event.data.code);
        } else if (event.data?.type === 'CLOUDENT_META_OAUTH_ERROR') {
          setErrorMsg(event.data.error || 'Se canceló la autorización con Meta.');
          setCargandoMeta(false);
        }
      }
    };

    window.addEventListener('message', handleMetaMessage);
    return () => window.removeEventListener('message', handleMetaMessage);
  }, [abierto]);

  // 3. Consultar estado actual (Meta primero, Evolution API en paralelo)
  const consultarEstado = async () => {
    try {
      const [resMeta, resEvo] = await Promise.all([
        authFetch(API_ENDPOINTS.WHATSAPP_META_ESTADO),
        authFetch(API_ENDPOINTS.WHATSAPP_ESTADO),
      ]);

      const dataMeta = await resMeta.json().catch(() => ({}));
      const dataEvo = await resEvo.json().catch(() => ({}));

      if (resMeta.ok && dataMeta.conectado) {
        setMetaInfo(dataMeta);
        setEstado('conectado_meta');
        setQrCode(null);
        detenerPolling();
      } else if (resEvo.ok && dataEvo.conectado) {
        setMetaInfo(null);
        setEstado('conectado');
        setQrCode(null);
        detenerPolling();
      } else if (!resMeta.ok && !resEvo.ok) {
        setEstado('desconectado');
        setErrorMsg(dataMeta.detail || dataEvo.detail || 'No se pudo verificar el estado de WhatsApp.');
        detenerPolling();
      } else {
        setMetaInfo(null);
        setEstado('desconectado');
      }
    } catch (err) {
      console.error('[WhatsApp Modal] Error consultando estado:', err);
      setEstado('desconectado');
      setErrorMsg('Error de conexión con el servidor.');
      detenerPolling();
    }
  };

  // 4. Flujo Embedded Signup v4 (Meta Cloud API)
  const finalizarConexionMeta = async (code) => {
    try {
      for (let i = 0; i < 3; i++) {
        if (metaSignupRef.current.waba_id && metaSignupRef.current.phone_number_id) break;
        await new Promise((r) => setTimeout(r, 200));
      }

      const { waba_id, phone_number_id } = metaSignupRef.current;
      const redirectUri = `${window.location.origin}/chat`;
      const res = await authFetch(API_ENDPOINTS.WHATSAPP_META_CONECTAR, {
        method: 'POST',
        body: JSON.stringify({
          code,
          waba_id: waba_id || null,
          phone_number_id: phone_number_id || null,
          redirect_uri: redirectUri,
          es_coexistencia: esCoexistenciaRef.current,
        }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && data.conectado) {
        setMetaInfo(data);
        setEstado('conectado_meta');
        setErrorMsg(null);
      } else {
        setErrorMsg(data.detail || 'No se pudo completar la vinculación con Meta.');
      }
    } catch (err) {
      console.error('[Meta Embedded Signup Error]:', err);
      setErrorMsg('Error de conexión al vincular con Meta.');
    } finally {
      setCargandoMeta(false);
    }
  };

  const iniciarConexionMeta = (esCoexistencia = false) => {
    setErrorMsg(null);
    setCargandoMeta(true);
    esCoexistenciaRef.current = esCoexistencia;
    metaSignupRef.current = { waba_id: null, phone_number_id: null };

    const extrasObj = esCoexistencia
      ? { setup: {}, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' }
      : { setup: {}, sessionInfoVersion: '3' };

    const redirectUri = `${window.location.origin}/chat`;
    const params = new URLSearchParams({
      client_id: META_APP_ID,
      config_id: META_CONFIG_ID,
      response_type: 'code',
      override_component_type: 'WA_EMBEDDED_SIGNUP',
      redirect_uri: redirectUri,
      display: 'popup',
      extras: JSON.stringify(extrasObj),
    });

    const width = 600;
    const height = 700;
    const left = window.screenX + (window.outerWidth - width) / 2;
    const top = window.screenY + (window.outerHeight - height) / 2;
    const popup = window.open(
      `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth?${params.toString()}`,
      'meta_embedded_signup',
      `width=${width},height=${height},left=${left},top=${top},scrollbars=yes,resizable=yes`
    );

    if (!popup) {
      setCargandoMeta(false);
      setErrorMsg('Tu navegador bloqueó la ventana emergente. Permite popups para cloudentapp.net e intenta de nuevo.');
      return;
    }

    const checkClosed = setInterval(() => {
      if (popup.closed) {
        clearInterval(checkClosed);
        setTimeout(() => setCargandoMeta(false), 1500);
      }
    }, 500);
  };

  const handleDesconectarMeta = async () => {
    if (!confirm('¿Deseas desconectar tu línea oficial de Meta WhatsApp de CloudentApp?')) return;

    setCargandoMeta(true);
    try {
      const res = await authFetch(API_ENDPOINTS.WHATSAPP_META_DESCONECTAR, { method: 'POST' });
      if (res.ok) {
        setMetaInfo(null);
        setEstado('desconectado');
      } else {
        setErrorMsg('No se pudo desconectar la línea de Meta.');
      }
    } catch (_) {
      setErrorMsg('Error de conexión al desconectar Meta.');
    } finally {
      setCargandoMeta(false);
    }
  };

  // 5. Flujo Evolution API (QR en paralelo)
  const iniciarConexion = async () => {
    setCargandoAccion(true);
    setErrorMsg(null);
    try {
      const res = await authFetch(API_ENDPOINTS.WHATSAPP_CONECTAR, { method: 'POST' });
      const data = await res.json();

      if (res.ok && data.qrcode) {
        let base64Img = data.qrcode;
        if (!base64Img.startsWith('data:image')) {
          base64Img = `data:image/png;base64,${base64Img}`;
        }
        setQrCode(base64Img);
        setPairingCode(data.pairingCode || null);
        setEstado('esperando_qr');
        iniciarPolling();
      } else if (res.ok && data.status === 'open') {
        setEstado('conectado');
        detenerPolling();
      } else {
        setErrorMsg(data.detail || 'No se pudo generar el código QR.');
      }
    } catch (err) {
      setErrorMsg('Error de conexión con el servidor.');
    } finally {
      setCargandoAccion(false);
    }
  };

  const handleDesconectar = async () => {
    if (!confirm('¿Deseas desconectar este número de WhatsApp de CloudentApp?')) return;

    setCargandoAccion(true);
    try {
      const res = await authFetch(API_ENDPOINTS.WHATSAPP_DESCONECTAR, { method: 'POST' });
      if (res.ok) {
        setEstado('desconectado');
        setQrCode(null);
        detenerPolling();
      }
    } catch (err) {
      alert('Error al desconectar');
    } finally {
      setCargandoAccion(false);
    }
  };

  const iniciarPolling = () => {
    detenerPolling();
    contadorPollingRef.current = 0;
    intervalPollingRef.current = setInterval(async () => {
      try {
        contadorPollingRef.current += 1;
        if (contadorPollingRef.current > 30) {
          detenerPolling();
          setErrorMsg('El código QR ha expirado. Haz clic en "Nuevo QR" para generar uno actualizado.');
          return;
        }

        const res = await authFetch(API_ENDPOINTS.WHATSAPP_ESTADO);
        if (res.ok) {
          const data = await res.json();
          if (data.conectado) {
            setEstado('conectado');
            setQrCode(null);
            detenerPolling();
          }
        } else if (res.status === 401 || res.status === 403) {
          detenerPolling();
        }
      } catch (e) {
        console.error('[Polling WhatsApp]', e);
      }
    }, 3000);
  };

  const detenerPolling = () => {
    if (intervalPollingRef.current) {
      clearInterval(intervalPollingRef.current);
      intervalPollingRef.current = null;
    }
    contadorPollingRef.current = 0;
  };

  useEffect(() => {
    if (abierto) {
      setEstado('cargando');
      setErrorMsg(null);
      consultarEstado();
    } else {
      detenerPolling();
      setQrCode(null);
    }
    return () => detenerPolling();
  }, [abierto]);

  if (!abierto) return null;

  return (
    <div
      onClick={onCerrar}
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 cursor-pointer"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white w-full max-w-md rounded-3xl shadow-2xl border border-gray-100 overflow-hidden text-black animate-in fade-in zoom-in-95 duration-200 cursor-default"
      >
        {/* Cabecera */}
        <div className="p-6 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-green-50 text-green-600 rounded-2xl flex items-center justify-center">
              <Smartphone size={20} />
            </div>
            <div>
              <h3 className="text-lg font-black tracking-tight">Conexión de WhatsApp</h3>
              <p className="text-xs text-gray-400 font-bold uppercase tracking-wider">
                {estado === 'conectado_meta' ? 'Meta Cloud API Oficial' : 'WhatsApp Business'}
              </p>
            </div>
          </div>
          <button onClick={onCerrar} className="p-2 text-gray-400 hover:text-black rounded-xl hover:bg-gray-100 transition-colors">
            <X size={18} />
          </button>
        </div>

        {/* Cuerpo */}
        <div className="p-6 space-y-6 text-center">
          {errorMsg && (
            <div className="p-3 bg-red-50 text-red-600 rounded-2xl text-xs font-bold flex items-center gap-2 text-left">
              <AlertCircle size={16} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {estado === 'cargando' && (
            <div className="py-12 space-y-3">
              <div className="w-10 h-10 border-4 border-black border-t-transparent rounded-full animate-spin mx-auto"></div>
              <p className="text-xs font-bold text-gray-400 uppercase tracking-widest">Verificando estado...</p>
            </div>
          )}

          {estado === 'conectado_meta' && (
            <div className="py-6 space-y-4">
              <div className="w-16 h-16 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto shadow-lg shadow-green-100 animate-in zoom-in">
                <ShieldCheck size={36} />
              </div>
              <div>
                <h4 className="font-black text-xl text-gray-900">¡Meta WhatsApp Conectado!</h4>
                {metaInfo?.display_phone_number && (
                  <p className="text-sm font-mono font-bold text-green-700 mt-1">
                    {metaInfo.display_phone_number}
                  </p>
                )}
                <p className="text-xs text-gray-500 max-w-xs mx-auto mt-1 leading-relaxed">
                  Tu línea oficial está conectada mediante Meta Cloud API. Los mensajes entrantes y respuestas automáticas ya operan en vivo.
                </p>
              </div>

              <div className="pt-4 border-t border-gray-100 flex gap-3">
                <button
                  onClick={consultarEstado}
                  className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <RefreshCw size={14} /> Refrescar
                </button>
                <button
                  onClick={handleDesconectarMeta}
                  disabled={cargandoMeta}
                  className="py-3 px-5 bg-red-50 text-red-600 hover:bg-red-100 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  <LogOut size={14} /> Desconectar
                </button>
              </div>
            </div>
          )}

          {estado === 'conectado' && (
            <div className="py-6 space-y-4">
              <div className="w-16 h-16 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto shadow-lg shadow-green-100 animate-in zoom-in">
                <CheckCircle2 size={36} />
              </div>
              <div>
                <h4 className="font-black text-xl text-gray-900">¡WhatsApp Conectado!</h4>
                <p className="text-xs text-gray-500 max-w-xs mx-auto mt-1 leading-relaxed">
                  Tu número está vinculado activamente (Evolution API). Tus pacientes recibirán respuestas automáticas y podrás chatear con ellos desde la bandeja.
                </p>
              </div>

              <div className="pt-4 border-t border-gray-100 flex gap-3">
                <button
                  onClick={consultarEstado}
                  className="flex-1 py-3 bg-gray-100 hover:bg-gray-200 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <RefreshCw size={14} /> Refrescar
                </button>
                <button
                  onClick={handleDesconectar}
                  disabled={cargandoAccion}
                  className="py-3 px-5 bg-red-50 text-red-600 hover:bg-red-100 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                >
                  <LogOut size={14} /> Desconectar
                </button>
              </div>
            </div>
          )}

          {estado === 'desconectado' && (
            <div className="py-4 space-y-3">
              <div className="w-16 h-16 bg-gray-100 text-gray-400 rounded-full flex items-center justify-center mx-auto">
                <ShieldCheck size={32} />
              </div>
              <div>
                <h4 className="font-black text-lg text-gray-900">Vincular WhatsApp</h4>
                <p className="text-xs text-gray-500 max-w-xs mx-auto mt-1 leading-relaxed">
                  Elige conectar un número nuevo en la nube o vincular tu app WhatsApp Business actual sin perderla en el celular.
                </p>
              </div>

              <button
                onClick={() => iniciarConexionMeta(false)}
                disabled={cargandoMeta}
                className="w-full py-3.5 bg-blue-600 text-white rounded-2xl font-bold text-sm hover:bg-blue-700 transition-all shadow-xl shadow-blue-100 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
              >
                {cargandoMeta ? <RefreshCw size={16} className="animate-spin" /> : <ShieldCheck size={16} />}
                <span>{cargandoMeta ? 'Conectando con Meta...' : 'Conectar WhatsApp con Meta'}</span>
              </button>

              <button
                onClick={() => iniciarConexionMeta(true)}
                disabled={cargandoMeta}
                className="w-full py-3.5 bg-emerald-600 text-white rounded-2xl font-bold text-xs hover:bg-emerald-700 transition-all shadow-lg shadow-emerald-100 disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
              >
                {cargandoMeta ? <RefreshCw size={15} className="animate-spin" /> : <Smartphone size={15} />}
                <span>{cargandoMeta ? 'Conectando con Meta...' : 'Conectar WhatsApp Business actual (Coexistencia)'}</span>
              </button>

              <div className="relative py-1">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-gray-100"></div>
                </div>
                <div className="relative flex justify-center text-[10px] uppercase font-bold tracking-widest">
                  <span className="bg-white px-3 text-gray-400">o respaldo QR</span>
                </div>
              </div>

              <button
                onClick={iniciarConexion}
                disabled={cargandoAccion}
                className="w-full py-3 bg-gray-100 text-gray-800 rounded-2xl font-bold text-xs hover:bg-gray-200 transition-all disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
              >
                {cargandoAccion ? <RefreshCw size={14} className="animate-spin" /> : <QrCode size={14} />}
                <span>{cargandoAccion ? 'Generando QR...' : 'Vincular WhatsApp por QR (Evolution API)'}</span>
              </button>
            </div>
          )}

          {estado === 'esperando_qr' && qrCode && (
            <div className="space-y-4">
              <div className="bg-gray-50 p-4 rounded-3xl border border-gray-100 inline-block">
                <img src={qrCode} alt="Código QR de WhatsApp" className="w-64 h-64 mx-auto rounded-2xl shadow-md" />
              </div>

              <div className="space-y-1">
                <p className="text-xs font-black text-gray-900 uppercase tracking-widest">
                  Escanea desde tu WhatsApp
                </p>
                <p className="text-[11px] text-gray-400">
                  Abre WhatsApp &gt; Ajustes &gt; Dispositivos vinculados &gt; Vincular un dispositivo.
                </p>
              </div>

              {pairingCode && (
                <div className="bg-blue-50 text-blue-800 p-3 rounded-2xl text-xs font-mono font-bold">
                  Código de emparejamiento: {pairingCode}
                </div>
              )}

              <div className="flex justify-center gap-3 pt-2">
                <button
                  onClick={iniciarConexion}
                  disabled={cargandoAccion}
                  className="py-2.5 px-4 bg-gray-100 text-gray-700 hover:bg-gray-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <RefreshCw size={12} className={cargandoAccion ? 'animate-spin' : ''} />
                  <span>Nuevo QR</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}