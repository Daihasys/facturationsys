import React, { useState, useContext } from 'react';
import { ChevronDown } from 'lucide-react';
import { SidebarContext } from './Sidebar';
import { useAuth } from '../../context/AuthContext';

export function SidebarDropdown({ icon, text, children, active, requiredPermissions }) {
  const { expanded } = useContext(SidebarContext);
  const [isOpen, setIsOpen] = useState(active);
  const { hasPermission } = useAuth();

  if (requiredPermissions && requiredPermissions.length > 0) {
    const hasAccess = requiredPermissions.some(permission => hasPermission(permission));
    if (!hasAccess) {
      return null;
    }
  }

  // Mismo caso que en SidebarItem: el tooltip sobresalía por el borde derecho de
  // una lista con `overflow-y-auto`, lo que en CSS vuelve `auto` también el eje
  // horizontal y hacía aparecer una barra de desplazamiento al colapsar el menú.
  // Con posición fija sale del contenedor de scroll.
  const [posicion, setPosicion] = useState(null);

  const mostrarTooltip = (evento) => {
    if (expanded) return;
    const r = evento.currentTarget.getBoundingClientRect();
    setPosicion({ top: r.top + r.height / 2, left: r.right + 12 });
  };

  return (
    <li className="relative">
      <div
        onClick={() => setIsOpen(!isOpen)}
        onMouseEnter={mostrarTooltip}
        onMouseLeave={() => setPosicion(null)}
        className={`
          relative flex items-center py-2 my-1
          font-medium rounded-lg cursor-pointer
          transition-all duration-200 ease-in-out group
          ${active ? "bg-havelock-blue-500 text-white shadow-md" : "hover:bg-havelock-blue-300 text-havelock-blue-50 hover:text-white active:scale-95"}
          ${expanded ? "px-3" : "justify-center"}
        `}
      >
        {icon}
        <span className={`overflow-hidden transition-all ${expanded ? "w-48 ml-3" : "w-0"}`}>
          {text}
        </span>
        {!expanded && <span className="sr-only">{text}</span>}
        {expanded && (
          <ChevronDown
            size={20}
            className={`transition-transform ${isOpen ? "rotate-180" : ""}`}
            aria-hidden="true"
          />
        )}
      </div>

      {isOpen && expanded && (
        <ul className="pl-7 pr-3 pb-2">
          {children}
        </ul>
      )}

      {!expanded && posicion && (
        <div
          role="tooltip"
          style={{ top: posicion.top, left: posicion.left }}
          className="fixed -translate-y-1/2 rounded-md px-2 py-1 bg-havelock-blue-500 text-white text-sm whitespace-nowrap shadow-lg z-50 pointer-events-none"
        >
          {text}
        </div>
      )}
    </li>
  );
}
