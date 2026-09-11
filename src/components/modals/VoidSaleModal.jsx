import React from 'react';
import Modal from './Modal';
import { AlertTriangle, Undo2 } from 'lucide-react';
import { formatUsd, formatBs, usdABs } from '../../utils/formatters';

/**
 * Confirmación de anulación de venta.
 *
 * Anular es la acción con más consecuencias contables del producto y hasta
 * ahora se confirmaba con `window.confirm()`: sin número de factura, sin monto,
 * sin decir qué pasa con el inventario. Borrar un producto —mucho menos
 * grave— tenía en cambio su propio modal con advertencia.
 *
 * Aquí se muestra exactamente qué se va a anular y qué efecto tiene.
 */
function VoidSaleModal({ isOpen, onClose, onConfirm, sale, isVoiding = false }) {
  if (!isOpen || !sale) return null;

  const totalBs = usdABs(sale.total_usd, sale.tasa_aplicada);

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Anular venta">
      <div className="flex items-start gap-3 mb-4">
        <div className="rounded-full bg-red-50 p-2 flex-shrink-0">
          <AlertTriangle className="text-red-700" size={24} aria-hidden="true" />
        </div>
        <div>
          <p className="text-gray-800 font-semibold">Esta acción no se puede deshacer.</p>
          <p className="text-gray-700 mt-1">
            La factura quedará marcada como anulada y la mercancía volverá al inventario.
          </p>
        </div>
      </div>

      {/* Qué se está anulando, con los datos delante. */}
      <div className="bg-gray-50 rounded-xl p-4 border border-gray-200">
        <div className="flex justify-between items-baseline">
          <span className="text-gray-600">Factura</span>
          <span className="font-semibold text-gray-900 tabular-nums">#{sale.id}</span>
        </div>
        {sale.fecha_factura && (
          <div className="flex justify-between items-baseline mt-2">
            <span className="text-gray-600">Fecha</span>
            <span className="text-gray-800 tabular-nums">
              {new Date(sale.fecha_factura).toLocaleString('es-VE')}
            </span>
          </div>
        )}
        {sale.usuario_nombre && (
          <div className="flex justify-between items-baseline mt-2">
            <span className="text-gray-600">Vendió</span>
            <span className="text-gray-800">{sale.usuario_nombre}</span>
          </div>
        )}
        <div className="flex justify-between items-baseline mt-3 pt-3 border-t border-gray-200">
          <span className="text-gray-600">Monto</span>
          <span className="text-right">
            <span className="block text-lg font-bold text-gray-900 tabular-nums">
              {totalBs !== null ? formatBs(totalBs) : formatUsd(sale.total_usd)}
            </span>
            {totalBs !== null && (
              <span className="block text-sm text-gray-600 tabular-nums">{formatUsd(sale.total_usd)}</span>
            )}
          </span>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 mt-6">
        <button
          onClick={onClose}
          disabled={isVoiding}
          className="flex-1 bg-gray-200 text-gray-800 px-6 py-3 rounded-full hover:bg-gray-300 transition-colors font-semibold disabled:opacity-50"
        >
          Conservar la venta
        </button>
        <button
          onClick={onConfirm}
          disabled={isVoiding}
          className="flex-1 flex items-center justify-center gap-2 bg-red-700 text-white px-6 py-3 rounded-full hover:bg-red-800 transition-colors font-semibold disabled:opacity-60 disabled:cursor-not-allowed"
        >
          <Undo2 size={18} aria-hidden="true" />
          {isVoiding ? 'Anulando…' : `Anular factura #${sale.id}`}
        </button>
      </div>
    </Modal>
  );
}

export default VoidSaleModal;
