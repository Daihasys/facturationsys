// src/utils/formatters.js

/**
 * Formato de moneda para Venezuela.
 *
 * `toFixed(2)` produce "6240.00", que aquí se lee mal: la convención local usa
 * el punto como separador de miles y la coma como decimal, así que esa misma
 * cifra debe verse "6.240,00". Con importes en bolívares de cinco y seis
 * dígitos, la diferencia deja de ser cosmética y pasa a ser legibilidad en el
 * mostrador.
 */

const LOCALE = 'es-VE';

/** Devuelve [entero, decimales] ya separados, para maquetarlos con distinto tamaño. */
export const formatPrice = (price) => {
  const valor = Number(price);
  if (!Number.isFinite(valor)) {
    return ['', ''];
  }
  const partes = valor.toFixed(2).split('.');
  const entero = Number(partes[0]).toLocaleString(LOCALE, { maximumFractionDigits: 0 });
  return [entero, partes[1]];
};

/** Importe en dólares: $1.234,56 */
export const formatUsd = (valor) => {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return '$0,00';
  return `$${numero.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** Importe en bolívares: Bs. 1.234.567,89 */
export const formatBs = (valor) => {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return 'Bs. 0,00';
  return `Bs. ${numero.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** Convierte dólares a bolívares con una tasa dada. Devuelve null si falta la tasa. */
export const usdABs = (montoUsd, tasa) => {
  const monto = Number(montoUsd);
  const cambio = Number(tasa);
  if (!Number.isFinite(monto) || !Number.isFinite(cambio) || cambio <= 0) return null;
  return monto * cambio;
};

/** Tasa de cambio con su unidad: "Bs. 832,49 / $" */
export const formatTasa = (tasa) => {
  const numero = Number(tasa);
  if (!Number.isFinite(numero) || numero <= 0) return null;
  return `${formatBs(numero)} / $`;
};

export const formatCurrency = (price, symbol = '$') => {
  const valor = Number(price);
  if (!Number.isFinite(valor)) {
    return `${symbol}0,00`;
  }
  return `${symbol}${valor.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
