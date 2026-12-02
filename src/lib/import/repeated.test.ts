import { describe, expect, it } from 'vitest'
import type { Card as PaymentMethod } from '@/lib/cards'
import type { Category } from '@/lib/expenses'
import { markRepeated, planImport } from './plan'
import type { ExistingMovement } from './plan'

const CATEGORIES = [{ id: 'cat-cafe', name: 'Café' }] as unknown as Category[]
const METHODS = [
  { id: 'card-visa', name: 'Visa', kind: 'credito', currency: 'BOTH' },
] as unknown as PaymentMethod[]

const HEAD =
  'Fecha;Movimiento;Categoría;Monto;Moneda;Método;Pagado;Todos los meses;Débito automático;Cuotas;Comentario'

function plan(...lines: string[]) {
  return planImport({
    text: [HEAD, ...lines].join('\n'),
    categories: CATEGORIES,
    methods: METHODS,
  })
}

function saved(
  name: string,
  amount: number | null,
  day: number,
  currency: 'ARS' | 'USD' = 'ARS',
): ExistingMovement {
  return { name, amount, date: new Date(2026, 10, day, 12), currency }
}

describe('leaving out what the household already has', () => {
  it('holds back a row that is already in, to the cent', () => {
    const { rows, repeated } = markRepeated(
      plan('11/11/2026;Café Martinez;Café;4.600;;;;;;;'),
      [saved('Café Martinez', 4600, 11)],
    )
    expect(rows).toEqual([])
    expect(repeated.map((row) => row.name)).toEqual(['Café Martinez'])
  })

  it('lets through the same name on another day', () => {
    const { rows, repeated } = markRepeated(
      plan('12/11/2026;Café Martinez;Café;4.600;;;;;;;'),
      [saved('Café Martinez', 4600, 11)],
    )
    expect(rows.map((row) => row.name)).toEqual(['Café Martinez'])
    expect(repeated).toEqual([])
  })

  it('lets through the same name and day for another amount', () => {
    const { rows } = markRepeated(
      plan('11/11/2026;Café Martinez;Café;5.000;;;;;;;'),
      [saved('Café Martinez', 4600, 11)],
    )
    expect(rows).toHaveLength(1)
  })

  it('matches however the name was capitalised or accented', () => {
    const { repeated } = markRepeated(
      plan('11/11/2026;cafe martinez;Café;4.600;;;;;;;'),
      [saved('Café Martinez', 4600, 11)],
    )
    expect(repeated).toHaveLength(1)
  })

  it('does not take a peso row for a dollar one', () => {
    const { rows } = markRepeated(
      plan('11/11/2026;Anthropic;Café;20;USD;Visa;sí;;;;'),
      [saved('Anthropic', 20, 11, 'ARS')],
    )
    expect(rows).toHaveLength(1)
  })

  // Two identical purchases on one day do happen -- the same café twice in
  // an afternoon -- so one saved movement answers for one row, not for
  // every row that looks like it.
  it('holds back one of a pair when only one is saved', () => {
    const { rows, repeated } = markRepeated(
      plan(
        '11/11/2026;Café Martinez;Café;4.600;;;;;;;',
        '11/11/2026;Café Martinez;Café;4.600;;;;;;;',
      ),
      [saved('Café Martinez', 4600, 11)],
    )
    expect(rows).toHaveLength(1)
    expect(repeated).toHaveLength(1)
  })

  it('holds back both when both are saved', () => {
    const { rows } = markRepeated(
      plan(
        '11/11/2026;Café Martinez;Café;4.600;;;;;;;',
        '11/11/2026;Café Martinez;Café;4.600;;;;;;;',
      ),
      [saved('Café Martinez', 4600, 11), saved('Café Martinez', 4600, 11)],
    )
    expect(rows).toEqual([])
  })

  it('leaves a file alone when the household has nothing', () => {
    const { rows, repeated } = markRepeated(
      plan('11/11/2026;Café Martinez;Café;4.600;;;;;;;'),
      [],
    )
    expect(rows).toHaveLength(1)
    expect(repeated).toEqual([])
  })

  it('matches two bills whose amount is not known yet', () => {
    const { repeated } = markRepeated(
      plan('14/11/2026;Swiss Medical;Café;;;;no;sí;;;'),
      [saved('Swiss Medical', null, 14)],
    )
    expect(repeated).toHaveLength(1)
  })
})
