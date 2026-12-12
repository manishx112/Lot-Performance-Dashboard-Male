/* Stage Output — how much work each stage finished in a chosen period.
   Pure functions over the lots index.html builds in normalize(); no DOM here,
   so the counting can be tested with `node --test`.

   Which date puts a lot in the period depends on the basis the card is switched to:
                  basis 'dispatched'                  basis 'received'
     Cutting      lot Date (the day it was cut)       same
     Embroidery…  Dispatched Date n                   Received Date n
     Packing
     Shop         Received Date — the sheet has       Received Date
     (last stage) no Shop dispatch; arriving at the
                  shop IS the delivery
   Pieces are the stage's own Pieces n (the lot's Pieces for Cutting). */
(function (root) {
    const OUTPUT_STAGES = [
        { id: 'cut', name: 'Cutting' },
        { id: 1, name: 'Embroidery' },
        { id: 2, name: 'Fabrication' },
        { id: 3, name: 'Kaj' },
        { id: 4, name: 'Washing' },
        { id: 5, name: 'Packing' },
        { id: 6, name: 'Shop' }
    ];
    /** The page's own stages, Cutting first: { id: 'cut' | stage number, name }.
     *  The last one is Shop. Defaults to the Ladies line; call setStages() for another. */
    function setStages(list) { OUTPUT_STAGES.splice(0, OUTPUT_STAGES.length, ...list); }
    const isShop = id => id === OUTPUT_STAGES[OUTPUT_STAGES.length - 1].id;
    const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
        'August', 'September', 'October', 'November', 'December'];

    const pad = n => String(n).padStart(2, '0');
    /** 'YYYY-MM' in local time — the same calendar the sheet's dates were typed in. */
    const monthKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    /** 'YYYY-MM-DD' in local time, comparable as a string. */
    const dayKey = d => `${monthKey(d)}-${pad(d.getDate())}`;
    /** '2026-12' → 'December (2026)' */
    function monthLabel(key) {
        const [y, m] = String(key).split('-');
        return `${MONTH_NAMES[+m - 1]} (${y})`;
    }
    /** '2026-01', -1 → '2025-12' */
    function shiftMonth(key, delta) {
        const [y, m] = String(key).split('-').map(Number);
        return monthKey(new Date(y, m - 1 + delta, 1));
    }

    /* A piece count as the sheet sends it, plus a note when the cell needed reading
       into. Google Sheets exports a NUMBER in a column formatted as Date as that date —
       780 pieces arrives as "1902-02-17T18:38:50.000Z" (day 780 counted from 30 Dec 1899,
       the time part is the old local-time offset). Read naively that is "2026" pieces. */
    const SHEET_EPOCH = Date.UTC(1899, 11, 30);
    function readPieces(v) {
        if (typeof v === 'number') return { value: v, issue: null };
        const t = String(v ?? '').trim();
        if (!t || t.startsWith('---')) return { value: 0, issue: null };
        const iso = t.match(/^(\d{4})-\d\d-\d\dT/);
        if (iso) {
            // Serials up to ~18,000 pieces land before 1950; a later date is a real date typed in the wrong cell
            if (+iso[1] < 1950) {
                return { value: Math.round((Date.parse(t) - SHEET_EPOCH) / 864e5),
                    issue: 'Pieces cell is formatted as a Date in the sheet' };
            }
            return { value: 0, issue: 'A date was typed in a pieces cell' };
        }
        if (/^\d+(\.\d+)?$/.test(t)) return { value: +t, issue: null };
        const n = parseFloat(t.replace(/[^0-9.\-]/g, ''));
        const value = isNaN(n) ? 0 : n;
        return { value, issue: `Not a plain number — read as ${value}` };
    }

    /** The one dated event a stage contributes for a lot, or null if it has none.
     *  basis: 'dispatched' (default) or 'received'. recv/disp ride along for display. */
    function stageEvent(lot, stageId, basis = 'dispatched') {
        if (stageId === 'cut') {
            return lot.date ? { date: lot.date, pieces: lot.pieces || 0, vendor: '', recv: null, disp: null } : null;
        }
        const s = (lot.stages || []).find(x => x.n === stageId);
        if (!s || s.isSkipped) return null;
        const date = basis === 'received' || isShop(stageId) ? s.recv : s.disp;
        if (!date) return null;
        // A stage's own piece count wins; a blank one falls back to the pieces cut so a
        // finished stage never reads as 0 pieces.
        return { date, pieces: s.pieces || lot.pieces || 0, vendor: s.vendor || '', recv: s.recv || null, disp: s.disp || null };
    }

    /** Is `date` inside the period?
     *  period = { type: 'months', months: ['2026-11', '2026-12'] }
     *         | { type: 'range', from: 'YYYY-MM-DD' | '', to: 'YYYY-MM-DD' | '' }  (inclusive, open ends allowed) */
    function inPeriod(date, period) {
        if (!date || isNaN(date) || !period) return false;
        if (period.type === 'months') return (period.months || []).includes(monthKey(date));
        const day = dayKey(date);
        return (!period.from || day >= period.from) && (!period.to || day <= period.to);
    }

    /** Every month any stage received or dispatched in, newest first — the month picker's list. */
    function availableMonths(lots) {
        const keys = new Set();
        for (const lot of lots) {
            for (const st of OUTPUT_STAGES) {
                for (const basis of ['dispatched', 'received']) {
                    const ev = stageEvent(lot, st.id, basis);
                    if (ev) keys.add(monthKey(ev.date));
                }
            }
        }
        return [...keys].sort().reverse();
    }

    const lotIdOf = lot => lot.baseLot || lot.lotNo || lot.key;

    /** Per stage: the rows done in the period, their pieces, and how many lots they are.
     *  A lot split across fabricators is several rows but counts as one lot. */
    function summarizeOutput(lots, period, basis = 'dispatched') {
        return OUTPUT_STAGES.map(st => {
            const rows = [];
            for (const lot of lots) {
                const ev = stageEvent(lot, st.id, basis);
                if (ev && inPeriod(ev.date, period)) rows.push({ lot, ...ev });
            }
            rows.sort((a, b) => b.date - a.date);
            return {
                ...st,
                rows,
                pieces: rows.reduce((s, r) => s + r.pieces, 0),
                lots: new Set(rows.map(r => lotIdOf(r.lot))).size
            };
        });
    }

    /** Who did the work: Cutting and Shop have no vendor column, so they group by item
     *  (article); every other stage groups by that stage's vendor. */
    const byItem = stageId => stageId === 'cut' || isShop(stageId);
    function groupNameOf(stageId, row) {
        return byItem(stageId) ? (row.lot.item || 'No item') : (row.vendor || 'No vendor');
    }
    /* The sheet spells one name several ways — "Sabeel" / "sabeel", and item names with a
       doubled space ("Straight Fit  WL") that a browser shows exactly like the single one.
       Grouping on the raw text split one vendor into two identical-looking buttons. */
    const tidy = name => String(name).replace(/\s+/g, ' ').trim();
    const groupKey = name => tidy(name).toLowerCase();

    /** Rewrites every vendor and item name to one spelling per name, in place, so every
     *  chart, filter and table on the dashboard sees "Sabeel" once instead of "Sabeel" and
     *  "sabeel". Variants = same text ignoring case and repeated spaces; the spelling used
     *  on the most rows wins (ties: alphabetical). Different words are never merged. */
    function canonicalizeNames(lots) {
        const pick = values => {
            const counts = new Map();   // key -> Map(spelling -> rows)
            for (const v of values) {
                if (!v) continue;
                const t = tidy(v), k = groupKey(t);
                if (!counts.has(k)) counts.set(k, new Map());
                counts.get(k).set(t, (counts.get(k).get(t) || 0) + 1);
            }
            const best = new Map();
            for (const [k, sp] of counts) best.set(k, [...sp].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]);
            return v => (v ? best.get(groupKey(v)) : v);
        };
        const vendor = pick(lots.flatMap(l => (l.stages || []).map(s => s.vendor)));
        const item = pick(lots.map(l => l.item));
        for (const l of lots) {
            l.item = item(l.item);
            for (const s of l.stages || []) s.vendor = vendor(s.vendor);
        }
        return lots;
    }

    /** One stage's rows split by vendor (or item), most pieces first. Each group is
     *  shown under its most common spelling. */
    function groupOutput(stage) {
        const groups = new Map();
        for (const r of stage.rows) {
            const raw = tidy(groupNameOf(stage.id, r));
            const key = groupKey(raw);
            if (!groups.has(key)) groups.set(key, { rows: [], spellings: new Map() });
            const g = groups.get(key);
            g.rows.push(r);
            g.spellings.set(raw, (g.spellings.get(raw) || 0) + 1);
        }
        return [...groups.values()].map(({ rows, spellings }) => ({
            name: [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0],
            rows,
            pieces: rows.reduce((s, r) => s + r.pieces, 0),
            lots: new Set(rows.map(r => lotIdOf(r.lot))).size
        })).sort((a, b) => b.pieces - a.pieces || a.name.localeCompare(b.name));
    }

    /** Short text for the Date button. */
    function periodLabel(period, today = new Date()) {
        if (!period) return 'All time';
        if (period.type === 'months') {
            const ms = [...(period.months || [])].sort();
            if (!ms.length) return 'No month selected';
            const cur = monthKey(today);
            if (ms.length === 1 && ms[0] === cur) return 'This month';
            if (ms.length === 1 && ms[0] === shiftMonth(cur, -1)) return 'Last month';
            if (ms.length === 1) return monthLabel(ms[0]);
            return `${ms.length} months`;
        }
        const fmt = s => {
            const [y, m, d] = s.split('-');
            return `${+d} ${MONTH_NAMES[+m - 1].slice(0, 3)} ${y}`;
        };
        if (period.from && period.to) return `${fmt(period.from)} – ${fmt(period.to)}`;
        if (period.from) return `From ${fmt(period.from)}`;
        if (period.to) return `Until ${fmt(period.to)}`;
        return 'All time';
    }

    const api = {
        OUTPUT_STAGES, setStages, isShop, monthKey, dayKey, monthLabel, shiftMonth,
        readPieces, canonicalizeNames, stageEvent, inPeriod, availableMonths, summarizeOutput, groupNameOf, groupOutput, periodLabel
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.StageOutput = api;
})(this);
