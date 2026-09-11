/** @type {import('tailwindcss').Config} */

/**
 * Escala de marca.
 *
 * Ojo con la numeración: aquí `50` es el tono más claro y `500` el más oscuro
 * (#07111f, prácticamente negro). Es media escala, no la de Tailwind, que llega
 * a 950. Esa diferencia costó 76 clases muertas: el código pedía `-600`, `-700`,
 * `-800` y `-900` esperando "más oscuro", y como no existían, Tailwind no
 * generaba nada. El botón de iniciar sesión se quedó sin estado hover y las
 * cabeceras de todas las tablas perdieron su color.
 *
 * Para que no vuelva a pasar, usa los alias semánticos de abajo en vez de los
 * números: dicen para qué sirve el color, no dónde cae en una rampa.
 */
const marca = {
  50: '#ecf1fb',
  80: '#CBD9F1',
  100: '#a0bcec',
  200: '#5287c9',
  300: '#3b6395',
  400: '#1d3552',
  500: '#07111f',
};

module.exports = {
  content: [
    './index.html',
    './src/**/*.{js,jsx,ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        'havelock-blue': marca,

        // Alias semánticos. `primary` es el azul de marca con contraste
        // suficiente para texto blanco encima (6.17:1); `primary-hover` es el
        // escalón oscuro para el estado hover.
        primary: marca[300],
        'primary-hover': marca[400],
        'primary-soft': marca[50],
        'primary-border': marca[100],
        ink: marca[400],
      },
      fontFamily: {
        // Cifras de ancho fijo para importes: en una columna de precios, los
        // dígitos proporcionales bailan y cuesta comparar de un vistazo.
        tabular: ['system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
