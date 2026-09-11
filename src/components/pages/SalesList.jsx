import React, { useState, useEffect, useMemo } from 'react';
import { Eye, Printer, XCircle, Search } from 'lucide-react';
import api from '../../utils/apiClient';
import { useDebounce } from '../../hooks/useDebounce';
import SaleDetailsModal from '../modals/SaleDetailsModal';
import SuccessModal from '../modals/SuccessModal';
import ErrorModal from '../modals/ErrorModal';
import VoidSaleModal from '../modals/VoidSaleModal';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { printThermalTicket } from '../../utils/printThermalTicket';

function SalesList() {
  const [sales, setSales] = useState([]);
  const [loading, setLoading] = useState(true);
  const [isDetailsModalOpen, setIsDetailsModalOpen] = useState(false);
  const [selectedSaleId, setSelectedSaleId] = useState(null);
  const [isSuccessModalOpen, setIsSuccessModalOpen] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const [isErrorModalOpen, setIsErrorModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [saleToVoid, setSaleToVoid] = useState(null);
  const [isVoiding, setIsVoiding] = useState(false);
  const navigate = useNavigate();
  const { token, hasPermission } = useAuth();

  const fetchSales = async () => {
    setLoading(true);
    try {
      const data = await api.get('/api/sales');
      setSales(data);
    } catch (error) {
      console.error("Error al obtener las ventas:", error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (hasPermission('sales:read')) {
      fetchSales();
    }
  }, [token]);

  const openDetailsModal = (saleId) => {
    setSelectedSaleId(saleId);
    setIsDetailsModalOpen(true);
  };

  const closeDetailsModal = () => {
    setIsDetailsModalOpen(false);
    setSelectedSaleId(null);
  };

  // La confirmación pasa por un modal propio que muestra factura, fecha y monto,
  // y dice que la mercancía vuelve al inventario. Antes era un window.confirm()
  // sin ningún dato de la venta, para la acción más delicada del producto.
  const handleVoidSale = (saleId) => {
    const sale = sales.find((s) => s.id === saleId);
    if (sale) setSaleToVoid(sale);
  };

  const confirmVoidSale = async () => {
    if (!saleToVoid) return;
    setIsVoiding(true);
    try {
      const result = await api.put(`/api/sales/${saleToVoid.id}/void`, {});
      setSaleToVoid(null);
      setSuccessMessage(result.message);
      setIsSuccessModalOpen(true);
      fetchSales();
    } catch (error) {
      console.error('Error voiding sale:', error);
      setSaleToVoid(null);
      setErrorMessage(error.message || 'No se pudo anular la venta.');
      setIsErrorModalOpen(true);
    } finally {
      setIsVoiding(false);
    }
  };

  const handlePrintTicket = async (saleId) => {
    try {
      // PRIMERO: Obtener info de la venta desde la lista
      const sale = sales.find(s => s.id === saleId);

      // VALIDAR ANTES de llamar al API
      if (sale && sale.ticket_impreso && !hasPermission('sales:reprint')) {
        setErrorMessage('Este ticket ya fue impreso.\n\nSolo usuarios con permiso de reimpresión pueden volver a imprimirlo.');
        setIsErrorModalOpen(true);
        return;
      }

      // AHORA SÍ: Obtener datos completos del ticket
      const ticketData = await api.get(`/api/sales/${saleId}/ticket`);

      // Imprimir ticket
      await printThermalTicket(ticketData);

      // Marcar como impreso si es la primera vez
      if (!ticketData.ticket_impreso) {
        await api.post(`/api/sales/${saleId}/mark-printed`, {});
        // Recargar lista para actualizar indicador visual
        fetchSales();
      }

    } catch (error) {
      console.error('Error printing ticket:', error);
      setErrorMessage(`Error al imprimir el ticket: ${error.message}`);
      setIsErrorModalOpen(true);
    }
  };

  const debouncedSearch = useDebounce(searchTerm, 300);

  const filteredSales = useMemo(() =>
    sales.filter(sale =>
      sale.usuario_nombre.toLowerCase().includes(debouncedSearch.toLowerCase()) ||
      sale.id.toString().includes(debouncedSearch.toLowerCase())
    ),
    [sales, debouncedSearch]
  );

  const getStatusChip = (status) => {
    const displayStatus = status || 'N/A';
    switch (displayStatus) {
      case 'Completada':
        return <span className="px-3 py-1 text-xs font-medium text-green-800 bg-green-100 rounded-full">{displayStatus}</span>;
      case 'Anulada':
        return <span className="px-3 py-1 text-xs font-medium text-red-800 bg-red-100 rounded-full">{displayStatus}</span>;
      default:
        return <span className="px-3 py-1 text-xs font-medium text-gray-800 bg-gray-100 rounded-full">{displayStatus}</span>;
    }
  };

  if (!hasPermission('sales:read')) {
    return (
      <div className="p-4 sm:p-6 bg-havelock-blue-50 min-h-screen flex items-center justify-center">
        <h1 className="text-3xl font-bold text-red-600">No tienes permiso para ver esta sección.</h1>
      </div>
    );
  }

  return (
    <div className="p-6 min-h-screen">
      <h1 className="text-3xl font-bold text-gray-900 mb-6">Módulo de Ventas</h1>
      <div className="bg-white p-4 sm:p-8 rounded-xl shadow-xl">
        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center mb-6">
          <h2 className="text-3xl font-bold text-havelock-blue-400 mb-4 sm:mb-0">Listado de Ventas</h2>
          <div className="flex flex-col sm:flex-row items-center gap-4 w-full sm:w-auto">
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-havelock-blue-200" size={20} />
              <input
                type="text"
                placeholder="Buscar ventas..."
                className="p-2 pl-10 border border-havelock-blue-200 rounded-md w-full focus:outline-none focus:ring-2 focus:ring-havelock-blue-200"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            {hasPermission('sales:create') && (
              <button
                onClick={() => navigate('/sales')}
                className="bg-havelock-blue-300 text-white px-4 py-2 rounded-full hover:bg-havelock-blue-400 focus:outline-none focus:ring-2 focus:ring-havelock-blue-200 focus:ring-opacity-50 w-full sm:w-auto"
              >
                Generar Nueva Venta
              </button>
            )}
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-havelock-blue-200">
            <thead>
              <tr>
                <th className="py-4 px-6 border-b-2 border-havelock-blue-200 bg-havelock-blue-50 text-left text-sm font-semibold text-havelock-blue-300 uppercase tracking-wider rounded-tl-lg">ID Factura</th>
                <th className="py-4 px-6 border-b-2 border-havelock-blue-200 bg-havelock-blue-50 text-left text-sm font-semibold text-havelock-blue-300 uppercase tracking-wider">Fecha</th>
                <th className="py-4 px-6 border-b-2 border-havelock-blue-200 bg-havelock-blue-50 text-left text-sm font-semibold text-havelock-blue-300 uppercase tracking-wider">Usuario</th>
                <th className="py-4 px-6 border-b-2 border-havelock-blue-200 bg-havelock-blue-50 text-left text-sm font-semibold text-havelock-blue-300 uppercase tracking-wider">Total</th>
                <th className="py-4 px-6 border-b-2 border-havelock-blue-200 bg-havelock-blue-50 text-center text-sm font-semibold text-havelock-blue-300 uppercase tracking-wider">Estado</th>
                <th className="py-4 px-6 border-b-2 border-havelock-blue-200 bg-havelock-blue-50 text-center text-sm font-semibold text-havelock-blue-300 uppercase tracking-wider rounded-tr-lg">Acciones</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="6" className="py-6 text-center text-gray-500">Cargando...</td>
                </tr>
              ) : filteredSales.length > 0 ? (
                filteredSales.map((sale) => (
                  <tr key={sale.id} className="hover:bg-havelock-blue-50 transition-colors duration-200">
                    <td className="py-3 px-6 border-b border-havelock-blue-100 text-sm text-gray-700">#{sale.id}</td>
                    <td className="py-3 px-6 border-b border-havelock-blue-100 text-sm text-gray-700">{new Date(sale.fecha_factura).toLocaleString()}</td>
                    <td className="py-3 px-6 border-b border-havelock-blue-100 text-sm text-gray-700">{sale.usuario_nombre}</td>
                    <td className="py-3 px-6 border-b border-havelock-blue-100 text-sm text-gray-700">${sale.total_usd.toFixed(2)}</td>
                    <td className="py-3 px-6 border-b border-havelock-blue-100 text-center">{getStatusChip(sale.estado)}</td>
                    <td className="py-3 px-6 border-b border-havelock-blue-100 text-center text-sm font-medium">
                      <button onClick={() => openDetailsModal(sale.id)} className="text-indigo-600 hover:text-indigo-900 mr-3" title="Ver Detalles" aria-label="Ver detalles de la venta">
                        <Eye size={20} aria-hidden="true" />
                      </button>
                      <button
                        onClick={() => handlePrintTicket(sale.id)}
                        className={`mr-3 ${sale.ticket_impreso ? 'text-gray-500 hover:text-gray-600' : 'text-green-600 hover:text-green-900'}`}
                        title={sale.ticket_impreso ? 'Ticket ya impreso (requiere permiso de reimpresión)' : 'Imprimir Ticket'}
                      >
                        <Printer size={20} />
                      </button>
                      {hasPermission('sales:void') && sale.estado === 'Completada' && (
                        <button onClick={() => handleVoidSale(sale.id)} className="text-red-600 hover:text-red-900" title="Anular Venta" aria-label="Anular venta">
                          <XCircle size={20} aria-hidden="true" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="6" className="py-6 text-center text-gray-500">Aún no se han agregado ventas.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <SaleDetailsModal
        isOpen={isDetailsModalOpen}
        onClose={closeDetailsModal}
        saleId={selectedSaleId}
        onVoidSuccess={fetchSales}
      />

      <SuccessModal
        isOpen={isSuccessModalOpen}
        onClose={() => setIsSuccessModalOpen(false)}
        message={successMessage}
      />

      <ErrorModal
        isOpen={isErrorModalOpen}
        onClose={() => setIsErrorModalOpen(false)}
        message={errorMessage}
      />

      <VoidSaleModal
        isOpen={Boolean(saleToVoid)}
        onClose={() => setSaleToVoid(null)}
        onConfirm={confirmVoidSale}
        sale={saleToVoid}
        isVoiding={isVoiding}
      />
    </div>
  );
}

export default SalesList;