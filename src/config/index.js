/**
 * Configuración centralizada de la aplicación
 * Todas las constantes de entorno y endpoints se gestionan desde aquí
 */

const config = {
  // URL base del backend API
  API_BASE_URL: process.env.REACT_APP_API_URL || 'http://localhost:4000',

  // Rutas de API
  endpoints: {
    // Auth
    LOGIN: '/api/auth/login',
    LOGOUT: '/api/auth/logout',
    RECOVER_PASSWORD: '/api/auth/recover-password',
    SECURITY_QUESTIONS: '/api/security-questions',
    // Ruta del flujo de recuperacion: busca por nombre de usuario. Se renombro
    // porque tapaba a /api/users/:userId/security-questions, que quedaba
    // inalcanzable y hacia que Ajustes mostrara siempre una lista vacia.
    RECOVERY_SECURITY_QUESTIONS: (username) => `/api/password-recovery/${encodeURIComponent(username)}/security-questions`,
    USER_SECURITY_QUESTIONS: (userId) => `/api/users/${userId}/security-questions`,

    // Products
    PRODUCTS: '/api/products',
    PRODUCT_CHECK_BARCODE: (barcode) => `/api/products/check-barcode/${barcode}`,
    PRODUCT_BY_ID: (id) => `/api/products/${id}`,
    PRODUCTS_WITH_OFFERS: '/api/products/with-offers',
    LOW_STOCK: (threshold = 10) => `/api/inventory/low-stock?threshold=${threshold}`,

    // Categories
    CATEGORIES: '/api/categories',
    CATEGORY_BY_ID: (id) => `/api/categories/${id}`,

    // Sales
    SALES: '/api/sales',
    SALE_BY_ID: (id) => `/api/sales/${id}`,
    SALE_TICKET: (id) => `/api/sales/${id}/ticket`,
    SALE_VOID: (id) => `/api/sales/${id}/void`,
    SALE_MARK_PRINTED: (id) => `/api/sales/${id}/mark-printed`,
    SALES_DAILY: (userId) => `/api/sales/daily/${userId}`,
    SALES_WEEKLY: (userId) => `/api/sales/weekly/${userId}`,

    // Dashboard
    MONTHLY_SALES: '/api/dashboard/monthly-sales',
    BEST_SELLERS: '/api/dashboard/best-sellers',
    SALES_BY_USER: '/api/dashboard/sales-by-user',
    DAILY_PROFIT: '/api/dashboard/daily-profit',
    MONTHLY_TOTAL: '/api/dashboard/monthly-total',

    // Reports
    REPORTS_SALES: '/api/reports/sales',
    REPORTS_SALES_CHART: (timeframe) => `/api/reports/sales/chart/${timeframe}`,
    REPORTS_PRODUCTS: '/api/reports/products',

    // Offers
    OFFERS: '/api/offers',
    OFFERS_ACTIVE: '/api/offers/active',
    OFFER_BY_ID: (id) => `/api/offers/${id}`,

    // Users
    USERS: '/api/users',
    USER_BY_ID: (id) => `/api/users/${id}`,
    USER_PERMISSIONS: (id) => `/api/users/${id}/permissions`,

    // Roles
    ROLES: '/api/roles',
    ROLE_BY_ID: (id) => `/api/roles/${id}`,
    ROLE_PERMISSIONS: (id) => `/api/roles/${id}/permissions`,

    // Backups
    BACKUPS: '/api/backups',
    BACKUP_CREATE: '/api/backups/create',
    BACKUP_RESTORE: '/api/backups/restore',
    BACKUP_CONFIG: '/api/settings/backup-config',

    // Error reports
    ERROR_REPORTS: '/api/error-reports',
    ERROR_REPORT_BY_ID: (id) => `/api/error-reports/${id}`,

    // Activity
    ACTIVITY_LOG: '/api/activity-log',
  },
};

export default config;
