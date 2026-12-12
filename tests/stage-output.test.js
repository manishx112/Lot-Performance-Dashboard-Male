const test = require('node:test');
const assert = require('node:assert/strict');
const SO = require('../stage-output.js');

const D = (y, m, d) => new Date(y, m - 1, d);
const stage = (n, o = {}) => ({ n, recv: null, disp: null, vendor: '', pieces: 0, isSkipped: false, ...o });

/** A lot shaped like normalize() output: cut on `date`, stages 1-6 overridable. */
function lot(lotNo, date, pieces, stages = {}, extra = {}) {
    return {
        lotNo, key: lotNo, baseLot: lotNo, date, pieces,
        stages: [1, 2, 3, 4, 5, 6].map(n => stage(n, stages[n])),
        ...extra
    };
}

test('monthKey / dayKey use local calendar dates', () => {
    assert.equal(SO.monthKey(D(2026, 1, 5)), '2026-01');
    assert.equal(SO.dayKey(D(2026, 12, 9)), '2026-12-09');
});

test('monthLabel puts the year in brackets', () => {
    assert.equal(SO.monthLabel('2026-12'), 'December (2026)');
    assert.equal(SO.monthLabel('2025-01'), 'January (2025)');
});

test('shiftMonth crosses year boundaries', () => {
    assert.equal(SO.shiftMonth('2026-01', -1), '2025-12');
    assert.equal(SO.shiftMonth('2025-12', 1), '2026-01');
    assert.equal(SO.shiftMonth('2026-05', 0), '2026-05');
});

test('stageEvent: cutting uses lot Date and lot Pieces', () => {
    const l = lot('10', D(2026, 11, 3), 500);
    assert.deepEqual(SO.stageEvent(l, 'cut'), { date: D(2026, 11, 3), pieces: 500, vendor: '', recv: null, disp: null });
    assert.equal(SO.stageEvent(lot('11', null, 500), 'cut'), null);
});

test('stageEvent: middle stages count on their Dispatched Date', () => {
    const l = lot('10', D(2026, 11, 1), 500, {
        2: { recv: D(2026, 11, 2), disp: D(2026, 11, 20), vendor: 'Alam', pieces: 480 }
    });
    assert.deepEqual(SO.stageEvent(l, 2), { date: D(2026, 11, 20), pieces: 480, vendor: 'Alam', recv: D(2026, 11, 2), disp: D(2026, 11, 20) });
});

test('stageEvent: received but not dispatched is not done yet', () => {
    const l = lot('10', D(2026, 11, 1), 500, { 3: { recv: D(2026, 11, 22), pieces: 480 } });
    assert.equal(SO.stageEvent(l, 3), null);
});

test('stageEvent: Shop counts on its Received Date (sheet has no Shop dispatch)', () => {
    const l = lot('10', D(2026, 11, 1), 500, { 6: { recv: D(2026, 12, 1), pieces: 476 } });
    assert.deepEqual(SO.stageEvent(l, 6), { date: D(2026, 12, 1), pieces: 476, vendor: '', recv: D(2026, 12, 1), disp: null });
});

test('stageEvent: skipped stage gives nothing; blank stage pieces fall back to lot pieces', () => {
    const skipped = lot('10', D(2026, 11, 1), 500, { 1: { isSkipped: true, disp: D(2026, 11, 2) } });
    assert.equal(SO.stageEvent(skipped, 1), null);
    const blank = lot('10', D(2026, 11, 1), 500, { 4: { disp: D(2026, 11, 9) } });
    assert.equal(SO.stageEvent(blank, 4).pieces, 500);
});

test('inPeriod: months mode matches any selected month', () => {
    const p = { type: 'months', months: ['2026-11', '2025-12'] };
    assert.equal(SO.inPeriod(D(2026, 11, 30), p), true);
    assert.equal(SO.inPeriod(D(2025, 12, 1), p), true);
    assert.equal(SO.inPeriod(D(2026, 12, 1), p), false);
    assert.equal(SO.inPeriod(D(2026, 11, 1), { type: 'months', months: [] }), false);
});

