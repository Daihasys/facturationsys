import React, { useState, useEffect } from 'react';
import { ArrowUpRight, RefreshCw, Search } from 'lucide-react';
import Modal from '../../modals/Modal';
import { useAuth } from '../../../context/AuthContext';

// `onRateChange` avisa a la pantalla que lo contiene cuando la tasa cambia, para
// que el carrito de ventas recalcule sin esperar a una recarga.
const DollarDisplay = ({ compact = false, onRateChange }) => {
  const { token } = useAuth();
  const [price, setPrice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [history, setHistory] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [successMessage, setSuccessMessage] = useState(null);
  const [searchDate, setSearchDate] = useState('');
  const [tasaManual, setTasaManual] = useState('');
  const [guardandoManual, setGuardandoManual] = useState(false);
  const [errorManual, setErrorManual] = useState(null);

  useEffect(() => {
    // Sin sesion no hay nada que pedir, pero hay que salir del estado de carga.
    if (!token) { setLoading(false); return; }

    const fetchDollarPrice = async () => {
      const primaryApiUrl = 'https://ve.dolarapi.com/v1/dolares/oficial';
      const fallbackApiUrl = 'https://api.dolarvzla.com/public/exchange-rate';

      try {
        const response = await fetch(primaryApiUrl);
        if (!response.ok) {
          throw new Error('Primary API failed');
        }
        const data = await response.json();
        if (data && data.promedio) {
          setPrice(data.promedio);
          await saveToHistory(data.promedio);
        } else {
          throw new Error('Price not found in primary API response');
        }
      } catch (e) {
        try {
          const fallbackResponse = await fetch(fallbackApiUrl);
          if (!fallbackResponse.ok) {
            throw new Error('Fallback API failed');
          }
          const fallbackData = await fallbackResponse.json();
          if (fallbackData && fallbackData.current && fallbackData.current.usd) {
            setPrice(fallbackData.current.usd);
            await saveToHistory(fallbackData.current.usd);
          } else {
            throw new Error('Price not found in fallback API response');
          }
        } catch (fallbackError) {
          setError('No se pudo obtener la tasa de cambio.');
        }
      } finally {
        setLoading(false);
      }
    };

    fetchDollarPrice();
    loadHistory();
  }, [token]);

  const saveToHistory = async (rate) => {
    try {
      const response = await fetch('http://localhost:4000/api/dollar-history', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-auth-token': token
        },
        body: JSON.stringify({ rate: Number(rate) }),
      });

      if (response.ok) {
        const data = await response.json();
        // Reload history after saving
        await loadHistory();
        return {
          saved: true,
          isDuplicate: data.message.includes('mismo valor')
        };
      }
      return { saved: false };
    } catch (error) {
      console.error('Error saving to history:', error);
      return { saved: false, error };
    }
  };

  const loadHistory = async () => {
    try {
      const response = await fetch('http://localhost:4000/api/dollar-history', {
        headers: {
          'x-auth-token': token
        }
      });
      if (response.ok) {
        const data = await response.json();
        setHistory(data);
        return data;
      } else {
        setHistory([]);
        return [];
      }
    } catch (error) {
      console.error('Error loading history:', error);
      setHistory([]);
      return [];
    }
  };

  /**
   * Registra una tasa tecleada por el usuario.
   *
   * Va marcada con `origen: 'manual'` para que el servidor la guarde siempre,
   * aunque coincida con la vigente: es una decisión explícita del negocio y
   * debe quedar en el historial y en la bitácora.
   */
  const handleGuardarTasaManual = async () => {
    const valor = Number(String(tasaManual).replace(',', '.'));

    if (!Number.isFinite(valor) || valor <= 0) {
      setErrorManual('Escribe una tasa mayor que cero.');
      return;
    }

    setGuardandoManual(true);
    setErrorManual(null);
    try {
      const response = await fetch('http://localhost:4000/api/dollar-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-auth-token': token },
        body: JSON.stringify({ rate: valor, origen: 'manual' }),
      });
      const data = await response.json();

      if (!response.ok) {
        setErrorManual(data.message || data.error || 'No se pudo registrar la tasa.');
        return;
      }

      setPrice(valor);
      setTasaManual('');
      setSuccessMessage('Tasa registrada. Ya puedes facturar con ella.');
      setTimeout(() => setSuccessMessage(null), 4000);
      await loadHistory();
      if (onRateChange) onRateChange(valor);
    } catch (error) {
      setErrorManual('No se pudo conectar con el servidor.');
    } finally {
      setGuardandoManual(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    setSuccessMessage(null);

    const primaryApiUrl = 'https://ve.dolarapi.com/v1/dolares/oficial';
    const fallbackApiUrl = 'https://api.dolarvzla.com/public/exchange-rate';

    try {
      const response = await fetch(primaryApiUrl);
      if (!response.ok) {
        throw new Error('Primary API failed');
      }
      const data = await response.json();
      if (data && data.promedio) {
        const newRate = data.promedio;
        setPrice(newRate);

        // Save to history
        const result = await saveToHistory(newRate);

        if (result.saved) {
          if (result.isDuplicate) {
            setSuccessMessage('La tasa no ha cambiado');
          } else {
            setSuccessMessage('Tasa actualizada exitosamente');
          }
          setTimeout(() => setSuccessMessage(null), 3000);
        }
      } else {
        throw new Error('Price not found in primary API response');
      }
    } catch (e) {
      try {
        const fallbackResponse = await fetch(fallbackApiUrl);
        if (!fallbackResponse.ok) {
          throw new Error('Fallback API failed');
        }
        const fallbackData = await fallbackResponse.json();
        if (fallbackData && fallbackData.current && fallbackData.current.usd) {
          const newRate = fallbackData.current.usd;
          setPrice(newRate);

          // Save to history
          const result = await saveToHistory(newRate);

          if (result.saved) {
            if (result.isDuplicate) {
              setSuccessMessage('La tasa no ha cambiado');
            } else {
              setSuccessMessage('Tasa actualizada exitosamente');
            }
            setTimeout(() => setSuccessMessage(null), 3000);
          }
        } else {
          throw new Error('Price not found in fallback API response');
        }
      } catch (fallbackError) {
        setError('No se pudo obtener la tasa de cambio.');
      }
    } finally {
      setRefreshing(false);
    }
  };

  const renderContent = () => {
    if (loading) {
      return <p className={`${compact ? 'text-sm' : 'text-[36px]'} font-semibold text-white text-right`}>Cargando...</p>;
    }
    if (error) {
      return <p className={`${compact ? 'text-sm' : 'text-[28px]'} font-semibold text-red-300 text-right`}>Error</p>;
    }
    return (
      <p className={`${compact ? 'text-lg' : 'text-[28px]'} font-semibold text-white text-right`}>
        {price ? `Bs. ${Number(price).toFixed(2)}` : 'N/A'}
      </p>
    );
  };

  const formatDate = (dateString) => {
    // Parsear la fecha como componentes locales para evitar problemas de zona horaria
    const [year, month, day] = dateString.split('T')[0].split('-');
    const date = new Date(year, month - 1, day); // month es 0-indexed
    return date.toLocaleDateString('es-VE', {
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  // Compact version for Sales page
  if (compact) {
    return (
      <>
        <div
          className="bg-havelock-blue-200 rounded-xl shadow p-3 flex justify-between items-center transition-all duration-300 hover:shadow-lg cursor-pointer"
          onClick={() => setIsModalOpen(true)}
        >
          <span className="text-sm font-medium text-white">USD 1 =</span>
          {renderContent()}
          <ArrowUpRight size={16} className="text-white opacity-70" />
        </div>

        <Modal
          isOpen={isModalOpen}
          onClose={() => { setIsModalOpen(false); setSearchDate(''); }}
          title="Historial de Precios del Dólar"
        >
          {/* Date Filter */}
          <div className="mb-4">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
              <input
                type="date"
                value={searchDate}
                onChange={(e) => setSearchDate(e.target.value)}
                className="w-full pl-10 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-havelock-blue-200"
                placeholder="Buscar por fecha..."
              />
            </div>
            {searchDate && (
              <button
                onClick={() => setSearchDate('')}
                className="text-xs text-havelock-blue-500 mt-1 hover:underline"
              >
                Limpiar filtro
              </button>
            )}
          </div>

          {/* History Table */}
          <div className="max-h-[240px] overflow-y-auto border rounded-lg">
            {history.length === 0 ? (
              <p className="text-center text-gray-500 py-8">
                No hay historial disponible
              </p>
            ) : (
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50 sticky top-0">
                  <tr>
                    <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                      Fecha
                    </th>
                    <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">
                      Tasa
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {history
                    .filter(entry => !searchDate || entry.date.includes(searchDate))
                    .map((entry, index) => (
                      <tr key={index} className="hover:bg-gray-50">
                        <td className="px-4 py-2 text-sm text-gray-900">
                          {formatDate(entry.date)}
                        </td>
                        <td className="px-4 py-2 text-sm text-gray-900 text-right font-medium">
                          Bs. {entry.rate}
                        </td>
                      </tr>
                    ))}
                  {history.filter(entry => !searchDate || entry.date.includes(searchDate)).length === 0 && (
                    <tr>
                      <td colSpan="2" className="px-4 py-4 text-center text-gray-500 text-sm">
                        No hay registros para esta fecha
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
          </div>

          {/* Carga manual.
              El backend acepta `origen: 'manual'` precisamente para que un local
              sin internet pueda seguir facturando, y la interfaz nunca lo había
              expuesto: si fallaban las dos APIs del dólar, el negocio se
              quedaba sin poder vender y el mensaje de error no llevaba a ningún
              sitio donde arreglarlo. */}
          <div className="mt-4 pt-4 border-t border-gray-200">
            <label htmlFor="tasa-manual" className="block text-sm font-medium text-gray-700">
              Registrar tasa manualmente
            </label>
            <p className="text-sm text-gray-600 mt-1">
              Úsalo cuando no haya internet o la tasa oficial no se corresponda con la del negocio.
            </p>
            <div className="flex gap-2 mt-2">
              <div className="relative flex-1">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 text-sm">Bs.</span>
                <input
                  id="tasa-manual"
                  type="number"
                  step="0.0001"
                  min="0"
                  inputMode="decimal"
                  value={tasaManual}
                  onChange={(e) => { setTasaManual(e.target.value); setErrorManual(null); }}
                  placeholder="832,4883"
                  className="w-full pl-10 pr-3 py-2 border border-havelock-blue-100 rounded-lg tabular-nums focus:outline-none focus:ring-2 focus:ring-havelock-blue-200 focus:border-havelock-blue-200"
                />
              </div>
              <button
                onClick={handleGuardarTasaManual}
                disabled={guardandoManual || !tasaManual}
                className="bg-havelock-blue-300 text-white px-4 py-2 rounded-lg hover:bg-havelock-blue-400 transition-colors text-sm font-medium disabled:bg-gray-200 disabled:text-gray-500 disabled:cursor-not-allowed"
              >
                {guardandoManual ? 'Guardando…' : 'Registrar'}
              </button>
            </div>
            {errorManual && (
              <p className="text-sm text-red-700 mt-2">{errorManual}</p>
            )}
          </div>

          {/* Messages */}
          {successMessage && (
            <div className="mt-3 p-2 rounded-lg bg-green-50 text-green-800 text-sm text-center">
              {successMessage}
            </div>
          )}

          <div className="mt-4 flex justify-between items-center">
            <button
              onClick={handleRefresh}
              disabled={refreshing}
              className="bg-gray-200 text-gray-800 px-4 py-2 rounded-lg hover:bg-gray-300 transition-colors text-sm font-medium flex items-center gap-2 disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
              {refreshing ? 'Consultando…' : 'Consultar tasa oficial'}
            </button>

            <button
              onClick={() => { setIsModalOpen(false); setSearchDate(''); }}
              className="bg-gray-200 text-gray-800 px-4 py-2 rounded-lg hover:bg-gray-300 transition-colors text-sm font-medium"
            >
              Cerrar
            </button>
          </div>
        </Modal>
      </>
    );
  }

  // Regular (non-compact) version for Dashboard
  return (
    <>
      <div
        className="min-h-[174px] bg-havelock-blue-200 rounded-[26px] shadow p-6 flex flex-col justify-between cursor-pointer relative"
        onClick={() => setIsModalOpen(true)}
      >
        <div className="flex justify-between items-start">
          <h4 className="text-[20px] font-semibold text-white">Precio dolar del día</h4>
          <ArrowUpRight
            size={24}
            className="text-white opacity-70 hover:opacity-100 transition-opacity"
          />
        </div>
        <p className="text-[28px] font-semibold text-white text-right">
          {loading ? 'Cargando...' : error ? 'Error' : price ? `USD 1 / Bs. ${Number(price).toFixed(2)}` : 'N/A'}
        </p>
      </div>

      <Modal
        isOpen={isModalOpen}
        onClose={() => { setIsModalOpen(false); setSearchDate(''); }}
        title="Historial de Precios del Dólar"
      >
        {/* Date Filter */}
        <div className="mb-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
            <input
              type="date"
              value={searchDate}
              onChange={(e) => setSearchDate(e.target.value)}
              className="w-full pl-10 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-havelock-blue-200"
              placeholder="Buscar por fecha..."
            />
          </div>
          {searchDate && (
            <button
              onClick={() => setSearchDate('')}
              className="text-xs text-havelock-blue-500 mt-1 hover:underline"
            >
              Limpiar filtro
            </button>
          )}
        </div>

        {/* History Table */}
        <div className="max-h-[240px] overflow-y-auto border rounded-lg">
          {history.length === 0 ? (
            <p className="text-center text-gray-500 py-8">
              No hay historial disponible
            </p>
          ) : (
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50 sticky top-0">
                <tr>
                  <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                    Fecha
                  </th>
                  <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">
                    Tasa
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {history
                  .filter(entry => !searchDate || entry.date.includes(searchDate))
                  .map((entry, index) => (
                    <tr key={index} className="hover:bg-gray-50">
                      <td className="px-4 py-2 text-sm text-gray-900">
                        {formatDate(entry.date)}
                      </td>
                      <td className="px-4 py-2 text-sm text-gray-900 text-right font-medium">
                        Bs. {entry.rate}
                      </td>
                    </tr>
                  ))}
                {history.filter(entry => !searchDate || entry.date.includes(searchDate)).length === 0 && (
                  <tr>
                    <td colSpan="2" className="px-4 py-4 text-center text-gray-500 text-sm">
                      No hay registros para esta fecha
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        {/* Messages */}
        {successMessage && (
          <div className="mt-3 p-2 rounded-lg bg-green-50 text-green-700 text-xs text-center">
            {successMessage}
          </div>
        )}

        <div className="mt-4 flex justify-between items-center">
          <button
            onClick={handleRefresh}
            disabled={refreshing}
            className="bg-havelock-blue-300 text-white px-4 py-2 rounded-lg hover:bg-havelock-blue-400 transition-colors text-sm font-medium flex items-center gap-2 disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            {refreshing ? 'Actualizando...' : 'Refrescar'}
          </button>

          <button
            onClick={() => { setIsModalOpen(false); setSearchDate(''); }}
            className="bg-gray-200 text-gray-800 px-4 py-2 rounded-lg hover:bg-gray-300 transition-colors text-sm font-medium"
          >
            Cerrar
          </button>
        </div>
      </Modal>
    </>
  );
};

export default DollarDisplay;
