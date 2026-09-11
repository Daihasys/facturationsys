import React, { useState, useEffect, useMemo } from 'react';
import { Search, Trash2, ShoppingCart, Plus, Minus, Package } from 'lucide-react';
import api from '../../utils/apiClient';
import { Link } from 'react-router-dom';
import { useDebounce } from '../../hooks/useDebounce';
import SaleSuccessModal from '../modals/SaleSuccessModal';
import ErrorModal from '../modals/ErrorModal';
import { printThermalTicket } from '../../utils/printThermalTicket';
import { formatUsd, formatBs, formatTasa, usdABs } from '../../utils/formatters';
import { useAuth } from '../../context/AuthContext';
import DollarDisplay from '../dashboard/cards/DollarDisplay';

function Sales() {
  const { user } = useAuth();
  const [products, setProducts] = useState([]);
  const [cart, setCart] = useState([]);
  const [exchangeRate, setExchangeRate] = useState(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [scannedBarcode, setScannedBarcode] = useState('');
  const barcodeInputRef = React.useRef(null);
  const [isSuccessModalOpen, setIsSuccessModalOpen] = useState(false);
  const [saleData, setSaleData] = useState(null);
  const [isErrorModalOpen, setIsErrorModalOpen] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [isEmptyCartModalOpen, setIsEmptyCartModalOpen] = useState(false);
  const [alicuotaIva, setAlicuotaIva] = useState(0);

  const fetchProducts = async () => {
    try {
      const data = await api.get('/api/products/with-offers');
      setProducts(data);
    } catch (error) {
      console.error("Error al obtener los productos:", error);
    }
  };

  // Alicuota y tasa salen del backend: son exactamente las que se aplicaran al
  // facturar. Tomarlas de la API externa haria que la vista previa y el ticket
  // no coincidieran.
  const fetchParametrosVenta = async () => {
    try {
      const data = await api.get('/api/settings/tax');
      setAlicuotaIva(Number(data.alicuota_iva) || 0);
      setExchangeRate(data.tasa ? Number(data.tasa) : null);
    } catch (error) {
      console.error('Error al obtener los parametros de venta:', error);
    }
  };

  useEffect(() => {
    fetchProducts();
    fetchParametrosVenta();
    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus();
    }
  }, []);

  useEffect(() => {
    if (barcodeInputRef.current) {
      barcodeInputRef.current.focus();
    }
  }, [cart]);

  const handleBarcodeScan = (e) => {
    if (e.key === 'Enter' && scannedBarcode) {
      e.preventDefault();
      const product = products.find(p => p.barcode === scannedBarcode);
      if (product) {
        incrementQuantity(product);
        setScannedBarcode('');
      } else {
        setErrorMessage(`Producto con código de barras "${scannedBarcode}" no encontrado.`);
        setIsErrorModalOpen(true);
        setScannedBarcode('');
      }
    }
  };

  const handleQuantityChange = (product, quantity) => {
    // El tope de stock se aplica también aquí: el botón de sumar lo respetaba,
    // pero tecleando "999" se lo saltaba y el error llegaba desde el servidor.
    const tope = product.stock || 0;
    const newQuantity = Math.min(tope, Math.max(0, parseInt(quantity, 10) || 0));
    const existingItem = cart.find(item => item.id === product.id);

    if (newQuantity === 0) {
      if (existingItem) {
        setCart(cart.filter(item => item.id !== product.id));
      }
    } else {
      if (existingItem) {
        setCart(cart.map(item =>
          item.id === product.id ? { ...item, quantity: newQuantity } : item
        ));
      } else {
        const effectivePrice = getEffectivePrice(product);
        setCart([...cart, { ...product, price: effectivePrice, quantity: newQuantity }]);
      }
    }
  };

  // Helper to get effective price (offer price if active, otherwise regular price)
  const getEffectivePrice = (product) => {
    if (product.tiene_oferta && product.precio_oferta) {
      return product.precio_oferta;
    }
    return product.precio_venta;
  };

  const incrementQuantity = (product) => {
    const existingItem = cart.find(item => item.id === product.id);
    const currentQty = existingItem ? existingItem.quantity : 0;
    // Don't add if already at or above stock limit
    if (currentQty >= (product.stock || 0)) return;
    const effectivePrice = getEffectivePrice(product);
    if (existingItem) {
      setCart(cart.map(item =>
        item.id === product.id ? { ...item, quantity: item.quantity + 1 } : item
      ));
    } else {
      setCart([...cart, { ...product, price: effectivePrice, quantity: 1 }]);
    }
  };

  const decrementQuantity = (product) => {
    const existingItem = cart.find(item => item.id === product.id);
    if (existingItem) {
      if (existingItem.quantity > 1) {
        setCart(cart.map(item =>
          item.id === product.id ? { ...item, quantity: item.quantity - 1 } : item
        ));
      } else {
        setCart(cart.filter(item => item.id !== product.id));
      }
    }
  };

  const removeFromCart = (productId) => {
    setCart(cart.filter(item => item.id !== productId));
  };

  const handleProcessSale = async () => {
    if (cart.length === 0) {
      setIsEmptyCartModalOpen(true);
      return;
    }

    // Solo se envía qué se lleva y cuánto. El precio, la oferta vigente, el IVA
    // y el total los calcula el servidor contra la base de datos.
    //
    // Antes se enviaba el carrito con los precios, un total ya calculado en el
    // navegador y `userId: 1` codificado a mano: cualquiera podía registrar una
    // venta por el importe que quisiera, y todas quedaban a nombre del
    // administrador aunque hubiera vendido otra persona.
    const saleDataToSubmit = {
      items: cart.map(item => ({ producto_id: item.id, cantidad: item.quantity }))
    };

    try {
      const result = await api.post('/api/sales', saleDataToSubmit);

      // El importe que se muestra y se imprime es el que confirmó el servidor,
      // no el que había calculado esta pantalla.
      setSaleData({
        saleId: result.saleId,
        total: result.total,
        base_imponible: result.base_imponible,
        monto_iva: result.monto_iva,
        tasa_aplicada: result.tasa_aplicada,
        message: result.message
      });
      setIsSuccessModalOpen(true);
      setCart([]);
      // Refresh products to update stock
      fetchProducts();
    } catch (error) {
      // `apiClient` deja el texto legible en `message` y el codigo en `code`.
      // El mensaje de stock ya detalla que producto falta y cuanto hay, asi que
      // se muestra tal cual en lugar de un aviso generico.
      if (error.code === 'SIN_TASA_DE_CAMBIO') {
        // El mensaje ahora nombra el sitio exacto donde resolverlo. Antes decía
        // "actualízala" sin que existiera ninguna pantalla para hacerlo.
        setErrorMessage('No hay tasa de cambio registrada. Pulsa la tasa del dólar arriba a la derecha y regístrala para poder facturar.');
      } else {
        setErrorMessage(error.message || 'Error al procesar la venta');
      }
      setIsErrorModalOpen(true);
    }
  };

  const handlePrintTicket = async (saleId) => {
    try {
      const ticketData = await api.get(`/api/sales/${saleId}/ticket`);
      await printThermalTicket(ticketData);
    } catch (error) {
      console.error('Error printing ticket:', error);
      setErrorMessage(`No se pudo imprimir el ticket: ${error.message}`);
      setIsErrorModalOpen(true);
    }
  };

  const debouncedSearch = useDebounce(searchTerm, 300);

  const filteredProducts = useMemo(() =>
    products.filter(product =>
      product.name.toLowerCase().includes(debouncedSearch.toLowerCase()) ||
      (product.barcode && product.barcode.toLowerCase().includes(debouncedSearch.toLowerCase()))
    ),
    [products, debouncedSearch]
  );

  // Previsualización del importe. La cifra que se registra y se cobra es la que
  // devuelve el servidor: aquí el IVA ya no es la constante 0.16 incrustada en
  // el componente, sino la alícuota configurada en la base.
  const subtotal = cart.reduce((acc, item) => acc + item.price * item.quantity, 0);
  const tax = subtotal * alicuotaIva;
  const total = subtotal + tax;
  const totalBs = usdABs(total, exchangeRate);
  const disponibles = products.filter((p) => (p.stock || 0) > 0).length;

  return (
    <div className="p-6" onClick={() => barcodeInputRef.current && barcodeInputRef.current.focus()}>
      <input
        ref={barcodeInputRef}
        type="text"
        value={scannedBarcode}
        onChange={(e) => setScannedBarcode(e.target.value)}
        onKeyDown={handleBarcodeScan}
        style={{ position: 'absolute', left: '-9999px' }}
      />
      <div className="flex justify-between items-center mb-4">
        <h1 className="text-3xl font-bold text-gray-900">Módulo de Ventas</h1>
        <div className="w-72" onClick={(e) => e.stopPropagation()}>
          <DollarDisplay compact onRateChange={(tasa) => setExchangeRate(tasa)} />
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* Left Column: Product List */}
        <div className="lg:col-span-2 bg-white p-8 rounded-3xl shadow-lg flex flex-col max-h-[calc(100vh-9rem)]">
          <div className="relative mb-4" onClick={(e) => e.stopPropagation()}>
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-havelock-blue-400" />
            <input
              type="text"
              placeholder="Buscar por nombre o código de barras..."
              className="pl-12 pr-4 py-3 border border-havelock-blue-200 rounded-full w-full focus:outline-none focus:ring-2 focus:ring-havelock-blue-400"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
          </div>
          <div className="flex justify-between items-baseline mb-4">
            <h2 className="text-xl font-bold text-gray-900">Productos</h2>
            {products.length > 0 && (
              <span className="text-sm text-gray-600 tabular-nums">
                {disponibles} de {products.length} con existencias
              </span>
            )}
          </div>

          {/* El sistema sabe que no se puede vender nada; decirlo es lo mínimo.
              Antes el encabezado decía "Productos Disponibles" sobre un catálogo
              entero agotado, y el cajero lo descubría pulsando + sin resultado. */}
          {products.length > 0 && disponibles === 0 && (
            <div role="status" className="mb-4 rounded-xl bg-amber-50 border border-amber-200 px-4 py-3">
              <p className="font-semibold text-amber-900">Ningún producto tiene existencias.</p>
              <p className="text-amber-800 mt-0.5">
                Carga stock desde{' '}
                <Link to="/products" className="font-semibold underline hover:no-underline">
                  Productos
                </Link>{' '}
                para poder facturar.
              </p>
            </div>
          )}

          <div className="flex-grow overflow-y-auto pr-2">
            {/* Estados vacíos distintos: no es lo mismo no tener catálogo que
                haber buscado algo que no existe. Antes ambos eran una rejilla
                en blanco, sin mensaje ni acción. */}
            {products.length === 0 ? (
              <div className="text-center py-12">
                <Package size={40} className="mx-auto text-gray-500" aria-hidden="true" />
                <p className="mt-3 font-semibold text-gray-800">Todavía no hay productos</p>
                <p className="text-gray-600 mt-1">
                  <Link to="/products" className="text-havelock-blue-300 font-semibold underline hover:no-underline">
                    Crea el primero
                  </Link>{' '}
                  para empezar a vender.
                </p>
              </div>
            ) : filteredProducts.length === 0 ? (
              <div className="text-center py-12">
                <Search size={40} className="mx-auto text-gray-500" aria-hidden="true" />
                <p className="mt-3 font-semibold text-gray-800">Sin resultados para «{searchTerm}»</p>
                <p className="text-gray-600 mt-1">Prueba con otro nombre o escanea el código de barras.</p>
              </div>
            ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
              {filteredProducts.map((product) => {
                const cartItem = cart.find(item => item.id === product.id);
                const cartQuantity = cartItem ? cartItem.quantity : 0;

                return (
                  <div key={product.id} className="bg-gray-50 p-4 rounded-xl shadow-md hover:shadow-lg transition-all duration-300 flex flex-col">
                    <div className="w-full h-24 bg-havelock-blue-200 rounded-lg mb-3 flex items-center justify-center">
                      {product.image_url ? (
                        <img
                          src={product.image_url}
                          alt={product.name}
                          className="w-full h-full object-cover rounded-lg"
                          onError={(e) => { e.target.style.display = 'none'; }}
                        />
                      ) : (
                        <Package size={48} className="text-white" />
                      )}
                    </div>
                    <div className="flex items-center justify-between mb-1">
                      <h3 className="font-semibold text-sm truncate min-w-0" title={product.name}>{product.name}</h3>
                      <span className={`text-xs ${(product.stock || 0) === 0 ? 'text-red-600 font-bold' : (product.stock || 0) <= 10 ? 'text-yellow-700 font-bold' : 'text-gray-500'}`}>
                        {(product.stock || 0) === 0 ? 'Agotado' : `${product.stock} uds`}
                      </span>
                    </div>
                    {product.tiene_oferta ? (
                      <div className="mb-3">
                        <span className="text-gray-500 text-xs line-through mr-2 tabular-nums">{formatUsd(product.precio_venta)}</span>
                        <span className="text-green-700 text-sm font-bold tabular-nums">{formatUsd(product.precio_oferta)}</span>
                        <span className="ml-2 bg-red-500 text-white text-xs px-1 py-0.5 rounded">OFERTA</span>
                      </div>
                    ) : (
                      <p className="text-gray-600 text-sm mb-3 tabular-nums">{formatUsd(product.precio_venta)}</p>
                    )}
                    <div className="mt-auto">
                      <div className="flex items-center justify-center space-x-2">
                        <button onClick={() => decrementQuantity(product)} className="bg-havelock-blue-300 text-white rounded-full w-7 h-7 flex items-center justify-center hover:bg-havelock-blue-400 transition-colors">
                          <Minus size={16} />
                        </button>
                        <input
                          type="text"
                          value={cartQuantity}
                          onChange={(e) => handleQuantityChange(product, e.target.value)}
                          className="w-10 text-center bg-transparent font-semibold text-gray-700"
                        />
                        {product.stock > 0 ? (
                        <>
                          <button onClick={() => incrementQuantity(product)}
                            disabled={cartQuantity >= product.stock}
                            className={`rounded-full w-7 h-7 flex items-center justify-center transition-colors ${cartQuantity >= product.stock
                              ? 'bg-gray-300 text-gray-500 cursor-not-allowed'
                              : 'bg-havelock-blue-300 text-white hover:bg-havelock-blue-400'
                              }`}>
                            <Plus size={16} />
                          </button>
                        </>
                      ) : (
                        <span className="text-red-600 text-xs font-bold">Agotado</span>
                      )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            )}
          </div>
        </div>

        {/* Right Column: Cart */}
        <div className="bg-white p-8 rounded-3xl shadow-lg flex flex-col max-h-[calc(100vh-9rem)]">
          <h2 className="text-2xl font-bold mb-6 text-gray-800">Carrito de Compras</h2>
          <div className="flex-grow overflow-y-auto mb-6 pr-2">
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-500">
                <ShoppingCart size={48} className="mb-4" />
                <p>El carrito está vacío</p>
              </div>
            ) : (
              cart.map((item) => (
                <div key={item.id} className="flex justify-between items-center mb-3">
                  <div>
                    <h4 className="font-semibold text-sm">{item.name}</h4>
                    <p className="text-sm text-gray-600 tabular-nums">{formatUsd(item.price)} × {item.quantity}</p>
                  </div>
                  <button onClick={() => removeFromCart(item.id)} className="text-red-600 hover:text-red-700 transition-colors">
                    <Trash2 size={18} />
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="mt-auto">
            {/* El desglose estaba oculto mientras el IVA se cobraba igual: el
                cliente pagaba un 16% que no veia en ninguna parte. */}
            {alicuotaIva > 0 && (
              <>
                <div className="flex justify-between text-sm mb-2">
                  <span className="text-gray-600">Subtotal</span>
                  <span className="tabular-nums">{formatUsd(subtotal)}</span>
                </div>
                <div className="flex justify-between text-sm mb-2">
                  <span className="text-gray-600">IVA ({(alicuotaIva * 100).toFixed(0)}%)</span>
                  <span className="tabular-nums">{formatUsd(tax)}</span>
                </div>
                <div className="border-t my-4"></div>
              </>
            )}
            {/* La jerarquía sigue a la moneda que se cobra: bolívares grande,
                dólares como referencia. Antes estaba al revés y el cajero leía
                en 14px el único número que iba a pronunciar. */}
            {/* aria-live: el lector anuncia el nuevo importe al añadir o quitar
                un producto, en vez de dejar el cambio en silencio. */}
            <div aria-live="polite" aria-atomic="true">
              {totalBs !== null ? (
                <>
                  <div className="flex justify-between items-baseline">
                    <span className="font-semibold text-gray-700">Total</span>
                    <span className="text-2xl font-bold text-gray-900 tabular-nums">{formatBs(totalBs)}</span>
                  </div>
                  <div className="flex justify-between items-baseline mt-1">
                    <span className="text-sm text-gray-500">{formatTasa(exchangeRate)}</span>
                    <span className="text-sm text-gray-600 tabular-nums">{formatUsd(total)}</span>
                  </div>
                </>
              ) : (
                <>
                  <div className="flex justify-between items-baseline">
                    <span className="font-semibold text-gray-700">Total</span>
                    <span className="text-2xl font-bold text-gray-900 tabular-nums">{formatUsd(total)}</span>
                  </div>
                  <p className="text-sm text-amber-700 mt-1">
                    Sin tasa registrada: no se puede facturar.
                  </p>
                </>
              )}
            </div>
            <button
              onClick={handleProcessSale}
              disabled={cart.length === 0}
              className="w-full bg-havelock-blue-300 text-white py-3 rounded-full mt-6 hover:bg-havelock-blue-400 transition-colors text-lg font-semibold disabled:bg-gray-200 disabled:text-gray-500 disabled:cursor-not-allowed"
            >
              Cobrar
            </button>
          </div>
        </div>
      </div>
      <SaleSuccessModal
        isOpen={isSuccessModalOpen}
        onClose={() => setIsSuccessModalOpen(false)}
        saleData={saleData}
        onPrintTicket={handlePrintTicket}
      />
      <ErrorModal
        isOpen={isErrorModalOpen}
        onClose={() => setIsErrorModalOpen(false)}
        message={errorMessage}
      />
      {/* Modal de carrito vacío */}
      <ErrorModal
        isOpen={isEmptyCartModalOpen}
        onClose={() => setIsEmptyCartModalOpen(false)}
        message="El carrito está vacío. Agrega productos antes de procesar la venta."
      />
    </div>
  );
}

export default Sales;