import { describe, expect, it } from 'vitest'
import { cuotasOf, resumenIdFor } from './cuotas'
import {
  isUnexplained,
  misplacementOf,
  placementFrom,
  repairChanges,
  scanPlacements,
} from './repair'
import type { Card, CardPurchase } from './types'

const CARD = 'card-1'

function purchase(overrides: Partial<CardPurchase> = {}): CardPurchase {
  return {
    id: 'purchase-1',
    householdId: 'household-1',
    cardId: CARD,
    categoryId: 'cat-1',
    memberId: 'user-1',
    authorDisplayName: 'Ada',
    name: 'Bazar',
    total: 30000,
    cuotas: 3,
    purchaseDate: new Date(2026, 10, 30),
    comments: '',
    currency: 'ARS',
    createdAt: new Date(2026, 10, 30),
    paidResumenIds: [],
    resumenShift: 1,
    ...overrides,
  }
}

// Where this purchase's cuotas sit when written with the given shift.
function idsWith(p: CardPurchase, resumenShift: number): readonly string[] {
  return cuotasOf({
    total: p.total,
    cuotas: p.cuotas,
    purchaseDate: p.purchaseDate,
    resumenShift,
  }).map((cuota) => resumenIdFor(p.cardId, cuota.monthStart, p.currency))
}

describe('misplacementOf', () => {
  it('says nothing is wrong when the cuotas are where the consumo says', () => {
    const p = purchase()
    expect(misplacementOf(p, { resumenIds: idsWith(p, 1) })).toBeNull()
  })

  it('finds the consumo whose cuotas were written a month early', () => {
    const p = purchase()
    const found = misplacementOf(p, { resumenIds: idsWith(p, 0) })
    expect(found).not.toBeNull()
    expect(found?.actualShift).toBe(0)
    expect(found?.expectedShift).toBe(1)
  })

  it('treats a purchase with no shift stored as shift 0', () => {
    const p = purchase({ resumenShift: undefined })
    expect(misplacementOf(p, { resumenIds: idsWith(p, 0) })).toBeNull()
    expect(misplacementOf(p, { resumenIds: idsWith(p, 1) })?.actualShift).toBe(
      1,
    )
  })

  it('leaves alone cuotas no single offset explains', () => {
    const p = purchase()
    const scattered = { resumenIds: [resumenIdFor(CARD, new Date(2027, 3, 1))] }
    expect(misplacementOf(p, scattered)).toBeNull()
    expect(isUnexplained(p, scattered)).toBe(true)
  })

  it('does not call a correctly placed consumo unexplained', () => {
    const p = purchase()
    expect(isUnexplained(p, { resumenIds: idsWith(p, 1) })).toBe(false)
  })

  it('tells a dollar consumo from a peso one in the same month', () => {
    const p = purchase({ currency: 'USD' })
    // The peso Resúmenes of the right months are not this consumo's.
    const pesoIds = cuotasOf({
      total: p.total,
      cuotas: p.cuotas,
      purchaseDate: p.purchaseDate,
      resumenShift: 1,
    }).map((cuota) => resumenIdFor(CARD, cuota.monthStart, 'ARS'))
    expect(misplacementOf(p, { resumenIds: pesoIds })).toBeNull()
    expect(misplacementOf(p, { resumenIds: idsWith(p, 1) })).toBeNull()
  })
})

