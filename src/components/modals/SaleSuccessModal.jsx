import React from 'react';
import { CheckCircle, Printer, ArrowRight } from 'lucide-react';
import Modal from './Modal';
import { formatUsd, formatBs, formatTasa, usdABs } from '../../utils/formatters';

/**
 * Confirmación de venta.
 *
 * El dato dominante es el monto en BOLÍVARES, porque es el que el cajero va a
 * pronunciar y cobrar. Antes este modal solo mostraba el total en dólares: en
 * el instante del cobro, con el cliente delante, la aplicación le quitaba al
 * cajero la única cifra que necesitaba y le dejaba una que no iba a usar.
 */
function SaleSuccessModal({ isOpen, onClose, saleData, onPrintTicket }) {
    if (!saleData) return null;

    const handlePrint = () => {
        if (onPrintTicket) {
            onPrintTicket(saleData.saleId);
        }
    };

    const totalBs = usdABs(saleData.total, saleData.tasa_aplicada);
    const tasa = formatTasa(saleData.tasa_aplicada);

    return (
        <Modal isOpen={isOpen} onClose={onClose}>
            <div className="p-8 text-center">
                <div className="flex justify-center mb-5">
                    <div className="rounded-full bg-green-100 p-3">
                        <CheckCircle size={40} className="text-green-700" />
                    </div>
                </div>

                <h2 className="text-2xl font-bold text-gray-900">
                    Venta registrada
                </h2>
                <p className="text-gray-600 mt-1">
                    Factura <span className="font-semibold text-gray-800">#{saleData.saleId}</span>
                </p>

                {/* Cobrar: el bloque existe para responder "¿cuánto le digo al cliente?" */}
                <div className="bg-havelock-blue-50 rounded-xl px-5 py-6 mt-6 text-left">
                    <p className="text-sm font-semibold uppercase tracking-wide text-havelock-blue-300">
                        Cobrar
                    </p>
                    {totalBs !== null ? (
                        <>
                            <p className="text-4xl font-bold text-gray-900 tabular-nums leading-tight mt-1">
                                {formatBs(totalBs)}
                            </p>
                            <p className="text-base text-gray-600 tabular-nums mt-2">
                                {formatUsd(saleData.total)}
                                {tasa && <span className="text-gray-500"> · {tasa}</span>}
                            </p>
                        </>
                    ) : (
                        <p className="text-4xl font-bold text-gray-900 tabular-nums leading-tight mt-1">
                            {formatUsd(saleData.total)}
                        </p>
                    )}
                </div>

                {/* Action Buttons */}
                <div className="flex flex-col sm:flex-row gap-3 mt-6">
                    <button
                        onClick={handlePrint}
                        className="flex-1 flex items-center justify-center gap-2 bg-havelock-blue-300 text-white px-6 py-3 rounded-full hover:bg-havelock-blue-400 transition-all duration-300 font-semibold shadow-md hover:shadow-lg"
                    >
                        <Printer size={20} />
                        Imprimir Ticket
                    </button>
                    <button
                        onClick={onClose}
                        className="flex-1 flex items-center justify-center gap-2 bg-gray-200 text-gray-800 px-6 py-3 rounded-full hover:bg-gray-300 transition-all duration-300 font-semibold"
                    >
                        Continuar
                        <ArrowRight size={20} />
                    </button>
                </div>

                {/* Additional Info */}
                <p className="text-xs text-gray-500 mt-6">
                    Puedes imprimir el ticket ahora o más tarde desde el listado de ventas
                </p>
            </div>
        </Modal>
    );
}

export default SaleSuccessModal;
