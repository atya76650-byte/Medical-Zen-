"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.extractQuerySearchTokens = extractQuerySearchTokens;
exports.scoreCatalogueDocument = scoreCatalogueDocument;
const DOSAGE_FORM_TOKENS = new Set([
    'tablet', 'tablets', 'tab', 'tabs',
    'capsule', 'capsules', 'cap', 'caps',
    'syrup', 'syr', 'suspension', 'susp', 'elixir', 'liquid', 'oral',
    'injection', 'inj', 'vial', 'ampoule', 'infusion',
    'cream', 'gel', 'ointment', 'oint', 'lotion',
    'drops', 'drop', 'eye', 'ear', 'nasal',
    'strip', 'bottle', 'pack', 'packet', 'tube', 'sachet', 'powder', 'solution', 'spray', 'inhaler',
]);
const UNIT_TOKENS = new Set(['mg', 'mcg', 'ug', 'gm', 'g', 'ml', 'l', 'iu', 'w', 'v']);
function normalizeSearchStr(input) {
    return (input || '')
        .toLowerCase()
        .replace(/[^a-z0-9.%+/-\s]/g, ' ')
        .replace(/[-/]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}
function extractNumbers(text) {
    const cleaned = (text || '')
        .toLowerCase()
        .replace(/\b(?:strip|bottle|packet|box|tube|vial)\s+of\s+\d+(?:\.\d+)?\s*(?:ml|gm|g|tablets?|capsules?|drops?)?\b/g, ' ')
        .replace(/\b\d+\s*(?:tablets?|tabs?|capsules?|caps?|units?)\b/g, ' ');
    const out = new Set();
    const rx = /\b(\d+(?:\.\d+)?)\b/g;
    let m;
    while ((m = rx.exec(cleaned)) !== null) {
        const num = parseFloat(m[1]);
        if (Number.isFinite(num) && num > 0 && num <= 5000) {
            out.add(String(num));
        }
    }
    return Array.from(out);
}
function extractBrandWords(text) {
    return normalizeSearchStr(text)
        .replace(/\b\d+(?:\.\d+)?\s*(?:mg|mcg|ug|gm|g|ml|iu|%)\b/g, ' ')
        .replace(/\b\d+(?:\.\d+)?\b/g, ' ')
        .replace(/[%+.]/g, ' ')
        .split(' ')
        .map((w) => w.trim())
        .filter((w) => w.length >= 1 && /[a-z]/.test(w) && !DOSAGE_FORM_TOKENS.has(w) && !UNIT_TOKENS.has(w));
}
function inferForm(text) {
    const lower = (text || '').toLowerCase();
    if (/\b(capsule|capsules|cap|caps|rotacap)\b/.test(lower))
        return 'capsule';
    if (/\b(syrup|syr|suspension|susp|elixir|liquid)\b/.test(lower))
        return 'syrup';
    if (/\b(injection|inj|vial|ampoule|infusion)\b/.test(lower))
        return 'injection';
    if (/\b(cream|gel|ointment|oint|lotion)\b/.test(lower))
        return 'cream';
    if (/\b(drops|drop)\b/.test(lower))
        return 'drops';
    if (/\b(tablet|tablets|tab|tabs)\b/.test(lower))
        return 'tablet';
    return null;
}
function editDistance(a, b) {
    if (a === b)
        return 0;
    if (!a.length)
        return b.length;
    if (!b.length)
        return a.length;
    const prev = new Array(b.length + 1);
    const curr = new Array(b.length + 1);
    for (let j = 0; j <= b.length; j++)
        prev[j] = j;
    for (let i = 1; i <= a.length; i++) {
        curr[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        }
        for (let j = 0; j <= b.length; j++)
            prev[j] = curr[j];
    }
    return prev[b.length];
}
function extractQuerySearchTokens(query) {
    const rawTokens = normalizeSearchStr(query)
        .split(' ')
        .map((t) => t.replace(/[^a-z0-9]/g, ''))
        .filter((t) => t.length >= 2);
    return Array.from(new Set(rawTokens));
}
function scoreCatalogueDocument(query, doc) {
    const cleanDigits = query.replace(/[\s-]/g, '');
    const barcodes = Array.isArray(doc.barcodes) ? doc.barcodes : [];
    if (/^\d{6,14}$/.test(cleanDigits) && barcodes.some((b) => b === cleanDigits || b.endsWith(cleanDigits))) {
        return 1.0;
    }
    const qWords = extractBrandWords(query);
    const qNums = extractNumbers(query);
    const qForm = inferForm(query);
    const cName = String(doc.name || '');
    const cGen = String(doc.genericName || '');
    const cWords = extractBrandWords(cName);
    const cNums = extractNumbers(`${cName} ${doc.strength || ''}`);
    const cForm = (typeof doc.dosageForm === 'string' && doc.dosageForm) || inferForm(cName);
    const qRoot = qWords[0] || '';
    const cRoot = cWords[0] || '';
    const cGenWords = extractBrandWords(cGen);
    let score = 0;
    let scoreCap = 1.0;
    if (qRoot && cRoot) {
        if (qWords.join(' ') === cWords.join(' ')) {
            score += 0.6;
        }
        else if (qRoot === cRoot) {
            score += 0.5;
            scoreCap = Math.min(scoreCap, 0.88);
        }
        else if (Math.min(qRoot.length, cRoot.length) >= 4 &&
            editDistance(qRoot, cRoot) <= (Math.max(qRoot.length, cRoot.length) <= 5 ? 1 : 2)) {
            score += 0.44;
            scoreCap = Math.min(scoreCap, 0.86);
        }
        else if (qWords.every((qw) => cGenWords.some((gw) => gw === qw || (qw.length >= 4 && editDistance(qw, gw) <= 1)))) {
            score += 0.48;
            scoreCap = Math.min(scoreCap, 0.86);
        }
        else {
            // Brand root mismatch (e.g. Dolo vs Dolopar)
            score += cRoot.startsWith(qRoot) ? 0.16 : 0.08;
            scoreCap = Math.min(scoreCap, 0.45);
        }
    }
    if (qNums.length > 0 && cNums.length > 0) {
        const qSorted = [...qNums].sort().join(',');
        const cSorted = [...cNums].sort().join(',');
        const qComboExact = qNums.length === 1 &&
            cNums.length >= 2 &&
            (Math.abs(cNums.reduce((a, s) => a + parseFloat(s), 0) - parseFloat(qNums[0])) < 0.01 ||
                (cNums.includes(qNums[0]) &&
                    Math.abs(cNums.filter((s) => s !== qNums[0]).reduce((a, s) => a + parseFloat(s), 0) - parseFloat(qNums[0])) < 0.01));
        if (qSorted === cSorted || qComboExact) {
            score += 0.3;
        }
        else if (qNums.some((n) => cNums.includes(n))) {
            score += 0.08;
            scoreCap = Math.min(scoreCap, 0.78);
        }
        else {
            score -= 0.2;
            scoreCap = Math.min(scoreCap, 0.62);
        }
    }
    else if (qNums.length === 0 && cNums.length > 0) {
        scoreCap = Math.min(scoreCap, 0.89);
    }
    if (qForm && cForm) {
        if (qForm === cForm) {
            score += 0.08;
        }
        else {
            score -= 0.2;
            scoreCap = Math.min(scoreCap, 0.62);
        }
    }
    if (doc.verified === true)
        score += 0.01;
    if (doc.isDiscontinued === true) {
        score -= 0.08;
        scoreCap = Math.min(scoreCap, 0.85);
    }
    return Math.max(0, Math.min(scoreCap, Number(score.toFixed(4))));
}