describe('repairChanges', () => {
  it('takes the money out of the wrong months and puts it in the right ones', () => {
    const p = purchase({ total: 30000, cuotas: 3 })
    const found = misplacementOf(p, { resumenIds: idsWith(p, 0) })
    expect(found).not.toBeNull()
    const changes = repairChanges(found!)

    const byId = new Map(changes.map((change) => [change.id, change]))
    const wrong = idsWith(p, 0)
    const right = idsWith(p, 1)

    // Three cuotas moved one month on: the first wrong month loses its
    // cuota outright, the last right month gains one, and the two in the
    // middle both lose and gain the same cuota, so nothing moves there and
    // the consumo stays listed in them.
    const onlyWrong = wrong.filter((id) => !right.includes(id))
    const onlyRight = right.filter((id) => !wrong.includes(id))
    expect(onlyWrong).toHaveLength(1)
    expect(onlyRight).toHaveLength(1)

    expect(byId.get(onlyWrong[0]!)?.cents).toBe(-1000000)
    expect(byId.get(onlyWrong[0]!)?.holdsPurchase).toBe(false)
    expect(byId.get(onlyRight[0]!)?.cents).toBe(1000000)
    expect(byId.get(onlyRight[0]!)?.holdsPurchase).toBe(true)

    for (const id of right.filter((shared) => wrong.includes(shared))) {
      expect(byId.get(id)?.cents, `${id} should not move`).toBe(0)
      expect(byId.get(id)?.holdsPurchase).toBe(true)
    }
  })

  it('moves the whole amount for a single-cuota consumo', () => {
    const p = purchase({ total: 120000, cuotas: 1 })
    const found = misplacementOf(p, { resumenIds: idsWith(p, 0) })
    const changes = repairChanges(found!)
    expect(changes).toHaveLength(2)
    const total = changes.reduce((sum, change) => sum + change.cents, 0)
    expect(total).toBe(0)
    expect(changes.find((change) => change.cents > 0)?.id).toBe(
      idsWith(p, 1)[0],
    )
    expect(changes.find((change) => change.cents < 0)?.id).toBe(
      idsWith(p, 0)[0],
    )
  })

  it('never changes the total across all Resúmenes', () => {
    const p = purchase({ total: 43100, cuotas: 6 })
    const found = misplacementOf(p, { resumenIds: idsWith(p, 0) })
    const net = repairChanges(found!).reduce(
      (sum, change) => sum + change.cents,
      0,
    )
    expect(net).toBe(0)
  })
})

describe('placementFrom', () => {
  it('reads the months off the Resúmenes that list the consumo', () => {
    const placement = placementFrom('purchase-1', [
      { id: 'card-1_2026-12', purchaseIds: ['purchase-1', 'other'] },
      { id: 'card-1_2027-01', purchaseIds: ['other'] },
      { id: 'card-1_2027-02', purchaseIds: ['purchase-1'] },
      { id: 'card-1_2027-03' },
    ])
    expect(placement.resumenIds).toEqual(['card-1_2026-12', 'card-1_2027-02'])
  })
})

describe('scanPlacements', () => {
  function resumenesFor(
    p: CardPurchase,
    shift: number,
  ): readonly { id: string; purchaseIds: readonly string[] }[] {
    return idsWith(p, shift).map((id) => ({ id, purchaseIds: [p.id] }))
  }

  it('separates what can be moved from what cannot', () => {
    const ok = purchase({ id: 'ok', resumenShift: 1 })
    const broken = purchase({ id: 'broken', resumenShift: 1 })
    const paid = purchase({
      id: 'paid',
      resumenShift: 1,
      paidResumenIds: ['some-resumen'],
    })

    const scan = scanPlacements({
      purchases: [ok, broken, paid],
      resumenes: [
        ...resumenesFor(ok, 1),
        ...resumenesFor(broken, 0).map((r) => ({ ...r, id: `${r.id}-b` })),
        ...resumenesFor(paid, 0).map((r) => ({ ...r, id: `${r.id}-p` })),
      ],
    })

    expect(scan.misplaced.map((m) => m.purchase.id)).toEqual([])
    // Neither broken nor paid has a Resumen listing it under its real id
    // here, so both read as scattered rather than as a plain shift.
    expect(scan.locked).toEqual([])
    expect(scan.unexplained.map((p) => p.id)).toEqual(['broken', 'paid'])
  })

  it('reports a plainly shifted consumo as repairable', () => {
    const broken = purchase({ id: 'broken', resumenShift: 1 })
    const scan = scanPlacements({
      purchases: [broken],
      resumenes: resumenesFor(broken, 0),
    })
    expect(scan.misplaced).toHaveLength(1)
    expect(scan.misplaced[0]?.actualShift).toBe(0)
    expect(scan.locked).toEqual([])
    expect(scan.unexplained).toEqual([])
  })

  it('counts a paid Resumen as part of where the cuotas are', () => {
    // Its cuotas sit unshifted; the later one's Resumen is already paid, so
    // it is not in the pending list -- the consumo names it instead.
    const broken = purchase({ id: 'broken', cuotas: 2, resumenShift: 1 })
    const where = idsWith(broken, 0)
    const scan = scanPlacements({
      purchases: [{ ...broken, paidResumenIds: [where[1]!] }],
      resumenes: [{ id: where[0]!, purchaseIds: ['broken'] }],
    })
    // Seen whole it is a plain shift, not something scattered -- and it
    // cannot be moved, because one of those Resúmenes is paid.
    expect(scan.unexplained).toEqual([])
    expect(scan.misplaced).toEqual([])
    expect(scan.locked.map((p) => p.id)).toEqual(['broken'])
  })

  it('leaves a correctly placed consumo alone even with a paid Resumen', () => {
    const fine = purchase({ id: 'fine', cuotas: 2, resumenShift: 1 })
    const where = idsWith(fine, 1)
    const scan = scanPlacements({
      purchases: [{ ...fine, paidResumenIds: [where[1]!] }],
      resumenes: [{ id: where[0]!, purchaseIds: ['fine'] }],
    })
    expect(scan.misplaced).toEqual([])
    expect(scan.locked).toEqual([])
    expect(scan.unexplained).toEqual([])
  })

  it('says nothing about a household whose consumos are all in place', () => {
    const a = purchase({ id: 'a', resumenShift: 1 })
    const b = purchase({ id: 'b', resumenShift: 0, cuotas: 1 })
    const scan = scanPlacements({
      purchases: [a, b],
      resumenes: [...resumenesFor(a, 1), ...resumenesFor(b, 0)],
    })
    expect(scan.misplaced).toEqual([])
    expect(scan.locked).toEqual([])
    expect(scan.unexplained).toEqual([])
  })
})

