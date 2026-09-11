import React, { useEffect, useRef, useCallback, useId } from 'react';
import { X } from 'lucide-react';

/** Elementos que pueden recibir el foco dentro del diálogo. */
const FOCUSABLES = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Diálogo base de la aplicación.
 *
 * Antes era una caja pintada: sin Escape, sin trampa de foco, sin `role`. Un
 * cajero que escaneaba mal un código tenía que soltar la pistola y buscar el
 * ratón para cerrar el aviso, cada vez. Y quien navega con teclado o lector de
 * pantalla seguía tabulando por la página de fondo sin enterarse de que había
 * un diálogo abierto encima.
 */
function Modal({ isOpen, onClose, children, title, size = 'md' }) {
  const contenedor = useRef(null);
  const focoPrevio = useRef(null);
  const tituloId = useId();

  const sizeClasses = {
    sm: 'max-w-sm',
    md: 'max-w-md',
    lg: 'max-w-lg',
    xl: 'max-w-xl',
    '2xl': 'max-w-2xl',
    '4xl': 'max-w-4xl',
  };

  /** Escape cierra; Tab circula dentro del diálogo en vez de escaparse detrás. */
  const alPulsarTecla = useCallback((evento) => {
    if (evento.key === 'Escape') {
      evento.stopPropagation();
      onClose();
      return;
    }

    if (evento.key !== 'Tab' || !contenedor.current) return;

    const elementos = Array.from(contenedor.current.querySelectorAll(FOCUSABLES))
      .filter((el) => el.offsetParent !== null);
    if (elementos.length === 0) {
      evento.preventDefault();
      return;
    }

    const primero = elementos[0];
    const ultimo = elementos[elementos.length - 1];

    if (evento.shiftKey && document.activeElement === primero) {
      evento.preventDefault();
      ultimo.focus();
    } else if (!evento.shiftKey && document.activeElement === ultimo) {
      evento.preventDefault();
      primero.focus();
    }
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return undefined;

    // Se recuerda quién tenía el foco para devolvérselo al cerrar: en Ventas
    // eso significa que el lector de códigos vuelve a estar listo solo.
    focoPrevio.current = document.activeElement;

    const primero = contenedor.current?.querySelector(FOCUSABLES);
    if (primero) primero.focus();
    else contenedor.current?.focus();

    // El fondo no debe desplazarse mientras hay un diálogo encima.
    const overflowPrevio = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    document.addEventListener('keydown', alPulsarTecla, true);

    return () => {
      document.removeEventListener('keydown', alPulsarTecla, true);
      document.body.style.overflow = overflowPrevio;
      if (focoPrevio.current && typeof focoPrevio.current.focus === 'function') {
        focoPrevio.current.focus();
      }
    };
  }, [isOpen, alPulsarTecla]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black bg-opacity-60 z-50 flex justify-center items-center p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={contenedor}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? tituloId : undefined}
        aria-label={title ? undefined : 'Diálogo'}
        tabIndex={-1}
        className={`bg-white rounded-2xl shadow-2xl w-full ${sizeClasses[size]} flex flex-col max-h-[90vh] focus:outline-none`}
      >
        {/* La cabecera se mantiene siempre aunque no haya título: es donde vive
            el botón de cerrar, y varios modales no tienen otra salida. */}
        <div className={`flex items-center p-4 ${title ? 'justify-between border-b border-gray-200' : 'justify-end pb-0'}`}>
          {title && <h3 id={tituloId} className="text-xl font-bold text-gray-900">{title}</h3>}
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="text-gray-500 bg-transparent hover:bg-gray-200 hover:text-gray-900 rounded-lg p-1.5 inline-flex items-center"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <div className="overflow-y-auto p-4 sm:p-6">
          {children}
        </div>
      </div>
    </div>
  );
}

export default Modal;