test('inPeriod: range is inclusive and allows open ends', () => {
    const p = { type: 'range', from: '2026-11-10', to: '2026-11-20' };
    assert.equal(SO.inPeriod(D(2026, 11, 10), p), true);
    assert.equal(SO.inPeriod(D(2026, 11, 20), p), true);
    assert.equal(SO.inPeriod(D(2026, 11, 9), p), false);
    assert.equal(SO.inPeriod(D(2026, 11, 21), p), false);
    assert.equal(SO.inPeriod(D(2030, 1, 1), { type: 'range', from: '2026-11-10', to: '' }), true);
    assert.equal(SO.inPeriod(D(2001, 1, 1), { type: 'range', from: '', to: '2026-11-10' }), true);
});

test('inPeriod: missing or invalid date is never in a period', () => {
    const p = { type: 'range', from: '', to: '' };
    assert.equal(SO.inPeriod(null, p), false);
    assert.equal(SO.inPeriod(new Date('nope'), p), false);
});

test('availableMonths lists every month with any stage event, newest first', () => {
    const lots = [
        lot('1', D(2026, 9, 5), 100, { 2: { disp: D(2026, 10, 1) } }),
        lot('2', D(2026, 11, 5), 100, { 6: { recv: D(2026, 12, 2) } })
    ];
    assert.deepEqual(SO.availableMonths(lots), ['2026-12', '2026-11', '2026-10', '2026-09']);
    assert.deepEqual(SO.availableMonths([]), []);
});

test('summarizeOutput: this month vs last month cutting and fabrication', () => {
    const lots = [
        lot('1', D(2026, 11, 3), 500, { 2: { disp: D(2026, 12, 4), pieces: 490 } }),
        lot('2', D(2026, 12, 1), 300, { 2: { disp: D(2026, 12, 9), pieces: 300 } }),
        lot('3', D(2026, 12, 7), 200)
    ];
    const dec = SO.summarizeOutput(lots, { type: 'months', months: ['2026-12'] });
    const byId = Object.fromEntries(dec.map(s => [s.id, s]));
    assert.equal(byId.cut.pieces, 500);          // lots 2 + 3
    assert.equal(byId.cut.lots, 2);
    assert.equal(byId[2].pieces, 790);           // lots 1 + 2 finished fabrication in Dec
    assert.equal(byId[2].lots, 2);
    assert.equal(byId[3].pieces, 0);
    assert.equal(byId[3].rows.length, 0);

    const nov = SO.summarizeOutput(lots, { type: 'months', months: ['2026-11'] });
    assert.equal(nov.find(s => s.id === 'cut').pieces, 500);   // lot 1
});

test('summarizeOutput: rows are newest first and keep the lot', () => {
    const lots = [lot('1', D(2026, 12, 1), 10), lot('2', D(2026, 12, 9), 20)];
    const cut = SO.summarizeOutput(lots, { type: 'months', months: ['2026-12'] })[0];
    assert.deepEqual(cut.rows.map(r => r.lot.lotNo), ['2', '1']);
});

test('summarizeOutput: a split lot sums pieces per part but counts as one lot', () => {
    const parts = [
        lot('244-I', D(2026, 12, 1), 200, { 2: { disp: D(2026, 12, 5), pieces: 200, vendor: 'Alam' } }, { baseLot: '244' }),
        lot('244-II', D(2026, 12, 1), 150, { 2: { disp: D(2026, 12, 6), pieces: 150, vendor: 'Imtiyaz' } }, { baseLot: '244' })
    ];
    const fab = SO.summarizeOutput(parts, { type: 'months', months: ['2026-12'] }).find(s => s.id === 2);
    assert.equal(fab.pieces, 350);
    assert.equal(fab.lots, 1);
    assert.equal(fab.rows.length, 2);
});

test('summarizeOutput returns all 7 stages in pipeline order', () => {
    const names = SO.summarizeOutput([], { type: 'months', months: [] }).map(s => s.name);
    assert.deepEqual(names, ['Cutting', 'Embroidery', 'Fabrication', 'Kaj', 'Washing', 'Packing', 'Shop']);
});