// The other half of the problem, and the one she hit: the cuotas sit
// exactly where the consumo says, and the consumo is in the wrong month
// for the day it was bought. "Es simplemente comparar la fecha y ver en
// qué tienen que entrar."
describe('checking a consumo against the card cierre', () => {
  const CARD_WITH_CIERRE: Card = {
    id: CARD,
    householdId: 'household-1',
    name: 'Visa Flor',
    kind: 'credito',
    currency: 'ARS',
    brand: 'visa',
    closings: { '2026-11': 30 },
    createdAt: new Date(2026, 0, 1),
  }

  function placed(p: CardPurchase, shift: number) {
    return idsWith(p, shift).map((id) => ({ id, purchaseIds: [p.id] }))
  }

  it('flags a consumo sitting a month late for the day it was bought', () => {
    // Bought the 15th, well before the cierre on the 30th: it belongs to
    // the statement that closes this month, not the next one.
    const late = purchase({
      id: 'swiss',
      purchaseDate: new Date(2026, 10, 15),
      cuotas: 1,
      resumenShift: 1,
    })
    const scan = scanPlacements({
      purchases: [late],
      resumenes: placed(late, 1),
      cards: [CARD_WITH_CIERRE],
    })
    expect(scan.misplaced).toHaveLength(1)
    expect(scan.misplaced[0]?.actualShift).toBe(1)
    expect(scan.misplaced[0]?.expectedShift).toBe(0)
    expect(scan.misplaced[0]?.reason).toBe('cierre')
  })

  it('leaves alone one bought on the cierre, which really does go later', () => {
    const onTheDay = purchase({
      id: 'cabify',
      purchaseDate: new Date(2026, 10, 30),
      cuotas: 1,
      resumenShift: 1,
    })
    const scan = scanPlacements({
      purchases: [onTheDay],
      resumenes: placed(onTheDay, 1),
      cards: [CARD_WITH_CIERRE],
    })
    expect(scan.misplaced).toEqual([])
    expect(scan.unexplained).toEqual([])
  })

  it('shifts nothing on a card with no cierre loaded for that month', () => {
    const noCierre: Card = { ...CARD_WITH_CIERRE, closings: {} }
    const one = purchase({
      id: 'x',
      purchaseDate: new Date(2026, 10, 30),
      cuotas: 1,
      resumenShift: 0,
    })
    const scan = scanPlacements({
      purchases: [one],
      resumenes: placed(one, 0),
      cards: [noCierre],
    })
    expect(scan.misplaced).toEqual([])
  })

  it('tells the two reasons apart', () => {
    // Cuotas adrift from a consumo that is itself in the right month.
    const adrift = purchase({
      id: 'hbo',
      purchaseDate: new Date(2026, 10, 15),
      cuotas: 1,
      resumenShift: 0,
    })
    const scan = scanPlacements({
      purchases: [adrift],
      resumenes: placed(adrift, 1),
      cards: [CARD_WITH_CIERRE],
    })
    expect(scan.misplaced[0]?.reason).toBe('cuotas')
    expect(scan.misplaced[0]?.actualShift).toBe(1)
    expect(scan.misplaced[0]?.expectedShift).toBe(0)
  })

  it('still only looks at the consumo itself when there are no cards', () => {
    const late = purchase({
      id: 'swiss',
      purchaseDate: new Date(2026, 10, 15),
      cuotas: 1,
      resumenShift: 1,
    })
    const scan = scanPlacements({
      purchases: [late],
      resumenes: placed(late, 1),
    })
    expect(scan.misplaced).toEqual([])
  })
})
