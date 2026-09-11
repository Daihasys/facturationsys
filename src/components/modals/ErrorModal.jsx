import React from 'react';
import Modal from './Modal';
import { AlertCircle } from 'lucide-react';

/**
 * Aviso de error.
 *
 * Antes se cerraba solo a los tres segundos. El mensaje de stock que redacta el
 * servidor nombra el producto y las existencias exactas, y desaparecía antes de
 * poder leerlo, sin forma de recuperarlo. Un error se cierra cuando el usuario
 * lo ha leído, no cuando vence un temporizador.
 *
 * El tono también baja: escanear un código que no existe es rutina de mostrador,
 * no una falta. El icono de 64px y el "¡Error!" convertían un aviso en reprimenda.
 */
function ErrorModal({ isOpen, onClose, message, title = 'No se pudo completar' }) {
  if (!isOpen) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose}>
      <div className="flex flex-col items-center text-center">
        <div className="rounded-full bg-red-50 p-3 mb-4">
          <AlertCircle className="text-red-700" size={32} aria-hidden="true" />
        </div>
        <h2 className="text-xl font-bold mb-2 text-gray-900">{title}</h2>
        {/* `whitespace-pre-line`: el servidor separa con saltos de línea cuando
            faltan varios productos, y sin esto salían todos pegados. */}
        <p className="text-gray-700 mb-6 whitespace-pre-line">{message}</p>
        <button
          onClick={onClose}
          className="bg-havelock-blue-300 text-white px-6 py-2 rounded-full hover:bg-havelock-blue-400 transition-colors font-semibold"
        >
          Entendido
        </button>
      </div>
    </Modal>
  );
}

export default ErrorModal;
