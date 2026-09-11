import React, { useState, useEffect } from 'react';
import api from '../../utils/apiClient';
import Modal from './Modal';
import { Loader, AlertTriangle, Printer, XCircle } from 'lucide-react';
import { printThermalTicket } from '../../utils/printThermalTicket';
import { useAuth } from '../../context/AuthContext';
import ErrorModal from './ErrorModal';
import VoidSaleModal from './VoidSaleModal';
import { formatUsd, formatBs, formatTasa, usdABs } from '../../utils/formatters';

function SaleDetailsModal({ isOpen, onClose, saleId, onVoidSuccess }) {
  const [saleDetails, setSaleDetails] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [isErrorModalOpen, setIsErrorModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [confirmandoAnulacion, setConfirmandoAnulacion] = useState(false);
  const [anulando, setAnulando] = useState(false);
  const [avisoExito, setAvisoExito] = useState(null);

  const { hasPermission } = useAuth();

  const fetchSaleDetails = async () => {
    setLoading(true);
    setError(null);
    try {
      // Fetch details + metadata en paralelo (ya no trae TODAS las ventas)
      const [detailsData, saleInfo] = await Promise.all([
        api.get(`/api/sales/${saleId}`),
        api.get(`/api/sales/${saleId}/metadata`).catch(() => ({})),
      ]);

      setSaleDetails({
        products: detailsData,
        saleInfo: saleInfo || {}
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && saleId) {
      fetchSaleDetails();
    }
  }, [isOpen, saleId]);

  const handlePrintTicket = async () => {
    try {
      // VALIDAR PRIMERO usando datos ya cargados
      if (saleDetails?.saleInfo?.ticket_impreso && !hasPermission('sales:reprint')) {
        setErrorMessage('Este ticket ya fue impreso.\n\nSolo usuarios con permiso de reimpresión pueden volver a imprimirlo.');
        setIsErrorModalOpen(true);
        return;
      }

      const ticketData = await api.get(`/api/sales/${saleId}/ticket`);

      // Imprimir ticket
      await printThermalTicket(ticketData);

      // Marcar como impreso si es la primera vez
      if (!ticketData.ticket_impreso) {
        await api.post(`/api/sales/${saleId}/mark-printed`, {});

        // Refrescar detalles para actualizar estado
        fetchSaleDetails();
      }

    } catch (error) {
      console.error('Error printing ticket:', error);
      setErrorMessage(`Error al imprimir el ticket: ${error.message}`);
      setIsErrorModalOpen(true);
    }
  };

  // Igual que en el listado: modal propio con los datos de la factura delante,
  // en lugar de window.confirm() y alert() para una acción contable.
  const handleVoidSale = () => {
    setConfirmandoAnulacion(true);
  };

  const confirmVoidSale = async () => {
    setAnulando(true);
    try {
      const result = await api.put(`/api/sales/${saleId}/void`, {});
      setConfirmandoAnulacion(false);
      setAvisoExito(result.message || 'Venta anulada exitosamente.');

      fetchSaleDetails();
      if (onVoidSuccess) {
        onVoidSuccess();
      }
    } catch (error) {
      console.error('Error voiding sale:', error);
      setConfirmandoAnulacion(false);
      setErrorMessage(error.message || 'No se pudo anular la venta.');
      setIsErrorModalOpen(true);
    } finally {
      setAnulando(false);
    }
  };

  const getStatusBadge = (status) => {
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

  // Suma de las líneas: sirve de respaldo para facturas anteriores a la
  // migración que aún no tienen el desglose guardado.
  const sumaDeLineas = () => {
    if (!saleDetails?.products) return 0;
    return saleDetails.products.reduce((sum, item) => sum + item.subtotal_usd, 0);
  };

  const info = saleDetails?.saleInfo || {};
  const baseImponible = Number.isFinite(Number(info.base_imponible))
    ? Number(info.base_imponible)
    : sumaDeLineas();
  const montoIva = Number.isFinite(Number(info.monto_iva)) ? Number(info.monto_iva) : 0;
  const totalUsd = Number.isFinite(Number(info.total_usd))
    ? Number(info.total_usd)
    : baseImponible + montoIva;
  const alicuota = Number.isFinite(Number(info.alicuota_iva)) ? Number(info.alicuota_iva) : null;
  const totalBs = usdABs(totalUsd, info.tasa_aplicada);

  return (
    <Modal isOpen={isOpen} onClose={onClose}>
      <div className="p-6 max-w-4xl">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start mb-6">
          <div>
            <h2 className="text-2xl font-bold text-gray-800">Detalles de la Venta</h2>
            <p className="text-gray-500 text-sm mt-1">Factura #{saleId}</p>
          </div>
          {saleDetails?.saleInfo && (
            <div className="mt-3 sm:mt-0">
              {getStatusBadge(saleDetails.saleInfo.estado)}
            </div>
          )}
        </div>

        {/* Sale Info */}
        {saleDetails?.saleInfo && (
          <div className="bg-havelock-blue-50 rounded-lg p-4 mb-6 grid grid-cols-2 gap-4">
            <div>
              <p className="text-xs text-gray-500">Fecha</p>
              <p className="text-sm font-semibold text-gray-800">
                {new Date(saleDetails.saleInfo.fecha_factura).toLocaleString()}
              </p>
            </div>
            <div>
              <p className="text-xs text-gray-500">Usuario</p>
              <p className="text-sm font-semibold text-gray-800">{saleDetails.saleInfo.usuario_nombre}</p>
            </div>
          </div>
        )}

        {/* Confirmación de la anulación, en la propia pantalla. Antes era un
            alert() nativo que el usuario tenía que descartar aparte. */}
        {avisoExito && (
          <div role="status" className="mb-6 rounded-lg bg-green-50 border border-green-200 px-4 py-3 text-green-900">
            {avisoExito}
          </div>
        )}

        {/* Loading State */}
        {loading && (
          <div className="flex justify-center items-center p-8" role="status">
            <Loader className="animate-spin text-havelock-blue-300" size={32} aria-hidden="true" />
            <span className="sr-only">Cargando detalles de la venta…</span>
          </div>
        )}

        {/* Error State */}
        {error && (
          <div className="flex flex-col items-center text-red-600 p-8">
            <AlertTriangle className="mb-2" size={32} />
            <p>{error}</p>
          </div>
        )}

        {/* Products Table */}
        {!loading && !error && saleDetails && (
          <>
            <div className="overflow-x-auto mb-6">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Producto
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Código
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Cantidad
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Precio Unit.
                    </th>
                    <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Subtotal
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {saleDetails.products.map((item, index) => (
                    <tr key={index} className="hover:bg-gray-50">
                      <td className="px-4 py-3 text-sm text-gray-800">{item.producto_nombre}</td>
                      <td className="px-4 py-3 text-sm text-gray-500">{item.producto_barcode || 'N/A'}</td>
                      <td className="px-4 py-3 text-sm text-gray-500 text-right">{item.cantidad}</td>
                      <td className="px-4 py-3 text-sm text-gray-500 text-right">
                        ${item.precio_unitario_usd.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-800 font-medium text-right">
                        ${item.subtotal_usd.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Totales. Se leen del desglose guardado en la factura, no se
                recalculan: el IVA estaba codificado a 0.16 en este archivo, y
                una factura antigua con otra alícuota habría mostrado cifras que
                no coincidían con lo que realmente se cobró. */}
            <div className="bg-gray-50 rounded-lg p-4 mb-6">
              <div className="flex justify-between items-center mb-2">
                <span className="text-sm text-gray-600">Base imponible</span>
                <span className="text-sm font-medium text-gray-800 tabular-nums">
                  {formatUsd(baseImponible)}
                </span>
              </div>
              {montoIva > 0 && (
                <div className="flex justify-between items-center mb-2">
                  <span className="text-sm text-gray-600">
                    IVA{alicuota ? ` (${(alicuota * 100).toFixed(0)}%)` : ''}
                  </span>
                  <span className="text-sm font-medium text-gray-800 tabular-nums">
                    {formatUsd(montoIva)}
                  </span>
                </div>
              )}
              <div className="flex justify-between items-baseline pt-2 border-t border-gray-200 mt-2">
                <span className="text-lg font-bold text-gray-900">Total</span>
                <span className="text-right">
                  <span className="block text-xl font-bold text-gray-900 tabular-nums">
                    {totalBs !== null ? formatBs(totalBs) : formatUsd(totalUsd)}
                  </span>
                  {totalBs !== null && (
                    <span className="block text-sm text-gray-600 tabular-nums">
                      {formatUsd(totalUsd)} · {formatTasa(saleDetails.saleInfo?.tasa_aplicada)}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </>
        )}

        {/* Action Buttons */}
        <div className="flex flex-col sm:flex-row gap-3 justify-end pt-4 border-t border-gray-200">
          <button
            onClick={handlePrintTicket}
            className="flex items-center justify-center gap-2 bg-green-500 text-white px-5 py-2.5 rounded-lg hover:bg-green-600 transition-colors font-medium"
            disabled={loading}
          >
            <Printer size={18} />
            Imprimir Ticket
          </button>

          {saleDetails?.saleInfo?.estado === 'Completada' && (
            <button
              onClick={handleVoidSale}
              className="flex items-center justify-center gap-2 bg-red-500 text-white px-5 py-2.5 rounded-lg hover:bg-red-600 transition-colors font-medium"
              disabled={loading}
            >
              <XCircle size={18} />
              Anular Venta
            </button>
          )}

          <button
            onClick={onClose}
            className="bg-gray-200 text-gray-800 px-5 py-2.5 rounded-lg hover:bg-gray-300 transition-colors font-medium"
          >
            Cerrar
          </button>
        </div>
      </div>

      <ErrorModal
        isOpen={isErrorModalOpen}
        onClose={() => setIsErrorModalOpen(false)}
        message={errorMessage}
      />

      <VoidSaleModal
        isOpen={confirmandoAnulacion}
        onClose={() => setConfirmandoAnulacion(false)}
        onConfirm={confirmVoidSale}
        sale={{ id: saleId, ...info }}
        isVoiding={anulando}
      />
    </Modal>
  );
}

export default SaleDetailsModal;
