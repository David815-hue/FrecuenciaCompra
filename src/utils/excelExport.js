import * as XLSX from 'xlsx';
import { formatPurchaseDate, getCustomerKey, getProductTerms, getPurchaseDateKey, getPurchaseExportMetadata, orderMatchesProducts } from './purchaseActivity.js';

export const EXPORT_FIELD_OPTIONS = [
    { key: 'name', label: 'Cliente', shortLabel: 'Nombre' },
    { key: 'phone', label: 'Celular del cliente', shortLabel: 'Teléfono' },
    { key: 'email', label: 'Correo electrónico del cliente', shortLabel: 'Correo' },
    { key: 'identity', label: 'Identidad', shortLabel: 'Identidad' },
    { key: 'city', label: 'Ciudad', shortLabel: 'Ciudad' },
    { key: 'segment', label: 'Segmento RFM', shortLabel: 'Segmento' },
    { key: 'recency', label: 'Recencia (días)', shortLabel: 'Recencia' },
    { key: 'frequency', label: 'Frecuencia (pedidos)', shortLabel: 'Frecuencia' },
    { key: 'monetary', label: 'Total Gastado', shortLabel: 'Total gastado' },
    { key: 'topProduct', label: 'Producto principal', shortLabel: 'Producto principal' },
    { key: 'lastGestor', label: 'Último gestor', shortLabel: 'Último gestor' },
    { key: 'lastPurchaseDate', label: 'Última compra', shortLabel: 'Última compra' }
];

export const DEFAULT_AI_EXPORT_FIELDS = [
    'name', 'phone', 'email', 'identity', 'city', 'segment', 'monetary', 'lastGestor', 'lastPurchaseDate'
];

const VALID_EXPORT_FIELD_KEYS = new Set(EXPORT_FIELD_OPTIONS.map(field => field.key));

const SEGMENT_LABELS_ES = {
    'Champions': 'Campeones',
    'Loyal Customers': 'Leales',
    'Potential Loyalists': 'Potenciales',
    'New Customers': 'Nuevos',
    "Can't Lose Them": 'Críticos',
    'Hibernating': 'Inactivos',
    'Lost': 'Perdidos'
};

const CITY_LABELS = {
    'TEGUCIGALPA D.C.': 'Tegucigalpa',
    'SAN PEDRO SULA': 'San Pedro Sula'
};

export const resolveSelectedExportFields = (requestedFields) => {
    if (!Array.isArray(requestedFields)) return [...DEFAULT_AI_EXPORT_FIELDS];
    const valid = requestedFields.filter((key, idx) =>
        VALID_EXPORT_FIELD_KEYS.has(key) && requestedFields.indexOf(key) === idx
    );
    return valid.length > 0 ? valid : [...DEFAULT_AI_EXPORT_FIELDS];
};

const formatCustomerCity = (customer) => {
    const rawCity = customer.city || (customer.orders || []).find(o => o.city)?.city || '';
    const trimmed = String(rawCity).trim();
    if (!trimmed) return '';
    return CITY_LABELS[trimmed.toUpperCase()] || trimmed;
};

const getTopCustomerProduct = (customer) => {
    const counts = new Map();
    for (const order of customer.orders || []) {
        for (const item of order.items || []) {
            const label = item.description || item.sku;
            if (label) counts.set(label, (counts.get(label) || 0) + (item.quantity || 1));
        }
    }
    let best = '';
    let maxCount = 0;
    for (const [label, count] of counts.entries()) {
        if (count > maxCount) {
            best = label;
            maxCount = count;
        }
    }
    return best;
};

const getLatestCustomerPurchaseDate = (customer) => {
    let latestKey = '';
    for (const order of customer.orders || []) {
        const key = getPurchaseDateKey(order.orderDate);
        if (key && key > latestKey) latestKey = key;
    }
    return latestKey ? formatPurchaseDate(latestKey) : '';
};

export const buildCustomExportRow = (customer, selectedFields, lastGestorByCustomer) => {
    const selectedSet = new Set(resolveSelectedExportFields(selectedFields));
    const orders = customer.orders || [];
    const totalSpent = orders.reduce((acc, o) => acc + (parseFloat(o.totalAmount) || 0), 0).toFixed(2);
    const segment = customer.rfm?.segment || '';

    const valuesByKey = {
        name: customer.name || 'Sin nombre',
        phone: customer.phone || '',
        email: customer.email || '',
        identity: customer.identity || '',
        city: formatCustomerCity(customer),
        segment: SEGMENT_LABELS_ES[segment] || segment,
        recency: customer.rfm?.recency ?? '',
        frequency: customer.rfm?.frequency ?? orders.length,
        monetary: totalSpent,
        topProduct: getTopCustomerProduct(customer),
        lastGestor: getLastGestorExportColumns(customer, lastGestorByCustomer)['Último gestor'],
        lastPurchaseDate: getLatestCustomerPurchaseDate(customer)
    };

    const row = {};
    for (const field of EXPORT_FIELD_OPTIONS) {
        if (selectedSet.has(field.key)) {
            row[field.label] = valuesByKey[field.key];
        }
    }
    return row;
};

// Find the most recent identified gestor across all purchases, independently
// of the report's product, month, zone or gestor filters.
export const buildLastGestorIndex = data => {
    const index = new Map();
    for (const order of data || []) {
        const key = getCustomerKey(order);
        const date = getPurchaseDateKey(order.orderDate);
        const name = String(order.gestorName || '').trim();
        if (!key || !date || !name || /^sin\s*(asignar|gestor|gestora)$/i.test(name)) continue;
        const hasTime = order.orderDate instanceof Date || /[T ]\d{2}:\d{2}/.test(String(order.orderDate));
        const time = hasTime ? new Date(order.orderDate).getTime() : 0;
        const previous = index.get(key);
        if (!previous || date > previous.date || (date === previous.date && time >= previous.time)) {
            index.set(key, { name, date, time });
        }
    }
    return index;
};

export const getLastGestorExportColumns = (customer, index) => ({
    'Último gestor': index.get(getCustomerKey(customer))?.name || 'Sin gestor registrado'
});

export const getExportableCustomers = (customers, query = '') => {
    const terms = getProductTerms(query);
    return (customers || []).filter(customer => {
        if (customer.isContactSuppressed) return false;
        const suppressedSkus = (customer.contactSuppressedSkus || []).map(sku => String(sku).toLowerCase());
        return !suppressedSkus.some(sku => terms.some(term => term === sku || term.includes(sku)))
            && !(customer.orders || []).some(order => (order.items || []).some(item =>
                suppressedSkus.includes(String(item.sku || '').toLowerCase())
                && orderMatchesProducts({ items: [item] }, terms)));
    });
};

export const appendReportFilters = (workbook, { purchaseFilter, lastDate, extraFilters = [] } = {}) => {
    const filters = [...extraFilters];
    if (purchaseFilter?.enabled) filters.push(...getPurchaseExportMetadata(purchaseFilter, lastDate));
    if (filters.length) {
        const sheet = XLSX.utils.json_to_sheet(filters);
        sheet['!cols'] = [{ wch: 38 }, { wch: 90 }];
        XLSX.utils.book_append_sheet(workbook, sheet, 'Filtros');
    }
};
