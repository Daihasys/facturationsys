import { MoreVertical, ChevronLast, ChevronFirst, LogOut, Settings, MessageSquareWarning } from "lucide-react"
import React, { useContext, createContext, useState, useEffect, useRef } from "react"
import { NavLink } from "react-router-dom"
import boxIcon from '../../assets/box-light.svg'
import userIcon from '../../assets/user-light.svg'
import { useAuth } from '../../context/AuthContext';
import ErrorReportModal from '../modals/ErrorReportModal';
import SuccessModal from '../modals/SuccessModal';


// Contexto compartido para saber si la barra lateral está expandida
export const SidebarContext = createContext()

export default function Sidebar({ children }) {
  // Estado local para controlar si la barra lateral está abierta o colapsada
  const [expanded, setExpanded] = useState(true)
  const { user, logout } = useAuth(); // Destructure logout
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [isErrorReportModalOpen, setIsErrorReportModalOpen] = useState(false);
  const [isSuccessModalOpen, setIsSuccessModalOpen] = useState(false);
  const [successMessage, setSuccessMessage] = useState('');
  const dropdownRef = useRef(null);

  const toggleDropdown = () => {
    setIsDropdownOpen(!isDropdownOpen);
  };

  const openErrorReportModal = () => {
    setIsDropdownOpen(false);
    setIsErrorReportModalOpen(true);
  };

  const handleErrorReportSuccess = (message) => {
    setSuccessMessage(message);
    setIsSuccessModalOpen(true);
  };

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, []);

  return (
    <>
      {/*
        Solo la barra anima su ancho, y solo esa propiedad.
        Antes eran doce animaciones de `width` simultáneas (la barra, el logo,
        las nueve etiquetas y el pie) todas con `transition-all`: `width` obliga
        a recalcular la maquetación en cada fotograma, así que el colapso
        recalculaba doce subárboles sesenta veces por segundo. Lo de dentro
        cambia de golpe y el movimiento lo lleva la barra.
      */}
      <aside
        className={`h-screen sticky top-0 z-10 shrink-0 transition-[width] duration-200 ease-out ${expanded ? "w-64" : "w-20"}`}
      >
        <nav className={`h-full flex flex-col bg-havelock-blue-400 shadow-[4px_0px_5px_0px_rgba(0,_0,_0,_0.1)] text-white transition-[border-radius] duration-200 ease-out ${expanded ? "rounded-r-[35px]" : "rounded-r-2xl"}`}>
          {/* Marca y control de colapso comparten fila: el botón estaba solo en
              una fila propia alineado a la derecha, y sin nada que lo anclara
              flotaba como una acción principal cuando es un control de chrome. */}
          <div className={`flex items-center gap-2 px-3 pt-3 pb-1 ${expanded ? "justify-between" : "justify-center"}`}>
            {expanded && (
              <img src={boxIcon} alt="" className="w-12 h-12 shrink-0" />
            )}
            <button
              onClick={() => setExpanded((curr) => !curr)}
              className="p-2 rounded-lg text-white hover:bg-havelock-blue-300 active:scale-95 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-havelock-blue-100"
              title={expanded ? "Colapsar menú" : "Expandir menú"}
              aria-label={expanded ? "Colapsar menú" : "Expandir menú"}
              aria-expanded={expanded}
            >
              {expanded
                ? <ChevronFirst size={20} aria-hidden="true" />
                : <ChevronLast size={20} aria-hidden="true" />}
            </button>
          </div>

          {!expanded && (
            <div className="flex justify-center pb-2">
              <img src={boxIcon} alt="" className="w-10 h-10" />
            </div>
          )}

          {/* Proveedor del contexto que comparte el estado `expanded` con los elementos hijos */}
          <SidebarContext.Provider value={{ expanded }}>
            <ul className="flex-1 px-3 overflow-y-auto">{children}</ul>
          </SidebarContext.Provider>

          {/* El pie entero es el disparador del menú de cuenta.
              Antes el botón de opciones vivía dentro del bloque que pasa a `w-0`
              al colapsar, así que con la barra cerrada no había forma de llegar
              a Configuraciones ni a Cerrar Sesión: quedaban inalcanzables. */}
          <div className="border-t border-havelock-blue-300 p-3 relative" ref={dropdownRef}>
            <button
              onClick={toggleDropdown}
              aria-haspopup="menu"
              aria-expanded={isDropdownOpen}
              aria-label={`Cuenta de ${user?.name || 'invitado'}. Abrir menú`}
              className={`w-full flex items-center rounded-lg p-1 hover:bg-havelock-blue-300 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-havelock-blue-100 ${expanded ? "" : "justify-center"}`}
              title={`${user?.name || 'Invitado'}${user?.role ? ` · ${user.role}` : ''} · Más opciones`}
            >
              <img src={userIcon} alt="" className="w-10 h-10 rounded-md shrink-0" />
              {/* `min-w-0` + `truncate`: sin el primero, flexbox no deja encoger
                  el bloque de texto por debajo de su contenido; sin el segundo,
                  `overflow-hidden` corta el nombre a media letra en vez de
                  rematarlo con puntos suspensivos. Los dos hacen falta. */}
              <span className={`overflow-hidden flex items-center gap-2 ${expanded ? "w-48 ml-3" : "w-0"}`}>
                <span className="leading-4 text-left min-w-0 flex-1">
                  <span className="block font-semibold text-white truncate">{user?.name || "Guest"}</span>
                  <span className="block text-xs text-havelock-blue-100 truncate">{user?.role || "No Role"}</span>
                </span>
                <MoreVertical size={20} aria-hidden="true" className="text-havelock-blue-100 shrink-0" />
              </span>
            </button>
            {isDropdownOpen && (
              <div className="absolute bottom-full mb-2 w-48 bg-white rounded-md shadow-lg z-20 text-gray-800">
                <ul className="py-1">
                  <li>
                    <NavLink
                      to="/settings"
                      className="flex items-center px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                      onClick={() => setIsDropdownOpen(false)}
                    >
                      <Settings size={16} className="mr-2" />
                      Configuraciones
                    </NavLink>
                  </li>
                  <li>
                    <button
                      onClick={openErrorReportModal}
                      className="flex items-center w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                    >
                      <MessageSquareWarning size={16} className="mr-2" />
                      Reportar Error
                    </button>
                  </li>
                  <li className="border-t border-gray-100">
                    <button
                      onClick={() => {
                        logout();
                        setIsDropdownOpen(false);
                      }}
                      className="flex items-center w-full text-left px-4 py-2 text-sm text-gray-700 hover:bg-gray-100"
                    >
                      <LogOut size={16} className="mr-2" />
                      Cerrar Sesión
                    </button>
                  </li>
                </ul>
              </div>
            )}
          </div>
        </nav>
      </aside>

      {/* Error Report Modal */}
      <ErrorReportModal
        isOpen={isErrorReportModalOpen}
        onClose={() => setIsErrorReportModalOpen(false)}
        userId={user?.userId}
        onSuccess={handleErrorReportSuccess}
      />

      {/* Success Modal */}
      <SuccessModal
        isOpen={isSuccessModalOpen}
        onClose={() => setIsSuccessModalOpen(false)}
        message={successMessage}
      />
    </>
  )
}

