import React, { useState, useEffect, useMemo } from 'react';
import { Search, Trash2, ShoppingCart, Plus, Minus, Package } from 'lucide-react';
import api from '../../utils/apiClient';
import { useDebounce } from '../../hooks/useDebounce';
import SaleSuccessModal from '../modals/SaleSuccessModal';
import ErrorModal from '../modals/ErrorModal';
import { printThermalTicket } from '../../utils/printThermalTicket';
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

  const fetchProducts = async () => {
    try {
      const data = await api.get('/api/products/with-offers');
      setProducts(data);
    } catch (error) {
      console.error("Error al obtener los productos:", error);
    }
  };

  // Fetch exchange rate from external API
  const fetchExchangeRate = async () => {
    try {
      const response = await fetch('https://ve.dolarapi.com/v1/dolares/oficial');
      if (response.ok) {
        const data = await response.json();
        if (data && data.promedio) {
          setExchangeRate(data.promedio);
          return;
        }
      }
      // Fallback
      const fallbackRes = await fetch('https://api.dolarvzla.com/public/exchange-rate');
      if (fallbackRes.ok) {
        const fallbackData = await fallbackRes.json();
        if (fallbackData?.current?.usd) {
          setExchangeRate(fallbackData.current.usd);
        }
      }
    } catch (error) {
      console.error('Error fetching exchange rate:', error);
    }
  };

  useEffect(() => {
    fetchProducts();
    fetchExchangeRate();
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
    const newQuantity = Math.max(0, parseInt(quantity, 10) || 0);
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

    const saleDataToSubmit = {
      userId: user?.id || 1,
      cart: cart,
      total: total
    };

    try {
      const result = await api.post('/api/sales', saleDataToSubmit);

      // Store sale data for the modal and printing
      setSaleData({
        saleId: result.saleId,
        total: total,
        message: result.message
      });
      setIsSuccessModalOpen(true);
      setCart([]);
      // Refresh products to update stock
      fetchProducts();
    } catch (error) {
      // Handle stock errors specially
      if (error.message && error.message.includes('STOCK_INSUFFICIENT')) {
        setErrorMessage('Stock insuficiente para completar la venta. Verifica las cantidades.');
      } else {
        setErrorMessage(error.message || 'Error al procesar la venta');
      }
      setIsErrorModalOpen(true);
    }
  };

  const handlePrintTicket = async (saleId) => {
    try {
      const ticketData = await api.get(`/api/sales/${saleId}/ticket`);
      printThermalTicket(ticketData);
    } catch (error) {
      console.error('Error printing ticket:', error);
      alert(`Error al imprimir el ticket: ${error.message}`);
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

  const subtotal = cart.reduce((acc, item) => acc + item.price * item.quantity, 0);
  const tax = subtotal * 0.16;
  const total = subtotal + tax;

  return (
    <div className="p-6 min-h-screen" onClick={() => barcodeInputRef.current && barcodeInputRef.current.focus()}>
      <input
        ref={barcodeInputRef}
        type="text"
        value={scannedBarcode}
        onChange={(e) => setScannedBarcode(e.target.value)}
        onKeyDown={handleBarcodeScan}
        style={{ position: 'absolute', left: '-9999px' }}
      />
      <div className="flex justify-between items-center mb-8 ml-4">
        <h1 className="text-5xl font-bold text-gray-800">Módulo de Ventas</h1>
        <div className="w-72" onClick={(e) => e.stopPropagation()}>
          <DollarDisplay compact />
        </div>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Product List */}
        <div className="lg:col-span-2 bg-white p-8 rounded-3xl shadow-lg flex flex-col h-[86vh] transition-all duration-300 hover:shadow-[0px_0px_18px_0px_#696969]">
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
          <div className="flex justify-between items-center mb-4">
            <h2 className="text-2xl font-bold text-gray-800">Productos Disponibles</h2>
          </div>
          <div className="flex-grow overflow-y-auto pr-2">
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
                      <h3 className="font-semibold text-sm">{product.name}</h3>
                      <span className={`text-xs ${(product.stock || 0) === 0 ? 'text-red-500 font-bold' : (product.stock || 0) <= 10 ? 'text-yellow-600 font-bold' : 'text-gray-400'}`}>
                        {(product.stock || 0) === 0 ? 'Agotado' : `${product.stock} uds`}
                      </span>
                    </div>
                    {product.tiene_oferta ? (
                      <div className="mb-3">
                        <span className="text-gray-400 text-xs line-through mr-2">${product.precio_venta.toFixed(2)}</span>
                        <span className="text-green-600 text-sm font-bold">${product.precio_oferta?.toFixed(2)}</span>
                        <span className="ml-2 bg-red-500 text-white text-xs px-1 py-0.5 rounded">OFERTA</span>
                      </div>
                    ) : (
                      <p className="text-gray-500 text-xs mb-3">${product.precio_venta.toFixed(2)}</p>
                    )}
                    <div className="mt-auto">
                      <div className="flex items-center justify-center space-x-2">
                        <button onClick={() => decrementQuantity(product)} className="bg-havelock-blue-400 text-white rounded-full w-7 h-7 flex items-center justify-center hover:bg-havelock-blue-500 transition-colors">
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
                              : 'bg-havelock-blue-400 text-white hover:bg-havelock-blue-500'
                              }`}>
                            <Plus size={16} />
                          </button>
                        </>
                      ) : (
                        <span className="text-red-500 text-xs font-bold">Agotado</span>
                      )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Column: Cart */}
        <div className="bg-white p-8 rounded-3xl shadow-lg flex flex-col h-[86vh] transition-all duration-300 hover:shadow-[0px_0px_18px_0px_#696969]">
          <h2 className="text-2xl font-bold mb-6 text-gray-800">Carrito de Compras</h2>
          <div className="flex-grow overflow-y-auto mb-6 pr-2">
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-400">
                <ShoppingCart size={48} className="mb-4" />
                <p>El carrito está vacío</p>
              </div>
            ) : (
              cart.map((item) => (
                <div key={item.id} className="flex justify-between items-center mb-3">
                  <div>
                    <h4 className="font-semibold text-sm">{item.name}</h4>
                    <p className="text-xs text-gray-500">${item.price.toFixed(2)} x {item.quantity}</p>
                  </div>
                  <button onClick={() => removeFromCart(item.id)} className="text-red-500 hover:text-red-700 transition-colors">
                    <Trash2 size={18} />
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="mt-auto">
            <div className="space-y-1">
              <div className="flex justify-between font-bold text-lg">
                <span>Total <span className="text-xs font-normal text-gray-500">USD</span></span>
                <span>${total.toFixed(2)}</span>
              </div>
              {exchangeRate && (
                <div className="flex justify-between text-sm text-gray-600">
                  <span>Total <span className="text-xs">Bs.</span></span>
                  <span className="font-semibold text-gray-800">
                    Bs. {(total * exchangeRate).toFixed(2)}
                  </span>
                </div>
              )}
              {!exchangeRate && (
                <div className="flex justify-between text-xs text-gray-400">
                  <span>Total en Bs.</span>
                  <span>Cargando tasa...</span>
                </div>
              )}
            </div>
            <button onClick={handleProcessSale} className="w-full bg-havelock-blue-400 text-white py-3 rounded-full mt-6 hover:bg-havelock-blue-500 transition-colors text-lg font-semibold">
              Procesar Venta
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