test('periodLabel names common periods', () => {
    const today = D(2026, 12, 12);
    assert.equal(SO.periodLabel({ type: 'months', months: ['2026-12'] }, today), 'This month');
    assert.equal(SO.periodLabel({ type: 'months', months: ['2026-11'] }, today), 'Last month');
    assert.equal(SO.periodLabel({ type: 'months', months: ['2026-12'] }, D(2027, 1, 3)), 'Last month');
    assert.equal(SO.periodLabel({ type: 'months', months: ['2026-08'] }, today), 'August (2026)');
    assert.equal(SO.periodLabel({ type: 'months', months: ['2026-08', '2026-09'] }, today), '2 months');
    assert.equal(SO.periodLabel({ type: 'months', months: [] }, today), 'No month selected');
    assert.equal(SO.periodLabel({ type: 'range', from: '2026-11-01', to: '2026-11-30' }, today), '1 Nov 2026 – 30 Nov 2026');
    assert.equal(SO.periodLabel({ type: 'range', from: '2026-11-01', to: '' }, today), 'From 1 Nov 2026');
    assert.equal(SO.periodLabel({ type: 'range', from: '', to: '' }, today), 'All time');
});

test('groupOutput: Fabrication splits by fabricator, most pieces first, split lot once', () => {
    const dec = { type: 'months', months: ['2026-12'] };
    const lots = [
        lot('1', D(2026, 12, 1), 300, { 2: { disp: D(2026, 12, 5), pieces: 300, vendor: 'Alam' } }),
        lot('244-I', D(2026, 12, 1), 200, { 2: { disp: D(2026, 12, 6), pieces: 200, vendor: 'Imtiyaz' } }, { baseLot: '244' }),
        lot('244-II', D(2026, 12, 1), 150, { 2: { disp: D(2026, 12, 7), pieces: 150, vendor: 'Imtiyaz' } }, { baseLot: '244' }),
        lot('2', D(2026, 12, 1), 90, { 2: { disp: D(2026, 12, 8), pieces: 90 } }),
        lot('3', D(2026, 12, 1), 999, { 2: { disp: D(2026, 11, 8), pieces: 999, vendor: 'Alam' } })   // November — not counted
    ];
    const fab = SO.summarizeOutput(lots, dec).find(s => s.id === 2);
    const groups = SO.groupOutput(fab);
    assert.deepEqual(groups.map(g => [g.name, g.pieces, g.lots, g.rows.length]), [
        ['Imtiyaz', 350, 1, 2],
        ['Alam', 300, 1, 1],
        ['No vendor', 90, 1, 1]
    ]);
});

test('groupOutput: Cutting groups by item, ties break by name', () => {
    const dec = { type: 'months', months: ['2026-12'] };
    const lots = [
        lot('1', D(2026, 12, 1), 100, {}, { item: 'Kurti' }),
        lot('2', D(2026, 12, 2), 100, {}, { item: 'Anarkali' }),
        lot('3', D(2026, 12, 3), 50, {}, { item: 'Kurti' }),
        lot('4', D(2026, 12, 4), 10)
    ];
    const cut = SO.summarizeOutput(lots, dec).find(s => s.id === 'cut');
    assert.deepEqual(SO.groupOutput(cut).map(g => [g.name, g.pieces, g.lots]), [
        ['Kurti', 150, 2],
        ['Anarkali', 100, 1],
        ['No item', 10, 1]
    ]);
});

test('groupOutput: empty stage gives no groups', () => {
    const st = SO.summarizeOutput([], { type: 'months', months: [] })[0];
    assert.deepEqual(SO.groupOutput(st), []);
});

test('stageEvent: received basis counts on the Received Date, even before dispatch', () => {
    const l = lot('10', D(2026, 11, 1), 500, {
        2: { recv: D(2026, 11, 2), disp: D(2026, 12, 3), vendor: 'Alam', pieces: 480 },
        3: { recv: D(2026, 12, 4), pieces: 470 }
    });
    assert.equal(+SO.stageEvent(l, 2, 'received').date, +D(2026, 11, 2));
    assert.equal(+SO.stageEvent(l, 3, 'received').date, +D(2026, 12, 4));   // still at Kaj, not dispatched
    assert.equal(SO.stageEvent(l, 3, 'dispatched'), null);
    assert.equal(+SO.stageEvent(l, 'cut', 'received').date, +D(2026, 11, 1));   // cutting has one date either way
    assert.equal(SO.stageEvent(l, 6, 'dispatched'), null);   // never reached shop
});