export function SidebarItem({ icon, text, active, alert, onClick, to, requiredPermission }) {
  // Consumimos el contexto para saber si debemos mostrar texto o solo íconos
  const { expanded } = useContext(SidebarContext)
  const { hasPermission } = useAuth(); // Use the useAuth hook

  // Posición del tooltip en coordenadas de ventana.
  //
  // El tooltip estaba en `absolute left-full ml-6`, es decir sobresaliendo por el
  // borde derecho de la barra. Como la lista que lo contiene tiene
  // `overflow-y-auto`, y en CSS un eje no visible convierte el otro en `auto`,
  // eso generaba una barra de desplazamiento horizontal al colapsar el menú, y
  // de paso recortaba el propio tooltip. Con `fixed` sale del contenedor de
  // scroll: ni empuja el ancho ni se recorta.
  const [posicion, setPosicion] = useState(null);

  if (requiredPermission && !hasPermission(requiredPermission)) {
    return null;
  }

  const mostrarTooltip = (evento) => {
    if (expanded) return;
    const r = evento.currentTarget.getBoundingClientRect();
    setPosicion({ top: r.top + r.height / 2, left: r.right + 12 });
  };

  return (
    <li className="relative">
      <NavLink
        to={to}
        onClick={onClick}
        onMouseEnter={mostrarTooltip}
        onMouseLeave={() => setPosicion(null)}
        onFocus={mostrarTooltip}
        onBlur={() => setPosicion(null)}
        className={`
          relative flex items-center py-2 my-1
          font-medium rounded-lg cursor-pointer
          transition-colors duration-150 group
          ${active
            ? "bg-havelock-blue-500 text-white shadow-md"
            : "hover:bg-havelock-blue-300 text-havelock-blue-50 hover:text-white active:scale-95"
          }
          ${expanded ? "px-3" : "justify-center"}
      `}
      >
        {/* Icono principal de la opción del menú */}
        {icon}
        {/* Sin transición de ancho: nueve de estas animándose a la vez eran la
            causa de que el colapso se sintiera pesado. */}
        <span
          className={`overflow-hidden truncate ${expanded ? "w-52 ml-3" : "w-0"
            }`}
        >
          {/* Texto de la opción, se oculta cuando la barra está colapsada */}
          {text}
        </span>
        {alert && (
          <div
            className={`absolute right-2 w-2 h-2 rounded bg-red-400 ${expanded ? "" : "top-2"
              }`}
          />
        )}

        {/* Con la barra colapsada el icono queda sin etiqueta visible, así que el
            nombre viaja en el título accesible además del tooltip. */}
        {!expanded && <span className="sr-only">{text}</span>}
      </NavLink>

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
  )
}