test('summarizeOutput: received vs dispatched in the same month', () => {
    const dec = { type: 'months', months: ['2026-12'] };
    const lots = [
        // received at Kaj in Nov, dispatched in Dec
        lot('1', D(2026, 10, 1), 300, { 3: { recv: D(2026, 11, 28), disp: D(2026, 12, 2), pieces: 300, vendor: 'Pradeep' } }),
        // received at Kaj in Dec, not dispatched yet
        lot('2', D(2026, 10, 1), 200, { 3: { recv: D(2026, 12, 5), pieces: 200, vendor: 'Pradeep' } })
    ];
    const kaj = basis => SO.summarizeOutput(lots, dec, basis).find(s => s.id === 3);
    assert.equal(kaj('dispatched').pieces, 300);
    assert.equal(kaj('received').pieces, 200);
    assert.equal(kaj().pieces, 300);   // default basis is dispatched
});

test('availableMonths includes months that only have receipts', () => {
    const lots = [lot('1', D(2026, 10, 1), 100, { 3: { recv: D(2026, 12, 5) } })];
    assert.deepEqual(SO.availableMonths(lots), ['2026-12', '2026-10']);
});

test('readPieces: date-formatted cells decode to the number they hold (real sheet values)', () => {
    // lot 25 (780 pcs), lot 27 (640), lot 103 (1206) as the sheet exported them
    assert.deepEqual(SO.readPieces('1902-02-17T18:38:50.000Z').value, 780);
    assert.deepEqual(SO.readPieces('1901-09-30T18:38:50.000Z').value, 640);
    assert.deepEqual(SO.readPieces('1903-04-19T18:38:50.000Z').value, 1206);
    assert.match(SO.readPieces('1902-02-17T18:38:50.000Z').issue, /formatted as a Date/);
});

test('readPieces: plain values, blanks, skips and junk', () => {
    assert.deepEqual(SO.readPieces(468), { value: 468, issue: null });
    assert.deepEqual(SO.readPieces('638'), { value: 638, issue: null });
    assert.deepEqual(SO.readPieces(''), { value: 0, issue: null });
    assert.deepEqual(SO.readPieces(null), { value: 0, issue: null });
    assert.deepEqual(SO.readPieces('-------'), { value: 0, issue: null });
    const odd = SO.readPieces('464-2');
    assert.equal(odd.value, 464);
    assert.match(odd.issue, /Not a plain number/);
    assert.equal(SO.readPieces('2026-08-30T18:30:00.000Z').value, 0);   // a real date in the wrong cell
});

test('groupOutput: one vendor spelled two ways is one group, shown in its usual spelling', () => {
    const dec = { type: 'months', months: ['2026-12'] };
    const lots = [
        lot('1', D(2026, 10, 1), 100, { 5: { disp: D(2026, 12, 1), pieces: 100, vendor: 'Sabeel' } }),
        lot('2', D(2026, 10, 1), 100, { 5: { disp: D(2026, 12, 2), pieces: 100, vendor: 'Sabeel' } }),
        lot('3', D(2026, 10, 1), 50, { 5: { disp: D(2026, 12, 3), pieces: 50, vendor: 'sabeel' } })
    ];
    const pack = SO.summarizeOutput(lots, dec).find(s => s.id === 5);
    assert.deepEqual(SO.groupOutput(pack).map(g => [g.name, g.pieces, g.lots]), [['Sabeel', 250, 3]]);
});

test('groupOutput: item names differing only by spaces are one group', () => {
    const dec = { type: 'months', months: ['2026-12'] };
    const lots = [
        lot('1', D(2026, 12, 1), 100, {}, { item: 'FF 1 Button Straight Fit WL' }),
        lot('2', D(2026, 12, 2), 200, {}, { item: 'FF 1 Button Straight Fit  WL' }),
        lot('3', D(2026, 12, 3), 300, {}, { item: 'FF 1 Button Straight Fit  WL ' })
    ];
    const cut = SO.summarizeOutput(lots, dec)[0];
    assert.deepEqual(SO.groupOutput(cut).map(g => [g.name, g.pieces]), [['FF 1 Button Straight Fit WL', 600]]);
});

test('groupOutput: Shop groups by item (the sheet has no Shop vendor)', () => {
    const dec = { type: 'months', months: ['2026-12'] };
    const lots = [lot('1', D(2026, 10, 1), 100, { 6: { recv: D(2026, 12, 1), pieces: 100 } }, { item: 'Kurti' })];
    const shop = SO.summarizeOutput(lots, dec).find(s => s.id === 6);
    assert.equal(SO.groupOutput(shop)[0].name, 'Kurti');
});

test('canonicalizeNames: case and space variants become the most common spelling everywhere', () => {
    const lots = [
        lot('1', D(2026, 12, 1), 1, { 5: { vendor: 'Sabeel' }, 4: { vendor: 'EC Washing' } }, { item: 'FF 1 Button Straight Fit  WL' }),
        lot('2', D(2026, 12, 1), 1, { 5: { vendor: 'Sabeel' }, 4: { vendor: 'EC Washing ' } }, { item: 'FF 1 Button Straight Fit  WL' }),
        lot('3', D(2026, 12, 1), 1, { 5: { vendor: 'sabeel' }, 4: { vendor: 'EC  Washing' } }, { item: 'FF 1 Button Straight Fit WL' })
    ];
    SO.canonicalizeNames(lots);
    assert.deepEqual(lots.map(l => l.stages[4].vendor), ['Sabeel', 'Sabeel', 'Sabeel']);
    assert.deepEqual(lots.map(l => l.stages[3].vendor), ['EC Washing', 'EC Washing', 'EC Washing']);
    // doubled space collapses, so all three items are one spelling
    assert.deepEqual(lots.map(l => l.item), Array(3).fill('FF 1 Button Straight Fit WL'));
});

test('canonicalizeNames: different names stay apart; blanks stay blank', () => {
    const lots = [
        lot('1', D(2026, 12, 1), 1, { 2: { vendor: 'Haseeb' } }, { item: '' }),
        lot('2', D(2026, 12, 1), 1, { 2: { vendor: 'Azam Haseeb' } }),
        lot('3', D(2026, 12, 1), 1, { 2: { vendor: 'Alam' } }),
        lot('4', D(2026, 12, 1), 1, { 2: { vendor: 'Gaus Alam' } })
    ];
    SO.canonicalizeNames(lots);
    assert.deepEqual(lots.map(l => l.stages[1].vendor), ['Haseeb', 'Azam Haseeb', 'Alam', 'Gaus Alam']);
    assert.equal(lots[0].item, '');
    assert.equal(lots[2].stages[0].vendor, '');
});

test('setStages: a 7-stage line treats stage 7 as Shop (received only, grouped by item)', () => {
    const ladies = SO.OUTPUT_STAGES.slice();
    try {
        SO.setStages([{ id: 'cut', name: 'Cutting' }, ...['Print', 'Embroidery', 'Fabrication', 'Kaj', 'Washing', 'Packing', 'Shop']
            .map((name, i) => ({ id: i + 1, name }))]);
        assert.equal(SO.OUTPUT_STAGES.length, 8);
        assert.ok(SO.isShop(7) && !SO.isShop(6));
        const l = lot('1001', D(2026, 11, 2), 300, {
            6: { recv: D(2026, 12, 1), disp: D(2026, 12, 3), vendor: 'Sabeel' }
        }, { item: 'Slim Fit Jeans' });
        l.stages.push(stage(7, { recv: D(2026, 12, 4), vendor: 'Shop' }));
        // Packing (6) is now a middle stage: dispatched date counts
        assert.equal(+SO.stageEvent(l, 6, 'dispatched').date, +D(2026, 12, 3));
        // Shop (7) has no dispatch: received date counts either way
        assert.equal(+SO.stageEvent(l, 7, 'dispatched').date, +D(2026, 12, 4));
        const out = SO.summarizeOutput([l], { type: 'months', months: ['2026-12'] }, 'dispatched');
        assert.deepEqual(out.map(s => s.pieces), [0, 0, 0, 0, 0, 0, 300, 300]);
        assert.equal(SO.groupOutput(out[7])[0].name, 'Slim Fit Jeans');
    } finally {
        SO.setStages(ladies);
    }
});
